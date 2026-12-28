// GP-398: a background refresh patches only what changed. PlatformUI.patchChildren keeps unchanged nodes (and so their
// listeners, focus, scroll and an open menu), matches keyed rows wherever they moved, updates changed ones in place and
// hands only new or swapped nodes to `added` for binding. docs/architecture/incremental-refresh.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const source = readFileSync(new URL('../public/libraries/platform-ui/platform-ui.js', import.meta.url), 'utf8');

test('patchChildren changes only what changed', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body><div id="root"></div></body>');
    await page.addScriptTag({ content: source });
    const result = await page.evaluate(() => {
      const root = document.getElementById('root');
      const rows = (items, extra = '') => `<header class="head"><button aria-haspopup="menu" aria-expanded="true">Menu</button></header><div class="scroll" style="height:40px;overflow:auto"><table><tbody>${items.map((item) => `<tr data-row="${item.id}" class="${item.cls || ''}"><td>${item.name}</td><td><input data-qty="${item.id}" value="${item.qty}"></td></tr>`).join('')}</tbody></table></div>${extra}<app-slot name="x"></app-slot>`;
      const key = (node) => node.dataset?.row || null;
      root.innerHTML = rows([{ id: 'a', name: 'A', qty: 1 }, { id: 'b', name: 'B', qty: 2 }, { id: 'c', name: 'C', qty: 3 }]);
      const before = Object.fromEntries([...root.querySelectorAll('tr')].map((row) => [row.dataset.row, row]));
      const header = root.querySelector('header'), scroll = root.querySelector('.scroll');
      root.querySelector('app-slot').innerHTML = '<button>drawn by the slot</button>';
      const menu = document.createElement('div'); menu.className = 'menu-portal'; root.append(menu);
      const qtyA = root.querySelector('[data-qty="a"]'); qtyA.focus(); qtyA.value = '7';
      scroll.scrollTop = 10;
      const scrolledTo = scroll.scrollTop;
      const added = [];
      // b changed, c removed, d added, a and b swapped.
      window.PlatformUI.patchChildren(root, rows([{ id: 'b', name: 'B2', qty: 5, cls: 'is-new' }, { id: 'a', name: 'A', qty: 9 }, { id: 'd', name: 'D', qty: 4 }]), { key, keep: (node) => node.classList.contains('menu-portal'), added: (node) => added.push(node.dataset?.row || node.nodeName) });
      const after = Object.fromEntries([...root.querySelectorAll('tr')].map((row) => [row.dataset.row, row]));
      return {
        order: [...root.querySelectorAll('tr')].map((row) => row.dataset.row),
        sameHeader: header === root.querySelector('header'),
        sameScroll: scroll === root.querySelector('.scroll'),
        // Scroll anchoring may move it to keep the rows in view; it is never reset to the top.
        scrollKept: scrolledTo > 0 && root.querySelector('.scroll').scrollTop > 0,
        sameA: before.a === after.a, sameB: before.b === after.b,
        bText: after.b.cells[0].textContent, bClass: after.b.className,
        bQty: after.b.querySelector('input').value,
        focusKept: document.activeElement === qtyA, typedKept: qtyA.value,
        removedC: !after.c, added,
        slotKept: root.querySelector('app-slot').textContent,
        menuKept: !!root.querySelector('.menu-portal'),
      };
    });
    assert.deepEqual(result.order, ['b', 'a', 'd']);
    assert.ok(result.sameHeader, 'an unchanged header is the same node (its open menu survives)');
    assert.ok(result.sameScroll && result.scrollKept, 'the scroller is kept with its scroll');
    assert.ok(result.sameA && result.sameB, 'keyed rows are kept and moved, not rebuilt');
    assert.equal(result.bText, 'B2');
    assert.equal(result.bClass, 'is-new');
    assert.equal(result.bQty, '5', 'an unfocused input takes the new value');
    assert.ok(result.focusKept, 'focus stays in the focused input');
    assert.equal(result.typedKept, '7', 'what is being typed is not overwritten');
    assert.ok(result.removedC);
    assert.deepEqual(result.added, ['d'], 'only the new row is handed over for binding');
    assert.equal(result.slotKept, 'drawn by the slot', 'a custom element keeps what it drew');
    assert.ok(result.menuKept, 'a node the app keeps survives');
  } finally {
    await browser.close();
  }
});

test('a node whose data-* identity changed is swapped and handed over', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body><div id="root"><button data-list="1">One</button><p title="Hi">x</p></div></body>');
    await page.addScriptTag({ content: source });
    const result = await page.evaluate(() => {
      const root = document.getElementById('root');
      const button = root.querySelector('button'), p = root.querySelector('p');
      // The tooltip library moves title into data-fm-tooltip on hover; that is not a change.
      p.setAttribute('data-fm-tooltip', 'Hi'); p.setAttribute('data-fm-native-title', 'Hi'); p.removeAttribute('title');
      const added = [];
      window.PlatformUI.patchChildren(root, '<button data-list="2">One</button><p title="Hi">x</p>', { added: (node) => added.push(node.outerHTML) });
      return { swapped: button !== root.querySelector('button'), added, sameP: p === root.querySelector('p'), tooltip: p.getAttribute('data-fm-tooltip'), title: p.getAttribute('title') };
    });
    assert.ok(result.swapped);
    assert.deepEqual(result.added, ['<button data-list="2">One</button>']);
    assert.ok(result.sameP);
    assert.equal(result.tooltip, 'Hi');
    assert.equal(result.title, null);
  } finally {
    await browser.close();
  }
});

test('a form Google Tag Manager has marked while it is typed in stays the same form', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage();
    const form = (note) => `<form data-when><span data-patch-opaque><input type="date" value="2026-12-28"></span>${note}</form>`;
    await page.setContent(`<!doctype html><body><div id="root">${form('')}</div></body>`);
    await page.addScriptTag({ content: source });
    const result = await page.evaluate((html) => {
      const root = document.getElementById('root'), form = root.firstElementChild, input = form.querySelector('input');
      input.value = '2027-03-01';
      form.setAttribute('data-gtm-form-interact-id', '0');
      input.setAttribute('data-gtm-form-interact-field-id', '0');
      window.PlatformUI.patchChildren(root, html);
      return { same: form === root.firstElementChild, value: root.querySelector('input').value, note: root.querySelector('b').textContent };
    }, form('<b>Backdated</b>'));
    assert.deepEqual(result, { same: true, value: '2027-03-01', note: 'Backdated' });
  } finally {
    await browser.close();
  }
});

test('attributes the app sets itself after drawing (options.preserve) are neither identity nor reset', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body><div id="root"><article data-pane="a"><p>x</p></article></div></body>');
    await page.addScriptTag({ content: source });
    const result = await page.evaluate(() => {
      const root = document.getElementById('root'), pane = root.querySelector('article');
      pane.dataset.carouselItem = 'a'; pane.inert = true;
      const added = [];
      window.PlatformUI.patchChildren(root, '<article data-pane="a"><p>y</p></article>', { preserve: ['data-carousel-item', 'inert'], added: (node) => added.push(node) });
      return { same: pane === root.querySelector('article'), text: pane.textContent, mark: pane.dataset.carouselItem, inert: pane.inert, added: added.length };
    });
    assert.deepEqual(result, { same: true, text: 'y', mark: 'a', inert: true, added: 0 });
  } finally {
    await browser.close();
  }
});

test('a script-owned node keeps its content when only preserved attributes differ', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body><div id="root"><div data-patch-opaque data-player="1"></div></div></body>');
    await page.addScriptTag({ content: source });
    const result = await page.evaluate(() => {
      const root = document.getElementById('root'), player = root.firstElementChild;
      player.setAttribute('data-hydrated', '1'); player.textContent = 'playing';
      window.PlatformUI.patchChildren(root, '<div data-patch-opaque data-player="1"></div>', { preserve: ['data-hydrated'] });
      return { same: player === root.firstElementChild, text: player.textContent };
    });
    assert.deepEqual(result, { same: true, text: 'playing' });
  } finally {
    await browser.close();
  }
});
