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
