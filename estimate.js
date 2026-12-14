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
    return (pid,date,qty,amount,scheme,ozon)=>{
      if(!(qty>0 && amount>0))return null;
      const price=amount/qty;
      let gross=0, fees=0, units=0;
      for(const row of samples.get(pid)||[]) {
        if(row.d>=date || (scheme!=="all" && row.scheme!==Number(scheme==="fbs")))continue;
        if(Date.parse(date)-Date.parse(row.d)>28*86400000) break;
        // На Ozon разные цены могут попадать в разные тарифы.
        if(Math.abs(row.price-price)>(ozon?.005:price*.1))continue;
        gross+=row.sum;fees+=row.fee;units+=row.n;
        if(units>=10)break;
      }
      return units>=3?fees/gross:null;
    };
  }
  if(typeof module!=="undefined") module.exports={rates};
  else root.UnitkaEstimate={rates};
})(globalThis);
