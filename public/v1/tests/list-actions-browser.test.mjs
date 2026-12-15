import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The list actions library in a real browser (docs/architecture/list-actions.md): the button and its dropdown, menus
// resolved stage -> pipeline -> surface -> platform default, the bulk bar, running an action, every core handler
// (to-do, tag, assign, move stage, start a scope, follow up, mark lost, merge) against a recording PlatformAPI, and
// the menu editor. The platform's own default entries (tools/list-actions/defaults) are the catalog.
// node --test tests/list-actions-browser.test.mjs

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULTS = path.resolve(PUBLIC, '../tools/list-actions/defaults');
const ORIGIN = 'http://actions.test';
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

const HARNESS = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%;font-family:Arial,sans-serif}</style>
<script>
window.__APP = { orgId: 'org_1', userId: 'user_me' };
window.__calls = [];
const call = (name, result) => (...args) => { window.__calls.push({ name, args: JSON.parse(JSON.stringify(args)) }); return Promise.resolve(typeof result === 'function' ? result(...args) : result); };
window.__saved = { menus: {}, actions: [] };
window.PlatformAPI = {
  listActions: {
    get: () => Promise.resolve(JSON.parse(JSON.stringify(window.__catalog))),
    saveMenu: call('listActions.saveMenu', (orgId, body) => { const key = [body.surface, ...(body.template_id ? ['p', body.template_id, ...(body.stage_id ? ['s', body.stage_id] : [])] : [])].join('|'); if (body.menu) window.__catalog.menus[key] = { ...body.menu, revision: (body.expected_revision || 0) + 1 }; else delete window.__catalog.menus[key]; return { ok: true, key }; }),
    saveAction: call('listActions.saveAction', (orgId, action) => { const saved = { ...action, id: 'flow:' + action.run.flow_id, origin: 'organization' }; window.__catalog.actions.push(saved); window.__catalog.actions_revision = 1; return { ok: true, action: saved, actions_revision: 1 }; })
  },
  work: { createTodo: call('work.createTodo', { ok: true }), setManualStage: call('work.setManualStage', { ok: true }), markProjectLost: call('work.markProjectLost', { ok: true }) },
  workforce: { users: () => Promise.resolve({ users: [{ id: 'user_me', name: 'Dana Owner' }, { id: 'user_sam', name: 'Sam Rep' }] }), accessRoles: () => Promise.resolve({ roles: [{ id: 'role_sales', name: 'Sales' }] }) },
  contacts: {
    get: (orgId, id) => Promise.resolve({ contact: { id, tags: id === 'c2' ? ['vip'] : ['old'], revision: 4 } }),
    update: call('contacts.update', { ok: true }), merge: call('contacts.merge', { ok: true }), mergeProjects: call('contacts.mergeProjects', { ok: true })
  },
  scopes: { list: () => Promise.resolve({ templates: [{ id: 'production', name: 'Production', definition: { category_ids: ['production'] } }, { id: 'sales_pipeline', name: 'Sales', definition: { category_ids: ['sales'] } }] }), startOnProject: call('scopes.startOnProject', { plan: { id: 'plan_new' } }) },
  crm: { recordResult: call('crm.recordResult', { ok: true }), meta: () => Promise.resolve({ outcomes: [{ id: 'out_again', action: 'reschedule', label: 'Call back' }] }), query: () => Promise.resolve({ fields: window.__fields }) },
  publication: {
    read: (orgId, request) => Promise.resolve({ result: { status: 'ready', value: { recordRevision: 7, fields: [{ path: 'sales.rep', writable: request.target.projectId !== 'p_locked' }] } } }),
    invoke: call('publication.invoke', { result: { status: 'succeeded' } })
  }
};
window.PlatformUI = { prompt: (message, value) => Promise.resolve(window.__prompt), confirm: () => Promise.resolve(window.__confirm !== false), showToast: (title, message, ok) => { (window.__toasts ||= []).push({ message, ok }); } };
window.FirstMateFlows = { api: () => Promise.resolve({ flows: [{ id: 'welcome_call', name: 'Welcome call' }, { id: 'old', name: 'Old', archived: true }] }) };
window.__fields = [
  { key: 'stage_id', type: 'select', options: [{ value: 'sales_pipeline:new', label: 'New' }, { value: 'sales_pipeline:quoted', label: 'Quoted' }, { value: 'roof:inspect', label: 'Inspect' }] },
  { key: 'cf.sales.rep', label: 'Sales rep', type: 'user', options: [{ value: 'user_me', label: 'Dana Owner' }, { value: 'user_sam', label: 'Sam Rep' }] }
];
</script>
<script src="/libraries/conditions/conditions.js"></script>
<script src="/libraries/app-runtime/slot-resolve.js"></script>
<script src="/libraries/list-actions/list-actions.js?v=test"></script>
<script src="/libraries/list-actions/handlers-core.js?v=test"></script>
<script src="/libraries/list-actions/list-actions-editor.js?v=test"></script>
<script src="/libraries/stage-board/stage-board.js?v=test"></script>
</head><body><div id="button"></div><div id="bar"></div></body></html>`;

async function defaults() {
  const actions = [];
  for (const file of (await readdir(DEFAULTS)).filter((name) => name.endsWith('.json')).sort()) actions.push({ ...JSON.parse(await readFile(path.join(DEFAULTS, file), 'utf8')), origin: 'platform' });
  // The server leaves out an action whose feature is off: this organization has no Canvassing (the door-knocking list).
  return actions.filter((action) => action.requires?.capability !== 'canvassing.app');
}
async function openPage(browser, catalog) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/harness.html') return route.fulfill({ status: 200, contentType: 'text/html', body: HARNESS });
    try { return route.fulfill({ status: 200, contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((value) => { window.__catalog = value; }, catalog);
  await page.goto(`${ORIGIN}/harness.html`);
  await page.waitForFunction(() => window.FirstMateListActions && window.FirstMateListActionsEditor);
  return { page, errors };
}
const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const calls = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);
const menuIds = (page) => page.locator('.fla-pop [data-fla-run]').evaluateAll((els) => els.filter((el) => !el.closest('[hidden]')).map((el) => el.dataset.flaRun));

test('the button, its dropdown and menus resolved stage, pipeline, surface, platform default', async () => {
  const browser = await launch();
  try {
    const catalog = { actions: await defaults(), can_edit: false, actions_revision: 0, menus: {
      'crm.stage': { added: [], changes: { email: { hidden: true } }, revision: 1 },
      'crm.stage|p|sales_pipeline': { added: [], changes: { email: { hidden: false }, call_list: { group: 'more' } }, revision: 1 },
      'crm.stage|p|sales_pipeline|s|new': { added: [], changes: { text: { hidden: true }, move_stage: { group: 'menu', priority: 1 } }, revision: 1 }
    } };
    const { page, errors } = await openPage(browser, catalog);
    // The same layers the server resolves (tests/list-actions.test.ts), in the browser.
    const resolved = await page.evaluate(async () => {
      const lib = window.FirstMateListActions, ids = (list) => list.map((a) => a.id);
      const at = async (surface, scope, options) => { const m = await lib.menu(surface, scope, options); return { main: ids(m.main), more: ids(m.more) }; };
      return { surface: await at('crm.stage', {}), pipeline: await at('crm.stage', { template_id: 'sales_pipeline' }), stage: await at('crm.stage', { template_id: 'sales_pipeline', stage_id: 'new' }),
        other: await at('crm.stage', { template_id: 'roof', stage_id: 'inspect' }), view: await at('crm.view', {}), contacts: await at('crm.selection', {}, { subjectTypes: ['contact'] }) };
    });
    assert.deepEqual(resolved.surface.main, ['text', 'todo', 'call_list', 'worklist']);
    assert.deepEqual(resolved.pipeline.main, ['text', 'email', 'todo', 'worklist']);
    assert.ok(resolved.pipeline.more.includes('call_list'));
    assert.deepEqual(resolved.stage.main, ['move_stage', 'email', 'todo', 'worklist']);
    assert.deepEqual(resolved.other.main, resolved.surface.main, 'another pipeline keeps the surface menu');
    assert.deepEqual(resolved.view.main, ['worklist', 'text', 'email', 'todo', 'call_list'], 'another surface is untouched');
    assert.deepEqual(resolved.contacts.main, ['worklist', 'tag', 'merge', 'text', 'email', 'todo', 'call_list'], 'contacts get no project-only action');

    // The button: subjects are not read until an action runs.
    await page.evaluate(() => {
      window.__reads = 0; window.__done = [];
      document.addEventListener('fm:list-actions:done', (e) => window.__done.push(e.detail));
      window.__button = window.FirstMateListActions.button(document.getElementById('button'), { surface: 'crm.stage', scope: { kind: 'stage', template_id: 'roof', stage_id: 'inspect' }, count: 3,
        subjects: async () => { window.__reads++; return [{ type: 'project', project_id: 'p1', contact_id: 'c1', name: 'Maria' }, { type: 'project', project_id: 'p2', contact_id: 'c1' }, { type: 'project', project_id: 'p3' }]; } });
    });
    const button = page.locator('#button [data-fla-button]');
    assert.equal(await button.getAttribute('aria-haspopup'), 'menu');
    await button.click();
    await page.waitForSelector('.fla-pop');
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await page.locator('.fla-pop h5').evaluateAll((els) => els.filter((el) => !el.closest('[hidden]')).map((el) => el.textContent.trim().toLowerCase())), ['bulk actions', 'lists'], 'two groups: bulk actions and lists');
    assert.deepEqual(await menuIds(page), ['text', 'todo', 'call_list', 'worklist']);
    // An action whose handler no library registered is unavailable, not an error.
    assert.equal(await page.locator('.fla-pop [data-fla-run="text"]').isDisabled(), true);
    assert.match(await page.locator('.fla-pop [data-fla-run="text"]').innerText(), /Not available yet/);
    assert.equal(await page.locator('.fla-pop [data-fla-run="todo"]').isDisabled(), false);
    // More is quiet and closed; it lists the rest. No Edit for someone who cannot change company settings.
    assert.equal(await page.locator('.fla-pop .fla-more-body').isHidden(), true);
    await page.locator('.fla-pop [data-fla-more]').click();
    assert.deepEqual((await menuIds(page)).slice(4), ['tag', 'assign', 'move_stage', 'follow_up', 'mark_lost', 'direct_mail']);
    assert.equal(await page.locator('.fla-pop .fla-more-body h5').count(), 0, 'More does not repeat a heading the menu already shows');
    assert.equal(await page.locator('.fla-pop [data-fla-edit]').count(), 0);
    assert.equal(await page.evaluate(() => window.__reads), 0, 'opening the menu reads no subjects');
    // Arrow keys move through the items; Escape closes and returns to the button.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.fla-pop').count(), 0);
    assert.ok(await page.evaluate(() => document.activeElement?.matches('[data-fla-button]')));

    // A handler registered later makes the action available; a contact-only action gets each project's contact once.
    const ran = await page.evaluate(async () => {
      const lib = window.FirstMateListActions;
      let seen = null;
      lib.registerHandler('text', async (args) => { seen = { ids: args.subjects.map((s) => s.project_id || s.contact_id), scope: args.scope, org: args.orgId, ui: Object.keys(args.ui).sort() }; return { done: 3 }; });
      const subjects = [{ type: 'project', project_id: 'p1', contact_id: 'c1' }, { type: 'project', project_id: 'p2', contact_id: 'c1' }, { type: 'project', project_id: 'p3' }];
      const text = await lib.run('text', { subjects, scope: { kind: 'selection' } });
      let tagged = null;
      const unregister = lib.registerHandler('tag', async (args) => { tagged = args.subjects; return false; });
      const tag = await lib.run('tag', { subjects });
      unregister();
      lib.registerHandler('flow', async (args) => ({ flow: args.action.run.flow_id }));
      const flow = await lib.run({ id: 'flow:welcome_call', label: 'Welcome calls', group: 'list', subjects: ['project'], run: { kind: 'flow', flow_id: 'welcome_call', per: 'subject' } }, { subjects });
      const merge = await lib.run('merge', { subjects });
      const published = await lib.run({ id: 'org:x', label: 'Set', group: 'bulk', subjects: ['project'], run: { kind: 'published_action', action: 'custom-fields.project.write', input: { values: { a: 1 } } } }, { subjects: subjects.slice(0, 2) });
      const soon = await lib.run('direct_mail', { subjects });
      const before = window.__toasts.length;
      const soonEmpty = await lib.run('direct_mail', { subjects: [] });
      const soonEmptyToast = window.__toasts.slice(before).map((t) => t.message).join('|');
      const todoEmpty = await lib.run('todo', { subjects: [] });
      const todoEmptyToast = window.__toasts.slice(before).map((t) => t.message).join('|');
      return { text, seen, tag, tagged, flow, merge, published, soon, soonEmpty, soonEmptyToast, todoEmpty, todoEmptyToast, done: window.__done.map((d) => d.action), toasts: window.__toasts };
    });
    assert.deepEqual(ran.seen.ids, ['p1', 'p2', 'p3']);
    assert.deepEqual(ran.seen.scope, { kind: 'selection' });
    assert.equal(ran.seen.org, 'org_1');
    assert.ok(['close', 'confirm', 'each', 'popover', 'prompt', 'toast'].every((key) => ran.seen.ui.includes(key)));
    assert.deepEqual(ran.text, { done: 3 });
    assert.deepEqual(ran.tagged.map((t) => ({ type: t.type, contact_id: t.contact_id })), [{ type: 'contact', contact_id: 'c1' }], 'two projects of one contact are one contact; a project with none is left out');
    assert.equal(ran.tag, false, 'a handler that returns false did nothing');
    assert.deepEqual(ran.flow, { flow: 'welcome_call' }, 'every flow action is played by the handler registered as "flow"');
    assert.equal(ran.merge, false, 'merge takes exactly two');
    assert.ok(ran.toasts.some((t) => /exactly 2/.test(t.message) && t.ok === false));
    assert.deepEqual(ran.published, { done: 2, failed: 0, errors: [] });
    assert.equal(ran.soon, false);
    assert.match(ran.soonEmptyToast, /coming soon/i, 'a coming-soon action gives its notice on an empty set too');
    assert.doesNotMatch(ran.soonEmptyToast, /nothing here/i);
    assert.equal(ran.todoEmpty, false);
    assert.match(ran.todoEmptyToast, /nothing here/i, 'any other action has nothing to do on an empty set');
    assert.ok(ran.toasts.some((t) => /coming soon/i.test(t.message)));
    assert.deepEqual(ran.done, ['text', 'flow:welcome_call', 'org:x'], 'done is announced only when something ran');
    const invoked = await calls(page, 'publication.invoke');
    assert.equal(invoked.length, 2);
    assert.deepEqual(invoked[0].slice(1, 4), ['custom-fields.project.write', { scope: 'project', organizationId: 'org_1', projectId: 'p1' }, { values: { a: 1 } }]);
    assert.deepEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
});

test('the bulk bar: checked rows, the first actions as buttons, the rest behind More', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await openPage(browser, { actions: await defaults(), menus: {}, can_edit: false });
    await page.evaluate(() => {
      window.__selected = [];
      window.__bar = window.FirstMateListActions.bar(document.getElementById('bar'), { surface: 'crm.selection', subjectTypes: ['project'],
        selection: { count: () => window.__selected.length, subjects: () => window.__selected.map((id) => ({ type: 'project', project_id: id, name: id })), clear: () => { window.__selected = []; } } });
    });
    const bar = page.locator('#bar');
    await page.waitForFunction(() => document.getElementById('bar').hidden === true);
    await page.evaluate(() => { window.__selected = ['p1', 'p2', 'p3']; return window.__bar.update(); });
    assert.match(await bar.innerText(), /3 selected/);
    const inline = () => bar.locator('[data-fla-run]').evaluateAll((els) => els.map((el) => el.dataset.flaRun));
    assert.deepEqual(await inline(), ['worklist', 'assign', 'start_scope', 'follow_up', 'mark_lost'], 'today\'s bulk list, now from the menu (Tag is for contacts)');
    assert.equal(await bar.locator('[data-fla-run="worklist"]').isDisabled(), true, 'no worklist handler here');
    // Merge is in the bar only while exactly two are checked.
    await bar.locator('[data-fla-rest]').click();
    await page.waitForSelector('.fla-pop');
    assert.equal((await menuIds(page)).includes('merge'), false);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.__selected = ['p1', 'p2']; return window.__bar.update(); });
    await bar.locator('[data-fla-rest]').click();
    await page.waitForSelector('.fla-pop');
    assert.equal((await menuIds(page)).includes('merge'), true);
    await page.keyboard.press('Escape');
    // An unchanged redraw writes nothing (a background refresh never closes a menu or moves focus).
    const same = await page.evaluate(async () => { const first = document.querySelector('#bar button'); await window.__bar.update(); return first === document.querySelector('#bar button'); });
    assert.equal(same, true);
    await bar.locator('[data-fla-clear]').click();
    await page.waitForFunction(() => document.getElementById('bar').hidden === true);
    assert.deepEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
});

test('every popover but a menu has a close X in its top-right corner (GP-536)', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await openPage(browser, { actions: await defaults(), menus: {}, can_edit: true });
    await page.evaluate(() => { window.FirstMateListActions.button(document.getElementById('button'), { surface: 'crm.stage', scope: { kind: 'stage', template_id: 'sales_pipeline', stage_id: 'new' }, subjects: async () => [{ type: 'project', project_id: 'p1', name: 'One' }] }); });
    await page.locator('#button [data-fla-button]').click();
    await page.waitForSelector('.fla-pop [data-fla-run="todo"]');
    assert.equal(await page.locator('.fla-pop [data-fla-close]').count(), 0, 'a menu closes when an item is picked; it has no X');
    // An action's form: the X sits in the corner, clear of the title, and closing with it runs nothing.
    const result = page.evaluate(() => window.FirstMateListActions.run('todo', { subjects: [{ type: 'project', project_id: 'p1', name: 'One' }] }));
    await page.waitForSelector('.fla-pop [data-fla-todo-title]');
    const box = await page.evaluate(() => {
      const pop = document.querySelector('.fla-pop').getBoundingClientRect(), x = document.querySelector('.fla-pop [data-fla-close]').getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(document.querySelector('.fla-pop h5')); const title = range.getBoundingClientRect();
      return { right: pop.right - x.right, top: x.top - pop.top, clear: x.left - title.right, label: document.querySelector('.fla-pop [data-fla-close]').getAttribute('aria-label') };
    });
    assert.ok(box.right < 12 && box.top < 12, `the X is in the top-right corner (${JSON.stringify(box)})`);
    assert.ok(box.clear > 0, 'the title does not run under the X');
    assert.equal(box.label, 'Close');
    await page.locator('.fla-pop [data-fla-close]').click();
    assert.equal(await result, false, 'the form resolved with nothing');
    assert.equal(await page.locator('.fla-pop').count(), 0);
    assert.deepEqual(await calls(page, 'work.createTodo'), []);
    // The menu editor redraws itself on every change; the X stays.
    await page.locator('#button [data-fla-button]').click();
    await page.locator('.fla-pop [data-fla-more]').click();
    await page.locator('.fla-pop [data-fla-edit]').click();
    await page.waitForSelector('.fla-editor [data-fla-row="email"]');
    await page.locator('.fla-editor [data-fla-row="email"] [data-fla-hide]').click();
    assert.equal(await page.locator('.fla-editor [data-fla-close]').count(), 1);
    await page.locator('.fla-editor [data-fla-close]').click();
    assert.equal(await page.locator('.fla-pop').count(), 0);
    assert.deepEqual(await calls(page, 'listActions.saveMenu'), [], 'closing the editor saves nothing');
    assert.deepEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
});

test('the core handlers go through the existing writers', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await openPage(browser, { actions: await defaults(), menus: {}, can_edit: false });
    const leads = [{ type: 'project', project_id: 'p1', contact_id: 'c1', name: 'Maria', plan_id: 'plan_1', scope_template_id: 'sales_pipeline' }, { type: 'project', project_id: 'p2', contact_id: 'c2', name: 'James', plan_id: '', scope_template_id: '' }];
    const start = (action, options = {}) => page.evaluate(([id, subjects, extra]) => { window.__result = undefined; window.FirstMateListActions.run(id, { subjects, anchor: document.getElementById('button'), ...extra }).then((r) => { window.__result = r; }); }, [action, options.subjects || leads, { scope: options.scope, context: options.context }]);
    const result = async () => { await page.waitForFunction(() => window.__result !== undefined); return page.evaluate(() => window.__result); };

    // To-do: one about each subject, for a person or a role, through the to-do writer.
    await start('todo');
    await page.waitForSelector('.fla-pop [data-fla-todo-title]');
    assert.match(await page.locator('.fla-pop [data-fla-go]').innerText(), /Add 2 to-dos/);
    await page.locator('.fla-pop [data-fla-go]').click();
    assert.equal((await calls(page, 'work.createTodo')).length, 0, 'a to-do needs a title');
    await page.locator('.fla-pop [data-fla-todo-title]').fill('Call about the estimate');
    assert.deepEqual(await page.locator('.fla-pop [data-fla-todo-who] option').evaluateAll((els) => els.map((el) => el.value)), ['', 'user:user_me', 'user:user_sam', 'role:role_sales']);
    await page.locator('.fla-pop [data-fla-todo-who]').selectOption('role:role_sales');
    await page.locator('.fla-pop [data-fla-todo-due]').fill('2027-01-15');
    await page.locator('.fla-pop [data-fla-go]').click();
    assert.deepEqual(await result(), { done: 2, failed: 0, errors: [] });
    const todos = (await calls(page, 'work.createTodo')).map((args) => args[1]);
    assert.equal(todos.length, 2);
    assert.deepEqual(todos.map((t) => [t.title, t.project_id, t.contact_id, t.assigned_user_ids, t.assigned_role_ids]), [['Call about the estimate', 'p1', 'c1', [], ['role_sales']], ['Call about the estimate', 'p2', 'c2', [], ['role_sales']]]);
    assert.ok(todos.every((t) => /^list_todo_/.test(t.id) && t.due_at.startsWith('2027-01-1')) && todos[0].id !== todos[1].id);
    // Closing the form does nothing.
    await start('todo');
    await page.waitForSelector('.fla-pop [data-fla-todo-title]');
    await page.keyboard.press('Escape');
    assert.equal(await result(), false);
    assert.equal((await calls(page, 'work.createTodo')).length, 2);

    // Tag: each lead's contact, through the contact writer, keeping its tags; one that has the tag already is left.
    await page.evaluate(() => { window.__prompt = 'vip'; });
    await start('tag');
    assert.deepEqual(await result(), { done: 2, failed: 0, errors: [] });
    assert.deepEqual(await calls(page, 'contacts.update'), [['org_1', 'c1', { tags: ['old', 'vip'] }, 4]]);
    await page.evaluate(() => { window.__prompt = ''; });
    await start('tag');
    assert.equal(await result(), false, 'no tag, nothing done');

    // Assign: a person field of the project, through the published custom field action; a field the person cannot write fails that one.
    await start('assign', { subjects: [...leads, { type: 'project', project_id: 'p_locked' }], context: { fields: await page.evaluate(() => window.__fields) } });
    await page.waitForSelector('.fla-pop [data-fla-user]');
    await page.locator('.fla-pop [data-fla-user]').selectOption('user_sam');
    await page.locator('.fla-pop [data-fla-go]').click();
    const assigned = await result();
    assert.equal(assigned.done, 2);
    assert.equal(assigned.failed, 1);
    const writes = (await calls(page, 'publication.invoke'));
    assert.deepEqual(writes.map((args) => [args[1], args[2].projectId, args[3]]), [
      ['custom-fields.project.write', 'p1', { values: { 'sales.rep': { subject_type: 'organization_user', subject_id: 'user_sam' } }, expectedRevision: 7 }],
      ['custom-fields.project.write', 'p2', { values: { 'sales.rep': { subject_type: 'organization_user', subject_id: 'user_sam' } }, expectedRevision: 7 }]]);

    // Move to a stage: from a stage, only that pipeline's other stages; a lead not in the pipeline is started on it.
    await start('move_stage', { scope: { kind: 'stage', template_id: 'sales_pipeline', stage_id: 'new' } });
    await page.waitForSelector('.fla-pop [data-fla-stage]');
    assert.deepEqual(await page.locator('.fla-pop [data-fla-stage]').evaluateAll((els) => els.map((el) => el.dataset.flaStage)), ['sales_pipeline:quoted']);
    await page.locator('.fla-pop [data-fla-stage="sales_pipeline:quoted"]').click();
    assert.deepEqual(await result(), { done: 2, failed: 0, errors: [] });
    assert.deepEqual(await calls(page, 'work.setManualStage'), [['org_1', 'plan_1', 'quoted'], ['org_1', 'plan_new', 'quoted']]);
    assert.deepEqual(await calls(page, 'scopes.startOnProject'), [['org_1', 'p2', 'sales_pipeline']]);

    // Start a scope: sales pipelines first.
    await start('start_scope');
    await page.waitForSelector('.fla-pop [data-fla-template]');
    assert.deepEqual(await page.locator('.fla-pop [data-fla-template]').evaluateAll((els) => els.map((el) => el.dataset.flaTemplate)), ['sales_pipeline', 'production']);
    await page.locator('.fla-pop [data-fla-template="production"]').click();
    assert.equal((await result()).done, 2);
    assert.deepEqual((await calls(page, 'scopes.startOnProject')).slice(1), [['org_1', 'p1', 'production'], ['org_1', 'p2', 'production']]);

    // Follow up: the organization's follow-up result, through the CRM result writer.
    await start('follow_up');
    await page.waitForSelector('.fla-pop [data-fla-day]');
    await page.locator('.fla-pop [data-fla-day]').fill('2027-02-01');
    await page.locator('.fla-pop [data-fla-go]').click();
    assert.equal((await result()).done, 2);
    assert.deepEqual((await calls(page, 'crm.recordResult')).map((args) => args[1]), [
      { project_id: 'p1', contact_id: 'c1', disposition: 'other', outcome_id: 'out_again', follow_up_at: '2027-02-01', channel: 'other' },
      { project_id: 'p2', contact_id: 'c2', disposition: 'other', outcome_id: 'out_again', follow_up_at: '2027-02-01', channel: 'other' }]);

    // Mark lost, with the reason asked once.
    await page.evaluate(() => { window.__prompt = 'Price'; });
    await start('mark_lost');
    assert.equal((await result()).done, 2);
    assert.deepEqual(await calls(page, 'work.markProjectLost'), [['org_1', 'p1', { reason: 'Price' }], ['org_1', 'p2', { reason: 'Price' }]]);

    // Merge: two leads are merged as projects, two contacts as contacts, into the one kept.
    await start('merge');
    await page.waitForSelector('.fla-pop [data-fla-keep]');
    assert.deepEqual(await page.locator('.fla-pop [data-fla-keep]').allInnerTexts().then((t) => t.map((x) => x.trim())), ['Maria', 'James']);
    await page.locator('.fla-pop [data-fla-keep="1"]').click();
    assert.deepEqual(await result(), { done: 1, failed: 0 });
    assert.deepEqual(await calls(page, 'contacts.mergeProjects'), [['org_1', 'p2', 'p1']]);
    await start('merge', { subjects: [{ type: 'contact', contact_id: 'c1', name: 'Maria' }, { type: 'contact', contact_id: 'c2', name: 'James' }] });
    await page.waitForSelector('.fla-pop [data-fla-keep]');
    await page.locator('.fla-pop [data-fla-keep="0"]').click();
    await result();
    assert.deepEqual(await calls(page, 'contacts.merge'), [['org_1', 'c1', 'c2', {}]]);
    assert.deepEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
});

test('Edit these actions: add an existing action, create one from a flow, reorder, hide; one layer at a time', async () => {
  const browser = await launch();
  try {
    const { page, errors } = await openPage(browser, { actions: await defaults(), menus: {}, can_edit: true, actions_revision: 0 });
    // The patch that turns the menu below into the edited one: only what differs.
    const patches = await page.evaluate(() => {
      const { patchFor } = window.FirstMateListActionsEditor;
      const base = [{ id: 'text', group: 'menu', hidden: false }, { id: 'email', group: 'menu', hidden: false }, { id: 'tag', group: 'more', hidden: false }];
      return {
        same: patchFor(base, base.map((r) => ({ ...r }))),
        hide: patchFor(base, [{ id: 'text', group: 'menu', hidden: false }, { id: 'email', group: 'menu', hidden: true }, { id: 'tag', group: 'more', hidden: false }]),
        reorder: patchFor(base, [{ id: 'email', group: 'menu', hidden: false }, { id: 'text', group: 'menu', hidden: false }, { id: 'tag', group: 'menu', hidden: false }]),
        add: patchFor(base, [...base.map((r) => ({ ...r })), { id: 'flow:x', group: 'menu', hidden: false }])
      };
    });
    assert.deepEqual(patches.same, { added: [], changes: {} });
    assert.deepEqual(patches.hide, { added: [], changes: { email: { hidden: true } } });
    assert.deepEqual(patches.reorder, { added: [], changes: { email: { priority: 10 }, text: { priority: 20 }, tag: { group: 'menu', priority: 30 } } });
    assert.deepEqual(patches.add, { added: [{ id: 'flow:x', group: 'menu', priority: 40 }], changes: { text: { priority: 10 }, email: { priority: 20 }, tag: { priority: 30 } } });

    await page.evaluate(() => { window.FirstMateListActions.button(document.getElementById('button'), { surface: 'crm.stage', scope: { kind: 'stage', template_id: 'sales_pipeline', stage_id: 'new' }, subjects: async () => [] }); });
    const openEditor = async () => {
      await page.locator('#button [data-fla-button]').click();
      await page.waitForSelector('.fla-pop [data-fla-more]');
      await page.locator('.fla-pop [data-fla-more]').click();
      await page.locator('.fla-pop [data-fla-edit]').click();
      await page.waitForSelector('.fla-editor .fla-editor-row');
    };
    await openEditor();
    // Three layers; a stage button edits its pipeline's menu first.
    assert.deepEqual(await page.locator('.fla-editor [data-fla-layer]').evaluateAll((els) => els.map((el) => [el.dataset.flaLayer, el.getAttribute('aria-pressed')])), [['surface', 'false'], ['pipeline', 'true'], ['stage', 'false']]);
    const rowIds = () => page.locator('.fla-editor [data-fla-row]').evaluateAll((els) => els.map((el) => el.dataset.flaRow));
    assert.deepEqual((await rowIds()).slice(0, 5), ['text', 'email', 'todo', 'call_list', 'worklist']);
    // Hide Email, move To-do first, bring Tag out from behind More, add Start a scope.
    await page.locator('.fla-editor [data-fla-row="email"] [data-fla-hide]').click();
    await page.locator('.fla-editor [data-fla-row="todo"] [data-fla-up]').click();
    await page.locator('.fla-editor [data-fla-row="todo"] [data-fla-up]').click();
    await page.locator('.fla-editor [data-fla-row="tag"] [data-fla-behind]').click();
    await page.locator('.fla-editor [data-fla-add]').selectOption('start_scope');
    // A new action from a flow: named after the flow, then linked to this menu.
    await page.locator('.fla-editor [data-fla-new]').click();
    await page.waitForSelector('.fla-editor [data-fla-flow] option[value="welcome_call"]', { state: 'attached' });
    assert.equal(await page.locator('.fla-editor [data-fla-flow] option[value="old"]').count(), 0, 'archived flows are not offered');
    await page.locator('.fla-editor [data-fla-flow]').selectOption('welcome_call');
    assert.equal(await page.locator('.fla-editor [data-fla-name]').inputValue(), 'Welcome call');
    await page.locator('.fla-editor [data-fla-new-go]').click();
    await page.waitForSelector('.fla-editor [data-fla-row="flow:welcome_call"]');
    assert.deepEqual((await calls(page, 'listActions.saveAction'))[0].slice(1), [{ label: 'Welcome call', icon: 'fa-list-check', group: 'list', subjects: ['project', 'contact'], run: { kind: 'flow', flow_id: 'welcome_call', per: 'subject' } }, 0]);
    assert.equal(await page.locator('.fla-editor [data-fla-row="email"]').getAttribute('class'), 'fla-editor-row is-hidden', 'the edits so far are kept');
    await page.locator('.fla-editor [data-fla-save]').click();
    await page.waitForFunction(() => !document.querySelector('.fla-editor'));
    const saved = (await calls(page, 'listActions.saveMenu'))[0][1];
    assert.equal(saved.surface, 'crm.stage');
    assert.equal(saved.template_id, 'sales_pipeline');
    assert.equal(saved.stage_id, undefined, 'the pipeline layer');
    assert.equal(saved.expected_revision, 0);
    assert.deepEqual(saved.menu.added.map((a) => a.id), ['start_scope', 'flow:welcome_call']);
    assert.deepEqual(saved.menu.changes.email, { hidden: true });
    assert.equal(saved.menu.changes.tag.group, 'menu');
    assert.ok(saved.menu.changes.todo.priority < saved.menu.changes.text.priority, 'To-do leads');
    // The menu redraws from what was saved: for this pipeline's stages, and not for another pipeline.
    const after = await page.evaluate(async () => {
      const lib = window.FirstMateListActions, ids = (m) => m.main.map((a) => a.id);
      return { here: ids(await lib.menu('crm.stage', { template_id: 'sales_pipeline', stage_id: 'quoted' })), there: ids(await lib.menu('crm.stage', { template_id: 'roof', stage_id: 'inspect' })) };
    });
    assert.deepEqual(after.here, ['todo', 'text', 'call_list', 'worklist', 'tag', 'start_scope', 'flow:welcome_call']);
    assert.deepEqual(after.there, ['text', 'email', 'todo', 'call_list', 'worklist']);
    // Reset puts the layer back.
    await openEditor();
    await page.locator('.fla-editor [data-fla-reset]').click();
    await page.waitForFunction(() => !document.querySelector('.fla-editor'));
    assert.equal((await calls(page, 'listActions.saveMenu'))[1][1].menu, null);
    assert.deepEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
});

test('the stage board\'s stage menu: Set up pill, setup then the same run, and the host\'s Stage group only while editing', async () => {
  const browser = await launch();
  try {
    const actions = (await defaults()).map((a) => a.id === 'text' ? { ...a, unavailable: 'setup' } : a);
    const { page, errors } = await openPage(browser, { actions, menus: {}, can_edit: false });
    await page.evaluate(() => {
      window.__ran = []; window.__guides = []; window.__edits = []; window.__editing = true;
      window.FirstMateListActions.registerHandler('text', ({ subjects }) => { window.__ran.push(subjects.map((s) => s.project_id)); return { done: subjects.length }; });
      // The texting setup: once it finishes, the catalog no longer marks text.
      window.FirstMateGuides = { play: (id, options) => { window.__guides.push([id, options]); window.__catalog.actions = window.__catalog.actions.map((a) => a.id === 'text' ? { ...a, unavailable: undefined } : a); return Promise.resolve({ status: 'completed' }); } };
      document.getElementById('button').classList.add('fm-stage-menu');
      window.FirstMateStageBoard.menu(document.getElementById('button'), {
        orgId: 'org_1', name: 'New', scope: { kind: 'stage', template_id: 'sales_pipeline', stage_id: 'new' }, count: 2,
        subjects: async () => [{ type: 'project', project_id: 'p1', contact_id: 'c1' }, { type: 'project', project_id: 'p2', contact_id: 'c2' }],
        edit: { editable: () => true, editing: () => window.__editing, rename: ({ scope }) => window.__edits.push(['rename', scope.stage_id]), remove: ({ scope }) => window.__edits.push(['remove', scope.stage_id]) }
      });
    });
    const open = async () => { await page.locator('#button [data-fla-button]').click(); await page.waitForSelector('.fla-pop [data-fla-run]'); };
    await open();
    assert.equal(await page.locator('.fla-pop [data-fla-run="text"] .fla-pill').innerText(), 'Set up');
    assert.equal(await page.locator('.fla-pop [data-fla-run="text"]').isDisabled(), false, 'a Set up item stays enabled');
    assert.equal(await page.locator('.fla-pop [data-fla-run="email"] .fla-pill').count(), 0);
    assert.deepEqual(await page.locator('.fla-pop h5').allInnerTexts(), ['BULK ACTIONS', 'LISTS', 'STAGE'].map((h) => h), 'Bulk actions, Lists, then Stage');
    assert.deepEqual(await page.locator('.fla-pop [data-fla-section="stage"] .fla-item-label').allInnerTexts(), ['Rename stage', 'Remove stage']);
    await page.locator('.fla-pop [data-fla-section-item="stage|remove"]').click();
    assert.deepEqual(await page.evaluate(() => window.__edits), [['remove', 'new']], 'remove is the host\'s own flow');

    // Text: the setup plays fast, then the same run carries on with the same subjects.
    await open();
    await page.locator('.fla-pop [data-fla-run="text"]').click();
    await page.waitForFunction(() => window.__ran.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__guides), [['comms.setup', { replay: true, fast: true }]]);
    assert.deepEqual(await page.evaluate(() => window.__ran), [['p1', 'p2']]);

    // Out of edit mode there is no Stage group.
    await page.evaluate(() => { window.__editing = false; });
    await open();
    assert.equal(await page.locator('.fla-pop [data-fla-section="stage"]').count(), 0);
    assert.equal(await page.locator('.fla-pop [data-fla-run="text"] .fla-pill').count(), 0, 'set up now');
    assert.deepEqual(errors, [], 'no page errors');
  } finally { await browser.close(); }
});
