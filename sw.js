// App shell cache only. Book bytes live in OPFS, records in IndexedDB,
// never in Cache Storage. Bump VERSION with every release; asset URLs in
// the shell carry the same version as a cache-busting query.

const VERSION = '0.5.0';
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
  `js/formats.js?v=${VERSION}`,
  `js/pdf.js?v=${VERSION}`,
  `js/platform.js?v=${VERSION}`,
  `js/sync.js?v=${VERSION}`,
  `manifest.webmanifest?v=${VERSION}`,
  `icons/icon-192.png?v=${VERSION}`,
  `icons/icon-512.png?v=${VERSION}`,
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS);
    // PDF.js is vendored under an explicitly versioned directory. Its
    // asset manifest lists every shipped file so the whole reader,
    // including CMaps, fonts, and wasm decoders, works offline.
    const manifestUrl = `vendor/pdfjs-6.5.438/assets.json?v=${VERSION}`;
    const response = await fetch(manifestUrl);
    if (!response.ok) throw new Error('PDF.js asset manifest missing');
    const manifest = await response.clone().json();
    await cache.put(manifestUrl, response);
    await cache.addAll(manifest.assets);
  })());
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
  if (event.data && event.data.type === 'GET_VERSION' && event.ports[0]) {
    event.ports[0].postMessage({ version: VERSION });
  }
});

// Web Share Target: the installed app receives shared EPUB/PDF/CBZ files
// as a multipart POST. Files are stashed in the IndexedDB inbox (never
// Cache Storage, same rule as book bytes) and the app imports them
// through the normal hash-identity pipeline on load.
function stashSharedFiles(files) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('local-first-ebook-reader', 5);
    open.onupgradeneeded = (event) => {
      const db = open.result;
      if (event.oldVersion < 1) {
        db.createObjectStore('books', { keyPath: 'sha256' });
        db.createObjectStore('overlays', { keyPath: 'sha256' });
        db.createObjectStore('progress', { keyPath: 'book' });
        db.createObjectStore('blobs', { keyPath: 'key' });
      }
      if (event.oldVersion < 2) db.createObjectStore('settings', { keyPath: 'sha256' });
      if (event.oldVersion < 3) {
        const annotations = db.createObjectStore('annotations', { keyPath: 'id' });
        annotations.createIndex('book', 'book', { unique: false });
        db.createObjectStore('searchIndex', { keyPath: 'book' });
      }
      if (event.oldVersion < 4) {
        db.createObjectStore('inbox', { keyPath: 'id', autoIncrement: true });
        db.createObjectStore('handles', { keyPath: 'key' });
      }
      if (event.oldVersion < 5) {
        db.createObjectStore('tombstones', { keyPath: 'key' });
        db.createObjectStore('syncMeta', { keyPath: 'key' });
      }
    };
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('inbox', 'readwrite');
      const store = tx.objectStore('inbox');
      for (const file of files) {
        store.add({ name: file.name, type: file.type, bytes: file.bytes, sharedAt: Date.now() });
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  });
}

async function handleShareTarget(request) {
  const form = await request.formData();
  const shared = form.getAll('books')
    .filter((file) => file && typeof file.arrayBuffer === 'function' && file.size > 0);
  const files = [];
  for (const file of shared) {
    files.push({ name: file.name, type: file.type, bytes: await file.arrayBuffer() });
  }
  if (files.length) await stashSharedFiles(files);
  const target = new URL('./?shared=1', self.registration.scope);
  return Response.redirect(target.href, 303);
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.origin === self.location.origin &&
      url.pathname.endsWith('/share-target')) {
    event.respondWith(handleShareTarget(event.request).catch(() =>
      Response.redirect(new URL('./?shared=error', self.registration.scope).href, 303)));
    return;
  }
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: false }).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok && (ASSETS.some((asset) => url.pathname.endsWith(asset.split('?')[0])) || url.pathname.includes('/vendor/pdfjs-6.5.438/'))) {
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
