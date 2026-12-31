import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The insight widgets on a view (docs/architecture/crm-overview.md, "Insight widgets"; GP-791): needs attention, where
// leads come from, the funnel and workload, at the widths of a desktop, a tablet and a phone; and what took the place of
// the pages they replaced: the duplicates badge, and old links. Every answer is made up here.
// CHROME_PATH=… node --test tests/crm-insight-widgets-browser.test.mjs     (CRM_SCREENSHOTS=dir takes pictures)

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), ORIGIN = 'http://crm.test', SHOTS = process.env.CRM_SCREENSHOTS || '';
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const iso = (days, hour = 10) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
const NAMES = ['Ada Park', 'Ben Cole', 'Carla Ruiz', 'Dan Osei', 'Elena Marsh', 'Farid Khan', 'Grace Lin', 'Hugo Weiss', 'Iris Novak', 'Jonah Reed', 'Katherine Bartholomew-Fitzgerald', 'Leo Tran'];
const lead = (i, facts = {}) => ({ id: `p${i}`, project_id: `p${i}`, contact_id: `c${i}`, contact_name: NAMES[i % NAMES.length], title: `${120 + i} Maple Street`, address: `${120 + i} Maple Street`, stage_id: 'sales:met', stage_title: 'Estimate sent', scope_template_id: 'sales', plan_id: `w${i}`, state: 'open', value_cents: 850000 + i * 40000, created_at: iso(-20 - i), ...facts });
const all = (...rules) => ({ match: 'all', rules });
const WIDGETS = [{ id: 'a', kind: 'attention', span: 6 }, { id: 's', kind: 'lead_sources', span: 6 }, { id: 'f', kind: 'lead_funnel', span: 6, options: { group: 'source' } }, { id: 'w', kind: 'workload', span: 6 }];
const view = (id, name, collection, widgets) => ({ id, name, collection, definition: { filter: all({ field: 'state', operator: 'in', value: ['open'] }), sort: [], group_by: '', columns: [], layout: widgets ? 'overview' : 'list', layouts: widgets ? ['overview', 'list'] : ['list'], ...(widgets ? { overview: { widgets } } : {}) }, visibility: 'private', owner_user_id: 'me', role_ids: [], default_role_ids: [], can_edit: true, position: 0 });
const VIEWS = [view('v_leads', 'Leads', 'opportunities', WIDGETS), view('v_contacts', 'Contacts', 'contacts')];
const kind = (id, label, icon, more) => ({ id, label, term: '', one: { label: label.toLowerCase() }, icon, layouts: ['overview', 'list'], usual_layouts: ['list'], own_layouts: [], app: 'portal.crm', group_by: '', quick: [], card: null, start: null, row_keys: null, rowless: false, paged: false, movable: '', opens: 'record', subject: '', client: '', ...more });
const COLLECTIONS = [kind('opportunities', 'Leads', 'fa-filter-circle-dollar'), kind('contacts', 'Contacts', 'fa-address-book'), kind('follow_ups', 'Follow-ups', 'fa-list-check'), kind('appointments', 'Appointments', 'fa-calendar'), kind('projects', 'Projects', 'fa-briefcase')];
const STEPS = [['new', 'New lead'], ['booked', 'Appointment set'], ['met', 'Met'], ['quoted', 'Quoted'], ['won', 'Sold']].map(([id, label]) => ({ id, label, term: '', color: '' }));
const cohort = (key, label, ...counts) => ({ key, label, steps: STEPS.map((s, i) => ({ id: s.id, count: counts[i], went_on: i && counts[i - 1] ? counts[i] / counts[i - 1] : null })) });
const SOURCES = [['google_ads', 'Google Ads', 42, 11, 14200000, 380000], ['raw:door', 'Door knocking', 31, 9, 9800000, null], ['referral', 'Referral', 18, 10, 12100000, 0], ['website', 'Website', 14, 3, 3100000, 0], ['none', 'No source', 6, 1, 900000, null], ['yard_sign', 'Yard signs around the neighborhood', 3, 0, 0, 25000]];

function backend() {
  const gone = new Set(), asked = [], wrote = [];
  let spend = [{ id: 's1', source_id: 'google_ads', period_start: '2026-10-01', period_end: '2026-10-31', amount_cents: 180000, note: '' }, { id: 's2', source_id: 'google_ads', period_start: '2026-11-01', period_end: '2026-11-30', amount_cents: 200000, note: '' }];
  let pairs = [{ kind: 'contact', first_id: 'c1', second_id: 'c2', reasons: ['same_phone'] }, { kind: 'project', first_id: 'p1', second_id: 'p2', reasons: ['same_contact_same_sales_scope'] }];
  const cost = (own) => ({ ...own, cost_per_lead_cents: own.spend_cents && own.leads ? Math.round(own.spend_cents / own.leads) : null, cost_per_sale_cents: own.spend_cents && own.won ? Math.round(own.spend_cents / own.won) : null });
  const reasons = () => [
    { id: 'unconfirmed', rows: [lead(0, { at: iso(1, 9), event_id: 'e0', event_title: 'Estimate' }), lead(1, { at: iso(2, 14), event_id: 'e1', event_title: 'Estimate' })] },
    { id: 'no_next_step', rows: [2, 3, 4, 10, 5].map((i) => lead(i, { days: 30 - i })) },
    { id: 'stuck', rows: [6, 7, 8].map((i) => lead(i, { days: 40 - i, usual_days: 6 })) },
    { id: 'unassigned', rows: [9].map((i) => lead(i, { days: 3 })) }
  ].map((r) => { const rows = r.rows.filter((row) => !gone.has(`${r.id}:${row.id}`)); return { id: r.id, count: rows.length + (r.id === 'no_next_step' ? 20 : 0), rows }; });
  function insight(body) {
    asked.push(body);
    if (body.pick) { const n = body.pick.key === 'google_ads' ? 11 : 4; return { total: n, rows: Array.from({ length: n }, (_, i) => lead(i, body.insight === 'workload' ? { at: iso(i), project_title: `${NAMES[i]} roof`, title: 'Call back' } : {})) }; }
    if (body.insight === 'attention') { const list = reasons(); return { subject: 'leads', open: 48, total: list.reduce((n, r) => n + r.count, 0), reasons: list }; }
    if (body.insight === 'lead_sources') {
      const google = spend.reduce((n, s) => n + s.amount_cents, 0), sources = SOURCES.map(([id, label, leads, won, value_cents, cents]) => cost({ id, label, channel: '', leads, won, value_cents, spend_cents: id === 'google_ads' ? google : cents }));
      const sum = (key) => sources.reduce((n, s) => n + (s[key] || 0), 0);
      return { period: { from: '2026-10-01', to: '2026-12-30' }, total: cost({ leads: sum('leads'), won: sum('won'), value_cents: sum('value_cents'), spend_cents: sum('spend_cents') }), sources, can_spend: true, catalog: [{ id: 'google_ads', label: 'Google Ads' }, { id: 'referral', label: 'Referral' }, { id: 'website', label: 'Website' }] };
    }
    if (body.insight === 'lead_funnel') return { period: null, group: body.group, steps: STEPS, total: cohort('all', '', 114, 78, 61, 48, 34), groups: body.group === 'none' ? [] : [cohort('google_ads', 'Google Ads', 42, 30, 22, 18, 11), cohort('raw:door', 'Door knocking', 31, 20, 17, 12, 9), cohort('referral', 'Referral', 18, 16, 14, 12, 10), cohort('none', '', 6, 2, 1, 1, 0)] };
    const dates = Array.from({ length: 7 }, (_, i) => iso(i - 2).slice(0, 10)), row = (id, name, leads, todos, overdue, appointments, jobs, ...days) => ({ id: `organization_user:${id}`, name, leads, todos, overdue, appointments, jobs, days: dates.map((date, i) => ({ date, count: days[i] || 0, ...(days[i] === undefined ? { off: true } : {}) })) });
    return { period: { from: dates[0], to: dates[6] }, group: body.group, dates, columns: ['leads', 'todos', 'overdue', 'appointments', 'jobs'], total: {}, rows: [row('u1', 'Marcus Bell', 14, 6, 3, 9, 0, 2, 3, 1, 2, 1), row('u2', 'Priya Shah', 9, 2, 0, 5, 1, 1, 0, 2, 1, 2), row('u3', 'Katherine Bartholomew-Fitzgerald', 3, 0, 0, 1, 0, 0, 0, 1, 0, 0), row('u4', 'Tom Ortiz', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), row('u5', 'Nia Cole', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)] };
  }
  return { asked, wrote, answer(url, request) {
    const p = url.pathname, method = request.method(), body = request.postData() ? JSON.parse(request.postData()) : null;
    if (method !== 'GET' && !/\/(insights|query|counts|map)$/.test(p)) wrote.push([method, p.replace(/^.*\/organizations\/org_t/, ''), body]);
    if (p.endsWith('/insights')) return { ok: true, insight: body.insight, ...insight(body) };
    if (p.endsWith('/meta')) return { ok: true, user_id: 'me', collections: COLLECTIONS, can_share_views: true, sources: [], outcomes: [], capabilities: { sources: true, funnel: true, source_spend: true } };
    if (p.endsWith('/views')) return { ok: true, views: VIEWS };
    if (p.endsWith('/query')) return { ok: true, total: 2, rows: [lead(0), lead(1)].map((r) => ({ ...r, name: r.contact_name })), groups: [], fields: [{ key: 'contact_name', label: 'Name', type: 'text', column: true }, { key: 'state', label: 'State', type: 'select', options: [{ value: 'open', label: 'Open' }] }], labels: {}, fields_key: 'k' };
    if (/\/spend\/[^/]+$/.test(p)) { const id = p.split('/').at(-1); if (method === 'DELETE') spend = spend.filter((s) => s.id !== id); else spend = [...spend.filter((s) => s.id !== id), { ...body, id: id === 'new' ? `s${spend.length + 5}` : id }]; return { ok: true }; }
    if (p.endsWith('/spend')) return { ok: true, spend };
    if (p.endsWith('/confirmation')) { gone.add(`unconfirmed:${p.split('/').at(-4)}`); return { ok: true }; }
    if (p.endsWith('/contacts/duplicates')) return { ok: true, duplicates: pairs.filter((d) => d.kind === url.searchParams.get('kind')) };
    if (p.endsWith('/duplicates/dismiss')) { pairs = pairs.filter((d) => d.first_id !== body.first_id); return { ok: true }; }
    if (/\/contacts\/c\d+$/.test(p)) { const i = Number(p.match(/\d+$/)[0]); return { ok: true, contact: { id: `c${i}`, name: NAMES[i], phone: '(555) 010-0199' }, project_ids: [] }; }
    if (/\/projects\/p\d+$/.test(p)) { const i = Number(p.match(/\d+$/)[0]); return { ok: true, document: { data: { title: `${120 + i} Maple Street`, customer_name: NAMES[i] }, revision: 1 } }; }
    return { ok: true };
  } };
}

const SCRIPTS = ['platform-language/platform-language', 'platform-terminology/platform-terminology', 'platform-api/platform-api', 'platform-ui/platform-ui', 'app-runtime/app-chrome', 'conditions/conditions', 'app-runtime/slot-resolve', 'list-actions/list-actions', 'platform-dashboard/dashboard', 'apps/crm/actions', 'apps/crm/overview', 'apps/crm/layouts', 'apps/crm/insight-widgets', 'apps/crm/duplicates', 'view-kinds/view-kinds', 'apps/crm/kinds', 'apps/crm/app'];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

async function open(viewport, { route = { crmView: 'v_leads' }, theme = 'light', motion = 'reduce' } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: motion }), api = backend(), errors = [];
  await context.route('**/*', async (r) => {
    const request = r.request(), url = new URL(request.url());
    if (url.origin !== ORIGIN) return SHOTS && /font-?awesome/.test(url.href) ? r.continue() : r.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (url.pathname === '/crm.html') return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-fm-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><link rel="stylesheet" href="/portal/theme.css"><style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:Montserrat,sans-serif;background:var(--fm-surface-2,#f8fafc)}#main{height:100%}</style>
<script>window.__APP={orgId:'org_t'};window.__opened=[];window.__booked=[];window.FirstMateEmbeddableApps={registerApp(def){window.__crm=def;}};window.FirstMateBooking={open:(o)=>window.__booked.push(o.projectId)};window.Portal={navigation:{read:()=>(${JSON.stringify({ tab: 'crm', ...route })}),push(){},replace(){},registerHandler(){return ()=>{}}},modules:{request:{openProject:(p)=>window.__opened.push(p.id)}}};</script>${SCRIPTS.map((s) => `<script src="/libraries/${s}.js"></script>`).join('')}</head><body><div id="main"></div><script>window.__crm.mount({roots:{main:document.getElementById('main')},orgId:'org_t'});</script></body></html>` });
    if (url.pathname.startsWith('/v1/')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify(api.answer(url, request)) });
    try { return r.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); } catch { return r.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage(); page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.goto(`${ORIGIN}/crm.html`);
  const shot = async (name) => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
  return { page, errors, shot, ...api };
}
const ready = (page) => page.waitForFunction(() => ['attention', 'lead_sources', 'lead_funnel', 'workload'].every((k) => document.querySelector(`.crm-in-${k}`)?.dataset.state === 'ready'));
const rowsIn = (page) => page.waitForSelector('.crm-in-list [data-rec]');
/** Nothing in a widget is wider than the widget, and nothing makes the page scroll sideways. */
const fits = (page) => page.evaluate(() => [...document.querySelectorAll('.crm-in')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className).concat(document.documentElement.scrollWidth > innerWidth ? ['page'] : []));

for (const [width, height] of [[1440, 1000], [820, 1100], [390, 844]]) test(`the four widgets at ${width}`, async () => {
  const { page, errors, shot, asked, wrote } = await open({ width, height }), phone = width < 500;
  await ready(page);
  assert.deepEqual(await fits(page), []);
  await shot(`${width}-light`);

  // Each follows the view as it is filtered, and asks once.
  const reads = asked.filter((b) => !b.pick);
  assert.deepEqual(reads.map((b) => b.insight).sort(), ['attention', 'lead_funnel', 'lead_sources', 'workload']);
  for (const body of reads) { assert.equal(body.collection, 'opportunities'); assert.deepEqual(body.definition.filter.rules, [{ field: 'state', operator: 'in', value: ['open'] }]); }

  // Needs attention: a reason shows its rows, a row opens its record, and one is dealt with where it is.
  assert.deepEqual(await page.locator('.crm-in-reason b').allInnerTexts(), ['2', '25', '3', '1']);
  await page.click('[data-act="confirm"][data-rec="p0"]');
  await page.waitForFunction(() => document.querySelector('.crm-in-reason b').textContent === '1');
  assert.deepEqual(wrote.at(-1), ['POST', '/projects/p0/events/e0/confirmation', { outcome: 'confirmed' }]);
  await page.click('[data-reason-open="no_next_step"]');
  await page.waitForSelector('.crm-in-fold.is-open [data-act="book"]');
  assert.equal(await page.locator('.crm-in-fold.is-open').count(), 1);
  await page.click('.crm-in-fold.is-open [data-act="book"][data-rec="p3"]');
  assert.deepEqual(await page.evaluate(() => window.__booked), ['p3']);
  await page.click('.crm-in-fold.is-open .crm-in-row[data-rec="p3"]');
  await page.waitForSelector('.crm-drawer:not([hidden])');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.crm-drawer', { state: 'hidden' });

  // Where leads come from: a number opens its leads; spend is typed where it is shown.
  await page.click('[data-pick="google_ads"][data-column="won"]');
  await rowsIn(page);
  assert.deepEqual(asked.at(-1).pick, { key: 'google_ads', column: 'won' });
  assert.equal(await page.locator('.crm-in-list [data-rec]').count(), 11);
  if (phone) assert.equal(await page.locator('.crm-in-list').evaluate((el) => el.classList.contains('fmd-tray')), true, 'a tray on a phone');
  await shot(`${width}-rows`);
  await page.keyboard.press('Escape');
  await page.click('[data-spend="google_ads"]');
  await page.waitForSelector('.crm-in-spend [data-entry="s2"]');
  await shot(`${width}-spend`);
  await page.fill('.crm-in-spend .is-new [data-amount]', '500');
  await page.click('.crm-in-spend .is-new button[type=submit]');
  await page.waitForFunction(() => document.querySelector('[data-spend="google_ads"]').textContent === '$4,300');
  assert.equal(wrote.at(-1)[2].amount_cents, 50000);
  assert.equal(wrote.at(-1)[2].source_id, 'google_ads');
  await page.click('.crm-in-spend [data-entry="s1"] [data-remove]');
  await page.waitForFunction(() => document.querySelector('[data-spend="google_ads"]').textContent === '$2,500');
  await page.keyboard.press('Escape');

  // The funnel: what it is compared by is a setting of the widget, changed from its header.
  assert.equal(await page.locator('.crm-in-step').count(), 5);
  assert.equal(await page.locator('.crm-in-step .crm-in-share').first().innerText(), '68%');
  assert.equal(await page.locator('.crm-in-group').count(), 4);
  await page.locator('.fmd-tile:has(.crm-in-lead_funnel) .crm-in-pick').first().click();
  await page.click('.crm-in-menu [data-value="person"]');
  await page.waitForFunction(() => /Person/.test([...document.querySelectorAll('.fmd-tile')].find((t) => t.querySelector('.crm-in-lead_funnel')).querySelector('.crm-in-pick').textContent));
  assert.equal(asked.filter((b) => b.insight === 'lead_funnel' && !b.pick).at(-1).group, 'person');
  await page.click('.crm-in-step[data-column="met"]');
  await rowsIn(page);
  assert.deepEqual(asked.at(-1).pick, { key: 'total', column: 'met' });
  await page.keyboard.press('Escape');

  // Workload: who is full first, who is free named at the end, what is late in red, and a number opens it.
  assert.equal(await page.locator('.crm-in-person:not(.is-head)').count(), 3);
  assert.match(await page.locator('.crm-in-free').innerText(), /Tom Ortiz[\s\S]*Nia Cole/);
  assert.equal(await page.locator('.crm-in-load.is-late').count(), 1);
  await page.click('[data-pick="organization_user:u1"][data-column="todos"]');
  await rowsIn(page);
  await page.click('.crm-in-list [data-view]');
  await page.waitForFunction(() => document.querySelector('.crm-pick-name').textContent.includes('Marcus Bell'));
  assert.deepEqual(await fits(page), []);
  assert.deepEqual(errors, []);
  await page.context().close();
});

test('duplicates are a badge on a view of contacts, and gone when there are none', async () => {
  const { page, errors, shot, wrote } = await open({ width: 1440, height: 900 }, { route: { crmView: 'v_contacts' } });
  await page.waitForSelector('.crm-dups-badge');
  assert.equal(await page.locator('.crm-dups-badge b').innerText(), '2');
  await page.click('.crm-dups-badge');
  await page.waitForSelector('.crm-dup');
  await shot('duplicates');
  assert.match(await page.locator('.crm-dup').first().innerText(), /Ben Cole[\s\S]*Carla Ruiz/);
  await page.locator('[data-dismiss]').first().click();
  await page.waitForFunction(() => document.querySelectorAll('.crm-dup').length === 1);
  assert.deepEqual(wrote.at(-1)[2], { kind: 'contact', first_id: 'c1', second_id: 'c2' });
  await page.locator('[data-dismiss]').first().click();
  await page.waitForSelector('.crm-dup', { state: 'detached' });
  assert.equal(await page.locator('.crm-dups-badge').count(), 0);
  assert.deepEqual(errors, []);
  await page.context().close();
});

test('an old link to a page that is gone opens the first view, and the menu has no Insights', async () => {
  for (const crmPanel of ['reports', 'duplicates', 'sources']) {
    const { page, errors } = await open({ width: 1200, height: 800 }, { route: { crmPanel } });
    await ready(page);
    assert.equal(await page.locator('.crm-pick-name').innerText(), 'Leads');
    assert.doesNotMatch(await page.locator('.crm-rail').textContent(), /Insights|Sources|Duplicates/);
    assert.equal(await page.locator('.crm-dups-badge').count(), 0, 'only where there are contacts');
    assert.deepEqual(errors, []);
    await page.context().close();
  }
});

if (SHOTS) test('pictures: dark, wide and alone', async () => {
  for (const [width, height] of [[1440, 1000], [820, 1100], [390, 844]]) {
    const { page, shot } = await open({ width, height }, { theme: 'dark' });
    await ready(page); await shot(`${width}-dark`);
    if (width < 1000) { await page.locator('.crm-content').evaluate((el) => { const s = [el, ...el.querySelectorAll('*')].find((x) => x.scrollHeight > x.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(x).overflowY)); if (s) s.scrollTop = 1e5; }); await shot(`${width}-dark-end`); }
    await page.context().close();
  }
});

// Settings mount the list of sources; nothing on a view does (apps/crm/source-catalog.js).
test('the list of sources: add under another, conditions keep what was chosen, edit, delete', async () => {
  const { page, errors } = await open({ width: 1000, height: 800 });
  await page.addScriptTag({ url: `${ORIGIN}/libraries/apps/crm/source-catalog.js` });
  await page.evaluate(() => {
    window.saved = [];
    let sources = [{ id: 'ads', label: 'Ads', channel: 'paid_search', parent_id: '', active: true, rules: { match: 'any', rules: [{ field: 'lead_source.gclid', operator: 'is_present' }] } }];
    window.PlatformAPI.crm.sources = async () => ({ sources: sources.map((s) => ({ ...s, depth: s.parent_id ? 1 : 0, path_label: s.label })), channels: ['other', 'paid_search', 'referral'] });
    window.PlatformAPI.crm.saveSources = async (_org, next) => { sources = JSON.parse(JSON.stringify(next)); window.saved.push(sources); };
    document.body.innerHTML = '<div class="crm"><div id="crm-sources"></div></div>';
    const root = document.getElementById('crm-sources'), close = () => document.querySelector('.crm-pop')?.remove();
    window.FirstMateCrmSourceCatalog.mount(root, { orgId: 'org_t', canEdit: true, closePopover: close, popover: () => { close(); const el = document.createElement('div'); el.className = 'crm-pop'; root.parentElement.append(el); return el; } });
  });
  const saved = () => page.evaluate(() => window.saved.at(-1));
  await page.click('[data-src-child="ads"]');
  await page.fill('[data-sl]', 'Yard signs'); await page.selectOption('[data-sc]', 'referral'); await page.uncheck('[data-sa]');
  await page.click('[data-radd]'); await page.click('[data-radd]'); await page.click('[data-rx="1"]');
  assert.deepEqual(await page.evaluate(() => ['[data-sl]', '[data-sc]', '[data-sp]'].map((q) => document.querySelector(q).value)), ['Yard signs', 'referral', 'ads']);
  assert.equal(await page.isChecked('[data-sa]'), false);
  await page.selectOption('[data-rf="0"]', 'lead_source.utm_source'); await page.fill('[data-rv="0"]', 'sign'); await page.click('[data-ssave]');
  await page.waitForSelector('[data-src-edit="yard_signs"]');
  const added = (await saved()).find((s) => s.id === 'yard_signs');
  assert.deepEqual([added.label, added.channel, added.parent_id, added.active, added.rules.rules], ['Yard signs', 'referral', 'ads', false, [{ field: 'lead_source.utm_source', operator: 'equals', value: 'sign' }]]);
  await page.click('[data-src-edit="ads"]'); await page.fill('[data-sl]', 'Not kept'); await page.click('[data-radd]'); await page.click('[data-scancel]');
  await page.click('[data-src-edit="ads"]'); assert.equal(await page.inputValue('[data-sl]'), 'Ads', 'cancelled edits are gone');
  await page.click('[data-ssave]'); await page.waitForSelector('.crm-pop', { state: 'detached' });
  assert.deepEqual((await saved()).find((s) => s.id === 'ads').rules, { match: 'any', rules: [{ field: 'lead_source.gclid', operator: 'is_present' }] }, 'a condition with no value, and any of them, survive a save');
  await page.click('[data-src-edit="yard_signs"]'); await page.selectOption('[data-ro="0"]', 'in'); await page.fill('[data-rv="0"]', 'sign, board'); if (SHOTS) await page.screenshot({ path: `${SHOTS}/source-catalog.png` }); await page.click('[data-ssave]');
  await page.waitForSelector('.crm-pop', { state: 'detached' });
  assert.deepEqual((await saved()).find((s) => s.id === 'yard_signs').rules.rules, [{ field: 'lead_source.utm_source', operator: 'in', value: ['sign', 'board'] }]);
  await page.click('[data-src-edit="ads"]'); await page.click('[data-sdel]'); await page.waitForSelector('[data-src-edit="ads"]', { state: 'detached' });
  assert.equal((await saved()).find((s) => s.id === 'yard_signs').parent_id, '', 'what was under it moves up');
  assert.deepEqual(errors, []);
  await page.context().close();
});
