import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mergePlacement,placementReports} from "./placement.mjs";
import {readOzonReportFile} from "./ozon.mjs";
globalThis.window={};
await import("../warehouse.js");
const {placement}=window.Stock94;
const xlsx=rows=>spawnSync("python3",["-I","-B","-c",`
import io,json,sys,zipfile,html
b=io.BytesIO()
with zipfile.ZipFile(b,'w') as z:
 z.writestr('xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'+''.join('<row>'+''.join('<c><v>'+html.escape(str(v))+'</v></c>' for v in r)+'</row>' for r in json.load(sys.stdin))+'</sheetData></worksheet>')
sys.stdout.buffer.write(b.getvalue())
`],{input:JSON.stringify(rows)}).stdout;
const supplies=xlsx([["SKU","Склад поставки","Дата окончания периода по поставкам","Остаток на складах на (16.12.2026)","15.дек"],
  ["10","","10.12.2026",4,600],["10","Б","18.12.2026","",300],["10","А","17.12.2026","",300],
  ["10","В","16.12.2026","",0],["20","","17.12.2026",0,15],["20","Б","17.12.2026","",15]]);
const products=xlsx([["SKU","Склад","Дата","Начисленная стоимость размещения","Кол-во платных экземпляров"],
  ["10","А","15.12.2026","1.01",1],["10","Б","15.12.2026","2.08",2]]);
const http=async (url,{body})=>{
 if(url.endsWith("/info"))return {result:{file:body.code}};
 assert.equal(body.date_from,"2026-12-10");
 assert.equal(body.date_to,"2026-12-15");
 return {code:url.includes("by-products")?"prod":"sup"};
};
const fresh=await placementReports(http,{},async code=>code==="prod"?products:supplies,new Date("2026-12-16T08:00:00Z"),()=>{},async()=>{});
const shop={placement:fresh};
const item=placement(shop,"10","2026-12-16");
assert.equal(item.until,"2026-12-17");
assert.equal(item.fee,3.09);
assert.equal(item.supply.stock,4);
assert.equal(placement(shop,"20","2026-12-16").until,"");
assert.equal(placement(shop,"10","2026-12-19").until,"");
const failed=mergePlacement({products:fresh.products},fresh);
assert.equal(placement({placement:failed},"10","2026-12-16").until,"");
assert.equal(placement({placement:failed},"10","2026-12-16").fee,3.09);
await assert.rejects(readOzonReportFile(()=>{},"https://ozon.ru.example.org/file",true),/неизвестный/);
console.log("Размещение проверено");
