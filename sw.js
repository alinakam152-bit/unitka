/* Юнитка — service worker: приложение открывается без интернета.
   ВАЖНО: при КАЖДОЙ выкладке повышай VERSION (v1 → v2 → v3 ...),
   иначе телефон будет показывать старую версию. */
const VERSION = "v103";
const CACHE = "unitka-" + VERSION;

// Файлы приложения — ровно так, как они подключены в index.html
const APP_FILES = [
  "./",
  "index.html",
  "style.css?v=49",
  "demo-data.js?v=17",
  "orders-xlsx.js?v=1",
  "order-check.js?v=10",
  "periods.js?v=2",
  "history.js?v=4",
  "vault.js?v=1",
  "cost-sync.js?v=1",
  "estimate.js?v=16",
  "warehouse.js?v=2",
  "app.js?v=89",
  "finance-data.js?v=1",
  "rnp-data.js?v=19",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

const DATA_FILES = ["data.enc", "costs.enc", "data.json", "history.enc", "past-orders-v2.enc"];
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const current=await caches.open(CACHE);
    const old=(await caches.keys()).filter(k=>k.startsWith("unitka-")&&k!==CACHE);
    for(const name of DATA_FILES){
      if(await current.match(name)) continue;
      for(const key of [...old].reverse()){
        const saved=await caches.match(name,{cacheName:key});
        if(saved){await current.put(name,saved);break;}
      }
    }
    await Promise.all(old.map(k=>caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;

  // 1) Страница: сначала интернет (свежая версия), без сети — из памяти
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then((res) => { putCopy("index.html", res); return res; })
        .catch(() => caches.match("index.html").then((r) => r || caches.match("./")))
    );
    return;
  }

  // 2) Данные data.enc и открытые data.json: сначала интернет, без сети — последние сохранённые
  const dataFile = DATA_FILES.find((n) => url.pathname.endsWith("/" + n));
  if (same && dataFile) {
    e.respondWith(
      fetch(req).then((res) => { if (res.ok) putCopy(dataFile, res); return res; })
        .catch(() => url.searchParams.has("refresh") ? Response.error() :
          caches.match(dataFile).then((r) => r || Response.error()))
    );
    return;
  }

  // 3) Файлы приложения и шрифты: сначала из памяти (быстро), если нет — из интернета и запомнить
  const font = url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
  if (same || font) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok || res.type === "opaque") putCopy(req, res);
        return res;
      }))
    );
  }
});

function putCopy(key, res) {
  const copy = res.clone();
  caches.open(CACHE).then((c) => c.put(key, copy));
}
