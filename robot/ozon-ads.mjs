import { daysAgo } from "./lib.mjs";
import reports from "../rnp-data.js";

const HOST = "https://api-performance.ozon.ru";
const PLACEMENT_GROUPS = new Map([
  ["PLACEMENT_TOP_PROMOTION", "searchAd"],
  ["PLACEMENT_PDP", "placement"],
  ["PLACEMENT_SEARCH_AND_CATEGORY", "combinedAd"]
]);

export async function dailyAds(http, headers, store, now) {
  const from = daysAgo(2,now), to = daysAgo(0,now);
  const response = await http(HOST + "/api/client/statistics/daily/json?dateFrom="+from+"&dateTo="+to, {headers});
  if (!Array.isArray(response?.rows)) throw Error("Нет отчёта Performance");
  const totals=new Map(), seen=new Set();
  for (const row of response.rows) {
    const day=reports.reportDay(row.date), id=day+"|"+row.id;
    if (!day || day<from || day>to || !row.id || seen.has(id)) continue;
    seen.add(id);
    const total=totals.get(day) || {perfSpend:0,perfViews:0,perfClicks:0,perfOrders:0};
    for (const [k,v] of Object.entries({perfSpend:"moneySpent",perfViews:"views",perfClicks:"clicks",perfOrders:"orders"})) {
      const n=Number(String(row[v]??"").trim().replace(",","."));
      if (!Number.isFinite(n) || !String(row[v]??"").trim()) {
        if(k==="perfSpend") throw Error("Неизвестный расход");
        total[k]=null;
      } else if (total[k]!=null) total[k]+=n;
    }
    totals.set(day,total);
  }
  return [...totals].map(([day,t])=>[day,"*"+store,{...t,perfSpend:Math.round(t.perfSpend*100)/100}]);
}

export async function ozonAdStats(http, resolve, { clientId, clientSecret }, now, daily) {
  const token = await http(HOST + "/api/client/token", { method: "POST", body: {
    client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials"
  } });
  if (!token?.access_token) throw new Error("Ozon не выдал доступ к Performance API");
  const headers = { Authorization: "Bearer " + token.access_token };
  if (daily) await daily(headers);
  const campaigns = new Map();
  const pageSize = 100;
  for (let page = 1; ; page++) {
    const response = await http(HOST + `/api/client/campaign?advObjectType=SKU&page=${page}&pageSize=${pageSize}`, { headers });
    if (!Array.isArray(response?.list)) throw new Error("не удалось прочитать список рекламных кампаний");
    for (const campaign of response.list) {
      if (!campaign.id || ["CAMPAIGN_STATE_MODERATION_DRAFT", "CAMPAIGN_STATE_PLANNED"].includes(campaign.state)) continue;
      if (reports.reportDay(campaign.toDate) && campaign.toDate.slice(0, 10) < daysAgo(1, now)) continue;
      campaigns.set(String(campaign.id), campaign.placement);
    }
    if (response.list.length < pageSize) break;
    if (page >= 100) throw new Error("превышено число страниц рекламных кампаний");
  }
  const dateFrom = daysAgo(1, now), dateTo = daysAgo(0, now);
  const ids = [...campaigns.keys()], rows = new Map(), seen = new Set();
  for (let i = 0; i < ids.length; i += 50) {
    const response = await http(HOST + "/api/client/statistics/products/sku", { method: "POST", headers, body: {
      campaignIds: ids.slice(i, i + 50), dateFrom, dateTo
    } });
    if (!Array.isArray(response?.rows)) throw new Error("не удалось прочитать статистику рекламных кампаний");
    for (const item of response.rows) {
      const sku = String(item.sku ?? ""), id = resolve(sku);
      const date = reports.reportDay(item.date);
      const campaign = String(item.campaignId);
      if (!id || !date || date < dateFrom || date > dateTo || !campaigns.has(campaign)) continue;
      const itemDay = date + "|" + sku + "|" + campaign;
      if (seen.has(itemDay)) continue;
      seen.add(itemDay);
      const placements = [campaigns.get(campaign)].flat().filter(Boolean);
      const placement = placements.length === 1 ? placements[0] : null;
      const group = PLACEMENT_GROUPS.get(placement);
      const idDay = date + "|" + id;
      const row = rows.get(idDay) || [date, id, {}];
      for (const [source, name] of [["views", "Views"], ["clicks", "Clicks"], ["expense", "Spend"]]) {
        const value = item[source];
        const number = typeof value === "string" && value.trim() ? Number(value.trim().replace(",", ".")) : value;
        if (!Number.isFinite(number)) continue;
        for (const prefix of group ? ["ozonClickAd", group] : ["ozonClickAd"]) {
          const field = prefix + name;
          row[2][field] = (row[2][field] ?? 0) + number;
        }
      }
      if (Object.keys(row[2]).length) rows.set(idDay, row);
    }
  }
  return [...rows.values()];
}

// Храним только расход за день по SKU. Номера заказов в данные приложения не попадают.
export async function paidOrderStats(http,headers,store,resolve,now,days=2,wait=ms=>new Promise(r=>setTimeout(r,ms))) {
  const from=daysAgo(days,now), to=daysAgo(0,now);
  const api=(path,body)=>http(HOST+"/api/client/"+path,{headers,tries:2,...(body?{method:"POST",body}:{})});
  const result=await api("statistic/orders/generate/json",{from:from+"T00:00:00+03:00",to:to+"T23:59:59+03:00"});
  const uuid=result?.UUID;
  if(!/^[a-z0-9-]+$/i.test(uuid||""))throw Error("Нет номера отчёта");
  for(let i=0;i<10;i++){
    await wait(3000);
    const status=await api("statistics/"+uuid);
    if(status?.state==="ERROR")break;
    if(status?.state!=="OK")continue;
    const report=await api("statistics/report?UUID="+uuid);
    if(!Array.isArray(report?.rows))break;
    const amounts=new Map(), stamp=now.getTime();
    for(const row of report.rows) {
      const d=reports.reportDay(row.date);
      if(!d||d<from||d>to)continue;
      const pid=resolve(String(row.sku),row.offerId);
      const n=Number(String(row.moneySpent??"").replace(/\s/g,"").replace(",","."));
      if(!pid||!Number.isFinite(n)||n<=0)continue;
      const k=d+"|"+pid;
      amounts.set(k,(amounts.get(k)||0)+Math.round(n*100));
    }
    const rows=[];
    for(let i=0;i<=days;i++)rows.push([daysAgo(i,now),"*"+store,{paidOrderBatch:stamp}]);
    for(const [k,n] of amounts)rows.push([k.slice(0,10),k.slice(11),{perfOrderSpend:n/100,perfOrderBatch:stamp}]);
    return rows;
  }
  throw Error("Нет детализации оплаты за заказ");
}
