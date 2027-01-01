import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const TEXT_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.md', '.json', '.webmanifest', '.txt', '.yml', '.yaml']);

function textFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) textFiles(path, out);
    else if (TEXT_EXTS.has(extname(name))) out.push(path);
  }
  return out;
}

const files = textFiles(root);
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('no em dashes anywhere in shipped text', () => {
  const offenders = files.filter((path) => readFileSync(path, 'utf8').includes('\u2014'));
  assert.deepEqual(offenders, []);
});

test('every shipped JS/CSS asset reference carries the version query', () => {
  const html = read('index.html');
  for (const match of html.matchAll(/(?:src|href)="((?:js|css|icons)\/[^"]+)"/g)) {
    assert.match(match[1], /\?v=0\.1\.1$/, `unversioned asset in index.html: ${match[1]}`);
  }
  const app = read('js/app.js');
  for (const match of app.matchAll(/from '(\.\/[^']+)'/g)) {
    assert.match(match[1], /\?v=0\.1\.1$/, `unversioned import in app.js: ${match[1]}`);
  }
  const sw = read('sw.js');
  assert.match(sw, /const VERSION = '0\.1\.1'/);
  for (const asset of ['css/app.css', 'js/app.js', 'js/model.js', 'js/epub.js', 'js/db.js', 'js/theme.js']) {
    assert.ok(sw.includes(asset), `service worker shell misses ${asset}`);
  }
});

test('external links open in a new tab with noopener', () => {
  const html = read('index.html');
  for (const match of html.matchAll(/<a\b[^>]*href="https?:\/\/[^"]*"[^>]*>/g)) {
    assert.match(match[0], /target="_blank"/, match[0]);
    assert.match(match[0], /rel="noopener noreferrer"/, match[0]);
  }
});

test('strict CSP present, no analytics, no third-party origins in shell', () => {
  const html = read('index.html');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /default-src 'self'/);
  assert.match(html, /object-src 'none'/);
  assert.match(html, /connect-src 'self'/);
  const shell = ['index.html', 'js/app.js', 'js/epub.js', 'js/db.js', 'js/model.js', 'js/theme.js', 'sw.js']
    .map(read).join('\n');
  for (const banned of ['google-analytics', 'googletagmanager', 'posthog', 'plausible', 'cloudflareinsights']) {
    assert.ok(!shell.toLowerCase().includes(banned), `analytics marker found: ${banned}`);
  }
  // The only absolute URL allowed in the shell is the GitHub source link.
  const urls = [...shell.matchAll(/https?:\/\/[^\s"'`)]+/g)].map((m) => m[0]);
  for (const url of urls) {
    assert.ok(url.startsWith('https://github.com/enonymous1/local-first-ebook-reader'), url);
  }
});

test('reader iframe is sandboxed without script permission', () => {
  const html = read('index.html');
  assert.match(html, /<iframe id="reader-frame"[^>]*sandbox="allow-same-origin"/);
  assert.ok(!html.includes('allow-scripts'));
});

test('manifest is installable shaped and honest about scope', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, 'Local-First Ebook Reader');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512'));
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192'));
  // v0.1 declares no share target or file handlers; those land in v0.3.
  assert.equal(manifest.share_target, undefined);
  assert.equal(manifest.file_handlers, undefined);
});

test('version agrees across package, model, and service worker', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, '0.1.1');
  assert.match(read('js/model.js'), /APP_VERSION = '0\.1\.1'/);
  assert.match(read('index.html'), /v0\.1\.1/);
});

test('v0.1.1 polish guards: focus rings, touch targets, immersive reader', () => {
  const css = read('css/app.css');
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /safe-area-inset/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /object-fit: cover/);
  const html = read('index.html');
  assert.match(html, /id="progress-slider"[^>]*aria-label="Reading progress"/);
  assert.match(html, /id="toast"[^>]*role="status"/);
  assert.match(html, /id="drop-overlay"/);
  assert.match(html, /id="reader-hint"/);
  assert.match(html, /id="setting-page-theme"/);
  assert.ok(html.includes('Sepia'));
  // App title and tagline live in the library topbar only; the reader
  // chrome carries back, book title, contents, and settings.
  const reader = html.slice(html.indexOf('id="reader-view"'));
  assert.ok(!reader.includes('tagline'));
  assert.match(reader, /id="settings-button"[^>]*aria-label="Reading settings"/);
});
