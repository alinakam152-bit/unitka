import { WbAcquiring } from "./wb-acquiring.mjs";
import { OrderFinance } from "./order-fin.mjs";
// Сбор данных одного магазина Wildberries. Только чтение.
import { F, finAgg, Agg, OrdAgg, num, day, daysAgo, eachDay, sleep, jwtExpires, mskParts } from "./lib.mjs";

const H = {
  content: "https://content-api.wildberries.ru",
  prices: "https://discounts-prices-api.wildberries.ru",
  stats: "https://statistics-api.wildberries.ru",
  finance: "https://finance-api.wildberries.ru",
  adv: "https://advert-api.wildberries.ru",
  analytics: "https://seller-analytics-api.wildberries.ru",
  market: "https://marketplace-api.wildberries.ru"
};

// В статистике метки без зоны указаны по Москве.
function wbTime(value) {
  if(!value)return NaN;
  const text=String(value);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text)?text:text+"+03:00");
}
function newer(a,b) { return Number.isFinite(a) && (!Number.isFinite(b)||a>b); }

async function orderFeed(http, auth, from, to, pause) {
  const limit = 5000, fresh = new Map();
  let snapshotTime, offset = 0;
  for (let page=0; page<40; page++) {
    if (page) await sleep(pause);
    const body = {selectedPeriod: {start:from+"T00:00:00+03:00",end:to+"T23:59:59+03:00"},
      pagination:{limit, offset, ...(snapshotTime ? {snapshotTime} : {})}};
    const { data } = await http(H.analytics+"/api/analytics/v1/order-feed", {method:"POST", headers:auth, body});
    if (!Array.isArray(data?.orders) || (data.currency && data.currency!=="RUB")) throw Error("Формат ленты WB");
    if (snapshotTime && data.snapshotTime && snapshotTime!==data.snapshotTime) throw Error("Изменился снимок ленты WB");
    snapshotTime ||= data.snapshotTime;
    for (const r of data.orders) {
      const key = String(r.srid || "").trim();
      if (!key || !r.nmId || !r.createdAt) continue;
      if (!fresh.has(key) || newer(wbTime(r.updatedAt),wbTime(fresh.get(key).updatedAt))) fresh.set(key,r);
    }
    if(data.orders.length<limit) return fresh;
    if(!snapshotTime) throw Error("Нет снимка ленты WB");
    offset+=data.orders.length;
  }
  throw Error("Лента WB получена частично");
}

export async function collectWbOrders(store, token, { http, log, orderFrom, through, pause, prod, orderFin = new OrderFinance(), feed = false, warnings=[] }) {
  const auth = { Authorization: token };
  const pid = (nm) => `${store.id}:${nm}`;
  log("  заказы");
  const ord = new OrdAgg();
  const seenOrders = new Map();
  let dateFrom = orderFrom + "T00:00:00";
  for (let guard = 0; guard < 20; guard++) {
    const list = (await http(`${H.stats}/api/v1/supplier/orders?dateFrom=${encodeURIComponent(dateFrom)}&flag=0`, { headers: auth })) || [];
    for (const o of list) {
      const d = String(o.date).slice(0, 10);
      if (d < orderFrom || d > through) continue;
      const ref=String(o.srid||"").trim()||Symbol();
      const last=seenOrders.get(ref);
      if(!last||newer(wbTime(o.lastChangeDate),wbTime(last.lastChangeDate)))seenOrders.set(ref,o);
    }
    if (list.length < 80000) break;
    const next = list[list.length - 1].lastChangeDate;
    if (!next || next === dateFrom || guard === 19) throw new Error("Список заказов WB получен не полностью");
    dateFrom = next;
    await sleep(pause);
  }
  let rows;
  const start = [orderFrom, daysAgo(29,new Date(through+"T12:00:00Z"))].sort().at(-1);
  if (feed) {
    try { rows=await orderFeed(http,auth,start,through,pause); }
    catch(e) {
      warnings.push("Лента заказов WB недоступна, учтена статистика заказов");
      log("Лента WB недоступна: "+(e.status||"формат"));
    }
  }
  // Только агрегаты по дню и товару. Номера заказов не включаем в выгрузку.
  const audit=new Map();
  function auditRow(d,id){
    const key=d+"|"+id;
    if(!audit.has(key))audit.set(key,[d,id,0,rows && d>=start?0:null,0,0]);
    return audit.get(key);
  }
  if(rows)for(const [ref,item] of rows){
    const d=mskParts(item.createdAt).day;
    if(d<start||d>through)continue;
    const counts=auditRow(d,pid(item.nmId));
    counts[3]++;
    const pair=seenOrders.get(ref);
    if(pair && String(pair.nmId)===String(item.nmId) && String(pair.date).slice(0,10)===d)counts[4]++;
  }
  let applied=false, mismatch=false;
  for(const [ref,o] of seenOrders) {
      const d=String(o.date).slice(0,10);
      auditRow(d,pid(o.nmId))[2]++;
      let cancelled=!!o.isCancel;
      const event=rows?.get(ref);
      if(event && String(event.nmId)===String(o.nmId) && mskParts(event.createdAt).day===d &&
          !o.isCancel && String(event.status).toLowerCase()==="cancel") {
        mismatch=true;
        const changed=wbTime(o.lastChangeDate), eventTime=wbTime(event.updatedAt);
        if(Number.isFinite(changed)&&eventTime>changed&&eventTime>=wbTime(event.createdAt)) {
          cancelled=true;
          applied=true;
        }
      }
      // время заказа WB приходит уже по Москве: "2026-11-15T13:45:00"
      const hour = Number(String(o.date).slice(11, 13));
      const fbs = /продавц/i.test(String(o.warehouseType || ""));
      orderFin.order(o.srid, pid(o.nmId), d, fbs, cancelled, num(o.priceWithDisc));
      const seller = num(o.priceWithDisc);
      const size = String(o.techSize ?? "").trim();
      ord.add(d, pid(o.nmId), hour, fbs, cancelled, seller, 1, { seller, buyer: num(o.finishedPrice) }, { size: size || null, stage: cancelled ? (o.isCancel?"wbStatsCancel":"wbFeedCancel") : null });
      if (!prod.has(o.nmId)) prod.set(o.nmId, { pid: pid(o.nmId), store: store.id, mp: "wb", sku: String(o.nmId), offerId: o.supplierArticle || "", name: [o.brand, o.subject].filter(Boolean).join(" "), category: o.subject || "", photo: "", price: null });

  }
  if(rows) {
      const overlap = [...rows.keys()].some(ref=>seenOrders.has(ref));
      const statuses = new Set();
      let added=false;
      if (overlap) for(const [ref,r] of rows) {
        if (seenOrders.has(ref)) continue;
        const { day:d, hour }=mskParts(r.createdAt);
        if (d<start || d>through || hour<0 || !prod.has(Number(r.nmId))) continue;
        const status=String(r.status||"").toLowerCase();
        if (/^[a-z_]{1,22}$/.test(status)) statuses.add(status);
        if (!["created","order","sale","cancel","buyout","return","sold"].includes(status)) continue;
        const price=num(r.sellerPrice);
        if (!(price>0) || typeof r.isMp!=="boolean") continue;
        const cancelled=status==="cancel", id=pid(r.nmId);
        orderFin.order(ref,id,d,r.isMp,cancelled,price);
        ord.add(d,id,hour,r.isMp,cancelled,price,1,null,{stage:cancelled?"wbFeedCancel":null});
        auditRow(d,id)[5]++;
        added=true;
      }
      log("Лента WB: совпадение номеров "+overlap+", дополнение "+added+", статусы "+[...statuses].join(","));
  }
  if(rows)log("Сверка WB: отмена только в ленте "+mismatch+", подтверждена более поздней меткой "+applied);
  return {...ord.result(),wbCountCheck:[...audit.values()]};
}

export async function collectWB(store, token, { http, log, now = new Date(), finDays = 90, orderDays = 60, pause = 61000, linkedOnly = false }) {
  const auth = { Authorization: token };
  const pid = (nm) => `${store.id}:${nm}`;
  const warnings = [];
  const out = { products: [], stocks: null, orders: [], ordersFbs: [], ordH: [], fin: [], ads: [], finTo: null, warnings, tokenExpires: jwtExpires(token) };
  out.orderFrom = daysAgo(orderDays, now);
  out.finFrom = daysAgo(finDays, now);

  // 1. Карточки товаров
  log("  карточки");
  const cards = [];
  let cursor = { limit: 100 };
  for (let guard = 0; guard < 200; guard++) {
    const res = await http(`${H.content}/content/v2/get/cards/list`, { method: "POST", headers: auth, body: { settings: { cursor, filter: { withPhoto: -1 } } } });
    const list = res?.cards || [];
    cards.push(...list);
    if (list.length < cursor.limit) break;
    cursor = { limit: 100, updatedAt: res.cursor.updatedAt, nmID: res.cursor.nmID };
  }
  const chrtToNm = new Map();
  const prod = new Map();
  for (const c of cards) {
    prod.set(c.nmID, { pid: pid(c.nmID), store: store.id, mp: "wb", sku: String(c.nmID), offerId: c.vendorCode || "", name: [c.brand, c.title].filter(Boolean).join(" ") || String(c.nmID),
      category: c.subjectName || "", photo: c.photos?.[0]?.tm || c.photos?.[0]?.c246x328 || "", price: null,
      adSizeCount: c.sizes?.length || null });
    for (const s of c.sizes || []) chrtToNm.set(s.chrtID, c.nmID);
  }

  // 2. Цены
  try {
    log("  цены");
    for (let offset = 0, guard = 0; guard < 50; guard++, offset += 1000) {
      const res = await http(`${H.prices}/api/v2/list/goods/filter?limit=1000&offset=${offset}`, { headers: auth });
      const goods = res?.data?.listGoods || [];
      for (const g of goods) {
        const p = prod.get(g.nmID);
        const s = g.sizes?.[0];
        if (p && s) p.price = num(s.discountedPrice || s.price);
      }
      if (goods.length < 1000) break;
    }
  } catch (e) { warnings.push(`Цены WB: ${e.message}`); }

  // 3. Заказы (последние 60 дней — чтобы сравнивать 28 дней с прошлыми 28)
  const orderFin = new OrderFinance();
  Object.assign(out, await collectWbOrders(store, token, { http, log, orderFrom: out.orderFrom, through: day(now), pause, prod, orderFin,feed:true,warnings }));

  // 4. Отчёт о реализации (финансы)
  log("  отчёт о реализации");
  const fin = finAgg();
  const dFrom = daysAgo(finDays, now), dTo = daysAgo(1, now);
  let maxDate=null;
  try {
    const acquiring=new WbAcquiring();
    orderFin.deliveryCheck=new Map();
    maxDate=await readWbCharges(http,auth,store,orderFin,fin,dFrom,dTo,pause,acquiring);
    out.wbDeliveryCheck=Array.from(orderFin.deliveryCheck,([k,v])=>[...JSON.parse(k),v/100]).filter(r=>r[3]);
    out.wbTransfers=acquiring.transfers(fin.rows(),out.orders,F.acq);
  } catch (e) {
    if (!e.limit) throw e;
    warnings.push(`Отчёт о реализации WB: ${e.message}`); // остальное (заказы, реклама, остатки) всё равно соберём
  }

  if(linkedOnly) {
    if(!maxDate || !out.orders.length || warnings.some(w=>w.startsWith("Отчёт о реализации"))) throw Error("Неполный сбор WB");
    return {...out, ...orderFin.result(), products:[...prod.values()]};
  }
  // 5. Реклама по артикулам (статистика кампаний)
  log("  реклама");
  try {
    out.ads = await readWbAds(store,token,{http,now,finDays,pause});
    for (const a of out.ads) fin.add(a[0], a[1], { [F.ads]: a[2] });
  } catch (e) { warnings.push(`Реклама WB: ${e.message}`); }

  Object.assign(out, orderFin.result());
  out.fin = fin.rows();
  out.finTo = maxDate;

  // 6. Остатки на складах WB (нужен доступ «Аналитика»)
  const stocks = {};
  let hasWbWarehouseStock = false;
  try {
    log("  остатки WB");
    for (let offset = 0, guard = 0; guard < 100; guard++, offset += 1000) {
      const res = await http(`${H.analytics}/api/analytics/v1/stocks-report/wb-warehouses`, { method: "POST", headers: auth, body: { limit: 1000, offset } });
      const items = findArray(res);
      for (const it of items) {
        const nm = it.nmId ?? it.nmID;
        if (nm == null) continue;
        const s = (stocks[pid(nm)] ||= { fbo: 0, fbs: 0, toClient: 0, fromClient: 0 });
        s.fbo += num(it.quantity ?? it.stockCount ?? it.amount);
        s.toClient += num(it.inWayToClient);
        s.fromClient += num(it.inWayFromClient);
      }
      if (items.length < 1000) break;
    }
    hasWbWarehouseStock = true;
  } catch (e) {
    warnings.push(e.status === 403 ? "Остатки на складах WB: у ключа нет доступа «Аналитика»" : `Остатки WB: ${e.message}`);
  }
  // Остатки на своих складах (FBS)
  try {
    log("  остатки FBS");
    const whs = (await http(`${H.market}/api/v3/warehouses`, { headers: auth })) || [];
    const chrts = [...chrtToNm.keys()];
    for (const w of whs) {
      for (let i = 0; i < chrts.length; i += 1000) {
        const res = await http(`${H.market}/api/v3/stocks/${w.id}`, { method: "POST", headers: auth, body: { chrtIds: chrts.slice(i, i + 1000) } });
        for (const s of res?.stocks || []) {
          const nm = chrtToNm.get(s.chrtId);
          if (nm == null) continue;
          (stocks[pid(nm)] ||= { fbo: 0, fbs: 0, toClient: hasWbWarehouseStock ? 0 : null, fromClient: hasWbWarehouseStock ? 0 : null }).fbs += num(s.amount);
        }
      }
    }
  } catch (e) { warnings.push(`Остатки FBS WB: ${e.message}`); }
  out.stocks = Object.keys(stocks).length ? stocks : null;
  out.stockPartial = !hasWbWarehouseStock || warnings.some((warning) => warning.startsWith("Остатки FBS WB:"));

  out.products = [...prod.values()];
  try {
    const ids = [...prod.keys()].map(Number).filter(Number.isSafeInteger);
    const funnel = [];
    for (let i = 0; i < ids.length; i += 20) {
      if (i) await sleep(pause / 3);
      const response = await http(`${H.analytics}/api/analytics/v3/sales-funnel/products/history`, {
        method: "POST", headers: auth, body: { selectedPeriod: { start: daysAgo(6, now), end: day(now) },
          nmIds: ids.slice(i, i + 20), skipDeletedNm: false, aggregationLevel: "day" }
      });
      for (const item of Array.isArray(response) ? response : response?.data || []) {
        const id = item.product?.nmId;
        if (!id) continue;
        for (const row of item.history || []) {
          if (!row.date) continue;
          funnel.push([row.date, pid(id), { opens: row.openCount, carts: row.cartCount,
            funnelOrders: row.orderCount, funnelDelivered: row.buyoutCount, buyoutPercent: row.buyoutPercent }]);
        }
      }
    }
    out.funnel = funnel;
  } catch (e) { warnings.push(`Воронка WB: ${e.message}`); }
  try {
    const funnel = await wbSearchPositions(http, auth, pid, now, pause);
    (out.funnel ||= []).push(...funnel);
  } catch (e) { warnings.push(wbPositionWarning(e)); }
  try {
    const date = daysAgo(1, now), past = daysAgo(2, now);
    const rows = new Map((out.funnel || []).filter((row) => row[0] === date).map((row) => [row[1], row[2]]));
    for (let page = 0; page < 10; page++) {
      if (page) await sleep(pause / 3);
      const response = await http(`${H.analytics}/api/analytics/v3/sales-funnel/products`, { method: "POST", headers: auth, body: {
        selectedPeriod: { start: date, end: date }, pastPeriod: { start: past, end: past },
        skipDeletedNm: false, orderBy: { field: "orderCount", mode: "desc" }, limit: 1000, offset: page * 1000
      } });
      const products = response?.data?.products || [];
      for (const item of products) {
        if (!item.product?.nmId) continue;
        const stats = item.statistic?.selected, duration = stats?.timeToReady;
        if (!duration || !(stats?.orderCount > 0)) continue;
        const delivery = num(duration.days) + num(duration.hours) / 24 + num(duration.mins) / 1440;
        if (delivery > 0) {
          const id = pid(item.product.nmId);
          if (rows.has(id)) rows.get(id).delivery = delivery;
          else (out.funnel ||= []).push([date, id, { delivery, funnelOrders: stats.orderCount }]);
        }
      }
      if (products.length < 1000) break;
    }
  } catch (e) { warnings.push(`Время доставки WB: ${e.message}`); }
  return out;
}

export function wbPositionWarning(error) {
  if (error.status === 403 && /available only in a jam subscription/i.test(error.message)) {
    return "Позиции WB: отчёт доступен только с подпиской «Джем». Для этих дней можно импортировать среднюю позицию вручную.";
  }
  return "Позиции WB: " + (error.status ? "HTTP " + error.status : "не удалось получить отчёт");
}

export async function wbSearchPositions(http, headers, pid, now, pause) {
  const rows = [];
  let requests = 0;
  for (const date of eachDay(daysAgo(7, now), daysAgo(1, now))) {
    const limit = 1000;
    for (let offset = 0; ; offset += limit) {
      if (requests++ && pause) await sleep(Math.ceil(pause / 3));
      const response = await http(`${H.analytics}/api/v2/search-report/table/details`, {
        method: "POST", headers, body: {
          currentPeriod: { start: date, end: date }, orderBy: { field: "avgPosition", mode: "asc" },
          positionCluster: "all", includeSubstitutedSKUs: true, includeSearchTexts: true, limit, offset
        }
      });
      const products = response?.data?.products;
      if (!Array.isArray(products)) throw new Error("не удалось прочитать отчёт о позициях");
      for (const product of products) {
        const position = product.avgPosition?.current;
        if (product.nmId && Number.isFinite(position) && position > 0) {
          rows.push([date, pid(product.nmId), { position }]);
        }
      }
      if (products.length < limit) break;
      if (offset >= 99000) throw new Error("превышено число страниц отчёта о позициях");
    }
  }
  return rows;
}

// Одна строка отчёта о реализации → суммы по статьям. Расходы — положительными числами.
export function addWbFinRow(fin, r, pid, star = "*", orderFin) {
  const d = String(r.rrDate || r.saleDt || r.dateTo).slice(0, 10);
  const id = r.nmId ? pid(r.nmId) : star;
  const type = String(r.docTypeName || "");
  const s = type === "Возврат" ? -1 : type === "Продажа" ? 1 : 0;
  const qty = num(r.quantity);
  const v = {};
  if (s) {
    const sale = num(r.retailPriceWithDisc) * qty;
    const forPay = num(r.forPay);
    const acq = num(r.acquiringFee);
    v[F.rev] = s * sale;
    v[s > 0 ? F.sold : F.ret] = qty;
    v[F.comm] = s * (sale - forPay - acq);
    v[F.acq] = s * acq;
    v[F.pay] = s * forPay;
  }
  const logi = num(r.deliveryService) + num(r.rebillLogisticCost);
  const stor = num(r.paidStorage), acc = num(r.paidAcceptance), pen = num(r.penalty);
  let ded = num(r.deduction);
  // Удержания за «ВБ.Продвижение» не считаем — рекламу берём из статистики кампаний по артикулам.
  if (/продвижен/i.test(String(r.bonusTypeName || ""))) ded = 0;
  const comp = num(r.additionalPayment);
  const internalLogi = !r.nmId || /кросс|непредвид|между склад|вывоз/i.test(String(r.bonusTypeName || ""));
  v[internalLogi ? F.serviceLogi : F.logi] = logi;
  v[F.stor] = stor; v[F.acc] = acc; v[F.pen] = pen + ded; v[F.comp] = comp;
  v[F.pay] = (v[F.pay] || 0) - logi - stor - acc - pen - num(r.deduction) + comp;
  fin.add(d, id, v);
  if (!internalLogi && !logi && !/логистик/i.test(String(r.bonusTypeName || r.supplierOperName || ""))) delete v[F.logi];
  if (s && r.forPay == null) delete v[F.comm];
  // Доставка без связанного заказа не попадает в OrderFinance.result().
  // В сводку передаём только итог по статье, без номера заказа.
  if(orderFin?.deliveryCheck && !internalLogi && logi &&
    !orderFin.orders.has(JSON.stringify([String(r.srid||"").trim(),id]))){
    const kind=String(r.bonusTypeName||r.supplierOperName||"Без названия").slice(0,100);
    const key=JSON.stringify([d,id,kind]);
    const map=orderFin.deliveryCheck;
    map.set(key,(map.get(key)||0)+Math.round(logi*100));
  }
  orderFin?.charge(r.srid, id, d, v);
}

function findArray(res) {
  if (Array.isArray(res)) return res;
  if (!res || typeof res !== "object") return [];
  for (const k of ["items", "data", "stocks", "result"]) {
    const v = res[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") { const a = findArray(v); if (a.length) return a; }
  }
  return [];
}


export async function readWbCharges(http,auth,store,orderFin,fin,dFrom,dTo,pause,acquiring) {
  const pid=nm=>store.id+":"+nm;
  let rrdId = 0, maxDate = null;
  for (let guard = 0; guard < 100; guard++) {
      const rows = (await http(`${H.finance}/api/finance/v1/sales-reports/detailed`, { method: "POST", headers: auth, body: { dateFrom: dFrom, dateTo: dTo, limit: 100000, rrdId } })) || [];
      for (const r of rows) {
        addWbFinRow(fin, r, pid, "*" + store.id, orderFin);
        if(r.nmId)acquiring?.add(r,pid(r.nmId));
      }
      for (const r of rows) if (r.dateTo && (!maxDate || r.dateTo > maxDate)) maxDate = r.dateTo;
      if (rows.length < 100000) break;
      const next=rows.at(-1)?.rrdId;
      if(!next||next===rrdId||guard===99)throw Error("Неполный отчёт о реализации WB");
      rrdId=next;
      await sleep(pause);
    }
  return maxDate;
}

export async function readWbAds(store,token,{http,now,finDays,pause}) {
    const auth={Authorization:token}, pid=nm=>store.id+":"+nm;
    const cnt = await http(`${H.adv}/adv/v1/promotion/count`, { headers: auth });
    const since = daysAgo(finDays + 2, now);
    if (!Array.isArray(cnt?.adverts) && cnt?.all !== 0) throw Error("Нет списка кампаний");
    const ids = [];
    for (const g of cnt?.adverts || []) for (const a of g.advert_list || [])
      if (g.status === 9 || g.status === 11 || String(a.changeTime).slice(0, 10) >= since) { if(a.advertId && !ids.includes(a.advertId)) ids.push(a.advertId); }
    const adsAgg = new Agg(5); // spend, views, clicks, orders, ordersSum
    // окна не длиннее 30 дней, по 50 кампаний
    for (let start = finDays; start > 0; start -= 30) {
      const begin = daysAgo(start, now), end = daysAgo(Math.max(start - 29, 0), now);
      for (let i = 0; i < ids.length; i += 50) {
        const part = ids.slice(i, i + 50).join(",");
        const res = await http(`${H.adv}/adv/v3/fullstats?ids=${part}&beginDate=${begin}&endDate=${end}`, { headers: auth });
        if (!Array.isArray(res)) throw Error("Нет статистики кампаний");
        for (const c of res) for (const d of c.days || []) {
          let amount=0;
          for (const app of d.apps || []) for (const n of app.nms || []) {
          if (!n.nmId || n.sum==null || !Number.isFinite(Number(n.sum))) throw Error("Нет расхода по артикулу");
          amount+=num(n.sum);
          adsAgg.add(String(d.date).slice(0, 10), pid(n.nmId), { 2: num(n.sum), 3: num(n.views), 4: num(n.clicks), 5: num(n.orders), 6: num(n.sum_price) });
          }
          if (d.sum!=null && Math.abs(num(d.sum)-amount)>.05) throw Error("Сумма по товарам расходится с кампанией");
        }
        if(i+50<ids.length || start>30) await sleep(pause / 3);
      }
    }
    return adsAgg.rows();
}
