import assert from "node:assert/strict";
import {createRequire} from "node:module";
const {rates}=createRequire(import.meta.url)("../estimate.js");
const data={orderEvidence:[],orderFinFbo:[],orderFinFbs:[]};
for(const [d,p,s,n,sum,fee,ret] of [
 ["2026-11-30","wb:1",0,10,7000,2450,0],["2026-12-01","wb:1",1,4,3200,1280,0],
 ["2026-12-02","wb:1",0,3,2100,840,1],["2026-12-05","wb:1",0,10,7000,3500,0],
 ["2026-12-01","oz:1",0,6,4800,2496,0],["2026-12-01","oz:2",0,2,1600,320,0]
]) {
 data.orderEvidence.push([d,p,s,n,n,sum,n,0,0]);
 data[s?"orderFinFbs":"orderFinFbo"].push([d,p,n,sum,sum,fee,0,ret]);
}
const r=rates(data), day="2026-12-03";
assert.equal(r("wb:1",day,2,1500,"fbo",false),.35);
assert.equal(r("wb:1",day,2,1500,"fbs",false),.40);
assert.equal(r("oz:1",day,1,800,"all",true),.52);
assert.equal(r("oz:1",day,1,799,"all",true),null);
assert.equal(r("oz:2",day,1,800,"all",true),null);
assert.equal(r("wb:1","2027-01-05",2,1500,"all",false),null);
assert.equal(r("oz:1",day,0,0,"all",true),null);
console.log("7 проверок ставок пройдены");
const {forecast}=createRequire(import.meta.url)("../estimate.js");
const args={qty:3,amount:900,scheme:"all",evidence:[0,0,0,0,0,0,1,500,125],fbsEvidence:[0,0,0,0,0,0,1,500,125],fbsQty:1,fbsSum:500,rateFor:(n,sum,kind)=>kind==="fbo"?.23:.33,average:40};
assert.deepEqual(forecast(args),{value:217,fallback:false,posting:1});
assert.equal(forecast({...args,fees:{50000:.26},prior:{50000:.24}}).value,222);
assert.equal(forecast({...args,fbsSum:400}).posting,0);
assert.equal(forecast({...args,qty:0,amount:0}).value,0);
assert.equal(forecast({...args,scheme:"fbo",qty:2,amount:400,evidence:[0,0,0,0,0,0]}).value,92);
console.log("5 проверок раздельного прогноза пройдены");
assert.equal(r.review("wb:1","2026-11-30","2026-12-02","all"),null);
assert.deepEqual(r.review("wb:1","2026-12-05","2026-12-05","all"),{units:10,actual:3500,expected:2450,absolute:1050});
assert.equal(r.review("wb:1","2026-12-05","2026-12-05","fbs"),null);
console.log("3 проверки пересчёта по прошлым ставкам пройдены");
const oz=rates({orderEvidence:[1,2,3].map(n=>["2026-12-0"+n,"oz:1",0,4,4,n===2?1200:1196,4,0,0]),
 orderFinFbo:[1,2,3].map(n=>["2026-12-0"+n,"oz:1",4,n===2?1200:1196,0,n===1?275.08:300,0,0])});
assert.equal(oz.review("oz:1","2026-12-02","2026-12-02","all",true),null);
const sample=oz.review("oz:1","2026-12-03","2026-12-03","fbo",true);
assert.equal(sample.units,4);
assert.equal(Math.round(sample.expected*100),27508);
assert.equal(Math.round(sample.absolute*100),2492);
console.log("4 проверки ставок Ozon при смене цены пройдены");
const dayRate=rates({orderEvidence:[["2026-12-06","test:1",0,1,1,99,1,0,0]],orderFinFbo:[["2026-12-06","test:1",1,99,99,16.83,0,0]]});
const sameDay=(n,sum,kind)=>dayRate.sameDay("test:1","2026-12-06",n,sum,kind);
const audit={qty:2,amount:198,scheme:"fbo",rateFor:()=>null,sameDay,average:68.27};
assert.equal(Math.round(forecast(audit).value*100),3366);
assert.equal(sameDay(2,198,"fbs"),null);
assert.equal(sameDay(2,200,"fbo"),null);
assert.equal(forecast({...audit,evidence:[0,0,0,0,0,0,2,198,49.5]}).value,49.5);
console.log("4 проверки текущей ставки Ozon пройдены");
