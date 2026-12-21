/* Юнитка — этап 1.
   Данные приходят из зашифрованного файла data.enc (его ночью делает робот robot/run.mjs).
   Расшифровка — только здесь, в браузере, по фразе. Цены синхронизируются отдельно от заказов. */
(function () {
  "use strict";
  const { parseCsv, parseOzonReport, bestPriceRows, indexRnpRows, reportDay, RNP_METRICS, parseRnpMetrics, parseRnpInputs } = window.UnitkaReports;
  const { isoDate, cleanCostHistory, datedCost, readCostSnapshot, cleanLedger } = window.UnitkaFinance;

  // ================= Настройки в браузере =================
  const KEY = "unitka.v1", PHRASE_KEY = "unitka.phrase";
  const DEFAULTS = {
    costs: {},                                  // себестоимость: { артикул продавца: ₽ за 1 шт }
    costHistory: {},
    ozonPerformance: {},
    ledger: [],
    demoLedger: [],
    tax: { rate: null, base: "revenue" },       // ставка %, база revenue | profit
    orderTaxHistory: {}, liteDelivery:{}, shareRules:false,
    vat: 0,                                     // НДС, %: 0 — без НДС; 5, 7, 10, 22 — ставка (НДС внутри цены)
    thresholds: { margin: 15, drr: 20 },        // принято: 15% и 20%
    internal: 0,                                // свои расходы, ₽ на 1 шт (упаковка, фулфилмент…)
    pulstat: { inputs: {}, products: {} },
    view: { home: 28, analyticsSummary: 14, fin: 28, ord: 1, ordScheme: "all", ordUnit: "rub", profitSort: "profit", profitDir: -1, abc: "profit", report: "week", stores: "all" }
  };
  const PULSTAT_INPUTS = [
    ["vat", "НДС, %", 0], ["tax", "УСН, %", 6], ["acquiring", "Эквайринг, %", 1.5],
    ["loss", "Брак и потери, %", 1], ["delivery", "Доставка до ПВЗ, ₽", 25], ["returns", "Обработка возврата, ₽", 15]
  ];
  const PULSTAT_PRODUCT = [
    ["commission", "Комиссия, %"], ["logistics", "Тариф логистики, ₽"],
    ["nonlocal", "Наценка за нелокальную продажу, %"], ["buy", "Выкуп, %"]
  ];
  function pulstatValues(raw, fields) {
    return Object.fromEntries(fields.flatMap(([field, label]) => {
      const number = raw?.[field];
      const min = field === "buy" ? Number.MIN_VALUE : 0;
      const max = label.endsWith("%") ? 100 : Infinity;
      return Number.isFinite(number) && number >= min && number <= max ? [[field, number]] : [];
    }));
  }
  function cleanPulstat(raw) {
    return {
      inputs: Object.fromEntries(Object.entries(raw?.inputs || {}).map(([id, values]) => [id, pulstatValues(values, PULSTAT_INPUTS)])),
      products: Object.fromEntries(Object.entries(raw?.products || {}).map(([id, values]) => [id, pulstatValues(values, PULSTAT_PRODUCT)]))
    };
  }
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  function loadState() {
    const s = JSON.parse(JSON.stringify(DEFAULTS));
    try {
      const raw = JSON.parse(ls.get(KEY) || "null");
      if (raw) {
        if (Number.isSafeInteger(raw.costSync?.rev) && raw.costSync.base && raw.costSync.pending)
          s.costSync=raw.costSync;
        s.shareRules=raw.shareRules===true;
        s.liteDelivery=cleanDelivery(raw.liteDelivery);
        s.costs = cleanCosts(raw.costs);
        s.costHistory = cleanCostHistory(raw.costHistory);
        s.ozonPerformance = cleanPerformance(raw.ozonPerformance);
        s.ledger = cleanLedger(raw.ledger);
        s.demoLedger = cleanLedger(raw.demoLedger);
        if (raw.tax) s.tax = { rate: raw.tax.rate == null || raw.tax.rate === "" ? null : Number(raw.tax.rate), base: raw.tax.base === "profit" ? "profit" : "revenue" };
        if (raw.thresholds) s.thresholds = { margin: num(raw.thresholds.margin, 15), drr: num(raw.thresholds.drr, 20) };
        s.orderTaxHistory = cleanOrderTaxHistory(raw.orderTaxHistory);
        s.vat = cleanVat(raw.vat);
        s.internal = cleanMoney(raw.internal);
        s.pulstat = cleanPulstat(raw.pulstat);
        if (raw.view) Object.assign(s.view, raw.view);
      }
    } catch (e) {}
    return s;
  }
  function performanceDays(raw) {
    return Object.fromEntries(Object.entries(raw ?? {}).filter(([date, row]) => isoDate(date) &&
      Number.isFinite(row?.spend) && row.spend >= 0 &&
      [row.views, row.clicks, row.orders].every((v) => Number.isSafeInteger(v) && v >= 0))
      .map(([date, { spend, views, clicks, orders }]) => [date, { spend, views, clicks, orders }]));
  }
  function cleanPerformance(raw) {
    return Object.fromEntries(Object.entries(raw ?? {}).flatMap(([id, value]) => {
      const days = performanceDays(value);
      return Object.keys(days).length ? [[id, days]] : [];
    }));
  }
  function cleanMoney(v) { const n = Number(v); return isFinite(n) && n > 0 ? n : 0; }
  function cleanOrderTaxHistory(raw) {
    return Object.fromEntries(Object.entries(raw || {}).flatMap(([month, values]) => {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !values || typeof values !== "object") return [];
      return [[month, Object.fromEntries(Object.entries(values).filter(([pid, coefficient]) =>
        pid.includes(":") && Number.isFinite(coefficient) && coefficient >= 0))]];
    }));
  }
  function cleanVat(v) { const n = Number(v); return isFinite(n) && n > 0 && n < 100 ? n : 0; }
  function cleanCosts(o) {
    const out = {};
    for (const [k, v] of Object.entries(o || {})) { const n = Number(v); if (String(k).trim() && isFinite(n) && n >= 0) out[String(k).trim()] = n; }
    return out;
  }
  const num = (v, d = 0) => { const n = Number(v); return isFinite(n) ? n : d; };
  function cleanDelivery(raw){
    const out={};
    for(const [date,items] of Object.entries(raw||{})){
      if(!isoDate(date))continue;
      out[date]=Object.fromEntries(Object.entries(items).filter(([pid,x])=>pid.includes(":") &&
        Number.isSafeInteger(x?.qty)&&x.qty>0&&Number.isFinite(x.amount)&&x.amount>=0));
    }
    return out;
  }
  const names={tax:"Налог",vat:"НДС",internal:"Свои расходы",orderTaxHistory:"База Ozon",ozonPerformance:"Реклама Ozon",liteDelivery:"Логистика LiteStat"};
  const rules=s=>s.shareRules?Object.fromEntries(Object.keys(names).map(k=>[k,s[k]])):undefined;
  function cleanRules(p){
    if(!p.tax||!["revenue","profit"].includes(p.tax.base)||
      !(p.tax.rate===null || (Number.isFinite(p.tax.rate)&&p.tax.rate>=0&&p.tax.rate<=100)))throw Error("Проверьте налог");
    return {shareRules:true,tax:{rate:p.tax.rate,base:p.tax.base},vat:cleanVat(p.vat),internal:cleanMoney(p.internal),
      orderTaxHistory:cleanOrderTaxHistory(p.orderTaxHistory),ozonPerformance:cleanPerformance(p.ozonPerformance),liteDelivery:cleanDelivery(p.liteDelivery)};
  }
  let state = loadState();
  // При смене магазина старая вкладка не должна вернуть устаревшие цены.
  const pricesOf = s => JSON.stringify([s.costs,s.costHistory,s.costSync,rules(s)]);
  let priceRevision=pricesOf(state);
  window.addEventListener("storage",e=>{
    if(e.key!==KEY || !e.newValue || D?.demo)return;
    const fresh=loadState();
    if(pricesOf(fresh)===priceRevision)return;
    Object.assign(state,rules(fresh),{shareRules:fresh.shareRules});state.costs=fresh.costs;
    state.costHistory=fresh.costHistory; state.costSync=fresh.costSync;
    priceRevision=pricesOf(fresh);
    if(fresh.costSync?.ref && D && !D.demo)sharedCosts=window.UnitkaCostSync.expand(fresh.costSync.ref);
    if(D && !D.demo) {render();toast("Расчёт обновлён из другой вкладки");}
  });
  function protectCosts() {
    if (D && !D.demo && sessionPhrase) return window.UnitkaVault.snapshot(state.costs,state.costHistory,sessionPhrase,decrypt);
  }
  document.addEventListener("unitka-backup-error",()=>toast("Копия цен не сохранена. Проверьте место в браузере."));
  const save = (fromSync=false) => {
    if(D?.demo)return true;
    const stored=ls.get(KEY);
    if(stored) {
      const current=loadState();
      if(pricesOf(current)!==priceRevision) {
        const conflict=pricesOf(state)!==priceRevision;
        Object.assign(state,rules(current),{shareRules:current.shareRules});state.costs=current.costs; state.costHistory=current.costHistory; state.costSync=current.costSync;
        priceRevision=pricesOf(current);
        if(conflict) {
          queueMicrotask(()=>{ render();toast("Цены изменились в другой вкладке. Проверьте последнее значение."); });
          return false;
        }
      }
    }
    const priceChanged=pricesOf(state)!==priceRevision;
    const saved = ls.set(KEY, JSON.stringify(state));
    if(saved) priceRevision=pricesOf(state);
    if (!saved) toast("Не получилось сохранить в браузере");
    if(saved) protectCosts();
    if(saved && priceChanged && !fromSync)costSync.changed();
    return saved;
  };

  // ================= Расшифровка =================
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  async function decrypt(text, phrase) {
    const f = JSON.parse(text);
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(phrase.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64(f.salt), iterations: f.iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(f.iv) }, key, b64(f.data));
    const stream = new Blob([pt]).stream().pipeThrough(new DecompressionStream("gzip"));
    return JSON.parse(await new Response(stream).text());
  }
  let dataTag = "", lastDownload = 0;
  const fileTag = res => res.headers.get("etag") || res.headers.get("last-modified") || "";
  async function fetchEnc(refresh = false) {
    const res = await fetch("data.enc?" + (refresh ? "refresh=" : "") + Date.now(), { cache: "no-store", signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Object.assign(new Error("nofile"), { code: "nofile" });
    const text = await res.text();
    return {text, tag:fileTag(res)};
  }

  // ================= Данные =================
  const F = { date: 0, pid: 1, rev: 2, sold: 3, ret: 4, comm: 5, logi: 6, stor: 7, acc: 8, pen: 9, acq: 10, ads: 11, comp: 12, pay: 13, serviceLogi: 14 };
  const COST_KEYS = ["comm", "logi", "stor", "acc", "pen", "acq", "serviceLogi"];
  let D = null;           // расшифрованные данные
  let sessionPhrase = null;
  const RANGE = { ord: null, fin: null, report: null, finance: null, analyticsSummary: null, analyticsAds: null };
  const DAY = { home: null, fin: null }; // выбранный в календаре день (режим «1 день»); null — по умолчанию
  let IX = null;          // индексы

  function setData(data, keepSelection = false) {
    D = data;
    UNIT = null;
    const prod = new Map(D.products.map((p) => [p.pid, p]));
    const stores = new Map(D.stores.map((s) => [s.id, s]));
    const today = dayStr(new Date(Math.max(Date.parse(D.generatedAt),Date.parse(D.ordersGeneratedAt)||0)));
    const finTos = D.stores.filter((s) => s.finTo).map((s) => s.finTo).sort();
    const minOf = (rows) => rows.reduce((m, r) => (r[0] < m ? r[0] : m), today);
    IX = { credits:window.UnitkaOrderCheck.unlinkedCredits(D,F.acq), wbDefects:window.UnitkaOrderCheck.wbDefects(D), serviceMoves:window.UnitkaOrderCheck.ozonServiceMoves(D), acquiring:window.UnitkaOrderCheck.acquiringMoves(D,F.acq), wbLinked:new Set((D.wbTransfers||[]).map(r=>storeOf(r[1]))), prod, stores, today, finTo: finTos[0] || addDays(today, -1), finToMax: finTos[finTos.length - 1] || addDays(today, -1), ordMin: minOf(D.orders), finMin: minOf(D.fin) };
    if (!keepSelection) {
      if(!D.demo)Object.assign(state.view,{stores:"all",ordScheme:"all",ord:1,ordUnit:"rub"});
      RANGE.ord = null; RANGE.fin = null; RANGE.report = null; RANGE.finance = null; RANGE.analyticsSummary = null; RANGE.analyticsAds = null;
      DAY.home = null; DAY.fin = null; UNIT = null;
    }
  }
  const dayStr = (d) => new Date(d.getTime() + 3 * 3600e3).toISOString().slice(0, 10); // по Москве, как у площадок
  const addDays = (s, n) => new Date(Date.parse(s + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
  const storeOf = (pid) => (pid[0] === "*" ? pid.slice(1) : pid.slice(0, pid.indexOf(":")));
  const storeOk = (pid) => state.view.stores === "all" || storeOf(pid) === state.view.stores;
  // Исторический файл остаётся резервным источником для дат без локальной цены.
  let sharedCosts = null;
  const costSync = window.UnitkaCostSync.connect({
    names,params:rules,clean:cleanRules,
    active:()=>!!(sessionPhrase && D && !D.demo),
    canSeed:()=>!!sharedCosts,
    acceptBase:meta=>{
      if(pricesOf(loadState())===priceRevision){state.costSync=meta;save(true);}
    },
    read:()=>({meta:state.costSync,data:state,fallback:sharedCosts||{costs:{},costHistory:{}}}),
    version:()=>JSON.stringify([state.costSync,window.UnitkaCostSync.flatten(state),rules(state)]),
    open:blob=>decrypt(blob,sessionPhrase),
    seal:text=>window.UnitkaVault.seal(text,sessionPhrase),
    backup:protectCosts, esc:s=>esc(s), rub:v=>rub2(v),
    apply:(values,meta,force)=>{
      const before={...state};
      if(meta.params&&!state.shareRules&&!ls.get(KEY+".beforeRules")&&!ls.set(KEY+".beforeRules",JSON.stringify(rules({...state,shareRules:true}))))return false;
      if(pricesOf(loadState())!==priceRevision)return false;
      const redraw=force || JSON.stringify(rules(state))!==JSON.stringify(meta.params) || JSON.stringify(before.costSync?.paramConflicts)!==JSON.stringify(meta.paramConflicts) || !before.costSync || JSON.stringify(before.costSync.pending)!==JSON.stringify(meta.pending)
        || JSON.stringify([before.costs,before.costHistory])!==JSON.stringify([values.costs,values.costHistory]);
      if(redraw && !force && (document.activeElement?.matches("input:not([type=file]),textarea,select") ||
         [...app.querySelectorAll("form input[type=file],#daily-lite")].some(x=>x.files?.length) || document.querySelector("dialog[open]")))return false;
      Object.assign(state,values,{costSync:meta});
      if(!save(true)){Object.assign(state,before);return false;}
      if(meta.ref)sharedCosts=window.UnitkaCostSync.expand(meta.ref);
      if(redraw){UNIT=null;render();}
      return true;
    }
  });
  async function openShop(phrase) {
    const file = await fetchEnc();
    const data = await decrypt(file.text, phrase);
    dataTag=file.tag;
    lastDownload=Date.now();
    let copy = null;
    try {
      const res = await fetch("costs.enc", {cache:"no-store", signal:AbortSignal.timeout(8000)});
      if (res.ok) {
        const enc = await res.text();
        if (JSON.parse(enc).iter !== 310000) throw Error();
        const obj = await decrypt(enc, phrase);
        if (obj.kind === "unitka-cost-v1" && isoDate(obj.at?.slice(0,10)) && obj.data?.costs && obj.data.costHistory)
          copy = {at:obj.at, costs:cleanCosts(obj.data.costs), costHistory:cleanCostHistory(obj.data.costHistory)};
      }
    } catch { /* Без копии доступны локальные цены. */ }
    sharedCosts = state.costSync?.ref ? window.UnitkaCostSync.expand(state.costSync.ref) : copy;
    setData(data);
    sessionPhrase = phrase;
    costSync.queue(0);
  }
  function copyCost(pid, date, offer) {
    if (!sharedCosts || D.demo) return null;
    return datedCost(sharedCosts.costHistory,pid,date) ?? sharedCosts.costs[offer] ?? null;
  }
  function costFor(pid, date = IX.today, offer = IX.prod.get(pid)?.offerId) {
    return datedCost(state.costHistory, pid, date) ?? state.costs[offer] ?? copyCost(pid,date,offer);
  }

  // Заказы за период: по товарам и по дням
  function aggOrders(from, to) {
    const byP = new Map(), byDay = new Map();
    for (const r of D.orders) {
      if (r[0] < from || r[0] > to || !storeOk(r[1])) continue;
      const p = byP.get(r[1]) || { qty: 0, sum: 0, cq: 0, cs: 0 };
      p.qty += r[2]; p.sum += r[3]; p.cq += r[4]; p.cs += r[5]; byP.set(r[1], p);
      const d = byDay.get(r[0]) || { qty: 0, sum: 0, cq: 0, cs: 0 };
      d.qty += r[2]; d.sum += r[3]; d.cq += r[4]; d.cs += r[5]; byDay.set(r[0], d);
    }
    return { byP, byDay };
  }

  // Финансы за период по товарам. Расходы магазина без артикула («*магазин») делим между его товарами
  // пропорционально выручке за этот же период (принято, как в брифе).
  function aggFin(from, to, { allocate = true } = {}) {
    const byP = new Map(), storeLevel = new Map();
    const blank = () => ({ rev: 0, sold: 0, ret: 0, comm: 0, logi: 0, stor: 0, acc: 0, pen: 0, acq: 0, ads: 0, comp: 0, pay: 0, serviceLogi: 0, shared: 0, cogs: 0, missingCostUnits: 0 });
    for (const r of D.fin) {
      if (r[0] < from || r[0] > to || !storeOk(r[1])) continue;
      const target = r[1][0] === "*" ? storeLevel : byP;
      const a = target.get(r[1]) || blank();
      for (const k in F) if (k !== "date" && k !== "pid") a[k] += r[F[k]] || 0;
      const units = (r[F.sold] || 0) - (r[F.ret] || 0);
      if (units && target === byP) {
        const cost = costFor(r[1], r[0]);
        if (cost == null) a.missingCostUnits += Math.abs(units);
        else a.cogs += cost * units;
      }
      target.set(r[1], a);
    }
    const leftovers = [];
    for (const [sid, s] of storeLevel) {
      const storeId = sid.slice(1);
      const items = [...byP.entries()].filter(([pid]) => storeOf(pid) === storeId);
      const rev = items.reduce((t, [, a]) => t + Math.max(0, a.rev), 0);
      if (!allocate || rev <= 0) { leftovers.push({ storeId, ...s }); continue; }
      for (const [, a] of items) {
        const share = Math.max(0, a.rev) / rev;
        for (const k of ["comm", "logi", "stor", "acc", "pen", "acq", "ads", "comp", "pay", "rev", "serviceLogi"]) {
          const add = s[k] * share; a[k] += add;
          if (k !== "pay" && k !== "rev" && k !== "comp") a.shared += add;
        }
      }
    }
    return { byP, leftovers };
  }

  const internalFromReport = (a) => a.stor + a.acc + a.pen + a.acq + a.serviceLogi;

  // Прибыль по одной строке (товар за период)
  function calc(pid, a, date = IX.today) {
    const p = IX.prod.get(pid) || { pid, name: pid, offerId: "", store: storeOf(pid), mp: "" };
    const units = a.sold - a.ret;
    const currentCost = costFor(pid, date);
    const missingCostUnits = a.missingCostUnits ?? (pid[0] !== "*" && currentCost == null ? Math.abs(units) : 0);
    const cogs = a.cogs ?? (currentCost ?? 0) * units;
    const cost = !missingCostUnits && units && a.cogs != null ? cogs / units : currentCost;
    const hasCost = !missingCostUnits && cost != null;
    const ownCosts = pid[0] === "*" ? 0 : cleanMoney(state.internal) * units; // свои расходы на 1 шт × выкуплено
    const mpCost = COST_KEYS.reduce((t, k) => t + a[k], 0) - a.comp;
    const pre = a.rev - mpCost - a.ads - cogs - ownCosts;
    // НДС сидит внутри цены: при ставке 5% это 5/105 выручки. Доходы для УСН считаются без НДС.
    const vat = Math.max(0, a.rev) * vatShare();
    const rate = taxRate();
    const tax = rate ? (state.tax.base === "profit" ? Math.max(0, pre - vat) * rate : Math.max(0, a.rev - vat) * rate) : 0;
    const profit = pre - vat - tax;
    const margin = a.rev > 0 ? profit / a.rev : null;            // рентабельность (как в LiteStat): прибыль после НДС и налога ÷ выручка
    const roi = hasCost && cogs > 0 ? profit / cogs : null;       // ROI: прибыль после НДС и налога ÷ себестоимость
    const drr = a.rev > 0 ? a.ads / a.rev : null;
    const flags = [];
    if (!hasCost && (missingCostUnits || units > 0 || a.rev > 0)) flags.push("none");
    if (hasCost && profit < 0) flags.push("loss");
    if (hasCost && profit >= 0 && margin != null && margin * 100 < state.thresholds.margin) flags.push("low");
    if (drr != null && drr * 100 > state.thresholds.drr) flags.push("drr");
    if (a.ads > 0 && units <= 0) flags.push("adsnosale");
    return Object.assign({}, a, { pid, p, cost: hasCost ? cost : null, units, cogs, missingCostUnits, internal: internalFromReport(a), ownCosts, mpCost, vat, tax, profit, margin, roi, drr, flags });
  }
  function vatShare() { const v = cleanVat(state.vat); return v ? v / (100 + v) : 0; }
  function taxRate() { const r = Number(state.tax.rate); return state.tax.rate == null || !isFinite(r) || r <= 0 ? 0 : r / 100; }

  function stockOf(pid) { const s = D.stocks?.[pid]; return s ? s.fbo + s.fbs : null; }
  function storeHasStocks(id) { return Object.keys(D.stocks || {}).some((k) => k.startsWith(id + ":")); }

  // ================= Форматирование =================
  const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const signed = (s) => (s.startsWith("-") ? (/^-[0\s, ]+$/.test(s) ? s.slice(1) : "−" + s.slice(1)) : s);
  const rub = (v) => (v == null || !isFinite(v) ? "—" : signed(nf0.format(Math.round(v))) + " ₽");
  const pct = (v) => (v == null || !isFinite(v) ? "—" : signed(nf1.format(v * 100)) + "%");
  const rub2 = (v) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(v) + " ₽"; // копейки, для мелких сумм
  const int = (v) => (v == null || !isFinite(v) ? "—" : signed(nf0.format(Math.round(v))));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const dm = (s) => (s ? s.slice(8, 10) + "." + s.slice(5, 7) : "—");
  const dmy = (s) => (s ? dm(s) + "." + s.slice(0, 4) : "—");
  const plural = (n, a, b, c) => { const m = Math.abs(n) % 100, k = m % 10; return m > 10 && m < 20 ? c : k > 1 && k < 5 ? b : k === 1 ? a : c; };
  const mpName = (mp) => (mp === "wb" ? "WB" : mp === "ozon" ? "Ozon" : "");
  const chip = (mp) => (mp ? `<span class="chip ${mp}">${mpName(mp)}</span>` : "");
  const storeName = (id) => IX.stores.get(id)?.name || id;
  const signCls = (v) => (v < 0 ? "num-loss" : "num-profit");
  const FLAG = { loss: ["🔴", "в минусе"], low: ["🟡", "рентабельность ниже порога"], drr: ["🟠", "ДРР выше порога"], none: ["⚪", "нет себестоимости"], adsnosale: ["📣", "реклама без выкупов"] };
  const flagIcons = (c) => c.flags.map((f) => `<span title="${FLAG[f][1]}" aria-label="${FLAG[f][1]}">${FLAG[f][0]}</span>`).join("");
  const delta = (cur, prev) => {
    if (!prev) return "";
    const d = (cur - prev) / prev;
    if (Math.round(d * 100) === 0) return `<span class="delta">0%</span>`;
    return `<span class="delta ${d >= 0 ? "up" : "down"}">${d >= 0 ? "+" : "−"}${nf0.format(Math.abs(d * 100))}%</span>`;
  };
  function thumb(p, big) {
    const label = esc((p.name || "?").replace(/^Демо\s+/, "").slice(0, 2));
    const img = p.photo ? `<img src="${esc(p.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : "";
    return `<span class="thumb${big ? " big" : ""}" aria-hidden="true">${label}${img}</span>`;
  }

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2800);
  }
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const csvCell = (v) => (typeof v === "number" ? String(Math.round(v * 100) / 100).replace(".", ",") : `"${String(v ?? "").replace(/"/g, '""')}"`);
  const csv = (rows) => "﻿" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
  const todayIso = () => new Date().toISOString().slice(0, 10);

  // ================= Маршруты =================
  const app = document.getElementById("app");
  const nav = document.getElementById("nav");
  function route() {
    const h = location.hash.replace(/^#\/?/, "");
    const [path, qs] = h.split("?");
    return { parts: path.split("/").filter(Boolean), q: new URLSearchParams(qs || "") };
  }
  function render() {
    if (!D) { nav.hidden = true; return renderLock(); }
    protectCosts();
    nav.hidden = false;
    const { parts, q } = route();
    const page = parts[0] || "orders";
    const activeNav = { orders: "analytics", rnp: "analytics", item: "finance", profit: "finance", report: "finance" }[page] || page;
    nav.querySelectorAll("a").forEach((a) => {
      const active = a.dataset.nav === activeNav;
      a.classList.toggle("on", active);
      if (active) a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    });
    const fn = { home: renderHome, orders: renderOrders, products: renderProducts, profit: renderProfit, item: renderItem,
      analytics: renderAnalytics, report: renderReport, finance: renderFinance, rnp: renderRnp, settings: renderSettings }[page] || renderHome;
    fn(parts, q);
    showSyncState();
    if(!D.demo && (page==="orders" || page==="analytics" || page==="home")){
      const label=document.createElement("a");
      label.href="#/settings";label.className="cost-status muted small";
      const field=document.createElement("span");field.setAttribute("data-sync-status","");
      field.textContent=costSync.status();label.append(field);
      const target=app.querySelector(".day-total,.inventory,.order-sync");
      if(target)target.after(label);
    }
  }
  window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });

  // ================= Экран «Фраза» =================
  let lockMsg = "";
  function renderLock() {
    const isFile = location.protocol === "file:";
    app.innerHTML = `
      <section class="lock">
        <h1>Юнитка — прибыль WB и Ozon</h1>
        <p class="muted">Цифры магазинов лежат в зашифрованном файле. Введите фразу-расшифровку — она есть только у вас.</p>
        <form id="lock-form" autocomplete="off">
          <div class="field"><label for="phrase">Фраза</label>
            <input id="phrase" class="secret" type="text" lang="ru" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required minlength="4" placeholder="4–5 слов через пробел"></div>
          <label class="check"><input type="checkbox" id="show-phrase"> Показать фразу</label>
          <label class="check"><input type="checkbox" id="remember" checked> Запомнить на этом устройстве</label>
          <p class="err" role="alert">${esc(lockMsg)}</p>
          <button class="btn primary wide" type="submit">Открыть</button>
        </form>
        ${isFile ? `<p class="muted small">Приложение открыто как файл с компьютера — настоящие данные отсюда не загрузятся. Они появятся по ссылке GitHub Pages.</p>` : ""}
        <div class="lock-demo">
          <p class="muted small">Хотите посмотреть, как всё устроено?</p>
          <button class="btn" data-act="demo">Открыть на выдуманных товарах</button>
        </div>
      </section>
      <div class="pub-lock">${pubPanel()}</div>`;
    // Поле обычное текстовое (не «пароль»): в поле пароля iPhone и Android дают только латиницу.
    // Точки вместо букв рисует CSS-класс .secret; галочка «Показать фразу» его снимает.
    app.querySelector("#show-phrase").addEventListener("change", (e) => {
      app.querySelector("#phrase").classList.toggle("secret", !e.target.checked);
    });
    app.querySelector("#lock-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const phrase = app.querySelector("#phrase").value.trim();
      const remember = app.querySelector("#remember").checked;
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true; btn.textContent = "Открываю…";
      try {
        await openShop(phrase);
        if (remember) ls.set(PHRASE_KEY, phrase); else ls.del(PHRASE_KEY);
        lockMsg = ""; if (!location.hash) location.hash = "#/"; render();
      } catch (err) {
        lockMsg = err.code === "nofile" || err instanceof TypeError ? "Файл с данными не найден. Робот ещё не запускался или страница открыта без интернета." : "Не подходит";
        render();
      }
    });
  }
  async function openDemo() {
    try {
      const sample=await decrypt(window.UNITKA_DEMO, window.UNITKA_DEMO_PHRASE);
      costSync.reset();
      state=JSON.parse(JSON.stringify(DEFAULTS));
      setData(sample);
      sessionPhrase = null;
      location.hash = "#/"; render(); toast("Открыты выдуманные товары");
    } catch (e) { toast("Не получилось открыть выдуманные данные"); }
  }

  let lastOrderCheck=0, checkingOrders=false;
  const ekbStamp = new Intl.DateTimeFormat("ru-RU", {timeZone:"Asia/Yekaterinburg",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
  function orderStatus(stores) {
    if (D.demo) return "";
    const dates=stores.map(orderSnapshot).map(t=>Date.parse(t)).filter(Number.isFinite);
    const oldest=dates.length?Math.min(...dates):null;
    const label=oldest ? ekbStamp.format(new Date(oldest))+" Екб" : "нет выгрузки";
    const note=dates.length<stores.length ? " · не все магазины" : new Set(dates).size>1 ? " · самый ранний сбор" : "";
    return `<div class="order-sync"><span>Сбор заказов · ${label}${note}</span><button type="button" class="btn" data-act="orders-refresh">Проверить обновление</button></div>`;
  }
  function canAutoUpdate(){
    const [page="orders",part]=route().parts;
    return !document.hidden && navigator.onLine && D && !D.demo && sessionPhrase &&
      (["orders","home","rnp"].includes(page) || (page==="analytics" && !["stock","products"].includes(part))) &&
      !document.querySelector("dialog[open],.lite-check[open],#rnp-reports[open],#rnp-filter-form[data-edited]") &&
      !document.activeElement?.matches("input,textarea,select,[contenteditable]");
  }
  function checkWhenVisible(){
    showSyncState();
    if(canAutoUpdate() && Date.now()-lastOrderCheck>=3000)refreshOrders(null);
  }
  document.addEventListener("visibilitychange",checkWhenVisible);
  for(const event of ["pageshow","online","focus","hashchange"])window.addEventListener(event,checkWhenVisible);
  window.setInterval(checkWhenVisible,30000);
  async function refreshOrders(button) {
    const phrase = sessionPhrase, current = D;
    if (!phrase || checkingOrders) return;
    if(!navigator.onLine){if(button)toast("Нет сети. Показаны сохранённые данные");return}
    checkingOrders=true;
    lastOrderCheck=Date.now();
    const page=location.hash;
    const valid=()=>D===current && page===location.hash && phrase===sessionPhrase && (button || canAutoUpdate());
    if(button) {button.disabled=true;button.textContent="Проверяю…";}
    try {
      if(!button && dataTag && Date.now()-lastDownload<15*60000){
        const info=await fetch("data.enc?check="+Date.now(),{method:"HEAD",cache:"no-store",signal:AbortSignal.timeout(10000)});
        if(!valid())return;
        if(info.ok && fileTag(info)===dataTag){syncFailed=false;return;}
      }
      const file=await fetchEnc(true);
      if(!valid())return;
      const data = await decrypt(file.text, phrase);
      if(!valid())return;
      const latest=s=>Math.max(Date.parse(s.publishedAt)||0,Date.parse(s.servicesGeneratedAt)||0,Date.parse(s.ordersGeneratedAt)||0,Date.parse(s.generatedAt)||0);
      if (latest(data) < latest(current)) throw Error("Older snapshot");
      syncFailed=false;
      dataTag=file.tag;
      lastDownload=Date.now();
      if (latest(data) > latest(current)) {
        const pos=[...app.querySelectorAll(".rnp-scroll,.order-list-scroll")].map(el=>[el.scrollLeft,el.scrollTop]);
        const query=app.querySelector("#order-list input[type=search]")?.value;
        const shopsOpen=app.querySelector(".today-shops")?.open;
        setData(data, true);
        render();
        const search=app.querySelector("#order-list input[type=search]");
        if(query && search){search.value=query;search.dispatchEvent(new Event("input"));}
        if(shopsOpen && app.querySelector(".today-shops"))app.querySelector(".today-shops").open=true;
        app.querySelectorAll(".rnp-scroll,.order-list-scroll").forEach((el,i)=>{if(pos[i])el.scrollTo(...pos[i])});
        toast("Заказы и расчёт прибыли обновлены");
      } else if(button) {
        toast("Более свежей выгрузки пока нет");
      }
    } catch {
      if(D===current)syncFailed=true;
      if (button && D === current) toast("Не удалось проверить обновление. Показаны сохранённые данные");
    } finally {
      checkingOrders=false;
      showSyncState();
      if(button) {button.disabled=false;button.textContent="Проверить обновление";}
    }
  }

  // ================= Открытые данные: курсы ЦБ и новости (data.json) =================
  // Файл обновляет задание GitHub «Открытые данные» (fetch.py) дважды в день. Он публичный, без шифрования.
  let PUB = null, PUB_ERR = false;
  async function loadPub() {
    try {
      const r = await fetch("data.json?" + Date.now(), { cache: "no-store" });
      if (!r.ok) throw new Error(r.status);
      PUB = await r.json(); PUB_ERR = false;
    } catch (e) { PUB_ERR = true; }
    const el = document.getElementById("pub");
    if (el) el.outerHTML = pubPanel();
  }
  const whenEkb = (iso) => (iso ? `${dmy(iso.slice(0, 10))} в ${iso.slice(11, 16)}` : "—");
  const nf2 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function pubPanel() {
    if (!PUB) {
      const msg = PUB_ERR
        ? "Не получилось загрузить курсы и новости — нет интернета или файл ещё не создан. Остальная Юнитка работает как обычно."
        : "Загружаю курсы и новости…";
      return `<section class="panel pub" id="pub"><h2>Курсы и новости</h2><p class="muted small">${msg}</p></section>`;
    }
    const r = PUB.rates, n = PUB.news;
    const rates = r ? `<div class="pub-rates">${r.items.map((x) => {
      const ch = x.change, arrow = ch > 0 ? "▲" : ch < 0 ? "▼" : "•";
      return `<div><div class="k">${esc(x.name)}</div><div class="v">${nf2.format(x.value)} ₽</div><div class="s ${ch > 0 ? "num-loss" : ch < 0 ? "num-profit" : "muted"}">${arrow} ${nf2.format(Math.abs(ch))} за день</div></div>`;
    }).join("")}</div><p class="muted small">Курс ЦБ на ${dmy(r.date)}. Рост юаня/доллара — закупка в рублях дорожает.</p>` : "";
    const news = n ? n.groups.map((g) => `<h3>${chip(g.mp)} новости для продавцов</h3><ul class="pub-news">${g.items.map((it) =>
      `<li><a href="${esc(it.link)}" target="_blank" rel="noopener">${esc(it.title)}</a><span class="muted small">${esc(it.source)}${it.date ? " · " + dm(it.date.slice(0, 10)) : ""}</span></li>`).join("")}</ul>`).join("") : "";
    return `<section class="panel pub" id="pub">
      <h2>Курсы и новости</h2>
      <p class="updated">Обновлено ${whenEkb(PUB.updated_at)} (Екб)${PUB_ERR ? " · сейчас без связи, показаны сохранённые" : ""}</p>
      ${rates}${news}
      <p class="muted small">Источники: ЦБ РФ, Google Новости. Обновляется само в 08:00 и 14:00 по Екатеринбургу.</p>
    </section>`;
  }

  // ================= Общие блоки =================
  function storeChips() {
    const cur = state.view.stores;
    const btn = (id, label, mp) => `<button data-act="store" data-v="${esc(id)}" aria-pressed="${cur === id}">${mp ? chip(mp) : ""}${esc(label)}</button>`;
    return `<div class="seg scroll store-chips" role="group" aria-label="Магазин">${btn("all", "Все магазины")}${D.stores.map((s) => btn(s.id, s.name, s.mp)).join("")}</div>
      <label class="field store-select">Магазин<select data-store-select>
        <option value="all"${cur === "all" ? " selected" : ""}>Все магазины</option>
        ${D.stores.map((s) => `<option value="${esc(s.id)}"${cur === s.id ? " selected" : ""}>${mpName(s.mp)} · ${esc(s.name)}</option>`).join("")}
      </select></label>`;
  }
  function seg(act, opts, cur, label) {
    return `<div class="seg" role="group" aria-label="${esc(label || "")}">${opts.map(([v, l]) => `<button type="button" data-act="${act}" data-v="${v}" aria-pressed="${String(cur) === String(v)}">${l}</button>`).join("")}</div>`;
  }
  const ANALYTICS_LINKS = [
    ["summary", "#/analytics", "Сводка"],
    ["stock", "#/analytics/stock", "Склад МП"],
    ["ads", "#/analytics/ads", "Реклама"],
    ["orders", "#/orders", "Заказы"],
    ["products", "#/analytics/products", "Данные по товарам"],
    ["rnp", "#/rnp", "РНП"]
  ];
  const FINANCE_LINKS = [
    ["summary", "#/finance/summary", "Сводка"],
    ["history", "#/finance/history", "История"],
    ["report", "#/report", "Отчёт маркетплейса"],
    ["journal", "#/finance/operations", "Расходы и доходы"],
    ["finance", "#/finance", "PnL · Прибыли и убытки"],
    ["product", "#/profit", "Отчёт по товару"]
  ];
  function sectionHeading(section, active) {
    const links = section === "analytics" ? ANALYTICS_LINKS : FINANCE_LINKS;
    const label = section === "analytics" ? "Разделы аналитики" : "Разделы финансов";
    const heading = section === "analytics" ? "Аналитика" : "Финансы";
    return `<div class="section-heading${active === "orders" ? " orders-section" : ""}"><h1>${heading}</h1>
      <nav class="section-tabs" aria-label="${label}">${links.map(([page, href, title]) =>
        `<a href="${href}"${page === active ? ' aria-current="page"' : ""}>${title}</a>`).join("")}</nav>
    </div>`;
  }
  function demoNote() { return D.demo ? `<div class="demo-note">Выдуманные товары для проверки — это не ваши цифры. <button class="link" data-act="lock">Выйти</button></div>` : ""; }

  // ================= Выбор дня (режим «1 день») =================
  function dayPicker(kind, day, min, max, shortcuts = true) {
    return `<div class="day-pick" role="group" aria-label="Выбор дня">
      <button class="btn" data-act="day-step" data-v="${kind}" data-step="-1" ${day <= min ? "disabled" : ""} aria-label="Предыдущий день">←</button>
      <input type="date" data-day="${kind}" value="${day}" min="${min}" max="${max}" aria-label="День">
      <button class="btn" data-act="day-step" data-v="${kind}" data-step="1" ${day >= max ? "disabled" : ""} aria-label="Следующий день">→</button>
      ${shortcuts ? `<button class="btn" data-act="day-set" data-v="${kind}" data-day="${addDays(IX.today, -1)}">Вчера</button>
      <button class="btn" data-act="day-set" data-v="${kind}" data-day="${IX.today}">Сегодня</button>` : ""}
    </div>`;
  }
  const clampDay = (d, min, max) => (d < min ? min : d > max ? max : d);
  const calendarToday = () => D.demo ? IX.today : dayStr(new Date());
  const orderSnapshot = (store) => Object.hasOwn(store, "ordersUpdatedAt") ? store.ordersUpdatedAt : store.updatedAt;
  const orderIssue = (store) => store.orderWarnings
    ? store.orderWarnings.some((warning) => /^(Заказы|Данные не обновились)/.test(warning))
    : store.warnings?.some((warning) => /^(Заказы|Показаны прошлые данные)/.test(warning));
  function quickDays(from, to) {
    const today = calendarToday();
    return `<div class="seg period-quick" role="group" aria-label="Быстрый выбор дня">
      ${[[today, "Сегодня"], [addDays(today, -1), "Вчера"]].map(([date, label]) =>
        `<button type="button" data-quick-date="${date}" aria-pressed="${date === from && date === to}">${label}</button>`).join("")}
    </div>`;
  }
  function rangePicker(kind, from, to, min, presets = "") {
    const today = calendarToday();
    const earliest = min < addDays(today, -1) ? min : addDays(today, -1);
    from = clampDay(from, earliest, today);
    to = clampDay(to, earliest, today);
    return `<form class="period-range" data-period-range="${kind}" aria-label="Выбор периода">
      ${quickDays(from, to)}
      ${presets ? `<div class="orders-presets">${presets}</div>` : ""}
      <button type="button" class="period-calendar btn" data-calendar aria-haspopup="dialog">Период · ${from === to ? dmy(from) : dmy(from)+" → "+dmy(to)} ▾</button>
      <input type="hidden" name="from" min="${earliest}" max="${today}" value="${from}">
      <input type="hidden" name="to" value="${to}">
      <span role="alert" hidden>Проверьте границы периода</span>
    </form>`;
  }
  function customPeriod(kind) {
    const range = RANGE[kind];
    if (!range) return null;
    return { ...range, n: Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86400e3) + 1 };
  }
  // Какие магазины ещё не прислали отчёт за этот день (WB — раз в неделю)
  function noReportNote(day, orders = false) {
    const late = D.stores.filter((st) => (state.view.stores === "all" || state.view.stores === st.id) && (!st.finTo || st.finTo < day));
    return late.length ? `<p class="banner small">Отчётов за ${dmy(day)} пока нет: ${late.map((st) => `${esc(st.name)} (отчёты по ${dm(st.finTo)})`).join(", ")}. ${orders ? "Расходы из этих отчётов за день ещё не вошли." : "Их цифры за этот день не вошли."}</p>` : "";
  }
  const afterTaxNote = () => (taxRate() || vatShare() ? `<p class="muted small">Рентабельность и ROI посчитаны от прибыли после ${[vatShare() ? `НДС ${state.vat}%` : "", taxRate() ? `налога ${state.tax.rate}%` : ""].filter(Boolean).join(" и ")}.</p>` : "");

  function renderAnalytics(parts, q) {
    if (parts[1] === "stock") {
      const view=q.get("view");
      if (!["supply","storage","sale"].includes(view)) return renderProducts(parts,q);
      app.innerHTML=demoNote()+sectionHeading("analytics","stock")+storeChips()+window.Stock94.nav(view)+'<div id="stock94"></div>';
      window.Stock94.mount({root:app.querySelector("#stock94"),view,D,IX,reportStores,ordRows,aggFin,addDays,calc,orderIssue,storeOk,
        today:calendarToday(),esc,chip,thumb,storeName,rub2,int,dm,dmy,toast,csv,download,decrypt,phrase:sessionPhrase}).catch(()=>{
          const target=app.querySelector("#stock94");if(target)target.textContent="Не удалось открыть расчёт склада. Обновите страницу.";
      });
      return;
    }
    if (parts[1] === "products") return renderProfit(parts, q);
    if (parts[1] === "ads") return renderAnalyticsAds();
    renderAnalyticsSummary();
  }
  function stockSummary(stores) {
    const keys = ["fbo", "fbs", "toClient", "fromClient"];
    const buckets = keys.map(() => ({ qty: 0, cost: 0, retail: 0, seen: 0, gaps: 0, noCost: 0, noPrice: 0 }));
    const dates = new Set(), warnings = [], gaps = [];
    const selected = new Map(stores.map(s => [s.id, s]));
    for (const store of stores) {
      if (!storeHasStocks(store.id)) warnings.push(esc(store.name) + " — нет остатков");
      else {
        if (store.updatedAt) dates.add(ekbStamp.format(new Date(store.updatedAt))+" Екб");
        if (store.stockPartial || store.warnings?.some(w => /^Остатки.*WB:/.test(w)))
          warnings.push(esc(store.name) + " — неполные остатки");
      }
    }
    for (const [pid, stock] of Object.entries(D.stocks || {})) {
      const store = selected.get(storeOf(pid));
      if (!store) continue;
      const price = IX.prod.get(pid)?.price;
      const cost = costFor(pid, store.updatedAt ? dayStr(new Date(store.updatedAt)) : IX.today);
      const units = keys.reduce((n,k)=>n+(Number.isFinite(stock?.[k])?stock[k]:0),0);
      if (units > 0 && (!Number.isFinite(cost) || !(price > 0))) {
        const product = IX.prod.get(pid);
        const reason = [!Number.isFinite(cost) && "себестоимости", !(price > 0) && "цены"].filter(Boolean).join(" и ");
        gaps.push(`<p>${esc(store.name)} · <a href="#/item/${encodeURIComponent(pid)}">${esc(String(product?.offerId || product?.sku || pid))}</a> · ${int(units)} шт. без ${reason}</p>`);
      }
      keys.forEach((key, i) => {
        const b = buckets[i], n = stock?.[key];
        if (!Number.isFinite(n)) { b.gaps++; return; }
        b.seen++;
        b.qty += n;
        if (Number.isFinite(cost)) b.cost += n * cost;
        else b.noCost += n;
        if (Number.isFinite(price) && price > 0) b.retail += n * price;
        else b.noPrice += n;
      });
    }
    const sum = rows => Object.fromEntries(Object.keys(buckets[0]).map(k =>
      [k, rows.reduce((v, b) => v + b[k], 0)]));
    const total = sum(buckets);
    if (!total.seen) return '<p class="banner small">Нет данных для оценки остатков и товаров в пути.</p>';
    const row = (label, b, cls = "") => {
      const money = (amount, missing) => !b.seen || (missing && missing === b.qty) ? "—" :
        rub2(amount) + (missing || b.gaps ? "*" : "");
      return `<div class="inv-row ${cls}"><span>${label}</span>
        <span>${b.seen ? int(b.qty) + " шт." + (b.gaps ? "*" : "") : "—"}</span>
        <span>${money(b.cost,b.noCost)}</span><span>${money(b.retail,b.noPrice)}</span></div>`;
    };
    if (total.gaps) warnings.push("Часть количеств неизвестна");
    if (total.noCost) warnings.push("Без себестоимости " + int(total.noCost) + " шт.");
    if (total.noPrice) warnings.push("Без цены " + int(total.noPrice) + " шт.");
    return `<section class="finance-section inventory">
      <div class="finance-section-head"><h2>Остатки и товары в пути</h2>
      <span class="muted small">Последние данные · ${[...dates].join(" / ") || "дата неизвестна"}</span></div>
      <div class="inv-row inv-label"><span>Где товар</span><span>Количество</span><span>Себестоимость</span><span>Розница</span></div>
      ${row("На складах", sum(buckets.slice(0,2)), "inv-group")}
      ${row("FBO / FBW", buckets[0])}${row("FBS", buckets[1])}
      ${row("В пути", sum(buckets.slice(2)), "inv-group")}
      ${row("К покупателям", buckets[2])}${row("От покупателей", buckets[3])}
      ${row("Всего", total, "inv-total")}
      ${warnings.length ? `<p class="banner small">По доступным данным. ${warnings.join(" · ")}<br>* Неполная оценка. Прочерк — нет данных.</p>` : ""}
      ${gaps.length ? `<details class="inv-gaps"><summary>Не хватает цен или себестоимости · ${gaps.length} арт.</summary>${gaps.join("")}</details>` : ""}
      <p class="muted small">Розница рассчитана по цене продавца в карточке. ${stores.some(s => s.mp === "ozon") ? "По Ozon в пути учтены только отправления FBO." : ""}</p>
    </section>`;
  }

  function renderAnalyticsSummary() {
    const preset = [7, 14, 28].includes(state.view.analyticsSummary) ? state.view.analyticsSummary : 14;
    const today = calendarToday();
    const { n, from, to } = customPeriod("analyticsSummary") || { n: preset, from: addDays(today, 1 - preset), to: today };
    const { rows, T, pending } = ordPeriod(from, to, "all");
    const current = aggOrders(from, to);
    const stores = reportStores();
    const hasOrders = rows.length > 0 || stores.some((s) => orderSnapshot(s) &&
      dayStr(new Date(orderSnapshot(s))) >= from && !orderIssue(s));
    const unavailable = stores.filter((s) => !orderSnapshot(s) || dayStr(new Date(orderSnapshot(s))) < to || orderIssue(s));
    const adsIncomplete = pending.size > 0 || !allOrderAdsCovered(orderAdsCoverage(from, to, pending));
    const issues = [
      T.unpriced > 0 && `Для ${int(T.unpriced)} шт. заказов отсутствует цена.`,
      rows.some((r) => r.noCost || r.noHist) && "Для части товаров не хватает себестоимости или истории расходов.",
      !Number.isFinite(state.tax.rate) && "Налог не задан.",
      adsIncomplete && "Данные по рекламным расходам за период неполные."
    ].filter(Boolean);
    app.innerHTML = `${demoNote()}
      ${sectionHeading("analytics", "summary")}
      ${orderStatus(reportStores())}
      <div class="finance-filters">
        <div class="finance-filter-line">${storeChips()}${seg("analyticsSummary", [[7, "7 дней"], [14, "14 дней"], [28, "28 дней"]], RANGE.analyticsSummary ? "custom" : preset, "Период")}</div>
        ${rangePicker("analyticsSummary", from, to, IX.ordMin)}
        <p class="muted small finance-coverage">${dmy(from)} — ${dmy(to)} · По датам оформления заказов</p>
      </div>
      ${metricCards([
        ["Заказано без отмен", hasOrders && (T.qty === 0 || T.unpriced < T.qty) ? rub2(T.sum) : "—"],
        ["Прогноз прибыли", T.qty > 0 ? rub2(T.profit) : "—", true, T.profit],
        ["Рентабельность по заказам", pct(T.rent)],
        [adsIncomplete && T.ads ? "ДРР заказов · оценка" : "ДРР по заказам", pct((adsIncomplete && !T.ads) || T.unpriced ? null : T.drr)]
      ])}
      ${unavailable.length ? `<p class="banner small">Данные о заказах по ${dmy(to)} доступны не полностью · ${unavailable.map((s) => esc(s.name)).join(", ")}.</p>` : ""}
      ${issues.length ? `<p class="banner small">${issues.join(" ")}</p>` : ""}
      ${stockSummary(stores)}
      <section class="finance-section">
        <div class="finance-section-head"><h2>Заказы ${n === 1 ? "по часам" : "по дням"}</h2><a href="#/orders" class="btn">Открыть заказы</a></div>
        ${hasOrders ? `${n === 1 ? barChart(Array.from({ length: 24 }, (_, h) => h), ordByTime(from, to, "all", true).sum, null,
          (h) => `${String(h).padStart(2, "0")}ч`, rub, "Заказы по часам") : ordersChart(current.byDay, null, from, to, n)}
          <p class="muted small finance-note">${int(T.qty)} шт. без отмен · ${int(T.cq)} шт. отменено · ${int(T.covered)} шт. уже связаны с отчётами.</p>` :
          '<p class="muted small finance-note">За этот период данные о заказах недоступны.</p>'}
      </section>`;
  }

  function renderAnalyticsAds() {
    const lastDay = addDays(IX.today, -1);
    const { from, to } = RANGE.analyticsAds || { from: addDays(lastDay, -13), to: lastDay };
    const stores = reportStores();
    const ozonStores = stores.filter((s) => s.mp === "ozon");
    const imports = D.demo ? {} : state.ozonPerformance;
    const performance = new Map(ozonStores.map((s) => [s.id, Object.entries(imports[s.id] ?? {})
      .filter(([date]) => date >= from && date <= to)]));
    const dates = [...(D.ads || []).map((row) => row[0]), ...ozonStores.flatMap((s) => Object.keys(imports[s.id] ?? {}))];
    const earliest = dates.reduce((min, date) => date < min ? date : min, IX.finMin);
    const periodDays = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    const withoutPerformance = stores.filter((s) => s.mp === "ozon" && s.warnings?.some((warning) =>
      warning.includes("не подключён Performance API")) && !performance.get(s.id)?.length);
    const group = new Map(stores.map((s) => [s.id, { spend: 0, impressions: 0, clicks: 0, orders: null, hasSpend: false, hasTraffic: false }]));
    for (const [day, pid, spend, impressions, clicks, orders] of D.ads || []) {
      const row = group.get(storeOf(pid));
      if (!row || IX.stores.get(storeOf(pid))?.mp !== "wb" || day < from || day > to) continue;
      if (Number.isFinite(spend)) { row.spend += spend; row.hasSpend = true; }
      if (Number.isFinite(impressions) && Number.isFinite(clicks)) {
        row.impressions += impressions; row.clicks += clicks; row.hasTraffic = true;
      }
      if (Number.isFinite(orders)) row.orders = (row.orders ?? 0) + orders;
    }
    const costs=new Map();
    for(const fin of D.fin) {
      const pid=fin[F.pid], day=fin[F.date], id=storeOf(pid);
      if(!performance.has(id)||day<from||day>to||!fin[F.ads])continue;
      const k=day+"|"+pid;
      costs.set(k,{ads:(costs.get(k)?.ads||0)+fin[F.ads]});
    }
    const {fallback}=window.UnitkaOrderCheck.pendingAds(ozonStores,costs,D.funnel,imports,from,to);
    for(const [k,ads] of fallback)costs.set(k,{ads});
    for(const [k,c] of costs) {
      const row=group.get(storeOf(k.slice(11)));
      row.spend+=c.ads;
      row.hasSpend=true;
    }
    for(const [day,pid,m] of D.funnel||[]) {
      if(!pid.startsWith("*")||!Number.isFinite(m.perfSpend)||day<from||day>to)continue;
      const daily=performance.get(storeOf(pid));
      if(!daily)continue;
      const index=daily.findIndex(([d])=>d===day);
      daily.splice(index<0?daily.length:index,index<0?0:1,[day,{spend:m.perfSpend,views:m.perfViews,clicks:m.perfClicks,orders:m.perfOrders}]);
    }
    app.innerHTML = `${demoNote()}
      ${sectionHeading("analytics", "ads")}
      ${orderStatus(reportStores())}
      <div class="head-row"><h2>Реклама</h2></div>
      <div class="finance-filters">
        <div class="finance-filter-line">${storeChips()}</div>
        ${rangePicker("analyticsAds", from, to, earliest < from ? earliest : from)}
      </div>
      ${withoutPerformance.length ? `<p class="banner small">Рекламный API Ozon Performance не подключён ·
        ${withoutPerformance.map((s) => esc(s.name)).join(", ")}. Расходы появятся по мере поступления финансовых начислений.</p>` : ""}
      <section class="finance-section">
        <div class="finance-section-head"><h2>Расходы по магазинам</h2></div>
        <div class="tbl-wrap finance-scroll" role="region" aria-label="Реклама по магазинам" tabindex="0">
          <table class="report finance-table overview-table">
            <thead><tr>${["Магазин", "Расход", "Показы", "Клики", "CTR", "Заказы", "Покрытие периода"].map((label) => `<th scope="col">${label}</th>`).join("")}</tr></thead>
            <tbody>${stores.map((s) => {
              const daily = performance.get(s.id);
              const row = group.get(s.id);
              if (daily?.length) {
                const sum = daily.reduce((total, [, row]) => ({
                  spend: total.spend + row.spend, views: total.views + row.views, clicks: total.clicks + row.clicks, orders: total.orders + row.orders
                }), { spend: 0, views: 0, clicks: 0, orders: 0 });
                return `<tr><th scope="row">${chip(s.mp)} ${esc(s.name)} <span class="muted small">Ozon Performance</span></th>
                  <td>${rub2(row.spend)}</td><td>${int(sum.views)}</td><td>${int(sum.clicks)}</td>
                  <td>${pct(sum.views > 0 ? sum.clicks / sum.views : null)}</td><td>${int(sum.orders)}</td>
                  <td>Performance · ${daily.length} из ${periodDays} дн.</td></tr>`;
              }
              const wb = s.mp === "wb";
              const updated = s.updatedAt && dayStr(new Date(s.updatedAt));
              const first = wb ? updated && addDays(updated, -90) : s.finFrom || s.finTo && addDays(s.finTo, -89);
              const last = wb ? updated && addDays(updated, -1) : s.finTo;
              const sourceFailed = s.warnings?.some((w) => wb ? w.startsWith("Реклама WB:") : /^(Финансы|Показаны прошлые данные)/.test(w));
              const hasCoverage = first && last && first <= to && last >= from && !sourceFailed && (!wb || Array.isArray(D.ads));
              const complete = wb ? orderAdsCovered(s,from,to) : hasCoverage && first <= from && last >= to;
              const traffic = row.hasTraffic || wb && complete && !row.hasSpend;
              return `<tr><th scope="row">${chip(s.mp)} ${esc(s.name)}</th>
                <td>${row.hasSpend || complete ? rub2(row.spend) : "—"}</td>
                <td>${int(traffic ? row.impressions : null)}</td><td>${int(traffic ? row.clicks : null)}</td>
                <td>${pct(traffic && row.impressions > 0 ? row.clicks / row.impressions : null)}</td>
                <td>${int(row.orders)}</td>
                <td>${complete ? "Весь период" : wb && s.wbAdsWarning ? esc(s.wbAdsWarning) : wb && s.wbAdsAt ? "Срез " + dm(dayStr(new Date(s.wbAdsAt))) + " · неполно" : hasCoverage ? `${dm(first > from ? first : from)}–${dm(last < to ? last : to)}` : row.hasSpend ? "Неполные данные" : "Нет данных"}</td></tr>`;
            }).join("") || '<tr><td colspan="7">Нет магазинов</td></tr>'}</tbody>
          </table>
        </div>
        <p class="muted small finance-note">WB — статистика API «Продвижение». Расход Ozon за день берём из начислений. Пока их нет, используем Performance. Показы, клики и заказы Ozon доступны только за дни с отчётом Performance.</p>
      </section>
      ${!D.demo && D.stores.some((s) => s.mp === "ozon") ? `<details class="finance-chart">
        <summary>Загрузить отчёт Ozon Performance</summary>
        <form id="performance-import" class="finance-form">
          <label class="field">Файл отчёта<input name="file" type="file" accept=".json,application/json" required></label>
          <button type="submit" class="btn primary">Загрузить</button>
          <p class="small" role="status">Отчёт сохранится в этом браузере. Магазин указан внутри файла.</p>
        </form>
      </details>` : ""}`;
    const form = app.querySelector("#performance-import");
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const status = form.querySelector('[role="status"]');
      try {
        const file = form.elements.file.files[0];
        const report = JSON.parse(await file.text());
        const store = IX.stores.get(report?.store);
        const days = performanceDays(report?.days);
        const count = Object.keys(days).length;
        if (report?.source !== "ozon-performance-daily" || report.version !== 1 || store?.mp !== "ozon" ||
            !count || count !== Object.keys(report.days).length) {
          status.textContent = "Проверьте, что файл содержит отчёт Ozon Performance для магазина из Юнитки.";
          return;
        }
        const before = state.ozonPerformance;
        state.ozonPerformance = { ...before, [store.id]: { ...before[store.id], ...days } };
        if (!save()) { state.ozonPerformance = before; return; }
        render();
        toast(`Загружен отчёт «${store.name}» · ${count} дн.`);
      } catch {
        status.textContent = "Не удалось прочитать файл отчёта.";
      }
    });
  }

  // ================= Главная =================
  function ownerPanel(from,to,pFrom,pTo,finRows,fFrom,fTo) {
    const cur=ordPeriod(from,to,"all"), prev=ordPeriod(pFrom,pTo,"all");
    const a=cur.T,b=prev.T;
    const complete=allOrderAdsCovered(orderAdsCoverage(from,to,cur.pending));
    const prior=allOrderAdsCovered(orderAdsCoverage(pFrom,pTo,prev.pending));
    const usable=(r)=>!r.T.unpriced&&!r.rows.some(p=>p.noCost);
    const finished=to<calendarToday();
    const ok=usable(cur), salesCompare=finished && pFrom>=IX.ordMin && !b.unpriced, compare=salesCompare && usable(prev);
    const diff=(x,y,ratio=false)=>x==null||y==null?"—":(x>y?"+":"")+(ratio?nf2.format((x-y)*100)+" п. п.":rub(x-y));
    const card=(label,x,y,ratio=false)=>`<div><span>${label}</span><strong>${x==null?"—":ratio?pct(x):rub(x)}</strong><small>${diff(x,y,ratio)}</small></div>`;
    const changes=[
      ["Заказы после отмен",a.sum-b.sum],["Возвраты",b.refund-a.refund],["Комиссии",b.comm-a.comm],
      ["Логистика",b.logi-a.logi],["Реклама",b.ads-a.ads],["Себестоимость",b.cogs-a.cogs],
      ["Налоги и НДС",b.vat+b.tax-a.vat-a.tax],["Внутренние и свои расходы",b.internal+b.ownCosts-a.internal-a.ownCosts],
      ["Компенсации",a.comp-b.comp]
    ].sort((a,b)=>Math.abs(b[1])-Math.abs(a[1]));
    const risks=[];
    for(const r of finRows) {
      const flags=r.flags, reasons=[];
      let severity=0;
      if(r.missingCostUnits) {reasons.push("Нет себестоимости за часть периода");severity=1;}
      if(flags.includes("loss")) {reasons.push("Убыток "+rub(-r.profit));severity=3;}
      if(flags.includes("adsnosale")) {reasons.push("Реклама без выкупов "+rub(r.ads));severity=Math.max(severity,2);}
      if(flags.includes("drr")) reasons.push("ДРР "+pct(r.drr)+" при пороге "+state.thresholds.drr+"%");
      if(flags.includes("low")) reasons.push("Маржа "+pct(r.margin)+" ниже "+state.thresholds.margin+"%");
      if(reasons.length) risks.push({pid:r.pid,severity,amount:Math.max(-r.profit,r.ads),reasons});
    }
    const demand=aggOrders(addDays(IX.today,-14),addDays(IX.today,-1)).byP;
    for(const [pid,o] of demand) {
      const stock=stockOf(pid),qty=o.qty-o.cq;
      if(stock==null||qty<=0||stock<0||14*stock/qty>7||IX.stores.get(storeOf(pid))?.stockPartial) continue;
      const line=risks.find(r=>r.pid===pid)||{pid,severity:0,amount:0,reasons:[]};
      line.reasons.push(stock?"Остаток "+int(stock)+" шт. ≈ "+Math.ceil(14*stock/qty)+" дн.":"Нет остатка");
      if(!risks.includes(line))risks.push(line);
    }
    risks.sort((x,y)=>y.severity-x.severity||y.amount-x.amount);
    const issue=({pid,reasons})=>{
      const p=orderProduct(pid);
      return `<a href="#/item/${encodeURIComponent(pid)}"><b>${esc(p.offerId||p.name)} <small>${esc(storeName(storeOf(pid)))}</small></b><span>${esc(reasons.join(" · "))}</span></a>`;
    };
    return `<section class="panel owner54">
      <div class="head-row"><h2>Заказы · ${dm(from)} – ${dm(to)}</h2><a href="#/finance/history">История по годам →</a></div>
      <p class="muted small">${finished?`Изменение к ${dm(pFrom)} – ${dm(pTo)}`:"Сегодня день ещё идёт. Для сравнения выберите закрытые дни."} · все схемы</p>
      <div class="owner-numbers">
      ${card("Без отмен",a.unpriced?null:a.sum,salesCompare?b.sum:null)}
      ${card("Прогноз прибыли",ok?a.profit:null,compare?b.profit:null)}
      ${card("Маржа",ok?a.rent:null,compare?b.rent:null,true)}
      ${card("Реклама",complete||a.ads?a.ads:null,prior&&salesCompare&&complete?b.ads:null)}
      ${card(!complete&&a.ads?"ДРР · оценка":"ДРР",(complete||a.ads)&&!a.unpriced?a.drr:null,complete&&prior&&salesCompare?b.drr:null,true)}
      </div>
      <details class="q94method"><summary>${!ok||!complete||!taxRate()?"Прогноз неполный · что учтено":"Как рассчитан прогноз"} · ${int(a.fullFact)} из ${int(a.orders)} шт.</summary>
      <p class="small muted">Комиссия и логистика подтверждены по ${int(a.fullFact)} из ${int(a.orders)} шт.${!ok?" Пропущены цены или себестоимость.":""}${!complete?" Реклама неполная, прибыль может быть завышена.":""}${!taxRate()?" Налог не указан.":""}</p></details>
      ${ok&&compare?`<details><summary>Что изменило прогноз прибыли · ${diff(a.profit,b.profit)}</summary>${complete&&prior?"":"<p>Пока учтены только доступные расходы на рекламу. Итог изменится после обновления.</p>"}<div class="owner-changes">${changes.map(([name,value])=>`<div>${name} <b class="${signCls(value)}">${diff(value,0)}</b></div>`).join("")}</div></details>`:""}
      </section>
      <section class="panel risk54 quiet94">
        <div class="q94top"><h2>На контроле</h2><a href="#/analytics/stock?view=storage">Склад и хранение →</a></div>
        <details><summary>Товары для проверки · ${risks.length}</summary>
        <p class="small muted">Начисления за ${dm(fFrom)} – ${dm(fTo)}. Остатки по витрине и заказам за 14 полных дней.</p>
        ${risks.map(issue).join("")||"По доступным данным рисков нет."}</details>
        ${attentionList()}
      </section>`;
  }

  let homeClosed=false;
  function renderHome() {
    const n = Number(state.view.home) || 28;
    const day = n === 1 ? clampDay(DAY.home || IX.today, IX.ordMin, IX.today) : null;
    const to = day || (homeClosed ? addDays(IX.today,-1) : IX.today), from = addDays(to, -(n - 1));
    const pFrom = addDays(from, -n), pTo = addDays(from, -1);
    const cur = aggOrders(from, to), prev = aggOrders(pFrom, pTo);
    const tot = (m) => [...m.byDay.values()].reduce((t, d) => ({ qty: t.qty + d.qty, sum: t.sum + d.sum, cq: t.cq + d.cq, cs: t.cs + d.cs }), { qty: 0, sum: 0, cq: 0, cs: 0 });
    const c = tot(cur), p = tot(prev);
    // Финансы за последние n дней, по которым есть отчёты
    const fTo = day || (IX.finTo<to?IX.finTo:to), fFrom = addDays(fTo, -(n - 1));
    const fin = aggFin(fFrom, fTo);
    const rows = [...fin.byP.entries()].map(([pid, a]) => calc(pid, a));
    const fs = rows.reduce((t, r) => ({ rev: t.rev + r.rev, profit: t.profit + r.profit, ads: t.ads + r.ads, units: t.units + r.units, cogs: t.cogs + r.cogs }), { rev: 0, profit: 0, ads: 0, units: 0, cogs: 0 });
    for (const l of fin.leftovers) { const x = calc("*" + l.storeId, l); fs.rev += x.rev; fs.profit += x.profit; fs.ads += x.ads; }

    app.innerHTML = `
      ${demoNote()}
      <div class="head-row"><h1>Главная</h1>${seg("home", [[1, "1 день"], [7, "7 дней"], [14, "14 дней"], [28, "28 дней"]], n, "Период")}</div>
      ${storeChips()}
      ${day ? dayPicker("home", day, IX.ordMin, IX.today) : seg("home-scope",[["today","По сегодня"],["closed","По вчера"]],homeClosed?"closed":"today","Конец периода заказов")}
      ${orderStatus(reportStores())}
      ${ownerPanel(from,to,pFrom,pTo,rows,fFrom,fTo)}
      <div class="home-grid clean94">
        <div class="home-left">
        <section class="panel chart-panel">
          <div class="kpis">
            <div><div class="k">Заказано</div><div class="v">${rub(c.sum - c.cs)}</div><div class="s">${int(c.qty - c.cq)} шт ${delta(c.sum - c.cs, p.sum - p.cs)} ${n === 1 ? "к предыдущему дню" : `к прошлым ${n} дн.`}</div></div>
            <div><div class="k">Отмены</div><div class="v">${int(c.cq)} шт</div><div class="s">${pct(c.qty ? c.cq / c.qty : null)} заказов</div></div>
          </div>
          ${n === 1 ? ordersChart(aggOrders(addDays(to, -13), to).byDay, null, addDays(to, -13), to, 14) : ordersChart(cur.byDay, prev.byDay, from, to, n)}
          <p class="muted small">${n === 1 ? `Цифры выше — за ${dmy(to)}${to === IX.today ? " (сегодня, день ещё не закончился)" : ""} в сравнении с ${dm(addDays(to, -1))}. График — 14 дней по ${dm(to)}` : `Заказы по дням, ₽ без отмен. Пунктир — предыдущие ${n} дней`}. Данные на ${dm(IX.today)}.</p>
        </section>
        <section class="panel fin-mini">
          <h2>Деньги по отчётам площадок</h2>
          <p class="muted small">${n === 1 ? dmy(fTo) : dm(fFrom) + "–" + dm(fTo) + " · отчёты WB приходят раз в неделю, поэтому период заканчивается " + dm(fTo)}</p>
          ${day ? noReportNote(day) : ""}
          <div class="kpis four">
            <div><div class="k">Выручка</div><div class="v">${rub(fs.rev)}</div><div class="s">${int(fs.units)} шт выкуплено</div></div>
            <div class="main"><div class="k">Чистая прибыль</div><div class="v ${signCls(fs.profit)}">${rub(fs.profit)}</div></div>
            <div><div class="k">Рентабельность</div><div class="v">${pct(fs.rev > 0 ? fs.profit / fs.rev : null)}</div><div class="s">ROI ${pct(fs.cogs > 0 ? fs.profit / fs.cogs : null)}</div></div>
            <div><div class="k">ДРР</div><div class="v">${pct(fs.rev > 0 ? fs.ads / fs.rev : null)}</div></div>
          </div>
          ${afterTaxNote()}
          ${!taxRate() ? `<p class="banner small">Налог не указан — прибыль без налога. <a href="#/settings">Указать</a></p>` : ""}
          <a class="btn" href="#/profit">Прибыль по товарам</a>
        </section>
        </div>
      </div>
      ${pubPanel()}`;
  }

  function ordersChart(byDay, prevDay, from, to, n) {
    const days = []; for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
    const vals = days.map((d) => { const x = byDay.get(d); return x ? x.sum - x.cs : 0; });
    const pvals = prevDay ? days.map((d) => { const x = prevDay.get(addDays(d, -n)); return x ? x.sum - x.cs : 0; }) : [];
    const max = Math.max(1, ...vals, ...pvals);
    const W = Math.max(300, Math.min(900, (app.clientWidth || 600) - 64)), H = 190, padB = 22;
    const x = (i) => (days.length < 2 ? W / 2 : (i / (days.length - 1)) * W);
    const y = (v) => H - padB - (v / max) * (H - padB - 10);
    const line = (arr) => arr.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    const area = line(vals) + `L${W},${H - padB}L0,${H - padB}Z`;
    const step = Math.ceil(days.length / 6);
    const ticks = days.map((d, i) => (i % step === 0 ? `<text x="${x(i)}" y="${H - 4}" text-anchor="${i === 0 ? "start" : "middle"}">${dm(d)}</text>` : "")).join("");
    const best = vals.indexOf(Math.max(...vals));
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Заказы по дням: максимум ${rub(vals[best])} ${dm(days[best])}">
      <line x1="0" x2="${W}" y1="${y(max)}" y2="${y(max)}" class="grid"/><line x1="0" x2="${W}" y1="${y(max / 2)}" y2="${y(max / 2)}" class="grid"/>
      <text x="${W}" y="${y(max) - 3}" text-anchor="end">${rub(max)}</text>
      <path d="${area}" class="area"/>${pvals.length ? `<path d="${line(pvals)}" class="prev"/>` : ""}<path d="${line(vals)}" class="cur"/>${ticks}</svg>`;
  }

  function attentionList() {
    const items = [];
    const n28 = addDays(IX.finTo, -27);
    const fin = aggFin(n28, IX.finTo);
    const rows = [...fin.byP.entries()].map(([pid, a]) => calc(pid, a));
    const ord = aggOrders(addDays(IX.today, -27), IX.today);
    // Состояние источников отдельно от бизнес-показателей.
    for (const s of D.stores) {
      if (state.view.stores !== "all" && s.id !== state.view.stores) continue;
      if (s.tokenExpires) {
        const left = Math.round((Date.parse(s.tokenExpires) - Date.parse(IX.today)) / 86400e3);
        if (left <= 30) items.push(["bad", `Ключ API магазина «${s.name}» истекает ${dmy(s.tokenExpires)}`, `${left} ${plural(left, "день", "дня", "дней")}`, null]);
      }
      if (!s.ok) items.push(["bad", `Магазин «${s.name}»: данные не обновились`, s.warnings?.[0] || "", null]);
      else for (const w of s.warnings || []) items.push(["warn", `Магазин «${s.name}»`, w, null]);
    }
    const age = (Date.now() - Date.parse(D.generatedAt)) / 3600e3;
    if (!D.demo && age > 36) items.push(["bad", "Данные давно не обновлялись", `последнее обновление ${dmy(dayStr(new Date(D.generatedAt)))}`, null]);
    const sources = items.splice(0);
    const noCost = new Set(); rows.forEach((r) => r.flags.includes("none") && r.p.offerId && noCost.add(r.p.offerId));
    for (const [pid] of ord.byP) { const p = IX.prod.get(pid); if (p && p.offerId && costFor(pid) == null) noCost.add(p.offerId); }
    if (noCost.size) items.push(["warn", "Себестоимость не указана", `${noCost.size} ${plural(noCost.size, "артикул", "артикула", "артикулов")} с продажами`, "#/settings?filter=nocost"]);
    const loss = rows.filter((r) => r.flags.includes("loss"));
    if (loss.length) items.push(["bad", "Убыточные товары", `${loss.length} ${plural(loss.length, "товар", "товара", "товаров")} за 28 дней, ${rub(loss.reduce((t, r) => t + r.profit, 0))}`, "#/profit?filter=loss"]);
    const adsNo = rows.filter((r) => r.flags.includes("adsnosale"));
    if (adsNo.length) items.push(["bad", "Реклама без выкупов", `${adsNo.length} ${plural(adsNo.length, "товар", "товара", "товаров")}, потрачено ${rub(adsNo.reduce((t, r) => t + r.ads, 0))}`, "#/profit?filter=adsnosale"]);
    const drr = rows.filter((r) => r.flags.includes("drr"));
    if (drr.length) items.push(["warn", `ДРР выше ${state.thresholds.drr}%`, `${drr.length} ${plural(drr.length, "товар", "товара", "товаров")}`, "#/profit?filter=drr"]);
    for (const s of D.stores) {
      if ((state.view.stores !== "all" && s.id !== state.view.stores) || !storeHasStocks(s.id)) continue;
      const selling = [...ord.byP.entries()].filter(([pid, o]) => storeOf(pid) === s.id && o.qty - o.cq > 0 && stockOf(pid) === 0);
      if (selling.length) items.push(["bad", `Закончились продающиеся товары — «${s.name}»`, `${selling.length} ${plural(selling.length, "товар", "товара", "товаров")} с заказами за 28 дней и нулевым остатком`, `#/products?store=${encodeURIComponent(s.id)}&tab=out&selling=1`]);
    }
    const lines = list => `<ul class="att">${list.map(([lvl, t, sub, href]) => {
      const inner = `<span class="dot ${lvl}" aria-hidden="true"></span><span><b>${esc(t)}</b><span class="muted small">${esc(sub)}</span></span>`;
      return `<li>${href ? `<a href="${href}">${inner}<span class="go" aria-hidden="true">›</span></a>` : `<div>${inner}</div>`}</li>`;
    }).join("")}</ul>`;
    const critical = sources.filter(i=>i[0]==="bad");
    return `<details><summary>Показатели за 28 дней · ${items.length} ${plural(items.length,"сигнал","сигнала","сигналов")}</summary>${lines(items)}</details>
      <details class="q94data"><summary>${critical.length ? '<strong>Проверить обновление</strong>' : 'Источники данных'} · ${sources.length ? sources.length+" "+plural(sources.length,"замечание","замечания","замечаний") : "без замечаний"}</summary>
      ${lines(sources)}<a href="#/settings">Открыть настройки магазинов →</a></details>`;
  }

  // ================= Товары (список с остатками) =================
  let listLimit = 50;
  function renderProducts(parts, q) {
    if (q.get("store")) { state.view.stores = q.get("store"); }
    const warehouse = parts[0] === "analytics";
    const href = warehouse ? "#/analytics/stock" : "#/products";
    const tab = q.get("tab") || "all", selling = q.get("selling") === "1", search = (q.get("s") || "").toLowerCase();
    const ord = aggOrders(addDays(IX.today, -27), IX.today);
    let list = D.products.filter((p) => storeOk(p.pid));
    const st = (p) => stockOf(p.pid);
    const counts = { all: list.length, in: list.filter((p) => st(p) > 0).length, out: list.filter((p) => st(p) === 0).length };
    if (tab === "in") list = list.filter((p) => st(p) > 0);
    if (tab === "out") list = list.filter((p) => st(p) === 0);
    if (selling) list = list.filter((p) => { const o = ord.byP.get(p.pid); return o && o.qty - o.cq > 0; });
    if (search) list = list.filter((p) => (p.name + " " + p.offerId + " " + p.sku).toLowerCase().includes(search));
    list.sort((a, b) => (st(b) ?? -1) - (st(a) ?? -1));
    const tabLink = (t, l, n) => `<a href="${href}?tab=${t}" class="${tab === t ? "on" : ""}">${l} <span class="cnt">${n}</span></a>`;
    const shown = list.slice(0, listLimit);
    const stores = reportStores();
    const noStocks = stores.filter((s) => !storeHasStocks(s.id));
    const partial = warehouse ? stores.filter((s) => storeHasStocks(s.id) && (s.stockPartial || s.warnings?.some((w) => /^Остатки.*WB:/.test(w)))) : [];

    app.innerHTML = `
      ${demoNote()}
      ${warehouse ? sectionHeading("analytics", "stock")+window.Stock94.nav("balance") : ""}
      <div class="head-row">${warehouse ? "<h2>Склад МП</h2>" : "<h1>Список товаров</h1>"}<button class="btn" data-act="csv-products">Скачать CSV</button></div>
      ${storeChips()}
      ${warehouse ? stockSummary(stores) : ""}
      <nav class="tabs">${tabLink("all", "Все", counts.all)}${tabLink("in", "В наличии", counts.in)}${tabLink("out", "Нет в наличии", counts.out)}</nav>
      ${selling ? `<p class="banner small">Показаны только товары с заказами за 28 дней. <a href="${href}?tab=${tab}">Показать все</a></p>` : ""}
      ${warehouse && stores.some((s) => storeHasStocks(s.id)) ? `<p class="updated">Последние остатки по магазинам · ${stores.filter((s) => s.updatedAt && storeHasStocks(s.id)).map((s) => `${esc(s.name)} за ${dmy(dayStr(new Date(s.updatedAt)))}`).join(" · ")}</p>` : ""}
      ${noStocks.length ? `<p class="banner small">Нет остатков по магазинам: ${noStocks.map((s) => "«" + esc(s.name) + "»").join(", ")}. ${noStocks.some((s) => s.mp === "wb") ? "Для WB нужен доступ ключа «Аналитика»." : ""}</p>` : ""}
      ${partial.length ? `<p class="banner small">Остатки получены частично · ${partial.map((s) => esc(s.name)).join(", ")}. В таблице показаны полученные количества.</p>` : ""}
      <div class="search"><input type="search" id="search" placeholder="Артикул или название" value="${esc(q.get("s") || "")}" aria-label="Поиск по артикулу или названию"></div>
      <div class="tbl-wrap">
        <table class="items plist">
          <thead><tr><th>Товар</th><th>Магазин</th><th>Категория</th><th>Остаток</th><th>Заказы 28 дн.</th><th>Цена</th></tr></thead>
          <tbody>${shown.map((p) => {
            const s = D.stocks?.[p.pid]; const o = ord.byP.get(p.pid);
            return `<tr data-pid="${esc(p.pid)}" tabindex="0">
              <td><div class="name">${thumb(p)}<div><b>${esc(p.name)}</b><span class="muted small">${esc(p.offerId)} · ${esc(p.sku)}</span></div></div></td>
              <td data-l="Магазин">${chip(p.mp)} ${esc(storeName(p.store))}</td>
              <td data-l="Категория" class="col-cat">${esc(p.category || "—")}</td>
              <td data-l="Остаток" class="${s && s.fbo + s.fbs === 0 ? "num-loss" : ""}">${s ? int(s.fbo + s.fbs) + " шт" : "—"}${s && (warehouse || s.fbs) ? `<span class="muted small"> ${p.mp==="wb"?"FBW":"FBO"} ${int(s.fbo)} / FBS ${int(s.fbs)}</span>` : ""}</td>
              <td data-l="Заказы 28 дн.">${o ? int(o.qty - o.cq) + " шт" : "0"}</td>
              <td data-l="Цена">${rub(p.price)}</td></tr>`;
          }).join("") || `<tr><td colspan="6" class="muted">Ничего не нашлось</td></tr>`}</tbody>
        </table>
      </div>
      ${list.length > shown.length ? `<div class="more"><button class="btn" data-act="more">Показать ещё (${list.length - shown.length})</button></div>` : ""}`;
    const s = app.querySelector("#search");
    s.addEventListener("change", () => { const qq = new URLSearchParams(route().q); s.value ? qq.set("s", s.value) : qq.delete("s"); location.hash = href + (qq.size ? "?" + qq : ""); });
  }

  // ================= Прибыль по товарам + ABC =================
  function finPeriod() {
    if (RANGE.fin) return customPeriod("fin");
    const n = Number(state.view.fin) || 28;
    if (n === 1) { const d = clampDay(DAY.fin || IX.finToMax, IX.finMin, IX.today); return { n, from: d, to: d }; }
    return { n, from: addDays(IX.finTo, -(n - 1)), to: IX.finTo };
  }
  function profitRows() {
    const { from, to } = finPeriod();
    const fin = aggFin(from, to, { allocate: false });
    const rows = [...fin.byP.entries()].map(([pid, a]) => calc(pid, a)).filter((r) => r.rev !== 0 || r.ads !== 0 || r.units !== 0 || r.mpCost !== 0);
    const sharedAds=new Set(fin.leftovers.filter(l=>l.ads).map(l=>l.storeId));
    for(const r of rows){
      const st=IX.stores.get(storeOf(r.pid));
      if(sharedAds.has(storeOf(r.pid))||!orderAdsCovered(st,from,to)||!(st.finTo>=to)){
        r.drr=null;r.flags=r.flags.filter(f=>f!=="drr");
      }
    }
    // ABC: A — первые 80% суммы, B — следующие 15%, C — остальное
    for (const key of ["rev", "profit"]) {
      const sorted = rows.filter((r) => r[key] > 0).sort((a, b) => b[key] - a[key]);
      const total = sorted.reduce((t, r) => t + r[key], 0); let acc = 0;
      for (const r of sorted) { acc += r[key]; r["abc_" + key] = acc <= total * 0.8 + 1e-6 || acc === r[key] ? "A" : acc <= total * 0.95 + 1e-6 ? "B" : "C"; }
      for (const r of rows) if (!r["abc_" + key]) r["abc_" + key] = "C";
    }
    return { rows, leftovers: fin.leftovers.map((l) => calc("*" + l.storeId, l)) };
  }
  function renderProfit(parts, q) {
    const analytics = parts[0] === "analytics";
    const href = analytics ? "#/analytics/products" : "#/profit";
    const search = (q.get("s") || "").trim();
    const searchKey = search.toLowerCase();
    const linkTo = (key, value) => {
      const query = new URLSearchParams(q);
      if (value) query.set(key, value);
      else query.delete(key);
      return href + (query.size ? "?" + query : "");
    };
    const { n, from, to } = finPeriod();
    const { rows, leftovers } = profitRows();
    const filter = q.get("filter") || "";
    const v = state.view;
    let list = rows;
    if (filter) list = rows.filter((r) => r.flags.includes(filter));
    if (searchKey) list = list.filter(({ p }) => [p.offerId, p.sku, p.name].some((v) => String(v ?? "").toLowerCase().includes(searchKey)));
    const abcKey = v.abc === "rev" ? "abc_rev" : "abc_profit";
    const abcLetter = q.get("abc");
    if (abcLetter) list = list.filter((r) => r[abcKey] === abcLetter);
    const key = v.profitSort, dir = v.profitDir;
    list.sort((a, b) => {
      if (key === "name") return dir * a.p.name.localeCompare(b.p.name, "ru");
      if (key === "abc") return dir * String(a[abcKey]).localeCompare(String(b[abcKey]));
      return dir * ((a[key] ?? -Infinity) - (b[key] ?? -Infinity));
    });
    const all = rows.concat(leftovers);
    const tot = all.reduce((t, r) => ({ rev: t.rev + r.rev, profit: t.profit + r.profit, ads: t.ads + r.ads, cogs: t.cogs + (r.cogs || 0) }), { rev: 0, profit: 0, ads: 0, cogs: 0 });
    const abcSum = { A: [0, 0], B: [0, 0], C: [0, 0] };
    for (const r of rows) { abcSum[r[abcKey]][0]++; abcSum[r[abcKey]][1] += Math.max(0, v.abc === "rev" ? r.rev : r.profit); }
    const abcTotal = abcSum.A[1] + abcSum.B[1] + abcSum.C[1] || 1;
    const visiblePids=new Set(list.map(r=>r.pid));
    const shown = list.slice(0, listLimit);
    const cols = [["name", "Товар"], ["units", "Выкупы, шт"], ["rev", "Выручка"], ["profit", "Чистая прибыль"], ["margin", "Рентаб."], ["roi", "ROI"], ["drr", "ДРР"], ["abc", "ABC"]];
    const th = cols.map(([k, l]) => `<th scope="col"><button data-act="sort" data-k="${k}" ${key === k ? `data-dir="${dir > 0 ? "↑" : "↓"}"` : ""}>${l}</button> ${metricHelp(k, l)}</th>`).join("");
    const fNames = { loss: "в минусе", drr: "ДРР выше порога", none: "без себестоимости", low: "рентабельность ниже порога", adsnosale: "реклама без выкупов" };

    app.innerHTML = `
      ${demoNote()}
      ${analytics ? sectionHeading("analytics", "products") : sectionHeading("finance", "product")}
      <div class="head-row"><h2>${analytics ? "Данные по товарам" : "Отчёт по товару"}</h2>${seg("fin", [[1, "1 день"], [7, "7 дней"], [14, "14 дней"], [28, "28 дней"], [90, "90 дней"]], RANGE.fin ? "custom" : n, "Период")}</div>
      ${storeChips()}
      ${rangePicker("fin", from, to, IX.finMin)}
      ${n === 1 && !RANGE.fin ? dayPicker("fin", to, IX.finMin, IX.today, false) : ""}
      <p class="updated">По отчётам площадок за ${n === 1 ? dmy(to) : dm(from) + "–" + dm(to)}. ${D.stores.map((s) => `${esc(s.name)}: по ${dm(s.finTo)}`).join(" · ")}</p>
      ${noReportNote(to)}
      ${!taxRate() ? `<div class="banner small">Налог не указан — прибыль без налога. <a href="#/settings">Указать</a></div>` : ""}
      <section class="totals">
        <div><div class="k">Выручка ${metricHelp("rev", "Выручка")}</div><div class="v">${rub(tot.rev)}</div></div>
        <div class="main"><div class="k">Чистая прибыль ${metricHelp("profit", "Чистая прибыль")}</div><div class="v">${rub(tot.profit)}</div></div>
        <div><div class="k">Рентабельность ${metricHelp("margin", "Рентабельность")}</div><div class="v">${pct(tot.rev > 0 ? tot.profit / tot.rev : null)}</div><div class="s muted small">прибыль ÷ выручка</div></div>
        <div><div class="k">ROI ${metricHelp("roi", "ROI")}</div><div class="v">${pct(tot.cogs > 0 ? tot.profit / tot.cogs : null)}</div><div class="s muted small">прибыль ÷ себестоимость</div></div>
        <div><div class="k">ДРР выкупов ${metricHelp("drr", "ДРР")}</div><div class="v">${pct(tot.rev > 0 && reportStores().every(st=>st.finTo>=to&&orderAdsCovered(st,from,to)) ? tot.ads / tot.rev : null)}</div></div>
      </section>
      ${afterTaxNote()}
      ${(taxRate() || vatShare()) && D.stores.some((st) => st.mp === "ozon" && (v.stores === "all" || v.stores === st.id)) ? `<p class="banner small">Налог и НДС Ozon оценены по выручке из начислений. Для сверки с LiteStat нужна налоговая база из отчёта реализации.</p>` : ""}
      ${returnPanel(window.UnitkaOrderCheck.ozonFeeBreakdown(D,from,to,pid=>storeOk(pid) && visiblePids.has(pid)),from,to)}
      <section class="abc">
        <div class="abc-head"><h2>ABC-анализ</h2>${seg("abc", [["profit", "По прибыли"], ["rev", "По выручке"]], v.abc, "ABC")}</div>
        <div class="abc-cards">${["A", "B", "C"].map((L) => `<a class="abc-card ${L}${abcLetter === L ? " on" : ""}" href="${esc(linkTo("abc", abcLetter === L ? "" : L))}">
          <b>Товары ${L}</b><span>${abcSum[L][0]} шт · ${pct(abcSum[L][1] / abcTotal)} ${v.abc === "rev" ? "выручки" : "прибыли"}</span></a>`).join("")}</div>
        <p class="muted small">A — товары, которые дают 80% ${v.abc === "rev" ? "выручки" : "прибыли"}, B — следующие 15%, C — остальные 5% и убыточные.</p>
      </section>
      <div class="list-head">
        <h2>${filter ? `Фильтр: ${esc(fNames[filter] || filter)} <a class="small" href="${esc(linkTo("filter", ""))}">сбросить</a>` : `Товары <span class="muted small">${list.length}</span>`}</h2>
        <div class="btn-row">
          <label class="sort-mobile"><select data-act="sort-select" aria-label="Сортировка">
            ${cols.map(([k, l]) => [-1, 1].map((d) => `<option value="${k}:${d}" ${key === k && dir === d ? "selected" : ""}>${l} ${d > 0 ? "↑" : "↓"}</option>`).join("")).join("")}
          </select></label>
          <button class="btn" data-act="csv-profit">Скачать CSV</button>
        </div>
      </div>
      <form class="search" id="product-report-search">
        <input type="search" name="term" aria-label="Поиск по артикулу или названию" placeholder="Артикул или название" value="${esc(search)}">
      </form>
      <div class="legend"><span>🔴 в минусе</span><span>🟡 рентабельность ниже ${state.thresholds.margin}%</span><span>🟠 ДРР выше ${state.thresholds.drr}%</span><span>⚪ нет себестоимости</span><span>📣 реклама без выкупов</span></div>
      <div class="tbl-wrap">
        <table class="items">
          <thead><tr>${th}</tr></thead>
          <tbody>${shown.map((c) => `
            <tr class="${c.flags.includes("loss") ? "r-loss" : ""}" data-item="${esc(c.pid)}" tabindex="0">
              <td><div class="name">${thumb(c.p)}<div><b>${esc(c.p.name)}</b><span class="muted small">${chip(c.p.mp)} ${esc(storeName(c.p.store))} · ${esc(c.p.offerId)}</span> <span class="flags">${flagIcons(c)}</span></div></div></td>
              <td data-l="Выкупы">${int(c.units)}</td>
              <td data-l="Выручка">${rub(c.rev)}</td>
              <td data-l="Прибыль" class="${signCls(c.profit)}">${rub(c.profit)}</td>
              <td data-l="Рентаб.">${pct(c.margin)}</td>
              <td data-l="ROI">${pct(c.roi)}</td>
              <td data-l="ДРР">${pct(c.drr)}</td>
              <td data-l="ABC"><span class="abc-l ${c[abcKey]}">${c[abcKey]}</span></td>
            </tr>`).join("") || `<tr><td colspan="8" class="muted">${search || filter || abcLetter ? "Товары по этому фильтру не найдены" : "За этот период продаж нет"}</td></tr>`}</tbody>
        </table>
      </div>
      ${list.length > shown.length ? `<div class="more"><button class="btn" data-act="more">Показать ещё (${list.length - shown.length})</button></div>` : ""}
      ${leftovers.length ? `<p class="muted small">Начисления магазинов без привязки к товару (учтены в общем итоге): ${leftovers.map((l) => `${esc(storeName(l.storeId))} ${rub(l.profit)}`).join(", ")}.</p>` : ""}`;
    const form = app.querySelector("#product-report-search");
    const submit = () => { location.hash = linkTo("s", form.elements.term.value.trim()); };
    form.addEventListener("submit", (event) => { event.preventDefault(); submit(); });
    form.elements.term.addEventListener("search", submit);
  }

  // ================= Карточка товара =================
  const LINES = [
    ["comm", "Комиссия", { wb: "Отчёт о реализации: цена − «к перечислению» − эквайринг", ozon: "Начисления: «Вознаграждение за продажу»" }, "var(--s1)"],
    ["logi", "Логистика", { wb: "«Услуги по доставке» и возмещение перевозки", ozon: "Логистика, обратная логистика, выдача, обработка" }, "var(--s2)"],
    ["ads", "Реклама", { wb: "WB «Продвижение»: статистика кампаний по артикулу", ozon: "Начисления Ozon: продвижение и оплата за клик (общая часть делится по выручке)" }, "var(--s7)"],
    ["cogs", "Себестоимость", "Из настроек", "var(--s8)"],
    ["internal", "Внутренние расходы", "Услуги и удержания из отчётов площадки", "var(--s3)"],
    ["ownCosts", "Свои расходы", "Из настроек", "var(--none)"],
    ["vat", "НДС", "Из настроек", "var(--drr)"],
    ["tax", "Налог", "Из настроек", "var(--s9)"]
  ];
  function renderItem(parts) {
    const pid = decodeURIComponent(parts.slice(1).join("/"));
    const p = IX.prod.get(pid);
    if (!p) { location.hash = "#/profit"; return; }
    const { n, from, to } = finPeriod();
    const fin = aggFin(from, to, { allocate: false });
    // тот же артикул продавца в других магазинах — рядом
    const twins = D.products.filter((x) => x.offerId && x.offerId === p.offerId);
    const list = (twins.length ? twins : [p]).map((x) => ({ x, a: fin.byP.get(x.pid) })).filter((t) => t.a || t.x.pid === pid)
      .sort((a, b) => (a.x.pid === pid ? -1 : b.x.pid === pid ? 1 : 0));
    const ord = aggOrders(addDays(IX.today, -27), IX.today).byP;
    app.innerHTML = `
      ${demoNote()}
      ${sectionHeading("finance", "product")}
      <a class="btn ghost back" href="#/profit">← Назад к списку</a>
      <div class="item-head">${thumb(p, true)}<div><h2>${esc(p.name)}</h2>
        <p class="muted small">${esc(p.offerId)} · ${esc(p.category || "")} · по отчётам за ${dm(from)}–${dm(to)}</p></div></div>
      <div class="cols">${list.map(({ x, a }) => itemPanel(x, a ? calc(x.pid, a) : null, ord.get(x.pid))).join("")}</div>`;
    list.forEach(({ x, a }) => {
      if (!a) return;
      const c = calc(x.pid, a);
      const panel = app.querySelector(`.panel[data-pid="${CSS.escape(x.pid)}"]`);
      if (!panel || c.units <= 0) return;
      const upd = () => {
        const price = Number(panel.querySelector('[data-wi="price"]').value) || 0;
        const ads = Number(panel.querySelector('[data-wi="ads"]').value) || 0;
        const w = whatIf(c, price, ads);
        const d = w.profit - c.profit;
        panel.querySelector("[data-wi-out]").innerHTML = `
          <div><div class="k">Прибыль за период</div><div class="v ${signCls(w.profit)}">${rub(w.profit)}</div><div class="d ${signCls(d)}">${Math.round(d) === 0 ? "как сейчас" : (d > 0 ? "+" : "−") + rub(Math.abs(d)) + " к сейчас"}</div></div>
          <div><div class="k">Рентабельность</div><div class="v ${signCls(w.profit)}">${pct(w.margin)}</div><div class="d muted">ДРР ${pct(w.drr)}</div></div>`;
      };
      panel.addEventListener("input", upd); upd();
    });
  }
  function unitModel(c) {
    const q = c.units > 0 ? c.units : 1;
    const price = c.rev / q;
    const pctPart = c.rev > 0 ? (c.comm + c.acq) / c.rev : 0;
    const fixed = (c.logi + c.internal - c.acq - c.comp + c.ads) / q + (c.cost || 0) + cleanMoney(state.internal);
    return { q, price, pctPart, fixed };
  }
  function priceFor(c, margin) {
    const m = unitModel(c), t = taxRate(), v = vatShare();
    if (state.tax.base === "profit") {
      if (margin === 0) { const den = 1 - m.pctPart - v; return den > 0 ? m.fixed / den : null; }
      const den = (1 - m.pctPart - v) * (1 - t) - margin; return den > 0 ? (m.fixed * (1 - t)) / den : null;
    }
    const den = 1 - m.pctPart - v - t * (1 - v) - margin; return den > 0 ? m.fixed / den : null;
  }
  function whatIf(c, newPrice, newAds) {
    const m = unitModel(c);
    const revenue = newPrice * m.q;
    const nonAd = c.logi + c.internal - c.acq - c.comp + ((c.cost || 0) + cleanMoney(state.internal)) * m.q;
    const pre = revenue * (1 - m.pctPart) - nonAd - newAds;
    const t = taxRate();
    const vat = Math.max(0, revenue) * vatShare();
    const tax = t ? (state.tax.base === "profit" ? Math.max(0, pre - vat) * t : Math.max(0, revenue - vat) * t) : 0;
    const profit = pre - vat - tax;
    return { profit, margin: revenue ? profit / revenue : 0, drr: revenue ? newAds / revenue : 0 };
  }
  function itemPanel(p, c, o) {
    const stock = D.stocks?.[p.pid];
    const head = `<h2>${chip(p.mp)} ${esc(storeName(p.store))} ${c ? `<span class="flags">${flagIcons(c)}</span>` : ""}</h2>
      <p class="muted small">Остаток ${stock ? int(stock.fbo + stock.fbs) + " шт" : "—"} · заказов за 28 дней ${o ? int(o.qty - o.cq) : 0} · цена на витрине ${rub(p.price)}</p>`;
    if (!c || c.units <= 0) return `<section class="panel" data-pid="${esc(p.pid)}">${head}<p class="muted">За этот период выкупов нет — разложить расходы на одну продажу нельзя.</p>
      ${c ? `<p class="small">Расходы за период: ${rub(c.mpCost + c.ads)}${c.ads ? `, из них реклама ${rub(c.ads)}` : ""}.</p>` : ""}</section>`;
    const q = c.units, price = c.rev / q;
    const vals = LINES.map(([f, name, src, color]) => {
      if (typeof src === "object") src = src[p.mp] || "";
      let v = c[f], how = `${src}. ${rub(v)} за период ÷ ${int(q)} шт`;
      if (f === "internal" && c.comp) { v = c.internal - c.comp; how += `; компенсации ${rub(c.comp)} вычтены`; }
      if (f === "cogs") { v = c.cost == null ? null : c.cogs; how = c.cost == null ? "Не указана — прибыль завышена" : `${rub(c.cost)} за 1 шт, из настроек`; }
      if (f === "vat") how = vatShare() ? `${state.vat}% внутри цены: выручка × ${state.vat}/${100 + state.vat}` : "Без НДС (меняется в настройках)";
      if (f === "ownCosts") how = cleanMoney(state.internal) ? `${rub2(state.internal)} на 1 шт, из настроек (упаковка, фулфилмент…)` : "Не указаны в настройках";
      if (f === "tax") how = taxRate() ? `${state.tax.rate}% ${state.tax.base === "profit" ? "от «доходы минус расходы»" : "от выручки"}${vatShare() ? " без НДС" : ""}` : "Не указан в настройках";
      return { f, name, how, color, unit: v == null ? null : v / q };
    }).filter((x) => (x.f !== "vat" || vatShare()) && (x.f !== "ownCosts" || cleanMoney(state.internal)));
    const spent = vals.reduce((s, x) => s + Math.max(0, x.unit || 0), 0);
    const unitProfit = c.profit / q;
    const scale = Math.max(price, spent) || 1;
    const segs = vals.filter((x) => x.unit > 0).map((x) => `<span style="width:${(x.unit / scale) * 100}%;background:${x.color}" title="${esc(x.name)}: ${rub(x.unit)}"></span>`).join("");
    const rest = unitProfit >= 0 ? `<span class="rest-profit" style="width:${(unitProfit / scale) * 100}%"></span>` : "";
    const mark = spent > price ? `<i class="fall-price" style="left:${(price / scale) * 100}%"></i>` : "";
    return `
      <section class="panel" data-pid="${esc(p.pid)}">
        ${head}
        <div class="fall" aria-hidden="true"><div class="fall-bar">${segs}${rest}${mark}</div>
          <div class="fall-cap"><span>Расходы ${rub(spent)}</span><span>${unitProfit >= 0 ? "Остаётся " + rub(unitProfit) : "Не хватает " + rub(-unitProfit)}</span></div></div>
        <ul class="lines">
          <li class="first"><i></i><span class="ttl">Цена продажи</span><span class="val">${rub(price)}</span>
            <span class="how">Выручка ${rub(c.rev)} ÷ ${int(q)} шт (выкуплено ${int(c.sold)}, возвратов ${int(c.ret)})</span></li>
          ${vals.map((x) => `<li><i class="dot" style="background:${x.color}"></i><span class="ttl">${x.name}</span>
            <span class="val">${x.unit == null ? "—" : Math.round(x.unit) === 0 ? "0 ₽" : x.unit < 0 ? "+" + rub(-x.unit) : "−" + rub(x.unit)}</span><span class="how">${esc(x.how)}</span></li>`).join("")}
          <li class="result"><i></i><span class="ttl">Чистая прибыль с 1 шт</span><span class="val ${signCls(unitProfit)}">${rub(unitProfit)}</span>
            <span class="how">Рентабельность ${pct(c.margin)} · ROI ${pct(c.roi)} · за период ${rub(c.profit)}${c.shared ? ` · из расходов ${rub(c.shared)} — общие расходы магазина, поделённые по выручке` : ""}</span></li>
        </ul>
        <div class="prices">
          <div><div class="k">Минимальная цена без убытка</div><div class="v">${rub(priceFor(c, 0))}</div></div>
          <div><div class="k">Цена для рентабельности ${state.thresholds.margin}%</div><div class="v">${rub(priceFor(c, state.thresholds.margin / 100))}</div></div>
        </div>
        <div class="whatif">
          <h3>Что если</h3>
          <p class="muted small">Меняется только здесь, в кабинеты ничего не уходит. Выкупы считаем теми же (принято).</p>
          <div class="whatif-grid">
            <div class="field"><label for="wp-${esc(p.pid)}">Цена, ₽</label><input type="number" inputmode="decimal" min="0" step="any" id="wp-${esc(p.pid)}" data-wi="price" value="${Math.round(price * 100) / 100}"></div>
            <div class="field"><label for="wa-${esc(p.pid)}">Реклама за период, ₽</label><input type="number" inputmode="decimal" min="0" step="any" id="wa-${esc(p.pid)}" data-wi="ads" value="${Math.round(c.ads * 100) / 100}"></div>
          </div>
          <div class="whatif-out" data-wi-out></div>
        </div>
      </section>`;
  }

  // ================= Заказы (как «Аналитика → Заказы» в LiteStat) =================
  function ordRows(from, to, scheme, byDate = false) {
    const take = (rows) => {
      const m = new Map();
      for (const r of rows || []) {
        if (r[0] < from || r[0] > to || !storeOk(r[1])) continue;
        const key = byDate ? r[0] + "|" + r[1] : r[1];
        const x = m.get(key) || { date: r[0], pid: r[1], qty: 0, sum: 0, cq: 0, cs: 0, unpriced: 0 };
        x.qty += r[2]; x.sum += r[3]; x.cq += r[4]; x.cs += r[5]; x.unpriced += r[6] ?? (r[3] === 0 && IX.prod.get(r[1])?.mp === "ozon" ? r[2] - r[4] : 0); m.set(key, x);
      }
      return m;
    };
    if (scheme === "fbs") return take(D.ordersFbs);
    const all = take(D.orders);
    if (scheme === "all") return all;
    const fbs = take(D.ordersFbs);
    for (const [pid, f] of fbs) { const a = all.get(pid); if (a) { a.qty -= f.qty; a.sum -= f.sum; a.cq -= f.cq; a.cs -= f.cs; a.unpriced -= f.unpriced; } }
    return all;
  }
  let UNIT = null; // запомненные средние расходы на товар (пересчёт при смене магазина или данных)
  function unitCosts() {
    const tag = D.generatedAt + "|" + state.view.stores;
    if (UNIT && UNIT.tag === tag) return UNIT;
    const to = IX.finToMax, from = addDays(to, -27);
    const fin = aggFin(from, to, { allocate: false });
    const per = new Map(), store = new Map();
    const mk = (a) => {
      const units = a.sold - a.ret;
      return { commR: a.rev > 0 ? a.comm / a.rev : null, logiU: units > 0 ? a.logi / units : null };
    };
    const blank = () => ({ rev: 0, sold: 0, ret: 0, comm: 0, acq: 0, logi: 0, stor: 0, acc: 0, pen: 0, comp: 0 });
    for (const [pid, a] of fin.byP) {
      per.set(pid, mk(a));
      const sid = storeOf(pid), t = store.get(sid) || blank();
      for (const f in t) t[f] += a[f] || 0;
      store.set(sid, t);
    }
    const st = new Map([...store].map(([sid, a]) => [sid, mk(a)]));
    const recent = new Map((D.orderAverages || []).map(([pid, comm, logi, count]) => [pid, { comm, logi, count }]));
    const closed = new Map((D.orderMonths || []).map(([month, pid, factor, fees]) =>
      [month + "|" + pid, { factor, fees }]));
    UNIT = { tag, per, st, recent, closed, rateFor:window.UnitkaEstimate.rates(D) };
    return UNIT;
  }
  function ordCalc(pid, o, fact, expenses, evidence, scheme) {
    const U = unitCosts();
    const own = U.per.get(pid), sh = U.st.get(storeOf(pid)) || {};
    const pick = (f) => own?.[f] ?? sh[f] ?? 0;
    const qty = o.qty - o.cq, sum = o.sum - o.cs;
    const [covered, coveredSum, revenue, factComm, factLogi, ret, netSold, logiOnlyQty, refund, refundQty] = fact;
    const [both, commQty, commSum, logiQty, cancelledWithFact, cancelledWithoutCharges] = evidence || [0, covered, coveredSum, covered + logiOnlyQty, 0, 0];
    const estimate = U.recent.get(pid);
    const ozon = IX.stores.get(storeOf(pid))?.mp === "ozon";
    const priorMonth = addDays(o.date.slice(0, 7) + "-01", -1).slice(0, 7);
    const month = ozon ? U.closed.get(priorMonth + "|" + pid) : null;
    const missingCommission = Math.max(0, qty - commQty), missingLogistics = Math.max(0, qty - logiQty);
    const openAmount = Math.max(0, sum - commSum);
    const currentMonth = o.date.slice(0,7);
    const fbs=expenses.fbs, fbsEvidence=expenses.fbsEvidence;
    const feeSources=new Set();
    const projected=window.UnitkaEstimate.forecast({
      source:name=>feeSources.add(name),
      nearby:ozon?(n,total,kind)=>U.rateFor.nearby(pid,o.date,n,total,kind):null,
      sameDay:ozon?(n,total,kind)=>U.rateFor.sameDay(pid,o.date,n,total,kind):(n,total,kind)=>U.rateFor.wbToday(pid,o.date,n,total,kind),
      qty:missingCommission,amount:openAmount,scheme,evidence,fbsEvidence,
      fbsQty:(fbs?.qty??0)-(fbs?.cq??0)-(fbsEvidence?.[1]??0),
      fbsSum:(fbs?.sum??0)-(fbs?.cs??0)-(fbsEvidence?.[2]??0),
      fees:ozon?U.closed.get(currentMonth+"|"+pid)?.fees:null,prior:month?.fees,
      rateFor:(n,total,kind)=>U.rateFor(pid,o.date,n,total,kind,ozon),
      average:estimate?.comm,storeRate:pick("commR")
    });
    const acqForecast=ozon || !IX.wbLinked.has(storeOf(pid)) || o.unpriced || ret || !missingCommission ? 0 :
      U.rateFor.acquiring(pid,o.date,openAmount,commQty || factComm,IX.acquiring);
    const comm = factComm + projected.value + acqForecast;
    const openFbs=(fbs?.qty??0)-(fbs?.cq??0)-(fbsEvidence?.[3]??0);
    const shipping=evidence ? U.rateFor.shipping(pid,o.date,scheme,missingLogistics,openFbs) : null;
    const lite=!D.demo && state.liteDelivery[o.date]?.[pid];
    const liteAmount=window.UnitkaOrderCheck.liteShipping(lite,qty,scheme,
      ret || refund || logiQty || factLogi || logiOnlyQty || o.unpriced);
    const useLite=liteAmount!==null;
    const logi = liteAmount ?? (factLogi + (shipping ?? missingLogistics * (estimate?.logi ?? pick("logiU"))));
    // У заказа одна цена. Выручка по дате начисления нужна только для восстановления пропущенной цены.
    const income = o.unpriced ? revenue + Math.max(0, sum - coveredSum) : sum - refund;
    const units = Math.max(0, qty - ret);
    const cost = costFor(pid, o.date);
    const cogs = typeof cost === "number" ? cost * units : 0;
    const ownCosts = units * cleanMoney(state.internal);
    const { ads, internal, comp } = expenses;
    const estimatedPay = income + comp - comm - logi - ads - internal;
    const pre = estimatedPay - ownCosts - cogs;
    const base=ozon ? window.UnitkaEstimate.orderBase(sum,refund,coveredSum+(fact[15]||0),units,netSold,
      state.orderTaxHistory[currentMonth]?.[pid] ?? state.orderTaxHistory[priorMonth]?.[pid],
      U.closed.get(currentMonth+"|"+pid)?.factor,month?.factor,fact.slice(10,14)) : null;
    const useOzonForecast = !!base?.pending;
    const grossTaxBase = ozon ? base.gross : Math.max(0, (expenses.buyerSum ?? income) + comp);
    const vat = grossTaxBase * vatShare();
    const taxBase = state.tax.base === "profit" ? Math.max(0, pre - vat) : Math.max(0, grossTaxBase - vat);
    const t = taxRate();
    const tax = taxBase * t;
    return { pid, qty, sum, liteUnits:useLite?qty:0, liteAdjusted:useLite&&lite.qty!==qty?qty:0, pendingRefund:fact[14]||0, feeSources, splitShipping:!useLite&&shipping!=null, orders: o.qty, cq: o.cq, cs: o.cs, unpriced: o.unpriced, covered, ret, refund, refundQty,
      coveredSum, revenue, factComm, factLogi, commQty, commSum, logiQty, acqForecast, commForecast: comm - factComm,
      linkedBase:base?.linked??0, buyerPaid:base?.paid??0, coPaid:base?.co??0, withMonth: base?.monthly??0, pendingBase:base?.pending??0, grossTaxBase,
      fullFact: both + cancelledWithFact + cancelledWithoutCharges, partialFact: Math.max(0, commQty + logiQty - 2 * both),
      netSold, comm, logi, ads, internal, comp, estimatedPay, ownCosts, cogs, vat, taxBase, tax, useOzonForecast, ozon, adsEstimated: expenses.adsEstimated,
      profit: pre - vat - tax, noCost: typeof cost !== "number" && units > 0,
      fallback: (projected.fallback) || (!useLite && missingLogistics > 0 && shipping==null && estimate?.logi == null),
      noHist: (projected.fallback && (own?.commR ?? sh.commR) == null) ||
        (!useLite && missingLogistics > 0 && shipping==null && estimate?.logi == null && (own?.logiU ?? sh.logiU) == null) };
  }
  function ordPeriod(from, to, scheme, detail = false) {
    const orders = ordRows(from, to, scheme, true);
    const all = scheme === "all" ? orders : ordRows(from, to, "all", true);
    const fbsCharges = new Map();
    const byFbs = scheme === "all" ? ordRows(from, to, "fbs", true) : null;
    const fact = new Map(), evidence = new Map(), costs = new Map(), sizes = new Map(), buyerSums = new Map();
    const inPeriod = (date, pid) => date >= from && date <= to && storeOk(pid);
    function addFacts(map, key, values) {
      const row = map.get(key) || Array(values.length).fill(0);
      values.forEach((value, idx) => { row[idx] = (row[idx] ?? 0) + (value ?? 0); });
      map.set(key, row);
    }
    const pendingReturns=new Map();
    for(const [date,pid,,,,,,extras] of D.ozonReturns||[]){
      if(!extras || !orders.has(date+"|"+pid))continue;
      for(const row of extras)pendingReturns.set(date+"|"+pid+"|"+row[0],row);
    }
    for(const [kind,lines] of [D.orderFinFbo,D.orderFinFbs].entries()){
      if(scheme!=="all" && Number(scheme==="fbs")!==kind)continue;
      for(const [date,pid,...stats] of lines||[]){
        const id=date+"|"+pid, order=orders.get(id);
        if(!order)continue;
        const pending=pendingReturns.get(id+"|"+kind);
        const value=pending?window.UnitkaEstimate.pendingReturn(stats,pending,order.qty-order.cq,order.sum-order.cs):stats;
        if(value.length>14)for(let i=10;i<14;i++)value[i]??=0;
        addFacts(fact,id,value);
      }
    }
    for (const [date, pid, fbs, ...stats] of D.orderEvidence || []) {
      const id = date + "|" + pid;
      if (orders.has(id) && (scheme === "all" || Number(scheme === "fbs") === fbs)) {
        addFacts(evidence,id,stats);
        if(fbs) addFacts(fbsCharges,id,stats);
      }
    }
    for (const [date, pid, , qty, fbs] of D.orderSizes || []) {
      const id = date + "|" + pid;
      if (!orders.has(id)) continue;
      const size = sizes.get(id) || { count: 0, qty: 0, share: 0 };
      size.count++;
      size.qty += qty;
      size.share += scheme === "all" ? 1 : qty ? (scheme === "fbs" ? fbs : qty - fbs) / qty : 0;
      sizes.set(id, size);
    }
    for (const [date, pid, qty, seller, buyer] of D.orderPrices || []) {
      const id = date + "|" + pid, full = all.get(id);
      if (!full || !(qty > 0 && buyer > 0 && seller >= buyer)) continue;
      const paid=window.UnitkaEstimate.wbPayment(full.qty-full.cq,full.sum-full.cs,qty,seller,buyer,full.unpriced);
      if(paid!=null)buyerSums.set(id,paid);
    }
    const internalByStore=new Map(), internalByProduct=new Map(), costGaps=new Map();
    const copyCheck={missing:0,total:0,different:0};
    const expenses = () => ({ ads: 0, internal: 0, comp: 0 });
    const fields = ["ads", "internal", "comp"];
    const credits=new Map();
    const offsets = new Map((D.orderOffsets || []).filter(([date,pid])=>inPeriod(date,pid))
      .map(([date,pid,amount,pen])=>[date+"|"+pid,{amount,pen}]));
    for (const r of D.fin) {
      if (!inPeriod(r[0], r[1])) continue;
      const id = r[0] + "|" + r[1];
      const entry = costs.get(id) || expenses();
      entry.ads += r[F.ads] || 0;
      const offset=offsets.get(id);
      const correction=offset && Number.isFinite(offset.amount) && Math.abs(r[F.pen]-offset.pen)<.005 ? offset.amount : 0;
      const parts=[r[F.stor]||0,r[F.acc]||0,(r[F.pen]||0)+correction,r[F.acq]||0,r[F.serviceLogi]||0];
      if(IX.credits.has(id)){
        credits.set(id,IX.credits.get(id));
        parts[3]=0;
      }
      entry.internal+=parts.reduce((sum,x)=>sum+x,0);
      if(detail && scheme==="all"){
        addFacts(internalByStore,storeOf(r[1]),parts);
        addFacts(internalByProduct,r[1],parts);
      }
      entry.comp += r[F.comp] || 0;
      costs.set(id, entry);
    }
    const defectFees=new Map();
    for(const [id,cents] of IX.wbDefects){
      const pid=id.slice(11);
      if(!cents || !inPeriod(id.slice(0,10),pid))continue;
      const entry=costs.get(id)||expenses(), fee=cents/100;
      entry.internal+=fee;
      costs.set(id,entry);
      if(detail && scheme==="all"){
        addFacts(internalByStore,storeOf(pid),[0,0,0,0,fee]);
        addFacts(internalByProduct,pid,[0,0,0,0,fee]);
        defectFees.set(pid,(defectFees.get(pid)||0)+fee);
      }
    }
    const acquiringShift=new Map(), serviceShifts=new Map();
    for(const [id,values] of IX.serviceMoves){
      const pid=id.slice(11);
      if(!inPeriod(id.slice(0,10),pid))continue;
      const parts=values.map(v=>v/100);
      const entry=costs.get(id)||expenses();
      entry.internal+=parts.reduce((s,n)=>s+n,0);
      costs.set(id,entry);
      if(detail && scheme==="all"){
        addFacts(internalByStore,storeOf(pid),parts);
        addFacts(internalByProduct,pid,parts);
        addFacts(serviceShifts,pid,parts);
      }
    }
    for(const [id,cents] of IX.acquiring){
      const pid=id.slice(11);
      if(!cents || !inPeriod(id.slice(0,10),pid))continue;
      const entry=costs.get(id)||expenses();
      const delta=cents/100;
      entry.internal+=delta;
      costs.set(id,entry);
      if(detail && scheme==="all"){
        addFacts(internalByStore,storeOf(pid),[0,0,0,delta,0]);
        addFacts(internalByProduct,pid,[0,0,0,delta,0]);
        acquiringShift.set(pid,(acquiringShift.get(pid)||0)+delta);
      }
    }
    // Расход текущего дня WB есть в статистике, но ещё не в начислениях.
    const liveDays=new Map(reportStores().filter(st=>st.mp==="wb"&&st.wbAdsAt).map(st=>[st.id,dayStr(new Date(st.wbAdsAt))]));
    for(const [date,pid,amount] of D.ads||[]) if(liveDays.get(storeOf(pid))===date && inPeriod(date,pid)){
      const id=date+"|"+pid, cost=costs.get(id)||expenses();
      cost.ads=amount; costs.set(id,cost);
    }
    const { fallback, pending } = window.UnitkaOrderCheck.pendingAds(reportStores(), costs, D.funnel,
      D.demo ? null : state.ozonPerformance, from, to);
    for (const [id, spend] of fallback) {
      const cost = costs.get(id) || expenses();
      cost.ads = spend;
      costs.set(id, cost);
    }
    const allocation=window.UnitkaOrderCheck.allocateAds(reportStores(),costs,D.funnel,all,from,to);
    const T = { liteUnits:0, liteAdjusted:0, orders: 0, cq: 0, cs: 0, unpriced: 0, covered: 0, fullFact: 0, partialFact: 0, qty: 0, sum: 0,
      coveredSum: 0, revenue: 0, factComm: 0, factLogi: 0, commQty: 0, commSum: 0, logiQty: 0, acqForecast: 0, commForecast: 0,
      linkedBase:0, buyerPaid:0, coPaid:0, withMonth: 0, pendingBase:0, grossTaxBase:0,
      netSold: 0, comm: 0, logi: 0, ads: 0, internal: 0, comp: 0, estimatedPay: 0, ownCosts: 0, cogs: 0, vat: 0, taxBase: 0, tax: 0,
      profit: 0, ret: 0, refund: 0, pendingRefund:0, refundQty: 0 };
    const numberFields = Object.keys(T);
    const grouped = new Map(), storeAdjustments = new Map();
    function addAdjustment(pid, amounts, sign = 1) {
      const id = storeOf(pid);
      const group = storeAdjustments.get(id) || expenses();
      for (const field of fields) group[field] += sign * amounts[field];
      storeAdjustments.set(id, group);
    }
    for (const [id, order] of orders) {
      const { pid } = order, full = all.get(id);
      const placed = full.qty - full.cq;
      const share = placed > 0 ? (order.qty - order.cq) / placed : 0;
      const cost = costs.get(id) || expenses(), size = sizes.get(id);
      const card = IX.prod.get(pid);
      const wb = card?.mp === "wb";
      const sizeCount = card?.adSizeCount;
      const sized = wb && sizeCount > 0 && size?.qty === placed && size.count <= sizeCount;
      const adShare = sized ? size.share / sizeCount : share;
      const accounting = { internal: cost.internal * (scheme === "all" ? 1 : share),
        comp: cost.comp * (scheme === "all" ? 1 : share), ads: cost.ads * adShare,
        adsEstimated: allocation.estimated.has(id) || fallback.has(id) || (wb && Boolean(cost.ads && placed && !sized && sizeCount !== 1)) };
      if (wb && buyerSums.has(id) && full.sum > full.cs) {
        const net = order.sum - order.cs - (fact.get(id)?.[8] ?? 0);
        accounting.buyerSum = buyerSums.get(id) * net / (full.sum - full.cs);
      }
      const exact = evidence.get(id);
      accounting.fbs=byFbs?.get(id); accounting.fbsEvidence=fbsCharges.get(id);
      const row = ordCalc(pid, order, fact.get(id) || Array(10).fill(0), accounting,
        exact || (Array.isArray(D.orderEvidence) ? Array(6).fill(0) : null), scheme);
      if(detail && row.qty>row.ret){
        const units=row.qty-row.ret;
        if(sharedCosts && !D.demo && !state.costSync){
          const price=copyCost(pid,order.date,card?.offerId);
          if(price==null)copyCheck.missing+=units;
          else copyCheck.total+=price*units;
          if(price!==costFor(pid,order.date))copyCheck.different+=units;
        }
      }
      if(detail && row.noCost){
        if(!costGaps.has(pid))costGaps.set(pid,[]);
        costGaps.get(pid).push([order.date,row.qty-row.ret]);
      }
      const fbs = byFbs?.get(id);
      row.fbsOrders = scheme === "fbs" ? row.qty : scheme === "fbo" ? 0 : (fbs?.qty ?? 0) - (fbs?.cq ?? 0);
      const product = grouped.get(pid);
      if (!product) grouped.set(pid, row);
      else {
        for (const field of numberFields) product[field] += row[field];
        product.fbsOrders += row.fbsOrders;
        for(const name of row.feeSources)product.feeSources.add(name);
        for (const field of ["splitShipping", "noCost", "fallback", "noHist", "useOzonForecast", "adsEstimated"]) product[field] ||= row[field];
      }
    }
    const rows = [...grouped.values()];
    for (const row of rows) for (const field of numberFields) T[field] += row[field];
    if (scheme === "all") {
      const totalExpenses = expenses();
      for (const [id, cost] of costs) {
        for (const field of fields) totalExpenses[field] += cost[field];
        if (detail) addAdjustment(id.slice(11), cost);
      }
      if (detail) for (const row of rows) addAdjustment(row.pid, row, -1);
      const adjustment = (totalExpenses.comp - T.comp) - (totalExpenses.ads - T.ads) - (totalExpenses.internal - T.internal);
      T.profit += adjustment;
      T.estimatedPay += adjustment;
      Object.assign(T, totalExpenses);
    }
    const rate = (completed, cancelled) => completed + cancelled > 0 && T.netSold <= completed ? Math.max(0, T.netSold) / (completed + cancelled) : null;
    T.buy = rate(T.covered, 0);
    T.buyWithCancels = rate(T.covered, T.cq);
    T.rent = T.sum > 0 ? T.profit / T.sum : null;
    T.roi = T.cogs > 0 ? T.profit / T.cogs : null;
    T.drr = T.sum > 0 ? T.ads / T.sum : null;
    return { rows, T, credits, defectFees, serviceShifts, acquiringShift, copyCheck, costGaps, internalByStore, internalByProduct, storeAdjustments, allocation, pending, adEstimate: fallback.size > 0, evidenceAvailable: Array.isArray(D.orderEvidence) };
  }
  function ordByTime(from, to, scheme, hourly, scope = state.view.stores) {
    const qty = new Map(), sum = new Map();
    const inScope = (pid) => scope === "all" || storeOf(pid) === scope;
    if (hourly) {
      for (const r of D.ordH || []) {
        if (r[0] < from || r[0] > to || !inScope(r[1])) continue;
        const q = scheme === "fbs" ? r[5] : scheme === "fbo" ? r[3] - r[5] : r[3];
        const s = scheme === "fbs" ? r[6] : scheme === "fbo" ? r[4] - r[6] : r[4];
        qty.set(r[2], (qty.get(r[2]) || 0) + q); sum.set(r[2], (sum.get(r[2]) || 0) + s);
      }
    } else {
      const add = (rows, sign) => { for (const r of rows || []) { if (r[0] < from || r[0] > to || !inScope(r[1])) continue;
        qty.set(r[0], (qty.get(r[0]) || 0) + sign * (r[2] - r[4])); sum.set(r[0], (sum.get(r[0]) || 0) + sign * (r[3] - r[5])); } };
      if (scheme === "fbs") add(D.ordersFbs, 1); else { add(D.orders, 1); if (scheme === "fbo") add(D.ordersFbs, -1); }
    }
    return { qty, sum };
  }
  function barChart(cols, cur, prev, labelOf, fmt, legend, extra = []) {
    const W = Math.max(300, Math.min(900, (app.clientWidth || 600) - 64)), H = 200, padB = 22;
    const vals = cols.map((c) => cur.get(c) || 0), pv = prev ? cols.map((c) => prev.get(c) || 0) : [];
    const max = Math.max(1, ...vals, ...pv, ...extra.flatMap(({ values }) => cols.map((key) => values.get(key) || 0)));
    const bw = W / cols.length;
    const y = (v) => H - padB - (v / max) * (H - padB - 14);
    const bars = vals.map((v, i) => `<rect x="${(i * bw + bw * 0.15).toFixed(1)}" y="${y(v).toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${(H - padB - y(v)).toFixed(1)}" rx="2" class="bar"><title>${esc(labelOf(cols[i]))}: ${esc(fmt(v))}</title></rect>`).join("");
    const line = pv.length ? `<path class="prev" d="${pv.map((v, i) => `${i ? "L" : "M"}${(i * bw + bw / 2).toFixed(1)},${y(v).toFixed(1)}`).join("")}"/>` : "";
    const extras = extra.map(({ name, color, values }) => {
      const points = cols.map((key, index) => `${(index * bw + bw / 2).toFixed(1)},${y(values.get(key) || 0).toFixed(1)}`).join(" ");
      return `<polyline class="orders-series" stroke="${color}" points="${points}"><title>${esc(name)}</title></polyline>`;
    }).join("");
    const step = Math.ceil(cols.length / 8);
    const ticks = cols.map((c, i) => (i % step === 0 ? `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${H - 5}" text-anchor="middle">${esc(labelOf(c))}</text>` : "")).join("");
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(legend)}"><line x1="0" x2="${W}" y1="${y(max)}" y2="${y(max)}" class="grid"/>
      <text x="${W}" y="${y(max) - 3}" text-anchor="end">${esc(fmt(max))}</text>${bars}${line}${extras}${ticks}</svg>`;
  }
  const deltaN = (cur, prev) => { // для расходов: без окраски «хорошо/плохо»
    if (!prev) return "";
    const d = (cur - prev) / Math.abs(prev);
    return `<span class="delta">${d >= 0 ? "+" : "−"}${nf0.format(Math.abs(d * 100))}%</span>`;
  };
  const METRIC_HELP = {
    name: "Товар и его артикул в выбранном магазине.",
    orders: "Все оформленные заказы в штуках, включая те, которые затем отменили.",
    cq: "Количество отменённых товаров по дате оформления заказа. Доля отмен — отменённые штуки ÷ все заказанные штуки.",
    sum: "Сумма и количество за вычетом отмен. WB передаёт цену со скидкой продавца, Ozon — цену товара из отправления. По этим полям считаются суммы в Юнитке.",
    covered: "Штуки с фактом по комиссии и логистике плюс подтверждённые отмены до отгрузки без начислений, делённые на все заказанные штуки. Для старых выгрузок, где таких признаков нет, доля недоступна.",
    ret: "Возвращённые штуки из отчётов, привязанные к дате оформления исходного заказа.",
    units: "Штуки из отчётов о продажах за вычетом возвращённых штук.",
    rev: "Выручка по отчётам маркетплейса за вычетом возвратов.",
    comm: "По связанным продажам берём начисления. Прогноз рассчитываем отдельно для FBO и FBS. На Ozon сначала проверяем ставку отправления по количеству и сумме, затем закрытый месяц заказа и цену товара, начисления за тот же день по той же схеме и средней цене, затем прошлый месяц. Затем для WB и Ozon проверяем фактическую ставку за предыдущие 28 дней от 3 шт. На Ozon нужна та же средняя цена, на WB допускаем отклонение до 10%. Если точной цены нет, на Ozon проверяем устойчивую ставку по той же схеме за 14 дней при отличии цены до 5%, от двух дней и пяти штук. Дальше используем среднее по выкупам или долю комиссии из отчётов. Для WB при наличии пяти выкупов за тот же день используем ставку той же схемы при расхождении цены до 1%. Для WB прогноз эквайринга относится только к сумме без начисленной комиссии. Используем данные за 28 дней от пяти продаж. При частичном выкупе от пяти штук берём ставку по выкупам этого дня, если она сопоставима с историей.",
    logi: "Доставка и возврат конкретных заказов. К начислениям добавляем прогноз только на оставшиеся штуки. Для товаров с обеими схемами считаем отдельно FBO и FBS по предыдущим 28 дням без отмен и возвратов, от 3 шт. на схему. Иначе используем среднее по последним выкупам или по финансовому отчёту.",
    ads: "Показатели включают весь подтверждённый расход. В таблице Ozon расход дня относится к заказам SKU. WB делит расход дня поровну между размерами карточки. Если известны размеры не всех заказов, используется оценка по штукам.",
    internal: "Начисления из отчётов за выбранные даты. Сюда входят кросс-докинг, непредвиденная логистика, хранение, приёмка, утилизация, подписки, эквайринг, штрафы и другие услуги. Подтверждённый эквайринг WB и Ozon по связанным заказам относится к дате заказа. Начисления без артикула входят в итог магазина.",
    comp: "Компенсации и прочие возмещения, полученные от маркетплейса по данным отчётов.",
    cogs: "Себестоимость одной штуки из настроек × количество штук с учётом известных возвратов.",
    ownCosts: "Ваши затраты на штуку из настроек, например упаковка или фулфилмент.",
    vat: "НДС по ставке из настроек. Доля НДС в сумме равна ставке, делённой на 100 плюс ставка.",
    taxBase: "Для Ozon приоритет у ручных уточнений. По выкупам берём оплату и софинансирование из начислений. Если их нет, используем коэффициент месяца заказа или предыдущего месяца. Для остатка без данных используем 80%. Для WB берём оплату покупателя или оценку по тому же артикулу и дню, иначе цену продавца. Учитываем возвраты и компенсации. Из базы УСН «Доходы» вычитается выделенный НДС.",
    tax: "Налог по ставке и базе из настроек. При расчёте базы из доходов вычитается НДС.",
    forecast: "Из суммы после отмен вычитаем возвраты, комиссию, логистику, рекламу, внутренние и свои расходы, себестоимость, НДС и налог. Прибавляем компенсации. Недостающие комиссию и доставку оцениваем по истории выкупов.",
    profit: "Выручка и компенсации по отчётам за период за вычетом фактических начислений площадки, рекламы, себестоимости, своих расходов, НДС и налога.",
    rent: "Прогноз прибыли ÷ сумма заказов без отмен × 100%.",
    margin: "Чистая прибыль ÷ выручка × 100%.",
    roi: "Прибыль ÷ себестоимость × 100%.",
    orderDrr: "Расходы на рекламу ÷ сумма заказов без отмен × 100%.",
    drr: "Расходы на рекламу ÷ выручка × 100%.",
    daily: "Сумма или количество заказов без отмен, делённые на число календарных дней периода.",
    buy: "Показатель Юнитки: выкуплено за минусом возвратов ÷ завершённые штуки с отчётом. В варианте с отменами они добавлены в знаменатель. Точный знаменатель LiteStat в открытой справке не указан.",
    abc: "Группа товара по его вкладу в прибыль или выручку в зависимости от выбранного режима.",
    pay: "Сумма к перечислению по отчёту площадки до учёта ваших расходов, НДС и налога.",
  };
  function metricHelp(id, name, description = METRIC_HELP[id]) {
    if (!description) return "";
    return `<button type="button" class="metric-help" data-act="metric-help" data-label="${esc(name)}" data-help="${esc(description)}" aria-label="Что значит «${esc(name)}»?">?</button>`;
  }
  const ORDER_EXPENSES = [
    ["comm", "Комиссия"], ["logi", "Логистика"], ["ads", "Реклама"], ["internal", "Внутренние расходы"],
    ["comp", "Компенсации"], ["estimatedPay", "К перечислению (оценка)"], ["cogs", "Себестоимость"], ["taxBase", "База налога"], ["vat", "Невозвратный НДС"], ["tax", "Налог"], ["profit", "Прогноз прибыли"],
  ];
  const ORDER_COLUMN_GROUPS = [
    { main: ["scheme", "Схема отгрузки", String] },
    { main: ["coverage", "Доля факта", pct], label: "Детали факта",
      columns: [["fullFact", "Полный факт, шт.", int], ["partialFact", "Частичный факт, шт.", int]] },
    { main: ["qty", "Итого заказов, шт.", int], label: "Детали количества заказов",
      columns: [["orders", "Заказано, шт.", int], ["cq", "Отменено, шт.", int]] },
    { main: ["sum", "Итого заказов, ₽", rub2] },
    { main: ["refund", "Сумма возвратов", rub2], label: "Детали возвратов",
      columns: [["ret", "Возвращено, шт.", int], ["buyWithCancels", "Выкуп с отменами", pct], ["buy", "Выкуп без отмен", pct]] },
    { main: ["profit", "Прибыль", rub2], label: "Расчёт прибыли",
      columns: ORDER_EXPENSES.filter(([id]) => id !== "profit").map(([id, label]) => [id, label, rub2]) },
    { main: ["margin", "Рентабельность", pct] },
    { main: ["drr", "ДРР заказов", pct] },
    { main: ["salesDrr", "ДРР выкупов", pct] },
  ];
  const ORDER_COLUMNS = ORDER_COLUMN_GROUPS.flatMap(({ main, columns = [] }) => [main, ...columns]);
  function orderAdsCovered(store, from, to) {
    if (!store) return false;
    if (store.mp === "ozon") return store.finTo >= to && (!store.finFrom || store.finFrom <= from);
    if(store.wbAdsWarning) return false;
    const updated = store.updatedAt && dayStr(new Date(store.updatedAt));
    if(store.wbAdsAt && Array.isArray(D.ads)){
      const last=dayStr(new Date(store.wbAdsAt));
      if(to>=last)return false;
      for(let d=from;d<=to;d=addDays(d,1)){
        if(store.wbAdsDays?.includes(d))continue;
        if(!updated || d>=updated || d<addDays(updated,-90) || store.warnings?.some(w=>w.startsWith("Реклама WB:")))return false;
      }
      return true;
    }
    return Boolean(updated && to < updated && from >= addDays(updated, -90) && Array.isArray(D.ads) &&
      !store.warnings?.some((w) => w.startsWith("Реклама WB:")));
  }
  function drrBreakdown(report,from,to,scheme,coverage){
    const fin=aggFin(from,to,{allocate:false}), byPid=new Map();
    let revenue=0,spend=0,complete=true;
    const stores=reportStores().map(st=>{
      const id=st.id, rows=report.rows.filter(r=>storeOf(r.pid)===id);
      const sum=rows.reduce((t,r)=>t+r.sum,0), unpriced=rows.some(r=>r.unpriced);
      const ads=rows.reduce((t,r)=>t+r.ads,0)+(report.storeAdjustments.get(id)?.ads||0);
      const covered=coverage.get(id);
      const available=covered||ads>0;
      const orders=sum>0&&!unpriced&&available?ads/sum:null;
      const billed=scheme==="all"&&covered&&st.finTo>=to&&(!st.finFrom||st.finFrom<=from);
      const shared=fin.leftovers.find(l=>l.storeId===id);
      let rev=shared?.rev||0, charge=shared?.ads||0;
      for(const [pid,r] of fin.byP)if(storeOf(pid)===id){
        rev+=r.rev;charge+=r.ads;
        if(billed && !shared?.ads && r.rev>0)byPid.set(pid,r.ads/r.rev);
      }
      revenue+=rev;spend+=charge;complete=complete&&billed;
      const issue=st.mp==="wb" ? st.wbAdsWarning ||
        (st.warnings?.some(w=>w.startsWith("Реклама WB:"))?"Ошибка сбора рекламы WB":
        "Нет полного отчёта WB"+(st.wbAdsAt||st.updatedAt?" · срез "+dm(dayStr(new Date(st.wbAdsAt||st.updatedAt))):"")) :
        (report.pending.has(id)&&ads>0?"Оценка по Performance · ждём начисления":"Расходы Ozon неполные");
      const status=covered?"":issue;
      return `<div class="drr-shop"><div><b>${esc(st.name)}</b><small>${esc(mpName(st.mp))} · ${available?rub2(ads):"нет данных о расходах"}</small></div>
        <strong>${orders!=null&&!covered?"≈ ":""}${pct(orders)}</strong><strong>${pct(billed&&rev>0?charge/rev:null)}</strong>
        ${status?`<small class="drr-gap">${esc(status)}</small>`:""}</div>`;
    });
    const total=complete&&revenue>0?spend/revenue:null;
    return {byPid,total,html:`<section class="drr-panel"><h3>Доля рекламных расходов</h3>
      <div class="drr-shop drr-label"><span>Магазин</span><span>Заказы</span><span>Выкупы</span></div>
      ${stores.join("")}<p>≈ предварительно по известным расходам. ДРР заказов рассчитан без отмен. ${scheme==="all"?"ДРР выкупов — по начислениям за эти даты с учётом возвратов. По товару скрыт, если расходы магазина не разделены по артикулам.":"Для ДРР выкупов выберите все схемы."}</p></section>`};
  }
  function orderAdsCoverage(from, to, pending) {
    return new Map(reportStores().map((store) => [store.id, !pending.has(store.id) && orderAdsCovered(store, from, to)]));
  }
  const allOrderAdsCovered = (coverage) => coverage.size > 0 && [...coverage.values()].every(Boolean);
  function orderTableMetrics(row, adsCovered, evidenceAvailable) {
    const ratio = (amount) => !row.unpriced && row.sum > 0 ? amount / row.sum : null;
    const buyFrom = (qty) => qty > 0 && row.netSold <= row.covered ? Math.max(0, row.netSold) / qty : null;
    const scheme = row.qty > 0 && row.fbsOrders != null ? row.fbsOrders <= 0 ? "FBO" :
      row.fbsOrders >= row.qty ? "FBS" : "FBO / FBS" : null;
    const refund = row.ret > 0 ? (row.refundQty >= row.ret ? row.refund : null) : row.qty > 0 && row.covered >= row.qty ? 0 : null;
    return { ...row, scheme, refund, buy: buyFrom(row.covered), buyWithCancels: buyFrom(row.covered + row.cq),
      fullFact: evidenceAvailable ? row.fullFact : null, partialFact: evidenceAvailable ? row.partialFact : null,
      coverage: evidenceAvailable && row.orders > 0 ? Math.min(1, row.fullFact / row.orders) : null,
      sum: row.unpriced ? null : row.sum, profit: row.unpriced ? null : row.profit, margin: ratio(row.profit),
      ads: adsCovered || row.ads ? row.ads : null, drr: adsCovered || row.ads>0 ? ratio(row.ads) : null,
      drrStatus: !adsCovered && !row.ads ? "Нет данных" : !adsCovered || row.adsEstimated ? "Оценка" : "По отчёту" };
  }
  const orderProduct = (pid) => IX.prod.get(pid) || { name: pid, offerId: "", store: storeOf(pid), mp: "", sku: "" };
  function bindOrderTable(report, from, to, covered) {
    const host = app.querySelector("#order-list");
    const search = host.querySelector("[type=search]");
    const products = host.querySelector("#order-product-rows");
    const storeRows = host.querySelector("#order-store-rows");
    const pageSize = host.querySelector("[data-order-page-size]");
    const columnHead = host.querySelector("thead tr");
    const prev = host.querySelector('[data-order-page="-1"]'), next = host.querySelector('[data-order-page="1"]');
    const expandedColumns = new Set(route().q.get("tab")==="check"?["profit"]:[]);
    const fullAds = allOrderAdsCovered(covered);
    const sales=report.drrSales;
    const rows = report.rows.filter((r) => r.orders > 0).map((row) => ({
      item: orderProduct(row.pid), value: {...orderTableMetrics(row, covered.get(storeOf(row.pid)), report.evidenceAvailable),salesDrr:sales.byPid.get(row.pid)??null}
    }));
    const fbsOrders = rows.some(({value}) => value.fbsOrders == null) ? null : rows.reduce((sum, {value}) => sum + value.fbsOrders, 0);
    const orderAmounts = new Set(ORDER_EXPENSES.map(([field]) => field));
    const byOrders = Object.fromEntries([...orderAmounts].map((field) => [field, rows.reduce((total, { value }) => total + (value[field] ?? 0), 0)]));
    const total = orderTableMetrics({ ...report.T, fbsOrders }, fullAds, report.evidenceAvailable);
    const orderTotal = orderTableMetrics({ ...report.T, ...byOrders, fbsOrders }, fullAds, report.evidenceAvailable);
    total.salesDrr=sales.total;
    const storeFees = [...report.storeAdjustments].flatMap(([id, row]) => {
      if (![row.ads, row.internal, row.comp].some((v) => Math.abs(v) >= 0.005)) return [];
      const estimate = row.comp - row.ads - row.internal;
      return [{ id, name: storeName(id), value: { profit: estimate, estimatedPay: estimate, ads: row.ads, internal: row.internal, comp: row.comp } }];
    });
    const storeTotal = storeFees.length ? Object.fromEntries(
      ["profit", "estimatedPay", "ads", "internal", "comp"].map((field) => [field, storeFees.reduce((sum, row) => sum + row.value[field], 0)])) : {};
    let columns = [];
    const cells = (values) => columns.map(([field, , format]) => {
      const value = field === "cogs" && values.noCost || values.unpriced && ["estimatedPay", "taxBase", "vat", "tax"].includes(field) ? null : values[field];
      const forecast = field==="profit" && values.noCost ? '<span class="neg small order-value-note">неполная себестоимость</span>' :
        field === "profit" && value != null && values.qty > 0 && (values.fullFact == null || values.fullFact < values.orders || values.adsEstimated || values.useOzonForecast || !fullAds)
        ? '<span class="muted small order-value-note">с прогнозом</span>' : "";
      return `<td class="${field === "profit" && value != null ? signCls(value) : ""}">${value == null ? "—" :
        field === "coverage" ? `<span class="order-coverage"><progress max="1" value="${Math.min(1, value)}" aria-label="Доля фактических данных"></progress>${pct(value)}</span>` : format(value)}${field==="ads"&&values.ozon&&values.adsEstimated?'<span class="muted small order-value-note">оценка</span>':""}${field==="drr" && value!=null && values.drrStatus==="Оценка"?'<span class="muted small order-value-note">оценка</span>':""}${forecast}</td>`;
    }).join("");
    const closedGroups = new Set(["order-store-rows"]);
    const summary = (label, value, group = "", note = "") => `<tr class="order-total"><th scope="row">${group ?
      `<button type="button" class="order-toggle" data-order-toggle="${group}" aria-controls="${group}" aria-expanded="${!closedGroups.has(group)}" aria-label="${label}">${label}</button>` : label}
      ${note ? `<span class="order-value-note muted">${note}</span>` : ""}</th>${cells(value)}</tr>`;
    host.querySelector(".order-phone-totals").innerHTML = `
      <div><span>Заказы без отмен</span><strong>${int(total.qty)} шт.</strong></div>
      <div><span>Прибыль</span><strong class="${total.profit == null ? "" : signCls(total.profit)}">${total.profit == null ? "—" : rub2(total.profit)}</strong></div>`;
    const adNote = host.querySelector(".order-ad-note");
    if (adNote) adNote.hidden = fullAds;
    let sort = "sum", descending = true, page = 0, found = rows;
    function renderHead() {
      const priority = ["profit","qty","sum","margin","drr","salesDrr","coverage","scheme","refund"];
      const groups = window.matchMedia("(max-width: 720px)").matches
        ? [...ORDER_COLUMN_GROUPS].sort((a,b) => priority.indexOf(a.main[0]) - priority.indexOf(b.main[0]))
        : ORDER_COLUMN_GROUPS;
      columns = groups.flatMap(({ main, columns = [] }) => expandedColumns.has(main[0]) ? [main, ...columns] : [main]);
      const heading = ([field, label], title = "") => `<th scope="col" aria-sort="none"><div class="order-column-head">
        <button type="button" data-order-sort="${field}" aria-label="${label}">${label}</button>${title ?
          `<button type="button" class="order-toggle order-column-toggle" data-order-columns="${field}" aria-label="${title}" aria-expanded="${expandedColumns.has(field)}"></button>` : ""}
      </div></th>`;
      columnHead.innerHTML = heading(["name", "Товар / магазин"]) + groups.map(({ main, columns, label }) =>
        heading(main, label) + (expandedColumns.has(main[0]) ? columns.map((col) => heading(col)).join("") : "")).join("");
    }
    function update() {
      const term = search.value.trim().toLowerCase();
      found = rows.filter(({item}) => [item.name, item.sku, item.offerId, storeName(item.store)]
        .some((s) => String(s ?? "").toLowerCase().includes(term)));
      const get = (row) => sort === "name" ? row.item.name : row.value[sort];
      found.sort((a, b) => {
        const left = get(a), right = get(b);
        if (left == null || right == null) return Number(left == null) - Number(right == null);
        const cmp = typeof left === "number" ? left - right : String(left).localeCompare(String(right), "ru", { numeric: true });
        return descending ? -cmp : cmp;
      });
      for (const th of host.querySelectorAll("th[aria-sort]")) {
        th.setAttribute("aria-sort", th.querySelector("[data-order-sort]").dataset.orderSort === sort ? (descending ? "descending" : "ascending") : "none");
      }
      const size = Number(pageSize.value), count = Math.max(1, Math.ceil(found.length / size));
      page = Math.max(0, Math.min(page, count - 1));
      host.querySelector("#order-total-rows").innerHTML = summary("Итого", total) +
        summary("Итого по магазинам", storeTotal, storeFees.length ? "order-store-rows" : "", storeFees.length ? "" : "Нет отдельных начислений");
      storeRows.innerHTML = storeFees.map((r) => summary(esc(r.name), r.value)).join("");
      storeRows.hidden = closedGroups.has("order-store-rows");
      host.querySelector("#order-by-orders").innerHTML = summary("Итого по заказам", orderTotal, "order-product-rows");
      products.hidden = closedGroups.has("order-product-rows");
      products.innerHTML = found.slice(page * size, (page + 1) * size).map(({item, value}, index) => {
        const href = "#/item/" + encodeURIComponent(value.pid);
        const details = "order-details-" + index;
        return `<tr class="order-product"><th scope="row"><div class="order-product-name">${thumb(item)}<div>
          <a href="${href}">${esc(item.name)}</a><span class="muted small">${chip(item.mp)} ${esc(item.sku)}${item.offerId && item.offerId !== item.sku ? ` · ${esc(item.offerId)}` : ""}</span>
          <span class="muted small">${esc(storeName(item.store))}</span>
          </div><button type="button" class="order-toggle icon-btn" data-order-toggle="${details}" aria-controls="${details}" aria-expanded="false" aria-label="Детали товара ${esc(item.name)}"></button></div></th>${cells(value)}</tr>
          <tr id="${details}" class="order-details" hidden><td colspan="${columns.length + 1}"><dl>
            <div><dt>Отмены, шт.</dt><dd>${int(value.cq)}</dd></div>
            <div><dt>Заказы с полным фактом, шт.</dt><dd>${report.evidenceAvailable ? `${int(value.fullFact)} из ${int(value.orders)}` : "—"}</dd></div>
            <div><dt>Возвраты, шт.</dt><dd>${int(value.ret)}</dd></div>
            <div><dt>Выкупаемость по завершённым</dt><dd>${pct(value.covered ? Math.max(0, value.netSold) / value.covered : null)}</dd></div>
            <div><dt>Выкупаемость с отменами</dt><dd>${pct(value.covered + value.cq ? Math.max(0, value.netSold) / (value.covered + value.cq) : null)}</dd></div>
            ${ORDER_EXPENSES.map(([field, label]) => `<div><dt>${label}</dt><dd>${value[field] == null || field === "cogs" && value.noCost ||
              value.unpriced && ["estimatedPay", "taxBase", "vat", "tax"].includes(field) ? "—" : rub2(value[field])}</dd></div>`).join("")}
          </dl></td></tr>`;
      }).join("") || `<tr><td colspan="${columns.length + 1}">${term ? "Товары по этому запросу не найдены" : "За этот период заказов нет"}</td></tr>`;
      prev.disabled = page === 0;
      next.disabled = page + 1 >= count;
      host.querySelector("[data-order-page-status]").textContent = `${page + 1} из ${count}`;
      host.querySelector(".order-count").textContent = `Товаров: ${int(found.length)} из ${int(rows.length)}${term ? " · Итоги за весь выбранный период" : ""}`;
    }
    search.addEventListener("input", () => { page = 0; closedGroups.delete("order-product-rows"); update(); });
    pageSize.addEventListener("change", () => { page = 0; update(); });
    host.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.orderSort) {
        const field = button.dataset.orderSort;
        descending = sort === field ? !descending : field !== "name" && field !== "scheme";
        sort = field;
        page = 0;
        update();
      }
      if (button.dataset.orderColumns) {
        const key = button.dataset.orderColumns;
        if (expandedColumns.has(key)) expandedColumns.delete(key); else expandedColumns.add(key);
        if (sort !== "name" && !ORDER_COLUMN_GROUPS.some(({ main, columns = [] }) =>
          main[0] === sort || expandedColumns.has(main[0]) && columns.some(([field]) => field === sort))) sort = key;
        renderHead();
        update();
        columnHead.querySelector(`[data-order-columns="${key}"]`).focus({ preventScroll: true });
      }
      if (button.dataset.orderToggle) {
        const expanded = button.getAttribute("aria-expanded") === "true";
        host.querySelector("#" + button.dataset.orderToggle).hidden = expanded;
        button.setAttribute("aria-expanded", String(!expanded));
        if (button.dataset.orderToggle.endsWith("-rows")) {
          if (expanded) closedGroups.add(button.dataset.orderToggle); else closedGroups.delete(button.dataset.orderToggle);
        }
      }
      if (button.hasAttribute("data-order-page")) {
        page += Number(button.dataset.orderPage);
        update();
        host.querySelector(".order-list-scroll").scrollTop = 0;
      }
      if (button.hasAttribute("data-order-xlsx")) {
        const columns = [...ORDER_COLUMNS, ["drrStatus","Статус рекламы"], ["covered", "Связано с продажами и возвратами, шт."],
          ["coveredSum", "Цена связанных заказов, ₽"], ["revenue", "Продажи за вычетом возвратов в начислениях, ₽"],
          ["factComm", "Комиссия в начислениях, ₽"], ["factLogi", "Логистика в начислениях, ₽"],
          ["commQty", "С начисленной комиссией, шт."], ["commSum", "Цена заказов с комиссией, ₽"],
          ["logiQty", "С начисленной логистикой, шт."], ["commForecast", "Комиссия по прогнозу, ₽"],
          ["withMonth", "Расчёт налога по данным месячного отчёта Ozon, шт."]];
        const heading = ["Строка", "Магазин", "Артикул продавца", "Артикул площадки", ...columns.map(([, label]) => label)];
        const exportRow = (title, store, offer, sku, values) => [title, store, offer, sku, ...columns.map(([field]) => {
          const val = values[field];
          const factor = ["coverage", "margin", "drr", "salesDrr", "buy", "buyWithCancels"].includes(field) ? 100 : 1;
          return typeof val === "number" ? Math.round(val * factor * 100) / 100 : val;
        })];
        const table = [[`Заказы за ${dmy(from)} — ${dmy(to)}`], heading, exportRow("Итого", "", "", "", total),
          ...(storeFees.length ? [exportRow("Начисления по магазинам", "", "", "", storeTotal),
            ...storeFees.map((r) => exportRow(r.name, r.name, "", "", r.value))] : []),
          exportRow("Итого по заказам", "", "", "", orderTotal),
          ...found.map(({item, value}) => exportRow(item.name, storeName(item.store), item.offerId, item.sku, value))];
        const book = window.ordersWorkbook(table);
        download(`unitka-zakazy-${from}-${to}.xlsx`, book, book.type);
      }
    });
    renderHead();
    update();
    const narrow = window.matchMedia("(max-width: 720px)");
    function resizeList() {
      if (!host.isConnected) return narrow.removeEventListener("change", resizeList);
      renderHead();
      update();
    }
    narrow.addEventListener("change", resizeList);
  }
  const ORDERS_COLORS = ["#6e448d", "#ac4e25", "#2c6e47", "#5260aa", "#923965", "#726036"];
  const ORDER_WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  function orderStatusPanel(from, to, scheme) {
    const shops = reportStores();
    if (!shops.some((store) => store.mp === "ozon")) return "";
    const statuses = new Map([
      ["packing", ["Готовятся к отгрузке", 0]], ["shipping", ["В пути к клиенту", 0]],
      ["delivered", ["Доставлено", 0]], ["cancelled", ["Отменено", 0]], ["other", ["Другие статусы", 0]]
    ]);
    let total = 0;
    for (const [date, pid, status, all, fbs] of D.orderStages || []) {
      if(status==="wbStatsCancel" || status==="wbFeedCancel")continue;
      if (date < from || date > to || !storeOk(pid)) continue;
      const qty = scheme === "fbs" ? fbs : scheme === "fbo" ? all - fbs : all;
      statuses.get(statuses.has(status) ? status : "other")[1] += qty;
      total += qty;
    }
    return `<details class="panel orders-status orders-widget"><summary><h2>Статусы отправлений</h2><span>Ozon · поштучно</span></summary>
      ${total ? `<div class="orders-status-grid">${[...statuses.values()].map(([label, qty]) =>
        `<div><span>${label}</span><strong>${int(qty)} шт.</strong></div>`).join("")}</div>`
        : '<p class="muted small">В выбранном периоде пока нет выгруженных статусов отправлений Ozon.</p>'}
      <p class="muted small">Показаны только статусы из выгрузки Ozon. Возвраты из финансовых начислений видны во вкладке «Возвраты и отмены».</p>
    </details>`;
  }
  function orderHeatmap(from, to, count, scheme) {
    if (!Array.isArray(D.ordH) || from > to) return "";
    const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
    const averaged = count > 7;
    const days = new Map();
    const weekday = (date) => (new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7;
    const keyOf = (date) => averaged ? weekday(date) : date;
    if (averaged) ORDER_WEEKDAYS.forEach((name, day) => days.set(day, { name, count: 0, qty: Array(24).fill(0) }));
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const key = keyOf(date);
      if (!averaged) days.set(key, { name: dm(date) + " · " + ORDER_WEEKDAYS[weekday(date)], count: 0, qty: Array(24).fill(0) });
      days.get(key).count++;
    }
    for (const [date, pid, hour, qty, , fbs] of D.ordH) {
      if (date < from || date > to || !storeOk(pid) || !Number.isInteger(hour) || hour < 0 || hour > 23) continue;
      days.get(keyOf(date)).qty[hour] += scheme === "fbs" ? fbs : scheme === "fbo" ? qty - fbs : qty;
    }
    const max = Math.max(1, ...[...days.values()].flatMap((day) => day.qty.map((qty) => qty / (day.count || 1))));
    return `<details class="panel orders-heatmap orders-widget"><summary><h2>Тепловая карта заказов</h2></summary>
      <p class="muted small">${averaged ? "Среднее по одноимённым дням недели" : "Количество по датам"} · без отмен · время по Москве</p>
      <div class="tbl-wrap" tabindex="0" role="region" aria-label="Заказы по дням и часам">
        <table class="orders-heat-table"><thead><tr><th scope="col">День</th>${hours.map((hour) => `<th scope="col">${hour}</th>`).join("")}</tr></thead>
          <tbody>${[...days.values()].map(({ name, count, qty }) => `<tr><th scope="row">${name}</th>
            ${qty.map((quantity, hour) => {
              const value = count > 0 ? quantity / count : 0;
              const level = Math.min(4, Math.ceil(4 * value / max));
              const label = count > 0 ? (averaged ? nf1.format(value) : int(value)) : "—";
              return `<td class="heat-${level}" title="${name}, ${hours[hour]}:00 · ${label}">${label}</td>`;
            }).join("")}</tr>`).join("")}</tbody></table>
      </div></details>`;
  }
  function orderBreakdownPanels(report) {
    const total = report.T, available = report.evidenceAvailable;
    const fbs = report.rows.reduce((sum, row) => sum + row.fbsOrders, 0), fbo = total.qty - fbs;
    const breakdown = (items) => `<ul class="orders-breakdown">${items.map(([label, amount, base]) =>
      `<li><span>${label}</span><progress max="1" value="${base ? Math.min(1, amount / base) : 0}" aria-label="${label}"></progress><b>${int(amount)} шт.</b></li>`).join("")}</ul>`;
    return `
      ${Array.isArray(D.ordersFbs) ? `<details class="panel orders-widget"><summary><h2>Распределение по схемам отгрузки</h2><span>${int(total.qty)} шт. без отмен</span></summary>
        ${breakdown([["FBO", fbo, total.qty], ["FBS", fbs, total.qty]])}</details>` : ""}
      <details class="panel orders-widget"><summary><h2>Фактические данные</h2><span>${available && total.orders ? `${pct(Math.min(1, total.fullFact / total.orders))} · ${int(total.fullFact)} из ${int(total.orders)} шт.` : "Нет подтверждённой доли"}</span></summary>
        ${available ? breakdown([["Полный факт", total.fullFact, total.orders], ["Прогноз и факт", total.partialFact, total.orders],
          ["Прогноз или статус пока не подтверждён", Math.max(0, total.orders - total.fullFact - total.partialFact), total.orders]])
          : '<p class="muted small">Детализация появится после выгрузки начислений с признаками комиссии и логистики.</p>'}
      </details>`;
  }
  function orderReturns(rows, total, from, to) {
    const lines = rows.filter((row) => row.cq || row.ret).sort((a, b) => b.cq + b.ret - a.cq - a.ret);
    const late = reportStores().filter((store) => !store.finTo || store.finTo < to);
    return `<section class="panel orders-returns">
      <div class="orders-section-title"><h2>Возвраты и отмены</h2><span class="muted small">По дате оформления заказа</span></div>
      <div class="orders-status-grid">
        <div><span>Отменено</span><strong>${int(total.cq)} шт.</strong></div>
        <div><span>Доля отмен</span><strong>${pct(total.orders ? total.cq / total.orders : null)}</strong></div>
        <div><span>Возвраты по отчётам</span><strong>${int(total.ret)} шт.</strong></div>
        <div><span>Сумма возвратов</span><strong>${total.refundQty >= total.ret && (total.ret || total.covered >= total.qty && total.qty) ? rub2(total.refund) : "—"}</strong></div>
      </div>
      ${late.length ? `<p class="banner small">Отчёты за ${dmy(to)} ещё не поступили по магазинам ${late.map((store) => esc(store.name)).join(", ")}. Возвраты за выбранный период могут добавиться позже.</p>` : ""}
      <div class="tbl-wrap" role="region" aria-label="Отмены и возвраты по товарам" tabindex="0"><table class="report orders-returns-table">
        <thead><tr><th scope="col">Товар / магазин</th><th scope="col">Заказано, шт.</th><th scope="col">Отменено, шт.</th><th scope="col">Отменено, ₽</th><th scope="col">Возвращено, шт.</th><th scope="col">Возвращено, ₽</th></tr></thead>
        <tbody>${lines.map((row) => {
          const item = orderProduct(row.pid);
          return `<tr><th scope="row"><a href="#/item/${encodeURIComponent(row.pid)}">${esc(item.name)}</a><br><span class="muted small">${esc(storeName(item.store))} · ${esc(item.offerId || item.sku)}</span></th>
            <td>${int(row.orders)}</td><td>${int(row.cq)}</td><td>${row.cq ? (row.cs ? rub2(row.cs) : "—") : "0 ₽"}</td><td>${int(row.ret)}</td>
            <td>${row.ret ? (row.refundQty >= row.ret ? rub2(row.refund) : "—") : "—"}</td></tr>`;
        }).join("") || `<tr><td colspan="6">С ${dm(from)} по ${dm(to)} в загруженных данных отмен и возвратов нет.</td></tr>`}</tbody>
      </table></div></section>`;
  }
  function bindImport(){
    const input=app.querySelector("#daily-lite"), preview=app.querySelector("#daily-preview"), apply=app.querySelector("#daily-apply");
    if(!input)return;
    input.onchange=async()=>{
      const f=input.files[0],source=D,version=priceRevision;
      apply.disabled=true;
      if(!f)return;
      try{
        const date=window.UnitkaOrderCheck.dateFromName(f.name);
        if(date>calendarToday() || !state.costSync)throw Error("Проверьте дату и соединение с общей базой.");
        let lines;
        if(/\.xlsx$/i.test(f.name)){
          const check=window.UnitkaOrderCheck.reconcile(await parseXlsx(await f.arrayBuffer()),date,D.stores,D.products,()=>0);
          lines=check.rows.filter(r=>r.qty>0).map(r=>{
            if(r.ret)throw Error("Есть возвраты. Нужна проверка по товарам.");
            return [storeName(r.store),r.matchedSku??r.sku,r.qty,-r.cogs,-r.logi];
          });
        }else{
          const [head,...list]=(await f.text()).trim().split(/\r?\n/);
          if(head!=="Магазин;SKU;Штук;Себестоимость;Логистика")throw Error("Проверьте заголовок CSV.");
          lines=list.map(s=>s.split(";"));
        }
        const shipping={},changes=[];
        let units=0,costs=0,delivery=0;
        for(const [name,sku,n,c,l] of lines){
          const matches=D.products.filter(p=>String(p.sku)===String(sku)&&storeName(p.store)===name);
          const qty=Number(n),amount=Number(l),total=Number(c),price=total/qty;
          if(matches.length!==1||!Number.isSafeInteger(qty)||qty<1||!(price>0)||!Number.isFinite(price)||
            Math.abs(price*100-Math.round(price*100))>1e-5||!Number.isFinite(amount)||amount<0||l==="")
            throw Error("Проверьте строку "+sku+" · "+name);
          const pid=matches[0].pid;
          if(shipping[pid])throw Error("Повтор артикула "+sku);
          shipping[pid]={qty,amount};
          if(costFor(pid,date)!==price)changes.push([pid,price]);
          units+=qty;costs+=total;delivery+=amount;
        }
        if(!units)throw Error("Нет строк для переноса.");
        if(input.files[0]!==f)return;
        preview.textContent=dmy(date)+" · "+lines.length+" арт. · "+units+" шт. · себестоимость "+rub2(costs)+" · логистика "+rub2(delivery)+" · изменений цен "+changes.length;
        apply.disabled=false;
        apply.onclick=async()=>{
          apply.disabled=true;
          if(!await protectCosts()||priceRevision!==version||D!==source||!input.isConnected||input.files[0]!==f){
            preview.textContent="Данные изменились или не удалось создать копию. Выберите файл заново.";return;
          }
          state={...state,shareRules:true,liteDelivery:{...state.liteDelivery,[date]:{...state.liteDelivery[date],...shipping}},costHistory:{...state.costHistory}};
          for(const [pid,price] of changes)state.costHistory[pid]={...state.costHistory[pid],[date]:price};
          if(!save()){state=loadState();priceRevision=pricesOf(state);render();return;}
          input.value="";UNIT=null;
          preview.textContent="Сохранено · "+preview.textContent;
        };
      }catch(e){preview.textContent=e.message;}
    };
  }

  function bindLiteCheck() {
    const input = app.querySelector("#lite-files");
    if (!input) return;
    const output = app.querySelector("#lite-output");
    input.addEventListener("change", async () => {
      const files = Array.from(input.files);
      if (!files.length) return;
      input.disabled = true;
      output.textContent = "Проверяем строки и итоги…";
      try {
        const results = [];
        for (const file of files) {
          const date = window.UnitkaOrderCheck.dateFromName(file.name);
          if (results.some(r => r.date === date)) throw Error("Выберите один отчёт на каждую дату.");
          const table = await parseXlsx(await file.arrayBuffer());
          const readCost = (p, day, offer, store, sku) => p ? costFor(p.pid, day)
            : costFor(store + ":" + sku, day, offer);
          results.push(window.UnitkaOrderCheck.reconcile(table, date, D.stores, D.products, readCost, cleanMoney(state.internal)));
        }
        const money = n => n == null ? "—" : rub2(n);
        const metrics = [["orders","До отмен, шт."],["cq","Отмены, шт."],["qty","После отмен, шт."],["sum","Заказы"],["refund","Возвраты"],["comm","Комиссия"],["logi","Логистика"],
          ["ads","Реклама"],["internal","Внутренние расходы"],["comp","Компенсации"],["vat","НДС"],["tax","Налог"],["cogs","Себестоимость"],["profit","Прибыль"]];
        const expense = new Set(["refund","comm","logi","ads","internal","vat","tax","cogs"]);
        output.innerHTML = results.sort((a,b) => a.date.localeCompare(b.date)).map(check => {
          const {date, total, profit, delta, costDelta, missing, absent, rows} = check;
          const sameScope = state.view.stores === "all" && !absent.length && date >= IX.ordMin && date <= IX.today;
          const auto = sameScope ? ordPeriod(date,date,"all",true) : null;
          const api = auto?.T;
          const incomplete = api?.unpriced || auto?.rows.some(r => r.noCost);
          const issues = rows.filter(r => r.ownCost != null && Math.abs(r.ownCost + r.cogs) >= 0.005);
          total.cq=total.orders-total.qty;
          const byPid=new Map();
          for(const row of rows){
            if(!row.pid)continue;
            const prev=byPid.get(row.pid)||{orders:0,qty:0};
            prev.orders+=row.orders;prev.qty+=row.qty;byPid.set(row.pid,prev);
          }
          const mismatches=[];
          if(auto){
            const measured=new Map(auto.rows.map(r=>[r.pid,r]));
            for(const pid of new Set([...byPid.keys(),...measured.keys()])){
              const l=byPid.get(pid)||{orders:0,qty:0},u=measured.get(pid)||{orders:0,qty:0};
              if(l.orders===u.orders&&l.qty===u.qty)continue;
              const p=orderProduct(pid);
              mismatches.push(`<p class="small"><b>${esc(storeName(storeOf(pid)))} · ${esc(String(p.sku||pid))}</b><br>Юнитка · ${int(u.orders)} − ${int(u.orders-u.qty)} = ${int(u.qty)} шт.<br>LiteStat · ${int(l.orders)} − ${int(l.orders-l.qty)} = ${int(l.qty)} шт.</p>`);
            }
          }
          const summary = metrics.map(([key, title]) => {
            const amount = api && !(key === "profit" && incomplete) ? api[key] * (expense.has(key) ? -1 : 1) : null;
            const fmt = ["qty","orders","cq"].includes(key) ? int : money;
            return `<tr><th scope="row">${title}</th><td>${fmt(amount)}</td><td>${fmt(total[key])}</td><td>${fmt(amount == null ? null : amount-total[key])}</td></tr>`;
          }).join("");
          return `<section class="lite-result">
            <h3>${dmy(date)} · ${int(total.qty)} шт. после отмен</h3>
            <ul class="kv">
              <li><span>Прибыль в LiteStat</span><strong>${money(total.profit)}</strong></li>
              <li><span>По файлу с моей себестоимостью</span><strong>${money(profit)}</strong></li>
              <li><span>Разница по файлу при замене себестоимости и учёте своих расходов</span><strong>${money(delta)}</strong></li>
            </ul>
            ${absent.length ? `<p class="banner small">В файле нет заказов магазинов ${esc(absent.join(", "))}. Сумма относится только к выгрузке.</p>` : ""}
            ${missing.length ? `<p class="banner small">Нет однозначной себестоимости для ${missing.map(r=>esc(r.offer || r.sku)).join(", ")}. Итог не рассчитан.</p>` : ""}
            ${issues.map(r => `<p class="small">${esc(r.shop)} · ${esc(r.offer || r.sku)} · ${int(r.qty-r.ret)} шт. Моя себестоимость ${money(r.ownCost)}, в файле ${money(-r.cogs)}.</p>`).join("")}
            ${check.extra ? `<p>Свои расходы ${money(check.extra)}</p>` : ""}
            ${delta != null && Math.abs(delta - costDelta + check.extra) >= 0.015 ? '<p class="banner small">Есть расхождение помимо себестоимости и своих расходов.</p>' : ""}
            ${api && !incomplete?`<p><b>Прибыль Юнитки минус LiteStat · ${money(api.profit-total.profit)}</b></p>`:""}
            ${mismatches.length?`<details open><summary>Расхождения по количеству · заказы минус отмены</summary>${mismatches.join("")}</details>`:""}
            ${api ? `<details><summary>Автоматический расчёт Юнитки · ${money(incomplete ? null : api.profit)}</summary>
              <div class="lite-scroll"><table><thead><tr><th>Статья</th><th>Юнитка</th><th>LiteStat</th><th>Разница</th></tr></thead><tbody>${summary}</tbody></table></div></details>`
            : !absent.length ? '<p class="small">Для сравнения с автоматическим расчётом выберите все магазины и день из истории заказов.</p>' : ""}
            <details><summary>Строки отчёта с моей себестоимостью</summary>
              <div class="lite-scroll"><table><thead><tr><th>Магазин</th><th>Артикул</th><th>Шт. без возвратов</th><th>Моя себестоимость</th><th>Моя прибыль</th><th>LiteStat</th></tr></thead>
              <tbody>${rows.map(r=>`<tr><th scope="row">${esc(r.shop)}</th><td>${esc(r.offer || r.sku || "По магазину")}</td><td>${int(r.qty-r.ret)}</td><td>${money(r.ownCost)}</td><td>${money(r.calculated)}</td><td>${money(r.profit)}</td></tr>`).join("")}</tbody></table></div>
            </details></section>`;
        }).join("");
      } catch (error) {
        output.textContent = error.message || "Не удалось прочитать отчёт.";
      } finally {
        input.value = "";
        input.disabled = false;
      }
    });
  }
  // Сопоставление по сумме, без переноса дат или повторного вычета из прибыли.
  function wbAdWeeks(audit,dates,fees,spend){
    if(!audit.adHistory || !audit.promotionDays)return "";
    const balance=new Map(),used=new Set();
    const cents=x=>Math.round(x*100);
    const money=x=>rub2(x/100);
    for(const [d,amount] of [...(audit.previousWeek||[]),...audit.adHistory])
      if(d)balance.set(d,cents(amount));
    let incoming=0, unmatched=0;
    const checks=dates.filter(d=>fees.get(d)).map(d=>{
      const start=addDays(d,-7),end=addDays(d,-1);
      const days=Array.from({length:7},(_,i)=>addDays(start,i));
      const available=start>=dates[0] || !!audit.previousWeek;
      const sum=days.reduce((a,k)=>a+(balance.get(k)||0),0);
      const match=available && sum===cents(fees.get(d)) && !days.some(k=>used.has(k));
      if(match){
        for(const k of days){
          used.add(k);
          if(k<dates[0])incoming+=balance.get(k)||0;
        }
      } else unmatched++;
      return `<div><b>${dm(d)} · ${rub2(fees.get(d))}</b><br>${dm(start)}–${dm(end)} · ${!available?"нет предыдущей недели":match?"суммы совпали":"с баланса "+money(sum)+" · нужна сверка"}</div>`;
    });
    if(!checks.length)return "";
    const rest=dates.filter(d=>!used.has(d) && balance.get(d));
    const remaining=rest.reduce((n,d)=>n+balance.get(d),0);
    const byCampaign=dates.reduce((n,d)=>n+cents(spend.get(d)||0),0);
    const byBalance=dates.reduce((n,d)=>n+(balance.get(d)||0),0);
    const complete=!unmatched && dates.every(d=>fees.has(d)) && !audit.adHistoryError && !audit.dailyError &&
      ![...audit.adHistory,...(audit.previousWeek||[])].some(([d,v])=>!d && v);
    return `<details class="services-list wb-weeks" open>
      <summary>Удержания за предыдущие 7 дней · совпало ${checks.length-unmatched} из ${checks.length}</summary>
      ${complete?`<p>Из прошлого месяца · ${money(incoming)}<br>Без пары в этом месяце · ${money(remaining)}${rest.length?" ("+rest.map(dm).join(", ")+")":""}<br>Расходы кампаний минус списания с баланса · ${money(byCampaign-byBalance)}</p>`:""}
      ${checks.join("")}
      <small>Сравниваем суммы по датам. Совпадение не подтверждает связь отдельных операций.</small></details>`;
  }
  function wbAdCalendar(st,audit,from,to) {
    if(!audit.adHistory && !audit.promotionDays)return "";
    const fees=new Map(audit.promotionDays||[]), posted=new Map(), spend=new Map();
    const types=[0,0,0];
    let undated=0;
    for(const [date,...values] of audit.adHistory||[]){
      const sum=values.reduce((n,x)=>n+x,0);
      if(!date){undated+=sum;continue;}
      if(date<from||date>to)continue;
      posted.set(date,sum);
      values.forEach((v,i)=>types[i]+=v);
    }
    for(const r of D.fin){
      if(r[0]<from||r[0]>to||storeOf(r[1])!==st.id)continue;
      spend.set(r[0],(spend.get(r[0])||0)+(r[F.ads]||0));
    }
    const dates=[];
    for(let d=from;d<=to;d=addDays(d,1))dates.push(d);
    const total=m=>dates.reduce((s,d)=>s+(m.get(d)||0),0);
    const gap=total(fees)-total(posted);
    const missing=dates.filter(d=>!fees.has(d));
    const show=v=>v==null?"—":rub2(v);
    return `<div class="wb-calendar">
      <b>${audit.adHistory?"Списания с датой · "+rub2(total(posted)):"История списаний недоступна"}</b>
      ${audit.adHistory?`<br>Баланс ${rub2(types[0])} · счёт ${rub2(types[1])} · другое ${rub2(types[2])}`:""}
      ${undated?`<br>Без даты за месяц ${rub2(undated)} · в сравнение по дням не входят`:""}
      ${audit.adHistoryError||audit.dailyError?"<br>Часть данных из предыдущей проверки.":""}
      ${!missing.length && audit.adHistory?`<br>Удержания минус списания за период · ${rub2(gap)}`:""}
      ${wbAdWeeks(audit,dates,fees,spend)}
      <details class="wb-days" open><summary>Реклама по дням · ₽</summary>
      <div class="wb-day"><b>Дата</b><b>В прибыли</b><b>Списано</b><b>Удержано</b></div>
      ${dates.map(d=>`<div class="wb-day"><a href="#/orders?tab=check&day=${d}">${dm(d)}</a><span>${show(spend.get(d))}</span><span>${show(audit.adHistory?posted.get(d)||0:null)}</span><span>${show(fees.get(d))}</span></div>`).join("")}
      </details><small>В прибыли учтена статистика кампаний. Списания из истории рекламы и удержания из реализации показаны для сверки. Прочерк означает отсутствие данных.</small>
    </div>`;
  }
  function wbFeesByOrder(from,to) {
    const byProduct=new Map(), latest=new Map();
    for(const [key,report] of Object.entries(D.wbServices||{})){
      const audit=report.orderedFees;
      if(!audit?.rows || audit.through<from)continue;
      const store=key.split("|")[0];
      for(const [day,sku,...parts] of audit.rows){
        if(day<from || day>to)continue;
        const pid=store+":"+sku, id=day+"|"+pid;
        const prior=latest.get(id);
        if(!prior || prior.through<audit.through)latest.set(id,{through:audit.through,pid,parts});
      }
    }
    for(const {pid,parts} of latest.values()){
      const values=byProduct.get(pid)||[0,0,0,0,0];
      parts.forEach((v,i)=>values[i]+=v);
      byProduct.set(pid,values);
    }
    return byProduct;
  }
  function wbUnlinked(from,to){
    const groups=new Map();
    for(const [day,pid,kind,amount] of D.wbDeliveryCheck||[]){
      if(day<from || day>to || !storeOk(pid) || kind==="Возврат брака (К продавцу)")continue;
      if(!groups.has(pid))groups.set(pid,new Map());
      const rows=groups.get(pid);
      rows.set(kind,(rows.get(kind)||0)+amount);
    }
    const result=new Map();
    for(const [pid,rows] of groups){
      const lines=[...rows].filter(([,v])=>Math.abs(v)>=.005).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1]));
      if(lines.length)result.set(pid,"<br>Доставка WB без привязки к заказу · "+lines.map(([k,v])=>esc(k)+" "+rub2(v)).join(" · ")+"<br>Для сверки по дате операции. В прибыль по заказам не включена.");
    }
    return result;
  }
  function returnPanel(fees,from,to){
    const items=[...fees].filter(([,v])=>v.reverse||v.handling||v.seller||v.sellerDelivery||v.sc||v.courier||v.fine||v.other||v.unknown.size);
    const partial=[...fees.values()].some(v=>v.partial);
    if(!items.length && !partial)return "";
    const sum=items.reduce((s,[,v])=>s+v.total,0);
    const line=(label,n)=>n?`<div><span>${label}</span><b>${rub2(n/100)}</b></div>`:"";
    return `<details class="oz-fees">
       <summary><span>Ozon · Возвраты и отказы</span><strong>${partial?(sum?"Частично · "+rub2(sum/100):"Нет разбивки"):rub2(sum/100)}</strong></summary>
       <p>По датам начислений · ${dm(from)}–${dm(to)}. В сумму входят обратная логистика, обработка, доставка до сортировочного центра и услуги возврата продавцу. Все расходы уже учтены в прибыли.</p>
       ${partial?'<p class="oz-warn">Данные неполные. Показаны только распознанные услуги. Для старых отчётов нужна новая детализация Ozon.</p>':""}
       ${items.sort((a,b)=>b[1].total-a[1].total).map(([pid,v])=>{
         const p=orderProduct(pid);
         return `<section><small>${esc(storeName(storeOf(pid)))} · ${esc(String(p.sku||pid.split(":")[1]))}</small>
           <h3>${esc(p.offerId||p.name)}</h3>
           ${line("Обратная логистика",v.reverse)}
           ${line("Обработка возвратов и отказов",v.handling)}
           ${line("Доставка возврата до СЦ",v.sc)}
           ${line("Возврат продавцу",v.seller)}
           ${line("Доставка возврата продавцу",v.sellerDelivery)}
           <div class="oz-sum"><span>${v.partial?"Известные расходы":"Возвраты и отказы · итого"}</span><b>${v.partial&&!v.total?"—":rub2(v.total/100)}</b></div>
           ${v.courier||v.fine||v.other?"<small class='oz-separate'>Другие расходы</small>":""}
           ${line("Другие курьерские услуги",v.courier)}
           ${line("Штрафы",v.fine)}
           ${line("Прочие удержания и корректировки",v.other)}
           ${v.unknown.size?`<small>Проверить вид услуги · ${[...v.unknown].map(esc).join(", ")}</small>`:""}
         </section>`;
       }).join("")}</details>`;
  }

  function ozonServices(from,to){
    const groups=new Map();
    const status={same:"заказ в этот день",prior:"заказ раньше",later:"заказ позже",none:"отправление не подтверждено",unknown:"связь не найдена"};
    const types={POSTING:"отправление",ITEM:"товар",NON_ITEM:"магазин",CONTAINER:"грузоместо"};
    for(const [day,pid,type,field,category,state,amount,name] of D.ozonReview||[]){
      if(field===F.logi || day<from || day>to || !storeOk(pid))continue;
      if(!groups.has(pid))groups.set(pid,new Map());
      const rows=groups.get(pid);
      const service=({sc:"Доставка возврата до СЦ",courier:"Курьерские услуги",reverse:"Обратная логистика",handling:"Обработка возвратов и отказов",seller:"Возврат продавцу",sellerDelivery:"Доставка возврата продавцу"})[window.UnitkaOrderCheck.ozonFeeKind(type,name)];
      const label=(field===10 && amount<0 && state==="none"?"Возврат эквайринга по дате операции":service||name||"Услуга")+" №"+type+" · "+(types[category]||category)+" · "+(status[state]||"без связи");
      rows.set(label,(rows.get(label)||0)+amount);
    }
    const result=new Map();
    for(const [pid,rows] of groups){
      const lines=[...rows].filter(([,v])=>Math.abs(v)>=.005).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1]));
      if(lines.length)result.set(pid,`<br>Сверка услуг Ozon · ${lines.map(([label,amount])=>esc(label)+" · "+rub2(amount)).join("<br>")}`);
    }
    return result;
  }
  function productFees(cur,r,matched,fees) {
    const parts=cur.internalByProduct.get(r.pid);
    const names=["Хранение","Приёмка","Штрафы и удержания","Эквайринг","Прочая логистика"];
    const detail=fees?.ordered;
    if(r.ozon)names[2]="Удержания и корректировки";
    const display=parts?.slice();
    if(detail && display)display[2]-=(detail.sc+detail.courier+detail.fine)/100;
    const lines=(display||[]).flatMap((v,i)=>Math.abs(v)>=.005?[names[i]+" "+rub2(v)]:[]);
    if(detail)for(const [key,label] of [["sc","Доставка возврата до СЦ"],["courier","Курьерские услуги"],["fine","Штрафы"]]){
      if(detail[key])lines.push(label+" "+rub2(detail[key]/100));
    }
    const shifts=cur.serviceShifts.get(r.pid)||[];
    const shift=(cur.acquiringShift.get(r.pid)||0)+(shifts[3]||0);
    const extra=shifts.flatMap((v,i)=>i!==3 && Math.abs(v)>=.005?[names[i]+" "+rub2(v)]:[]);
    const operation=(cur.defectFees.get(r.pid)?`<br>Возврат брака продавцу WB · ${rub2(cur.defectFees.get(r.pid))} в составе прочей логистики`:"")+(lines.length?`<br>В прибыли · ${lines.join(" · ")}`:"")+
      (Math.abs(shift)>=.005?`<br>Эквайринг по дате операции ${rub2(parts[3]-shift)} · перенос на дату заказа ${rub2(shift)}`:"")+(extra.length?`<br>Перенос услуг Ozon · ${extra.join(" · ")}`:"");
    if(!matched)return operation;
    const [acq,pen,logi,sold,ret]=matched;
    return operation+`<br>Сверка WB по дате заказа · выкупы ${int(sold)} шт. · возвраты ${int(ret)} шт. · эквайринг ${rub2(acq)} · штрафы и удержания ${rub2(pen)} · возмещение логистики ${rub2(logi)}<br>Для сверки. Повторно из прибыли не вычитаем.`;

  }
  function wbServicesPanel(cur,shops,from,to) {
    const month=from.slice(0,7);
    if(from!==month+"-01" || addDays(to,1)!==window.UnitkaPeriods.shift(month,1)+"-01")return "";
    return shops.filter(st=>st.mp==="wb").map(st=>{
      const audit=D.wbServices?.[st.id+"|"+month];
      if(!audit)return "";
      const totals=cur.internalByStore.get(st.id)||[];
      const items=new Map();
      const lines=[["storage","Хранение"],["acceptance","Приёмка"]].map(([key,title],i)=>{
        const rows=audit[key];
        if(!Array.isArray(rows))return `<div>${title} · отчёт не получен</div>`;
        let sum=0;
        for(const [sku,value] of rows){
          sum+=value;
          const values=items.get(sku)||[null,null];
          values[i]=value;
          items.set(sku,values);
        }
        const charged=totals[i]||0;
        const diff=(Math.round(sum*100)-Math.round(charged*100))/100;
        return `<div><b>${title} · ${rub2(sum)}</b>${audit[key+"Error"]?" · предыдущая выгрузка":""}<br>В реализации ${rub2(charged)} · разница ${rub2(diff)}</div>`;
      });
      const assigned=cur.rows.reduce((sum,r)=>storeOf(r.pid)===st.id?sum+r.ads:sum,0);
      const separate=cur.storeAdjustments.get(st.id)?.ads||0;
      const daily=new Map((audit.daily||[]).map(([id,...v])=>[id,v]));
      const labels=["Хранение","Приёмка","Штрафы","Прочие удержания","Удержания за продвижение","Эквайринг","Возмещение логистики","График выплат","Кешбэк","Изменение комиссии за кешбэк","Доплаты"];
      const sums=labels.map((_,i)=>[...daily.values()].reduce((v,r)=>v+(r[i]||0),0));
      for(const [id,v] of daily)if(!items.has(id)&&v.some(Boolean))items.set(id,[null,null]);
      const rank=([k,a])=>Math.max(...a.map(Math.abs),...(daily.get(k)||[]).map(Math.abs));
      const entries=[...items].sort((a,b)=>rank(b)-rank(a));
      const detail=values=>labels.map((label,i)=>Math.abs(values[i])>=.005?label+" "+rub2(values[i]):"").filter(Boolean).join(" · ");
      return `<section class="services72"><b>Услуги WB · ${esc(st.name)}</b>
        ${lines.join("")}
        ${daily.size?`<div><b>Дневные отчёты реализации</b><br>${detail(sums)}<br>Без продвижения штрафы и удержания составили ${rub2(sums[2]+sums[3])}. В прибыли учтено ${rub2(totals[2]||0)}.</div>`:""}
        ${daily.size?`<div><b>Реклама в прибыли · ${rub2(assigned+separate)}</b><br>По заказам ${rub2(assigned)} · отдельно по магазину ${rub2(separate)}<br>В реализации удержано за продвижение ${rub2(sums[4])}. Разница с расходами в прибыли ${rub2(sums[4]-assigned-separate)}. Даты списаний и показов могут различаться. Повторно рекламу не вычитаем.</div>`:""}
        ${wbAdCalendar(st,audit,from,to)}
        <div class="muted small">Сравнение за месяц. В прибыли учтён отчёт о реализации. Отдельные отчёты WB показаны для сверки, даты начислений могут отличаться.</div>
        ${entries.length?`<details class="services-list" open><summary>По артикулам WB · ${int(entries.length)}</summary>
        ${entries.map(([sku,[storage,acceptance]])=>{
          const p=orderProduct(st.id+":"+sku);
          return `<div><b>${sku==="0"?"Без артикула":esc(sku)+(p.offerId?" · "+esc(p.offerId):"")}</b>
            <br>Хранение ${storage==null?"—":rub2(storage)} · приёмка ${acceptance==null?"—":rub2(acceptance)}
            ${daily.has(sku)&&detail(daily.get(sku))?`<br>По дням · ${detail(daily.get(sku))}`:""}</div>`;
        }).join("")}</details>`:""}</section>`;
    }).join("");
  }
  function orderCostPanel({T,rows,copyCheck:c,costGaps},from,to) {
    const partial=costGaps.size>0;
    const source=D.demo ? "Демонстрационные цены" : state.costSync ? esc(costSync.status()) : !sharedCosts?.at ? "Общая копия недоступна. Используются только цены устройства." :
      "Копия от "+dmy(sharedCosts.at.slice(0,10))+" · "+(c.different ?
        "на устройстве отличаются цены для "+int(c.different)+" шт. В копии "+rub2(c.total)+(c.missing?" (неполная сумма)":"") :
        "цены за период совпадают с копией");
    return `<details class="panel order-cost">
      <summary>Себестоимость <strong>${partial && !T.cogs?"Нет цен":rub2(T.cogs)+(partial?" · частично":"")}</strong></summary>
      <p class="small ${partial?"neg":"muted"}">${partial?"Сумма неполная. Прибыль может быть завышена. ":""}${source}</p>
      ${rows.filter(r=>r.qty>0).sort((a,b)=>b.cogs-a.cogs).map(r=>{
        const p=IX.prod.get(r.pid);
        const price=from===to?costFor(r.pid,from):null;
        return `<div><span>${esc(p?.offerId||r.pid)} · ${esc(storeName(storeOf(r.pid)))}${price!=null && r.qty>r.ret?" · "+int(r.qty-r.ret)+" × "+rub2(price):""}</span><b>${r.noCost&&!r.cogs?"Нет цены":rub2(r.cogs)+(r.noCost?"*":"")}</b></div>`;
      }).join("")}
    </details>`;
  }
  function gapReport(gaps) {
    if(!gaps.size)return "";
    const items=[...gaps].map(([pid,dates])=>{
      const product=orderProduct(pid), periods=[];
      for(const [d] of dates.sort(([a],[b])=>a.localeCompare(b))){
        const prior=periods.at(-1);
        if(prior && addDays(prior[1],1)===d)prior[1]=d;
        else periods.push([d,d]);
      }
      const next=Object.entries(state.costHistory[pid]||{}).find(([start])=>start>dates.at(-1)[0]);
      return {product,pid,next,count:dates.reduce((s,x)=>s+x[1],0),
        days:periods.map(([a,b])=>a===b?dmy(a):dmy(a)+"–"+dmy(b)).join(", ")};
    }).sort((a,b)=>b.count-a.count);
    const known=items.filter(x=>x.next);
    const units=known.reduce((s,x)=>s+x.count,0);
    const amount=known.reduce((s,x)=>s+x.next[1]*x.count,0);
    return `<details class="gap70"><summary>Без себестоимости · ${int(items.reduce((s,x)=>s+x.count,0))} шт. · ${items.length} арт.</summary>
      <p>Прибыль завышена. Показаны дни без цены после отмен и возвратов. Сохранённые цены применяются с даты их действия. <a href="#/settings?filter=nocost">Проверить цены</a></p>
      ${units?`<p><b>Оценка по первой более поздней цене · ${rub2(amount)} за ${int(units)} шт.</b><br>Только для сравнения. Эти цены не применены к прошлым заказам. Без ориентира · ${int(items.reduce((s,x)=>s+x.count,0)-units)} шт.</p>`:""}
      ${items.map(({product:p,pid,count,days,next})=>`<div><b>${esc(storeName(storeOf(pid)))} · ${esc(p.offerId||p.sku||pid)} · ${int(count)} шт.</b>
        <br>${esc(String(p.sku||pid))} · ${days}
        <br>${next?`С ${dmy(next[0])} · ${rub2(next[1])} × ${int(count)} = ${rub2(next[1]*count)}`:"Нет более поздней цены"}</div>`).join("")}</details>`;
  }
  // Итог дня не зависит от сохранённых на конкретном телефоне фильтров отчёта.
  function todayOrders(today, filtered) {
    const shops = new Map(D.stores.map(store => [store.id, {store, qty:0, sum:0, missing:0}]));
    for (const [date,pid,qty,sum,cq,cs,missing] of D.orders) {
      if (date !== today) continue;
      const row = shops.get(storeOf(pid));
      if (!row) continue;
      row.qty += qty - cq;
      row.sum += sum - cs;
      row.missing += missing ?? (sum === 0 && row.store.mp === "ozon" ? qty - cq : 0);
    }
    const rows = [...shops.values()];
    const total = field => rows.reduce((acc,row) => acc + row[field],0);
    const timestamps = rows.map(r => Date.parse(orderSnapshot(r.store)));
    const valid = timestamps.filter(Number.isFinite);
    const oldest = valid.length ? Math.min(...valid) : null;
    const issues = rows.filter(({store},i) => !Number.isFinite(timestamps[i]) ||
      dayStr(new Date(timestamps[i])) !== today || orderIssue(store));
    const amount = (qty,sum,missing) => qty && missing >= qty ? "—" : rub2(sum);
    const alerts = [];
    if (!D.demo && issues.length) alerts.push("Неполные данные · " + issues.map(r=>esc(r.store.name)).join(", "));
    if (total("missing")) alerts.push("Нет цены для " + int(total("missing")) + " шт.");
    const empty = !D.demo && issues.length === rows.length && !total("qty");
    return `<section class="today-detail">
      <div>Сегодня, ${dm(today)} · Все магазины · Все схемы</div>
      <div class="today-amount"><strong>${empty ? "Нет данных" : amount(total("qty"),total("sum"),total("missing"))}</strong>
      ${empty ? "" : `<span>${int(total("qty"))} шт. без отмен</span>`}</div>
      ${D.demo ? "" : `<div>Сбор · ${oldest ? ekbStamp.format(new Date(oldest))+" Екб" : "нет данных"}${new Set(valid).size>1?" · самый ранний":""}</div>
        <div class="sync-warning" role="status" data-snapshot="${oldest||0}"></div>`}
      ${alerts.map(t=>`<div class="sync-warning">${t}</div>`).join("")}
      <details class="today-shops"><summary>По магазинам</summary>
      ${rows.map(({store,qty,sum,missing})=>`<div><span>${esc(store.name)}</span><b>${!qty && issues.some(r=>r.store===store) && !D.demo ? "—" : int(qty)+" шт. · "+amount(qty,sum,missing)}${missing?"*":""}</b></div>`).join("")}</details>
      ${filtered ? '<button class="btn" data-act="today-all">Показать отчёт за сегодня по всем магазинам и схемам</button><div>Ниже — отчёт по выбранным фильтрам</div>' : ""}
    </section>`;
  }

  let syncFailed = false;
  function showSyncState() {
    const box = app.querySelector("[data-snapshot]");
    if (!box) return;
    const time = Number(box.dataset.snapshot);
    box.textContent = !navigator.onLine ? "Нет сети · сохранённые данные" :
      syncFailed ? "Не удалось проверить обновление" :
      time && Date.now()-time > 20*60000 ? "Данные старше 20 минут" : "";
  }
  window.addEventListener("offline", showSyncState);
  window.addEventListener("online", showSyncState);

  function renderOrders(parts, q) {
    const v = state.view;
    const returnsTab = q.get("tab") === "returns";
    const checking = q.get("tab")==="check", requested = q.get("day");
    if(checking && /^20\d\d-\d\d-\d\d$/.test(requested) && requested>=IX.ordMin && requested<=calendarToday() &&
       Number.isFinite(Date.parse(requested)) && new Date(requested).toISOString().slice(0,10)===requested){
      RANGE.ord={from:requested,to:requested};
      history.replaceState(null,"","#/orders?tab=check");
    }
    const month=q.get("month");
    if(checking && /^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(month)){
      const start=month+"-01",end=addDays(window.UnitkaPeriods.shift(month,1)+"-01",-1);
      if(start>=IX.ordMin && start<=calendarToday())RANGE.ord={from:start,to:end>calendarToday()?calendarToday():end};
      else {location.replace("#/finance/history?period="+month+","+month);return;}
      history.replaceState(null,"","#/orders?tab=check");
    }
    if(!checking && !returnsTab && ["today","yesterday"].includes(requested)){
      const day=addDays(calendarToday(),requested==="today"?0:-1);
      Object.assign(v,{stores:"all",ordScheme:"all",ord:1,ordUnit:"rub"});
      RANGE.ord=requested==="today"?null:{from:day,to:day};
      history.replaceState(null,"","#/orders");
    }
    const preset = Number(v.ord) || 1, scheme = v.ordScheme || "all", unit = v.ordUnit === "qty" ? "qty" : "rub";
    const today = calendarToday();
    const { n, from, to } = customPeriod("ord") || { n: preset, from: addDays(today, 1 - preset), to: today };
    const pFrom = addDays(from, -n), pTo = addDays(from, -1);
    const cur = ordPeriod(from, to, scheme, true), prev = ordPeriod(pFrom, pTo, scheme);
    const T = cur.T, P = prev.T;
    const adsCoverage = orderAdsCoverage(from, to, cur.pending);
    const adsComplete = allOrderAdsCovered(adsCoverage);
    cur.drrSales=drrBreakdown(cur,from,to,scheme,adsCoverage);
    const previousAdsComplete = allOrderAdsCovered(orderAdsCoverage(pFrom, pTo, prev.pending));
    const incomplete = T.unpriced > 0;
    const status = T.fullFact >= T.orders && T.orders > 0 ? "по отчётам" : T.covered > 0 || T.fullFact || T.partialFact ? "факт и прогноз" : "прогноз";
    const L = (id, name, val, d, hint) => `<li><span class="nm">${name}&nbsp;${metricHelp(id, name)}${hint ? `<span class="muted small orders-kpi-hint">${hint}</span>` : ""}</span><span class="vl">${val}</span><span class="dl">${d || ""}</span></li>`;
    const neg = (x) => rub(-x);
    const hourly = n === 1;
    const tm = ordByTime(from, to, scheme, hourly), tp = ordByTime(pFrom, pTo, scheme, hourly);
    const cols = hourly ? [...Array(24).keys()] : Array.from({ length: n }, (_, i) => addDays(from, i));
    const prevMap = new Map();
    if (hourly) for (const c of cols) prevMap.set(c, (unit === "qty" ? tp.qty : tp.sum).get(c) || 0);
    else cols.forEach((c, i) => prevMap.set(c, (unit === "qty" ? tp.qty : tp.sum).get(addDays(pFrom, i)) || 0));
    const rows = cur.rows.filter((r) => r.orders > 0).sort((a, b) => b.sum - a.sum);
    const wbCounts=new Map();
    if(checking && scheme==="all" && from===to)
      for(const [d,pid,stats,feed,matched,added] of D.wbCountCheck||[]){
        if(d!==from)continue;
        wbCounts.set(pid,"До отмен · статистика WB "+int(stats)+" шт."+
          (feed==null?" · нет ленты":" · лента WB "+int(feed)+" шт. · совпало по номеру "+int(matched)+" · добавлено из ленты "+int(added)));
      }
    const wbCancelSources=new Map();
    if(checking)for(const [date,pid,stage,all,fbs] of D.orderStages||[]){
      if(date<from || date>to || !["wbStatsCancel","wbFeedCancel"].includes(stage))continue;
      const qty=scheme==="fbs"?fbs:scheme==="fbo"?all-fbs:all;
      if(!qty)continue;
      const pair=wbCancelSources.get(pid)||[0,0];
      pair[Number(stage==="wbFeedCancel")]+=qty;
      wbCancelSources.set(pid,pair);
    }
    const wbCancellation=r=>{
      const [stats,feed]=wbCancelSources.get(r.pid)||[0,0];
      if(stats+feed!==r.cq)return "Источник отмены уточняется";
      return [stats?"статистика WB · "+int(stats)+" шт.":"",feed?"лента WB · "+int(feed)+" шт.":""].filter(Boolean).join(", ");
    };
    const pendingOzon=checking?rows.filter(r=>r.ozon && r.commQty<r.qty):[];
    const feeRows=checking && scheme==="all"?window.UnitkaOrderCheck.ozonFeeBreakdown(D,from,to,storeOk):null;
    const ozonDetails=checking && scheme==="all"?ozonServices(from,to):null;
    const extrasByStore=new Map();
    if(checking && scheme==="all" && from===to){
      const assigned=new Map(cur.rows.map(r=>[r.pid,r.internal]));
      for(const [pid,parts] of cur.internalByProduct){
        const id=storeOf(pid), diff=parts.reduce((s,n)=>s+n,0)-(assigned.get(pid)||0);
        if(pid.startsWith("*") || Math.abs(diff)<.005)continue;
        if(!extrasByStore.has(id))extrasByStore.set(id,[]);
        const shift=(cur.acquiringShift.get(pid)||0)+(cur.serviceShifts.get(pid)?.[3]||0);
        extrasByStore.get(id).push({pid,diff,shift,parts});
      }
    }
    const returnsByProduct=new Map(), returnStatus=new Map();
    const reasons={technical:"технический возврат",date:"нет подтверждённой даты",cancel:"отмена или отклонение",partial:"частичный возврат",unconfirmed:"продажа не подтверждена",sold:"продажа подтверждена",delivered:"заказ доставлен"};
    if(checking && scheme==="all")for(const [date,pid,...v] of D.ozonReturns||[]){
      if(date<from || date>to || !storeOk(pid))continue;
      const totals=returnsByProduct.get(pid)||[0,0,0,0,0];
      v.slice(0,5).forEach((value,i)=>totals[i]+=value);
      returnsByProduct.set(pid,totals);
      for(const [code,status,count] of v[6]||[]){
        if(!returnStatus.has(pid))returnStatus.set(pid,new Set());
        returnStatus.get(pid).add((reasons[code]||"статус уточняется")+" · "+int(count)+" шт."+(status?" · "+esc(status):""));
      }
    }
    const wbDetails=checking && scheme==="all"?wbUnlinked(from,to):null;
    const byOrder=checking && scheme==="all"?wbFeesByOrder(from,to):null;
    const feeChecks={wb:new Map(),ozon:new Map()};
    if(checking) {
      const rate=unitCosts().rateFor;
      for(const r of rows) {
        const measured=rate.review(r.pid,from,to,scheme,r.ozon);
        if(measured)feeChecks[r.ozon?"ozon":"wb"].set(r.pid,measured);
      }
    }
    const noCost = rows.filter((r) => r.noCost).length, noHist = rows.filter((r) => r.noHist).length;
    const shops = reportStores();
    const valueOf = (series) => unit === "qty" ? series.qty : series.sum;
    const extraSeries = hourly && shops.length > 1 ? shops.map((store, index) => ({
      name: store.name, color: ORDERS_COLORS[index % ORDERS_COLORS.length], values: valueOf(ordByTime(from, to, scheme, true, store.id))
    })) : hourly ? [{ name: dm(addDays(to, -7)), color: ORDERS_COLORS[3], values: valueOf(ordByTime(addDays(to, -7), addDays(to, -7), scheme, true)) }] : [];
    const localHour = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const chart = barChart(cols, valueOf(tm), prevMap, hourly
      ? (hour) => localHour.format(new Date(`${to}T${String(hour).padStart(2, "0")}:00:00+03:00`)) : (date) => dm(date),
      unit === "qty" ? (x) => int(x) + " шт" : (x) => rub(x), "Заказы " + (hourly ? "по часам" : "по дням"), extraSeries);
    const stale = shops.filter((store) => !orderSnapshot(store) || dayStr(new Date(orderSnapshot(store))) < to || orderIssue(store));
    const noOrdersYet = !T.orders && shops.length > 0 && stale.length === shops.length &&
      shops.every((store) => !orderSnapshot(store) || dayStr(new Date(orderSnapshot(store))) < from || orderIssue(store));
    const ekbTime = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Yekaterinburg", day: "2-digit", month: "2-digit",
      hour: "2-digit", minute: "2-digit" });
    app.innerHTML = `
      ${demoNote()}
      ${sectionHeading("analytics", "orders")}
      <div class="orders-heading"><h2>Заказы</h2>
        <div class="orders-actions">
          ${!returnsTab && !noOrdersYet ? '<button type="button" class="btn" data-act="orders-list-jump">К списку заказов</button>' : ""}
          ${!D.demo ? '<button type="button" class="btn" data-act="orders-refresh">Проверить обновление</button>' : ""}
        </div>
      </div>
      ${!returnsTab && !checking ? `<section class="day-total">
        <div>${from===to?dmy(to):dmy(from)+" – "+dmy(to)} · ${v.stores==="all"?"Все магазины":esc(storeName(v.stores))} · ${scheme==="all"?"Все схемы":scheme.toUpperCase()}</div>
        <div class="day-sum"><strong>${noOrdersYet||incomplete?"—":rub2(T.sum)}</strong><span>${int(T.qty)} шт. без отмен</span></div>
        ${noOrdersYet?"Нет данных":`<div>Себестоимость ${rub2(T.cogs)}${noCost?" (частично)":""}<br>Прогноз прибыли ${incomplete||cur.rows.some(r=>r.noCost)?"неполный":rub2(T.profit)}</div>`}
        <div class="small">Сбор · ${esc(shops.map(s=>orderSnapshot(s)).filter(Boolean).sort().slice(0,1).map(d=>ekbStamp.format(new Date(d))+" Екб").join("")||"нет данных")} · v106</div>
        <div data-snapshot="${Math.min(...shops.map(s=>Date.parse(orderSnapshot(s))||0))}" class="sync-warning"></div>
        ${stale.length||T.unpriced?'<div class="sync-warning">Есть пропуски в данных</div>':""}
        ${T.liteUnits?`<div class="small">Логистика по ставкам LiteStat · ${int(T.liteUnits)} шт.${T.liteAdjusted?" · пересчёт по количеству для "+int(T.liteAdjusted)+" шт.":""}</div>`:""}
        <div class="btn-row"><a class="btn" href="#/orders?day=today">Все сегодня</a><a class="btn" href="#/orders?day=yesterday">Все вчера</a></div>
        </section><details class="panel"><summary>Сегодня по всем магазинам · разбивка</summary>${todayOrders(today,v.stores!=="all"||scheme!=="all"||from!==today||to!==today)}</details>` : ""}
      <nav class="orders-tabs" aria-label="Подразделы заказов">
        <a href="#/orders"${returnsTab || checking ? "" : ' aria-current="page"'}>Сводка</a>
        <a href="#/orders?tab=check"${checking?' aria-current="page"':""}>Проверка</a>
        <a href="#/orders?tab=returns"${returnsTab ? ' aria-current="page"' : ""}>Возвраты и отмены</a>
      </nav>
      ${returnsTab || D.demo ? "" : `<details class="panel lite-check">
        <summary>Сверить прибыль с LiteStat</summary>
        <p class="small">Выберите Excel из «Списка заказов» за один день по всем магазинам и схемам. Можно выбрать несколько дней отдельными файлами.</p>
        <p class="muted small">Заказы, расходы и налоги берём из файла, себестоимость на дату заказа и свои расходы — из Юнитки. Сверка временная, настройки не меняются.</p>
        <input id="lite-files" aria-label="Отчёты LiteStat" type="file" accept=".xlsx" multiple>
        <div id="lite-output" aria-live="polite"></div></details>`}
      <div class="panel orders-filters">
        ${rangePicker("ord", from, to, IX.ordMin,
          seg("ord", [[7, "7 дней"], [14, "14 дней"], [28, "28 дней"]], RANGE.ord ? "custom" : n, "Готовые периоды"))}
        <div class="orders-scope">${storeChips()}
          ${seg("ord-scheme", [["all", "Все схемы"], ["fbo", "FBO"], ["fbs", "FBS"]], scheme, "Схема")}
        </div>
      </div>
      ${!returnsTab && !noOrdersYet ? orderCostPanel(cur,from,to) : ""}
      <p class="updated">${n === 1 ? `За ${dmy(to)}${to === today ? " · День ещё идёт" : ""}` : `За ${dm(from)}–${dm(to)}`} · % — к ${n === 1 ? dm(pTo) : `${dm(pFrom)}–${dm(pTo)}`} · Даты заказов по Москве</p>
      ${!D.demo ? `<p class="updated orders-freshness">Сбор заказов (Екб)<span>${shops.map((store) => {
        const timestamp = orderSnapshot(store);
        return `${esc(store.name)} · ${timestamp ? ekbTime.format(new Date(timestamp)) : "нет выгрузки"}`;
      }).join(" / ")}</span></p>` : ""}
      ${stale.length && !D.demo ? `<p class="banner small" role="status">Заказы за выбранный период ещё не полностью загружены: ${stale.map((store) => esc(store.name)).join(", ")}.</p>` : ""}
      ${!returnsTab?gapReport(cur.costGaps):""}
      ${!returnsTab && cur.acquiringShift.size && rows.some(r=>!r.ozon && r.commQty<r.qty)?'<p class="updated">Прибыль WB предварительная. Начисленный эквайринг входит во внутренние расходы.</p>':""}
      ${noOrdersYet ? '<div class="panel" role="status">За этот период заказы пока не загружены. Проверьте обновление позже или выберите «Вчера».</div>' : returnsTab ? orderReturns(cur.rows, T, from, to) : `
      <div class="ord-grid">
        <div class="ord-visuals">
        <section class="panel ord-chart">
          <div class="abc-head"><h2>${hourly ? "Заказы по часам" : "Заказы по дням"}</h2>${seg("ord-unit", [["rub", "В рублях"], ["qty", "В штуках"]], unit, "Единицы")}</div>
          ${incomplete && unit === "rub" ? `<p class="muted small">Для графика в рублях пока не хватает цен заказов. Можно переключить на штуки.</p>` : chart}
          ${extraSeries.length && !(incomplete && unit === "rub") ? `<ul class="orders-chart-legend">
            ${extraSeries.map(({ name, color }) => `<li><i style="--series-color:${color}"></i>${esc(name)}</li>`).join("")}</ul>` : ""}
          <p class="muted small">Столбики — ${hourly ? dmy(to) : "выбранный период"}, пунктир — ${hourly ? dm(pTo) : "предыдущий период"}. ${hourly ? "Часы по настройкам устройства. " : ""}Отмены не входят.</p>
        </section>
        ${orderHeatmap(from, to, n, scheme)}
        ${orderStatusPanel(from, to, scheme)}
        ${orderBreakdownPanels(cur)}
        </div>
        <section class="panel ord-kpi">
          <h2>Показатели</h2>
          <details class="audit54"${checking?" open":""}><summary>Проверка начислений WB и Ozon</summary>
          ${checking ? `<div class="small fee-status">
            <b>Комиссия и логистика</b><br>
            Начислено ${rub2(T.factComm+T.factLogi)} · пока по прогнозу ${rub2(T.commForecast+T.logi-T.factLogi)}
            ${pendingOzon.length?`<div>Комиссия Ozon в прогнозе · ${rub2(pendingOzon.reduce((v,r)=>v+r.commForecast,0))} за ${int(pendingOzon.reduce((v,r)=>v+r.qty-r.commQty,0))} шт. Уже вычтена из прибыли.</div>`:""}
            ${rows.some(r=>!r.ozon && r.cq)?`<details><summary>Отмены WB · ${int(rows.reduce((v,r)=>v+(r.ozon?0:r.cq),0))} шт. на ${rub2(rows.reduce((v,r)=>v+(r.ozon?0:r.cs),0))}</summary>
              ${rows.filter(r=>!r.ozon && r.cq).map(r=>`<div>${esc(storeName(storeOf(r.pid)))} · ${esc(String(orderProduct(r.pid).sku))} · ${rub2(r.cs)}<br>${wbCancellation(r)}. Осталось ${int(r.qty)} из ${int(r.orders)} шт.</div>`).join("")}</details>`:""}
            ${shops.map(s=>{
              const recent=s.chargesCheckedAt && from>=s.chargesFrom && to<=s.chargesTo;
              const checked=recent?s.chargesCheckedAt:s.updatedAt;
              return `<div>${esc(s.name)} · ${checked?ekbTime.format(new Date(checked))+" Екб":"нет даты сверки"}${s.chargesWarning?" · "+esc(s.chargesWarning):""}</div>`;
            }).join("")}
            <span class="muted">Указано время проверки отчётов. Когда площадка пришлёт начисление, оно заменит прогноз по этой статье.</span>
          </div>`:""}
          ${["wb","ozon"].map(mp=>{
            const lines=cur.rows.filter(r=>IX.stores.get(storeOf(r.pid))?.mp===mp);
            if(!lines.length)return "";
            const sum=f=>lines.reduce((n,r)=>n+r[f],0);
            return `<p><b>${mp==="wb"?"WB":"Ozon"} · ${int(sum("qty"))} шт. · ${rub2(sum("sum"))}</b><br>
              Комиссия ${rub2(sum("comm"))} · начислено ${rub2(sum("factComm"))} · прогноз ${rub2(sum("commForecast"))}<br>
              Логистика · начислено ${rub2(sum("factLogi"))} · прогноз ${rub2(sum("logi")-sum("factLogi"))}<br>
              Без комиссии в отчёте ${int(Math.max(0,sum("qty")-sum("commQty")))} шт. · без логистики ${int(Math.max(0,sum("qty")-sum("logiQty")))} шт.</p>`;
          }).join("")}
          ${checking ? ["wb","ozon"].map(mp=>{
            if(!shops.some(s=>s.mp===mp))return "";
            const title=mp==="wb"?"WB":"Ozon";
            const tests=[...feeChecks[mp].values()];
            if(!tests.length)return `<p>${title} · Пока нет начислений с достаточной историей для проверки ставки.</p>`;
            const sum=k=>tests.reduce((v,r)=>v+r[k],0);
            return `<p><b>Проверка ставки ${title} · ${int(sum("units"))} шт.</b><br>
              По прежним ставкам ${rub2(sum("expected"))} · начислено ${rub2(sum("actual"))}<br>
              Разница ${rub2((Math.round(sum("expected")*100)-Math.round(sum("actual")*100))/100)} · сумма отклонений ${rub2(sum("absolute"))} (${pct(sum("absolute")/sum("actual"))} начислений)</p>`;
          }).join("")+`<div class="small muted">Сравниваем с более ранними заказами того же товара и схемы без возвратов. У Ozon должна совпадать средняя цена. Проверка не меняет прибыль.</div>`:""}
          ${checking && (taxRate() || vatShare()) ? `<p><b>Расчёт налога по заказам</b><br>
            Сумма до выделения НДС ${rub2(T.grossTaxBase)} · НДС ${rub2(T.vat)}<br>
            База налога ${rub2(T.taxBase)} · налог ${rub2(T.tax)}
            ${T.linkedBase?`<br>Ozon · по начислениям за ${int(T.linkedBase)} шт. · оплата ${rub2(T.buyerPaid)} + софинансирование ${rub2(T.coPaid)}`:""}
            ${T.pendingBase>0?`<br>Ozon · прогноз 80% от ${rub2(T.pendingBase)} = ${rub2(.8*T.pendingBase)} до выделения НДС`:""}</p>`:""}
          ${scheme==="all" && cur.credits.size?`<p class="muted small"><b>Возвраты эквайринга Ozon вне заказов · +${rub2([...cur.credits.values()].reduce((s,v)=>s+v,0))}</b><br>По этим товарам в день операции заказов нет. Суммы оставлены в финансах. С учётом этих возвратов результат составил бы ${rub2([...cur.credits.values()].reduce((s,v)=>s+v,T.profit))}.${checking?[...cur.credits].map(([id,v])=>"<br>"+dm(id.slice(0,10))+" · "+esc(id.split(":").at(-1))+" · +"+rub2(v)).join(""):""}</p>`:""}
          ${T.pendingRefund?`<p class="muted small">В сумме возвратов Ozon учтено ${rub2(T.pendingRefund)} по данным отправлений. Ждём финансовое начисление.</p>`:""}
          ${checking && cur.defectFees.size?`<details class="cost-breakdown" open><summary>Возврат брака продавцу WB · ${rub2([...cur.defectFees.values()].reduce((s,v)=>s+v,0))}</summary>
          <div>Учтено во внутренних расходах по дате списания, включая товары без заказов.</div>
          ${[...cur.defectFees].map(([pid,v])=>`<div>${esc(pid.split(":")[1])} · ${rub2(v)}</div>`).join("")}</details>`:""}
          ${feeRows?returnPanel(feeRows,from,to):""}
          ${checking && scheme==="all"?wbServicesPanel(cur,shops,from,to):""}
          ${checking && scheme==="all" ? `<details class="cost-breakdown"${from===to?" open":""}><summary>Внутренние расходы · ${rub2(T.internal)}</summary>
            <div>По заказам · ${rub2(cur.rows.reduce((a,r)=>a+r.internal,0))}<br>По магазинам отдельно · ${rub2([...cur.storeAdjustments.values()].reduce((a,r)=>a+r.internal,0))}</div>
            ${shops.map(st=>{
              const amounts=cur.internalByStore.get(st.id);
              if(!amounts?.some(Boolean))return "";
              const names=["Хранение","Приёмка","Удержания и корректировки","Эквайринг","Прочая логистика"];
              const separate=cur.storeAdjustments.get(st.id)?.internal??0;
              const total=amounts.reduce((a,b)=>a+b,0);
              const unassigned=(extrasByStore.get(st.id)||[]).sort((a,b)=>Math.abs(b.diff)-Math.abs(a.diff));
              const extra=unassigned.map(({pid,diff,shift,parts})=>{
                const article=orderProduct(pid).sku||pid.split(":")[1];
                const value=parts.map((v,i)=>Math.abs(v)>=.005?names[i]+" "+rub2(v):"").filter(Boolean).join(" · ");
                return `<br>Вне заказов · ${esc(article)} · ${rub2(diff)}<br>${value}${Math.abs(shift)>=.005?" · перенос эквайринга "+rub2(shift):""}${ozonDetails.get(pid)||""}`;
              }).join("");
              return `<div><b>${esc(st.name)} · ${rub2(total)}</b>${extra}${ozonDetails.get("*"+st.id)||""}<br>По заказам ${rub2(total-separate)} · отдельно ${rub2(separate)}${amounts.map((v,i)=>Math.abs(v)>=.005?`<br>${names[i]} · ${rub2(v)}`:"").join("")}</div>`;
            }).join("")}
            <div><b>Всего эквайринг · ${rub2([...cur.internalByStore.values()].reduce((v,a)=>v+a[3],0))}</b><br>${(cur.acquiringShift.size || cur.serviceShifts.size)?`Связанный эквайринг WB и Ozon отнесён к дате заказа. Изменение за период · ${rub2([...cur.acquiringShift.values(),...[...cur.serviceShifts.values()].map(v=>v[3])].reduce((a,b)=>a+b,0))}. В финансах сохранена дата операции.`:"По дате начисления, включая расходы без артикула."} Эти суммы уже учтены в прибыли.</div></details>`:""}
          ${ozonDetails?.size?'<p class="muted small">Сверка услуг Ozon показывает списания по дате операции. Перенос в прибыль на дату заказа возможен только при совпадении сумм по товару и услуге. Повторного вычета нет.</p>':""}
          <details class="fees60"${checking?" open":""}><summary>Комиссии и отмены по артикулам</summary>
          ${[...rows].sort((a,b)=>b.commForecast-a.commForecast).map(r=>{
            const p=orderProduct(r.pid), open=r.sum-r.commSum, test=feeChecks[r.ozon?"ozon":"wb"].get(r.pid);
            const returns=returnsByProduct.get(r.pid);
            const rate=open>0 && r.commForecast>0 ? " ("+pct(r.commForecast/open)+")" : "";
            return `<div><b>${esc(storeName(storeOf(r.pid)))} · ${esc(p.offerId||p.sku)} · ${esc(String(p.sku))}</b>
              <br>Заказано ${int(r.orders)} шт. · отменено ${int(r.cq)} шт. на ${rub2(r.cs)}
              ${wbCounts.has(r.pid)?"<br>"+wbCounts.get(r.pid):""}
              ${checking && !r.ozon && r.cq?`<br>Отмена · ${wbCancellation(r)}`:""}
              <br>После отмен ${int(r.qty)} шт. · ${r.unpriced?"цена уточняется":rub2(r.sum)}
              <br>Комиссия по отчёту ${rub2(r.factComm)} · прогноз ${rub2(r.commForecast)}${rate}
              ${checking && r.ozon?`<br>Комиссия Ozon · начислено за ${int(r.commQty)} из ${int(r.qty)} шт.${r.commQty<r.qty?" · прогноз на "+int(r.qty-r.commQty)+" шт.":""}`:""}
              ${returnStatus.has(r.pid)?`<br>Без проводки Ozon · ${[...returnStatus.get(r.pid)].join(" / ")}`:""}
              ${r.pendingRefund?`<br>В прогнозе учтён возврат ${rub2(r.pendingRefund)}. Ждём проводку Ozon.`:""}
              ${returns?`<br>Возвраты Ozon по отправлениям · ${int(returns[0])} шт. на ${rub2(returns[4])} · совпало с начислениями ${int(returns[1])} шт.${returns[2]?"<br>Требуют сверки с выплатой · "+rub2(returns[3])+" · повторно не вычитаем.":""}`:""}
              ${r.acqForecast?`<br>В прогноз комиссии входит эквайринг WB по оставшимся заказам · ${rub2(r.acqForecast)}`:""}
              <br>Логистика по отчёту ${rub2(r.factLogi)} · прогноз ${rub2(r.logi-r.factLogi)}${r.splitShipping?" · с учётом схемы":""}
              ${r.liteUnits && from===to && state.liteDelivery[from]?.[r.pid]?`<br>LiteStat · ${rub2(state.liteDelivery[from][r.pid].amount)} ÷ ${int(state.liteDelivery[from][r.pid].qty)} × ${int(r.liteUnits)} шт. = ${rub2(r.logi)}`:""}
              ${checking?`<br>Внутренние расходы ${rub2(r.internal)} · учтено в себестоимости ${rub2(r.cogs)}${r.noCost?" (неполная)":""}`:""}
              ${checking&&scheme==="all"?productFees(cur,r,r.ozon?null:byOrder.get(r.pid),feeRows.get(r.pid))+(r.ozon?(ozonDetails.get(r.pid)||""):(wbDetails.get(r.pid)||"")+"<br>Реклама в заказах "+rub2(r.ads)):""}
              ${checking && (taxRate() || vatShare())?`<br>До выделения НДС ${rub2(r.grossTaxBase)} · НДС и налог ${rub2(r.vat+r.tax)}`:""}
              ${checking && r.ozon && (r.withMonth||r.pendingBase)?`<br>По коэффициенту · ${int(r.withMonth)} шт. · прогноз 80% от ${rub2(r.pendingBase)}`:""}
              ${checking && r.linkedBase?`<br>В прогнозе по выкупам ${int(r.linkedBase)} шт. · оплата ${rub2(r.buyerPaid)} + софинансирование ${rub2(r.coPaid)}`:""}
              ${r.feeSources.size?`<br>Прогноз комиссии · ${[...r.feeSources].join(", ")}`:""}
              ${!r.noCost&&!r.unpriced&&r.qty>0&&!r.ret&&r.cogs>r.sum?`<br><b class="neg">Цена ниже себестоимости на ${rub2((r.cogs-r.sum)/r.qty)} за штуку</b>`:""}
              ${test?`<br>Проверка ${r.ozon?"Ozon":"WB"} · ${int(test.units)} шт. · по прежним ставкам ${rub2(test.expected)} · начислено ${rub2(test.actual)}`:""}
              ${r.ozon && r.cq && !r.qty?"<br>Все заказы отменены. Выручка и себестоимость равны нулю.":""}</div>`;
          }).join("")}</details>
          <p>Проверить себестоимость · ${noCost} арт. Без истории ставки или логистики · ${noHist} арт.</p></details>
          <ul class="kv">
            ${L("orders", "Заказы", int(T.orders) + " шт", delta(T.orders, P.orders))}
            ${L("cq", "Отмены", int(T.cq) + " шт", deltaN(T.cq, P.cq), T.orders ? pct(T.cq / T.orders) : "")}
            ${L("sum", "Итого заказов", `<b>${incomplete ? "—" : rub(T.sum)} / ${int(T.qty)} шт</b>`, incomplete || P.unpriced ? "" : delta(T.sum, P.sum))}
            ${L("covered", "Фактические данные", pct(cur.evidenceAvailable && T.orders ? Math.min(1, T.fullFact / T.orders) : null), "", cur.evidenceAvailable && T.orders ? `${int(T.fullFact)} из ${int(T.orders)} шт.` : "")}
            ${L("ret", "Возвраты", int(T.ret) + " шт", deltaN(T.ret, P.ret))}
            ${L("comm", "Комиссия", neg(T.comm), deltaN(T.comm, P.comm), T.acqForecast?status+" · в том числе прогноз эквайринга WB "+rub2(T.acqForecast):status)}
            ${L("logi", "Логистика", neg(T.logi), deltaN(T.logi, P.logi), status)}
            ${L("ads", "Реклама", adsComplete || T.ads ? neg(T.ads) : "—", adsComplete && previousAdsComplete ? deltaN(T.ads, P.ads) : "",
              adsComplete ? "" : "есть пропуски")}
            ${L("internal", "Внутренние расходы", neg(T.internal), deltaN(T.internal, P.internal), "по отчётам")}
            ${L("comp", "Компенсации", rub(T.comp), deltaN(T.comp, P.comp))}
            ${L("cogs", "Себестоимость", neg(T.cogs), deltaN(T.cogs, P.cogs))}
            ${cleanMoney(state.internal) ? L("ownCosts", "Свои расходы", neg(T.ownCosts), deltaN(T.ownCosts, P.ownCosts)) : ""}
            ${L("vat", "Невозвратный НДС", neg(T.vat), deltaN(T.vat, P.vat), vatShare() ? state.vat + "%" : "без НДС")}
            ${L("taxBase", "Налогооблагаемая база", incomplete ? "—" : rub(T.taxBase))}
            ${L("tax", "Налог", neg(T.tax), deltaN(T.tax, P.tax), taxRate() ? state.tax.rate + "%" : `<a href="#/settings">не указан</a>`)}
            ${L("forecast", "Прогноз прибыли", `<b class="${signCls(T.profit)}">${incomplete ? "—" : rub2(T.profit)}</b>`, incomplete || P.unpriced ? "" : delta(T.profit, P.profit))}
            ${L("rent", "Рентабельность", pct(incomplete ? null : T.rent))}
            ${L("roi", "ROI", pct(incomplete ? null : T.roi))}
            ${L("orderDrr", "ДРР заказов", pct(incomplete || (!adsComplete && !T.ads) ? null : T.drr), "", adsComplete?"":T.ads?"оценка · расходы неполные":"нет данных о расходах")}
            ${L("daily", "Заказов в день", `${incomplete ? "—" : rub(T.sum / n)} / ${int(T.qty / n)} шт`)}
            ${L("buy", "Выкупаемость", pct(T.buy), "", "по завершённым заказам")}
            ${L("buy", "Выкупаемость с отменами", pct(T.buyWithCancels))}
          </ul>

          ${cur.drrSales.html}
          ${incomplete ? `<p class="banner small">Нет цены у ${int(T.unpriced)} заказанных шт. Сумма заказов и общий прогноз прибыли появятся после загрузки цен.</p>` : ""}
          <details class="q94method"><summary>${cur.pending.size?"Реклама учтена частично · ":""}Начисления и допущения</summary>
          ${rows.some((r) => r.ozon) && (taxRate() || vatShare()) ? `<p class="muted small">Ozon · по начислениям — ${int(T.linkedBase)} шт. По месячным отчётам — ${int(T.withMonth)} шт.${rows.some((r) => r.useOzonForecast) ? " Прогноз 80% применён к сумме " + rub2(T.pendingBase) + "." : ""}</p>` : ""}
          ${cur.pending.size ? `<p class="banner small">Расходы на рекламу Ozon могут быть неполными (${[...cur.pending].map(id => esc(storeName(id))).join(", ")}). ${cur.adEstimate ? "До поступления начислений учтены доступные расходы Performance." : "Прибыль может быть завышена."}</p>` : ""}
          ${rows.some(r => !r.ozon) ? '<p class="muted small">Для налога WB учитываем цену покупателя. При пропусках оцениваем скидку по тому же товару за день от 3 шт. при разнице цен до 1%. Иначе берём цену продавца.</p>' : ""}
          ${noReportNote(to, true)}
          ${rows.some((r) => r.fallback) ? `<p class="muted small">При отсутствии истории по выкупам используем средние из отчётов за 28 дней по товару или магазину.${noHist ? ` У ${noHist} товаров нет данных для оценки комиссии или логистики.` : ""}</p>` : ""}</details>
        </section>
      </div>
      <section id="order-list" aria-labelledby="order-list-heading">
        <h2 id="order-list-heading" tabindex="-1">Список заказов</h2>
        <div class="order-list-tools">
          <input type="search" placeholder="Артикул или название" aria-label="Поиск по артикулу или названию">
          <label class="order-list-scheme">Схема отгрузки <select data-order-scheme aria-label="Схема отгрузки">
            ${[["all", "Все схемы"], ["fbo", "FBO"], ["fbs", "FBS"]].map(([value, name]) =>
              `<option value="${value}"${value === scheme ? " selected" : ""}>${name}</option>`).join("")}</select></label>
          <button type="button" class="btn" data-order-xlsx>Скачать Excel</button>
        </div>
        ${scheme==="all" && cur.allocation.totals.size ? `<details class="oz-detail"${checking?" open":""}><summary>Реклама Ozon · ${rub2([...cur.allocation.totals.values()].reduce((a,t)=>a+t.amount,0))} · учтена в прибыли</summary>
          ${[...cur.allocation.totals].map(([id,t])=>{
            const rest=cur.storeAdjustments.get(id)?.ads||0;
            const delta=t.reported-t.amount;
            const check=t.days.size===n ? Math.abs(delta)<.005 ? "Совпадает с Performance" :
              "Performance "+rub2(t.reported)+" · разница "+rub2(delta) :
              t.days.size ? "Performance за "+t.days.size+" из "+n+" дн." : "Нет сверки с Performance";
            return `<div class="oz-shop"><b>${esc(storeName(id))} · ${rub2(t.amount)}</b>
              <span>${check}</span>
              <div>По артикулам из Performance ${rub2(t.performance)}</div>
              <div>В заказах ${rub2(t.amount-rest)}${t.estimate>.004?" · из них по оценке "+rub2(t.estimate):""}</div>
              ${Math.abs(rest)>.004?`<div>В «Итого по магазинам» ${rub2(rest)} · нет подходящих заказов</div>`:""}</div>`;
          }).join("")}
          <p>Если Ozon не указал артикул, распределяем расход по сумме заказов магазина за день. Такие суммы отмечены как оценка. Пока нет начислений, используем Performance.</p></details>` : ""}
        ${!adsComplete || rows.some(r => !r.ozon && r.adsEstimated) ? `<details class="order-ad-info"><summary>${!adsComplete ? "Реклама учтена частично" : "Распределение рекламы"}</summary>
          ${rows.some(r => !r.ozon && r.adsEstimated) ? "Для части товаров WB реклама распределена по размерам пропорционально заказам. Общая сумма учтена полностью." : ""}
          <span class="order-ad-note">Оценка учитывает известные расходы. Прочерк означает, что для расчёта не хватает данных или нет положительной суммы.</span></details>` : ""}
        <p class="muted small order-count" role="status"></p>
        <div class="order-phone-totals" aria-label="Итоги за выбранный период"></div>
        <p class="muted small order-scroll-hint">Ещё показатели →</p>
        <div class="tbl-wrap order-list-scroll" role="region" aria-label="Таблица заказов" tabindex="0">
          <table class="report order-report">
            <thead><tr></tr></thead>
            <tbody id="order-total-rows"></tbody>
            <tbody id="order-store-rows"></tbody>
            <tbody id="order-by-orders"></tbody>
            <tbody id="order-product-rows"></tbody>
          </table>
        </div>
        <div class="order-pagination" aria-label="Страницы списка заказов">
          <label>На странице <select data-order-page-size aria-label="Товаров на странице"><option>25</option><option selected>50</option><option>100</option></select></label>
          <button type="button" class="btn" data-order-page="-1" aria-label="Предыдущая страница">←</button>
          <span data-order-page-status aria-live="polite"></span>
          <button type="button" class="btn" data-order-page="1" aria-label="Следующая страница">→</button>
        </div>
      </section>`}`;
    bindLiteCheck();
    if (!noOrdersYet && !returnsTab) bindOrderTable(cur, from, to, adsCoverage);
  }

  // ================= Отчёт маркетплейса =================
  const REPORT_ROWS = [
    ["rev", "Продано (выручка)", 1], ["comm", "Комиссия", -1], ["logi", "Логистика", -1], ["ads", "Реклама", -1], ["comp", "Компенсации", 1], ["pay", "К перечислению", 0],
    ["cogs", "Себестоимость", -1], ["internal", "Внутренние расходы", -1], ["ownCosts", "Свои расходы", -1], ["vat", "НДС", -1], ["tax", "Налог", -1], ["profit", "Чистая прибыль", 2], ["margin", "Рентабельность (прибыль ÷ выручка)", 3],
    ["drr", "ДРР (реклама ÷ выручка)", 3], ["roi", "ROI (прибыль ÷ себестоимость)", 3]
  ];
  const REPORT_RATIOS = new Set(["margin", "drr", "roi"]);
  const REPORT_GROUPS = [["day", "По дням"], ["week", "По неделям"], ["month", "По месяцам"]];
  const reportStores = () => D.stores.filter((s) => state.view.stores === "all" || s.id === state.view.stores);
  const hasReportDates = (from, to) => reportStores().some((s) => s.finTo >= from && (!s.finFrom || s.finFrom <= to));
  const reportAdsMissing = () => reportStores().some((s) => s.mp === "wb" &&
    (s.wbAdsWarning || (s.warnings || []).some((w) => w.startsWith("Реклама WB:"))));
  const monthLabel = (date) => new Date(date + "T00:00:00Z").toLocaleDateString("ru-RU", {
    month: "long", year: "numeric", timeZone: "UTC"
  });
  function periodsFor(kind, to) {
    const out = [];
    if (kind === "day") {
      // последние 14 дней, по одному дню в столбце
      for (let i = 13; i >= 0; i--) { const d = addDays(to, -i); out.push([d, d, dm(d)]); }
    } else if (kind === "week") {
      // недели пн–вс, последние 8
      const d = new Date(to + "T00:00:00Z"); const dow = (d.getUTCDay() + 6) % 7;
      let end = addDays(to, 6 - dow > 0 && dow !== 6 ? -dow - 1 : 0);
      if (dow === 6) end = to;
      for (let i = 0; i < 8; i++) { const s = addDays(end, -6); out.unshift([s, end, `${dm(s)}–${dm(end)}`]); end = addDays(s, -1); }
      if (end < to && out[out.length - 1][1] < to) out.push([addDays(out[out.length - 1][1], 1), to, `${dm(addDays(out[out.length - 1][1], 1))}–${dm(to)}`]);
    } else {
      let y = Number(to.slice(0, 4)), m = Number(to.slice(5, 7));
      for (let i = 0; i < 3; i++) {
        const s = `${y}-${String(m).padStart(2, "0")}-01`;
        const e0 = addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`, -1);
        out.unshift([s, e0 > to ? to : e0, monthLabel(s)]);
        m--; if (!m) { m = 12; y--; }
      }
    }
    return out;
  }
  function periodsInRange(kind, { from, to }) {
    const periods = [];
    for (let start = from; start <= to;) {
      const date = new Date(start + "T00:00:00Z");
      let end = start;
      if (kind === "week") end = addDays(start, (7 - date.getUTCDay()) % 7);
      if (kind === "month") {
        end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
      }
      if (end > to) end = to;
      const label = kind === "month" ? monthLabel(start) : start === end ? dm(start) : `${dm(start)}–${dm(end)}`;
      periods.push([start, end, label]);
      start = addDays(end, 1);
    }
    return periods;
  }
  function reportData(kind, end = IX.finToMax, range = RANGE.report) {
    const per = range ? periodsInRange(kind, range) : periodsFor(kind, end);
    const adsMissing = reportAdsMissing();
    const cols = per.map(([from, to, label]) => {
      const fin = aggFin(from, to, { allocate: false });
      const t = { rev: 0, comm: 0, logi: 0, stor: 0, acc: 0, pen: 0, acq: 0, ads: 0, comp: 0, pay: 0,
        cogs: 0, missingCostUnits: 0, internal: 0, ownCosts: 0, vat: 0, tax: 0, profit: 0 };
      for (const [pid, a] of fin.byP) { const c = calc(pid, a); for (const k in t) t[k] += c[k] || 0; }
      for (const l of fin.leftovers) { const c = calc("*" + l.storeId, l); for (const k in t) t[k] += c[k] || 0; }
      t.margin = t.rev > 0 ? t.profit / t.rev : null;
      t.roi = t.cogs > 0 ? t.profit / t.cogs : null;
      t.drr = !adsMissing && t.rev > 0 ? t.ads / t.rev : null;
      const covered = !range || hasReportDates(from, to) || REPORT_ROWS.some(([field]) => t[field]);
      return { label, from, to, t, covered };
    });
    const total = { rev: 0, comm: 0, logi: 0, stor: 0, acc: 0, pen: 0, acq: 0, ads: 0, comp: 0, pay: 0,
      cogs: 0, missingCostUnits: 0, internal: 0, ownCosts: 0, vat: 0, tax: 0, profit: 0 };
    for (const c of cols) for (const k in total) total[k] += c.t[k];
    total.margin = total.rev > 0 ? total.profit / total.rev : null;
    total.roi = total.cogs > 0 ? total.profit / total.cogs : null;
    total.drr = !adsMissing && total.rev > 0 ? total.ads / total.rev : null;
    return { cols, total };
  }
  function renderReport() {
    const kind = state.view.report;
    const { cols, total } = reportData(kind);
    const hasData = cols.some((column) => column.covered);
    const coverageNote = RANGE.report ? noReportNote(cols.at(-1).to) : "";
    const cell = (k, v, covered) => !covered ? "—" : REPORT_RATIOS.has(k) ? pct(v) : rub2(v);
    app.innerHTML = `
      ${demoNote()}
      ${financeHeader("report", cols, kind)}
      ${hasData ? financeTotals(total, total.profit, total.margin) + financeNotice(total) : ""}
      ${coverageNote || (hasData ? "" : '<p class="banner small">За выбранный период финансовые данные недоступны.</p>')}
      <section class="finance-section">
      <div class="finance-section-head"><h2>Отчёт маркетплейса</h2><button class="btn" data-act="csv-report">Скачать CSV</button></div>
      <div class="tbl-wrap finance-scroll" tabindex="0" role="region" aria-label="Финансовые показатели по периодам">
        <table class="report finance-table">
          <thead><tr><th scope="col">Показатель</th>${cols.map((c) => `<th scope="col">${esc(c.label)}</th>`).join("")}<th scope="col">Весь период</th></tr></thead>
          <tbody>${REPORT_ROWS.map(([k, l, s]) => `<tr class="${s >= 2 ? "strong" : s === 0 ? "sub" : ""}"><th scope="row">${l} ${metricHelp(k, l, k === "comm" ? "Фактическая комиссия из отчётов о продажах." : k === "logi" ? "Фактическая доставка и возврат заказов по отчётам." : k === "ads" ? "Фактические расходы на рекламу из данных площадок." : undefined)}</th>${cols.map((c) => `<td class="${k === "profit" ? signCls(c.t[k]) : ""}">${cell(k, c.t[k], c.covered)}</td>`).join("")}<td class="${k === "profit" ? signCls(total[k]) : ""}"><b>${cell(k, total[k], hasData)}</b></td></tr>`).join("")}</tbody>
        </table>
      </div>
      <p class="muted small finance-note">Себестоимость считается по дате начисления. «К перечислению» — сумма по данным площадок до себестоимости, НДС и налога.</p>
      </section>
      ${hasData ? `<details class="finance-chart"><summary>График выручки и прибыли</summary>${reportBars(cols)}</details>` : ""}`;
  }
  function financeHeader(active, cols, kind, rangeKey = active) {
    const from = cols?.[0].from;
    return `${sectionHeading("finance", active)}
      <div class="finance-filters">
        <div class="finance-filter-line">${storeChips()}${kind ? seg("report", REPORT_GROUPS, kind, "Разбивка") : ""}</div>
        ${cols ? rangePicker(rangeKey, from, cols.at(-1).to, from < IX.finMin ? from : IX.finMin) : ""}
        ${cols && RANGE[rangeKey] ? `<button type="button" class="btn ghost" data-act="finance-reset" data-v="${rangeKey}">Сбросить период</button>` : ""}
        ${cols ? `<p class="muted small finance-coverage">Данные отчётов · ${reportStores().map((s) =>
          `${esc(s.name)} ${s.finTo ? "по " + dm(s.finTo) : "(нет данных)"}`).join(", ")}</p>` : ""}
      </div>`;
  }
  function metricCards(metrics) {
    return `<dl class="finance-totals">${metrics.map(([label, value, highlight, signedValue]) =>
      `<div${highlight ? ' class="finance-highlight"' : ""}><dt>${label}</dt>
        <dd${signedValue == null ? "" : ` class="${signCls(signedValue)}"`}>${value}</dd></div>`).join("")}</dl>`;
  }
  function financeTotals(t, profit, margin) {
    return metricCards([["Выручка", rub2(t.rev)], ["Чистая прибыль", rub2(profit), true, profit],
      ["Рентабельность", pct(margin)], ["ДРР", pct(t.drr)]]);
  }
  function financeNotice(total) {
    const reasons = [
      total.missingCostUnits && `Нет себестоимости для ${int(total.missingCostUnits)} ед. проданных или возвращённых товаров.`,
      reportAdsMissing() && "API WB передал неполные данные по рекламе.",
      !Number.isFinite(state.tax.rate) ? "Налог не задан." : "Налог и НДС оценены по начислениям площадок."
    ].filter(Boolean);
    return `<p class="banner small">Расчёт прибыли предварительный. ${reasons.join(" ")}</p>`;
  }

  function financePnlData(visible) {
    const { cols, total } = reportData("month", IX.today, RANGE.finance);
    const income = (ops) => ops.reduce((sum, op) => sum + Math.max(0, op.amount), 0);
    const expenses = (ops) => ops.reduce((sum, op) => sum - Math.min(0, op.amount), 0);
    const months = cols.map((column) => {
      const entries = visible.filter((op) => op.date >= column.from && op.date <= column.to);
      return { ...column, income: income(entries), expenses: expenses(entries) };
    });
    const totals = { t: total, income: months.reduce((sum, m) => sum + m.income, 0),
      expenses: months.reduce((sum, m) => sum + m.expenses, 0) };
    const gross = ({ t }) => t.profit + t.vat + t.tax;
    const operating = (m) => gross(m) + m.income - m.expenses;
    const net = (m) => operating(m) - m.t.vat - m.t.tax;
    return { cols, total, months, totals, gross, operating, net };
  }
  async function renderArchive() {
    const orders=route().q.get("source")==="orders";
    app.innerHTML = sectionHeading("finance","history")+demoNote()+
      `<section class="panel history52"><nav class="archive-switch">
        <a href="#/finance/history" ${orders?"":'aria-current="page"'}>Продажи и прибыль</a>
        <a href="#/finance/history?source=orders" ${orders?'aria-current="page"':""}>Заказы по месяцам</a>
      </nav><div id="archive-body">Открываю историю…</div></section>`;
    const el = app.querySelector("#archive-body");
    if (D.demo) {
      el.textContent = "Архив доступен после открытия данных магазинов.";
      return;
    }
    const initial = route().q.get("period")?.split(",");
    const show = data => window.UnitkaHistory.history(el,data,initial,orders);
    try {
      if(orders && route().q.has("local")) throw Error();
      const res = await fetch(orders?"past-orders-v2.enc":"history.enc", {cache:"no-store"});
      if (!res.ok) throw Error();
      show(await decrypt(await res.text(), sessionPhrase));
      return;
    } catch {
      el.textContent = orders && route().q.has("local") ? "Выберите локальный архив заказов для проверки и шифрования." : "Не удалось открыть архив. Проверьте подключение или откройте локальную копию.";
    }
    const file = document.createElement("input");
    file.type="file"; file.accept=".json,.enc"; file.setAttribute("aria-label","Открыть архив");
    el.append(file);
    file.onchange = async () => {
      const f=file.files[0];
      if (!f || !sessionPhrase) return;
      try {
        const text=await f.text();
        if (f.name.endsWith(".enc")) return show(await decrypt(text,sessionPhrase));
        const data=window.UnitkaHistory.validate(JSON.parse(text));
        const archive=await window.UnitkaVault.seal(text,sessionPhrase);
        if (!el.isConnected || await decrypt(archive,sessionPhrase).then(obj=>JSON.stringify(obj)!==JSON.stringify(data))) throw Error();
        show(data);
        download(orders?"unitka-orders-archive.enc":"unitka-history.enc",archive,"application/octet-stream");
      } catch {toast("Не удалось прочитать архив");}
    };
  }
  function renderFinance(parts) {
    if (parts[1] === "history") return renderArchive();
    const ledgerField = D.demo ? "demoLedger" : "ledger";
    const ledger = state[ledgerField];
    const visible = ledger.filter((op) => state.view.stores === "all" || state.view.stores === op.store);
    if (parts[1] === "operations") return renderFinanceJournal(ledgerField, ledger, visible);
    const data = financePnlData(visible);
    if (parts[1] === "summary") return renderFinanceSummary(data);
    const { cols, total, months, totals, gross, operating, net } = data;
    const rows = [
      ["Выручка", (m) => m.t.rev], ["Прямые расходы", ({ t }) => t.rev + t.comp - gross({ t })],
      ["Компенсации", (m) => m.t.comp], ["Валовая прибыль", gross, true],
      ["Косвенные доходы", (m) => m.income], ["Косвенные расходы", (m) => m.expenses],
      ["Прибыль до налогов", operating, true], ["НДС и налог", (m) => m.t.vat + m.t.tax],
      ["Чистая прибыль", net, true], ["Маржа", (m) => m.t.rev > 0 ? net(m) / m.t.rev : null, false, pct],
      ["ДРР", (m) => m.t.drr, false, pct]
    ];
    app.innerHTML = `${demoNote()}
      ${financeHeader("finance", cols)}
      ${financeTotals(total, net(totals), total.rev > 0 ? net(totals) / total.rev : null)}
      ${financeNotice(total)}
      ${RANGE.finance ? noReportNote(cols.at(-1).to) : ""}
      <section class="finance-section">
      <div class="finance-section-head"><h2>Прибыль и убытки по месяцам</h2></div>
      <div class="tbl-wrap finance-scroll" tabindex="0" role="region" aria-label="Прибыль и убытки по месяцам"><table class="report finance-table">
        <thead><tr><th scope="col">Показатель</th>${months.map(({ label }) => `<th scope="col">${esc(label)}</th>`).join("")}<th scope="col">Весь период</th></tr></thead>
        <tbody>${rows.map(([label, value, strong, format = rub2]) => `<tr${strong ? ' class="strong"' : ""}>
          <th scope="row">${label}</th>${[...months, totals].map((m) => `<td>${format(value(m))}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
      <p class="muted small finance-note">Налоги относятся к начислениям площадок. Общие операции видны в сводке по всем магазинам.</p>
      </section>`;
  }
  function renderFinanceSummary({ cols, total, months, totals, net }) {
    const profit = net(totals);
    app.innerHTML = `${demoNote()}
      ${financeHeader("summary", cols, undefined, "finance")}
      ${financeTotals(total, profit, total.rev > 0 ? profit / total.rev : null)}
      ${financeNotice(total)}
      ${RANGE.finance ? noReportNote(cols.at(-1).to) : ""}
      <section class="finance-section">
        <div class="finance-section-head"><h2>Финансовая сводка по месяцам</h2><a class="btn" href="#/finance">Открыть PnL</a></div>
        <div class="tbl-wrap finance-scroll" tabindex="0" role="region" aria-label="Финансовая сводка по месяцам">
          <table class="report finance-table overview-table">
            <thead><tr>${["Месяц", "Выручка", "Чистая прибыль", "Рентабельность", "ДРР"].map((label) => `<th scope="col">${label}</th>`).join("")}</tr></thead>
            <tbody>${months.map((m) => {
              const result = net(m);
              return `<tr><th scope="row">${esc(m.label)}</th><td>${rub2(m.t.rev)}</td>
                <td class="${signCls(result)}">${rub2(result)}</td><td>${pct(m.t.rev > 0 ? result / m.t.rev : null)}</td><td>${pct(m.t.drr)}</td></tr>`;
            }).join("")}</tbody>
          </table>
        </div>
        <p class="muted small finance-note">Чистая прибыль учитывает операции из «Расходов и доходов». Общие операции входят в итог по всем магазинам.</p>
      </section>`;
  }
  function renderFinanceJournal(ledgerField, ledger, visible) {
    const journal = visible.toSorted((a, b) => b.date.localeCompare(a.date));
    app.innerHTML = `${demoNote()}
      ${financeHeader("journal")}
      <section class="finance-section">
        <div class="finance-section-head"><h2>Косвенные расходы и доходы</h2></div>
        <form id="finance-entry" class="finance-form">
          <label class="field">Дата<input name="date" type="date" value="${IX.today}" required></label>
          <label class="field">Магазин<select name="store"><option value="">Общие по бизнесу</option>${D.stores.map((s) => `<option value="${esc(s.id)}"${s.id === state.view.stores ? " selected" : ""}>${esc(s.name)} · ${mpName(s.mp)}</option>`).join("")}</select></label>
          <label class="field">Тип<select name="type"><option value="expense">Расход</option><option value="income">Доход</option></select></label>
          <label class="field">Статья<input name="category" maxlength="100" placeholder="Например, аренда" required></label>
          <label class="field">Сумма, ₽<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required></label>
          <button type="submit" class="btn primary">Добавить операцию</button>
        </form>
        <div class="tbl-wrap finance-scroll" tabindex="0" role="region" aria-label="Журнал операций"><table class="report finance-table finance-journal"><thead><tr>
          ${["Дата", "Магазин", "Статья", "Сумма", "Действие"].map((label) => `<th scope="col">${label}</th>`).join("")}
        </tr></thead><tbody>${journal.map((op) => `<tr><th scope="row">${dmy(op.date)}</th>
          <td>${esc(op.store ? IX.stores.get(op.store)?.name ?? op.store : "Общие по бизнесу")}</td><td>${esc(op.category)}</td>
          <td class="${signCls(op.amount)}">${rub2(op.amount)}</td><td><button type="button" class="btn" data-op="${esc(op.id)}">Изменить</button></td></tr>`).join("")
          || '<tr><td colspan="5">Записей пока нет</td></tr>'}</tbody></table></div>
        <p class="muted small finance-note">Записи хранятся в этом браузере и входят в копию данных «Юнитки».</p>
      </section>`;
    const form = app.querySelector("#finance-entry");
    let editing = null;
    for (const button of app.querySelectorAll("[data-op]")) button.addEventListener("click", () => {
      editing = ledger.find((op) => op.id === button.dataset.op);
      if (!editing) return;
      const fields = form.elements;
      fields.date.value = editing.date;
      fields.store.value = editing.store;
      fields.type.value = editing.amount > 0 ? "income" : "expense";
      fields.category.value = editing.category;
      fields.amount.value = Math.abs(editing.amount);
      form.querySelector('button[type="submit"]').textContent = "Сохранить изменения";
      fields.category.focus();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const fields = form.elements;
      const [entry] = cleanLedger([{ id: editing?.id ?? crypto.randomUUID(), date: fields.date.value, store: fields.store.value,
        category: fields.category.value.trim(), amount: fields.amount.valueAsNumber * (fields.type.value === "income" ? 1 : -1) }]);
      if (!entry) { toast("Проверьте дату, статью и сумму"); return; }
      state[ledgerField] = editing ? ledger.map((op) => op.id === entry.id ? entry : op) : [...ledger, entry];
      if (!save()) { state[ledgerField] = ledger; return; }
      render();
      toast("Операция сохранена");
    });
  }
  function reportBars(cols) {
    const max = Math.max(1, ...cols.map((c) => c.t.rev));
    return `<div class="bars" role="img" aria-label="Выручка и прибыль по периодам">${cols.map((c) => `<div class="bar-col">
      <div class="bar-stack"><span class="b-rev" style="height:${(c.t.rev / max) * 100}%" title="Выручка ${rub(c.t.rev)}"></span>
      <span class="b-pr ${c.t.profit < 0 ? "neg" : ""}" style="height:${(Math.abs(c.t.profit) / max) * 100}%" title="Прибыль ${rub(c.t.profit)}"></span></div>
      <span class="bar-l">${esc(c.label.replace(/ \d{4} г\.$/, ""))}</span></div>`).join("")}</div>
      <div class="bar-legend"><span><i class="b-rev"></i>Выручка</span><span><i class="b-pr"></i>Чистая прибыль</span></div>`;
  }

  // ================= РНП =================
  const rnpRatio = (value, base) => Number.isFinite(value) && base > 0 ? value / base : null;

  const rnpImports = () => {
    try { return JSON.parse(ls.get(D.demo ? "unitka.rnp.demo" : "unitka.rnp")) || {}; }
    catch { return {}; }
  };

  function combineRnpRows(original, updates) {
    const result = indexRnpRows(original);
    for (const row of updates) {
      const id = JSON.stringify(row.slice(0, 2));
      result.set(id, [row[0], row[1], { ...result.get(id)?.[2], ...row[2] }]);
    }
    return [...result.values()];
  }

  function addRnpValues(target, values) {
    for (const [metric, value] of Object.entries(values)) {
      if (Number.isFinite(value)) target[metric] = (target[metric] ?? 0) + value;
    }
  }

  function rnpHistory(products) {
    const end = addDays(IX.today, -14);
    const start = addDays(end, -27);
    const history = new Map(products.map((p) => [p.pid, {}]));
    for (const [date, pid, qty, , cancelled] of D.orders) {
      if (date >= start && date <= end && history.has(pid)) addRnpValues(history.get(pid), { orders: qty - cancelled });
    }
    for (const [date, pid, , , , , , , sold] of [...(D.orderFinFbo || []), ...(D.orderFinFbs || [])]) {
      const finTo = IX.stores.get(storeOf(pid))?.finTo;
      if (date >= start && date <= end && finTo >= end && history.has(pid)) {
        addRnpValues(history.get(pid), { sold });
      }
    }
    const fin = new Map();
    for (const row of D.fin) {
      if (!history.has(row[1])) continue;
      const last = IX.stores.get(storeOf(row[1]))?.finTo;
      if (!last || row[0] > last || row[0] < addDays(last, -27)) continue;
      if (!fin.has(row[1])) fin.set(row[1], {});
      addRnpValues(fin.get(row[1]), Object.fromEntries(Object.entries(F).slice(2).map(([field, i]) => [field, row[i] ?? 0])));
    }
    for (const [pid, values] of history) {
      const row = fin.get(pid);
      const units = row ? row.sold - row.ret : 0;
      values.buy = rnpRatio(values.sold, values.orders);
      if (values.buy < 0 || values.buy > 1) values.buy = null;
      values.commission = row && units > 0 ? rnpRatio(row.comm, row.rev) : null;
      values.costPerSale = row ? rnpRatio(row.logi + internalFromReport(row), units) : null;
    }
    return history;
  }

  function rnpForecast(pid, row, history, archive, date) {
    if (!(row.orders > 0)) return { forecastProfit: row.spend == null ? null : -row.spend };
    const cost = costFor(pid, date);
    const store = storeOf(pid);
    if (archive && IX.stores.get(store)?.mp === "ozon") {
      const inputs = state.pulstat.inputs[store] || {};
      const saved = state.pulstat.products[pid];
      return pulstatForecast(row, cost, inputs, { buy: row.windowBuy != null ? row.windowBuy * 100 : null, ...saved });
    }
    if (row.unpriced || !(row.orderSum > 0) || row.spend == null || !Number.isFinite(state.tax.rate) ||
        !Number.isFinite(cost) || history?.buy == null ||
        (history.buy > 0 && (history.commission == null || history.costPerSale == null))) {
      return { forecastMissing: 1 };
    }
    const units = row.orders * history.buy;
    const revenue = row.orderSum * history.buy;
    const cogs = units * cost;
    const pre = revenue - revenue * (history.commission ?? 0) -
      units * ((history.costPerSale ?? 0) + state.internal) - cogs - row.spend;
    const vat = revenue * vatShare();
    const taxBase = state.tax.base === "profit" ? pre - vat : revenue - vat;
    return { forecastProfit: pre - vat - Math.max(0, taxBase) * taxRate(), forecastRevenue: revenue, forecastCogs: cogs, forecastOrders: row.orders };
  }

  // PULSTAT: ноябрьская РНП, строки 192–194. Ставки формы заданы в процентах.
  function pulstatForecast(row, cost, inputs, product) {
    const missing = {
      pulstatMissingPrice: row.unpriced || !(row.orderSum > 0),
      pulstatMissingAds: !Number.isFinite(row.spend),
      pulstatMissingCost: !Number.isFinite(cost),
      pulstatMissingInputs: !PULSTAT_INPUTS.every(([field]) => Number.isFinite(inputs[field])),
      pulstatMissingProduct: !PULSTAT_PRODUCT.every(([field]) => Number.isFinite(product?.[field]))
    };
    if (Object.values(missing).some(Boolean)) {
      return { forecastMissing: 1, ...Object.fromEntries(Object.entries(missing).filter(([, absent]) => absent).map(([field]) => [field, row.orders])) };
    }
    const buy = product.buy / 100;
    const sellerPrice = row.orderSum / row.orders;
    const buyerPrice = sellerPrice * (row.pulstatBuyerFactor ?? 1);
    const vat = inputs.vat / 100;
    const tax = (1 - vat) * inputs.tax / 100 + vat;
    const adjustedCost = cost * (1 + inputs.loss / 100);
    const orderDrr = row.spend / row.orderSum;
    const failedDelivery = (2 * product.logistics + inputs.delivery + inputs.returns) * (1 - buy) / buy;
    const margin = (sellerPrice * (1 - product.commission / 100 - inputs.acquiring / 100 - orderDrr / buy) -
      buyerPrice * tax - adjustedCost - product.logistics - sellerPrice * product.nonlocal / 100 -
      inputs.delivery - failedDelivery) / sellerPrice;
    const revenue = row.orderSum * buy;
    const profit = margin * revenue;
    return { forecastProfit: profit || -row.spend, forecastRevenue: revenue, pulstatMargin: margin,
      forecastCogs: row.orders * buy * adjustedCost, forecastOrders: row.orders };
  }

  function rnpColumns(selected, product, storeIds, dates, archive) {
    const byDate = new Map(dates.map((date) => [date, new Map()]));
    const visibleStores = new Set(storeIds);
    const positionDays = new Map(storeIds.map((id) => [id, 0]));
    const history = rnpHistory(selected);
    const totals = {};
    const imports = archive ? rnpImports() : {};
    const reportIndex = indexRnpRows(D.orderReport || []);
    for (const row of imports.orders || []) {
      const id = JSON.stringify(row.slice(0, 2));
      if (!reportIndex.has(id)) reportIndex.set(id, row);
    }
    const reports = [...reportIndex.values()];
    const sharedOzonAdsDates = new Set();
    if (product?.mp === "ozon") {
      const storeAccount = "*" + storeOf(product.pid);
      for (const row of D.fin) {
        if (row[1] === storeAccount && row[F.ads]) sharedOzonAdsDates.add(row[0]);
      }
    }
    const orderCounts = indexRnpRows(D.orders);
    const withinOrders = (date, pid, quantity) => {
      const key = JSON.stringify([date, pid]);
      const order = orderCounts.get(key);
      const count = order ? order[2] - order[4] : reportIndex.get(key)?.[2]?.orders;
      return quantity > 0 && quantity <= count;
    };
    const priceRows = bestPriceRows((D.orderPrices || []).filter(([date, pid, qty]) => withinOrders(date, pid, qty)),
      reports.concat((imports.orders || []).filter(([date, pid, values]) => {
        // Отчёт без цены продавца не должен скрывать совпавшую пару из импорта.
        const current = reportIndex.get(JSON.stringify([date, pid]))?.[2];
        return current && !current.pairedQty && current.orders > 0 &&
          current.orders === values.orders && (current.cancelled ?? 0) === (values.cancelled ?? 0);
      })).filter(([date, pid, values]) => withinOrders(date, pid, values.pairedQty)));
    function collect(rows, values) {
      for (const row of rows) {
        const items = byDate.get(row[0]);
        if (!items || !visibleStores.has(storeOf(row[1])) || (product && row[1] !== product.pid)) continue;
        if (!items.has(row[1])) items.set(row[1], {});
        addRnpValues(items.get(row[1]), values(row));
      }
    }
    collect(D.orders, (r) => ({
      orders: r[2] - r[4], orderSum: r[3] - r[5], cancelledOrders: r[4],
      unpriced: r[6] ?? (r[3] === 0 && IX.prod.get(r[1])?.mp === "ozon" ? r[2] - r[4] : 0)
    }));
    collect(priceRows, (r) => ({ pairedQty: r[2], sellerAmount: r[3], buyerAmount: r[4] }));
    collect(reports, ([, , row]) => ({ ...row, reportOrders: row.orders, reportCancelled: row.cancelled,
      reportDelivered: row.delivered, orders: null, cancelled: null, delivered: null, pairedQty: null, sellerAmount: null, buyerAmount: null }));
    const metrics = combineRnpRows(imports.metrics || [], D.funnel || []);
    collect(window.UnitkaReports.orderAdDetails(metrics), ([, , row]) => {
      const { stock, transit, fromClient, price, delivery, ...fields } = row;
      return { ...fields, manualDelivery: delivery };
    });
    const pulstatPrices = new Map(), inactivePrices = new Map();
    for (const [date, pid, , seller, buyer] of priceRows) {
      if (IX.stores.get(storeOf(pid))?.mp !== "ozon" || !visibleStores.has(storeOf(pid))) continue;
      if (product && product.pid !== pid) continue;
      for (let i = 0; i < 7; i++) {
        const day = addDays(date, i);
        if (!byDate.has(day)) continue;
        // Семидневное окно сохраняется и в дни без новых операций.
        if (!byDate.get(day).has(pid)) {
          if (!inactivePrices.has(day)) inactivePrices.set(day, {});
          addRnpValues(inactivePrices.get(day), { rollingSeller: seller, rollingBuyer: buyer });
          continue;
        }
        const group = day + "|" + pid;
        if (!pulstatPrices.has(group)) pulstatPrices.set(group, {});
        addRnpValues(pulstatPrices.get(group), { seller, buyer });
      }
    }
    for (const linked of [D.orderFinFbo, D.orderFinFbs]) {
      collect(linked || [], (r) => r[2] > 0 ? { linkedOrders: r[2], linkedSales: r[8] } : {});
    }
    const finFields = Object.entries(F).slice(2).filter(([field]) => field !== "ads");
    collect(D.fin, (r) => {
      const store = IX.stores.get(storeOf(r[1]));
      const covered = store?.finTo && r[0] <= store.finTo;
      return {
        sales: covered ? r[F.rev] : null,
        units: covered ? r[F.sold] - r[F.ret] : null,
        spend: covered && store.mp === "ozon" ? r[F.ads] ?? 0 : null,
        ozonSpend: covered && store.mp === "ozon" ? r[F.ads] ?? 0 : null,
        ...Object.fromEntries(finFields.map(([field, i]) => [field, covered ? r[i] ?? 0 : null]))
      };
    });
    collect(D.ads || [], (r) => ({ impressions: r[3], clicks: r[4], wbSpend: r[2], spend: r[2] }));
    const columns = dates.map((date) => {
      const day = { ...inactivePrices.get(date) };
      const sharedOzonAds = sharedOzonAdsDates.has(date);
      const stores = new Map(storeIds.map((id) => {
        const store = IX.stores.get(id);
        const updated = store.updatedAt ? dayStr(new Date(store.updatedAt)) : null;
        const snapshot = orderSnapshot(store);
        const ordersDay = snapshot && dayStr(new Date(snapshot));
        const warnings = store.warnings || [];
        const ordersCovered = ordersDay && date <= ordersDay && date >= (store.orderFrom || addDays(ordersDay, -60)) && !orderIssue(store);
        const finCovered = store.finTo && date <= store.finTo && date >= (store.finFrom || addDays(store.finTo, -89));
        const wbAdsCovered = store.mp === "wb" && orderAdsCovered(store,date,date);
        return [id, { values: {}, finCovered, ordersCovered, adsCovered: store.mp === "ozon" ? finCovered && !sharedOzonAds : wbAdsCovered }];
      }));
      for (const [pid, row] of byDate.get(date)) {
        const store = stores.get(storeOf(pid));
        if (row.orders == null && row.listedOrders != null) {
          row.orders = row.listedOrders;
          row.unpriced = row.listedOrderSum == null ? row.listedOrders : 0;
          row.orderSum = row.listedOrderSum;
        } else if (row.unpriced && row.listedOrders === row.orders && row.listedOrderSum > 0) {
          row.orderSum = row.listedOrderSum;
          row.unpriced = 0;
        }
        if (row.orders == null && row.reportOrders != null) {
          row.orders = row.reportOrders;
          row.unpriced = Math.max(0, row.reportOrders - (row.knownOrderPrices ?? 0));
          row.orderSum = row.reportSellerAmount;
        } else if (row.unpriced && row.knownOrderPrices === row.orders && row.reportSellerAmount > 0) {
          row.orderSum = row.reportSellerAmount;
          row.unpriced = 0;
        }
        row.cancelledOrders ??= row.listedCancelled ?? row.reportCancelled;
        row.sales ??= row.listedSales;
        row.units ??= row.listedSalesUnits;
        row.saleReturns = row.ret ?? row.listedReturns;
        if (row.manualDelivery != null) {
          const weight = row.reportDelivered ?? row.funnelDelivered ?? row.funnelOrders ?? 1;
          row.deliveryDays = row.manualDelivery * Math.max(1, weight);
          row.deliveryUnits = Math.max(1, weight);
        }
        if (row.position > 0) {
          row.positionWeight = row.searchViews > 0 ? row.searchViews : 1;
          row.positionTotal = row.position * row.positionWeight;
        }
        if (row.buyoutPercent != null && row.funnelOrders > 0) {
          row.buyObservedTotal = row.buyoutPercent * row.funnelOrders / 100;
          row.buyObservedOrders = row.funnelOrders;
        } else if (row.funnelDelivered != null && row.funnelCancelled != null) {
          const units = row.funnelDelivered + row.funnelCancelled;
          row.buyObservedTotal = Math.max(0, row.funnelDelivered - (row.funnelReturns ?? 0));
          row.buyObservedOrders = units;
        }
        if (row.buyWindowDelivered != null && row.buyWindowCancelled != null) {
          const volume = row.buyWindowDelivered + row.buyWindowCancelled;
          const buy = rnpRatio(row.buyWindowDelivered - (row.buyWindowReturned ?? 0), volume);
          if (buy != null && buy > 0 && buy <= 1) {
            row.windowBuy = buy;
            row.windowBuyTotal = buy * volume;
            row.windowBuyBase = volume;
          }
        }
        const cardVisits = row.uniqueOpens != null ? "uniqueOpens" : "opens";
        for (const [name, numerator, denominator] of [
          ["frequency", "views", "visitors"], ["organicCtr", cardVisits, "visitors"], ["cartCr", "carts", cardVisits],
          ["orderCr", "funnelOrders", "carts"], ["viewOrderCr", "funnelOrders", "visitors"],
          ["placementCtr", "placementClicks", "placementViews"], ["placementCpc", "placementSpend", "placementClicks"],
          ["searchCtr", "searchAdClicks", "searchAdViews"], ["searchCpc", "searchAdSpend", "searchAdClicks"]
        ]) {
          if (row[numerator] != null && row[denominator] != null) {
            row[name + "Value"] = row[numerator];
            row[name + "Base"] = row[denominator];
          }
        }
        const outsideSearch = row.searchViews == null ? null : row.views - row.searchViews;
        const outsideCategory = row.nonCategoryViews ?? outsideSearch;
        if (row.views != null && outsideCategory != null && outsideCategory >= 0 && outsideCategory <= row.views) {
          row.nonSearchViews = outsideCategory;
          row.nonSearchBase = row.views;
        }
        if (sharedOzonAds) {
          row.spend = null;
          row.ozonSpend = null;
        } else if (store.adsCovered) row.spend ??= 0;
        const pair = pulstatPrices.get(date + "|" + pid);
        if (!(row.rollingBuyer > 0 && row.rollingBuyer <= row.rollingSeller)) {
          row.rollingSeller = pair?.seller;
          row.rollingBuyer = pair?.buyer;
        }
        row.pulstatBuyerFactor = rnpRatio(row.rollingBuyer, row.rollingSeller);
        addRnpValues(store.values, row);
        addRnpValues(day, rnpForecast(pid, row, history.get(pid), archive, date));
        if (row.orders > 0) {
          const buy = archive && IX.stores.get(storeOf(pid))?.mp === "ozon"
            ? rnpRatio(state.pulstat.products[pid]?.buy, 100) ?? row.windowBuy : history.get(pid)?.buy;
          addRnpValues(day, buy == null ? { unknownBuy: row.orders } : { expectedUnits: row.orders * buy });
        }
        if (store.finCovered && (row.rev || row.units || row.spend || COST_KEYS.some((field) => row[field]) || row.comp)) {
          const fact = Object.fromEntries(Object.keys(F).slice(2).map((field) => [field, row[field] ?? 0]));
          fact.ads = row.spend ?? 0;
          const result = calc(pid, fact, date);
          const missing = !Number.isFinite(row.spend) || !Number.isFinite(state.tax.rate) ||
            (result.cost == null && result.units !== 0);
          addRnpValues(day, missing ? { factMissing: 1 } : { factProfit: result.profit, factRevenue: result.rev });
        }
      }
      for (const [id, { values: store, finCovered, ordersCovered, adsCovered }] of stores) {
        if (store.positionWeight > 0) positionDays.set(id, positionDays.get(id) + 1);
        if (ordersCovered) {
          store.orders ??= 0;
          store.orderSum ??= 0;
          store.cancelledOrders ??= 0;
        }
        if (finCovered) {
          store.sales ??= 0;
          store.units ??= 0;
          store.saleReturns ??= 0;
        }
        if (adsCovered) {
          store.spend ??= 0;
          if (IX.stores.get(id).mp === "ozon") store.ozonSpend ??= 0;
        }
        addRnpValues(day, store);
        if (store.spend != null && store.orderSum != null && !store.unpriced) {
          addRnpValues(day, { orderSpend: store.spend, matchedOrders: store.orderSum });
        }
        if (store.spend != null && store.sales != null) {
          addRnpValues(day, { salesSpend: store.spend, matchedSales: store.sales });
        }
        if (!finCovered) addRnpValues(day, { factUnclosed: 1 });
        else if (!adsCovered) addRnpValues(day, { factMissing: 1 });
        if (!adsCovered && store.spend == null) addRnpValues(day, { adsUnclosed: 1 });
        if (!adsCovered || !ordersCovered) addRnpValues(day, { forecastMissing: 1 });
      }
      const { factProfit, factRevenue, factMissing, factUnclosed, forecastProfit, forecastRevenue, forecastCogs, forecastMissing,
        adsUnclosed, rollingSeller, rollingBuyer, windowBuyTotal, windowBuyBase, ...metrics } = day;
      if (sharedOzonAds) addRnpValues(totals, { sharedOzonAdsDays: 1 });
      addRnpValues(totals, metrics);
      if (rollingSeller > 0) Object.assign(totals, { rollingSeller, rollingBuyer });
      if (windowBuyBase > 0) Object.assign(totals, { windowBuyTotal, windowBuyBase });
      if (!factUnclosed && day.sales != null) addRnpValues(totals, { stockDays: 1, stockSales: day.units });
      if (factProfit != null || (!factMissing && !factUnclosed && day.sales != null)) {
        day.factProfit = factProfit ?? 0;
        day.factRevenue = factRevenue ?? 0;
        addRnpValues(totals, { factProfit: day.factProfit, factRevenue: day.factRevenue, factDays: 1 });
        if (factMissing || factUnclosed) addRnpValues(totals, { partialFactDays: 1 });
      }
      if (day.forecastOrders > 0 || (!(day.orders > 0) && (forecastProfit || (!forecastMissing && day.orders != null)))) {
        day.forecastProfit = forecastProfit ?? 0;
        addRnpValues(totals, { forecastProfit: day.forecastProfit, forecastRevenue, forecastCogs });
      } else {
        day.forecastProfit = null;
      }
      return day;
    });
    const stocks = indexRnpRows(D.stockHistory || []);
    for (const p of selected) {
      const stock = stockOf(p.pid);
      if (stock == null) continue;
      const store = IX.stores.get(storeOf(p.pid));
      const updated = store?.updatedAt ? dayStr(new Date(store.updatedAt)) : null;
      if (!byDate.has(updated)) continue;
      const id = JSON.stringify([updated, p.pid]);
      if (stocks.has(id)) continue;
      const partial = store.stockPartial || store.warnings?.some((warning) => /^Остатки.*WB:/.test(warning));
      const source = D.stocks[p.pid];
      stocks.set(id, [updated, p.pid, { stock, price: p.price, stockPartial: partial,
        transit: !partial ? source.toClient : null,
        fromClient: !partial ? source.fromClient : null }]);
    }
    const manualStocks = (imports.metrics || []).filter(([, , values]) =>
      values.stock != null || values.transit != null || values.fromClient != null || values.price != null);
    const productIndex = new Map(selected.map((p) => [p.pid, p]));
    const dateIndex = new Map(dates.map((date, index) => [date, index]));
    const lastSnapshot = new Map();
    for (const [date, pid, values] of combineRnpRows(manualStocks, [...stocks.values()])) {
      const index = dateIndex.get(date), p = productIndex.get(pid);
      if (index == null || !p) continue;
      const { stock, transit, fromClient, price, stockPartial } = values;
      const cost = costFor(pid, date);
      const quantity = Number.isFinite(stock) ? stock + (transit ?? 0) : null;
      const snapshot = {
        stock, inStock: stock == null ? null : Number(stock > 0), listed: stock == null ? null : 1,
        stockPartial: stockPartial ? 1 : 0, transit, fromClient,
        stockCost: quantity === 0 || Number.isFinite(cost) && quantity != null ? quantity * (cost ?? 0) : null,
        stockMissingCost: quantity > 0 && !Number.isFinite(cost) ? 1 : 0,
        stockValue: quantity === 0 || price > 0 && quantity != null ? quantity * price : null,
        stockMissingPrice: quantity > 0 && !(price > 0) ? 1 : 0
      };
      addRnpValues(columns[index], snapshot);
      if (lastSnapshot.get(pid)?.date <= date || !lastSnapshot.has(pid)) lastSnapshot.set(pid, { date, snapshot });
    }
    for (const { snapshot } of lastSnapshot.values()) addRnpValues(totals, snapshot);
    return { dates, columns, totals, positionDays };
  }

  function pulstatFields(fields, values) {
    return fields.map(([field, label]) => `<label class="field">${label}
      <input type="number" name="${field}" inputmode="decimal" min="${field === "buy" ? "0.000001" : "0"}"
        ${label.endsWith("%") ? 'max="100"' : ""} step="any" value="${values[field] ?? ""}" placeholder="—">
    </label>`).join("");
  }

  function pulstatSettings(products, current) {
    if (!products.length) return "";
    return `<details class="rnp-method pulstat-settings">
      <summary>Вводные PULSTAT · Ozon</summary>
      <p>Задай параметры магазина и товара. Себестоимость берётся из <a href="#/settings">настроек «Юнитки»</a>. Кнопка подставляет ставки и расходы из образца, чтобы их можно было сверить перед сохранением.</p>
      <form id="pulstat-form">
        <fieldset><legend>Магазин и товар</legend>
          <label class="field">Артикул <select name="pid">${products.map((p) =>
            `<option value="${esc(p.pid)}"${p === current ? " selected" : ""}>${esc(p.offerId || p.sku)} · ${esc(p.name || "")} · ${esc(storeName(p.store))}</option>`).join("")}</select></label>
        </fieldset>
        <fieldset><legend>Вводные магазина Ozon</legend><div class="pulstat-fields" id="pulstat-store-fields"></div>
          <button class="btn" type="button" id="pulstat-example">Подставить значения образца</button>
        </fieldset>
        <fieldset><legend>Параметры артикула из Unit</legend>
          <div class="pulstat-fields" id="pulstat-product-fields"></div>
        </fieldset>
        <button class="btn primary" type="submit">Сохранить вводные</button>
      </form>
    </details>`;
  }

  function bindPulstatSettings() {
    const form = app.querySelector("#pulstat-form");
    if (!form) return;
    const select = form.elements.namedItem("pid");
    const storeFields = form.querySelector("#pulstat-store-fields");
    const productFields = form.querySelector("#pulstat-product-fields");
    let currentStore;
    const showProduct = () => {
      const store = storeOf(select.value);
      if (store !== currentStore) {
        storeFields.innerHTML = pulstatFields(PULSTAT_INPUTS, state.pulstat.inputs[store] || {});
        currentStore = store;
      }
      productFields.innerHTML = pulstatFields(PULSTAT_PRODUCT, state.pulstat.products[select.value] || {});
    };
    showProduct();
    select.addEventListener("change", showProduct);
    form.querySelector("#pulstat-example").addEventListener("click", () => {
      for (const [field, , example] of PULSTAT_INPUTS) form.elements.namedItem(field).value = example;
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const pid = select.value;
      const read = (fields) => pulstatValues(Object.fromEntries(fields.map(([field]) =>
        [field, form.elements.namedItem(field).valueAsNumber])), fields);
      state.pulstat.inputs[storeOf(pid)] = read(PULSTAT_INPUTS);
      state.pulstat.products[pid] = read(PULSTAT_PRODUCT);
      save();
      render();
      const updated = app.querySelector("#pulstat-form");
      updated.closest("details").open = true;
      updated.elements.namedItem("pid").value = pid;
      updated.elements.namedItem("pid").dispatchEvent(new Event("change"));
      toast("Вводные PULSTAT сохранены");
    });
  }

  function rnpReportControls(stores) {
    return `<details class="rnp-method pulstat-settings" id="rnp-reports">
      <summary>Загрузить данные РНП из отчёта</summary>
      <p>Можно загрузить отчёт Ozon об отправлениях, лист «Техлист» с дневными показателями или параметры товаров из Unit. Для связки по названию сначала загрузи «Техлист». Отдельные отчёты FBO и FBS выбирай одновременно. Импорт применяется в этом браузере к выбранному магазину.</p>
      <form id="rnp-import" class="rnp-import">
        <label class="field">Магазин<select name="store">${stores.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} · ${mpName(s.mp)}</option>`).join("")}</select></label>
        <label class="field">Что загружаем<select name="kind"><option value="orders">Отправления Ozon</option><option value="metrics">Техлист или показатели по дням</option><option value="inputs">Параметры артикулов из Unit</option></select></label>
        <label class="field">Файлы CSV или XLSX<input name="files" type="file" accept=".csv,.tsv,.xlsx" multiple required></label>
        <div class="btn-row">
          <button class="btn primary" type="submit">Загрузить</button>
          <button class="btn" type="button" id="rnp-template">Скачать шаблон</button>
        </div>
        <p class="small" id="rnp-import-status" role="status"></p>
      </form>
    </details>`;
  }

  function bindRnpReports() {
    const form = app.querySelector("#rnp-import");
    if (!form) return;
    const field = (name) => form.elements.namedItem(name);
    const status = form.querySelector("#rnp-import-status");
    form.querySelector("#rnp-template").addEventListener("click", () => {
      const kind = field("kind").value;
      const headers = kind === "inputs" ? ["Артикул продавца", "SKU", "Себестоимость, ₽", ...PULSTAT_PRODUCT.map(([, label]) => label)] :
        kind === "metrics" ? ["Дата", "Артикул продавца", "SKU", ...Object.values(RNP_METRICS).map(([label]) => label)] :
          ["Номер отправления", "Принят в обработку", "Статус", "SKU", "Артикул", "Предельная цена", "Оплачено покупателем", "Количество", "Дата доставки"];
      download("unitka-rnp-" + kind + ".csv", csv([headers]), "text/csv;charset=utf-8");
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const sid = field("store").value, kind = field("kind").value;
      if (kind !== "metrics" && IX.stores.get(sid)?.mp !== "ozon") {
        status.textContent = "Этот формат нужен для магазина Ozon.";
        return;
      }
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      status.textContent = "Читаю файлы…";
      const products = D.products.filter((p) => storeOf(p.pid) === sid);
      const saved = rnpImports();
      const skus = new Map(products.filter((p) => p.sku).map((p) => [String(p.sku), p.pid]));
      const offers = new Map(), names = new Map();
      for (const p of products) {
        if (p.offerId) offers.set(p.offerId, offers.has(p.offerId) ? null : p.pid);
        if (p.name) names.set(p.name, names.has(p.name) ? null : p.pid);
      }
      const storedAliases = saved.aliases?.[sid] || {};
      const resolve = (sku, offer, name) => skus.get(sku) || offers.get(offer) ||
        (Object.hasOwn(storedAliases, name) ? storedAliases[name] : names.get(name));
      try {
        const incoming = [], seen = new Set();
        const aliases = { ...saved.aliases?.[sid] };
        let unmatched = 0, invalidPrices = 0;
        for (const file of field("files").files) {
          const buffer = await file.arrayBuffer();
          let rows;
          if (/\.xlsx$/i.test(file.name)) rows = await parseXlsx(buffer);
          else {
            let contents;
            try { contents = new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
            catch { contents = new TextDecoder("windows-1251").decode(buffer); }
            rows = parseCsv(contents);
          }
          const parsed = kind === "orders" ? parseOzonReport(rows, resolve, { seen }) :
            kind === "metrics" ? parseRnpMetrics(rows, resolve) : parseRnpInputs(rows, resolve);
          incoming.push(...parsed.rows);
          for (const [name, pids] of Object.entries(parsed.aliases || {})) {
            Object.defineProperty(aliases, name, { value: [...new Set([...(Object.hasOwn(aliases, name) ? aliases[name] : []), ...pids])],
              enumerable: true, configurable: true, writable: true });
          }
          unmatched += parsed.unmatched;
          invalidPrices += parsed.invalidPrices ?? 0;
        }
        if (!incoming.length) throw new Error("Нет данных для артикулов выбранного магазина");
        if (kind === "inputs") {
          for (const [pid, { cost, ...values }] of incoming) {
            state.pulstat.products[pid] = { ...state.pulstat.products[pid], ...pulstatValues(values, PULSTAT_PRODUCT) };
            const offer = IX.prod.get(pid)?.offerId;
            if (offer && Number.isFinite(cost) && state.costs[offer] == null) state.costs[offer] = cost;
          }
          save();
        } else {
          const imports = saved;
          if (kind === "orders") {
            const batch = new Map();
            for (const row of incoming) {
              const id = JSON.stringify(row.slice(0, 2));
              if (!batch.has(id)) batch.set(id, [row[0], row[1], {}]);
              addRnpValues(batch.get(id)[2], row[2]);
            }
            const existing = indexRnpRows(imports.orders || []);
            for (const [id, row] of batch) existing.set(id, row);
            imports.orders = [...existing.values()];
          } else {
            imports.metrics = combineRnpRows(imports.metrics || [], incoming);
            imports.aliases = { ...imports.aliases, [sid]: aliases };
          }
          if (!ls.set(D.demo ? "unitka.rnp.demo" : "unitka.rnp", JSON.stringify(imports))) {
            throw new Error("Не удалось сохранить отчёт в браузере");
          }
        }
        const message = `Загружено строк: ${int(incoming.length)}${unmatched ? ` · без совпадения: ${int(unmatched)}` : ""}${invalidPrices ? ` · без сопоставимых цен: ${int(invalidPrices)}` : ""}`;
        render();
        const result = app.querySelector("#rnp-import-status");
        if (result) {
          result.closest("details").open = true;
          result.textContent = message;
        }
      } catch (error) { status.textContent = error.message; }
      finally { submit.disabled = false; }
    });
  }

  function renderRnp(parts, q) {
    const scope = q.get("scope") ?? state.view.stores;
    const stores = D.stores.filter((s) => scope === "all" || scope === s.id || scope === "mp-" + s.mp);
    const visibleStores = new Set(stores.map((store) => store.id));
    const products = D.products.filter((p) => visibleStores.has(storeOf(p.pid)));
    const inStock = products.filter((p) => stockOf(p.pid) > 0)
      .sort((a, b) => String(a.offerId || a.sku).localeCompare(String(b.offerId || b.sku), "ru", { numeric: true }));
    const showAll = q.get("items") === "all";
    const productList = showAll ? [...inStock, ...products.filter((p) => !(stockOf(p.pid) > 0))] : inStock;
    const product = productList.find((p) => p.pid === q.get("product"));
    const presets = [14, 30, 60];
    const preset = presets.includes(Number(q.get("period"))) ? Number(q.get("period")) : 14;
    const requestedEnd = reportDay(q.get("to"));
    const maxDate = calendarToday();
    const dateTo = requestedEnd && requestedEnd <= maxDate ? requestedEnd : maxDate;
    const requestedStart = reportDay(q.get("from"));
    const custom = requestedStart && requestedStart <= dateTo;
    const dateFrom = custom ? requestedStart : addDays(dateTo, 1 - preset);
    const dayCount = (Date.parse(dateTo) - Date.parse(dateFrom)) / 86400000 + 1;
    const wideDates = Array.from({ length: dayCount }, (_, i) => addDays(dateFrom, i));
    const archive = q.get("source") === "archive";
    const { dates, columns, totals, positionDays } = rnpColumns(product ? [product] : products, product,
      product ? [storeOf(product.pid)] : [...visibleStores], wideDates, archive);
    const ozonProducts = !product || product.mp === "ozon" ? products.filter((p) => p.mp === "ozon") : [];
    const ratio = rnpRatio;
    const factProfit = (c) => c.factProfit;
    const forecastProfit = (c) => c.orders > 0 && !(c.forecastOrders > 0) ? null : c.forecastProfit;
    const factMargin = (c) => ratio(factProfit(c), c.factRevenue);
    const forecastMargin = (c) => archive && product?.mp === "ozon" && c !== totals ? c.pulstatMargin : ratio(forecastProfit(c), c.forecastRevenue);
    const forecastRoi = (c) => ratio(forecastProfit(c), c.forecastCogs);
    const buyRate = (c) => c.unknownBuy ? null : ratio(c.expectedUnits, c.orders);
    const stockDays = (c) => ratio(c.stock, totals.stockDays > 0 ? totals.stockSales / totals.stockDays : null);
    const linkedBuy = (c) => c.linkedSales >= 0 && c.linkedSales <= c.linkedOrders ? ratio(c.linkedSales, c.linkedOrders) : null;
    const orderDrr = (c) => ratio(c.orderSpend, c.matchedOrders);
    const salesDrr = (c) => ratio(c.salesSpend, c.matchedSales);
    const money2 = (value) => value == null ? "—" : value.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
    const pct2 = (value) => value == null ? "—" : value.toLocaleString("ru-RU", { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\s/g, "");
    const quotient = (name) => (c) => ratio(c[name + "Value"], c[name + "Base"]);
    const dailyBuy = (c) => ratio(c.buyObservedTotal, c.buyObservedOrders) ?? linkedBuy(c);
    const position = (c) => ratio(c.positionTotal, c.positionWeight);
    const positionHistory = product ? columns.map((column, i) => [dates[i], position(column)]).reverse() : [];
    const latestPosition = positionHistory.find(([, value]) => value != null);
    const positionLabel = product?.mp === "ozon" ? "Средняя позиция в поиске и каталоге" : "Средняя позиция в поиске";
    const missingPulstat = [
      ["pulstatMissingPrice", "цены заказа"], ["pulstatMissingAds", "данных о рекламе"],
      ["pulstatMissingCost", "себестоимости"], ["pulstatMissingInputs", "вводных магазина"], ["pulstatMissingProduct", "параметров артикула"]
    ].filter(([field]) => totals[field] > 0).map(([field, label]) => `${label} (${int(totals[field])} шт.)`);
    const rows = [
      ["Продажи и остатки", [
        ["Заказы, ₽", (c) => c.unpriced ? null : c.orderSum], ["Продажи, ₽", (c) => c.sales],
        ["Заказы, шт.", (c) => c.orders],
        ["Продажи, шт.", (c) => c.units], ["Отмены, шт.", (c) => c.cancelledOrders], ["Возвраты, шт.", (c) => c.saleReturns],
        ["Средняя цена заказа, ₽", (c) => c.unpriced ? null : ratio(c.orderSum, c.orders)],
        ["Цена продавца по парам, ₽", (c) => ratio(c.sellerAmount, c.pairedQty), money2],
        ["Цена для покупателя, ₽", (c) => ratio(c.buyerAmount, c.pairedQty), money2],
        ["Соинвест, %", (c) => ratio(c.sellerAmount - c.buyerAmount, c.sellerAmount), pct2],
        ["Соинвест за 7 дней · Ozon, %", (c) => ratio(c.rollingSeller - c.rollingBuyer, c.rollingSeller), pct2],
        ["Заказано с обеими ценами, шт.", (c) => c.pairedQty],
        ["В пути к покупателям, шт.", (c) => c.transit], ["В пути от покупателей, шт.", (c) => c.fromClient],
        ["Доступно к продаже, шт.", (c) => c.stock],
        ["Артикулы в наличии / с данными", (c) => c.listed ? `${int(c.inStock)} / ${int(c.listed)}` : null],
        ["Среднее время доставки, дни", (c) => ratio(c.deliveryDays, c.deliveryUnits), money2],
        ["Оборачиваемость по темпу продаж, дни", stockDays, money2]
      ]],
      ["Воронка", [
        ...(product ? [[positionLabel, position, money2]] : []),
        ["Показы, шт.", (c) => c.views], ["Частота показов", quotient("frequency"), money2],
        ["Уникальные посетители", (c) => c.visitors], ["Открытия карточки", (c) => c.opens],
        ["Уникальные посетители карточки", (c) => c.uniqueOpens],
        ["Добавления в корзину", (c) => c.carts], ["CTR общий, %", quotient("organicCtr"), pct],
        ["CR в корзину, %", quotient("cartCr"), pct], ["CR в заказ, %", quotient("orderCr"), pct],
        ["CR показы → заказы, %", quotient("viewOrderCr"), pct],
        ["Доля показов вне поиска и каталога, %", (c) => ratio(c.nonSearchViews, c.nonSearchBase), pct],
        ["Выкуп за день, %", dailyBuy, pct], ["Выкуп за месяц, %", (c) => ratio(c.windowBuyTotal, c.windowBuyBase) ?? buyRate(c), pct]
      ]],
      ["Реклама", [
        ["Показы · WB", (c) => c.impressions], ["Клики · WB", (c) => c.clicks],
        ["CTR · WB, %", (c) => ratio(c.clicks, c.impressions), pct],
        ["CPC · WB, ₽", (c) => ratio(c.wbSpend, c.clicks), money2],
        ["Расход · WB, ₽", (c) => c.wbSpend],
        ["Расход · Ozon, ₽", (c) => c.ozonSpend],
        ["Оплата за клик · Ozon · показы", (c) => c.ozonClickAdViews],
        ["Оплата за клик · Ozon · клики", (c) => c.ozonClickAdClicks],
        ["Оплата за клик · Ozon · расход, ₽", (c) => c.ozonClickAdSpend, money2],
        ["Поиск и рекомендации · Ozon · показы", (c) => c.combinedAdViews],
        ["Поиск и рекомендации · Ozon · клики", (c) => c.combinedAdClicks],
        ["Поиск и рекомендации · Ozon · расход, ₽", (c) => c.combinedAdSpend, money2],
        [`${archive ? "Полки и рекомендации" : "Карточки товаров · Ozon"} · показы`, (c) => c.placementViews],
        [`${archive ? "Полки и рекомендации" : "Карточки товаров · Ozon"} · клики`, (c) => c.placementClicks],
        [`${archive ? "Полки и рекомендации" : "Карточки товаров · Ozon"} · CTR, %`, quotient("placementCtr"), pct],
        [`${archive ? "Полки и рекомендации" : "Карточки товаров · Ozon"} · CPC, ₽`, quotient("placementCpc"), money2],
        [`${archive ? "Полки и рекомендации" : "Карточки товаров · Ozon"} · расход, ₽`, (c) => c.placementSpend],
        ["Поиск · показы", (c) => c.searchAdViews], ["Поиск · клики", (c) => c.searchAdClicks],
        ["Поиск · CTR, %", quotient("searchCtr"), pct], ["Поиск · CPC, ₽", quotient("searchCpc"), money2],
        ["Поиск · расход, ₽", (c) => c.searchAdSpend], ["Оплата за заказ · Ozon · расход, ₽", (c) => c.orderAdSpend],
        ["Реклама итого, ₽", (c) => c.adsUnclosed && !c.spend ? null : c.spend, int, "emphasis"],
        ["ДРР от заказов, %", orderDrr, pct, "drr"],
        ["ДРР от продаж, %", salesDrr, pct, "drr"]
      ]],
      ["Прибыль по начислениям", [
        ["Чистая прибыль, ₽", factProfit, int, "profit"],
        ["Маржа, %", factMargin, pct, "margin"]
      ]],
      ["Прогноз по заказам", [
        ["Ожидаемая выручка, ₽", (c) => c.forecastRevenue],
        ["Ожидаемая прибыль, ₽", forecastProfit, money2, "profit"],
        ["Ожидаемая маржа, %", forecastMargin, pct2, "margin"],
        ["Ожидаемый ROI, %", forecastRoi, pct2, "profit"]
      ]],
      ["Стоимость запасов", [
        ["По себестоимости, ₽", (c) => c.stockMissingCost ? null : c.stockCost],
        ["По цене продавца, ₽", (c) => c.stockMissingPrice ? null : c.stockValue]
      ]]
    ];
    const daysWithValue = (value) => columns.filter((column) => value(column) != null).length;
    const positionCoverage = daysWithValue(position);
    const marketplaces = new Set([...positionDays.keys()].map((id) => IX.stores.get(id)?.mp));
    const applicable = rows.map(([section, items]) => [section, items.filter(([label]) =>
      (!label.includes(" · WB") || marketplaces.has("wb")) &&
      (!label.includes(" · Ozon") || marketplaces.has("ozon")))]);
    const empty = new Set(applicable.flatMap(([, items]) => items
      .filter(([, value]) => value(totals) == null && !daysWithValue(value)).map(([label]) => label)));
    const missingRows = applicable.map(([section, items]) => [section, items
      .map(([label, value]) => [label, daysWithValue(value)])
      .filter(([, filled]) => filled < dates.length)]).filter(([, items]) => items.length);
    const missingCount = missingRows.reduce((count, [, items]) => count + items.length, 0);
    const gapSources = {
      "Продажи и остатки": "Отчёты о заказах и начислениях, пары цен для соинвеста, снимки остатков и отчёты о доставке.",
      "Воронка": "Отчёты о поиске и воронке по артикулам и датам. Для конверсий нужны обе исходные цифры.",
      "Реклама": "Статистика кампаний и расходы по размещениям. Для ДРР нужны расходы и сумма заказов или продаж за те же дни.",
      "Прибыль по начислениям": "Начисления, реклама, себестоимость и ставка налога.",
      "Прогноз по заказам": "Цены и реклама за выбранные даты, история выкупов и начислений, себестоимость и налог из настроек.",
      "Стоимость запасов": "Снимок остатков, себестоимость или цена продавца."
    };
    const pending = dates.filter((date, i) => columns[i].factUnclosed);
    function gapReason(section, label, c) {
      if (label.includes("Соинвест за 7")) return "Нужны обе цены одного заказа Ozon в пределах семи дней.";
      if (label.includes("Карточки товаров") || label.includes("Оплата за заказ"))
        return "Нет отдельного значения по этому размещению. Общий расход учитывается по начислениям.";
      if (label.includes("Уникальные посетители карточки")) return "Нет отдельного числа уникальных посетителей карточки. Открытия могут включать повторные посещения.";
      if (label.includes("позиция")) return "Проверьте доступность отчёта о позициях в разделе пропусков.";
      if (section === "Воронка" && /посетител|Частота|CTR общий|CR показы/.test(label) && !c.visitors)
        return "Нет данных об уникальных посетителях или их число равно нулю.";
      if (c.factUnclosed && (section === "Прибыль по начислениям" || /^(Продажи|Возвраты|ДРР от продаж|Расход · Ozon)/.test(label)))
        return "Начисления доступны не по всем выбранным магазинам за этот день.";
      if (section === "Прогноз по заказам" && c.forecastMissing) return "Не хватает сведений о заказах или расходах на рекламу.";
      return "Для расчёта нужны данные раздела «" + section + "». " + gapSources[section] +
        (label.includes("%") ? " При нулевой базе процент не рассчитывается." : "");
    }
    function rowHtml([label, value = () => null, format = int, kind = ""], section) {
      function cell(column, total = false, i) {
        const v = value(column);
        if (v == null) {
          const note = (total ? "За период" : dmy(dates[i])) + " · " + label + ". " + gapReason(section, label, column);
          return `<td class="${total ? "rnp-total" : ""}"><button type="button" class="rnp-dash" title="${esc(note)}" aria-label="${esc(note)}">—</button></td>`;
        }
        let tone = "";
        if (v != null) {
          if (kind === "drr") tone = v > state.thresholds.drr / 100 ? " rnp-high" : " rnp-good";
          if (kind === "profit" || kind === "margin") {
            tone = v < 0 ? " rnp-high" : kind === "margin" && v < state.thresholds.margin / 100 ? " rnp-low" : " rnp-good";
          }
        }
        return `<td class="${total ? "rnp-total" : ""}${tone}">${typeof v === "string" ? v : format(v)}</td>`;
      }
      return `<tr ${empty.has(label) ? 'data-empty hidden' : ""} class="rnp-${kind}"><th scope="row">${label}</th>${cell(totals, true)}${columns.map((c, i) => cell(c, false, i)).join("")}</tr>`;
    }
    const weekday = new Intl.DateTimeFormat("ru-RU", { weekday: "short", timeZone: "UTC" });
    app.innerHTML = `
      ${demoNote()}
      ${sectionHeading("analytics", "rnp")}
      <div class="head-row"><h2>РНП</h2></div>
      ${orderStatus(product ? stores.filter(s=>s.id===storeOf(product.pid)) : stores)}
      <form class="rnp-filters" id="rnp-filter-form">
        ${quickDays(dateFrom, dateTo)}
        <label class="field">Площадка или магазин<select id="rnp-scope">
          ${[["all", "Все магазины"], ...[["mp-wb", "Все магазины WB"], ["mp-ozon", "Все магазины Ozon"]].filter(([id]) => D.stores.some((s) => id === "mp-" + s.mp)),
            ...D.stores.map((s) => [s.id, s.name + " · " + mpName(s.mp)])].map(([id, label]) =>
            `<option value="${esc(id)}"${id === scope ? " selected" : ""}>${esc(label)}</option>`).join("")}
        </select></label>
        <label class="field">Начало периода<input id="rnp-start" name="from" type="date" value="${dateFrom}" max="${maxDate}" required></label>
        <label class="field">Конец периода<input id="rnp-end" name="to" type="date" value="${dateTo}" max="${maxDate}" required></label>
        <label class="field">Быстрый период<select id="rnp-period">
          <option value="custom"${custom ? " selected" : ""}>Свой период</option>
          ${presets.map((n) => `<option value="${n}"${!custom && n === preset ? " selected" : ""}>${n} дней</option>`).join("")}
        </select></label>
        <button type="submit" class="btn primary" aria-label="Применить период">Применить</button>
        <p class="rnp-range-error small" id="rnp-range-error" role="alert" hidden></p>
        <label class="field rnp-article">Артикул<select id="rnp-product">
            <option value="">Все артикулы</option>
            ${productList.map((p) => `<option value="${esc(p.pid)}"${p === product ? " selected" : ""}>${esc(p.offerId || p.sku || p.pid)} · ${esc(p.name || "")} · ${esc(storeName(storeOf(p.pid)))}</option>`).join("")}
        </select></label>
        <label class="rnp-check"><input type="checkbox" id="rnp-items"${showAll ? " checked" : ""}> Показать товары без остатка</label>
      </form>
      ${product ? `<div class="rnp-product-header">${thumb(product)}<div><strong>${esc(product.name || product.offerId || product.sku)}</strong><div class="small">${esc(product.offerId || product.sku)}${product.offerId && product.sku ? ` · Артикул площадки: ${esc(product.sku)}` : ""} · ${esc(storeName(storeOf(product.pid)))}</div></div></div>` : ""}
      <p class="updated">${dmy(dates[0])} — ${dmy(dateTo)} · Даты отчётов по Москве · ${archive ? "Режим архива" : "Данные из API площадок"}</p>
      <div class="rnp-summary">
        <div class="rnp-position-card"><span>${product ? positionLabel + (latestPosition ? " · " + dmy(latestPosition[0]) : "") : "Позиция в выдаче"}</span><strong>${latestPosition ? money2(latestPosition[1]) : product ? "Нет данных" : "Выбери артикул"}</strong></div>
        <div><span>Чистая прибыль · ${totals.factDays ?? 0} из ${dates.length} дн.</span><strong class="${factProfit(totals) == null ? "" : signCls(factProfit(totals))}">${rub(factProfit(totals))}</strong></div>
        <div><span>Ожидаемая прибыль · ${int(totals.forecastOrders ?? 0)} из ${int(totals.orders ?? 0)} заказанных шт.</span><strong class="${forecastProfit(totals) == null ? "" : signCls(forecastProfit(totals))}">${rub(forecastProfit(totals))}</strong></div>
        <div><span>Соинвест · ${int(totals.pairedQty ?? 0)} из ${int(totals.orders ?? 0)} заказанных шт.</span><strong>${pct2(ratio(totals.sellerAmount - totals.buyerAmount, totals.sellerAmount))}</strong></div>
        <div><span>ДРР от продаж</span><strong>${pct(salesDrr(totals))}</strong></div>
      </div>
      ${product ? `<details class="rnp-method">
        <summary>Позиция по дням · ${positionCoverage} из ${dates.length} дн.</summary>
        <p>${product.mp === "ozon" ? "Ozon передаёт среднюю позицию в поиске и каталоге." : "WB передаёт среднюю позицию в поиске из отчёта «Поисковые запросы: ваши товары»."} Чтобы проверить место в конкретной выдаче, нужны поисковый запрос, регион и время наблюдения.</p>
        <ul>${positionHistory.map(([date, value]) => `<li><time datetime="${date}">${dmy(date)}</time> · ${value == null ? "Нет данных о позиции" : money2(value)}</li>`).join("")}</ul>
      </details>` : ""}
      <details class="rnp-method pulstat-settings rnp-gaps">
        <summary>${missingCount ? `Частично заполнено · ${int(missingCount - empty.size)}. Без данных · ${int(empty.size)}` : "Показатели за период заполнены"}</summary>
        <h2>Дни с данными о позиции</h2>
        <ul>${[...positionDays].map(([id, filled]) => `<li>${esc(storeName(id))} · ${mpName(IX.stores.get(id)?.mp)} — ${filled} из ${dates.length} дн.</li>`).join("")}</ul>
        ${marketplaces.has("wb") ? '<p><b>WB.</b> Позиция приходит из API отчёта «Поисковые запросы: ваши товары». Робот проверяет последние 7 завершённых дней и сохраняет историю.</p>' : ""}
        ${marketplaces.has("ozon") ? '<p><b>Ozon.</b> Средняя позиция в поиске и каталоге приходит из расширенной аналитики. Детализация рекламы приходит из Performance API и накапливается ежедневно. Общий расход и ДРР считаются по начислениям.</p>' : ""}
        ${stores.flatMap((store) => (store.warnings || [])
          .filter((warning) => /воронка|аналитика|позиции|реклам|отправлен|остатки|доставк|товары в пути|не обновились/i.test(warning))
          .map((warning) => `<p class="small"><b>${esc(store.name)}.</b> ${esc(warning)}</p>`)).join("")}
        ${missingCount ? '<p>«0 из» означает, что за выбранный период значений нет. При частичном заполнении показано, сколько дней имеют значение. Ноль в таблице считается заполненным. В дни без показов или заказов некоторые проценты могут не рассчитываться.</p>' : ""}
        ${missingRows.map(([section, items]) => `<h3>${section}</h3><p>${gapSources[section]}</p><ul>${items.map(([label, filled]) =>
          `<li>${label} — ${filled} из ${dates.length} дн.</li>`).join("")}</ul>`).join("")}
      </details>
      ${!Number.isFinite(state.tax.rate) ? '<p class="banner small">Для прибыли по начислениям укажи ставку налога в <a href="#/settings">настройках</a>.</p>' : ""}
      ${totals.sharedOzonAdsDays ? `<p class="banner small">За ${int(totals.sharedOzonAdsDays)} из ${dates.length} дн. в начислениях Ozon есть расходы на рекламу без привязки к артикулу. Эти дни пропущены в товарных итогах по рекламе, ДРР и прибыли. Полный расход смотри в РНП магазина.</p>` : ""}
      ${totals.partialFactDays ? `<p class="muted small">По прибыли есть неполные данные за ${int(totals.partialFactDays)} дн. В итог вошли только рассчитанные строки.</p>` : ""}
      ${totals.stockPartial ? '<p class="muted small">Часть снимков остатков загружена с неполным покрытием складов.</p>' : ""}
      <details class="rnp-method"${archive ? " open" : ""}>
        <summary>Архивные отчёты</summary>
        <p>В архиве можно дополнить пропуски из сохранённых файлов и использовать расчёт PULSTAT. Данные API за те же даты имеют приоритет.</p>
        <button type="button" class="btn" id="rnp-source">${archive ? "Вернуться к данным API" : "Открыть архив"}</button>
        ${archive ? rnpReportControls(stores.length ? stores : D.stores) + pulstatSettings(ozonProducts, product) : ""}
      </details>
      ${missingPulstat.length ? `<p class="muted small">Для прогноза Ozon не хватает ${missingPulstat.join(", ")}. У одного заказа может быть несколько пропусков.</p>` : ""}
      <div class="rnp-help small">
        ${totals.fromPerformance ? '<p>Для «Оплаты за заказ» часть сумм взята из Performance по дате заказа. В общий расход повторно не добавляется.</p>' : ""}
        ${pending.length ? `<p><b>Неполные начисления</b> · ${pending.length > 7 ? pending.length + " дн." : pending.map(dm).join(", ")}. Прибыль за эти дни может измениться.</p>` : ""}
        ${empty.size ? `<button type="button" class="btn" aria-expanded="false" id="rnp-empty">Показать все · скрыто ${empty.size}</button>` : ""}
        <span>Нажмите на прочерк, чтобы узнать причину.</span>
        <div role="status" id="rnp-note"></div>
      </div>
      <div class="rnp-scroll" tabindex="0" role="region" aria-label="Показатели по дням">
        <table class="rnp-table" aria-label="РНП с ${dmy(dateFrom)} по ${dmy(dateTo)}">
          <thead><tr><th scope="col">Показатель</th><th scope="col" class="rnp-total">За период</th>${dates.map((date) =>
            `<th scope="col"><time datetime="${date}">${dm(date)}.${date.slice(2, 4)}</time><span>${weekday.format(new Date(date))}${pending.includes(date) ? ' <abbr title="Неполные начисления">＊</abbr>' : ""}</span></th>`).join("")}</tr></thead>
          ${applicable.filter(([, items]) => items.length).map(([label, items]) => `<tbody ${items.every(([name]) => empty.has(name)) ? "data-empty hidden" : ""}><tr class="rnp-section"><th scope="rowgroup">${label}</th><td class="rnp-total"></td><td colspan="${dates.length}"></td></tr>${items.map(item => rowHtml(item, label)).join("")}</tbody>`).join("")}
        </table>
      </div>
      <details class="rnp-method">
        <summary>Как считаются показатели</summary>
        <p>Цена покупателя и соинвест считаются по сопоставимым парам цен, взвешенным по количеству. Для WB цена покупателя указана без скидки WB Кошелька. У соинвеста Ozon за 7 дней итог показывает последний рассчитанный день. ДРР делит расходы на заказы или продажи по совпадающим дням и магазинам. Заказы показаны без отмен, продажи — за вычетом возвратов.</p>
        <p>Фактическая прибыль берётся из начислений и настроек. Прогноз по API использует 28 дней начислений и оценку выкупа по связанным заказам. Последние 14 дней исключены из оценки выкупа, чтобы дать заказам время на доставку и возврат. Себестоимость, свои расходы и налог берутся из настроек. Маржа делится на ожидаемую выручку, ROI — на ожидаемую себестоимость.</p>
        ${archive ? '<p>В режиме архива для Ozon прогноз использует вводные PULSTAT по магазину и артикулу.</p>' : ""}
        <p>Показатели воронки и рекламы берутся из отчётов. Уникальные посетители в сводке — сумма по товарам и дням, один человек может входить несколько раз. Переходы в карточку WB выводятся отдельно от уникальных посетителей. Время доставки WB берётся из воронки продаж, время Ozon — из доставленных отправлений с обеими датами.</p>
        <p>В каждой дате показан снимок остатков, итог берётся по последнему снимку каждого товара за период. В пути к покупателю и от него на Ozon показаны данные складов FBO. Оценка стоимости включает товар в пути к покупателю, когда по нему есть данные. Прочерк означает, что данных для расчёта нет.${product ? " Расходы без артикула входят в сводку магазина." : ""}</p>
      </details>`;
    const note = app.querySelector("#rnp-note");
    app.querySelector("#rnp-empty")?.addEventListener("click", ({ currentTarget: button }) => {
      const expand = button.getAttribute("aria-expanded") !== "true";
      app.querySelectorAll(".rnp-table [data-empty]").forEach(el => el.hidden = !expand);
      button.setAttribute("aria-expanded", String(expand));
      button.textContent = expand ? "Скрыть пустые строки" : "Показать все · скрыто " + empty.size;
      note.textContent = "";
    });
    app.querySelector(".rnp-table").addEventListener("click", e => {
      const button = e.target.closest(".rnp-dash");
      if (button) note.textContent = button.title;
    });
    const navigate = () => { location.hash = "#/rnp" + (q.size ? "?" + q : ""); };
    const periodForm = app.querySelector("#rnp-filter-form");
    const start = periodForm.querySelector("#rnp-start");
    const end = periodForm.querySelector("#rnp-end");
    const quick = periodForm.querySelector("#rnp-period");
    const rangeError = periodForm.querySelector("#rnp-range-error");
    for (const field of [start, end]) {
      field.addEventListener("input", () => {
        periodForm.dataset.edited="1";
        quick.value = "custom";
        rangeError.hidden = true;
      });
    }
    quick.addEventListener("change", () => {
      const length = Number(quick.value);
      if (!presets.includes(length) || !end.reportValidity()) return;
      start.value = addDays(end.value, 1 - length);
      periodForm.requestSubmit();
    });
    periodForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (start.value > end.value) {
        rangeError.textContent = "Начало периода должно быть раньше конца или совпадать с ним.";
        rangeError.hidden = false;
        start.focus();
        return;
      }
      delete periodForm.dataset.edited;
      if (quick.value === "custom") {
        q.set("from", start.value);
        q.delete("period");
      } else {
        q.delete("from");
        q.set("period", quick.value);
      }
      q.set("to", end.value);
      navigate();
    });
    for (const [control, param] of [["scope", "scope"], ["product", "product"], ["items", "items"]]) {
      app.querySelector("#rnp-" + control).addEventListener("change", (event) => {
        const value = control === "items" ? (event.target.checked ? "all" : "") : event.target.value;
        if (value) q.set(param, value);
        else q.delete(param);
        if (control === "scope") q.delete("product");
        navigate();
      });
    }
    bindPulstatSettings();
    bindRnpReports();
    app.querySelector("#rnp-source").addEventListener("click", () => {
      if (archive) q.delete("source");
      else q.set("source", "archive");
      navigate();
    });
  }

  // ================= Настройки =================
  function renderSettings(parts, q) {
    const filter = q.get("filter") || "";
    const search = (q.get("s") || "").toLowerCase();
    const ord = aggOrders(addDays(IX.today, -27), IX.today).byP;
    const arts = new Map();
    for (const p of D.products) {
      if (!p.offerId) continue;
      const a = arts.get(p.offerId) || { offerId: p.offerId, name: p.name, stores: new Set(), orders: 0 };
      a.stores.add(p.store); const o = ord.get(p.pid); if (o) a.orders += o.qty - o.cq;
      arts.set(p.offerId, a);
    }
    for (const k of Object.keys(state.costs)) if (!arts.has(k)) arts.set(k, { offerId: k, name: "", stores: new Set(), orders: 0 });
    let list = [...arts.values()];
    const missing = new Set(D.products.filter((p) => {
      const orders = ord.get(p.pid);
      return orders && orders.qty > orders.cq && costFor(p.pid) == null;
    }).map((p) => p.offerId));
    const noCostCount = list.filter((a) => missing.has(a.offerId)).length;
    if (filter === "nocost") list = list.filter((a) => missing.has(a.offerId));
    if (search) list = list.filter((a) => (a.offerId + " " + a.name).toLowerCase().includes(search));
    list.sort((a, b) => b.orders - a.orders || a.offerId.localeCompare(b.offerId, "ru"));
    const shown = list.slice(0, listLimit);
    const t = state.tax;
    app.innerHTML = `
      ${demoNote()}
      <h1 class="page-h">Настройки</h1>
      <div class="set-grid">
        <section class="panel wide">
          <h2>Себестоимость за 1 шт</h2>
          ${D.demo ? "" : costSync.panel(q.get("connect")==="1")}
          ${D.demo?"":`<p class="small">${state.shareRules?"Общие настройки":"Настройки этого устройства"} · НДС ${state.vat}% · налог ${state.tax.rate??"—"}% · свои расходы ${rub2(state.internal)}/шт.</p>
          <details class="panel"><summary>Перенести себестоимость и логистику из LiteStat</summary>
          <p>Один день, все магазины и схемы. Изменённые цены действуют с даты отчёта до следующей записи. Прогноз доставки применяется только в заказах за этот день по всем схемам до поступления факта. При изменении количества используем среднюю стоимость доставки единицы из дневного отчёта. При первом переносе налог, НДС, свои расходы, база и реклама Ozon этого устройства станут общими.</p>
          <input type="file" id="daily-lite" aria-label="Дневной отчёт LiteStat" accept=".xlsx,.csv"><p id="daily-preview" role="status"></p>
          <button type="button" id="daily-apply" class="btn primary" disabled>Применить на всех устройствах</button></details>`}
          ${!D.demo?'<p class="muted small">Себестоимость и история цен общие для всех подключённых устройств. Датированные цены действуют с указанного дня. При отключении сети изменения сохраняются здесь до подключения.</p>':""}
          <p class="muted small">По артикулу продавца — одна цифра для всех магазинов. Сохраняется сразу.
            Быстрее всего: скачайте таблицу, заполните колонку «себестоимость» в Excel и загрузите обратно (CSV или XLSX).</p>
          <div class="btn-row">
            <button class="btn" data-act="cost-template">Скачать таблицу</button>
            <button class="btn primary" data-act="cost-upload">Загрузить таблицу</button>
          </div>
          <nav class="tabs">
            <a href="#/settings" class="${!filter ? "on" : ""}">Все <span class="cnt">${arts.size}</span></a>
            <a href="#/settings?filter=nocost" class="${filter === "nocost" ? "on" : ""}">Не указана, есть заказы <span class="cnt">${noCostCount}</span></a>
          </nav>
          <div class="search"><input type="search" id="cost-search" placeholder="Артикул или название" value="${esc(q.get("s") || "")}" aria-label="Поиск артикула"></div>
          <ul class="cost-list">${shown.map((a) => {
            const v = state.costs[a.offerId];
            const effective = D.products.filter(p=>p.offerId===a.offerId).map(p=>[storeName(p.store||storeOf(p.pid)),costFor(p.pid)]).filter(([,price])=>price!=null);
            return `<li data-art="${esc(a.offerId)}"><div><div class="nm">${esc(a.name || a.offerId)}</div><div class="sku">${esc(a.offerId)}${a.stores.size ? " · " + [...a.stores].map(storeName).map(esc).join(", ") : ""}${a.orders ? ` · ${int(a.orders)} заказов за 28 дн.` : ""}</div>${effective.length?`<div class="small">На ${dm(IX.today)} · ${effective.map(([shop,price])=>esc(shop)+" "+rub2(price)).join(" · ")}</div>`:""}</div>
              <input type="number" inputmode="decimal" min="0" step="any" aria-label="Себестоимость ${esc(a.offerId)}" data-cost value="${v == null ? "" : v}" placeholder="${effective.length?"—":"нет"}">
              <button class="icon-btn" data-act="cost-del" aria-label="Удалить себестоимость ${esc(a.offerId)}" ${v == null ? "disabled" : ""}>×</button></li>`;
          }).join("") || `<li class="muted">Ничего не нашлось</li>`}</ul>
          ${list.length > shown.length ? `<div class="more"><button class="btn" data-act="more">Показать ещё (${list.length - shown.length})</button></div>` : ""}
        </section>
        <section class="panel">
          <h2>История себестоимости по магазинам</h2>
          <p class="muted small">Загрузите выгрузку LiteStat для одного магазина и укажите дату «Действует с». В отчётах берётся последняя цена на дату начисления. До первой записи используется цена из общих настроек, если она задана.</p>
          <form id="cost-history-form" class="finance-form">
            <label class="field">Магазин<select name="store" required>
              <option value="">Выберите магазин</option>
              ${D.stores.map((s) => `<option value="${esc(s.id)}"${s.id === state.view.stores ? " selected" : ""}>${esc(s.name)} · ${mpName(s.mp)}</option>`).join("")}
            </select></label>
            <label class="field">Действует с<input name="effective" type="date" required></label>
            <label class="field">Файл выгрузки<input name="file" type="file" accept=".xlsx,.csv,.tsv" required></label>
            <button class="btn primary" type="submit">Загрузить в историю</button>
          </form>
          <p class="small" id="cost-history-status" role="status"></p>
          <p class="muted small">Товаров с историей: ${int(D.products.filter((p) => state.costHistory[p.pid]).length)}.</p>
        </section>
        <section class="panel">
          <h2>Налог</h2>
          <p class="muted small">Ставку и базу называете вы. Пока налог не указан, прибыль считается без него.</p>
          <div class="form-row">
            <div class="field"><label for="tax-rate">Ставка, %</label><input id="tax-rate" type="number" inputmode="decimal" min="0" max="100" step="0.1" value="${t.rate == null ? "" : esc(t.rate)}" placeholder="например, 6"></div>
            <div class="field"><label for="tax-base">База</label><select id="tax-base">
              <option value="revenue" ${t.base === "revenue" ? "selected" : ""}>От выручки</option>
              <option value="profit" ${t.base === "profit" ? "selected" : ""}>Доходы минус расходы</option></select></div>
          </div>
          <div class="form-row">
            <div class="field"><label for="vat-rate">НДС</label><select id="vat-rate">
              ${[[0, "Без НДС"], [5, "5 %"], [7, "7 %"], [10, "10 %"], [22, "22 %"]].map(([v, l]) => `<option value="${v}" ${cleanVat(state.vat) === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
          </div>
          ${D.stores.some((st) => st.mp === "ozon") ? `<details class="orders-tax-source">
            <summary>База для прогноза налога по заказам Ozon</summary>
            <p class="muted small">Юнитка получает отчёты о реализации Ozon автоматически. Для ручного уточнения можно выбрать один магазин и закрытый месяц. Коэффициенты из файла имеют приоритет для заказов следующего месяца. Без ручного уточнения для выкупов используем оплату и софинансирование из начислений, при их отсутствии — коэффициент месяца заказа или предыдущего месяца, для остальных заказов и при нехватке истории — 0,8.</p>
            <form id="order-tax-import" class="finance-form">
              <label class="field">Магазин<select name="store" required>${D.stores.filter((st) => st.mp === "ozon").map((st) =>
                `<option value="${esc(st.id)}">${esc(st.name)}</option>`).join("")}</select></label>
              <label class="field">Закрытый месяц<input name="month" type="month" max="${addDays(calendarToday().slice(0, 7) + "-01", -1).slice(0, 7)}" required></label>
              <label class="field">Файл<input name="file" type="file" accept=".csv,text/csv" required></label>
              <button type="submit" class="btn primary">Загрузить</button>
              <button type="button" class="btn" data-act="order-tax-template">Скачать шаблон CSV</button>
            </form>
            <p class="small" role="status" id="order-tax-status"></p>
          </details>` : ""}
          <p class="muted small">НДС считается внутри цены: при 5% это 5/105 выручки (≈4,76%). Налог УСН с ним считается от выручки без НДС.</p>
        </section>
        <section class="panel">
          <h2>Свои расходы</h2>
          <p class="muted small">Ваши расходы сверх себестоимости: упаковка, фулфилмент, доставка до склада. Внутренние расходы маркетплейсов загружаются из отчётов автоматически.</p>
          <div class="form-row">
            <div class="field"><label for="internal-cost">₽ на 1 шт</label><input id="internal-cost" type="number" inputmode="decimal" min="0" step="any" value="${cleanMoney(state.internal) || ""}" placeholder="например, 4.3"></div>
          </div>
        </section>
        <section class="panel">
          <h2>Пороги подсветки</h2>
          <p class="muted small">Ниже какой рентабельности отмечать 🟡 и выше какого ДРР — 🟠.</p>
          <div class="form-row">
            <div class="field"><label for="th-margin">Рентабельность, %</label><input id="th-margin" type="number" inputmode="decimal" min="0" max="100" value="${state.thresholds.margin}"></div>
            <div class="field"><label for="th-drr">ДРР, %</label><input id="th-drr" type="number" inputmode="decimal" min="0" max="100" value="${state.thresholds.drr}"></div>
          </div>
        </section>
        <section class="panel">
          <h2>Копия данных</h2>
          <div id="cost-vault"></div>
          <p class="muted small">Журнал операций, налог и пороги хранятся в этом браузере. Скачайте копию для восстановления или переноса на телефон.</p>
          <div class="btn-row"><button class="btn primary" data-act="export">Скачать копию данных</button><button class="btn" data-act="import">Загрузить копию</button></div>
        </section>
        <section class="panel">
          <h2>Магазины</h2>
          <ul class="stores">${D.stores.map((s) => `<li>${chip(s.mp)} <b>${esc(s.name)}</b>
            <span class="muted small">${s.ok ? "обновлено " + dmy(dayStr(new Date(s.updatedAt))) : "не обновилось"}, отчёты по ${dm(s.finTo)}${s.tokenExpires ? ", ключ до " + dmy(s.tokenExpires) : ""}</span>
            ${(s.warnings||[]).map((w) => `<span class="warn-line small">${esc(w)}</span>`).join("")}</li>`).join("")}</ul>
          <p class="muted small">Данные собраны ${new Date(D.generatedAt).toLocaleString("ru-RU", { timeZone: "Asia/Yekaterinburg", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} по Екатеринбургу.</p>
        </section>
        <section class="panel">
          <h2>Это устройство</h2>
          <p class="muted small">${ls.get(PHRASE_KEY) ? "Фраза запомнена на этом устройстве." : "Фраза не запомнена — при следующем открытии её нужно ввести."}</p>
          <div class="btn-row"><button class="btn danger" data-act="forget">Забыть фразу на этом устройстве</button></div>
        </section>
      </div>`;
    if(!D.demo){costSync.bind(app);bindImport();}
    window.UnitkaVault.panel(app.querySelector("#cost-vault"),sessionPhrase,decrypt,download,async data=>{
      if(!confirm("Заменить только себестоимость и историю цен выбранной копией на всех подключённых устройствах? Текущие цены останутся в локальном архиве.")) return;
      if(!await protectCosts()) return toast("Не удалось сохранить текущую копию. Восстановление отменено.");
      const before={costs:state.costs,costHistory:state.costHistory};
      state.costs=cleanCosts(data.costs);state.costHistory=cleanCostHistory(data.costHistory);
      if(!save()){if(priceRevision===pricesOf(before)) Object.assign(state,before);return;}
      render();toast("Себестоимость восстановлена");
    });
    const num = (id) => { const v = document.getElementById(id).value; return v === "" ? null : Number(v); };
    app.querySelector("#tax-rate").addEventListener("input", () => { state.tax.rate = num("tax-rate"); save(); });
    app.querySelector("#tax-base").addEventListener("change", (e) => { state.tax.base = e.target.value; save(); toast("База налога сохранена"); });
    app.querySelector("#internal-cost").addEventListener("input", () => { state.internal = cleanMoney(num("internal-cost")); save(); });
    app.querySelector("#order-tax-import")?.addEventListener("submit", loadOrderTaxCsv);
    app.querySelector("#vat-rate").addEventListener("change", (e) => { state.vat = cleanVat(e.target.value); save(); toast(state.vat ? `НДС ${state.vat}% сохранён` : "Без НДС"); });
    app.querySelector("#th-margin").addEventListener("input", () => { const v = num("th-margin"); if (v != null) { state.thresholds.margin = v; save(); } });
    app.querySelector("#th-drr").addEventListener("input", () => { const v = num("th-drr"); if (v != null) { state.thresholds.drr = v; save(); } });
    app.querySelectorAll("[data-cost]").forEach((inp) => inp.addEventListener("change", () => {
      const art = inp.closest("li").dataset.art;
      if (inp.value === "") delete state.costs[art];
      else { const n = Number(inp.value); if (!(n >= 0)) { toast("Нужно число 0 или больше"); return; } state.costs[art] = n; }
      if(!save()) return; inp.closest("li").querySelector("[data-act=cost-del]").disabled = inp.value === ""; toast("Себестоимость сохранена");
    }));
    const s = app.querySelector("#cost-search");
    s.addEventListener("change", () => { const qq = new URLSearchParams(route().q); s.value ? qq.set("s", s.value) : qq.delete("s"); location.hash = "#/settings?" + qq; });
    const historyForm = app.querySelector("#cost-history-form");
    historyForm.addEventListener("submit", importCostHistory);
  }

  async function importCostHistory(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const date = isoDate(form.elements.effective.value);
    const store = form.elements.store.value;
    const file = form.elements.file.files[0];
    if (!date || !IX.stores.has(store) || !file) return;
    const source = D;
    const status = app.querySelector("#cost-history-status");
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const table = /\.xlsx$/i.test(file.name) ? await parseXlsx(await file.arrayBuffer()) : parseCsv(await file.text());
      if (source !== D || !form.isConnected) return;
      const { values, unmatched, blank, conflicts } = readCostSnapshot(table, D.products.filter((p) => p.store === store));
      const history = { ...state.costHistory };
      let added = 0, alreadySet = 0;
      for (const [pid, amount] of values) {
        if (history[pid]?.[date] != null) { alreadySet++; continue; }
        history[pid] = { ...history[pid], [date]: amount };
        added++;
      }
      const previous = state.costHistory;
      state.costHistory = cleanCostHistory(history);
      if (!save()) { state.costHistory = previous; return; }
      const message = `Добавлено: ${int(added)}. Уже есть на эту дату: ${int(alreadySet)}. Строк без совпадения: ${int(unmatched)}. Без суммы: ${int(blank)}. Артикулов с разными суммами в файле: ${int(conflicts)}.`;
      render();
      const updated = app.querySelector("#cost-history-form");
      updated.elements.store.value = store;
      updated.elements.effective.value = date;
      app.querySelector("#cost-history-status").textContent = message;
    } catch (error) {
      status.textContent = `Не удалось загрузить файл. ${error.message}`;
    } finally { submit.disabled = false; }
  }

  // ================= Таблица себестоимости: CSV и XLSX =================
  function costTemplate() {
    const ord = aggOrders(addDays(IX.today, -27), IX.today).byP;
    const arts = new Map();
    for (const p of D.products) {
      if (!p.offerId) continue;
      const a = arts.get(p.offerId) || { name: p.name, orders: 0 };
      const o = ord.get(p.pid); if (o) a.orders += o.qty - o.cq;
      arts.set(p.offerId, a);
    }
    const rows = [["артикул", "название", "заказов за 28 дней", "себестоимость"]];
    for (const [k, a] of [...arts.entries()].sort((x, y) => y[1].orders - x[1].orders)) rows.push([k, a.name, a.orders, state.costs[k] ?? ""]);
    download(`unitka-sebestoimost-${todayIso()}.csv`, csv(rows), "text/csv;charset=utf-8");
    toast("Таблица скачана");
  }
  function applyCostTable(rows) {
    if (!rows.length) return 0;
    let head = rows.findIndex((r) => r.some((c) => /артикул/i.test(c)) && r.some((c) => /себестоим/i.test(c)));
    let ci = 0, vi = rows[0].length - 1;
    if (head >= 0) {
      ci = rows[head].findIndex((c) => /артикул/i.test(c) && !/wb|ozon|мп/i.test(c));
      if (ci < 0) ci = rows[head].findIndex((c) => /артикул/i.test(c));
      vi = rows[head].findIndex((c) => /себестоим/i.test(c));
    }
    let n = 0;
    for (const r of rows.slice(head + 1)) {
      const art = String(r[ci] ?? "").trim();
      const raw = String(r[vi] ?? "").replace(/\s|₽/g, "").replace(",", ".");
      if (!art || raw === "") continue;
      const v = Number(raw);
      if (!isFinite(v) || v < 0) continue;
      state.costs[art] = v; n++;
    }
    return n;
  }
  // Минимальное чтение .xlsx: это zip-архив с XML внутри.
  async function parseXlsx(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("Это не файл Excel (xlsx)");
    const count = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    const files = {};
    for (let i = 0; i < count; i++) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      files[name] = { method, csize, off }; p += 46 + nlen + elen + clen;
    }
    const read = async (name) => {
      const f = files[name]; if (!f) return null;
      const start = f.off + 30 + dv.getUint16(f.off + 26, true) + dv.getUint16(f.off + 28, true);
      const data = u8.subarray(start, start + f.csize);
      if (f.method === 0) return new TextDecoder().decode(data);
      return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
    };
    const xml = (s) => new DOMParser().parseFromString(s, "application/xml");
    const ssText = await read("xl/sharedStrings.xml");
    const shared = ssText ? [...xml(ssText).getElementsByTagName("si")].map((si) => [...si.getElementsByTagName("t")].map((t) => t.textContent).join("")) : [];
    const sheetName = Object.keys(files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0];
    const sheet = xml(await read(sheetName));
    const colIdx = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    return [...sheet.getElementsByTagName("row")].map((r) => {
      const out = [];
      for (const c of r.getElementsByTagName("c")) {
        const v = c.getElementsByTagName("v")[0]?.textContent ?? c.getElementsByTagName("t")[0]?.textContent ?? "";
        out[colIdx(c.getAttribute("r") || "A")] = c.getAttribute("t") === "s" ? shared[Number(v)] ?? "" : v;
      }
      return Array.from(out, (x) => x ?? "");
    });
  }

  // ================= Копия настроек =================
  const ORDER_TAX_HEADER = ["SKU Ozon", "Продажи за вычетом возвратов, ₽", "Налоговая база, ₽"];
  async function loadOrderTaxCsv(event) {
    event.preventDefault();
    const form = event.target, status = app.querySelector("#order-tax-status");
    const file = form.elements.file.files[0], month = form.elements.month.value, store = form.elements.store.value;
    if (!file || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month >= calendarToday().slice(0, 7) || IX.stores.get(store)?.mp !== "ozon") return;
    try {
      const [heading, ...lines] = parseCsv(await file.text());
      if (!ORDER_TAX_HEADER.every((name, idx) => heading?.[idx]?.trim().replace(/^\uFEFF/, "") === name)) {
        throw new Error("Проверьте заголовки по шаблону CSV.");
      }
      const products = new Map(D.products.filter((item) => item.store === store).map((item) => [item.sku, item.pid]));
      const parsed = {};
      let unmatched = 0;
      const amount = (text) => text?.trim() ? Number(text.replace(/\s/g, "").replace(",", ".")) : NaN;
      for (const [index, [sku, sales, base]] of lines.entries()) {
        const pid = products.get(sku?.trim());
        if (!pid) { if (sku?.trim()) unmatched++; continue; }
        const net = amount(sales), taxBase = amount(base);
        if (!(net > 0) || !Number.isFinite(taxBase) || taxBase < 0 || !Number.isFinite(taxBase / net)) throw new Error(`Проверьте суммы в строке ${index + 2}.`);
        if (Object.hasOwn(parsed, pid)) throw new Error(`SKU в строке ${index + 2} уже есть в файле. Сведите по одной строке на SKU.`);
        parsed[pid] = taxBase / net;
      }
      const count = Object.keys(parsed).length;
      if (!count) throw new Error("В файле нет SKU выбранного магазина.");
      const previous = state.orderTaxHistory;
      state.orderTaxHistory = { ...previous, [month]: { ...previous[month], ...parsed } };
      if (save()) status.textContent = `Загружено: ${int(count)}. Без совпадения: ${int(unmatched)}.`;
      else {
        state.orderTaxHistory = previous;
        status.textContent = "Не удалось сохранить данные в браузере.";
      }
    } catch (error) {
      status.textContent = error.message;
    }
  }
  function exportJson() {
    download(`unitka-kopiya-${todayIso()}.json`, JSON.stringify({ app: "unitka", version: 3, savedAt: new Date().toISOString(),
      settings: { costs: state.costs, costHistory: state.costHistory, ozonPerformance: state.ozonPerformance, ledger: state.ledger, tax: state.tax,
        orderTaxHistory: state.orderTaxHistory, vat: state.vat, internal: state.internal, thresholds: state.thresholds, pulstat: state.pulstat } }, null, 2), "application/json");
    toast("Копия данных скачана");
  }
  function importJson(text) {
    let d; try { d = JSON.parse(text); } catch (e) { toast("Это не файл копии Юнитки"); return; }
    if (!d || d.app !== "unitka" || !d.settings) { toast("Это не файл копии Юнитки"); return; }
    if (!confirm("Загрузить настройки из копии? Цены изменятся на всех подключённых устройствах. Если в файле есть история себестоимости, журнал операций и данные Ozon Performance, они тоже будут загружены.")) return;
    const s = d.settings;
    state.costs = cleanCosts(s.costs);
    if (Object.hasOwn(s, "costHistory")) state.costHistory = cleanCostHistory(s.costHistory);
    if (Object.hasOwn(s, "ozonPerformance")) state.ozonPerformance = cleanPerformance(s.ozonPerformance);
    if (Object.hasOwn(s, "ledger")) state.ledger = cleanLedger(s.ledger);
    if (s.tax) state.tax = { rate: s.tax.rate == null || s.tax.rate === "" ? null : Number(s.tax.rate), base: s.tax.base === "profit" ? "profit" : "revenue" };
    if (s.thresholds) state.thresholds = { margin: num(s.thresholds.margin, 15), drr: num(s.thresholds.drr, 20) };
    if (Object.hasOwn(s, "orderTaxHistory")) state.orderTaxHistory = cleanOrderTaxHistory(s.orderTaxHistory);
    state.vat = cleanVat(s.vat); state.internal = cleanMoney(s.internal);
    if (s.pulstat) state.pulstat = cleanPulstat(s.pulstat);
    save(); render(); toast("Копия загружена");
  }

  // ================= CSV-выгрузки =================
  function csvProducts() {
    const ord = aggOrders(addDays(IX.today, -27), IX.today).byP;
    const rows = [["Магазин", "Площадка", "Артикул продавца", "Артикул МП", "Название", "Категория", "Остаток FBO", "Остаток FBS", "Заказы 28 дн., шт", "Цена, ₽"]];
    for (const p of D.products.filter((x) => storeOk(x.pid))) {
      const s = D.stocks?.[p.pid], o = ord.get(p.pid);
      rows.push([storeName(p.store), mpName(p.mp), p.offerId, p.sku, p.name, p.category, s ? s.fbo : "", s ? s.fbs : "", o ? o.qty - o.cq : 0, p.price ?? ""]);
    }
    download(`unitka-tovary-${todayIso()}.csv`, csv(rows), "text/csv;charset=utf-8");
  }
  function csvProfit() {
    const { from, to } = finPeriod();
    const { rows } = profitRows();
    const out = [["Период", "Магазин", "Площадка", "Артикул продавца", "Артикул МП", "Название", "Выкупы, шт", "Выручка, ₽", "Комиссия", "Логистика", "Хранение", "Приёмка", "Штрафы и удержания", "Эквайринг", "Компенсации", "Внутренняя логистика", "Реклама", "Себестоимость", "Свои расходы", "НДС", "Налог", "Чистая прибыль, ₽", "Рентабельность, %", "ROI, %", "ДРР, %", "ABC прибыль", "ABC выручка"]];
    for (const c of rows) out.push([`${from}…${to}`, storeName(c.p.store), mpName(c.p.mp), c.p.offerId, c.p.sku, c.p.name, c.units, c.rev, c.comm, c.logi, c.stor, c.acc, c.pen, c.acq, c.comp, c.serviceLogi, c.ads,
      c.cost == null ? "" : c.cogs, c.ownCosts, c.vat, c.tax, c.profit, c.margin == null ? "" : c.margin * 100, c.roi == null ? "" : c.roi * 100, c.drr == null ? "" : c.drr * 100, c.abc_profit, c.abc_rev]);
    download(`unitka-pribyl-${from}-${to}.csv`, csv(out), "text/csv;charset=utf-8");
    toast("CSV скачан");
  }
  function csvReport() {
    const { cols, total } = reportData(state.view.report);
    const out = [["Показатель", ...cols.map((c) => c.label), "Весь период"]];
    const value = (key, item) => REPORT_RATIOS.has(key) && item[key] != null ? item[key] * 100 : item[key];
    const hasData = cols.some((column) => column.covered);
    for (const [k, l] of REPORT_ROWS) out.push([l, ...cols.map((c) => c.covered ? value(k, c.t) : null),
      hasData ? value(k, total) : null]);
    download(`unitka-otchet-${todayIso()}.csv`, csv(out), "text/csv;charset=utf-8");
  }

  // ================= События =================
  function selectStore(id) {
    state.view.stores = id;
    listLimit = 50;
    save();
    const { parts, q } = route();
    if (q.has("store")) {
      q.delete("store");
      location.hash = "#/" + parts.join("/") + (q.size ? "?" + q : "");
    }
    render();
  }
  const fileJson = document.getElementById("file-json"), fileCost = document.getElementById("file-cost");
  fileJson.addEventListener("change", () => { const f = fileJson.files[0]; if (f) f.text().then(importJson); fileJson.value = ""; });
  fileCost.addEventListener("change", async () => {
    const f = fileCost.files[0]; if (!f) return; fileCost.value = "";
    try {
      let rows;
      if (/\.xlsx$/i.test(f.name)) rows = await parseXlsx(await f.arrayBuffer());
      else if (/\.xls$/i.test(f.name)) { toast("Старый формат .xls: сохраните файл как .xlsx или .csv"); return; }
      else rows = parseCsv(await f.text());
      const n = applyCostTable(rows); save(); render();
      toast(n ? `Себестоимость загружена: ${n} ${plural(n, "артикул", "артикула", "артикулов")}` : "В файле не нашлось колонок «артикул» и «себестоимость»");
    } catch (e) { toast("Не получилось прочитать файл: " + e.message); }
  });

  document.addEventListener("click", (e) => {
    const shortcut = e.target.closest("button[data-quick-date]");
    if (shortcut) {
      const form = shortcut.form;
      const date = shortcut.dataset.quickDate;
      form.elements.from.value = date;
      form.elements.to.value = date;
      const preset = form.querySelector("#rnp-period");
      if (preset) preset.value = "custom";
      form.requestSubmit();
      return;
    }
    const b = e.target.closest("[data-act]");
    if (b) {
      const act = b.dataset.act, v = b.dataset.v;
      if (act === "metric-help") {
        const dialog = document.getElementById("metric-dialog");
        dialog.querySelector("h2").textContent = b.dataset.label;
        dialog.querySelector("p").textContent = b.dataset.help;
        dialog.showModal();
        return;
      }
      if (act === "demo") return openDemo();
      if (act === "lock") { costSync.reset();state=loadState();priceRevision=pricesOf(state); D = null; IX = null; sharedCosts = null; sessionPhrase = null; location.hash = "#/"; return render(); }
      if (act === "today-all") {
        RANGE.ord=null;
        Object.assign(state.view,{stores:"all",ordScheme:"all",ord:1,ordUnit:"rub"});
        save(); render(); checkWhenVisible(); return;
      }
      if (act === "orders-refresh") return refreshOrders(b);
      if (act === "orders-list-jump") {
        const heading = document.getElementById("order-list-heading");
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: "start" });
        return;
      }
      if (act === "order-tax-template") return download("unitka-ozon-nalog.csv", csv([ORDER_TAX_HEADER]), "text/csv;charset=utf-8");
      if (act === "store") return selectStore(v);
      if (["home", "analyticsSummary", "fin", "ord"].includes(act)) {
        if (act in RANGE) RANGE[act] = null;
        state.view[act] = Number(v); listLimit = 50; save(); return render();
      }
      if (act === "home-scope") { homeClosed=v==="closed";return render(); }
      if (act === "day-set") { DAY[v] = b.dataset.day; return render(); }
      if (act === "day-step") { const cur = app.querySelector(`input[data-day="${v}"]`); if (cur) { DAY[v] = addDays(cur.value, Number(b.dataset.step)); return render(); } }
      if (act === "abc" || act === "report") { state.view[act] = v; save(); return render(); }
      if (act === "finance-reset") { RANGE[v] = null; return render(); }
      if (act === "ord-scheme") { state.view.ordScheme = v; save(); return render(); }
      if (act === "ord-unit") { state.view.ordUnit = v; save(); return render(); }
      if (act === "sort") {
        const k = b.dataset.k;
        if (state.view.profitSort === k) state.view.profitDir = -state.view.profitDir; else { state.view.profitSort = k; state.view.profitDir = k === "name" || k === "abc" ? 1 : -1; }
        save(); return render();
      }
      if (act === "more") { listLimit += 100; return render(); }
      if (act === "csv-products") return csvProducts();
      if (act === "csv-profit") return csvProfit();
      if (act === "csv-report") return csvReport();
      if (act === "cost-template") return costTemplate();
      if (act === "cost-upload") return fileCost.click();
      if (act === "export") return exportJson();
      if (act === "import") return fileJson.click();
      if (act === "cost-del") { const art = b.closest("li").dataset.art; delete state.costs[art]; save(); render(); toast("Себестоимость удалена"); return; }
      if (act === "forget") { ls.del(PHRASE_KEY); toast("Фраза забыта на этом устройстве"); return render(); }
      return;
    }
    const tr = e.target.closest("tr[data-item], tr[data-pid]");
    if (tr) openRow(tr);
  });
  function openRow(tr) {
    const pid = tr.dataset.item || tr.dataset.pid;
    location.hash = "#/item/" + encodeURIComponent(pid);
  }
  document.addEventListener("keydown", (e) => {
    const tr = e.target.closest && e.target.closest("tr[data-item], tr[data-pid]");
    if (tr && !e.target.closest("button, a, input, select") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openRow(tr); }
  });
  document.addEventListener("submit", (e) => {
    const form = e.target;
    if (!form.matches("form[data-period-range]")) return;
    e.preventDefault();
    const start = form.elements.from;
    const from = start.value, to = form.elements.to.value;
    if (from > to) {
      form.querySelector('[role="alert"]').hidden = false;
      start.focus();
      return;
    }
    RANGE[form.dataset.periodRange] = { from, to };
    listLimit = 50;
    render();
  });
  document.addEventListener("input", (e) => {
    const form = e.target.closest("form[data-period-range]");
    if (form) form.querySelector('[role="alert"]').hidden = true;
  });
  document.addEventListener("change", (e) => {
    if (e.target.matches("select[data-store-select]")) return selectStore(e.target.value);
    if (e.target.matches("select[data-order-scheme]")) {
      state.view.ordScheme = e.target.value;
      save();
      render();
      const filter = app.querySelector("[data-order-scheme]");
      if (filter) {
        filter.focus({ preventScroll: true });
        document.getElementById("order-list-heading").scrollIntoView({ block: "start" });
      }
      return;
    }
    if (e.target.matches("input[data-day]") && e.target.value) { DAY[e.target.dataset.day] = e.target.value; return render(); }
    if (e.target.matches('[data-act="sort-select"]')) { const [k, d] = e.target.value.split(":"); state.view.profitSort = k; state.view.profitDir = Number(d); save(); render(); }
  });
  window.addEventListener("hashchange", () => { listLimit = 50; }, true);

  // ================= Старт =================
  (async function start() {
    const phrase = ls.get(PHRASE_KEY);
    if (phrase && location.protocol !== "file:") {
      app.innerHTML = `<p class="loading">Открываю данные…</p>`;
      try { await openShop(phrase); }
      catch (e) { lockMsg = e.code === "nofile" ? "" : "Запомненная фраза больше не подходит — введите её заново"; }
    }
    render();
    loadPub();
  })();
})();
