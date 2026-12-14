// Поздние отмены принимаем только для того же состава заказов,
// одновременно обновляя разбивку по схемам, статусам и часам.
export function syncCancellations(data,part,store,fields,through){
  const key=r=>r[0]+"|"+r[1];
  const index=rows=>new Map((rows||[]).map(r=>[key(r),r]));
  const old=index(data.orders), next=index(part.orders);
  const oldFbs=index(data.ordersFbs), nextFbs=index(part.ordersFbs);
  const valid=(a,b)=>a && b && a[2]===b[2] && a[3]===b[3] && b[4]>=0 &&
    b[4]<=b[2] && b[5]>=0 && b[5]<=b[3] && !a[6] && !b[6];
  const changed=new Set();
  for(const [id,b] of next){
    const a=old.get(id);
    if(b[0]>=through || !b[1].startsWith(store+":") || !valid(a,b))continue;
    const c=oldFbs.get(id),d=nextFbs.get(id);
    if((c||d)&&!valid(c,d))continue;
    if((d?.[4]||0)>b[4] || b[4]-(d?.[4]||0)>b[2]-(d?.[2]||0))continue;
    if(a[4]!==b[4] || a[5]!==b[5] || c?.[4]!==d?.[4] || c?.[5]!==d?.[5])changed.add(id);
  }
  if(changed.size)for(const field of fields){
    if(!Array.isArray(part[field]))throw Error("Нет разбивки заказов Ozon");
    data[field]=(data[field]||[]).filter(r=>!changed.has(key(r))).concat(part[field].filter(r=>changed.has(key(r))));
  }
  return changed.size;
}

// Фиксируем только статью, дату, товар и сумму. Номера отправлений остаются в памяти.
export class OzonReview {
  names=new Map();
  totals=new Map();
  directAcquiring=new Map();
  service(date,pid,type,amount,category,ref,orderFin,bucket){
    const order=ref && orderFin?.orders?.get(JSON.stringify([String(ref).trim(),pid]));
    const state=order?(order.date===date?"same":order.date<date?"prior":"later"):ref?"unknown":"none";
    if(category==="ITEM" && bucket===10 && type===1 && state==="prior"){
      const k=date+"|"+pid+"|"+type;
      if(!this.directAcquiring.has(k))this.directAcquiring.set(k,new Map());
      const days=this.directAcquiring.get(k);
      days.set(order.date,(days.get(order.date)||0)+Math.round(amount*100));
    }
    const key=JSON.stringify([date,pid,type,bucket,category,state]);
    this.totals.set(key,(this.totals.get(key)||0)+Math.round(amount*100));
  }
  rows(){
    return Array.from(this.totals,([k,v])=>{
      const row=JSON.parse(k);
      return [...row,v/100,this.names.get(row[2])||""];
    }).filter(r=>r[6]);
  }
}

// Контроль на уровне день × товар × услуга. Не используем «похожие» номера.
export async function postingFees(post,orders,resolve,review,fin,log){
  const wanted=new Map(), buckets=new Map(), actual=new Map(), linked=new Map();
  for(const [d,p,type,field,kind,,amount] of review.rows()){
    if(kind!=="ITEM" || ![10,14,9].includes(field))continue;
    const k=d+"|"+p+"|"+type;
    wanted.set(k,(wanted.get(k)||0)+Math.round(amount*100));
    buckets.set(k,field);
  }
  if(!wanted.size)return [];
  const numbers=new Map();
  for(const [key,o] of orders.orders){
    const ref=JSON.parse(key)[0];
    numbers.set(ref,o.date);
  }
  const refs=[...numbers.keys()].sort((a,b)=>numbers.get(b).localeCompare(numbers.get(a)));
  const seen=new Set(), types=new Set();
  for(let i=0;i<refs.length;i+=200){
    const batch=refs.slice(i,i+200);
    const res=await post("/v1/finance/accrual/postings",{posting_numbers:batch});
    const rows=res?.posting_accruals??res?.result?.posting_accruals;
    if(!Array.isArray(rows))throw Error("Формат начислений по отправлениям");
    for(const row of rows){
      const ref=String(row.posting_number||"").trim();
      if(!batch.includes(ref) || seen.has(ref))throw Error("Повтор или постороннее отправление");
      seen.add(ref);
      for(const fee of row.accruals||[]){
        const pid=resolve(String(fee.sku)),type=Number(fee.type_id);
        const order=orders.orders.get(JSON.stringify([ref,pid]));
        if(!order)continue;
        const date=String(fee.accrual_date||"").slice(0,10), key=date+"|"+pid+"|"+type;
        if(!wanted.has(key))continue;
        const debit=-Math.round(Number(fee.accrued?.amount??fee.accrued)*100);
        if(!Number.isSafeInteger(debit))throw Error("Некорректная сумма услуги");
        types.add(type);
        actual.set(key,(actual.get(key)||0)+debit);
        if(order.date>=date)continue;
        if(!linked.has(key))linked.set(key,new Map());
        const dest=linked.get(key);
        dest.set(order.date,(dest.get(order.date)||0)+debit);
      }
    }
    if(i>=800 && !actual.size)break;
  }
  const source=new Map(fin.map(r=>[r[0]+"|"+r[1],r]));
  // Эквайринг бывает только в дневной детализации. Берём исключительно
  // строки с точным совпадением номера отправления и SKU. Если в отчёте
  // по отправлениям есть та же услуга, два источника не складываем.
  for(const [k,to] of review.directAcquiring){
    if(actual.has(k))continue;
    linked.set(k,to);
  }
  const moves=[];
  for(const [k,to] of linked){
    if(actual.has(k) && wanted.get(k)!==actual.get(k))continue;
    const [day,pid,type]=k.split("|"), field=buckets.get(k);
    const expected=source.get(day+"|"+pid)?.[field];
    if(!Number.isFinite(expected))continue;
    for(const [ordered,cents] of to)if(cents)moves.push([day,pid,ordered,cents/100,expected,field,Number(type)]);
  }
  log(moves.length?"Суммы услуг сверены по отправлениям":types.size?"Нет подтверждённых переносов по датам":"Услуги отсутствуют в детализации отправлений");
  return moves;
}

// Сопоставление возвратов с начислениями. Номера отправлений остаются в памяти.
export async function reviewReturns(post,orders,resolve,from,until,details){
  const seen=new Set(), byOrder=new Map(), totals=new Map();
  let last_id=0;
  for(let page=0;page<100;page++){
    const res=await post("/v1/returns/list",{filter:{logistic_return_date:{
      time_from:new Date(from+"T00:00:00+03:00").toISOString(),time_to:until.toISOString()
    }},limit:500,last_id});
    const rows=res?.returns;
    if(!Array.isArray(rows))throw Error("Формат возвратов Ozon");
    for(const r of rows){
      if(!r.id || seen.has(String(r.id)))throw Error("Повтор возврата");
      seen.add(String(r.id));
      const pid=resolve(String(r.product?.sku)),ref=String(r.posting_number||"").trim();
      const id=JSON.stringify([ref,pid]),o=orders.orders.get(id);
      const n=Number(r.product?.quantity);
      if(!o || o.cancelled || !(o.price>0) || !Number.isSafeInteger(n) || n<=0)continue;
      const item=byOrder.get(id)||{n:0,cleared:0};
      item.n+=n;
      const moment=v=>Date.parse(v)>Date.UTC(2000,0,1);
      const status=String(r.visual?.status?.sys_name||"");
      const date=Date.parse(r.logistic?.return_date||r.logistic?.final_moment);
      if(!Number.isFinite(date) || date>until.getTime() || date<Date.parse(o.date+"T00:00:00+03:00"))item.excluded="date";
      if(moment(r.logistic?.technical_return_moment))item.excluded="technical";
      if(moment(r.logistic?.cancelled_with_compensation_moment) || /cancel|reject/i.test(status))item.excluded="cancel";
      item.status=/^[a-zA-Z_]{1,60}$/.test(status)?status:"";
      if(Number(r.return_clearing_id)>0)item.cleared+=n;
      byOrder.set(id,item);
    }
    if(!res.has_next)break;
    const next=Number(rows.at(-1)?.id);
    if(!Number.isSafeInteger(next)||next<=0||next===last_id||page===99)throw Error("Курсор возвратов");
    last_id=next;
  }
  const pending=new Map(), reasons=new Map();
  for(const [id,r] of byOrder){
    const o=orders.orders.get(id),charge=orders.charges.get(id);
    const key=o.date+"|"+o.pid;
    const v=totals.get(key)||[0,0,0,0,0];
    // Отдельный прогноз на время между физическим возвратом и проводкой.
    // Только полностью возвращённая позиция с подтверждённой продажей.
    const sold=charge?.sold===o.qty, delivered=o.delivered && !charge?.sold;
    if(!charge?.ret){
      const reason=r.excluded || (r.n!==o.qty?"partial":sold?"sold":delivered?"delivered":"unconfirmed");
      const list=reasons.get(key)||[];
      list.push([reason,r.status||"",r.n]);
      reasons.set(key,list);
    }
    if(!r.excluded && r.n===o.qty && (sold || delivered) && !charge?.ret){
      const k=key+"|"+Number(o.fbs), a=pending.get(k)||[0,0,0,0,0,0,0];
      if(delivered){a[5]+=r.n;a[6]+=Math.round(o.price*r.n*100);}
      a[0]+=r.n; a[1]+=Math.round(o.price*r.n*100);
      if(charge?.priced===o.qty){
        a[2]+=r.n;a[3]+=Math.round(charge.paid*100);a[4]+=Math.round(charge.co*100);
      }
      pending.set(k,a);
    }
    const booked=Math.min(r.n,charge?.ret||0);
    const extra=r.n<=o.qty && charge?.sold>=r.n ? Math.max(0,r.cleared-booked):0;
    v[0]+=r.n;v[1]+=booked;v[2]+=extra;v[3]+=Math.round(extra*o.price*100);v[4]+=Math.round(r.n*o.price*100);
    totals.set(key,v);
  }
  const rows=Array.from(totals,([k,[n,booked,extra,amount,total]])=>[...k.split("|"),n,booked,extra,amount/100,total/100]);
  if(details){
    const refs=new Map(rows.map(r=>[r[0]+"|"+r[1],r]));
    for(const [k,list] of reasons)refs.get(k)[8]=list;
    for(const [scheme,lines] of [details.orderFinFbo,details.orderFinFbs].entries()){
      for(const [day,pid,...stats] of lines){
        const key=day+"|"+pid, a=pending.get(key+"|"+scheme);
        if(!a)continue;
        const row=refs.get(key);
        row[7]??=[];
        row[7].push([scheme,a[0],a[1]/100,a[2],a[3]/100,a[4]/100,stats,a[5],a[6]/100]);
      }
    }
  }
  return rows;
}
