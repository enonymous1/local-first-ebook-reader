import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sha256Hex,
  classifyFile,
  importDecision,
  displayMetadata,
  applyOverlayEdit,
  progressRecord,
  formatBytes,
  mergeReaderSettings,
  sanitizeReaderSettings,
  progressionToPosition,
  chapterTicks,
  chapterLabelFor,
  placeholderCover,
  importToastModel,
  READER_SETTING_DEFAULTS,
} from '../js/model.js';

test('sha256Hex matches the known empty and abc vectors', async () => {
  assert.equal(
    await sha256Hex(new TextEncoder().encode('')),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    await sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('same bytes under a new filename are a duplicate, never a second book', async () => {
  const bytes = new TextEncoder().encode('fake epub bytes');
  const sha = await sha256Hex(bytes);
  const existing = { sha256: sha, filename: 'original.epub', title: 'T' };
  assert.equal(importDecision(existing, sha), 'duplicate');
  assert.equal(importDecision(null, sha), 'new');
  assert.equal(importDecision(existing, '0'.repeat(64)), 'new');
});

test('classifyFile routes epub, pdf, cbz, and other honestly', () => {
  assert.equal(classifyFile('Book.EPUB'), 'epub');
  assert.equal(classifyFile('paper.pdf'), 'pdf');
  assert.equal(classifyFile('comic.cbz'), 'cbz');
  assert.equal(classifyFile('notes.txt'), 'other');
});

test('displayMetadata: overlay wins, metadata next, filename labeled', () => {
  const record = { title: '', author: '', filename: 'mystery.epub' };
  const fromFilename = displayMetadata(record, null);
  assert.equal(fromFilename.title, 'mystery.epub');
  assert.equal(fromFilename.titleSource, 'filename');
  assert.equal(fromFilename.authorSource, 'unknown');

  const withMeta = displayMetadata({ title: 'Real Title', author: 'A. Writer', filename: 'x.epub' }, null);
  assert.equal(withMeta.title, 'Real Title');
  assert.equal(withMeta.titleSource, 'metadata');

  const edited = displayMetadata(
    { title: 'Real Title', author: 'A. Writer', filename: 'x.epub' },
    { title: 'My Title', series: 'Saga 1' },
  );
  assert.equal(edited.title, 'My Title');
  assert.equal(edited.titleSource, 'edited');
  assert.equal(edited.author, 'A. Writer');
  assert.equal(edited.series, 'Saga 1');
});

test('overlay edits survive a reimport because imports never write the overlay', () => {
  const overlay = applyOverlayEdit({}, { title: 'Hand Typed', author: 'Me' }, '2027-01-01T00:00:00Z');
  // A reimport of known bytes is a no-op decision, so nothing calls
  // applyOverlayEdit with import data. The overlay is unchanged.
  assert.equal(importDecision({ sha256: 'a'.repeat(64) }, 'a'.repeat(64)), 'duplicate');
  const after = displayMetadata(
    { title: 'Embedded Title', author: 'Embedded Author', filename: 'f.epub' },
    overlay,
  );
  assert.equal(after.title, 'Hand Typed');
  assert.equal(after.author, 'Me');
  const cleared = applyOverlayEdit(overlay, { title: '' }, '2027-01-02T00:00:00Z');
  assert.equal(cleared.title, undefined);
  assert.equal(cleared.author, 'Me');
});

test('progressRecord shape, clamping, and progression math', () => {
  const record = progressRecord({
    book: 'b'.repeat(64),
    href: 'chapter3.xhtml',
    spineIndex: 2,
    fraction: 0.5,
    spineCount: 6,
    deviceLabel: 'desktop browser',
    nowIso: '2027-01-01T00:00:00Z',
  });
  assert.deepEqual(Object.keys(record).sort(), [
    'book', 'deviceLabel', 'format', 'fraction', 'href', 'page', 'pageCount',
    'progression', 'spineIndex', 'updatedAt',
  ]);
  assert.equal(record.progression, 2.5 / 6);
  const clamped = progressRecord({
    book: 'b'.repeat(64), href: 'x', spineIndex: 99, fraction: 4,
    spineCount: 6, deviceLabel: '', nowIso: '2027-01-01T00:00:00Z',
  });
  assert.equal(clamped.spineIndex, 5);
  assert.equal(clamped.fraction, 1);
  assert.equal(clamped.progression, 1);
  assert.throws(() => progressRecord({
    book: 'not-a-hash', href: 'x', spineIndex: 0, fraction: 0,
    spineCount: 1, deviceLabel: '', nowIso: '2027-01-01T00:00:00Z',
  }));
});

test('formatBytes', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(24518), '23.9 kB');
  assert.equal(formatBytes(7_787_763), '7.4 MB');
});

test('reader settings: defaults, global default, per-book wins, junk falls back', () => {
  assert.deepEqual(mergeReaderSettings(null, null), { ...READER_SETTING_DEFAULTS });
  const merged = mergeReaderSettings(
    { fontFamily: 'serif', lineHeight: 1.8, pageTheme: 'sepia' },
    { fontFamily: 'sans', fontScale: 1.3 },
  );
  assert.equal(merged.fontFamily, 'sans'); // per-book beats global
  assert.equal(merged.lineHeight, 1.8); // global beats built-in
  assert.equal(merged.pageTheme, 'sepia');
  assert.equal(merged.fontScale, 1.3);
  assert.equal(merged.margins, 'normal'); // untouched default
  // Invalid values from an older or hand-edited record never break opening.
  const junk = mergeReaderSettings({ fontFamily: 'comic', fontScale: 'big' }, { lineHeight: 99, alignment: 'center' });
  assert.equal(junk.fontFamily, 'book');
  assert.equal(junk.fontScale, 1);
  assert.equal(junk.lineHeight, 2.2); // clamped
  assert.equal(junk.alignment, 'book');
  assert.deepEqual(sanitizeReaderSettings(null), {});
  assert.deepEqual(sanitizeReaderSettings('nope'), {});
});

test('progress slider math round-trips with progressRecord progression', () => {
  assert.deepEqual(progressionToPosition(0, 6), { spineIndex: 0, fraction: 0 });
  assert.deepEqual(progressionToPosition(0.5, 6), { spineIndex: 3, fraction: 0 });
  assert.deepEqual(progressionToPosition(1, 6), { spineIndex: 5, fraction: 1 });
  assert.deepEqual(progressionToPosition(-2, 6), { spineIndex: 0, fraction: 0 });
  assert.deepEqual(progressionToPosition(7, 6), { spineIndex: 5, fraction: 1 });
  const pos = progressionToPosition(2.5 / 6, 6);
  assert.equal(pos.spineIndex, 2);
  assert.ok(Math.abs(pos.fraction - 0.5) < 1e-9);
});

test('chapter ticks dedupe, sort, and stay in range', () => {
  const ticks = chapterTicks([3, 0, 3, 99, -1, 1.9], 6);
  assert.deepEqual(ticks.map((t) => t.spineIndex), [0, 1, 3]);
  assert.equal(ticks[0].percent, 0);
  assert.equal(ticks[2].percent, 50);
  assert.deepEqual(chapterTicks([], 6), []);
  assert.deepEqual(chapterTicks(null, 6), []);
});

test('chapter label is the last contents entry at or before the position', () => {
  const toc = [
    { label: 'Chapter 1', spineIndex: 0 },
    { label: 'Chapter 2', spineIndex: 2 },
    { label: 'Chapter 3', spineIndex: 4 },
  ];
  assert.equal(chapterLabelFor(toc, 0), 'Chapter 1');
  assert.equal(chapterLabelFor(toc, 3), 'Chapter 2');
  assert.equal(chapterLabelFor(toc, 5), 'Chapter 3');
  assert.equal(chapterLabelFor([], 2), 'Section 3');
});

test('placeholder cover is deterministic and typesets title and author', () => {
  const a = placeholderCover('Marker Tales', 'Test Corpus');
  const b = placeholderCover('Marker Tales', 'Someone Else');
  assert.equal(a.hue, b.hue); // same title, same palette
  assert.equal(a.title, 'Marker Tales');
  assert.equal(a.author, 'Test Corpus');
  assert.equal(placeholderCover('', '').title, 'Untitled');
});

test('import toast: clean run auto-dismisses, duplicates, refusals, and errors stick', () => {
  const clean = importToastModel([
    { kind: 'imported', message: 'a.epub: imported' },
    { kind: 'duplicate', message: 'b.epub: already in library' },
  ]);
  // v0.3: duplicates stick so the Open action stays reachable.
  assert.equal(clean.sticky, true);
  assert.match(clean.summary, /1 imported, 1 already in library/);
  assert.equal(clean.details.length, 2);

  const refused = importToastModel([
    { kind: 'imported', message: 'a.epub: imported' },
    { kind: 'refused', message: 'c.txt: unsupported file type' },
  ]);
  assert.equal(refused.sticky, true);
  assert.match(refused.summary, /1 not imported/);

  const failed = importToastModel([{ kind: 'error', message: 'x.epub: could not import' }]);
  assert.equal(failed.sticky, true);
  assert.equal(importToastModel([]).summary, 'Nothing to import.');
});
