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
  ANNOTATION_COLORS,
  createAnnotation,
  sanitizeAnnotation,
  annotationContext,
  searchSections,
  libraryView,
  continueReading,
  storageImportWarning,
  exportState,
  annotationsMarkdown,
  mergeImportedState,
  findQuoteAnchor,
  annotationNeedsRepair,
} from './model.js?v=0.4.0';
import {
  planDirectoryImport,
  sourceFolderFor,
  groupBooksByFolder,
  filesFromLaunchParams,
  shouldOfferUpdate,
} from './platform.js?v=0.4.0';
import { EpubBook } from './epub.js?v=0.4.0';
import { CbzBook } from './formats.js?v=0.4.0';
import { PdfBook } from './pdf.js?v=0.4.0';
import { records, byteStore, storageHealth, requestPersistence } from './db.js?v=0.4.0';
import { storedMode, applyTheme, setMode, watchSystemTheme } from './theme.js?v=0.4.0';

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
  const actionsBox = $('toast-actions');
  actionsBox.innerHTML = '';
  for (const action of model.actions || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action.label;
    button.addEventListener('click', () => { toast.hidden = true; openBook(action.sha256); });
    actionsBox.append(button);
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
      if (reader.book && reader.kind === 'epub') renderUnit(reader.unitIndex, currentFraction());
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
  if (reader.book && reader.kind === 'epub') renderUnit(reader.unitIndex, currentFraction());
});
applyTheme(storedMode());
renderThemePicker();

// ---------- Library state ----------
let library = {
  books: [], overlays: new Map(), progress: new Map(),
  annotations: [], settings: [],
};
let librarySort = localStorage.getItem('lfer-sort') || 'recent';
let libraryStatus = 'all';
let coverUrls = [];
let libraryRenderToken = 0;
let layout = localStorage.getItem('lfer-layout') === 'list' ? 'list' : 'grid';

async function loadLibrary() {
  const [books, overlays, progress, annotations, settings] = await Promise.all([
    records.allBooks(),
    records.allOverlays(),
    records.allProgress(),
    records.allAnnotations(),
    records.allSettings(),
  ]);
  library = {
    books: books.map((book) => ({ format: 'epub', ...book })),
    overlays: new Map(overlays.map((o) => [o.sha256, o])),
    progress: new Map(progress.map((p) => [p.book, p])),
    annotations: annotations.map(sanitizeAnnotation).filter(Boolean),
    settings,
  };
}

async function renderLibrary() {
  const renderToken = ++libraryRenderToken;
  for (const url of coverUrls) URL.revokeObjectURL(url);
  coverUrls = [];
  const filter = $('search-input').value;
  const grid = $('book-grid');
  grid.className = layout === 'list' ? 'book-grid list' : 'book-grid';
  $('grid-button').setAttribute('aria-pressed', String(layout === 'grid'));
  $('list-button').setAttribute('aria-pressed', String(layout === 'list'));
  $('sort-select').value = librarySort;
  document.querySelectorAll('[data-status-filter]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.statusFilter === libraryStatus));
  });
  grid.innerHTML = '';
  const visible = libraryView(library.books, library.overlays, library.progress, {
    filter, sort: librarySort, status: libraryStatus,
  });
  $('empty-state').hidden = library.books.length > 0;
  $('filtered-empty').hidden = !(library.books.length && !visible.length);
  $('drop-zone').classList.toggle('collapsed', library.books.length > 0);
  const continueRows = continueReading(library.books, library.overlays, library.progress);
  $('continue-section').hidden = !continueRows.length;
  const continueRow = $('continue-row');
  continueRow.innerHTML = '';
  for (const row of continueRows) {
    const card = await bookCard(row.record, true);
    if (renderToken !== libraryRenderToken) return;
    continueRow.append(card);
  }
  if ($('group-folder').checked) {
    for (const group of groupBooksByFolder(visible)) {
      const heading = document.createElement('h2');
      heading.className = 'folder-heading';
      heading.textContent = `${group.folder} (${group.items.length})`;
      grid.append(heading);
      for (const row of group.items) {
        const card = await bookCard(row.record);
        if (renderToken !== libraryRenderToken) return;
        grid.append(card);
      }
    }
  } else {
    for (const row of visible) {
      const card = await bookCard(row.record);
      if (renderToken !== libraryRenderToken) return;
      grid.append(card);
    }
  }
  await renderSavedFolders();
}

async function bookCard(record, compact = false) {
  const meta = displayMetadata(record, library.overlays.get(record.sha256));
  const progress = library.progress.get(record.sha256);
  const card = document.createElement('article');
  card.className = 'book-card';
  card.dataset.sha256 = record.sha256;

  const coverButton = document.createElement('button');
  coverButton.type = 'button';
  coverButton.className = 'book-cover';
  const coverBytes = record.hasCover ? await byteStore.get(`covers/${record.sha256}`) : null;
  if (coverBytes) {
    coverButton.setAttribute('aria-label', `Open ${meta.title}`);
    const url = URL.createObjectURL(
      new Blob([coverBytes], { type: record.coverMediaType || 'image/jpeg' }));
    coverUrls.push(url);
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    coverButton.append(img);
  } else {
    const spec = placeholderCover(meta.title, meta.authorSource === 'unknown' ? '' : meta.author);
    // No aria-label here: the accessible name comes from the visible
    // placeholder text with a visually hidden "Open" prefix, so name and
    // visible text agree (axe label-content-name-mismatch).
    const openPrefix = document.createElement('span');
    openPrefix.className = 'sr-only';
    openPrefix.textContent = 'Open ';
    coverButton.append(openPrefix);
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
  const formatChip = document.createElement('span');
  formatChip.className = 'book-format';
  formatChip.textContent = record.format || 'epub';
  metaBox.append(formatChip);
  if (meta.titleSource === 'filename') {
    const note = document.createElement('span');
    note.className = 'book-note';
    note.textContent = 'Title from filename (no embedded metadata)';
    metaBox.append(note);
  }
  const size = document.createElement('span');
  size.className = 'book-note';
  const formatLabel = (record.format || 'epub').toUpperCase();
  size.textContent = `${formatBytes(record.size)} · ${formatLabel}${record.fixedLayout ? ' · fixed layout' : ''}` +
    (record.pageCount ? ` · ${record.pageCount} pages` : '') +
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
  card.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    openContextMenu(record, event.clientX, event.clientY);
  });
  let longPressTimer = null;
  card.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch') return;
    longPressTimer = setTimeout(() => openContextMenu(record, event.clientX, event.clientY), 650);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointermove']) {
    card.addEventListener(type, () => clearTimeout(longPressTimer));
  }
  if (compact) card.classList.add('continue-card');
  return card;
}

// ---------- Import ----------
function setImportProgress(done, total, label) {
  const box = $('import-progress');
  box.hidden = total === 0;
  $('import-progress-label').textContent = label;
  const bar = $('import-progress-bar');
  bar.max = Math.max(1, total);
  bar.value = done;
}

async function inspectImport(kind, buffer) {
  if (kind === 'epub') {
    const book = await EpubBook.open(buffer);
    return {
      metadata: book.metadata,
      cover: await book.coverBytes().catch(() => null),
      spineCount: book.spine.length,
      pageCount: null,
      fixedLayout: book.fixedLayout,
      hasText: true,
    };
  }
  if (kind === 'cbz') {
    const book = await CbzBook.open(buffer);
    return {
      metadata: book.metadata,
      cover: await book.coverBytes().catch(() => null),
      spineCount: book.pages.length,
      pageCount: book.pages.length,
      fixedLayout: false,
      hasText: false,
    };
  }
  const book = await PdfBook.open(new Uint8Array(buffer));
  try {
    return {
      metadata: book.metadata,
      cover: await book.coverBytes().catch(() => null),
      spineCount: book.pageCount,
      pageCount: book.pageCount,
      fixedLayout: false,
      hasText: await book.sampleHasText().catch(() => false),
    };
  } finally {
    await book.destroy();
  }
}

async function importFiles(fileList, options = {}) {
  const files = [...fileList];
  const mode = options.mode === 'inplace' ? 'inplace' : 'copy';
  if (!files.length) return;
  const report = [];
  const totalBytes = mode === 'inplace' ? 0 : files.reduce((sum, file) => sum + file.size, 0);
  const warning = storageImportWarning(totalBytes, await storageHealth().catch(() => null));
  if (warning.level === 'blocked') {
    showToast({
      summary: warning.message,
      sticky: true,
      details: ['Free browser storage or import fewer files, then try again. Nothing was imported.'],
    });
    return;
  }
  if (warning.level === 'warning') {
    report.push({ kind: 'refused', message: warning.message });
  }
  for (const [index, file] of files.entries()) {
    setImportProgress(index, files.length, `Importing ${index + 1} of ${files.length}: ${file.name}`);
    const kind = classifyFile(file.name, file.type);
    if (!['epub', 'pdf', 'cbz'].includes(kind)) {
      const hint = file.name.toLowerCase().endsWith('.cbr')
        ? 'CBR uses a different archive format and is not supported; convert it to CBZ first.'
        : 'Unsupported file type. EPUB, PDF, and CBZ are supported.';
      report.push({ kind: 'refused', message: `${file.name}: ${hint}` });
      continue;
    }
    try {
      const buffer = await file.arrayBuffer();
      const sha256 = await sha256Hex(buffer);
      const existing = await records.getBook(sha256);
      if (importDecision(existing, sha256) === 'duplicate') {
        const meta = displayMetadata(existing, library.overlays.get(sha256));
        report.push({ kind: 'duplicate', sha256, title: meta.title, message: `${file.name}: already in library as "${meta.title}", nothing changed.` });
        continue;
      }
      const inspected = await inspectImport(kind, buffer);
      const handle = options.handles?.get(file.name) || null;
      if (mode === 'inplace' && handle) {
        await records.putHandle(sha256, handle, { kind: 'file', name: file.name });
      } else {
        await byteStore.put(
          `books/${sha256}`,
          new Uint8Array(buffer),
          kind === 'pdf' ? 'application/pdf' : kind === 'cbz' ? 'application/vnd.comicbook+zip' : 'application/epub+zip',
        );
      }
      if (inspected.cover) {
        await byteStore.put(`covers/${sha256}`, inspected.cover.bytes, inspected.cover.mediaType);
      }
      const record = {
        sha256,
        format: kind,
        title: inspected.metadata.title || '',
        author: inspected.metadata.author || '',
        series: inspected.metadata.series || '',
        language: inspected.metadata.language || '',
        identifier: inspected.metadata.identifier || '',
        filename: file.name,
        size: file.size,
        spineCount: inspected.spineCount,
        pageCount: inspected.pageCount,
        fixedLayout: inspected.fixedLayout,
        hasText: inspected.hasText,
        hasCover: Boolean(inspected.cover),
        coverMediaType: inspected.cover ? inspected.cover.mediaType : '',
        sourceFolder: options.sourceFolder || sourceFolderFor(file.webkitRelativePath) || '',
        storage: mode === 'inplace' && handle ? 'in-place' : 'browser',
        addedAt: nowIso(),
      };
      await records.putBook(record);
      const meta = displayMetadata(record, library.overlays.get(sha256));
      const textNote = kind === 'pdf' && !inspected.hasText
        ? ' No text layer was found in the sampled pages, so search and highlighting may be unavailable.'
        : '';
      const storedNote = mode === 'inplace' && handle
        ? 'read in place from its folder, no copy made'
        : `copied into browser storage (${formatBytes(file.size)})`;
      report.push({ kind: 'imported', message:
        `${file.name}: imported as "${meta.title}", ${storedNote}.${textNote}` });
    } catch (error) {
      report.push({ kind: 'error', message: `${file.name}: could not import (${error.message}).` });
    }
  }
  setImportProgress(files.length, files.length, 'Import finished.');
  setTimeout(() => setImportProgress(0, 0, ''), 900);
  showToast(importToastModel(report));
  await loadLibrary();
  await renderLibrary();
}

$('file-input').addEventListener('change', (event) => {
  importFiles(event.target.files);
  event.target.value = '';
});

// ---------- Folder import (v0.3) ----------
// Chromium: showDirectoryPicker with stored handle, copy or read-in-place
// chosen explicitly with sizes shown. Elsewhere: webkitdirectory folder
// input, always a copy into browser storage and labeled as such. Nothing
// is copied or rescanned silently.
let pendingFolder = null;

async function collectDirectoryEntries(dirHandle, prefix = '') {
  const entries = [];
  for await (const handle of dirHandle.values()) {
    const path = prefix ? `${prefix}/${handle.name}` : handle.name;
    if (handle.kind === 'directory') {
      entries.push(...await collectDirectoryEntries(handle, path));
    } else {
      const file = await handle.getFile().catch(() => null);
      entries.push({
        name: handle.name, path, kind: 'file',
        size: file ? file.size : 0, handle, file,
      });
    }
  }
  return entries;
}

function openFolderDialog({ folderName, plan, canInPlace, onConfirm }) {
  pendingFolder = onConfirm;
  $('folder-dialog-title').textContent = `Import folder: ${folderName}`;
  $('folder-dialog-body').innerHTML = '';
  const summary = document.createElement('p');
  summary.textContent = plan.count
    ? `${plan.count} supported book file${plan.count === 1 ? '' : 's'} (${formatBytes(plan.totalBytes)})` +
      (plan.skipped ? `, ${plan.skipped} other file${plan.skipped === 1 ? '' : 's'} skipped.` : '.') +
      ' Duplicates already in the library are reported and left unchanged.'
    : 'No EPUB, PDF, or CBZ files were found in this folder.';
  $('folder-dialog-body').append(summary);
  const list = document.createElement('ul');
  list.className = 'folder-file-list';
  for (const entry of plan.files.slice(0, 50)) {
    const li = document.createElement('li');
    li.textContent = `${entry.path} (${formatBytes(entry.size)})`;
    list.append(li);
  }
  if (plan.files.length > 50) {
    const li = document.createElement('li');
    li.textContent = `...and ${plan.files.length - 50} more`;
    list.append(li);
  }
  $('folder-dialog-body').append(list);
  $('folder-inplace-row').hidden = !canInPlace;
  document.querySelector('input[name="folder-mode"][value="copy"]').checked = true;
  $('folder-import-confirm').disabled = !plan.count;
  $('folder-dialog').showModal();
}

$('folder-import-confirm').addEventListener('click', async () => {
  const mode = document.querySelector('input[name="folder-mode"]:checked')?.value || 'copy';
  $('folder-dialog').close();
  if (pendingFolder) await pendingFolder(mode);
  pendingFolder = null;
});

async function importFromDirectoryHandle(dirHandle) {
  const entries = await collectDirectoryEntries(dirHandle);
  const plan = planDirectoryImport(entries);
  openFolderDialog({
    folderName: dirHandle.name,
    plan,
    canInPlace: true,
    onConfirm: async (mode) => {
      await records.putHandle(`dir:${dirHandle.name}`, dirHandle,
        { kind: 'directory', name: dirHandle.name });
      const handles = new Map(plan.files.map((entry) => [entry.name, entry.handle]));
      await importFiles(plan.files.map((entry) => entry.file).filter(Boolean), {
        sourceFolder: dirHandle.name, mode, handles,
      });
    },
  });
}

$('folder-button').addEventListener('click', async () => {
  if (typeof window.showDirectoryPicker === 'function') {
    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
      await importFromDirectoryHandle(dirHandle);
    } catch (error) {
      if (error.name !== 'AbortError') {
        showNotice(`Folder import failed: ${error.message}`);
      }
    }
    return;
  }
  // Firefox and Safari have no directory handles: folder input fallback,
  // always copied into browser storage, and the dialog says so.
  $('folder-input').click();
});

$('folder-input').addEventListener('change', (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  const entries = files.map((file) => ({
    name: file.name, path: file.webkitRelativePath || file.name,
    kind: 'file', size: file.size, file,
  }));
  const plan = planDirectoryImport(entries);
  const folderName = sourceFolderFor(entries[0]?.path) || 'Selected folder';
  openFolderDialog({
    folderName,
    plan,
    canInPlace: false,
    onConfirm: async () => {
      await importFiles(plan.files.map((entry) => entry.file), {
        sourceFolder: folderName, mode: 'copy',
      });
    },
  });
});

async function renderSavedFolders() {
  const section = $('saved-folders');
  const list = $('saved-folder-list');
  const rows = await records.allHandles().catch(() => []);
  const folders = rows.filter((row) => row.kind === 'directory');
  section.hidden = !folders.length;
  list.innerHTML = '';
  for (const row of folders) {
    const item = document.createElement('div');
    item.className = 'saved-folder';
    const label = document.createElement('span');
    label.textContent = row.name;
    const rescan = document.createElement('button');
    rescan.type = 'button';
    rescan.textContent = 'Rescan';
    rescan.addEventListener('click', async () => {
      const permission = await row.handle.requestPermission?.({ mode: 'read' })
        .catch(() => 'denied');
      if (permission !== 'granted') {
        showNotice(`Permission to read "${row.name}" was not granted, so nothing was rescanned.`);
        return;
      }
      await importFromDirectoryHandle(row.handle);
    });
    const forget = document.createElement('button');
    forget.type = 'button';
    forget.className = 'ghost-button';
    forget.textContent = 'Forget folder';
    forget.addEventListener('click', async () => {
      if (!window.confirm(`Forget saved folder "${row.name}"? Books already imported stay in the library; only the rescan shortcut is removed.`)) return;
      await records.deleteHandle(row.key);
      await renderSavedFolders();
    });
    item.append(label, rescan, forget);
    list.append(item);
  }
}

$('group-folder').addEventListener('change', renderLibrary);

// ---------- Share target inbox and desktop file handlers (v0.3) ----------
async function importSharedInbox() {
  const items = await records.allInbox().catch(() => []);
  if (!items.length) return;
  const files = items.map((item) => new File([item.bytes], item.name, { type: item.type }));
  await importFiles(files);
  for (const item of items) await records.deleteInbox(item.id);
}

if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    const files = await filesFromLaunchParams(params);
    if (files.length) await importFiles(files);
  });
}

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

$('sort-select').addEventListener('change', (event) => {
  librarySort = event.target.value;
  localStorage.setItem('lfer-sort', librarySort);
  renderLibrary();
});
document.querySelectorAll('[data-status-filter]').forEach((button) => {
  button.addEventListener('click', () => {
    libraryStatus = button.dataset.statusFilter;
    renderLibrary();
  });
});

// ---------- State export and import ----------
function downloadText(filename, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stateForExport(bookHash = null) {
  const books = bookHash ? library.books.filter((b) => b.sha256 === bookHash) : library.books;
  const hashes = new Set(books.map((b) => b.sha256));
  const keep = (hash) => !bookHash || hashes.has(hash);
  return exportState({
    books,
    overlays: [...library.overlays.values()].filter((o) => keep(o.sha256)),
    progress: [...library.progress.values()].filter((item) => keep(item.book)),
    annotations: library.annotations.filter((item) => keep(item.book)),
    settings: library.settings.filter((item) => keep(item.sha256)),
    exportedAt: nowIso(),
  });
}

function exportBookState(record) {
  const meta = displayMetadata(record, library.overlays.get(record.sha256));
  const safe = meta.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'book';
  downloadText(`${safe}-reading-state.json`, JSON.stringify(stateForExport(record.sha256), null, 2));
}
function exportBookMarkdown(record) {
  const meta = displayMetadata(record, library.overlays.get(record.sha256));
  const safe = meta.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'book';
  const state = stateForExport(record.sha256);
  downloadText(`${safe}-notes.md`, annotationsMarkdown(state), 'text/markdown');
}

$('export-state-button').addEventListener('click', () => {
  $('export-dialog').showModal();
});
$('export-dialog-json').addEventListener('click', () => {
  downloadText('local-first-ebook-reader-state.json', JSON.stringify(stateForExport(), null, 2));
  $('export-dialog').close();
  showNotice('Library state exported. Book files are not included.', false);
});
$('export-dialog-markdown').addEventListener('click', () => {
  downloadText('local-first-ebook-reader-notes.md', annotationsMarkdown(stateForExport()), 'text/markdown');
  $('export-dialog').close();
  showNotice('Notes exported as Markdown.', false);
});
$('export-markdown-button').addEventListener('click', () => {
  downloadText('local-first-ebook-reader-notes.md', annotationsMarkdown(stateForExport()), 'text/markdown');
  showNotice('Notes exported as Markdown.', false);
});
$('state-input').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const incoming = JSON.parse(await file.text());
    if (incoming.schema !== 'local-first-ebook-reader-state') {
      throw new Error('This is not a Local-First Ebook Reader state file.');
    }
    const existing = {
      annotations: library.annotations,
      progress: [...library.progress.values()],
      overlays: [...library.overlays.values()],
      settings: library.settings,
    };
    const { state, report } = mergeImportedState(existing, incoming);
    await records.replaceState(state);
    await loadLibrary();
    await renderLibrary();
    const body = $('merge-report');
    body.innerHTML = '';
    const summary = document.createElement('p');
    summary.textContent = `Added ${report.added}, updated ${report.updated}, skipped ${report.skipped}.`;
    body.append(summary);
    if (report.conflicts.length) {
      const heading = document.createElement('h3');
      heading.textContent = 'Conflicts kept existing values';
      const list = document.createElement('ul');
      for (const conflict of report.conflicts) {
        const li = document.createElement('li');
        li.textContent = conflict;
        list.append(li);
      }
      body.append(heading, list);
    } else {
      const clean = document.createElement('p');
      clean.textContent = 'No conflicts.';
      body.append(clean);
    }
    $('merge-dialog').showModal();
  } catch (error) {
    showNotice(`State import failed: ${error.message}`);
  }
});

// ---------- Card context menu ----------
let contextRecord = null;
function openContextMenu(record, x, y) {
  contextRecord = record;
  const menu = $('context-menu');
  menu.hidden = false;
  menu.style.left = `${Math.min(x, window.innerWidth - 240)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - 280)}px`;
  menu.querySelector('button')?.focus();
}
function closeContextMenu() {
  $('context-menu').hidden = true;
  contextRecord = null;
}
document.addEventListener('click', (event) => {
  if (!event.target.closest('#context-menu')) closeContextMenu();
});
$('context-menu').addEventListener('click', (event) => {
  const action = event.target.closest('[data-context-action]')?.dataset.contextAction;
  const record = contextRecord;
  closeContextMenu();
  if (!record || !action) return;
  if (action === 'open') openBook(record.sha256);
  if (action === 'details') openBookDialog(record);
  if (action === 'export-json') exportBookState(record);
  if (action === 'export-markdown') exportBookMarkdown(record);
  if (action === 'remove') {
    dialogRecord = record;
    $('book-remove').click();
  }
});

// ---------- Install prompt and shortcuts ----------
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  if (localStorage.getItem('lfer-install-dismissed')) return;
  deferredInstallPrompt = event;
  $('install-button').hidden = false;
});
$('install-button').addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice.catch(() => null);
  if (choice?.outcome !== 'accepted') {
    localStorage.setItem('lfer-install-dismissed', '1');
  }
  deferredInstallPrompt = null;
  $('install-button').hidden = true;
});
window.addEventListener('appinstalled', () => { $('install-button').hidden = true; });
$('shortcuts-button').addEventListener('click', () => $('shortcuts-dialog').showModal());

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
    ['Format', (record.format || 'epub').toUpperCase()],
    ['Sections or pages', String(record.pageCount || record.spineCount)],
    ['Layout', record.format === 'epub' ? (record.fixedLayout ? 'Fixed layout' : 'Reflowable') : 'Page based'],
    ['Text layer', record.format === 'cbz' ? 'Images only' : record.hasText === false ? 'No text layer found in sampled pages' : 'Available'],
    ['Stored in', record.storage === 'in-place'
      ? 'Read in place from its folder (no copy in browser storage)'
      : byteStore.backend()],
    ['Source folder', record.sourceFolder || 'Imported files'],
    ['Added', (record.addedAt || '').slice(0, 10)],
    ['Progress', progress ? `${percentLabel(progress.progression)} (saved ${progress.updatedAt.slice(0, 10)})` : 'Not started'],
    ['Content hash', `${record.sha256.slice(0, 16)}...`],
    ['Notes and bookmarks', String(library.annotations.filter((a) => a.book === record.sha256).length)],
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

$('book-export-json').addEventListener('click', () => {
  if (dialogRecord) exportBookState(dialogRecord);
});
$('book-export-markdown').addEventListener('click', () => {
  if (dialogRecord) exportBookMarkdown(dialogRecord);
});

$('book-remove').addEventListener('click', () => {
  if (!dialogRecord) return;
  const meta = displayMetadata(dialogRecord, library.overlays.get(dialogRecord.sha256));
  $('remove-text').textContent = dialogRecord.storage === 'in-place'
    ? `This removes "${meta.title}" from the library and drops its folder access. ` +
      'The original file in its folder is untouched.'
    : `This deletes the stored copy of "${meta.title}" (${formatBytes(dialogRecord.size)}) ` +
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
    await records.deleteSettings(sha256);
    await records.deleteAnnotationsForBook(sha256);
    await records.deleteSearchIndex(sha256);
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
      td.textContent = record.storage === 'in-place'
        ? `${formatBytes(record.size)} (in place, not in browser storage)`
        : formatBytes(record.size);
      tr.append(th, td);
      perBook.append(tr);
    }
    body.append(perBook);
  }
  const warning = document.createElement('p');
  warning.className = 'storage-warning';
  warning.textContent =
    'Clearing site data deletes this library and its reading state. ' +
    'Keep your original book files and export reading state from the library toolbar; reimporting the same file restores identity by content hash.';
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
  kind: 'epub',
  spineIndex: 0,
  unitIndex: 0,
  unitCount: 1,
  fraction: 0,
  page: 0,
  pages: 1,
  settings: mergeReaderSettings(null, null),
  tocEntries: [],
  blockedRemote: 0,
  annotations: [],
  searchSections: null,
  searchIndexReady: false,
  searchIndexPromise: null,
  searchIndexBook: null,
  hasText: true,
  currentText: '',
  pdfScale: 1,
  selection: null,
  selectedColor: 'yellow',
  editingAnnotationId: null,
  repairIds: new Set(),
  thumbnailToken: 0,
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
      'body{padding:84px 16px 96px;text-align:center;box-sizing:border-box;}' +
      'img,svg{max-width:100%;max-height:calc(100vh - 196px);height:auto;object-fit:contain;}';
  }
  const marginPad = { narrow: 20, normal: 36, wide: 72 }[settings.margins];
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
    `a{color:${accent};}img,svg{max-width:100%;max-height:calc(100vh - 196px);height:auto;object-fit:contain;}` +
    'table{border-collapse:collapse;max-width:100%;}td,th{padding:4px 8px;}' +
    '[data-blocked-remote]{outline:1px dashed currentColor;min-height:1em;}' +
    'mark.reader-highlight{color:#2b2620;border-radius:2px;padding:0 1px;}' +
    'mark[data-color="yellow"]{background:#fde68a;}mark[data-color="green"]{background:#bbf7d0;}' +
    'mark[data-color="blue"]{background:#bfdbfe;}mark[data-color="pink"]{background:#fbcfe8;}' +
    'mark[data-color="orange"]{background:#fed7aa;}::selection{background:rgba(180,83,9,.32);}';
}

let chromeTimer = null;
function showChrome(autoHide = true) {
  $('reader-stage').classList.remove('chrome-hidden');
  clearTimeout(chromeTimer);
  if (autoHide) {
    chromeTimer = setTimeout(() => {
      if ($('side-panel').hidden && $('reader-settings').hidden &&
          $('reader-hint').hidden && $('selection-popup').hidden) {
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

function unitCount() {
  return Math.max(1, reader.unitCount || 1);
}
function currentProgression() {
  return Math.min(1, (reader.unitIndex + currentFraction()) / unitCount());
}
function currentChapterLabel() {
  if (reader.kind !== 'epub') return `Page ${reader.unitIndex + 1}`;
  return chapterLabelFor(reader.tocEntries, reader.unitIndex);
}

async function disposeReaderBook() {
  if (!reader.book) return;
  if (reader.kind === 'pdf') await reader.book.destroy();
  else reader.book.revokeBlobs?.();
  reader.book = null;
}

async function openBook(sha256) {
  const record = library.books.find((b) => b.sha256 === sha256);
  if (!record) return;
  const bytes = await byteStore.get(`books/${sha256}`);
  if (!bytes) {
    showNotice(record.storage === 'in-place'
      ? 'This book is read in place and folder permission is not currently granted, or the file moved. Rescan its folder from the library, or reimport the file.'
      : 'The stored copy of this book is missing (site data may have been cleared). Reimport the file to restore it.');
    return;
  }
  $('reader-loading').hidden = false;
  try {
    await disposeReaderBook();
    reader.record = { format: 'epub', ...record };
    reader.kind = reader.record.format;
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    if (reader.kind === 'pdf') reader.book = await PdfBook.open(bytes);
    else if (reader.kind === 'cbz') reader.book = await CbzBook.open(buffer);
    else reader.book = await EpubBook.open(buffer);
    reader.unitCount = reader.kind === 'epub' ? reader.book.spine.length
      : reader.kind === 'pdf' ? reader.book.pageCount : reader.book.pages.length;
    const perBook = await records.getSettings(sha256).catch(() => null);
    reader.settings = mergeReaderSettings(globalSettings(), perBook);
    const legacyScale = Number(localStorage.getItem('lfer-font-scale'));
    if (legacyScale && !perBook && !localStorage.getItem(GLOBAL_SETTINGS_KEY)) {
      reader.settings = mergeReaderSettings({ fontScale: legacyScale }, null);
    }
    reader.annotations = library.annotations.filter((a) => a.book === sha256);
    reader.searchSections = null;
    reader.searchIndexReady = false;
    reader.searchIndexPromise = null;
    reader.searchIndexBook = sha256;
    reader.repairIds = new Set();
    reader.hasText = reader.kind === 'cbz' ? false : record.hasText !== false;
    reader.currentText = '';
    const saved = library.progress.get(sha256);
    reader.unitIndex = saved
      ? Math.min(unitCount() - 1, Math.max(0, saved.spineIndex ?? ((saved.page || 1) - 1)))
      : 0;
    reader.spineIndex = reader.unitIndex;
    reader.fraction = saved && reader.kind === 'epub' ? saved.fraction || 0 : 0;
    const meta = displayMetadata(record, library.overlays.get(sha256));
    $('reader-book-title').textContent = meta.title;
    $('reader-frame').title = `Book content: ${meta.title}`;
    reader.tocEntries = reader.kind === 'epub'
      ? reader.book.toc.map((entry) => ({
        label: entry.label,
        spineIndex: reader.book.spineIndexForHref(entry.href),
        pageIndex: reader.book.spineIndexForHref(entry.href),
      }))
      : reader.kind === 'pdf'
        ? reader.book.outline.map((entry) => ({
          label: `${'  '.repeat(entry.depth)}${entry.label}`,
          spineIndex: entry.pageIndex ?? 0,
          pageIndex: entry.pageIndex,
          url: entry.url,
        }))
        : reader.book.pages.map((page, index) => ({
          label: `Page ${index + 1}`,
          spineIndex: index,
          pageIndex: index,
        }));
    $('library-view').hidden = true;
    $('reader-view').hidden = false;
    document.body.classList.add('reader-open');
    $('reader-frame').hidden = reader.kind !== 'epub';
    $('page-surface').hidden = reader.kind === 'epub';
    syncSettingsControls();
    renderSidePanel('contents');
    renderTicks();
    await renderUnit(reader.unitIndex, reader.fraction);
    showChrome();
    if (!localStorage.getItem('lfer-reader-hint-seen')) {
      $('reader-hint').hidden = false;
      showChrome(false);
    }
    // Build or load the search index in the background. Search waits for it
    // only when the user actually searches.
    ensureSearchIndex().then(() => {
      updateRepairList();
      renderAnnotationLists();
    }).catch(() => {});
  } catch (error) {
    showNotice(`Could not open this book: ${error.message}`);
    await disposeReaderBook();
  } finally {
    $('reader-loading').hidden = true;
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

function renderTicks() {
  const indices = reader.kind === 'epub'
    ? reader.tocEntries.map((e) => e.spineIndex)
    : reader.tocEntries.map((e) => e.pageIndex).filter((v) => v != null);
  const ticks = chapterTicks(indices, unitCount());
  const box = $('scrubber-ticks');
  box.innerHTML = '';
  for (const tick of ticks) {
    const span = document.createElement('span');
    span.style.left = `${tick.percent}%`;
    box.append(span);
  }
}

async function renderUnit(index, fraction = 0) {
  reader.unitIndex = Math.min(unitCount() - 1, Math.max(0, Math.floor(index) || 0));
  reader.spineIndex = reader.unitIndex;
  reader.fraction = fraction;
  hideSelectionPopup();
  if (reader.kind === 'epub') await renderChapter(reader.unitIndex, fraction);
  else if (reader.kind === 'pdf') await renderPdfPage(reader.unitIndex + 1);
  else await renderCbzPage(reader.unitIndex);
  updateReaderLabels();
  renderToc();
  renderAnnotationLists();
  await saveProgress();
}

async function renderChapter(index, fraction) {
  const { doc, blockedRemote } = await reader.book.chapterDocument(index, readerCss());
  reader.blockedRemote = blockedRemote;
  const frame = $('reader-frame');
  await new Promise((resolve) => {
    frame.onload = resolve;
    frame.srcdoc = doc;
  });
  const docEl = frame.contentDocument;
  reader.currentText = docEl?.body?.innerText?.replace(/\s+/g, ' ').trim() || '';
  if (docEl) {
    docEl.addEventListener('click', onChapterClick);
    docEl.addEventListener('mousemove', () => showChrome());
    docEl.addEventListener('mouseup', () => setTimeout(captureEpubSelection, 0));
    docEl.addEventListener('keyup', captureEpubSelection);
    attachSwipe(docEl);
    applyEpubHighlights(docEl);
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
}

function applyEpubHighlights(docEl) {
  const items = reader.annotations.filter((item) =>
    item.kind !== 'bookmark' && item.quote &&
    (item.anchor.spineIndex === reader.unitIndex || item.anchor.href === reader.book.spine[reader.unitIndex].href));
  for (const item of items) wrapQuoteInDocument(docEl, item);
}

function wrapQuoteInDocument(docEl, item) {
  const quote = item.quote.replace(/\s+/g, ' ').trim();
  if (!quote) return false;
  const walker = docEl.createTreeWalker(docEl.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let combined = '';
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.nodeValue.trim()) continue;
    nodes.push({ node, start: combined.length });
    combined += node.nodeValue.replace(/\s+/g, ' ');
    combined += ' ';
  }
  const at = combined.toLowerCase().indexOf(quote.toLowerCase());
  if (at < 0) return false;
  const end = at + quote.length;
  // Wrap from the last overlapping text node backwards so earlier offsets
  // stay valid while the DOM changes.
  for (const entry of [...nodes].reverse()) {
    const nodeText = entry.node.nodeValue.replace(/\s+/g, ' ');
    const nodeStart = entry.start;
    const nodeEnd = nodeStart + nodeText.length;
    if (nodeEnd <= at || nodeStart >= end) continue;
    const localStart = Math.max(0, at - nodeStart);
    const localEnd = Math.min(nodeText.length, end - nodeStart);
    // Offsets are approximate when the source has collapsed whitespace;
    // only wrap when the slice still matches part of the quote.
    const slice = entry.node.nodeValue.slice(localStart, localEnd);
    if (!slice.trim()) continue;
    const range = docEl.createRange();
    range.setStart(entry.node, Math.min(localStart, entry.node.nodeValue.length));
    range.setEnd(entry.node, Math.min(localEnd, entry.node.nodeValue.length));
    const mark = docEl.createElement('mark');
    mark.className = 'reader-highlight';
    mark.dataset.color = item.color;
    mark.dataset.annotationId = item.id;
    try {
      range.surroundContents(mark);
    } catch {
      // A quote crossing element boundaries may not wrap cleanly. The
      // annotation remains listed and exportable either way.
    }
  }
  return true;
}

async function renderPdfPage(pageNumber) {
  $('cbz-spread').hidden = true;
  $('page-canvas').hidden = false;
  $('text-layer').hidden = false;
  $('highlight-layer').hidden = false;
  const scroll = $('page-scroll');
  const result = await reader.book.renderPage(
    pageNumber,
    $('page-canvas'),
    $('text-layer'),
    {
      availableWidth: scroll.clientWidth,
      availableHeight: scroll.clientHeight,
      zoomMode: reader.settings.pdfZoomMode,
      scale: reader.settings.pdfScale,
    },
  );
  reader.pdfScale = result.scale;
  reader.currentText = result.text;
  reader.hasText = result.hasText;
  reader.pages = 1;
  reader.page = 0;
  $('pdf-zoom-label').textContent = `${Math.round(result.scale * 100)}%`;
  const notice = $('page-notice');
  if (!result.hasText) {
    notice.textContent = 'No text layer on this page: search, selection, and highlighting are unavailable here.';
    notice.hidden = false;
  } else {
    notice.hidden = true;
  }
  renderPdfHighlights();
  $('text-layer').onmouseup = () => setTimeout(capturePdfSelection, 0);
  $('text-layer').onkeyup = capturePdfSelection;
}

function renderPdfHighlights() {
  const layer = $('highlight-layer');
  layer.innerHTML = '';
  const page = reader.unitIndex + 1;
  for (const item of reader.annotations) {
    if (item.kind === 'bookmark' || item.anchor.pdf?.page !== page) continue;
    for (const rect of item.anchor.pdf.rects) {
      const span = document.createElement('span');
      span.dataset.color = item.color;
      span.style.left = `${rect[0] * 100}%`;
      span.style.top = `${rect[1] * 100}%`;
      span.style.width = `${rect[2] * 100}%`;
      span.style.height = `${rect[3] * 100}%`;
      layer.append(span);
    }
  }
}

function cbzSpreadEnabled() {
  if (reader.settings.cbzSpread === 'spread') return true;
  if (reader.settings.cbzSpread === 'single') return false;
  return window.innerWidth >= 900;
}

async function renderCbzPage(index) {
  $('page-canvas').hidden = true;
  $('text-layer').hidden = true;
  $('highlight-layer').hidden = true;
  const spread = $('cbz-spread');
  spread.hidden = false;
  spread.innerHTML = '';
  const useSpread = cbzSpreadEnabled() && index + 1 < unitCount();
  spread.classList.toggle('spread', useSpread);
  const first = document.createElement('img');
  first.src = await reader.book.pageUrl(index);
  first.alt = `Comic page ${index + 1}`;
  spread.append(first);
  if (useSpread) {
    const second = document.createElement('img');
    second.src = await reader.book.pageUrl(index + 1);
    second.alt = `Comic page ${index + 2}`;
    spread.append(second);
  }
  reader.currentText = '';
  reader.hasText = false;
  reader.pages = 1;
  reader.page = 0;
  const notice = $('page-notice');
  notice.textContent = 'Comic pages are images: search and text highlighting are unavailable.';
  notice.hidden = false;
}

function applyPageTransform() {
  const frame = $('reader-frame');
  const docEl = frame.contentDocument;
  if (!docEl || reader.kind !== 'epub' || reader.book.fixedLayout) return;
  docEl.body.style.transform = `translateX(${-reader.page * frame.clientWidth}px)`;
}

function currentFraction() {
  if (reader.kind !== 'epub' || reader.pages <= 1) return 0;
  return reader.page / (reader.pages - 1);
}

async function saveProgress() {
  if (!reader.record || !reader.book) return;
  reader.fraction = currentFraction();
  const record = progressRecord({
    book: reader.record.sha256,
    format: reader.kind,
    href: reader.kind === 'epub' ? reader.book.spine[reader.unitIndex].href : '',
    spineIndex: reader.unitIndex,
    fraction: reader.fraction,
    spineCount: unitCount(),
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
  const chapter = currentChapterLabel();
  let place = '';
  if (reader.kind === 'epub') {
    place = reader.book.fixedLayout
      ? ` · section ${reader.unitIndex + 1} of ${unitCount()}`
      : ` · page ${reader.page + 1} of ${reader.pages}`;
  } else {
    const spread = reader.kind === 'cbz' && cbzSpreadEnabled() && reader.unitIndex + 1 < unitCount();
    place = spread
      ? ` · pages ${reader.unitIndex + 1}-${reader.unitIndex + 2} of ${unitCount()}`
      : ` · page ${reader.unitIndex + 1} of ${unitCount()}`;
  }
  const blocked = reader.kind === 'epub' && reader.blockedRemote > 0
    ? ` · ${reader.blockedRemote} remote resource${reader.blockedRemote === 1 ? '' : 's'} blocked`
    : '';
  const noText = reader.kind === 'pdf' && !reader.hasText ? ' · no text layer' : '';
  $('reader-position').textContent = `${chapter}${place}${blocked}${noText}`;
  const progression = record ? record.progression : currentProgression();
  $('reader-progress-label').textContent = percentLabel(progression);
  const slider = $('progress-slider');
  if (document.activeElement !== slider) slider.value = String(Math.round(progression * 1000));
  slider.setAttribute('aria-valuetext', `${chapter}, ${percentLabel(progression)}`);
  $('scrubber-label').textContent = `${chapter} · ${percentLabel(progression)}`;
}

async function turnPage(direction) {
  if (!reader.book) return;
  hideChrome();
  hideSelectionPopup();
  if (reader.kind === 'epub' && !reader.book.fixedLayout) {
    const nextPage = reader.page + direction;
    if (nextPage >= 0 && nextPage < reader.pages) {
      reader.page = nextPage;
      applyPageTransform();
      await saveProgress();
      return;
    }
  }
  const step = reader.kind === 'cbz' && cbzSpreadEnabled() ? 2 : 1;
  const nextIndex = reader.unitIndex + direction * step;
  if (nextIndex < 0 || nextIndex >= unitCount()) {
    if (direction > 0 && reader.unitIndex === unitCount() - 1) await saveProgress();
    return;
  }
  await renderUnit(nextIndex, direction > 0 ? 0 : 1);
}

function onChapterClick(event) {
  if (event.target.closest('mark.reader-highlight')) return;
  const selection = $('reader-frame').contentWindow?.getSelection();
  if (selection && !selection.isCollapsed && selection.toString().trim()) return;
  const link = event.target.closest('a[href]');
  if (link) {
    const href = link.getAttribute('href');
    if (/^https?:\/\//i.test(href)) {
      event.preventDefault();
      window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    event.preventDefault();
    const current = reader.book.spine[reader.unitIndex].href;
    const baseDir = current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '';
    const target = href.split('#')[0];
    if (!target) return;
    const parts = baseDir ? baseDir.split('/') : [];
    for (const part of decodeURIComponent(target).split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    renderUnit(reader.book.spineIndexForHref(parts.join('/')), 0);
    return;
  }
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
$('page-scroll').addEventListener('click', (event) => {
  if (event.target.closest('.text-layer') && window.getSelection()?.toString().trim()) return;
  const rect = $('reader-stage').getBoundingClientRect();
  const x = (event.clientX - rect.left) / Math.max(1, rect.width);
  if (x < 0.18) turnPage(-1);
  else if (x > 0.82) turnPage(1);
  else toggleChrome();
});

document.addEventListener('keydown', (event) => {
  const inField = event.target.closest('input, select, textarea');
  if (event.key === '?' && !inField) {
    event.preventDefault();
    $('shortcuts-dialog').showModal();
    return;
  }
  if ($('reader-view').hidden) return;
  if (inField && event.key !== 'Escape') return;
  if (event.key === 'ArrowRight' || event.key === ' ') {
    event.preventDefault();
    turnPage(1);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    turnPage(-1);
  } else if (event.key.toLowerCase() === 'c') {
    openSidePanel('contents');
  } else if (event.key === '/') {
    event.preventDefault();
    openSidePanel('search');
    $('book-search-input').focus();
  } else if (event.key.toLowerCase() === 'b') {
    addBookmark();
  } else if (event.key.toLowerCase() === 't') {
    const modes = ['light', 'dark', 'auto'];
    const next = modes[(modes.indexOf(storedMode()) + 1) % modes.length];
    setMode(next);
    renderThemePicker();
    if (reader.kind === 'epub') renderUnit(reader.unitIndex, currentFraction());
  } else if (event.key === 'Escape') {
    if (!$('selection-popup').hidden) hideSelectionPopup();
    else if (!$('side-panel').hidden || !$('reader-settings').hidden) {
      closeSidePanel();
      $('reader-settings').hidden = true;
      showChrome();
    } else {
      closeReader();
    }
  }
});

$('progress-slider').addEventListener('input', (event) => {
  if (!reader.book) return;
  showChrome(false);
  const progression = Number(event.target.value) / 1000;
  const { spineIndex } = progressionToPosition(progression, unitCount());
  const chapter = reader.kind === 'epub'
    ? chapterLabelFor(reader.tocEntries, spineIndex)
    : `Page ${spineIndex + 1}`;
  $('scrubber-label').textContent = `${chapter} · ${percentLabel(progression)}`;
  $('reader-progress-label').textContent = percentLabel(progression);
  event.target.setAttribute('aria-valuetext', `${chapter}, ${percentLabel(progression)}`);
});
$('progress-slider').addEventListener('change', async (event) => {
  if (!reader.book) return;
  const progression = Number(event.target.value) / 1000;
  const { spineIndex, fraction } = progressionToPosition(progression, unitCount());
  await renderUnit(spineIndex, fraction);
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
attachSwipe($('page-surface'));

// ---------- Side panel: contents, search, bookmarks, highlights ----------
let activePanelTab = 'contents';
function openSidePanel(tab = 'contents') {
  activePanelTab = tab;
  $('side-panel').hidden = false;
  $('reader-settings').hidden = true;
  $('toc-button').setAttribute('aria-expanded', 'true');
  renderSidePanel(tab);
  showChrome(false);
}
function closeSidePanel() {
  $('side-panel').hidden = true;
  $('toc-button').setAttribute('aria-expanded', 'false');
}
function renderSidePanel(tab = activePanelTab) {
  activePanelTab = tab;
  document.querySelectorAll('[data-panel-tab]').forEach((button) => {
    button.setAttribute('aria-selected', String(button.dataset.panelTab === tab));
  });
  for (const name of ['contents', 'search', 'bookmarks', 'highlights']) {
    $(`panel-${name}`).hidden = name !== tab;
  }
  if (tab === 'contents') {
    renderToc();
    renderThumbnails();
  }
  if (tab === 'bookmarks' || tab === 'highlights') renderAnnotationLists();
}
document.querySelectorAll('[data-panel-tab]').forEach((button) => {
  button.addEventListener('click', () => renderSidePanel(button.dataset.panelTab));
});
$('side-panel-close').addEventListener('click', () => { closeSidePanel(); showChrome(); });
$('toc-button').addEventListener('click', () => {
  if ($('side-panel').hidden) openSidePanel('contents');
  else closeSidePanel();
});

function renderToc() {
  const list = $('toc-list');
  if (!list) return;
  list.innerHTML = '';
  if (!reader.tocEntries.length) {
    const note = document.createElement('p');
    note.className = 'panel-note';
    note.textContent = reader.kind === 'pdf'
      ? 'This PDF has no outline. Use the page thumbnails below.'
      : 'No contents entries.';
    list.append(note);
    return;
  }
  for (const entry of reader.tocEntries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'panel-item';
    button.textContent = entry.label;
    const target = entry.pageIndex ?? entry.spineIndex;
    if (target === reader.unitIndex) {
      button.classList.add('current');
      button.setAttribute('aria-current', 'true');
    }
    button.addEventListener('click', async () => {
      if (entry.url) {
        window.open(entry.url, '_blank', 'noopener,noreferrer');
        return;
      }
      if (target == null) return;
      closeSidePanel();
      await renderUnit(target, 0);
      showChrome();
    });
    list.append(button);
  }
}

async function renderThumbnails() {
  const section = $('thumbnail-section');
  const grid = $('thumbnail-grid');
  if (reader.kind === 'epub') {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const token = ++reader.thumbnailToken;
  grid.innerHTML = '';
  const total = unitCount();
  // Rendering hundreds of thumbnails up front would stall large PDFs.
  // Show a window around the current page plus first and last.
  const wanted = new Set([0, total - 1]);
  for (let i = Math.max(0, reader.unitIndex - 12); i <= Math.min(total - 1, reader.unitIndex + 12); i += 1) {
    wanted.add(i);
  }
  for (const index of [...wanted].sort((a, b) => a - b)) {
    if (token !== reader.thumbnailToken) return;
    const button = document.createElement('button');
    button.type = 'button';
    if (index === reader.unitIndex) button.className = 'current';
    button.setAttribute('aria-label', `Go to page ${index + 1}`);
    try {
      if (reader.kind === 'pdf') {
        button.append(await reader.book.thumbnail(index + 1, 120));
      } else {
        const img = document.createElement('img');
        img.src = await reader.book.pageUrl(index);
        img.alt = '';
        button.append(img);
      }
    } catch {
      const placeholder = document.createElement('span');
      placeholder.textContent = 'Page';
      button.append(placeholder);
    }
    const label = document.createElement('span');
    label.textContent = String(index + 1);
    button.append(label);
    button.addEventListener('click', async () => {
      closeSidePanel();
      await renderUnit(index, 0);
      showChrome();
    });
    grid.append(button);
  }
}

async function ensureSearchIndex() {
  if (reader.searchSections) return reader.searchSections;
  if (reader.searchIndexPromise) return reader.searchIndexPromise;
  const bookHash = reader.record.sha256;
  const book = reader.book;
  const kind = reader.kind;
  const promise = (async () => {
    const cached = await records.getSearchIndex(bookHash).catch(() => null);
    if (cached?.sections?.length) return cached.sections;
    if (kind === 'cbz') return [];
    const sections = kind === 'epub'
      ? await book.textSections()
      : await book.textSections((done, total) => {
        if (reader.record?.sha256 === bookHash && !$('panel-search').hidden) {
          $('search-status').textContent = `Indexing page ${done} of ${total}...`;
        }
      });
    const totalChars = sections.reduce((sum, section) => sum + section.text.length, 0);
    // Cache modest indexes. Very large books re-index per session rather
    // than filling browser storage with extracted text.
    if (totalChars <= 4_000_000) {
      await records.putSearchIndex({
        book: bookHash,
        sections,
        indexedAt: nowIso(),
      }).catch(() => {});
    }
    return sections;
  })();
  reader.searchIndexPromise = promise;
  try {
    const sections = await promise;
    // A slow index for a book the reader has left must never become the
    // current book's index.
    if (reader.record?.sha256 === bookHash && reader.searchIndexBook === bookHash) {
      reader.searchSections = sections;
      reader.searchIndexReady = true;
      if (kind === 'pdf') {
        reader.hasText = sections.some((section) => section.text.replace(/\s/g, '').length >= 20);
      }
    }
    return sections;
  } finally {
    if (reader.searchIndexPromise === promise) reader.searchIndexPromise = null;
  }
}

$('search-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await runBookSearch($('book-search-input').value);
});

async function runBookSearch(query) {
  const status = $('search-status');
  const box = $('search-results');
  box.innerHTML = '';
  if (reader.kind === 'cbz') {
    status.textContent = 'Comic pages are images, so there is no text to search.';
    return;
  }
  status.textContent = 'Indexing book text...';
  const bookHash = reader.record.sha256;
  const sections = await ensureSearchIndex();
  if (reader.record?.sha256 !== bookHash) return;
  if (reader.kind === 'pdf' && !sections.some((s) => s.text.trim())) {
    status.textContent = 'No text layer in this PDF, so search is unavailable.';
    return;
  }
  const results = searchSections(sections, query);
  status.textContent = results.length
    ? `${results.length} result${results.length === 1 ? '' : 's'} for "${query}".`
    : `No results for "${query}".`;
  for (const result of results) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'panel-item';
    const title = document.createElement('strong');
    title.textContent = result.page ? `Page ${result.page}` : result.label;
    const snippet = document.createElement('small');
    snippet.textContent = result.snippet;
    button.append(title, snippet);
    button.addEventListener('click', async () => {
      closeSidePanel();
      await renderUnit(result.spineIndex ?? 0, result.fraction || 0);
      showChrome();
    });
    box.append(button);
  }
}

// ---------- Annotations ----------
function currentAnchor(extra = {}) {
  return {
    format: reader.kind,
    href: reader.kind === 'epub' ? reader.book.spine[reader.unitIndex].href : '',
    spineIndex: reader.unitIndex,
    fraction: currentFraction(),
    progression: currentProgression(),
    chapter: currentChapterLabel(),
    pdf: reader.kind === 'pdf'
      ? { page: reader.unitIndex + 1, rects: extra.rects || [] }
      : null,
    page: reader.unitIndex + 1,
    rects: extra.rects || [],
  };
}

async function saveAnnotation(annotation) {
  const clean = sanitizeAnnotation(annotation);
  await records.putAnnotation(clean);
  const existing = reader.annotations.findIndex((item) => item.id === clean.id);
  if (existing >= 0) reader.annotations[existing] = clean;
  else reader.annotations.push(clean);
  library.annotations = [
    ...library.annotations.filter((item) => item.id !== clean.id),
    clean,
  ];
  renderAnnotationLists();
  return clean;
}

async function addBookmark() {
  if (!reader.record) return;
  const existing = reader.annotations.find((item) =>
    item.kind === 'bookmark' && item.anchor.spineIndex === reader.unitIndex &&
    item.anchor.format === reader.kind);
  if (existing) {
    showNotice('This place is already bookmarked.', false);
    openSidePanel('bookmarks');
    return;
  }
  await saveAnnotation(createAnnotation({
    book: reader.record.sha256,
    kind: 'bookmark',
    quote: reader.currentText.slice(0, 160),
    anchor: currentAnchor(),
    nowIso: nowIso(),
  }));
  showNotice(`Bookmarked ${currentChapterLabel()}.`, false);
}
$('bookmark-button').addEventListener('click', addBookmark);
$('add-bookmark-button').addEventListener('click', addBookmark);

function updateRepairList() {
  reader.repairIds = new Set();
  if (!reader.searchSections) return;
  for (const item of reader.annotations) {
    if (annotationNeedsRepair(item, reader.searchSections, unitCount())) {
      reader.repairIds.add(item.id);
    }
  }
}

async function repairAnnotation(item) {
  const sections = await ensureSearchIndex();
  const found = findQuoteAnchor(sections, item);
  if (!found) {
    showNotice('That quote was not found in this copy of the book, so the note stays in the repair list.');
    return;
  }
  const repaired = {
    ...item,
    anchor: {
      ...item.anchor,
      href: found.href || item.anchor.href,
      spineIndex: found.spineIndex,
      fraction: found.fraction,
      progression: found.progression,
      chapter: found.chapter || item.anchor.chapter,
      page: found.page,
      pdf: item.anchor.pdf ? { ...item.anchor.pdf, page: found.page } : item.anchor.pdf,
    },
    updated: nowIso(),
  };
  await saveAnnotation(repaired);
  updateRepairList();
  renderAnnotationLists();
  showNotice(`Re-anchored to ${found.chapter || `page ${found.page}`}.`, false);
  closeSidePanel();
  await renderUnit(found.spineIndex, found.fraction);
  showChrome();
}

function annotationCard(item) {
  const card = document.createElement('article');
  card.className = 'annotation-card';
  card.style.borderLeftColor = `var(--accent)`;
  if (item.quote) {
    const quote = document.createElement('blockquote');
    quote.textContent = item.quote;
    card.append(quote);
  }
  if (item.note) {
    const note = document.createElement('p');
    note.textContent = item.note;
    card.append(note);
  }
  const meta = document.createElement('p');
  meta.className = 'annotation-meta';
  const place = item.anchor.pdf
    ? `Page ${item.anchor.pdf.page}`
    : `${item.anchor.chapter || 'Section'} · ${percentLabel(item.anchor.progression)}`;
  meta.textContent = `${item.kind} · ${place} · ${item.color} · ${item.created.slice(0, 10)}`;
  card.append(meta);
  const actions = document.createElement('div');
  actions.className = 'annotation-actions';
  const go = document.createElement('button');
  go.type = 'button';
  go.textContent = 'Go to';
  go.addEventListener('click', async () => {
    closeSidePanel();
    await renderUnit(item.anchor.spineIndex, item.anchor.fraction || 0);
    showChrome();
  });
  actions.append(go);
  if (reader.repairIds.has(item.id) && item.quote) {
    const repair = document.createElement('button');
    repair.type = 'button';
    repair.textContent = 'Find quote and re-anchor';
    repair.addEventListener('click', () => repairAnnotation(item));
    actions.append(repair);
  }
  if (item.kind !== 'bookmark') {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = item.note ? 'Edit note' : 'Add note';
    edit.addEventListener('click', () => openNoteDialog(item));
    actions.append(edit);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Delete';
  remove.addEventListener('click', async () => {
    const what = item.note
      ? `the note "${item.note.slice(0, 80)}"`
      : item.quote
        ? `the ${item.kind} on "${item.quote.slice(0, 80)}"`
        : `this ${item.kind}`;
    if (!window.confirm(`Delete ${what}? This cannot be undone.`)) return;
    await records.deleteAnnotation(item.id);
    reader.annotations = reader.annotations.filter((a) => a.id !== item.id);
    library.annotations = library.annotations.filter((a) => a.id !== item.id);
    renderAnnotationLists();
    await renderUnit(reader.unitIndex, currentFraction());
  });
  actions.append(remove);
  card.append(actions);
  return card;
}

function renderAnnotationLists() {
  const bookmarks = $('bookmark-list');
  const highlights = $('highlight-list');
  if (!bookmarks || !highlights) return;
  bookmarks.innerHTML = '';
  highlights.innerHTML = '';
  const sorted = [...reader.annotations].sort((a, b) =>
    a.anchor.progression - b.anchor.progression || a.created.localeCompare(b.created));
  const bookmarkItems = sorted.filter((item) => item.kind === 'bookmark');
  const highlightItems = sorted.filter((item) =>
    item.kind !== 'bookmark' && !reader.repairIds.has(item.id));
  const repairItems = sorted.filter((item) => reader.repairIds.has(item.id));
  if (!bookmarkItems.length) {
    bookmarks.innerHTML = '<p class="panel-note">No bookmarks yet.</p>';
  }
  for (const item of bookmarkItems) bookmarks.append(annotationCard(item));
  if (!highlightItems.length) {
    highlights.innerHTML = reader.kind === 'cbz'
      ? '<p class="panel-note">Comic pages are images, so text highlights are unavailable. Bookmarks still work.</p>'
      : '<p class="panel-note">Select text in the book to highlight it or add a note.</p>';
  }
  for (const item of highlightItems) highlights.append(annotationCard(item));
  $('repair-section').hidden = !repairItems.length;
  const repair = $('repair-list');
  repair.innerHTML = '';
  for (const item of repairItems) repair.append(annotationCard(item));
}

function renderSelectionColors() {
  const box = $('selection-colors');
  box.innerHTML = '';
  for (const color of ANNOTATION_COLORS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.color = color.id;
    button.style.background = {
      yellow: '#fde68a', green: '#bbf7d0', blue: '#bfdbfe',
      pink: '#fbcfe8', orange: '#fed7aa',
    }[color.id];
    button.setAttribute('aria-label', `${color.label} highlight`);
    button.setAttribute('aria-pressed', String(reader.selectedColor === color.id));
    button.title = color.label;
    button.addEventListener('click', () => {
      reader.selectedColor = color.id;
      renderSelectionColors();
    });
    box.append(button);
  }
  const label = document.createElement('span');
  label.textContent = ANNOTATION_COLORS.find((c) => c.id === reader.selectedColor)?.label || '';
  box.append(label);
}

function showSelectionPopup(rect) {
  const popup = $('selection-popup');
  renderSelectionColors();
  popup.hidden = false;
  const stageRect = $('reader-stage').getBoundingClientRect();
  const left = Math.min(
    Math.max(10, rect.left - stageRect.left),
    Math.max(10, stageRect.width - 540),
  );
  const top = Math.max(72, rect.top - stageRect.top - 64);
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
  showChrome(false);
}
function hideSelectionPopup() {
  $('selection-popup').hidden = true;
  reader.selection = null;
}

function captureEpubSelection() {
  const frame = $('reader-frame');
  const selection = frame.contentWindow?.getSelection();
  const quote = selection?.toString().replace(/\s+/g, ' ').trim();
  if (!quote) return;
  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  const frameRect = frame.getBoundingClientRect();
  const context = annotationContext(reader.currentText, quote);
  reader.selection = {
    quote,
    ...context,
    anchor: currentAnchor(),
  };
  showSelectionPopup({
    left: frameRect.left + rect.left,
    top: frameRect.top + rect.top,
  });
}

function capturePdfSelection() {
  if (!reader.hasText) return;
  const selection = window.getSelection();
  const quote = selection?.toString().replace(/\s+/g, ' ').trim();
  if (!quote || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!$('text-layer').contains(range.commonAncestorContainer)) return;
  const sheetRect = $('page-sheet').getBoundingClientRect();
  const rects = [...range.getClientRects()]
    .filter((rect) => rect.width > 1 && rect.height > 1)
    .map((rect) => [
      (rect.left - sheetRect.left) / sheetRect.width,
      (rect.top - sheetRect.top) / sheetRect.height,
      rect.width / sheetRect.width,
      rect.height / sheetRect.height,
    ]);
  const context = annotationContext(reader.currentText, quote);
  reader.selection = {
    quote,
    ...context,
    anchor: currentAnchor({ rects }),
  };
  showSelectionPopup(range.getBoundingClientRect());
}

async function createSelectionAnnotation(kind, note = '') {
  if (!reader.selection) return null;
  const annotation = createAnnotation({
    book: reader.record.sha256,
    kind,
    quote: reader.selection.quote,
    prefix: reader.selection.prefix,
    suffix: reader.selection.suffix,
    anchor: reader.selection.anchor,
    note,
    color: reader.selectedColor,
    nowIso: nowIso(),
  });
  await saveAnnotation(annotation);
  hideSelectionPopup();
  window.getSelection()?.removeAllRanges();
  $('reader-frame').contentWindow?.getSelection()?.removeAllRanges();
  await renderUnit(reader.unitIndex, currentFraction());
  showNotice(kind === 'note' ? 'Note saved.' : 'Highlight saved.', false);
  return annotation;
}

$('selection-popup').addEventListener('click', async (event) => {
  const action = event.target.closest('[data-selection-action]')?.dataset.selectionAction;
  if (!action || !reader.selection) return;
  if (action === 'highlight') await createSelectionAnnotation('highlight');
  if (action === 'note') openNoteDialog(null, reader.selection);
  if (action === 'copy') {
    await navigator.clipboard.writeText(reader.selection.quote).catch(() => {});
    showNotice('Selection copied.', false);
    hideSelectionPopup();
  }
  if (action === 'search') {
    const query = reader.selection.quote;
    hideSelectionPopup();
    openSidePanel('search');
    $('book-search-input').value = query;
    await runBookSearch(query);
  }
});

function openNoteDialog(item = null, selection = null) {
  reader.editingAnnotationId = item?.id || null;
  $('note-dialog-title').textContent = item ? 'Edit note' : 'Add note';
  $('note-quote').textContent = item?.quote || selection?.quote || '';
  $('note-text').value = item?.note || '';
  const select = $('note-color');
  select.innerHTML = '';
  for (const color of ANNOTATION_COLORS) {
    const option = document.createElement('option');
    option.value = color.id;
    option.textContent = color.label;
    select.append(option);
  }
  select.value = item?.color || reader.selectedColor;
  $('note-dialog').showModal();
  $('note-text').focus();
}

$('note-save').addEventListener('click', async () => {
  const note = $('note-text').value.trim();
  const color = $('note-color').value;
  if (reader.editingAnnotationId) {
    const item = reader.annotations.find((a) => a.id === reader.editingAnnotationId);
    if (item) {
      await saveAnnotation({ ...item, note, color, updated: nowIso() });
      await renderUnit(reader.unitIndex, currentFraction());
    }
  } else if (reader.selection) {
    reader.selectedColor = color;
    await createSelectionAnnotation('note', note);
  }
  reader.editingAnnotationId = null;
  $('note-dialog').close();
});

// Typography and page theme settings, per book over a global default.
function syncSettingsControls() {
  $('setting-font-family').value = reader.settings.fontFamily;
  $('setting-line-height').value = String(reader.settings.lineHeight);
  $('setting-margins').value = reader.settings.margins;
  $('setting-alignment').value = reader.settings.alignment;
  $('setting-page-theme').value = reader.settings.pageTheme;
  $('pdf-settings').hidden = reader.kind !== 'pdf';
  $('cbz-settings').hidden = reader.kind !== 'cbz';
  $('setting-pdf-zoom').value = reader.settings.pdfZoomMode;
  $('setting-cbz-spread').value = reader.settings.cbzSpread;
  $('pdf-zoom-label').textContent = `${Math.round((reader.pdfScale || reader.settings.pdfScale) * 100)}%`;
}
async function updateSettings(patch) {
  reader.settings = mergeReaderSettings(reader.settings, patch);
  if (reader.record) {
    await records.putSettings(reader.record.sha256, sanitizeReaderSettings(reader.settings));
  }
  syncSettingsControls();
  if (reader.book) await renderUnit(reader.unitIndex, currentFraction());
  showChrome(false);
}
$('font-up').addEventListener('click', () => updateSettings({ fontScale: reader.settings.fontScale + 0.1 }));
$('font-down').addEventListener('click', () => updateSettings({ fontScale: reader.settings.fontScale - 0.1 }));
$('setting-font-family').addEventListener('change', (e) => updateSettings({ fontFamily: e.target.value }));
$('setting-line-height').addEventListener('change', (e) => updateSettings({ lineHeight: Number(e.target.value) }));
$('setting-margins').addEventListener('change', (e) => updateSettings({ margins: e.target.value }));
$('setting-alignment').addEventListener('change', (e) => updateSettings({ alignment: e.target.value }));
$('setting-page-theme').addEventListener('change', (e) => updateSettings({ pageTheme: e.target.value }));
$('setting-pdf-zoom').addEventListener('change', (e) => updateSettings({ pdfZoomMode: e.target.value }));
$('setting-cbz-spread').addEventListener('change', (e) => updateSettings({ cbzSpread: e.target.value }));
$('pdf-zoom-in').addEventListener('click', () => updateSettings({
  pdfZoomMode: 'custom',
  pdfScale: Math.min(4, (reader.pdfScale || reader.settings.pdfScale) * 1.2),
}));
$('pdf-zoom-out').addEventListener('click', () => updateSettings({
  pdfZoomMode: 'custom',
  pdfScale: Math.max(0.25, (reader.pdfScale || reader.settings.pdfScale) / 1.2),
}));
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
  if (reader.book) await renderUnit(reader.unitIndex, currentFraction());
  showChrome(false);
});

async function closeReader() {
  await saveProgress();
  await disposeReaderBook();
  reader.record = null;
  reader.annotations = [];
  reader.searchSections = null;
  reader.searchIndexPromise = null;
  reader.searchIndexBook = null;
  hideSelectionPopup();
  closeSidePanel();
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
  if (!reader.book) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderUnit(reader.unitIndex, currentFraction()), 200);
});

// ---------- Service worker with update prompt ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(`sw.js?v=${APP_VERSION}`).then((registration) => {
    const showUpdate = () => { $('update-banner').hidden = false; };
    const offerIfNewer = (worker) => {
      if (!worker || !navigator.serviceWorker.controller) return;
      // Ask the waiting worker its version; only a genuinely newer shell
      // prompts, so same-version reinstalls never nag mid-book.
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        if (shouldOfferUpdate({
          runningVersion: APP_VERSION,
          waitingVersion: event.data?.version,
          hasController: Boolean(navigator.serviceWorker.controller),
        })) showUpdate();
      };
      worker.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
      // Older workers without GET_VERSION: fall back to prompting, the
      // pre-v0.3 behavior, after a short wait with no reply.
      setTimeout(() => {
        if ($('update-banner').hidden && registration.waiting === worker) showUpdate();
      }, 800);
    };
    if (registration.waiting) offerIfNewer(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed') offerIfNewer(worker);
      });
    });
    // Returning browsers check for a new shell on load and when the tab
    // becomes visible again, instead of waiting for the browser schedule.
    registration.update().catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration.update().catch(() => {});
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
loadLibrary().then(renderLibrary).then(async () => {
  const params = new URLSearchParams(window.location.search);
  if (params.get('shared') === 'error') {
    showNotice('The shared files could not be received. Try sharing again, or use Import.');
  }
  await importSharedInbox();
  if (params.has('shared')) {
    window.history.replaceState(null, '', window.location.pathname);
  }
});
