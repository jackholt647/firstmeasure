import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// GP-788: Settings › Project Scopes (public/libraries/apps/settings/scopes.js with scope-artifacts.js and
// scope-events.js, on settings-kit) against a small server that keeps what is saved: every control saves itself at the
// version it knows, what somebody else saved is kept, Back goes up one page, and a page fits a phone.
// CHROME_PATH=... node --test tests/scopes-settings-browser.test.mjs

const LIBRARIES = new URL('../../libraries/', import.meta.url);
const read = (file) => readFile(new URL(file, LIBRARIES), 'utf8');
const files = await Promise.all(['settings-kit/kit.js', 'apps/settings/scope-artifacts.js', 'apps/settings/scope-events.js', 'apps/settings/scopes.js'].map(read));
const css = await read('settings-kit/kit.css');
let browser;
before(async () => { browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined, headless:true }); });
after(async () => { await browser?.close(); });

/* Runs in the page: what the server keeps, answering the way PlatformAPI does (an error has a status and its data). */
function server({ many, departments }){
  const copy = (value) => JSON.parse(JSON.stringify(value)), calls = window.calls = [];
  const refuse = (error, message) => Object.assign(new Error(message), { status:409, data:{ ok:false, error, message } });
  const scope = (id, name, category, more = {}) => ({ id, name, description:`About ${name}`, details:'', color:'#dc2626', icon:'fa-house', status:'active', enabled:true, version:1, sort_order:0, ...more,
    definition:{ id, name, category_ids:[category], work_plan:{ title:name, metadata:{ board_color:'#dc2626' }, root_nodes:[{ id:'root', title:name, terminology_key:'work.phase', children:[{ id:'first', title:'First call', terminology_key:'work.stage', children:[{ id:'call', title:'Call them', actionable:true }] }, { id:'signed', title:'Signed', terminology_key:'work.stage', depends_on:['first'] }] }] }, metadata:{} } });
  const state = window.state = {
    templates:[scope('sales', 'Sales', 'sales'), scope('roofing', 'Roofing', 'production'), scope('siding.v2', 'Siding', 'production', { enabled:false }), ...Array.from({ length:many || 0 }, (_, index) => scope(`more_${index}`, `More ${index}`, 'production'))],
    flags:{ revision:3, flags:{ 'siding.v2':false } },
    routing:{ schema_version:3, revision:5, default_entry:'scope', default_template_id:'sales', manual_template_id:'sales', call_leads:{ unknown_numbers:'new_lead', known_contacts:'log' }, max_open_opportunities:0, routing_mode:'formula', default_title:'New leads', rules:[{ id:'free', title:'Free inspections', enabled:true, description:'Kept', conditions:{}, formula:{ match:'all', conditions:[{ id:'c1', field:'lead_source.source_id', operator:'equals', value:'free_form' }] }, entry:'scope', template_id:'sales', stage_id:'signed' }] },
    categories:[{ id:'sales', label:'Sales', enabled:true, builtin:true }, { id:'intake', label:'Intake', enabled:true, builtin:true }, { id:'production', label:'Production', enabled:true, builtin:false }, { id:'old', label:'Old', enabled:false, builtin:false }],
    items:[{ id:'todos:1', type:'todos', title:'Call them', description:'', config:{ title:'Call them', message:'Today', assigned_role_ids:[] }, editable_fields:['title', 'message', 'assigned_role_ids', 'priority'], timing:'When “First call” is started', enabled:true, node_id:'first', origin:'', notes:['A note'], related_ids:[], triggers:[{ event:'work.node.started', label:'First call starts', rule_id:'r1', when:'When “First call” is started', enabled:true, conditions:{} }] }]
  };
  const find = (id) => state.templates.find((one) => one.id === id), wait = () => new Promise((done) => setTimeout(done, window.slow || 0));
  const log = async (name, body) => { calls.push({ name, body:copy(body) }); await wait(); };
  const api = {
    list:async () => ({ templates:copy(state.templates) }), get:async (o, b, id) => ({ template:copy(find(id)) }),
    async save(o, b, id, { expected_version, ...definition }){
      await log('save', { id, expected_version, ...definition });
      let now = find(id);
      if (now && expected_version !== now.version) throw refuse('scope_template_version_conflict', 'Scope template version does not match.');
      if (!now) state.templates.push(now = { id, enabled:true, version:0 });
      Object.assign(now, { name:definition.name, description:definition.description, details:definition.details, color:definition.color, icon:definition.icon, status:definition.status, definition:copy(definition), version:now.version + 1 });
      return { template:copy(now) };
    },
    flags:async () => copy(state.flags),
    async saveFlags(o, b, body){ await log('saveFlags', body); if (body.expected_revision !== state.flags.revision) throw refuse('scope_flags_revision_conflict', 'Scope flags revision does not match.'); state.flags = { revision:body.expected_revision + 1, flags:copy(body.flags) }; return copy(state.flags); },
    routing:async () => ({ routing:copy(state.routing) }),
    async saveRouting(o, b, body){ await log('saveRouting', body); if (body.expected_revision !== state.routing.revision) throw refuse('revision_conflict', 'Someone else saved this first.'); state.routing = { ...copy(body.data), revision:body.expected_revision + 1 }; return { routing:copy(state.routing) }; },
    categories:async () => ({ categories:copy(state.categories) }),
    async saveCategories(o, body){ await log('saveCategories', body); state.categories = body.categories.map((one) => ({ enabled:true, ...copy(one), builtin:['sales', 'intake'].includes(one.id) })); return { categories:copy(state.categories) }; },
    library:async () => ({ templates:[{ id:'gutters', name:'Gutters', description:'Gutter work', suggested:true, color:'#2563eb', icon:'fa-water', category_ids:['production'], definition:{ id:'gutters', name:'Gutters', category_ids:['production'], work_plan:{ root_nodes:[{ id:'root', children:[], metadata:{ board_id:'gutters' } }] } } }] }),
    artifacts:async (o, b, id) => ({ template:{ id, version:find(id).version }, artifacts:copy(state.items), counts:{ todos:state.items.length, other:0 } }),
    async saveArtifact(o, b, id, body){
      await log('saveArtifact', body);
      if (body.expected_version !== find(id).version) throw refuse('scope_template_version_conflict', 'This scope changed. Reload before saving your edit.');
      let item = state.items.find((one) => one.id === body.artifact_id);
      if (!item) state.items.push(item = { ...copy(state.items[0]), id:'todos:2', config:{}, triggers:[], notes:[] });
      Object.assign(item.config, body.changes); item.title = item.config.title; find(id).version += 1;
      return { template:copy(find(id)), artifact_id:item.id };
    },
    eventMap:async () => ({ events:[{ name:'work.node.started', label:'Step started', connections:[{ id:'r1', label:'Make a to-do', enabled:true, kind:'action', source:'Scope', location:'First call', when:'When “First call” is started', conditions:{}, input:{ title:'Call them' }, artifacts:[{ id:'todos:1', title:'Call them' }], raw:{} }] }, { name:'payment.received', label:'Payment received', connections:[] }], actions:[{ id:'work.createTodo.v1', label:'Make a to-do', input:{ title:'Its name' } }], artifacts:copy(state.items) })
  };
  window.__APP = { userOrgId:'org' };
  window.Portal = { can:() => true, util:{ mayUse:() => true } };
  window.PlatformAPI = { scopes:api, workforce:{ departments:async () => ({ catalog:{ departments:departments || [], terminology:{ department:{ plural:'Divisions' } } } }), users:async () => ({ users:[{ id:'alice', display_name:'Alice Hart' }] }), accessRoles:async () => ({ roles:[{ id:'admin', name:'Admin' }] }) } };
}

async function openPage({ width = 1000, height = 860, section = '', page:at = '', ...given } = {}){
  const context = await browser.newContext({ viewport:{ width, height }, reducedMotion:'reduce' }), page = await context.newPage(), errors = [];
  page.setDefaultTimeout(20000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://settings.test/**', (route) => route.fulfill({ contentType:'text/html', body:`<!doctype html><meta name="viewport" content="width=device-width"><style>*{box-sizing:border-box}body{margin:0;font:14px Arial}#root{height:100vh}${css}</style><div id="root"></div>` }));
  await page.goto('https://settings.test/');
  await page.evaluate(server, given);
  for (const content of files) await page.addScriptTag({ content });
  await page.evaluate(([section, at]) => { window.views = []; window.settings = FirstMateSettingsKit.app('project_scopes').mount(document.querySelector('#root'), { orgId:'org', branchId:'default', section:section || 'scopes', page:at, onView:(...one) => window.views.push(one) }); }, [section, at]);
  await page.locator('.fmst-view').locator('.fmst-card,[data-json]').first().waitFor();
  const calls = (name) => page.evaluate((name) => window.calls.filter((one) => one.name === name).map((one) => one.body), name);
  const called = async (name, count = 1) => { for (let i = 0; i < 100 && (await calls(name)).length < count; i++) await page.waitForTimeout(40); const all = await calls(name); assert.equal(all.length, count, `${name}: ${JSON.stringify(all).slice(0, 600)}`); return all.at(-1); };
  const choose = async (at, label) => { await at.click(); await page.locator('.fmst-menu button').filter({ hasText:label }).first().click(); };
  const title = () => page.locator('[data-title]').innerText();
  return { page, calls, called, choose, title, state:() => page.evaluate(() => window.state), go:(to) => page.locator(`[data-go="${to}"]`).first().click(), done:async () => { assert.deepEqual(errors, []); await context.close(); } };
}
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.fmst-view')].every((view) => view.scrollWidth <= view.clientWidth));

test('scopes are rows by category with a switch; what is off is folded away, and search is there when there are many', async () => {
  const { page, called, done } = await openPage();
  assert.deepEqual(await page.locator('.fmst-group h3').allInnerTexts(), ['Sales', 'Production']);
  assert.equal(await page.locator('[data-find]').count(), 0);
  assert.equal(await page.locator('.fmst-fold .scs-line').count(), 1);
  await page.locator('[data-act=off]').click();
  await page.locator('[data-scope-on="siding.v2"]').check({ force:true });
  assert.deepEqual(await called('saveFlags'), { expected_revision:3, flags:{ 'siding.v2':true, sales:true, roofing:true } });
  await page.locator('[data-scope-on=roofing]').uncheck({ force:true });
  assert.deepEqual(await called('saveFlags', 2), { expected_revision:4, flags:{ 'siding.v2':true, sales:true, roofing:false } });
  // New leads start in Sales, so it stays on.
  await page.locator('[data-scope-on=sales]').click({ force:true });
  await page.getByText('New leads start here.').waitFor();
  assert.equal(await page.locator('[data-scope-on=sales]').isChecked(), true);
  await called('saveFlags', 2);
  await done();

  const many = await openPage({ many:14 });
  await many.page.locator('[data-find]').fill('siding');
  assert.deepEqual(await many.page.locator('.scs-line:visible b').allInnerTexts(), ['Siding']);
  assert.equal(await many.page.getByRole('heading', { name:'Production' }).isVisible(), false);
  await many.done();
});

test('one scope saves itself at its version, on top of what somebody else saved', async () => {
  const { page, called, choose, title, state, done } = await openPage({ section:'scopes', page:'scope:roofing' });
  await page.getByLabel('Name', { exact:true }).fill('Roofs');
  let body = await called('save');
  assert.deepEqual([body.expected_version, body.name, body.definition], [1, 'Roofs', undefined]);
  assert.equal(await title(), 'Roofs');
  await page.evaluate(() => { const one = state.templates.find((each) => each.id === 'roofing'); one.version = 7; one.details = 'Theirs'; one.definition.details = 'Theirs'; });
  await page.getByLabel('Short description').fill('Ours');
  body = await called('save', 3);
  assert.deepEqual([body.expected_version, body.description, body.details, body.name], [7, 'Ours', 'Theirs', 'Roofs']);
  // Typed while a save is on its way: the next one takes the new version.
  await page.evaluate(() => { window.slow = 900; });
  await page.getByLabel('Instructions and notes').fill('One'); await called('save', 4);
  await page.getByLabel('Instructions and notes').fill('One two'); body = await called('save', 5);
  assert.deepEqual([body.expected_version, body.details], [9, 'One two']);
  await page.evaluate(() => { window.slow = 0; });
  await page.locator('[data-act=look]').click();
  await page.locator('[data-color="#16a34a"]').click(); await page.locator('[data-icon=fa-tree]').click();
  await choose(page.locator('[data-choose]').first(), 'Intake');
  await page.waitForTimeout(500);
  const now = (await state()).templates.find((one) => one.id === 'roofing');
  assert.deepEqual([now.color, now.icon, now.definition.category_ids, now.details, now.description], ['#16a34a', 'fa-tree', ['production', 'intake'], 'One two', 'Ours']);
  await done();
});

test('Sales and Intake are never both; departments go to the scope and its work, and a stage may have its own', async () => {
  const { page, called, choose, go, done } = await openPage({ section:'scopes', page:'scope:sales', departments:[{ id:'office', label:'Office' }, { id:'field', label:'Field' }] });
  await choose(page.locator('[data-choose]').first(), 'Intake');
  assert.deepEqual((await called('save')).category_ids, ['intake']);
  await page.keyboard.press('Escape');
  await choose(page.getByLabel('Divisions', { exact:true }), 'Field');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const saved = await page.evaluate(() => state.templates[0].definition);
  assert.deepEqual([saved.department_ids, saved.work_plan.department_ids], [['field'], ['field']]);
  await go('scopes|scope:sales/boards');
  await page.locator('[data-act=stage]').first().click();
  await choose(page.locator('.scs-under [data-choose]').first(), 'Office');
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  const stage = () => page.evaluate(() => state.templates[0].definition.work_plan.root_nodes[0].children[0].department_ids);
  assert.deepEqual(await stage(), ['office']);
  await choose(page.locator('.scs-under [data-choose]').first(), 'Same as the scope');
  await page.waitForTimeout(400);
  assert.equal(await stage(), undefined);
  await done();

  const one = await openPage({ section:'scopes', page:'scope:sales', departments:[{ id:'office', label:'Office' }] });
  assert.equal(await one.page.getByText('Divisions').count(), 0);
  await one.done();
});

test('a board starts with new leads, and customers move their own appointments', async () => {
  const { page, called, choose, go, done } = await openPage({ section:'scopes', page:'scope:sales/boards' });
  await page.getByLabel('Start the board with new leads').check({ force:true });
  assert.equal((await called('save')).work_plan.metadata.new_leads_column, true);
  await page.getByLabel('Start the board with new leads').uncheck({ force:true });
  assert.equal('new_leads_column' in (await called('save', 2)).work_plan.metadata, false);
  await page.locator('[data-back]').click();
  await go('scopes|scope:sales/scheduling');
  await page.getByLabel('Customers can move their appointments').check({ force:true });
  assert.deepEqual((await called('save', 3)).customer_scheduling, { enabled:true, actions:['reschedule'] });
  await page.getByLabel('Notice they have to give').fill('90');
  await page.getByRole('radio', { name:'Needs approval' }).click();
  await choose(page.getByLabel('Who approves'), 'Admin');
  await page.keyboard.press('Escape'); await page.waitForTimeout(800);
  assert.deepEqual(await page.evaluate(() => state.templates[0].definition.customer_scheduling), { enabled:true, actions:['reschedule'], min_notice_minutes:90, reschedule_approval:'required', reschedule_review_role_ids:['admin'] });
  await done();
});

test('the raw definition saves when it can be read, and never over somebody else', async () => {
  const { page, called, calls, done } = await openPage({ section:'scopes', page:'scope:roofing/developer' });
  const field = page.locator('[data-json]'), value = JSON.parse(await field.inputValue());
  await field.fill('{');
  await page.locator('[data-json-wrong]:not(:empty)').waitFor();
  assert.equal((await calls('save')).length, 0);
  await field.fill(JSON.stringify({ ...value, details:'Typed' }));
  assert.equal((await called('save')).details, 'Typed');
  await page.evaluate(() => { state.templates.find((one) => one.id === 'roofing').version = 9; });
  await field.fill(JSON.stringify({ ...value, details:'Again' }));
  await page.getByText('Someone else changed this scope.').waitFor();
  assert.equal((await called('save', 2)).expected_version, 2);
  await done();
});

test('a to-do opens in its place, changes itself, and Add makes one', async () => {
  const { page, called, go, title, done } = await openPage({ section:'scopes', page:'scope:roofing' });
  await page.locator('[data-count=todos]').getByText('1').waitFor();
  assert.equal(await page.locator('[data-go$="/other"]').isVisible(), false);
  await go('scopes|scope:roofing/todos');
  await page.locator('[data-sa-select]').click();
  assert.deepEqual(await page.evaluate(() => views.at(-1)), ['scopes', 'scope:roofing/todos/todos:1', { replace:true }]);
  await page.locator('[data-sa-edit]').click();
  await page.locator('[data-sa-field=message]').fill('Tomorrow');
  assert.deepEqual(await called('saveArtifact'), { expected_version:1, changes:{ message:'Tomorrow' }, artifact_id:'todos:1' });
  // What is typed when the page is left is kept, and the scope goes on from the version it made.
  await page.locator('[data-sa-field=title]').fill('Call first');
  await page.locator('[data-back]').click();
  await called('saveArtifact', 2);
  assert.equal(await title(), 'Roofing');
  await page.getByLabel('Short description').fill('After');
  assert.equal((await called('save')).expected_version, 3);
  await go('scopes|scope:roofing/todos');
  await page.locator('[data-sa-select]').first().waitFor();
  await page.locator('[data-act=part-add]').click();
  await page.locator('[data-sa-field=title]').fill('Ring the bell');
  await page.locator('[data-sa-who=assigned_role_ids]').click(); await page.locator('.fmst-menu button').first().click(); await page.keyboard.press('Escape');
  await page.locator('.sa-form [type=submit]').click();
  const made = await called('saveArtifact', 3);
  assert.deepEqual([made.type, made.changes.title, made.changes.assigned_role_ids, made.trigger], ['todos', 'Ring the bell', ['admin'], { node_id:'plan', hook:'onStarted', conditions:{} }]);
  await page.locator('[data-sa-select]').nth(1).waitFor();
  await done();
});

test('the automations of a scope lead to what they make, and Back goes up one page at a time', async () => {
  const { page, title, done } = await openPage({ section:'scopes', page:'scope:roofing/automations/work.node.started' });
  await page.locator('[data-se-artifact]').click();
  await page.locator('[data-sa-select][aria-expanded=true]').waitFor();
  assert.equal(await title(), 'Roofing · To-dos');
  await page.locator('[data-sa-rule]').click();
  await page.locator('.is-linked').waitFor();
  assert.equal(await title(), 'Roofing · Automations');
  await page.locator('[data-back]').click(); await page.locator('[data-act=look]').waitFor();
  assert.equal(await title(), 'Roofing');
  await page.locator('[data-back]').click(); await page.locator('.scs-line').first().waitFor();
  assert.equal(await title(), 'Project Scopes');
  await done();
});

test('a new scope is a copy with a name and board of its own, or starts from nothing', async () => {
  const { page, called, go, title, done } = await openPage();
  await go('scopes|new'); await go('scopes|new:gutters');
  await page.locator('[data-new-name]').fill('Siding'); await page.locator('[data-act=create]').click();
  let made = await called('save');
  assert.deepEqual([made.id, made.name, made.expected_version, made.work_plan.root_nodes[0].metadata.board_id, made.metadata.library_template_id], ['siding', 'Siding', undefined, 'siding', 'gutters']);
  await page.locator('[data-act=look]').waitFor();
  assert.equal(await title(), 'Siding');
  await page.locator('[data-back]').click(); await go('scopes|new'); await go('scopes|new:scratch');
  await page.locator('[data-act=create]').click(); await page.getByText('A scope needs a name.').waitFor();
  await page.locator('[data-new-name]').fill('Chimney caps'); await page.locator('[data-act=create]').click();
  made = await called('save', 2);
  assert.deepEqual([made.id, made.proposal.piece_types, made.work_plan.root_nodes[0].title, made.category_ids], ['chimney_caps', ['chimney_caps'], 'Chimney caps', ['production']]);
  await done();
});

test('how new projects start saves piece by piece and keeps the rest', async () => {
  const { page, called, choose, go, done } = await openPage({ section:'start' });
  await choose(page.locator('[data-choose]').nth(0), 'No scope yet');
  let sent = await called('saveRouting');
  assert.deepEqual([sent.expected_revision, sent.data.default_entry, sent.data.default_template_id, sent.data.default_title, sent.data.rules[0].description, sent.data.rules[0].stage_id, 'to' in sent.data, 'to' in sent.data.rules[0]], [5, 'unscoped', 'sales', 'New leads', 'Kept', 'signed', false, false]);
  await choose(page.locator('[data-choose]').nth(1), 'Roofing'); assert.equal((await called('saveRouting', 2)).data.manual_template_id, 'roofing');
  await page.getByRole('radio', { name:'Only log it' }).first().click(); assert.deepEqual((await called('saveRouting', 3)).data.call_leads, { unknown_numbers:'log', known_contacts:'log' });
  const limit = page.getByLabel('Open sales a project can have at once');
  await limit.fill('x'); await page.getByText('Enter a whole number, or nothing for no limit.').waitFor();
  await limit.fill('2'); assert.equal((await called('saveRouting', 4)).data.max_open_opportunities, 2);
  await limit.fill(''); assert.equal((await called('saveRouting', 5)).data.max_open_opportunities, 0);
  await go('start|rule:free');
  await choose(page.getByLabel('In', { exact:true }), 'Roofing');
  sent = await called('saveRouting', 6);
  assert.deepEqual([sent.data.rules[0].template_id, sent.data.rules[0].stage_id, sent.data.rules[0].description], ['roofing', undefined, 'Kept']);
  await page.locator('[data-act=add-condition]').click(); await called('saveRouting', 7);
  // Another field changes how it is compared and with what, while the first save is still on its way.
  await page.evaluate(() => { window.slow = 300; });
  await page.locator('.scs-when').nth(1).waitFor();
  await choose(page.locator('.scs-when').nth(1).locator('[data-choose]').first(), 'Hour it arrived');
  await page.waitForTimeout(1300);
  await page.locator('.scs-when').nth(1).locator('input').fill('18'); await page.waitForTimeout(1400);
  const rule = await page.evaluate(() => state.routing.rules[0]);
  assert.deepEqual(rule.formula.conditions.map(({ field, operator, value }) => [field, operator, value]), [['lead_source.source_id', 'equals', 'free_form'], ['lead_source.received_local.hour', 'equals', '18']]);
  await page.evaluate(() => { window.slow = 0; });
  await page.locator('[data-act=drop-rule]').click(); await page.locator('[data-act=drop-rule]').click();
  await page.locator('[data-act=add-rule]').waitFor(); await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => state.routing.rules), []);
  await done();
});

test('categories: the built-in ones stay, one in use is not removed, one turned off is kept', async () => {
  const { page, called, calls, done } = await openPage({ section:'start' });
  assert.equal(await page.locator('.scs-category').count(), 4);
  await page.locator('[data-act=drop-category][data-id=production]').click();
  await page.getByText('Move them to another one first.').waitFor();
  assert.equal((await calls('saveCategories')).length, 0);
  await page.locator('[data-act=add-category]').click(); await called('saveCategories');
  await page.keyboard.type('Service');
  const { categories } = await called('saveCategories', 2);
  assert.deepEqual(categories.map((one) => [one.label, one.enabled]), [['Sales', undefined], ['Intake', undefined], ['Production', undefined], ['Old', false], ['Service', undefined]]);
  await page.locator('[data-act=drop-category]').last().click();
  assert.equal((await called('saveCategories', 3)).categories.length, 4);
  await done();
});

test('every page fits a phone', async () => {
  for (const [section, at] of [['scopes', ''], ['scopes', 'new'], ['scopes', 'new:scratch'], ['scopes', 'scope:sales'], ['scopes', 'scope:sales/boards'], ['scopes', 'scope:sales/todos/todos:1'], ['scopes', 'scope:sales/automations/work.node.started'], ['scopes', 'scope:sales/scheduling'], ['scopes', 'scope:sales/developer'], ['start', ''], ['start', 'rule:free']]) {
    const { page, done } = await openPage({ width:390, height:844, section, page:at }).catch((error) => { throw new Error(`${section} ${at}: ${error.message}`); });
    await page.waitForTimeout(150);
    assert.equal(await fits(page), true, `${section} ${at}`);
    await done();
  }
});
