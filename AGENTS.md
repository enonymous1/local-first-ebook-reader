# AGENTS.md: local-first-ebook-reader

Delta notes for this repo. Justin pushes and deploys; deliver a push zip
plus delivery note. Private until v0.4 by his pick.

- Static site, no build step, no dependencies, vanilla JS modules.
  Gate: `npm run gate` (syntax check plus Node tests), unpiped, on the
  exact tree being delivered. Serve locally with `npm run serve`.
- Identity is SHA-256 of file bytes. Filename is an attribute, never
  identity. Reimport of known bytes is a no-op. Imports never overwrite
  the metadata overlay (hand-edited title, author, series).
- Storage split: Cache Storage holds the app shell only, OPFS holds book
  bytes and covers, IndexedDB holds records, overlay, and progress.
  Never put book bytes in Cache Storage. The health panel must always
  show usage, quota, persisted status, and per-book bytes.
- EPUB content is untrusted: sandboxed iframe without allow-scripts,
  strict CSP, remote resources blocked by default, archive limits on.
  Do not weaken the sanitizer or CSP to make a book render.
- No analytics, no third-party requests at runtime. Vendor everything.
- Cache-busting: every shipped JS/CSS/icon/manifest reference carries
  `?v=<version>`, including module imports and the service worker shell
  list. Bump the version in package.json, js/model.js, sw.js, index.html,
  and the manifest together. Guard tests enforce this.
- Light/Dark/Auto one-icon picker, Auto default, stored value is the
  mode. One palette: warm paper light, deep slate dark, amber accent.
  Thin themed scrollbars with stable gutter. External links new tab with
  noopener. No em dashes in code, copy, or docs.
- Destructive actions name what will go and confirm. Removing a book
  offers keep-reading-state.
- Reader settings are per book (IndexedDB `settings` store, DB v2) over a
  global default in localStorage; invalid fields fall back cleanly.
  Sepia is a reader page theme only; the app theme stays Light/Dark/Auto.
- Honest scope in copy: v0.1.x is EPUB only. PDF/CBZ import gets a not-yet
  message. Do not claim Android share target, file handlers, or
  screen-off TTS until device-verified; label unverified claims.
- Milestones: v0.2 PDF/CBZ, search, annotations, export/import.
  v0.3 share target, file handlers, directory handles. v0.4 hardening
  and public deploy decision. One combined commit per milestone.
