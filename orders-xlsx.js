/* Экспорт одного листа Excel, без сторонних запросов и библиотек. */
(function () {
  "use strict";
  const encoder = new TextEncoder();
  const crcTable = Array.from({ length: 256 }, (_, i) => {
    for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
    return i >>> 0;
  });
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
  }
  function header(size, words, longs) {
    const view = new DataView(new ArrayBuffer(size));
    for (const [at, value] of words) view.setUint16(at, value, true);
    for (const [at, value] of longs) view.setUint32(at, value, true);
    return view.buffer;
  }
  function zip(files) {
    const local = [], central = [];
    let offset = 0, directorySize = 0;
    for (const [path, contents] of files) {
      const name = encoder.encode(path), bytes = encoder.encode(contents), crc = crc32(bytes);
      const entry = header(30, [[4, 20], [12, 33], [26, name.length]],
        [[0, 0x04034b50], [14, crc], [18, bytes.length], [22, bytes.length]]);
      const index = header(46, [[4, 20], [6, 20], [14, 33], [28, name.length]],
        [[0, 0x02014b50], [16, crc], [20, bytes.length], [24, bytes.length], [42, offset]]);
      local.push(entry, name, bytes);
      central.push(index, name);
      offset += entry.byteLength + name.length + bytes.length;
      directorySize += index.byteLength + name.length;
    }
    const end = header(22, [[8, files.length], [10, files.length]], [[0, 0x06054b50], [12, directorySize], [16, offset]]);
    return new Blob([...local, ...central, end], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  const xml = (value) => String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
  function ordersWorkbook(rows) {
    const sheet = rows.map((row) => `<row>${row.map((value) => {
      if (value == null) return "<c/>";
      if (typeof value === "number" && Number.isFinite(value)) return `<c><v>${value}</v></c>`;
      return `<c t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
    }).join("")}</row>`).join("");
    return zip([
      ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
      ["_rels/.rels", `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ["xl/workbook.xml", `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="Заказы" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ["xl/_rels/workbook.xml.rels", `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
      ["xl/worksheets/sheet1.xml", `<worksheet xmlns="${main}"><sheetData>${sheet}</sheetData></worksheet>`],
    ]);
  }
  window.ordersWorkbook = ordersWorkbook;
})();
