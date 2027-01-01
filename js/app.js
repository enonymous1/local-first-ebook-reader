import {
  APP_VERSION,
  sha256Hex,
  classifyFile,
  importDecision,
  displayMetadata,
  applyOverlayEdit,
  progressRecord,
  formatBytes,
  percentLabel,
  mergeReaderSettings,
  sanitizeReaderSettings,
  progressionToPosition,
  chapterTicks,
  chapterLabelFor,
  placeholderCover,
  importToastModel,
} from './model.js?v=0.1.1';
import { EpubBook } from './epub.js?v=0.1.1';
import { records, byteStore, storageHealth, requestPersistence } from './db.js?v=0.1.1';
import { storedMode, applyTheme, setMode, watchSystemTheme } from './theme.js?v=0.1.1';

const $ = (id) => document.getElementById(id);
const nowIso = () => new Date().toISOString();
const deviceLabel = () => {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android browser';
  if (/iPhone|iPad/i.test(ua)) return 'iOS browser';
  return 'desktop browser';
};

// ---------- Toast (import reports and notices) ----------
let toastTimer = null;
function showToast(model) {
  const toast = $('toast');
  $('toast-summary').textContent = model.summary;
  const wrap = $('toast-details-wrap');
  const list = $('toast-details');
  list.innerHTML = '';
  for (const line of model.details || []) {
    const li = document.createElement('li');
    li.textContent = line;
    list.append(li);
  }
  wrap.hidden = !(model.details && model.details.length);
  wrap.open = false;
  toast.hidden = false;
  clearTimeout(toastTimer);
  if (!model.sticky) {
    toastTimer = setTimeout(() => { toast.hidden = true; }, 6000);
  }
}
function showNotice(message, sticky = true) {
  showToast({ summary: message, sticky, details: [] });
}

const ICONS = {
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>',
  auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none"/></svg>',
};
const MODE_LABELS = { light: 'Light', dark: 'Dark', auto: 'Auto' };

// ---------- Theme picker ----------
function renderThemePicker() {
  const mode = storedMode();
  const button = $('theme-button');
  button.innerHTML = ICONS[mode];
  button.setAttribute('aria-label', `Theme: ${MODE_LABELS[mode]}`);
  const menu = $('theme-menu');
  menu.innerHTML = '';
  for (const m of ['light', 'dark', 'auto']) {
    const item = document.createElement('button');
    item.type = 'button';
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', String(m === mode));
    item.innerHTML = `${ICONS[m]}<span>${MODE_LABELS[m]}</span>` +
      (m === mode ? '<span class="check" aria-hidden="true">&#10003;</span>' : '');
    item.addEventListener('click', () => {
      setMode(m);
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      renderThemePicker();
      if (reader.book) renderChapter(reader.spineIndex, currentFraction());
    });
    menu.append(item);
  }
}

$('theme-button').addEventListener('click', () => {
  const menu = $('theme-menu');
  menu.hidden = !menu.hidden;
  $('theme-button').setAttribute('aria-expanded', String(!menu.hidden));
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.theme-picker')) $('theme-menu').hidden = true;
});
watchSystemTheme(() => {
  if (reader.book) renderChapter(reader.spineIndex, currentFraction());
});
applyTheme(storedMode());
renderThemePicker();

// ---------- Library state ----------
let library = { books: [], overlays: new Map(), progress: new Map() };
let coverUrls = [];
let layout = localStorage.getItem('lfer-layout') === 'list' ? 'list' : 'grid';

async function loadLibrary() {
  const [books, overlays, progress] = await Promise.all([
    records.allBooks(),
    records.allOverlays(),
    records.allProgress(),
  ]);
  library = {
    books: books.sort((a, b) => (a.addedAt < b.addedAt ? 1 : -1)),
    overlays: new Map(overlays.map((o) => [o.sha256, o])),
    progress: new Map(progress.map((p) => [p.book, p])),
  };
}

async function renderLibrary() {
  for (const url of coverUrls) URL.revokeObjectURL(url);
  coverUrls = [];
  const filter = $('search-input').value.trim().toLowerCase();
  const grid = $('book-grid');
  grid.className = layout === 'list' ? 'book-grid list' : 'book-grid';
  $('grid-button').setAttribute('aria-pressed', String(layout === 'grid'));
  $('list-button').setAttribute('aria-pressed', String(layout === 'list'));
  grid.innerHTML = '';
  const visible = library.books.filter((record) => {
    if (!filter) return true;
    const meta = displayMetadata(record, library.overlays.get(record.sha256));
    return `${meta.title} ${meta.author}`.toLowerCase().includes(filter);
  });
  $('empty-state').hidden = library.books.length > 0;
  // Once books exist the invitation collapses; dragging anywhere over the
  // window brings up the full-window drop overlay instead.
  $('drop-zone').classList.toggle('collapsed', library.books.length > 0);
  for (const record of visible) {
    grid.append(await bookCard(record));
  }
}

async function bookCard(record) {
  const meta = displayMetadata(record, library.overlays.get(record.sha256));
  const progress = library.progress.get(record.sha256);
  const card = document.createElement('article');
  card.className = 'book-card';
  card.dataset.sha256 = record.sha256;

  const coverButton = document.createElement('button');
  coverButton.type = 'button';
  coverButton.className = 'book-cover';
  coverButton.setAttribute('aria-label', `Open ${meta.title}`);
  const coverBytes = record.hasCover ? await byteStore.get(`covers/${record.sha256}`) : null;
  if (coverBytes) {
    const url = URL.createObjectURL(
      new Blob([coverBytes], { type: record.coverMediaType || 'image/jpeg' }));
    coverUrls.push(url);
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    coverButton.append(img);
  } else {
    const spec = placeholderCover(meta.title, meta.authorSource === 'unknown' ? '' : meta.author);
    const fallback = document.createElement('span');
    fallback.className = 'cover-placeholder';
    fallback.style.background =
      `linear-gradient(160deg, hsl(${spec.hue} 42% 34%), hsl(${spec.hue} 48% 22%))`;
    const phTitle = document.createElement('span');
    phTitle.className = 'ph-title';
    phTitle.textContent = spec.title;
    fallback.append(phTitle);
    if (spec.author) {
      const phAuthor = document.createElement('span');
      phAuthor.className = 'ph-author';
      phAuthor.textContent = spec.author;
      fallback.append(phAuthor);
    }
    coverButton.append(fallback);
  }
  coverButton.addEventListener('click', () => openBook(record.sha256));

  const metaBox = document.createElement('div');
  metaBox.className = 'book-meta';
  const title = document.createElement('span');
  title.className = 'book-title';
  title.textContent = meta.title;
  const author = document.createElement('span');
  author.className = 'book-author';
  author.textContent = meta.series ? `${meta.author} · ${meta.series}` : meta.author;
  metaBox.append(title, author);
  if (meta.titleSource === 'filename') {
    const note = document.createElement('span');
    note.className = 'book-note';
    note.textContent = 'Title from filename (no embedded metadata)';
    metaBox.append(note);
  }
  const size = document.createElement('span');
  size.className = 'book-note';
  size.textContent = `${formatBytes(record.size)} · EPUB${record.fixedLayout ? ' · fixed layout' : ''}` +
    (progress ? ` · ${percentLabel(progress.progression)} read` : '');
  metaBox.append(size);
  if (progress) {
    const row = document.createElement('div');
    row.className = 'book-progress-row';
    const bar = document.createElement('div');
    bar.className = 'book-progress';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(Math.round(progress.progression * 100)));
    bar.setAttribute('aria-label', `Reading progress for ${meta.title}`);
    const fill = document.createElement('span');
    fill.style.width = percentLabel(progress.progression);
    bar.append(fill);
    const pct = document.createElement('span');
    pct.className = 'book-progress-pct';
    pct.textContent = percentLabel(progress.progression);
    row.append(bar, pct);
    metaBox.append(row);
  }
  const actions = document.createElement('div');
  actions.className = 'book-actions';
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'open-button';
  open.textContent = progress ? 'Continue' : 'Read';
  open.addEventListener('click', () => openBook(record.sha256));
  const details = document.createElement('button');
  details.type = 'button';
  details.textContent = 'Details';
  details.addEventListener('click', () => openBookDialog(record));
  actions.append(open, details);
  metaBox.append(actions);

  card.append(coverButton, metaBox);
  // Whole-card click opens the book; Details stays the secondary action.
  card.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    openBook(record.sha256);
  });
  return card;
}

// ---------- Import ----------
async function importFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const report = []; // {kind, message} per file
  for (const file of files) {
    const kind = classifyFile(file.name, file.type);
    if (kind === 'pdf' || kind === 'cbz') {
      report.push({ kind: 'refused', message: `${file.name}: ${kind.toUpperCase()} support arrives in v0.2, not imported.` });
      continue;
    }
    if (kind !== 'epub') {
      report.push({ kind: 'refused', message: `${file.name}: unsupported file type, not imported.` });
      continue;
    }
    try {
      const buffer = await file.arrayBuffer();
      const sha256 = await sha256Hex(buffer);
      const existing = await records.getBook(sha256);
      if (importDecision(existing, sha256) === 'duplicate') {
        const meta = displayMetadata(existing, library.overlays.get(sha256));
        report.push({ kind: 'duplicate', message: `${file.name}: already in library as "${meta.title}", nothing changed.` });
        continue;
      }
      const book = await EpubBook.open(buffer);
      const cover = await book.coverBytes().catch(() => null);
      await byteStore.put(`books/${sha256}`, new Uint8Array(buffer), 'application/epub+zip');
      if (cover) await byteStore.put(`covers/${sha256}`, cover.bytes, cover.mediaType);
      const record = {
        sha256,
        title: book.metadata.title,
        author: book.metadata.author,
        language: book.metadata.language,
        identifier: book.metadata.identifier,
        filename: file.name,
        size: file.size,
        spineCount: book.spine.length,
        fixedLayout: book.fixedLayout,
        hasCover: Boolean(cover),
        coverMediaType: cover ? cover.mediaType : '',
        addedAt: nowIso(),
      };
      await records.putBook(record);
      const meta = displayMetadata(record, library.overlays.get(sha256));
      report.push({ kind: 'imported', message:
        `${file.name}: imported as "${meta.title}", copied into browser storage (${formatBytes(file.size)}).` });
    } catch (error) {
      report.push({ kind: 'error', message: `${file.name}: could not import (${error.message}).` });
    }
  }
  showToast(importToastModel(report));
  await loadLibrary();
  await renderLibrary();
}

$('file-input').addEventListener('change', (event) => {
  importFiles(event.target.files);
  event.target.value = '';
});

const dropZone = $('drop-zone');
let dragDepth = 0;
document.addEventListener('dragenter', (event) => {
  event.preventDefault();
  dragDepth += 1;
  dropZone.classList.add('dragging');
  $('drop-overlay').hidden = false;
});
document.addEventListener('dragover', (event) => event.preventDefault());
document.addEventListener('dragleave', (event) => {
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropZone.classList.remove('dragging');
    $('drop-overlay').hidden = true;
  }
});
document.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  dropZone.classList.remove('dragging');
  $('drop-overlay').hidden = true;
  if (event.dataTransfer) importFiles(event.dataTransfer.files);
});
$('toast-dismiss').addEventListener('click', () => {
  clearTimeout(toastTimer);
  $('toast').hidden = true;
});

$('search-input').addEventListener('input', renderLibrary);
$('grid-button').addEventListener('click', () => setLayout('grid'));
$('list-button').addEventListener('click', () => setLayout('list'));
function setLayout(next) {
  layout = next;
  localStorage.setItem('lfer-layout', next);
  renderLibrary();
}

// ---------- Book details, overlay edits, removal ----------
let dialogRecord = null;

function openBookDialog(record) {
  dialogRecord = record;
  const overlay = library.overlays.get(record.sha256) || {};
  const meta = displayMetadata(record, overlay);
  $('book-dialog-title').textContent = meta.title;
  const progress = library.progress.get(record.sha256);
  $('book-dialog-body').innerHTML = '';
  const table = document.createElement('table');
  table.className = 'storage-table';
  const rows = [
    ['Author', meta.author + (meta.authorSource === 'unknown' ? ' (not in metadata)' : '')],
    ['File', record.filename],
    ['Size', formatBytes(record.size)],
    ['Sections', String(record.spineCount)],
    ['Layout', record.fixedLayout ? 'Fixed layout' : 'Reflowable'],
    ['Progress', progress ? `${percentLabel(progress.progression)} (saved ${progress.updatedAt.slice(0, 10)})` : 'Not started'],
    ['Content hash', `${record.sha256.slice(0, 16)}...`],
  ];
  for (const [label, value] of rows) {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.textContent = label;
    const td = document.createElement('td');
    td.textContent = value;
    tr.append(th, td);
    table.append(tr);
  }
  $('book-dialog-body').append(table);
  $('edit-title').value = overlay.title || '';
  $('edit-title').placeholder = record.title || record.filename;
  $('edit-author').value = overlay.author || '';
  $('edit-author').placeholder = record.author || 'Unknown author';
  $('edit-series').value = overlay.series || '';
  $('book-dialog').showModal();
}

$('book-save').addEventListener('click', async () => {
  if (!dialogRecord) return;
  const current = library.overlays.get(dialogRecord.sha256) || {};
  const next = applyOverlayEdit(current, {
    title: $('edit-title').value,
    author: $('edit-author').value,
    series: $('edit-series').value,
  }, nowIso());
  await records.putOverlay(dialogRecord.sha256, next);
  $('book-dialog').close();
  await loadLibrary();
  await renderLibrary();
});

$('book-remove').addEventListener('click', () => {
  if (!dialogRecord) return;
  const meta = displayMetadata(dialogRecord, library.overlays.get(dialogRecord.sha256));
  $('remove-text').textContent =
    `This deletes the stored copy of "${meta.title}" (${formatBytes(dialogRecord.size)}) ` +
    'from this browser. Your original file elsewhere is untouched.';
  $('keep-state').checked = true;
  $('book-dialog').close();
  $('remove-dialog').showModal();
});

$('remove-confirm').addEventListener('click', async () => {
  if (!dialogRecord) return;
  const { sha256 } = dialogRecord;
  await byteStore.remove(`books/${sha256}`);
  await byteStore.remove(`covers/${sha256}`);
  await records.deleteBook(sha256);
  if (!$('keep-state').checked) {
    await records.deleteProgress(sha256);
    await records.deleteOverlay(sha256);
  }
  $('remove-dialog').close();
  dialogRecord = null;
  await loadLibrary();
  await renderLibrary();
});

// ---------- Storage health ----------
$('storage-button').addEventListener('click', async () => {
  const health = await storageHealth();
  const body = $('storage-body');
  body.innerHTML = '';
  const table = document.createElement('table');
  table.className = 'storage-table';
  const rows = [
    ['Book bytes stored in', health.backend],
    ['Browser storage used', health.usage == null ? 'Not reported by this browser' : formatBytes(health.usage)],
    ['Browser storage quota', health.quota == null ? 'Not reported by this browser' : formatBytes(health.quota)],
    ['Persistent storage', health.persisted
      ? 'Granted: the browser will not auto-evict this library under storage pressure.'
      : 'Not granted: the browser may evict this library under storage pressure.'],
    ['Books', String(library.books.length)],
  ];
  for (const [label, value] of rows) {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.textContent = label;
    const td = document.createElement('td');
    td.textContent = value;
    tr.append(th, td);
    table.append(tr);
  }
  body.append(table);
  if (library.books.length) {
    const heading = document.createElement('h3');
    heading.textContent = 'Per-book bytes';
    body.append(heading);
    const perBook = document.createElement('table');
    perBook.className = 'storage-table';
    for (const record of library.books) {
      const meta = displayMetadata(record, library.overlays.get(record.sha256));
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.textContent = meta.title;
      const td = document.createElement('td');
      td.textContent = formatBytes(record.size);
      tr.append(th, td);
      perBook.append(tr);
    }
    body.append(perBook);
  }
  const warning = document.createElement('p');
  warning.className = 'storage-warning';
  warning.textContent =
    'Clearing site data deletes this library and its reading state. ' +
    'Keep your original EPUB files; reimporting the same file restores identity by content hash.';
  body.append(warning);
  $('persist-button').disabled = health.persisted;
  $('persist-button').textContent = health.persisted
    ? 'Persistent storage granted'
    : 'Request persistent storage';
  $('storage-dialog').showModal();
});

$('persist-button').addEventListener('click', async () => {
  const granted = await requestPersistence();
  $('persist-button').textContent = granted
    ? 'Persistent storage granted'
    : 'Request refused by this browser';
  $('persist-button').disabled = granted;
});

// ---------- Reader ----------
const reader = {
  book: null,
  record: null,
  spineIndex: 0,
  fraction: 0,
  page: 0,
  pages: 1,
  settings: mergeReaderSettings(null, null),
  tocEntries: [], // {label, spineIndex}
  blockedRemote: 0,
};

const GLOBAL_SETTINGS_KEY = 'lfer-reader-settings-default';
function globalSettings() {
  try {
    return sanitizeReaderSettings(JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_KEY) || 'null'));
  } catch {
    return {};
  }
}

const PAGE_THEMES = {
  light: { bg: '#fffdf8', ink: '#2b2620', accent: '#b45309' },
  sepia: { bg: '#f4e8d0', ink: '#433422', accent: '#9a5b13' },
  dark: { bg: '#1c242f', ink: '#e8e2d6', accent: '#f0a832' },
};
function resolvedPageTheme() {
  const choice = reader.settings.pageTheme;
  if (choice !== 'auto') return PAGE_THEMES[choice];
  return document.documentElement.dataset.theme === 'dark' ? PAGE_THEMES.dark : PAGE_THEMES.light;
}

function readerCss() {
  const { bg, ink, accent } = resolvedPageTheme();
  const settings = reader.settings;
  const size = Math.round(19 * settings.fontScale);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reader.book && reader.book.fixedLayout) {
    return `html,body{margin:0;background:${bg};color:${ink};}` +
      'body{padding:16px;text-align:center;}' +
      'img,svg{max-width:100%;max-height:calc(100vh - 32px);height:auto;object-fit:contain;}';
  }
  const marginPad = { narrow: 20, normal: 36, wide: 72 }[settings.margins];
  // Cap the text measure on wide screens: extra width becomes margin,
  // so lines stay readable in the full-viewport stage.
  const frameWidth = $('reader-frame').clientWidth || window.innerWidth;
  const measureCap = { narrow: 860, normal: 760, wide: 640 }[settings.margins];
  const padX = Math.max(marginPad, Math.round((frameWidth - measureCap) / 2));
  const family = settings.fontFamily === 'serif'
    ? "font-family:Georgia,'Times New Roman',serif;"
    : settings.fontFamily === 'sans'
      ? "font-family:system-ui,-apple-system,'Segoe UI',sans-serif;"
      : '';
  const align = settings.alignment === 'book' ? '' : `text-align:${settings.alignment};`;
  return `html{height:100%;background:${bg};}` +
    `body{margin:0;height:100vh;box-sizing:border-box;padding:84px ${padX}px 96px;` +
    `background:${bg};color:${ink};${family}` +
    `font-size:${size}px;line-height:${settings.lineHeight};${align}` +
    `column-width:calc(100vw - ${padX * 2}px);column-gap:${padX * 2}px;column-fill:auto;overflow:hidden;` +
    (reduced ? '' : 'transition:transform 160ms ease;') + '}' +
    `a{color:${accent};}img,svg{max-width:100%;max-height:calc(100vh - 56px);height:auto;object-fit:contain;}` +
    'table{border-collapse:collapse;max-width:100%;}td,th{padding:4px 8px;}' +
    '[data-blocked-remote]{outline:1px dashed currentColor;min-height:1em;}';
}

// Chrome show/hide: visible on open, auto-hides, tap center or mouse
// movement brings it back, page turns hide it again.
let chromeTimer = null;
function showChrome(autoHide = true) {
  $('reader-stage').classList.remove('chrome-hidden');
  clearTimeout(chromeTimer);
  if (autoHide) {
    chromeTimer = setTimeout(() => {
      if ($('toc-panel').hidden && $('reader-settings').hidden && $('reader-hint').hidden) {
        $('reader-stage').classList.add('chrome-hidden');
      }
    }, 3200);
  }
}
function hideChrome() {
  clearTimeout(chromeTimer);
  $('reader-stage').classList.add('chrome-hidden');
}
function toggleChrome() {
  if ($('reader-stage').classList.contains('chrome-hidden')) showChrome();
  else hideChrome();
}

async function openBook(sha256) {
  const record = library.books.find((b) => b.sha256 === sha256);
  if (!record) return;
  const bytes = await byteStore.get(`books/${sha256}`);
  if (!bytes) {
    showNotice(
      'The stored copy of this book is missing (site data may have been cleared). Reimport the file to restore it.');
    return;
  }
  if (reader.book) reader.book.revokeBlobs();
  reader.book = await EpubBook.open(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  reader.record = record;
  const perBook = await records.getSettings(sha256).catch(() => null);
  reader.settings = mergeReaderSettings(globalSettings(), perBook);
  // Migrate the v0.1.0 global font scale once, as the global default.
  const legacyScale = Number(localStorage.getItem('lfer-font-scale'));
  if (legacyScale && !perBook && !localStorage.getItem(GLOBAL_SETTINGS_KEY)) {
    reader.settings = mergeReaderSettings({ fontScale: legacyScale }, null);
  }
  const saved = library.progress.get(sha256);
  reader.spineIndex = saved ? Math.min(saved.spineIndex, reader.book.spine.length - 1) : 0;
  reader.fraction = saved ? saved.fraction : 0;
  const meta = displayMetadata(record, library.overlays.get(sha256));
  $('reader-book-title').textContent = meta.title;
  $('reader-frame').title = `Book content: ${meta.title}`;
  reader.tocEntries = reader.book.toc.map((entry) => ({
    label: entry.label,
    spineIndex: reader.book.spineIndexForHref(entry.href),
  }));
  $('library-view').hidden = true;
  $('reader-view').hidden = false;
  document.body.classList.add('reader-open');
  renderToc();
  renderTicks();
  syncSettingsControls();
  await renderChapter(reader.spineIndex, reader.fraction);
  showChrome();
  if (!localStorage.getItem('lfer-reader-hint-seen')) {
    $('reader-hint').hidden = false;
    showChrome(false);
  }
}

function dismissHint() {
  $('reader-hint').hidden = true;
  try { localStorage.setItem('lfer-reader-hint-seen', '1'); } catch { /* session only */ }
  showChrome();
}
$('reader-hint-dismiss').addEventListener('click', dismissHint);
$('reader-hint').addEventListener('click', (event) => {
  if (event.target === $('reader-hint')) dismissHint();
});

function renderToc() {
  const panel = $('toc-panel');
  panel.innerHTML = '<h2>Contents</h2>';
  for (const entry of reader.tocEntries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = entry.label;
    if (entry.spineIndex === reader.spineIndex) {
      button.className = 'current';
      button.setAttribute('aria-current', 'true');
    }
    button.addEventListener('click', async () => {
      panel.hidden = true;
      $('toc-button').setAttribute('aria-expanded', 'false');
      await renderChapter(entry.spineIndex, 0);
      showChrome();
    });
    panel.append(button);
  }
}

function renderTicks() {
  const ticks = chapterTicks(reader.tocEntries.map((e) => e.spineIndex), reader.book.spine.length);
  const box = $('scrubber-ticks');
  box.innerHTML = '';
  for (const tick of ticks) {
    const span = document.createElement('span');
    span.style.left = `${tick.percent}%`;
    box.append(span);
  }
}

async function renderChapter(index, fraction) {
  reader.spineIndex = Math.min(reader.book.spine.length - 1, Math.max(0, index));
  reader.fraction = fraction;
  const { doc, blockedRemote } = await reader.book.chapterDocument(reader.spineIndex, readerCss());
  reader.blockedRemote = blockedRemote;
  const frame = $('reader-frame');
  await new Promise((resolve) => {
    frame.onload = resolve;
    frame.srcdoc = doc;
  });
  const docEl = frame.contentDocument;
  if (docEl) {
    docEl.addEventListener('click', onChapterClick);
    // Mouse movement inside the page must show chrome too; the iframe
    // covers the stage, so stage mousemove alone never fires there.
    docEl.addEventListener('mousemove', () => showChrome());
    attachSwipe(docEl);
    if (reader.book.fixedLayout) {
      reader.pages = 1;
      reader.page = 0;
    } else {
      const width = frame.clientWidth;
      reader.pages = Math.max(1, Math.round(docEl.body.scrollWidth / width));
      reader.page = Math.min(reader.pages - 1, Math.round(fraction * (reader.pages - 1)));
      applyPageTransform();
    }
  }
  updateReaderLabels();
  renderToc();
  await saveProgress();
}

function applyPageTransform() {
  const frame = $('reader-frame');
  const docEl = frame.contentDocument;
  if (!docEl || reader.book.fixedLayout) return;
  docEl.body.style.transform = `translateX(${-reader.page * frame.clientWidth}px)`;
}

function currentFraction() {
  if (reader.pages <= 1) return 0;
  return reader.page / (reader.pages - 1);
}

async function saveProgress() {
  if (!reader.record) return;
  reader.fraction = currentFraction();
  const record = progressRecord({
    book: reader.record.sha256,
    href: reader.book.spine[reader.spineIndex].href,
    spineIndex: reader.spineIndex,
    fraction: reader.fraction,
    spineCount: reader.book.spine.length,
    deviceLabel: deviceLabel(),
    nowIso: nowIso(),
  });
  await records.putProgress(record);
  library.progress.set(record.book, record);
  updateReaderLabels(record);
}

function updateReaderLabels(progress) {
  if (!reader.book) return;
  const record = progress || library.progress.get(reader.record?.sha256);
  const chapter = chapterLabelFor(reader.tocEntries, reader.spineIndex);
  const page = reader.book.fixedLayout ? '' : ` · page ${reader.page + 1} of ${reader.pages}`;
  const blocked = reader.blockedRemote > 0
    ? ` · ${reader.blockedRemote} remote resource${reader.blockedRemote === 1 ? '' : 's'} blocked`
    : '';
  $('reader-position').textContent = `${chapter}${page}${blocked}`;
  const progression = record ? record.progression : 0;
  $('reader-progress-label').textContent = percentLabel(progression);
  const slider = $('progress-slider');
  if (document.activeElement !== slider) slider.value = String(Math.round(progression * 1000));
  slider.setAttribute('aria-valuetext', `${chapter}, ${percentLabel(progression)}`);
  $('scrubber-label').textContent = `${chapter} · ${percentLabel(progression)}`;
}

async function turnPage(direction) {
  if (!reader.book) return;
  hideChrome();
  if (!reader.book.fixedLayout) {
    const nextPage = reader.page + direction;
    if (nextPage >= 0 && nextPage < reader.pages) {
      reader.page = nextPage;
      applyPageTransform();
      await saveProgress();
      return;
    }
  }
  const nextIndex = reader.spineIndex + direction;
  if (nextIndex < 0 || nextIndex >= reader.book.spine.length) return;
  await renderChapter(nextIndex, direction > 0 ? 0 : 1);
}

function onChapterClick(event) {
  const link = event.target.closest('a[href]');
  if (link) {
    const href = link.getAttribute('href');
    if (/^https?:\/\//i.test(href)) {
      event.preventDefault();
      window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    event.preventDefault();
    const current = reader.book.spine[reader.spineIndex].href;
    const baseDir = current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '';
    const target = href.split('#')[0];
    if (!target) return;
    const parts = baseDir ? baseDir.split('/') : [];
    for (const part of decodeURIComponent(target).split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    renderChapter(reader.book.spineIndexForHref(parts.join('/')), 0);
    return;
  }
  // Tap zones inside the page: edges turn, center toggles chrome. The
  // overlay zones cover the outer 15 percent; this handles the rest.
  const frame = $('reader-frame');
  const x = event.clientX / Math.max(1, frame.clientWidth);
  if (x < 0.25) turnPage(-1);
  else if (x > 0.75) turnPage(1);
  else toggleChrome();
}

$('page-next').addEventListener('click', () => turnPage(1));
$('page-prev').addEventListener('click', () => turnPage(-1));
$('footer-next').addEventListener('click', () => { turnPage(1); showChrome(); });
$('footer-prev').addEventListener('click', () => { turnPage(-1); showChrome(); });
$('reader-stage').addEventListener('mousemove', () => {
  if (!$('reader-view').hidden) showChrome();
});
document.addEventListener('keydown', (event) => {
  if ($('reader-view').hidden) return;
  if (event.target.closest('input, select, textarea')) return;
  if (event.key === 'ArrowRight' || event.key === ' ') {
    event.preventDefault();
    turnPage(1);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    turnPage(-1);
  } else if (event.key === 'Escape') {
    if (!$('toc-panel').hidden || !$('reader-settings').hidden) {
      $('toc-panel').hidden = true;
      $('reader-settings').hidden = true;
      showChrome();
    } else {
      closeReader();
    }
  }
});

// Progress slider: label follows while scrubbing, jump on release.
$('progress-slider').addEventListener('input', (event) => {
  if (!reader.book) return;
  showChrome(false);
  const progression = Number(event.target.value) / 1000;
  const { spineIndex } = progressionToPosition(progression, reader.book.spine.length);
  const chapter = chapterLabelFor(reader.tocEntries, spineIndex);
  $('scrubber-label').textContent = `${chapter} · ${percentLabel(progression)}`;
  $('reader-progress-label').textContent = percentLabel(progression);
  event.target.setAttribute('aria-valuetext', `${chapter}, ${percentLabel(progression)}`);
});
$('progress-slider').addEventListener('change', async (event) => {
  if (!reader.book) return;
  const progression = Number(event.target.value) / 1000;
  const { spineIndex, fraction } = progressionToPosition(progression, reader.book.spine.length);
  await renderChapter(spineIndex, fraction);
  showChrome();
});

let touchStartX = null;
function attachSwipe(docEl) {
  docEl.addEventListener('touchstart', (e) => { touchStartX = e.touches[0].clientX; }, { passive: true });
  docEl.addEventListener('touchend', (e) => {
    if (touchStartX == null) return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    touchStartX = null;
    if (Math.abs(dx) > 48) turnPage(dx < 0 ? 1 : -1);
  }, { passive: true });
}

$('toc-button').addEventListener('click', () => {
  const panel = $('toc-panel');
  panel.hidden = !panel.hidden;
  $('reader-settings').hidden = true;
  $('toc-button').setAttribute('aria-expanded', String(!panel.hidden));
  showChrome(false);
});
$('settings-button').addEventListener('click', () => {
  const panel = $('reader-settings');
  panel.hidden = !panel.hidden;
  $('toc-panel').hidden = true;
  $('settings-button').setAttribute('aria-expanded', String(!panel.hidden));
  showChrome(false);
});

// Typography and page theme settings, per book over a global default.
function syncSettingsControls() {
  $('setting-font-family').value = reader.settings.fontFamily;
  $('setting-line-height').value = String(reader.settings.lineHeight);
  $('setting-margins').value = reader.settings.margins;
  $('setting-alignment').value = reader.settings.alignment;
  $('setting-page-theme').value = reader.settings.pageTheme;
}
async function updateSettings(patch) {
  reader.settings = mergeReaderSettings(reader.settings, patch);
  if (reader.record) {
    await records.putSettings(reader.record.sha256, sanitizeReaderSettings(reader.settings));
  }
  syncSettingsControls();
  if (reader.book) await renderChapter(reader.spineIndex, currentFraction());
  showChrome(false);
}
$('font-up').addEventListener('click', () => updateSettings({ fontScale: reader.settings.fontScale + 0.1 }));
$('font-down').addEventListener('click', () => updateSettings({ fontScale: reader.settings.fontScale - 0.1 }));
$('setting-font-family').addEventListener('change', (e) => updateSettings({ fontFamily: e.target.value }));
$('setting-line-height').addEventListener('change', (e) => updateSettings({ lineHeight: Number(e.target.value) }));
$('setting-margins').addEventListener('change', (e) => updateSettings({ margins: e.target.value }));
$('setting-alignment').addEventListener('change', (e) => updateSettings({ alignment: e.target.value }));
$('setting-page-theme').addEventListener('change', (e) => updateSettings({ pageTheme: e.target.value }));
$('setting-make-default').addEventListener('click', () => {
  try {
    localStorage.setItem(GLOBAL_SETTINGS_KEY, JSON.stringify(sanitizeReaderSettings(reader.settings)));
  } catch { /* private browsing: default lasts this session only */ }
  showNotice('Saved as the default for books without their own settings.', false);
});
$('setting-reset').addEventListener('click', async () => {
  if (reader.record) await records.deleteSettings(reader.record.sha256);
  reader.settings = mergeReaderSettings(globalSettings(), null);
  syncSettingsControls();
  if (reader.book) await renderChapter(reader.spineIndex, currentFraction());
  showChrome(false);
});

async function closeReader() {
  await saveProgress();
  if (reader.book) reader.book.revokeBlobs();
  reader.book = null;
  reader.record = null;
  clearTimeout(chromeTimer);
  $('reader-view').hidden = true;
  $('library-view').hidden = false;
  document.body.classList.remove('reader-open');
  await loadLibrary();
  await renderLibrary();
}
$('reader-back').addEventListener('click', closeReader);

let resizeTimer = null;
window.addEventListener('resize', () => {
  if (!reader.book || reader.book.fixedLayout) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderChapter(reader.spineIndex, currentFraction()), 200);
});

// ---------- Service worker with update prompt ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(`sw.js?v=${APP_VERSION}`).then((registration) => {
    const showUpdate = () => { $('update-banner').hidden = false; };
    if (registration.waiting && navigator.serviceWorker.controller) showUpdate();
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdate();
      });
    });
    $('update-button').addEventListener('click', () => {
      if (registration.waiting) registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    });
  }).catch(() => {
    // Offline shell is an enhancement; the library still works without it.
  });
  // Reload only when an update takes over. The first install claiming
  // this page must not yank the reader back to the library.
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });
}
$('update-dismiss').addEventListener('click', () => { $('update-banner').hidden = true; });

// ---------- Boot ----------
loadLibrary().then(renderLibrary);
