// Pure model logic: identity, import decisions, metadata overlay, progress.
// No DOM, no storage. Unit tested in tests/model.test.mjs.

export const APP_VERSION = '0.1.0';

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
