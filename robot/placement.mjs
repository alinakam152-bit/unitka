import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {daysAgo,sleep} from "./lib.mjs";

export function parsePlacement(mode,from,to,bytes){
  const script=fileURLToPath(new URL("./placement.py",import.meta.url));
  const result=spawnSync("python3",["-I","-B",script,mode,from,to],
    {input:Buffer.from(bytes),encoding:"utf8",timeout:25000,maxBuffer:16000000,
      env:{PATH:process.env.PATH,LANG:"C.UTF-8"}});
  if(result.status!==0)throw Error("placement format");
  return JSON.parse(result.stdout);
}

export async function placementReports(http,headers,read,now,log,wait=sleep){
  const from=daysAgo(6,now),to=daysAgo(1,now);
  const post=(path,body)=>http("https://api-seller.ozon.ru/v1/report/"+path,
    {method:"POST",body,headers,tries:path==="info"?2:1});
  const result={};
  for(const mode of ["supplies","products"]){
    try{
      const data=await post("placement/by-"+mode+"/create",{date_from:from,date_to:to});
      const code=data?.result?.code??data?.code;
      if(!code)throw Error("no code");
      for(let i=0;i<16;i++){
        await wait(i<2?5000:8000);
        const info=await post("info",{code});
        const r=info?.result??info;
        if(r?.file){
          const bytes=await read(r.file);
          result[mode]=parsePlacement(mode,from,to,bytes);
          break;
        }
        if(!["processing","waiting","pending"].includes(r?.status))break;
      }
    }catch{ /* The report must not prevent the regular financial update. */ }
    log("  Размещение Ozon · "+mode+" · "+(result[mode]?"получено":"нет обновления"));
  }
  return result;
}

export function mergePlacement(fresh,prev){
  const merged={};
  for(const mode of ["supplies","products"]){
    if(fresh?.[mode])merged[mode]=fresh[mode];
    else if(prev?.[mode])merged[mode]={...prev[mode],stale:true};
  }
  return merged;
}
