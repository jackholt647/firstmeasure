// Inbound mail is stored and answered, then processed from the stored row (platform/webhook_inbox.ts).
import { seedNewOrganizationAppFlags } from "./helpers/config-library.js";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import { deliverInboundEmail } from "./helpers/webhook-inbox.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";
let originalFetch: typeof globalThis.fetch;
let inbox: typeof import("../platform/webhook_inbox.js");
let store: typeof import("../messaging/communications_storage.js");
let email: typeof import("../email/api.js");
let sequence = 0;
const TOKEN = "email-inbox-test-token";

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "webhook-inbox-email-"));
  process.env.NODE_ENV = "test";
  process.env.FIRSTMEASURE_JOB_WORKERS = "0";
  process.env.EMAIL_INBOUND_WEBHOOK_TOKEN = TOKEN;
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.EMAIL_LEAD_AI_DISABLED = "1";
  for (const key of ["PLATFORM", "MESSAGING", "CRM", "FIRSTMEASURE", "PRICEBOOK"]) process.env[`${key}_STORAGE_ROOT`] = path.join(storageRoot, key.toLowerCase());
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.V1_LOG_LEVEL = "error";
  await seedNewOrganizationAppFlags({
    platform: { lead_import: true, website_embed_import: true, scheduling: true },
    email: { inbound_lead_import: true },
    lead_forms: { appointment_form: true, instant_estimate: true }
  });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://maps.googleapis.com/") || url.startsWith("https://solar.googleapis.com/")) throw new TypeError("fetch failed");
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
  inbox = await import("../platform/webhook_inbox.js");
  store = await import("../messaging/communications_storage.js");
  email = await import("../email/api.js");
});

after(async () => {
  inbox?.setWebhookInboxProbeForTests(null);
  if (originalFetch) globalThis.fetch = originalFetch;
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch((error: any) => { if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error; });
});

/** An organization with a lead import address and a FirstMate Mail inbox. */
async function register() {
  const suffix = `${Date.now().toString(36)}${(++sequence).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User",
    company: "Email Inbox Org", organization_id: `org_mail_inbox_${suffix}`,
    global: { app_flags: { platform: { lead_import: true, website_embed_import: true, scheduling: true }, email: { inbound_lead_import: true } } }
  } });
  assert.equal(response.statusCode, 201, response.body);
  const orgId = response.json().organization.id as string;
  await enableExpandedPlatformFixture(orgId, { "apps.notifications": true, "platform.lead_import": true, "email.inbound_lead_import": true });
  const cookies = (response.headers["set-cookie"] as string[]).map(cookie => cookie.split(";")[0]);
  const headers = { cookie: cookies.join("; ") };
  const get = async (url: string) => { const result = await app.inject({ method: "GET", url, headers }); assert.ok(result.statusCode < 400, result.body); return result.json(); };
  const leadAddress = (await get(`/v1/email/organizations/${orgId}/branch/default/lead-import`)).settings.inbound_email as string;
  const inboxAddress = (await get(`/v1/email/organizations/${orgId}/inbox`)).inbox.address as string;
  return { orgId, get, leadAddress, inboxAddress, suffix };
}

const send = (payload: unknown, url = "/v1/email/inbound/events", token = TOKEN) => () => app.inject({ method: "POST", url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
const row = (eventId: string) => store.readWebhookInboxEvent("email_inbound", eventId) as Promise<any>;
const projects = async (org: Awaited<ReturnType<typeof register>>) => (await org.get(`/v1/platform/organizations/${org.orgId}/projects`)).documents as any[];
const inboundMail = async (orgId: string) => (await store.listMessageRecords(orgId, { direction: "inbound", channel: "email" })) as any[];
const leadMail = (org: { leadAddress: string }, id: string, name = "Jane Doe") => ({
  provider: "cloudflare_email", provider_event_id: id, from: { address: "provider@example.test" }, to: [{ address: org.leadAddress }],
  subject: "Please replace my windows", headers: { message_id: id },
  text: `Name: ${name}\nPhone: (555) 222-3333\nEmail: jane@example.test\nAddress: 123 Cedar Street, Boise, ID 83702\nI need six new windows.`
});
const customerMail = (org: { inboxAddress: string }, id: string, text = "The gate code is 4321.") => ({
  provider: "cloudflare_email", provider_event_id: id, from: { address: "casey@example.test", name: "Casey Customer" }, to: [{ address: org.inboxAddress }],
  subject: "Gate code", text, headers: { message_id: `<${id}@example.test>` }
});

test("a lead email is stored and answered before anything is processed; the drain imports it as inline processing did", async () => {
  const org = await register();
  const response = await send(leadMail(org, `lead-${org.suffix}`))();
  assert.equal(response.statusCode, 202, response.body);
  const queued = response.json();
  assert.deepEqual({ ok: queued.ok, queued: queued.queued, duplicate: queued.duplicate }, { ok: true, queued: true, duplicate: false });
  const stored = await row(queued.event_id);
  assert.equal(stored.processed_at, null);
  assert.equal(stored.payload.route, "events");
  assert.equal(stored.payload.body.subject, "Please replace my windows");
  assert.equal((await projects(org)).length, 0, "nothing is imported inside the request");

  const outcomes: any[] = [];
  inbox.setWebhookInboxResultListenerForTests((_row, result) => outcomes.push(result));
  try {
    assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 1, failed: 0, dropped: 0 });
  } finally {
    inbox.setWebhookInboxResultListenerForTests(null);
  }
  const imported = await projects(org);
  assert.equal(imported.length, 1);
  assert.equal(imported[0].data.source, "email_lead");
  assert.equal(imported[0].data.address, "123 Cedar Street, Boise, ID 83702");
  assert.equal(outcomes[0].status, 200);
  assert.equal(outcomes[0].body.accepted, true);
  assert.equal(outcomes[0].body.project.id, imported[0].id);
  const closed = await row(queued.event_id);
  assert.ok(closed.processed_at);
  assert.deepEqual(closed.payload, {}, "the stored mail is emptied once it is processed");

  // The oracle: the same mail through the function the route called inside the request before.
  const other = await register();
  const inline = await email.processInboundLeadEmail(leadMail(other, `lead-${other.suffix}`) as any);
  assert.equal(inline?.accepted, true);
  const [inlineProject] = await projects(other);
  const comparable = (project: any) => ({
    source: project.data.source, address: project.data.address, title: project.data.title,
    contacts: (project.data.contacts || []).map((contact: any) => ({ name: contact.name, email: contact.email })),
    lead_source: { ...project.data.lead_source, inbound_email: "", to: [], external_id: "", postmark_message_id: "", received_at: "", received_local: null, raw_email: { ...project.data.lead_source.raw_email, to: "", headers: [] } },
    pipeline: (project.data.work_projection?.active_instances || []).map((instance: any) => [instance.template_id, instance.stage_id])
  });
  assert.deepEqual(comparable(imported[0]), comparable(inlineProject));
  const deliveries = (await org.get(`/v1/email/organizations/${org.orgId}/branch/default/lead-import/deliveries`)).items;
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].state, "imported");
});

test("mail to the organization's inbox becomes the same inbound message as inline processing made", async () => {
  const org = await register();
  const delivered = await deliverInboundEmail(send(customerMail(org, `mail-${org.suffix}`)));
  assert.equal(delivered.response.statusCode, 202, delivered.response.body);
  assert.equal(delivered.outcome?.status, 200);
  assert.equal(delivered.outcome!.body.created, true);
  const viaInbox = await inboundMail(org.orgId);
  assert.equal(viaInbox.length, 1);
  assert.equal(viaInbox[0].id, delivered.outcome!.body.message_id);
  assert.equal(viaInbox[0].text_body, "The gate code is 4321.");
  assert.equal(viaInbox[0].status, "delivered");

  const { processInboundEmail } = await import("../email/inbound.js");
  const other = await register();
  await processInboundEmail(customerMail(other, `mail-${other.suffix}`) as any);
  const viaInline = await inboundMail(other.orgId);
  const comparable = (message: any) => {
    const { id, organization_id, conversation_id, created_at, updated_at, delivered_at, recipients, metadata, idempotency_key, ...rest } = message;
    for (const key of Object.keys(rest)) if (key.endsWith("_json")) delete rest[key];
    return { ...rest, recipients: recipients.length, metadata: { ...metadata, email: { ...metadata.email, message_id: "" } }, keyed: Boolean(idempotency_key) };
  };
  assert.deepEqual(comparable(viaInbox[0]), comparable(viaInline[0]));
});

test("a second delivery of the same mail is stored once and applied once", async () => {
  const org = await register();
  const mail = customerMail(org, `dup-${org.suffix}`);
  const first = await send(mail)();
  const early = await send(mail)();
  assert.equal(early.statusCode, 202);
  assert.equal(early.json().duplicate, true);
  assert.equal(early.json().event_id, first.json().event_id);
  assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 1, failed: 0, dropped: 0 });
  // And after it is processed (the row stays as the duplicate marker, with its body emptied).
  const late = await deliverInboundEmail(send(mail));
  assert.equal(late.queued.duplicate, true);
  assert.equal(late.outcome, undefined);
  assert.equal((await inboundMail(org.orgId)).length, 1);
  // The same provider id for another organization's address is another mail.
  const other = await register();
  const elsewhere = await deliverInboundEmail(send(customerMail(other, `dup-${org.suffix}`)));
  assert.equal(elsewhere.queued.duplicate, false);
  assert.equal((await inboundMail(other.orgId)).length, 1);
});

test("a failed attempt leaves the mail pending with its attempts and error; a later drain applies it once", async () => {
  const org = await register();
  const response = await send(leadMail(org, `fail-${org.suffix}`))();
  const eventId = response.json().event_id;
  let failures = 1;
  inbox.setWebhookInboxProbeForTests((event) => { if (event.event_id === eventId && failures-- > 0) throw new Error("extractor unavailable"); });
  try {
    assert.equal(response.statusCode, 202);
    assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 0, failed: 1, dropped: 0 });
    let stored = await row(eventId);
    assert.equal(stored.processed_at, null);
    assert.equal(Number(stored.attempts), 1);
    assert.equal(stored.processing_error, "extractor unavailable");
    assert.ok(Date.parse(stored.next_attempt_at) > Date.now());
    assert.equal(stored.payload.body.subject, "Please replace my windows", "the mail is kept until it is processed");
    assert.equal((await projects(org)).length, 0);
    assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 0, failed: 0, dropped: 0 }, "not due again yet");

    await store.getCommunicationsDatabase().prepare("UPDATE communication_webhook_events SET next_attempt_at = ? WHERE provider = 'email_inbound' AND event_id = ?").run(new Date(Date.now() - 1000).toISOString(), eventId);
    assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 1, failed: 0, dropped: 0 });
    stored = await row(eventId);
    assert.ok(stored.processed_at);
    assert.equal(stored.processing_error, "");
    assert.equal((await projects(org)).length, 1);
    assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 0, failed: 0, dropped: 0 });
    assert.equal((await projects(org)).length, 1);
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }
});

test("mail that can never be imported is closed with its reason instead of being retried; mail for nobody is dropped", async () => {
  const org = await register();
  // What the importer answers for a lead with nothing to make a lead from: a 400, which the provider used to retry in vain.
  const { badRequest } = await import("../platform/errors.js");
  const response = await send(leadMail(org, `refused-${org.suffix}`))();
  assert.equal(response.statusCode, 202, response.body);
  const refusedId = response.json().event_id;
  inbox.setWebhookInboxProbeForTests((event) => { if (event.event_id === refusedId) throw badRequest("lead_missing_contact_data", "The email matched a lead address but did not contain contact or address data."); });
  try {
    assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 0, failed: 0, dropped: 1 });
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }
  const closed = await row(refusedId);
  assert.ok(closed.processed_at, "it will not be tried again");
  assert.match(closed.processing_error, /did not contain contact or address data/);
  assert.deepEqual(closed.payload, {});
  assert.equal((await projects(org)).length, 0);
  assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 0, failed: 0, dropped: 0 });

  // Mail to a lead address that is not a lead is recorded as rejected, as before.
  const notLead = await deliverInboundEmail(send({ provider: "cloudflare_email", provider_event_id: `news-${org.suffix}`, from: { address: "provider@example.test" }, to: [{ address: org.leadAddress }], subject: "Monthly newsletter", text: "Unsubscribe from our newsletter." }));
  assert.equal(notLead.outcome?.status, 202);
  assert.equal(notLead.outcome!.body.reason, "not_a_lead");

  const nobody = await deliverInboundEmail(send({ from: { address: "stranger@example.test" }, to: [{ address: "nobody@firstmatemail.com" }], subject: "Hello", text: "Hi" }));
  assert.equal(nobody.response.statusCode, 202);
  assert.deepEqual(nobody.outcome, { status: 202, body: { ok: true, accepted: false, reason: "no_matching_inbox" } });
  assert.equal((await row(nobody.queued.event_id)).processing_error, "");
});

test("two drains at once process a mail once", async () => {
  const org = await register();
  const response = await send(leadMail(org, `race-${org.suffix}`))();
  const eventId = response.json().event_id;
  let runs = 0;
  inbox.setWebhookInboxProbeForTests(async (event) => { if (event.event_id === eventId) { runs += 1; await new Promise(resolve => setTimeout(resolve, 50)); } });
  try {
    const results = await Promise.all([email.drainInboundEmailInbox(), email.drainInboundEmailInbox(), email.drainInboundEmailInbox()]);
    assert.equal(runs, 1);
    assert.equal(results.reduce((sum, result) => sum + result.processed, 0), 1);
    assert.equal((await projects(org)).length, 1);
  } finally {
    inbox.setWebhookInboxProbeForTests(null);
  }
});

test("the Postmark route stores and answers too; a request without the token stores nothing", async () => {
  const org = await register();
  const postmark = {
    MessageID: `postmark-${org.suffix}`, From: "provider@example.test", To: org.leadAddress, Subject: "Roof leak",
    TextBody: "Name: Pat Postmark\nPhone: (555) 444-1212\nEmail: pat@example.test\nAddress: 9 Elm Street, Boise, ID 83702"
  };
  const delivered = await deliverInboundEmail(send(postmark, "/v1/email/inbound/postmark"));
  assert.equal(delivered.response.statusCode, 202, delivered.response.body);
  assert.equal(delivered.queued.queued, true);
  assert.equal(delivered.outcome?.status, 200);
  assert.equal(delivered.outcome!.body.accepted, true);
  assert.equal((await projects(org)).length, 1);
  const again = await deliverInboundEmail(send(postmark, "/v1/email/inbound/postmark"));
  assert.equal(again.queued.duplicate, true);
  assert.equal((await projects(org)).length, 1);

  const noRecipients = await send({ MessageID: "postmark-nobody", From: "provider@example.test", Subject: "x" }, "/v1/email/inbound/postmark")();
  assert.equal(noRecipients.statusCode, 202);
  assert.deepEqual(noRecipients.json(), { ok: true, accepted: false, reason: "no_recipients" });

  const unauthenticated = await send(leadMail(org, `unauth-${org.suffix}`), "/v1/email/inbound/events", "wrong")();
  assert.equal(unauthenticated.statusCode, 401);
  const invalid = await send({ to: [] })();
  assert.equal(invalid.statusCode, 400, "a malformed event is refused at the door, as before");
  assert.deepEqual(await email.drainInboundEmailInbox(), { processed: 0, failed: 0, dropped: 0 });
});
