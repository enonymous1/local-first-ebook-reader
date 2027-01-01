// Storage: IndexedDB for records, OPFS for book bytes and covers.
// If OPFS is unavailable, bytes fall back to an IndexedDB blob store and
// the storage health panel says which backend is in use.

const DB_NAME = 'local-first-ebook-reader';
const DB_VERSION = 2;

let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (event) => {
        const db = request.result;
        // v1 stores, created only on a fresh database.
        if (event.oldVersion < 1) {
          db.createObjectStore('books', { keyPath: 'sha256' });
          db.createObjectStore('overlays', { keyPath: 'sha256' });
          db.createObjectStore('progress', { keyPath: 'book' });
          db.createObjectStore('blobs', { keyPath: 'key' });
        }
        // v2 adds per-book reader settings. Existing records are untouched
        // and books without a settings row use the global default.
        if (event.oldVersion < 2) {
          db.createObjectStore('settings', { keyPath: 'sha256' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = run(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const records = {
  getBook: (sha256) => tx('books', 'readonly', (s) => s.get(sha256)),
  putBook: (record) => tx('books', 'readwrite', (s) => s.put(record)),
  deleteBook: (sha256) => tx('books', 'readwrite', (s) => s.delete(sha256)),
  allBooks: () => tx('books', 'readonly', (s) => s.getAll()),
  getOverlay: (sha256) => tx('overlays', 'readonly', (s) => s.get(sha256)),
  putOverlay: (sha256, overlay) =>
    tx('overlays', 'readwrite', (s) => s.put({ sha256, ...overlay })),
  deleteOverlay: (sha256) => tx('overlays', 'readwrite', (s) => s.delete(sha256)),
  allOverlays: () => tx('overlays', 'readonly', (s) => s.getAll()),
  getProgress: (book) => tx('progress', 'readonly', (s) => s.get(book)),
  putProgress: (record) => tx('progress', 'readwrite', (s) => s.put(record)),
  deleteProgress: (book) => tx('progress', 'readwrite', (s) => s.delete(book)),
  allProgress: () => tx('progress', 'readonly', (s) => s.getAll()),
  getSettings: (sha256) => tx('settings', 'readonly', (s) => s.get(sha256)),
  putSettings: (sha256, settings) =>
    tx('settings', 'readwrite', (s) => s.put({ sha256, ...settings })),
  deleteSettings: (sha256) => tx('settings', 'readwrite', (s) => s.delete(sha256)),
};

export function opfsAvailable() {
  return Boolean(navigator.storage && navigator.storage.getDirectory);
}

async function opfsDir(name) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(name, { create: true });
}

export const byteStore = {
  backend: () => (opfsAvailable() ? 'OPFS' : 'IndexedDB (OPFS unavailable)'),

  async put(key, bytes, mediaType) {
    if (opfsAvailable()) {
      const [dir, file] = key.split('/');
      const handle = await (await opfsDir(dir)).getFileHandle(file, { create: true });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
    } else {
      await tx('blobs', 'readwrite', (s) =>
        s.put({ key, bytes: new Uint8Array(bytes), mediaType }));
    }
  },

  async get(key) {
    if (opfsAvailable()) {
      const [dir, file] = key.split('/');
      try {
        const handle = await (await opfsDir(dir)).getFileHandle(file);
        const blob = await handle.getFile();
        return new Uint8Array(await blob.arrayBuffer());
      } catch {
        return null;
      }
    }
    const row = await tx('blobs', 'readonly', (s) => s.get(key));
    return row ? new Uint8Array(row.bytes) : null;
  },

  async remove(key) {
    if (opfsAvailable()) {
      const [dir, file] = key.split('/');
      try {
        await (await opfsDir(dir)).removeEntry(file);
      } catch {
        // Already gone; removal is idempotent.
      }
    } else {
      await tx('blobs', 'readwrite', (s) => s.delete(key));
    }
  },
};

export async function storageHealth() {
  const estimate = navigator.storage && navigator.storage.estimate
    ? await navigator.storage.estimate()
    : {};
  const persisted = navigator.storage && navigator.storage.persisted
    ? await navigator.storage.persisted()
    : false;
  return {
    usage: estimate.usage ?? null,
    quota: estimate.quota ?? null,
    persisted,
    backend: byteStore.backend(),
  };
}

export async function requestPersistence() {
  if (!navigator.storage || !navigator.storage.persist) return false;
  return navigator.storage.persist();
}
