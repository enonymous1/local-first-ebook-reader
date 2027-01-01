import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  createAnnotation,
  sanitizeAnnotation,
  annotationContext,
  searchSections,
  libraryView,
  continueReading,
  storageImportWarning,
  exportState,
  annotationsMarkdown,
  mergeImportedState,
  databaseMigrationPlan,
  progressRecord,
} from '../js/model.js';
import { cbzPageEntries, parseComicInfo, CbzBook } from '../js/formats.js';

const HASH = 'a'.repeat(64);
const HASH2 = 'b'.repeat(64);

test('annotation record shape is shared across EPUB and PDF', () => {
  const epub = createAnnotation({
    id: 'ann-1', book: HASH, quote: 'ZEBRA LANTERN 417',
    prefix: 'before ', suffix: ' after',
    anchor: {
      format: 'epub', href: 'chapter3.xhtml', spineIndex: 2,
      fraction: 0.4, progression: 0.42, chapter: 'Chapter 3',
    },
    note: 'Keep this', color: 'green', nowIso: '2027-01-01T00:00:00Z',
  });
  assert.equal(epub.book, HASH);
  assert.equal(epub.anchor.href, 'chapter3.xhtml');
  assert.equal(epub.color, 'green');

  const pdf = sanitizeAnnotation({
    id: 'ann-2', book: `sha256:${HASH2}`, kind: 'highlight',
    quote: 'COPPER COMPASS 823',
    anchor: {
      format: 'pdf', spineIndex: 2, page: 3, progression: 0.3,
      pdf: { page: 3, rects: [[0.1, 0.2, 0.3, 0.04], [2, -1, 0, 0.2]] },
    },
    created: '2027-01-01T00:00:00Z', updated: '2027-01-01T00:00:00Z',
  });
  assert.equal(pdf.book, HASH2);
  assert.deepEqual(pdf.anchor.pdf.rects, [[0.1, 0.2, 0.3, 0.04]]);
  assert.equal(sanitizeAnnotation({ book: 'nope' }), null);
  assert.deepEqual(
    annotationContext('alpha beta gamma delta', 'beta'),
    { prefix: 'alpha ', suffix: ' gamma delta' },
  );
});

test('search sections returns snippets and jump targets', () => {
  const results = searchSections([
    { label: 'Chapter 3', href: 'c3.xhtml', spineIndex: 2, page: null, text: 'The ZEBRA LANTERN 417 glowed twice. ZEBRA LANTERN 417 again.' },
    { label: 'Page 3', href: '', spineIndex: 2, page: 3, text: 'COPPER COMPASS 823 points north.' },
  ], 'zebra lantern 417');
  assert.equal(results.length, 2);
  assert.equal(results[0].spineIndex, 2);
  assert.match(results[0].snippet, /ZEBRA LANTERN 417/);
  assert.equal(searchSections([], 'x').length, 0);
  assert.equal(searchSections([{ text: 'hello' }], '').length, 0);
});

test('library sort, status filter, and continue reading', () => {
  const books = [
    { sha256: HASH, title: 'Beta', author: 'Zed', filename: 'beta.epub', addedAt: '2027-01-01' },
    { sha256: HASH2, title: 'Alpha', author: 'Amy', filename: 'alpha.pdf', addedAt: '2027-01-02' },
    { sha256: 'c'.repeat(64), title: 'Done', author: 'Amy', filename: 'done.cbz', addedAt: '2027-01-03' },
  ];
  const progress = new Map([
    [HASH, { book: HASH, progression: 0.4, updatedAt: '2027-01-04' }],
    ['c'.repeat(64), { book: 'c'.repeat(64), progression: 1, updatedAt: '2027-01-05' }],
  ]);
  assert.deepEqual(
    libraryView(books, new Map(), progress, { sort: 'title' }).map((r) => r.meta.title),
    ['Alpha', 'Beta', 'Done'],
  );
  assert.deepEqual(
    libraryView(books, new Map(), progress, { status: 'unread' }).map((r) => r.meta.title),
    ['Alpha'],
  );
  assert.deepEqual(
    continueReading(books, new Map(), progress).map((r) => r.meta.title),
    ['Beta'],
  );
});

test('storage import warning blocks before an import fails', () => {
  assert.equal(storageImportWarning(900, { usage: 100, quota: 1000 }).level, 'warning');
  assert.equal(storageImportWarning(901, { usage: 100, quota: 1000 }).level, 'blocked');
  assert.equal(storageImportWarning(10, { usage: 100, quota: 1000 }).level, 'ok');
  assert.equal(storageImportWarning(10, null).level, 'unknown');
});

test('export JSON and Markdown carry annotations and progress', () => {
  const annotation = createAnnotation({
    id: 'ann-1', book: HASH, quote: 'A quoted line', note: 'My note',
    anchor: { format: 'epub', href: 'c1.xhtml', spineIndex: 0, progression: 0.25, chapter: 'Chapter 1' },
    nowIso: '2027-01-01T00:00:00Z',
  });
  const state = exportState({
    books: [{ sha256: HASH, format: 'epub', title: 'Marker Tales', author: 'Test Corpus', filename: 'm.epub', size: 10 }],
    overlays: [], annotations: [annotation],
    progress: [progressRecord({
      book: HASH, format: 'epub', href: 'c1.xhtml', spineIndex: 0,
      fraction: 0.5, spineCount: 2, deviceLabel: 'test', nowIso: '2027-01-01T00:00:00Z',
    })],
    settings: [], exportedAt: '2027-01-01T01:00:00Z',
  });
  assert.equal(state.schema, 'local-first-ebook-reader-state');
  assert.equal(state.annotations[0].quote, 'A quoted line');
  const markdown = annotationsMarkdown(state);
  assert.match(markdown, /## Marker Tales/);
  assert.match(markdown, /Author: Test Corpus/);
  assert.match(markdown, /> A quoted line/);
  assert.match(markdown, /My note/);
  assert.match(markdown, /Chapter 1/);
  assert.match(markdown, /Progress: 25% through the book/);
});

test('state merge adds, updates newer, and names conflicts without overwriting overlays', () => {
  const existingAnnotation = createAnnotation({
    id: 'same', book: HASH, quote: 'Old', note: 'old',
    anchor: { format: 'epub', spineIndex: 0, progression: 0 },
    nowIso: '2027-01-01T00:00:00Z',
  });
  const newerAnnotation = {
    ...existingAnnotation, note: 'new', updated: '2027-01-02T00:00:00Z',
  };
  const addedAnnotation = createAnnotation({
    id: 'added', book: HASH, quote: 'Added',
    anchor: { format: 'pdf', spineIndex: 0, page: 1, progression: 0, pdf: { page: 1, rects: [] } },
    nowIso: '2027-01-02T00:00:00Z',
  });
  const { state, report } = mergeImportedState({
    annotations: [existingAnnotation],
    progress: [{ book: HASH, progression: 0.2, updatedAt: '2027-01-02T00:00:00Z' }],
    overlays: [{ sha256: HASH, title: 'Hand Typed' }],
    settings: [],
  }, {
    annotations: [newerAnnotation, addedAnnotation, { book: 'bad' }],
    progress: [{ book: HASH, progression: 0.9, updatedAt: '2027-01-02T00:00:00Z' }],
    overlays: [{ sha256: HASH, title: 'Imported Title' }],
    settings: [{ sha256: HASH, pageTheme: 'sepia' }],
  });
  assert.equal(state.annotations.find((a) => a.id === 'same').note, 'new');
  assert.ok(state.annotations.some((a) => a.id === 'added'));
  assert.equal(state.progress[0].progression, 0.2);
  assert.equal(state.overlays[0].title, 'Hand Typed');
  assert.equal(report.added, 2);
  assert.equal(report.updated, 1);
  assert.ok(report.skipped >= 3);
  assert.ok(report.conflicts.some((line) => line.includes('progress')));
  assert.ok(report.conflicts.some((line) => line.includes('metadata overlay')));
});

test('CBZ pages sort naturally and ComicInfo metadata parses', async () => {
  const entries = new Map([
    ['page10.jpg', { name: 'page10.jpg' }],
    ['page2.jpg', { name: 'page2.jpg' }],
    ['ComicInfo.xml', { name: 'ComicInfo.xml' }],
    ['__MACOSX/page1.jpg', { name: '__MACOSX/page1.jpg' }],
    ['page1.png', { name: 'page1.png' }],
  ]);
  assert.deepEqual(
    cbzPageEntries(entries).map((entry) => entry.name),
    ['page1.png', 'page2.jpg', 'page10.jpg'],
  );
  assert.deepEqual(
    parseComicInfo('<ComicInfo><Title>Comic</Title><Writer>Writer One</Writer><Series>Saga</Series></ComicInfo>'),
    { title: 'Comic', author: 'Writer One', series: 'Saga', language: '' },
  );
  const corpusPath = new URL(
    '../../ebook-reader-test-matrix/corpus/06-comic-marker.cbz',
    import.meta.url,
  );
  if (existsSync(corpusPath)) {
    const bytes = readFileSync(corpusPath);
    const book = await CbzBook.open(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
    assert.equal(book.pages.length, 8);
    const cover = await book.coverBytes();
    assert.ok(cover.bytes.length > 0);
  }
});

test('database migration plan preserves old stores and adds new stores', () => {
  assert.deepEqual(databaseMigrationPlan(0), [
    'books', 'overlays', 'progress', 'blobs', 'settings', 'annotations',
    'searchIndex', 'inbox', 'handles', 'tombstones', 'syncMeta',
  ]);
  assert.deepEqual(databaseMigrationPlan(1),
    ['settings', 'annotations', 'searchIndex', 'inbox', 'handles', 'tombstones', 'syncMeta']);
  assert.deepEqual(databaseMigrationPlan(2),
    ['annotations', 'searchIndex', 'inbox', 'handles', 'tombstones', 'syncMeta']);
  assert.deepEqual(databaseMigrationPlan(3), ['inbox', 'handles', 'tombstones', 'syncMeta']);
  assert.deepEqual(databaseMigrationPlan(4), ['tombstones', 'syncMeta']);
  assert.deepEqual(databaseMigrationPlan(5), []);
});

test('generalized progress record carries format and page', () => {
  const record = progressRecord({
    book: HASH, format: 'pdf', spineIndex: 199, fraction: 0,
    spineCount: 240, deviceLabel: 'test', nowIso: '2027-01-01T00:00:00Z',
  });
  assert.equal(record.format, 'pdf');
  assert.equal(record.page, 200);
  assert.equal(record.pageCount, 240);
  assert.equal(record.progression, 199 / 240);
});
