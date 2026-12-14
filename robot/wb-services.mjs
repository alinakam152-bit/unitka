import {eachDay,sleep,r2} from "./lib.mjs";

const root="https://seller-analytics-api.wildberries.ru/api/v1/";
function money(raw){
  const n=Number(String(raw??"").replace(",","."));
  if(raw==null || String(raw).trim()==="" || !Number.isFinite(n))throw Error("Некорректная сумма WB");
  return n;
}
export async function wbServices(http,headers,month,wait=sleep){
  if(!/^20\d\d-(0[1-9]|1[012])$/.test(month))throw Error("Проверьте месяц WB");
  const end=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).toISOString().slice(0,10);
  const days=eachDay(month+"-01",end);
  async function report(type,size) {
    const totals=new Map();
    for(let i=0;i<days.length;i+=size){
      const start=Date.now();
      const from=days[i],to=days[Math.min(i+size-1,days.length-1)];
      const url=root+type;
      const call=async path=>http(url+path,{headers});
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
  const both=await Promise.allSettled([report("paid_storage",8),report("acceptance_report",31)]);
  const result={month};
  for(const [i,name] of ["storage","acceptance"].entries()){
    const out=both[i];
    if(out.status==="fulfilled")result[name]=out.value;
    else result[name+"Error"]=Number(out.reason?.status)||true;
  }
  return result;
}
