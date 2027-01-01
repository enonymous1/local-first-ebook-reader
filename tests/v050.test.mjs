import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SYNC_SCHEMA,
  PROGRESS_WINDOW_MS,
  stateToBundle,
  bundleToState,
  mergeSyncState,
  pruneTombstones,
  annotationTombstone,
} from '../js/sync.js';

const HASH = 'a'.repeat(64);
const HASH2 = 'b'.repeat(64);
const T0 = '2027-01-01T00:00:00.000Z';
const NOW = Date.parse('2027-01-10T00:00:00.000Z');
const at = (ms) => new Date(Date.parse(T0) + ms).toISOString();
const HOUR = 3600000;
const DAY = 24 * HOUR;

function book(overrides = {}) {
  return {
    sha256: HASH, format: 'epub', title: 'Marker Tales', author: 'Test Corpus',
    filename: 'marker.epub', size: 24518, spineCount: 6, pageCount: null,
    sourceFolder: 'Books', storage: 'browser', addedAt: T0, updatedAt: T0,
    deviceLabel: 'Desktop', ...overrides,
  };
}

function annotation(overrides = {}) {
  return {
    id: 'ann-1', book: HASH, kind: 'highlight', quote: 'ZEBRA LANTERN 417',
    prefix: '', suffix: '',
    anchor: {
      format: 'epub', href: 'c3.xhtml', spineIndex: 2, fraction: 0.5,
      progression: 0.4, chapter: 'Chapter 3', pdf: null, page: 3, rects: [],
    },
    note: 'first note', color: 'yellow', created: T0, updated: T0,
    deviceLabel: 'Desktop', ...overrides,
  };
}

function progress(overrides = {}) {
  return {
    book: HASH, format: 'epub', href: 'c3.xhtml', spineIndex: 2, page: 3,
    pageCount: 6, fraction: 0.5, progression: 0.4,
    deviceLabel: 'Desktop', updatedAt: T0, ...overrides,
  };
}

function state(overrides = {}) {
  return {
    libraryId: 'lib-1', deviceLabel: 'Desktop',
    books: [book()], overlays: [], progress: [], annotations: [],
    settings: [], tombstones: [], globalSettings: null, theme: null,
    ...overrides,
  };
}

test('bundle shape carries books, overlay, settings, tombstones, metadata', () => {
  const bundle = stateToBundle(state({
    overlays: [{
      sha256: HASH, title: 'Hand Title', updatedAt: at(HOUR), deviceLabel: 'Desktop',
      fieldMeta: { title: { updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false } },
    }],
    settings: [{
      sha256: HASH, values: { fontScale: 1.2 }, fontScale: 1.2,
      fieldMeta: {}, updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false,
    }],
    progress: [progress()],
    annotations: [annotation()],
    tombstones: [annotationTombstone(annotation({ id: 'gone' }), at(HOUR), 'Desktop')],
    globalSettings: {
      values: { fontFamily: 'serif' }, fontFamily: 'serif', fieldMeta: {},
      updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false,
    },
    theme: { mode: 'dark', updatedAt: at(HOUR), deviceLabel: 'Desktop' },
  }), { exportedAt: at(2 * HOUR), deviceLabel: 'Desktop' });
  assert.equal(bundle.schema, SYNC_SCHEMA);
  assert.equal(bundle.schemaVersion, 1);
  assert.equal(bundle.libraryId, 'lib-1');
  assert.equal(bundle.deviceLabel, 'Desktop');
  assert.equal(bundle.books[0].title, 'Marker Tales');
  assert.equal(bundle.books[0].size, 24518);
  assert.equal(bundle.books[0].sourceFolder, 'Books');
  assert.equal(bundle.books[0].overlay.title, 'Hand Title');
  assert.equal(bundle.books[0].settings.values.fontScale, 1.2);
  assert.equal(bundle.tombstones.length, 1);
  assert.equal(bundle.settings.global.values.fontFamily, 'serif');
  assert.equal(bundle.settings.theme.mode, 'dark');
  // No book bytes, no storage truth in the bundle.
  assert.equal(bundle.books[0].storage, undefined);
  const roundTrip = bundleToState(bundle, { nowMs: NOW });
  assert.equal(roundTrip.kind, 'sync-bundle');
  assert.equal(roundTrip.state.books[0].storage, 'state-only');
  assert.equal(roundTrip.state.overlays[0].title, 'Hand Title');
});

test('merge adds on-another-device book with progress and annotations', () => {
  const incoming = bundleToState(stateToBundle(state({
    progress: [progress({ progression: 0.4 })],
    annotations: [annotation()],
  }), { exportedAt: at(HOUR), deviceLabel: 'Desktop' }), { nowMs: NOW }).state;
  const empty = state({ books: [], deviceLabel: 'Phone', libraryId: 'phone-own-id' });
  const { state: merged, report } = mergeSyncState(empty, incoming, { nowMs: NOW });
  assert.equal(merged.books.length, 1);
  assert.equal(merged.books[0].storage, 'state-only');
  assert.equal(merged.progress[0].progression, 0.4);
  assert.equal(merged.annotations.length, 1);
  assert.equal(merged.libraryId, 'lib-1');
  assert.ok(report.added >= 3);
  assert.ok(report.changes.some((line) => line.includes('on another device')));
});

test('merge is idempotent: same bundle twice changes nothing second time', () => {
  const incoming = bundleToState(stateToBundle(state({
    overlays: [{ sha256: HASH, title: 'Hand Title', updatedAt: at(HOUR), deviceLabel: 'Desktop', fieldMeta: {} }],
    progress: [progress()],
    annotations: [annotation()],
    theme: { mode: 'dark', updatedAt: at(HOUR), deviceLabel: 'Desktop' },
  }), { exportedAt: at(2 * HOUR), deviceLabel: 'Desktop' }), { nowMs: NOW }).state;
  const first = mergeSyncState(state({ books: [], deviceLabel: 'Phone' }), incoming, { nowMs: NOW });
  const second = mergeSyncState(first.state, incoming, { nowMs: NOW });
  assert.equal(second.report.noChanges, true);
  assert.equal(second.report.added, 0);
  assert.equal(second.report.updated, 0);
  assert.equal(second.report.deleted, 0);
  assert.deepEqual(second.state, first.state);
});

test('progress: furthest wins inside window, boundary inclusive, newer wins outside', () => {
  const existing = state({ progress: [progress({ progression: 0.6, updatedAt: T0 })] });
  // Incoming is behind but newer by exactly the window: furthest (existing) wins.
  const atBoundary = mergeSyncState(existing, state({
    progress: [progress({
      progression: 0.4, updatedAt: at(PROGRESS_WINDOW_MS), deviceLabel: 'Phone',
    })],
  }), { nowMs: NOW });
  assert.equal(atBoundary.state.progress[0].progression, 0.6);
  assert.ok(atBoundary.report.conflicts.some((line) => line.includes('15 minute window')));
  // One millisecond past the window: newer wins even though behind.
  const pastBoundary = mergeSyncState(existing, state({
    progress: [progress({
      progression: 0.4, updatedAt: at(PROGRESS_WINDOW_MS + 1), deviceLabel: 'Phone',
    })],
  }), { nowMs: NOW });
  assert.equal(pastBoundary.state.progress[0].progression, 0.4);
  // Incoming further but slightly older, inside window: incoming wins.
  const furtherOlder = mergeSyncState(
    state({ progress: [progress({ progression: 0.4, updatedAt: at(10 * 60000) })] }),
    state({ progress: [progress({ progression: 0.7, updatedAt: T0, deviceLabel: 'Phone' })] }),
    { nowMs: NOW },
  );
  assert.equal(furtherOlder.state.progress[0].progression, 0.7);
});

test('annotations: newer edit wins and older is named; equal time conflicts', () => {
  const existing = state({ annotations: [annotation({ note: 'old note' })] });
  const newer = mergeSyncState(existing, state({
    annotations: [annotation({ note: 'new note', updated: at(HOUR), deviceLabel: 'Phone' })],
  }), { nowMs: NOW });
  assert.equal(newer.state.annotations[0].note, 'new note');
  assert.ok(newer.report.changes.some((line) => line.includes('older copy')));
  const equal = mergeSyncState(existing, state({
    annotations: [annotation({ note: 'rival note', deviceLabel: 'Phone' })],
  }), { nowMs: NOW });
  assert.equal(equal.state.annotations[0].note, 'old note');
  assert.ok(equal.report.conflicts.some((line) => line.includes('same time')));
});

test('tombstone beats older edit, newer edit beats tombstone, both named', () => {
  const tombstone = annotationTombstone(annotation(), at(2 * HOUR), 'Phone');
  const deleted = mergeSyncState(
    state({ annotations: [annotation({ updated: at(HOUR) })] }),
    state({ annotations: [], tombstones: [tombstone] }),
    { nowMs: NOW },
  );
  assert.equal(deleted.state.annotations.length, 0);
  assert.equal(deleted.report.deleted, 1);
  assert.ok(deleted.report.changes.some((line) => line.includes('deleted on Phone')));

  const survived = mergeSyncState(
    state({ annotations: [annotation({ note: 'edited later', updated: at(3 * HOUR) })] }),
    state({ annotations: [], tombstones: [tombstone] }),
    { nowMs: NOW },
  );
  assert.equal(survived.state.annotations.length, 1);
  assert.equal(survived.state.tombstones.length, 0);
  assert.ok(survived.report.conflicts.some((line) => line.includes('edited after')));
});

test('book tombstone removes state; newer reading state keeps the book', () => {
  const tombstone = {
    key: `book:${HASH}`, kind: 'book', id: HASH, book: HASH,
    title: 'Marker Tales', quote: '', deletedAt: at(2 * HOUR), deviceLabel: 'Phone',
  };
  const removed = mergeSyncState(
    state({ progress: [progress()], annotations: [annotation()] }),
    state({ books: [], tombstones: [tombstone] }),
    { nowMs: NOW },
  );
  assert.equal(removed.state.books.length, 0);
  assert.equal(removed.state.progress.length, 0);
  assert.equal(removed.state.annotations.length, 0);
  assert.deepEqual(removed.deletedBooks, [HASH]);

  const kept = mergeSyncState(
    state({ progress: [progress({ updatedAt: at(3 * HOUR) })] }),
    state({ books: [], tombstones: [tombstone] }),
    { nowMs: NOW },
  );
  assert.equal(kept.state.books.length, 1);
  assert.ok(kept.report.conflicts.some((line) => line.includes('newer than the removal')));
});

test('overlay merges per field; hand-typed beats bundle snapshot', () => {
  const existing = state({
    overlays: [{
      sha256: HASH, title: 'My Title', author: 'My Author',
      updatedAt: at(HOUR), deviceLabel: 'Desktop',
      fieldMeta: {
        title: { updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false },
        author: { updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false },
      },
    }],
  });
  const incoming = state({
    books: [book({ title: 'Snapshot Title', updatedAt: at(5 * HOUR), deviceLabel: 'Phone' })],
    overlays: [{
      sha256: HASH, author: 'Phone Author', series: 'Saga',
      updatedAt: at(2 * HOUR), deviceLabel: 'Phone',
      fieldMeta: {
        author: { updatedAt: at(2 * HOUR), deviceLabel: 'Phone', deleted: false },
        series: { updatedAt: at(2 * HOUR), deviceLabel: 'Phone', deleted: false },
        title: { updatedAt: at(2 * HOUR), deviceLabel: 'Phone', deleted: true },
      },
    }],
  });
  const { state: merged, report } = mergeSyncState(existing, incoming, { nowMs: NOW });
  const overlay = merged.overlays[0];
  assert.equal(overlay.title, undefined); // newer deliberate clear wins
  assert.equal(overlay.author, 'Phone Author');
  assert.equal(overlay.series, 'Saga');
  assert.ok(report.changes.some((line) => line.includes('title: cleared')));
  // Snapshot title updated the book record but never touched the overlay.
  assert.equal(merged.books[0].title, 'Snapshot Title');
  assert.equal(merged.books[0].storage, 'browser'); // local bytes truth preserved
});

test('settings merge per key, global and per-book, reset propagates', () => {
  const existing = state({
    settings: [{
      sha256: HASH, values: { fontScale: 1.1, fontFamily: 'serif' },
      fontScale: 1.1, fontFamily: 'serif',
      fieldMeta: {
        fontScale: { updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false },
        fontFamily: { updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false },
      },
      updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false,
    }],
    globalSettings: {
      values: { margins: 'wide' }, margins: 'wide',
      fieldMeta: { margins: { updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false } },
      updatedAt: at(HOUR), deviceLabel: 'Desktop', deleted: false,
    },
  });
  const incoming = state({
    settings: [{
      sha256: HASH, values: { fontScale: 1.4 },
      fontScale: 1.4,
      fieldMeta: {
        fontScale: { updatedAt: at(2 * HOUR), deviceLabel: 'Phone', deleted: false },
      },
      updatedAt: at(2 * HOUR), deviceLabel: 'Phone', deleted: false,
    }],
    globalSettings: {
      values: { margins: 'narrow', lineHeight: 1.9 }, margins: 'narrow', lineHeight: 1.9,
      fieldMeta: {
        margins: { updatedAt: T0, deviceLabel: 'Phone', deleted: false },
        lineHeight: { updatedAt: at(2 * HOUR), deviceLabel: 'Phone', deleted: false },
      },
      updatedAt: at(2 * HOUR), deviceLabel: 'Phone', deleted: false,
    },
  });
  const { state: merged } = mergeSyncState(existing, incoming, { nowMs: NOW });
  assert.equal(merged.settings[0].values.fontScale, 1.4);
  assert.equal(merged.settings[0].values.fontFamily, 'serif');
  assert.equal(merged.globalSettings.values.margins, 'wide'); // older loses
  assert.equal(merged.globalSettings.values.lineHeight, 1.9);

  const reset = mergeSyncState(existing, state({
    settings: [{
      sha256: HASH, values: {}, fieldMeta: {},
      updatedAt: at(3 * HOUR), deviceLabel: 'Phone', deleted: true,
    }],
  }), { nowMs: NOW });
  assert.equal(reset.state.settings[0].deleted, true);
  assert.deepEqual(reset.state.settings[0].values, {});
});

test('future timestamps are clamped to now and named, merge stays idempotent', () => {
  const future = new Date(NOW + 7 * DAY).toISOString();
  const incoming = state({
    annotations: [annotation({ updated: future, deviceLabel: 'Phone' })],
    progress: [progress({ updatedAt: future, progression: 0.9, deviceLabel: 'Phone' })],
  });
  const first = mergeSyncState(state(), incoming, { nowMs: NOW });
  assert.equal(first.state.annotations[0].updated, new Date(NOW).toISOString());
  assert.equal(first.state.progress[0].updatedAt, new Date(NOW).toISOString());
  assert.ok(first.report.conflicts.some((line) => line.includes('clamped to now')));
  const second = mergeSyncState(first.state, incoming, { nowMs: NOW });
  assert.equal(second.report.noChanges, true);
});

test('tombstones prune after 90 days', () => {
  const old = annotationTombstone(annotation(), new Date(NOW - 91 * DAY).toISOString(), 'Desktop');
  const fresh = annotationTombstone(
    annotation({ id: 'ann-2' }), new Date(NOW - DAY).toISOString(), 'Desktop');
  const pruned = pruneTombstones([old, fresh], NOW);
  assert.equal(pruned.length, 1);
  assert.equal(pruned[0].id, 'ann-2');
});

test('legacy v0.4 state export imports through the merge engine', () => {
  const legacy = {
    schema: 'local-first-ebook-reader-state',
    schemaVersion: 1,
    appVersion: '0.4.0',
    exportedAt: at(HOUR),
    books: [{
      sha256: HASH2, format: 'pdf', filename: 'paper.pdf',
      title: 'Paper', author: 'Writer', size: 11665,
    }],
    overlays: [{ sha256: HASH2, title: 'Hand Paper', updatedAt: at(HOUR) }],
    progress: [{
      book: HASH2, format: 'pdf', href: '', spineIndex: 2, page: 3, pageCount: 8,
      fraction: 0, progression: 0.25, deviceLabel: 'desktop browser', updatedAt: at(HOUR),
    }],
    annotations: [annotation({ id: 'legacy-ann', book: HASH2 })],
    settings: [{ sha256: HASH2, fontScale: 1.3 }],
  };
  const converted = bundleToState(legacy, { nowMs: NOW });
  assert.equal(converted.kind, 'legacy-state');
  const { state: merged, report } = mergeSyncState(
    state({ books: [] }), converted.state, { nowMs: NOW });
  assert.equal(merged.books[0].storage, 'state-only');
  assert.equal(merged.books[0].format, 'pdf');
  assert.equal(merged.overlays[0].title, 'Hand Paper');
  assert.equal(merged.progress[0].progression, 0.25);
  assert.equal(merged.annotations.length, 1);
  assert.equal(merged.settings[0].values.fontScale, 1.3);
  assert.ok(report.added >= 4);
  assert.equal(bundleToState({ schema: 'something-else' }), null);
  assert.throws(
    () => bundleToState({ schema: SYNC_SCHEMA, schemaVersion: 99 }),
    /newer than this reader/,
  );
});

test('sync UI and wiring guards', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="sync-button"/);
  assert.match(html, /<dialog id="sync-dialog" aria-labelledby="sync-dialog-title">/);
  assert.match(html, /id="sync-device-label"/);
  assert.match(html, /id="sync-folder-button"/);
  assert.match(html, /id="sync-now-button"/);
  assert.match(html, /id="sync-export-button"/);
  assert.match(html, /id="sync-import-input"/);
  assert.match(html, /data-status-filter="remote"/);
  assert.match(html, /On another device/);
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /from '.\/sync\.js\?v=0\.5\.0'/);
  assert.match(app, /showDirectoryPicker\(\{ mode: 'readwrite' \}\)/);
  assert.match(app, /annotationTombstone/);
  assert.match(app, /bookTombstone/);
  const db = readFileSync(new URL('../js/db.js', import.meta.url), 'utf8');
  assert.match(db, /DB_VERSION = 5/);
  assert.match(db, /createObjectStore\('tombstones'/);
  assert.match(db, /createObjectStore\('syncMeta'/);
});
