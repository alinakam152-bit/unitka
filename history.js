(() => {
  "use strict";
  const {months,shift,fmt,options,years}=window.UnitkaPeriods;
  const labels=["Продажи после возвратов","Прибыль","Реклама","Продано, шт.","Возвраты","Комиссия","Логистика","Себестоимость","НДС","Налог","Маржа","ДРР"];
  const validMonth=m=>/^20\d\d-(0[1-9]|1[012])$/.test(m);
  const title=m=>months[+m.slice(5)-1]+" "+m.slice(0,4);
  const rounded=x=>Math.round(x*100)/100;
  const price=(x,i)=>x==null?"—":fmt(rounded(x))+(i>=10?" %":i===3?"":" ₽");
  function validate(data) {
    if(!/^20\d\d-\d\d-\d\d$/.test(data.end)||!validMonth(data.end.slice(0,7))) throw Error();
    const keys=Object.keys(data.months).sort();
    if(keys.at(-1)!==data.end.slice(0,7)||keys.some(k=>!validMonth(k)||!Array.isArray(data.months[k])||
      data.months[k].length!==10||data.months[k].some(n=>n!==null&&!Number.isFinite(n)))) throw Error();
    return data;
  }
  function total(rows) {
    const v=labels.slice(0,10).map((_,i)=>!rows.length||rows.some(r=>r?.[i]==null)?null:rows.reduce((s,r)=>s+Math.round(r[i]*100),0)/100);
    return [...v,...[1,2].map(i=>v[0]>0&&v[i]!=null?100*v[i]/v[0]:null)];
  }
  function history(el,input,initial,orders=false) {
    if((input.kind==="orders")!==orders)throw Error("Неверный тип отчёта");
    const names=labels.slice();
    if(orders){names[0]="Заказы без отмен";names[3]="Заказано, шт.";names[1]="Прибыль по заказам";}
    const {months:data,end}=validate(input);
    const keys=Object.keys(data).sort(), min=keys[0],max=keys.at(-1);
    const lastYear=max.slice(0,4), ys=years(min,max);
    const fullEnd=new Date(Date.parse(end)+86400000).getUTCDate()===1;
    let range=[lastYear+"-01",max], other=range.map(m=>shift(m,-12));
    const requested=initial && validMonth(initial[0]) && validMonth(initial[1]) && initial[0]<=initial[1];
    if (requested && initial[0]>=min && initial[0]<=max) {
      range=[initial[0],initial[1]>max?max:initial[1]];
    } else if (ys.length>=3 && (!fullEnd||!max.endsWith("-12"))) {
      range=[ys.at(-2)+"-01",ys.at(-2)+"-12"];
    }
    const pick=(m,id,label)=>`<label>${label}<select data-at="${id}">${options(keys.map(k=>[k,title(k)]),m)}</select></label>`;
    function read([a,b]) {
      const list=[];
      for(let m=a;m<=b;m=shift(m,1)) list.push(m);
      return {list,v:total(list.map(k=>data[k])),partial:!fullEnd&&list.includes(max)};
    }
    function products(list) {
      if(!orders || !input.positions)return "";
      const items=list.slice().reverse().flatMap(m=>(input.positions[m]||[]).map(row=>[m,...row]));
      if(!items.length)return "";
      const safe=v=>String(v).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
      const cols=["Месяц","Товар","Заказано, шт.","Сумма","Прибыль","Реклама","Комиссия","Логистика"];
      return `<details class="past-items"><summary>Товары по месяцам · ${items.length} строк</summary>
      <p>В строках товаров и групп учтено ${fmt(items.reduce((sum,r)=>sum+r[4],0))} из ${fmt(read(list).v[3])} шт. Итоги включают весь отчёт LiteStat. Прочерк означает, что показатель не сохранился.</p>
      <input type="search" aria-label="Поиск по истории заказов" placeholder="Артикул или название">
      <div class="history-table"><table><thead><tr>${cols.map(x=>`<th>${x}</th>`).join("")}</tr></thead>
      <tbody>${items.map(([m,id,offer,name,n,sum,profit,ads,fee,logi])=>`<tr><th>${title(m)}</th><td>${safe(offer)} · ${safe(id)}<br><small>${safe(name)}</small></td>
      <td>${price(n,3)}</td>${[sum,profit,ads,fee,logi].map(x=>`<td>${Number.isFinite(x)?price(x,0):"—"}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <p hidden>Совпадений в сохранённых строках нет.</p></details>`;
    }
    el.oninput=e=>{
      if(!e.target.matches(".past-items input"))return;
      const panel=e.target.closest(".past-items"), needle=e.target.value.trim().toLowerCase();
      let count=0;
      for(const row of panel.querySelectorAll("tbody tr")) {
        row.hidden=!row.cells[1].textContent.toLowerCase().includes(needle);
        if(!row.hidden)count++;
      }
      panel.querySelector("p:last-child").hidden=count>0;
    };
    function draw() {
      const a=read(range),b=read(other), partial=a.partial||b.partial;
      const gaps=orders?[...new Set([...a.list,...b.list])].filter(m=>data[m]?.[3]===0):[];
      const diff=i=>{
        if(gaps.length||a.v[i]==null||b.v[i]==null||partial||a.list.length!==b.list.length) return "—";
        const d=rounded(a.v[i]-b.v[i]);
        return (d>0?"+":"")+(i>=10?fmt(d)+" п. п.":price(d,i));
      };
      const missing=[...new Set([...a.list,...b.list])].filter(m=>data[m]&&data[m][1]==null);
      const short=r=>r[0]===r[1]?title(r[0]):r[0].split("-").reverse().join(".")+" – "+r[1].split("-").reverse().join(".");
      const ids=[0,1,10,2,11,3,4,5,6,7,8,9];
      el.innerHTML=`<div class="history-top"><h2>${orders?"История заказов":"История бизнеса"}</h2><span>LiteStat · Все магазины · по ${end.split("-").reverse().join(".")}</span></div>
        ${requested&&(initial[0]<min||initial[0]>max)?'<p class="history-warn">В архиве нет выбранного периода. Показаны доступные годы.</p>':""}
        <div class="history-years">${ys.map(y=>`<button data-annual="${y}" aria-pressed="${range[0]===y+"-01"&&range[1]===(y===lastYear?max:y+"-12")}">${y}${y===lastYear&&(!fullEnd||!max.endsWith("-12"))?" · неполный":""}</button>`).join("")}</div>
        <div class="history-filter">${[range,other].map((r,i)=>`<fieldset><legend>${i?"Сравнить с":"Период"}</legend>${pick(r[0],2*i,"С")}${pick(r[1],2*i+1,"По")}</fieldset>`).join("")}</div>
        <div class="history-tools"><button data-prev ${shift(range[0],-12)<min?"disabled":""}>Годом ранее</button>
        <button data-last ${shift(range[0],-a.list.length)<min?"disabled":""}>Предыдущий период</button></div>
        ${partial?`<p class="history-warn">${title(max)} · данные по ${+end.slice(-2)} число. Разница за неполный месяц скрыта.</p>`:""}
        ${gaps.length?`<p class="history-warn">В отчёте по заказам нет позиций за ${gaps.map(title).join(", ")}. В финансовой сводке продажи есть. Итоги заказов неполные, разница скрыта.</p>`:""}
        ${orders?'<p class="muted small">По дате заказа, все схемы. Суммы отличаются от финансовой сводки по дате продажи. Прочерк означает, что показатель не выделен в отчёте.</p>':""}
        ${missing.length?`<p class="history-warn">В отчёте нет прибыли за ${missing.map(title).join(", ")}. Итог прибыли и маржи за этот период скрыт.</p>`:""}
        ${a.list.length!==b.list.length?"<p>Для расчёта разницы выберите одинаковое число месяцев.</p>":""}
        <div class="history-table comparison"><table><thead><tr><th>Показатель</th><th>${short(range)}</th><th>${short(other)}</th><th>Разница</th></tr></thead>
        <tbody>${ids.map(i=>`<tr><th>${names[i]}</th><td data-label="${short(range)}">${price(a.v[i],i)}</td><td data-label="${short(other)}">${price(b.v[i],i)}</td><td data-label="Разница">${diff(i)}</td></tr>`).join("")}</tbody></table></div>
        ${products(a.list)}
        <h3>По месяцам · ${short(range)}</h3>
        <div class="history-table"><table><thead><tr><th>Месяц</th>${ids.map(i=>`<th>${names[i]}</th>`).join("")}</tr></thead><tbody>
        ${a.list.map(m=>{const row=total([data[m]]);return `<tr><th><button data-one="${m}">${title(m)}${m===max&&!fullEnd?" *":""}</button></th>${ids.map(i=>`<td>${price(row[i],i)}</td>`).join("")}</tr>`;}).join("")}
        </tbody></table></div><p class="muted small">Расходы показаны положительными суммами. Маржа и ДРР рассчитаны от ${orders?"суммы заказов без отмен":"продаж после возвратов"}. Архив сохраняет прибыль и себестоимость из отчёта. Настройки Юнитки на эти суммы не влияют.</p>`;
    }
    function auto() {

      if(shift(range[0],-12)>=min) other=range.map(m=>shift(m,-12));
      else if(shift(range[1],12)<=max) other=range.map(m=>shift(m,12));
      else if(other[0]<min) other=[min,max];
    }
    el.onchange=e=>{
      if(!e.target.matches("select[data-at]"))return;
      const i=+e.target.dataset.at,r=i<2?range:other;
      r[i%2]=e.target.value;
      if(r[0]>r[1]) r[1-i%2]=e.target.value;
      if(i<2) auto();
      draw();
    };
    el.onclick=e=>{
      const t=e.target.dataset;
      if(t.annual) {range=[t.annual+"-01",t.annual===lastYear?max:t.annual+"-12"];auto();}
      else if(t.one) {range=[t.one,t.one];auto();el.scrollIntoView();}
      else if("prev" in t) auto();
      else if("last" in t) other=[shift(range[0],-read(range).list.length),shift(range[0],-1)];
      else return;
      draw();
    };
    auto();draw();
  }
  window.UnitkaHistory={history,validate,total};
})();
