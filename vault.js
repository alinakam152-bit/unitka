/* Снимки только себестоимости. Фраза не записывается в архив. */
(() => {
  "use strict";
  const bytes = n => crypto.getRandomValues(new Uint8Array(n));
  const encode = v => btoa(Array.from(v,x=>String.fromCharCode(x)).join(""));
  async function seal(text,phrase) {
    const salt=bytes(16), iv=bytes(12), iter=310000;
    const base=await crypto.subtle.importKey("raw",new TextEncoder().encode(phrase.normalize("NFC")),"PBKDF2",false,["deriveKey"]);
    const key=await crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:iter,hash:"SHA-256"},base,{name:"AES-GCM",length:256},false,["encrypt"]);
    const packed=await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
    const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,packed);
    return JSON.stringify({v:1,iter,salt:encode(salt),iv:encode(iv),data:encode(new Uint8Array(cipher))});
  }
  function db() {
    return new Promise((ok,fail)=>{
      const req=indexedDB.open("unitka-cost-versions",1);
      req.onupgradeneeded=()=>req.result.createObjectStore("versions",{autoIncrement:true});
      req.onerror=()=>fail(req.error);
      req.onsuccess=()=>ok(req.result);
    });
  }
  async function storage(fn,write=false) {
    const conn=await db();
    try {
      return await new Promise((ok,fail)=>{
        const tx=conn.transaction("versions",write?"readwrite":"readonly");
        const result=fn(tx.objectStore("versions"));
        tx.oncomplete=()=>ok(result.result);
        tx.onabort=()=>fail(tx.error);
      });
    } finally {conn.close();}
  }
  let queue=Promise.resolve(), last="", failed=false;
  async function list() {return storage(s=>s.getAll());}
  function snapshot(costs,costHistory,phrase,decrypt) {
    if(!phrase) return Promise.resolve(false);
    const data=JSON.stringify({costs,costHistory});
    if(data===last || (!Object.keys(costs).length&&!Object.keys(costHistory).length)) return queue.then(()=>!failed);
    last=data;
    queue=queue.then(async()=>{
      const previous=(await list()).at(-1);
      if(previous) {
        try {
          const old=await decrypt(previous.enc,phrase);
          if(JSON.stringify(old.data)===data) {failed=false;return;}
        } catch { /* Снимок от другой фразы оставляем как есть. */ }
      }
      const at=new Date().toISOString();
      const enc=await seal(JSON.stringify({kind:"unitka-cost-v1",at,data:JSON.parse(data)}),phrase);
      if(JSON.stringify((await decrypt(enc,phrase)).data)!==data) throw Error();
      await storage(s=>s.add({at,enc}),true);
      failed=false;
    }).catch(()=>{last="";failed=true;document.dispatchEvent(new Event("unitka-backup-error"));});
    return queue.then(()=>!failed);
  }
  async function panel(el,phrase,decrypt,download,restore) {
    if(!el||!phrase)return;
    await queue;
    let items;
    try {items=(await list()).reverse();} catch {el.textContent="Не удалось прочитать локальные копии. Скачайте обычную копию данных.";return;}
    if(!el.isConnected)return;
    el.innerHTML=`<h3>Зашифрованные копии себестоимости</h3>
      <p class="muted small">Автоматически при изменении цен. Копии остаются в этом браузере и могут пропасть при очистке данных. Сохраните файл отдельно для переноса или восстановления с той же фразой.</p>
      ${failed?"<p>Последняя копия не сохранена</p>":""}
      <div class="btn-row">${items.length?`<select aria-label="Дата копии">${items.map(({at},i)=>`<option value="${i}">${new Date(at).toLocaleString("ru-RU",{timeZone:"Asia/Yekaterinburg"})} Екб</option>`).join("")}</select>
      <button class="btn" data-download>Скачать зашифрованную копию</button>
      <button class="btn" data-review>Проверить копию</button>`:"Нет локальных копий"}
      <button class="btn" data-open>Открыть файл .enc</button><input type="file" accept=".enc" hidden></div>
      <div role="status"></div>`;
    const current=()=>items[+el.querySelector("select").value];
    const status=el.querySelector('[role=status]');
    const file=el.querySelector("input");
    let revision=0;
    const review=async enc=>{
      const token=++revision;status.replaceChildren();
      try {
        const f=JSON.parse(enc);
        if(f.iter!==310000||f.v!==1)throw Error();
        const obj=await decrypt(enc,phrase);
        if(obj.kind!=="unitka-cost-v1"||!obj.data?.costs||!obj.data.costHistory)throw Error();
        if(token!==revision)return;
        const {costs,costHistory}=obj.data;
        status.textContent=`Копия от ${new Date(obj.at).toLocaleString("ru-RU",{timeZone:"Asia/Yekaterinburg"})} Екб · ручных цен ${Object.keys(costs).length} · записей истории ${Object.values(costHistory).reduce((s,v)=>s+Object.keys(v).length,0)}. `;
        const button=document.createElement("button");
        button.className="btn";button.textContent="Восстановить себестоимость";
        button.onclick=()=>restore(obj.data);
        status.append(button);
      } catch {status.textContent="Не удалось проверить файл. Проверьте копию и фразу.";}
    };
    if(items.length) {
      el.querySelector("select").onchange=()=>{revision++;status.replaceChildren();};
      el.querySelector("[data-download]").onclick=()=>download("unitka-cost-"+current().at.slice(0,10)+".enc",current().enc,"application/octet-stream");
      el.querySelector("[data-review]").onclick=()=>review(current().enc);
    }
    el.querySelector("[data-open]").onclick=()=>file.click();
    file.onchange=async()=>{if(file.files[0])await review(await file.files[0].text());file.value="";};
  }
  window.UnitkaVault={seal,snapshot,panel};
})();
