# Local-First Ebook Reader

A static, installable web reader for DRM-free EPUB files you already own.
No account, no upload, no analytics, no third-party requests. Books are
copied into browser storage on your device, identified by SHA-256 content
hash, so renaming a file never loses your place or your edits.

Version 0.1.1. EPUB only in this version (reflowable, plus fixed-layout
books rendered page by page). PDF and CBZ support lands in v0.2; importing
one today gets an honest not-yet message, not a silent failure.

## What it does

- Import EPUB files by multi-file picker or drag and drop (full-window
  drop overlay once the library has books). Import results arrive as a
  dismissible toast with per-file details; refusals and errors stay until
  dismissed.
- Library grid and list with 2:3 covers (generated placeholder covers for
  coverless books), embedded title/author metadata, a labeled filename
  fallback when a book carries no metadata, and progress bar plus percent
  on every started book. Clicking anywhere on a card opens the book.
- Content-hash identity: reimporting the same bytes under any filename is a
  no-op that reports "already in library" and preserves all state.
- Hand-edited title, author, and series live in a metadata overlay that
  imports never overwrite.
- Immersive reading: slim top and bottom chrome that auto-hides, tap
  center or move the mouse to show it, edge tap zones and swipe paging,
  one-time hint overlay, table of contents, and a progress slider with
  chapter ticks that names the chapter and percent while scrubbing.
- Typography per book over a global default: text size, font family
  (book's own, serif, sans), line height, margins, alignment, and page
  theme (Auto, Light, Sepia, Dark; sepia is a reader page theme, the app
  theme stays Light/Dark/Auto with Auto default following the OS).
- Progress saved per book and restored on return, including after reload.
- Storage health panel: usage, quota, persistent-storage status and
  request button, per-book bytes, and which backend holds the bytes.
- Offline app shell via service worker, with an update prompt instead of a
  silent swap.
- Removing a book names what will be deleted and offers to keep reading
  state, so reimporting the same file restores progress and edits.

## Screenshots

Seeded with the generated test corpus, headless Chromium, v0.1.1.

| Library, light | Library, dark |
| --- | --- |
| ![Library in light theme](docs/screenshots/library-light-desktop-v011.png) | ![Library in dark theme](docs/screenshots/library-dark-desktop-v011.png) |
| Reader, light | Reader, dark |
| ![Reader in light theme](docs/screenshots/reader-light-desktop-v011.png) | ![Reader in dark theme](docs/screenshots/reader-dark-desktop-v011.png) |
| Library, mobile | Reader, mobile |
| ![Library on a mobile viewport](docs/screenshots/library-light-mobile-v011.png) | ![Reader on a mobile viewport](docs/screenshots/reader-light-mobile-v011.png) |

More states: [reading settings with sepia page theme](docs/screenshots/reader-settings-sepia-v011.png),
[reader chrome hidden](docs/screenshots/reader-chrome-hidden-v011.png),
[first-open hint](docs/screenshots/reader-hint-v011.png),
[storage health panel](docs/screenshots/storage-light-desktop-v011.png),
[fixed-layout book](docs/screenshots/reader-fixed-layout-v011.png).

## Storage and custody, plainly

- Book bytes: OPFS (Origin Private File System), one file per content
  hash, plus extracted covers. If OPFS is unavailable, bytes fall back to
  an IndexedDB blob store and the storage panel says so.
- Records: IndexedDB (library records, metadata overlay, progress).
- App shell: Cache Storage, versioned. Book bytes never enter the cache.
- Browser storage is best-effort by default and can be evicted under
  storage pressure. The storage panel shows whether persistent storage is
  granted and lets you request it. Clearing site data deletes the library.
  Keep your original EPUB files; this reader is never the only copy.

## Security

EPUB content is untrusted HTML. Chapters render in a sandboxed iframe
without script permission, under a strict Content-Security-Policy.
Scripts, event handlers, forms, embedded objects, and remote resources in
book content are stripped or blocked by default. Archive entry count and
expanded size are capped. DRM-protected books are out of scope and will
not open.

## Run it

Any static file server works. From the repo root:

```sh
python3 -m http.server 8000
```

Then open `http://localhost:8000/`. A secure context (localhost or HTTPS)
is required for OPFS, service workers, and installability.

## Develop

No build step, no dependencies. Vanilla JS modules.

```sh
npm run gate   # syntax check plus the full Node test suite
```

Tests cover hash identity, import dedupe, metadata overlay preservation,
progress record shape, reader settings merge, progress slider math,
placeholder covers, import toast model, EPUB parsing against a generated
corpus fixture,
hostile-HTML sanitizing, and guard tests (em dash sweep, cache-busting,
external links, CSP, sandbox, manifest shape).

## Roadmap

- v0.2: PDF (direct PDF.js) and CBZ, in-book search, bookmarks,
  highlights with notes, JSON and Markdown annotation export, JSON import
  with merge report.
- v0.3: Android share target, desktop file handlers, directory handles
  where File System Access exists, duplicate and repair UI.
- v0.4: hardening, hostile-EPUB corpus, accessibility pass, screenshot
  set, public deploy decision.

Sync and OPDS are post-MVP. Accounts, bookstore, DRM, recommendations,
and conversion are out of scope.

## License

MIT. See [LICENSE](LICENSE).
