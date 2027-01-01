// File-based sync (v0.5): versioned bundle shape and the pure merge
// engine. No DOM, no storage, no network. The same merge runs for a
// folder bundle, an imported bundle file, and a legacy v0.4 state export,
// so merge behavior is identical however the bytes arrived.

import {
  APP_VERSION,
  cleanText,
  displayMetadata,
  sanitizeAnnotation,
  sanitizeReaderSettings,
} from './model.js?v=0.5.0';

export const SYNC_SCHEMA = 'local-first-ebook-reader-sync';
export const SYNC_SCHEMA_VERSION = 1;
export const LEGACY_STATE_SCHEMA = 'local-first-ebook-reader-state';
export const SYNC_BUNDLE_FILENAME = 'local-first-ebook-reader-sync.json';
// Progress timestamps this close together are treated as the same reading
// session on two devices: the furthest progression wins, so re-reading a
// page on one device does not rewind the other. Outside the window the
// newer timestamp wins outright, even if it is further back.
export const PROGRESS_WINDOW_MS = 15 * 60 * 1000;
// Records stamped further than this into the future are not trusted: the
// timestamp is clamped to now and named in the merge report.
export const FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;
export const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

const HASH_RE = /^[0-9a-f]{64}$/;
const FORMATS = ['epub', 'pdf', 'cbz'];
const OVERLAY_FIELDS = ['title', 'author', 'series'];
const SETTING_FIELDS = [
  'fontScale', 'fontFamily', 'lineHeight', 'margins', 'alignment',
  'pageTheme', 'pdfZoomMode', 'pdfScale', 'cbzSpread',
];

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function timeMs(value) {
  const ms = Date.parse(value || '');
  return Number.isFinite(ms) ? ms : 0;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function cleanDevice(value) {
  return cleanText(value, 80) || 'another device';
}

// Clamp one incoming timestamp. Returns the (possibly rewritten) ISO
// string and records a report line when clamping happened.
function clampTime(value, nowMs, report, label) {
  const ms = timeMs(value);
  if (!ms) return value || '';
  if (ms > nowMs + FUTURE_TOLERANCE_MS) {
    report.conflicts.push(
      `${label}: timestamp ${value} is more than 24 hours in the future, clamped to now.`);
    return iso(nowMs);
  }
  return iso(ms);
}

function cleanFieldMeta(raw, fields, fallbackAt, fallbackDevice, nowMs, report, label) {
  const out = {};
  const source = raw && typeof raw === 'object' ? raw : {};
  for (const field of fields) {
    const meta = source[field];
    if (!meta || typeof meta !== 'object') continue;
    out[field] = {
      updatedAt: clampTime(meta.updatedAt || fallbackAt, nowMs, report, `${label} ${field}`),
      deviceLabel: cleanDevice(meta.deviceLabel || fallbackDevice),
      deleted: Boolean(meta.deleted),
    };
  }
  return out;
}

function fieldMetaFor(record, field) {
  const meta = record?.fieldMeta?.[field];
  return {
    updatedAt: meta?.updatedAt || record?.updatedAt || '',
    deviceLabel: meta?.deviceLabel || record?.deviceLabel || 'another device',
    deleted: Boolean(meta?.deleted),
  };
}

export function sanitizeOverlay(raw, { nowMs = Date.now(), report = null } = {}) {
  if (!raw || typeof raw !== 'object' || !HASH_RE.test(raw.sha256 || '')) return null;
  const localReport = report || { conflicts: [] };
  const updatedAt = clampTime(raw.updatedAt || '', nowMs, localReport,
    `metadata overlay ${String(raw.sha256).slice(0, 8)}`);
  const out = {
    sha256: raw.sha256,
    updatedAt,
    deviceLabel: cleanDevice(raw.deviceLabel),
    fieldMeta: cleanFieldMeta(raw.fieldMeta, OVERLAY_FIELDS, updatedAt,
      raw.deviceLabel, nowMs, localReport, `metadata overlay ${raw.sha256.slice(0, 8)}`),
  };
  for (const field of OVERLAY_FIELDS) {
    const value = cleanText(raw[field]);
    if (value && !out.fieldMeta[field]?.deleted) out[field] = value;
  }
  return out;
}

export function sanitizeSettingsRecord(raw, { nowMs = Date.now(), report = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const sha256 = raw.sha256 || '';
  if (sha256 && !HASH_RE.test(sha256)) return null;
  const localReport = report || { conflicts: [] };
  const updatedAt = clampTime(raw.updatedAt || '', nowMs, localReport,
    `reader settings ${sha256 ? sha256.slice(0, 8) : 'global'}`);
  const values = sanitizeReaderSettings(raw.values && typeof raw.values === 'object'
    ? raw.values
    : raw);
  const out = {
    ...(sha256 ? { sha256 } : {}),
    values,
    fieldMeta: cleanFieldMeta(raw.fieldMeta, SETTING_FIELDS, updatedAt,
      raw.deviceLabel, nowMs, localReport,
      `reader settings ${sha256 ? sha256.slice(0, 8) : 'global'}`),
    updatedAt,
    deviceLabel: cleanDevice(raw.deviceLabel),
    deleted: Boolean(raw.deleted),
  };
  // Flat copies keep older readers and the v0.4 state export working.
  for (const field of SETTING_FIELDS) {
    if (field in values) out[field] = values[field];
  }
  return out;
}

export function sanitizeBookRecord(raw, { nowMs = Date.now(), report = null } = {}) {
  if (!raw || typeof raw !== 'object' || !HASH_RE.test(raw.sha256 || '')) return null;
  const localReport = report || { conflicts: [] };
  const addedAt = clampTime(raw.addedAt || raw.updatedAt || '', nowMs, localReport,
    `book ${raw.sha256.slice(0, 8)}`);
  const updatedAt = clampTime(raw.updatedAt || addedAt, nowMs, localReport,
    `book ${raw.sha256.slice(0, 8)}`);
  return {
    sha256: raw.sha256,
    format: FORMATS.includes(raw.format) ? raw.format : 'epub',
    title: cleanText(raw.title),
    author: cleanText(raw.author),
    series: cleanText(raw.series),
    language: cleanText(raw.language, 40),
    identifier: cleanText(raw.identifier, 200),
    filename: cleanText(raw.filename, 300),
    size: Math.max(0, Math.floor(Number(raw.size) || 0)),
    spineCount: Math.max(0, Math.floor(Number(raw.spineCount) || 0)),
    pageCount: raw.pageCount == null ? null : Math.max(0, Math.floor(Number(raw.pageCount) || 0)),
    fixedLayout: Boolean(raw.fixedLayout),
    hasText: raw.hasText !== false,
    hasCover: Boolean(raw.hasCover),
    coverMediaType: cleanText(raw.coverMediaType, 80),
    sourceFolder: cleanText(raw.sourceFolder, 200),
    // Storage is device-local truth. A record arriving from a bundle is
    // state-only here until the file itself is imported on this device.
    storage: ['browser', 'in-place', 'state-only'].includes(raw.storage)
      ? raw.storage
      : 'state-only',
    addedAt,
    updatedAt,
    deviceLabel: cleanDevice(raw.deviceLabel),
  };
}

export function sanitizeProgress(raw, { nowMs = Date.now(), report = null } = {}) {
  if (!raw || typeof raw !== 'object' || !HASH_RE.test(raw.book || '')) return null;
  const localReport = report || { conflicts: [] };
  const count = Math.max(1, Math.floor(raw.pageCount) || 1);
  const index = Math.min(count - 1, Math.max(0, Math.floor(raw.spineIndex) || 0));
  return {
    book: raw.book,
    format: FORMATS.includes(raw.format) ? raw.format : 'epub',
    href: cleanText(raw.href, 500),
    spineIndex: index,
    page: Math.min(count, Math.max(1, Math.floor(raw.page) || index + 1)),
    pageCount: count,
    fraction: Math.min(1, Math.max(0, Number(raw.fraction) || 0)),
    progression: Math.min(1, Math.max(0, Number(raw.progression) || 0)),
    deviceLabel: cleanDevice(raw.deviceLabel),
    updatedAt: clampTime(raw.updatedAt || '', nowMs, localReport,
      `progress ${raw.book.slice(0, 8)}`),
  };
}

export function sanitizeTombstone(raw, { nowMs = Date.now(), report = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = raw.kind === 'book' ? 'book' : raw.kind === 'annotation' ? 'annotation' : '';
  if (!kind) return null;
  const id = kind === 'book'
    ? (HASH_RE.test(raw.book || raw.id || '') ? (raw.book || raw.id) : '')
    : cleanText(raw.id, 100);
  if (!id) return null;
  const localReport = report || { conflicts: [] };
  return {
    key: `${kind}:${id}`,
    kind,
    id,
    ...(kind === 'book' ? { book: id } : { book: HASH_RE.test(raw.book || '') ? raw.book : '' }),
    title: cleanText(raw.title),
    quote: cleanText(raw.quote, 200),
    deletedAt: clampTime(raw.deletedAt || raw.updatedAt || '', nowMs, localReport,
      `${kind} deletion ${String(id).slice(0, 8)}`),
    deviceLabel: cleanDevice(raw.deviceLabel),
  };
}

export function annotationTombstone(annotation, deletedAt, deviceLabel) {
  return sanitizeTombstone({
    kind: 'annotation',
    id: annotation.id,
    book: annotation.book,
    title: '',
    quote: annotation.quote || annotation.note || '',
    deletedAt,
    deviceLabel,
  });
}

export function bookTombstone(record, overlay, deletedAt, deviceLabel) {
  return sanitizeTombstone({
    kind: 'book',
    id: record.sha256,
    book: record.sha256,
    title: displayMetadata(record, overlay).title,
    deletedAt,
    deviceLabel,
  });
}

export function pruneTombstones(tombstones, nowMs = Date.now()) {
  return (tombstones || [])
    .map((item) => sanitizeTombstone(item, { nowMs }))
    .filter(Boolean)
    .filter((item) => nowMs - timeMs(item.deletedAt) <= TOMBSTONE_RETENTION_MS)
    .sort((a, b) => a.key.localeCompare(b.key));
}

function sanitizeAnnotationForSync(raw, nowMs, report) {
  const clean = sanitizeAnnotation(raw);
  if (!clean) return null;
  clean.created = clampTime(clean.created, nowMs, report, `annotation ${clean.id.slice(0, 8)}`);
  clean.updated = clampTime(clean.updated, nowMs, report, `annotation ${clean.id.slice(0, 8)}`);
  clean.deviceLabel = cleanDevice(raw.deviceLabel);
  return clean;
}

// Normalize any state-shaped input into the canonical internal shape.
// Local state keeps its storage truth; bundle state arrives state-only.
export function normalizeSyncState(raw, {
  nowMs = Date.now(), report = null, fromBundle = false,
} = {}) {
  const localReport = report || { conflicts: [] };
  const books = [];
  const overlays = [];
  const settings = [];
  for (const item of raw?.books || []) {
    const book = sanitizeBookRecord(item, { nowMs, report: localReport });
    if (!book) {
      localReport.conflicts.push('book: skipped a record without a valid content hash.');
      continue;
    }
    if (fromBundle) {
      book.storage = 'state-only';
      book.hasCover = false;
      book.coverMediaType = '';
    }
    books.push(book);
    if (item.overlay) {
      const overlay = sanitizeOverlay(
        { sha256: book.sha256, ...item.overlay }, { nowMs, report: localReport });
      if (overlay) overlays.push(overlay);
    }
    if (item.settings) {
      const record = sanitizeSettingsRecord(
        { sha256: book.sha256, ...item.settings }, { nowMs, report: localReport });
      if (record) settings.push(record);
    }
  }
  for (const item of raw?.overlays || []) {
    const overlay = sanitizeOverlay(item, { nowMs, report: localReport });
    if (overlay) overlays.push(overlay);
  }
  for (const item of raw?.settings || []) {
    const record = sanitizeSettingsRecord(item, { nowMs, report: localReport });
    if (record?.sha256) settings.push(record);
  }
  const progress = [];
  for (const item of raw?.progress || []) {
    const record = sanitizeProgress(item, { nowMs, report: localReport });
    if (record) progress.push(record);
  }
  const annotations = [];
  for (const item of raw?.annotations || []) {
    const record = sanitizeAnnotationForSync(item, nowMs, localReport);
    if (record) annotations.push(record);
    else localReport.conflicts.push('annotation: skipped an invalid record.');
  }
  const tombstones = [];
  for (const item of raw?.tombstones || []) {
    const record = sanitizeTombstone(item, { nowMs, report: localReport });
    if (record) tombstones.push(record);
  }
  const globalRaw = raw?.globalSettings || raw?.settingsGlobal || null;
  const themeRaw = raw?.theme || null;
  return {
    libraryId: cleanText(raw?.libraryId, 100),
    deviceLabel: cleanDevice(raw?.deviceLabel),
    books: dedupeBy(books, (item) => item.sha256),
    overlays: dedupeBy(overlays, (item) => item.sha256),
    progress: dedupeBy(progress, (item) => item.book),
    annotations: dedupeBy(annotations, (item) => item.id),
    settings: dedupeBy(settings, (item) => item.sha256),
    tombstones: dedupeBy(tombstones, (item) => item.key),
    globalSettings: globalRaw
      ? sanitizeSettingsRecord(globalRaw, { nowMs, report: localReport })
      : null,
    theme: themeRaw && ['light', 'dark', 'auto'].includes(themeRaw.mode)
      ? {
        mode: themeRaw.mode,
        updatedAt: clampTime(themeRaw.updatedAt || '', nowMs, localReport, 'theme setting'),
        deviceLabel: cleanDevice(themeRaw.deviceLabel),
      }
      : null,
  };
}

function dedupeBy(items, keyOf) {
  const map = new Map();
  for (const item of items) map.set(keyOf(item), item);
  return [...map.values()].sort((a, b) => String(keyOf(a)).localeCompare(String(keyOf(b))));
}

export function stateToBundle(state, { exportedAt, deviceLabel } = {}) {
  const nowMs = timeMs(exportedAt) || Date.now();
  const clean = normalizeSyncState(state, { nowMs });
  const overlayMap = new Map(clean.overlays.map((item) => [item.sha256, item]));
  const settingsMap = new Map(clean.settings.map((item) => [item.sha256, item]));
  return {
    schema: SYNC_SCHEMA,
    schemaVersion: SYNC_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    libraryId: clean.libraryId,
    exportedAt: exportedAt || iso(nowMs),
    deviceLabel: cleanDevice(deviceLabel || clean.deviceLabel),
    books: clean.books.map((book) => ({
      sha256: book.sha256,
      format: book.format,
      size: book.size,
      filename: book.filename,
      title: book.title,
      author: book.author,
      series: book.series,
      language: book.language,
      identifier: book.identifier,
      sourceFolder: book.sourceFolder,
      spineCount: book.spineCount,
      pageCount: book.pageCount,
      fixedLayout: book.fixedLayout,
      hasText: book.hasText,
      addedAt: book.addedAt,
      updatedAt: book.updatedAt || book.addedAt,
      deviceLabel: book.deviceLabel,
      overlay: overlayMap.get(book.sha256)
        ? stripKey(overlayMap.get(book.sha256), 'sha256')
        : null,
      settings: settingsMap.get(book.sha256)
        ? stripKey(settingsMap.get(book.sha256), 'sha256')
        : null,
    })),
    progress: clean.progress,
    annotations: clean.annotations,
    tombstones: pruneTombstones(clean.tombstones, nowMs),
    settings: {
      global: clean.globalSettings,
      theme: clean.theme,
    },
  };
}

function stripKey(record, key) {
  const out = { ...record };
  delete out[key];
  return out;
}

// Accept a sync bundle or a legacy v0.4 state export. Returns canonical
// state plus which schema it was, or null for anything else.
export function bundleToState(raw, { nowMs = Date.now(), report = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.schema === SYNC_SCHEMA) {
    if (Number(raw.schemaVersion) > SYNC_SCHEMA_VERSION) {
      throw new Error(
        `This sync bundle uses schema version ${raw.schemaVersion}, newer than this reader understands. Update the reader, then import again.`);
    }
    return {
      kind: 'sync-bundle',
      state: normalizeSyncState({
        ...raw,
        globalSettings: raw.settings?.global || null,
        theme: raw.settings?.theme || null,
        settings: [],
      }, { nowMs, report, fromBundle: true }),
    };
  }
  if (raw.schema === LEGACY_STATE_SCHEMA) {
    return {
      kind: 'legacy-state',
      state: normalizeSyncState({
        ...raw,
        libraryId: '',
        deviceLabel: 'state export',
        globalSettings: null,
        theme: null,
      }, { nowMs, report, fromBundle: true }),
    };
  }
  return null;
}

function newReport() {
  return { added: 0, updated: 0, deleted: 0, skipped: 0, conflicts: [], changes: [] };
}

function recordLabel(state, hash) {
  const book = state.books.find((item) => item.sha256 === hash);
  const overlay = state.overlays.find((item) => item.sha256 === hash);
  return book ? displayMetadata(book, overlay).title : hash.slice(0, 8);
}

function mergeFieldRecord(existing, incoming, fields, report, label) {
  if (!existing) {
    report.added += 1;
    report.changes.push(`${label}: added from ${incoming.deviceLabel}.`);
    return clone(incoming);
  }
  const out = clone(existing);
  let changed = false;
  for (const field of fields) {
    const currentMeta = fieldMetaFor(existing, field);
    const incomingMeta = fieldMetaFor(incoming, field);
    const currentValue = existing.values ? existing.values[field] : existing[field];
    const incomingValue = incoming.values ? incoming.values[field] : incoming[field];
    const currentDeleted = currentMeta.deleted || currentValue == null || currentValue === '';
    const incomingDeleted = incomingMeta.deleted || incomingValue == null || incomingValue === '';
    // An absent field with no explicit deletion stamp means the other
    // device never set it, not that it cleared it. Only a stamped
    // deletion clears a value here.
    if (incomingDeleted && !incoming.fieldMeta?.[field]?.deleted) continue;
    if (currentDeleted && incomingDeleted) continue;
    if (!currentDeleted && !incomingDeleted && sameJson(currentValue, incomingValue)) {
      // Same value: keep the newer stamp so future merges stay stable.
      if (timeMs(incomingMeta.updatedAt) > timeMs(currentMeta.updatedAt)) {
        out.fieldMeta = { ...(out.fieldMeta || {}), [field]: incomingMeta };
        changed = true;
      }
      continue;
    }
    const incomingMs = timeMs(incomingMeta.updatedAt);
    const currentMs = timeMs(currentMeta.updatedAt);
    if (incomingMs > currentMs) {
      if (out.values) {
        if (incomingDeleted) delete out.values[field];
        else out.values[field] = incomingValue;
        if (incomingDeleted) delete out[field];
        else out[field] = incomingValue;
      } else if (incomingDeleted) delete out[field];
      else out[field] = incomingValue;
      out.fieldMeta = { ...(out.fieldMeta || {}), [field]: incomingMeta };
      changed = true;
      report.changes.push(
        `${label} ${field}: ${incomingDeleted ? 'cleared' : 'updated'} from ${incomingMeta.deviceLabel}.`);
    } else if (incomingMs === currentMs && currentMs > 0) {
      report.conflicts.push(
        `${label} ${field}: kept this device's value; ${incomingMeta.deviceLabel} changed it at the same time.`);
    }
  }
  if (incoming.deleted && !existing.deleted) {
    const newestField = Math.max(0, ...fields.map(
      (field) => timeMs(fieldMetaFor(existing, field).updatedAt)));
    if (timeMs(incoming.updatedAt) > newestField) {
      out.deleted = true;
      out.values = {};
      for (const field of fields) delete out[field];
      changed = true;
      report.changes.push(`${label}: reset from ${incoming.deviceLabel}.`);
    } else {
      report.conflicts.push(
        `${label}: kept this device's settings; a reset from ${incoming.deviceLabel} was older.`);
    }
  } else if (existing.deleted && !incoming.deleted &&
      timeMs(incoming.updatedAt) > timeMs(existing.updatedAt)) {
    out.deleted = false;
    changed = true;
  }
  if (changed) {
    out.updatedAt = [existing.updatedAt, incoming.updatedAt]
      .sort((a, b) => timeMs(b) - timeMs(a))[0] || '';
    out.deviceLabel = timeMs(incoming.updatedAt) >= timeMs(existing.updatedAt)
      ? incoming.deviceLabel
      : existing.deviceLabel;
    report.updated += 1;
  } else {
    report.skipped += 1;
  }
  return out;
}

function mergeKeyedFields(existingItems, incomingItems, keyOf, fields, report, labelFor) {
  const map = new Map(existingItems.map((item) => [keyOf(item), clone(item)]));
  for (const incoming of incomingItems) {
    const key = keyOf(incoming);
    map.set(key, mergeFieldRecord(map.get(key), incoming, fields, report, labelFor(incoming)));
  }
  return [...map.values()].sort((a, b) => String(keyOf(a)).localeCompare(String(keyOf(b))));
}

// The merge engine. Existing is this device's canonical state, incoming
// is canonical state from a bundle or legacy export. Returns the merged
// state and a report naming every addition, update, deletion, and
// conflict. Deterministic: same inputs, same output, sorted arrays.
export function mergeSyncState(existingRaw, incomingRaw, { nowMs = Date.now() } = {}) {
  const report = newReport();
  const existing = normalizeSyncState(existingRaw, { nowMs, report });
  const incoming = normalizeSyncState(incomingRaw, { nowMs, report, fromBundle: true });
  // normalizeSyncState with fromBundle forces state-only; local storage
  // truth for books already here is restored from existing below.

  if (existing.libraryId && incoming.libraryId &&
      existing.libraryId !== incoming.libraryId && existing.books.length) {
    report.conflicts.push(
      `Bundle library id differs from this library (${incoming.deviceLabel}); merged anyway because you chose this bundle.`);
  }

  // Tombstones first: union, newest deletion per key wins.
  const tombstoneMap = new Map(existing.tombstones.map((item) => [item.key, clone(item)]));
  for (const item of incoming.tombstones) {
    const current = tombstoneMap.get(item.key);
    if (!current) {
      tombstoneMap.set(item.key, clone(item));
    } else if (timeMs(item.deletedAt) > timeMs(current.deletedAt)) {
      tombstoneMap.set(item.key, clone(item));
    }
  }

  // Books: metadata snapshot merges by updated time; local storage truth
  // (bytes present, in place, cover) is never downgraded by a bundle.
  const bookMap = new Map(existing.books.map((item) => [item.sha256, clone(item)]));
  for (const item of incoming.books) {
    const current = bookMap.get(item.sha256);
    if (!current) {
      bookMap.set(item.sha256, clone(item));
      report.added += 1;
      report.changes.push(
        `Book "${displayMetadata(item, null).title}": added as on another device from ${item.deviceLabel}.`);
      continue;
    }
    const incomingNewer = timeMs(item.updatedAt || item.addedAt) >
      timeMs(current.updatedAt || current.addedAt);
    const merged = { ...current };
    let changed = false;
    if (incomingNewer) {
      for (const field of ['format', 'title', 'author', 'series', 'language',
        'identifier', 'filename', 'size', 'sourceFolder', 'spineCount',
        'pageCount', 'fixedLayout', 'hasText']) {
        if (!sameJson(merged[field], item[field]) && item[field] !== '' && item[field] != null) {
          merged[field] = item[field];
          changed = true;
        }
      }
      merged.updatedAt = item.updatedAt;
      merged.deviceLabel = item.deviceLabel;
    }
    if (item.addedAt && (!merged.addedAt || item.addedAt < merged.addedAt)) {
      merged.addedAt = item.addedAt;
      changed = true;
    }
    if (changed) {
      bookMap.set(item.sha256, merged);
      report.updated += 1;
      report.changes.push(
        `Book "${displayMetadata(merged, null).title}": details updated from ${item.deviceLabel}.`);
    } else {
      report.skipped += 1;
    }
  }

  // Overlays and per-book settings merge per field. Hand-typed overlay
  // values live here, never in the book snapshot, so a bundle snapshot
  // can never overwrite them.
  let overlays = mergeKeyedFields(
    existing.overlays, incoming.overlays, (item) => item.sha256, OVERLAY_FIELDS,
    report, (item) => `Metadata for "${recordLabel(
      { books: [...bookMap.values()], overlays: existing.overlays }, item.sha256)}"`);
  let settings = mergeKeyedFields(
    existing.settings, incoming.settings, (item) => item.sha256, SETTING_FIELDS,
    report, (item) => `Reader settings for "${recordLabel(
      { books: [...bookMap.values()], overlays }, item.sha256)}"`);

  // Progress: furthest wins inside the window, newer wins outside it.
  const progressMap = new Map(existing.progress.map((item) => [item.book, clone(item)]));
  for (const item of incoming.progress) {
    const current = progressMap.get(item.book);
    const label = `Progress for "${recordLabel(
      { books: [...bookMap.values()], overlays }, item.book)}"`;
    if (!current) {
      progressMap.set(item.book, clone(item));
      report.added += 1;
      report.changes.push(`${label}: added from ${item.deviceLabel}.`);
      continue;
    }
    if (sameJson(current, item)) {
      report.skipped += 1;
      continue;
    }
    const diff = timeMs(item.updatedAt) - timeMs(current.updatedAt);
    const withinWindow = Math.abs(diff) <= PROGRESS_WINDOW_MS;
    let takeIncoming;
    let reason;
    if (withinWindow && item.progression !== current.progression) {
      takeIncoming = item.progression > current.progression;
      reason = takeIncoming
        ? 'furthest progress inside the 15 minute window'
        : 'this device is further inside the 15 minute window';
    } else {
      takeIncoming = diff > 0;
      reason = takeIncoming ? 'newer timestamp' : 'this device has the newer timestamp';
    }
    if (takeIncoming) {
      progressMap.set(item.book, clone(item));
      report.updated += 1;
      report.changes.push(`${label}: updated from ${item.deviceLabel} (${reason}).`);
    } else {
      report.skipped += 1;
      if (item.progression !== current.progression) {
        report.conflicts.push(
          `${label}: kept this device's place; ${item.deviceLabel} reported a different place (${reason}).`);
      }
    }
  }

  // Annotations merge by id; same-id edits are named with both devices.
  const annotationMap = new Map(existing.annotations.map((item) => [item.id, clone(item)]));
  for (const item of incoming.annotations) {
    const current = annotationMap.get(item.id);
    if (!current) {
      annotationMap.set(item.id, clone(item));
      report.added += 1;
      report.changes.push(
        `${item.kind} on "${recordLabel({ books: [...bookMap.values()], overlays }, item.book)}": added from ${item.deviceLabel}.`);
      continue;
    }
    if (sameJson(current, item)) {
      report.skipped += 1;
      continue;
    }
    if (timeMs(item.updated) > timeMs(current.updated)) {
      annotationMap.set(item.id, clone(item));
      report.updated += 1;
      report.changes.push(
        `${item.kind} "${(item.quote || item.note || item.id).slice(0, 60)}": updated from ${item.deviceLabel}; the older copy from ${current.deviceLabel || 'this device'} was replaced.`);
    } else if (timeMs(item.updated) === timeMs(current.updated)) {
      report.skipped += 1;
      report.conflicts.push(
        `${item.kind} "${(item.quote || item.note || item.id).slice(0, 60)}": kept this device's copy; ${item.deviceLabel} edited it at the same time.`);
    } else {
      report.skipped += 1;
    }
  }

  // Global settings and theme merge per key like per-book settings.
  let globalSettings = existing.globalSettings;
  if (incoming.globalSettings) {
    globalSettings = mergeFieldRecord(
      existing.globalSettings, incoming.globalSettings, SETTING_FIELDS,
      report, 'Global reader settings');
  }
  let theme = existing.theme;
  if (incoming.theme) {
    if (!theme) {
      theme = clone(incoming.theme);
      report.added += 1;
      report.changes.push(`Theme mode: added from ${incoming.theme.deviceLabel}.`);
    } else if (theme.mode !== incoming.theme.mode) {
      if (timeMs(incoming.theme.updatedAt) > timeMs(theme.updatedAt)) {
        report.changes.push(
          `Theme mode: changed to ${incoming.theme.mode} from ${incoming.theme.deviceLabel}.`);
        theme = clone(incoming.theme);
        report.updated += 1;
      } else if (timeMs(incoming.theme.updatedAt) === timeMs(theme.updatedAt) &&
          timeMs(theme.updatedAt) > 0) {
        report.conflicts.push(
          `Theme mode: kept ${theme.mode}; ${incoming.theme.deviceLabel} set ${incoming.theme.mode} at the same time.`);
        report.skipped += 1;
      } else {
        report.skipped += 1;
      }
    } else {
      report.skipped += 1;
    }
  }

  // Apply tombstones. A deletion beats older edits; a newer edit beats
  // the deletion and the conflict is named either way.
  const deletedBooks = new Set();
  for (const tombstone of [...tombstoneMap.values()]) {
    if (tombstone.kind === 'annotation') {
      const current = annotationMap.get(tombstone.id);
      if (!current) continue;
      if (timeMs(tombstone.deletedAt) >= timeMs(current.updated)) {
        annotationMap.delete(tombstone.id);
        report.deleted += 1;
        report.changes.push(
          `${current.kind} "${(tombstone.quote || current.quote || current.note || current.id).slice(0, 60)}": deleted on ${tombstone.deviceLabel}.`);
      } else {
        report.conflicts.push(
          `${current.kind} "${(current.quote || current.note || current.id).slice(0, 60)}": kept, because it was edited after ${tombstone.deviceLabel} deleted it.`);
        tombstoneMap.delete(tombstone.key);
      }
    }
  }
  for (const tombstone of [...tombstoneMap.values()]) {
    if (tombstone.kind !== 'book') continue;
    const hash = tombstone.book;
    const book = bookMap.get(hash);
    const relatedTimes = [
      book?.updatedAt || book?.addedAt || '',
      progressMap.get(hash)?.updatedAt || '',
      overlays.find((item) => item.sha256 === hash)?.updatedAt || '',
      settings.find((item) => item.sha256 === hash)?.updatedAt || '',
      ...[...annotationMap.values()]
        .filter((item) => item.book === hash).map((item) => item.updated),
    ].map(timeMs);
    const newestRelated = Math.max(0, ...relatedTimes);
    if (timeMs(tombstone.deletedAt) >= newestRelated) {
      if (book || progressMap.has(hash) ||
          [...annotationMap.values()].some((item) => item.book === hash)) {
        report.deleted += 1;
        report.changes.push(
          `Book "${tombstone.title || recordLabel({ books: [...bookMap.values()], overlays }, hash)}": removed on ${tombstone.deviceLabel}, with its progress, notes, and edits.`);
      }
      deletedBooks.add(hash);
      bookMap.delete(hash);
      progressMap.delete(hash);
      overlays = overlays.filter((item) => item.sha256 !== hash);
      settings = settings.filter((item) => item.sha256 !== hash);
      for (const [id, item] of [...annotationMap.entries()]) {
        if (item.book === hash) annotationMap.delete(id);
      }
    } else if (book) {
      report.conflicts.push(
        `Book "${recordLabel({ books: [...bookMap.values()], overlays }, hash)}": kept, because reading state here is newer than the removal on ${tombstone.deviceLabel}.`);
      tombstoneMap.delete(tombstone.key);
    }
  }

  const state = {
    // An empty library adopts the bundle's library id, so two devices
    // converge on one id instead of warning on every later sync.
    libraryId: existing.books.length
      ? existing.libraryId || incoming.libraryId
      : incoming.libraryId || existing.libraryId,
    deviceLabel: existing.deviceLabel,
    books: [...bookMap.values()].sort((a, b) => a.sha256.localeCompare(b.sha256)),
    overlays: overlays.sort((a, b) => a.sha256.localeCompare(b.sha256)),
    progress: [...progressMap.values()].sort((a, b) => a.book.localeCompare(b.book)),
    annotations: [...annotationMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
    settings: settings.sort((a, b) => a.sha256.localeCompare(b.sha256)),
    tombstones: pruneTombstones([...tombstoneMap.values()], nowMs),
    globalSettings,
    theme,
  };
  report.noChanges = report.added === 0 && report.updated === 0 && report.deleted === 0;
  return { state, report, deletedBooks: [...deletedBooks] };
}

export function mergeReportSummary(report) {
  if (!report || report.noChanges) return 'Sync finished: no changes.';
  const parts = [];
  if (report.added) parts.push(`${report.added} added`);
  if (report.updated) parts.push(`${report.updated} updated`);
  if (report.deleted) parts.push(`${report.deleted} deleted`);
  if (report.skipped) parts.push(`${report.skipped} unchanged`);
  return `Sync finished: ${parts.join(', ')}.`;
}
