// GP-306: when the agent changes a line of the Ops configuration editor, the line is scrolled into view first, then
// marked, then what it said is erased and the new text typed, and the assistant's reply waits for all of that
// (mountSurface holdReply). Before, a redraw showed the new text before the scroll and the reply came at once.
// GP-374: the editor is the agentic flow `ops_configuration`, played by the agentic flow player (flows/agentic.js): the
// lists are its host widget; on a phone a step's group is drawn in the chat with just its lines, and the change is typed
// out there. GP-379: a desktop does the same (the player's `inChat`): nothing beside the conversation until the person
// asks for the whole lists, the groups drawn in the chat a piece at a time (two categories side by side), a reply that
// shows a group folds the earlier one away, and "Back to my lists" closes the editor. Runs the real editor and the real
// player in Chromium with a stub API, a stub flow conversation and a stub assistant workspace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const EDITOR = readFileSync(new URL('../public/libraries/apps/materials/calculations-editor.js', import.meta.url), 'utf8');
const PLAYER = readFileSync(new URL('../public/libraries/flows/agentic.js', import.meta.url), 'utf8');
const ORIGIN = 'http://fm.test';
// The flow's data, as flow_template/ops_configuration has it (trimmed): nothing opens first, the groups are steps' widgets.
const FLOW = { id:'ops_configuration', version:1, name:'Ops configuration', steps:[], agent:{ title:'Ops configuration', opening:[{ content:'Hi' }], subject:'none', ensure:[], widgets:[
  { id:'lists', label:'Lists', source:'host', phone:'pane' },
  { id:'workflow', label:'Workflow', source:'host', phone:'pane' },
  { id:'shingles', label:'Shingles, starter and ridge cap', source:'host', widget:'ops_group', config:{ list:'materials', groups:['Shingles'] } },
  { id:'sloped_shingles', label:'Shingles and dry-in', source:'host', widget:'ops_group', config:{ list:'materials', groups:['Shingles', 'Dry-in'], exclude:['Dry-in-0'] } },
  { id:'flashing', label:'Flashing and metal', source:'host', widget:'ops_group', config:{ list:'materials', groups:['Flashing'], keys:['Dry-in-0'] } }
] } };
const PAGE = `<!doctype html><html><head><script>
  const groups = ['Shingles', 'Dry-in', 'Ventilation', 'Flashing', 'Fasteners', 'Accessories'], rules = [], described = [];
  groups.forEach((group, g) => { for (let i = 0; i < 6; i++) { const key = group + '-' + i; rules.push({ key, label: group + ' item ' + i, group, enabled: true });
    described.push({ key, product: g === 0 && i === 0 ? 'Owens Corning Duration' : 'Product ' + i, summary: 'Roof squares plus waste.', formula: [] }); } });
  window.__data = { revision: 1, settings: { materials: { enabled: true, rules }, labor: { enabled: true, items: [] }, equipment: { enabled: true } }, described, described_work: { labor: { enabled: true, items: [] }, equipment: null } };
  window.Portal = { appFlags: { current: () => ({}), has: () => true } };
  window.MaterialsAPI = { request: async () => JSON.parse(JSON.stringify(window.__data)) };
  // The assistant's workspace (GP-311) as the player uses it: the conversation (its messages) and the content side.
  window.PlatformAssistant = { mountSurface() {}, workspace: (container, layout) => {
    const element = document.createElement('div'), agent = document.createElement('div'), chat = document.createElement('div'), compose = document.createElement('div');
    element.className = 'fma-ws ' + layout.className; element.style.cssText = 'display:flex;flex:1;height:100%'; agent.style.cssText = 'width:32%;display:flex;flex-direction:column'; layout.content.style.flex = '1';
    agent.append(chat, compose); element.append(agent, layout.content); container.append(element);
    return { element, chat, compose, content: layout.content, showChat() {}, isChatShown: () => true, setSide() {},
      // Nothing beside it: the conversation alone, 760px wide, as the workspace centres it (GP-349).
      setContentEmpty(empty) { agent.style.width = empty ? '760px' : '32%'; },
      mount: (options) => { window.__assistant = options; chat.innerHTML = '<div data-fma="msgs" style="height:500px;overflow:auto"><div class="fma-msg assistant">Hi</div></div>'; void options.loadContext(); setTimeout(() => options.onRender?.(chat.firstChild)); return { ready: Promise.resolve(), setDraft: (value) => { window.__draft = value; } }; } };
  } };
</script><script src="/apps/materials/calculations-editor.js"></script></head><body></body></html>`;

async function start(viewport){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport, reducedMotion: viewport.reducedMotion });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (path.endsWith('/conversation')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, thread: { id: 't1' }, flow: FLOW, run: null, setup_steps: [] }) });
    if (path.endsWith('/agentic.js')) return route.fulfill({ contentType: 'text/javascript', body: PLAYER });
    if (path.endsWith('/calculations-editor.js')) return route.fulfill({ contentType: 'text/javascript', body: EDITOR });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  return { browser, page, errors };
}
// Saves the shingles line during a turn, the turn ending a moment later; samples the line where `where` finds it.
const changeDuringTurn = (page, where, to = 'GAF Timberline HDZ') => page.evaluate(({ where, to }) => new Promise((resolve) => {
  const log = [];
  window.__done = false;
  const sample = () => {
    const line = document.querySelector(`${where} [data-mce-line="m:Shingles-0"]`), scroller = document.querySelector('[data-mce-artifact]');
    log.push({ t: performance.now(), top: scroller?.scrollTop ?? -1, product: line?.querySelector('[data-mce-part="product"]').textContent, changing: !!line?.classList.contains('is-changing') });
    if (!window.__done) requestAnimationFrame(sample);
  };
  sample();
  window.__assistant.onTurn('sent');
  setTimeout(() => { window.__data.revision += 1; window.__data.described[0].product = to; }, 200);
  setTimeout(async () => { await window.__assistant.holdReply({}); const reply = performance.now(); window.__done = true; window.__assistant.onTurn('done'); resolve({ log, reply }); }, 1200);
}), { where, to });
const typedOut = (log, reply, from = 'Owens Corning Duration', to = 'GAF Timberline HDZ') => {
  assert.ok(log.some((row) => row.changing && row.product === from), 'the line is marked before its text changes');
  const typed = new Set(log.map((row) => row.product));
  assert.ok([...typed].some((value) => value && from.startsWith(value) && value.length < from.length), 'the old text is erased');
  assert.ok([...typed].some((value) => value && to.startsWith(value) && value.length < to.length), 'the new text is typed');
  const done = log.findLast((row) => row.changing);
  assert.equal(done.product, to);
  assert.ok(reply >= done.t, 'the reply waits until the change has played');
};

test('a desktop walks the groups in the chat: nothing beside it until asked, side by side, folding away (GP-379)', async () => {
  const { browser, page, errors } = await start({ width: 1500, height: 800 });
  try {
    await page.evaluate(() => window.FirstMateCalculationsEditor.open({ orgId: 'org_1', lists: ['materials'] }));
    await page.waitForFunction(() => window.__assistant && document.querySelector('.fmaf.is-inchat'));
    assert.equal(await page.evaluate(() => typeof window.__assistant.holdReply), 'function');
    assert.equal(await page.textContent('[data-fmaf-title]'), 'Ops configuration');
    // No lists and no tabs from the start: the conversation leads.
    await page.waitForTimeout(300);
    assert.equal(await page.$('[data-mce-artifact]'), null);
    assert.equal(await page.$$eval('[data-fmaf-widget]', (chips) => chips.length), 0);
    // The shingles and dry-in, side by side in the chat, and a change typed out there.
    await page.evaluate(() => window.__assistant.onReply({ role: 'assistant', data: { renders: [{ type: 'agentic_widget', widget: 'sloped_shingles', open: true }] } }));
    await page.waitForSelector('[data-fma="msgs"] .mce-group[data-mce-group="sloped_shingles"] [data-mce-line="m:Shingles-0"]');
    assert.deepEqual(await page.$$eval('[data-fma="msgs"] .mce-group-col h4', (heads) => heads.map((head) => head.textContent)), ['Shingles', 'Dry-in']);
    const columns = await page.$$eval('[data-fma="msgs"] .mce-group-col', (cols) => cols.map((col) => col.getBoundingClientRect().top));
    assert.equal(columns[0], columns[1], 'side by side');
    assert.equal(await page.$('[data-fma="msgs"] [data-mce-line="m:Dry-in-0"]'), null, 'its exclude leaves a line out');
    assert.equal(await page.$$eval('[data-fmaf-widget]', (chips) => chips.length), 0, 'a group in the chat is no tab');
    const { log, reply } = await changeDuringTurn(page, '[data-fma="msgs"] .mce-group');
    typedOut(log, reply);
    // The walk moves on: the flashing shows and the shingles and dry-in fold away.
    await page.evaluate(() => window.__assistant.onReply({ role: 'assistant', data: { renders: [{ type: 'agentic_widget', widget: 'flashing', open: true }] } }));
    await page.waitForSelector('[data-fma="msgs"] .mce-group[data-mce-group="flashing"]');
    await page.waitForFunction(() => !document.querySelector('.mce-group[data-mce-group="sloped_shingles"]'));
    // Asked for everything: the lists beside the conversation, with the Workflow tab; a change there scrolls, then types.
    await page.evaluate(() => window.__assistant.onReply({ role: 'assistant', data: { renders: [{ type: 'agentic_widget', widget: 'lists', open: true }] } }));
    await page.waitForSelector('.fmaf [data-mce-artifact] [data-mce-line="m:Shingles-0"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-fmaf-widget]').length === 2);
    assert.deepEqual(await page.$$eval('[data-fmaf-widget]', (chips) => chips.map((chip) => [chip.dataset.fmafWidget, chip.getAttribute('aria-selected')])), [['lists', 'true'], ['workflow', 'false']]);
    await page.evaluate(() => { const artifact = document.querySelector('[data-mce-artifact]'); artifact.scrollTop = artifact.scrollHeight; });
    const again = await changeDuringTurn(page, '[data-mce-artifact]', 'CertainTeed Landmark');
    const firstNew = again.log.find((row) => row.product !== 'GAF Timberline HDZ');
    const settled = again.log.find((row) => row.top === 0);
    assert.ok(firstNew && settled, 'the line was scrolled to and changed');
    assert.ok(firstNew.t >= settled.t, 'the text changes only once the scroll has come to rest');
    typedOut(again.log, again.reply, 'GAF Timberline HDZ', 'CertainTeed Landmark');
    // "Back to my lists": the editor closes once the reply has been read.
    await page.evaluate(() => window.__assistant.onReply({ role: 'assistant', content: 'Okay, here are your lists.', data: { renders: [{ type: 'ops_configuration_close' }] } }));
    await page.waitForFunction(() => !document.querySelector('.fmaf') && !window.FirstMateCalculationsEditor.isOpen(), null, { timeout: 5000 });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('on a phone a step\'s group is drawn in the chat with just its lines, and the change is typed out there (GP-374)', async () => {
  const { browser, page, errors } = await start({ width: 412, height: 915 });
  try {
    await page.evaluate(() => window.FirstMateCalculationsEditor.open({ orgId: 'org_1', lists: ['materials'] }));
    await page.waitForFunction(() => window.__assistant && document.querySelector('.fmaf.is-phone'));
    await page.evaluate(() => window.__assistant.onReply({ role: 'assistant', data: { renders: [{ type: 'agentic_widget', widget: 'shingles', open: true }] } }));
    await page.waitForSelector('[data-fma="msgs"] .mce-group [data-mce-line="m:Shingles-0"]');
    // Just the group's lines, in the chat; the whole lists are not there until asked for (GP-379).
    assert.deepEqual(await page.$$eval('[data-fma="msgs"] .mce-group [data-mce-line]', (lines) => lines.map((line) => line.dataset.mceLine)), ['m:Shingles-0', 'm:Shingles-1', 'm:Shingles-2', 'm:Shingles-3', 'm:Shingles-4', 'm:Shingles-5']);
    assert.equal(await page.$('[data-mce-artifact]'), null);
    assert.equal(await page.getAttribute('.fmaf', 'data-view'), 'chat');
    const { log, reply } = await changeDuringTurn(page, '[data-fma="msgs"] .mce-group');
    typedOut(log, reply);
    // "Change this with the agent" puts the line's name in the message box.
    await page.click('[data-fma="msgs"] [data-mce-line="m:Shingles-1"] .mce-plain');
    await page.click('[data-fma="msgs"] [data-mce-ask]');
    assert.equal(await page.evaluate(() => window.__draft), 'Shingles item 1: ');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
