// Minimal first-party EPUB engine: zip reader, OPF/spine/nav parsing,
// and chapter HTML preparation for a sandboxed iframe.
// EPUB content is untrusted: scripts, event handlers, forms, embedded
// objects, and remote resources are stripped before rendering. The iframe
// also runs without allow-scripts, so stripped or not, book code cannot run.

// Archive limits, enforced on declared sizes before extraction and on
// actual bytes during extraction (a header can lie). Documented in README.
export const ARCHIVE_LIMITS = {
  maxEntries: 4000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  // Deflate ratio cap for entries large enough for the ratio to mean
  // anything. Real book text and images stay far below this; zip bombs
  // run into the thousands.
  maxRatio: 100,
  ratioFloorBytes: 1024 * 1024,
};

export const DRM_EPUB_MESSAGE =
  'This EPUB is DRM locked (encrypted content). This reader handles ' +
  'DRM-free files only, so the book was not imported.';

function isUnsafeEntryName(name) {
  const normalized = String(name).replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return true;
  return normalized.split('/').some((part) => part === '..');
}

export function parseZipEntries(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file (no end of central directory).');
  const count = view.getUint16(eocd + 10, true);
  if (count > ARCHIVE_LIMITS.maxEntries) {
    throw new Error(`Archive has too many entries (${count}, limit ${ARCHIVE_LIMITS.maxEntries}).`);
  }
  let offset = view.getUint32(eocd + 16, true);
  const entries = new Map();
  const decoder = new TextDecoder();
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error('Corrupt zip central directory.');
    }
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    if (isUnsafeEntryName(name)) {
      throw new Error(`Archive entry name escapes the archive: ${name}`);
    }
    if (flags & 0x1) {
      throw new Error(`Archive entry is encrypted and cannot be read: ${name}`);
    }
    if (uncompressedSize > ARCHIVE_LIMITS.maxEntryBytes) {
      throw new Error(`Archive entry too large: ${name}`);
    }
    if (uncompressedSize > ARCHIVE_LIMITS.ratioFloorBytes &&
        compressedSize > 0 &&
        uncompressedSize / compressedSize > ARCHIVE_LIMITS.maxRatio) {
      throw new Error(`Archive entry expands at a suspicious ratio (possible zip bomb): ${name}`);
    }
    total += uncompressedSize;
    if (total > ARCHIVE_LIMITS.maxTotalBytes) {
      throw new Error('Archive expands past the size limit.');
    }
    if (!name.endsWith('/')) {
      if (entries.has(name)) {
        throw new Error(`Archive has duplicate entries for ${name}; refusing to guess which is real.`);
      }
      entries.set(name, { name, method, compressedSize, uncompressedSize, localOffset });
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export async function extractEntry(buffer, entry) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const off = entry.localOffset;
  if (view.getUint32(off, true) !== 0x04034b50) {
    throw new Error(`Corrupt local header for ${entry.name}`);
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const start = off + 30 + nameLen + extraLen;
  const compressed = bytes.subarray(start, start + entry.compressedSize);
  if (compressed.length !== entry.compressedSize) {
    throw new Error(`Truncated archive entry: ${entry.name}`);
  }
  if (entry.method === 0) {
    if (compressed.length !== entry.uncompressedSize) {
      throw new Error(`Archive entry size does not match its header: ${entry.name}`);
    }
    return compressed.slice();
  }
  if (entry.method === 8) {
    // Stream with a hard cap: the header sizes were checked, but a lying
    // header must not expand past the per-entry limit in memory.
    const stream = new Blob([compressed])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > ARCHIVE_LIMITS.maxEntryBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Archive entry expands past the size limit: ${entry.name}`);
      }
      chunks.push(value);
    }
    if (total !== entry.uncompressedSize) {
      throw new Error(`Archive entry size does not match its header: ${entry.name}`);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
    return out;
  }
  throw new Error(`Unsupported zip compression method ${entry.method} in ${entry.name}`);
}

export function resolvePath(baseDir, href) {
  const clean = decodeURIComponent(String(href || '').split('#')[0].split('?')[0]);
  if (!clean) return '';
  const parts = clean.startsWith('/') ? [] : baseDir.split('/').filter(Boolean);
  for (const part of clean.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

export function dirOf(path) {
  const idx = path.lastIndexOf('/');
  return idx < 0 ? '' : path.slice(0, idx);
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&');
}

function attr(tag, name) {
  const match = new RegExp(`${name}\\s*=\\s*"([^"]*)"|${name}\\s*=\\s*'([^']*)'`).exec(tag);
  return match ? decodeEntities(match[1] ?? match[2] ?? '') : '';
}

function tagText(xml, localName) {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${localName}>`,
  );
  const match = re.exec(xml);
  if (!match) return '';
  return decodeEntities(match[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function parseContainer(xml) {
  const match = /<rootfile\b[^>]*>/i.exec(xml);
  if (!match) throw new Error('EPUB container has no rootfile.');
  const fullPath = attr(match[0], 'full-path');
  if (!fullPath) throw new Error('EPUB rootfile has no full-path.');
  return fullPath;
}

export function parseOpf(xml, opfPath) {
  const baseDir = dirOf(opfPath);
  const metadata = {
    title: tagText(xml, 'title'),
    author: tagText(xml, 'creator'),
    language: tagText(xml, 'language'),
    identifier: tagText(xml, 'identifier'),
  };
  const fixedLayout = /rendition:layout[^<]*pre-paginated/i.test(xml) ||
    /<meta[^>]*property="rendition:layout"[^>]*>\s*pre-paginated/i.test(xml);
  const manifest = new Map();
  for (const match of xml.matchAll(/<item\b[^>]*>/gi)) {
    const tag = match[0];
    const id = attr(tag, 'id');
    const href = attr(tag, 'href');
    if (!id || !href) continue;
    manifest.set(id, {
      id,
      href: resolvePath(baseDir, href),
      mediaType: attr(tag, 'media-type'),
      properties: attr(tag, 'properties'),
    });
  }
  const spine = [];
  const spineBlock = /<spine\b[^>]*>([\s\S]*?)<\/spine>/i.exec(xml);
  const spineXml = spineBlock ? spineBlock[1] : xml;
  for (const match of spineXml.matchAll(/<itemref\b[^>]*>/gi)) {
    const idref = attr(match[0], 'idref');
    const item = manifest.get(idref);
    if (item) spine.push(item);
  }
  if (!spine.length) throw new Error('EPUB spine is empty.');
  let cover = null;
  for (const item of manifest.values()) {
    if (/(^|\s)cover-image(\s|$)/.test(item.properties)) { cover = item; break; }
  }
  if (!cover) {
    const metaCover = /<meta\b[^>]*name="cover"[^>]*>/i.exec(xml) ||
      /<meta\b[^>]*content="[^"]*"[^>]*name="cover"[^>]*>/i.exec(xml);
    if (metaCover) cover = manifest.get(attr(metaCover[0], 'content')) || null;
  }
  if (!cover) {
    // Common undeclared form: an image item whose id or filename says cover.
    for (const item of manifest.values()) {
      if (!item.mediaType.startsWith('image/')) continue;
      const base = item.href.split('/').pop().toLowerCase();
      if (item.id.toLowerCase() === 'cover' || /^cover\./.test(base)) { cover = item; break; }
    }
  }
  let navItem = null;
  let ncxItem = null;
  for (const item of manifest.values()) {
    if (/(^|\s)nav(\s|$)/.test(item.properties)) navItem = item;
    if (item.mediaType === 'application/x-dtbncx+xml') ncxItem = item;
  }
  return { metadata, manifest, spine, cover, navItem, ncxItem, fixedLayout };
}

export function parseNavToc(html, navPath) {
  const baseDir = dirOf(navPath);
  const toc = [];
  const navMatch = /<nav\b[^>]*(?:epub:type="toc"|type="toc")[^>]*>([\s\S]*?)<\/nav>/i.exec(html) ||
    /<nav\b[^>]*>([\s\S]*?)<\/nav>/i.exec(html);
  const scope = navMatch ? navMatch[1] : html;
  for (const match of scope.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const label = decodeEntities(match[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const href = resolvePath(baseDir, match[1]);
    if (label && href) toc.push({ label, href });
  }
  return toc;
}

export function parseNcxToc(xml, ncxPath) {
  const baseDir = dirOf(ncxPath);
  const toc = [];
  for (const match of xml.matchAll(/<navPoint\b[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content\b[^>]*src="([^"]*)"/gi)) {
    const label = decodeEntities(match[1]).replace(/\s+/g, ' ').trim();
    const href = resolvePath(baseDir, match[2]);
    if (label && href) toc.push({ label, href });
  }
  return toc;
}

// Strip anything that can run code, load remote content, or submit data.
// Returns the cleaned body HTML plus a count of blocked remote resources.
// Defense in depth: the reader iframe also runs without allow-scripts and
// the shell CSP blocks remote loads, so a sanitizer miss stays inert.
export function sanitizeChapterHtml(html) {
  let blockedRemote = 0;
  let out = String(html || '');
  // Elements that execute, embed, or navigate. Content included where the
  // element has a body; the rest are void or handled by the tag strip.
  out = out.replace(/<(script|iframe|object|form|template|noscript|foreignObject)\b[\s\S]*?<\/\1\s*>/gi, '');
  out = out.replace(/<\/?(embed|base|meta|link|title|frame|frameset|applet|animate|set)\b[^>]*>/gi, '');
  out = out.replace(/<\/(iframe|object|form|template|noscript)\s*>/gi, '');
  // Event handlers in every quoting form, including unquoted.
  out = out.replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '');
  out = out.replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '');
  out = out.replace(/\son[a-z]+\s*=\s*[^\s>"']+/gi, '');
  // Dangerous URL schemes in any URL-bearing attribute, any quoting.
  const urlAttrs = 'href|src|xlink:href|action|formaction|cite|poster|background|data|ping|manifest';
  const badScheme = '(?:javascript|vbscript|data\\s*:\\s*(?:text/html|application/xhtml))';
  out = out.replace(new RegExp(`\\s(?:${urlAttrs})\\s*=\\s*"\\s*${badScheme}[^"]*"`, 'gi'), '');
  out = out.replace(new RegExp(`\\s(?:${urlAttrs})\\s*=\\s*'\\s*${badScheme}[^']*'`, 'gi'), '');
  out = out.replace(new RegExp(`\\s(?:${urlAttrs})\\s*=\\s*${badScheme}[^\\s>"']*`, 'gi'), '');
  // srcset can smuggle remote candidates past a src check.
  out = out.replace(/\ssrcset\s*=\s*"[^"]*"/gi, (m) => {
    if (/(?:https?:)?\/\//i.test(m)) blockedRemote += 1;
    return '';
  });
  out = out.replace(/\ssrcset\s*=\s*'[^']*'/gi, (m) => {
    if (/(?:https?:)?\/\//i.test(m)) blockedRemote += 1;
    return '';
  });
  // Remote media sources, quoted or not.
  out = out.replace(
    /(<(?:img|image|audio|video|source|track|input)\b[^>]*?\s(?:src|href|xlink:href|poster)\s*=\s*")\s*(?:https?:)?\/\/[^"]*(")/gi,
    (_, pre, post) => { blockedRemote += 1; return `${pre}${post} data-blocked-remote="1"`; },
  );
  out = out.replace(
    /(<(?:img|image|audio|video|source|track|input)\b[^>]*?\s(?:src|href|xlink:href|poster)\s*=\s*')\s*(?:https?:)?\/\/[^']*(')/gi,
    (_, pre, post) => { blockedRemote += 1; return `${pre}${post} data-blocked-remote="1"`; },
  );
  out = out.replace(/url\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, () => {
    blockedRemote += 1;
    return 'none';
  });
  return { html: out, blockedRemote };
}

// Book stylesheets are inlined into a <style> element, so they get their
// own pass: no imports, no remote urls, no legacy script vectors, and no
// breaking out of the style element.
export function sanitizeCss(css) {
  let blockedRemote = 0;
  let out = String(css || '');
  out = out.replace(/<\/style/gi, '<\\/style');
  out = out.replace(/<\/?script\b[^>]*>/gi, '');
  out = out.replace(/<!--/g, '');
  out = out.replace(/@import[^;]+;/gi, () => { blockedRemote += 1; return ''; });
  out = out.replace(/url\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, () => {
    blockedRemote += 1;
    return 'none';
  });
  out = out.replace(/url\(\s*['"]?\s*(?:javascript|data\s*:\s*text\/html)[^)]*\)/gi, 'none');
  out = out.replace(/expression\s*\([^)]*\)/gi, 'none');
  out = out.replace(/(?:behavior|-moz-binding)\s*:[^;]+;?/gi, '');
  return { css: out, blockedRemote };
}

// Font obfuscation (IDPF/Adobe) also uses encryption.xml and is not DRM;
// encrypted content items are. Returns true only for the DRM case.
export function hasDrmEncryption(encryptionXml) {
  const xml = String(encryptionXml || '');
  if (!/EncryptedData/i.test(xml)) return false;
  const fontAlgorithms = /http:\/\/www\.idpf\.org\/2008\/embedding|http:\/\/ns\.adobe\.com\/pdf\/enc#RC/i;
  for (const block of xml.matchAll(/<[^>]*EncryptedData\b[\s\S]*?<\/[^>]*EncryptedData\s*>/gi)) {
    const algorithm = /EncryptionMethod[^>]*Algorithm="([^"]*)"/i.exec(block[0]);
    const uri = /CipherReference[^>]*URI="([^"]*)"/i.exec(block[0]);
    const isFont = (algorithm && fontAlgorithms.test(algorithm[1])) ||
      (uri && /\.(ttf|otf|woff2?|eot)$/i.test(uri[1].split('#')[0]));
    if (!isFont) return true;
  }
  return false;
}

export function htmlToText(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script\b[\s\S]*?<\/script\s*>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style\s*>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/\s+/g, ' ').trim();
}

export function extractBody(html) {
  const match = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(html);
  return match ? match[1] : String(html || '');
}

export class EpubBook {
  constructor(buffer, entries, opf, toc) {
    this.buffer = buffer;
    this.entries = entries;
    this.metadata = opf.metadata;
    this.spine = opf.spine;
    this.coverItem = opf.cover;
    this.fixedLayout = opf.fixedLayout;
    this.toc = toc;
    this.blobUrls = [];
  }

  static async open(buffer) {
    const entries = parseZipEntries(buffer);
    const encryptionEntry = entries.get('META-INF/encryption.xml');
    if (encryptionEntry) {
      const encryptionXml = new TextDecoder()
        .decode(await extractEntry(buffer, encryptionEntry));
      if (hasDrmEncryption(encryptionXml)) throw new Error(DRM_EPUB_MESSAGE);
    }
    const containerEntry = entries.get('META-INF/container.xml');
    if (!containerEntry) throw new Error('Not an EPUB: META-INF/container.xml is missing.');
    const decoder = new TextDecoder();
    const containerXml = decoder.decode(await extractEntry(buffer, containerEntry));
    const opfPath = parseContainer(containerXml);
    const opfEntry = entries.get(opfPath);
    if (!opfEntry) throw new Error(`EPUB package document missing: ${opfPath}`);
    const opfXml = decoder.decode(await extractEntry(buffer, opfEntry));
    const opf = parseOpf(opfXml, opfPath);
    let toc = [];
    try {
      if (opf.navItem && entries.has(opf.navItem.href)) {
        const navHtml = decoder.decode(await extractEntry(buffer, entries.get(opf.navItem.href)));
        toc = parseNavToc(navHtml, opf.navItem.href);
      } else if (opf.ncxItem && entries.has(opf.ncxItem.href)) {
        const ncxXml = decoder.decode(await extractEntry(buffer, entries.get(opf.ncxItem.href)));
        toc = parseNcxToc(ncxXml, opf.ncxItem.href);
      }
    } catch {
      toc = [];
    }
    if (!toc.length) {
      toc = opf.spine.map((item, i) => ({ label: `Section ${i + 1}`, href: item.href }));
    }
    return new EpubBook(buffer, entries, opf, toc);
  }

  async coverBytes() {
    if (!this.coverItem) return null;
    const entry = this.entries.get(this.coverItem.href);
    if (!entry) return null;
    const bytes = await extractEntry(this.buffer, entry);
    return { bytes, mediaType: this.coverItem.mediaType || 'image/jpeg' };
  }

  spineIndexForHref(href) {
    const clean = String(href || '').split('#')[0];
    const idx = this.spine.findIndex((item) => item.href === clean);
    return idx >= 0 ? idx : 0;
  }

  async chapterDocument(index, themeCss) {
    const item = this.spine[index];
    if (!item) throw new Error(`No spine item at index ${index}.`);
    const entry = this.entries.get(item.href);
    if (!entry) throw new Error(`Chapter file missing from archive: ${item.href}`);
    const decoder = new TextDecoder();
    const raw = decoder.decode(await extractEntry(this.buffer, entry));
    const baseDir = dirOf(item.href);
    // Inline local stylesheets, dropping remote references inside them.
    let bookCss = '';
    let blockedCss = 0;
    for (const match of raw.matchAll(/<link\b[^>]*>/gi)) {
      const tag = match[0];
      if (!/rel="stylesheet"/i.test(tag)) continue;
      const href = resolvePath(baseDir, attr(tag, 'href'));
      const cssEntry = this.entries.get(href);
      if (!cssEntry) continue;
      const css = decoder.decode(await extractEntry(this.buffer, cssEntry));
      const cleaned = sanitizeCss(css);
      blockedCss += cleaned.blockedRemote;
      bookCss += cleaned.css + '\n';
    }
    const { html: cleanBody, blockedRemote: blockedBody } =
      sanitizeChapterHtml(extractBody(raw));
    const blockedRemote = blockedBody + blockedCss;
    // Rewrite local image sources to blob URLs from the archive.
    let body = cleanBody;
    const imgRefs = [...body.matchAll(/(<img\b[^>]*?\ssrc=")([^"]*)(")/gi)];
    for (const ref of imgRefs) {
      const src = ref[2];
      if (!src || src.startsWith('data:') || src.startsWith('blob:')) continue;
      const path = resolvePath(baseDir, src);
      const imgEntry = this.entries.get(path);
      if (!imgEntry) continue;
      const bytes = await extractEntry(this.buffer, imgEntry);
      const ext = path.split('.').pop().toLowerCase();
      const type = ext === 'png' ? 'image/png'
        : ext === 'gif' ? 'image/gif'
          : ext === 'svg' ? 'image/svg+xml'
            : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      this.blobUrls.push(url);
      body = body.split(ref[0]).join(`${ref[1]}${url}${ref[3]}`);
    }
    const doc = '<!doctype html><html><head><meta charset="utf-8">' +
      `<style>${themeCss}\n${bookCss}</style></head><body>${body}</body></html>`;
    return { doc, blockedRemote, href: item.href };
  }

  async chapterText(index) {
    const item = this.spine[index];
    if (!item) return '';
    const entry = this.entries.get(item.href);
    if (!entry) return '';
    const raw = new TextDecoder().decode(await extractEntry(this.buffer, entry));
    return htmlToText(extractBody(raw));
  }

  async textSections() {
    const labels = new Map();
    for (const entry of this.toc) {
      const index = this.spineIndexForHref(entry.href);
      if (!labels.has(index)) labels.set(index, entry.label);
    }
    const sections = [];
    for (let index = 0; index < this.spine.length; index += 1) {
      sections.push({
        label: labels.get(index) || `Section ${index + 1}`,
        href: this.spine[index].href,
        spineIndex: index,
        page: null,
        text: await this.chapterText(index),
      });
    }
    return sections;
  }

  revokeBlobs() {
    for (const url of this.blobUrls) URL.revokeObjectURL(url);
    this.blobUrls = [];
  }
}
