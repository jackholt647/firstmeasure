import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from './helpers/platform-fixture.js';
const dir = await mkdtemp(path.join(os.tmpdir(), 'comms-setup-'));
Object.assign(process.env, { NODE_ENV: 'test', PLATFORM_STORAGE_ROOT: path.join(dir, 'platform'), PRICEBOOK_STORAGE_ROOT: path.join(dir, 'pricebook'), MESSAGING_STORAGE_ROOT: path.join(dir, 'messaging'), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, 'firstmeasure'), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, 'index.sqlite'), PLATFORM_HEARTBEAT_DISABLED: '1', FIRSTMEASURE_JOB_WORKERS: '0' });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }); });

// FM-491, FM-513: the Communications setup turns texts (and SMS settings) or the email inbox on through published actions,
// only for someone who manages company settings.
test('Communications setup turns on texts or email as the person, and reports what is set up', async () => {
  await import('../chat/capabilities.js'); await import('../comms/capabilities.js');
  const storage = await import('../platform/storage.js');
  const orgId = 'org_comms_setup';
  await storage.createOrganization({ id: orgId, name: 'Comms setup test' });
  await enableExpandedPlatformFixture(orgId, { 'apps.comms': true, 'comms.sms': false, 'comms.email': false });
  const capabilities = await import('../platform/capabilities.js');
  await capabilities.saveCapabilityValues(orgId, { 'apps.comms': true, 'comms.sms': false, 'comms.email': false });
  const { initializePublication } = await import('../platform/publication/bootstrap.js'); initializePublication();
  const { invokeAction } = await import('../platform/publication/actions.js');
  const { userPublicationContext } = await import('../platform/publication/context.js');
  const auth = (permissions: Record<string, boolean>, role = 'owner') => ({ orgId, userId: role, role, permissions, branchId: 'default', capabilities: { effectiveByKey: { 'apps.comms': true } } }) as any;
  const owner = userPublicationContext(auth({ '*': true }), { mode: 'command' });
  const target = { scope: 'organization' as const, organizationId: orgId };

  const before = await invokeAction({ ...owner, mode: 'evaluate' }, { action: 'comms.setup.status', target }, {}) as any;
  assert.deepEqual(before.value.done, { phone: false, email: false });

  const phone = await invokeAction(owner, { action: 'comms.setup.start', target }, { channel: 'phone' }, { idempotencyKey: 'comms-setup-phone' }) as any;
  assert.equal(phone.value.phone.texts, true);
  for (const key of ['comms.sms', 'apps.messaging', 'platform.sms_settings']) assert.equal(await capabilities.isCapabilityEnabled(orgId, key), true, key);
  assert.equal(await capabilities.isCapabilityEnabled(orgId, 'comms.email'), false, 'texts and calls leave email alone');
  // FM-584: the company inbox (FirstMate Mail) exists as soon as any channel does, so mail to it reaches Communications.
  const { orgPublicEmailAddress } = await import('../email/engine.js');
  assert.match(await orgPublicEmailAddress(orgId), /^commssetuptest@/, 'texts and calls create the FirstMate Mail inbox');
  // FM-510: the setup runs carrier registration next, and the status says where it stands (read without creating anything).
  assert.equal(phone.value.phone.registration, 'none');
  // GP-659: setting up texts never turns on FirstMate calling; without it calls are made from the person's own phone.
  assert.equal(await capabilities.isCapabilityEnabled(orgId, 'comms.voice'), false, 'GP-659: texts leave FirstMate calling off');
  assert.equal(phone.value.phone.voice, false);
  assert.deepEqual(phone.value.phone.channels, { texts: 'setup', calls: 'ready' }, 'FM-588: turning texts on is not texts working; GP-659: own-phone calls need no setup');
  await capabilities.saveCapabilityValues(orgId, { 'comms.voice': true });
  const voiced = (await invokeAction({ ...owner, mode: 'evaluate' }, { action: 'comms.setup.status', target }, {}) as any).value.phone;
  assert.deepEqual([voiced.voice, voiced.channels], [true, { texts: 'setup', calls: 'setup' }], 'FirstMate calling on: calls wait for a line');
  await capabilities.saveCapabilityValues(orgId, { 'comms.voice': false });
  const messaging = await import('../messaging/storage.js');
  const draft = await messaging.createSmsComplianceProfile(await messaging.ensureMessagingOrganization(orgId), { brand: { displayName: 'Comms setup test' }, campaign: {} });
  const read = async () => (await invokeAction({ ...owner, mode: 'evaluate' }, { action: 'comms.setup.status', target }, {}) as any).value.phone.registration;
  assert.equal(await read(), 'draft');
  await messaging.updateSmsComplianceProfile(draft, { status: 'campaign_submitted', provider_refs: { telnyx_brand_id: 'brand-1', telnyx_campaign_id: 'campaign-1' }, brand: { ...draft.brand, mock: true } });
  assert.equal(await read(), 'approved', 'a simulated registration on development is complete once its campaign is submitted');
  assert.equal((await invokeAction({ ...owner, mode: 'evaluate' }, { action: 'comms.setup.status', target }, {}) as any).value.phone.channels.texts, 'ready');

  const email = await invokeAction(owner, { action: 'comms.setup.start', target }, { channel: 'email' }, { idempotencyKey: 'comms-setup-email' }) as any;
  assert.equal(email.value.email.on, true);
  assert.match(email.value.email.address, /@/, 'the company inbox address is created');
  assert.deepEqual(email.value.done, { phone: true, email: true });

  // FM-513: email on the company's own domain: connected and verified, its address chosen with no website, the status
  // says where the domain stands, and mail is still sent from FirstMate Mail until its email records are set up.
  const domains = await import('../domains/service.js');
  const domainStorage = await import('../domains/storage.js');
  const { attachDomainResourcesSchema } = await import('../domains/schemas.js');
  const status = async () => (await invokeAction({ ...owner, mode: 'evaluate' }, { action: 'comms.setup.status', target }, {}) as any).value.email;
  await domains.connectExistingDomain({ orgId, domain: 'acme-roofing.test', actorUserId: 'owner' });
  assert.deepEqual((await status()).domain, { name: 'acme-roofing.test', address: '', state: 'verify' });
  await domainStorage.saveRegistration(orgId, 'acme-roofing.test', { ...(await domainStorage.readRegistration(orgId, 'acme-roofing.test')), status: 'ready_to_connect', verified_at: new Date().toISOString() });
  assert.equal((await status()).domain.state, 'address');
  const body = attachDomainResourcesSchema.parse({ website: { mode: 'none' }, default_email_local_part: 'office' });
  const attached = await domains.attachDomainResources({ orgId, domain: 'acme-roofing.test', website: body.website, defaultEmailLocalPart: body.default_email_local_part, context: auth({ '*': true }) });
  assert.equal(attached.website_id, '', 'email only: no website');
  assert.equal(attached.registration.status, 'active');
  const withDomain = await status();
  assert.deepEqual(withDomain.domain, { name: 'acme-roofing.test', address: 'office@acme-roofing.test', state: 'records' });
  assert.equal(withDomain.address, email.value.email.address, 'mail is sent from FirstMate Mail until the domain is ready');

  await assert.rejects(() => invokeAction(owner, { action: 'comms.setup.start', target }, { channel: 'fax' }, { idempotencyKey: 'comms-setup-fax' }));
  const viewer = userPublicationContext(auth({ view_comms: true }, 'member'), { mode: 'command' });
  await assert.rejects(() => invokeAction(viewer, { action: 'comms.setup.start', target }, { channel: 'email' }, { idempotencyKey: 'comms-setup-viewer' }));
});

test('carrier registration state reads like Phone Settings', async () => {
  const { smsRegistrationState } = await import('../comms/setup.js');
  const profile = (patch: Record<string, unknown>) => ({ id: 'p', brand: {}, campaign: {}, provider_refs: {}, events: [], ...patch }) as any;
  assert.equal(smsRegistrationState(null), 'none');
  assert.equal(smsRegistrationState(profile({ status: 'draft' })), 'draft');
  assert.equal(smsRegistrationState(profile({ status: 'brand_pending', provider_refs: { telnyx_brand_id: 'b' } })), 'submitted');
  assert.equal(smsRegistrationState(profile({ status: 'campaign_submitted', provider_refs: { telnyx_brand_id: 'b', telnyx_campaign_id: 'c' } })), 'submitted', 'a real campaign waits for the carriers');
  assert.equal(smsRegistrationState(profile({ status: 'active', campaign_status: 'mno_provisioned', provider_refs: { telnyx_campaign_id: 'c' } })), 'approved');
  assert.equal(smsRegistrationState(profile({ status: 'campaign_submitted', campaign_status: 'mno_rejected', provider_refs: { telnyx_campaign_id: 'c' } })), 'attention');
});

// FM-588: the project Comms tab offers New text and New call only once they work, and otherwise says where setup stands.
test('texts and calls work only once they are set up and approved', async () => {
  const { phoneChannels } = await import('../comms/setup.js');
  assert.deepEqual(phoneChannels('none', false), { texts: 'setup', calls: 'setup' });
  assert.deepEqual(phoneChannels('draft', false), { texts: 'setup', calls: 'setup' });
  assert.deepEqual(phoneChannels('submitted', false), { texts: 'pending', calls: 'pending' });
  assert.deepEqual(phoneChannels('attention', false), { texts: 'attention', calls: 'attention' });
  assert.deepEqual(phoneChannels('submitted', true), { texts: 'pending', calls: 'ready' }, 'calls do not wait for texting approval once a line is on');
  assert.deepEqual(phoneChannels('approved', false), { texts: 'ready', calls: 'setup' });
  assert.deepEqual(phoneChannels('approved', true), { texts: 'ready', calls: 'ready' });
  assert.deepEqual(phoneChannels('none', false, false), { texts: 'setup', calls: 'ready' }, 'GP-659: without FirstMate calling, calls use the person\'s own phone');
});
