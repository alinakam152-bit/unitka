// Общие помощники робота.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Дата в часовом поясе Москвы (так считают WB и Ozon) — "YYYY-MM-DD".
export function day(d) {
  const t = d instanceof Date ? d : new Date(d);
  return new Date(t.getTime() + 3 * 3600e3).toISOString().slice(0, 10);
}
export function daysAgo(n, from = new Date()) {
  return day(new Date(from.getTime() - n * 86400e3));
}
export function eachDay(fromStr, toStr) {
  const out = [];
  for (let t = Date.parse(fromStr + "T00:00:00Z"); t <= Date.parse(toStr + "T00:00:00Z"); t += 86400e3)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
export const num = (v) => { const n = typeof v === "number" ? v : parseFloat(String(v ?? "0").replace(",", ".")); return isFinite(n) ? n : 0; };
export const r2 = (v) => Math.round(v * 100) / 100;

const MAX_WAIT_MS = 3 * 60 * 1000; // дольше 3 минут на один ответ не ждём
const fmtWait = (ms) => (ms >= 3600e3 ? `${(ms / 3600e3).toFixed(1).replace(".", ",")} ч` : `${Math.round(ms / 60e3)} мин`);

// HTTP с повтором при 429/5xx. fetchImpl можно подменить (демо и тесты).
export function makeHttp(fetchImpl = globalThis.fetch, log = () => {}) {
  return async function http(url, { method = "GET", headers = {}, body, tries = 5, okEmpty = [], empty204 = false } = {}) {
    for (let i = 1; i <= tries; i++) {
      let res;
      try {
        res = await fetchImpl(url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body == null ? undefined : JSON.stringify(body) });
      } catch (e) {
        if (i === tries) throw new Error(`Сеть: ${e.message}`);
        await sleep(5000 * i); continue;
      }
      if (empty204 && res.status===204) return [];
      if (okEmpty.includes(res.status)) return null;
      if (res.status === 429 || res.status >= 500) {
        if (i === tries) throw new Error(`HTTP ${res.status} ${url}`);
        const wait = Number(res.headers?.get?.("X-Ratelimit-Retry") || res.headers?.get?.("Retry-After") || 0) * 1000 || 20000 * i;
        // Площадка просит ждать слишком долго (бывает 6 часов) — не ждём, этот раздел пропускаем до следующего запуска
        if (wait > MAX_WAIT_MS) {
          const err = new Error(`площадка временно ограничила запросы (лимит), просит подождать ${fmtWait(wait)} — возьмём в следующий запуск`);
          err.status = 429; err.limit = true; throw err;
        }
        log(`  …${res.status}, жду ${Math.round(wait / 1000)} с`);
        await sleep(wait); continue;
      }
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} ${new URL(url).pathname}: ${text.slice(0, 200)}`);
        err.status = res.status; throw err;
      }
      return text ? JSON.parse(text) : null;
    }
  };
}

// Финансовые строки: сумма по (день, товар). Товар "*" — расходы магазина без артикула.
export const F = { date: 0, pid: 1, rev: 2, sold: 3, ret: 4, comm: 5, logi: 6, stor: 7, acc: 8, pen: 9, acq: 10, ads: 11, comp: 12, pay: 13, serviceLogi: 14 };
export const FIN_FIELDS = ["rev", "sold", "ret", "comm", "logi", "stor", "acc", "pen", "acq", "ads", "comp", "pay", "serviceLogi"];
export class Agg {
  constructor(width) { this.map = new Map(); this.width = width; }
  add(date, pid, values) {
    const k = date + "|" + pid;
    let row = this.map.get(k);
    if (!row) { row = [date, pid, ...new Array(this.width).fill(0)]; this.map.set(k, row); }
    for (const [i, v] of Object.entries(values)) row[Number(i)] += v || 0;
  }
  rows() {
    return [...this.map.values()].map((r) => r.map((v, i) => (i < 2 ? v : r2(v))))
      .filter((r) => r.slice(2).some((v) => v !== 0))
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
}
export const finAgg = () => new Agg(FIN_FIELDS.length);

// Заказы подробно: по дням (все и отдельно FBS) и по часам. День и час — по Москве, как у площадок.
//   orders    — [день, товар, шт, ₽, отменено шт, отменено ₽, без цены шт]        (все схемы, как раньше)
//   ordersFbs — то же только по FBS (FBO = orders − ordersFbs)
//   ordH      — [день, товар, час 0–23, шт, ₽, из них FBS шт, FBS ₽] (без отмен)
//   orderPrices — [день, товар, шт с парой цен, сумма по цене продавца, сумма по цене покупателя]
export class OrdAgg {
  constructor() {
    this.all = new Agg(5);
    this.fbs = new Agg(5);
    this.h = new Map();
    this.prices = new Agg(3);
    this.stages = new Map();
    this.sizes = new Map();
  }
  add(day, pid, hour, fbs, cancel, price, qty = 1, pair = null, { stage, size } = {}) {
    const v = cancel ? { 2: qty, 3: price * qty, 4: qty, 5: price * qty } : { 2: qty, 3: price * qty, 6: price == null ? qty : 0 };
    this.all.add(day, pid, v);
    if (fbs) this.fbs.add(day, pid, v);
    if (stage) this.addBreakdown(this.stages, day, pid, stage, fbs, qty);
    if (size != null && !cancel) this.addBreakdown(this.sizes, day, pid, size, fbs, qty);
    if (!cancel && qty > 0 && pair && Number.isFinite(pair.seller) && Number.isFinite(pair.buyer)
      && pair.seller > 0 && pair.buyer > 0 && pair.buyer <= pair.seller) {
      this.prices.add(day, pid, { 2: qty, 3: pair.seller * qty, 4: pair.buyer * qty });
    }
    if (cancel || !(hour >= 0 && hour < 24)) return;
    const k = day + "|" + pid + "|" + hour;
    const r = this.h.get(k) || [day, pid, hour, 0, 0, 0, 0];
    r[3] += qty; r[4] += price * qty; if (fbs) { r[5] += qty; r[6] += price * qty; }
    this.h.set(k, r);
  }
  addBreakdown(map, day, pid, entry, fbs, qty) {
    const id = JSON.stringify([day, pid, entry]);
    const row = map.get(id) || [day, pid, entry, 0, 0];
    row[3] += qty;
    if (fbs) row[4] += qty;
    map.set(id, row);
  }
  result() {
    return { orders: this.all.rows(), ordersFbs: this.fbs.rows(), orderPrices: this.prices.rows(),
      orderStages: [...this.stages.values()], orderSizes: [...this.sizes.values()],
      ordH: [...this.h.values()].map((r) => r.map((v, i) => (i < 3 ? v : r2(v)))).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[2] - b[2])) };
  }
}
// Время Ozon приходит по Гринвичу — переводим в московское: { day: "2026-11-15", hour: 13 }
export function mskParts(iso) {
  const t = Date.parse(iso);
  if (!isFinite(t)) return { day: String(iso).slice(0, 10), hour: -1 };
  const m = new Date(t + 3 * 3600e3).toISOString();
  return { day: m.slice(0, 10), hour: Number(m.slice(11, 13)) };
}
// fin.add(date, pid, {[F.rev]: 100, ...})

// Срок действия токена WB (это JWT, в нём есть поле exp).
export function jwtExpires(token) {
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return p.exp ? new Date(p.exp * 1000).toISOString().slice(0, 10) : null;
  } catch { return null; }
}
