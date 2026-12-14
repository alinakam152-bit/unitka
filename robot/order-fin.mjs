// Связываем по номеру отправления и товару внутри одного магазина.
// В выгрузку идут только суммы и количество по датам, без номеров отправлений.
import { Agg, F, r2 } from "./lib.mjs";

export class OrderFinance {
  constructor() {
    this.orders = new Map();
    this.charges = new Map();
    this.acquiring = new Agg(1);
  }
  order(ref, pid, date, fbs, cancelled, price, qty = 1, cancelledBeforeShipping = false, postingRate = null) {
    if (!ref) return false;
    const id = JSON.stringify([String(ref).trim(), pid]);
    if (this.orders.has(id)) return true;
    this.orders.set(id, { pid, date, fbs, cancelled, price, qty, cancelledBeforeShipping, postingRate });
    return false;
  }
  recordAcquiring(ref,pid,date,amount){
    const order=this.orders.get(JSON.stringify([String(ref).trim(),pid]));
    if(!order || !order.date || order.date>=date || !Number.isFinite(amount))return;
    this.acquiring.add(date,pid+"|"+order.date,{2:amount});
  }
  acquiringTransfers(fin){
    const source=new Map(fin.map(r=>[r[0]+"|"+r[1],r[F.acq]]));
    const result=[];
    for(const [date,id,amount] of this.acquiring.rows()){
      const [pid,ordered]=id.split("|");
      const total=source.get(date+"|"+pid);
      if(amount && Number.isFinite(total))result.push([date,pid,ordered,amount,total]);
    }
    return result;
  }
  // В отчёте по заказам и возврат, и комиссия относятся к цене продавца.
  // Финансовый отчёт по дате начисления остаётся в исходных суммах.
  ozonSale(ref, pid, date, v, rate, netPayout, payment) {
    if (!ref) return;
    const order = this.orders.get(JSON.stringify([String(ref).trim(), pid]));
    if (!order || !(order.price > 0)) {
      // Начисления без цены продавца нельзя смешивать с прогнозом по полной цене.
      if (order) this.charge(ref, pid, date, v);
      return;
    }
    const gross = r2(order.price * ((v[F.sold] || 0) - (v[F.ret] || 0)));
    const linked = { ...v, [F.rev]: gross };
    // Процент отправления без самой комиссии остаётся прогнозом.
    if (!(rate > 0 && rate <= 1)) rate = Number.isFinite(v[F.comm]) ? order.postingRate : null;
    if (rate > 0 && rate <= 1) linked[F.comm] = r2(gross * rate);
    else if (Number.isFinite(netPayout)) linked[F.comm] = r2(gross - netPayout);
    this.charge(ref, pid, date, linked);
    if(payment && gross>0 && payment.paid>0 && payment.co>=0 &&
       payment.paid+payment.co<=gross+.005 && Math.abs(payment.seller-gross)<.005) {
      const row=this.charges.get(JSON.stringify([String(ref).trim(),pid]));
      row.paid=(row.paid||0)+payment.paid;
      row.co=(row.co||0)+payment.co;
      row.priced=(row.priced||0)+v[F.sold];
    }
  }
  charge(ref, pid, date, v) {
    if (!ref) return;
    const id = JSON.stringify([String(ref).trim(), pid]);
    const row = this.charges.get(id) || { pid, saleDate: "", rev: 0, sold: 0, ret: 0, comm: 0, logi: 0,
      hasLogi: false, hasComm: false, refund: 0, refundQty: 0 };
    for (const f of ["rev", "sold", "ret", "comm", "logi"]) row[f] += v[F[f]] || 0;
    if (v[F.ret] > 0 && Number.isFinite(v[F.rev]) && v[F.rev] < 0) {
      row.refund -= v[F.rev];
      row.refundQty += v[F.ret];
    }
    if (Number.isFinite(v[F.logi])) row.hasLogi = true;
    if (Number.isFinite(v[F.comm])) row.hasComm = true;
    if (v[F.sold] && date > row.saleDate) row.saleDate = date;
    this.charges.set(id, row);
  }
  result() {
    const byDate = [new Agg(14), new Agg(14)];
    const evidence = [new Agg(9), new Agg(9)];
    const recent = new Map(), pending = [new Agg(2), new Agg(2)];
    for (const [id, a] of this.charges) {
      const o = this.orders.get(id);
      if (a.sold > 0 && a.ret === 0 && !o?.cancelled) {
        const history = recent.get(a.pid) || [];
        history.push(a);
        recent.set(a.pid, history);
      }
      if (!o) continue;
      const covered = o.cancelled ? 0 : Math.min(o.qty, a.sold || a.ret);
      const commission = a.hasComm ? covered : 0;
      // Возврат может попасть в окно начислений без исходной продажи.
      // Не списываем себестоимость в минус и не вычитаем возврат дважды.
      const netUnits = o.cancelled ? 0 : Math.max(0, covered - a.ret);
      const orphanRefund = !a.sold && a.ret > 0;
      const logistics = a.hasLogi && !o.cancelled ? o.qty : 0;
      evidence[Number(o.fbs)].add(o.date, o.pid, {
        2: Math.min(commission, logistics), 3: commission, 4: commission * o.price, 5: logistics,
        6: Number(o.cancelled && a.hasLogi && a.hasComm) * o.qty,
      });
      // Без возвратов и отмен. Неполные пары оставляем на прежнем прогнозе.
      const priced=covered>0 && !a.ret && a.priced===covered && a.sold===covered;
      byDate[Number(o.fbs)].add(o.date, o.pid, {
        2: covered, 3: covered * o.price, 4: orphanRefund ? 0 : a.rev, 5: a.comm, 6: a.logi, 7: a.ret, 8: netUnits, 9: a.hasLogi && !a.sold && !a.ret && !o.cancelled ? o.qty : 0,
        10: a.refund, 11: a.refundQty,
        ...(priced ? {12:covered,13:covered*o.price,14:a.paid,15:a.co} : {}),
      });
    }
    for (const [id, o] of this.orders) {
      // Ставка из отправления относится только к части без начисления.
      // Она не входит в счётчик факта и пропадает при получении комиссии.
      const charge=this.charges.get(id);
      if (!o.cancelled && o.price>0) {
        const open=o.qty-(charge?.hasComm ? Math.min(o.qty,charge.sold||charge.ret) : 0);
        if(open>0) pending[Number(o.fbs)].add(o.date,o.pid,{2:open,3:open*o.price});
        if(open>0 && o.postingRate>0 && o.postingRate<1) evidence[Number(o.fbs)].add(o.date,o.pid,{
          8:open,9:open*o.price,10:open*r2(o.price*o.postingRate)
        });
      }
      if (o.cancelledBeforeShipping && !this.charges.has(id)) evidence[Number(o.fbs)].add(o.date, o.pid, { 7: o.qty });
    }
    const averages = [...recent].map(([pid, rows]) => {
      const sample = rows.sort((a, b) => b.saleDate.localeCompare(a.saleDate)).slice(0, 10);
      const average = (field, flag) => {
        const measured = sample.filter((row) => row[flag]);
        const qty = measured.reduce((sum, row) => sum + row.sold, 0);
        return qty ? r2(measured.reduce((sum, row) => sum + row[field], 0) / qty) : null;
      };
      return [pid, average("comm", "hasComm"), average("logi", "hasLogi"), sample.length];
    });
    const orderEvidence = evidence.flatMap((rows, scheme) => rows.rows().map(([date, pid, ...stats]) => [date, pid, scheme, ...(stats[6] ? stats : stats.slice(0,6))]));
    // Для частичных ставок храним количество и сумму оставшихся отправлений без ставки.
    for(const row of orderEvidence) {
      if(!row[9])continue;
      const total=pending[row[2]].map.get(row[0]+"|"+row[1]);
      if(total && total[2]>row[9]) row.push(total[2]-row[9],r2(total[3]-row[10]));
    }
    const linked=agg=>agg.rows().map(r=>r[12]?r:r.slice(0,12));
    return { orderFinFbo: linked(byDate[0]), orderFinFbs: linked(byDate[1]), orderAverages: averages, orderEvidence };
  }
}
