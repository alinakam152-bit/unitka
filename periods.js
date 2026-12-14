(() => {
  "use strict";
  const months = "Январь Февраль Март Апрель Май Июнь Июль Август Сентябрь Октябрь Ноябрь Декабрь".split(" ");
  const pad = n => String(n).padStart(2, "0");
  const shift = (m,n) => new Date(Date.UTC(+m.slice(0,4), +m.slice(5,7)-1+n, 1)).toISOString().slice(0,7);
  const day = (d,n) => new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
  const human = d => d.split("-").reverse().join(".");
  const fmt = n => n.toLocaleString("ru-RU",{maximumFractionDigits:2});
  const options = (arr,v) => arr.map(([k,t])=>`<option value="${k}" ${k===v?"selected":""}>${t}</option>`).join("");
  const years = (min,max) => Array.from({length: +max.slice(0,4)- +min.slice(0,4)+1},(_,i)=>String(+min.slice(0,4)+i));
  function open(form) {
    const {from,to} = form.elements, min=from.min, max=from.max;
    let a=from.value,b=to.value,pending=false;
    const small=matchMedia("(max-width: 700px)").matches;
    const lo=min.slice(0,7), hi=max.slice(0,7), count=small||hi===lo?1:2;
    let cursor=a.slice(0,7);
    const dialog=document.createElement("dialog");
    dialog.className="dates52";
    dialog.setAttribute("aria-label","Выбор периода");
    document.body.append(dialog);
    dialog.onclose=()=>dialog.remove();
    const current=hi+"-01", year=hi.slice(0,4)+"-01-01";
    const presets=[["Сегодня",max],["Вчера",day(max,-1),day(max,-1)],["7 дней",day(max,-6)],["28 дней",day(max,-27)],
      ["Этот месяц",current],["Прошлый месяц",shift(hi,-1)+"-01",day(current,-1)],
      ["Этот квартал",shift(hi,-((+hi.slice(5)-1)%3))+"-01"],["Этот год",year],["Прошлый год",shift(year,-12)+"-01",day(year,-1)]];
    function grid(m,i) {
      const first=m+"-01", offset=(new Date(first).getUTCDay()+6)%7;
      const length=+day(shift(m,1)+"-01",-1).slice(-2);
      const opts=months.flatMap((name,j)=>{
        const id=m.slice(0,5)+pad(j+1);
        return id<lo||id>hi?[]:[[id,name]];
      });
      return `<section><div class="date-head">
        <select data-month="${i}" aria-label="Месяц ${i+1}">${options(opts,m)}</select>
        <select data-year="${i}" aria-label="Год ${i+1}">${options(years(lo,hi).map(y=>[y,y]),m.slice(0,4))}</select></div>
        <button class="month70" data-whole="${m}">${first<min?"С "+human(min):m===hi && day(shift(m,1)+"-01",-1)>max?"С начала месяца":"Весь месяц"}</button>
        <div class="date-grid">${"Пн Вт Ср Чт Пт Сб Вс".split(" ").map(x=>"<b>"+x+"</b>").join("")}
        ${Array.from({length},(_,j)=>{
          const d=m+"-"+pad(j+1);
          return `<button data-date="${d}" aria-label="${human(d)}" ${j?"":'style="grid-column:'+(offset+1)+'"'}
            ${d<min||d>max?"disabled":""} aria-pressed="${d===a||d===b}" class="${d>a&&d<b?"between":""} ${d===max?"today":""}">${j+1}</button>`;
        }).join("")}</div></section>`;
    }
    function draw() {
      const last=shift(hi,1-count);
      cursor=cursor<lo?lo:cursor>last?last:cursor;
      dialog.innerHTML=`<header><button data-move="-1" aria-label="Назад на месяц" ${cursor===lo?"disabled":""}>‹</button>
        <strong>${human(a)} → ${pending?"Конец периода":human(b)}</strong>
        <button data-move="1" aria-label="Вперёд на месяц" ${cursor===last?"disabled":""}>›</button></header>
        <div class="date-layout"><aside>${presets.map(([label,start,end=max],i)=>`<button data-pick="${i}" ${start<min?(i>=5?'class="to-archive"':"disabled"):""} aria-pressed="${start===a&&end===b&&!pending}">${label}${start<min&&i>=5?" ↗":""}</button>`).join("")}</aside>
        ${grid(cursor,0)}${count===2?grid(shift(cursor,1),1):""}</div>
        <footer><span>${pending?"Выберите конец или примените один день":"Доступно с "+human(min)}</span>
        <button data-close>Отмена</button><button data-apply>Применить</button></footer>
        <a href="#/finance/history">↗ История по месяцам и годам</a>`;
    }
    function apply() {
      from.value=a; to.value=b;
      dialog.close(); form.requestSubmit();
    }
    dialog.onchange=e=>{
      const t=e.target, i=+(t.dataset.month??t.dataset.year);
      const next=t.dataset.year!=null?t.value+shift(cursor,i).slice(4):t.value;
      cursor=shift(next<lo?lo:next>hi?hi:next,-i);
      draw();
    };
    dialog.onclick=e=>{
      if(e.target.closest("a")) return dialog.close();
      const btn=e.target.closest("button");
      if(!btn) return;
      const t=btn.dataset;
      if("close" in t) return dialog.close();
      if("apply" in t) return apply();
      if(t.whole) {
        const first=t.whole+"-01",last=day(shift(t.whole,1)+"-01",-1);
        a=first<min?min:first;b=last>max?max:last;
        return apply();
      }
      if(t.move) cursor=shift(cursor,+t.move);
      if(t.pick!=null) {
        const [,start,end=max]=presets[t.pick];
        if(start<min) {
          dialog.close();
          location.hash="#/finance/history?period="+start.slice(0,7)+","+end.slice(0,7);
          return;
        }
        a=start;b=end;return apply();
      }
      if(t.date) {
        if(pending) {
          b=t.date;if(b<a) [a,b]=[b,a];
          return apply();
        }
        a=b=t.date;pending=true;
      }
      draw();
    };
    draw();dialog.showModal();
  }
  document.addEventListener("click",e=>{
    const trigger=e.target.closest("[data-calendar]");
    if(trigger) open(trigger.form);
  });
  window.addEventListener("hashchange",()=>document.querySelector("dialog.dates52")?.close());
  window.UnitkaPeriods={months,shift,fmt,options,years};
})();
