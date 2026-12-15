// Blasts against real storage (docs/architecture/blasts.md): who a selection reaches with every exclusion read from the
// records (no phone or email, STOP, no marketing consent, unsubscribed, duplicates, no contact, out of reach), whether a
// channel is set up, and a prepared draft started by its schedule event (once, however often it is asked) or abandoned.
// Nothing leaves the process: delivery is captured.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let root: string;
let s: typeof import('../comms/calls/storage.js'), lists: typeof import('../comms/list-messaging.js'), broadcast: typeof import('../comms/phone/broadcast.js'), messages: typeof import('../messaging/communications_storage.js'), blast: typeof import('../comms/blast.js');
const org = 'blast-send-fixture', line = '+12025550150';
const auth = (permissions: any = { '*': true }, userId = 'manager') => ({ orgId: org, userId, branchId: 'default', role: 'member', permissions, identity: { email: 'blast-owner@example.test', name: 'Manager' }, organization: { name: 'Fixture Roofing' }, user: {}, applicationAccess: { management: { enabled: true, permissions: {} } } } as any);
const allHours = { timezone: 'UTC', business_hours: Array.from({ length: 7 }, (_, day) => ({ day, open: '00:00', close: '24:00' })), holidays: [] };

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'blast-send-'));
  Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: path.join(root, 'platform'), MESSAGING_STORAGE_ROOT: path.join(root, 'messaging'), CHANNELS_STORAGE_ROOT: path.join(root, 'channels'), PLATFORM_HEARTBEAT_DISABLED: '1', WORK_SCHEDULER_DISABLED: '1', CUSTOMER_CALL_WORKER_DISABLED: '1', FIRSTMEASURE_JOB_WORKERS: '0', COMMUNICATIONS_DELIVERY_MODE: 'capture', EMAIL_DELIVERY_MODE: 'capture', EMAIL_OUTBOUND_DISABLED: '1', TELNYX_VOICE_MODE: 'disabled', V1_LOG_LEVEL: 'error' });
  const storage = await import('../platform/storage.js'); await import('../platform/capability_defs.js'); await import('../chat/capabilities.js'); await import('../comms/capabilities.js');
  await storage.createOrganization({ id: org, name: 'Fixture Roofing' });
  const identity = await storage.createIdentity({ email: 'blast-owner@example.test', name: 'Manager' });
  await storage.addIdentityMembership(String(identity.id), org, 'manager', 'owner');
  await storage.upsertDocument(org, 'users', { id: 'manager', data: { identity_id: identity.id, status: 'active', branch_id: 'default', org_permissions: { level: 'owner', items: {} } } });
  await (await import('./helpers/platform-fixture.js')).enableExpandedPlatformFixture(org);
  const projects = await import('./helpers/project-contacts.js');
  await projects.upsertProjectWithContacts(org, { id: 'roof', data: { name: 'Roof', branch_id: 'default', contacts: [{ id: 'ann', name: 'Ann Lee', first_name: 'Ann', phone: '(202) 555-0200', email: 'Ann@Example.com', primary: true }] } });
  await projects.upsertProjectWithContacts(org, { id: 'siding', data: { name: 'Siding', branch_id: 'default', contacts: [{ id: 'bob', name: 'Bob Ray', phone: '', email: 'bob@example.com', primary: true }] } });
  await projects.upsertProjectWithContacts(org, { id: 'gutters', data: { name: 'Gutters', branch_id: 'default', contacts: [{ id: 'cy', name: 'Cy Fox', phone: '+12025550203', email: '', primary: true }] } });
  await projects.upsertProjectWithContacts(org, { id: 'windows', data: { name: 'Windows', branch_id: 'default', contacts: [{ id: 'di', name: 'Di Moss', phone: '+12025550204', email: 'di@example.com', primary: true }] } });
  await projects.upsertProjectWithContacts(org, { id: 'deck', data: { name: 'Deck', branch_id: 'default', contacts: [{ id: 'ed', name: 'Ed Lane', phone: '+12025550200', email: 'ann@example.com', primary: true }] } });
  await storage.upsertDocument(org, 'projects', { id: 'empty', data: { name: 'No contact yet', branch_id: 'default' } });
  s = await import('../comms/calls/storage.js'); lists = await import('../comms/list-messaging.js'); broadcast = await import('../comms/phone/broadcast.js'); messages = await import('../messaging/communications_storage.js'); blast = await import('../comms/blast.js');
  await s.saveResource(org, 'number', line, { status: 'active', branch_id: 'default', label: 'Test line' });
  await messages.upsertSenderIdentity({ id: 'sender', organization_id: org, branch_id: 'default', channel: 'sms', provider: 'telnyx', address: line, status: 'active', is_default: true, capabilities: { sms: true } });
  await messages.upsertSmsConsent({ organization_id: org, phone_number: '+12025550200', status: 'opted_in', consent_id: 'ann', source: 'web_form', evidence: { fixture: true, purposes: ['marketing'] } });
  await messages.upsertSmsConsent({ organization_id: org, phone_number: '+12025550203', status: 'opted_out', consent_id: 'cy', source: 'keyword', evidence: { fixture: true, purposes: ['marketing'] } });
  (await import('../platform/publication/bootstrap.js')).initializePublication();
});
after(async () => { await messages?.closeCommunicationsDatabase(); await (await import('../work/storage.js')).closeWorkDatabase(); await (await import('../platform/sql_store.js')).closeSqlStoresForTests(); await (await import('../src/database/postgres.js')).closePostgresPools(); if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}); });

const SUBJECTS = ['roof', 'siding', 'gutters', 'windows', 'deck', 'empty', 'missing'].map((project_id) => ({ type: 'project' as const, project_id }));

test('setup: needs setup while comms is off; ready with the lines the person may use once it is on', async () => {
  await (await import('../platform/capabilities.js')).saveCapabilityValues(org, { 'comms.sms': false, 'comms.email': false });
  assert.equal((await blast.blastSetup(auth(), 'sms')).status, 'needs_setup');
  assert.equal((await blast.blastSetup(auth(), 'email')).reason, 'email_off');
  await (await import('../platform/capabilities.js')).saveCapabilityValues(org, { 'apps.comms': true, 'comms.sms': true, 'comms.email': true });
  const sms = await blast.blastSetup(auth(), 'sms');
  assert.equal(sms.status, 'ready');
  assert.deepEqual(sms.senders.map((sender) => sender.address), [line]);
  assert.equal((await blast.blastSetup(auth({ view_projects: true }), 'email')).status, 'not_allowed');
});

test('who a text reaches, from the records: one row per subject, each left out with its reason', async () => {
  const { recipients } = await blast.blastRecipients(auth(), { channel: 'sms', subjects: SUBJECTS });
  assert.deepEqual(recipients.map((row) => [row.project_id, row.excluded]), [
    ['roof', ''], ['siding', 'no_phone'], ['gutters', 'opted_out'], ['windows', 'no_consent'], ['deck', 'duplicate'], ['empty', 'no_contact'], ['missing', 'unavailable']
  ]);
  assert.equal(recipients[0]!.address, '+12025550200', 'the number the broadcast would text');
  assert.equal(recipients[0]!.first_name, 'Ann');
  await assert.rejects(blast.blastRecipients(auth(), { channel: 'fax', subjects: SUBJECTS }));
});

test('who an email reaches: unsubscribed and duplicate addresses (any case) are left out', async () => {
  await lists.recordEmailMarketingOptOut(org, 'DI@example.com', { kind: 'staff', user_id: 'manager' });
  const { recipients } = await blast.blastRecipients(auth(), { channel: 'email', subjects: SUBJECTS.slice(0, 5) });
  assert.deepEqual(recipients.map((row) => row.excluded), ['', '', 'no_email', 'unsubscribed', 'duplicate']);
  assert.equal(recipients[0]!.address, 'ann@example.com');
});

test('a scheduled email: the prepared draft starts once when its event comes due, however often it is asked', async () => {
  const draft = await lists.saveEmailRun(auth(), 'blsched1', { subject: 'Hi {{first_name}}', body: 'Storm checks this week.', footer: 'Stop: {{unsubscribe_url}}', scheduled_for: '', revision: 0 });
  await lists.addEmailAudience(auth(), 'blsched1', { revision: draft.revision, contacts: [{ project_id: 'roof', contact_id: 'ann' }] });
  await assert.rejects(blast.launchEmailRunNow(auth({ view_projects: true }), 'blsched1', { idempotencyKey: 'sact-ev1' }), { code: 'list_email_denied' }, 'the caller\'s send permission is checked');
  const first = await blast.launchEmailRunNow(auth(), 'blsched1', { idempotencyKey: 'sact-ev1' });
  assert.deepEqual({ started: first.started, status: first.status }, { started: true, status: 'running' });
  const again = await blast.launchEmailRunNow(auth(), 'blsched1', { idempotencyKey: 'sact-ev1' });
  assert.deepEqual({ started: again.started, status: again.status }, { started: false, status: 'running' }, 'a second call does not start it again');
  const [a, b] = await Promise.all([blast.launchEmailRunNow(auth(), 'blsched1'), blast.launchEmailRunNow(auth(), 'blsched1')]);
  assert.equal(a.started || b.started, false);
  assert.deepEqual(await blast.abandonPreparedBlast(auth(), 'email', 'blsched1'), { channel: 'email', run_id: 'blsched1', abandoned: false, status: 'running' }, 'deleting the event after it ran leaves the send alone');
});

test('a scheduled text whose event was deleted is abandoned and can never start', async () => {
  await broadcast.saveBroadcast(auth(), 'blsched2', { label: 'Blast', sender_identity_id: 'sender', template: 'Hi {{first_name}}', schedule: allHours, timezone_mode: 'schedule', unknown_timezone: 'fallback', messages_per_second: 1, scheduled_for: '', revision: 0 });
  await broadcast.addAudience(auth(), 'blsched2', { revision: 1, contacts: [{ project_id: 'roof', contact_id: 'ann' }] });
  const abandoned = await blast.abandonPreparedBlast(auth(), 'sms', 'blsched2');
  assert.deepEqual({ abandoned: abandoned.abandoned, status: abandoned.status }, { abandoned: true, status: 'canceled' });
  assert.equal((await blast.abandonPreparedBlast(auth(), 'sms', 'blsched2')).abandoned, true, 'repeating it is harmless');
  await assert.rejects(blast.launchSmsBroadcastNow(auth(), 'blsched2', { idempotencyKey: 'sact-ev2' }), { code: 'blast_abandoned' });
  assert.equal((await messages.listMessageRecords(org)).length, 0, 'nothing was sent');
});

test('a scheduled text starts once', async () => {
  await broadcast.saveBroadcast(auth(), 'blsched3', { label: 'Blast', sender_identity_id: 'sender', template: 'Hi {{first_name}}', schedule: allHours, timezone_mode: 'schedule', unknown_timezone: 'fallback', messages_per_second: 1, scheduled_for: '', revision: 0 });
  await broadcast.addAudience(auth(), 'blsched3', { revision: 1, contacts: [{ project_id: 'roof', contact_id: 'ann' }] });
  assert.equal((await blast.launchSmsBroadcastNow(auth(), 'blsched3', { idempotencyKey: 'sact-ev3' })).started, true);
  const again = await blast.launchSmsBroadcastNow(auth(), 'blsched3', { idempotencyKey: 'sact-ev3' });
  assert.deepEqual({ started: again.started, status: again.status }, { started: false, status: 'running' });
});
