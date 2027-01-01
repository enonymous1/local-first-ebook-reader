import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  planDirectoryImport,
  sourceFolderFor,
  groupBooksByFolder,
  isShareTargetPath,
  shareTargetFiles,
  filesFromLaunchParams,
  compareVersions,
  shouldOfferUpdate,
  isSupportedBookName,
} from '../js/platform.js';
import {
  importToastModel,
  findQuoteAnchor,
  annotationNeedsRepair,
  databaseMigrationPlan,
} from '../js/model.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('manifest declares share target and file handlers honestly', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.share_target.action, './share-target');
  assert.equal(manifest.share_target.method, 'POST');
  assert.equal(manifest.share_target.enctype, 'multipart/form-data');
  const accept = manifest.share_target.params.files[0].accept;
  for (const item of ['application/epub+zip', 'application/pdf', '.epub', '.pdf', '.cbz']) {
    assert.ok(accept.includes(item), `share target accept misses ${item}`);
  }
  const handler = manifest.file_handlers[0];
  assert.equal(handler.action, './');
  assert.deepEqual(handler.accept['application/epub+zip'], ['.epub']);
  assert.deepEqual(handler.accept['application/pdf'], ['.pdf']);
  assert.ok(handler.icons[0].src.includes('icon-192'));
  // Relative everywhere: Pages subpath must keep working.
  assert.ok(!manifest.share_target.action.startsWith('/'));
  assert.ok(!handler.action.startsWith('/'));
});

test('service worker intercepts share POST and stashes to inbox, not cache', () => {
  const sw = read('sw.js');
  assert.match(sw, /share-target/);
  assert.match(sw, /method === 'POST'/);
  assert.match(sw, /indexedDB\.open\('local-first-ebook-reader', 5\)/);
  assert.match(sw, /objectStore\('inbox'\)/);
  assert.match(sw, /Response\.redirect/);
  assert.match(sw, /GET_VERSION/);
  assert.match(sw, /const VERSION = '0\.5\.0'/);
});

test('share target path and file extraction', () => {
  assert.ok(isShareTargetPath('/local-first-ebook-reader/share-target'));
  assert.ok(isShareTargetPath('/share-target'));
  assert.ok(!isShareTargetPath('/local-first-ebook-reader/'));
  const fakeFile = { name: 'a.epub', size: 10, arrayBuffer: async () => new ArrayBuffer(10) };
  const form = { getAll: (name) => (name === 'books' ? [fakeFile, { name: 'x', size: 0 }] : []) };
  assert.deepEqual(shareTargetFiles(form), [fakeFile]);
  assert.deepEqual(shareTargetFiles(null), []);
});

test('launchQueue params resolve to files, vanished handles skipped', async () => {
  const file = { name: 'book.epub' };
  const params = {
    files: [
      { getFile: async () => file },
      { getFile: async () => { throw new Error('gone'); } },
      { notAHandle: true },
    ],
  };
  assert.deepEqual(await filesFromLaunchParams(params), [file]);
  assert.deepEqual(await filesFromLaunchParams(null), []);
  const app = read('js/app.js');
  assert.match(app, /launchQueue\.setConsumer/);
  assert.match(app, /importSharedInbox/);
});

test('directory plan filters supported formats and counts skipped', () => {
  const plan = planDirectoryImport([
    { name: 'b.pdf', path: 'Books/b.pdf', kind: 'file', size: 200 },
    { name: 'a.epub', path: 'Books/a.epub', kind: 'file', size: 100 },
    { name: 'notes.txt', path: 'Books/notes.txt', kind: 'file', size: 5 },
    { name: 'sub', path: 'Books/sub', kind: 'directory', size: 0 },
    { name: 'c.cbz', path: 'Books/sub/c.cbz', kind: 'file', size: 300 },
    { name: 'd.cbr', path: 'Books/d.cbr', kind: 'file', size: 50 },
  ]);
  assert.equal(plan.count, 3);
  assert.equal(plan.skipped, 2);
  assert.equal(plan.totalBytes, 600);
  assert.deepEqual(plan.files.map((f) => f.name), ['a.epub', 'b.pdf', 'c.cbz']);
  assert.ok(isSupportedBookName('X.EPUB'));
  assert.ok(!isSupportedBookName('x.mobi'));
});

test('source folder and grouping, imported files last', () => {
  assert.equal(sourceFolderFor('Books/sub/a.epub'), 'Books');
  assert.equal(sourceFolderFor('a.epub', 'Picked'), 'Picked');
  assert.equal(sourceFolderFor(''), '');
  const rows = [
    { record: { sourceFolder: 'Zeta' } },
    { record: {} },
    { record: { sourceFolder: 'Alpha' } },
    { record: { sourceFolder: 'Alpha' } },
  ];
  const groups = groupBooksByFolder(rows);
  assert.deepEqual(groups.map((g) => g.folder), ['Alpha', 'Zeta', 'Imported files']);
  assert.equal(groups[0].items.length, 2);
});

test('update offered only for genuinely newer shell with controller', () => {
  assert.equal(compareVersions('0.3.0', '0.2.0'), 1);
  assert.equal(compareVersions('0.3.0', '0.3.0'), 0);
  assert.equal(compareVersions('0.2.9', '0.3.0'), -1);
  assert.ok(shouldOfferUpdate({ runningVersion: '0.2.0', waitingVersion: '0.3.0', hasController: true }));
  assert.ok(!shouldOfferUpdate({ runningVersion: '0.3.0', waitingVersion: '0.3.0', hasController: true }));
  assert.ok(!shouldOfferUpdate({ runningVersion: '0.2.0', waitingVersion: '0.3.0', hasController: false }));
  assert.ok(!shouldOfferUpdate({ runningVersion: '0.2.0', waitingVersion: null, hasController: true }));
});

test('duplicate toast carries an Open action and stays sticky', () => {
  const hash = 'a'.repeat(64);
  const model = importToastModel([
    { kind: 'duplicate', sha256: hash, title: 'Marker Tales', message: 'already there' },
    { kind: 'imported', message: 'ok' },
  ]);
  assert.equal(model.sticky, true);
  assert.deepEqual(model.actions, [{ label: 'Open "Marker Tales"', sha256: hash }]);
  assert.match(model.summary, /1 already in library/);
});

test('repair detection and quote re-anchor', () => {
  const sections = [
    { label: 'Chapter 1', href: 'c1.xhtml', spineIndex: 0, page: 1, text: 'Alpha opening words here.' },
    { label: 'Chapter 2', href: 'c2.xhtml', spineIndex: 1, page: 2, text: 'Before the zebra lantern glows after.' },
  ];
  const drifted = {
    kind: 'highlight', quote: 'zebra lantern glows',
    prefix: 'Before the ', suffix: ' after.',
    anchor: { spineIndex: 0 },
  };
  assert.ok(annotationNeedsRepair(drifted, sections, 2));
  const found = findQuoteAnchor(sections, drifted);
  assert.equal(found.spineIndex, 1);
  assert.equal(found.href, 'c2.xhtml');
  assert.equal(found.chapter, 'Chapter 2');
  const anchored = { ...drifted, anchor: { spineIndex: 1 } };
  assert.ok(!annotationNeedsRepair(anchored, sections, 2));
  const missing = { ...drifted, quote: 'not in this book at all' };
  assert.equal(findQuoteAnchor(sections, missing), null);
  assert.ok(annotationNeedsRepair(
    { kind: 'bookmark', quote: '', anchor: { spineIndex: 9 } }, sections, 2));
});

test('database v5 migration adds tombstones and syncMeta only', () => {
  assert.deepEqual(databaseMigrationPlan(3),
    ['inbox', 'handles', 'tombstones', 'syncMeta']);
  assert.deepEqual(databaseMigrationPlan(4), ['tombstones', 'syncMeta']);
  assert.deepEqual(databaseMigrationPlan(5), []);
  assert.ok(databaseMigrationPlan(0).includes('inbox'));
  const db = read('js/db.js');
  assert.match(db, /DB_VERSION = 5/);
  assert.match(db, /createObjectStore\('inbox'/);
  assert.match(db, /createObjectStore\('handles'/);
});

test('folder UI copy is honest about copy vs in place', () => {
  const html = read('index.html');
  assert.match(html, /id="folder-button"/);
  assert.match(html, /webkitdirectory/);
  assert.match(html, /Read in place from the folder\. No copy/);
  assert.match(html, /Copy into browser storage/);
  assert.match(html, /share a book file to the installed app/);
  const app = read('js/app.js');
  assert.match(app, /showDirectoryPicker/);
  assert.match(app, /requestPermission/);
  assert.match(app, /Find quote and re-anchor/);
});
