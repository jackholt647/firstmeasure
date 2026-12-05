// Messaging list actions (docs/architecture/list-actions.md): who a set reaches, text through the broadcast
// engine for a contact with no project, the email run (skips, confirmation, one message per recipient, no
// double send), the opt-out link and the coming-soon waitlist. Nothing leaves the process: delivery is captured.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let root: string, app: any;
let s: typeof import('../comms/calls/storage.js'), lists: typeof import('../comms/list-messaging.js'), broadcast: typeof import('../comms/phone/broadcast.js'), messages: typeof import('../messaging/communications_storage.js'), storage: typeof import('../platform/storage.js');
const org = 'list-messaging-fixture', line = '+12025550150';
const auth = (permissions: any = { '*': true }, userId = 'manager') => ({ orgId: org, userId, branchId: 'default', role: 'member', permissions, identity: { email: 'list-owner@example.test', name: 'Manager' }, organization: { name: 'Fixture Roofing' }, user: {}, applicationAccess: { management: { enabled: true, permissions: {} } } } as any);
const allHours = { timezone: 'UTC', business_hours: Array.from({ length: 7 }, (_, day) => ({ day, open: '00:00', close: '24:00' })), holidays: [] };
const emailInput = { subject: 'Hello {{first_name}}', body: 'Hi {{name}}, your estimate is ready.', footer: 'To stop these emails: {{unsubscribe_url}}', scheduled_for: '', revision: 0 };
const outbound = async () => (await messages.listMessageRecords(org, { limit: 500 })).filter(m => m.channel === 'email' && m.direction === 'outbound');

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'list-messaging-'));
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: path.join(root, 'platform'), MESSAGING_STORAGE_ROOT: path.join(root, 'messaging'), CHANNELS_STORAGE_ROOT: path.join(root, 'channels'), PLATFORM_HEARTBEAT_DISABLED: '1', WORK_SCHEDULER_DISABLED: '1', CUSTOMER_CALL_WORKER_DISABLED: '1', FIRSTMEASURE_JOB_WORKERS: '0', COMMUNICATIONS_DELIVERY_MODE: 'capture', EMAIL_DELIVERY_MODE: 'capture', EMAIL_OUTBOUND_DISABLED: '1', TELNYX_VOICE_MODE: 'disabled', V1_LOG_LEVEL: 'error' });
  if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, { FIRSTMEASURE_DATABASE_MODE: 'postgres', DATABASE_URL: process.env.TEST_POSTGRES_URL, POSTGRES_AUTO_MIGRATE: 'false' });
  storage = await import('../platform/storage.js'); await import('../platform/capability_defs.js'); await import('../chat/capabilities.js'); await import('../comms/capabilities.js');
  await storage.createOrganization({ id: org, name: 'Fixture Roofing' });
  const identity = await storage.createIdentity({ email: 'list-owner@example.test', name: 'Manager' });
  await storage.addIdentityMembership(String(identity.id), org, 'manager', 'owner');
  await storage.upsertDocument(org, 'users', { id: 'manager', data: { identity_id: identity.id, status: 'active', branch_id: 'default', org_permissions: { level: 'owner', items: {} } } });
  await (await import('./helpers/platform-fixture.js')).enableExpandedPlatformFixture(org);
  await (await import('../platform/capabilities.js')).saveCapabilityValues(org, { 'apps.comms': true, 'comms.sms': true, 'comms.email': true });
  const projects = await import('./helpers/project-contacts.js');
  await projects.upsertProjectWithContacts(org, { id: 'roof', data: { name: 'Roof', branch_id: 'default', contacts: [
    { id: 'bob', name: 'Bob Second', phone: '+12025550201' },
    { id: 'alice', name: 'Alice Example', first_name: 'Alice', phone: '+12025550200', email: 'Alice@Customer-Mail.com', primary: true }
  ] } });
  await projects.upsertProjectWithContacts(org, { id: 'gutters', data: { name: 'Gutters', branch_id: 'default', contacts: [
    { id: 'carol', name: 'Carol Example', phone: '+12025550202', email: 'carol@customer-mail.com' },
    { id: 'alice-copy', name: 'Alice Again', email: 'alice@customer-mail.com' },
    { id: 'dana', name: 'Dana Example', email: 'dana@customer-mail.com' }
  ] } });
  await storage.upsertDocument(org, 'projects', { id: 'empty', data: { name: 'No contact yet', branch_id: 'default' } });
  s = await import('../comms/calls/storage.js'); lists = await import('../comms/list-messaging.js'); broadcast = await import('../comms/phone/broadcast.js'); messages = await import('../messaging/communications_storage.js');
  await s.saveResource(org, 'number', line, { status: 'active', branch_id: 'default', label: 'Test line' });
  await messages.upsertSenderIdentity({ id: 'sender', organization_id: org, branch_id: 'default', channel: 'sms', provider: 'telnyx', address: line, status: 'active', is_default: true, capabilities: { sms: true } });
  await messages.upsertSmsConsent({ organization_id: org, phone_number: '+12025550200', status: 'opted_in', consent_id: 'alice', source: 'web_form', evidence: { fixture: true, purposes: ['marketing'] } });
  (await import('../platform/publication/bootstrap.js')).initializePublication();
  app = await (await import('../src/app.js')).buildApp(); await app.ready();
});
after(async () => { await app?.close(); await messages?.closeCommunicationsDatabase(); await (await import('../work/storage.js')).closeWorkDatabase(); await (await import('../platform/sql_store.js')).closeSqlStoresForTests(); await (await import('../src/database/postgres.js')).closePostgresPools(); if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}); });

test('subjects resolve to the contact they reach: named, primary, or the contact itself', async () => {
  const result = await lists.resolveListSubjects(auth(), { subjects: [
    { type: 'project', project_id: 'roof' }, { type: 'project', project_id: 'roof', contact_id: 'bob' }, { type: 'project', project_id: 'roof', contact_id: '' },
    { type: 'contact', contact_id: 'carol' }, { type: 'project', project_id: 'empty' }, { type: 'project', project_id: 'missing' }, { type: 'contact', contact_id: 'nobody' }
  ] });
  assert.deepEqual(result.contacts, [{ project_id: 'roof', contact_id: 'alice' }, { project_id: 'roof', contact_id: 'bob' }, { project_id: '', contact_id: 'carol' }]);
  assert.deepEqual(result.unresolved, { no_contact: 1, unavailable: 2 });
  await assert.rejects(lists.resolveListSubjects(auth(), { subjects: [{ type: 'project', project_id: 'roof', actor: 'x' }] }));
  assert.deepEqual(await lists.resolveListSubjects(auth({}), { subjects: [{ type: 'contact', contact_id: 'carol' }] }), { contacts: [], unresolved: { no_contact: 0, unavailable: 1 } }, 'no contact access, no audience');
});

test('a text broadcast takes a contact with no project, checks consent the same way and sends nothing before launch', async () => {
  await broadcast.saveBroadcast(auth(), 'set-text', { label: 'CRM set', sender_identity_id: 'sender', template: 'Hi {{first_name}}', schedule: allHours, timezone_mode: 'schedule', unknown_timezone: 'fallback', messages_per_second: 1, revision: 0 });
  const added = await broadcast.addAudience(auth(), 'set-text', { revision: 1, contacts: [{ project_id: '', contact_id: 'alice' }, { project_id: '', contact_id: 'carol' }, { project_id: '', contact_id: 'dana' }] });
  assert.equal(added.added, 2); assert.equal(added.invalid, 1, 'no phone number');
  const preview = await broadcast.previewBroadcast(auth(), 'set-text');
  assert.equal(preview.eligible, 1); assert.equal(preview.skipped, 1); assert.equal(preview.reasons['Marketing consent is missing or withdrawn.'], 1);
  assert.equal((await messages.listMessageRecords(org)).length, 0);
  await assert.rejects(broadcast.recipientAccess(auth({}), { project_id: '', contact_id: 'carol' }), { code: 'broadcast_contact_denied' });
  await assert.rejects(broadcast.commandBroadcast(auth(), 'set-text', { action: 'start', revision: added.revision, confirmed: false }));
});

test('an email draft keeps one recipient per address and counts who is left out and why', async () => {
  await assert.rejects(lists.saveEmailRun(auth({}), 'spring', emailInput), { code: 'list_email_denied' });
  await assert.rejects(lists.saveEmailRun(auth(), 'spring', { ...emailInput, body: 'Hi {{project.secret}}' }), { code: 'list_email_variable_invalid' });
  const draft = await lists.saveEmailRun(auth(), 'spring', emailInput);
  const added = await lists.addEmailAudience(auth(), 'spring', { revision: draft.revision, contacts: [{ project_id: 'roof', contact_id: 'alice' }, { project_id: 'roof', contact_id: 'bob' }, { project_id: '', contact_id: 'carol' }, { project_id: 'gutters', contact_id: 'alice-copy' }, { project_id: 'gutters', contact_id: 'dana' }, { project_id: 'missing', contact_id: 'dana' }] });
  assert.deepEqual({ added: added.added, duplicates: added.duplicates, no_email: added.no_email, unavailable: added.unavailable }, { added: 3, duplicates: 1, no_email: 1, unavailable: 1 });
  await assert.rejects(lists.addEmailAudience(auth(), 'spring', { revision: draft.revision, contacts: [{ project_id: '', contact_id: 'carol' }] }), { code: 'settings_revision_conflict' });
  await lists.recordEmailMarketingOptOut(org, 'DANA@customer-mail.com', { kind: 'staff', user_id: 'manager' });
  const preview = await lists.previewEmailRun(auth(), 'spring');
  assert.equal(preview.total, 6); assert.equal(preview.eligible, 2); assert.equal(preview.skipped, 4);
  assert.deepEqual(preview.reasons, { opted_out: 1, no_email: 1, unavailable: 1, duplicate: 1 });
  assert.equal(preview.samples[0]!.subject, 'Hello Alice'); assert.equal(preview.ready, true);
  assert.equal((await outbound()).length, 0, 'a preview sends nothing');
});

test('nothing is sent without an explicit confirm, then each person gets their own message once', async () => {
  const draft = (await s.resource(org, 'list_email_run', 'spring'))!;
  await assert.rejects(lists.commandEmailRun(auth(), 'spring', { action: 'start', revision: draft.revision }));
  await assert.rejects(lists.commandEmailRun(auth(), 'spring', { action: 'start', revision: draft.revision, confirmed: false }));
  await lists.maintainListEmails(); assert.equal((await outbound()).length, 0, 'a draft is never sent');
  await assert.rejects(lists.commandEmailRun(auth(), 'spring', { action: 'start', revision: draft.revision + 5, confirmed: true }), { code: 'settings_revision_conflict' });
  const started = await lists.commandEmailRun(auth(), 'spring', { action: 'start', revision: draft.revision, confirmed: true });
  assert.equal(started.status, 'running');
  await assert.rejects(lists.saveEmailRun(auth(), 'spring', { ...emailInput, revision: started.revision }), { code: 'list_email_locked' });
  await lists.maintainListEmails();
  const sent = await outbound(); assert.equal(sent.length, 2);
  for (const message of sent) { assert.equal((message.recipients as unknown[]).length, 1, 'never a shared To line'); assert.equal(message.purpose, 'marketing'); assert.match(String(message.text_body), /To stop these emails: https?:\/\/\S+\/v1\/comms\/email-preferences\/list-messaging-fixture\/[\w-]{43}$/); }
  const alice = sent.find(m => s.object((m.recipients as unknown[])[0]).address === 'alice@customer-mail.com')!;
  assert.equal(alice.subject, 'Hello Alice'); assert.equal(s.object(alice.context).project_id, 'roof', 'recorded on the project like a one-to-one email');
  assert.equal(s.object(sent.find(m => m.id !== alice.id)!.context).contact_id, 'carol');
  assert.equal((await s.resource(org, 'list_email_run', 'spring'))!.status, 'completed');
  const report = await lists.emailRunReport(auth(), 'spring');
  assert.equal(report.counts.total, 3); assert.equal(report.counts.sent + report.counts.delivered + report.counts.queued, 2); assert.equal(report.counts.skipped, 1); assert.deepEqual(report.reasons, { opted_out: 1 });
  assert.deepEqual((await lists.listEmailRuns(auth())).map(r => r.id), ['spring']);
});

test('a retried run never sends a second copy', async () => {
  // As after a crash between sending and saving: the recipients look unsent and the run is running again.
  const chunk = (await s.resource(org, 'list_email_recipients', 'spring.0'))!;
  await s.saveResource(org, 'list_email_recipients', 'spring.0', { recipients: (chunk.recipients as any[]).map(r => ({ ...r, state: 'pending', message_id: '', reason: '' })) });
  const run = (await s.resource(org, 'list_email_run', 'spring'))!;
  await s.saveResource(org, 'list_email_run', 'spring', { ...run, status: 'running', cursor: 0 });
  await lists.maintainListEmails(); await lists.maintainListEmails();
  assert.equal((await outbound()).length, 2, 'same key per run and recipient, so the delivery service replays');
  assert.equal((await lists.emailRunReport(auth(), 'spring')).counts.skipped, 1);
  assert.equal((await s.resource(org, 'list_email_run', 'spring'))!.status, 'completed');
});

test('the link under the email opts one address out, only when the button is pressed, and the next run skips it', async () => {
  const carol = (await outbound()).find(m => s.object((m.recipients as unknown[])[0]).address === 'carol@customer-mail.com')!;
  const url = new URL(String(carol.text_body).match(/https?:\/\/\S+$/)![0]).pathname, token = url.split('/').pop()!;
  assert.ok(!url.includes('carol') && !Buffer.from(token, 'base64url').toString().includes('carol'), 'the link names nobody');
  assert.equal((await app.inject({ method: 'GET', url: url.slice(0, -3) + 'abc' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/v1/comms/email-preferences/another-org/${token}` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/v1/comms/email-preferences/${org}/${lists.emailOptOutToken(org, 'alice@customer-mail.com', 'never-sent')}` })).statusCode, 404, 'only a link that was sent works');
  const page = await app.inject({ method: 'GET', url }); assert.equal(page.statusCode, 200); assert.match(page.body, /Fixture Roofing/);
  assert.equal(await lists.emailMarketingOptOut(org, 'carol@customer-mail.com'), null, 'opening the link changes nothing');
  assert.equal((await app.inject({ method: 'POST', url })).statusCode, 200);
  assert.equal((await lists.emailMarketingOptOut(org, 'carol@customer-mail.com'))?.source, 'link');
  assert.equal((await lists.emailRunReport(auth(), 'spring')).counts.opted_out, 1);
  const draft = await lists.saveEmailRun(auth(), 'summer', { ...emailInput, subject: 'Again' });
  const added = await lists.addEmailAudience(auth(), 'summer', { revision: draft.revision, contacts: [{ project_id: 'roof', contact_id: 'alice' }, { project_id: '', contact_id: 'carol' }] });
  await lists.commandEmailRun(auth(), 'summer', { action: 'start', revision: added.revision, confirmed: true });
  await lists.maintainListEmails();
  assert.equal((await outbound()).length, 3, 'only Alice gets the second email');
  assert.deepEqual((await lists.emailRunReport(auth(), 'summer')).reasons, { opted_out: 1 });
});

test('a run stops when its owner may no longer send, and a canceled run sends nothing more', async () => {
  const draft = await lists.saveEmailRun(auth(), 'later', { ...emailInput, subject: 'Later' });
  const added = await lists.addEmailAudience(auth(), 'later', { revision: draft.revision, contacts: [{ project_id: 'roof', contact_id: 'alice' }] });
  const started = await lists.commandEmailRun(auth(), 'later', { action: 'start', revision: added.revision, confirmed: true });
  await (await import('../platform/capabilities.js')).saveCapabilityValues(org, { 'comms.email': false });
  await lists.maintainListEmails();
  assert.equal((await s.resource(org, 'list_email_run', 'later'))!.status, 'paused'); assert.equal((await outbound()).length, 3);
  await (await import('../platform/capabilities.js')).saveCapabilityValues(org, { 'comms.email': true });
  const canceled = await lists.commandEmailRun(auth(), 'later', { action: 'cancel', revision: started.revision + 1, confirmed: true });
  assert.equal(canceled.status, 'canceled'); await lists.maintainListEmails(); assert.equal((await outbound()).length, 3);
  assert.equal((await lists.emailRunReport(auth(), 'later')).counts.canceled, 1);
  await assert.rejects(lists.emailRunReport(auth({ send_comms: true }, 'someone-else'), 'later'), { code: 'list_email_denied' });
});

test('joining a waitlist is a published action run as the person, saved once', async () => {
  const actions = await import('../platform/publication/actions.js'), context = await import('../platform/publication/context.js');
  const ctx = context.userPublicationContext(auth(), { mode: 'command' }), target = { scope: 'organization', organizationId: org } as any;
  assert.deepEqual(await lists.waitlistStatus(auth(), 'direct_mail'), { waitlist: 'direct_mail', joined: false, joined_at: '' });
  const first = await actions.invokeAction(ctx, { action: 'list-actions.waitlist.join', target }, { waitlist: 'direct_mail' }, { idempotencyKey: 'join-1' }) as any;
  const second = await actions.invokeAction(ctx, { action: 'list-actions.waitlist.join', target }, { waitlist: 'direct_mail' }, { idempotencyKey: 'join-2' }) as any;
  const value = (r: any) => r.result ?? r.value ?? r.output ?? r;
  assert.equal(value(first).already, false); assert.equal(value(second).already, true); assert.equal(value(second).joined_at, value(first).joined_at);
  await assert.rejects(actions.invokeAction(ctx, { action: 'list-actions.waitlist.join', target }, { waitlist: 'Not A Key' }, { idempotencyKey: 'join-3' }));
  await assert.rejects(actions.invokeAction(context.userPublicationContext(auth(), { mode: 'command', executionKind: 'agent' }), { action: 'list-actions.waitlist.join', target }, { waitlist: 'direct_mail' }, { idempotencyKey: 'join-4' }));
  assert.equal((await lists.waitlistStatus(auth(), 'direct_mail')).joined, true);
  const entries = await lists.waitlistEntries('direct_mail');
  assert.equal(entries.length, 1); assert.deepEqual({ org: entries[0]!.organization_id, user: entries[0]!.user_id, name: entries[0]!.organization_name, email: entries[0]!.email }, { org, user: 'manager', name: 'Fixture Roofing', email: 'list-owner@example.test' });
  assert.deepEqual(await lists.waitlistEntries('directxmail'), [], 'a wildcard in the name matches nothing else');
});

test('routes refuse anonymous callers, and only platform administrators read a waitlist', async () => {
  for (const [method, url] of [['POST', `/v1/comms/organizations/${org}/list-actions/audience`], ['GET', `/v1/comms/organizations/${org}/list-email/runs`], ['PUT', `/v1/comms/organizations/${org}/list-email/runs/x`], ['POST', `/v1/comms/organizations/${org}/list-email/runs/spring/control`], ['GET', `/v1/comms/organizations/${org}/list-email/runs/spring/report`], ['POST', `/v1/comms/organizations/${org}/list-email/opt-outs`], ['GET', `/v1/comms/organizations/${org}/list-waitlists/direct_mail`], ['GET', '/v1/comms/list-waitlists/direct_mail/entries']] as const) {
    const response = await app.inject({ method, url, payload: method === 'GET' ? undefined : {} });
    assert.ok([401, 403].includes(response.statusCode), `${method} ${url} -> ${response.statusCode}`);
  }
});
