/* Ставки по связанным начислениям конкретного магазина и артикула. */
(function(root) {
  function rates(data) {
    const evidence = new Map((data.orderEvidence||[]).map(([d,p,s,,n,sum])=>[d+"|"+p+"|"+s,{n,sum}]));
    const samples = new Map(), delivery=new Map();
    const cancelled=new Set((data.orders||[]).filter(r=>r[4]>0).map(r=>r[0]+"|"+r[1]));
    const linked=new Map((data.orderEvidence||[]).map(([d,p,s,both,,,n])=>[d+"|"+p+"|"+s,both===n?n:0]));
    for (const [scheme,rows] of [data.orderFinFbo,data.orderFinFbs].entries()) {
      for (const [d,p,n,sum,,fee,cost,returns] of rows||[]) {
        if(n>0 && !returns && cost>0 && linked.get(d+"|"+p+"|"+scheme)===n &&
           !cancelled.has(d+"|"+p)) {
          if(!delivery.has(p))delivery.set(p,[[],[]]);
          delivery.get(p)[scheme].push({d,n,cost});
        }
        const measured=evidence.get(d+"|"+p+"|"+scheme);
        if (!measured || returns || n!==measured.n || Math.abs(sum-measured.sum)>.01 ||
          !(n>0 && fee>0 && fee<sum)) continue;
        if(!samples.has(p))samples.set(p,[]);
        samples.get(p).push({d,scheme,n,sum,fee,price:sum/n});
      }
    }
    for(const rows of samples.values()) rows.sort((a,b)=>b.d.localeCompare(a.d));
    const rate=(pid,date,qty,amount,scheme,ozon)=>{
      if(!(qty>0 && amount>0))return null;
      const price=amount/qty;
      let gross=0, fees=0, units=0;
      for(const row of samples.get(pid)||[]) {
        if(row.d>=date || (scheme!=="all" && row.scheme!==Number(scheme==="fbs")))continue;
        if(Date.parse(date)-Date.parse(row.d)>28*86400000) break;
        // На Ozon разные цены могут попадать в разные тарифы.
        if(Math.abs(row.price-price)>(ozon ? .005 : price*.1))continue;
        gross+=row.sum;fees+=row.fee;units+=row.n;
        if(units>=10)break;
      }
      return units>=3?fees/gross:null;
    };
    // Ретроспективная проверка только по сопоставимым строкам с реальной комиссией.
    // Дату, которую проверяем, и более поздние заказы из расчёта ставки исключаем.
    rate.review=(pid,from,to,scheme,ozon=false)=>{
      let units=0,actual=0,expected=0,absolute=0;
      for(const row of samples.get(pid)||[]) {
        if(row.d<from)break;
        if(row.d>to || (scheme!=="all" && row.scheme!==Number(scheme==="fbs")))continue;
        const prior=rate(pid,row.d,row.n,row.sum,row.scheme?"fbs":"fbo",ozon);
        if(prior==null)continue;
        const estimate=prior*row.sum;
        units+=row.n;
        actual+=row.fee;
        expected+=estimate;
        absolute+=Math.abs(estimate-row.fee);
      }
      return units ? {units,actual,expected,absolute} : null;
    };
    // При изменении цены фиксированная сумма комиссии устаревает.
    // Разрешаем только устойчивую ставку того же товара и схемы.
    rate.nearby=(pid,date,n,sum,kind)=>{
      if(!(n>0 && sum>0) || kind==="all")return null;
      const price=sum/n;
      let gross=0,fees=0,units=0,low=1,high=0;
      const dates=new Set();
      for(const row of samples.get(pid)||[]){
        if(row.d>=date || row.scheme!==Number(kind==="fbs"))continue;
        if(Date.parse(date)-Date.parse(row.d)>14*86400000)break;
        if(Math.abs(row.price-price)>row.price*.05)continue;
        const ratio=row.fee/row.sum;
        low=Math.min(low,ratio);high=Math.max(high,ratio);
        if(high-low>.0001)return null;
        dates.add(row.d);
        gross+=row.sum;fees+=row.fee;units+=row.n;
      }
      return dates.size>=2 && units>=5 ? fees/gross : null;
    };
    rate.wbToday=(pid,date,n,sum,kind)=>{
      if(!(n>0 && sum>0)||kind==="all")return null;
      const row=samples.get(pid)?.find(r=>r.d===date && r.scheme===Number(kind==="fbs") &&
        r.n>=5 && Math.abs(r.price-sum/n)<=r.price*.01);
      return row?row.fee/row.sum:null;
    };
    rate.sameDay=(pid,date,n,sum,kind)=>{
      if(!(n>0 && sum>0)||kind==="all")return null;
      const match=samples.get(pid)?.find(r=>r.d===date && r.scheme===Number(kind==="fbs") && Math.abs(r.price-sum/n)<.005);
      return match ? match.fee/match.sum : null;
    };
    // Меняем смешанное среднее только при достаточной истории по обеим схемам.
    for(const groups of delivery.values())for(const rows of groups)rows.sort((a,b)=>b.d.localeCompare(a.d));
    rate.shipping=(pid,date,scheme,n,fbs)=>{
      const groups=delivery.get(pid);
      if(!groups || !n || (scheme==="all" && !(fbs>=0 && fbs<=n)))return null;
      const units=scheme==="all"?fbs:scheme==="fbs"?n:0;
      const prices=groups.map(rows=>{
        let count=0,total=0;
        for(const r of rows){
          if(r.d>=date)continue;
          if(Date.parse(date)-Date.parse(r.d)>28*86400000)break;
          count+=r.n;total+=r.cost;
          if(count>=10)break;
        }
        return count>=3?total/count:null;
      });
      return prices.includes(null)?null:(n-units)*prices[0]+units*prices[1];
    };
    // В комиссии WB из реализации эквайринг уже исключён. Оценка нужна
    // для суммы без комиссии. При частичных выкупах проверяем,
    // что эквайринг относится к уже начисленной части заказа.
    const sales=new Map(), booked=new Map();
    for(const [d,p,rev,sold,ret,,,,,,acq] of data.fin||[]){
      if(acq)booked.set(d+"|"+p,Math.round(acq*100));
      if(!(rev>0 && sold>0 && !ret && acq>0 && acq<rev))continue;
      if(!sales.has(p))sales.set(p,[]);
      sales.get(p).push({d,rev,sold,acq});
    }
    const linkedSales=new Map();
    for(const [d,p,,,qty,amount] of data.orderEvidence||[]){
      const id=d+"|"+p;
      const row=linkedSales.get(id)||[0,0];
      row[0]+=qty;row[1]+=amount;
      linkedSales.set(id,row);
    }
    rate.acquiring=(pid,date,amount,confirmed,moves)=>{
      const key=date+"|"+pid;
      if(!(amount>0) || !moves?.size)return 0;
      const assigned=((booked.get(key)||0)+(moves.get(key)||0))/100;
      const [qty,base]=linkedSales.get(key)||[0,0];
      if(qty>0 || confirmed){
        if(!(qty>0 && base>0 && assigned>0 && moves.has(key)))return 0;
      }else if(assigned!==0)return 0;
      let gross=0,paid=0,count=0;
      for(const row of sales.get(pid)||[]){
        if(row.d>=date || Date.parse(date)-Date.parse(row.d)>28*86400000)continue;
        gross+=row.rev;paid+=row.acq;count+=row.sold;
      }
      if(count<5 || !(paid>0 && gross>0))return 0;
      const historic=paid/gross;
      if(qty>0 && (assigned/base>historic*1.5 || assigned/base<historic*.5))return 0;
      const rate=qty>=5?assigned/base:historic;
      return Math.round(amount*rate*100)/100;
    };
    return rate;
  }
  // Возвращаем только прогноз. Из открытого остатка по каждой схеме
  // уже вычтены подтверждённые количество и стоимость.
  function forecast({qty,amount,scheme,fbsQty,fbsSum,evidence,fbsEvidence,rateFor,fees,prior,average,storeRate,sameDay,nearby,source}) {
    const parts=scheme==="all" && evidence && fbsQty>=0 && fbsQty<=qty && fbsSum>=0 && fbsSum<=amount ?
      [["fbo",qty-fbsQty,amount-fbsSum],["fbs",fbsQty,fbsSum]] : [[scheme,qty,amount]];
    let value=0, fallback=false, posting=0;
    for(const [kind,count,gross] of parts) {
      let n=count, sum=gross;
      if(!n)continue;
      const at=i=>parts.length===1 ? evidence?.[i]??0 :
        kind==="fbs" ? fbsEvidence?.[i]??0 : (evidence[i]??0)-(fbsEvidence?.[i]??0);
      // Независимая сверка остатка с отправлениями без ставки.
      if(at(6)>0 && at(6)<n && at(9)===n-at(6) && at(10)>0 &&
         Math.abs(at(7)+at(10)-sum)<.005 && at(8)>0 && at(8)<at(7)) {
        source?.("ставка части отправлений");value+=at(8);posting+=at(6);
        n-=at(6);sum=at(10);
      }
      const price=Math.round(100*sum/n);
      // Ранние данные могут устареть после отмен. Проверяем сумму и количество.
      if(!at(9) && n===count && at(6)===n && Math.abs(at(7)-sum)<.005 && at(8)>0 && at(8)<sum) {
        source?.("ставка отправления");value+=at(8); posting+=n;continue;
      }
      const actual=fees?.[price];
      if(actual>0 && actual<1) {source?.("отчёт месяца");value+=sum*actual;continue;}
      const matched=sameDay?.(n,sum,kind);
      const rate=matched ?? prior?.[price] ?? rateFor(n,sum,kind);
      if(rate>0 && rate<1) {
        source?.(matched!=null?"начисления того же дня":prior?.[price]!=null?"предыдущий месяц":"история ставок");
        value+=sum*rate;
      }
      else {
        const stable=nearby?.(n,sum,kind);
        if(stable>0 && stable<1){source?.("устойчивая ставка при близкой цене");value+=sum*stable;}
        else if(average!=null) {source?.("средняя комиссия в рублях");value+=n*average;}
        else {source?.("средняя ставка");value+=sum*storeRate;fallback=true;}
      }
    }
    return {value,fallback,posting};
  }
  // Прогноз для отчёта о заказах. Закрытый месяц и ручные уточнения имеют приоритет.
  function ozonBase(sum,refund,coveredSum,units,netSold,current,previous,payment) {
    const net=Math.max(0,sum-refund);
    const sold=Math.max(0,Math.min(units,netSold));
    if(current==null && payment) {
      const [n,seller,paid,co]=payment;
      // При неполном совпадении после обновления не заменяем прежний прогноз.
      if(n>0 && n<=sold && seller>0 && seller<=Math.min(net,coveredSum-refund)+.005 &&
         paid>0 && co>=0 && paid+co<=seller+.005 &&
         (n<sold || Math.abs(seller-(coveredSum-refund))<.005)) {
        const rest=ozonBase(Math.max(0,net-seller),0,Math.max(0,coveredSum-refund-seller),
          units-n,sold-n,null,previous);
        return {...rest,gross:rest.gross+paid+co,linked:n,paid,co};
      }
    }
    const measured=current!=null?net:previous!=null && sold>0?
      Math.min(net,Math.max(0,coveredSum-refund)):0;
    const pending=net-measured;
    return {gross:measured*(current??previous??0)+pending*.8,
      monthly:current!=null?units:measured>0?sold:0,pending};
  }
  // Только для аналитики заказов. Средний коэффициент месяца не заменяет
  // подтверждённую оплату конкретной продажи. Ручной коэффициент приоритетен.
  function orderBase(sum,refund,covered,units,sold,manual,current,prior,payment) {
    if(manual!=null)return ozonBase(sum,refund,covered,units,sold,manual,prior);
    return ozonBase(sum,refund,covered,units,sold,null,current??prior,payment);
  }
  // Возврат меняет только прогноз по заказам. Сверяем исходное начисление
  // целиком, чтобы после его обновления не вычесть ту же сумму повторно.
  function pendingReturn(stats,entry,qty,sum) {
    if(!entry)return stats;
    const [,n,amount,priced,paid,co,snapshot,waiting=0,unpaid=0]=entry;
    const sold=n-waiting, charged=amount-unpaid;
    if(!Array.isArray(snapshot) || snapshot.length!==stats.length ||
       snapshot.some((v,i)=>v!==stats[i]) || !Number.isInteger(n) || n<=0 ||
       ![amount,priced,paid,co,qty,sum].every(Number.isFinite) || amount<=0 ||
       !Number.isInteger(waiting) || waiting<0 || waiting>n || !Number.isFinite(unpaid) ||
       unpaid<0 || unpaid>amount || waiting+stats[0]>qty || stats[1]+unpaid>sum+.005 ||
       sold>stats[6] || (sold>0 && charged<=0) || (waiting>0 && unpaid<=0) ||
       charged>stats[1]-stats[8]+.005 || priced<0 || priced>sold ||
       (priced && (!(stats[10]>=priced) || !(stats[11]>=charged-.005) ||
          !(stats[12]>=paid-.005) || !(stats[13]>=co-.005))))return stats;
    const updated=stats.slice();
    updated[5]+=n;updated[6]-=sold;updated[8]+=amount;updated[9]+=n;
    if(priced){
      updated[10]-=priced;updated[11]-=charged;updated[12]-=paid;updated[13]-=co;
    }
    updated[14]=amount;updated[15]=unpaid;
    return updated;
  }
  function wbPayment(count,total,qty,seller,buyer,unpriced) {
    if(!(seller>=buyer && buyer>0 && qty>0))return null;
    const gap=total-seller;
    if(count===qty && Math.abs(gap)<.01)return buyer;
    if(count<=qty || gap<=0 || unpriced)return null;
    // Дополняем только сопоставимые цены того же товара и дня.
    const similar=Math.abs(gap/(count-qty)-seller/qty)<=seller/qty*.01;
    return buyer+gap*(qty>=3 && similar?buyer/seller:1);
  }
  if(typeof module!=="undefined") module.exports={rates,forecast,ozonBase,orderBase,pendingReturn,wbPayment};
  else root.UnitkaEstimate={rates,forecast,ozonBase,orderBase,pendingReturn,wbPayment};
})(globalThis);
