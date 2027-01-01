# Local-First Ebook Reader

[![CI](https://github.com/enonymous1/local-first-ebook-reader/actions/workflows/ci.yml/badge.svg)](https://github.com/enonymous1/local-first-ebook-reader/actions/workflows/ci.yml)

A static, installable web reader for DRM-free EPUB, PDF, and CBZ files you
already own. No account, no upload, no analytics, no third-party requests.
Books are copied into browser storage on your device, identified by SHA-256
content hash, so renaming a file never loses your place, notes, or edits.

Version 0.2.0. EPUB is reflowable or fixed layout page by page. PDF uses
vendored PDF.js with outline, thumbnails, zoom, text selection, search, and
highlights where a text layer exists. Scanned PDFs are labeled as having no
text layer, with search, selection, and highlighting honestly unavailable on
image-only pages. CBZ comics render page by page or as a two-page spread on
wide screens.

## What it does

- Import EPUB, PDF, and CBZ files by multi-file picker or drag and drop.
  Per-file progress is shown, storage is checked before an import that would
  fail, and results arrive as a dismissible toast with per-file details.
  Unsupported formats, including CBR, get an honest refusal.
- Library grid and list with 2:3 covers, generated placeholder covers for
  coverless books, embedded metadata, a labeled filename fallback, format
  chips, progress bars, continue-reading row, sort by recent, title, author,
  or progress, and All, Reading, Finished, and Unread filters.
- Content-hash identity: reimporting the same bytes under any filename is a
  no-op that reports "already in library" and preserves all state.
- Book details show metadata, file size, page or section count, layout, text
  layer status, storage backend, annotation count, and hash prefix. Hand
  edited title, author, and series live in a metadata overlay that imports
  never overwrite.
- Immersive reading: slim top and bottom chrome that auto-hides, edge tap
  zones, swipe paging, keyboard shortcuts, progress slider with chapter or
  outline ticks, and a tabbed Contents, Search, Bookmarks, and Highlights
  panel.
- In-book search for EPUB and text PDF, with snippets and jump to result.
  Search indexes are cached in IndexedDB when modest in size.
- Bookmarks, highlights, and notes share one annotation record shape with
  quote context and redundant anchors. Selection popup offers highlight,
  note, copy, and search, with named colors. Annotations that no longer
  match the book go to a repair list instead of being silently dropped or
  moved.
- Export whole-library or per-book reading state as JSON for restore, or
  notes as Markdown with title, author, chapter, quote, note, and progress.
  JSON import merges by identity and timestamp and reports added, updated,
  skipped, and named conflicts. Existing metadata edits win conflicts.
- EPUB typography per book over a global default: text size, font family,
  line height, margins, alignment, and page theme. Sepia is a reader page
  theme only; the app theme stays Light, Dark, or Auto, with Auto default
  following the OS.
- PDF zoom fit width, fit page, or custom. CBZ spread auto, single, or
  spread.
- Storage health panel: usage, quota, persistent-storage status and request
  button, per-book bytes, and which backend holds the bytes.
- Offline app shell and vendored PDF.js assets via service worker, with an
  update prompt instead of a silent swap.
- Install prompt is captured when the browser offers it, shown once, and
  never nags after dismissal.
- Removing a book names what will be deleted and offers to keep reading
  state, so reimporting the same file restores progress, notes, bookmarks,
  and edits.

## Screenshots

Seeded with the generated test corpus, headless Chromium, v0.2.0.

| Library with continue reading, light | Library with continue reading, dark |
| --- | --- |
| ![Library in light theme](docs/screenshots/library-continue-v020.png) | ![Library in dark theme](docs/screenshots/library-dark-desktop-v020.png) |
| PDF reader with highlight | CBZ two-page spread |
| ![PDF reader](docs/screenshots/pdf-reader-v020.png) | ![CBZ reader](docs/screenshots/cbz-reader-v020.png) |
| Library, mobile | Reader, mobile |
| ![Library on a mobile viewport](docs/screenshots/library-light-mobile-v020.png) | ![Reader on a mobile viewport](docs/screenshots/reader-light-mobile-v020.png) |

More states: [full library grid](docs/screenshots/library-light-desktop-v020.png),
[search panel](docs/screenshots/search-panel-v020.png),
[highlights panel](docs/screenshots/highlights-panel-v020.png),
[export dialog](docs/screenshots/export-dialog-v020.png),
[reader in dark theme](docs/screenshots/reader-dark-desktop-v020.png).

## Storage and custody, plainly

- Book bytes: OPFS (Origin Private File System), one file per content hash,
  plus extracted or rendered covers. If OPFS is unavailable, bytes fall back
  to an IndexedDB blob store and the storage panel says so.
- Records: IndexedDB (library records, metadata overlay, progress, reader
  settings, annotations, and cached search indexes).
- App shell: Cache Storage, versioned, including vendored PDF.js assets.
  Book bytes never enter the cache.
- State export excludes book bytes. Keep your original EPUB, PDF, and CBZ
  files; this reader is never the only copy.
- Browser storage is best-effort by default and can be evicted under storage
  pressure. The storage panel shows whether persistent storage is granted
  and lets you request it. Clearing site data deletes the library.

## Security

EPUB content is untrusted HTML. Chapters render in a sandboxed iframe
without script permission, under a strict Content-Security-Policy. Scripts,
event handlers, forms, embedded objects, and remote resources in book
content are stripped or blocked by default. Archive entry count and expanded
size are capped.

PDF rendering uses Mozilla PDF.js 6.5.438, vendored under
`vendor/pdfjs-6.5.438/` with its Apache-2.0 license and asset manifest. No
CDN is used. PDF scripting and XFA are disabled, annotation rendering is
disabled, and password or DRM locked PDFs get an honest failure message.
The CSP includes `wasm-unsafe-eval` because PDF.js image and color decoders
compile WebAssembly modules; general JavaScript `unsafe-eval` is not allowed.

DRM-protected books are out of scope and will not open.

## Run it

Any static file server works. From the repo root:

```sh
python3 -m http.server 8000
```

Then open `http://localhost:8000/`. A secure context (localhost or HTTPS)
is required for OPFS, service workers, and installability.

## Deployment

GitHub Pages serves the repo root as-is; there is no build step. The
Deploy workflow validates with the full gate, then publishes. Live site:
https://enonymous1.github.io/local-first-ebook-reader/ (goes live once
Pages is enabled with Source: GitHub Actions and the workflow has run;
until then that URL returns 404). Workflow details:
[docs/workflows.md](docs/workflows.md).

## Develop

No build step and no runtime dependencies. Vanilla JS modules, plus the
vendored PDF.js release build.

```sh
npm run gate   # syntax check plus the full Node test suite
```

Tests cover hash identity, import dedupe, metadata overlay preservation,
progress and annotation record shapes, state export and merge conflicts,
search sections, library sort and filters, storage warnings, CBZ page order
and ComicInfo parsing, database migration planning, EPUB parsing against a
generated corpus fixture, hostile-HTML sanitizing, and guard tests for em
dashes, cache-busting, external links, CSP, sandbox, manifest shape, and
vendored PDF.js assets.

## Roadmap

- v0.3: Android share target, desktop file handlers, directory handles
  where File System Access exists, duplicate and repair UI.
- v0.4: hardening, hostile corpus, accessibility pass, screenshot set.

Sync and OPDS are post-MVP. Accounts, bookstore, DRM, recommendations, and
conversion are out of scope.

## License

MIT. See [LICENSE](LICENSE). Vendored PDF.js is Apache-2.0; see
`vendor/pdfjs-6.5.438/LICENSE`.
