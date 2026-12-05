// An app header's title icon (the brand-coloured square beside the app name) takes its glyph colour from --on-primary,
// like buttons do, so a very light brand colour gets a dark icon instead of white on near-white (GP-572).
// Icons on --primary-readable may stay white: that colour is darkened until it reads on white.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const libraries = path.join(root, 'public/libraries');

function* sourceFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (/\.(js|css)$/.test(entry.name)) yield full;
  }
}

test('header and title icons on --primary use --on-primary, not white', () => {
  const offenders = [];
  for (const file of sourceFiles(libraries)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const [, selector, body] of source.matchAll(/([^{}]{1,160})\{([^{}]{0,400})\}/g)) {
      if (!/(title|head|heading)/i.test(selector) || !/(>\s*i\b|\si\b|icon|ico\b|svg)/i.test(selector)) continue;
      if (!/background(-color)?:\s*(linear-gradient\([^;]*)?var\(--primary[,)]/.test(body)) continue;
      if (/(^|;)\s*color:\s*(#fff\b|#ffffff|white)/i.test(body)) offenders.push(`${path.relative(root, file)}: ${selector.trim().slice(-80)}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('My Projects title icon follows --on-primary', () => {
  const source = fs.readFileSync(path.join(libraries, 'apps/projects/viewer.js'), 'utf8');
  const rule = source.match(/\.v-title>i\{([^}]*)\}/);
  assert.ok(rule, 'My Projects title icon rule');
  assert.match(rule[1], /color:var\(--on-primary,#fff\)/);
});
