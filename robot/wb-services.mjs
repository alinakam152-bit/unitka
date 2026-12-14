import {eachDay,sleep,r2,daysAgo} from "./lib.mjs";

const root="https://seller-analytics-api.wildberries.ru/api/v1/";
function money(raw){
  const n=Number(String(raw??"").replace(",","."));
  if(raw==null || String(raw).trim()==="" || !Number.isFinite(n))throw Error("Некорректная сумма WB");
  return n;
}
export async function wbServices(http,headers,month,wait=sleep,cache=null){
  if(!/^20\d\d-(0[1-9]|1[012])$/.test(month))throw Error("Проверьте месяц WB");
  const end=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).toISOString().slice(0,10);
  const days=eachDay(month+"-01",end);
  async function report(type,size) {
    const totals=new Map();
    for(let i=0;i<days.length;i+=size){
      const start=Date.now();
      const from=days[i],to=days[Math.min(i+size-1,days.length-1)];
      const url=root+type;
      const call=async path=>http(url+path,{headers,empty204:path.endsWith("/download")});
      const task=(await call("?dateFrom="+from+"&dateTo="+to))?.data?.taskId;
      if(!task || !/^[a-zA-Z0-9_-]+$/.test(task))throw Error("Нет номера задания");
      const path="/tasks/"+task;
      let rows;
      for(let j=0;j<20;j++){
        await wait(5500);
        const status=(await call(path+"/status"))?.data?.status;
        if(status==="done"){rows=await call(path+"/download");break;}
        if(!["new","processing","pending"].includes(status))throw Error("Отчёт не сформирован");
      }
      if(!Array.isArray(rows))throw Error("Нет результата");
      for(const row of rows){
        const id=String(row.nmId??row.nmID??0);
        if(!/^\d+$/.test(id))throw Error("Нет артикула WB");
        if(type==="paid_storage" && !(row.date>=from&&String(row.date).slice(0,10)<=to))throw Error("Дата вне отчёта");
        const amount=money(type==="paid_storage"?row.warehousePrice:row.total);
        totals.set(id,(totals.get(id)||0)+amount);
      }
      if(i+size<days.length)await wait(Math.max(0,63000-(Date.now()-start)));
    }
    return [...totals].map(([k,v])=>[k,r2(v)]);
  }
  const retry=cache?.month===month && (cache.storageError || cache.acceptanceError);
  const both=await Promise.allSettled(["storage","acceptance"].map((k,i)=>
    retry && !cache[k+"Error"] && cache[k]?cache[k]:report(i?"acceptance_report":"paid_storage",i?31:8)));
  const result={month};
  for(const [i,name] of ["storage","acceptance"].entries()){
    const out=both[i];
    if(out.status==="fulfilled")result[name]=out.value;
    else result[name+"Error"]=Number(out.reason?.status)||(["Нет номера задания","Отчёт не сформирован","Нет результата","Нет артикула WB","Дата вне отчёта","Некорректная сумма WB"].includes(out.reason?.message)?out.reason.message:"нет ответа");
  }
  return result;
}

// Контрольные суммы по дням реализации. Не изменяют финансы.
export async function wbDailyFees(http,headers,month,wait=sleep,calendar=null,orders=null){
  const dateFrom=month+"-01",dateTo=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).toISOString().slice(0,10);
  const until=orders?.through>dateTo ? orders.through : dateTo;
  const bySku=new Map(), byDate=new Map(), linked=new Map();
  let rrdId=0;
  for(let page=0;page<50;page++){
    const rows=await http("https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed",{
      method:"POST",headers,empty204:true,body:{period:"daily",dateFrom,dateTo:until,limit:100000,rrdId}});
    if(!Array.isArray(rows))throw Error("Формат детализации");
    if(!rows.length){
      if(!bySku.size)throw Error("Нет строк за месяц");
      if(orders)orders.rows=Array.from(linked,([key,v])=>[...key.split("|"),...v.map(r2)]);
      if(calendar)calendar.push(...Array.from(byDate,([d,v])=>[d,r2(v)]).sort());
      return Array.from(bySku,([id,values])=>[id,...values.map(r2)]);
    }
    for(const row of rows){
      const d=String(row.rrDate??"").slice(0,10);
      if(!d)throw Error("Дата операции");
      if(d<dateFrom || d>until)continue;
      const sku=String(row.nmId||0);
      if(!/^\d+$/.test(sku))throw Error("Артикул");
      if(sku!=="0")orders?.acquiring?.add(row,orders.store+":"+sku);
      const sign=row.docTypeName==="Возврат"?-1:row.docTypeName==="Продажа"?1:0;
      const ads=/продвижен/i.test(row.bonusTypeName??"");
      const n=k=>money(row[k]??0);
      const values=[n("paidStorage"),n("paidAcceptance"),n("penalty"),ads?0:n("deduction"),
        ads?n("deduction"):0,n("acquiringFee")*sign,n("rebillLogisticCost"),n("paymentSchedule"),
        n("cashbackAmount"),n("cashbackCommissionChange"),n("additionalPayment")];
      // Дата заказа и дата операции не совпадают. Храним только обезличенные итоги.
      const ordered=String(row.orderDt??"").slice(0,10);
      if(orders && sku!=="0" && ordered>=dateFrom && ordered<=d && /^20\d\d-\d\d-\d\d$/.test(ordered)){
        const key=ordered+"|"+sku;
        const sums=linked.get(key)||[0,0,0,0,0];
        sums[0]+=values[5];
        sums[1]+=values[2]+values[3];
        sums[2]+=values[6];
        if(sign===1)sums[3]+=n("quantity");
        if(sign===-1)sums[4]+=n("quantity");
        linked.set(key,sums);
      }
      if(d>dateTo)continue;
      byDate.set(d,(byDate.get(d)||0)+values[4]);
      const amounts=bySku.get(sku)||values.map(()=>0);
      values.forEach((v,i)=>amounts[i]+=v);
      bySku.set(sku,amounts);
    }
    const last=rows.at(-1).rrdId;
    if(!last||last===rrdId||!Number.isSafeInteger(Number(last)))throw Error("Неверный курсор");
    rrdId=last;
    await wait(61000);
  }
  throw Error("Неполная детализация");
}

// Контроль списаний. Суммы без даты нельзя относить к конкретному дню.
export async function wbAdHistory(http,headers,month,previousWeek=false){
  if(!/^20\d\d-(0[1-9]|1[012])$/.test(month))throw Error("Проверьте месяц WB");
  const first=new Date(month+"-01T00:00:00Z");
  const from=previousWeek?daysAgo(7,first):month+"-01",to=previousWeek?daysAgo(1,first):new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).toISOString().slice(0,10);
  const rows=await http("https://advert-api.wildberries.ru/adv/v1/upd?from="+from+"&to="+to,{headers,empty204:true});
  if(!Array.isArray(rows))throw Error("Нет истории списаний");
  const days=new Map();
  for(const row of rows){
    const stamp=row.updTime==null?null:Date.parse(row.updTime);
    if(stamp!==null&&!Number.isFinite(stamp))throw Error("Дата списания");
    const date=stamp===null?"":new Date(stamp+10800000).toISOString().slice(0,10);
    // WB может вернуть операции за соседние даты. Не дублируем их между периодами.
    if(date && (date<from||date>to))continue;
    const values=days.get(date)||[0,0,0];
    const type=String(row.paymentType||"").trim().toLowerCase().replace("ё","е");
    values[type==="баланс"?0:type==="счет"?1:2]+=money(row.updSum);
    days.set(date,values);
  }
  if(rows.length && !days.size)throw Error("Нет списаний в заданных границах");
  return Array.from(days,([d,v])=>[d,...v.map(r2)]).sort();
}
