// Platform integration logic (v0.3): share target, file handlers,
// directory import planning, and update version checks. Pure functions
// where possible so Node tests can cover the decisions without a browser.

export const SUPPORTED_EXTENSIONS = ['.epub', '.pdf', '.cbz'];
export const SUPPORTED_MIME_TYPES = [
  'application/epub+zip',
  'application/pdf',
  'application/vnd.comicbook+zip',
];

export function isSupportedBookName(name) {
  const lower = String(name || '').toLowerCase();
  return SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

// Directory scan entries are {name, path, size, kind} where kind is file
// or directory. Only supported book files are importable; everything else
// is counted so the confirm dialog can say what was skipped, never silent.
export function planDirectoryImport(entries) {
  const files = [];
  let skipped = 0;
  let totalBytes = 0;
  for (const entry of entries || []) {
    if (!entry || entry.kind === 'directory') continue;
    if (!isSupportedBookName(entry.name)) {
      skipped += 1;
      continue;
    }
    files.push(entry);
    totalBytes += Math.max(0, Number(entry.size) || 0);
  }
  files.sort((a, b) => String(a.path || a.name).localeCompare(String(b.path || b.name)));
  return { files, skipped, totalBytes, count: files.length };
}

// The folder a book came from: the first path segment of its relative
// path, or the picked folder name for a flat selection.
export function sourceFolderFor(relativePath, fallback = '') {
  const parts = String(relativePath || '').split('/').filter(Boolean);
  if (parts.length > 1) return parts[0];
  return String(fallback || '').trim();
}

export function groupBooksByFolder(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    const folder = (row.record && row.record.sourceFolder) || 'Imported files';
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(row);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => {
      if (a === 'Imported files') return 1;
      if (b === 'Imported files') return -1;
      return a.localeCompare(b);
    })
    .map(([folder, items]) => ({ folder, items }));
}

// Share-target POSTs land on a fixed path inside the app scope. The
// service worker checks the suffix so the Pages subpath works unchanged.
export function isShareTargetPath(pathname) {
  return String(pathname || '').endsWith('/share-target');
}

export function shareTargetFiles(formDataLike) {
  if (!formDataLike || typeof formDataLike.getAll !== 'function') return [];
  return formDataLike.getAll('books')
    .filter((file) => file && typeof file.arrayBuffer === 'function' && file.size > 0);
}

// launchQueue params carry FileSystemFileHandle objects on desktop. A
// plain {name, getFile} shape is accepted so tests can simulate it.
export async function filesFromLaunchParams(params) {
  const handles = (params && params.files) || [];
  const files = [];
  for (const handle of handles) {
    if (!handle || typeof handle.getFile !== 'function') continue;
    try {
      files.push(await handle.getFile());
    } catch {
      // A vanished file is skipped; the import report covers the rest.
    }
  }
  return files;
}

export function compareVersions(a, b) {
  const parse = (value) => String(value || '0').split('.')
    .map((part) => Math.max(0, parseInt(part, 10) || 0));
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

// An update is offered only when the waiting worker is genuinely newer
// than the running shell. Same-version reinstalls never prompt, and a
// first install (no controller) never prompts either.
export function shouldOfferUpdate({ runningVersion, waitingVersion, hasController }) {
  if (!hasController) return false;
  if (!waitingVersion) return false;
  return compareVersions(waitingVersion, runningVersion) > 0;
}

export function platformSupport(env = {}) {
  const nav = env.navigator || {};
  return {
    shareTarget: Boolean(env.serviceWorker),
    fileHandlers: Boolean(env.launchQueue),
    directoryPicker: typeof nav.showDirectoryPicker === 'function' ||
      typeof env.showDirectoryPicker === 'function',
    folderInputFallback: true,
  };
}
