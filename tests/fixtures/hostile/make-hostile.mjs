// Generates the hostile test fixtures in this directory. Deterministic:
// fixed timestamps, fixed content. Run: node tests/fixtures/hostile/make-hostile.mjs
// Every fixture is inert by construction or by the reader defenses under
// test; payloads only set window.__pwned markers that tests assert unset.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const write = (name, bytes) => {
  writeFileSync(join(here, name), bytes);
  console.log(`${name} ${bytes.length} bytes`);
};

// ---------- minimal zip writer ----------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// entries: { name, data (Buffer|string), method 0|8, flags, lieUncompressed }
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const method = entry.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(data, { level: 9 }) : data;
    const name = Buffer.from(entry.name);
    const crc = crc32(data);
    const declared = entry.lieUncompressed ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(declared, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

// ---------- EPUB scaffolding ----------
const CONTAINER = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;
function opf({ title = 'Hostile Fixture', extraManifest = '', spine = '<itemref idref="c1"/>' } = {}) {
  return `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="3.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:uuid:hostile-fixture</dc:identifier>
<dc:title>${title}</dc:title><dc:creator>Fixture</dc:creator><dc:language>en</dc:language>
</metadata>
<manifest>
<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
${extraManifest}
</manifest>
<spine>${spine}</spine>
</package>`;
}
const chapter = (body, head = '') =>
  `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c1</title>${head}</head><body>${body}</body></html>`;
function epub({ body = '<p>Safe text.</p>', head = '', extra = [], opfOptions = {} } = {}) {
  return makeZip([
    { name: 'mimetype', data: 'application/epub+zip', method: 0 },
    { name: 'META-INF/container.xml', data: CONTAINER },
    { name: 'OEBPS/content.opf', data: opf(opfOptions) },
    { name: 'OEBPS/c1.xhtml', data: chapter(body, head) },
    ...extra,
  ]);
}

// 1. Script tags, handlers in every quoting form, javascript:/data: links.
write('script-and-handlers.epub', epub({
  body: `<p>Before.</p>
<script>window.__pwned = 'script-tag';</script>
<p onclick="window.__pwned='quoted'">Quoted handler.</p>
<p onclick='window.__pwned="single"'>Single handler.</p>
<img src="x.png" onerror=window.__pwned='unquoted'>
<details open ontoggle="window.__pwned='toggle'"><summary>s</summary>d</details>
<a href="javascript:window.__pwned='js-link'">js link</a>
<a href='JaVaScRiPt:window.__pwned=1'>mixed case</a>
<a href="data:text/html,<script>window.__pwned=1</script>">data link</a>
<form action="javascript:window.__pwned='form'"><input type="submit" formaction="javascript:window.__pwned='fa'"></form>
<p>After.</p>`,
}));

// 2. Remote resources: images, srcset, CSS import/url, fonts, audio.
write('remote-resources.epub', epub({
  head: '<link rel="stylesheet" href="style.css"/>',
  body: `<p>Remote refs follow.</p>
<img src="https://evil.example/track.png" alt="remote">
<img src="//evil.example/proto.png" alt="protocol relative">
<img srcset="https://evil.example/a.png 1x, https://evil.example/b.png 2x" alt="candidates">
<audio src="https://evil.example/a.mp3"></audio>
<p style="background-image:url(https://evil.example/bg.png)">styled</p>`,
  extra: [{
    name: 'OEBPS/style.css',
    data: `@import url("https://evil.example/import.css");
@font-face { font-family: Evil; src: url(https://evil.example/font.woff2); }
p { background: url(//evil.example/css-bg.png); color: expression(window.__pwned='css'); }
a { behavior: url(https://evil.example/x.htc); }`,
  }],
}));

// 3. Embedded objects and frames.
write('embeds.epub', epub({
  body: `<p>Embeds follow.</p>
<iframe src="https://evil.example/frame.html"></iframe>
<iframe srcdoc="<script>window.__pwned='srcdoc'</script>"></iframe>
<object data="https://evil.example/obj.swf"></object>
<embed src="https://evil.example/embed.swf">
<base href="https://evil.example/">
<meta http-equiv="refresh" content="0;url=https://evil.example/">`,
}));

// 4. SVG with script, handler, remote image, and SMIL href setter.
write('svg-script.epub', epub({
  body: `<p>SVG follows.</p>
<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" onload="window.__pwned='svg-load'">
<script>window.__pwned='svg-script';</script>
<image href="https://evil.example/svg.png" width="10" height="10"/>
<a xlink:href="javascript:window.__pwned='svg-link'"><text x="0" y="20">link</text></a>
<animate attributeName="href" values="javascript:window.__pwned='smil'"/>
<circle cx="50" cy="50" r="40" fill="red"/>
</svg>`,
}));

// 5. CSS that tries to break out of the style element.
write('css-breakout.epub', epub({
  head: '<link rel="stylesheet" href="style.css"/>',
  body: '<p>Styled text.</p>',
  extra: [{
    name: 'OEBPS/style.css',
    data: 'p { color: red; } </style><script>window.__pwned="breakout"</script><style> p { color: blue; }',
  }],
}));

// 6. Zip bomb: 8 MB of zeros deflate to a few KB, ratio over 1000.
write('zip-bomb.epub', epub({
  extra: [{ name: 'OEBPS/bomb.bin', data: Buffer.alloc(8 * 1024 * 1024) }],
}));

// 7. Lying header: declares 10 bytes, expands to 2 MB.
write('lying-header.epub', epub({
  extra: [{
    name: 'OEBPS/lie.bin',
    data: Buffer.alloc(2 * 1024 * 1024, 7),
    lieUncompressed: 10,
  }],
}));

// 8. Too many entries.
write('too-many-entries.epub', makeZip([
  { name: 'mimetype', data: 'application/epub+zip', method: 0 },
  ...Array.from({ length: 4001 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })),
]));

// 9. Path traversal entry names.
write('path-traversal.epub', epub({
  extra: [{ name: '../evil.txt', data: 'escaped' }],
}));
write('absolute-path.epub', epub({
  extra: [{ name: '/tmp/evil.txt', data: 'absolute' }],
}));

// 10. Duplicate entry names with different content.
write('duplicate-entries.epub', makeZip([
  { name: 'mimetype', data: 'application/epub+zip', method: 0 },
  { name: 'META-INF/container.xml', data: CONTAINER },
  { name: 'OEBPS/content.opf', data: opf() },
  { name: 'OEBPS/c1.xhtml', data: chapter('<p>First copy.</p>') },
  { name: 'OEBPS/c1.xhtml', data: chapter('<p>Second copy.</p>') },
]));

// 11. Encrypted-flag entry (zip-level encryption bit).
write('encrypted-entry.epub', epub({
  extra: [{ name: 'OEBPS/secret.txt', data: 'secret', flags: 0x1 }],
}));

// 12. Malformed container, OPF, and missing spine item.
write('malformed-container.epub', makeZip([
  { name: 'mimetype', data: 'application/epub+zip', method: 0 },
  { name: 'META-INF/container.xml', data: '<container><rootfiles></rootfiles></container>' },
]));
write('malformed-opf.epub', makeZip([
  { name: 'mimetype', data: 'application/epub+zip', method: 0 },
  { name: 'META-INF/container.xml', data: CONTAINER },
  { name: 'OEBPS/content.opf', data: '<package><manifest></manifest><spine></spine></package>' },
]));
write('missing-spine-item.epub', epub({
  opfOptions: {
    extraManifest: '<item id="c2" href="gone.xhtml" media-type="application/xhtml+xml"/>',
    spine: '<itemref idref="c1"/><itemref idref="c2"/>',
  },
}));

// 13. DRM-encrypted EPUB (encryption.xml over a content document).
write('drm-encrypted.epub', epub({
  extra: [{
    name: 'META-INF/encryption.xml',
    data: `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
<enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
<enc:CipherData><enc:CipherReference URI="OEBPS/c1.xhtml"/></enc:CipherData></enc:EncryptedData>
</encryption>`,
  }],
}));

// 14. Font-obfuscated EPUB: encryption.xml over a font only. Not DRM,
// must still open.
write('font-obfuscated.epub', epub({
  extra: [
    {
      name: 'META-INF/encryption.xml',
      data: `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
<enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
<enc:CipherData><enc:CipherReference URI="OEBPS/font.ttf"/></enc:CipherData></enc:EncryptedData>
</encryption>`,
    },
    { name: 'OEBPS/font.ttf', data: Buffer.from([0, 1, 0, 0]) },
  ],
}));

// 15. CBZ with traversal page name, and CBZ with an oversized page entry
// (declared 65 MB stored, over the per-entry limit; data is sparse zeros
// deflated so the fixture itself stays small but ratio also trips).
write('cbz-traversal.cbz', makeZip([
  { name: 'page1.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  { name: '../page2.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
]));
write('cbz-oversized.cbz', makeZip([
  { name: 'page1.png', data: Buffer.alloc(65 * 1024 * 1024) },
]));

// ---------- PDF fixtures ----------
function makePdf(objects, trailerExtra = '') {
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailerExtra} >>\n` +
    `startxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const stream = (dict, data) =>
  `<< ${dict} /Length ${Buffer.byteLength(data, 'latin1')} >>\nstream\n${data}\nendstream`;

// 16. PDF with a JavaScript open action and an embedded file attachment.
write('pdf-javascript.pdf', makePdf([
  '<< /Type /Catalog /Pages 2 0 R /OpenAction 6 0 R /Names << /EmbeddedFiles << /Names [(evil.txt) 7 0 R] >> >> >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
  stream('', 'BT /F1 24 Tf 72 720 Td (Inert page text) Tj ET'),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  '<< /Type /Action /S /JavaScript /JS (app.alert("pwned"); this.exportDataObject({cName:"evil.txt"});) >>',
  '<< /Type /Filespec /F (evil.txt) /EF << /F 8 0 R >> >>',
  stream('/Type /EmbeddedFile', 'embedded payload, must never be extracted or run'),
]));

// 17. Password-protected PDF: Standard security handler, revision 2,
// RC4 40-bit, user password "secret", owner password "owner".
function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i] + key[i % key.length]) % 256;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  let a = 0;
  let b = 0;
  for (let n = 0; n < data.length; n += 1) {
    a = (a + 1) % 256;
    b = (b + s[a]) % 256;
    [s[a], s[b]] = [s[b], s[a]];
    out[n] = data[n] ^ s[(s[a] + s[b]) % 256];
  }
  return out;
}
const PADDING = Buffer.from(
  '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex',
);
const padPassword = (password) =>
  Buffer.concat([Buffer.from(password, 'latin1'), PADDING]).subarray(0, 32);
const md5 = (buf) => createHash('md5').update(buf).digest();
function encryptedPdf() {
  const fileId = md5(Buffer.from('hostile-fixture-id'));
  const permissions = -3904; // print allowed, the rest denied
  const ownerKey = rc4(md5(padPassword('owner')).subarray(0, 5), padPassword('secret'));
  const keyInput = Buffer.concat([
    padPassword('secret'), ownerKey,
    Buffer.from([permissions & 0xff, (permissions >> 8) & 0xff,
      (permissions >> 16) & 0xff, (permissions >> 24) & 0xff]),
    fileId,
  ]);
  const fileKey = md5(keyInput).subarray(0, 5);
  const userKey = rc4(fileKey, PADDING);
  const encryptObject = (num, data) => {
    const objKey = md5(Buffer.concat([
      fileKey,
      Buffer.from([num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, 0, 0]),
    ])).subarray(0, 10);
    return rc4(objKey, data);
  };
  const hex = (buf) => `<${buf.toString('hex')}>`;
  const content = encryptObject(4, Buffer.from('BT /F1 24 Tf 72 720 Td (Locked text) Tj ET'));
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content.toString('latin1')}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Filter /Standard /V 1 /R 2 /Length 40 /P ${permissions} /O ${hex(ownerKey)} /U ${hex(userKey)} >>`,
  ];
  return makePdf(objects, `/Encrypt 6 0 R /ID [${hex(fileId)} ${hex(fileId)}]`);
}
write('pdf-password.pdf', encryptedPdf());
console.log('done');
