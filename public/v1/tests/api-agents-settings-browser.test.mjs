// Settings › API & agents (libraries/apps/settings/api-agents.js, docs/architecture/api-access.md): make a key, copy it
// and its setup, revoke with confirmation, one list (everyone's connections for administrators, GP-647), and who-to-ask
// notices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const ORIGIN = 'https://agents.test';
const library = (path) => readFile(new URL(`../../libraries/${path}`, import.meta.url), 'utf8');
const shot = (name) => new URL(`../../../output/api-agents-settings/${name}.png`, import.meta.url).pathname.replace(/^\/(C:)/, '$1');
const DAY = 86_400_000;

function fixture(options = {}) {
  const now = Date.now();
  const state = {
    options: { ok: true, user_id: 'alice', enabled: true, may_connect: true, may_write: true, is_admin: true, client_kinds: ['claude', 'codex', 'cursor', 'antigravity', 'chatgpt', 'other'], mcp_path: '/v1/api/mcp', ...options },
    connections: [
      { id: 'conn_old', organization_id: 'org1', user_id: 'alice', name: 'Old laptop', client_kind: 'claude', scope: 'read', credential_kind: 'key', prefix: 'fmpk_oldold', created_at: now - 200 * DAY, expires_at: now - 10 * DAY, last_used_at: 0, uses: 0, revoked_at: 0, revoked_by: '', active: false },
      { id: 'conn_bob', organization_id: 'org1', user_id: 'bob', name: 'Bob’s Cursor', client_kind: 'cursor', scope: 'read_write', credential_kind: 'key', prefix: 'fmpk_bobbob', created_at: now - 5 * DAY, expires_at: now + 85 * DAY, last_used_at: now - DAY, uses: 4, revoked_at: 0, revoked_by: '', active: true }
    ],
    writes: []
  };
  return state;
}

async function open(state, viewport = { width: 1100, height: 900 }) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const context = await browser.newContext({ viewport });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/images/logo_square.png') return route.fulfill({ contentType: 'image/png', body: await readFile(new URL('../../images/logo_square.png', import.meta.url)) });
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<style>body{font-family:Arial;margin:0;background:#f8fafc}#root{padding:20px;max-width:100%}</style><div id="root"></div>' });
    const base = '/v1/api/organizations/org1/connections';
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    // Like the server (Fastify): a JSON content type with an empty body is refused.
    if (/application\/json/.test(req.headers()['content-type'] || '') && !req.postData()) return json({ ok: false, message: 'Body cannot be empty when content-type is set to \'application/json\'' }, 400);
    if (url.pathname === '/v1/integrations/organizations/org1/connections') return json({ connections: [] });
    if (url.pathname === `${base}/options`) return json(state.options);
    if (url.pathname === base && req.method() === 'GET') {
      const all = url.searchParams.get('all') === '1';
      const list = all ? state.connections.map((c) => ({ ...c, person_name: c.user_id === 'alice' ? 'Alice Admin' : 'Bob Builder' })) : state.connections.filter((c) => c.user_id === 'alice');
      return json({ ok: true, connections: list });
    }
    if (url.pathname === base && req.method() === 'POST') {
      const body = req.postDataJSON();
      state.writes.push({ method: 'POST', body, csrf: req.headers()['x-csrf-token'] });
      const now = Date.now();
      const connection = { id: 'conn_new', organization_id: 'org1', user_id: 'alice', name: body.name, client_kind: body.client_kind, scope: body.scope, credential_kind: 'key', prefix: 'fmpk_abcdef', created_at: now, expires_at: now + body.days * DAY, last_used_at: 0, uses: 0, revoked_at: 0, revoked_by: '', active: true };
      state.connections.unshift(connection);
      return json({ ok: true, key: 'fmpk_abcdefSECRETSECRETSECRETSECRETSECRETSECRET', connection }, 201);
    }
    if (url.pathname.startsWith(`${base}/`) && req.method() === 'DELETE') {
      const id = decodeURIComponent(url.pathname.slice(base.length + 1));
      state.writes.push({ method: 'DELETE', id, csrf: req.headers()['x-csrf-token'] });
      const connection = state.connections.find((c) => c.id === id);
      Object.assign(connection, { revoked_at: Date.now(), revoked_by: 'alice', active: false });
      return json({ ok: true, connection });
    }
    return json({ ok: false, message: 'unexpected ' + url.pathname }, 404);
  });
  await page.goto(ORIGIN);
  await page.evaluate(() => { document.cookie = 'fm_platform_session_csrf=csrf-fixture'; });
  await page.addScriptTag({ content: await library('api-access/agent-setup.js') });
  await page.addScriptTag({ content: await library('apps/settings/api-agents.js') });
  await page.evaluate(() => { window.__handle = window.FirstMateApiAgents.mount(document.querySelector('#root'), { orgId: 'org1' }); });
  return { browser, page, errors };
}

test('make a key, see it once with the agent setup, copy it, then revoke it after confirming', async () => {
  const state = fixture({ is_admin: false });
  const { browser, page, errors } = await open(state);
  try {
    // What an agent may and may not do is a row of short chips, with the detail in each tooltip.
    await page.locator('[data-api-rules]').getByText('No texts, emails or calls', { exact: true }).waitFor();
    assert.equal(await page.locator('[data-api-rules] [title="Send texts, emails or calls."]').count(), 1);
    assert.equal(await page.getByRole('tab').count(), 0, 'one page, no tabs');
    // Only active keys show at first; the expired one is behind a link.
    await page.locator('[data-api-empty]').waitFor();
    assert.equal(await page.locator('[data-connection="conn_old"]').count(), 0);
    await page.getByRole('button', { name: 'Show revoked and expired (1)' }).click();
    await page.locator('[data-connection="conn_old"][data-status="expired"]').waitFor();
    // Someone else's key is not in a non-administrator's list, and there is no person column.
    assert.equal(await page.locator('[data-connection="conn_bob"]').count(), 0);
    assert.equal(await page.locator('[data-person]').count(), 0);

    await page.getByRole('button', { name: 'New key' }).first().click();
    await page.getByRole('button', { name: 'Create key' }).click();
    await page.getByText('Give the key a name.', { exact: true }).waitFor();
    await page.getByLabel('Name', { exact: true }).fill('Codex on my desktop');
    await page.getByLabel('Codex', { exact: true }).check();
    await page.getByLabel(/Read and make changes/).check();
    await page.getByLabel('Expires after', { exact: true }).selectOption('30');
    await page.getByRole('button', { name: 'Create key' }).click();
    await page.locator('[data-api-created]').waitFor();
    const post = state.writes.find((w) => w.method === 'POST');
    assert.deepEqual(post.body, { name: 'Codex on my desktop', client_kind: 'codex', scope: 'read_write', days: 30 });
    assert.equal(post.csrf, 'csrf-fixture');

    const key = 'fmpk_abcdefSECRETSECRETSECRETSECRETSECRETSECRET';
    assert.equal(await page.locator('[data-api-key]').textContent(), key);
    // The chosen agent's setup comes first, with the real origin, the MCP path and the key.
    const codex = await page.locator('[data-setup="codex"] pre').textContent();
    assert.match(codex, /\[mcp_servers\.firstmate\]/);
    assert.ok(codex.includes(`url = "${ORIGIN}/v1/api/mcp"`));
    assert.ok(codex.includes(`"Authorization" = "Bearer ${key}"`));
    assert.equal(await page.locator('[data-setup="claude-code"]').isVisible(), false, 'other setups start folded');
    await page.getByText('Other setups', { exact: true }).click();
    assert.ok((await page.locator('[data-setup="claude-code"] pre').textContent()).includes(`claude mcp add --transport http firstmate ${ORIGIN}/v1/api/mcp`));
    assert.ok((await page.locator('[data-setup="cursor"] pre').textContent()).includes('"headers"'));
    assert.ok((await page.locator('[data-setup="antigravity"] pre').textContent()).includes('"serverUrl"'));
    assert.ok((await page.locator('[data-setup="curl"]').textContent()).includes('tools/list'));

    await page.locator('[data-action="copy"][data-copy="key"]').click();
    await page.locator('[data-action="copy"][data-copy="key"][data-copied="1"]').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), key);
    await page.locator('[data-setup="codex"] [data-action="copy"]').click();
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'), codex);

    await mkdir(new URL('../../../output/api-agents-settings/', import.meta.url), { recursive: true });
    await page.screenshot({ path: shot('created-desktop'), fullPage: true });

    await page.getByRole('button', { name: 'Done' }).click();
    assert.equal(await page.locator('[data-api-key]').count(), 0, 'the key is never shown again');
    const row = page.locator('[data-connection="conn_new"]');
    await row.locator('[role="cell"]').getByText('Read & make changes', { exact: true }).waitFor();
    await row.getByRole('button', { name: /Revoke/ }).click();
    await page.getByText('Revoke “Codex on my desktop”?', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(state.writes.filter((w) => w.method === 'DELETE').length, 0, 'cancel revokes nothing');
    await row.getByRole('button', { name: /Revoke/ }).click();
    await page.getByRole('button', { name: 'Revoke key' }).click();
    await page.getByText('“Codex on my desktop” was revoked.', { exact: true }).waitFor();
    assert.deepEqual(state.writes.filter((w) => w.method === 'DELETE').map((w) => [w.id, w.csrf]), [['conn_new', 'csrf-fixture']]);
    // Revoked and expired keys are already shown (opened above), so the key stays in the list, marked.
    await page.locator('[data-connection="conn_new"][data-status="revoked"] [role="cell"]').getByText('Revoked', { exact: true }).waitFor();

    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll on a phone');
    await page.screenshot({ path: shot('mine-mobile'), fullPage: true });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('administrators see everyone’s connections in the same list, with whose each is, and can revoke anyone’s', async () => {
  const state = fixture();
  const { browser, page, errors } = await open(state);
  try {
    const bob = page.locator('[data-connections] [data-connection="conn_bob"]');
    await bob.locator('[data-person]').getByText('Bob Builder', { exact: true }).waitFor();
    await bob.locator('[role="cell"]').getByText('Read & make changes', { exact: true }).waitFor();
    assert.equal(await page.getByRole('tab').count(), 0, 'one page, no tabs');
    await page.getByText('Everyone in your organization', { exact: true }).waitFor();
    // Administrators make their own keys from the same list; theirs read "You".
    await page.getByRole('button', { name: 'New key' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Admin Claude');
    await page.getByRole('button', { name: 'Create key' }).click();
    await page.locator('[data-api-created]').waitFor();
    await page.getByRole('button', { name: 'Done' }).click();
    await page.locator('[data-connection="conn_new"][data-mine] [data-person]').getByText('You', { exact: true }).waitFor();
    await page.screenshot({ path: shot('everyone-desktop'), fullPage: true });
    await bob.getByRole('button', { name: /Revoke/ }).click();
    await page.getByText(/This connection belongs to Bob Builder/).waitFor();
    await page.getByRole('button', { name: 'Revoke key' }).click();
    await page.getByText('“Bob’s Cursor” was revoked.', { exact: true }).waitFor();
    assert.equal(await page.locator('[data-connection="conn_bob"]').count(), 0, 'a revoked connection leaves the active list');
    assert.deepEqual(state.writes.filter((w) => w.method === 'DELETE').map((w) => w.id), ['conn_bob']);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll on a phone');
    await page.screenshot({ path: shot('everyone-mobile'), fullPage: true });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('without write permission keys are read only; without connect permission or with the API off the page says who to ask', async () => {
  {
    const state = fixture({ may_write: false, is_admin: false });
    const { browser, page, errors } = await open(state);
    try {
      assert.equal(await page.locator('[data-person]').count(), 0);
      await page.getByRole('button', { name: 'New key' }).click();
      await page.locator('[data-read-only-note]').waitFor();
      assert.equal(await page.getByLabel(/Read and make changes/).count(), 0);
      await page.getByLabel('Name', { exact: true }).fill('Read only Claude');
      await page.getByRole('button', { name: 'Create key' }).click();
      await page.locator('[data-api-created]').waitFor();
      assert.equal(state.writes[0].body.scope, 'read');
      assert.equal(state.writes[0].body.client_kind, 'claude');
      assert.ok(await page.locator('[data-setup="claude-code"]').isVisible());
      assert.ok(await page.locator('[data-setup="claude-app"]').isVisible(), 'both Claude setups show for Claude');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  }
  {
    const { browser, page, errors } = await open(fixture({ may_connect: false, may_write: false, is_admin: false }));
    try {
      await page.locator('[data-api-denied]').getByText('Your role cannot connect agents').waitFor();
      assert.equal(await page.getByRole('button', { name: 'New key' }).count(), 0);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  }
  {
    const { browser, page, errors } = await open(fixture({ enabled: false, may_connect: false, may_write: false }));
    try {
      await page.locator('[data-api-off]').getByText('The FirstMate API is turned off').waitFor();
      assert.equal(await page.locator('[data-connections]').count(), 0);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  }
});

test('Connections finds MCP by client, uses the shared panel and shows sign-in steps without making a key', async () => {
  const { browser, page, errors } = await open(fixture());
  try {
    await page.addScriptTag({ content: await library('apps/settings/connections.js') });
    await page.evaluate(async () => {
      window.__handle.destroy();
      const host = document.createElement('main');
      document.body.replaceChildren(host);
      window.PlatformAPI = { appFlags: { has: (group, key) => key === 'api_access' } };
      window.__handle = await window.FirstMateConnections.mount(host, { orgId: 'org1' });
    });
    const row = page.locator('[data-service="api_access"]');
    for (const term of ['MCP', 'Claude', 'Codex', 'ChatGPT', 'Cursor', 'API keys']) {
      await page.locator('[data-search]').fill(term);
      assert.ok(await row.isVisible(), term);
    }
    await row.click();
    await page.locator('[data-connection-panel] .cx-card [data-install="codex"]').waitFor();
    assert.match(await page.locator('[data-install]').innerText(), /codex mcp add firstmate --url https:\/\/agents.test\/v1\/api\/mcp/);
    await page.locator('[data-copy="server"]').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), ORIGIN + '/v1/api/mcp');
    for (const width of [1100, 375]) {
      await page.setViewportSize({ width, height: 850 });
      for (const client of ['claude-code','cursor','antigravity','claude-app','chatgpt','mcp','codex']) {
        await page.selectOption('[data-agent-client]', client);
        await page.locator(`[data-install="${client}"]`).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), client);
        assert.equal(await page.locator('[data-api-key]').count(), 0);
      }
      await page.screenshot({path:shot('connections-' + width),fullPage:true});
    }
    const revoke = page.locator('[data-connection="conn_bob"] [data-action="revoke"]');
    await revoke.scrollIntoViewIfNeeded();
    assert.ok(await revoke.evaluate(el => el.getBoundingClientRect().right <= el.closest('.fmapi-table').getBoundingClientRect().right));
    await page.locator('.ls-btn[data-action="new"]').click();
    assert.ok(await page.locator('input[value="read"]').isChecked());
    await page.locator('[data-back]').click();
    await row.waitFor();
    await page.evaluate(async () => { window.PlatformAPI.appFlags.has = () => false; await window.__handle.refresh(); });
    assert.equal(await row.count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
