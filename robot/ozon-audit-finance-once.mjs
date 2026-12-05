import { addOzonAccrual, bucketOf } from "./ozon.mjs";
import { F, finAgg } from "./lib.mjs";

const store = process.env.AUDIT_STORE;
const fin = finAgg();
const host = "https://api-seller.ozon.ru";
const headers = {
  "Content-Type": "application/json",
  "Client-Id": process.env.SELLER_ID,
  "Api-Key": process.env.SELLER_API_KEY
};

async function read(path, body) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(host + path, {
      method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(25000)
    });
    if (response.ok) return response.json();
    if (attempt === 2 || ![429, 502, 503, 504].includes(response.status)) {
      throw Object.assign(new Error("Ozon Seller report error"), { status: response.status });
    }
    await new Promise(resolve => setTimeout(resolve, 15000));
  }
}

async function main() {
  const result = await read("/v1/finance/accrual/types", {});
  const types = result.types ?? result.result?.types ?? result.result ?? [];
  const orderAds = {
    types: new Set(types.filter(t => /оплата за заказ|продвижение за заказ|pay.?per.?order/i.test(t.name ?? t.type_name ?? ""))
      .map(t => Number(t.id ?? t.type_id))),
    add() {}
  };
  const names = new Map(types.map(t => [Number(t.id ?? t.type_id), t.name ?? t.type_name ?? null]));
  const adsByTypeDay = new Map();
  function addAd(day, fee) {
    const id = Number(fee.type_id);
    if (bucketOf(id) !== F.ads && !orderAds.types.has(id)) return;
    const value = Number(fee.accrued?.amount ?? fee.accrued);
    if (!Number.isFinite(value)) return;
    const key = day + "|" + id;
    const rows = adsByTypeDay.get(key) ?? [day, id, names.get(id) ?? null, 0, 0];
    rows[3] -= value;
    rows[4]++;
    adsByTypeDay.set(key, rows);
  }
  function summarizeAds(entry) {
    const day = String(entry.date).slice(0, 10);
    if (entry.accrued_category === "POSTING" && entry.posting) {
      for (const product of entry.posting.products || []) {
        for (const fee of product.delivery?.services || []) addAd(day, fee);
      }
    } else if (entry.accrued_category === "ITEM" && entry.item_fees) {
      for (const item of entry.item_fees.fees || []) {
        for (const fee of item.fees || []) addAd(day, fee);
      }
    } else if (entry.non_item_fee) {
      addAd(day, entry.non_item_fee);
    }
  }
  const covered = [];
  let accrualCount = 0;
  let error;
  try {
    for (let t = Date.UTC(2026, 10, 24); t <= Date.UTC(2026, 11, 3); t += 86400000) {
      const day = new Date(t).toISOString().slice(0, 10);
      let cursor = "";
      const cursors = new Set();
      do {
        if (cursors.has(cursor)) throw new Error("Repeated Seller cursor");
        cursors.add(cursor);
        if (cursors.size > 100) throw new Error("Seller pagination exceeds audit limit");
        const response = await read("/v1/finance/accrual/by-day", { date: day, last_id: cursor });
        for (const entry of response.accruals ?? []) {
          addOzonAccrual(fin, entry, sku => store + ":" + sku, "*" + store, undefined, new Set(), orderAds);
          summarizeAds(entry);
          accrualCount++;
        }
        cursor = response.last_id || "";
      } while (cursor);
      covered.push(day);
    }
  } catch (e) {
    error = { status: e.status ?? null, type: e.name };
  }
  const rows = fin.rows().filter(r => r[F.rev] || r[F.sold] || r[F.ret] || r[F.ads])
    .map(r => [r[F.date], r[F.pid], r[F.rev], r[F.sold], r[F.ret], r[F.ads]]);
  console.log(JSON.stringify({ covered, accrualCount, rows, adsByTypeDay: [...adsByTypeDay.values()], error }));
}
try {
  await main();
} catch (e) {
  console.log(JSON.stringify({ error: { status: e.status ?? null, type: e.name } }));
}
