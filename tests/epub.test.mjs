import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
  parseZipEntries,
  extractEntry,
  parseContainer,
  parseOpf,
  parseNavToc,
  resolvePath,
  sanitizeChapterHtml,
  EpubBook,
} from '../js/epub.js';

const corpusPath = new URL(
  '../../ebook-reader-test-matrix/corpus/01-reflowable-marker-tales.epub',
  import.meta.url,
);
const hasCorpus = existsSync(corpusPath);

test('resolvePath normalizes relative and parent references', () => {
  assert.equal(resolvePath('OEBPS/text', '../images/cover.jpg'), 'OEBPS/images/cover.jpg');
  assert.equal(resolvePath('OEBPS', 'chapter1.xhtml#frag'), 'OEBPS/chapter1.xhtml');
  assert.equal(resolvePath('', '/OPS/content.opf'), 'OPS/content.opf');
  assert.equal(resolvePath('a/b', 'c%20d.xhtml'), 'a/b/c d.xhtml');
});

test('sanitizeChapterHtml strips scripts, handlers, and remote resources', () => {
  const hostile = '<p onclick="steal()">Hi</p><script>alert(1)</script>' +
    '<img src="https://tracker.example/pixel.png">' +
    '<img src="images/local.jpg">' +
    '<a href="javascript:alert(1)">x</a>' +
    '<form action="https://evil.example"><input></form>' +
    '<style>p{background:url(https://tracker.example/bg.png)}</style>';
  const { html, blockedRemote } = sanitizeChapterHtml(hostile);
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('onclick'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(!html.includes('<form'));
  assert.ok(!html.includes('tracker.example'));
  assert.ok(html.includes('images/local.jpg'));
  assert.ok(html.includes('data-blocked-remote'));
  assert.equal(blockedRemote, 2);
});

test('parseContainer and parseOpf read metadata, spine, and cover', () => {
  const container = '<?xml version="1.0"?><container><rootfiles>' +
    '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>' +
    '</rootfiles></container>';
  assert.equal(parseContainer(container), 'OEBPS/content.opf');

  const opf = `<?xml version="1.0"?>
  <package><metadata>
    <dc:title>Marker Tales</dc:title><dc:creator>Test Corpus</dc:creator>
    <dc:language>en</dc:language><dc:identifier>urn:uuid:x</dc:identifier>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover-img" href="images/cover.jpg" media-type="image/jpeg"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`;
  const parsed = parseOpf(opf, 'OEBPS/content.opf');
  assert.equal(parsed.metadata.title, 'Marker Tales');
  assert.equal(parsed.metadata.author, 'Test Corpus');
  assert.equal(parsed.spine.length, 2);
  assert.equal(parsed.spine[0].href, 'OEBPS/text/ch1.xhtml');
  assert.equal(parsed.cover.href, 'OEBPS/images/cover.jpg');
  assert.equal(parsed.navItem.href, 'OEBPS/nav.xhtml');
  assert.equal(parsed.fixedLayout, false);
});

test('parseNavToc extracts labels and resolved hrefs', () => {
  const nav = '<nav epub:type="toc"><ol>' +
    '<li><a href="text/ch1.xhtml">Chapter 1</a></li>' +
    '<li><a href="text/ch2.xhtml#s">Chapter 2</a></li></ol></nav>';
  const toc = parseNavToc(nav, 'OEBPS/nav.xhtml');
  assert.deepEqual(toc, [
    { label: 'Chapter 1', href: 'OEBPS/text/ch1.xhtml' },
    { label: 'Chapter 2', href: 'OEBPS/text/ch2.xhtml' },
  ]);
});

test('corpus EPUB opens end to end', { skip: !hasCorpus && 'corpus fixture not present' }, async () => {
  const buffer = readFileSync(corpusPath);
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const entries = parseZipEntries(arrayBuffer);
  assert.ok(entries.has('META-INF/container.xml'));
  const mimetype = await extractEntry(arrayBuffer, entries.get('mimetype'));
  assert.equal(new TextDecoder().decode(mimetype).trim(), 'application/epub+zip');

  const book = await EpubBook.open(arrayBuffer);
  assert.match(book.metadata.title, /Marker Tales/);
  assert.equal(book.metadata.author, 'Test Corpus');
  assert.ok(book.spine.length >= 6);
  assert.ok(book.toc.length >= 6);
  const cover = await book.coverBytes();
  assert.ok(cover && cover.bytes.length > 0);
});
