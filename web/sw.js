// Service worker: guarda la app para que funcione sin conexión.
// Con conexión sirve siempre la versión nueva; sin conexión, la última copia guardada.
const CACHE = 'drumpedal-v2';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'presets.js', 'icon.svg', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then((cache) =>
      fetch(e.request, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok) cache.put(e.request, res.clone());
          return res;
        })
        .catch(() => cache.match(e.request, { ignoreSearch: true }).then((hit) => hit || Response.error()))
    )
  );
});
