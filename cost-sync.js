/* Синхронизация себестоимости и параметров расчёта. Обмен зашифрованными версиями с проверкой номера. */
(() => {
  "use strict";
  const endpoint = "https://192.255.232.61/cost/v1/";
  const price = x => Number.isFinite(x) && x >= 0;
  const encode = (name, day) => JSON.stringify([name, day || ""]);
  function flatten(data) {
    const out = {};
    for (const [name,n] of Object.entries(data.costs)) out[encode(name)] = n;
    for (const [id,dates] of Object.entries(data.costHistory))
      for (const [day,n] of Object.entries(dates)) out[encode(id,day)] = n;
    return out;
  }
  function expand(flat) {
    const costs=Object.create(null), costHistory=Object.create(null);
    for(const [k,v] of Object.entries(flat)){
      const [id,day]=JSON.parse(k);
      if(!id || typeof id!=="string" || !price(v) || (day && !window.UnitkaFinance.isoDate(day)))throw Error();
      if(day)(costHistory[id] ||= {})[day]=v;
      else costs[id]=v;
    }
    return {costs, costHistory:window.UnitkaFinance.cleanCostHistory(costHistory)};
  }
  // Перед первым подключением сохраняем прежние отличия телефона для явного выбора.
  // После подключения переносим лишь изменения относительно последней общей версии.
  function merge(meta, local, remote, fallback) {
    const base=meta?.base || {}, next={...remote}, pending={...meta?.pending};
    for (const k of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(pending)])) {
      const was=base[k], mine=local[k], theirs=remote[k];
      if(!meta) {
        if(mine!==theirs && mine!==fallback[k])pending[k]=mine;
      } else if(mine!==was) {
        if(theirs===was || mine===theirs){
          if(mine===undefined)delete next[k];else next[k]=mine;
          delete pending[k];
        } else pending[k]=mine??null;
      }
      if(Object.hasOwn(pending,k) && pending[k]===(next[k]??null))delete pending[k];
    }
    return {next,pending};
  }

  function connect(io) {
    let token=null, running=false, again=false, timer, status="Проверяю цены…", problem=false;
    const valid=()=>io.active() && !document.hidden;
    const notify=(label,error=false)=>{
      status=label;problem=error;
      for(const el of document.querySelectorAll("[data-sync-status]")){
        el.textContent=label; el.classList.toggle("num-loss",error);
      }
    };
    const stamp=at=>new Date(at).toLocaleString("ru-RU",{timeZone:"Asia/Yekaterinburg",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
    async function request(path,auth,body){
      const res=await fetch(endpoint+path,{method:body?"PUT":"GET",mode:"cors",cache:"no-store",
        credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(12000),
        headers:{...(auth?{Authorization:"Bearer "+auth}:{}),...(body?{"Content-Type":"application/json"}:{})},
        body:body?JSON.stringify(body):undefined});
      if(!res.ok)throw Object.assign(Error(),{code:res.status});
      return res.json();
    }
    async function unpack(blob,kind){
      const file=JSON.parse(blob);
      if(file.v!==1||file.iter!==310000)throw Error();
      const data=await io.open(blob);
      if(data.kind!==kind)throw Error();
      return data;
    }
    async function pack(obj){
      const enc=await io.seal(JSON.stringify(obj));
      if(JSON.stringify(await unpack(enc,obj.kind))!==JSON.stringify(obj))throw Error();
      return enc;
    }
    function queue(delay=250){
      clearTimeout(timer);
      timer=setTimeout(()=>run(),delay);
    }
    function changed(){
      if(!io.active())return;
      notify("Сохранено на устройстве · ожидает отправки");
      queue(50);
    }
    function ready(meta){
      const n=Object.keys(meta.pending).length+Object.keys(meta.paramConflicts||{}).length;
      notify("Цены синхронизированы"+(meta.params?" · расчёт №"+meta.rev:"")+" · "+stamp(Date.now())+" Екб"+(n?" · различий для проверки: "+n:""),!!n);
    }
    async function run(setup=null) {
      if(!valid())return;
      if(running){if(!setup)again=true;else notify("Проверка уже идёт. Выберите файл ещё раз.",true);return;}
      running=true;
      try{
        if(!navigator.onLine)throw Error();
        if(setup && !io.canSeed()){notify("Для первого подключения загрузите исходные цены.",true);return;}
        if(!token || setup) {
          const {box}=await request("key");
          if(!box && !setup){notify("Общая база ещё не подключена. Цены хранятся на устройстве.",true);return;}
          if(setup && box)throw Error();
          token=box?(await unpack(box,"unitka-key-v1")).key:setup;
          if(!/^[a-f0-9]{64}$/.test(token))throw Error();
        }
        if(!valid())return;
        const {meta,data,fallback}=io.read();
        const local=flatten(data), params=io.params(data), snapshot=io.version();
        const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
        const same=()=>valid() && snapshot===io.version();
        const head=setup?{rev:0}:await request("head",token);
        if(!Number.isSafeInteger(head.rev) || (meta && head.rev<meta.rev))throw Error();
        if(!same()){again=true;return;}
        if(meta && head.rev===meta.rev && eq(local,meta.base) && eq(params,meta.params)){ready(meta);return;}
        let remote={}, remoteParams, ref=flatten(fallback), rev=head.rev, at=head.at;
        if(!setup) {
          const entry=await request("state",token);
          const plain=await unpack(entry.blob,"unitka-sync-v1");
          if(plain.rev!==entry.rev || plain.rev<rev)throw Error();
          remote=plain.prices;remoteParams=plain.params;
          ref=plain.reference;
          expand(ref);
          expand(remote);
          rev=entry.rev;at=entry.at;
        }
        if(!same()){again=true;return;}
        const {next,pending}=setup?{next:local,pending:{}}:merge(meta,local,remote,ref);
        // Первую общую конфигурацию задаёт владелец при загрузке отчёта.
        // Старый клиент мог записать цены, не зная про параметры.
        const combined=remoteParams ? {...remoteParams} : params;
        let conflicts={...meta?.paramConflicts};
        if(remoteParams && params && meta?.params){
          for(const k of Object.keys(params)){
            if(eq(params[k],meta.params[k]))continue;
            if(eq(remoteParams[k],meta.params[k]) || eq(remoteParams[k],params[k])) combined[k]=params[k];
            else conflicts[k]=params[k];
          }
        }
        for(const k of Object.keys(conflicts))if(eq(conflicts[k],combined?.[k]))delete conflicts[k];
        const values=expand(next);
        if(combined)Object.assign(values,io.clean(combined));
        const cfg={params:combined,paramConflicts:conflicts};
        if(!await io.backup())throw Error();
        if(!same()){again=true;return;}
        if(setup || !eq(next,remote) || !eq(combined,remoteParams)) {
          const blob=await pack({kind:"unitka-sync-v1",rev:rev+1,prices:next,reference:ref,...(combined?{params:combined}:{})});
          const box=setup?await pack({kind:"unitka-key-v1",key:token}):undefined;
          if(!same()){again=true;return;}
          const result=await request("state",token,{base:rev,blob,box});
          if(result.rev!==rev+1)throw Error();
          rev=result.rev;at=result.at;
        }
        if(!same()){
          if(valid() && rev && io.read().meta?.rev===meta?.rev && JSON.stringify(next)!==JSON.stringify(remote))io.acceptBase({rev,at,base:flatten(values),pending,ref,...cfg});
          again=true;return;
        }
        const info={rev,at,base:flatten(values),pending,ref,...cfg};
        if(!io.apply(values,info)){
          notify("Цены ожидают обновления. Завершите редактирование и проверьте место на устройстве.",true);
          return;
        }
        ready(info);
      } catch(e) {
        if(e.code===409){again=true;return;}
        if(e.code===401 || setup)token=null;
        if(io.active())notify("Нет связи с общей базой. Цены сохранены на устройстве. Повторю автоматически.",true);
      } finally {
        running=false;
        if(again){again=false;queue(600);}
      }
    }
    function panel(enroll) {
      const esc=io.esc, {meta}=io.read();
      const entries=Object.entries(meta?.pending||{});
      const show=v=>v==null?"нет цены":io.rub(v);
      return `<div class="price-sync">
        <span data-sync-status class="${problem?"num-loss":""}" role="status">${esc(status)}</span>
        <button class="btn" type="button" data-sync-check>Синхронизировать</button>
        ${enroll && !meta?'<label>Первое подключение базы <input type="file" data-sync-init></label><button class="btn" type="button" data-sync-start>Подключить базу</button>':""}
        ${Object.keys(meta?.paramConflicts||{}).map(k=>`<p>Одновременно изменён параметр «${esc(io.names[k]||k)}». Действует общая версия.</p>
        <button type="button" class="btn" data-use="${esc(k)}">Оставить общую</button>
        <button type="button" class="btn" data-mine="${esc(k)}">Применить мою</button>`).join("")}
        ${entries.length?`<details><summary>Сравнить цены · ${entries.length}</summary>
        <p>Пока действует общая цена. Выберите, какую оставить на всех устройствах.</p>
        ${entries.map(([key,mine])=>{
          const [id,date]=JSON.parse(key);
          return `<div class="price-choice"><b>${esc(id)} ${esc(date)}</b>
          <button type="button" class="btn" data-shared="${esc(key)}">Общая · ${show(meta.base[key])}</button>
          <button type="button" class="btn" data-local="${esc(key)}">С этого устройства · ${show(mine)}</button></div>`;
        }).join("")}</details>`:""}
      </div>`;
    }
    function bind(root){
      const check=root.querySelector("[data-sync-check]");
      if(check)check.onclick=()=>{notify("Проверяю цены…");queue(0);};
      const init=root.querySelector("[data-sync-init]");
      if(init)root.querySelector("[data-sync-start]").onclick=async()=>{
        const f=init.files[0];
        if(!f || f.size!==64)return notify("Выберите файл подключения Юнитки.",true);
        let value;
        try{value=await f.text();}catch{return notify("Не удалось прочитать файл подключения.",true);}
        if(!/^[a-f0-9]{64}$/.test(value))return notify("Проверьте файл подключения.",true);
        clearTimeout(timer);
        while(running && init.isConnected)await new Promise(resolve=>setTimeout(resolve,100));
        if(!init.isConnected || !valid())return;
        notify("Подключаю общую базу…");
        await run(value);
      };
      for(const b of root.querySelectorAll("[data-use],[data-mine]"))b.onclick=()=>{
        const {meta,data}=io.read(),key=b.dataset.use||b.dataset.mine;
        const paramConflicts={...meta.paramConflicts},values=expand(flatten(data));
        if(b.dataset.mine) Object.assign(values,io.clean({...io.params(data),[key]:paramConflicts[key]}));
        delete paramConflicts[key];
        if(io.apply(values,{...meta,paramConflicts},true))changed();
      };
      for(const b of root.querySelectorAll("[data-local],[data-shared]"))b.onclick=()=>{
        const {meta,data}=io.read(), key=b.dataset.local||b.dataset.shared;
        if(!meta || !Object.hasOwn(meta.pending,key))return;
        const flat=flatten(data);
        if(b.dataset.local){
          if(meta.pending[key]===null)delete flat[key];else flat[key]=meta.pending[key];
        }
        const pending={...meta.pending};delete pending[key];
        if(io.apply(expand(flat),{...meta,pending},true))changed();
      };
    }
    window.addEventListener("offline",()=>{if(io.active())notify("Нет сети · цены на этом устройстве",true);});
    for(const name of ["online","pageshow","focus"])window.addEventListener(name,()=>queue());
    document.addEventListener("visibilitychange",()=>{if(!document.hidden)queue();});
    window.setInterval(()=>{if(valid())run();},30000);
    return {queue,changed,panel,bind,reset(){token=null;clearTimeout(timer);},status:()=>status};
  }
  window.UnitkaCostSync={connect,flatten,merge,expand};
})();
