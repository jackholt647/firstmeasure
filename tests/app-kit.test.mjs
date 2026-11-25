// The app kit (docs/architecture/app-studio.md, "The kit"): the files custom apps run on. A frozen version's files
// never change, because published apps keep running on exactly those bytes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/app-kit');
const index = JSON.parse(fs.readFileSync(path.join(root, 'versions.json'), 'utf8'));
const TEXT = /\.(?:html|css|js|json|md|txt|svg)$/i;
const sha = (file) => createHash('sha256').update(TEXT.test(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : fs.readFileSync(file)).digest('hex');
const files = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(path.join(dir, entry.name), `${prefix}${entry.name}/`) : [prefix + entry.name]);

test('every kit version has its files, and a frozen version has not changed', () => {
  assert.ok(index.versions.some((version) => version.id === index.current), 'the current version exists');
  for (const version of index.versions) {
    const dir = path.join(root, `v${version.id}`);
    for (const needed of ['shell.html', 'kit.css', 'kit.js', 'kit.json', 'docs/guide.md', 'docs/sdk.md', 'docs/ui.md', 'docs/style.md', 'docs/data.md', 'docs/examples.md']) assert.ok(fs.existsSync(path.join(dir, needed)), `v${version.id}/${needed}`);
    if (version.status !== 'frozen') continue;
    const now = Object.fromEntries(files(dir).sort().map((file) => [file, sha(path.join(dir, file))]));
    assert.deepEqual(now, version.files, `kit version ${version.id} is frozen: copy it to a new version instead of editing it (node tools/app-kit/freeze.mjs)`);
  }
});

test('the kit carries its own fonts and icons, where a frozen version keeps them', () => {
  for (const version of index.versions) {
    const kit = JSON.parse(fs.readFileSync(path.join(root, `v${version.id}`, 'kit.json'), 'utf8'));
    assert.ok(kit.fonts.length, `v${version.id}: the kit has fonts`);
    // Nothing comes from another site: an outside copy could change or disappear under a frozen kit.
    // Server previews (public/v1/app-studio/preview.ts) serve only the shell, kit files, icons.css and fonts/ under the kit folder.
    for (const { url } of kit.fonts) {
      assert.match(url, new RegExp(`^/app-kit/v${version.id}/fonts/[A-Za-z0-9_-]+\\.(ttf|woff2)$`), url);
      assert.ok(fs.statSync(path.join(root, '..', url)).size > 1000, `${url} exists`);
    }
    assert.equal(kit.iconCss, `/app-kit/v${version.id}/icons.css`, `v${version.id}: the icon stylesheet is the kit's own`);
    const icons = fs.readFileSync(path.join(root, '..', kit.iconCss), 'utf8');
    assert.match(icons, /\.fa-plus:before\{content:"\\2b"\}/, 'the icon names the guide lists are defined');
    // The host drops the stylesheet's @font-face rules and passes the font as bytes; nothing else in it may name a file.
    assert.equal(/url\(/.test(icons.replace(/@font-face\s*\{[^}]*\}/g, '')), false, 'outside its @font-face rules, the icon stylesheet names no file');
    assert.equal(/@import/.test(icons), false, 'the icon stylesheet imports nothing');
  }
});

test('the frame shell allows no network and nothing from outside', () => {
  for (const version of index.versions) {
    const shell = fs.readFileSync(path.join(root, `v${version.id}`, 'shell.html'), 'utf8');
    const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(shell)?.[1] || '';
    for (const rule of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'", "object-src 'none'", "worker-src 'none'"]) assert.ok(policy.includes(rule), `v${version.id} shell: ${rule}`);
    assert.equal(/script-src[^;]*(https?:|\*|'unsafe-eval')/.test(policy), false, 'no outside scripts and no eval');
    assert.equal(/img-src[^;]*(https?:|\*)/.test(policy), false, 'no outside pictures (they would carry data out)');
    assert.equal(/<script[^>]+src=|<link[^>]+href=|<iframe/i.test(shell), false, 'the shell loads nothing by address');
  }
});

test('the kit stylesheet keeps its components above the app layer', () => {
  const css = fs.readFileSync(path.join(root, `v${index.current}`, 'kit.css'), 'utf8');
  assert.match(css, /@layer app, kit;/, 'the app layer is declared first, so the kit layer wins');
  assert.equal(/@import|url\(\s*['"]?https?:/i.test(css), false, 'the kit loads nothing from the network');
  assert.equal(/!important/.test(css), false, 'the kit needs no !important: the layer order is what holds');
});
