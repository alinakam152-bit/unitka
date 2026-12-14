import { dailyAds, ozonAdStats, paidOrderStats } from "./ozon-ads.mjs";
import { day, daysAgo } from "./lib.mjs";
import { collectWbOrders } from "./wb.mjs";
import { collectOzonOrders } from "./ozon.mjs";

export const ORDER_FIELDS = ["orders", "ordersFbs", "ordH", "orderPrices", "orderStages", "orderSizes"];
export const isOrderError = (warning) => /^Заказы (?:WB|FB[OS] Ozon):/.test(warning);

export function updateRecentOrders(data, store, part, { orderFrom, through, updatedAt }) {
  for (const field of ORDER_FIELDS) {
    data[field] = (data[field] || []).filter(([date, pid]) =>
      date < orderFrom || date > through || !pid.startsWith(store.id + ":"));
    data[field].push(...part[field]);
  }
  store.orderFrom ||= orderFrom;
  store.ordersUpdatedAt = updatedAt;
  store.orderWarnings = part.warnings || [];
}

export async function collectRecentOrders(data, stores, { http, log, now, pause, env }) {
  const through = day(now), updatedAt = now.toISOString();
  let updated = 0;
  for (const store of data.stores) {
    const config = stores.find((entry) => entry.id === store.id);
    if (!config) continue;
    // Поздние отмены Ozon встречаются и через восемь дней после заказа.
    const orderFrom=daysAgo(store.mp==="ozon"?10:2,now);
    log(`Обновляю заказы «${store.name}» за ${orderFrom} — ${through}`);
    const products = data.products.filter((product) => product.store === store.id);
    const prod = new Map(products.map((product) => [store.mp === "wb" ? Number(product.sku) : String(product.sku), product]));
    const byOffer = new Map();
    for (const product of products) {
      if (product.offerId) byOffer.set(product.offerId, byOffer.has(product.offerId) ? null : product);
    }
    const options = { http, log, now, pause, orderFrom, through, prod, byOffer, recent: true };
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
      if(store.mp==="ozon") {
        const oldDays=new Map(), newDays=new Map(), keep=new Set();
        for(const [d,pid,q] of data.orders||[])if(pid.startsWith(store.id+":") && d>=orderFrom && d<recentFrom)
          oldDays.set(d,(oldDays.get(d)||0)+q);
        for(const [d,,q] of part.orders)newDays.set(d,(newDays.get(d)||0)+q);
        for(const [d,n] of oldDays)if((newDays.get(d)||0)<n)keep.add(d);
        if(keep.size) {
          for(const field of ORDER_FIELDS)part[field]=part[field].filter(([d])=>!keep.has(d))
            .concat((data[field]||[]).filter(([d,pid])=>keep.has(d)&&pid.startsWith(store.id+":")));
          part.warnings.push("Ozon: часть прошлых дней сохранена из предыдущего сбора из-за неполного списка отправлений");
        }
      }
      const currentIds = new Set(products.map((product) => product.pid));
      for (const product of prod.values()) {
        if (!currentIds.has(product.pid)) {
          data.products.push(product);
          currentIds.add(product.pid);
        }
      }
      updateRecentOrders(data, store, part, { orderFrom, through, updatedAt });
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
