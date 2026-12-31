import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

/** doc.visual in a real page: commands, taps, the estimate link, small widths, scaled slides, many at once, and no 3D at all. */
const libraries = new URL('../../libraries/', import.meta.url);
const eave = 10, ridge = 17;
const house = { ground: 0, faces: [
  { id: 'front', ring: [[0, 0, eave], [40, 0, eave], [40, 14, ridge], [0, 14, ridge]] }, { id: 'back', ring: [[40, 28, eave], [0, 28, eave], [0, 14, ridge], [40, 14, ridge]] }
], edges: [], walls: [], openings: [] };
const finish = { roughness: .85, metalness: 0, relief: 1, opacity: 1, glow: 0 }, material = (name, hexes, look = { type: 'color' }) => ({ name, sort: 'x', look, colors: hexes.map(([id, hex]) => ({ id, name: id, hex })), finish, thickness_in: .4, matches: [], trades: [], tags: [], terms: [] });
const visual = (patch = {}) => ({ id: 'roof', brands: {}, scene: { name: 'House', shape: { type: 'house', house }, parts: [], views: [{ id: 'front', name: 'Front', around: 0, above: 40 }, { id: 'top', name: 'Above', around: 20, above: 80 }] },
  materials: { deck: material('Deck', [['wood', '#d8b27a']]), oak: material('Oak Ridge', [['gray', '#6b7076'], ['brown', '#6a4a35']], { type: 'pattern', pattern: 'shingles', w: 12, h: 8, options: {} }), slate: material('Slate', [['black', '#26282c']]) },
  set: { name: 'Roof', source: 'property', choices: [{ id: 'shingle', name: 'Shingle', options: ['oak', 'slate'], sorts: [] }], views: [], start: { show: 'finished' },
    layers: [{ id: 'old', name: 'Old', on: { surface: 'roof', cover: 'all' }, material: 'deck#wood', old: true }, { id: 'deck', name: 'Deck', on: { surface: 'roof', cover: 'all' }, material: 'deck#wood' }, { id: 'ice', name: 'Ice', on: { surface: 'roof', cover: 'edges', edges: ['eave'], width_in: 36 }, material: 'slate' }, { id: 'top', name: 'Shingles', on: { surface: 'roof', cover: 'all' }, choice: 'shingle' }] }, ...patch });

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }); });
after(() => browser?.close());

async function open(data, { size = [900, 560], scale = 1, no3d = false, config = {}, still = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } }), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((off) => { const real = HTMLCanvasElement.prototype.getContext; window.contexts = 0; HTMLCanvasElement.prototype.getContext = function (type, ...rest) { if (/webgl/.test(type)) { if (off) return null; if (!this.counted) { this.counted = true; window.contexts += 1; } } return real.call(this, type, ...rest); }; }, no3d);
  await page.route('http://visual.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith('/libraries/')) return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: await readFile(new URL(pathname.slice(11), libraries)) });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<meta charset="utf-8"><style>html,body{margin:0;overflow:hidden;font-family:sans-serif;background:#fff}</style><div id="host" style="position:relative;transform-origin:0 0"></div>' });
  });
  await page.goto('http://visual.test/'); await page.addScriptTag({ url: '/libraries/visuals/firstmate-visuals.js' });
  await page.evaluate(async ({ data, size, scale, config, still }) => {
    const host = document.querySelector('#host'); Object.assign(host.style, { width: `${size[0]}px`, height: `${size[1]}px`, transform: `scale(${scale})` }); window.events = [];
    if (still) { host.innerHTML = `<img src="${await FMVisuals.still(data, config, ...size)}">`; await host.firstChild.decode(); return; }
    window.live = FMVisuals.mount(host, { visual: data, config, reduced: true, onEvent: (event) => events.push(event) }); await live.open();
  }, { data, size, scale, config, still });
  return { page, errors };
}
const state = (page) => page.evaluate(() => live.state());
/** The color of the picture at a share of its width and height. */
const colorAt = (page, x, y, selector = '.fmv-canvas') => page.evaluate(async ({ x, y, selector }) => { await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); const source = document.querySelector(selector), w = source.naturalWidth || source.width, h = source.naturalHeight || source.height, c = document.createElement('canvas').getContext('2d'); c.canvas.width = c.canvas.height = 1; c.drawImage(source, x * w - 6, y * h - 6, 12, 12, 0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data]; }, { x, y, selector });
const near = (a, b, off) => a.slice(0, 3).every((value, i) => Math.abs(value - b[i]) <= off);

test('layers, views, a cutaway and Start again do what they are asked, from a tap or a command', async () => {
  const { page, errors } = await open(visual());
  assert.deepEqual((await state(page)).layers, ['deck', 'ice', 'top']);
  await page.evaluate(() => live.command({ do: 'layers', show: 'deck' })); assert.deepEqual((await state(page)).layers, ['deck']);
  await page.evaluate(() => live.command({ do: 'step' })); assert.deepEqual((await state(page)).layers, ['deck', 'ice']);
  await page.evaluate(() => live.command({ do: 'layers', show: 'before' })); assert.deepEqual((await state(page)).layers, ['old']);
  await page.locator('.fmv-rail button', { hasText: 'Shingles' }).click(); assert.deepEqual((await state(page)).layers, ['deck', 'ice', 'top']);
  await page.evaluate(() => live.command({ do: 'cutaway' })); assert.equal(await page.evaluate(() => live.view().opened()), 'front');
  await page.evaluate(() => live.command({ do: 'choose', choice: 'shingle', option: 'slate' })); assert.equal((await state(page)).choices.shingle, 'slate#black');
  await page.evaluate(() => live.command({ do: 'reset' }));
  const done = await state(page); assert.deepEqual([done.cut, done.spread, done.choices.shingle, await page.evaluate(() => live.view().opened())], [false, false, 'oak#gray', null]);
  await page.locator('.fmv-tools button').last().click(); await page.locator('.fmv-views button', { hasText: 'Above' }).click();
  assert.equal(await page.evaluate(() => live.view().camera().above), 80); assert.equal(await page.locator('.fmv-pop.open').count(), 0, 'the menu closes by itself');
  assert.deepEqual(errors, []); await page.close();
});

test('the picture answers a tap with what was touched, at any scale of the slide', async () => {
  for (const scale of [1, .5, 1.6]) {
    const { page, errors } = await open(visual(), { size: [600, 400], scale, config: { start: { view: 'front' }, taps: [{ layer: 'top', action: { type: 'next' } }] } });
    const spot = await page.evaluate(() => { const box = document.querySelector('.fmv-canvas').getBoundingClientRect(); for (let y = .3; y < .7; y += .05) { const hit = live.view().hit(box.left + box.width * .55, box.top + box.height * y); if (hit?.face === 'front') return [box.left + box.width * .55, box.top + box.height * (y + .02)]; } return null; });
    assert.ok(spot, `the roof is in the picture at ${scale}`); await page.mouse.click(...spot);
    const events = await page.evaluate(() => events.map((event) => [event.type, event.layer || event.action?.type || '']));
    assert.deepEqual(events.filter(([type]) => ['tap', 'action'].includes(type)), [['tap', 'top'], ['action', 'next']], `at ${scale}`);
    const text = await page.locator('.fmv-pick').evaluate((node) => parseFloat(getComputedStyle(node).fontSize) * node.getBoundingClientRect().height / node.offsetHeight);
    assert.ok(text >= 12, `the controls can be read at ${scale}: ${text}`);
    assert.deepEqual(errors, []); await page.close();
  }
});

test('a pick changes the estimate, and the estimate changes the picture without answering back', async () => {
  const { page, errors } = await open(visual(), { config: { links: { shingle: { group: 'shingles', options: { opt_oak: 'oak', opt_slate: 'slate' } } } } });
  assert.equal(await page.locator('.fmv-goods button').count(), 0, 'products are drawn when somebody opens them');
  await page.locator('.fmv-pick').click(); await page.waitForFunction(() => [...document.querySelectorAll('.fmv-goods em')].length === 2 && [...document.querySelectorAll('.fmv-goods em')].some((face) => face.style.backgroundImage)); await page.locator('.fmv-goods button', { hasText: 'Slate' }).click();
  assert.deepEqual(await page.evaluate(() => events.filter((event) => event.type === 'input').map((event) => event.input)), [{ type: 'choice', group: 'shingles', option: 'opt_slate' }]);
  await page.evaluate(() => { events.length = 0; live.follow({ groups: [{ id: 'shingles', options: [{ id: 'opt_oak', title: 'Oak Ridge', selected: true }, { id: 'opt_slate', title: 'Slate' }] }] }); });
  assert.equal((await state(page)).choices.shingle, 'oak#gray'); assert.equal(await page.evaluate(() => events.filter((event) => event.type === 'input').length), 0);
  assert.deepEqual(errors, []); await page.close();
});

test('a color comes out as the color asked for, and what is under a layer never shows through', async () => {
  const { page } = await open(visual(), { size: [600, 400], config: { start: { view: 'top', choices: { shingle: 'slate' } } } });
  const seen = await colorAt(page, .5, .45); assert.ok(Math.max(...seen.slice(0, 3)) < 90, `black slate, not deck: ${seen}`);
  await page.evaluate(() => live.command({ do: 'layers', show: 'deck' })); const deck = await colorAt(page, .5, .4); assert.ok(deck[0] > 150 && deck[0] > deck[2] + 40, `the deck: ${deck}`); await page.close();
});

test('nothing overlaps on a small widget, and a thumbnail is only the picture', async () => {
  for (const size of [[300, 260], [300, 460], [360, 640], [560, 330], [900, 500]]) {
    const { page, errors } = await open(visual(), { size });
    const boxes = await page.evaluate(() => Object.fromEntries([['rail', '.fmv-rail'], ['tools', '.fmv-tools'], ['pick', '.fmv-pick-bar']].map(([name, selector]) => { const box = document.querySelector(selector).getBoundingClientRect(); return [name, [box.left, box.top, box.right, box.bottom]]; })));
    for (const [a, b] of [['rail', 'tools'], ['rail', 'pick'], ['tools', 'pick']]) { const [p, q] = [boxes[a], boxes[b]]; assert.ok(p[2] <= q[0] + 1 || q[2] <= p[0] + 1 || p[3] <= q[1] + 1 || q[3] <= p[1] + 1, `${a} and ${b} at ${size}: ${p} ${q}`); }
    for (const box of Object.values(boxes)) assert.ok(box[0] >= -1 && box[2] <= size[0] + 1 && box[3] <= size[1] + 1, `${size}: ${box}`);
    assert.deepEqual(errors, []); await page.close();
  }
  const { page } = await open(visual(), { size: [200, 120] }); assert.equal(await page.locator('.fmv-ui').isVisible(), false); await page.close();
});

test('names and controls are light on whatever is dark behind them, and dark on whatever is light', async () => {
  const { page, errors } = await open(visual());
  const look = (setup) => page.evaluate(async (setup) => {
    const host = document.querySelector('#host'); document.querySelector('#shape')?.remove(); document.body.style.background = setup.page || '#fff'; host.style.setProperty('--fmdoc-text', setup.text || '#1b2430');
    if (setup.shape) { const shape = document.createElement('div'); shape.id = 'shape'; Object.assign(shape.style, { position: 'absolute', left: 0, top: 0, width: '900px', height: '560px', background: setup.shape }); host.before(shape); }
    live.resume(); await new Promise((done) => setTimeout(done, 60)); await Promise.all(document.getAnimations().filter((one) => one instanceof CSSTransition).map((one) => one.finished.catch(() => {}))); const c = getComputedStyle(document.querySelector('.fmv-rail button.in')).color.match(/[\d.]+/g).map(Number); return [document.querySelector('.fmv').hasAttribute('data-dark'), c[0] > 150];
  }, setup);
  assert.deepEqual(await look({}), [false, false]);
  assert.deepEqual(await look({ page: '#12161d' }), [true, true], 'a dark page in a deck with dark words');
  assert.deepEqual(await look({ shape: '#12161d' }), [true, true], 'a dark shape under it');
  assert.deepEqual(await look({ page: '#12161d', shape: 'linear-gradient(#ffffff, #eef2f7)' }), [false, false], 'a light shape on a dark page');
  assert.deepEqual(await look({ text: '#ffffff', shape: 'url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)' }), [true, true], 'on a photo the words of the slide decide');
  assert.deepEqual(errors, []); await page.close();
});

test('ten at once share one drawing context, and it is given back', async () => {
  const { page, errors } = await open(visual(), { size: [300, 200] });
  await page.evaluate(async (data) => { window.more = []; for (let i = 0; i < 9; i += 1) { const host = document.createElement('div'); Object.assign(host.style, { position: 'absolute', left: `${i * 90}px`, top: '320px', width: '260px', height: '170px' }); document.body.append(host); const one = FMVisuals.mount(host, { visual: data, config: {}, reduced: true }); await one.open(); more.push(one); } }, visual());
  assert.equal(await page.evaluate(() => FMVisualEngine.live()), 10); assert.ok(await page.evaluate(() => contexts) <= 3, 'one to ask, one to draw');
  await page.evaluate(() => { more.forEach((one) => one.destroy()); live.destroy(); }); assert.equal(await page.evaluate(() => FMVisualEngine.live()), 0);
  assert.deepEqual(errors, []); await page.close();
});

test('without 3D the same view is drawn, live and as a still for print', async () => {
  const look = { size: [600, 400], config: { start: { view: 'front' }, show: { layers: false, choices: false, views: false } } };
  const real = await open(visual(), look), plain = await open(visual(), { ...look, no3d: true }), still = await open(visual(), { ...look, no3d: true, still: true });
  assert.equal(await plain.page.evaluate(() => live.view().stats().plain), true);
  for (const [x, y] of [[.5, .35], [.3, .45], [.5, .75], [.02, .02]]) { const want = await colorAt(real.page, x, y), got = await colorAt(plain.page, x, y), paper = await colorAt(still.page, x, y, 'img'); assert.ok(near(got, want, 30), `${x},${y}: ${got} for ${want}`); assert.ok(near(paper, want, 34), `still ${x},${y}: ${paper} for ${want}`); }
  for (const { page, errors } of [real, plain, still]) { assert.deepEqual(errors, []); await page.close(); }
});

test('a photo takes a material only where it is marked, and keeps its light', async () => {
  const picture = await (async () => { const page = await browser.newPage(); const data = await page.evaluate(() => { const c = document.createElement('canvas').getContext('2d'); c.canvas.width = 800; c.canvas.height = 500; c.fillStyle = '#7fb2e5'; c.fillRect(0, 0, 800, 500); c.fillStyle = '#c9c4b8'; c.fillRect(200, 100, 400, 300); c.fillStyle = 'rgba(0,0,0,.5)'; c.fillRect(200, 100, 200, 300); return c.canvas.toDataURL('image/png'); }); await page.close(); return data; })();
  const { page, errors } = await open(visual({ scene: { name: 'Photo', shape: { type: 'photo', image: picture, parts: [{ id: 'wall', outlines: [[[.25, .2], [.75, .2], [.75, .8], [.25, .8]]], w: 20, h: 12 }] }, parts: [], views: [] }, set: { ...visual().set, choices: [], layers: [{ id: 'wall', name: 'Wall', on: { surface: 'parts', parts: ['wall'] }, material: 'oak#brown' }] } }), { size: [800, 500], config: { show: { layers: false } } });
  const sky = await colorAt(page, .1, .5), shade = await colorAt(page, .35, .5), light = await colorAt(page, .65, .5);
  assert.ok(near(sky, [127, 178, 229], 4), `the sky is as it was: ${sky}`); assert.ok(light[0] > light[2] + 15, `brown: ${light}`); assert.ok(shade[0] < light[0] * .8, `its shadow stays: ${shade} and ${light}`);
  const box = await page.locator('.fmv-canvas').boundingBox(); await page.mouse.click(box.x + 400, box.y + 250); assert.equal(await page.evaluate(() => events.find((event) => event.type === 'tap').part), 'wall');
  await page.evaluate(() => live.command({ do: 'layers', show: 'none' })); await page.evaluate(() => live.command({ do: 'look' })); assert.ok(near(await colorAt(page, .65, .5), [201, 196, 184], 6), 'the photo itself again');
  assert.deepEqual(errors, []); await page.close();
});

test('a 3D file is laid with materials by the names of its meshes, and one that asks for another address is not opened', async () => {
  const glb = (extra = {}) => { const at = new Float32Array([0, 0, 0, 2, 0, 0, 2, 3, 0, 0, 0, 0, 2, 3, 0, 0, 3, 0]), bin = Buffer.from(at.buffer), json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }], nodes: [{ name: 'Door leaf', mesh: 0 }, { name: 'Wall', mesh: 0, translation: [3, 0, 0] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }], materials: [{ pbrMetallicRoughness: { baseColorFactor: [0, .5, 0, 1], metallicFactor: 0 } }], accessors: [{ bufferView: 0, componentType: 5126, count: 6, type: 'VEC3', min: [0, 0, 0], max: [2, 3, 0] }], bufferViews: [{ buffer: 0, byteLength: bin.length }], buffers: [{ byteLength: bin.length }], ...extra }, text = Buffer.from(JSON.stringify(json)), pad = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]), u = (...values) => { const out = Buffer.alloc(values.length * 4); values.forEach((value, i) => out.writeUInt32LE(value, i * 4)); return out; }; return `data:model/gltf-binary;base64,${Buffer.concat([u(0x46546c67, 2, 28 + pad.length + bin.length, pad.length, 0x4e4f534a), pad, u(bin.length, 0x004e4942), bin]).toString('base64')}`; };
  const made = (file) => visual({ scene: { name: 'Door', shape: { type: 'file', file, scale: 1, parts: { leaf: ['Door leaf'] } }, parts: [], views: [{ id: 'front', name: 'Front', around: 0, above: 0 }] }, set: { ...visual().set, choices: [], layers: [{ id: 'leaf', name: 'Leaf', on: { surface: 'parts', parts: ['leaf'] }, material: 'oak#brown' }], start: { show: 'finished', view: 'front' } } });
  const { page, errors } = await open(made(glb()), { size: [600, 400], config: { show: { layers: false } } });
  const leaf = await colorAt(page, .3, .5), wall = await colorAt(page, .7, .5); assert.ok(leaf[0] > leaf[1], `the leaf in its material: ${leaf}`); assert.ok(wall[1] > wall[0] + 30, `the rest as it came: ${wall}`); assert.deepEqual(errors, []); await page.close();
  const bad = await open(made(glb({ images: [{ uri: 'https://elsewhere.test/a.png' }] })), { size: [600, 400] }); assert.match(await bad.page.locator('.fmv-none').textContent(), /needs other files/); await bad.page.close();
});
