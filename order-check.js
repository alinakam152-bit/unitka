/* Сверка одного дня. Исходные данные и расчёт из API не изменяются. */
(function () {
  "use strict";
  const norm = s => String(s ?? "").toLowerCase().trim().replace(/ё/g, "е").replace(/\s+/g, " ");
  const headers = {
    label: "наименование товара", store: "маркетплейс", offer: "артикул поставщика", sku: "артикул маркетплейса",
    size: "размер", orders: "количество заказов, шт.", qty: "итого количество заказов, шт.", sum: "итого сумма заказов, руб.",
    ret: "количество возвратов, шт.", refund: "сумма возвратов, руб.", internal: "внутренние расходы, руб.",
    comm: "комиссия, руб.", logi: "логистика, руб.", ads: "реклама, руб.", comp: "сумма компенсаций, руб.",
    cogs: "себестоимость, руб.", vat: "ндс, руб.", tax: "налог, руб.", profit: "прибыль, руб."
  };
  const fields = Object.keys(headers).slice(5);
  const sum = (rows, key) => rows.reduce((a, r) => a + r[key], 0);
  const cents = x => Math.round(x * 100);
  function dateFromName(name) {
    const dates = name.match(/\d{2}[-.]\d{2}[-.]\d{4}/g)?.map(s => s.split(/[-.]/).reverse().join("-"));
    if (!dates?.length || dates.some(d => d !== dates[0]) || !Number.isFinite(Date.parse(dates[0])) ||
        new Date(dates[0]).toISOString().slice(0, 10) !== dates[0])
      throw Error("Выберите отчёт LiteStat по заказам за один день с датой в названии.");
    return dates[0];
  }
  function reconcile(table, date, stores, products, readCost, extra = 0) {
    const header = (table[0] || []).map(norm);
    const idx = Object.fromEntries(Object.entries(headers).map(([field, name]) => [field, header.indexOf(name)]));
    if (Object.values(idx).includes(-1)) throw Error("Нужен Excel из списка заказов LiteStat.");
    const shops = new Map(stores.map(s => [norm(s.name), s]));
    const lines = [];
    let total;
    for (const row of table.slice(1)) {
      const get = k => String(row[idx[k]] ?? "").trim();
      const label = norm(get("label")), shop = norm(get("store")), sku = get("sku"), offer = get("offer");
      if (!shop && label !== "итого") continue;
      const rec = { shop, sku, offer, size:get("size") };
      for (const key of fields) {
        const val = get(key).replace(/[\s₽]/g, "").replace(",", ".");
        if (!val || !Number.isFinite(Number(val))) throw Error("Нет числового значения в столбце «" + headers[key] + "».");
        rec[key] = Number(val);
      }
      if (!shop) { total = rec; continue; }
      if (!shops.has(shop)) throw Error("Не найден магазин «" + shop + "».");
      if (rec.qty < rec.ret || rec.ret < 0 || !Number.isInteger(rec.qty) || !Number.isInteger(rec.ret)) throw Error("Проверьте количество заказов и возвратов.");
      lines.push(rec);
    }
    // В некоторых отчётах есть родительские карточки поверх строк размеров.
    // Принимаем только набор, который воспроизводит независимые итоги всех статей.
    const rows = [lines, lines.filter(r => !r.sku || r.size)].find(list => total && list.length &&
      fields.every(k => Math.abs(sum(list,k) - total[k]) < 0.005));
    if (!rows) throw Error("Строки расходятся с итогами отчёта. Проверьте полноту выгрузки и размеры.");
    for (const r of rows) {
      const store = shops.get(r.shop);
      const candidates = products.filter(p => p.store === store.id);
      const byOffer = candidates.filter(p => norm(p.offerId) && norm(p.offerId) === norm(r.offer));
      const exact = candidates.find(p => String(p.sku) === r.sku && (!r.offer || !p.offerId || norm(p.offerId) === norm(r.offer)));
      const product = exact || (byOffer.length === 1 ? byOffer[0] : null);
      const units = r.qty - r.ret;
      const unit = units ? readCost(product, date, r.offer, store.id, r.sku) : 0;
      r.ownCost = Number.isFinite(unit) ? unit * units : null;
      r.ownExtra = units * extra;
      r.calculated = r.ownCost == null ? null : r.sum + r.refund + r.comp + r.comm + r.logi + r.ads +
        r.internal + r.vat + r.tax - r.ownCost - r.ownExtra;
      r.store = store.id;
    }
    const missing = rows.filter(r => r.ownCost == null);
    const profit = missing.length ? null : sum(rows,"calculated");
    const costDelta = missing.length ? null : -sum(rows,"ownCost") - total.cogs;
    return { date, rows, missing, profit, total, costDelta, extra: sum(rows,"ownExtra"),
      delta: profit == null ? null : (cents(profit)-cents(total.profit))/100,
      absent: stores.filter(s => !rows.some(r => r.store === s.id && r.orders > 0)).map(s=>s.name) };
  }

  // Расходы из статистики заменяют только отсутствующее начисление всего магазина за день.
  function pendingAds(stores, costs, funnel, manual, from, to) {
    const billed = new Set(), fallback = new Map(), pending = new Set();
    for (const [id, row] of costs) {
      const pid = id.slice(11);
      if (row.ads) billed.add(id.slice(0,11) + (pid.startsWith("*") ? pid.slice(1) : pid.split(":")[0]));
    }
    for (const store of stores.filter(s => s.mp === "ozon")) {
      const map = new Map();
      for (const [day, pid, m] of funnel || []) {
        if (day < from || day > to || !pid.startsWith(store.id + ":") || !(m.ozonClickAdSpend > 0)) continue;
        if (!map.has(day)) map.set(day, new Map());
        map.get(day).set(pid, m.ozonClickAdSpend);
      }
      for (let d=from; d<=to; d=new Date(Date.parse(d)+86400000).toISOString().slice(0,10)) {
        if (billed.has(d+"|"+store.id)) continue;
        const values = map.get(d), amount = manual?.[store.id]?.[d]?.spend;
        if (values) for (const [pid, n] of values) fallback.set(d+"|"+pid,n);
        else if (amount > 0) fallback.set(d+"|*"+store.id, amount);
        if (values || amount > 0 || d >= store.finTo || !store.finTo) pending.add(store.id);
      }
    }
    return {fallback,pending};
  }
  const api = { reconcile, dateFromName, pendingAds };
  if (typeof module !== "undefined") module.exports = api;
  else window.UnitkaOrderCheck = api;
})();
