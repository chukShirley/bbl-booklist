const CACHE = "book-scout-v19-ios-scan";
const CORE = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js?v=ios-scan1",
  "./vendor/zxing-0.21.3.min.js",
  "./catalog.json?v=recent12",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("book-scout-") && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  if (new URL(event.request.url).pathname.endsWith("/vendor/zxing-0.21.3.min.js")) {
    event.respondWith(caches.open(CACHE).then(async cache => await cache.match(event.request) || fetch(event.request)));
    return;
  }
  event.respondWith(
    fetch(event.request).then(response => {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(event.request, copy));
      return response;
    }).catch(() => caches.match(event.request).then(cached =>
      cached || (event.request.mode === "navigate" ? caches.match("./index.html") : Response.error()),
    )),
  );
});
