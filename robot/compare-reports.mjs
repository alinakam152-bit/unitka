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
    const attrs = new Set(), pricing = new Set();
    for (const d of dates) {
      const page = await http("https://api-seller.ozon.ru/v1/finance/accrual/by-day",{method:"POST",headers,body:{date:d,last_id:""}});
      for (const a of (page.result??page).accruals || []) for(const p of a.posting?.products || []) {
        const c=p.commission;
        if(!c)continue;
        for(const k of Object.keys(c)) if(/^[a-z_]{1,48}$/.test(k)) attrs.add(k);
        const val=x=>num(x?.amount??x);
        for(const [k,v] of Object.entries(c)) if(/^[a-z_]+$/.test(k))
          attrs.add(k+":"+(v===null?"null":typeof v==="object"?Object.keys(v).filter(t=>/^[a-z_]+$/.test(t)).join("+"):typeof v));
        if(val(c.seller_price)>0 && val(c.sale_amount)>0) {
          const gap=val(c.seller_price)-val(c.sale_amount);
          const bonus=val(c.bonus), coin=val(c.coinvestment);
          if (gap>0) pricing.add(Math.abs(gap-bonus)<0.02?"скидка=баллы":
            Math.abs(gap-bonus-coin)<0.02?"скидка=баллы+софинансирование":"другая скидка");
          if (val(c.commission)<0) pricing.add("удержание");
        }
        const rate=val(c.commission_ratio??c.commission_percent);
        pricing.add(rate>0?"есть ставка":"без ставки");
        if(c.sale_amount!=null && c.seller_price!=null) pricing.add("цены "+compare(val(c.sale_amount),val(c.seller_price)));
        if(c.commission!=null && c.sale_commission!=null) pricing.add("комиссии "+compare(val(c.commission),val(c.sale_commission)));
        for(const k of ["bonus","coinvestment","seller_price","sale_price","sale_amount","commission","sale_commission"])
          if(val(c[k]))pricing.add(k);
      }
    }
    log("Ozon поля "+[...attrs].join(",")+" признаки "+[...pricing].join(","));
  };
  await Promise.all(stores.map(async st=>{
    try { if(st.mp==="wb") await wb(st); else if(st.mp==="ozon") await oz(st); }
    catch(e){log(st.mp+" ошибка сверки "+(e.status||"формат"));process.exitCode=1;}
  }));
}
