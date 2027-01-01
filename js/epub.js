// Minimal first-party EPUB engine: zip reader, OPF/spine/nav parsing,
// and chapter HTML preparation for a sandboxed iframe.
// EPUB content is untrusted: scripts, event handlers, forms, embedded
// objects, and remote resources are stripped before rendering. The iframe
// also runs without allow-scripts, so stripped or not, book code cannot run.

const MAX_ENTRIES = 4000;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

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
  if (count > MAX_ENTRIES) throw new Error(`Archive has too many entries (${count}).`);
  let offset = view.getUint32(eocd + 16, true);
  const entries = new Map();
  const decoder = new TextDecoder();
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error('Corrupt zip central directory.');
    }
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    if (uncompressedSize > MAX_ENTRY_BYTES) {
      throw new Error(`Archive entry too large: ${name}`);
    }
    total += uncompressedSize;
    if (total > MAX_TOTAL_BYTES) throw new Error('Archive expands past the size limit.');
    if (!name.endsWith('/')) {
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
  if (entry.method === 0) return compressed.slice();
  if (entry.method === 8) {
    const stream = new Blob([compressed])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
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
export function sanitizeChapterHtml(html) {
  let blockedRemote = 0;
  let out = String(html || '');
  out = out.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<(iframe|object|embed|form|base|meta|link|title)\b[^>]*>/gi, '');
  out = out.replace(/<\/(iframe|object|form)\s*>/gi, '');
  out = out.replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '');
  out = out.replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '');
  out = out.replace(/\s(?:href|src|xlink:href)\s*=\s*"\s*javascript:[^"]*"/gi, '');
  out = out.replace(/\s(?:href|src|xlink:href)\s*=\s*'\s*javascript:[^']*'/gi, '');
  out = out.replace(
    /(<(?:img|image|audio|video|source|track)\b[^>]*?\s(?:src|href|xlink:href)\s*=\s*")\s*(?:https?:)?\/\/[^"]*(")/gi,
    (_, pre, post) => { blockedRemote += 1; return `${pre}${post} data-blocked-remote="1"`; },
  );
  out = out.replace(/url\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, () => {
    blockedRemote += 1;
    return 'none';
  });
  return { html: out, blockedRemote };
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
    for (const match of raw.matchAll(/<link\b[^>]*>/gi)) {
      const tag = match[0];
      if (!/rel="stylesheet"/i.test(tag)) continue;
      const href = resolvePath(baseDir, attr(tag, 'href'));
      const cssEntry = this.entries.get(href);
      if (!cssEntry) continue;
      const css = decoder.decode(await extractEntry(this.buffer, cssEntry));
      bookCss += sanitizeChapterHtml(css).html.replace(/@import[^;]+;/gi, '') + '\n';
    }
    const { html: cleanBody, blockedRemote } = sanitizeChapterHtml(extractBody(raw));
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
