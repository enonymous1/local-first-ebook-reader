# AGENTS.md: local-first-ebook-reader

Delta notes for this repo. Justin pushes and deploys; deliver a push zip
plus delivery note. The GitHub repo is public. Pages deploys from the
Deploy workflow (validate gate, then stage shipped files excluding
tests, fixtures, docs, and repo plumbing, no build step). Live at
https://enonymous1.github.io/local-first-ebook-reader/ since v0.2.0. See
docs/workflows.md. All asset paths stay relative so the site works under
the /local-first-ebook-reader/ subpath; guard tests enforce this.

- Static site, no build step, vanilla JS modules. Gate: `npm run gate`
  (syntax check plus Node tests), unpiped, on the exact tree being
  delivered. Serve locally with `npm run serve`.
- Identity is SHA-256 of file bytes. Filename is an attribute, never
  identity. Reimport of known bytes is a no-op. Imports never overwrite
  the metadata overlay, annotations, progress, or reader settings.
- Storage split: Cache Storage holds the app shell and vendored PDF.js
  assets only, OPFS holds book bytes and covers, IndexedDB holds records,
  overlay, progress, settings, annotations, and cached search indexes.
  Never put book bytes in Cache Storage. The health panel must always
  show usage, quota, persisted status, and per-book bytes.
- EPUB engine is first-party by Justin's decision. Do not replace it with
  foliate-js without a new pick. EPUB content is untrusted: sandboxed
  iframe without allow-scripts, strict CSP, remote resources blocked by
  default, archive limits on. Do not weaken the sanitizer or CSP to make
  a book render.
- PDF uses vendored Mozilla PDF.js 6.5.438 under
  `vendor/pdfjs-6.5.438/`, Apache-2.0 license and `assets.json` included.
  No CDN. PDF scripting and XFA stay disabled. CSP carries
  `wasm-unsafe-eval` only for PDF.js WebAssembly decoders; do not add
  general `unsafe-eval`.
- CBZ uses the first-party zip reader. CBR is a different archive format
  and gets an honest refusal, not a CBZ label.
- Annotations share one record shape across formats: id, book SHA-256,
  kind, quote, prefix, suffix, anchor, note, color, created, updated.
  EPUB anchors carry spine href, fraction, progression, chapter, and quote
  context. PDF anchors carry page and normalized rectangles. Unmatchable
  annotations go to the repair list; never silently drop or move them.
- State export excludes book bytes. JSON import merges by annotation id
  and progress timestamp, reports added, updated, skipped, and conflicts,
  and existing hand-typed overlay values win conflicts.
- File-based sync (v0.5): bundle schema v1 in js/sync.js, pure merge
  engine, no network transport, no credentials. Books travel by hash
  only; a bundle book without local bytes is state-only (On another
  device) and importing the file fills it in place. Local storage truth
  is never downgraded by a bundle. Merge: last-writer-wins per record,
  furthest progress inside a 15 minute window, tombstones (90 days)
  versus edits named both ways, overlay/settings per field with stamps,
  future timestamps over 24 hours clamped and named, idempotent.
  Folder sync reads, merges, writes back; auto-sync only after a first
  manual success and only with permission already granted. Legacy v0.4
  state exports import through the same engine. WebDAV/S3/OPDS are
  later milestones; do not claim them.
- Database is v5 (v4 share-target inbox and stored handles, v5 sync
  tombstones and sync metadata).
  Migrations add stores and preserve existing records; older libraries
  must upgrade with books, overlay, progress, and settings intact.
- Platform integration: manifest share_target POST is intercepted by the
  service worker, files stash in the IndexedDB inbox (never Cache
  Storage), app imports on load. Desktop file_handlers plus launchQueue
  import through the same pipeline. No Android Open-with promise anywhere;
  share target is the Android path. Directory handles are Chromium-only;
  read-in-place is an explicit user choice with sizes shown, rescan is
  on demand only, never silent copy or silent rescan. Firefox/Safari
  folder import copies and is labeled as a copy.
- No analytics, no third-party requests at runtime. Vendor everything.
- Cache-busting: every shipped first-party JS/CSS/icon/manifest reference
  carries `?v=<version>`, including module imports and the service worker
  shell list. Vendored PDF.js is explicitly versioned by directory and
  precached from its asset manifest. Bump package.json, js/model.js,
  sw.js, index.html, and the manifest together. Guard tests enforce this.
- Light/Dark/Auto one-icon picker, Auto default, stored value is the
  mode. One palette: warm paper light, deep slate dark, amber accent.
  Thin themed scrollbars with stable gutter. External links new tab with
  noopener. No em dashes in first-party code, copy, or docs. Vendored
  release files are not edited to satisfy first-party copy guards.
- Destructive actions name what will go and confirm. Removing a book
  offers keep-reading-state.
- Reader settings are per book over a global default; invalid fields fall
  back cleanly. Sepia is a reader page theme only; the app theme stays
  Light/Dark/Auto.
- Hostile corpus: tests/fixtures/hostile/ holds 21 generated fixtures
  (make-hostile.mjs regenerates deterministically). Every fixture has a
  test in tests/hostile.test.mjs. Archive limits live in ARCHIVE_LIMITS
  in js/epub.js and are enforced on declared and actual bytes. DRM
  encryption.xml over content is refused with DRM_EPUB_MESSAGE; font
  obfuscation is not DRM and must keep opening. Do not weaken the
  sanitizer, archive limits, or CSP to make a hostile fixture pass.
- Accessibility: axe-core zero violations is the bar (library, reader,
  panels, dialogs, light and dark). Dialogs carry aria-labelledby,
  scrollable regions are focusable, cover button names come from visible
  text. Shell budget: first-party HTML/CSS/JS/SW/manifest under 288 KB (raised at v0.5 for the sync merge engine and UI),
  guard-tested; vendored PDF.js excluded.
- Honest scope in copy: v0.5 reads DRM-free EPUB, PDF, and CBZ and syncs
  reading state by bundle file or sync folder only. Scanned
  PDF pages with no text layer disable search, selection, and highlight
  with a visible label. Share target, file handlers, and directory
  handles are implemented and headless-verified; do not claim real-device
  share sheet, Open-with registration, directory permission persistence,
  screen-off TTS, or Safari/Firefox parity until device-verified.
- Milestones: MVP spec complete at v0.4.0 (v0.1 library/EPUB, v0.1.1
  polish, v0.2 PDF/CBZ/search/annotations/state, v0.3 platform
  integration, v0.4 hardening), file-based sync at v0.5.0. WebDAV, S3,
  and OPDS are later milestones, spec first, Justin picks. One combined
  commit per milestone.
