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
