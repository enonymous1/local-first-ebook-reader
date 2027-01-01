// Pure model logic: identity, import decisions, metadata overlay, progress.
// No DOM, no storage. Unit tested in tests/model.test.mjs.

export const APP_VERSION = '0.5.0';

export async function sha256Hex(buffer) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function classifyFile(name, type = '') {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.epub') || type === 'application/epub+zip') return 'epub';
  if (lower.endsWith('.pdf') || type === 'application/pdf') return 'pdf';
  if (lower.endsWith('.cbz')) return 'cbz';
  return 'other';
}

// Identity is the content hash. A known hash is always a no-op import,
// whatever filename it arrives under, and existing state is preserved.
export function importDecision(existingRecord, sha256) {
  if (existingRecord && existingRecord.sha256 === sha256) return 'duplicate';
  return 'new';
}

export function cleanText(value, max = 300) {
  if (value == null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

// Display metadata: hand-edited overlay wins, then embedded EPUB metadata,
// then the filename, labeled so the fallback is never silent.
export function displayMetadata(record, overlay) {
  const o = overlay || {};
  const title = cleanText(o.title) || cleanText(record.title);
  const author = cleanText(o.author) || cleanText(record.author);
  return {
    title: title || cleanText(record.filename) || 'Untitled',
    titleSource: cleanText(o.title)
      ? 'edited'
      : cleanText(record.title)
        ? 'metadata'
        : 'filename',
    author: author || 'Unknown author',
    authorSource: cleanText(o.author)
      ? 'edited'
      : cleanText(record.author)
        ? 'metadata'
        : 'unknown',
    series: cleanText(o.series),
  };
}

// Overlay edits are the only writer of the overlay. Imports never call this,
// so a reimport cannot overwrite hand-typed title, author, or series.
export function applyOverlayEdit(overlay, edits, nowIso, deviceLabel = '') {
  const next = { ...(overlay || {}), fieldMeta: { ...(overlay?.fieldMeta || {}) } };
  for (const field of ['title', 'author', 'series']) {
    if (field in edits) {
      const value = cleanText(edits[field]);
      if (value) next[field] = value;
      else delete next[field];
      // Per-field stamps let sync merge title, author, and series
      // independently, including a deliberate clear on one device.
      next.fieldMeta[field] = {
        updatedAt: nowIso,
        deviceLabel: cleanText(deviceLabel, 80) || next.deviceLabel || 'this device',
        deleted: !value,
      };
    }
  }
  next.updatedAt = nowIso;
  if (deviceLabel) next.deviceLabel = cleanText(deviceLabel, 80);
  return next;
}

export function progressRecord({
  book,
  format = 'epub',
  href,
  spineIndex,
  fraction,
  spineCount,
  page,
  pageCount,
  deviceLabel,
  nowIso,
}) {
  if (!/^[0-9a-f]{64}$/.test(book || '')) throw new Error('progress: bad book hash');
  const cleanFormat = ['epub', 'pdf', 'cbz'].includes(format) ? format : 'epub';
  const count = Math.max(1, Math.floor(spineCount || pageCount) || 1);
  const rawIndex = spineIndex == null && page != null ? Number(page) - 1 : spineIndex;
  const index = Math.min(count - 1, Math.max(0, Math.floor(rawIndex) || 0));
  const frac = Math.min(1, Math.max(0, Number(fraction) || 0));
  return {
    book,
    format: cleanFormat,
    href: cleanText(href, 500),
    spineIndex: index,
    page: index + 1,
    pageCount: count,
    fraction: frac,
    progression: Math.min(1, (index + frac) / count),
    deviceLabel: cleanText(deviceLabel, 80) || 'this device',
    updatedAt: nowIso,
  };
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['kB', 'MB', 'GB'];
  let value = n / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i];
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

export function percentLabel(progression) {
  const pct = Math.round(Math.min(1, Math.max(0, Number(progression) || 0)) * 100);
  return `${pct}%`;
}

// ---------- Reader settings (v0.1.1) ----------
// Per-book settings merge over a global default, which merges over these
// built-in defaults. Unknown or invalid fields fall back cleanly, so an
// existing library with no settings records opens with sane values.
// pageTheme 'auto' follows the app Light/Dark/Auto mode; sepia is a reader
// page theme only, not a fourth app theme.
export const READER_SETTING_DEFAULTS = Object.freeze({
  fontScale: 1,
  fontFamily: 'book', // book | serif | sans
  lineHeight: 1.6,
  margins: 'normal', // narrow | normal | wide
  alignment: 'book', // book | left | justify
  pageTheme: 'auto', // auto | light | sepia | dark
  pdfZoomMode: 'fit-width', // fit-width | fit-page | custom
  pdfScale: 1,
  cbzSpread: 'auto', // auto | single | spread
});

const SETTING_CHOICES = {
  fontFamily: ['book', 'serif', 'sans'],
  margins: ['narrow', 'normal', 'wide'],
  alignment: ['book', 'left', 'justify'],
  pageTheme: ['auto', 'light', 'sepia', 'dark'],
  pdfZoomMode: ['fit-width', 'fit-page', 'custom'],
  cbzSpread: ['auto', 'single', 'spread'],
};

export function sanitizeReaderSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const scale = Number(raw.fontScale);
  if (Number.isFinite(scale)) out.fontScale = Math.min(1.8, Math.max(0.7, scale));
  const lh = Number(raw.lineHeight);
  if (Number.isFinite(lh)) out.lineHeight = Math.min(2.2, Math.max(1.2, lh));
  const pdfScale = Number(raw.pdfScale);
  if (Number.isFinite(pdfScale)) out.pdfScale = Math.min(4, Math.max(0.25, pdfScale));
  for (const [field, choices] of Object.entries(SETTING_CHOICES)) {
    if (choices.includes(raw[field])) out[field] = raw[field];
  }
  return out;
}

export function mergeReaderSettings(globalDefault, perBook) {
  return {
    ...READER_SETTING_DEFAULTS,
    ...sanitizeReaderSettings(globalDefault),
    ...sanitizeReaderSettings(perBook),
  };
}

// ---------- Progress slider math (v0.1.1) ----------
// Progression is (spineIndex + fraction) / spineCount, the same shape
// progressRecord stores. The slider works in whole-book progression and
// converts back to a spine position on release.
export function progressionToPosition(progression, spineCount) {
  const count = Math.max(1, Math.floor(spineCount) || 1);
  const p = Math.min(1, Math.max(0, Number(progression) || 0));
  if (p >= 1) return { spineIndex: count - 1, fraction: 1 };
  const total = p * count;
  const spineIndex = Math.min(count - 1, Math.floor(total));
  return { spineIndex, fraction: total - spineIndex };
}

export function chapterTicks(tocSpineIndices, spineCount) {
  const count = Math.max(1, Math.floor(spineCount) || 1);
  const seen = new Set();
  const ticks = [];
  for (const raw of tocSpineIndices || []) {
    const index = Math.floor(raw);
    if (!Number.isFinite(index) || index < 0 || index >= count || seen.has(index)) continue;
    seen.add(index);
    ticks.push({ spineIndex: index, percent: (index / count) * 100 });
  }
  return ticks.sort((a, b) => a.spineIndex - b.spineIndex);
}

// Chapter label for a spine position: the last contents entry at or before
// it, or a plain section label when the contents do not cover it.
export function chapterLabelFor(tocEntries, spineIndex) {
  let label = '';
  for (const entry of tocEntries || []) {
    if (entry.spineIndex <= spineIndex) label = entry.label;
    else break;
  }
  return label || `Section ${spineIndex + 1}`;
}

// ---------- Placeholder covers (v0.1.1) ----------
// Deterministic palette pick from the title, so a coverless book always
// gets the same typeset placeholder. Hues stay in the warm paper family.
export function placeholderCover(title, author) {
  const cleanTitle = cleanText(title) || 'Untitled';
  let hash = 0;
  for (const ch of cleanTitle) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const hues = [32, 18, 45, 95, 160, 205, 265, 335];
  return {
    title: cleanTitle,
    author: cleanText(author),
    hue: hues[hash % hues.length],
  };
}

// ---------- Import toast model (v0.1.1) ----------
// Results are {kind, message} with kind imported, duplicate, refused, or
// error. Any refused or error result makes the toast sticky; a clean run
// auto-dismisses. Details always carry the full per-file report.
export function importToastModel(results) {
  const list = Array.isArray(results) ? results : [];
  const count = (kind) => list.filter((r) => r.kind === kind).length;
  const imported = count('imported');
  const duplicates = count('duplicate');
  const refused = count('refused');
  const errors = count('error');
  const parts = [];
  if (imported) parts.push(`${imported} imported`);
  if (duplicates) parts.push(`${duplicates} already in library`);
  if (refused) parts.push(`${refused} not imported`);
  if (errors) parts.push(`${errors} failed`);
  return {
    summary: parts.length ? `Import finished: ${parts.join(', ')}.` : 'Nothing to import.',
    sticky: refused > 0 || errors > 0 || duplicates > 0,
    details: list.map((r) => r.message),
    // Duplicates carry an Open action so the report can take the reader
    // straight to the existing copy instead of only naming it.
    actions: list
      .filter((r) => r.kind === 'duplicate' && r.sha256)
      .map((r) => ({ label: `Open "${r.title || 'existing book'}"`, sha256: r.sha256 })),
  };
}

// ---------- Annotations, search, export, and merge (v0.2) ----------
// One record shape covers EPUB, PDF, and CBZ. Anchors are redundant:
// location fields get the reader close, quote plus context repairs the
// exact spot, and progression is the last resort. Records that cannot be
// matched stay in the library and surface in the repair list.
export const ANNOTATION_COLORS = Object.freeze([
  { id: 'yellow', label: 'Yellow' },
  { id: 'green', label: 'Green' },
  { id: 'blue', label: 'Blue' },
  { id: 'pink', label: 'Pink' },
  { id: 'orange', label: 'Orange' },
]);

const HASH_RE = /^[0-9a-f]{64}$/;
const ANNOTATION_KINDS = ['highlight', 'note', 'bookmark'];

function clamp01(value) {
  return Math.min(1, Math.max(0, Number(value) || 0));
}

function cleanRects(rects) {
  if (!Array.isArray(rects)) return [];
  return rects.slice(0, 80).map((rect) => {
    const values = Array.isArray(rect) ? rect : [rect?.x, rect?.y, rect?.w, rect?.h];
    return values.slice(0, 4).map((value) => clamp01(value));
  }).filter((rect) => rect.length === 4 && rect[2] > 0 && rect[3] > 0);
}

export function sanitizeAnnotation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const book = String(raw.book || '').replace(/^sha256:/, '');
  if (!HASH_RE.test(book)) return null;
  const kind = ANNOTATION_KINDS.includes(raw.kind) ? raw.kind : 'highlight';
  const anchor = raw.anchor && typeof raw.anchor === 'object' ? raw.anchor : {};
  const pdf = anchor.pdf && typeof anchor.pdf === 'object' ? anchor.pdf : null;
  const colorIds = ANNOTATION_COLORS.map((color) => color.id);
  const created = cleanText(raw.created, 40) || new Date(0).toISOString();
  const updated = cleanText(raw.updated, 40) || created;
  return {
    id: cleanText(raw.id, 100) || `${book.slice(0, 12)}-${created}`,
    book,
    kind,
    quote: cleanText(raw.quote, 4000),
    prefix: cleanText(raw.prefix, 200),
    suffix: cleanText(raw.suffix, 200),
    anchor: {
      format: ['epub', 'pdf', 'cbz'].includes(anchor.format) ? anchor.format : 'epub',
      href: cleanText(anchor.href, 500),
      spineIndex: Math.max(0, Math.floor(anchor.spineIndex) || 0),
      fraction: clamp01(anchor.fraction),
      progression: clamp01(anchor.progression),
      chapter: cleanText(anchor.chapter, 300),
      pdf: pdf ? {
        page: Math.max(1, Math.floor(pdf.page) || 1),
        rects: cleanRects(pdf.rects),
      } : null,
      page: Math.max(1, Math.floor(anchor.page) || 1),
      rects: cleanRects(anchor.rects),
    },
    note: cleanText(raw.note, 4000),
    color: colorIds.includes(raw.color) ? raw.color : 'yellow',
    created,
    updated,
    deviceLabel: cleanText(raw.deviceLabel, 80) || 'this device',
  };
}

export function createAnnotation({
  id, book, kind = 'highlight', quote = '', prefix = '', suffix = '',
  anchor = {}, note = '', color = 'yellow', nowIso, deviceLabel = '',
}) {
  const record = sanitizeAnnotation({
    id: id || globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    book, kind, quote, prefix, suffix, anchor, note, color,
    created: nowIso, updated: nowIso, deviceLabel,
  });
  if (!record) throw new Error('annotation: bad book hash');
  return record;
}

export function annotationContext(text, quote) {
  const haystack = String(text || '').replace(/\s+/g, ' ');
  const needle = String(quote || '').replace(/\s+/g, ' ').trim();
  const index = needle ? haystack.indexOf(needle) : -1;
  if (index < 0) return { prefix: '', suffix: '' };
  return {
    prefix: haystack.slice(Math.max(0, index - 32), index),
    suffix: haystack.slice(index + needle.length, index + needle.length + 32),
  };
}

export function normalizeSearchText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

// Sections are {label, href, spineIndex, page, text}. Search is literal and
// case-insensitive, with snippets sized for a side panel.
export function searchSections(sections, query, limit = 100) {
  const needle = normalizeSearchText(query).toLowerCase();
  if (!needle) return [];
  const results = [];
  for (const section of sections || []) {
    const text = normalizeSearchText(section.text);
    const lower = text.toLowerCase();
    let from = 0;
    while (results.length < limit) {
      const index = lower.indexOf(needle, from);
      if (index < 0) break;
      const start = Math.max(0, index - 70);
      const end = Math.min(text.length, index + needle.length + 90);
      results.push({
        label: section.label || (section.page ? `Page ${section.page}` : 'Section'),
        href: section.href || '',
        spineIndex: section.spineIndex ?? null,
        page: section.page ?? null,
        index,
        fraction: text.length ? index / text.length : 0,
        snippet: `${start ? '...' : ''}${text.slice(start, end)}${end < text.length ? '...' : ''}`,
        quote: text.slice(index, index + needle.length),
      });
      from = index + Math.max(1, needle.length);
    }
    if (results.length >= limit) break;
  }
  return results;
}

export function libraryView(books, overlays, progress, {
  filter = '', sort = 'recent', status = 'all',
} = {}) {
  const overlayMap = overlays instanceof Map ? overlays : new Map((overlays || []).map((o) => [o.sha256, o]));
  const progressMap = progress instanceof Map ? progress : new Map((progress || []).map((p) => [p.book, p]));
  const needle = String(filter || '').trim().toLowerCase();
  const rows = (books || []).map((record) => ({
    record,
    meta: displayMetadata(record, overlayMap.get(record.sha256)),
    progress: progressMap.get(record.sha256) || null,
  })).filter(({ record, meta, progress: item }) => {
    const progression = item?.progression || 0;
    if (status === 'remote' && record.storage !== 'state-only') return false;
    if (status === 'reading' && !(progression > 0 && progression < 0.995)) return false;
    if (status === 'finished' && progression < 0.995) return false;
    if (status === 'unread' && progression > 0) return false;
    return !needle || `${meta.title} ${meta.author} ${meta.series}`.toLowerCase().includes(needle);
  });
  const byText = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  rows.sort((a, b) => {
    if (sort === 'title') return byText(a.meta.title, b.meta.title);
    if (sort === 'author') return byText(a.meta.author, b.meta.author) || byText(a.meta.title, b.meta.title);
    if (sort === 'progress') return (b.progress?.progression || 0) - (a.progress?.progression || 0);
    const aTime = a.progress?.updatedAt || a.record.addedAt || '';
    const bTime = b.progress?.updatedAt || b.record.addedAt || '';
    return bTime.localeCompare(aTime);
  });
  return rows;
}

export function continueReading(books, overlays, progress, limit = 8) {
  // State-only books keep their progress in the grid, but they cannot be
  // continued until the file is imported on this device.
  return libraryView(books, overlays, progress, { sort: 'recent', status: 'reading' })
    .filter((row) => row.record.storage !== 'state-only')
    .slice(0, limit);
}

export function storageImportWarning(totalBytes, health) {
  const total = Math.max(0, Number(totalBytes) || 0);
  if (!health || health.quota == null || health.usage == null) {
    return { level: 'unknown', message: 'Storage quota is not reported by this browser.' };
  }
  const available = Math.max(0, health.quota - health.usage);
  if (total > available) {
    return {
      level: 'blocked',
      available,
      message: `Not enough browser storage: ${formatBytes(total)} selected, ${formatBytes(available)} available.`,
    };
  }
  if (total > available * 0.8) {
    return {
      level: 'warning',
      available,
      message: `This import uses most of the remaining browser storage (${formatBytes(total)} of ${formatBytes(available)} available).`,
    };
  }
  return { level: 'ok', available, message: '' };
}

function publicBook(record, overlay) {
  const meta = displayMetadata(record, overlay);
  return {
    sha256: record.sha256,
    format: record.format || 'epub',
    filename: record.filename || '',
    title: meta.title,
    author: meta.author,
    size: record.size || 0,
  };
}

export function exportState({
  books = [], overlays = [], progress = [], annotations = [], settings = [],
  exportedAt,
} = {}) {
  const overlayMap = new Map(overlays.map((o) => [o.sha256, o]));
  return {
    schema: 'local-first-ebook-reader-state',
    schemaVersion: 1,
    appVersion: APP_VERSION,
    exportedAt,
    books: books.map((book) => publicBook(book, overlayMap.get(book.sha256))),
    overlays: overlays.map((overlay) => ({ ...overlay })),
    progress: progress.map((item) => ({ ...item })),
    annotations: annotations.map(sanitizeAnnotation).filter(Boolean),
    settings: settings.map((item) => ({ ...item })),
  };
}

function markdownEscape(text) {
  return String(text || '').replace(/\r\n/g, '\n').trim();
}

export function annotationsMarkdown({ books = [], overlays = [], progress = [], annotations = [] }) {
  const overlayMap = new Map(overlays.map((o) => [o.sha256, o]));
  const progressMap = new Map(progress.map((p) => [p.book, p]));
  const byBook = new Map();
  for (const raw of annotations) {
    const annotation = sanitizeAnnotation(raw);
    if (!annotation) continue;
    if (!byBook.has(annotation.book)) byBook.set(annotation.book, []);
    byBook.get(annotation.book).push(annotation);
  }
  const lines = ['# Reading notes', ''];
  const bookMap = new Map(books.map((book) => [book.sha256, book]));
  const hashes = [...new Set([...bookMap.keys(), ...byBook.keys()])];
  let wroteBook = false;
  for (const hash of hashes) {
    const record = bookMap.get(hash) || { sha256: hash, title: '', author: '', filename: hash };
    const meta = displayMetadata(record, overlayMap.get(hash));
    const items = (byBook.get(hash) || []).sort((a, b) =>
      (a.anchor.progression - b.anchor.progression) || a.created.localeCompare(b.created));
    const itemProgress = progressMap.get(hash);
    if (!items.length && !itemProgress) continue;
    wroteBook = true;
    lines.push(`## ${markdownEscape(meta.title)}`, '');
    lines.push(`Author: ${markdownEscape(meta.author)}`, '');
    lines.push(`Book SHA-256: \`${hash}\``, '');
    if (itemProgress) {
      const place = itemProgress.format === 'epub'
        ? `${percentLabel(itemProgress.progression)} through the book`
        : `Page ${itemProgress.page || itemProgress.spineIndex + 1} of ${itemProgress.pageCount || 'unknown'} (${percentLabel(itemProgress.progression)})`;
      lines.push(`Progress: ${place}`, '');
    }
    for (const item of items) {
      const chapter = item.anchor.chapter || (item.anchor.pdf ? `Page ${item.anchor.pdf.page}` : `Page ${item.anchor.page}`);
      const place = item.anchor.pdf
        ? `Page ${item.anchor.pdf.page}`
        : `${percentLabel(item.anchor.progression)}`;
      lines.push(`### ${item.kind[0].toUpperCase()}${item.kind.slice(1)}: ${markdownEscape(chapter)}`, '');
      if (item.quote) lines.push(`> ${markdownEscape(item.quote).replace(/\n/g, '\n> ')}`, '');
      if (item.note) lines.push(markdownEscape(item.note), '');
      lines.push(`Location: ${place}. Color: ${item.color}.`, '');
    }
  }
  if (!wroteBook) lines.push('No annotations or progress exported.', '');
  return `${lines.join('\n').trim()}\n`;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeKeyed(existing, incoming, keyOf, decide, report, label) {
  const merged = new Map((existing || []).map((item) => [keyOf(item), item]));
  for (const item of incoming || []) {
    const key = keyOf(item);
    if (!key) {
      report.skipped += 1;
      report.conflicts.push(`${label}: skipped a record without a valid key.`);
      continue;
    }
    if (!merged.has(key)) {
      merged.set(key, item);
      report.added += 1;
      continue;
    }
    const current = merged.get(key);
    if (sameJson(current, item)) {
      report.skipped += 1;
      continue;
    }
    const decision = decide(current, item, key);
    if (decision === 'update') {
      merged.set(key, item);
      report.updated += 1;
    } else if (decision === 'conflict') {
      report.skipped += 1;
      report.conflicts.push(`${label} ${key}: kept existing value because the imported value conflicts.`);
    } else {
      report.skipped += 1;
    }
  }
  return [...merged.values()];
}

// Merge imported state without letting it overwrite hand-typed overlays.
// Newer progress and annotations win. Equal-time differences are named as
// conflicts and the existing value stays.
export function mergeImportedState(existing, incoming) {
  const report = { added: 0, updated: 0, skipped: 0, conflicts: [] };
  const cleanIncomingAnnotations = (incoming?.annotations || [])
    .map(sanitizeAnnotation).filter(Boolean);
  const invalidAnnotations = (incoming?.annotations || []).length - cleanIncomingAnnotations.length;
  if (invalidAnnotations > 0) {
    report.skipped += invalidAnnotations;
    report.conflicts.push(`annotations: skipped ${invalidAnnotations} invalid record(s).`);
  }
  const annotations = mergeKeyed(
    (existing?.annotations || []).map(sanitizeAnnotation).filter(Boolean),
    cleanIncomingAnnotations,
    (item) => item.id,
    (current, item) => {
      if (item.updated > current.updated) return 'update';
      if (item.updated === current.updated) return 'conflict';
      return 'skip';
    },
    report,
    'annotation',
  );
  const progress = mergeKeyed(
    existing?.progress || [], incoming?.progress || [], (item) => item.book,
    (current, item) => {
      if ((item.updatedAt || '') > (current.updatedAt || '')) return 'update';
      if ((item.updatedAt || '') === (current.updatedAt || '')) return 'conflict';
      return 'skip';
    },
    report,
    'progress',
  );
  const overlays = mergeKeyed(
    existing?.overlays || [], incoming?.overlays || [], (item) => item.sha256,
    () => 'conflict', report, 'metadata overlay',
  );
  const settings = mergeKeyed(
    existing?.settings || [], incoming?.settings || [], (item) => item.sha256,
    () => 'conflict', report, 'reader settings',
  );
  return { state: { annotations, progress, overlays, settings }, report };
}

export function databaseMigrationPlan(oldVersion) {
  const stores = [];
  if (oldVersion < 1) stores.push('books', 'overlays', 'progress', 'blobs');
  if (oldVersion < 2) stores.push('settings');
  if (oldVersion < 3) stores.push('annotations', 'searchIndex');
  if (oldVersion < 4) stores.push('inbox', 'handles');
  if (oldVersion < 5) stores.push('tombstones', 'syncMeta');
  return stores;
}

// ---------- Repair re-anchor (v0.3) ----------
// Find a quote in the search sections. Exact normalized match first, then
// a prefix-context match, so a highlight whose anchor drifted (different
// edition, moved chapter) can be re-anchored by its own words. Returns
// null when the words are not in this copy; the annotation stays in the
// repair list, never silently moved or dropped.
export function findQuoteAnchor(sections, annotation) {
  const quote = normalizeSearchText(annotation?.quote).toLowerCase();
  if (!quote || !Array.isArray(sections) || !sections.length) return null;
  const prefix = normalizeSearchText(annotation?.prefix).toLowerCase();
  const suffix = normalizeSearchText(annotation?.suffix).toLowerCase();
  let fallback = null;
  for (const [index, section] of sections.entries()) {
    const text = normalizeSearchText(section.text).toLowerCase();
    const at = text.indexOf(quote);
    if (at < 0) continue;
    const candidate = {
      spineIndex: section.spineIndex ?? index,
      page: section.page ?? (section.spineIndex ?? index) + 1,
      href: section.href || '',
      chapter: section.label || '',
      fraction: text.length ? at / text.length : 0,
      progression: sections.length ? ((section.spineIndex ?? index) + (text.length ? at / text.length : 0)) / sections.length : 0,
    };
    const before = text.slice(Math.max(0, at - 64), at);
    const after = text.slice(at + quote.length, at + quote.length + 64);
    const contextMatches = (!prefix || before.endsWith(prefix.slice(-32))) &&
      (!suffix || after.startsWith(suffix.slice(0, 32)));
    if (contextMatches) return candidate;
    if (!fallback) fallback = candidate;
  }
  return fallback;
}

export function annotationNeedsRepair(annotation, sections, unitTotal) {
  if (!annotation) return false;
  if (annotation.kind === 'bookmark') {
    return annotation.anchor.spineIndex >= Math.max(1, unitTotal || 1);
  }
  if (!annotation.quote || !Array.isArray(sections) || !sections.length) return false;
  const quote = normalizeSearchText(annotation.quote).toLowerCase();
  const anchored = sections[annotation.anchor.spineIndex];
  if (!anchored) return true;
  return !normalizeSearchText(anchored.text).toLowerCase().includes(quote);
}
