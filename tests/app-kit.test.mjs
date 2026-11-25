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

test('the frame shell is a guard: app code runs one sandboxed frame further in, under the same policy', () => {
  // A frame can always try to load another address into itself; only the policy of the document around it can refuse
  // that. So the shell holds no app code and puts the app's document in a frame of its own (docs/architecture/app-studio.md, "The frame").
  for (const version of index.versions) {
    const shell = fs.readFileSync(path.join(root, `v${version.id}`, 'shell.html'), 'utf8');
    const policies = [...shell.matchAll(/http-equiv="Content-Security-Policy" content="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(policies.length, 2, `v${version.id}: the guard and the app's document each carry the policy`);
    assert.equal(policies[1], policies[0], `v${version.id}: the app's document is locked exactly as the guard is`);
    assert.ok(policies[0].includes("frame-src 'none'") && policies[0].includes("child-src 'none'"), `v${version.id}: the guard lets its frame load no address`);
    const inner = /<template id="fm-inner">([\s\S]*?)<\/template>/.exec(shell)?.[1] || '';
    assert.ok(inner.includes('id="fm-app"') && inner.includes('__fmBoot'), `v${version.id}: the app's document is the guard's template`);
    const guard = shell.replace(inner, '');
    assert.equal(/__fmBoot|__fmKit|kitJs|appJs|onmessage\s*=|createElement\('script'\)|innerHTML\s*=/.test(guard), false, `v${version.id}: the guard reads nothing from the port and runs no code it is handed`);
    assert.match(guard, /setAttribute\('sandbox', 'allow-scripts'\)/, `v${version.id}: the app's frame is sandboxed again, so it has an origin of its own`);
    assert.equal(/allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals|allow-downloads/.test(shell), false, `v${version.id}: the app's frame is given nothing but scripts`);
    assert.match(guard, /event\.source !== window\.parent/, `v${version.id}: only the page that owns the frame can hand the guard its port`);
  }
});

test('the kit stylesheet keeps its components above the app layer', () => {
  const css = fs.readFileSync(path.join(root, `v${index.current}`, 'kit.css'), 'utf8');
  assert.match(css, /@layer app, kit;/, 'the app layer is declared first, so the kit layer wins');
  assert.equal(/@import|url\(\s*['"]?https?:/i.test(css), false, 'the kit loads nothing from the network');
  assert.equal(/!important/.test(css), false, 'the kit needs no !important: the layer order is what holds');
});
