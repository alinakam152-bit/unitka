/* Расчёты для истории себестоимости и журнала косвенных операций. */
(function () {
  "use strict";
  function isoDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const time = Date.parse(value + "T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null;
  }

  function money(value) {
    const text = String(value ?? "").replace(/[\s₽]/g, "").replace(",", ".");
    return /^-?\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text)) ? Number(text) : null;
  }

  function cleanCostHistory(raw) {
    return Object.fromEntries(Object.entries(raw ?? {}).flatMap(([id, records]) => {
      if (!id.includes(":") || !records || typeof records !== "object") return [];
      const history = Object.entries(records).filter(([date, value]) => isoDate(date) && Number.isFinite(value) && value >= 0)
        .sort(([left], [right]) => left.localeCompare(right));
      return history.length ? [[id, Object.fromEntries(history)]] : [];
    }));
  }

  function datedCost(history, id, date) {
    let cost = null;
    for (const [start, amount] of Object.entries(history[id] || {})) {
      if (start > date) break;
      cost = amount;
    }
    return cost;
  }

  function readCostSnapshot(rows, products) {
    const bySku = new Map(products.filter((p) => p.sku).map((p) => [String(p.sku), p.pid]));
    const byOffer = new Map();
    for (const p of products) {
      if (p.offerId) byOffer.set(p.offerId, byOffer.has(p.offerId) ? null : p.pid);
    }
    const head = rows.findIndex((row) => row.some((v) => /себестоим/i.test(v)) &&
      row.some((v) => /артикул|sku/i.test(v)));
    if (head < 0) throw new Error("В файле нужны колонки с артикулом или SKU и себестоимостью");
    const headers = rows[head];
    const liteStatTemplate = headers.some((v) => /внутренний идентификатор litestat/i.test(v)) &&
      rows.slice(head + 1, head + 6).some((row) => row.some((v) => /необходимо заполнить себестоимость/i.test(v)));
    const sku = headers.findIndex((v) => /sku|артикул.*(?:wildberries|\bwb\b|ozon|мп|площадки)/i.test(v));
    const offer = headers.findIndex((v, i) => i !== sku && /артикул/i.test(v));
    const cost = headers.findIndex((v) => /себестоим/i.test(v));
    const values = new Map(), conflicts = new Set();
    let unmatched = 0, blank = 0;
    for (const row of rows.slice(head + 1)) {
      const marketplace = String(row[sku] ?? "").trim(), seller = String(row[offer] ?? "").trim();
      if (!marketplace && !seller) continue;
      const value = money(row[cost]);
      if (value == null || value < 0 || (liteStatTemplate && value === 0)) { blank++; continue; }
      const id = bySku.get(marketplace) ?? byOffer.get(seller);
      if (!id) { unmatched++; continue; }
      if (values.has(id) && values.get(id) !== value) conflicts.add(id);
      else values.set(id, value);
    }
    for (const id of conflicts) values.delete(id);
    return { values, unmatched, blank, conflicts: conflicts.size };
  }

  function cleanLedger(raw) {
    if (!Array.isArray(raw)) return [];
    const ids = new Set();
    return raw.filter((op) => {
      if (!op || typeof op.id !== "string" || !op.id || ids.has(op.id) || !isoDate(op.date) ||
        typeof op.store !== "string" || typeof op.category !== "string" || !op.category.trim() ||
        op.category.length > 100 || !Number.isFinite(op.amount) || op.amount === 0) return false;
      ids.add(op.id);
      return true;
    }).map(({ id, date, store, category, amount }) => ({ id, date, store, category: category.trim(), amount }));
  }

  const api = { isoDate, money, cleanCostHistory, datedCost, readCostSnapshot, cleanLedger };
  if (typeof module !== "undefined") module.exports = api;
  else window.UnitkaFinance = api;
}());
