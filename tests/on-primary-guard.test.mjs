// GP-583: text and icons on the organization's brand colour use --on-primary, never a literal white.
// index.php applyTheme sets --on-primary (#fff or #111 by the brand's luminance) and --on-primary-rgb on <html>, so a
// light brand (yellow, sky blue) gets dark text on its buttons, pills and ticks. A rule that fills with the brand
// (`background: var(--primary)`, `var(--primary-dark)` or a gradient of it) and also sets `color: #fff` draws white on
// yellow. Write `color: var(--on-primary,#fff)` (translucent white: `rgba(var(--on-primary-rgb,255,255,255),.5)`);
// the fallback keeps the default red unchanged. A fill of --primary-readable is darkened until white reads on it, so
// it is not checked here. docs/architecture/color-scheme.md, "Brand colour".
//
// This scans CSS in public/libraries and public/portal (CSS files, and rules inside JS, PHP and HTML strings, plus
// inline style="" attributes). `ON_PRIMARY_LIST=1 node tests/on-primary-guard.test.mjs` prints every rule found.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['public/libraries', 'public/portal'];
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', '.git']);
const SKIP_FILE = /\.min\.(js|css)$/;

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (SKIP_DIRS.has(entry.name)) return [];
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return files(full);
  return /\.(css|js|mjs|php|html)$/.test(entry.name) && !SKIP_FILE.test(entry.name) ? [full] : [];
});

const BRAND_FILL = /background(?:-color)?\s*:\s*(?:var\(--primary(?:-dark)?\s*[,)]|linear-gradient\([^;{}]*var\(--primary(?:-dark)?\s*[,)])/;
const WHITE_TEXT = /(?:^|[;{\s"'])color\s*:\s*(?:#fff\b|#ffffff\b|white\b|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,)/i;

// Every declaration block (`{...}` with no nested braces) and inline style attribute that fills with the brand and
// sets white text.
export const whiteOnBrand = (text) => {
  const found = [];
  for (const match of text.matchAll(/\{([^{}]*)\}/g)) {
    if (BRAND_FILL.test(match[1]) && WHITE_TEXT.test(match[1])) found.push({ index: match.index, body: match[1] });
  }
  for (const match of text.matchAll(/style=(\\?["'])([^"']*)\1/g)) {
    if (BRAND_FILL.test(match[2]) && WHITE_TEXT.test(match[2])) found.push({ index: match.index, body: match[2] });
  }
  return found;
};

test('the matcher finds white on the brand and passes --on-primary', () => {
  assert.equal(whiteOnBrand('.a{background:var(--primary,#d93025);color:#fff}').length, 1);
  assert.equal(whiteOnBrand('.a{background: var(--primary-dark); color: white}').length, 1);
  assert.equal(whiteOnBrand('.a{background:linear-gradient(90deg,var(--primary),#000);color:rgba(255,255,255,.8)}').length, 1);
  assert.equal(whiteOnBrand('<b style="background:var(--primary);color:#fff">x</b>').length, 1);
  assert.equal(whiteOnBrand('.a{background:var(--primary,#d93025);color:var(--on-primary,#fff)}').length, 0);
  assert.equal(whiteOnBrand('.a{background:var(--primary-readable,var(--primary));color:#fff}').length, 0);
  assert.equal(whiteOnBrand('.a{background:#101828;color:#fff}').length, 0);
  assert.equal(whiteOnBrand('.a{background:var(--primary);border-color:#fff}').length, 0);
});

test('no rule draws white text on the brand colour', () => {
  const offenders = [];
  for (const root of ROOTS) {
    for (const file of files(path.join(repo, root))) {
      const text = fs.readFileSync(file, 'utf8');
      for (const hit of whiteOnBrand(text)) {
        const line = text.slice(0, hit.index).split('\n').length;
        offenders.push(`${path.relative(repo, file)}:${line}  {${hit.body.replace(/\s+/g, ' ').slice(0, 140)}}`);
      }
    }
  }
  if (process.env.ON_PRIMARY_LIST) console.log(offenders.join('\n'));
  assert.deepEqual(offenders, [], 'Use color:var(--on-primary,#fff) on a brand fill (GP-583):\n' + offenders.join('\n'));
});
