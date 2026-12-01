// GP-438: the window manager's backdrop pass is cheap. A drag's inline style or a spinner's class anywhere else
// never runs it, it reads before it writes (no strip-and-measure per overlay), a hidden frame does nothing until it
// is shown, and a window that fills the screen (or any backdrop on a phone) is dimmed, never blurred.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');

const source = await readFile(new URL('../public/libraries/window-manager/window-manager.js', import.meta.url), 'utf8');
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
// Counts the measuring the pass does (it is the only caller here) and every change to the attributes it writes.
const spy = () => {
  const S = window.__wm = { reads: 0, writes: [] };
  const gcs = window.getComputedStyle;
  window.getComputedStyle = function (...args) { S.reads++; return gcs.apply(this, args); };
  new MutationObserver(records => records.forEach(r => S.writes.push(`${r.target.id || r.target.className}:${r.oldValue}->${r.target.getAttribute(r.attributeName)}`)))
    .observe(document.documentElement, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-fm-backdrop'] });
};
const frames = (page, n = 3) => page.evaluate(n => new Promise(resolve => { const step = left => left ? requestAnimationFrame(() => step(left - 1)) : resolve(); step(n); }), n);
const page = `<style>body{margin:0}.overlay{position:fixed;inset:0;background:rgba(0,0,0,.5)}.list{height:2000px}.spin{width:10px;height:10px}.ops-backdrop-pill{width:20px;height:20px}</style>
<main id="app"><section id="ops"><div class="list">${'<div class="row">row</div>'.repeat(400)}</div><span class="spin"></span><span class="ops-backdrop-pill"></span></section></main>
<div id="shell"><div class="overlay" id="project"><div class="window">Project</div></div></div>`;

test('an inline style or class change away from any overlay runs no backdrop pass; one that hides an overlay does', async () => {
  const browser = await launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors = []; tab.on('pageerror', e => errors.push(e.message));
    await tab.setContent(page);
    await tab.evaluate(spy);
    await tab.addScriptTag({ content: source });
    await tab.waitForFunction(() => document.querySelector('#project').dataset.fmBackdrop === 'active');
    await frames(tab);
    await tab.evaluate(() => { window.__wm.reads = 0; });
    // A drag: a custom property and a transform on the list, every frame; a spinner's class; a pill inside a
    // container that holds no overlay. (The pill's own class matches the candidate pattern, so it is a candidate,
    // but it is not an overlay: a style change on what holds it costs nothing either.)
    for (let i = 0; i < 20; i++) {
      await tab.evaluate(i => {
        const ops = document.querySelector('#ops');
        ops.style.setProperty('--drag', `${i}px`); ops.querySelector('.list').style.transform = `translateX(${i}px)`;
        ops.querySelector('.spin').classList.toggle('on', i % 2 === 0);
        document.querySelectorAll('.row')[i].style.color = i % 2 ? 'red' : '';
      }, i);
      await frames(tab, 1);
    }
    await frames(tab);
    assert.equal(await tab.evaluate(() => window.__wm.reads), 0, 'no getComputedStyle from the backdrop pass');
    // Hiding the overlay's container is a change that matters.
    await tab.evaluate(() => { document.querySelector('#shell').style.display = 'none'; });
    await tab.waitForFunction(() => !document.querySelector('#project').hasAttribute('data-fm-backdrop'));
    await tab.evaluate(() => { document.querySelector('#shell').style.display = ''; });
    await tab.waitForFunction(() => document.querySelector('#project').dataset.fmBackdrop === 'active');
    // So is a class that makes an element an overlay.
    await tab.evaluate(() => { const el = document.createElement('div'); el.id = 'late'; el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.3);z-index:5'; document.querySelector('#ops').append(el); });
    await frames(tab);
    assert.equal(await tab.evaluate(() => document.querySelector('#late').hasAttribute('data-fm-backdrop')), false, 'not a candidate yet');
    await tab.evaluate(() => { document.querySelector('#late').className = 'late-overlay'; });
    await tab.waitForFunction(() => document.querySelector('#late').dataset.fmBackdrop === 'active' && document.querySelector('#project').dataset.fmBackdrop === 'inactive');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('the pass reads before it writes: a marked overlay is never stripped and re-marked to be measured', async () => {
  const browser = await launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await tab.setContent(page);
    await tab.evaluate(spy);
    await tab.addScriptTag({ content: source });
    await tab.waitForFunction(() => document.querySelector('#project').dataset.fmBackdrop === 'active');
    await frames(tab);
    await tab.evaluate(() => { window.__wm.writes = []; });
    const add = id => tab.evaluate(id => { const el = document.createElement('div'); el.id = id; el.className = 'overlay'; el.style.zIndex = '10'; document.body.append(el); }, id);
    await add('child');
    await tab.waitForFunction(() => document.querySelector('#child').dataset.fmBackdrop === 'active');
    await frames(tab);
    assert.deepEqual(await tab.evaluate(() => window.__wm.writes), ['project:active->inactive', 'child:null->active']);
    // The overlay's own class changing (its paint may have) is measured bare once, and keeps its look.
    await tab.evaluate(() => { window.__wm.writes = []; document.querySelector('#child').classList.add('dark'); });
    await frames(tab);
    assert.equal(await tab.evaluate(() => document.querySelector('#child').dataset.fmBackdrop), 'active');
    // A transform on the overlay (a sheet being dragged) is not a change to its paint.
    await tab.evaluate(() => { window.__wm.writes = []; });
    for (let i = 0; i < 5; i++) { await tab.evaluate(i => { document.querySelector('#child').style.transform = `translateY(${i}px)`; }, i); await frames(tab, 1); }
    await frames(tab);
    assert.deepEqual(await tab.evaluate(() => window.__wm.writes), []);
    // A background the app gives it inline is: an opaque one is no longer a backdrop.
    await tab.evaluate(() => { document.querySelector('#child').style.background = '#fff'; });
    await tab.waitForFunction(() => !document.querySelector('#child').hasAttribute('data-fm-backdrop') && document.querySelector('#project').dataset.fmBackdrop === 'active');
  } finally { await browser.close(); }
});

test('a hidden frame (the spare, a minimized window) does no backdrop work until it is shown', async () => {
  const browser = await launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors = []; tab.on('pageerror', e => errors.push(e.message));
    await tab.setContent('<style>body{margin:0}section{position:fixed;inset:20px;background:#fff}iframe{width:100%;height:100%;border:0}</style><section><iframe style="visibility:hidden"></iframe></section>');
    await tab.addScriptTag({ content: source });
    const frame = tab.frames().find(f => f.parentFrame());
    await frame.setContent('<style>body{margin:0}.overlay{position:fixed;inset:0;background:rgba(0,0,0,.4)}</style><main>Workspace</main>');
    await frame.evaluate(spy);
    await frame.addScriptTag({ content: source });
    await frames(tab, 4);
    await frame.evaluate(() => { const el = document.createElement('div'); el.className = 'overlay'; el.id = 'sheet'; document.body.append(el); });
    await frames(tab, 4);
    assert.deepEqual(await frame.evaluate(() => ({ marked: document.querySelector('#sheet').hasAttribute('data-fm-backdrop'), reads: window.__wm.reads })), { marked: false, reads: 0 });
    assert.equal(await tab.evaluate(() => document.querySelector('section').hasAttribute('data-fm-child-backdrop')), false);
    // Shown: it catches up at once, and tints its frame.
    await tab.evaluate(() => { document.querySelector('iframe').style.visibility = 'visible'; });
    await frame.waitForFunction(() => document.querySelector('#sheet').dataset.fmBackdrop === 'active');
    await tab.waitForFunction(() => document.querySelector('section').dataset.fmChildBackdrop === 'on');
    // Hidden again (minimized): changes wait, then land on restore.
    await tab.evaluate(() => { document.querySelector('iframe').style.visibility = 'hidden'; });
    await frames(tab, 2);
    await frame.evaluate(() => document.querySelector('#sheet').remove());
    await frames(tab, 4);
    assert.equal(await tab.evaluate(() => document.querySelector('section').dataset.fmChildBackdrop), 'on');
    await tab.evaluate(() => { document.querySelector('iframe').style.visibility = ''; });
    await tab.waitForFunction(() => document.querySelector('section').dataset.fmChildBackdrop === 'off');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a window that fills the screen, and any backdrop on a phone, dims instead of blurring', async () => {
  const browser = await launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    // A graphics probe that reports a real GPU, so "auto" would blur.
    await tab.addInitScript(() => {
      HTMLCanvasElement.prototype.getContext = () => ({ getExtension: name => name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 1 } : { loseContext() {} }, getParameter: () => 'Mali-G710' });
    });
    await tab.goto('data:text/html,<body></body>');
    await tab.setContent('<style>body{margin:0}main{width:1200px;height:900px;position:relative}</style><main><section><header>Window</header></section></main>');
    await tab.addScriptTag({ content: source });
    await tab.evaluate(() => { window.win = FirstMateWindows.attach({ element: document.querySelector('section'), header: document.querySelector('header'), host: document.querySelector('main'), mode: 'modal', presentationModes: true }); });
    const backdrop = () => tab.locator('.fm-window-backdrop').evaluate(el => ({ state: el.dataset.fmBackdrop, cover: el.hasAttribute('data-fm-window-cover'), blur: getComputedStyle(el).backdropFilter, background: getComputedStyle(el).backgroundColor }));
    await tab.waitForFunction(() => document.querySelector('.fm-window-backdrop').dataset.fmBackdrop === 'active');
    assert.deepEqual(await backdrop(), { state: 'active', cover: false, blur: 'blur(8px)', background: 'rgba(11, 16, 24, 0.58)' });
    await tab.evaluate(() => win.setMode('fullscreen'));
    await tab.waitForFunction(() => document.querySelector('.fm-window-backdrop').hasAttribute('data-fm-window-cover'));
    assert.deepEqual(await backdrop(), { state: 'active', cover: true, blur: 'none', background: 'rgba(11, 16, 24, 0.58)' });
    await tab.evaluate(() => win.setMode('modal'));
    await tab.waitForFunction(() => !document.querySelector('.fm-window-backdrop').hasAttribute('data-fm-window-cover'));
    assert.equal((await backdrop()).blur, 'blur(8px)');
    // A phone dims every backdrop, a managed modal's included.
    await tab.setViewportSize({ width: 390, height: 844 });
    await tab.evaluate(() => { const el = document.createElement('div'); el.dataset.fmModalId = 'sheet'; el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:2147483600'; document.body.append(el); });
    await tab.waitForFunction(() => document.documentElement.dataset.fmBackdropEffect === 'dim');
    assert.equal(await tab.locator('[data-fm-modal-id=sheet]').evaluate(el => getComputedStyle(el).backdropFilter), 'none');
  } finally { await browser.close(); }
});
