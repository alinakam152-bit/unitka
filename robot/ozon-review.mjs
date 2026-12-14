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
  service(date,pid,type,amount,category,ref,orderFin,bucket){
    const order=ref && orderFin?.orders?.get(JSON.stringify([String(ref).trim(),pid]));
    const state=order?(order.date===date?"same":order.date<date?"prior":"later"):ref?"unknown":"none";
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
