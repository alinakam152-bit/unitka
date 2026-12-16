/* Склад. В расчёты прибыли не записывает ничего. */
(() => {
  "use strict";
  const sections={balance:"Остатки",supply:"Поставки",storage:"Платное хранение",sale:"Ликвидация"};
  const nav=view=>'<nav class="tabs wh-tabs" aria-label="Разделы склада">'+Object.entries(sections).map(([k,t])=>
    '<a href="#/analytics/stock?view='+k+'" '+(view===k?'class="on" aria-current="page"':'')+'>'+t+'</a>').join("")+'</nav>';
  const key="unitka-warehouse-v1";
  let samples={};
  const dayDiff=(date,today)=>Math.round((Date.parse(date)-Date.parse(today))/86400000);
  function forecast(qty,rate,date,today,speed){
    const days=date?dayDiff(date,today):null;
    const goal=days>0&&qty!=null?Math.ceil(qty/days):null;
    const left=days!=null&&qty!=null&&(days<=0||speed!=null)?Math.max(0,Math.ceil(qty-Math.max(days,0)*(speed||0))):null;
    const daily=qty!=null&&rate!=null?qty*rate:null;
    return {days,goal,left,daily};
  }
  // Ozon reports the END of an allowance. It is not a guaranteed billing date.
  function placement(shop,sku,today){
    const src=shop.placement||{},sup=src.supplies,prod=src.products;
    const active=x=>x&&!x.stale&&dayDiff(today,x.at)>=0&&dayDiff(today,x.at)<=1;
    const supply=sup?.items?.[sku],charges=prod?.items?.[sku];
    const lots=active(sup)&&supply?.stock>0?supply.lots.filter(([at])=>at>=today):[];
    const fee=active(prod)&&charges?charges.cents/100:null;
    return {sup,prod,supply,charges,lots,fee,until:lots[0]?.[0]||"",
      stale:!!((sup&&!active(sup))||(prod&&!active(prod)))};
  }
  async function mount(ctx){
    const {root,view,D,IX,reportStores,ordRows,aggFin,addDays,calc,orderIssue,storeOk,today,esc,chip,thumb,storeName,rub2,int,dm,dmy,toast,csv,download,decrypt,phrase}=ctx;
    const supply=view==="supply",sale=view==="sale";
    let plans={},locked=false,raw=null;
    try{
      if(D.demo)plans=samples;
      else {
        raw=localStorage.getItem(key);
        if(raw)plans=await decrypt(raw,phrase);
        if(!phrase||!plans||typeof plans!=="object")throw Error();
      }
    }catch{locked=true;plans={};}
    if(!root.isConnected)return;
    const shops=reportStores(), end=addDays(IX.today,-1),start=addDays(end,-13);
    const all=ordRows(start,end,"all"), mp=ordRows(start,end,"fbo"), fbs=ordRows(start,end,"fbs");
    const sums=new Map();
    for(const shop of shops){
      if(!shop.finTo)continue;
      if(!sums.has(shop.finTo))sums.set(shop.finTo,aggFin(addDays(shop.finTo,-27),shop.finTo,{allocate:false}));

    }
    const dash="—",money=v=>v==null?dash:rub2(v),qty=v=>v==null?dash:int(v);
    const n=(v)=>Number.isFinite(v)&&v>=0?v:null;
    const readKey=p=>JSON.stringify([p.store,String(p.sku),p.offerId]);
    function build(){
      const result=[];
      for(const p of D.products){
        if(!storeOk(p.pid))continue;
        const shop=IX.stores.get(p.store);if(!shop)continue;
        const st=D.stocks?.[p.pid], plan=plans[readKey(p)]||{};
        const a=sums.get(shop.finTo)?.byP.get(p.pid);
        const oz=p.mp==="ozon",auto=oz?placement(shop,p.sku,today):null;
        const fee=oz?auto.fee:a?.stor??null, r=a?calc(p.pid,a):null;
        const gain=r&&!r.missingCostUnits?r.profit:null;
        const reliable=dayDiff(today,IX.today)<=1&&!orderIssue(shop)&&shop.ok!==false&&(shop.orderFrom||IX.ordMin)<=start&&Array.isArray(D.ordersFbs);
        const pace=(map)=>{
          const o=map.get(p.pid);
          if(!reliable||!all.has(p.pid))return null;
          return o?Math.max(0,o.qty-o.cq)/14:0;
        };
        for(const scheme of supply?["fbo","fbs"]:["fbo"]){
          const local=scheme==="fbs", label=local?"FBS":p.mp==="wb"?"FBW":"FBO";
          const stock=shop.stockPartial?null:n(st?.[scheme]),speed=pace(local?fbs:mp);
          const amount=supply?stock:plan.amount??stock;
          const rate=plan.rate??null,date=plan.date||auto?.until||"";
          const apiDate=!!date&&!plan.date;
          const riskQty=apiDate?auto.supply.stock:amount;
          const fc=forecast(amount,rate,date,today,speed);
          if(apiDate&&plan.amount==null)Object.assign(fc,{left:null,goal:null});
          const coverage=stock!=null&&speed>0?stock/speed:null;
          const flagged=plan.sale||(fee>0&&amount>0)||(fc.days!=null&&fc.days<=14&&riskQty>0);
          const rank=fee>0?0:fc.days==null?6:fc.days<=0?1:fc.days<7?2:fc.days<=14?3:fc.days<=30?4:5;
          const status=apiDate&&!fee?(fc.days===0?"Сегодня · ":"До ")+dm(date):riskQty===0&&!fee?"Нет остатка":["Были списания","Проверить срок","До 7 дней","7–14 дней","15–30 дней","Более 30 дней","Нет даты"][rank];
          if(supply&&!(stock>0||speed>0))continue;
          result.push({p,auto,apiDate,riskQty,plan,st,label,local,amount,stock,speed,fee,gain,coverage,flagged,rank,status,rate,date,...fc});
        }
      }
      return result.sort((a,b)=>supply?(a.coverage??Infinity)-(b.coverage??Infinity)||(b.speed||0)-(a.speed||0):
        Number(!!b.plan.sale)-Number(!!a.plan.sale)||a.rank-b.rank||(a.days??Infinity)-(b.days??Infinity)||(b.fee||0)-(a.fee||0)||(b.amount||0)-(a.amount||0));
    }
    let rows=build(),visible=[],limit=30;
    root.className="wh94";
    const metric=(t,v)=>`<div><small>${t}</small><b>${v}</b></div>`;
    root.innerHTML=`<section class="wh-hero"><div class="wh-top"><h2>${sections[view]}</h2><button class="btn" id="wh-export">Скачать CSV</button></div>
      <div class="wh-metrics"></div><p></p></section>
      <p class="wh-note">Снимок · ${dmy(IX.today)} МСК${dayDiff(today,IX.today)>1?" · устарел, план приостановлен":""} · ${shops.length>1?"по выбранным магазинам":esc(shops[0]?.name)}${shops.some(s=>!s.finTo||s.ok===false||s.stockPartial)?" · данные неполные":""}</p>
      <div class="wh-tools"><input type="search" aria-label="Поиск по складу" placeholder="Название или артикул">
      <select aria-label="Показать товары">${(supply?[["all","Все схемы"],["low","До 7 дней"],["mp","FBO / FBW"],["fbs","FBS"]]:
        sale?[["watch","Кандидаты"],["marked","Отмечены вручную"],["all","Все товары"]]:
        [["all","Все товары"],["paid","Были списания"],["api","Сроки Ozon"],["soon","Срок до 14 дней"],["unknown","Нет даты"]]).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join("")}</select>
      ${supply?'<label>Запас на <input type="number" min="1" max="180" value="14" aria-label="План в днях"> дн.</label>':""}</div>
      <details class="wh-help"><summary>Как посчитано и когда обновлено</summary>
      <p>Остатки доступны к продаже по данным площадки. Резерв и возвраты не прибавлены. FBS может повторять один физический запас. Не суммируйте его с другими витринами.</p>
      <p>Спрос по каждой схеме после отмен за 14 дней, ${dm(start)}–${dm(end)} МСК. Недостающие данные отмечены прочерком. План — спрос на выбранный срок минус доступное количество, с округлением вверх. Перед отгрузкой вычтите поставки в пути.</p>
      <p>Для WB показано хранение за 28 дней, для Ozon — отдельный отчёт FBO по товарам за 6 дней по Москве. Дата по поставке — конец периода по данным Ozon. Плата зависит от оставшихся льгот по товару. Прошлые списания не подтверждают плату сегодня.</p>
      <p>Вклад за 28 дней рассчитан до общих затрат по настройкам «Юнитки». Плату из отчёта размещения повторно не вычитаем. В финансовой статье хранения Ozon также бывают перемещения и услуги партнёров.</p>
      <p>Сроки Ozon показаны при положительном складском остатке из отчёта и оставшемся лимите по поставке. Склад поставки может отличаться от текущего. Приоритет у введённой вручную даты. Очистите её, чтобы вернуться к срокам Ozon. Для расчёта темпа по отдельной партии укажите количество. Тариф вводится вручную, прогноз на 30 платных дней при постоянном объёме.</p>
      ${shops.filter(s=>s.mp==="ozon").map(s=>{
        const {sup,prod,stale}=placement(s,"",today);
        return `<p>${esc(s.name)} · сроки ${sup?dmy(sup.at):"нет данных"} · размещение ${prod?dm(prod.start)+"–"+dmy(prod.at):"нет данных"}${stale?" · предыдущий отчёт исключён из сигналов":""}</p>`;
      }).join("")}
      ${shops.map(s=>`<p>${esc(s.name)} · отчёт по ${s.finTo?dmy(s.finTo):dash} · склад ${s.updatedAt?dmy(new Date(Date.parse(s.updatedAt)+10800000).toISOString().slice(0,10)):dash}${s.stockPartial?" · неполные остатки":""}${orderIssue(s)?" · неполные заказы":""}</p>`).join("")}</details>
      ${locked?'<p>Локальные данные партий недоступны. Сохранение отключено.</p>':""}
      <div class="wh-total" aria-live="polite"></div><div class="wh-rows"></div><button id="wh-more" class="btn">Показать ещё</button>`;
    const q=s=>root.querySelector(s),search=q('input[type=search]'),filter=q("select"),horizon=q('input[type=number]');
    const horizonDays=()=>Math.min(180,Math.max(1,Math.trunc(+horizon?.value||14)));
    const need=r=>r.speed==null||r.stock==null?null:Math.max(0,Math.ceil(r.speed*horizonDays()-r.stock-1e-8));
    function paint(){
      const feeRows=rows.filter(r=>r.fee!=null),near=r=>r.days!=null&&r.days<=14&&r.riskQty>0;
      const feeTotal=mp=>{
        const set=mp==="ozon"?shops.filter(s=>s.mp==="ozon"&&s.placement?.products&&!s.placement.products.stale&&dayDiff(today,s.placement.products.at)<=1&&dayDiff(today,s.placement.products.at)>=0)
          .flatMap(s=>Object.values(s.placement.products.items).map(r=>r.cents/100)):feeRows.filter(r=>r.p.mp===mp).map(r=>r.fee);
        return set.length?money(set.reduce((a,b)=>a+b,0)):dash;
      };
      const ozone=shops.filter(x=>x.mp==="ozon"),both=ozone.length>0&&shops.length>ozone.length;
      const val=feeTotal(ozone.length?"ozon":"wb");
      q(".wh-metrics").innerHTML=supply?metric("До 7 дней запаса",rows.filter(r=>r.coverage!=null&&r.coverage<=7).length)+metric("Нет в продаже при спросе",rows.filter(r=>r.coverage===0).length)+metric("Период спроса",dm(start)+" – "+dm(end)):
        metric(ozone.length?"Ozon · FBO за 6 дней":"WB · хранение за 28 дней",val)+(both?metric("WB · 28 дней",feeTotal("wb")):metric("Списания по SKU",rows.filter(r=>r.fee>0).length))+metric(sale?"Отмечено вручную":"Срок до 14 дней",rows.filter(sale?r=>r.plan.sale:near).length);
      q(".wh-hero p").textContent=supply?"По заказам без отмен. FBS сверяйте с физическим запасом.":sale?"Остатки со списаниями, близкие сроки и ваши отметки. Цены не меняются.":ozone.length?"Срок Ozon показывает конец льготного периода поставки. Точную плату смотрите в деталях.":"Срок и тариф WB вводятся вручную.";
      if(!supply&&ozone.length){
        const gaps=ozone.filter(s=>{const x=placement(s,"",today);return !x.sup||!x.prod||x.stale||x.prod.at<x.prod.end});
        if(gaps.length)q(".wh-hero p").textContent+=" Неполные данные · "+gaps.map(s=>s.name).join(", ")+".";
      }
      const term=search.value.trim().toLowerCase();
      visible=rows.filter(r=>[r.p.name,r.p.offerId,r.p.sku,storeName(r.p.store),r.plan.wh,...(r.auto?.lots||[]).map(x=>x[1])].join(" ").toLowerCase().includes(term)&&
        ({all:true,low:r.coverage!=null&&r.coverage<=7,mp:!r.local,fbs:r.local,paid:r.fee>0,api:!!r.auto?.until,soon:near(r),unknown:!r.date,watch:r.flagged,marked:r.plan.sale}[filter.value]));
      q(".wh-total").textContent="Найдено · "+visible.length;
      q(".wh-rows").innerHTML=visible.slice(0,limit).map((r,i)=>{
        const {p,st,plan,amount,speed,days,left,goal,daily,stock,coverage,fee,gain}=r;
        const source=r.auto;
        const placementInfo=!source||supply?"":`<div class="wh-source">
          ${source.until?`<b>Ozon · ближайший срок ${dmy(source.until)}</b> · ${esc(source.lots[0][1]||"склад не указан")}${plan.date?" · выбрана ручная дата":""}<small>В отчёте по поставкам · ${qty(source.supply.stock)} шт. по всему товару на ${dm(source.sup.at)}</small>`:""}
          ${source.lots.length>1?`<details><summary>Все сроки по складам · ${source.lots.length}</summary>${source.lots.map(([day,wh])=>`<div>${dmy(day)} · ${esc(wh||"склад не указан")}</div>`).join("")}</details>`:""}
          ${source.charges&&fee!=null?`<details><summary>Факт FBO · ${dm(source.prod.start)}–${dm(source.prod.at)} · ${money(fee)}</summary>${source.charges.history.map(([d,w,count,cents])=>`<div>${dm(d)} · ${esc(w)} · ${qty(count)} шт. · ${money(cents/100)}</div>`).join("")||"Платных экземпляров в отчёте нет."}</details>`:""}
        </div>`;
        const dateText=r.apiDate?(days===0?"Срок сегодня":"До конца периода "+days+" дн."):days==null?"Срок неизвестен":days>0?"До оплаты "+days+" дн.":"Дата наступила";
        const needText=r.apiDate&&plan.amount==null?"Для расчёта темпа укажите остаток конкретной партии.":left==null?"Уточните дату, остаток и спрос":left===0?"По темпу партия успевает распродаться":days<=0?"Сверьте платный остаток и стоимость вывоза":"К сроку останется около "+qty(left)+" шт.";
        const fields=supply?metric("Доступно, шт.",qty(stock))+metric("Заказов в день",speed==null?dash:speed.toFixed(2).replace(".",","))+metric("Запас, дней",coverage==null?dash:Math.round(coverage*10)/10)+metric("Пополнить, шт.",qty(need(r))):
          metric("Доступно, шт.",qty(stock))+metric(source?"FBO · 6 дней":"Хранение · 28 дн.",money(fee))+metric("Прогноз за сутки",money(daily))+metric("За 30 платных дней",money(daily==null?null:daily*30));
        return `<article><header><a class="wh-name" href="#/item/${encodeURIComponent(p.pid)}">${thumb(p)}<span><b>${esc(p.name)}</b><small>${esc(p.sku)} · ${esc(p.offerId)} · ${esc(storeName(p.store))} · ${r.label}</small></span></a>
          <span class="wh-pill ${supply?(coverage!=null&&coverage<=7?"hot":""):r.rank<4?"hot":""}">${supply?(coverage==null?"Без оценки":coverage<=7?"Проверить запас":"Больше недели"):r.status}</span></header>
          <div class="wh-grid">${fields}</div>${placementInfo}
          ${supply?"":`<div class="wh-note">${plan.wh?esc(plan.wh)+" · ":""}${plan.date?dmy(plan.date)+" · ":""}${dateText} · Возвраты в пути, шт. ${qty(st?.fromClient)} · Вклад ${money(gain)}</div>
          ${r.date||sale?`<p>${needText}${goal!=null?" · Цель "+goal+" шт./день":""}${plan.amount!=null?" · В партии "+qty(plan.amount)+" шт.":""}</p>`:""}
          <details><summary>${plan.sale?"В ликвидации · ":""}Партия и тариф</summary>
          <form data-row="${i}"><label>Склад<input name="wh" maxlength="80" value="${esc(plan.wh||"")}"></label>
          <label>Первый платный день вручную<input name="date" type="date" min="2020-01-01" max="2099-12-31" value="${esc(plan.date||"")}"></label>
          <label>Остаток партии, шт.<input name="amount" type="number" min="0" max="9999999" step="1" placeholder="По витрине" value="${plan.amount??""}"></label>
          <label>₽ за 1 шт. в сутки<input name="rate" type="number" min="0" max="999999" step="any" value="${r.rate??""}"></label>
          <label class="wh-check"><input name="sale" type="checkbox" ${plan.sale?"checked":""}> В ликвидацию</label>
          <button class="btn" ${locked?"disabled":""}>Сохранить</button></form>
          <small>${D.demo?"Демо · до перезагрузки":"Зашифровано только на этом устройстве"}${plan.at?" · введено "+dmy(plan.at):""}. Ручной остаток обновляйте после продаж. Чтобы вернуться к витрине, очистите поле.</small></details>`}
        </article>`;
      }).join("")||'<p>Нет подходящих товаров. Проверьте фильтр и магазин.</p>';
      q("#wh-more").hidden=visible.length<=limit;
    }
    root.onsubmit=async e=>{
      e.preventDefault();
      const f=e.target,r=visible[+f.dataset.row];if(!r||locked)return;
      const data=new FormData(f),number=k=>data.get(k)===""?null:Number(data.get(k));
      const next={...plans,[readKey(r.p)]:{wh:data.get("wh"),date:data.get("date"),sale:data.has("sale"),amount:number("amount"),rate:number("rate"),at:today}};
      f.querySelector("button").disabled=true;
      try{
        if(D.demo)samples=next;
        else{
          const enc=await window.UnitkaVault.seal(JSON.stringify(next),phrase);
          if(!root.isConnected)return;
          if(localStorage.getItem(key)!==raw)throw Error();
          localStorage.setItem(key,enc);raw=enc;
        }
        plans=next;rows=build();paint();toast("Расчёт обновлён");
      }catch{toast("Не сохранено. Проверьте хранилище и обновите страницу.");f.querySelector("button").disabled=false;}
    };
    search.oninput=filter.onchange=()=>{limit=30;paint();};
    if(horizon)horizon.onchange=()=>{horizon.value=horizonDays();paint()};
    q("#wh-more").onclick=()=>{limit+=30;paint()};
    q("#wh-export").onclick=()=>{
      const safe=t=>typeof t==="string"&&/^\s*[=+@-]/.test(t)?"'"+t:t;
      const table=visible.map(r=>[storeName(r.p.store),r.p.sku,r.p.offerId,r.p.name,r.label,r.stock,r.speed,...(supply?[r.coverage,need(r)]:[r.fee,r.auto?.prod?.start,r.auto?.prod?.at,r.apiDate?r.auto.lots[0][1]:r.plan.wh,r.date,r.apiDate?"Конец периода Ozon":r.date?"Вручную":"",r.days,r.apiDate?r.plan.amount:r.amount,r.rate,r.daily,r.goal,r.left,r.gain,r.plan.sale?"Да":""])].map(safe));
      table.unshift(["Магазин","SKU","Артикул","Товар","Схема","Доступно","В день",...(supply?["Запас, дн.","На "+horizonDays()+" дн. добавить"]:["Размещение Ozon 6 дн. / WB 28 дн.","Ozon с","Ozon по","Склад","Срок","Источник","Дней осталось","Партия","Тариф","Прогноз за день","Цель в день","Остаток к сроку","Вклад","Ликвидация"])]);
      download("unitka-"+view+"-"+today+".csv",csv(table),"text/csv;charset=utf-8");
    };
    paint();
  }
  window.Stock94={nav,mount,forecast,placement};
})();
