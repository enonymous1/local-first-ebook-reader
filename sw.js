// App shell cache only. Book bytes live in OPFS, records in IndexedDB,
// never in Cache Storage. Bump VERSION with every release; asset URLs in
// the shell carry the same version as a cache-busting query.

const VERSION = '0.1.0';
const CACHE = `lfer-shell-${VERSION}`;
const ASSETS = [
  './',
  'index.html',
  `css/app.css?v=${VERSION}`,
  `js/app.js?v=${VERSION}`,
  `js/model.js?v=${VERSION}`,
  `js/epub.js?v=${VERSION}`,
  `js/db.js?v=${VERSION}`,
  `js/theme.js?v=${VERSION}`,
  `manifest.webmanifest?v=${VERSION}`,
  `icons/icon-192.png?v=${VERSION}`,
  `icons/icon-512.png?v=${VERSION}`,
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('lfer-shell-') && key !== CACHE)
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: false }).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok && ASSETS.some((asset) => url.pathname.endsWith(asset.split('?')[0]))) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      }).catch(() => {
        if (event.request.mode === 'navigate') return caches.match('index.html');
        throw new Error('offline and not cached');
      });
    }),
  );
});
