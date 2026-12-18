// Объединяем только пересекающиеся запуски. Открытые данные остаются в памяти.
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {encrypt,decrypt} from "./crypto.mjs";
import {F,day,daysAgo} from "./lib.mjs";
import {ORDER_FIELDS,mergeCharges,incompleteDays,updateRecentOrders} from "./recent-orders.mjs";

const time=s=>Date.parse(s)||0;
const key=r=>JSON.stringify(r.slice(0,2));

export function combine(full,fast,base) {
  const productIds=new Set(full.products.map(p=>p.pid));
  const oldMetrics=new Map((base.funnel||[]).map(r=>[key(r),r[2]]));
  const metrics=new Map((full.funnel||[]).map(r=>[key(r),r]));
  for(const s of full.stores) {
    const f=fast.stores.find(t=>t.id===s.id);
    if(!f)continue;
    const mine=p=>p.startsWith(s.id+":");
    const newer=time(f.ordersUpdatedAt)>time(s.ordersUpdatedAt||s.updatedAt);
    if(newer) {
      const now=new Date(f.ordersUpdatedAt), from=daysAgo(10,now), to=day(now);
      const keep=incompleteDays(full.orders,fast.orders,s.id,from,to);
      const part={warnings:[...(f.orderWarnings||[])]};
      for(const field of ORDER_FIELDS)
        part[field]=(fast[field]||[]).filter(([d,p])=>mine(p)&&d>=from&&d<=to);
      if(keep.size)part.warnings.push("Сохранены более полные дни: "+[...keep].sort().join(", "));
      updateRecentOrders(full,s,part,{orderFrom:from,through:to,updatedAt:f.ordersUpdatedAt,keep});
      for(const p of fast.products)if(p.store===s.id&&!productIds.has(p.pid)){
        full.products.push(p);productIds.add(p.pid);
      }
      if(time(f.chargesCheckedAt)>time(s.chargesCheckedAt||s.updatedAt)) {
        const partial=mergeCharges(full,s.id,fast,from,to,keep);
        for(const name of ["chargesCheckedAt","chargesFrom","chargesTo","chargesWarning"])s[name]=f[name];
        if(partial&&!s.chargesWarning)s.chargesWarning="Сохранены более полные начисления";
      }
      for(const row of fast.funnel||[]) {
        const [d,p,values]=row;
        if(!mine(p)&&p!=="*"+s.id)continue;
        const id=key(row),old=oldMetrics.get(id)||{};
        const changes=Object.entries(values).filter(([name,v])=>v!==old[name]);
        if(changes.length)metrics.set(id,[d,p,{...metrics.get(id)?.[2],...Object.fromEntries(changes)}]);
      }
    }
    if(s.mp==="wb"&&time(f.wbAdsAt)>time(s.wbAdsAt||s.updatedAt)&&f.wbAdsDays?.length){
      const dates=new Set(f.wbAdsDays), applies=([d,p])=>mine(p)&&dates.has(d);
      full.ads=(full.ads||[]).filter(r=>!applies(r)).concat((fast.ads||[]).filter(applies));
      const ads=new Map(fast.fin.filter(applies).map(r=>[key(r),r]));
      for(const r of full.fin)if(applies(r)){
        r[F.ads]=ads.get(key(r))?.[F.ads]??0;
        ads.delete(key(r));
      }
      for(const r of ads.values())if(r[F.ads])full.fin.push(r.map((v,i)=>i<2||i===F.ads?v:0));
      for(const name of ["wbAdsDays","wbAdsAt","wbAdsWarning"])s[name]=f[name];
    }
  }
  full.funnel=[...metrics.values()];
  if(time(fast.ordersGeneratedAt)>time(full.ordersGeneratedAt))full.ordersGeneratedAt=fast.ordersGeneratedAt;
  return full;
}

export async function publish(mode,phrase){
  if(!["orders","full"].includes(mode)||!phrase)throw Error("Неверный режим публикации");
  const git=(args,input)=>execFileSync("git",args,{input,encoding:"utf8",maxBuffer:128*1024*1024}).trim();
  const original=git(["rev-parse","HEAD:data.enc"]);
  const candidate=readFileSync("data.enc","utf8");
  if(git(["hash-object","data.enc"])===original)return;
  for(let n=0;n<5;n++){
    git(["fetch","--quiet","origin","main"]);
    const parent=git(["rev-parse","FETCH_HEAD"]);
    const latest=git(["rev-parse",parent+":data.enc"]);
    const data=await decrypt(candidate,phrase);
    let result=data;
    if(latest!==original){
      const read=hash=>decrypt(git(["cat-file","blob",hash]),phrase);
      const [remote,base]=await Promise.all([read(latest),read(original)]);
      result=mode==="orders"?combine(remote,data,base):combine(data,remote,base);
      console.log("Совмещены полный сбор и обновление заказов");
    }
    result.publishedAt=new Date().toISOString();
    const blob=git(["hash-object","-w","--stdin"],await encrypt(result,phrase));
    // Создаём дерево от актуальной main, не меняя рабочие файлы и чужие коммиты.
    const tree=git(["ls-tree","-z",parent]).split("\0").filter(Boolean);
    const i=tree.findIndex(line=>line.endsWith("\tdata.enc"));
    if(i<0)throw Error("Отсутствует data.enc");
    tree[i]="100644 blob "+blob+"\tdata.enc";
    const root=git(["mktree","-z"],tree.join("\0")+"\0");
    const sha=git(["commit-tree",root,"-p",parent,"-m",(mode==="orders"?"Заказы ":"Данные ")+result.publishedAt]);
    try {git(["push","origin",sha+":refs/heads/main"]);return}
    catch(e){if(n===4)throw e;await new Promise(r=>setTimeout(r,2000))}
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  await publish(process.argv[2],process.env.UNITKA_PHRASE);
