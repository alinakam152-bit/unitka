"""One-time historical Ozon audit. Public output is encrypted; logs contain no data."""

import collections
import csv
import decimal
import io
import json
import os
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from datetime import datetime
from pathlib import Path

START, END = "2026-11-24", "2026-12-03"
FROM, TO = START + "T00:00:00+03:00", END + "T23:59:59+03:00"
HOST = "https://api-performance.ozon.ru"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def amount(value):
    return decimal.Decimal(str(value).replace(" ", "").replace("\xa0", "").replace("\u202f", "").replace(",", "."))


def call(path, *, token=None, body=None, query=None, download=False):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if body is not None:
        headers["Content-Type"] = "application/json"
    url = HOST + path + ("?" + urllib.parse.urlencode(query) if query else "")
    request = urllib.request.Request(url, headers=headers,
                                    data=json.dumps(body).encode() if body is not None else None)
    for attempt in range(3):
        try:
            with urllib.request.build_opener(NoRedirect()).open(request, timeout=30) as response:
                return response.read() if download else json.load(response)
        except urllib.error.HTTPError as error:
            if error.code not in (429, 502, 503, 504) or attempt == 2:
                raise
            delay = error.headers.get("Retry-After", "")
            time.sleep(min(65, max(10, int(delay))) if delay.isdigit() else 35)


def report(token, path, **parameters):
    request = call(path, token=token, **parameters)
    uid = str(uuid.UUID(request["UUID"]))
    for _ in range(16):
        time.sleep(5)
        status = call("/api/client/statistics/" + uid, token=token)["state"]
        if status == "OK":
            data = call("/api/client/statistics/report", token=token,
                        query={"UUID": uid}, download=True)
            return uid, data
        if status in {"ERROR", "FAILED", "CANCELLED"}:
            raise RuntimeError("Report rejected")
    raise TimeoutError("Report pending")


def cpc_rows(raw):
    if raw.startswith(b"PK\x03\x04"):
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            for name in archive.namelist():
                if name.endswith(".json"):
                    yield from cpc_rows(archive.read(name))
        return
    for campaign, result in json.loads(raw).items():
        for row in result["report"]["rows"]:
            date = datetime.strptime(row["date"], "%d.%m.%Y").date().isoformat()
            yield date, str(row["sku"]), campaign, amount(row["moneySpent"])


def cpo_rows(raw, campaign):
    if raw.startswith(b"PK\x03\x04"):
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            for name in archive.namelist():
                if name.endswith(".csv"):
                    yield from cpo_rows(archive.read(name), campaign)
        return
    lines = raw.decode("utf-8-sig").splitlines()
    header = next(i for i, line in enumerate(lines) if line.startswith("Дата;"))
    for row in csv.DictReader(lines[header:], delimiter=";"):
        if row.get("Дата") and row.get("SKU") and row.get("Расход, ₽"):
            day = datetime.strptime(row["Дата"].split()[0], "%d.%m.%Y").date().isoformat()
            yield day, row["SKU"].strip(), campaign, amount(row["Расход, ₽"])


def problem(error):
    return {"type": type(error).__name__, **({"http": error.code} if isinstance(error, urllib.error.HTTPError) else {})}


def performance(output):
    token = call("/api/client/token", body={
        "client_id": os.environ["PERFORMANCE_ID"], "client_secret": os.environ["PERFORMANCE_SECRET"],
        "grant_type": "client_credentials",
    })["access_token"]
    daily = call("/api/client/statistics/daily/json", token=token, query={"dateFrom": START, "dateTo": END})
    groups = {str(c["id"]): c for c in call("/api/client/campaign", token=token)["list"]}
    daily_sums = collections.defaultdict(decimal.Decimal)
    for row in daily["rows"]:
        assert START <= row["date"] <= END
        daily_sums[str(row["id"])] += amount(row["moneySpent"])
    output["daily"] = dict(daily_sums)
    paid = {campaign for campaign, total in daily_sums.items() if total != 0}
    cpc = sorted(campaign for campaign in paid if groups.get(campaign, {}).get("PaymentType") == "CPC")
    cpo = collections.defaultdict(list)
    for campaign in sorted(paid):
        group = groups.get(campaign, {})
        if group.get("PaymentType") == "CPO":
            cpo[group.get("advObjectType")].append(campaign)
    gathered = collections.defaultdict(decimal.Decimal)
    requests = []
    output["requests"] = requests

    def aggregate(fields):
        rows = list(fields)
        for day, sku, campaign, value in rows:
            if not (START <= day <= END and sku.isdecimal()):
                raise ValueError("Invalid daily SKU row")
        for day, sku, campaign, value in rows:
            gathered[(day, sku, campaign)] += value
        return len(rows)

    def collect(ids, path, parse, **params):
        entry = {"campaigns": ids}
        requests.append(entry)
        try:
            identifier, raw = report(token, path, **params)
            entry["uuid"] = identifier
            entry["rows"] = aggregate(parse(raw))
        except (RuntimeError, ValueError, OSError, KeyError, TypeError, StopIteration, decimal.InvalidOperation) as error:
            entry["error"] = problem(error)

    for index in range(0, len(cpc), 10):
        ids = cpc[index:index + 10]
        collect(ids, "/api/client/statistics/json", cpc_rows,
                body={"dateFrom": START, "dateTo": END, "campaigns": ids, "groupBy": "DATE"})
    for model, path, params in [
        ("SEARCH_PROMO", "/api/client/statistic/orders/generate", {"body": {"from": FROM, "to": TO}}),
        ("ALL_SKU_PROMO", "/api/client/statistics/all_sku_promo/orders/generate",
         {"query": {"timeBounds.from": FROM, "timeBounds.to": TO}}),
    ]:
        ids = cpo.get(model, [])
        if ids:
            label = ids[0] if len(ids) == 1 else model
            collect(ids, path, lambda raw: cpo_rows(raw, label), **params)
    output["spend_by_day_sku_campaign"] = [[*key, value] for key, value in sorted(gathered.items())]
    output["unsupported_paid"] = sorted(paid - set(cpc) - set(cpo["SEARCH_PROMO"]) - set(cpo["ALL_SKU_PROMO"]))

def main():
    store = os.environ["AUDIT_STORE"]
    assert store in ("foryou", "malinof")
    result = {"store": store, "period": [START, END], "performance": {}}
    try:
        performance(result["performance"])
    except (RuntimeError, ValueError, OSError, KeyError, TypeError, AssertionError, decimal.InvalidOperation) as error:
        result["performance"]["error"] = problem(error)
    finance = subprocess.run(["node", "robot/ozon-audit-finance-once.mjs"],
                             text=True, capture_output=True, check=False)
    result["finance"] = json.loads(finance.stdout) if finance.returncode == 0 else {"error": "collector-exit"}
    certificate = Path(__file__).with_name("ozon-audit-recipient.pem")
    subprocess.run(["openssl", "cms", "-encrypt", "-binary", "-aes256", "-outform", "DER",
                    "-out", "ozon-audit.der", str(certificate)],
                   input=json.dumps(result, default=str).encode(), check=True)


if __name__ == "__main__":
    main()
