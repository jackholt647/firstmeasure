// Text and email blasts (docs/architecture/blasts.md) in Chromium: the real blast library, the real flow player
// (libraries/flows/agentic.js) and the real assistant library, against stubbed routes (setup, recipients, the flow's
// conversation, the email run) and a stubbed publication API for the SMS broadcast, so every send is stubbed. Covers the
// recipients (who is left out and why, unticking), merge fields and the phone bubble, the send path with only the
// ticked people and the progress, an email scheduled with its unsubscribe footer, 'needs setup' opening nothing, the
// agent filling the message beside the conversation, and the phone's bottom tray. BLAST_SCREENSHOTS keeps screenshots.
// node --test tests/blast-browser.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const ORIGIN = 'http://fm.test';
const SHOTS = process.env.BLAST_SCREENSHOTS || '';
const FLOW_ENTRY = JSON.parse(await readFile(new URL('../public/v1/tests/fixtures/blast-flow.json', import.meta.url), 'utf8'));
const FLOW = { id: 'blast', version: 1, name: FLOW_ENTRY.definition.name, agent: FLOW_ENTRY.definition.agent, steps: FLOW_ENTRY.definition.steps.map((s) => ({ id: s.id, title: s.title })) };
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };

// Who the stubbed server says each contact is (comms/blast.ts answers one row per subject).
const PEOPLE = {
  c_ann: { name: 'Ann Lee', first_name: 'Ann', last_name: 'Lee', phone: '+15135550101', email: 'ann@example.com' },
  c_bob: { name: 'Bob Ray', first_name: 'Bob', last_name: 'Ray', phone: '', email: 'bob@example.com' },
  c_cy: { name: 'Cy Fox', first_name: 'Cy', last_name: 'Fox', phone: '+15135550103', email: '', opted_out: true },
  c_di: { name: 'Di Moss', first_name: 'Di', last_name: 'Moss', phone: '+15135550104', email: 'di@example.com' },
  c_ed: { name: 'Ed Lane', first_name: 'Ed', last_name: 'Lane', phone: '+15135550101', email: 'ann@example.com' },
  c_fay: { name: 'Fay Hale', first_name: 'Fay', last_name: 'Hale', phone: '+15135550106', email: 'fay@example.com', unsubscribed: true }
};
const SUBJECTS = Object.keys(PEOPLE).map((id, i) => ({ type: 'project', project_id: `p${i}`, contact_id: id }));

const PAGE = (agent) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif;background:#f0f2f5}</style>
<script>
  window.Portal = { appFlags: { current: () => ({}), has: () => true } };
  window.__APP = { orgId: 'org_test' };
  window.__invokes = []; window.__sent = []; window.__replies = []; window.__reports = 0;
  const req = async (url, options = {}) => {
    const res = await fetch(url, { method: options.method || 'GET', headers: { 'content-type': 'application/json' }, body: options.body ? JSON.stringify(options.body) : undefined });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { const error = new Error(body.message || body.error || 'failed'); error.status = res.status; throw error; }
    return body;
  };
  // The SMS broadcast's published actions, stubbed: nothing is sent.
  let revision = 0, audience = 0;
  window.PlatformAPI = { request: req, publication: {
    invoke: async (org, action, target, input) => { window.__invokes.push({ action, id: target.id, input }); revision++; if (action === 'phone-marketing.broadcast.audience.add') audience += input.contacts.length; return { value: { revision } }; },
    read: async () => { window.__reports++; const sent = Math.min(audience, window.__reports); return { status: 'ready', value: { status: sent >= audience ? 'completed' : 'running', counts: { total: audience, sent, delivered: 0, failed: 0, skipped: 0 } } }; }
  } };
  window.PlatformAttention = { every: (ms, fn) => { const t = setInterval(fn, 200); return { stop: () => clearInterval(t) }; } };
  const THREAD = { id: 'thr_bl', title: 'Text blast' };
  window.__messages = [{ id: 'o1', role: 'assistant', content: ${JSON.stringify(FLOW_ENTRY.definition.agent.opening[0].content)}, data: { source: 'agentic_flow_opening', flow_id: 'blast', suggested_replies: ['Write a friendly check-in'], renders: [{ type: 'agentic_widget', widget: 'blast', inline: true }] } }];
  window.AssistantAPI = {
    context: async () => ({ main_thread: null, threads: [], agents: [], dashboard: [] }),
    thread: async () => ({ thread: THREAD, messages: JSON.parse(JSON.stringify(window.__messages)) }),
    send: async (org, thread, body) => {
      window.__sent.push(body);
      const reply = window.__replies.shift() || { id: 'r' + window.__sent.length, role: 'assistant', content: 'Okay.', data: {} };
      window.__messages.push({ id: 'u' + window.__sent.length, role: 'user', content: body.message, data: {} }, reply);
      return { assistant_message: reply, thread: THREAD };
    }
  };
</script>
${agent ? '<script src="/libraries/doc-markdown/firstmate-markdown.js"></script>\n<script src="/libraries/platform-assistant/platform-assistant.js"></script>' : ''}
<script src="/libraries/blast/blast.js"></script>
</head><body></body></html>`;

function server({ setup = 'ready', schedule = false } = {}){
  const log = { recipients: [], conversations: [], runs: [], audience: [], control: [], actions: [] };
  const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  let reports = 0, audienceCount = 0;
  return {
    log,
    handle(request){
      const url = new URL(request.url()), p = url.pathname, method = request.method();
      if (p === '/v1/comms/organizations/org_test/blast/setup') return json(200, { ok: true, channel: url.searchParams.get('channel'), status: setup, schedule, reason: setup === 'ready' ? '' : 'no_line', senders: setup === 'ready' ? [{ id: 'line1', label: 'Main line', address: '+15135550100' }] : [] });
      if (p === '/v1/comms/organizations/org_test/blast/recipients') {
        const body = request.postDataJSON(); log.recipients.push(body);
        const seen = new Set();
        const recipients = body.subjects.map((s) => {
          const person = PEOPLE[s.contact_id], address = body.channel === 'sms' ? person.phone : person.email;
          let excluded = !address ? (body.channel === 'sms' ? 'no_phone' : 'no_email') : body.channel === 'sms' && person.opted_out ? 'opted_out' : body.channel === 'email' && person.unsubscribed ? 'unsubscribed' : seen.has(address) ? 'duplicate' : '';
          if (!excluded) seen.add(address);
          const { phone, email, opted_out, unsubscribed, ...names } = person;
          return { key: `${s.project_id}:${s.contact_id}`, project_id: s.project_id, contact_id: s.contact_id, company_name: '', ...names, address, excluded };
        });
        return json(200, { ok: true, channel: body.channel, recipients });
      }
      if (p === '/v1/crm/organizations/org_test/schedule-actions' && method === 'POST') { log.actions.push(request.postDataJSON()); return json(200, { ok: true, action: { id: 'sact_1' } }); }
      if (p === '/v1/flows/organizations/org_test/agentic/blast/conversation') { log.conversations.push(request.postDataJSON()); return json(200, { ok: true, thread: { id: 'thr_bl', title: 'Text blast' }, flow: FLOW }); }
      const run = p.match(/^\/v1\/comms\/organizations\/org_test\/list-email\/runs\/([^/]+)(\/[a-z]+)?$/);
      if (run) {
        const [, id, suffix = ''] = run;
        if (!suffix && method === 'PUT') { log.runs.push({ id, ...request.postDataJSON() }); return json(200, { ok: true, run: { id, revision: 1 } }); }
        if (suffix === '/audience') { const body = request.postDataJSON(); log.audience.push(body); audienceCount += body.contacts.length; return json(200, { ok: true, revision: body.revision + 1 }); }
        if (suffix === '/control') { log.control.push(request.postDataJSON()); return json(200, { ok: true, run: { id, revision: 3, status: 'running' } }); }
        if (suffix === '/report') { reports++; return json(200, { ok: true, status: 'running', counts: { total: audienceCount, sent: 0, delivered: 0, failed: 0, skipped: 0, pending: audienceCount } }); }
      }
      return json(404, { error: 'not_found' });
    }
  };
}

async function withPage(viewport, run, { agent = false, ...options } = {}){
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const api = server(options);
  try {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return url.hostname.endsWith('cdnjs.cloudflare.com') ? route.continue().catch(() => route.abort()) : route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE(agent) });
      if (url.pathname.startsWith('/v1/')) return route.fulfill(api.handle(route.request()));
      try { return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'application/octet-stream', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    await page.goto(`${ORIGIN}/`);
    await run(page, api);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
const shot = async (page, name) => { if (!SHOTS) return; await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const openBlast = (page, channel, extra = {}) => page.evaluate(({ channel, subjects, extra }) => {
  window.__done = [];
  window.__blast = window.FirstMateBlast.open({ channel, organizationId: 'org_test', selection: { subjects, source: { kind: 'stage', label: 'Appointment' } }, onDone: (r) => window.__done.push(r), ...extra });
  window.__blast.result.then((r) => { window.__result = r; });
}, { channel, subjects: SUBJECTS, extra });
const F = '.fmbl';

test('merge fields, segments and recipients merged across chunks (the pure model)', async () => {
  await withPage({ width: 800, height: 600 }, async (page) => {
    const out = await page.evaluate(() => {
      const m = window.FirstMateBlast.model;
      const rows = m.mergeRecipients([[{ key: 'a', contact_id: 'a', address: '+1', excluded: '' }, { key: 'b', contact_id: 'b', address: '', excluded: 'no_phone' }], [{ key: 'c', contact_id: 'c', address: '+1', excluded: '' }, { key: 'd', contact_id: 'a', address: '+2', excluded: '' }]]);
      return {
        merged: rows.map((r) => r.excluded),
        chosen: m.chosen(rows, new Set(['a'])).length,
        out: m.exclusions(rows),
        render: m.renderMerge('Hi {{first_name}} {{last_name}}, {{company_name}} {{phone}}', { first_name: 'Ann', last_name: 'Lee', company_name: '' }),
        unknown: m.unknownMergeFields('{{first_name}} {{contact.name}}'),
        seg160: m.smsCount('x'.repeat(160)).segments, seg161: m.smsCount('x'.repeat(161)).segments, emoji: m.smsCount('Hi 🌩️').unicode,
        subjects: m.subjectsOf({ subjects: [{ type: 'project', project_id: 'p1' }, { type: 'project', project_id: 'p1' }], contact_ids: ['c1'] }).length,
        progress: m.progressOf({ status: 'running', counts: { total: 42, sent: 30, delivered: 8, failed: 1 } })
      };
    });
    assert.deepEqual(out.merged, ['', 'no_phone', 'duplicate', 'duplicate'], 'a second chunk\'s repeat of an address or a person is a duplicate');
    assert.equal(out.chosen, 0, 'unticked people are not sent to');
    assert.deepEqual(out.out, [{ reason: 'no_phone', n: 1 }, { reason: 'duplicate', n: 2 }]);
    assert.equal(out.render, 'Hi Ann Lee,  {{phone}}');
    assert.deepEqual(out.unknown, ['contact.name']);
    assert.deepEqual([out.seg160, out.seg161, out.emoji], [1, 2, true]);
    assert.equal(out.subjects, 2);
    assert.equal(out.progress.sent, 38);
    assert.equal(out.progress.waiting, 3);
  });
});

test('a text blast: who is left out and why, unticking, the phone bubble, and the send path with only the ticked people', async () => {
  await withPage({ width: 1280, height: 860 }, async (page, api) => {
    await openBlast(page, 'sms', { agent: false });
    await page.waitForSelector(`${F} [data-bl-count]`);
    assert.equal(api.log.recipients[0].channel, 'sms');
    assert.equal(api.log.recipients[0].subjects.length, 6);
    // 6 picked: Bob has no phone, Cy opted out, Ed has Ann's number.
    assert.match(await page.locator(`${F} [data-bl-count]`).innerText(), /^3 people$/);
    assert.match(await page.locator(`${F} [data-bl-out]`).innerText(), /3 left out automatically/);
    assert.equal(await page.locator(`${F} [data-bl-reason="no_phone"] b`).innerText(), '1');
    assert.equal(await page.locator(`${F} [data-bl-reason="opted_out"] b`).innerText(), '1');
    assert.equal(await page.locator(`${F} [data-bl-reason="duplicate"] b`).innerText(), '1');
    assert.match(await page.locator(`${F} .fmbl-source`).innerText(), /Appointment stage · 6 selected/);
    // The list: untick Di.
    await page.click(`${F} [data-bl-list]`);
    await page.click(`${F} [data-bl-tick="p3:c_di"]`);
    assert.match(await page.locator(`${F} [data-bl-count]`).innerText(), /^2 people$/);
    // Who was left out, by name.
    await page.click(`${F} [data-bl-out-toggle]`);
    assert.match(await page.locator(`${F} [data-bl-row="p2:c_cy"]`).innerText(), /Cy Fox[\s\S]*Opted out of texts/);
    // The message: a merge field from the chips; the bubble shows it for a real recipient.
    await page.fill(`${F} [data-bl-body]`, 'Hi , storm crews are nearby this week.');
    await page.focus(`${F} [data-bl-body]`);
    await page.evaluate(() => { const t = document.querySelector('.fmbl [data-bl-body]'); t.selectionStart = t.selectionEnd = 3; });
    await page.click(`${F} [data-bl-field="first_name"]`);
    assert.equal(await page.inputValue(`${F} [data-bl-body]`), 'Hi {{first_name}}, storm crews are nearby this week.');
    assert.equal(await page.locator(`${F} [data-bl-bubble]`).innerText(), 'Hi Ann, storm crews are nearby this week.');
    assert.match(await page.locator(`${F} [data-bl-meter]`).innerText(), /41 characters[\s\S]*1 segment/);
    await page.click(`${F} [data-bl-next]`);
    assert.equal(await page.locator(`${F} [data-bl-bubble]`).innerText(), 'Hi Fay, storm crews are nearby this week.', 'the preview steps through the people who get it');
    // A field that does not exist stops the send.
    await page.fill(`${F} [data-bl-body]`, 'Hi {{contact.first_name}}');
    await page.click(`${F} [data-bl-send]`);
    assert.match(await page.locator(`${F} [data-bl-error]`).innerText(), /contact\.first_name/);
    await page.fill(`${F} [data-bl-body]`, 'Hi {{first_name}}, storm crews are nearby this week.');
    // Until scheduled blasts live on schedule events, it sends now only.
    assert.equal(await page.locator(`${F} [data-bl-mode]`).count(), 0);
    assert.equal(await page.locator(`${F} [data-bl-now]`).count(), 1);
    // Send: confirm first, then the broadcast with only the ticked people.
    assert.match(await page.locator(`${F} [data-bl-send]`).innerText(), /Text 2 people/);
    await page.click(`${F} [data-bl-send]`);
    assert.match(await page.locator(`${F} [data-bl-confirm] h4`).innerText(), /Text 2 people now\?/);
    assert.equal(await page.evaluate(() => window.__invokes.length), 0, 'nothing is written before the person confirms');
    await page.click(`${F} [data-bl-go]`);
    await page.waitForFunction(() => /2 of 2 sent/.test(document.querySelector('.fmbl [data-bl-progress-line]')?.textContent || ''));
    const invokes = await page.evaluate(() => window.__invokes);
    assert.deepEqual(invokes.map((i) => i.action), ['phone-marketing.broadcast.save', 'phone-marketing.broadcast.audience.add', 'phone-marketing.broadcast.control']);
    assert.equal(invokes[0].input.template, 'Hi {{first_name}}, storm crews are nearby this week.');
    assert.equal(invokes[0].input.sender_identity_id, 'line1');
    assert.equal(invokes[0].input.scheduled_for, '');
    assert.deepEqual(invokes[1].input.contacts, [{ project_id: 'p0', contact_id: 'c_ann' }, { project_id: 'p5', contact_id: 'c_fay' }], 'only the ticked people');
    assert.deepEqual({ action: invokes[2].input.action, confirmed: invokes[2].input.confirmed }, { action: 'start', confirmed: true });
    assert.equal(new Set(invokes.map((i) => i.id)).size, 1, 'one broadcast');
    assert.match(await page.locator(`${F} [data-bl-progress-line]`).innerText(), /Finished: 2 of 2 sent/);
    const result = await page.evaluate(() => window.__result);
    assert.deepEqual({ status: result.status, channel: result.channel, recipients: result.recipients }, { status: 'sent', channel: 'sms', recipients: 2 });
    assert.equal((await page.evaluate(() => window.__done)).length, 1, 'onDone runs once');
  });
});

test('an email blast: subject, body and the unsubscribe footer in the preview, scheduled on a schedule event (the one clock)', async () => {
  await withPage({ width: 1280, height: 860 }, async (page, api) => {
    await openBlast(page, 'email', { agent: false });
    await page.waitForSelector(`${F} [data-bl-count]`);
    // Cy has no email, Ed has Ann's address, Fay unsubscribed.
    assert.match(await page.locator(`${F} [data-bl-count]`).innerText(), /^3 people$/);
    assert.equal(await page.locator(`${F} [data-bl-reason="unsubscribed"] b`).innerText(), '1');
    assert.equal(await page.locator(`${F} [data-bl-reason="no_email"] b`).innerText(), '1');
    await page.fill(`${F} [data-bl-subject]`, 'After the storm, {{first_name}}');
    await page.fill(`${F} [data-bl-body]`, 'Hi {{first_name}},\n\nWe can check your roof this week.');
    assert.equal(await page.locator(`${F} [data-bl-mail-subject]`).innerText(), 'After the storm, Ann');
    assert.match(await page.locator(`${F} [data-bl-mail-body]`).innerText(), /^Hi Ann,/);
    assert.match(await page.locator(`${F} [data-bl-footer]`).innerText(), /stop getting marketing email[\s\S]*unsubscribe link/);
    // Schedule: a time is required, then it goes to the run's scheduled_for.
    await page.click(`${F} [data-bl-mode="later"]`);
    await page.click(`${F} [data-bl-send]`);
    assert.match(await page.locator(`${F} [data-bl-error]`).innerText(), /time in the future/);
    const at = await page.evaluate(() => { const d = new Date(Date.now() + 2 * 86400000); d.setHours(9, 30, 0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); });
    await page.fill(`${F} [data-bl-at]`, at);
    await page.dispatchEvent(`${F} [data-bl-at]`, 'change');
    assert.match(await page.locator(`${F} [data-bl-send]`).innerText(), /Schedule for 3 people/);
    await page.click(`${F} [data-bl-send]`);
    await page.click(`${F} [data-bl-go]`);
    await page.waitForSelector(`${F} [data-bl-scheduled]`);
    assert.equal(api.log.runs.length, 1);
    assert.equal(api.log.runs[0].subject, 'After the storm, {{first_name}}');
    assert.match(api.log.runs[0].footer, /stop getting marketing email/);
    assert.equal(api.log.runs[0].scheduled_for, '', 'the writer never gets a time: the event is the clock');
    assert.deepEqual(api.log.audience[0].contacts.map((c) => c.contact_id), ['c_ann', 'c_bob', 'c_di']);
    assert.deepEqual(api.log.control, [], 'prepared, not started');
    assert.equal(api.log.actions.length, 1);
    assert.deepEqual({ ...api.log.actions[0], label: undefined, time_zone: undefined }, { type_id: 'marketing_email', label: undefined, input: {}, audience: { kind: 'broadcast', channel: 'email', run_id: api.log.runs[0].id }, start_at: new Date(at).toISOString(), repeat: null, time_zone: undefined });
    assert.ok(api.log.actions[0].time_zone, 'the person\'s own time zone goes with it');
    const scheduled = await page.evaluate(() => window.__result);
    assert.equal(scheduled.status, 'scheduled');
    assert.equal(scheduled.id, api.log.runs[0].id);
    assert.equal(await page.evaluate(() => window.__invokes.length), 0, 'no text was involved');
  }, { schedule: true });
});

test('needs setup: nothing opens and the result says so, for the menu\'s Set up pill', async () => {
  await withPage({ width: 1280, height: 860 }, async (page, api) => {
    await openBlast(page, 'sms');
    await page.waitForFunction(() => window.__result);
    const result = await page.evaluate(() => window.__result);
    assert.deepEqual(result, { status: 'needs_setup', channel: 'sms', reason: 'no_line' });
    assert.equal(await page.locator('[data-fmbl-overlay]').count(), 0);
    assert.equal(api.log.recipients.length, 0);
    assert.deepEqual(await page.evaluate(() => window.FirstMateBlast.check({ channel: 'sms', organizationId: 'org_test' }).then((r) => r.status)), 'needs_setup');
  }, { setup: 'needs_setup' });
});

test('with the agent at 1440: the conversation beside the form; the agent\'s draft fills the message and nothing is sent', async () => {
  await withPage({ width: 1440, height: 900 }, async (page, api) => {
    await openBlast(page, 'sms');
    await page.waitForSelector(`.fmaf ${F} [data-bl-count]`);
    assert.match(api.log.conversations[0].blast_key, /^sms\.[a-z0-9]+$/, 'the person\'s own conversation about this blast');
    assert.equal(await page.locator('[data-bl-layout=side] .fmaf:not(.is-inchat):not(.is-phone)').count(), 1);
    await page.evaluate(() => window.__replies.push({ id: 'r1', role: 'assistant', content: 'I wrote a friendly check-in.', data: { renders: [
      { type: 'blast_draft', channel: 'sms', note: 'Kept it to one segment.', draft: { body: 'Hi {{first_name}}, after the storm we are checking roofs nearby. Want us to stop by?' } },
      { type: 'agentic_widget', widget: 'blast', inline: true }] } }));
    const box = page.locator('.fma-ws-compose textarea, .fma-ws-compose input').first();
    await box.click(); await box.fill('write a friendly text that mentions the storm'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => /after the storm/.test(document.querySelector('.fmaf .fmbl [data-bl-body]')?.value || ''));
    const sent = await page.evaluate(() => window.__sent[0]);
    assert.equal(sent.ui_context.bl_channel, 'sms');
    assert.equal(sent.ui_context.bl_count, '3');
    assert.match(sent.ui_context.bl_excluded, /1 no mobile number/);
    assert.equal(sent.ui_context.bl_state, 'compose');
    assert.match(await page.locator(`.fmaf ${F} [data-bl-note]`).innerText(), /one segment/);
    assert.equal(await page.locator(`.fmaf ${F} [data-bl-bubble]`).innerText(), 'Hi Ann, after the storm we are checking roofs nearby. Want us to stop by?');
    assert.equal(await page.evaluate(() => window.__invokes.length), 0, 'the agent never sends');
    await page.click(`.fmaf ${F} [data-bl-list]`);
    await shot(page, 'blast-1440');
  }, { agent: true });
});

test('a phone (375): a bottom tray with the form in the conversation, no sideways scroll', async () => {
  await withPage({ width: 375, height: 812 }, async (page) => {
    await openBlast(page, 'email');
    await page.waitForSelector(`${F} [data-bl-count]`);
    await page.waitForSelector('.fmbl-overlay.is-open');
    const box = await page.locator('.fmbl-sheet').boundingBox();
    assert.equal(Math.round(box.x), 0);
    assert.equal(Math.round(box.width), 375);
    assert.ok(Math.abs(box.y + box.height - 812) <= 1, 'rises from the bottom');
    assert.equal(await page.locator('.fmaf.is-phone').count(), 1);
    assert.equal(await page.locator('[data-bl-layout=chat]').count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll');
    const form = await page.locator(F).first().boundingBox();
    assert.ok(form.width <= 375, 'the form fits the tray');
    await shot(page, 'blast-375');
  }, { agent: true });
});
