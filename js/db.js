// Storage: IndexedDB for records, OPFS for book bytes and covers.
// If OPFS is unavailable, bytes fall back to an IndexedDB blob store and
// the storage health panel says which backend is in use.

const DB_NAME = 'local-first-ebook-reader';
const DB_VERSION = 5;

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
        // v3 adds annotations and a per-book search index. Existing books,
        // overlays, progress, settings, and blobs are untouched; missing
        // annotation/search rows simply mean none have been created yet.
        if (event.oldVersion < 3) {
          const annotations = db.createObjectStore('annotations', { keyPath: 'id' });
          annotations.createIndex('book', 'book', { unique: false });
          db.createObjectStore('searchIndex', { keyPath: 'book' });
        }
        // v4 adds the share-target inbox (files stashed by the service
        // worker until the app imports them) and stored file/directory
        // handles for read-in-place books and folder rescans. Existing
        // records are untouched.
        if (event.oldVersion < 4) {
          db.createObjectStore('inbox', { keyPath: 'id', autoIncrement: true });
          db.createObjectStore('handles', { keyPath: 'key' });
        }
        // v5 adds sync tombstones (deletions that must propagate instead
        // of resurrecting) and sync metadata (device label, library id,
        // last sync report, global settings stamps). Existing records
        // are untouched; missing rows mean sync was never configured.
        if (event.oldVersion < 5) {
          db.createObjectStore('tombstones', { keyPath: 'key' });
          db.createObjectStore('syncMeta', { keyPath: 'key' });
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

async function txMany(stores, mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    const result = run(Object.fromEntries(
      stores.map((name) => [name, transaction.objectStore(name)]),
    ));
    transaction.oncomplete = () => resolve(result);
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
  allSettings: () => tx('settings', 'readonly', (s) => s.getAll()),
  putAnnotation: (annotation) => tx('annotations', 'readwrite', (s) => s.put(annotation)),
  deleteAnnotation: (id) => tx('annotations', 'readwrite', (s) => s.delete(id)),
  allAnnotations: () => tx('annotations', 'readonly', (s) => s.getAll()),
  annotationsForBook: async (book) => {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction('annotations', 'readonly')
        .objectStore('annotations').index('book').getAll(book);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  },
  deleteAnnotationsForBook: async (book) => {
    const items = await records.annotationsForBook(book);
    await txMany(['annotations'], 'readwrite', ({ annotations }) => {
      for (const item of items) annotations.delete(item.id);
    });
  },
  getSearchIndex: (book) => tx('searchIndex', 'readonly', (s) => s.get(book)),
  putSearchIndex: (record) => tx('searchIndex', 'readwrite', (s) => s.put(record)),
  deleteSearchIndex: (book) => tx('searchIndex', 'readwrite', (s) => s.delete(book)),
  allInbox: () => tx('inbox', 'readonly', (s) => s.getAll()),
  deleteInbox: (id) => tx('inbox', 'readwrite', (s) => s.delete(id)),
  putHandle: (key, handle, meta = {}) =>
    tx('handles', 'readwrite', (s) => s.put({ key, handle, ...meta })),
  getHandle: (key) => tx('handles', 'readonly', (s) => s.get(key)),
  deleteHandle: (key) => tx('handles', 'readwrite', (s) => s.delete(key)),
  allHandles: () => tx('handles', 'readonly', (s) => s.getAll()),
  putTombstone: (tombstone) =>
    tx('tombstones', 'readwrite', (s) => s.put(tombstone)),
  deleteTombstone: (key) => tx('tombstones', 'readwrite', (s) => s.delete(key)),
  allTombstones: () => tx('tombstones', 'readonly', (s) => s.getAll()),
  getSyncMeta: (key) => tx('syncMeta', 'readonly', (s) => s.get(key)),
  putSyncMeta: (key, value) =>
    tx('syncMeta', 'readwrite', (s) => s.put({ key, ...value })),
  allSyncMeta: () => tx('syncMeta', 'readonly', (s) => s.getAll()),
  // Replace the whole canonical sync state in one transaction. Callers
  // pass merged state from js/sync.js; book bytes are handled separately
  // because a merge can delete a book whose bytes live in OPFS.
  replaceSyncState: async (state) => {
    await txMany(
      ['books', 'overlays', 'progress', 'annotations', 'settings', 'tombstones'],
      'readwrite',
      (stores) => {
        stores.books.clear();
        for (const item of state.books) stores.books.put(item);
        stores.overlays.clear();
        for (const item of state.overlays) stores.overlays.put(item);
        stores.progress.clear();
        for (const item of state.progress) stores.progress.put(item);
        stores.annotations.clear();
        for (const item of state.annotations) stores.annotations.put(item);
        stores.settings.clear();
        for (const item of state.settings) stores.settings.put(item);
        stores.tombstones.clear();
        for (const item of state.tombstones) stores.tombstones.put(item);
      },
    );
  },
  replaceState: async (state) => {
    await txMany(
      ['annotations', 'progress', 'overlays', 'settings'],
      'readwrite',
      (stores) => {
        stores.annotations.clear();
        for (const item of state.annotations) stores.annotations.put(item);
        stores.progress.clear();
        for (const item of state.progress) stores.progress.put(item);
        stores.overlays.clear();
        for (const item of state.overlays) stores.overlays.put(item);
        stores.settings.clear();
        for (const item of state.settings) stores.settings.put(item);
      },
    );
  },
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
    // Read-in-place books keep no copy: bytes come from the stored file
    // handle. Permission may need a user gesture; callers surface that.
    if (key.startsWith('books/')) {
      const row = await records.getHandle(key.slice('books/'.length)).catch(() => null);
      if (row && row.handle && row.kind === 'file') {
        const permission = await row.handle.queryPermission?.({ mode: 'read' }).catch(() => 'denied');
        if (permission === 'granted') {
          const file = await row.handle.getFile();
          return new Uint8Array(await file.arrayBuffer());
        }
        return null;
      }
    }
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
    // Removing a read-in-place book drops the handle record only; the
    // original file on disk is never touched.
    if (key.startsWith('books/')) {
      await records.deleteHandle(key.slice('books/'.length)).catch(() => {});
    }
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
