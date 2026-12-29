import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

/** Who is told about a dispute's answer (payments/dispute_filing.ts): the mail service is a stand-in at the fetch seam. */
const DAY = 86_400_000, realFetch = globalThis.fetch;
const mail: Array<{ To: string; Subject: string; TextBody: string }> = [];
let storageRoot = "", mailDown = false;

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-dispute-filing-test-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"),
    EMAIL_OUTBOUND_DISABLED: "0", POSTMARK_SERVER_TOKEN: "test_fake_token", PAYMENTS_STAFF_EMAILS: "", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error" });
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    if (!String(input?.url || input).includes("postmarkapp.com")) return realFetch(input, init);
    if (mailDown) return new Response("{}", { status: 500 });
    mail.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ErrorCode: 0, MessageID: `m${mail.length}` }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await closePlatformFixtureStores();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

test("FirstMate's staff hear of a submitted answer, are chased in its last days, and the company hears what became of it", async () => {
  const orgId = "org_dispute_filing", userId = "user_dispute_owner";
  const { createOrganization, createIdentity, addIdentityMembership, saveGlobal, upsertDocument, readDocument, listDocuments } = await import("../platform/storage.js");
  await createOrganization({ id: orgId, name: "Summit Roofing" } as any);
  await enableExpandedPlatformFixture(orgId);
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, money: true }, money: { merchant_processing: true } } } }, { replace: false });
  const identity = await createIdentity({ email: "olive@example.test", name: "Olive Owner" } as any) as any;
  await addIdentityMembership(String(identity.id), orgId, userId, "owner");
  await upsertDocument(orgId, "users", { id: userId, data: { id: userId, identity_id: identity.id, org_permissions: { level: "owner", items: {} }, name: "Olive Owner", email: "olive@example.test", status: "active", role: "owner", role_ids: ["owner"] } } as any);
  const { saveInternalUser } = await import("../internal/storage.js");
  await saveInternalUser({ email: "filer@example.test", name: "Filer", status: "active", role: "admin" } as any);
  await saveInternalUser({ email: "tech@example.test", name: "Tech", status: "active", role: "tech" } as any);
  await saveInternalUser({ email: "gone@example.test", name: "Gone", status: "disabled", role: "admin", disabled: true } as any);
  const due = Date.now() + 10 * DAY;
  const { PAYMENT_DISPUTE_COLLECTION } = await import("../payments/payouts.js"), { saveDisputeResponse, staffActOnDisputeResponse } = await import("../payments/disputes.js"), { chaseDisputeAnswers } = await import("../payments/dispute_filing.js");
  const dispute = (id: string, provider = "forward") => upsertDocument(orgId, PAYMENT_DISPUTE_COLLECTION, { id, data: { id, provider, provider_dispute_id: `dsp_${id}`, status: "created", amount_cents: 125_000, currency: "USD", respond_by: new Date(due).toISOString() } } as any);
  const response = async (id: string) => ((await readDocument(orgId, PAYMENT_DISPUTE_COLLECTION, id)) as any).data.response;
  const ctx = { orgId, userId, identity: { name: "Olive Owner", email: "olive@example.test" } } as any, staff = { orgId, userId: "", identity: { name: "Filer", email: "filer@example.test" } } as any;
  const answer = { action: "submit", decision: "contest", summary: "The customer signed for the finished roof on November 1." } as const;

  await dispute("d1");
  await saveDisputeResponse(orgId, "d1", { action: "save", decision: "contest" } as any, ctx);
  assert.equal(mail.length, 0, "a draft is nobody's business yet");
  await saveDisputeResponse(orgId, "d1", answer as any, ctx);
  assert.deepEqual(mail.map((message) => message.To), ["filer@example.test"], "active administrators, who are the ones that can file");
  assert.match(mail[0]!.Subject, /^File a dispute answer for Summit Roofing by /);
  assert.match(mail[0]!.TextBody, /\$1,250\.00/);
  assert.match(mail[0]!.TextBody, /dsp_d1/);
  assert.doesNotMatch(mail[0]!.TextBody, /signed for the finished roof/, "what was answered stays in FirstMate");
  assert.ok((await response("d1")).staff_told_at);

  // Quiet until its last days, then once.
  assert.equal(await chaseDisputeAnswers(orgId), 0);
  assert.equal(await chaseDisputeAnswers(orgId, { now: due - 2 * DAY }), 1);
  assert.match(mail[1]!.Subject, /^Due soon: Summit Roofing/);
  assert.equal(await chaseDisputeAnswers(orgId, { now: due - DAY }), 0);

  // Sent back, then answered again: told anew; filed: the person who sent it hears both times.
  await staffActOnDisputeResponse(orgId, "d1", { action: "return", note: "Add the signed contract." } as any, staff);
  await saveDisputeResponse(orgId, "d1", answer as any, ctx);
  assert.equal(mail.length, 3);
  assert.equal((await response("d1")).staff_chased_at, undefined);
  await staffActOnDisputeResponse(orgId, "d1", { action: "filed" } as any, staff);
  const notes = (await listDocuments(orgId, "notifications")).map((doc: any) => doc.data).sort((a: any, b: any) => a.kind.localeCompare(b.kind));
  assert.deepEqual(notes.map((note: any) => [note.kind, note.target_user_ids, note.frontend_action]), ["dispute_answer_filed", "dispute_answer_returned"].map((kind) => [kind, [userId], { kind: "open_money_record", record: "dispute:d1" }]));
  assert.match(notes[1].body, /Add the signed contract/);
  assert.equal(await chaseDisputeAnswers(orgId, { now: due }), 0, "filed: nothing to chase");

  // An email that did not go out is sent by the next comparison; the answer is saved either way.
  await dispute("d2");
  mailDown = true;
  assert.equal((await saveDisputeResponse(orgId, "d2", answer as any, ctx) as any).dispute.response.status, "submitted");
  assert.equal((await response("d2")).staff_told_at, undefined);
  mailDown = false;
  assert.equal(await chaseDisputeAnswers(orgId), 1);
  assert.equal(mail.length, 4);

  // The simulator's disputes have nobody to file with.
  await dispute("d3", "mock");
  await saveDisputeResponse(orgId, "d3", answer as any, ctx);
  assert.equal(await chaseDisputeAnswers(orgId, { now: due }), 1, "only d2's last days");
  assert.equal(mail.length, 5);

  process.env.PAYMENTS_STAFF_EMAILS = "Payments@example.test, payments@example.test";
  const { disputeStaffEmails } = await import("../payments/dispute_filing.js");
  assert.deepEqual(await disputeStaffEmails(), ["payments@example.test"]);
});
