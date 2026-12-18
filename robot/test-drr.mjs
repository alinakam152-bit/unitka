import assert from "node:assert/strict";
import {refreshWbAds} from "./recent-orders.mjs";
const store={id:"wb"}, day="2026-12-17", today="2026-12-18";
const original=[day,"wb:1",500,1,0,55,18,0,0,0,0,5,0,410,0];
const other=[day,"oz:2",350,1,0,17,56,0,0,0,0,8,0,260,0];
const data={fin:[original,other],ads:[[day,"wb:1",5],[day,"oz:2",8]]};
const row=(date,sum)=>({date,sum,apps:[{nms:[{nmId:1,sum}]}]});
const run=out=>refreshWbAds(data,store,"demo",{now:new Date(today+"T07:00Z"),pause:0,log:()=>{},
  http:async url=>url.includes("count")?{adverts:[{status:9,advert_list:[{advertId:7}]}]}:out()});
const valid=()=>[{days:[row(day,25),row(today,12)]}];
await run(valid);await run(valid);
assert.equal(store.wbAdsWarning,"");
assert.equal(data.ads.length,3);
assert.deepEqual(data.fin.find(r=>r[1]==="wb:1"),original.map((v,i)=>i===11?25:v));
assert.equal(data.fin.length,2);
assert.deepEqual(data.fin.find(r=>r[1]==="oz:2"),other);
const snapshot=JSON.stringify(data);
for(const bad of [()=>[],()=>{throw Object.assign(Error(),{status:429})},()=>[{days:[{...row(day,10),sum:99}]}]]){
  await run(bad);assert.ok(store.wbAdsWarning);assert.equal(JSON.stringify(data),snapshot);
}
await run(valid);assert.equal(store.wbAdsWarning,"");
console.log("WB: повторы, восстановление, пропуски, HTTP 429, частичный ответ и изоляция Ozon проверены");
