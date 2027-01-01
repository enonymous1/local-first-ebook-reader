# Changelog

## v0.4.0 (2027-01-01)

Hardening, the final MVP milestone.

- Hostile corpus: 21 generated fixtures under `tests/fixtures/hostile/`
  with a reproducible generator, covering script and event-handler
  injection in every quoting form, dangerous URL schemes, remote
  resources and srcset, embeds and frames, SVG script and SMIL, CSS
  style-element breakout, zip bombs, lying archive headers, entry-count
  limits, path traversal, duplicate entries, zip-encrypted entries,
  malformed container and OPF, missing spine items, DRM-encrypted EPUB,
  font-obfuscated EPUB (not DRM, still opens), hostile CBZ, and PDF
  JavaScript, embedded files, and password protection.
- Archive limits enforced on declared and actual bytes: 4,000 entries,
  64 MB per entry, 256 MB total, deflate ratio cap 100 over 1 MB.
  Traversal, absolute, duplicate, and encrypted entries refused by name.
- DRM-locked EPUB and password-protected PDF get plain copy naming the
  lock and the DRM-free scope; nothing partially imports.
- Accessibility: axe-core zero violations across library, reader, search
  panel, storage dialog, and shortcuts dialog in light and dark. Fixed
  cover-button accessible name mismatch and a non-focusable scroll
  region; all dialogs labelled.
- Pages artifact staging excludes tests, fixtures, docs, and repo
  plumbing. Shell size budget under 240 KB first-party, guard-tested.
- Screenshot set refreshed, paired light and dark.

## v0.3.0 (2027-01-01)

Platform integration.

- Android Web Share Target into the installed app, service worker inbox
  in IndexedDB, same hash-identity import pipeline.
- Desktop file handlers plus launchQueue. No Android Open-with promise.
- Folder import with Chromium directory handles, explicit copy versus
  read-in-place choice with sizes, stored handles, on-demand rescan,
  labeled copy-only fallback elsewhere, group-by-folder view.
- Update-flow hardening with version-checked prompt and cache cleanup.
- Duplicate toast Open action; repair list re-anchoring by quote search.

## v0.2.0 (2027-01-01)

PDF, CBZ, search, annotations, portable state.

- Vendored Mozilla PDF.js 6.5.438, no CDN, scripting and XFA disabled.
  Outline, thumbnails, zoom, selection, search, highlights; scanned
  pages labeled no text layer with honest feature disabling.
- CBZ page and spread reading, ComicInfo metadata, CBR refused honestly.
- In-book search for EPUB and text PDF with snippets and jump.
- Bookmarks, highlights, and notes in one annotation shape with
  redundant anchors and a repair list; selection popup with named colors.
- JSON and Markdown state export, JSON import with merge report.
- Continue row, sort, status filters, book detail dialog, tabbed panel,
  shortcuts dialog, install prompt, import progress, storage preflight.

## v0.1.1 (2027-01-01)

Tier 1 UI and UX polish.

- Immersive auto-hiding reader chrome, progress slider with chapter
  ticks, import toast, collapsed drop zone with full-window drag overlay,
  one-line mobile header with safe-area insets, 2:3 covers with generated
  placeholders, per-book typography with sepia reader theme, focus rings
  and 44px touch targets.

## v0.1.0 (2027-01-01)

First release.

- Static installable PWA, no build step, no account, no upload, no
  analytics, zero third-party requests.
- EPUB import by picker and drag and drop, OPFS book storage, IndexedDB
  records, SHA-256 content-hash identity with rename survival and
  duplicate no-op, metadata overlay imports never overwrite.
- First-party EPUB engine, reflowable and fixed layout, contents,
  progress restore, storage health panel, Light/Dark/Auto picker,
  offline shell with update prompt, strict CSP, sandboxed reader.
