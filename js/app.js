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
} from './model.js?v=0.1.0';
import { EpubBook } from './epub.js?v=0.1.0';
import { records, byteStore, storageHealth, requestPersistence } from './db.js?v=0.1.0';
import { storedMode, applyTheme, setMode, watchSystemTheme } from './theme.js?v=0.1.0';

const $ = (id) => document.getElementById(id);
const nowIso = () => new Date().toISOString();
const deviceLabel = () => {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android browser';
  if (/iPhone|iPad/i.test(ua)) return 'iOS browser';
  return 'desktop browser';
};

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
      if (reader.book) renderChapter(reader.spineIndex, reader.fraction);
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
  if (reader.book) renderChapter(reader.spineIndex, reader.fraction);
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
    const fallback = document.createElement('span');
    fallback.className = 'cover-fallback';
    fallback.textContent = meta.title;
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
  if (progress && progress.progression > 0) {
    const bar = document.createElement('div');
    bar.className = 'book-progress';
    const fill = document.createElement('span');
    fill.style.width = percentLabel(progress.progression);
    bar.append(fill);
    metaBox.append(bar);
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
  return card;
}

// ---------- Import ----------
async function importFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const report = [];
  for (const file of files) {
    const kind = classifyFile(file.name, file.type);
    if (kind === 'pdf' || kind === 'cbz') {
      report.push(`${file.name}: ${kind.toUpperCase()} support arrives in v0.2, not imported.`);
      continue;
    }
    if (kind !== 'epub') {
      report.push(`${file.name}: unsupported file type, not imported.`);
      continue;
    }
    try {
      const buffer = await file.arrayBuffer();
      const sha256 = await sha256Hex(buffer);
      const existing = await records.getBook(sha256);
      if (importDecision(existing, sha256) === 'duplicate') {
        const meta = displayMetadata(existing, library.overlays.get(sha256));
        report.push(`${file.name}: already in library as "${meta.title}", nothing changed.`);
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
      report.push(
        `${file.name}: imported as "${meta.title}", copied into browser storage (${formatBytes(file.size)}).`);
    } catch (error) {
      report.push(`${file.name}: could not import (${error.message}).`);
    }
  }
  $('import-report').textContent = report.join(' ');
  await loadLibrary();
  await renderLibrary();
}

$('file-input').addEventListener('change', (event) => {
  importFiles(event.target.files);
  event.target.value = '';
});

const dropZone = $('drop-zone');
for (const eventName of ['dragenter', 'dragover']) {
  document.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add('dragging');
  });
}
for (const eventName of ['dragleave', 'drop']) {
  document.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove('dragging');
  });
}
document.addEventListener('drop', (event) => {
  if (event.dataTransfer) importFiles(event.dataTransfer.files);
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
  fontScale: Number(localStorage.getItem('lfer-font-scale')) || 1,
};

function readerCss() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const bg = dark ? '#1c242f' : '#fffdf8';
  const ink = dark ? '#e8e2d6' : '#2b2620';
  const accent = dark ? '#f0a832' : '#b45309';
  const size = Math.round(19 * reader.fontScale);
  if (reader.book && reader.book.fixedLayout) {
    return `html,body{margin:0;background:${bg};color:${ink};}` +
      'body{padding:16px;text-align:center;}' +
      'img,svg{max-width:100%;max-height:calc(100vh - 230px);height:auto;object-fit:contain;}';
  }
  return `html{height:100%;background:${bg};}` +
    `body{margin:0;height:100vh;box-sizing:border-box;padding:28px 36px;` +
    `background:${bg};color:${ink};font-family:Georgia,'Times New Roman',serif;` +
    `font-size:${size}px;line-height:1.6;` +
    'column-width:calc(100vw - 72px);column-gap:72px;column-fill:auto;overflow:hidden;' +
    'transition:transform 160ms ease;}' +
    `a{color:${accent};}img,svg{max-width:100%;max-height:calc(100vh - 230px);height:auto;object-fit:contain;}` +
    'table{border-collapse:collapse;max-width:100%;}td,th{padding:4px 8px;}' +
    '[data-blocked-remote]{outline:1px dashed currentColor;min-height:1em;}';
}

async function openBook(sha256) {
  const record = library.books.find((b) => b.sha256 === sha256);
  if (!record) return;
  const bytes = await byteStore.get(`books/${sha256}`);
  if (!bytes) {
    $('import-report').textContent =
      'The stored copy of this book is missing (site data may have been cleared). Reimport the file to restore it.';
    return;
  }
  if (reader.book) reader.book.revokeBlobs();
  reader.book = await EpubBook.open(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  reader.record = record;
  const saved = library.progress.get(sha256);
  reader.spineIndex = saved ? Math.min(saved.spineIndex, reader.book.spine.length - 1) : 0;
  reader.fraction = saved ? saved.fraction : 0;
  const meta = displayMetadata(record, library.overlays.get(sha256));
  $('reader-book-title').textContent = meta.title;
  $('library-view').hidden = true;
  $('reader-view').hidden = false;
  document.querySelector('.site-footer').hidden = true;
  renderToc();
  await renderChapter(reader.spineIndex, reader.fraction);
  window.scrollTo(0, 0);
}

function renderToc() {
  const panel = $('toc-panel');
  panel.innerHTML = '<h2>Contents</h2>';
  for (const entry of reader.book.toc) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = entry.label;
    const index = reader.book.spineIndexForHref(entry.href);
    if (index === reader.spineIndex) button.className = 'current';
    button.addEventListener('click', async () => {
      panel.hidden = true;
      await renderChapter(index, 0);
    });
    panel.append(button);
  }
}

async function renderChapter(index, fraction) {
  reader.spineIndex = Math.min(reader.book.spine.length - 1, Math.max(0, index));
  reader.fraction = fraction;
  const { doc, blockedRemote } = await reader.book.chapterDocument(reader.spineIndex, readerCss());
  const frame = $('reader-frame');
  await new Promise((resolve) => {
    frame.onload = resolve;
    frame.srcdoc = doc;
  });
  const docEl = frame.contentDocument;
  if (docEl) {
    docEl.addEventListener('click', onChapterClick);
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
  if (blockedRemote > 0) {
    $('reader-position').textContent =
      `${blockedRemote} remote resource${blockedRemote === 1 ? '' : 's'} blocked in this section.`;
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
  const record = progress || library.progress.get(reader.record?.sha256);
  const section = `Section ${reader.spineIndex + 1} of ${reader.book.spine.length}`;
  const page = reader.book.fixedLayout ? '' : ` · page ${reader.page + 1} of ${reader.pages}`;
  if (!$('reader-position').textContent.includes('blocked')) {
    $('reader-position').textContent = section + page;
  } else {
    $('reader-position').textContent = `${section}${page}`;
  }
  $('reader-progress-label').textContent = record
    ? `${percentLabel(record.progression)} of the book`
    : '';
}

async function turnPage(direction) {
  if (!reader.book) return;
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
  if (!link) return;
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
}

$('page-next').addEventListener('click', () => turnPage(1));
$('page-prev').addEventListener('click', () => turnPage(-1));
$('footer-next').addEventListener('click', () => turnPage(1));
$('footer-prev').addEventListener('click', () => turnPage(-1));
document.addEventListener('keydown', (event) => {
  if ($('reader-view').hidden) return;
  if (event.key === 'ArrowRight' || event.key === ' ') {
    event.preventDefault();
    turnPage(1);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    turnPage(-1);
  } else if (event.key === 'Escape') {
    closeReader();
  }
});

let touchStartX = null;
$('reader-frame').addEventListener('load', () => {
  const docEl = $('reader-frame').contentDocument;
  if (!docEl) return;
  docEl.addEventListener('touchstart', (e) => { touchStartX = e.touches[0].clientX; }, { passive: true });
  docEl.addEventListener('touchend', (e) => {
    if (touchStartX == null) return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    touchStartX = null;
    if (Math.abs(dx) > 48) turnPage(dx < 0 ? 1 : -1);
  }, { passive: true });
});

$('toc-button').addEventListener('click', () => {
  $('toc-panel').hidden = !$('toc-panel').hidden;
});
$('font-up').addEventListener('click', () => adjustFont(0.1));
$('font-down').addEventListener('click', () => adjustFont(-0.1));
function adjustFont(delta) {
  reader.fontScale = Math.min(1.8, Math.max(0.7, reader.fontScale + delta));
  localStorage.setItem('lfer-font-scale', String(reader.fontScale));
  if (reader.book) renderChapter(reader.spineIndex, currentFraction());
}

async function closeReader() {
  await saveProgress();
  if (reader.book) reader.book.revokeBlobs();
  reader.book = null;
  reader.record = null;
  $('reader-view').hidden = true;
  $('library-view').hidden = false;
  document.querySelector('.site-footer').hidden = false;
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
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
}
$('update-dismiss').addEventListener('click', () => { $('update-banner').hidden = true; });

// ---------- Boot ----------
loadLibrary().then(renderLibrary);
