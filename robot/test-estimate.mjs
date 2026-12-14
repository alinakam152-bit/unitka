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
assert.equal(forecast({...args,fees:{50000:.26},prior:{50000:.24}}).value,217);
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
const {OrderFinance}=await import("./order-fin.mjs");
const mixed=new OrderFinance();
mixed.order("first","p",day,false,false,200,1,false,.23);
mixed.order("next","p",day,false,false,500,1);
mixed.order("cancel","p",day,false,true,800,1,false,.3);
const ev=mixed.result().orderEvidence[0].slice(3);
const group={scheme:"fbo",qty:2,amount:700,evidence:ev,rateFor:()=>.4};
assert.deepEqual(ev.slice(6),[1,200,46,1,500]);
assert.deepEqual(forecast(group),{value:246,fallback:false,posting:1});
assert.equal(forecast({...group,fees:{20000:.2,50000:.5}}).value,296);
assert.equal(forecast({...group,qty:1,amount:200}).posting,0);
assert.equal(forecast({...group,amount:699}).posting,0);
assert.equal(forecast({...group,scheme:"all",fbsQty:2,fbsSum:700,fbsEvidence:ev}).value,246);
const past="2026-12-01", dataShip={orderEvidence:[0,1].map(s=>[past,"p",s,4,4,800,4]),
 orderFinFbo:[[past,"p",4,800,800,40,120,0]],orderFinFbs:[[past,"p",4,800,800,40,240,0]]};
const ship=rates(dataShip).shipping;
assert.equal(ship("p",day,"all",5,2),210);
assert.equal(ship("p",day,"fbo",3),90);
assert.equal(ship("p",day,"fbs",2),120);
assert.equal(ship("p",past,"all",5,2),null);
assert.equal(ship("p",day,"all",1,2),null);
assert.equal(rates({...dataShip,orders:[[past,"p",9,1800,1,200]]}).shipping("p",day,"fbs",2),null);
assert.equal(rates({...dataShip,orderFinFbs:[[past,"p",4,800,800,40,240,1]]}).shipping("p",day,"fbs",2),null);
console.log("13 проверок частичных ставок и логистики пройдены");
const {ozonBase,wbPayment}=createRequire(import.meta.url)("../estimate.js");
assert.deepEqual(ozonBase(1000,0,0,2,0,null,.6),{gross:800,monthly:0,pending:1000});
assert.deepEqual(ozonBase(1000,0,500,2,1,null,.6),{gross:700,monthly:1,pending:500});
assert.deepEqual(ozonBase(1000,500,1000,1,1,null,.6),{gross:300,monthly:1,pending:0});
assert.deepEqual(ozonBase(1000,0,500,2,1,.65,.6),{gross:650,monthly:2,pending:0});
assert.equal(ozonBase(1000,0,1000,2,2,null,null).gross,800);
assert.equal(ozonBase(500,500,500,0,0,null,.6).gross,0);
assert.equal(wbPayment(4,400,3,300,240,0),320);
assert.equal(wbPayment(4,500,3,300,240,0),440);
assert.equal(wbPayment(4,400,2,200,160,0),360);
assert.equal(wbPayment(4,400,4,400,330,0),330);
assert.equal(wbPayment(4,400,3,300,240,1),null);
assert.equal(wbPayment(4,400,3,300,340,0),null);
console.log("12 проверок базы заказов WB и Ozon пройдены");
const paidPart=[1,500,240,30];
assert.deepEqual(ozonBase(1500,0,1000,3,2,null,.6,paidPart),{gross:970,monthly:1,pending:500,linked:1,paid:240,co:30});
assert.equal(ozonBase(1500,500,1000,2,1,null,.6,paidPart).gross,670);
assert.equal(ozonBase(1500,0,1000,3,2,.7,.6,paidPart).gross,1050);
assert.equal(ozonBase(500,0,500,1,1,null,null,paidPart).gross,270);
assert.equal(ozonBase(400,0,400,1,1,null,.6,paidPart).gross,240);
assert.equal(ozonBase(500,0,500,1,1,null,.6,[1,500,495,30]).gross,300);
assert.equal(ozonBase(500,0,500,1,1,null,.6,[1,490,240,20]).gross,300);
console.log("7 проверок начислений Ozon пройдены");
const history77={orderEvidence:[],orderFinFbo:[]};
for(const day of ["2026-11-11","2026-11-12"]){
  history77.orderEvidence.push([day,"oz:77",0,3,3,3000,3,0,0]);
  history77.orderFinFbo.push([day,"oz:77",3,3000,3000,1200,0,0]);
}
const near=rates(history77).nearby;
assert.equal(near("oz:77","2026-11-13",2,2080,"fbo"),.4);
assert.equal(near("oz:77","2026-11-13",2,2080,"fbs"),null);
assert.equal(near("oz:77","2026-11-12",2,2080,"fbo"),null);
assert.equal(near("oz:77","2026-11-13",2,2400,"fbo"),null);
assert.equal(near("oz:77","2026-12-13",2,2080,"fbo"),null);
const args77={qty:2,amount:2080,scheme:"fbo",rateFor:()=>null,average:400,nearby:()=>.4};
assert.equal(forecast(args77).value,832);
assert.equal(forecast({...args77,rateFor:()=>.5}).value,1040);
history77.orderFinFbo[1][5]=1100;
assert.equal(rates(history77).nearby("oz:77","2026-11-13",2,2080,"fbo"),null);
console.log("8 проверок прогноза при смене цены пройдены");
const {acquiringMoves}=createRequire(import.meta.url)("../order-check.js");
const move=["2026-12-01","wb:2","2026-11-30",10.01,12.25];
const source78={stores:[{mp:"wb",id:"wb"}],orders:[["2026-11-30","wb:2",2]],fin:[["2026-12-01","wb:2",12.25]],wbTransfers:[move,move]};
const check78=acquiringMoves(source78,2);
assert.equal(check78.get("2026-12-01|wb:2"),-1001);
assert.equal(check78.get("2026-11-30|wb:2"),1001);
assert.equal([...check78.values()].reduce((a,b)=>a+b,0),0);
assert.equal(acquiringMoves({...source78,orders:[]},2).size,0);
assert.equal(acquiringMoves({...source78,fin:[]},2).size,0);
assert.equal(acquiringMoves({...source78,stores:[{mp:"ozon",id:"wb"}]},2).size,0);
const acq79=rates({fin:[
 ["2026-11-25","wb:1",5000,5,0,0,0,0,0,0,125],
 ["2026-11-26","wb:1",1000,1,1,0,0,0,0,0,80],
 ["2026-11-30","wb:1",2000,2,0,0,0,0,0,0,60]
]}).acquiring;
const moves79=new Map([["2026-11-30|wb:1",-6000]]);
assert.equal(acq79("wb:1","2026-11-30",800,0,moves79),20);
assert.equal(acq79("wb:1","2026-11-30",800,1,moves79),0);
assert.equal(acq79("wb:1","2026-11-30",800,0,new Map([["other",1]])),0);
assert.equal(acq79("wb:1","2026-11-24",800,0,moves79),0);
assert.equal(acq79("wb:1","2026-12-30",800,0,moves79),0);
assert.equal(acq79("wb:2","2026-11-30",800,0,moves79),0);
const source80={...source78,stores:[{mp:"ozon",id:"wb"}],ozonTransfers:[move]};
assert.deepEqual(acquiringMoves(source80,2),check78);
assert.equal(acquiringMoves({...source80,fin:[["2026-12-01","wb:2",12.26]]},2).size,0);
const {orderBase}=createRequire(import.meta.url)("../estimate.js");
assert.equal(orderBase(1500,0,1000,3,2,null,.7,.6,paidPart).gross,1020);
assert.equal(orderBase(1500,0,1000,3,2,.75,.7,.6,paidPart).gross,1125);
assert.equal(orderBase(500,0,500,1,1,null,.7,.6,[1,400,240,30]).gross,350);
assert.equal(orderBase(1500,500,1000,2,1,null,.7,.6,paidPart).gross,670);
assert.equal(orderBase(500,500,500,0,0,null,.7,.6,paidPart).gross,0);
{
 const {pendingReturn}=createRequire(import.meta.url)("../estimate.js");
 const orig=[2,600,600,140,50,0,2,0,0,0,2,600,500,6];
 const entry=[0,1,300,1,250,3,orig.slice()];
 const projected=pendingReturn(orig,entry,2,600);
 assert.deepEqual(projected,[2,600,600,140,50,1,1,0,300,1,1,300,250,3,300,0]);
 assert.equal(pendingReturn(projected,entry,2,600),projected);
 assert.equal(pendingReturn(orig,entry,1,300),orig);
 const fresh=orig.slice();fresh[5]=1;fresh[8]=300;
 assert.equal(pendingReturn(fresh,entry,2,600),fresh);
 assert.equal(orig[8],0);
}
{
 const {pendingReturn}=createRequire(import.meta.url)("../estimate.js");
 const a=[1,300,300,70,30,0,1,0,0,0,1,300,250,3];
 const p=[0,1,300,0,0,0,a.slice(),1,300];
 assert.equal(pendingReturn(a,p,1,300),a);
 const b=pendingReturn(a,p,2,600);
 assert.deepEqual(b.slice(5,10),[1,1,0,300,1]);
 assert.equal(orderBase(600,b[8],b[1]+b[15],1,b[6],null,.7,.6,b.slice(10,14)).gross,253);
}
{
 const d="2026-11-30",p="wb:2", id=d+"|"+p;
 const a=rates({fin:[["2026-11-27",p,5000,5,0,0,0,0,0,0,150]],
   orderEvidence:[[d,p,0,3,3,3000],[d,p,1,2,2,2000]]}).acquiring;
 const moves=new Map([[id,12500]]);
 assert.equal(a(p,d,2000,5,moves),50);
 assert.equal(a(p,d,0,5,moves),0);
 assert.equal(a(p,d,1000,3,moves)+a(p,d,1000,2,moves),50);
 assert.equal(a(p,d,2000,5,new Map([[id,37000]])),0);
 assert.equal(a(p,d,2000,5,new Map([[id,0]])),0);
}
assert.equal(r.wbToday("wb:1","2026-11-30",3,2100,"fbo"),.35);
assert.equal(r.wbToday("wb:1","2026-11-30",3,2100,"fbs"),null);
assert.equal(r.wbToday("wb:1","2026-11-30",3,2400,"fbo"),null);
assert.equal(r.wbToday("wb:1","2026-12-01",4,3200,"fbs"),null);
