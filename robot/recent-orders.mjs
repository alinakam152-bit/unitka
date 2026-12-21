import { dailyAds, ozonAdStats, paidOrderStats } from "./ozon-ads.mjs";
import { OrderFinance } from "./order-fin.mjs";
import { day, daysAgo, finAgg, F, eachDay } from "./lib.mjs";
import { collectWbOrders, readWbCharges, readWbAds } from "./wb.mjs";
import { collectOzonOrders, readOzonCharges } from "./ozon.mjs";

export const ORDER_FIELDS = ["orders", "ordersFbs", "ordH", "orderPrices", "orderStages", "orderSizes", "wbCountCheck"];
export const isOrderError = (warning) => /^Заказы (?:WB|FB[OS] Ozon):/.test(warning);

export function updateRecentOrders(data, store, part, { orderFrom, through, updatedAt, keep=new Set() }) {
  for (const field of ORDER_FIELDS) {
    data[field] = (data[field] || []).filter(([date, pid]) =>
      keep.has(date) || date < orderFrom || date > through || !pid.startsWith(store.id + ":"));
    data[field].push(...(part[field] || []).filter(([d])=>!keep.has(d)));
  }
  store.orderFrom ||= orderFrom;
  store.ordersUpdatedAt = updatedAt;
  store.orderWarnings = part.warnings || [];
}

// Заказ после отмены остаётся в исходном количестве. Новые строки другого
// артикула не подтверждают полноту дня. Храним единый снимок со всеми схемами.
export function incompleteDays(previous=[],current=[],store,from,today) {
  function count(rows) {
    const totals=new Map();
    for(const [d,p,q] of rows) {
      if(d<from || d>=today || !p.startsWith(store+":"))continue;
      const id=d+"|"+p;
      totals.set(id,(totals.get(id)||0)+q);
    }
    return totals;
  }
  const fresh=count(current),keep=new Set();
  for(const [id,n] of count(previous))if((fresh.get(id)||0)<n)keep.add(id.slice(0,10));
  return keep;
}

export async function collectRecentOrders(data, stores, { http, log, now, pause, env }) {
  const through = day(now), updatedAt = now.toISOString();
  let updated = 0;
  for (const store of data.stores) {
    const config = stores.find((entry) => entry.id === store.id);
    if (!config) continue;
    const orderFrom=daysAgo(10,now), orderFin=new OrderFinance();
    log(`Обновляю заказы «${store.name}» за ${orderFrom} — ${through}`);
    const products = data.products.filter((product) => product.store === store.id);
    const prod = new Map(products.map((product) => [store.mp === "wb" ? Number(product.sku) : String(product.sku), product]));
    const byOffer = new Map();
    for (const product of products) {
      if (product.offerId) byOffer.set(product.offerId, byOffer.has(product.offerId) ? null : product);
    }
    const options = { http, log, now, pause, orderFin, orderFrom, through, prod, byOffer, recent: true };
    if(store.mp==="wb" && env[config.token]) await refreshWbAds(data,store,env[config.token],{http,now,pause,log});
    try {
      let part;
      if (store.mp === "wb") {
        if (!env[config.token]) throw new Error("нет доступа к API");
        const warnings=[];
        part = await collectWbOrders(store, env[config.token], {...options, feed:true, warnings});
        part.warnings=warnings;
      } else {
        if (!env[config.clientId] || !env[config.apiKey]) throw new Error("нет доступа к API");
        part = await collectOzonOrders(store, env[config.clientId], env[config.apiKey], options);
      }
      if (part.warnings?.some(isOrderError)) {
        store.orderWarnings = part.warnings;
        store.ordersUpdatedAt ??= store.updatedAt;
        log("  Сохранены предыдущие заказы: API вернул неполные данные");
        continue;
      }
      // Пустой ответ за целый закрытый день при наличии прежних заказов
      // не считаем подтверждением, что их больше нет.
      const recentFrom=daysAgo(2,now);
      const returned=new Set(part.orders.map(r=>r[0]));
      const gap=(data.orders||[]).some(([d,pid,q])=>pid.startsWith(store.id+":") &&
        d>=recentFrom && d<through && q>0 && !returned.has(d));
      if(gap) {
        store.orderWarnings=[`Заказы ${store.mp==="wb"?"WB":"FBO Ozon"}: пропущен день с заказами, оставили прежние данные`];
        store.ordersUpdatedAt ??= store.updatedAt;
        log("  Сохранены предыдущие заказы: в выдаче отсутствует закрытый день");
        continue;
      }
      // Поздняя отмена меняет статус, но заказ остаётся в исходном количестве.
      // Если старый день пришёл частично, сохраняем прежний снимок этого дня.
      const keep=incompleteDays(data.orders,part.orders,store.id,orderFrom,through);
      if(keep.size)part.warnings.push("Неполный список по артикулам. Сохранены предыдущие заказы за "+[...keep].sort().join(", "));
      const currentIds = new Set(products.map((product) => product.pid));
      for (const product of prod.values()) {
        if (!currentIds.has(product.pid)) {
          data.products.push(product);
          currentIds.add(product.pid);
        }
      }
      updateRecentOrders(data, store, part, { orderFrom, through, updatedAt, keep });
      try {
        const to=daysAgo(1,now);
        if(store.mp==="wb") {
          const max=await readWbCharges(http,{Authorization:env[config.token]},store,orderFin,finAgg(),orderFrom,to,pause);
          if(!max)throw Error("Пустой отчёт");
        } else {
          const headers={"Client-Id":env[config.clientId],"Api-Key":env[config.apiKey]};
          const post=(path,body)=>http("https://api-seller.ozon.ru"+path,{method:"POST",headers,body});
          const warnings=[];
          await readOzonCharges(post,store,sku=>prod.get(sku)?.pid??store.id+":"+sku,orderFin,orderFrom,to,warnings);
          if(warnings.length)throw Error("Нет справочника услуг");
        }
        const partial=mergeCharges(data,store.id,orderFin.result(),orderFrom,through,keep);
        store.chargesCheckedAt=updatedAt;
        store.chargesFrom=orderFrom;
        store.chargesTo=to;
        store.chargesWarning=keep.size?"Неполные заказы, оставили прошлые данные за "+[...keep].sort().join(", "):partial?"Часть прежних начислений сохранена до полной сверки":"";
        log(partial?"  Начисления обновлены частично":"  Начисления сверены");
      } catch {
        store.chargesWarning="Начисления не обновились, сохранены предыдущие данные";
        log("  Сохранены предыдущие начисления");
      }
      if (store.mp==="ozon") {
        const prefix=config.apiKey.replace(/_API_KEY$/, "");
        const clientId=env[prefix+"_PERFORMANCE_CLIENT_ID"], clientSecret=env[prefix+"_PERFORMANCE_CLIENT_SECRET"];
        if(clientId && clientSecret) {
          const merge=rows=>{
            const index=new Map((data.funnel||[]).map(r=>[r[0]+"|"+r[1],r]));
            for(const [d,pid,values] of rows) {
              const k=d+"|"+pid;
              index.set(k,[d,pid,{...index.get(k)?.[2],...values}]);
            }
            data.funnel=[...index.values()];
          };
          try {
            const rows=await ozonAdStats(http,sku=>prod.get(String(sku))?.pid,{clientId,clientSecret},now,async headers=>{
              const daily=await dailyAds(http,headers,store.id,now);
              merge(daily);
              try {
                const details=await paidOrderStats(http,headers,store.id,(sku,offer)=>prod.get(sku)?.pid||byOffer.get(offer)?.pid,now,
                  daily.some(([d,id])=>data.funnel.some(r=>r[0]===d&&r[1]===id&&r[2].paidOrderBatch))?2:21);
                merge(details);
                log("  Детализация оплаты за заказ обновлена");
              } catch { log("  Нет детализации оплаты за заказ"); }
              log("  Performance: дней "+daily.length);
            });
            merge(rows);
            store.warnings=(store.warnings||[]).filter(w=>!w.startsWith("Рекламная детализация Ozon")&&!w.includes("суточный отчёт Performance"));
          } catch { store.orderWarnings.push("Не удалось обновить статистику Performance"); }
        }
      }
      updated++;
    } catch (error) {
      store.ordersUpdatedAt ??= store.updatedAt;
      store.orderWarnings = [`Заказы ${store.mp === "wb" ? "WB" : "FBO Ozon"}: ${error.status ? "HTTP " + error.status : "не удалось обновить"}`];
      log("  Сохранены предыдущие заказы: " + store.orderWarnings[0]);
    }
  }
  if (!updated) throw new Error("Заказы не обновились ни в одном магазине. Предыдущий файл сохранён.");
  data.ordersGeneratedAt = updatedAt;
}

// Обновляем комиссию, логистику и подтверждения одним снимком по дню и товару.
// При неполной выдаче не заменяем полученные суммы прогнозом.
export function mergeCharges(data,store,part,from,to,keep=new Set()) {
  const applies=([d,p])=>d>=from&&d<=to&&p.startsWith(store+":");
  const id=([d,p])=>d+"|"+p;
  const blocked=new Set();
  for(const field of ["orderFinFbo","orderFinFbs","orderEvidence"]) {
    const key=r=>id(r)+(field==="orderEvidence"?"|"+r[2]:"");
    const fresh=new Map(part[field].map(r=>[key(r),r]));
    for(const row of data[field]||[]) {
      if(!applies(row))continue;
      const next=fresh.get(key(row));
      const lost=field==="orderEvidence" ? [4,6].some(i=>row[i]>(next?.[i]??0)) :
        !next || row[2]>next[2] || row[7]>next[7];
      if(lost)blocked.add(id(row));
    }
  }
  const replace=r=>applies(r)&&!keep.has(r[0])&&!blocked.has(id(r));
  const result={};
  for(const field of ["orderFinFbo","orderFinFbs","orderEvidence"])
    result[field]=(data[field]||[]).filter(r=>!replace(r)).concat(part[field].filter(replace));
  Object.assign(data,result);
  return Boolean(blocked.size||keep.size);
}



// Заменяем только рекламу за проверенные даты. Остальные статьи и магазины сохраняются.
export async function refreshWbAds(data,store,token,{http,now,pause,log}) {
  const from=daysAgo(10,now), to=day(now);
  try {
    const rows=await readWbAds(store,token,{http,now,pause,finDays:10});
    const mine=r=>r[1].startsWith(store.id+":") && r[0]>=from && r[0]<=to;
    if(rows.some(r=>!mine(r))) throw Error("Дата вне периода");
    const active=new Set(rows.filter(r=>r[2]>0).map(r=>r[0]));
    if((data.ads||[]).some(r=>mine(r)&&r[2]>0&&!active.has(r[0]))) throw Error("Пропали расходы за день");
    const fin=finAgg();
    for(const r of data.fin||[]) if(mine(r)){
      const copy=r.slice();copy[F.ads]=0;
      fin.add(r[0],r[1],Object.fromEntries(copy.slice(2).map((v,i)=>[i+2,v])));
    }
    for(const [d,pid,amount] of rows) if(d<to) fin.add(d,pid,{[F.ads]:amount});
    const updatedFin=(data.fin||[]).filter(r=>!mine(r)).concat(fin.rows()).sort((a,b)=>a[0].localeCompare(b[0]));
    const updatedAds=(data.ads||[]).filter(r=>!mine(r)).concat(rows).sort((a,b)=>a[0].localeCompare(b[0]));
    data.fin=updatedFin;data.ads=updatedAds;
    store.wbAdsDays=eachDay(from,to);
    store.wbAdsAt=now.toISOString();
    store.wbAdsWarning="";
    log("  Реклама WB обновлена по "+to+", текущий день предварительный");
  } catch(e) {
    store.wbAdsWarning="Не обновилась реклама WB"+(e.status?" · HTTP "+e.status:"")+" · сохранён прошлый срез";
    log(store.wbAdsWarning);
  }
}
