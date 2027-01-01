// Pure model logic: identity, import decisions, metadata overlay, progress.
// No DOM, no storage. Unit tested in tests/model.test.mjs.

export const APP_VERSION = '0.1.1';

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
  if (lower.endsWith('.cbz') || lower.endsWith('.cbr')) return 'cbz';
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
export function applyOverlayEdit(overlay, edits, nowIso) {
  const next = { ...(overlay || {}) };
  for (const field of ['title', 'author', 'series']) {
    if (field in edits) {
      const value = cleanText(edits[field]);
      if (value) next[field] = value;
      else delete next[field];
    }
  }
  next.updatedAt = nowIso;
  return next;
}

export function progressRecord({
  book,
  href,
  spineIndex,
  fraction,
  spineCount,
  deviceLabel,
  nowIso,
}) {
  if (!/^[0-9a-f]{64}$/.test(book || '')) throw new Error('progress: bad book hash');
  const count = Math.max(1, Math.floor(spineCount) || 1);
  const index = Math.min(count - 1, Math.max(0, Math.floor(spineIndex) || 0));
  const frac = Math.min(1, Math.max(0, Number(fraction) || 0));
  return {
    book,
    href: cleanText(href, 500),
    spineIndex: index,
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
});

const SETTING_CHOICES = {
  fontFamily: ['book', 'serif', 'sans'],
  margins: ['narrow', 'normal', 'wide'],
  alignment: ['book', 'left', 'justify'],
  pageTheme: ['auto', 'light', 'sepia', 'dark'],
};

export function sanitizeReaderSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const scale = Number(raw.fontScale);
  if (Number.isFinite(scale)) out.fontScale = Math.min(1.8, Math.max(0.7, scale));
  const lh = Number(raw.lineHeight);
  if (Number.isFinite(lh)) out.lineHeight = Math.min(2.2, Math.max(1.2, lh));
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
    sticky: refused > 0 || errors > 0,
    details: list.map((r) => r.message),
  };
}
