import assert from "node:assert/strict";
import {wbServices} from "./wb-services.mjs";
const start=[];
const mock=async url=>{
  if(url.includes("?")){
    const key=url.split("dateFrom=")[1].slice(0,10);
    if(url.includes("paid_storage"))start.push(url.split("?")[1]);
    return {data:{taskId:key}};
  }
  if(url.endsWith("status"))return {data:{status:"done"}};
  const date=url.split("/").at(-2);
  return url.includes("paid_storage")?[{date,nmId:12,warehousePrice:"15.30"},{date,nmId:12,warehousePrice:-2}]:[{nmID:10,total:50,count:5}];
};
const a=await wbServices(mock,{},"2026-11",async()=>{});
assert.deepEqual(a.storage,[["12",53.2]]);
assert.deepEqual(a.acceptance,[["10",50]]);
assert.equal(start.length,4);
assert.equal(start.at(-1),"dateFrom=2026-11-25&dateTo=2026-11-30");
const b=await wbServices(url=>url.includes("paid_storage")&&url.endsWith("download")?[{}]:mock(url),{},"2026-11",async()=>{});
assert.equal(b.storage,undefined);
assert.deepEqual(b.acceptance,[["10",50]]);
await assert.rejects(wbServices(mock,{},"2026-13"));
console.log("7 проверок услуг WB пройдены");
const {makeHttp}=await import("./lib.mjs");
const {wbDailyFees}=await import("./wb-services.mjs");
const empty=makeHttp(async()=>({status:204}));
assert.deepEqual(await empty("demo",{empty204:true}),[]);
const retry=await wbServices(async url=>url.endsWith("download")?[]:mock(url),{},"2026-11",async()=>{},{month:"2026-11",storage:a.storage,acceptanceError:true});
assert.deepEqual(retry.storage,a.storage);
assert.deepEqual(retry.acceptance,[]);
const daily=await wbDailyFees(async(url,{body})=>body.rrdId?[]:[
  {rrDate:"2026-11-02",rrdId:1,nmId:12,paidStorage:"2",deduction:15,bonusTypeName:"ВБ.Продвижение",acquiringFee:13,docTypeName:"Продажа"},
  {rrDate:"2026-11-03",rrdId:2,nmId:12,deduction:4,docTypeName:"Возврат",acquiringFee:3}
],{},"2026-11",async()=>{});
assert.deepEqual(daily,[["12",2,0,0,4,15,10,0,0,0,0,0]]);
console.log("4 проверки повторной сверки пройдены");
const {wbAdHistory}=await import("./wb-services.mjs");
const hist=await wbAdHistory(async url=>{
  assert.ok(url.endsWith("from=2026-11-01&to=2026-11-30"));
  return [{updTime:"2026-11-01T22:30:00Z",paymentType:"Баланс",updSum:"10,21"},
    {updTime:"2026-11-02T03:00:00+03:00",paymentType:"Счёт",updSum:3},
    {updTime:null,paymentType:"Бонусы",updSum:5}];
},{},"2026-11");
assert.deepEqual(hist,[["",0,0,5],["2026-11-02",10.21,3,0]]);
await assert.rejects(wbAdHistory(async()=>[{updTime:"bad",updSum:5}],{},"2026-11"));
await assert.rejects(wbAdHistory(async()=>[{updTime:null}],{},"2026-11"));
const dates=[];
await wbDailyFees(async(url,{body})=>body.rrdId?[]:[
 {rrDate:"2026-11-02",rrdId:1,deduction:12,bonusTypeName:"Продвижение"},
 {rrDate:"2026-11-02",rrdId:2,deduction:8,bonusTypeName:"Прочее"}
],{},"2026-11",async()=>{},dates);
assert.deepEqual(dates,[["2026-11-02",12]]);
console.log("Сверка списаний WB пройдена");
assert.deepEqual(await wbAdHistory(async url=>{
  assert.ok(url.endsWith("from=2025-12-25&to=2025-12-31"));
  return [{updTime:"2025-12-31T12:00:00+03:00",updSum:9,paymentType:"Баланс"}];
},{},"2026-01",true),[["2025-12-31",9,0,0]]);
assert.deepEqual(await wbAdHistory(async()=>[
  {updTime:"2026-10-24T11:00:00+03:00",updSum:10},
  {updTime:"2026-10-25T10:00:00+03:00",updSum:20,paymentType:"Баланс"},
  {updTime:"2026-11-01T00:00:00+03:00",updSum:30}
],{},"2026-11",true),[["2026-10-25",20,0,0]]);
const orderedFees={through:"2026-12-13"};
const ledger=await wbDailyFees(async(url,{body})=>{
  assert.equal(body.dateTo,orderedFees.through);
  return body.rrdId?[]:[
    {rrdId:1,rrDate:"2026-11-30",orderDt:"2026-11-28T00:00:00Z",nmId:42,docTypeName:"Продажа",quantity:1,acquiringFee:9},
    {rrdId:2,rrDate:"2026-12-02",orderDt:"2026-11-28",nmId:42,docTypeName:"Возврат",quantity:1,acquiringFee:4},
    {rrdId:3,rrDate:"2026-12-03",orderDt:"2026-11-28",nmId:42,penalty:17,deduction:22,bonusTypeName:"Продвижение",rebillLogisticCost:5},
    {rrdId:4,rrDate:"2026-12-03",nmId:42,penalty:17}
  ];
},{},"2026-11",async()=>{},null,orderedFees);
assert.deepEqual(orderedFees.rows,[["2026-11-28","42",5,17,5,1,1]]);
assert.equal(ledger[0][6],9);
assert.equal(ledger[0][3],0);
const {WbAcquiring}=await import("./wb-acquiring.mjs");
const acq=new WbAcquiring();
for(const [date,value,type] of [["01",10,"Продажа"],["01",2,"Возврат"],["02",5,"Продажа"],["03",7,"Продажа"]])
  acq.add({rrDate:"2026-11-03",orderDt:"2026-11-"+date,acquiringFee:value,docTypeName:type},"wb:1");
const known=[["2026-11-01","wb:1",1]];
assert.deepEqual(acq.transfers([["2026-11-03","wb:1",20]],known,2),[["2026-11-03","wb:1","2026-11-01",8,20]]);
assert.deepEqual(acq.transfers([["2026-11-03","wb:1",21]],known,2),[]);
const {OrderFinance}=await import("./order-fin.mjs");
const {addOzonAccrual}=await import("./ozon.mjs");
const {finAgg}=await import("./lib.mjs");
const testFin=finAgg(), orders=new OrderFinance();
orders.order("posting","o:22","2026-11-29",false,false,100);
for(const ref of ["posting","other"])addOzonAccrual(testFin,{
  date:"2026-12-01",accrued_category:"POSTING",unit_number:ref,total_amount:-2,
  posting:{products:[{sku:22,delivery:{services:[{type_id:1,accrued:-2}]}}]}
},sku=>"o:"+sku,"*o",orders);
assert.deepEqual(orders.acquiringTransfers(testFin.rows()),[["2026-12-01","o:22","2026-11-29",2,4]]);
{
 const {addWbFinRow}=await import("./wb.mjs");
 const {OrderFinance}=await import("./order-fin.mjs");
 const {finAgg}=await import("./lib.mjs");
 const o=new OrderFinance(), fin=finAgg();
 o.deliveryCheck=new Map();
 o.order("known","w:3","2026-11-18",false,false,20);
 const add=(srid,bonusTypeName,deliveryService)=>addWbFinRow(fin,{srid,nmId:3,rrDate:"2026-11-19",bonusTypeName,deliveryService},x=>"w:"+x,"*w",o);
 add("known","Покупателю",20);
 add("unlinked","Кросс-докинг",30);
 add("unlinked","Возврат продавцу",40);
 add("unlinked","Возврат продавцу",-5.13);
 assert.deepEqual([...o.deliveryCheck],[['["2026-11-19","w:3","Возврат продавцу"]',3487]]);
}
{
 const {default:{wbDefects}}=await import("../order-check.js");
 const date="2026-11-30",kind="Возврат брака (К продавцу)",fee=[date,"wb:1",kind,24.5];
 const data={stores:[{id:"wb",mp:"wb"},{id:"oz",mp:"ozon"}],wbDeliveryCheck:[
 fee,fee,[date,"wb:1","Без названия",25],[date,"oz:2",kind,3],[date,"wb:3",kind,-1.37]]};
 assert.deepEqual([...wbDefects(data)],[[date+"|wb:1",2450],[date+"|wb:3",-137]]);
}
