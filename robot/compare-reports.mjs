// Только чтение. В открытом журнале — признаки расхождений, без сумм и номеров.
import { day, daysAgo, sleep, num } from "./lib.mjs";
export async function compareReports(prev,stores,env,http,log,now) {
  const dates = [...new Set(env.CHECK_DATES.split(",").map(d=>d.trim()))];
  if (dates.length > 5 || dates.some(d=>!/^\d{4}-\d{2}-\d{2}$/.test(d) || d<daysAgo(59,now) || d>=day(now) ||
      !Number.isFinite(Date.parse(d)) || day(d)!==d)) throw Error("Проверьте даты");
  const compare = (a,b) => a===b ? "равны" : a>b ? "больше" : "меньше";
  const wb = async st=>{
    for (const [i,d] of dates.entries()) {
      if(i) await sleep(61500);
      const rows=await http("https://statistics-api.wildberries.ru/api/v1/supplier/orders?dateFrom="+d+"&flag=1",
        { headers:{ Authorization:env[st.token] } });
      if (!Array.isArray(rows)) throw Error("Нет отчёта WB");
      const old = prev.orders.filter(r=>r[0]===d && r[1].startsWith(st.id+":"));
      const unique=new Set(rows.filter(r=>r.srid).map(r=>r.srid));
      const duplicates=unique.size<rows.filter(r=>r.srid).length;
      const units=old.reduce((s,r)=>s+r[2]-r[4],0);
      const fresh=rows.filter(r=>!r.isCancel);
      const funnel=prev.funnel.filter(([date,pid,m])=>date===d && pid.startsWith(st.id+":") && m.funnelOrders!=null);
      log("WB "+d+" заказы "+compare(rows.length,old.reduce((s,r)=>s+r[2],0))+" после отмен "+compare(fresh.length,units)+
        " дубли "+duplicates+" воронка "+(funnel.length?compare(funnel.reduce((s,r)=>s+r[2].funnelOrders,0),rows.length):"нет"));
    }
  };
  const oz = async st=>{
    const headers={"Client-Id":env[st.clientId],"Api-Key":env[st.apiKey]};
    const bySku=new Map(prev.products.filter(p=>p.store===st.id).map(p=>[String(p.sku),p.pid]));
    const report=new Map((prev.orderMonths||[]).map(([m,id,,fees])=>[m+"|"+id,fees]));
    const val=x=>num(x?.amount??x);
    for(const d of dates) {
      const current=d.slice(0,7);
      const prior=day(new Date(Date.parse(current+"-01")-86400000)).slice(0,7);
      const page = await http("https://api-seller.ozon.ru/v1/finance/accrual/by-day",{method:"POST",headers,body:{date:d,last_id:""}});
      let n=0;
      const scores=new Map(), types=new Set();
      for (const a of (page.result??page).accruals || []) for(const p of a.posting?.products || []) {
        const c=p.commission;
        if(!c || !(val(c.seller_price)>0))continue;
        const id=bySku.get(String(p.sku))??st.id+":"+p.sku;
        const gross=val(c.seller_price), price=Math.round(gross*100/(Math.abs(num(p.quantity))||1));
        const rate=(report.get(current+"|"+id)??report.get(prior+"|"+id))?.[price];
        const sale=val(c.sale_amount), buyer=val(c.sale_price), bonus=val(c.bonus), coin=val(c.coinvestment), fee=-val(c.commission);
        types.add("баллы "+Math.sign(bonus)+" софин "+Math.sign(coin)+" ставка "+Math.sign(val(c.commission_ratio)));
        if(!(rate>0 && rate<1))continue;
        n++;
        const expected=gross*rate;
        for(const [k,v] of Object.entries({net:fee,gap:gross-sale+fee,bonus:fee+bonus,minusBonus:fee-bonus,
          buyer:gross-buyer+fee,afterCoin:gross-sale-coin+fee,buyerCoin:gross-buyer-coin+fee,
          listed:-val(c.sale_commission),full:gross-buyer-bonus-coin+fee})) {
          const s=scores.get(k)||[0,0];
          if (Math.abs(v-expected)<0.02) s[0]++;
          s[1]+=Math.abs(v-expected);
          scores.set(k,s);
        }
      }
      const ranking=[...scores].sort((a,b)=>a[1][1]-b[1][1]).map(([k,[hits]])=>k+(hits===n?"=все":hits>n*0.9?"=более90%":hits>n/2?"=большинство":""));
      log("Сверка комиссии "+d+" "+ranking.join(",")+" "+[...types].join("/"));
    }
  };
  await Promise.all(stores.map(async st=>{
    try { if(st.mp==="wb") await wb(st); else if(st.mp==="ozon") await oz(st); }
    catch(e){log(st.mp+" ошибка сверки "+(e.status||"формат"));process.exitCode=1;}
  }));
}
