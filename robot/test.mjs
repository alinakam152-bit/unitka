// Проверки робота: node robot/test.mjs
import assert from "node:assert/strict";
import { encrypt, decrypt } from "./crypto.mjs";
import { finAgg, F, OrdAgg, mskParts } from "./lib.mjs";
import { OrderFinance } from "./order-fin.mjs";
import { addWbFinRow, wbPositionWarning, wbSearchPositions, collectWbOrders } from "./wb.mjs";
import { collectOzonOrders, addOzonAccrual, bucketOf, postingUnitPrice, postingPricePair, ozonOrderReport, ozonFunnel } from "./ozon.mjs";
import { dailyAds, ozonAdStats, paidOrderStats } from "./ozon-ads.mjs";
import { collectRecentOrders, incompleteDays } from "./recent-orders.mjs";
import reports from "../rnp-data.js";
import checks from "../order-check.js";
import { realizationRows, realizationCsv } from "./ozon.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("✓", name); };

await t("Лента WB: один заказ не удваивается, новая штука и отмена попадают в дату создания",async()=>{
  const date="2026-12-01", createdAt=date+"T22:00:00+03:00";
  const item={nmId:1,createdAt,isMp:true,status:"created",sellerPrice:200};
  const http=async url=>url.endsWith("order-feed")?{data:{orders:[
    {...item,srid:"a"},{...item,srid:"b"},{...item,srid:"b"},{...item,srid:"c",status:"cancel"},
    {...item,srid:"d",createdAt:"2026-11-30T12:00:00Z"}]}}:
    [{nmId:1,date:createdAt,priceWithDisc:200,srid:"a"}];
  const r=await collectWbOrders({id:"w"},"",{http,log:()=>{},orderFrom:date,through:date,pause:0,prod:new Map(),feed:true});
  assert.deepEqual(r.orders,[[date,"w:1",3,600,1,200,0]]);
  assert.deepEqual(r.ordersFbs,[[date,"w:1",2,400,1,200,0]]);
  assert.deepEqual(r.orderStages,[[date,"w:1","wbFeedCancel",1,1]]);
  assert.deepEqual(r.wbCountCheck,[[date,"w:1",1,3,1,2]]);
});
await t("дневной сбор: заменяет выбранные дни, сохраняет финансы и не стирает заказы при сбое", async () => {
  const wb = { id: "wb", name: "WB", mp: "wb", updatedAt: "2026-12-08T01:00:00Z", finTo: "2026-12-07" };
  const ozon = { id: "oz", name: "Ozon", mp: "ozon", updatedAt: wb.updatedAt, finTo: wb.finTo };
  const data = {
    generatedAt: wb.updatedAt,
    stores: [wb, ozon],
    orders: [["2026-12-05", "wb:1", 1, 200], ["2026-12-08", "wb:1", 1, 200], ["2026-12-08", "oz:2", 1, 250]],
    ordH: [["2026-12-07", "wb:1", 11, 1, 200]],
    fin: [["2026-12-07", "wb:1", 400]],
    products: [{ pid: "oz:2", store: "oz", sku: "2", offerId: "offer" }]
  };
  const now = new Date("2026-12-08T10:20:00Z");
  const configs = [{ id: "wb", token: "WB" }, { id: "oz", clientId: "OZ", apiKey: "OZ_API" }];
  const env = { WB: "demo", OZ: "demo", OZ_API: "demo" };
  const http = async (url, options) => {
    if (url.includes("wildberries")) return [
      { date: "2026-12-08T13:00:00", nmId: 1, srid: "a", priceWithDisc: 300, warehouseType: "Склад продавца" },
      { date: "2026-12-08T13:00:00", nmId: 1, srid: "a", priceWithDisc: 300 }
    ];
    assert.equal(options.body.filter.since, "2026-11-27T21:00:00.000Z");
    if (url.includes("/fbs/")) throw Object.assign(new Error("лимит"), { status: 429 });
    return { result: { postings: [], has_next: false } };
  };
  const options = { http, log: () => {}, now, pause: 0, env };
  await collectRecentOrders(data, configs, options);
  const once = structuredClone(data);
  await collectRecentOrders(data, configs, options);
  assert.deepEqual(data, once);
  assert.deepEqual(data.orders, [["2026-12-05", "wb:1", 1, 200], ["2026-12-08", "oz:2", 1, 250], ["2026-12-08", "wb:1", 1, 300, 0, 0, 0]]);
  assert.deepEqual(data.ordH, [["2026-12-08", "wb:1", 13, 1, 300, 1, 300]]);
  assert.equal(data.ordersFbs[0][2], 1);
  assert.deepEqual(data.fin, [["2026-12-07", "wb:1", 400]]);
  assert.equal(data.generatedAt, "2026-12-08T01:00:00Z");
  assert.equal(wb.ordersUpdatedAt, now.toISOString());
  assert.equal(ozon.ordersUpdatedAt, ozon.updatedAt);
  assert.match(ozon.orderWarnings[0], /^Заказы FBS Ozon:/);
  await collectRecentOrders(data, configs, {
    ...options,
    http: async (url) => {
      if (url.includes("wildberries")) return [];
      return { result: { postings: url.includes("/fbo/") ? [{ posting_number: "fbo-1", in_process_at: "2026-12-07T21:10:00Z",
        products: [{ sku: 20, offer_id: "offer", quantity: 2, price: "500" }] }] : [], has_next: false } };
    }
  });
  assert.deepEqual(data.orders.at(-1), ["2026-12-08", "oz:2", 2, 1000, 0, 0, 0]);
  assert.deepEqual(data.ordH.at(-1), ["2026-12-08", "oz:2", 0, 2, 1000, 0, 0]);
  assert.equal(ozon.ordersUpdatedAt, now.toISOString());
  assert.deepEqual(ozon.orderWarnings, []);
});

await t("поздняя отмена за позавчера, пустой день не затирает заказы",async()=>{
  const now=new Date("2026-12-14T05:30:00Z");
  const st={id:"w",mp:"wb",updatedAt:"2026-12-14T00:00:00Z"};
  const data={stores:[st],products:[],orders:[["2026-12-12","w:1",1,279,0,0,0]]};
  const run=orders=>collectRecentOrders(data,[{id:"w",token:"WB"}],{now,log:()=>{},pause:0,env:{WB:"demo"},
    http:async url=>url.endsWith("order-feed")?{data:{orders:[]}}:orders});
  await assert.rejects(run([]),/не обновились/);
  assert.equal(data.orders.length,1);
  await run([{date:"2026-12-12T11:00:00",nmId:1,srid:"a",isCancel:true,priceWithDisc:279}]);
  assert.deepEqual(data.orders,[["2026-12-12","w:1",1,279,1,279,0]]);
});

await t("отчёт Ozon: новый заголовок, Москва, сравнимые пары, повторы и доставка", () => {
  const raw = [
    "Номер отправления;Принят в обработку;Статус;SKU;Артикул;Предельная цена;Оплачено покупателем;Количество;Дата доставки;Имя покупателя",
    "a;2026-11-18 22:00:00;Доставлен;1;sku-1;300,00;240,00;2;2026-11-20 22:00:00;не хранить",
    "a;2026-11-18 22:00:00;Доставлен;1;sku-1;300;240;2;2026-11-20 22:00:00;повтор",
    "b;2026-11-19 08:00:00;Отменён;1;sku-1;400;320;1;;",
    "c;2026-11-19 09:00:00;В пути;1;sku-1;300;330;1;;"
  ].join("\r\n");
  const data = reports.parseOzonReport(reports.parseCsv(raw), (sku) => "s:" + sku);
  assert.equal(data.invalidPrices, 1);
  assert.deepEqual(data.rows, [["2026-11-19", "s:1", { orders: 3, knownOrderPrices: 3, reportSellerAmount: 900,
    pairedQty: 2, sellerAmount: 600, buyerAmount: 480, delivered: 2, deliveryDays: 4, deliveryUnits: 2, cancelled: 1 }]]);
  assert.deepEqual(reports.bestPriceRows([["2026-11-19", "s:1", 1, 300, 260]], data.rows), [["2026-11-19", "s:1", 2, 600, 480]]);
});

await t("РНП: связываем цену только с тем же отправлением, SKU, днём и количеством", async () => {
  const sellerPrices = new Map(), now=new Date("2026-12-12T12:00:00Z");
  const http=async url=>({result:{has_next:false,postings:url.includes("/fbs/")?[]:[
    {posting_number:"demo",in_process_at:"2026-12-11T09:00:00Z",status:"delivered",products:[{sku:1,quantity:1,price:"500"}]}
  ]}});
  await collectOzonOrders({id:"s"},"","",{http,log:()=>{},now,orderFrom:"2026-12-01",prod:new Map(),sellerPrices});
  const parse=line=>reports.parseOzonReport(reports.parseCsv(
    "Номер отправления;Принят в обработку;Статус;SKU;Количество;Оплачено покупателем;Код валюты покупателя\n"+line
  ),()=>"s:1",{sellerPrices}).rows[0][2];
  const row="demo;2026-12-11;Доставлен;1;1;420;RUB";
  assert.equal(parse(row).sellerAmount,500);
  assert.equal(parse(row).buyerAmount,420);
  for (const bad of [row.replace("demo","other"),row.replace("12-11","12-10"),row.replace(";1;1;",";2;1;"),row.replace(";1;1;",";1;2;"),row.replace("RUB","USD"),row.replace("420","600")])
    assert.equal(parse(bad).pairedQty,undefined);
});
await t("РНП: расход из Performance не дублирует начисления и не смешивает магазины",()=>{
  const d="2026-12-10", row=(id,b)=>[d,id,{perfOrderBatch:b,perfOrderSpend:42}];
  const rows=[[d,"*a",{paidOrderBatch:3}],row("a:1",3),row("a:2",2),row("b:1",3)];
  assert.deepEqual(reports.orderAdDetails(rows).map(r=>r[2].orderAdSpend),[undefined,42,undefined,undefined]);
  rows[0][2].orderAdSpend=0;
  assert.equal(reports.orderAdDetails(rows)[1][2].orderAdSpend,undefined);
});
await t("РНП: один ответ на несколько метрик не превращается в показы",async()=>{
  await assert.rejects(ozonFunnel(async()=>({data:[{dimensions:[{id:"1"},{id:"2026-12-10"}],metrics:[5]}]}),
    sku=>sku==="1"?"s:1":null,new Date("2026-12-12T12:00:00Z"),0),/набор показателей/);
});

await t("Ozon без цены продавца: тариф не является ценой, дубль не меняет итог", () => {
  const csv = [
    "Номер отправления;Принят в обработку;Статус;SKU;Количество;Сумма для расчета тарифа;Оплачено покупателем;Код валюты покупателя",
    "a;2026-12-10 21:15:00;Доставлен;1;2;500;300;RUB",
    "a;2026-12-10 21:15:00;Доставлен;1;2;500;300;RUB",
    "b;2026-12-11 12:00:00;Отменён;1;1;500;300;RUB"
  ].join("\n");
  const parsed = reports.parseOzonReport(reports.parseCsv(csv), () => "s:1");
  assert.deepEqual(parsed.rows, [["2026-12-11", "s:1", {orders:2, delivered:2, cancelled:1}]]);
  const prices = [["2026-12-11","s:1",1,440,300]];
  assert.deepEqual(reports.bestPriceRows(prices, parsed.rows), prices);
  assert.throws(() => reports.parseOzonReport(reports.parseCsv(csv.replace("SKU","X")), () => "s:1"), /sku/);
});

await t("WB: отличаем ограничение Джема от других отказов", () => {
  assert.match(wbPositionWarning({status:403, message:"Available only in a Jam subscription"}), /Джем/);
  assert.equal(wbPositionWarning({status:403, message:"Forbidden"}), "Позиции WB: HTTP 403");
});

await t("отчёт Ozon: запрашиваем FBO и FBS отдельно, ждём файл и объединяем цены", async () => {
  const schemes = [], calls = new Map(), now = new Date("2026-11-20T10:00:00Z");
  const post = async (path, body) => {
    if (path.endsWith("create")) {
      assert.equal(body.filter.delivery_schema.length, 1);
      const [scheme] = body.filter.delivery_schema;
      schemes.push(scheme);
      return { result: { code: scheme } };
    }
    const attempts = (calls.get(body.code) ?? 0) + 1;
    calls.set(body.code, attempts);
    return attempts === 1 ? { result: { status: "waiting" } } :
      { result: { status: "success", file: `https://cdn.ozon.ru/${body.code}.csv` } };
  };
  const file = async (url, options) => {
    assert.equal(url.hostname, "cdn.ozon.ru");
    assert.equal(options.headers, undefined);
    const id = url.pathname.slice(1, 4);
    return new Response(`Номер отправления;Принят в обработку;Статус;SKU;Ваша цена;Оплачено покупателем;Количество\n${id};2026-11-19;Доставлен;1;100;80;1`);
  };
  const data = await ozonOrderReport(post, file, () => "s:1", now, 0);
  assert.equal(data.rows[0][2].buyerAmount, 160);
  assert.deepEqual(data.failures, []);
  assert.deepEqual(schemes, ["fbo", "fbs"]);
  assert.deepEqual([...calls.values()], [2, 2]);

  const partial = await ozonOrderReport(async (path, body) => {
    if (body.filter?.delivery_schema[0] === "fbs") throw new Error("нет FBS");
    return post(path, body);
  }, file, () => "s:1", now, 0);
  assert.equal(partial.rows[0][2].buyerAmount, 80);
  assert.deepEqual(partial.failures, [{ scheme: "fbs", error: "нет FBS" }]);
});

await t("РНП: Техлист сопоставляет артикулы, Unit сохраняет точные ставки группы", () => {
  const metrics = reports.parseRnpMetrics([
    ["Дата", "Артикул", "Артикул продавца", "Общее название", "Заказы, шт.", "Всего показов", "УНИКИ"],
    [46345, "778", "Вася", "Группа", 4, 100, 75]
  ], (sku) => sku === "778" ? "s:1" : null);
  assert.deepEqual(metrics.rows, [["2026-11-19", "s:1", { listedOrders: 4, views: 100, visitors: 75, funnelOrders: 4 }]]);
  assert.deepEqual(metrics.aliases, { Группа: ["s:1"] });
  const inputs = reports.parseRnpInputs([
    ["Наименование товара", "Полная себестоимость, ₽", "Комиссия Ozon, %", "Тариф логистики, ₽", "% выкупа"],
    ["Группа", 80, 0.52, 116.258, "85,79%"]
  ], (sku, offer, name) => metrics.aliases[name]);
  assert.deepEqual(inputs.rows, [["s:1", { commission: 52, logistics: 116.258, buy: 85.79, cost: 80 }]]);
});

await t("две цены Ozon: отдельные поля, рубли и пропуски", () => {
  const product = { price: { amount: "279", currency: "RUB" } };
  assert.deepEqual(postingPricePair(product, { client_price: "262" }), { seller: 279, buyer: 262 });
  assert.deepEqual(postingPricePair(product, { customer_price: { amount: 250, currency: "RUB" } }), { seller: 279, buyer: 250 });
  assert.deepEqual(postingPricePair({}, { client_price: "262" }), { seller: null, buyer: 262 });
  assert.equal(postingPricePair(product, { client_price: { amount: 3, currency: "USD" } }).buyer, null);
});

await t("две цены: суммы взвешены по штукам, отмены и неполные пары исключены", () => {
  const orders = new OrdAgg();
  const day = "2026-11-19";
  orders.add(day, "s:1", 10, false, false, 279, 2, { seller: 279, buyer: 262 });
  orders.add(day, "s:1", 11, true, false, 100, 1, { seller: 100, buyer: 100 });
  orders.add(day, "s:1", 12, true, true, 279, 4, { seller: 279, buyer: 250 });
  orders.add(day, "s:1", 13, false, false, 279, 1, { seller: 279, buyer: 0 });
  orders.add(day, "s:1", 14, false, false, 279, 1, { seller: 279, buyer: 280 });
  assert.deepEqual(orders.result().orderPrices, [[day, "s:1", 3, 658, 624]]);
  assert.deepEqual(orders.result().orders, [[day, "s:1", 9, 2332, 4, 1116, 0]]);
});

await t("шифрование: правильная фраза расшифровывает", async () => {
  const enc = await encrypt({ a: 1, b: "тест" }, "длинная тестовая фраза");
  assert.deepEqual(await decrypt(enc, "длинная тестовая фраза"), { a: 1, b: "тест" });
  assert.ok(!enc.includes("тест"));
});
await t("шифрование: неправильная фраза не подходит", async () => {
  const enc = await encrypt({ a: 1 }, "длинная тестовая фраза");
  await assert.rejects(decrypt(enc, "другая тестовая фраза"));
});
await t("шифрование: короткую фразу не принимаем", async () => {
  await assert.rejects(encrypt({}, "коротко"));
});

await t("WB: продажа, возврат, логистика, реклама из удержаний не дублируется", async () => {
  const fin = finAgg(); const pid = (x) => "s:" + x;
  addWbFinRow(fin, { rrDate: "2026-11-03", nmId: 1, docTypeName: "Продажа", quantity: 1, retailPriceWithDisc: "1000", forPay: "700", acquiringFee: "20" }, pid, "*s");
  addWbFinRow(fin, { rrDate: "2026-11-03", nmId: 1, docTypeName: "Возврат", quantity: 1, retailPriceWithDisc: "1000", forPay: "700", acquiringFee: "20" }, pid, "*s");
  addWbFinRow(fin, { rrDate: "2026-11-03", nmId: 1, docTypeName: "", deliveryService: "80" }, pid, "*s");
  addWbFinRow(fin, { rrDate: "2026-11-03", nmId: 0, docTypeName: "", deduction: "500", bonusTypeName: "Оказание услуг «ВБ.Продвижение»" }, pid, "*s");
  addWbFinRow(fin, { rrDate: "2026-11-03", nmId: 0, docTypeName: "", paidStorage: "150" }, pid, "*s");
  const rows = Object.fromEntries(fin.rows().map((r) => [r[1], r]));
  const p = rows["s:1"];
  assert.equal(p[F.rev], 0);          // продали и вернули
  assert.equal(p[F.sold], 1); assert.equal(p[F.ret], 1);
  assert.equal(p[F.comm], 0); assert.equal(p[F.logi], 80);
  assert.equal(p[F.pay], -80);
  const s = rows["*s"];
  assert.equal(s[F.pen], 0);          // удержание за продвижение не в штрафах
  assert.equal(s[F.stor], 150);
  assert.equal(s[F.pay], -650);       // но из выплаты вычтено
});
await t("WB: комиссия = цена − к перечислению − эквайринг", async () => {
  const fin = finAgg();
  addWbFinRow(fin, { rrDate: "2026-11-04", nmId: 2, docTypeName: "Продажа", quantity: 2, retailPriceWithDisc: "500", forPay: "640", acquiringFee: "30" }, (x) => "s:" + x);
  const r = fin.rows()[0];
  assert.equal(r[F.rev], 1000); assert.equal(r[F.comm], 330); assert.equal(r[F.acq], 30); assert.equal(r[F.pay], 640);
});

await t("Ozon: начисление по отправлению и сервисы сходятся с итогом", async () => {
  const fin = finAgg();
  addOzonAccrual(fin, { date: "2026-11-10", accrued_category: "POSTING", total_amount: { amount: "345.16" }, posting: { products: [{ sku: 9, quantity: 1,
    commission: { sale_amount: { amount: "1067" }, commission: { amount: "-554.84" } }, delivery: { services: [{ type_id: 32, accrued: { amount: "-142" } }, { type_id: 98, accrued: { amount: "-25" } }] } }] } }, (x) => "o:" + x, "*o");
  const r = fin.rows();
  assert.equal(r.length, 1);
  assert.equal(r[0][F.rev], 1067); assert.equal(r[0][F.comm], 554.84); assert.equal(r[0][F.logi], 167); assert.equal(r[0][F.pay], 345.16);
});
await t("Ozon: unit_number связывает продажу, доставку и более поздний возврат без чужих отправлений", () => {
  const links = new OrderFinance(), fin = finAgg();
  const date = "2026-10-10";
  links.order("sample-1", "demo:9", date, false, false, 500);
  const post = (unit_number, product) => addOzonAccrual(fin, {
    date: "2026-10-14", accrued_category: "POSTING", unit_number, total_amount: 0,
    posting: { posting_number: "", products: [{ sku: 9, ...product }] }
  }, sku => "demo:" + sku, "*demo", links);
  post("sample-1", { commission: { seller_price: { amount: 500 }, sale_commission: { amount: -155 } } });
  post(" sample-1 ", { delivery: { services: [{ type_id: 32, accrued: -45 }] } });
  post("sample-2", { delivery: { services: [{ type_id: 32, accrued: -67 }] } });
  assert.deepEqual(links.result().orderFinFbo, [[date, "demo:9", 1, 500, 500, 155, 45, 0, 1, 0, 0, 0]]);
  assert.equal(links.result().orderEvidence[0][3], 1);
  post("sample-1", { quantity: -1, commission: { seller_price: -500, sale_commission: 155 } });
  assert.deepEqual(links.result().orderFinFbo, [[date, "demo:9", 1, 500, 0, 0, 45, 1, 0, 0, 500, 1]]);
});
await t("Ozon: ставка от цены заказа, возврат одной единицы и прогноз без двойного вычета скидки", () => {
  const links = new OrderFinance(), fin = finAgg(), day = "2026-10-10";
  const post = (unit_number, quantity, commission) => addOzonAccrual(fin, {
    date: day, accrued_category: "POSTING", unit_number, total_amount: 0,
    posting: { products: [{ sku: 1, quantity, commission }] }
  }, () => "demo:1", "*demo", links);
  links.order("a", "demo:1", day, false, false, 300, 2);
  post("a", 2, { sale_amount: 420, commission: -4, commission_ratio: "23" });
  post("a", -1, { sale_amount: -210, commission: 2, commission_ratio: "0.23" });
  links.order("b", "demo:1", day, true, false, 500);
  post("b", 1, { seller_price: 500, sale_price: 290, sale_commission: -100, bonus: 30, coinvestment: 20 });
  const r = links.result();
  assert.deepEqual(r.orderFinFbo[0].slice(2), [2,600,300,69,0,1,1,0,300,1]);
  assert.deepEqual(r.orderFinFbs[0].slice(2,6), [1,500,500,260]);
  assert.deepEqual(r.orderAverages, [["demo:1",260,null,1]]);
});
await t("Ozon: коэффициент по закрытому месяцу вычитает возвраты и не прибавляет баллы", () => {
  const row = { item:{sku:11}, seller_price_per_instance:500, commission_ratio:0.23,
    delivery_commission:{quantity:3,amount:900,bank_coinvestment:30,bonus:570},
    return_commission:{quantity:1,amount:300,bank_coinvestment:10} };
  const [[month,id,ratio,rates]] = realizationRows([row],"2026-10",s=>"a:"+s);
  assert.deepEqual([month,id,ratio],["2026-10","a:11",0.62]);
  assert.ok(Math.abs(rates[50000]-0.23)<1e-8);
  assert.deepEqual(realizationRows([{...row,seller_price_per_instance:null}],"2026-10",String),[]);
});
await t("Отчёт Ozon по номеру: колонки CSV по именам, не по позициям", () => {
  const csv = "item_sku,commission_ratio,seller_price_per_instance,delivery_commission.amount,delivery_commission.quantity,delivery_commission.bank_coinvestment,return_commission.amount,return_commission.quantity\n22,0.22,500,700,2,30,300,1";
  assert.equal(realizationRows(realizationCsv(csv),"2026-11",String)[0][2],0.86);
  assert.throws(()=>realizationCsv(csv.replace("item_sku","title")));
});
await t("Ozon: пустое sale_commission не отменяет баллы и софинансирование, возврат симметричен", () => {
  const links=new OrderFinance(), fin=finAgg(), day="2026-10-12";
  links.order("first","o:9",day,false,false,300,2);
  const send=sign=>addOzonAccrual(fin,{date:day,accrued_category:"POSTING",unit_number:"first",
    posting:{ products:[{sku:9,quantity:2,commission:{
      seller_price:600*sign,sale_amount:412*sign,sale_price:{amount:400*sign},
      sale_commission:null,commission:{amount:-4*sign},bonus:50*sign,coinvestment:16*sign
    }}]}},()=>"o:9","*o",links);
  send(1);
  assert.deepEqual(links.result().orderFinFbo[0].slice(12),[2,600,400,16]);
  assert.equal(links.result().orderFinFbo[0][5],138);
  assert.equal(links.result().orderAverages[0][1],69);
  send(-1);
  assert.deepEqual(links.result().orderFinFbo[0].slice(12),[]);
  assert.equal(links.result().orderFinFbo[0][5],0);
  assert.equal(links.result().orderFinFbo[0][10],600);
});
await t("Скидка Ozon не дублирует выплату, нераспознанные остатки не исправляем",()=>{
  const rows=[], fin=finAgg();
  for(const total of [462,480]) addOzonAccrual(fin,{date:"2026-11-01",accrued_category:"POSTING",total_amount:total,unit_number:"demo",
    posting:{products:[{sku:1,commission:{sale_amount:412,sale_price:400,commission:-4,bonus:50,coinvestment:16}}]}},
    String,"*o",null,new Set(),null,{add:(d,id,v)=>rows.push(v[2])});
  assert.deepEqual(rows,[54]);
  assert.equal(fin.rows().reduce((s,r)=>s+r[F.pay],0),942);
});
await t("Ozon: ставка отправления при отсутствии ставки в начислениях", () => {
  const links = new OrderFinance();
  links.order("a", "demo:2", "2026-10-10", false, false, 300, 2, false, 0.23);
  links.ozonSale("a", "demo:2", "2026-10-11", { [F.sold]: 2, [F.rev]: 410, [F.comm]: 2 }, 0, 408);
  assert.equal(links.result().orderFinFbo[0][5],138);
  assert.equal(links.result().orderAverages[0][1],69);
});
await t("Ozon: эквайринг, оплата за клик, хранение по справочнику", async () => {
  assert.equal(bucketOf(1), F.acq); assert.equal(bucketOf(41), F.ads); assert.equal(bucketOf(46), F.stor); assert.equal(bucketOf(10), F.comp);
  assert.equal(bucketOf(9999), F.pen);
});
await t("Ozon: неразобранный остаток уходит в «прочие», итог сходится", async () => {
  const fin = finAgg();
  addOzonAccrual(fin, { date: "2026-11-10", accrued_category: "CONTAINER", total_amount: { amount: "-77" }, container_fees: { x: 1 } }, (x) => "o:" + x, "*o");
  const r = fin.rows()[0];
  assert.equal(r[1], "*o"); assert.equal(r[F.serviceLogi], 77); assert.equal(r[F.pay], -77);
});

await t("Заказы: по часам и FBS сходятся с итогом, отмены не попадают в часы", async () => {
  const o = new OrdAgg();
  o.add("2026-11-15", "s:1", 13, false, false, 299, 2);
  o.add("2026-11-15", "s:1", 13, true, false, 299, 1);
  o.add("2026-11-15", "s:1", 22, true, true, 299, 1);   // отмена FBS
  const r = o.result();
  assert.deepEqual(r.orders, [["2026-11-15", "s:1", 4, 1196, 1, 299, 0]]);
  assert.deepEqual(r.ordersFbs, [["2026-11-15", "s:1", 2, 598, 1, 299, 0]]);
  assert.deepEqual(r.ordH, [["2026-11-15", "s:1", 13, 3, 897, 1, 299]]);
});
await t("Заказы: размеры без отмен, статусы и раздельное подтверждение начислений", () => {
  const date = "2026-12-08", pid = "demo:1";
  const grouped = new OrdAgg();
  grouped.add(date, pid, 13, false, false, 300, 2, null, { size: "42", stage: "delivered" });
  grouped.add(date, pid, 15, true, false, 300, 1, null, { size: "42", stage: "shipping" });
  grouped.add(date, pid, 15, true, true, 300, 1, null, { size: "44", stage: "cancelled" });
  assert.deepEqual(grouped.result().orderSizes, [[date, pid, "42", 3, 1]]);
  assert.deepEqual(grouped.result().orderStages, [[date, pid, "delivered", 2, 0],
    [date, pid, "shipping", 1, 1], [date, pid, "cancelled", 1, 1]]);
  const finance = new OrderFinance();
  finance.order("b", pid, date, false, false, 300, 2);
  finance.charge("b", pid, date, { [F.sold]: 2, [F.comm]: 0, [F.logi]: 25 });
  finance.order("c", pid, date, false, false, 300);
  finance.charge("c", pid, date, { [F.sold]: 1, [F.comm]: 60 });
  finance.order("d", pid, date, true, true, 300, 1, true);
  assert.deepEqual(finance.result().orderEvidence, [[date, pid, 0, 2, 3, 900, 2, 0, 0], [date, pid, 1, 0, 0, 0, 0, 0, 1]]);
});
await t("Ozon: время по Гринвичу переводится в московское (и день тоже)", async () => {
  assert.deepEqual(mskParts("2026-11-15T22:30:00Z"), { day: "2026-11-16", hour: 1 });
  assert.deepEqual(mskParts("2026-11-15T09:05:00.000Z"), { day: "2026-11-15", hour: 12 });
});
await t("Начисления относятся к дате заказа, возвраты вычитаются, прогноз берёт 10 выкупов", () => {
  const orders = new OrderFinance();
  orders.order("returned", "s:1", "2026-11-01", true, false, 100);
  orders.charge("returned", "s:1", "2026-11-02", { [F.rev]: 100, [F.sold]: 1, [F.comm]: 25, [F.logi]: 10 });
  orders.charge("returned", "s:1", "2026-11-03", { [F.rev]: -100, [F.ret]: 1, [F.comm]: -25, [F.logi]: 10 });
  for (let i = 1; i <= 11; i++) {
    orders.charge(i, "s:1", `2026-11-${String(i).padStart(2, "0")}`, { [F.sold]: 1, [F.comm]: i, [F.logi]: 2 * i });
  }
  const { orderFinFbs, orderFinFbo, orderAverages } = orders.result();
  assert.deepEqual(orderFinFbs, [["2026-11-01", "s:1", 1, 100, 0, 0, 20, 1, 0, 0, 100, 1]]);
  assert.deepEqual(orderFinFbo, []);
  assert.deepEqual(orderAverages, [["s:1", 6.5, 13, 10]]);
});
await t("Сумма возврата WB и Ozon хранится по дате заказа отдельно от выручки", () => {
  const orders = new OrderFinance(), fin = finAgg();
  const created = "2026-11-10";
  orders.order("wb-order", "wb:1", created, false, false, 123.45, 2);
  orders.order("ozon-order", "oz:2", created, true, false, 150.25);
  addWbFinRow(fin, { rrDate: "2026-11-18", srid: "wb-order", nmId: 1,
    docTypeName: "Возврат", quantity: 2, retailPriceWithDisc: 123.45 }, (sku) => "wb:" + sku, "*wb", orders);
  addOzonAccrual(fin, { date: "2026-11-19", accrued_category: "POSTING", total_amount: { amount: -150.25 },
    posting: { posting_number: "ozon-order", products: [{ sku: 2, quantity: 1, commission: { sale_amount: { amount: -150.25 } } }] }
  }, (sku) => "oz:" + sku, "*oz", orders);
  const result = orders.result();
  assert.deepEqual(result.orderFinFbo[0].slice(10), [246.9, 2]);
  assert.deepEqual(result.orderFinFbs[0].slice(10), [150.25, 1]);
  assert.equal(result.orderFinFbo[0][0], created);
  assert.equal(result.orderFinFbs[0][0], created);
});
await t("Внутренняя логистика выделена из доставки, сумма удержаний сохранена", () => {
  const fin = finAgg();
  addWbFinRow(fin, { rrDate: "2026-11-10", nmId: 9, bonusTypeName: "Непредвиденная логистика", deliveryService: 60 }, (x) => "s:" + x);
  addOzonAccrual(fin, { date: "2026-11-10", accrued_category: "POSTING", total_amount: "-20", posting: {
    products: [{ sku: 9, delivery: { services: [{ type_id: 501, accrued: "-20" }] } }],
  } }, (x) => "s:" + x, "*s", undefined, new Set([501]));
  const [r] = fin.rows();
  assert.equal(r[F.serviceLogi], 80);
  assert.equal(r[F.logi], 0);
  assert.equal(r[F.pay], -80);
});
await t("Цена заказа Ozon из денежного объекта, строки или финансовых данных по SKU", () => {
  assert.equal(postingUnitPrice({ sku: 12, price: { amount: "299.50", currency: "RUB" } }, {}), 299.5);
  assert.equal(postingUnitPrice({ sku: 12, price: "799" }, {}), 799);
  const posting = { financial_data: { products: [{ product_id: 99, price: 100 }, { product_id: 12, price: { amount: 350 } }] } };
  assert.equal(postingUnitPrice({ sku: 12 }, posting), 350);
  assert.equal(postingUnitPrice({ sku: 12, price: { amount: 30, currency: "USD" } }, {}), null);
  assert.equal(postingUnitPrice({ sku: 13 }, posting), null);
});
await t("Без цены: штуки сохраняются, отмены не входят в число заказов без цены", () => {
  const orders = new OrdAgg();
  orders.add("2026-11-11", "s:1", 12, true, false, null, 2);
  orders.add("2026-11-11", "s:1", 12, true, true, null, 1);
  assert.deepEqual(orders.result().ordersFbs, [["2026-11-11", "s:1", 3, 0, 1, 0, 2]]);
});
await t("WB: позиция относится к одному дню, нулевая позиция не попадает в РНП", async () => {
  const dates = [];
  const rows = await wbSearchPositions(async (url, { body }) => {
    assert.match(url, /search-report\/table\/details$/);
    assert.equal(body.currentPeriod.start, body.currentPeriod.end);
    dates.push(body.currentPeriod.start);
    return { data: { products: [{ nmId: 3, avgPosition: { current: 17 } }, { nmId: 4, avgPosition: { current: 0 } }] } };
  }, {}, (nm) => "wb:" + nm, new Date("2026-11-27T15:00:00Z"), 0);
  assert.equal(rows.length, 7);
  assert.equal(dates[0], "2026-11-20");
  assert.deepEqual(rows.at(-1), ["2026-11-26", "wb:3", { position: 17 }]);
});
await t("РНП Ozon: дата до SKU, повторы, другой магазин и чужой период", async () => {
  const warnings = [];
  const line = (a,b) => ({dimensions:[{id:a},{id:b}],metrics:[21]});
  const rows = await ozonFunnel(async () => ({result:{data:[
    line("2026-11-25","123"), line("123","2026-11-25"), line("2026-11-25","456"),
    line("2026-08-03","123"), line("123","2026-11-24")
  ]}}), sku => sku === "123" ? "oz:123" : null, new Date("2026-11-27T15:00:00Z"),0,
    {session_view:"visitors"},warnings);
  assert.deepEqual(rows,[["2026-11-25","oz:123",{visitors:21}],["2026-11-24","oz:123",{visitors:21}]]);
  assert.match(warnings[0],/товар — 1, дата — 1/);
});
await t("РНП Ozon: дата из названия, строковые значения, нули и пропуски", async () => {
  const warnings = [];
  const line = (id, name, metrics) => ({dimensions: [{id: "11"}, {id, name}], metrics});
  const rows = await ozonFunnel(async () => ({result: {data: [
    line("", "26.11.2026", ["100", "0", ""]), line("20261125", "", [null, "8", "2"]),
    line("?", "", [1]), line("2026-11-23", "", [null, ""])
  ]}}), () => "oz:1", new Date("2026-11-27T15:00:00Z"), 0,
    {hits_view:"views",session_view:"visitors",session_view_pdp:"uniqueOpens"}, warnings);
  assert.deepEqual(rows, [["2026-11-26","oz:1",{views:100,visitors:0}],["2026-11-25","oz:1",{visitors:8,uniqueOpens:2}]]);
  assert.match(warnings[0], /дата — 1, числовые показатели — 1/);
});
await t("Ozon: позиция по связанным SKU взвешивается по показам, повтор строки не суммируется", async () => {
  const rows = await ozonFunnel(async (path, { metrics }) => {
    assert.equal(path, "/v1/analytics/data");
    const row = (id, views, position) => ({
      dimensions: [{ id }, { id: "2026-11-26" }],
      metrics: metrics.map((name) => ({ hits_view_search: views, position_category: position })[name])
    });
    return { result: { data: [row(11, 10, 5), row(12, 30, 25), row(12, 30, 25)] } };
  }, () => "oz:1", new Date("2026-11-27T15:00:00Z"), 0);
  assert.deepEqual(rows, [["2026-11-26", "oz:1", { searchViews: 40, position: 20 }]]);
});
await t("Ozon: реклама по двум кампаниям учитывается один раз; смешанные места остаются вместе", async () => {
  const date = "2026-11-26";
  const row = (campaignId, views, clicks, expense) => ({ campaignId, sku: "16", date, views, clicks, expense });
  const rows = await ozonAdStats(async (url, options) => {
    if (url.endsWith("/token")) return { access_token: "demo" };
    if (url.includes("/campaign?")) return { list: [
      { id: "1", placement: ["PLACEMENT_TOP_PROMOTION"] }, { id: "2", placement: ["PLACEMENT_SEARCH_AND_CATEGORY"] }
    ] };
    assert.deepEqual(options.body, { campaignIds: ["1", "2"], dateFrom: date, dateTo: "2026-11-27" });
    return { rows: [row("1", "100", "3", "6,50"), row("2", "200", "5", "10"), row("2", "200", "5", "10")] };
  }, (sku) => "oz:" + sku, { clientId: "demo", clientSecret: "demo" }, new Date("2026-11-27T15:00:00Z"));
  assert.deepEqual(rows, [[date, "oz:16", {
    ozonClickAdViews: 300, ozonClickAdClicks: 8, ozonClickAdSpend: 16.5,
    searchAdViews: 100, searchAdClicks: 3, searchAdSpend: 6.5,
    combinedAdViews: 200, combinedAdClicks: 5, combinedAdSpend: 10
  }]]);
});
await t("Ozon: выделение оплаты за заказ не удваивает рекламный расход и выплату", () => {
  const fin = finAgg(), detail = [];
  addOzonAccrual(fin, { date: "2026-11-26", total_amount: -10, non_item_fee: { type_id: 9999, accrued: -10 } },
    () => "oz:1", "*oz", undefined, new Set(), { types: new Set([9999]), add: (...args) => detail.push(args) });
  assert.deepEqual(detail, [["2026-11-26", "*oz", 10]]);
  assert.equal(fin.rows()[0][F.ads], 10);
  assert.equal(fin.rows()[0][F.pay], -10);
});
await t("Расходы Performance подставляются только без начислений магазина и не удваиваются", () => {
  const day = "2026-10-10", shops = [{id:"test", mp:"ozon", finTo: day}];
  const daily = {test:{[day]:{spend:30}}};
  const detail = [[day, "test:1", {ozonClickAdSpend:25}]];
  const calc = (costs, traffic) => checks.pendingAds(shops, costs, traffic, daily, day, day);
  assert.equal(calc([], detail).fallback.get(day+"|test:1"),25);
  assert.equal(calc([], []).fallback.get(day+"|*test"),30);
  const charged = calc([[day+"|*test", {ads:40}]], detail);
  assert.equal(charged.fallback.size,0);
  assert.equal(charged.pending.size,0);
});
await t("Сверка принимает один день и не допускает неполные отчёты", () => {
  assert.equal(checks.dateFromName("Заказы 21-10-2026 по 21-10-2026.xlsx"),"2026-10-21");
  assert.throws(() => checks.dateFromName("Заказы 21-10-2026 по 22-10-2026.xlsx"));
  assert.throws(() => checks.reconcile([["чужой формат"]],"2026-10-21",[],[],()=>0));
});
await t("Ozon: ставка отправления не становится фактом и не дублирует начисления",()=>{
  const f=new OrderFinance(), d="2026-10-12", id="demo:12";
  f.order("first",id,d,false,false,200,2,false,.23);
  f.order("cancel",id,d,false,true,300,1,false,.52);
  assert.deepEqual(f.result().orderEvidence,[[d,id,0,0,0,0,0,0,0,2,400,92]]);
  f.charge("first",id,d,{[F.sold]:1,[F.comm]:46});
  assert.deepEqual(f.result().orderEvidence[0].slice(9),[1,200,46]);
  f.charge("first",id,d,{[F.sold]:1,[F.comm]:46});
  assert.deepEqual(f.result().orderEvidence,[[d,id,0,0,2,400,0,0,0]]);
});
await t("Performance — заказы и клики за день без повторных кампаний",async()=>{
  const date="2026-11-26", row={date,id:"1",moneySpent:"10,21",views:"44",clicks:"4",orders:"2"};
  const result=await dailyAds(async()=>({rows:[row,row,{...row,id:"2",moneySpent:"7.80"}]}),{},"demo",new Date("2026-11-27T15:00:00Z"));
  assert.deepEqual(result,[[date,"*demo",{perfSpend:18.01,perfViews:88,perfClicks:8,perfOrders:4}]]);
});
await t("Расход Ozon проходит через магазин один раз, отдельно от WB и отмен",()=>{
  const d="2026-11-26", k=d+"|", stores=[{mp:"ozon",id:"a"},{mp:"wb",id:"b"}];
  const traffic=[[d,"*a",{perfSpend:100}],[d,"a:1",{ozonClickAdSpend:10}]];
  const costs=new Map([[k+"*a",{ads:98}],[k+"a:1",{ads:2}],[k+"*b",{ads:55}]]);
  const all=new Map([["a:1",1],["a:2",2],["a:3",0]].map(([pid,n])=>[k+pid,{qty:1,cq:n?0:1,sum:100*n,cs:0}]));
  assert.equal(checks.pendingAds(stores,[],traffic,{},d,d).fallback.get(k+"*a"),100);
  assert.equal(checks.pendingAds(stores,costs,traffic,{},d,d).fallback.size,0);
  const a=checks.allocateAds(stores,costs,traffic,all,d,d);
  assert.equal(a.totals.get("a").estimate,90);
  assert.equal(costs.get(k+"a:1").ads,40);
  assert.equal(costs.get(k+"a:2").ads,60);
  assert.equal(costs.has(k+"a:3"),false);
  assert.equal(costs.get(k+"*b").ads,55);
  assert.equal(costs.get(k+"*a").ads,0);
});
await t("Performance — оплата за заказ по проданному SKU, без номеров и без повторного умножения",async()=>{
 const now=new Date("2026-12-14T05:10:00Z");
 const item={date:"13.12.2026",sku:"7",quantity:2,moneySpent:"3,55",orderNumber:"private"};
 const rows=await paidOrderStats(async url=>url.endsWith("/json")?{UUID:"abc"}:url.endsWith("/abc")?{state:"OK"}:{rows:[item,item]},{},"demo",sku=>"demo:"+sku,now,2,async()=>{});
 assert.deepEqual(rows.at(-1),["2026-12-13","demo:7",{perfOrderSpend:7.1,perfOrderBatch:now.getTime()}]);
 assert.equal(rows[1][2].paidOrderBatch,now.getTime());
 assert(!JSON.stringify(rows).includes("private"));
});
await t("Клики и оплата за заказ — учитываются только актуальные строки и не дороже начисления",()=>{
 const d="2026-12-13",k=d+"|";
 const rows=[[d,"a:1",{perfOrderSpend:42,perfOrderBatch:3,ozonClickAdSpend:8}],[d,"a:2",{perfOrderSpend:60,perfOrderBatch:2}],[d,"*a",{paidOrderBatch:3}]];
 const costs=new Map([[k+"*a",{ads:45}],[k+"a:1",{ads:5}]]);
 const result=checks.allocateAds([{id:"a",mp:"ozon"}],costs,rows,new Map([[k+"a:2",{qty:2,sum:80,cq:0,cs:0}]]),d,d);
 assert.equal(costs.get(k+"a:1").ads,50);
 assert.equal(costs.get(k+"*a").ads,0);
 assert.equal(result.estimated.size,0);
});
await t("WB учитывает более позднюю отмену только того же товара и дня",async()=>{
 const date="2026-12-13",base={date:date+"T11:00:00",lastChangeDate:date+"T12:00:00",nmId:1,priceWithDisc:782,finishedPrice:650};
 const item={nmId:1,createdAt:date+"T11:00:00+03:00",status:"cancel",updatedAt:date+"T09:10:00Z"};
 const stats=["a","b","c","d","e","f"].map(srid=>({...base,srid}));
 stats.push({...base,srid:"f",lastChangeDate:date+"T12:21:00",isCancel:true});
 const feed=[{srid:"a"},{srid:"b",updatedAt:date+"T08:30:00Z"},{srid:"c",nmId:2},{srid:"d",createdAt:"2026-12-12T11:00:00Z"},{srid:"e",updatedAt:null}].map(x=>({...item,...x}));
 const result=await collectWbOrders({id:"w"},"",{http:async url=>url.endsWith("order-feed")?{data:{orders:feed}}:stats,log:()=>{},orderFrom:date,through:date,pause:0,prod:new Map(),feed:true});
 assert.deepEqual(result.orders,[[date,"w:1",6,4692,2,1564,0]]);
 assert.deepEqual(result.orderPrices,[[date,"w:1",4,3128,2600]]);
 assert.equal(result.ordH[0][3],4);
});
await t("Ozon: отмена через 8 дней, неполный старый день и соседний магазин",async()=>{
 const now=new Date("2026-12-14T05:30:00Z");
 const data={stores:[{id:"oz",mp:"ozon"}],products:[],orders:[["2026-12-06","oz:1",1,299,0,0,0],["2026-12-05","oz:1",2,598,0,0,0],["2026-12-05","other:1",3,897,0,0,0]]};
 const http=async(url,{body})=>{
  assert.equal(body.filter.since,"2026-12-03T21:00:00.000Z");
  return {result:{has_next:false,postings:url.includes("/fbs/")?[]:[5,6].map(n=>({posting_number:String(n),in_process_at:"2026-12-0"+n+"T12:00:00Z",status:"cancelled",products:[{sku:1,quantity:1,price:"299"}]}))}};
 };
 await collectRecentOrders(data,[{id:"oz",clientId:"C",apiKey:"K"}],{http,now,pause:0,log:()=>{},env:{C:"demo",K:"demo"}});
 assert.deepEqual(data.orders.find(r=>r[0]==="2026-12-06").slice(2),[1,299,1,299,0]);
 assert.equal(data.orders.find(r=>r[0]==="2026-12-05"&&r[1]==="oz:1")[2],2);
 assert.equal(data.orders.find(r=>r[1]==="other:1")[2],3);
 assert.deepEqual(data.orderStages,[["2026-12-06","oz:1","cancelled",1,0]]);
});
await t("Ozon: продажа без комиссии не превращает ставку отправления в факт",()=>{
  const f=new OrderFinance(), d="2026-12-10";
  f.order("t","z:1",d,false,false,200,1,false,.23);
  f.ozonSale("t","z:1",d,{[F.sold]:1,[F.rev]:200},0,null);
  assert.equal(f.result().orderEvidence[0][4],0);
  assert.equal(f.result().orderEvidence[0][11],46);
});
await t("WB и Ozon: дневной сбор заменяет прогноз и не дублирует начисления",async()=>{
  const d="2026-12-10", now=new Date("2026-12-14T05:30:00Z");
  const stores=[{mp:"wb",id:"w",token:"W"},{mp:"ozon",id:"z",clientId:"C",apiKey:"K"}];
  const data={stores,products:[],orders:[],fin:[[d,"w:1",500]]};
  let phase=0;
  const http=async(url,{body}={})=>{
    if(url.includes("supplier/orders"))return [{date:d+"T11:00:00",nmId:1,srid:"w1",priceWithDisc:500}];
    if(url.endsWith("order-feed"))return {data:{orders:[]}};
    if(url.includes("sales-reports"))return phase===2?[]:[{dateTo:d,nmId:1,srid:"w1",quantity:1,docTypeName:"Продажа",retailPriceWithDisc:500,forPay:phase?390:400,deliveryService:phase?35:0}];
    if(url.includes("/posting/"))return {result:{has_next:false,postings:url.includes("/fbs/")?[]:[{posting_number:"z1",in_process_at:d+"T11:00:00Z",products:[{sku:1,quantity:1,price:"200"}],financial_data:{products:[{sku:1,commission_percent:23}]}}]}};
    if(url.endsWith("/types"))return {types:[]};
    return {accruals:phase===1&&body.date===d?[{date:d,unit_number:"z1",accrued_category:"POSTING",posting:{products:[{sku:1,quantity:1,commission:{seller_price:200,commission:-44,commission_ratio:22},delivery:{services:[{type_id:32,accrued:-20}]}}]}}]:[]};
  };
  const run=()=>collectRecentOrders(data,stores,{now,http,env:{W:"demo",C:"demo",K:"demo"},pause:0,log:()=>{}});
  await run();
  assert.equal(data.orderEvidence.find(r=>r[1]==="z:1")[11],46);
  assert.equal(data.orderEvidence.find(r=>r[1]==="w:1")[6],0);
  phase=1;await run();await run();
  assert.equal(data.orderFinFbo.length,2);
  assert.deepEqual(data.orderFinFbo.map(r=>r.slice(5,7)),[[110,35],[44,20]]);
  assert(data.orderEvidence.every(r=>r[3]===1 && r.length===9));
  phase=2;await run();
  assert.deepEqual(data.orderFinFbo.map(r=>r.slice(5,7)),[[110,35],[44,20]]);
  assert(stores.every(s=>s.chargesWarning));
  assert.deepEqual(data.fin,[[d,"w:1",500]]);
});
await t("Эквайринг WB исключён из комиссии, Ozon записан отдельно один раз",()=>{
  const d="2026-10-10", fin=finAgg(), f=new OrderFinance();
  f.order("w","wb:1",d,false,false,500);
  addWbFinRow(fin,{rrDate:d,nmId:1,srid:"w",docTypeName:"Продажа",quantity:1,retailPriceWithDisc:500,forPay:320,acquiringFee:10},()=>"wb:1","*wb",f);
  assert.equal(f.result().orderFinFbo[0][5],170);
  assert.equal(fin.rows()[0][F.acq],10);
  f.order("z","oz:2",d,false,false,500);
  addOzonAccrual(fin,{date:d,accrued_category:"POSTING",unit_number:"z",total_amount:390,
    posting:{products:[{sku:2,commission:{seller_price:500,commission:-100},delivery:{services:[{type_id:1,accrued:-10}]}}]}},
    ()=>"oz:2","*oz",f);
  assert.equal(fin.rows().find(r=>r[1]==="oz:2")[F.acq],10);
  assert.deepEqual(f.result().orderFinFbo.find(r=>r[1]==="oz:2").slice(5,7),[100,0]);
});
await t("Пропуск артикула не скрывается ростом соседнего товара, отмена сохраняет количество",()=>{
  const d="2026-12-13",today="2026-12-14";
  const prev=[[d,"a:1",2,400,0,0],[d,"a:2",1,500],[today,"a:1",1],[d,"b:1",4]];
  const check=rows=>[...incompleteDays(prev,rows,"a",d,today)];
  assert.deepEqual(check([[d,"a:1",1,200],[d,"a:2",2,1000]]),[d]);
  assert.deepEqual(check([[d,"a:1",2,400,1,200],[d,"a:2",1,500]]),[]);
  assert.deepEqual(check([[d,"a:1",1],[d,"a:1",1],[d,"a:2",1]]),[]);
});
console.log(`\nВсе проверки пройдены: ${n}`);

await t("Прогноз доставки по дневной ставке и защита факта",async()=>{
 const sample={qty:3,amount:100};
 assert.equal(checks.liteShipping(sample,2,"all",false),66.67);
 assert.equal(checks.liteShipping(sample,3,"all",false),100);
 assert.equal(checks.liteShipping(sample,4,"all",false),133.33);
 assert.equal(checks.liteShipping(sample,2,"all",true),null);
 for(const scheme of ["fbs","fbo"])assert.equal(checks.liteShipping(sample,1,scheme,false),null);
 assert.equal(checks.liteShipping(sample,0,"all",false),null);
 assert.equal(checks.liteShipping({qty:2,amount:0},1,"all",false),null);
});
