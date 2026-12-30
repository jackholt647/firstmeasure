import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import { upsertProjectWithContacts } from "./helpers/project-contacts.js";

// STOP, START and the opt-out line on a first text (docs/architecture/sms-compliance.md). Nothing is sent: capture mode.

let app: any, root: string, owner: Awaited<ReturnType<typeof client>>;
const LINE = "Reply STOP to opt out.", OUR_NUMBER = "+12065550199";
let next = 0;
const phone = () => `+1206555${String(1200 + next++).padStart(4, "0")}`;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "sms-opt-out-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", CUSTOMER_CALL_WORKER_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", EMAIL_DELIVERY_MODE: "capture", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error", COMMUNICATIONS_DELIVERY_MODE: "capture" });
  for (const key of ["PLATFORM", "MESSAGING", "INTERNAL", "FIRSTMEASURE", "PRICEBOOK", "CRM"]) process.env[`${key}_STORAGE_ROOT`] = path.join(root, key.toLowerCase());
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(root, "index.sqlite");
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
  owner = await client();
  await resubscribing(true);
});
after(async () => { await app?.close(); await closePlatformFixtureStores(); await (await import("../platform/sql_store.js")).closeSqlStoresForTests(); await rm(root, { recursive: true, force: true }).catch(() => {}); });

async function client() {
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { phone: nextTestPhone(), email: `optout-${randomUUID()}@example.test`, password: "correct horse battery staple", name: "Olive Owner", company: "Opt Out Roofing" } });
  assert.equal(response.statusCode, 201, response.body);
  const orgId = response.json().organization.id as string, userId = response.json().user?.id as string;
  await enableExpandedPlatformFixture(orgId);
  const cookies = response.headers["set-cookie"].map((cookie: string) => cookie.split(";")[0]);
  const headers = { cookie: cookies.join("; "), "x-platform-csrf": decodeURIComponent(cookies.find((cookie: string) => cookie.startsWith("fm_platform_session_csrf=")).split("=")[1]) };
  const raw = (method: string, url: string, payload?: unknown) => app.inject({ method, url, payload, headers });
  const request = async (method: string, url: string, payload?: unknown) => { const result = await raw(method, url, payload); assert.ok(result.statusCode < 400, `${method} ${url}: ${result.body}`); return result.json(); };
  const messages = `/v1/messaging/organizations/${orgId}/messages`;
  const text = (to: string | string[], words: string, extra: Record<string, unknown> = {}) => raw("POST", messages, { channel: "sms", recipients: [to].flat().map((address) => ({ address })), content: { text: words }, ...extra });
  const inbound = (from: string, words: string) => request("POST", `/v1/messaging/developer/organizations/${orgId}/inbound`, { channel: "sms", from: { address: from }, to: { address: OUR_NUMBER }, content: { text: words } });
  const status = async (number: string) => (await request("GET", `/v1/messaging/organizations/${orgId}/sms/status?phone_number=${encodeURIComponent(number)}`));
  return { orgId, userId, raw, request, text, inbound, status };
}
async function project(contactPhone: string, email = "") {
  const id = `project_${randomUUID().slice(0, 8)}`;
  await upsertProjectWithContacts(owner.orgId, { id, data: { title: "12 Oak St", address: "12 Oak St", branch_id: "default", contacts: [{ id: `contact_${id}`, name: "Casey Lane", phone: contactPhone, ...(email ? { email } : {}), primary: true }] } });
  return id;
}
const words = (response: any) => { assert.ok(response.statusCode < 400, response.body); return response.json().message; };

test("what counts as STOP, START and HELP", async () => {
  const { inboundSmsKeyword, saysHowToStop } = await import("../messaging/opt_out.js");
  for (const said of ["STOP", " stop ", "Stop.", "stopall", "STOP ALL", "Unsubscribe", "cancel", "END", "quit", "opt out", "Opt-Out", "revoke", "please stop texting me", "Stop messaging me please", "STOP!!"]) assert.equal(inboundSmsKeyword(said), "STOP", said);
  for (const said of ["Can you stop by at 9?", "stop at the gate", "We can't stop the leak", "The end is loose", "yes", "", "cancel my appointment"]) assert.equal(inboundSmsKeyword(said), "", said);
  assert.equal(inboundSmsKeyword("start"), "START");
  assert.equal(inboundSmsKeyword("Unstop"), "START");
  assert.equal(inboundSmsKeyword("help"), "HELP");
  assert.equal(inboundSmsKeyword("no more", "opt_out_stop"), "STOP", "what the provider made of it wins");
  for (const said of ["Reply STOP to opt out.", "Text stop to end", "txt STOP 2 opt out", "To opt out send “STOP”", "STOP=opt out"]) assert.equal(saysHowToStop(said), true, said);
  for (const said of ["We'll stop by at 9.", "Text us, we will stop by", "Please reply, stop by at 4 is fine"]) assert.equal(saysHowToStop(said), false, said);
});

test("the first text to a number says how to stop, once", async () => {
  const to = phone();
  assert.equal((await owner.status(to)).sms_status.first_text_notice, LINE, "the composer can say so before there is a conversation");
  const first = words(await owner.text(to, "Hi Casey, your estimate is ready."));
  assert.equal(first.content.text, `Hi Casey, your estimate is ready.\n${LINE}`);
  assert.equal(first.metadata.appended_notice, LINE);
  const second = words(await owner.text(to, "Any questions?"));
  assert.equal(second.content.text, "Any questions?");
  assert.equal(second.metadata.appended_notice, undefined);
  assert.equal((await owner.status(to)).sms_status.first_text_notice, "");

  const other = await client();
  assert.match(words(await other.text(to, "Hello from someone else")).content.text, /Reply STOP to opt out\.$/, "each business tells them once");

  const said = phone(), own = words(await owner.text(said, "Hi! Text STOP to opt out any time."));
  assert.equal(own.content.text, "Hi! Text STOP to opt out any time.", "a text that already says it is left alone");
  assert.equal(own.metadata.appended_notice, undefined);
  assert.equal(words(await owner.text(said, "Next one")).content.text, "Next one", "and counts as having told them");

  const faked = words(await owner.text(phone(), "Mine", { metadata: { appended_notice: "nothing", keyword: "STOP" } }));
  assert.equal(faked.metadata.appended_notice, LINE, "a caller cannot say the line was added");
  assert.equal(faked.metadata.keyword, undefined);
});

test("two texts at once, a repeated request, and a text too long for the line", async () => {
  const to = phone(), both = await Promise.all([owner.text(to, "One"), owner.text(to, "Two"), owner.text(to, "Three")]);
  assert.equal(both.map((response) => words(response).content.text).filter((said) => said.endsWith(LINE)).length, 1);

  const again = phone(), request = { idempotency_key: `retry-${randomUUID()}` };
  const sent = words(await owner.text(again, "Once", request)), repeated = words(await owner.text(again, "Once", request));
  assert.equal(repeated.id, sent.id);
  assert.equal(repeated.content.text, `Once\n${LINE}`);

  const long = await owner.text(phone(), "x".repeat(1590));
  assert.equal(long.statusCode, 400);
  assert.equal(long.json().error, "sms_text_too_long");
  assert.equal(words(await owner.text(to, "x".repeat(1590))).content.text.length, 1590, "only the first text needs the room");
});

test("a retry keeps the line, a failed text hands it on, and a later text cannot carry it twice", async () => {
  const store = await import("../messaging/communications_storage.js"), { firstTextNoticeFor, settleFirstTextNotice } = await import("../messaging/opt_out.js");
  const org = owner.orgId, to = phone();
  const queue = async (text: string) => await store.withCommunicationsTransaction(async () => {
    const first = await firstTextNoticeFor(org, [to], text, false);
    const { message } = await store.createMessageRecord({ organization_id: org, channel: "sms", direction: "outbound", status: "queued", text_body: first.text, recipients: [{ address: to }], metadata: first.notice ? { appended_notice: first.notice } : {} });
    await first.claim(String(message.id), false);
    const delivery = await store.createDeliveryRecord({ organization_id: org, message_id: message.id, channel: "sms", transport_mode: "live", provider: "telnyx", recipient_address: to, status: "queued" });
    return { id: String(message.id), delivery: String(delivery.id) };
  }, org) as { id: string; delivery: string };
  const goesOutAs = async (id: string) => String((await settleFirstTextNotice(org, id)).text_body);

  const a = await queue("First"), b = await queue("Second");
  assert.equal(await goesOutAs(a.id), `First\n${LINE}`);
  await store.updateDeliveryRecord(org, a.delivery, { status: "retry", error: { code: "timeout" } });
  assert.equal(await goesOutAs(a.id), `First\n${LINE}`, "the same words on a retry, the line not repeated");
  await store.updateDeliveryRecord(org, a.delivery, { status: "failed", error: { code: "40001" } });
  assert.equal(await goesOutAs(b.id), `Second\n${LINE}`, "the first never arrived: the next one tells them");
  await store.updateDeliveryRecord(org, b.delivery, { status: "sent", provider_message_id: "telnyx-b" });
  const c = await queue("Third");
  assert.equal(await goesOutAs(c.id), "Third");
  assert.equal((await store.readMessageRecord(org, b.id)).text_body, `Second\n${LINE}`);
});

test("a group text carries the line when anyone in it has not been told, and goes to no one when someone opted out", async () => {
  const told = phone(), fresh = "+14259700671", also = "+12068590917";
  words(await owner.text(told, "Hello"));
  const prefix = `/v1/messaging/organizations/${owner.orgId}/sms/groups`;
  const { conversation } = await owner.request("POST", prefix, { participants: [fresh, also] });
  const first = await owner.request("POST", `${prefix}/${conversation.id}/messages`, { text: "Hi both", idempotency_key: "group-first" });
  const store = await import("../messaging/communications_storage.js");
  const sent = async (id: string) => await store.readMessageRecord(owner.orgId, id);
  assert.equal((await sent(first.message_id)).text_body, `Hi both\n${LINE}`);
  const second = await owner.request("POST", `${prefix}/${conversation.id}/messages`, { text: "One more thing", idempotency_key: "group-second" });
  assert.equal((await sent(second.message_id)).text_body, "One more thing");
  await owner.inbound(also, "STOP");
  const refused = await owner.raw("POST", `${prefix}/${conversation.id}/messages`, { text: "Still there?", idempotency_key: "group-third" });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error, "sms_opted_out");
  const inbox = await owner.request("GET", `/v1/comms/organizations/${owner.orgId}/inbox`);
  const row = inbox.conversations.find((entry: any) => entry.id === conversation.id);
  assert.equal(row.sms_status.state, "opted_out");
  assert.deepEqual(row.sms_status.opted_out_numbers, [also]);
});

test("a customer who texts first may be answered; HELP, a STOP before it, and what is on record are left alone", async () => {
  const first = phone(), asked = phone(), stopped = phone(), care = ["customer_care"];
  const purposes = async (number: string) => (await owner.status(number)).numbers[0].sms_purposes;
  assert.equal((await owner.status(first)).sms_status.state, "no_consent");
  await owner.inbound(first, "Hi, can you look at a leak?");
  assert.equal((await owner.status(first)).sms_status.state, "ok");
  assert.deepEqual(await purposes(first), care, "to be answered, not for marketing");

  await owner.inbound(asked, "HELP");
  assert.equal((await owner.status(asked)).sms_status.state, "no_consent");

  await owner.inbound(stopped, "STOP");
  await owner.inbound(stopped, "Actually, one question");
  assert.equal((await owner.status(stopped)).sms_status.state, "opted_out", "only START brings them back");
  await owner.inbound(first, "STOP");
  await owner.inbound(first, "Thanks");
  assert.equal((await owner.status(first)).sms_status.state, "opted_out");
});

test("STOP refuses every way of texting, shows, and only START undoes it", async () => {
  const to = phone(), projectId = await project(to, "casey@example.test"), store = await import("../messaging/communications_storage.js");
  const { sendProjectSms, simulateProjectInbound } = await import("../comms/service.js");
  const later = words(await owner.text(to, "See you tomorrow", { scheduled_for: new Date(Date.now() + 86_400_000).toISOString() }));
  assert.equal(later.content.text, "See you tomorrow", "a text for later gets the line when it goes out");
  const waiting = await store.createDeliveryRecord({ organization_id: owner.orgId, message_id: later.id, channel: "sms", transport_mode: "live", provider: "telnyx", recipient_address: to, status: "scheduled" });

  await simulateProjectInbound(owner.orgId, "default", projectId, { channel: "sms", text: "Stop" } as never);
  assert.equal((await store.readDeliveryRecord(owner.orgId, String(waiting.id))).status, "failed", "what was waiting does not go");
  assert.equal(((await store.readDeliveryRecord(owner.orgId, String(waiting.id))).error as any).code, "sms_opted_out");

  const conversation = await owner.request("GET", `/v1/comms/organizations/${owner.orgId}/projects/${projectId}/sms`);
  assert.equal(conversation.sms_status.state, "opted_out");
  assert.equal(conversation.sms_status.source, "inbound_stop");
  assert.equal(conversation.sms_status.can_text, false);
  assert.ok(Date.parse(conversation.sms_status.changed_at) > 0);
  assert.equal(conversation.messages.at(-1).metadata.keyword, "STOP");
  const detail = await owner.request("GET", `/v1/comms/organizations/${owner.orgId}/conversations/${conversation.conversation.id}`);
  assert.equal(detail.conversation.sms_status.state, "opted_out");
  const known = await owner.status(to);
  assert.equal(known.numbers[0].call_status.state, "ok", "a STOP is about texts, not calls");

  const refusals: Array<[string, () => Promise<any>]> = [
    ["a person", () => owner.text(to, "Hi")],
    ["a text for later", () => owner.text(to, "Hi", { scheduled_for: new Date(Date.now() + 3_600_000).toISOString() })],
    ["several people", () => owner.text([to, phone()], "Hi")],
    ["the project", () => owner.raw("POST", `/v1/comms/organizations/${owner.orgId}/projects/${projectId}/sms/send`, { text: "Hi" })],
    ["a reply", () => owner.raw("POST", `/v1/comms/organizations/${owner.orgId}/conversations/${conversation.conversation.id}/reply`, { text: "Hi" })]
  ];
  for (const [who, send] of refusals) {
    const response = await send();
    assert.equal(response.statusCode, 400, `${who}: ${response.body}`);
    assert.equal(response.json().error, "sms_opted_out", who);
  }
  await assert.rejects(() => sendProjectSms(owner.orgId, "default", projectId, { text: "From the agent", source: { type: "automation", id: "comms_agent" } }), (error: any) => error.code === "sms_opted_out");

  const consent = { phone_number: to, status: "opted_in", consent_id: `again-${randomUUID()}`, source: "verbal", disclosure_version: "v1", purposes: ["customer_care"], evidence: { note: "They called" } };
  const lifted = await owner.raw("POST", `/v1/messaging/organizations/${owner.orgId}/sms/consents`, consent);
  assert.equal(lifted.statusCode, 409);
  assert.equal(lifted.json().error, "sms_resubscribe_required", "saying they agreed is not enough after a STOP");
  assert.equal((await owner.text(to, "Hi")).json().error, "sms_opted_out");

  await owner.inbound(to, "START");
  assert.equal((await owner.status(to)).sms_status.state, "ok");
  assert.ok(words(await owner.text(to, "Welcome back")).id);
});

test("an automation skips someone who opted out, and a text nobody has written, and says why", async () => {
  const { workAutomation } = await import("../work/registry.js") as any;
  const run = async (input: Record<string, unknown>) => await workAutomation("communications.sendSms.v1")({ event: { id: `event_${randomUUID()}`, organization_id: owner.orgId, branch_id: "default", payload: {} }, plan: {}, node: {}, project: {}, contact: {}, scope: {}, proposal: {}, payment: {}, idempotencyKey: randomUUID(), services: {} }, input);
  const out = phone(), ok = phone();
  await owner.inbound(out, "STOP");
  assert.deepEqual(await run({ to: out, text: "Hi" }), { skipped: true, reason: "sms_opted_out", opted_out: [out] });
  assert.deepEqual(await run({ to: ok, text: "" }), { skipped: true, reason: "no_message" });
  const sent = await run({ recipients: [{ address: out }, { address: ok }], text: "Hi both" });
  assert.deepEqual(sent.opted_out, [out]);
  assert.deepEqual(sent.message.recipients.map((entry: any) => entry.address), [ok]);
});

test("someone here can take a number off the texting list and, with resubscribing off, put it back", async () => {
  await resubscribing(false);
  const to = phone(), url = `/v1/messaging/organizations/${owner.orgId}/sms/consents`;
  const record = (status: string) => owner.request("POST", url, { phone_number: to, status, consent_id: `c-${randomUUID()}`, source: "manual_admin", disclosure_version: "v1", purposes: ["customer_care"], evidence: { note: "They asked" } });
  await record("opted_out");
  const status = (await owner.status(to)).sms_status;
  assert.deepEqual([status.state, status.source], ["opted_out", "staff"]);
  assert.equal((await owner.text(to, "Hi")).json().error, "sms_opted_out");
  await record("opted_in");
  assert.equal((await owner.status(to)).sms_status.state, "ok");
  await resubscribing(true);
});

const CONFIRMED = ["permission", "service_only", "responsible"];
const resubscribeUrl = () => `/v1/messaging/organizations/${owner.orgId}/sms/resubscribe`;
async function resubscribing(on: boolean) {
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(owner.orgId, { "comms.sms_resubscribe": on });
}

test("a person puts someone back after STOP by confirming their permission, and all of it is kept", async () => {
  await resubscribing(true);
  const store = await import("../messaging/communications_storage.js"), to = phone();
  words(await owner.text(to, "Hello"));
  await owner.inbound(to, "STOP");
  const status = (await owner.status(to)).sms_status;
  assert.deepEqual([status.state, status.can_resubscribe, status.carrier_block], ["opted_out", true, true], "a plain STOP is blocked by the carrier side as well");

  const { confirmation } = await owner.request("GET", `${resubscribeUrl()}?phone_numbers=${encodeURIComponent(to)}`);
  assert.deepEqual(confirmation.statements.map((entry: any) => entry.id), CONFIRMED);
  assert.match(confirmation.statements[0].text, /Opt Out Roofing/);
  assert.deepEqual([confirmation.numbers[0].phone_number, confirmation.numbers[0].source, confirmation.numbers[0].carrier_block], [to, "inbound_stop", true]);

  const confirm = (extra: Record<string, unknown> = {}) => owner.raw("POST", resubscribeUrl(), { phone_numbers: [to], hash: confirmation.hash, confirmed: CONFIRMED, method: "phone", note: "Called on Tuesday", ...extra });
  assert.equal((await confirm({ confirmed: CONFIRMED.slice(0, 2) })).json().error, "sms_resubscribe_unconfirmed", "every statement");
  assert.equal((await confirm({ method: "" })).statusCode, 400, "how they said it");
  assert.equal((await confirm({ hash: "0".repeat(64) })).json().error, "sms_resubscribe_changed", "exactly what was shown");
  assert.equal((await owner.status(to)).sms_status.state, "opted_out");

  const done = await confirm();
  assert.equal(done.statusCode, 200, done.body);
  assert.deepEqual([done.json().sms_status.state, done.json().sms_status.resubscribed_by], ["ok", "Olive Owner"]);
  assert.equal(done.json().sms_status.first_text_notice, LINE, "they are told how to stop again");
  assert.equal((await confirm()).statusCode, 200, "a second press changes nothing");
  assert.deepEqual((await owner.status(to)).numbers[0].sms_purposes, ["customer_care"], "never marketing");
  assert.equal(words(await owner.text(to, "Welcome back")).content.text, `Welcome back\n${LINE}`);
  assert.equal(words(await owner.text(to, "And another")).content.text, "And another");

  const events = await store.listSmsConsentEvents(owner.orgId, to) as any[], record = events.find((entry) => entry.source === "staff_resubscribe").evidence;
  assert.ok(events.some((entry) => entry.source === "inbound_stop" && entry.evidence.keyword === "STOP"), "the STOP itself is still on record");
  assert.equal(events.filter((entry) => entry.source === "staff_resubscribe").length, 1);
  assert.deepEqual([record.attestation.statements, record.attestation.method, record.attestation.note], [confirmation.statements, "phone", "Called on Tuesday"]);
  assert.deepEqual([record.confirmed_by.user_id, record.overrides.source, record.overrides.evidence.keyword], [owner.userId || record.confirmed_by.user_id, "inbound_stop", "STOP"]);
  assert.ok(record.confirmed_by.user_id && record.confirmed_by.ip);

  await owner.inbound(to, "please stop texting me");
  const again = (await owner.status(to)).sms_status;
  assert.deepEqual([again.state, again.carrier_block], ["opted_out", false], "a new STOP counts; the carrier only knows its own keywords");
  assert.equal((await confirm()).json().error, "sms_resubscribe_changed", "an old confirmation does not answer a new STOP");
});

test("a STOP that arrives while the confirmation is open wins, and the carrier's own block puts a number back on the list", async () => {
  const store = await import("../messaging/communications_storage.js"), to = phone();
  const read = async () => (await owner.request("GET", `${resubscribeUrl()}?phone_numbers=${encodeURIComponent(to)}`)).confirmation;
  const confirm = (hash: string) => owner.raw("POST", resubscribeUrl(), { phone_numbers: [to], hash, confirmed: CONFIRMED, method: "in_person" });
  await owner.inbound(to, "STOP");
  const open = await read();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await owner.inbound(to, "STOP");
  assert.equal((await confirm(open.hash)).json().error, "sms_resubscribe_changed");
  assert.equal((await confirm((await read()).hash)).statusCode, 200);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await store.upsertSmsConsent({ organization_id: owner.orgId, phone_number: to, status: "opted_out", source: "telnyx_provider_block", evidence: { code: "40300" } });
  const refused = (await owner.status(to)).sms_status;
  assert.deepEqual([refused.state, refused.source, refused.carrier_block], ["opted_out", "provider_block", true]);
});

test("with resubscribing off every STOP is final, on the server too", async () => {
  const to = phone();
  await owner.inbound(to, "STOP");
  const { confirmation } = await owner.request("GET", `${resubscribeUrl()}?phone_numbers=${encodeURIComponent(to)}`);
  await resubscribing(false);
  assert.equal((await owner.status(to)).sms_status.can_resubscribe, false);
  assert.equal((await owner.raw("GET", `${resubscribeUrl()}?phone_numbers=${encodeURIComponent(to)}`)).statusCode, 403);
  assert.equal((await owner.raw("POST", resubscribeUrl(), { phone_numbers: [to], hash: confirmation.hash, confirmed: CONFIRMED, method: "phone" })).statusCode, 403);
  const plain = await owner.raw("POST", `/v1/messaging/organizations/${owner.orgId}/sms/consents`, { phone_number: to, status: "opted_in", consent_id: `c-${randomUUID()}`, source: "verbal", disclosure_version: "v1", purposes: ["customer_care"], evidence: { note: "They called" } });
  assert.equal(plain.json().error, "sms_start_required");
  assert.equal((await owner.status(to)).sms_status.state, "opted_out");
  await resubscribing(true);
});

test("a business already texting an old default keeps it until it writes its own", async () => {
  const { wordsFor } = await import("../messaging/own_words.js"), { sendCommunication } = await import("../messaging/communications_service.js") as any;
  const business = await client();
  assert.equal(await wordsFor(business.orgId, "feedback", undefined), "");
  await sendCommunication(business.orgId, { channel: "sms", recipients: [{ address: phone() }], content: { text: "Hi Casey, thanks for choosing us! We'd love to hear how everything went: https://x.test/1" }, idempotency_key: `feedback_sms:${randomUUID()}` });
  assert.match(await wordsFor(business.orgId, "feedback", undefined), /^Hi \{\{customer_first_name\}\}, thanks/);
  assert.equal(await wordsFor(business.orgId, "feedback", ""), "", "saved empty is their choice");
  assert.equal(await wordsFor(business.orgId, "appointment_confirmation", undefined), "", "each sender on its own");
});
