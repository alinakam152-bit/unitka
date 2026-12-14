/* Ставки по связанным начислениям конкретного магазина и артикула. */
(function(root) {
  function rates(data) {
    const evidence = new Map((data.orderEvidence||[]).map(([d,p,s,,n,sum])=>[d+"|"+p+"|"+s,{n,sum}]));
    const samples = new Map();
    for (const [scheme,rows] of [data.orderFinFbo,data.orderFinFbs].entries()) {
      for (const [d,p,n,sum,,fee,,returns] of rows||[]) {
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
    rate.sameDay=(pid,date,n,sum,kind)=>{
      if(!(n>0 && sum>0)||kind==="all")return null;
      const match=samples.get(pid)?.find(r=>r.d===date && r.scheme===Number(kind==="fbs") && Math.abs(r.price-sum/n)<.005);
      return match ? match.fee/match.sum : null;
    };
    return rate;
  }
  // Возвращаем только прогноз. Из открытого остатка по каждой схеме
  // уже вычтены подтверждённые количество и стоимость.
  function forecast({qty,amount,scheme,fbsQty,fbsSum,evidence,fbsEvidence,rateFor,fees,prior,average,storeRate,sameDay,source}) {
    const parts=scheme==="all" && evidence && fbsQty>=0 && fbsQty<=qty && fbsSum>=0 && fbsSum<=amount ?
      [["fbo",qty-fbsQty,amount-fbsSum],["fbs",fbsQty,fbsSum]] : [[scheme,qty,amount]];
    let value=0, fallback=false, posting=0;
    for(const [kind,n,sum] of parts) {
      if(!n)continue;
      const at=i=>parts.length===1 ? evidence?.[i]??0 :
        kind==="fbs" ? fbsEvidence?.[i]??0 : (evidence[i]??0)-(fbsEvidence?.[i]??0);
      const price=Math.round(100*sum/n);
      const actual=fees?.[price];
      if(actual>0 && actual<1) {source?.("отчёт месяца");value+=sum*actual;continue;}
      // Ранние данные могут устареть после отмен. Проверяем сумму и количество.
      if(at(6)===n && Math.abs(at(7)-sum)<.005 && at(8)>0 && at(8)<sum) {
        source?.("ставка отправления");value+=at(8); posting+=n;continue;
      }
      const matched=sameDay?.(n,sum,kind);
      const rate=matched ?? prior?.[price] ?? rateFor(n,sum,kind);
      if(rate>0 && rate<1) {
        source?.(matched!=null?"начисления того же дня":prior?.[price]!=null?"предыдущий месяц":"история ставок");
        value+=sum*rate;
      }
      else if(average!=null) {source?.("средняя комиссия в рублях");value+=n*average;}
      else {source?.("средняя ставка");value+=sum*storeRate;fallback=true;}
    }
    return {value,fallback,posting};
  }
  if(typeof module!=="undefined") module.exports={rates,forecast};
  else root.UnitkaEstimate={rates,forecast};
})(globalThis);
