import {execFileSync} from "node:child_process";
import {mkdtempSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {randomBytes} from "node:crypto";
import assert from "node:assert/strict";
import {publish,combine} from "./publish-data.mjs";
import {encrypt,decrypt} from "./crypto.mjs";

const stamp=m=>"2026-12-18T05:"+m+":00Z";
const date="2026-12-18", prior="2026-12-17";
function sample(m,count,rev) {
  const t=stamp(m);
  return {generatedAt:t,stores:[{id:"s",mp:"wb",updatedAt:t,ordersUpdatedAt:t},
    {id:"z",mp:"ozon",updatedAt:t,ordersUpdatedAt:t}],products:[{pid:"s:1",store:"s"}],
    orders:[[date,"s:1",count],[date,"z:1",count],[prior,"s:1",2]],ordersFbs:[],ordH:[],orderPrices:[],orderStages:[],orderSizes:[],
    funnel:[[date,"z:1",{views:rev,perfSpend:10}]],fin:[[prior,"s:1",rev,0,0,0,0,0,0,0,0,12]],ads:[[prior,"s:1",12]]};
}
const base=sample("00",1,100),full=sample("01",2,200),fast=sample("15",5,100);
fast.ordersGeneratedAt=stamp("15");
fast.generatedAt=base.generatedAt;
fast.stores[0].wbAdsAt=stamp("15");
fast.stores[0].wbAdsDays=[prior];
fast.ads[0][2]=fast.fin[0][11]=18;
fast.funnel[0][2].perfSpend=15;
fast.orders[2][2]=1;
fast.products.push({pid:"s:2",store:"s"});
fast.orders.push([date,"s:2",3]);
const failed=structuredClone(fast);
failed.stores[1].ordersUpdatedAt=stamp("00");
const safe=combine(structuredClone(full),failed,base);
assert.equal(safe.orders.find(r=>r[1]==="z:1")[2],2);
const secret=randomBytes(24).toString("hex");
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const cwd=process.cwd();
try {
 for(const order of [["orders","full"],["full","orders"]]){
  const dir=mkdtempSync(join(tmpdir(),"unitka-concurrency-"));
  process.chdir(dir);
  git("init","-b","main","main");
  process.chdir("main");
  const config=()=>{git("config","user.name","test");git("config","user.email","test@example.invalid")};
  config();
  writeFileSync("data.enc",await encrypt(base,secret));git("add","data.enc");git("commit","-m","base");
  git("clone","--bare",".","../remote.git");
  process.chdir(dir);
  for(const name of ["orders","full"])git("clone","remote.git",name);
  for(const name of order){
    process.chdir(join(dir,name));config();
    writeFileSync("data.enc",await encrypt(name==="full"?full:fast,secret));
    await publish(name,secret);
  }
  git("fetch","origin","main");
  const merged=await decrypt(git("show","FETCH_HEAD:data.enc"),secret);
  assert.equal(merged.fin[0][2],200);
  assert.equal(merged.fin[0][11],18);
  assert.equal(merged.orders.length,4);
  assert.equal(merged.orders.find(r=>r[1]==="s:1"&&r[0]===date)[2],5);
  assert.equal(merged.orders.find(r=>r[0]===prior)[2],2);
  assert.equal(merged.products.length,2);
  assert.deepEqual(merged.funnel[0][2],{views:200,perfSpend:15});
  assert.equal(merged.stores[0].ordersUpdatedAt,stamp("15"));
  assert.equal(git("rev-list","--count","FETCH_HEAD"),"3");
  console.log("OK",order.join(" → "));
 }
} finally {process.chdir(cwd)}
