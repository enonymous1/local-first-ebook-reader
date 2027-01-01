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
    'book', 'deviceLabel', 'fraction', 'href', 'progression',
    'spineIndex', 'updatedAt',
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
