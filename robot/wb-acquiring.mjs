// Учитываем эквайринг в заказах один раз, в финансах сохраняем дату операции.
export class WbAcquiring {
  groups=new Map();
  add(row,pid) {
    const sign=row.docTypeName==="Продажа"?1:row.docTypeName==="Возврат"?-1:0;
    const value=Number(String(row.acquiringFee??0).replace(",","."));
    if(!sign || !value || !Number.isFinite(value))return;
    const date=String(row.rrDate||"").slice(0,10), order=String(row.orderDt||"").slice(0,10);
    const id=date+"|"+pid;
    const group=this.groups.get(id) || {date,pid,total:0,parts:new Map()};
    const cents=sign*Math.round(value*100);
    group.total+=cents;
    if(order && order<date)group.parts.set(order,(group.parts.get(order)||0)+cents);
    this.groups.set(id,group);
  }
  transfers(fin,orders,acqIndex){
    const costs=new Map(fin.map(r=>[r[0]+"|"+r[1],Math.round((r[acqIndex]||0)*100)]));
    const known=new Set(orders.filter(r=>r[2]>0).map(r=>r[0]+"|"+r[1]));
    const out=[];
    for(const [id,{date,pid,total,parts}] of this.groups){
      // Не сдвигать отдельные операции при несовпадении источника с текущим снимком.
      if(costs.get(id)!==total)continue;
      for(const [ordered,cents] of parts){
        if(cents && known.has(ordered+"|"+pid))out.push([date,pid,ordered,cents/100,total/100]);
      }
    }
    return out;
  }
}
