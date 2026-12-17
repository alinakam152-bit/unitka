import {placementReports} from "./placement.mjs";
import {OzonReview,postingFees,reviewReturns} from "./ozon-review.mjs";
import { OrderFinance } from "./order-fin.mjs";
// Сбор данных одного магазина Ozon. Только чтение.
import { F, finAgg, Agg, OrdAgg, mskParts, num, day, daysAgo, eachDay, sleep } from "./lib.mjs";
import reports from "../rnp-data.js";
import { dailyAds, ozonAdStats, paidOrderStats } from "./ozon-ads.mjs";
const { parseCsv, parseOzonReport, reportDay } = reports;

const HOST = "https://api-seller.ozon.ru";
const ORDER_STAGES = {
  awaiting_packaging: "packing", awaiting_deliver: "packing", acceptance_in_progress: "packing",
  delivering: "shipping", delivered: "delivered", cancelled: "cancelled"
};

// Справочник начислений Ozon (/v1/finance/accrual/types) → наши статьи.
const T = {
  acq: [1],
  stor: [46, 58, 60, 78, 79],
  acc: [77, 131, 132],
  ads: [3, 4, 5, 19, 23, 33, 36, 41, 47, 48, 49, 50, 54, 55, 61, 70, 74, 75, 87, 96, 116, 119, 130],
  comp: [10, 25, 81, 104],
  pen: [8, 14, 15, 34, 89, 90, 91, 92, 93, 94],
  logi: [2, 6, 9, 12, 13, 16, 17, 21, 28, 29, 30, 32, 38, 39, 40, 42, 43, 44, 45, 53, 56, 59, 73, 84, 85, 97, 98, 99, 100, 101,
    102, 103, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 120, 121, 133, 134, 135, 136, 137, 138, 71]
};
const BUCKET = new Map();
for (const [k, ids] of Object.entries(T)) for (const id of ids) BUCKET.set(id, F[k]);
// Всё остальное (подписки, сервисы и т.п.) — в «штрафы и прочие удержания».
export const bucketOf = (typeId) => BUCKET.get(typeId) ?? F.pen;

// Новые ответы Ozon могут передавать деньги объектом amount/currency.
function priceInRubles(value, line) {
  const currency = value?.currency ?? value?.currency_code ?? line?.currency ?? line?.currency_code;
  if (currency && !["RUB", "RUR"].includes(String(currency).toUpperCase())) return null;
  const amount = amt(value);
  return amount > 0 ? amount : null;
}

export function postingUnitPrice(product, posting, financialBySku) {
  const lines = financialBySku ?? new Map((posting.financial_data?.products || []).map((row) => [String(row.sku ?? row.product_id), row]));
  const financial = lines.get(String(product.sku ?? product.product_id));
  for (const [value, line] of [[product.price, product], [financial?.price, financial], [financial?.customer_price, financial], [financial?.client_price, financial]]) {
    const amount = priceInRubles(value, line);
    if (amount !== null) return amount;
  }
  return null;
}

// В актуальной форме FBO процент вложен в commission.
export function postingCommissionRate(line,price,qty) {
  for(const raw of [line?.commission?.percent,line?.commission_percent,line?.posting_commission?.percentage]){
    const percent=num(raw?.value ?? raw);
    if(percent>0 && percent<100)return percent/100;
  }
  // Сумма комиссии допустима только при однозначной базе за одну штуку.
  if(qty===1 && price>0 && (line?.quantity==null || num(line.quantity)===1) &&
     Math.abs(priceInRubles(line?.price,line)-price)<.005) {
    const fee=priceInRubles(line?.commission?.amount ?? line?.commission_amount,{...line,...line?.commission});
    if(fee>0 && fee<price)return fee/price;
  }
  return null;
}

export function postingPricePair(product, financial) {
  return {
    seller: priceInRubles(product.price, product),
    buyer: priceInRubles(financial?.client_price, financial) ?? priceInRubles(financial?.customer_price, financial)
  };
}

export async function collectOzonOrders(store, clientId, apiKey, { http, log, now, orderFrom, prod, byOffer, sellerPrices, recent = false, orderFin = new OrderFinance() }) {
  const headers = { "Client-Id": clientId, "Api-Key": apiKey };
  const post = (path, body) => http(HOST + path, { method: "POST", headers, body });
  const pid = (sku) => `${store.id}:${sku}`;
  log("  заказы");
  const ord = new OrdAgg(), warnings = [];
  const since = new Date(orderFrom + "T00:00:00+03:00").toISOString();
  const to = now.toISOString(), through = day(now);
  let unpriced = 0;
  const addPosting = (p, fbs) => {
    const { day: d, hour } = mskParts(p.in_process_at || p.created_at);
    if (d < orderFrom || d > through) return;
    const cancelled = p.status === "cancelled";
    const prices = new Map((p.financial_data?.products || []).map((row) => [String(row.sku ?? row.product_id), row]));
    for (const it of p.products || []) {
      const q = num(it.quantity);
      const sku = String(it.sku);
      const id = prod.get(sku)?.pid ?? (recent ? byOffer.get(it.offer_id)?.pid : undefined) ?? pid(sku);
      const price = postingUnitPrice(it, p, prices);
      const financial = prices.get(sku);
      // Ключ живёт только в памяти одного сбора. Дубли и отмены исключаем.
      if (sellerPrices && p.posting_number && it.sku && d >= daysAgo(36, now)) {
        const key = JSON.stringify([String(p.posting_number).trim(), sku]);
        const seller = priceInRubles(it.price, it);
        sellerPrices.set(key, !sellerPrices.has(key) && !cancelled && seller > 0
          ? {date:d, pid:id, qty:q, seller} : null);
      }
      const postingRate = postingCommissionRate(financial,price,q);
      if (orderFin.order(p.posting_number, id, d, fbs, cancelled, price, q,
        cancelled && p.cancellation?.cancelled_after_ship === false, postingRate)) continue;
      const linked=orderFin.orders.get(JSON.stringify([String(p.posting_number||"").trim(),id]));
      if(linked)linked.delivered=p.status==="delivered";
      if (!cancelled && price == null) unpriced += q;
      const stage = Object.hasOwn(ORDER_STAGES, p.status) ? ORDER_STAGES[p.status] : "other";
      ord.add(d, id, hour, fbs, cancelled, price, q, postingPricePair(it, prices.get(sku)), { stage });
      if (!prod.has(sku) && id === pid(sku)) prod.set(sku, { pid: pid(sku), store: store.id, mp: "ozon", sku, offerId: it.offer_id || "", name: it.name || sku, category: "", photo: "", price: null });
    }
  };
  // Новые методы Ozon (старые v2 FBO и v3 FBS отключены): постраничный обход по cursor.
  // Ответ разбираем гибко: список может лежать в result.postings или прямо в result.
  const listAll = async (path, label, fbs) => {
    let cursor = "", pages = 0;
    for (let guard = 0; guard < 3000; guard++) { // Ozon отдаёт максимум 100 отправлений за раз
      const res = await post(path, { filter: { since, to }, limit: 100, cursor, sort_dir: "ASC", with: { analytics_data: false, financial_data: true } });
      const r = res?.result ?? res ?? {};
      const list = Array.isArray(r) ? r : r.postings || res?.postings || [];
      list.forEach((p) => addPosting(p, fbs)); pages++;
      const next = (!Array.isArray(r) && r.cursor) || res?.cursor || "";
      const hasNext = (!Array.isArray(r) && r.has_next) ?? res?.has_next;
      if (hasNext === false || (!hasNext && (!list.length || !next))) break;
      if (!next || next === cursor || !list.length || guard === 2999) throw new Error("Список отправлений Ozon получен не полностью");
      cursor = next;
    }
    log(`    ${label}: страниц ${pages}`);
  };
  try { await listAll("/v3/posting/fbo/list", "FBO", false); } catch (e) { warnings.push(`Заказы FBO Ozon: ${e.message}`); }
  try { await listAll("/v4/posting/fbs/list", "FBS", true); } catch (e) { warnings.push(`Заказы FBS Ozon: ${e.message}`); }
  if (unpriced) warnings.push(`Ozon: без цены в ответе API — ${unpriced} шт. Прогноз по таким товарам неполный.`);
  return { ...ord.result(), warnings };
}

export async function collectOzon(store, clientId, apiKey, { http, log, performance, fetchFile = globalThis.fetch, pause = 61000, now = new Date(), finDays = 90, orderDays = 60, linkedOnly = false }) {
  const headers = { "Client-Id": clientId, "Api-Key": apiKey };
  const post = (path, body) => http(HOST + path, { method: "POST", headers, body });
  const pid = (sku) => `${store.id}:${sku}`;
  const warnings = [];
  const out = { products: [], stocks: null, orders: [], ordersFbs: [], ordH: [], fin: [], ads: [], finTo: null, warnings, tokenExpires: null };
  out.orderFrom = daysAgo(orderDays, now);
  out.finFrom = daysAgo(finDays, now);

  // 1. Товары
  log("  товары");
  const ids = [];
  let lastId = "";
  for (let guard = 0; guard < 100; guard++) {
    const res = await post("/v3/product/list", { filter: { visibility: "ALL" }, last_id: lastId, limit: 1000 });
    const items = res?.result?.items || [];
    ids.push(...items.map((i) => i.product_id));
    lastId = res?.result?.last_id || "";
    if (!lastId || items.length < 1000) break;
  }
  const prod = new Map();      // sku → product
  const byProductId = new Map();
  for (let i = 0; i < ids.length; i += 1000) {
    const res = await post("/v3/product/info/list", { product_id: ids.slice(i, i + 1000) });
    for (const it of res?.items || []) {
      const sku = it.sku || it.sources?.find((s) => s.sku)?.sku || it.fbo_sku || it.fbs_sku;
      if (!sku) continue;
      const p = { pid: pid(sku), store: store.id, mp: "ozon", sku: String(sku), offerId: it.offer_id || "", name: it.name || String(sku), category: "",
        photo: (Array.isArray(it.primary_image) ? it.primary_image[0] : it.primary_image) || it.images?.[0] || "", price: num(it.price || it.marketing_price) || null };
      prod.set(String(sku), p); byProductId.set(it.id, p);
      for (const s of it.sources || []) if (s.sku) prod.set(String(s.sku), p);
    }
  }

  // 2. Остатки FBO / FBS
  if (!linkedOnly) try {
    log("  остатки");
    const stocks = {};
    let cursor = "";
    for (let guard = 0; guard < 100; guard++) {
      const res = await post("/v4/product/info/stocks", { filter: { visibility: "ALL" }, limit: 1000, cursor });
      for (const it of res?.items || []) {
        const p = byProductId.get(it.product_id);
        if (!p) continue;
        const s = (stocks[p.pid] ||= { fbo: 0, fbs: 0, toClient: null, fromClient: null });
        for (const st of it.stocks || []) {
          if (st.type === "fbo") s.fbo += Math.max(0, num(st.present) - num(st.reserved));
          else if (st.type === "fbs" || st.type === "rfbs") s.fbs += Math.max(0, num(st.present) - num(st.reserved));
        }
      }
      cursor = res?.cursor || "";
      if (!cursor || (res?.items || []).length < 1000) break;
    }
    out.stocks = stocks;
  } catch (e) { warnings.push(`Остатки Ozon: ${e.message}`); }

  // 3. Заказы FBO и FBS
  const orderFin = new OrderFinance();
  const sellerPrices = new Map();
  const orderData = await collectOzonOrders(store, clientId, apiKey, { http, log, now, orderFrom: out.orderFrom, prod, orderFin, sellerPrices });
  const { warnings: orderWarnings, ...orderRows } = orderData;
  warnings.push(...orderWarnings);
  Object.assign(out, orderRows);
  out.orderWarnings = orderWarnings;

  // Закрытые месяцы. В зашифрованном файле остаются только итоги по SKU.
  out.orderMonths = [];
  const [year, month] = day(now).split("-").map(Number);
  for (let offset = 1; !linkedOnly && offset <= 3; offset++) {
    const first = new Date(Date.UTC(year, month - 1 - offset, 1));
    const period = first.toISOString().slice(0, 7);
    try {
      const rows = await realizationMonth(post, period, sku => prod.get(sku)?.pid ?? pid(sku), fetchFile);
      if (!rows.length) throw Error();
      out.orderMonths.push(...rows);
    } catch { warnings.push("Нет данных реализации Ozon за " + period + ". Для налога используется прогноз."); }
  }
  // 4. Начисления по дням (финансы)
  log("  начисления");
  const {fin,offsets,orderAdSpend,review}=await readOzonCharges(post,store,sku=>prod.get(sku)?.pid??pid(sku),
    orderFin,out.finFrom,daysAgo(1,now),warnings);
  out.finTo=daysAgo(1,now);
  Object.assign(out, orderFin.result());
  out.ozonReview=review.rows();
  try {
    out.ozonReturns=await reviewReturns(post,orderFin,sku=>prod.get(sku)?.pid??pid(sku),out.orderFrom,now,out);
    log(out.ozonReturns.length?"Возвраты сверены с отправлениями":"Нет связанных возвратов");
  } catch(e){log("Сверка возвратов недоступна "+(Number(e.status)||"формат"));}
  try {
    out.ozonMoves=await postingFees(post,orderFin,sku=>prod.get(sku)?.pid??pid(sku),review,fin.rows(),log);
  } catch(e) {log("Нет разбивки услуг по отправлениям "+(Number(e.status)||"проверить формат"));}

  out.ozonTransfers=orderFin.acquiringTransfers(fin.rows());
  const starFees = new Map(fin.rows().filter(r=>r[1]==="*"+store.id).map(r=>[r[0],r[F.pen]]));
  out.orderOffsets=offsets.rows().map(([d,id,delta])=>[d,id,delta,starFees.get(d)??0]);
  log(out.orderOffsets.length ? "Компенсации скидок сверены с выплатами" : "Нет отдельных компенсаций скидок");
  if (linkedOnly) return out;
  if (out.orders.length && !out.orderFinFbo.length && !out.orderFinFbs.length)
    warnings.push("Нет связанных начислений Ozon по заказам. Комиссия и доставка рассчитаны по прогнозу.");
  out.fin = fin.rows();
  out.products = [...new Map([...prod.values()].map((p) => [p.pid, p])).values()];
  const offers = new Map(out.products.map((p) => [p.offerId, p.pid]));
  const resolve = (sku, offer) => prod.get(sku)?.pid || (offer ? offers.get(offer) : null);
  const orderReport = await ozonOrderReport(post, fetchFile, resolve, now, pause, sellerPrices);
  out.orderReport = orderReport.rows;
  out.orderReportComplete = orderReport.failures.length === 0;
  for (const { scheme, error } of orderReport.failures) {
    warnings.push(`Отчёт об отправлениях Ozon ${scheme.toUpperCase()}: ${error}`);
  }
  for (const scheme of orderReport.received) log(`    Отчёт об отправлениях ${scheme.toUpperCase()} получен`);
  try {
    out.funnel = await ozonFunnel(post, resolve, now, pause, OZON_FUNNEL_FIELDS, warnings);
    log("  Воронка Ozon · сопоставлено строк по товару и дню: " + out.funnel.length);
    if (!out.funnel.some(([, , row]) => row.visitors != null || row.uniqueOpens != null))
      warnings.push("Воронка Ozon: за 30 завершённых дней нет сопоставленных данных о посетителях.");
  } catch (e) {
    warnings.push(e.status === 403 ? "Воронка Ozon: расширенная аналитика недоступна для этого магазина" : `Воронка Ozon: ${e.message}`);
    if (e.partialMetrics || [400, 403].includes(e.status)) {
      if (pause) await sleep(pause);
      try { out.funnel = await ozonFunnel(post, resolve, now, pause, { ordered_units: "funnelOrders" }); }
      catch (error) { warnings.push(`Базовая аналитика Ozon: ${error.message}`); }
    }
  }
  (out.funnel ||= []).push(...orderAdSpend.rows().map(([date, id, spend]) => [date, id, { orderAdSpend: spend }]));
  if (performance?.clientId && performance?.clientSecret) {
    try { out.funnel.push(...await ozonAdStats(http, resolve, performance, now, async headers => {
      try { out.funnel.push(...await paidOrderStats(http,headers,store.id,resolve,now,7)); }
      catch { warnings.push("Нет детализации оплаты за заказ"); }
      try { out.funnel.push(...await dailyAds(http,headers,store.id,now)); }
      catch { warnings.push("Не удалось обновить суточный отчёт Performance"); }
    })); }
    catch (e) { warnings.push(`Рекламная детализация Ozon: ${e.status ? "HTTP " + e.status : e.message}`); }
  } else warnings.push("Рекламная детализация Ozon: не подключён Performance API");
  if (out.stocks) {
    try {
      const skus = out.products.map((p) => Number(p.sku)).filter(Number.isSafeInteger);
      const transit = new Map();
      for (let i = 0; i < skus.length; i += 100) {
        if (i && pause) await sleep(1000);
        const response = await post("/v1/analytics/stocks", { skus: skus.slice(i, i + 100) });
        for (const row of response?.items ?? response?.result?.items ?? []) {
          const id = resolve(String(row.sku), row.offer_id);
          if (!id) continue;
          const values = transit.get(id) || {};
          for (const [source, target] of [["outbound_pending_delivery", "toClient"], ["return_from_customer_stock_count", "fromClient"]]) {
            if (Number.isFinite(row[source])) values[target] = (values[target] ?? 0) + row[source];
          }
          transit.set(id, values);
        }
      }
      for (const [id, values] of transit) if (out.stocks[id]) Object.assign(out.stocks[id], values);
    } catch (e) { warnings.push(`Товары в пути Ozon: ${e.message}`); }
  }
  if(pause) out.placement=await placementReports(http,headers,
    url=>readOzonReportFile(fetchFile,url,true),now,log);
  return out;
}

export async function ozonOrderReport(post, fetchFile, resolve, now, pause, sellerPrices) {
  const from = daysAgo(36, now), to = daysAgo(0, now);
  const seen = new Set(), days = new Map();
  const failures = [], received = [];
  for (const scheme of ["fbo", "fbs"]) {
    try {
      const rows = await ozonSchemeReport(post, fetchFile, resolve, now, pause, scheme, { from, to, seen, sellerPrices });
      received.push(scheme);
      for (const [date, pid, values] of rows) {
        const key = JSON.stringify([date, pid]);
        if (!days.has(key)) days.set(key, [date, pid, {}]);
        const combined = days.get(key)[2];
        for (const [field, value] of Object.entries(values)) combined[field] = (combined[field] ?? 0) + value;
      }
    } catch (error) { failures.push({ scheme, error: error.message }); }
  }
  return { rows: [...days.values()], failures, received };
}

async function ozonSchemeReport(post, fetchFile, resolve, now, pause, scheme, options) {
  const created = await post("/v1/report/postings/create", { filter: {
    processed_at_from: new Date(Date.parse(options.from + "T00:00:00+03:00")).toISOString(),
    processed_at_to: now.toISOString(), delivery_schema: [scheme]
  } });
  const code = created?.result?.code ?? created?.code;
  if (!code) throw new Error("Ozon не вернул идентификатор отчёта");
  for (let attempt = 0; attempt < 10; attempt++) {
    if (pause) await sleep(5000);
    const response = await post("/v1/report/info", { code });
    const report = response?.result ?? response;
    if (report?.status === "waiting" || report?.status === "processing") continue;
    if (!report?.file) throw new Error("Ozon не сформировал файл отчёта");
    return parseOzonReport(parseCsv(await readOzonReportFile(fetchFile, report.file)), resolve, options).rows;
  }
  throw new Error("отчёт ещё формируется");
}

export async function readOzonReportFile(fetchFile, address, binary=false) {
  for (let hops = 0; hops < 4; hops++) {
    const url = new URL(address);
    const trusted = ["ozon.ru", "ozone.ru", "ozonusercontent.com", "ozonstatic.ru"].some((name) =>
      url.hostname === name || url.hostname.endsWith("." + name));
    if (url.protocol !== "https:" || !trusted || url.username || url.password || url.port) {
      throw new Error("неизвестный адрес файла отчёта");
    }
    let response;
    try { response = await fetchFile(url, { redirect: "manual", signal: AbortSignal.timeout(25000) }); }
    catch { throw new Error("не удалось скачать файл отчёта"); }
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.get("location")) {
      address = new URL(response.headers.get("location"), url).href;
      continue;
    }
    if (!response.ok) throw new Error(`файл отчёта недоступен (HTTP ${response.status})`);
    const bytes = await response.arrayBuffer();
    if(binary)return bytes;
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { return new TextDecoder("windows-1251").decode(bytes); }
  }
  throw new Error("слишком много переадресаций файла отчёта");
}

const OZON_FUNNEL_FIELDS = {
  hits_view: "views", hits_view_search: "searchViews", hits_view_pdp: "opens",
  session_view: "visitors", hits_tocart: "carts", ordered_units: "funnelOrders",
  position_category: "position", delivered_units: "funnelDelivered", returns: "funnelReturns",
  cancellations: "funnelCancelled", session_view_pdp: "uniqueOpens"
};

export async function ozonFunnel(post, resolve, now, pause, fields = OZON_FUNNEL_FIELDS, warnings = []) {
  const from = daysAgo(30, now), to = daysAgo(1, now);
  let noSku = 0, noDate = 0, noValues = 0;
  const metricNumber = value => typeof value === "string" && /^-?\d+(?:[.,]\d+)?$/.test(value.trim())
    ? Number(value.trim().replace(",", ".")) : value;
  const metrics = Object.keys(fields), rows = new Map();
  const searchViews = metrics.indexOf("hits_view_search");
  const seen = new Set(), positions = new Map();
  for (let page = 0; page < 30; page++) {
    if (page && pause) await sleep(61000);
    const response = await post("/v1/analytics/data", {
      date_from: from, date_to: to, dimension: ["sku", "day"], metrics,
      filters: [], sort: [{ key: "ordered_units", order: "DESC" }], limit: 1000, offset: page * 1000
    });
    const data = response?.result?.data ?? response?.data;
    if (!Array.isArray(data)) throw Error("не найден список строк в ответе аналитики");
    for (const item of data) {
      const [first, second] = item.dimensions || [];
      // Дата может идти перед SKU. Название товара не используем как идентификатор.
      const options = [];
      let known = false;
      for (const [product, day] of [[first, second], [second, first]]) {
        const sku = String(product?.id ?? "").trim();
        if (!sku) continue;
        const id = resolve(sku);
        if (!id) continue;
        known = true;
        const raw = String(day?.id ?? "").trim();
        const date = reportDay(raw.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3")) || reportDay(day?.name);
        if (date && date >= from && date <= to) options.push({ sku, id, date });
      }
      if (!known) { noSku++; continue; }
      if (options.length !== 1) { noDate++; continue; }
      const [{ sku, id, date }] = options;
      // Укороченный массив нельзя привязывать к полному списку по порядку.
      if (!Array.isArray(item.metrics) || item.metrics.length !== metrics.length) {
        noValues++;
        continue;
      }
      const values = metrics.map((_, i) => metricNumber(item.metrics?.[i]));
      if (!values.some(Number.isFinite)) { noValues++; continue; }
      const skuDay = date + "|" + sku;
      if (seen.has(skuDay)) continue;
      seen.add(skuDay);
      const key = date + "|" + id;
      const line = rows.get(key) || [date, id, {}];
      rows.set(key, line);
      for (const [index, metric] of metrics.entries()) {
        const value = values[index];
        if (!Number.isFinite(value)) continue;
        const field = fields[metric];
        if (field === "position") {
          if (value > 0) {
            const weight = Math.max(1, Number.isFinite(values[searchViews]) ? values[searchViews] : 0);
            const previous = positions.get(key) || { sum: 0, weight: 0 };
            previous.sum += value * weight;
            previous.weight += weight;
            positions.set(key, previous);
            line[2].position = previous.sum / previous.weight;
          }
        } else line[2][field] = (line[2][field] ?? 0) + value;
      }
    }
    if (data.length < 1000) break;
    if (page === 29) warnings.push("Воронка Ozon: достигнут лимит в 30 страниц, возможны пропуски.");
  }
  if (noValues && !rows.size && metrics.length > 1) {
    const err = new Error("набор показателей не совпал с запросом, запрашиваем заказы отдельно");
    err.partialMetrics = true;
    throw err;
  }
  if (noSku || noDate || noValues)
    warnings.push(`Воронка Ozon: пропущены строки. Не найден товар — ${noSku}, дата — ${noDate}, числовые показатели — ${noValues}.`);
  return [...rows.values()];
}

// Суммы у Ozon приходят то числом/строкой, то объектом {amount, currency}.
const amt = (v) => (v && typeof v === "object" ? num(v.amount) : num(v));

export async function realizationMonth(post, period, resolve, fetchFile, log = () => {}) {
  const [year, month] = period.split("-").map(Number);
  if (period < "2026-11") {
    const report = await post("/v2/finance/realization", { year, month });
    return realizationRows(report?.result?.rows ?? report?.rows, period, resolve);
  }
  const path = "/v1/report/finance/realization/";
  const request = async (endpoint, body) => {
    try { return await post(path + endpoint, body); }
    catch(e) { throw Error("Отчёт Ozon " + endpoint + ": HTTP " + (e.status || "—")); }
  };
  const start = period + "-01";
  const end = new Date(Date.UTC(year,month,0)).toISOString().slice(0,10);
  const result = await request("list", { from:start,to:end,limit:100,offset:0 });
  const list = result.result ?? result;
  const docs = Array.isArray(list) ? list : list.reports ?? list.items ?? list.report_numbers ?? list.numbers;
  if (!Array.isArray(docs) || list.has_next || list.has_more || docs.length >= 100) throw Error("Неполный список реализации");
  const seen = new Set();
  const rows = [];
  for (const doc of docs) {
    const number = doc.report_number ?? doc.number ?? (typeof doc === "object" ? null : doc);
    if (!number) throw Error("Отсутствует номер");
    if (seen.has(number)) continue;
    seen.add(number);
    const created = await request("number/create",{report_number:number,number});
    const code = created.result?.code ?? created.code;
    if (!code) throw Error("Нет идентификатора отчёта");
    for (let i=0; i<10; i++) {
      await sleep(3000);
      const res = await post("/v1/report/info", {code});
      const info = res.result ?? res;
      if (!info.file && i < 9 && ["waiting","processing"].includes(info.status)) continue;
      if (!info.file) throw Error("Отчёт не готов");
      const data = await readOzonReportFile(fetchFile, info.file);
      if (data.startsWith("PK")) throw Error("Реализация в формате XLSX");
      if (!/^[\s]*[\[{]/.test(data)) {
        rows.push(...realizationCsv(data,log));
        break;
      }
      const parsed = JSON.parse(data);
      const lines = parsed.result?.rows ?? parsed.rows ?? parsed;
      if (!Array.isArray(lines)) throw Error("Нет строк реализации");
      rows.push(...lines);
      break;
    }
  }
  return realizationRows(rows,period,resolve);
}

export function realizationCsv(data) {
  const [header,...body] = parseCsv(data);
  const fields = header.map(s => s.toLowerCase().replace(/[^a-z0-9]/g,""));
  const find = name => fields.findIndex(f=>f.endsWith(name));
  const sku=find("sku"), price=find("sellerpriceperinstance"), ratio=find("commissionratio");
  const columns = ["deliverycommission","returncommission"].map(prefix =>
    Object.fromEntries(["amount","quantity","bank_coinvestment","pick_up_point_coinvestment","stars"].map(k =>
      [k,find(prefix+k.replaceAll("_",""))])));
  if (sku<0 || price<0 || columns.some(c=>c.amount<0 || c.quantity<0))
    throw Error("Не определены колонки реализации");
  return body.filter(row=>row.some(s=>s.trim())).map(row=>{
    const n=i=>{
      const value = row[i]?.trim().replace(/\s/g,"").replace(",",".");
      if (!value || value==="null") return 0;
      if (!Number.isFinite(Number(value))) throw Error("Некорректная сумма реализации");
      return Number(value);
    };
    if (!/^\d+$/.test(row[sku]?.trim())) throw Error("Не определён SKU реализации");
    const [delivery_commission,return_commission] = columns.map(c=>
      Object.fromEntries(Object.entries(c).map(([field,i])=>[field,n(i)])));
    return {item:{sku:row[sku].trim()},seller_price_per_instance:n(price),commission_ratio:n(ratio),
      delivery_commission,return_commission};
  });
}

export function realizationRows(rows, month, resolve) {
  const byProduct = new Map(), invalid = new Set();
  for (const row of rows || []) {
    if (!row.item?.sku) continue;
    const pid = resolve(String(row.item.sku));
    const seller = amt(row.seller_price_per_instance);
    const item = byProduct.get(pid) || { sales: 0, base: 0, fees: new Map() };
    for (const [part, sign] of [[row.delivery_commission, 1], [row.return_commission, -1]]) {
      if (!part || !amt(part.quantity)) continue;
      const qty = Math.abs(amt(part.quantity));
      if (!(seller > 0) || part.amount == null) { invalid.add(pid); continue; }
      item.sales += sign * seller * qty;
      item.base += sign * (Math.abs(amt(part.amount)) + Math.abs(amt(part.bank_coinvestment)) +
        Math.abs(amt(part.pick_up_point_coinvestment)) + Math.abs(amt(part.stars)));
      const rate = amt(row.commission_ratio);
      if (sign > 0 && rate > 0 && rate < 1) {
        const key = Math.round(seller * 100);
        const fee = item.fees.get(key) || [0,0];
        fee[0] += qty * rate;
        fee[1] += qty;
        item.fees.set(key, fee);
      }
    }
    byProduct.set(pid,item);
  }
  return [...byProduct].filter(([pid,x]) => !invalid.has(pid) && x.sales > 0 && x.base > 0)
    .map(([pid,x]) => [month,pid,x.base / x.sales,Object.fromEntries([...x.fees].map(([p,[s,n]]) => [p,s/n]))]);
}

// Одно начисление Ozon → суммы по статьям. Ozon отдаёт расходы со знаком «−», мы храним их положительными.
export function addOzonAccrual(fin, a, pid, star = "*", orderFin, serviceTypes = new Set(), orderAds, offsets, review) {
  const d = String(a.date).slice(0, 10);
  const total = amt(a.total_amount);
  let mapped = 0;
  let reclassified = 0;
  // В отчёте по дням номер отправления может стоять на уровне начисления.
  // Для ITEM и других категорий unit_number относится к услуге.
  const ref = a.accrued_category === "POSTING"
    ? [a.posting?.posting_number, a.posting?.number, a.posting_number, a.unit_number, a.posting?.unit_number]
        .map((v) => String(v ?? "").trim()).find(Boolean) : null;
  const put = (id, bucket, amount) => {
    mapped += amount;
    const v = { [F.pay]: amount };
    if (bucket === F.comp) v[F.comp] = amount; else v[bucket] = -amount;
    fin.add(d, id, v);
    if (bucket === F.acq && ref) orderFin?.recordAcquiring?.(ref,id,d,-amount);
    if (bucket === F.logi) orderFin?.charge(ref, id, d, v);
  };
  const putService = (id, s, posting = false, item) => {
    const type = Number(s.type_id);
    const amount = amt(s.accrued);
    if (orderAds?.types.has(type)) {
      orderAds.add(d, id, -amount);
      put(id, F.ads, amount);
      return;
    }
    const bucket = bucketOf(type);
    const field=serviceTypes.has(type) || (!posting && bucket === F.logi) ? F.serviceLogi : bucket;
    if(review && [F.logi,F.acq,F.stor,F.acc,F.pen,F.serviceLogi].includes(field)){
      let linked=ref;
      if(a.accrued_category==="ITEM"){
        const refs=new Set([s.posting_number,item?.posting_number,a.item_fees?.posting_number,
          a.posting_number,a.posting?.posting_number].map(v=>String(v??"").trim()).filter(Boolean));
        const unit=String(a.unit_number??"").trim();
        if(orderFin?.orders?.has(JSON.stringify([unit,id])))refs.add(unit);
        linked=refs.size===1?[...refs][0]:null;
      }
      review.service(d,id,type,-amount,a.accrued_category,linked,orderFin,field);
    }
    put(id,field,amount);
  };
  if (a.accrued_category === "POSTING" && a.posting) {
    for (const p of a.posting.products || []) {
      const id = p.sku ? pid(String(p.sku)) : star;
      const c = p.commission;
      if (c?.sale_amount != null || c?.seller_price != null) {
        const sale = amt(c.sale_amount ?? c.seller_price);
        const comm = amt(c.commission ?? c.sale_commission); // отрицательная
        const q = Math.abs(num(p.quantity)) || 1;
        const v = { [F.rev]: sale, [sale >= 0 ? F.sold : F.ret]: q, [F.comm]: -comm, [F.pay]: sale + comm };
        fin.add(d, id, v);
        if (c.commission == null && c.sale_commission == null) delete v[F.comm];
        const ratio = Math.abs(amt(c.commission_ratio ?? c.commission_percent));
        const rate = ratio > 1 ? ratio / 100 : ratio;
        // В новом формате sale_commission может быть null. Баллы и софинансирование
        // входят в выплату и при комиссии из поля commission. Суммы уже за всю строку.
        const payout = c.sale_price != null && Number.isFinite(v[F.comm])
          ? amt(c.sale_price) + amt(c.commission ?? c.sale_commission) + amt(c.bonus) + amt(c.coinvestment)
          : Number.isFinite(v[F.comm]) ? sale + comm : null;
        // Пара сумм за всю строку. Баллы продавца не включаем в оплату покупателя.
        const paid=amt(c.sale_price), co=amt(c.coinvestment);
        const seller=amt(c.seller_price);
        orderFin?.ozonSale(ref, id, d, v, rate, payout, {paid,co,seller});
        if (Number.isFinite(payout)) reclassified += payout - (sale + comm);
        mapped += sale + comm;
      }
      for (const s of p.delivery?.services || []) putService(id, s, true);
    }
  } else if (a.accrued_category === "ITEM" && a.item_fees) {
    for (const it of a.item_fees.fees || []) {
      const id = it.sku ? pid(String(it.sku)) : star;
      for (const f of it.fees || []) putService(id, f, false, it);
    }
  } else if (a.non_item_fee) {
    putService(star, a.non_item_fee);
  }
  // Всё, что не разложилось по статьям (например, грузоместа), — в «прочие» по магазину, чтобы итог сходился.
  const rest = total - mapped;
  // В отчёте по заказам скидка уже учтена в комиссии. Убираем её из прочих
  // только при совпадении всей выплаты по отправлению с точностью до копейки.
  if (ref && !a.container_fees && Math.abs(rest)>0.009 && Math.abs(rest-reclassified)<0.005)
    offsets?.add(d,star,{2:rest});
  if (Math.abs(rest) > 0.009) put(star, a.accrued_category === "CONTAINER" || a.container_fees ? F.serviceLogi : F.pen, rest);
}


export async function readOzonCharges(post,store,resolve,orderFin,from,to,warnings) {
  const fin = finAgg();
  const review=new OzonReview();
  const serviceTypes = new Set();
  const orderAdTypes = new Set();
  const orderAdSpend = new Agg(1);
  const offsets = new Agg(1);
  const orderAds = { types: orderAdTypes, add: (date, id, spend) => orderAdSpend.add(date, id, { 2: spend }) };
  try {
    const res = await post("/v1/finance/accrual/types", {});
    const types = res?.accrual_types ?? res?.result?.accrual_types ?? res?.types ?? res?.result?.types ?? res?.result ?? [];
    for (const type of Array.isArray(types) ? types : []) {
      const name = type.name ?? type.type_name ?? "";
      const id = Number(type.id ?? type.type_id);
      review.names.set(id,String(name).slice(0,120));
      if (/кросс|непредвид|между склад|вывоз|cross.?dock/i.test(name)) serviceTypes.add(id);
      if (/оплата за заказ|продвижение за заказ|pay.?per.?order/i.test(name)) orderAdTypes.add(id);
    }
  } catch (e) { warnings.push(`Справочник начислений Ozon: ${e.message}`); }
  const days = eachDay(from,to);
  for (const d of days) {
    let last = "";
    for (let guard = 0; guard < 500; guard++) {
      const res = await post("/v1/finance/accrual/by-day", { date: d, last_id: last });
      const page = res?.result ?? res;
      if (!Array.isArray(page?.accruals)) throw new Error("Не удалось прочитать начисления Ozon за " + d);
      for (const a of page.accruals) addOzonAccrual(fin, a, resolve, "*" + store.id, orderFin, serviceTypes, orderAds, offsets, review);
      const next = page.last_id || "";
      if (next && (next === last || guard === 499)) throw new Error("Неполная загрузка начислений Ozon за " + d);
      last = next;
      if (!last) break;
    }

  }
  return {fin,offsets,orderAdSpend,review};
}
