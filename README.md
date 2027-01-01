# Local-First Ebook Reader

[![CI](https://github.com/enonymous1/local-first-ebook-reader/actions/workflows/ci.yml/badge.svg)](https://github.com/enonymous1/local-first-ebook-reader/actions/workflows/ci.yml)

A static, installable web reader for DRM-free EPUB, PDF, and CBZ files you
already own. No account, no upload, no analytics, no third-party requests.
Books are copied into browser storage on your device, identified by SHA-256
content hash, so renaming a file never loses your place, notes, or edits.

Version 0.5.0. EPUB is reflowable or fixed layout page by page. PDF uses
vendored PDF.js with outline, thumbnails, zoom, text selection, search, and
highlights where a text layer exists. Scanned PDFs are labeled as having no
text layer, with search, selection, and highlighting honestly unavailable on
image-only pages. CBZ comics render page by page or as a two-page spread on
wide screens.

## What it does

- Import EPUB, PDF, and CBZ files by multi-file picker, drag and drop,
  folder import, Android share sheet into the installed app, or desktop
  Open-with where the browser supports file handlers. Folder import in
  Chromium offers copy into browser storage or read in place from the
  folder, chosen explicitly with sizes shown; other browsers get a folder
  picker that always copies and says so. Saved folders rescan only on
  demand, never silently.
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
- File-based sync between your devices, with no server and no account:
  a JSON bundle (books by content hash, progress, notes, edits, settings,
  and deletions) moves through a folder your file-sync tool already
  shares, or as a file you export and import by hand. Books known from
  another device list as On another device until you import the file
  here, then their progress and notes attach by hash. See Sync, exactly.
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

Seeded with the generated test corpus, headless Chromium, v0.5.0.
Screenshots open full-size.

| Library, light | Library, dark |
| --- | --- |
| [![Library in light theme](docs/screenshots/library-light-desktop-v050.png)](docs/screenshots/library-light-desktop-v050.png) | [![Library in dark theme](docs/screenshots/library-dark-desktop-v050.png)](docs/screenshots/library-dark-desktop-v050.png) |
| Reader, light | Reader, dark |
| [![Reader in light theme](docs/screenshots/reader-light-desktop-v050.png)](docs/screenshots/reader-light-desktop-v050.png) | [![Reader in dark theme](docs/screenshots/reader-dark-desktop-v050.png)](docs/screenshots/reader-dark-desktop-v050.png) |
| Library, mobile | Reader, mobile |
| [![Library on a mobile viewport](docs/screenshots/library-light-mobile-v050.png)](docs/screenshots/library-light-mobile-v050.png) | [![Reader on a mobile viewport](docs/screenshots/reader-light-mobile-v050.png)](docs/screenshots/reader-light-mobile-v050.png) |
| PDF reader | CBZ reader |
| [![PDF reader](docs/screenshots/pdf-reader-v050.png)](docs/screenshots/pdf-reader-v050.png) | [![CBZ reader](docs/screenshots/cbz-reader-v050.png)](docs/screenshots/cbz-reader-v050.png) |
| Search panel | Highlights panel |
| [![Search panel](docs/screenshots/search-panel-v050.png)](docs/screenshots/search-panel-v050.png) | [![Highlights panel](docs/screenshots/highlights-panel-v050.png)](docs/screenshots/highlights-panel-v050.png) |

More states: [sync dialog](docs/screenshots/sync-dialog-v050.png),
[sync merge report](docs/screenshots/merge-report-v050.png),
[on another device card](docs/screenshots/on-another-device-v050.png),
[storage health in dark theme](docs/screenshots/storage-dark-desktop-v050.png).

## Platform integration, exactly

- Android (Chrome, installed app): share an EPUB, PDF, or CBZ file to
  Local-First Ebook Reader from another app and it imports through the
  same hash-identity pipeline. There is no Android Open-with registration;
  the share sheet is the Android path.
- Desktop Chromium (installed app): EPUB, PDF, and CBZ files can be opened
  with the app from the file manager (manifest file handlers plus
  launchQueue). Other desktop browsers use Import or drag and drop.
- Directory handles and read-in-place books: Chromium only, where File
  System Access exists. Firefox and Safari import folders by copying into
  browser storage.
- Real-device share sheet, Open-with registration, and directory
  permission persistence are not yet device-verified; the flows above are
  verified in headless Chromium with simulated share POSTs, launch
  parameters, and directory handles.

## Sync, exactly

v0.5 sync is file-based only. There is no sync server, no account, and
no network transport in the app; WebDAV, S3, and OPDS are later
milestones, not built yet.

- The bundle is one JSON file, `local-first-ebook-reader-sync.json`:
  books by SHA-256 with a metadata snapshot and your metadata overlay,
  progress with device label, bookmarks, highlights, and notes,
  deletion tombstones kept 90 days, per-book and global reader settings,
  theme mode, your device label, and a library id. Book files are not
  in the bundle, ever.
- Sync folder (Chromium, where File System Access exists): pick a
  folder your own file-sync tool already shares, for example Syncthing
  or a cloud-drive folder. Sync reads the bundle there, merges it, and
  writes the merged bundle back. After the first manual sync succeeds,
  auto-sync runs when the app opens and when it closes (best effort on
  close), only while folder permission is already granted. The report
  from the last run stays in the Sync dialog.
- Bundle file (every browser): export the bundle here, move it however
  you like, import it on the other device by picker or drag and drop.
  File sync is manual by nature: import merges, then export again to
  carry the merged state back. Legacy v0.4 state exports import through
  the same merge engine.
- Merge rules: last writer wins per record; progress keeps the furthest
  place when timestamps are within 15 minutes, so re-reading a page does
  not rewind another device; annotations merge by id; a deletion beats
  an older edit and a newer edit beats a deletion, named in the report
  either way; metadata overlay and settings merge per field, so a
  hand-typed title is never silently overwritten; timestamps more than
  24 hours in the future are clamped and named. Merging the same bundle
  twice changes nothing the second time, and every run ends with a
  report naming additions, updates, deletions, and conflicts.
- A book known from a bundle but without its file here lists as On
  another device, with size, format, and progress. Importing the file
  fills it in place by content hash. Removing that record deletes its
  reading state and syncs the deletion; book files on other devices are
  untouched.

## Storage and custody, plainly

- Book bytes: OPFS (Origin Private File System), one file per content hash,
  plus extracted or rendered covers. If OPFS is unavailable, bytes fall back
  to an IndexedDB blob store and the storage panel says so.
- Records: IndexedDB (library records, metadata overlay, progress, reader
  settings, annotations, cached search indexes, sync tombstones, and
  sync metadata).
- App shell: Cache Storage, versioned, including vendored PDF.js assets.
  Book bytes never enter the cache.
- State export excludes book bytes. Keep your original EPUB, PDF, and CBZ
  files; this reader is never the only copy.
- Browser storage is best-effort by default and can be evicted under storage
  pressure. The storage panel shows whether persistent storage is granted
  and lets you request it. Clearing site data deletes the library.

## Security

EPUB content is untrusted HTML. Chapters render in a sandboxed iframe
without script permission, under a strict Content-Security-Policy
(`default-src 'self'`, `object-src 'none'`, `connect-src 'self'`,
`form-action 'none'`). Scripts, event handlers in every quoting form,
forms, embedded objects, SVG script and SMIL, dangerous URL schemes
(`javascript:`, `vbscript:`, `data:text/html`), remote images, srcset
candidates, CSS imports, and remote fonts in book content are stripped or
blocked by default, and book CSS cannot break out of its style element.

Archive limits are enforced on declared sizes and on actual expanded
bytes, so a lying header cannot expand past them in memory: at most 4,000
entries, 64 MB per entry, 256 MB total expanded, and a deflate ratio cap
of 100 for entries over 1 MB. Path traversal and absolute entry names,
duplicate entry names, and zip-encrypted entries are refused with a named
reason. The hostile corpus under `tests/fixtures/hostile/` (21 generated
fixtures, reproducible from `make-hostile.mjs`) covers script and handler
injection, remote resources, embeds, SVG, CSS breakout, zip bombs, lying
headers, traversal, duplicates, malformed packages, DRM encryption, and
hostile CBZ and PDF files; every fixture has a test asserting the safe
outcome.

Accessibility: axe-core reports zero violations across library, reader,
search panel, storage dialog, and shortcuts dialog in light and dark
themes (headless Chromium, v0.5.0). Dialogs are labelled, focus is
visible, and the full import-to-reading flow is keyboard reachable.
Real assistive technology is not yet device-verified.

Performance budget: the first-party shell (HTML, CSS, JS, service worker,
manifest, excluding vendored PDF.js) stays under 288 KB uncompressed,
guard-tested. It is about 273 KB at v0.5.0; the budget grew from 240 KB
for the sync merge engine and sync UI.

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

GitHub Pages serves the staged site; there is no build step. The Deploy
workflow validates with the full gate, stages the shipped files (tests,
fixtures, docs, and repo plumbing stay out of the artifact), then
publishes. Live site: https://enonymous1.github.io/local-first-ebook-reader/ Workflow details:
[docs/workflows.md](docs/workflows.md).

## Develop

No build step and no runtime dependencies. Vanilla JS modules, plus the
vendored PDF.js release build.

```sh
npm run gate   # syntax check plus the full Node test suite
```

Tests cover hash identity, import dedupe, metadata overlay preservation,
progress and annotation record shapes, state export and merge conflicts,
sync bundle shape and merge rules (idempotence, tombstone versus edit,
progress window boundary, future-timestamp clamp, per-field overlay and
settings, legacy state import),
search sections, library sort and filters, storage warnings, share target
and file handler shapes, directory import planning, update version logic,
repair re-anchoring, CBZ page order and ComicInfo parsing, database
migration planning, EPUB parsing against a generated corpus fixture, the
21-fixture hostile corpus, and guard tests for em dashes, cache-busting,
external links, CSP, sandbox, manifest shape, dialog labels, shell size
budget, Pages staging exclusions, and vendored PDF.js assets.

## Roadmap

The MVP spec is complete at v0.4.0: library and EPUB reading (v0.1),
PDF, CBZ, search, annotations, and portable state (v0.2), platform
integration (v0.3), and hardening (v0.4). File-based sync shipped at
v0.5.0. See [CHANGELOG.md](CHANGELOG.md).

WebDAV and S3 sync transports and OPDS are later milestones, not yet
built. Accounts, bookstore, DRM, recommendations, and conversion are
out of scope.

## License

MIT. See [LICENSE](LICENSE). Vendored PDF.js is Apache-2.0; see
`vendor/pdfjs-6.5.438/LICENSE`.
