import {mergePlacement} from "./placement.mjs";
import {syncCancellations} from "./ozon-review.mjs";
// Ночной робот Юнитки.
//   node robot/run.mjs            — настоящие данные: ключи берутся из переменных окружения (GitHub Secrets)
//   node robot/run.mjs --demo     — выдуманный магазин (подменный API), пишет demo-data.js
//   node robot/run.mjs --json x   — дополнительно сохранить расшифрованный JSON (только для проверки на своём компьютере)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WbAcquiring } from "./wb-acquiring.mjs";
import { F, day, daysAgo, makeHttp } from "./lib.mjs";
import reports from "../rnp-data.js";
import { collectWB } from "./wb.mjs";
import { collectOzon, realizationMonth } from "./ozon.mjs";
import { collectRecentOrders, isOrderError, ORDER_FIELDS } from "./recent-orders.mjs";
import { encrypt, decrypt } from "./crypto.mjs";
const { indexRnpRows } = reports;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const DEMO = args.includes("--demo");
const ORDERS_ONLY = args.includes("--orders-only");
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;
export const DEMO_PHRASE = "демо юнитка выдуманные товары";

const log = (...a) => console.log(...a);

async function main() {
  const now = new Date();
  let stores, env, fetchImpl, pause;
  if (DEMO) {
    const mock = await import("./mock.mjs");
    stores = mock.DEMO_STORES; env = mock.DEMO_ENV; fetchImpl = mock.mockFetch(now); pause = 0;
  } else {
    stores = JSON.parse(readFileSync(join(ROOT, "robot/stores.json"), "utf8")).stores;
    env = process.env; fetchImpl = globalThis.fetch; pause = 61000;
  }
  const phrase = DEMO ? DEMO_PHRASE : env.UNITKA_PHRASE;
  if (!phrase) throw new Error("Нет фразы-расшифровки: задайте секрет UNITKA_PHRASE");
  // Проверяем длину сразу, чтобы не собирать данные зря (шифрование требует от 12 символов)
  if (phrase.length < 12) throw new Error(`Фраза в секрете UNITKA_PHRASE слишком короткая: ${phrase.length} симв., нужно от 12 (4–5 слов через пробел)`);

  // Прошлые данные — чтобы при сбое одного магазина не потерять его цифры
  const encPath = join(ROOT, "data.enc");
  let prev = null;
  if (!DEMO && existsSync(encPath)) {
    try { prev = await decrypt(readFileSync(encPath, "utf8"), phrase); } catch { log("Прошлый data.enc не расшифровался — начинаю с нуля"); }
  }

  const http = makeHttp(fetchImpl, log);
  if(args.includes("--wb-services")){
    if(!prev)throw Error("Нет предыдущего снимка");
    const {wbServices,wbDailyFees,wbAdHistory}=await import("./wb-services.mjs");
    const month=env.WB_SERVICES;
    if(!month || month>=day(now).slice(0,7))throw Error("Нужен завершённый месяц");
    for(const st of stores.filter(s=>s.mp==="wb")){
      const auth={Authorization:env[st.token]};
      const prior=prev.wbServices?.[st.id+"|"+month];
      const orderedFees={through:[daysAgo(1,now),daysAgo(-59,new Date(month+"-01T00:00:00Z"))].sort()[0]};
      if(prior?.daily && prior.previousWeek && prior.adHistory && !prior.orderedFees?.transferCheck && !prior.dailyError){
        const acquiring=new WbAcquiring();
        const dates=[];
        const batch={...orderedFees,acquiring,store:st.id};
        const daily=await wbDailyFees(http,auth,month,undefined,dates,batch);
        orderedFees.rows=batch.rows;
        const moves=acquiring.transfers(prev.fin,prev.orders,F.acq);
        if(!moves.length)throw Error("Не удалось сверить суммы эквайринга");
        prev.wbTransfers=(prev.wbTransfers||[]).filter(([date,pid])=>!pid.startsWith(st.id+":") || date<month+"-01" || date>orderedFees.through).concat(moves);
        orderedFees.transferCheck=true;
        if(!orderedFees.rows.length)throw Error("Нет начислений с датой заказа");
        Object.assign(prior,{daily,promotionDays:dates,orderedFees});
        log("Сверены даты заказов WB");
        continue;
      }
      const addWeek=prior?.month===month && prior.adHistory && prior.daily && prior.promotionDays && !prior.previousWeek && !prior.dailyError && !prior.adHistoryError && !prior.storageError && !prior.acceptanceError;
      if(addWeek){
        prior.previousWeek=await wbAdHistory(http,auth,month,true);
        log("Получены списания WB перед началом месяца");
        continue;
      }
      // При первом добавлении календаря не запрашиваем повторно успешные отчёты за закрытый месяц.
      const reuse=prior?.month===month && prior.storage && prior.acceptance && !prior.storageError && !prior.acceptanceError && !prior.promotionDays;
      const report=reuse?{month,storage:prior.storage,acceptance:prior.acceptance,servicesAt:prior.checked}:await wbServices(http,auth,month,undefined,prior);
      try {
        report.adHistory=await wbAdHistory(http,auth,month);
        log("История списаний WB получена");
      } catch(e) {log("Нет истории списаний WB "+(Number(e.status)||"проверить формат"));}
      if(prior?.previousWeek)report.previousWeek=prior.previousWeek;
      else {
        await new Promise(resolve=>setTimeout(resolve,1100));
        try { report.previousWeek=await wbAdHistory(http,auth,month,true); }
        catch {log("Нет списаний перед началом месяца");}
      }
      const dates=[];
      try {
        report.daily=await wbDailyFees(http,auth,month,undefined,dates,orderedFees);
        if(orderedFees.rows.length)report.orderedFees=orderedFees;
        report.promotionDays=dates;
        log("Дневная детализация получена");
      } catch(e) {log("Нет дневной детализации "+(Number(e.status)||"проверить формат"));}
      for(const name of ["storage","acceptance"]) log(name+(report[name]?" получено":" недоступно "+report[name+"Error"]));
      if(!report.storage && !report.acceptance)throw Error("Нет отчётов WB");
      prev.wbServices??={};
      const key=st.id+"|"+month;
      const old=prev.wbServices[key];
      for(const name of ["storage","acceptance"])if(!report[name] && old?.[name])report[name]=old[name];
      if(!report.daily && old?.daily){
        report.daily=old.daily;
        report.dailyError=true;
        if(old.promotionDays)report.promotionDays=old.promotionDays;
        if(old.orderedFees)report.orderedFees=old.orderedFees;
      }
      if(!report.adHistory && old?.adHistory){report.adHistory=old.adHistory;report.adHistoryError=true;}
      prev.wbServices[key]={...report,checked:now.toISOString()};
    }
    prev.servicesGeneratedAt=now.toISOString();
    writeFileSync(encPath,await encrypt(prev,phrase));
    return;
  }
  if (args.includes("--check-orders")) {
    if (!prev) throw Error("Нет снимка для сверки");
    const { compareReports } = await import("./compare-reports.mjs");
    await compareReports(prev,stores,env,http,log,now);
    return;
  }
  function mergeMonths(data, rows) {
    const history = new Map((data.orderMonths || []).map(r => [r[0] + "|" + r[1], r]));
    for (const r of rows || []) history.set(r[0] + "|" + r[1], r);
    data.orderMonths = [...history.values()].filter(r => r[0] >= daysAgo(125, now).slice(0,7));
  }
  if (args.includes("--realization-only")) {
    if (!prev) throw Error("Сначала нужен полный сбор");
    const month = day(new Date(Date.parse(day(now).slice(0,7) + "-01") - 86400000)).slice(0,7);
    for (const st of stores.filter(s => s.mp === "ozon")) {
      const headers = { "Client-Id": env[st.clientId], "Api-Key": env[st.apiKey] };
      const post = (path, body) => http("https://api-seller.ozon.ru" + path, { method:"POST", headers, body });
      const skus = new Map(prev.products.filter(p=>p.store===st.id).map(p=>[String(p.sku),p.pid]));
      const rows = await realizationMonth(post, month, sku=>skus.get(sku) || st.id+":"+sku, fetchImpl, log);
      if (!rows.length) throw Error("Нет подтверждённых строк за последний закрытый месяц");
      mergeMonths(prev, rows);
    }
    prev.generatedAt = now.toISOString();
    writeFileSync(encPath, await encrypt(prev, phrase));
    return;
  }
  if (args.includes("--wb-links")) {
    if(!prev) throw Error("Сначала нужен полный сбор");
    for(const st of stores.filter(s=>s.mp==="wb")) {
      const part=await collectWB(st,env[st.token],{http,log,now,pause,linkedOnly:true});
      if(part.warnings.some(w=>w.startsWith("Лента заказов"))) throw Error("Лента WB не обновилась");
      const meta=prev.stores.find(s=>s.id===st.id);
      for (const field of [...ORDER_FIELDS,"wbDeliveryCheck","orderEvidence","orderFinFbo","orderFinFbs","orderAverages"]) {
        const idx=field==="orderAverages"?0:1;
        prev[field]=(prev[field]||[]).filter(r=>!r[idx].startsWith(st.id+":")).concat(part[field]||[]);
      }
      const known=new Set(prev.products.map(p=>p.pid));
      prev.products.push(...part.products.filter(p=>!known.has(p.pid)));
      meta.ordersUpdatedAt=now.toISOString();
      meta.orderFrom=part.orderFrom;
    }
    prev.generatedAt=now.toISOString();
    writeFileSync(encPath,await encrypt(prev,phrase));
    return;
  }
  if (args.includes("--ozon-links")) {
    if (!prev) throw new Error("Сначала нужен полный сбор");
    for (const st of stores.filter(s => s.mp === "ozon")) {
      const meta = prev.stores.find(s => s.id === st.id);
      if (!meta?.ordersUpdatedAt || !env[st.clientId] || !env[st.apiKey]) throw new Error("Нет исходных данных Ozon");
      // Проверяем отмены в том же окне, что и начисления.
      const snapshot = new Date(meta.ordersUpdatedAt);
      const part = await collectOzon(st, env[st.clientId], env[st.apiKey],
        { http, log, now: snapshot, linkedOnly: true, finDays: 60 });
      if (part.orderWarnings.length || !part.orders.length || !(part.orderFinFbo.length + part.orderFinFbs.length))
        throw new Error("Не удалось пересчитать начисления Ozon полностью");
      const changed=syncCancellations(prev,part,st.id,ORDER_FIELDS,day(snapshot));
      log(changed?"Уточнены отмены Ozon":"Без изменений отмен Ozon");
      if(part.ozonReturns)prev.ozonReturns=(prev.ozonReturns||[]).filter(r=>!r[1].startsWith(st.id+":")).concat(part.ozonReturns);
      if(part.ozonMoves)prev.ozonMoves=(prev.ozonMoves||[]).filter(r=>!r[1].startsWith(st.id+":") || r[0]<part.finFrom).concat(part.ozonMoves);
      prev.ozonReview=(prev.ozonReview||[]).filter(r=>!(r[1].startsWith(st.id+":") || r[1]==="*"+st.id) || r[0]<part.finFrom).concat(part.ozonReview||[]);
      meta.ozonReviewAt=now.toISOString();
      prev.ozonTransfers=(prev.ozonTransfers||[]).filter(r=>!r[1].startsWith(st.id+":") || r[0]<part.finFrom).concat(part.ozonTransfers||[]);
      log(part.ozonTransfers?.length?"Эквайринг связан с отправлениями Ozon":"Нет переносов эквайринга Ozon");
      prev.orderOffsets=(prev.orderOffsets || []).filter(r=>r[1]!=="*"+st.id || r[0]<part.finFrom).concat(part.orderOffsets || []);
      for (const field of ["orderEvidence", "orderFinFbo", "orderFinFbs", "orderAverages"]) {
        const index = field === "orderAverages" ? 0 : 1;
        prev[field] = (prev[field] || []).filter(r => !r[index].startsWith(st.id + ":")).concat(part[field]);
      }
    }
    prev.generatedAt = now.toISOString();
    writeFileSync(encPath, await encrypt(prev, phrase));
    log("Связанные начисления Ozon обновлены");
    return;
  }
  if (ORDERS_ONLY) {
    if (!prev) throw new Error("Для дневного обновления нужен файл после полного сбора");
    // Резервный запуск не повторяет недавно собранные заказы.
    if (args.includes("--if-stale") && prev.stores.length && prev.stores.every(s => {
      const age = now.getTime() - Date.parse(s.ordersUpdatedAt || s.updatedAt);
      return age >= 0 && age < 15 * 60 * 1000;
    })) {
      log("Заказы всех магазинов свежее 15 минут, резервный сбор не нужен");
      return;
    }
    await collectRecentOrders(prev, stores, { http, log, now, pause, env });
    writeFileSync(encPath, await encrypt(prev, phrase));
    log("Обновлены заказы в data.enc");
    return;
  }
  const data = { v: 1, generatedAt: now.toISOString(), demo: DEMO, stores: [], products: [], stocks: {}, orders: [], ordersFbs: [], ordH: [], orderPrices: [], orderFinFbo: [], orderFinFbs: [], orderAverages: [], fin: [], ads: [], funnel: [], orderReport: [], stockHistory: [] };
  if(prev?.wbServices)data.wbServices=prev.wbServices;
  const oldest = daysAgo(90, now);
  mergeMonths(data, prev?.orderMonths);
  const snapshotDate = day(now);
  const history = (rows) => indexRnpRows((rows || []).filter((row) => row[0] >= oldest));
  const stockHistory = history(prev?.stockHistory);
  const funnel = history(prev?.funnel);
  const orderReport = history(prev?.orderReport);
  for (const p of prev?.products || []) {
    const s = prev.stocks?.[p.pid];
    const store = prev.stores?.find((entry) => entry.id === p.store);
    if (!s || !store?.updatedAt) continue;
    const date = day(store.updatedAt), row = [date, p.pid, { stock: s.fbo + s.fbs, price: p.price }];
    if (date >= oldest && !stockHistory.has(JSON.stringify(row.slice(0, 2)))) stockHistory.set(JSON.stringify(row.slice(0, 2)), row);
  }

  for (const st of stores) {
    log(`Магазин «${st.name}» (${st.mp})`);
    const meta = { id: st.id, name: st.name, mp: st.mp, ok: false, updatedAt: null, finTo: null, warnings: [], tokenExpires: null };
    let part = null;
    try {
      if (st.mp === "wb") {
        const token = env[st.token];
        if (!token) throw new Error(`нет ключа ${st.token} в Secrets`);
        part = await collectWB(st, token, { http, log, now, pause });
      } else if (st.mp === "ozon") {
        const cid = env[st.clientId], key = env[st.apiKey];
        if (!cid || !key) throw new Error(`нет ключей ${st.clientId} / ${st.apiKey} в Secrets`);
        const prefix = st.apiKey.replace(/_API_KEY$/, "");
        const performance = {
          clientId: env[prefix + "_PERFORMANCE_CLIENT_ID"],
          clientSecret: env[prefix + "_PERFORMANCE_CLIENT_SECRET"]
        };
        part = await collectOzon(st, cid, key, { http, log, performance, fetchFile: fetchImpl, now, pause });
      }
      Object.assign(meta, { ok: true, updatedAt: now.toISOString(), finTo: part.finTo, finFrom: part.finFrom,
        orderFrom: part.orderFrom, warnings: part.warnings, tokenExpires: part.tokenExpires, stockPartial: !!part.stockPartial });
      meta.orderWarnings = part.orderWarnings || [];
      meta.ordersUpdatedAt = now.toISOString();
      if (meta.orderWarnings.some(isOrderError)) {
        const old = prev && takeStore(prev, st.id);
        meta.ordersUpdatedAt = old?.meta.ordersUpdatedAt || old?.meta.updatedAt || null;
        if (old) {
          meta.orderFrom = old.meta.orderFrom;
          for (const field of ORDER_FIELDS) part[field] = old.part[field];
          for (const field of ["orderEvidence", "orderFinFbo", "orderFinFbs", "orderAverages"])
            part[field] = old.part[field];
          const currentIds = new Set(part.products.map((product) => product.pid));
          part.products.push(...old.part.products.filter((product) => !currentIds.has(product.pid) &&
            part.orders.some((row) => row[1] === product.pid)));
        }
      }
    } catch (e) {
      log(`  ОШИБКА: ${e.message}`);
      meta.warnings.push(`Данные не обновились: ${e.message}`);
      const old = prev && takeStore(prev, st.id);
      if (old) {
        part = old.part;
        Object.assign(meta, { updatedAt: old.meta.updatedAt, finTo: old.meta.finTo, finFrom: old.meta.finFrom,
          orderFrom: old.meta.orderFrom, ordersUpdatedAt: old.meta.ordersUpdatedAt || old.meta.updatedAt,
          orderWarnings: [...meta.warnings, ...(old.meta.orderWarnings || [])],
          tokenExpires: old.meta.tokenExpires, stockPartial: old.meta.stockPartial, warnings: [...meta.warnings, ...(old.meta.warnings || [])] });
        meta.warnings.push("Показаны прошлые данные");
      }
    }
    for (const w of meta.warnings) log("  ! " + w);
    if(st.mp==="ozon"&&!DEMO){
      meta.placement=mergePlacement(part?.placement,prev?.stores?.find(s=>s.id===st.id)?.placement);
    }
    data.stores.push(meta);
    if (part) {
      data.products.push(...part.products);
      mergeMonths(data, part.orderMonths);
      Object.assign(data.stocks, part.stocks || {});
      data.fin.push(...part.fin); data.ads.push(...part.ads);
      for (const field of [...ORDER_FIELDS, "orderFinFbo", "orderFinFbs", "orderAverages", "orderEvidence", "orderOffsets","wbTransfers","wbDeliveryCheck","ozonTransfers","ozonReview","ozonMoves","ozonReturns"]) {
        (data[field] ||= []).push(...(part[field] || []));
      }
      for (const [date, id, values] of part.funnel || []) {
        const entry = JSON.stringify([date, id]);
        funnel.set(entry, [date, id, { ...funnel.get(entry)?.[2],
          ...Object.fromEntries(Object.entries(values).filter(([, value]) => Number.isFinite(value))) }]);
      }
      for (const row of part.orderReport || []) {
        const entry = JSON.stringify(row.slice(0, 2));
        if (part.orderReportComplete || !orderReport.has(entry)) orderReport.set(entry, row);
      }
      if (meta.ok && part.stocks) for (const p of part.products) {
        const s = part.stocks[p.pid];
        if (!s) continue;
        const transit = !part.stockPartial && Number.isFinite(s.toClient) ? s.toClient : null;
        const fromClient = !part.stockPartial && Number.isFinite(s.fromClient) ? s.fromClient : null;
        stockHistory.set(JSON.stringify([snapshotDate, p.pid]), [snapshotDate, p.pid, {
          stock: s.fbo + s.fbs, transit, fromClient,
          price: p.price, stockPartial: !!part.stockPartial
        }]);
      }
    }
  }
  data.funnel = [...funnel.values()];
  data.orderReport = [...orderReport.values()];
  data.stockHistory = [...stockHistory.values()];

  const enc = await encrypt(data, phrase);
  if (DEMO) {
    writeFileSync(join(ROOT, "demo-data.js"), `// Выдуманные данные для проверки. Фраза: «${DEMO_PHRASE}».\nwindow.UNITKA_DEMO = ${JSON.stringify(enc)};\nwindow.UNITKA_DEMO_PHRASE = ${JSON.stringify(DEMO_PHRASE)};\n`);
    log(`Готово: demo-data.js (${(enc.length / 1024).toFixed(0)} КБ)`);
  } else {
    writeFileSync(encPath, enc);
    log(`Готово: data.enc (${(enc.length / 1024).toFixed(0)} КБ)`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(data));
  if (!DEMO && data.stores.every((s) => !s.ok)) process.exitCode = 1;
}

function takeStore(prev, id) {
  const meta = prev.stores?.find((s) => s.id === id);
  if (!meta) return null;
  const mine = (pid) => String(pid).startsWith(id + ":") || pid === "*" + id;
  const stocks = {};
  for (const [k, v] of Object.entries(prev.stocks || {})) if (mine(k)) stocks[k] = v;
  return { meta, part: {
    orderFinFbo: (prev.orderFinFbo || []).filter((r) => mine(r[1])),
    orderFinFbs: (prev.orderFinFbs || []).filter((r) => mine(r[1])),
    orderAverages: (prev.orderAverages || []).filter((r) => mine(r[0])),
    ...Object.fromEntries([...ORDER_FIELDS, "orderEvidence","orderOffsets","wbTransfers","wbDeliveryCheck","ozonTransfers","ozonReview","ozonMoves","ozonReturns"].map((field) => [field, (prev[field] || []).filter((r) => mine(r[1]))])),
    products: (prev.products || []).filter((p) => p.store === id), stocks,
    fin: (prev.fin || []).filter((r) => mine(r[1])), ads: (prev.ads || []).filter((r) => mine(r[1]))
  } };
}

main().catch((e) => { console.error("Робот остановился:", e.message); process.exit(1); });
