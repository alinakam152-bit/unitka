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
