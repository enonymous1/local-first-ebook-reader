// Hostile corpus: every fixture in tests/fixtures/hostile/ (regenerate
// with make-hostile.mjs) must end stripped, blocked, refused with a named
// reason, or rendered inert. Browser-level execution checks live in the
// verification run; these tests pin the parser and sanitizer outcomes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  ARCHIVE_LIMITS,
  DRM_EPUB_MESSAGE,
  EpubBook,
  hasDrmEncryption,
  parseZipEntries,
  extractEntry,
  sanitizeChapterHtml,
  sanitizeCss,
} from '../js/epub.js';
import { CbzBook } from '../js/formats.js';

const dir = new URL('./fixtures/hostile/', import.meta.url);
const fixture = (name) => {
  const bytes = readFileSync(new URL(name, dir));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};
const chapterDoc = async (name) => {
  const book = await EpubBook.open(fixture(name));
  return book.chapterDocument(0, 'body { color: inherit; }');
};

test('hostile fixtures are all present and generated', () => {
  const names = readdirSync(dir).filter((name) => !name.endsWith('.mjs'));
  assert.equal(names.length, 21);
  assert.ok(names.includes('make-hostile.mjs') === false);
});

test('archive limits are documented constants', () => {
  assert.equal(ARCHIVE_LIMITS.maxEntries, 4000);
  assert.equal(ARCHIVE_LIMITS.maxEntryBytes, 64 * 1024 * 1024);
  assert.equal(ARCHIVE_LIMITS.maxTotalBytes, 256 * 1024 * 1024);
  assert.equal(ARCHIVE_LIMITS.maxRatio, 100);
});

test('script tags, handlers, and dangerous links are stripped', async () => {
  const { doc } = await chapterDoc('script-and-handlers.epub');
  assert.ok(!/<script/i.test(doc));
  assert.ok(!/\son[a-z]+\s*=/i.test(doc), 'event handler survived');
  assert.ok(!/javascript:/i.test(doc));
  assert.ok(!/data:text\/html/i.test(doc));
  assert.ok(!/<form/i.test(doc));
  assert.ok(doc.includes('Before.') && doc.includes('After.'));
});

test('remote resources are blocked and counted', async () => {
  const { doc, blockedRemote } = await chapterDoc('remote-resources.epub');
  assert.ok(!/evil\.example/.test(doc), 'remote host survived');
  assert.ok(!/srcset/i.test(doc));
  assert.ok(!/@import/i.test(doc));
  assert.ok(!/expression\s*\(/i.test(doc));
  assert.ok(blockedRemote >= 5, `blockedRemote=${blockedRemote}`);
});

test('embeds, frames, base, and meta refresh are stripped', async () => {
  const { doc } = await chapterDoc('embeds.epub');
  assert.ok(!/<iframe/i.test(doc));
  assert.ok(!/<object/i.test(doc));
  assert.ok(!/<embed/i.test(doc));
  assert.ok(!/<base/i.test(doc));
  assert.ok(!/http-equiv/i.test(doc));
  assert.ok(!/evil\.example/.test(doc));
});

test('svg script, handler, remote image, and SMIL are inert', async () => {
  const { doc } = await chapterDoc('svg-script.epub');
  assert.ok(!/<script/i.test(doc));
  assert.ok(!/\sonload\s*=/i.test(doc));
  assert.ok(!/javascript:/i.test(doc));
  assert.ok(!/<animate/i.test(doc));
  assert.ok(!/evil\.example/.test(doc));
  assert.ok(doc.includes('<circle'), 'safe svg art should survive');
});

test('book CSS cannot break out of the style element', async () => {
  const { doc } = await chapterDoc('css-breakout.epub');
  assert.ok(!/<script/i.test(doc));
  assert.equal((doc.match(/<\/style>/gi) || []).length, 1);
});

test('zip bomb is refused by ratio before extraction', async () => {
  await assert.rejects(EpubBook.open(fixture('zip-bomb.epub')), /zip bomb/);
});

test('lying header is caught against actual expanded bytes', async () => {
  const entries = parseZipEntries(fixture('lying-header.epub'));
  await assert.rejects(
    extractEntry(fixture('lying-header.epub'), entries.get('OEBPS/lie.bin')),
    /does not match its header/,
  );
});

test('entry count over the limit is refused', async () => {
  await assert.rejects(EpubBook.open(fixture('too-many-entries.epub')), /too many entries/);
});

test('path traversal and absolute entry names are refused', async () => {
  await assert.rejects(EpubBook.open(fixture('path-traversal.epub')), /escapes the archive/);
  await assert.rejects(EpubBook.open(fixture('absolute-path.epub')), /escapes the archive/);
  await assert.rejects(CbzBook.open(fixture('cbz-traversal.cbz')), /escapes the archive/);
});

test('duplicate entry names are refused, not guessed', async () => {
  await assert.rejects(EpubBook.open(fixture('duplicate-entries.epub')), /duplicate entries/);
});

test('zip-encrypted entries are refused by name', async () => {
  await assert.rejects(EpubBook.open(fixture('encrypted-entry.epub')), /encrypted/);
});

test('malformed container and OPF fail with named reasons', async () => {
  await assert.rejects(EpubBook.open(fixture('malformed-container.epub')), /no rootfile/);
  await assert.rejects(EpubBook.open(fixture('malformed-opf.epub')), /spine is empty/);
});

test('missing spine item fails at render with a named reason', async () => {
  const book = await EpubBook.open(fixture('missing-spine-item.epub'));
  const first = await book.chapterDocument(0, '');
  assert.ok(first.doc.includes('Safe text.'));
  await assert.rejects(book.chapterDocument(1, ''), /Chapter file missing/);
});

test('DRM-encrypted EPUB gets the plain DRM-free message', async () => {
  await assert.rejects(EpubBook.open(fixture('drm-encrypted.epub')), (error) => {
    assert.equal(error.message, DRM_EPUB_MESSAGE);
    assert.match(error.message, /DRM-free files only/);
    return true;
  });
});

test('font-obfuscated EPUB is not DRM and still opens', async () => {
  const book = await EpubBook.open(fixture('font-obfuscated.epub'));
  assert.equal(book.metadata.title, 'Hostile Fixture');
  assert.equal(hasDrmEncryption('<encryption></encryption>'), false);
});

test('CBZ oversized page is refused', async () => {
  await assert.rejects(CbzBook.open(fixture('cbz-oversized.cbz')), /too large|zip bomb/);
});

test('sanitizer unit checks: quoting forms and schemes', () => {
  const cases = [
    '<p onclick=alert(1)>x</p>',
    "<p onclick='alert(1)'>x</p>",
    '<a href=javascript:alert(1)>x</a>',
    '<a href=" vbscript:msgbox">x</a>',
    '<img src="data:text/html;base64,PHNjcmlwdD4=">',
    '<svg><animate onbegin=alert(1) /></svg>',
    '<math><annotation-xml encoding="text/html"><script>alert(1)</script></annotation-xml></math>',
  ];
  for (const html of cases) {
    const { html: out } = sanitizeChapterHtml(html);
    assert.ok(!/onclick|onbegin|javascript:|vbscript:|data:text\/html|<script/i.test(out), out);
  }
  const css = sanitizeCss('@import "https://evil.example/x.css"; p{background:url(https://evil.example/y.png)}');
  assert.ok(!/evil\.example/.test(css.css));
  assert.equal(css.blockedRemote, 2);
});
