const CACHE = "book-scout-v20-ios-scan";
const CORE = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js?v=ios-scan2",
  "./vendor/zxing-0.21.3.min.js",
  "./catalog.json?v=recent12",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", event => {
  const requests = CORE.map(path => new Request(new URL(path, self.registration.scope), { cache: "reload" }));
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("book-scout-") && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (!url.href.startsWith(self.registration.scope)) return;
  event.respondWith(serve(event.request));
});

async function serve(request) {
  const cache = await caches.open(CACHE);
  if (request.mode === "navigate") {
    try {
      const response = await fetch(request, { cache: "reload" });
      if (response.ok) return response;
    } catch (_) { /* Use the app shell when the site is unreachable. */ }
    return await cache.match("./index.html") || Response.error();
  }
  return await cache.match(request) || fetch(request);
}
