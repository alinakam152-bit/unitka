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
