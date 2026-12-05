import { OrdAgg, mskParts, num } from "./lib.mjs";
import { postingUnitPrice } from "./ozon.mjs";

const store = process.env.AUDIT_STORE;
const start = "2026-11-24", end = "2026-12-03";
const since = "2026-11-23T21:00:00Z", to = "2026-12-03T20:59:59Z";
const headers = {
  "Content-Type": "application/json",
  "Client-Id": process.env.SELLER_ID,
  "Api-Key": process.env.SELLER_API_KEY
};

async function read(path, body) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch("https://api-seller.ozon.ru" + path, {
      method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(25000)
    });
    if (response.ok) return response.json();
    if (attempt === 2 || ![429, 502, 503, 504].includes(response.status)) {
      throw Object.assign(new Error("Ozon Seller report error"), { status: response.status });
    }
    await new Promise(resolve => setTimeout(resolve, 15000));
  }
}

async function skuAliases() {
  let cursor = "";
  const productIds = [];
  for (let page = 0; page < 100; page++) {
    const answer = await read("/v3/product/list", {
      filter: { visibility: "ALL" }, last_id: cursor, limit: 1000
    });
    const data = answer.result;
    if (!Array.isArray(data?.items)) throw new Error("Missing catalog items");
    productIds.push(...data.items.map(item => item.product_id));
    if (!data.last_id || data.items.length < 1000) break;
    if (data.last_id === cursor) throw new Error("Repeated catalog cursor");
    cursor = data.last_id;
  }
  const lookup = new Map();
  for (let i = 0; i < productIds.length; i += 1000) {
    const data = await read("/v3/product/info/list", { product_id: productIds.slice(i, i + 1000) });
    if (!Array.isArray(data?.items)) throw new Error("Missing catalog details");
    for (const product of data.items) {
      const primary = product.sku || product.sources?.find(item => item.sku)?.sku || product.fbo_sku || product.fbs_sku;
      if (!primary) continue;
      for (const sku of [primary, ...(product.sources || []).map(item => item.sku)].filter(Boolean)) {
        const previous = lookup.get(String(sku));
        if (previous && previous !== String(primary)) throw new Error("Conflicting catalog alias");
        lookup.set(String(sku), String(primary));
      }
    }
  }
  return lookup;
}

function safeError(error) {
  return { status: error.status ?? null, type: error.name, issue: error.status ? "http" : "shape_or_network" };
}

async function main() {
  const aliases = await skuAliases();
  const totals = new OrdAgg();
  const seen = new Map();
  const results = [];
  const orderSchemes = [
    { type: "FBO", path: "/v3/posting/fbo/list", fbs: false },
    { type: "FBS", path: "/v4/posting/fbs/list", fbs: true }
  ];
  for (const scheme of orderSchemes) {
    let cursor = "", pages = 0, postings = 0, duplicates = 0;
    try {
      while (true) {
        const data = await read(scheme.path, {
          filter: { since, to }, limit: 100, cursor, sort_dir: "ASC",
          with: { analytics_data: false, financial_data: true }
        });
        const envelope = data.result ?? data;
        const rows = Array.isArray(envelope) ? envelope : envelope.postings ?? data.postings;
        if (!Array.isArray(rows)) throw new Error("Missing orders array");
        pages++;
        for (const order of rows) {
          const { day, hour } = mskParts(order.in_process_at || order.created_at);
          if (!day || !order.posting_number || !Array.isArray(order.products)) throw new Error("Incomplete order row");
          if (day < start || day > end) continue;
          postings++;
          const canceled = order.status === "cancelled";
          const bySku = new Map((order.financial_data?.products || []).map(item => [String(item.sku ?? item.product_id), item]));
          for (const product of order.products) {
            const sku = aliases.get(String(product.sku)) ?? String(product.sku);
            const quantity = num(product.quantity);
            if (!/^\d+$/.test(sku) || !(quantity > 0) || !order.status) throw new Error("Invalid order quantity, SKU or status");
            const price = postingUnitPrice(product, order, bySku);
            const rowID = JSON.stringify([order.posting_number, sku]);
            const value = JSON.stringify([day, canceled, price, quantity]);
            if (seen.has(rowID)) {
              if (value !== seen.get(rowID)) throw new Error("Conflicting duplicate order");
              duplicates++;
              continue;
            }
            seen.set(rowID, value);
            totals.add(day, store + ":" + sku, hour, scheme.fbs, canceled, price, quantity);
          }
        }
        const next = (!Array.isArray(envelope) && envelope.cursor) || data.cursor || "";
        const hasNext = (!Array.isArray(envelope) && envelope.has_next) ?? data.has_next;
        if (hasNext === false || rows.length === 0 || (!next && rows.length < 100)) break;
        if (!next || next === cursor || pages >= 300) throw new Error("Incomplete orders pagination");
        cursor = next;
      }
      results.push({ scheme: scheme.type, pages, postings, duplicates, complete: true });
    } catch (error) {
      results.push({ scheme: scheme.type, pages, postings, duplicates, error: safeError(error), complete: false });
    }
  }
  console.log(JSON.stringify({ store, period: [start, end], results, skus: [...new Set(aliases.values())].sort(),
    orders: totals.result().orders }));
}
try {
  await main();
} catch (error) {
  console.log(JSON.stringify({ store, period: [start, end], error: safeError(error) }));
}
