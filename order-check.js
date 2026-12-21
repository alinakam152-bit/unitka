/* Сверка одного дня. Исходные данные и расчёт из API не изменяются. */
(function () {
  "use strict";
  const norm = s => String(s ?? "").toLowerCase().trim().replace(/ё/g, "е").replace(/\s+/g, " ");
  const headers = {
    label: "наименование товара", store: "маркетплейс", offer: "артикул поставщика", sku: "артикул маркетплейса",
    size: "размер", orders: "количество заказов, шт.", qty: "итого количество заказов, шт.", sum: "итого сумма заказов, руб.",
    ret: "количество возвратов, шт.", refund: "сумма возвратов, руб.", internal: "внутренние расходы, руб.",
    comm: "комиссия, руб.", logi: "логистика, руб.", ads: "реклама, руб.", comp: "сумма компенсаций, руб.",
    cogs: "себестоимость, руб.", vat: "ндс, руб.", tax: "налог, руб.", profit: "прибыль, руб."
  };
  const fields = Object.keys(headers).slice(5);
  const sum = (rows, key) => rows.reduce((a, r) => a + r[key], 0);
  const cents = x => Math.round(x * 100);
  function dateFromName(name) {
    const dates = name.match(/\d{2}[-.]\d{2}[-.]\d{4}/g)?.map(s => s.split(/[-.]/).reverse().join("-"));
    if (!dates?.length || dates.some(d => d !== dates[0]) || !Number.isFinite(Date.parse(dates[0])) ||
        new Date(dates[0]).toISOString().slice(0, 10) !== dates[0])
      throw Error("Выберите отчёт LiteStat по заказам за один день с датой в названии.");
    return dates[0];
  }
  function reconcile(table, date, stores, products, readCost, extra = 0) {
    const header = (table[0] || []).map(norm);
    const idx = Object.fromEntries(Object.entries(headers).map(([field, name]) => [field, header.indexOf(name)]));
    if (Object.values(idx).includes(-1)) throw Error("Нужен Excel из списка заказов LiteStat.");
    const shops = new Map(stores.map(s => [norm(s.name), s]));
    const lines = [];
    let total;
    for (const row of table.slice(1)) {
      const get = k => String(row[idx[k]] ?? "").trim();
      const label = norm(get("label")), shop = norm(get("store")), sku = get("sku"), offer = get("offer");
      if (!shop && label !== "итого") continue;
      const rec = { shop, sku, offer, size:get("size") };
      for (const key of fields) {
        const val = get(key).replace(/[\s₽]/g, "").replace(",", ".");
        if (!val || !Number.isFinite(Number(val))) throw Error("Нет числового значения в столбце «" + headers[key] + "».");
        rec[key] = Number(val);
      }
      if (!shop) { total = rec; continue; }
      if (!shops.has(shop)) throw Error("Не найден магазин «" + shop + "».");
      if (rec.qty < rec.ret || rec.ret < 0 || !Number.isInteger(rec.qty) || !Number.isInteger(rec.ret)) throw Error("Проверьте количество заказов и возвратов.");
      lines.push(rec);
    }
    // В некоторых отчётах есть родительские карточки поверх строк размеров.
    // Принимаем только набор, который воспроизводит независимые итоги всех статей.
    const rows = [lines, lines.filter(r => !r.sku || r.size)].find(list => total && list.length &&
      fields.every(k => Math.abs(sum(list,k) - total[k]) < 0.005));
    if (!rows) throw Error("Строки расходятся с итогами отчёта. Проверьте полноту выгрузки и размеры.");
    for (const r of rows) {
      const store = shops.get(r.shop);
      const candidates = products.filter(p => p.store === store.id);
      const byOffer = candidates.filter(p => norm(p.offerId) && norm(p.offerId) === norm(r.offer));
      const exact = candidates.find(p => String(p.sku) === r.sku && (!r.offer || !p.offerId || norm(p.offerId) === norm(r.offer)));
      const product = exact || (byOffer.length === 1 ? byOffer[0] : null);
      r.pid=product?.pid;
      r.matchedSku=product?.sku;
      const units = r.qty - r.ret;
      const unit = units ? readCost(product, date, r.offer, store.id, r.sku) : 0;
      r.ownCost = Number.isFinite(unit) ? unit * units : null;
      r.ownExtra = units * extra;
      r.calculated = r.ownCost == null ? null : r.sum + r.refund + r.comp + r.comm + r.logi + r.ads +
        r.internal + r.vat + r.tax - r.ownCost - r.ownExtra;
      r.store = store.id;
    }
    const missing = rows.filter(r => r.ownCost == null);
    const profit = missing.length ? null : sum(rows,"calculated");
    const costDelta = missing.length ? null : -sum(rows,"ownCost") - total.cogs;
    return { date, rows, missing, profit, total, costDelta, extra: sum(rows,"ownExtra"),
      delta: profit == null ? null : (cents(profit)-cents(total.profit))/100,
      absent: stores.filter(s => !rows.some(r => r.store === s.id && r.orders > 0)).map(s=>s.name) };
  }

  // Расходы из статистики заменяют только отсутствующее начисление всего магазина за день.
  function pendingAds(stores, costs, funnel, manual, from, to) {
    const billed = new Set(), fallback = new Map(), pending = new Set();
    for (const [id, row] of costs) {
      const pid = id.slice(11);
      if (row.ads) billed.add(id.slice(0,11) + (pid.startsWith("*") ? pid.slice(1) : pid.split(":")[0]));
    }
    for (const store of stores.filter(s => s.mp === "ozon")) {
      const map = new Map(), daily=new Map();
      for (const [day, pid, m] of funnel || []) {
        if(pid==="*"+store.id && Number.isFinite(m.perfSpend)) daily.set(day,m.perfSpend);
        if (day < from || day > to || !pid.startsWith(store.id + ":") || !(m.ozonClickAdSpend > 0)) continue;
        if (!map.has(day)) map.set(day, new Map());
        map.get(day).set(pid, m.ozonClickAdSpend);
      }
      for (let d=from; d<=to; d=new Date(Date.parse(d)+86400000).toISOString().slice(0,10)) {
        if (billed.has(d+"|"+store.id)) continue;
        const values = map.get(d), amount = daily.get(d) ?? manual?.[store.id]?.[d]?.spend;
        if(daily.has(d) && amount>0) {
          fallback.set(d+"|*"+store.id,amount);
          pending.add(store.id);
          continue;
        }
        if (values) for (const [pid, n] of values) fallback.set(d+"|"+pid,n);
        else if (amount > 0) fallback.set(d+"|*"+store.id, amount);
        if (values || amount > 0 || d >= store.finTo || !store.finTo) pending.add(store.id);
      }
    }
    return {fallback,pending};
  }
  // Раскладываем только строку магазина. Сначала клики, затем остаток в копейках.
  function allocateAds(stores,costs,funnel,all,from,to) {
    const ids=new Set(stores.filter(s=>s.mp==="ozon").map(s=>s.id));
    const groups=new Map(), estimated=new Set(), totals=new Map();
    const group=(day,store)=>{
      const key=day+"|*"+store;
      if(!groups.has(key)) groups.set(key,{store,paid:new Map(),clicks:new Map(),weights:new Map()});
      return groups.get(key);
    };
    for(const [key,cost] of costs) {
      const pid=key.slice(11), store=pid.startsWith("*")?pid.slice(1):pid.split(":")[0];
      if(!ids.has(store)||!cost.ads)continue;
      if(!totals.has(store))totals.set(store,{amount:0,estimate:0,performance:0,days:new Set(),reported:0});
      totals.get(store).amount+=cost.ads;
    }
    for(const [d,pid,r] of funnel||[]) {
      if(d<from||d>to)continue;
      const store=pid.startsWith("*")?pid.slice(1):pid.split(":")[0];
      if(!ids.has(store))continue;
      const t=totals.get(store);
      if(pid==="*"+store && t && Number.isFinite(r.perfSpend) && !t.days.has(d)) {
        t.reported+=r.perfSpend;
        t.days.add(d);
      }
      if(pid==="*"+store && r.paidOrderBatch)group(d,store).batch=r.paidOrderBatch;
      if(pid.startsWith(store+":") && r.perfOrderSpend>0)group(d,store).paid.set(d+"|"+pid,r);
      if(pid.startsWith(store+":") && r.ozonClickAdSpend>0)
        group(d,store).clicks.set(d+"|"+pid,cents(r.ozonClickAdSpend));
    }
    for(const [key,row] of all) {
      const store=key.slice(11).split(":")[0];
      if(ids.has(store)&&row.qty>row.cq&&row.sum>row.cs)
        group(key.slice(0,10),store).weights.set(key,cents(row.sum-row.cs));
    }
    for(const [key,{store,clicks,weights,paid,batch}] of groups) {
      const pool=costs.get(key), t=totals.get(store);
      if(!(pool?.ads>0))continue;
      let left=cents(pool.ads);
      function move(id,n) {
        if(!n)return;
        const row=costs.get(id)||{ads:0,internal:0,comp:0};
        row.ads+=n/100;
        costs.set(id,row);
        left-=n;
        pool.ads-=n/100;
      }
      // Два вида рекламы относятся к одному товару. Вычитаем уже привязанные начисления один раз.
      const combined=new Map(clicks);
      for(const [id,r] of paid)if(batch && r.perfOrderBatch===batch)
        combined.set(id,(combined.get(id)||0)+cents(r.perfOrderSpend));
      const needs=amounts=>[...amounts].map(([id,n])=>[id,Math.max(0,n-Math.max(0,cents(costs.get(id)?.ads||0)))]);
      const fits=rows=>rows.reduce((sum,[,n])=>sum+n,0)<=left;
      let known=needs(combined);
      if(!fits(known))known=needs(clicks);
      if(fits(known))for(const [id,n] of known) {
        move(id,n);
        t.performance+=n/100;
      }
      const total=[...weights.values()].reduce((a,b)=>a+b,0), budget=left;
      let cumulative=0, used=0;
      if(total && budget>0) for(const [id,w] of weights) {
        cumulative+=w;
        const n=Math.round(budget*cumulative/total)-used;
        if(n) { move(id,n); estimated.add(id); t.estimate+=n/100; used+=n; }
      }
    }
    return {estimated,totals};
  }
  // Обе стороны переноса проверяются до выбора периода. Суммы в копейках.
  function acquiringMoves(data,index) {
    const moves=new Map();
    if(!data.wbTransfers?.length && !data.ozonTransfers?.length)return moves;
    const source=new Map(data.fin.map(row=>[row[0]+"|"+row[1],cents(row[index]||0)]));
    const orders=new Set(data.orders.filter(r=>r[2]>0).map(r=>r[0]+"|"+r[1]));
    const stores=new Map(data.stores.map(st=>[st.id,st.mp]));
    const seen=new Set();
    function add(id,amount){moves.set(id,(moves.get(id)||0)+amount);}
    for(const [market,rows] of [["wb",data.wbTransfers],["ozon",data.ozonTransfers]]) for(const [date,pid,ordered,amount,expected] of rows||[]) {
      const from=date+"|"+pid,to=ordered+"|"+pid,key=from+"|"+ordered;
      if(stores.get(pid.split(":")[0])!==market || !orders.has(to) || date<=ordered ||
         !Number.isFinite(amount) || source.get(from)!==cents(expected) || seen.has(key))continue;
      seen.add(key);
      add(from,-cents(amount)); add(to,cents(amount));
    }
    return moves;
  }
  // Расшифровка в копейках. Начисления и переносы не меняют исходные финансы.
  function ozonFeeKind(type,name=""){
    const code=String(name).toLowerCase().replace(/^marketplaceserviceitem/,"").replace(/[\s_-]+/g,"");
    if(+type===143 || /^(courierdeliveryreinvoicereturn|доставкавозвратадосц)/.test(code))return "sc";
    if(+type===142 || code==="courierdeliveryreinvoice")return "courier";
    if(/^(обратнаялогистика|returnflowlogistic|reverselogistic|returnlogistic|logisticreturn|logisticreverse)/.test(code))return "reverse";
    if(code==="pickuppointreturnacceptance")return "handling";
    if(code==="sellerreturns")return "seller";
    if(code==="sellerreturndelivery")return "sellerDelivery";
    if(/^(обработка(возврат|отмен|невыкуп)|returnprocessing|returnhandling|returnafterdelivtocustomer|returnnotdelivtocustomer|returnpartgoodscustomer|redistributionreturnspvz|pickupreturnprocessing)/.test(code))return "handling";
    if(/^(штраф|fine|penalty)/.test(code))return "fine";
    return "";
  }

  function ozonFeeBreakdown(data,from,to,allowed=()=>true){
    const shops=new Set(data.stores.filter(s=>s.mp==="ozon").map(s=>s.id));
    const valid=p=>p[0]!=="*" && shops.has(p.split(":")[0]) && allowed(p);
    const rows=new Map(), types=new Map(), logistics=new Map();
    function row(p){
      if(!rows.has(p))rows.set(p,{reverse:0,handling:0,seller:0,sellerDelivery:0,sc:0,courier:0,fine:0,other:0,
        total:0,partial:false,unknown:new Set(),ordered:{sc:0,courier:0,fine:0}});
      return rows.get(p);
    }
    for(const [d,p,type,field,,,amount,name] of data.ozonReview||[]){
      if(![6,9,14].includes(field) || !valid(p) || !Number.isFinite(amount))continue;
      const kind=ozonFeeKind(type,name);
      if(kind)types.set(type,kind);
      if(d<from || d>to)continue;
      const r=row(p),v=cents(amount),id=d+"|"+p;
      if(field===6)logistics.set(id,(logistics.get(id)||0)+v);
      if(kind){
        r[kind]+=v;
        if(field===9)r.other-=v;
        if(field===9 && kind in r.ordered)r.ordered[kind]+=v;
      }else if(!name || /возврат|return|reverse|обратн/i.test(name)){
        r.unknown.add(name||"Услуга №"+type);
      }
    }
    for(const line of data.fin){
      const [d,p]=line;
      if(d<from || d>to || !valid(p))continue;
      const id=d+"|"+p;
      if(line[6] || logistics.has(id)){
        if(logistics.get(id)!==cents(line[6]||0))row(p).partial=true;
        logistics.delete(id);
      }
      if(line[9])row(p).other+=cents(line[9]);
    }
    for(const id of logistics.keys())row(id.slice(11)).partial=true;
    // Повторяем только принятые приложением переносы для пояснения в заказах.
    ozonServiceMoves(data,(d,p,ordered,v,field,type)=>{
      if(field!==9 || !valid(p))return;
      const kind=types.get(type)||ozonFeeKind(type);
      if(!["sc","courier","fine"].includes(kind))return;
      const delta=Number(ordered>=from && ordered<=to)-Number(d>=from && d<=to);
      if(delta)row(p).ordered[kind]+=delta*v;
    });
    for(const r of rows.values()){
      r.total=r.reverse+r.handling+r.sc+r.seller+r.sellerDelivery;
      r.partial ||= !!r.unknown.size;
    }
    return rows;
  }

  function ozonServiceMoves(data,onMove){
    const moves=new Map();
    if(!data.ozonMoves?.length)return moves;
    const stores=new Set(data.stores.filter(s=>s.mp==="ozon").map(s=>s.id));
    const sources=new Map(data.fin.map(row=>[row[0]+"|"+row[1],row]));
    const targets=new Set(data.orders.filter(r=>r[2]>0).map(r=>r[0]+"|"+r[1]));
    const seen=new Set();
    function add(id,field,amount){
      const parts=moves.get(id)||[0,0,0,0,0];
      parts[field===9?2:field===10?3:4]+=amount;
      moves.set(id,parts);
    }
    for(const [date,pid,ordered,amount,expected,field,type] of data.ozonMoves){
      const from=date+"|"+pid,to=ordered+"|"+pid,key=[from,ordered,field,type].join("|");
      const source=sources.get(from)?.[field];
      if(!stores.has(pid.split(":")[0]) || !targets.has(to) || date<=ordered ||
        ![9,10,14].includes(field) || !Number.isFinite(amount) || !Number.isFinite(source) ||
        cents(source)!==cents(expected) || seen.has(key))continue;
      seen.add(key);
      onMove?.(date,pid,ordered,cents(amount),field,type);
      add(from,field,-cents(amount));
      add(to,field,cents(amount));
    }
    return moves;
  }
  // Сводка робота содержит только логистику, не попавшую ни в связанные
  // заказы, ни в прочие услуги. Не считаем обычную доставку без связи.
  function wbDefects(data){
    const shops=new Set(data.stores.filter(s=>s.mp==="wb").map(s=>s.id));
    const result=new Map();
    for(const [date,pid,kind,amount] of data.wbDeliveryCheck||[]){
      if(kind!=="Возврат брака (К продавцу)" || !Number.isFinite(amount) ||
        !shops.has(pid.split(":")[0]) || !/^20\d\d-\d\d-\d\d$/.test(date))continue;
      const key=date+"|"+pid;
      if(!result.has(key))result.set(key,cents(amount));
    }
    return result;
  }
  // Отдельно показываем чистый возврат эквайринга без заказов в день
  // операции. Не переносим его на другую дату без подтверждения отправления.
  function unlinkedCredits(data,index){
    const shops=new Set(data.stores.filter(s=>s.mp==="ozon").map(s=>s.id));
    const orders=new Set(data.orders.map(r=>r[0]+"|"+r[1]));
    const out=new Map(),credits=new Map(),blocked=new Set();
    for(const [d,p,type,field,kind,state,value] of data.ozonReview||[]){
      if(field!==index)continue;
      const id=d+"|"+p;
      if(type!==1 || kind!=="ITEM" || state!=="none" || !Number.isFinite(value) || value>=0)blocked.add(id);
      else credits.set(id,(credits.get(id)||0)-cents(value));
    }
    if(!credits.size)return out;
    for(const [d,p,to] of data.ozonTransfers||[]){
      blocked.add(d+"|"+p);blocked.add(to+"|"+p);
    }
    for(const [d,p,to,,,field] of data.ozonMoves||[])if(field===index){
      blocked.add(d+"|"+p);blocked.add(to+"|"+p);
    }
    for(const r of data.fin){
      const id=r[0]+"|"+r[1],v=credits.get(id);
      if(v>0 && !orders.has(id) && !blocked.has(id) && shops.has(r[1].split(":")[0]) &&
        Number.isFinite(r[index]) && -cents(r[index])===v)out.set(id,v/100);
    }
    return out;
  }
  // Дневной прогноз. При изменении количества пересчитываем по средней
  // цене единицы. Фактические услуги, возвраты и отдельные схемы не трогаем.
  function liteShipping(lite,qty,scheme,blocked){
    if(blocked || scheme!=="all" || !Number.isSafeInteger(qty) || qty<=0 ||
       !Number.isSafeInteger(lite?.qty) || lite.qty<=0 || !(lite.amount>0) || !Number.isFinite(lite.amount))return null;
    return qty===lite.qty?lite.amount:Math.round((lite.amount*100*qty)/lite.qty)/100;
  }
  const api = { liteShipping, ozonFeeBreakdown, ozonFeeKind, unlinkedCredits, wbDefects, ozonServiceMoves, acquiringMoves, reconcile, dateFromName, pendingAds, allocateAds };
  if (typeof module !== "undefined") module.exports = api;
  else window.UnitkaOrderCheck = api;
})();
