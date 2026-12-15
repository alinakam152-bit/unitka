import assert from "node:assert/strict";
import {syncCancellations,OzonReview} from "./ozon-review.mjs";
const d="2026-11-29",p="a:1";
const prev={orders:[[d,p,3,300,0,0],[d,"b:2",1,100,0,0]],ordH:[[d,p,1,3]]};
const part={orders:[[d,p,3,300,1,100]],ordH:[[d,p,1,2]]};
const apply=()=>syncCancellations(prev,part,"a",["orders","ordH"],"2026-12-01");
assert.equal(apply(),1);
assert.deepEqual(prev.ordH,part.ordH);
assert.equal(prev.orders[0][1],"b:2");
assert.equal(apply(),0);
part.orders=[[d,p,2,200,0,0]];
assert.equal(apply(),0);
part.orders=[[d,p,3,300,2,200]];
part.ordersFbs=[[d,p,1,100,0,0]];
assert.equal(apply(),0);
const audit=new OzonReview();
audit.service(d,p,1,1.3,"ITEM",null,null,10);
audit.service(d,p,1,2.1,"ITEM",null,null,10);
assert.deepEqual(audit.rows(),[[d,p,1,10,"ITEM","none",3.4,""]]);
const {postingFees}=await import("./ozon-review.mjs");
const {OrderFinance}=await import("./order-fin.mjs");
const links=new OrderFinance();
links.order("x",p,"2026-11-25",false,false,100);
const result=amount=>postingFees(async()=>({posting_accruals:[{posting_number:"x",accruals:[
 {sku:1,type_id:1,accrual_date:d,accrued:{amount}},
 {sku:2,type_id:1,accrual_date:d,accrued:{amount:-5}}]}]}),links,sku=>"a:"+sku,audit,[[d,p,0,0,0,0,0,0,0,0,3.4]],()=>{});
assert.deepEqual(await result(-3.4),[[d,p,"2026-11-25",3.4,3.4,10,1]]);
assert.deepEqual(await result(-3.41),[]);
const {createRequire}=await import("node:module");
const {ozonServiceMoves}=createRequire(import.meta.url)("../order-check.js");
const data={fin:[[d,p,0,0,0,0,0,0,0,0,3.4]],orders:[["2026-11-25",p,1]],stores:[{mp:"ozon",id:"a"}],ozonMoves:await result(-3.4)};
assert.deepEqual([...ozonServiceMoves(data).values()].map(v=>v[3]),[-340,340]);
assert.equal(ozonServiceMoves({...data,orders:[]}).size,0);
data.fin[0][10]=3.42;
assert.equal(ozonServiceMoves(data).size,0);
audit.service(d,p,1,1.2,"ITEM","x",links,10);
audit.service(d,p,1,-.20,"ITEM","x",links,10);
audit.service(d,p,1,.6,"ITEM","other",links,10);
const direct=await postingFees(async()=>({posting_accruals:[]}),links,()=>p,audit,[[d,p,0,0,0,0,0,0,0,0,5]],()=>{});
assert.deepEqual(direct,[[d,p,"2026-11-25",1,5,10,1]]);
assert.deepEqual(await result(-5),[[d,p,"2026-11-25",5,3.4,10,1]]);
assert.deepEqual(await result(-4.99),[]);
const {reviewReturns}=await import("./ozon-review.mjs");
const retRow={id:1,posting_number:"x",product:{sku:1,quantity:1},return_clearing_id:"11"};
const auditReturn=(rows)=>reviewReturns(async()=>({returns:rows,has_next:false}),links,()=>p,d,new Date());
assert.deepEqual((await auditReturn([retRow]))[0].slice(2),[1,0,0,0,100]);
links.charges.set(JSON.stringify(["x",p]),{sold:1,ret:0});
assert.deepEqual((await auditReturn([retRow]))[0].slice(2),[1,0,1,100,100]);
links.charges.get(JSON.stringify(["x",p])).ret=1;
assert.deepEqual((await auditReturn([retRow]))[0].slice(2),[1,1,0,0,100]);
await assert.rejects(auditReturn([retRow,retRow]));
const returned={...retRow,logistic:{return_date:"2026-11-30T00:00:00Z"}};
const pending=r=>reviewReturns(async()=>({returns:[r]}),links,()=>p,d,new Date("2026-12-01"),links.result());
const record=links.charges.get(JSON.stringify(["x",p]));
Object.assign(record,{ret:0,rev:100,comm:23,logi:20,saleDate:d,refund:0,refundQty:0,priced:1,paid:50,co:5});
assert.deepEqual((await pending(returned))[0][7][0].slice(0,6),[0,1,100,1,50,5]);
assert.equal((await pending({...returned,visual:{status:{sys_name:"Cancelled"}}}))[0][7],undefined);
record.ret=1;
assert.equal((await pending(returned))[0][7],undefined);
record.ret=0;
record.sold=0;
links.orders.get(JSON.stringify(["x",p])).delivered=true;
record.priced=0;
assert.deepEqual((await pending(returned))[0][7][0].slice(7),[1,100]);
assert.equal((await pending({...returned,logistic:{...returned.logistic,technical_return_moment:"2026-11-30T00:01:00Z"}}))[0][7],undefined);
const {postingCommissionRate}=await import("./ozon.mjs");
assert.equal(postingCommissionRate({commission:{percent:42,amount:210}}),.42);
assert.equal(postingCommissionRate({commission:{percent:0},commission_percent:"35"}),.35);
assert.equal(postingCommissionRate({posting_commission:{percentage:"20"}}),.2);
assert.equal(postingCommissionRate({commission:{percent:105}}),null);
assert.equal(postingCommissionRate(),null);
{
 const {unlinkedCredits}=createRequire(import.meta.url)("../order-check.js");
 const v={ozonReview:[[d,p,1,10,"ITEM","none",-39.95]],stores:[{id:"a",mp:"ozon"}],orders:[],fin:[[d,p,0,0,0,0,0,0,0,0,-39.95]]};
 assert.equal(unlinkedCredits(v,10).get(d+"|"+p),39.95);
 assert.equal(unlinkedCredits({...v,orders:[[d,p,1]]},10).size,0);
 assert.equal(unlinkedCredits({...v,ozonMoves:[[d,p,"2026-11-27",39.95,39.95,10,1]]},10).size,0);
 assert.equal(unlinkedCredits({...v,ozonTransfers:[[d,p,"2026-11-27"]]},10).size,0);
 v.fin[0][10]=-39.94;
 assert.equal(unlinkedCredits(v,10).size,0);
}
assert.equal(postingCommissionRate({price:200,commission:{amount:26}},200,1),.13);
assert.equal(postingCommissionRate({price:200,commission:{amount:26}},200,2),null);
assert.equal(postingCommissionRate({price:200,commission:{amount:26}},199,1),null);
assert.equal(postingCommissionRate({price:200,commission:{amount:26,currency:"USD"}},200,1),null);
{
 const {addOzonAccrual}=await import("./ozon.mjs");
 const {finAgg}=await import("./lib.mjs");
 const check=async ref=>{
   const r=new OzonReview(),fin=finAgg();
   addOzonAccrual(fin,{date:d,accrued_category:"ITEM",total_amount:-7,
     item_fees:{fees:[{sku:1,posting_number:"x",fees:[{posting_number:ref,type_id:142,accrued:-7}]}]}},
     ()=>p,"*",links,new Set(),null,null,r);
   return postingFees(async()=>({posting_accruals:[]}),links,()=>p,r,fin.rows(),()=>{});
 };
 assert.deepEqual(await check("x"),[[d,p,"2026-11-25",7,7,9,142]]);
 assert.deepEqual(await check("y"),[]);
}

// Панель возвратов справочная. Даты операций и заказов могут отличаться.
{
 const {ozonFeeBreakdown}=createRequire(import.meta.url)("../order-check.js");
 const ordered="2026-11-25";
 const move=[d,p,ordered,5.90,30.90,9,143];
 const snapshot={
  stores:[{id:"a",mp:"ozon"},{id:"b",mp:"wb"}],orders:[[ordered,p,1]],
  fin:[[d,p,0,0,0,0,148,0,0,30.9]],ozonMoves:[move,move],
  ozonReview:[
   [d,p,32,6,"POSTING","prior",65,"Logistic"],
   [d,p,6,6,"POSTING","prior",70,"ReturnFlowLogistic"],
   [d,p,6,6,"POSTING","same",-2,"ReturnFlowLogistic"],
   [d,p,12,6,"POSTING","prior",15,"Обработка возвратов, отмен и невыкупов партнёрами"],
   [d,p,143,9,"ITEM","prior",5.9,"CourierDeliveryReinvoiceReturn"],
   [d,p,142,9,"ITEM","same",5,"CourierDeliveryReinvoice"],
   [d,p,8,9,"ITEM","same",20,"Штраф"],
   [d,"b:1",143,9,"ITEM","prior",5.9,"CourierDeliveryReinvoiceReturn"]
  ]
 };
 const before=JSON.stringify(snapshot);
 const rows=ozonFeeBreakdown(snapshot,d,d);
 assert.equal(rows.size,1);
 const r=rows.get(p);
 assert.deepEqual([r.total,r.reverse,r.handling,r.sc,r.fine,r.courier,r.other,r.partial],[8890,6800,1500,590,2000,500,0,false]);
 assert.equal(r.ordered.sc,0);
 assert.equal(ozonFeeBreakdown(snapshot,ordered,ordered).get(p).ordered.sc,590);
 assert.equal(ozonFeeBreakdown(snapshot,ordered,d).get(p).ordered.sc,590);
 assert.equal(ozonFeeBreakdown(snapshot,d,d,()=>false).size,0);
 assert.equal(ozonFeeBreakdown({...snapshot,ozonReview:[]},d,d).get(p).partial,true);
 assert.equal(JSON.stringify(snapshot),before);
}
{
 // Сверка цепочки от начислений до панели. Идентификаторы условные.
 const {addOzonAccrual}=await import("./ozon.mjs");
 const {finAgg}=await import("./lib.mjs");
 const {ozonFeeBreakdown}=createRequire(import.meta.url)("../order-check.js");
 const review=new OzonReview(),fin=finAgg(),original=finAgg();
 review.names.set(32,"Обратная логистика");
 review.names.set(6,"Обработка возвратов");
 const source={date:d,accrued_category:"POSTING",total_amount:-85,
  posting:{posting_number:"demo",products:[{sku:1,delivery:{services:[
   {type_id:32,accrued:-70},{type_id:6,accrued:-15}]}}]}};
 addOzonAccrual(original,source,()=>p);
 addOzonAccrual(fin,source,()=>p,"*a",undefined,new Set(),null,null,review);
 assert.deepEqual(fin.rows(),original.rows());
 const parsed=ozonFeeBreakdown({fin:fin.rows(),stores:[{id:"a",mp:"ozon"}],ozonReview:review.rows()},d,d);
 assert.equal(parsed.get(p).total,8500);
 assert.equal(parsed.get(p).partial,false);
}

{
 const {ozonFeeBreakdown}=createRequire(import.meta.url)("../order-check.js");
 const fees=[[6,144,"ReturnFlowLogistic"],[6,15,"PickUpPointReturnAcceptance"],[14,32,"SellerReturns"],[14,48,"SellerReturnDelivery"]];
 const test=items=>ozonFeeBreakdown({stores:[{id:"a",mp:"ozon"}],fin:[[d,p,0,0,0,0,159]],
   ozonReview:items.map(([field,amount,name],i)=>[d,p,i+1,field,field===6?"POSTING":"ITEM","prior",amount,name])},d,d).get(p);
 assert.equal(test(fees.slice(0,2)).total,15900);
 const row=test(fees);
 assert.deepEqual([row.total,row.partial,row.handling,row.seller,row.sellerDelivery],[23900,false,1500,3200,4800]);
}
