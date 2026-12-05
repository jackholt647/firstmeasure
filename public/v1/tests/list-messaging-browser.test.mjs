// The messaging list actions in a page (docs/architecture/list-actions.md): compose, the review that says who is
// skipped and why, nothing launched before Send, results, and the direct mail waitlist. The server is stubbed:
// no text or email leaves this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const lib = (name) => readFile(new URL(`../../libraries/list-actions/${name}`, import.meta.url), 'utf8');
const shots = new URL('../../../output/list-messaging/', import.meta.url);
const org = 'org1';
const subjects = [{ type: 'project', project_id: 'p1', name: 'Alice' }, { type: 'project', project_id: 'p2' }, { type: 'project', project_id: 'p3' }, { type: 'contact', contact_id: 'c9' }];

async function open(viewport = { width: 1100, height: 800 }) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage({ viewport }), calls = [], errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const state = { textRevision: 0, emailRevision: 0, joined: false, textStatus: 'draft', emailStatus: 'draft', opened: [] };
  await page.route('https://crm.test/**', async (route) => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><style>body{font-family:Arial;margin:0}</style></head><body><button id="anchor" style="position:fixed;top:20px;right:20px">Actions</button></body></html>' });
    if (url.pathname.endsWith('.css')) return route.fulfill({ contentType: 'text/css', body: await lib(url.pathname.split('/').pop()) });
    const body = request.postData() ? JSON.parse(request.postData()) : null;
    calls.push({ method, path: url.pathname, body });
    let result = { ok: true };
    if (url.pathname.endsWith('/list-actions/text-setup')) result = { ok: true, allowed: true, senders: [{ id: 'sender', label: 'Main line', address: '+12025550101', schedule: { timezone: 'America/Chicago', business_hours: [{ day: 1, open: '09:00', close: '18:00' }], holidays: [] } }] };
    else if (url.pathname.endsWith('/list-actions/audience')) result = { ok: true, contacts: [{ project_id: 'p1', contact_id: 'c1' }, { project_id: 'p2', contact_id: 'c2' }, { project_id: '', contact_id: 'c9' }], unresolved: { no_contact: 1, unavailable: 0 } };
    else if (url.pathname.endsWith('/actions/invoke')) {
      const { action, input } = body;
      if (action === 'phone-marketing.broadcast.save' || action === 'phone-marketing.broadcast.audience.add') result = { value: { id: body.target.id, revision: ++state.textRevision } };
      else if (action === 'phone-marketing.broadcast.preview') result = { value: { total: 2, examined: 2, eligible: 1, skipped: 1, reasons: { 'Marketing consent is missing or withdrawn.': 1 }, samples: [{ name: 'Alice', text: 'Hi Alice, we are in your area', eligible: true, reason: '' }], nextCursor: '' } };
      else if (action === 'phone-marketing.broadcast.control') { state.textStatus = input.action === 'start' ? 'running' : 'canceled'; result = { value: { id: body.target.id, revision: ++state.textRevision } }; }
      else if (action === 'list-actions.waitlist.join') { state.joined = true; result = { value: { waitlist: input.waitlist, joined: true, joined_at: '2026-12-04T12:00:00Z', already: false } }; }
    }
    else if (url.pathname.endsWith('/data/read')) result = { status: 'ready', value: { id: body.target.id, status: 'running', label: 'CRM text', counts: { total: 2, pending: 0, queued: 0, sent: 1, delivered: 0, failed: 0, skipped: 1, canceled: 0, replied: 0, opted_out: 0 } } };
    else if (/\/list-email\/runs\/[^/]+$/.test(url.pathname)) result = { ok: true, run: { id: 'run', revision: ++state.emailRevision } };
    else if (url.pathname.endsWith('/audience')) result = { ok: true, revision: ++state.emailRevision, added: 2, duplicates: 0, no_email: 1, unavailable: 0 };
    else if (url.pathname.endsWith('/preview')) result = { ok: true, total: 3, eligible: 1, skipped: 2, reasons: { opted_out: 1, no_email: 1 }, samples: [{ name: 'Alice', subject: 'Spring check-up', text: 'Hi Alice Example,\nTime for your yearly roof check.', eligible: true, reason: '' }], ready: true };
    else if (url.pathname.endsWith('/control')) { state.emailStatus = body.action === 'start' ? 'running' : 'canceled'; result = { ok: true, run: { id: 'run', revision: ++state.emailRevision, status: state.emailStatus } }; }
    else if (url.pathname.endsWith('/report')) result = { ok: true, id: 'run', status: 'completed', subject: 'Spring check-up', counts: { total: 2, pending: 0, queued: 0, sent: 1, delivered: 0, failed: 0, skipped: 1, canceled: 0, opted_out: 0 }, reasons: { opted_out: 1 } };
    else if (url.pathname.endsWith('/list-email/runs')) result = { ok: true, runs: [{ id: 'run', status: 'completed', subject: 'Spring check-up', total: 2, started_at: '2026-12-03T15:00:00Z' }] };
    else if (url.pathname.endsWith('/phone/marketing')) result = { ok: true, broadcasts: [{ id: 'b1', label: 'CRM text, 12/2', status: 'completed', started_at: '2026-12-02T15:00:00Z' }, { id: 'b2', label: 'Draft', status: 'draft' }], senders: [] };
    else if (url.pathname.endsWith('/list-waitlists/direct_mail')) result = { ok: true, waitlist: 'direct_mail', joined: state.joined, joined_at: '' };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(result) });
  });
  await page.goto('https://crm.test/');
  await page.evaluate(() => {
    const request = async (url, options = {}) => { const response = await fetch(url, { method: options.method || 'GET', headers: { 'Content-Type': 'application/json' }, body: options.body ? JSON.stringify(options.body) : undefined }); return response.json(); };
    window.__opened = [];
    window.Portal = { modules: { request: { openProject: (project, options) => window.__opened.push({ project, options }) } } };
    window.PlatformAPI = { baseUrl: () => 'https://crm.test/v1/platform', request,
      publication: { invoke: (orgId, action, target, input, options) => request(`https://crm.test/v1/publication/organizations/${orgId}/actions/invoke`, { method: 'POST', body: { action, target, input, idempotencyKey: options.idempotencyKey } }),
        read: (orgId, source) => request(`https://crm.test/v1/publication/organizations/${orgId}/data/read`, { method: 'POST', body: source }) } };
  });
  for (const file of ['list-actions.js', 'messaging.js']) await page.addScriptTag({ content: (await lib(file)).replace("document.currentScript?.src || ''", `'https://crm.test/libraries/list-actions/${file}'`) });
  await page.evaluate((orgId) => FirstMateListActions.setCatalog(orgId, { version: '1', actions: [
    { id: 'text', label: 'Text', icon: 'fa-comment', group: 'bulk', subjects: ['project', 'contact'], run: { kind: 'handler', handler: 'text' }, automation: 'communications.sendSms.v1' },
    { id: 'email', label: 'Email', icon: 'fa-envelope', group: 'bulk', subjects: ['project', 'contact'], run: { kind: 'handler', handler: 'email' }, automation: 'communications.sendEmail.v1' },
    { id: 'direct_mail', label: 'Direct mail', icon: 'fa-envelopes-bulk', group: 'bulk', subjects: ['project', 'contact'], run: { kind: 'coming_soon', waitlist: 'direct_mail' } }
  ], menus: {} }), org);
  const run = (action, list = subjects) => page.evaluate(([id, orgId, items]) => { window.__result = FirstMateListActions.run(id, { subjects: items, orgId, anchor: document.getElementById('anchor'), scope: { kind: 'selection' } }); }, [action, org, list]);
  const invoked = (name) => calls.filter((c) => c.path.endsWith('/actions/invoke') && c.body.action === name);
  return { browser, page, calls, errors, state, run, invoked };
}
const fits = (page) => page.evaluate(() => { const sheet = document.querySelector('.flm-sheet').getBoundingClientRect(); return sheet.left >= 0 && sheet.right <= window.innerWidth + 0.5 && sheet.bottom <= window.innerHeight + 0.5 && document.documentElement.scrollWidth <= window.innerWidth; });

test('text: compose, review who is skipped and why, launch only on Send, then the result', async () => {
  const { browser, page, calls, errors, state, run, invoked } = await open();
  try {
    await mkdir(shots, { recursive: true });
    await run('text');
    const dialog = page.getByRole('dialog', { name: 'Text 4 people' });
    await dialog.getByLabel('Message').fill('Hi ');
    await dialog.getByRole('button', { name: 'First name', exact: true }).click();
    await dialog.getByLabel('Message').pressSequentially(', we are in your area');
    assert.equal(await dialog.getByLabel('Message').inputValue(), 'Hi {{first_name}}, we are in your area');
    await page.screenshot({ path: new URL('text-compose-1100.png', shots).pathname.slice(1) });
    await page.mouse.click(5, 5); assert.ok(await dialog.isVisible(), 'a click outside does not throw the message away');
    await dialog.getByRole('button', { name: 'Review', exact: true }).click();
    await dialog.getByText('1 of 4 will get it').waitFor();
    const save = invoked('phone-marketing.broadcast.save')[0].body;
    assert.equal(save.input.template, 'Hi {{first_name}}, we are in your area'); assert.equal(save.input.sender_identity_id, 'sender'); assert.equal(save.input.schedule.timezone, 'America/Chicago', "the company's own sending hours"); assert.equal(save.input.scheduled_for, '');
    assert.deepEqual(calls.find((c) => c.path.endsWith('/list-actions/audience')).body.subjects, [{ type: 'project', project_id: 'p1' }, { type: 'project', project_id: 'p2' }, { type: 'project', project_id: 'p3' }, { type: 'contact', contact_id: 'c9' }]);
    assert.deepEqual(invoked('phone-marketing.broadcast.audience.add')[0].body.input.contacts, [{ project_id: 'p1', contact_id: 'c1' }, { project_id: 'p2', contact_id: 'c2' }, { project_id: '', contact_id: 'c9' }]);
    for (const reason of ['Marketing consent is missing or withdrawn.', 'No mobile number, or the same number as someone else in the set', 'No contact on the project']) assert.ok(await dialog.getByText(reason).isVisible(), reason);
    assert.ok(await dialog.getByText('Hi Alice, we are in your area').isVisible());
    assert.equal(invoked('phone-marketing.broadcast.control').length, 0, 'nothing is launched before Send');
    await page.screenshot({ path: new URL('text-review-1100.png', shots).pathname.slice(1) });
    // Back keeps the message and the audience; the draft is saved again, the audience is not added twice.
    await dialog.getByRole('button', { name: 'Back', exact: true }).click();
    assert.equal(await dialog.getByLabel('Message').inputValue(), 'Hi {{first_name}}, we are in your area');
    await dialog.getByRole('button', { name: 'Review', exact: true }).click();
    await dialog.getByText('1 of 4 will get it').waitFor();
    assert.equal(invoked('phone-marketing.broadcast.audience.add').length, 1);
    await dialog.getByRole('button', { name: 'Text 1 person', exact: true }).click();
    await dialog.getByText('On its way.', { exact: false }).waitFor();
    const control = invoked('phone-marketing.broadcast.control');
    assert.equal(control.length, 1); assert.deepEqual({ action: control[0].body.input.action, confirmed: control[0].body.input.confirmed }, { action: 'start', confirmed: true });
    assert.equal(control[0].body.input.revision, state.textRevision - 1, 'launched at the revision that was reviewed');
    assert.equal(await dialog.locator('[data-flm-count="sent"]').textContent(), '1'); assert.equal(await dialog.locator('[data-flm-count="skipped"]').textContent(), '1');
    await page.screenshot({ path: new URL('text-result-1100.png', shots).pathname.slice(1) });
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    assert.equal((await page.evaluate(() => window.__result)).kind, 'text');
    assert.equal(invoked('phone-marketing.broadcast.control').length, 1, 'a launched broadcast is not canceled on close');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('text: one project opens the ordinary conversation, and closing a draft cancels it', async () => {
  const { browser, page, calls, errors, run, invoked } = await open();
  try {
    await run('text', [subjects[0]]);
    assert.deepEqual(await page.evaluate(async () => { await window.__result; return window.__opened; }), [{ project: { id: 'p1', name: 'Alice' }, options: { tab: 'comms' } }]);
    assert.equal(await page.locator('.flm-sheet').count(), 0); assert.equal(calls.length, 0);
    await run('text');
    const dialog = page.getByRole('dialog', { name: 'Text 4 people' });
    await dialog.getByRole('button', { name: 'Review', exact: true }).click();
    assert.ok(await dialog.getByText('Write a message.').isVisible());
    await dialog.getByLabel('Message').fill('Hello');
    await dialog.getByText('At a time').click();
    await dialog.getByRole('button', { name: 'Review', exact: true }).click();
    assert.ok(await dialog.getByText('Choose a time in the future.').isVisible());
    const later = new Date(Date.now() + 86400000); later.setSeconds(0, 0);
    await dialog.getByLabel('Date and time').fill(new Date(later.getTime() - later.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
    await dialog.getByRole('button', { name: 'Review', exact: true }).click();
    await dialog.getByRole('button', { name: 'Schedule for 1 person', exact: true }).waitFor();
    assert.equal(invoked('phone-marketing.broadcast.save')[0].body.input.scheduled_for, later.toISOString());
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.__result), false);
    await page.waitForTimeout(100);
    assert.deepEqual(invoked('phone-marketing.broadcast.control').map((c) => c.body.input.action), ['cancel'], 'an abandoned draft is canceled, never started');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('email: subject and message, skips with reasons, Send confirms, and it fits a phone', async () => {
  const { browser, page, calls, errors, run } = await open({ width: 390, height: 780 });
  try {
    await run('email');
    const dialog = page.getByRole('dialog', { name: 'Email 4 people' });
    await dialog.getByRole('button', { name: 'Review', exact: true }).click();
    assert.ok(await dialog.getByText('Write a subject.').isVisible());
    await dialog.getByLabel('Subject').fill('Spring check-up');
    await dialog.getByLabel('Message').fill('Hi {{name}},\nTime for your yearly roof check.');
    assert.ok(await fits(page)); await page.screenshot({ path: new URL('email-compose-390.png', shots).pathname.slice(1) });
    await dialog.getByRole('button', { name: 'Review', exact: true }).click();
    await dialog.getByText('1 of 4 will get it').waitFor();
    const saved = calls.find((c) => c.method === 'PUT' && /\/list-email\/runs\//.test(c.path)).body;
    assert.deepEqual({ subject: saved.subject, body: saved.body, revision: saved.revision }, { subject: 'Spring check-up', body: 'Hi {{name}},\nTime for your yearly roof check.', revision: 0 });
    assert.match(saved.footer, /stop getting marketing email/);
    for (const reason of ['Unsubscribed from marketing email', 'No email address', 'No contact on the project']) assert.ok(await dialog.getByText(reason).isVisible(), reason);
    assert.ok(await dialog.getByText('Spring check-up').isVisible());
    assert.equal(calls.filter((c) => c.path.endsWith('/control')).length, 0, 'nothing is sent before Send');
    assert.ok(await fits(page)); await page.screenshot({ path: new URL('email-review-390.png', shots).pathname.slice(1) });
    await dialog.getByRole('button', { name: 'Email 1 person', exact: true }).click();
    await dialog.getByText('Finished').waitFor();
    assert.equal(await dialog.getByText('On its way.', { exact: false }).isVisible(), false, 'a finished run no longer says it is on its way');
    assert.deepEqual(calls.filter((c) => c.path.endsWith('/control')).map((c) => ({ action: c.body.action, confirmed: c.body.confirmed })), [{ action: 'start', confirmed: true }]);
    assert.ok(await dialog.getByText('Unsubscribed from marketing email').isVisible());
    assert.ok(await fits(page)); await page.screenshot({ path: new URL('email-result-390.png', shots).pathname.slice(1) });
    // Past sends, from the sheet's header on the next open.
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await run('email');
    await page.getByRole('button', { name: 'Past sends', exact: true }).click();
    const past = page.getByRole('dialog', { name: 'Past sends' });
    await past.getByText('CRM text, 12/2').waitFor(); assert.equal(await past.getByText('Draft', { exact: true }).count(), 0);
    await past.getByRole('button', { name: /Spring check-up/ }).click();
    await past.locator('[data-flm-count="sent"]').waitFor();
    assert.ok(await fits(page)); await page.screenshot({ path: new URL('past-sends-390.png', shots).pathname.slice(1) });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('direct mail: the notice says it is coming, joining is saved, and it then shows they are on the list', async () => {
  const { browser, page, errors, run, invoked } = await open();
  try {
    await run('direct_mail');
    const join = page.getByRole('button', { name: 'Join the waitlist', exact: true });
    await join.waitFor(); await page.waitForFunction(() => !document.querySelector('[data-flm-join]')?.disabled);
    assert.ok(await page.getByText('Coming soon', { exact: true }).isVisible()); assert.ok(await page.getByText(/postcards, letters and other print/).isVisible());
    await page.screenshot({ path: new URL('direct-mail-1100.png', shots).pathname.slice(1) });
    await join.click();
    await page.getByText('You are on the waitlist.', { exact: false }).waitFor();
    assert.deepEqual(invoked('list-actions.waitlist.join').map((c) => ({ input: c.body.input, target: c.body.target, keyed: Boolean(c.body.idempotencyKey) })), [{ input: { waitlist: 'direct_mail' }, target: { scope: 'organization', organizationId: org }, keyed: true }]);
    assert.equal(await page.evaluate(() => window.__result), false, 'nothing was done to the rows');
    await page.keyboard.press('Escape');
    await run('direct_mail');
    await page.getByText('You are on the waitlist.', { exact: false }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Join the waitlist', exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
