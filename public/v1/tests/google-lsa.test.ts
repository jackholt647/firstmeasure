// Google Local Services Ads lead import (integrations/google-lsa.ts) and the `audio` custom field type
// (docs/architecture/lead-import.md "Google Local Services Ads", custom-fields.md "Project media references").
// Google is not called: accounts run on the recorded fixtures (sample mode) or a scripted client.
import { seedNewOrganizationAppFlags } from "./helpers/config-library.js";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function sessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => (app.inject as any)({ method, url, payload,
    headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method) ? { "x-platform-csrf": csrf } : {}), ...headers } });
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const session = readCookie(response.headers["set-cookie"], "fm_platform_session"), token = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (session || token) {
      cookie = [session || cookie.split("; ").find((p) => p.startsWith("fm_platform_session=")) || "", token || cookie.split("; ").find((p) => p.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((token || "").split("=")[1] || csrf);
    }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}
const FLAGS = { platform: { lead_import: true }, email: { inbound_lead_import: true } };

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-lsa-test-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_LEAD_AI_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook") });
  if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: process.env.TEST_POSTGRES_URL, POSTGRES_AUTO_MIGRATE: "true", FIRSTMEASURE_ARTIFACT_STORAGE: "local" });
  delete process.env.CONNECTIONS_PUBLIC_ORIGIN;
  await seedNewOrganizationAppFlags(FLAGS);
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  (await import("../integrations/google-lsa.js")).setGoogleLsaClientForTests(null);
  if (app) await app.close();
  await closePlatformFixtureStores();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function register(client: ReturnType<typeof sessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User",
    company: "LSA Test Org", organization_id: `org_lsa_${suffix}`, global: { app_flags: FLAGS } });
  await enableExpandedPlatformFixture(data.organization.id, { "platform.lead_import": true });
  return { orgId: data.organization.id as string, userId: String(data.user?.id || "") };
}
const base = (orgId: string) => `/v1/integrations/organizations/${encodeURIComponent(orgId)}/google-lsa`;

test("Google LSA routes refuse anonymous callers and other organizations", async () => {
  const owner = sessionClient(), other = sessionClient();
  const { orgId } = await register(owner);
  await register(other);
  const anonymous = sessionClient();
  for (const [method, url] of [["GET", base(orgId)], ["POST", base(orgId)], ["PATCH", `${base(orgId)}/lsa_x`], ["DELETE", `${base(orgId)}/lsa_x`], ["POST", `${base(orgId)}/lsa_x/poll`], ["POST", `${base(orgId)}/lsa_x/authorize`]] as const) {
    const response = await anonymous.raw(method, url, method === "GET" || method === "DELETE" ? undefined : {});
    assert.equal(response.statusCode, 401, `${method} ${url} answered ${response.statusCode} to an anonymous caller`);
    const foreign = await other.raw(method, url, method === "GET" || method === "DELETE" ? undefined : {});
    assert.equal(foreign.statusCode, 403, `${method} ${url} answered ${foreign.statusCode} to another organization`);
  }
  // The OAuth callback needs a live state; a made-up one is refused without touching any organization.
  const callback = await anonymous.raw("GET", "/v1/integrations/google-lsa/oauth/callback?state=lsa_aaaaaaaaaaaaaaaaaaaaaaaa&code=x");
  assert.equal(callback.statusCode, 200);
  assert.match(callback.body, /was not connected/);
  // Google sign-in needs the server's OAuth client and public origin.
  const refused = await owner.raw("POST", base(orgId), { mode: "google" });
  assert.equal(refused.statusCode, 409);
  assert.match(refused.body, /not configured/);
});

test("a sample LSA account imports each lead once, with source, conversations and a playable recording", async () => {
  const client = sessionClient();
  const { orgId } = await register(client);
  const status = await client.request("GET", base(orgId));
  assert.equal(status.samplesAllowed, true);
  const { account } = await client.request("POST", base(orgId), { mode: "sample", branchId: "default" });
  assert.equal(account.status, "active");
  const first = await client.request("POST", `${base(orgId)}/${account.id}/poll`, {});
  assert.equal(first.account.lastError, "", first.account.lastError);
  assert.equal(first.account.counts.leads, 3);
  assert.equal(first.account.counts.skipped, 1, "the wiped-out lead is recorded as rejected, not imported");
  assert.equal(first.account.counts.recordings, 2);

  const { leadDeliveries } = await import("../leads/intake.js");
  const deliveries = (await leadDeliveries(orgId, { connectionId: account.id })).items as any[];
  assert.equal(deliveries.filter((d) => d.state === "imported").length, 3);
  assert.equal(deliveries.filter((d) => d.state === "rejected").length, 1);

  // A second poll (and a third) imports nothing again.
  const second = await client.request("POST", `${base(orgId)}/${account.id}/poll`, {});
  assert.equal(second.account.counts.leads, 3);
  assert.equal(second.account.counts.recordings, 2);
  assert.equal(second.account.counts.skipped, 1, "the wiped-out lead read again at the cursor is not skipped twice");
  assert.equal((await leadDeliveries(orgId, { connectionId: account.id })).items.find((d: any) => d.state === "rejected")?.attempts, 1);
  assert.equal((await leadDeliveries(orgId, { connectionId: account.id })).items.filter((d: any) => d.state === "imported").length, 3);

  const storage = await import("../platform/storage.js");
  const projects = await Promise.all(deliveries.filter((d) => d.state === "imported").map((d) => storage.readDocument(orgId, "projects", d.project_id)));
  const byLead = new Map(projects.map((p: any) => [String(p.data.lead_source.external_id), p]));
  const call = byLead.get("910000000001") as any;
  assert.equal(call.data.lead_source.provider, "google_lsa");
  assert.equal(call.data.lead_source.source_id, "google_lsa", "the CRM source catalog names it Google LSA");
  assert.equal(call.data.lead_source.provider_fields.lead_type, "PHONE_CALL");
  assert.ok(call.data.lead_source.delivery_source_id.startsWith("google-lsa:"));
  // The recording is kept in the project library and listed in the project's own audio field.
  const recordings = call.data.custom_field_values.lead_call_recordings;
  assert.equal(recordings.length, 1);
  const field = call.data.custom_field_schema.fields.find((f: any) => f.path === "lead_call_recordings");
  assert.equal(field.type, "audio");
  const media = await storage.readMediaMetadata(orgId, recordings[0].media_id);
  assert.equal(media.content_type, "audio/wav");
  assert.ok(call.data.photos.some((p: any) => p.media_id === recordings[0].media_id && p.media_type === "audio"));
  // It plays from our own media route, with byte ranges.
  const range = await client.raw("GET", `/v1/platform/organizations/${orgId}/media/${recordings[0].media_id}/file`, undefined, { range: "bytes=0-43" });
  assert.equal(range.statusCode, 206);
  assert.match(String(range.headers["content-type"]), /audio\/wav/);
  assert.equal(range.rawPayload.subarray(0, 4).toString(), "RIFF");

  // A tracking number is not the customer's phone: it stays on the lead, out of contact matching.
  const tracked = byLead.get("910000000003") as any;
  assert.equal(tracked.data.lead_source.provider_fields.tracking_extension, "4471");
  assert.deepEqual(tracked.data.lead_source.contacts[0].phones, []);

  // Messages and calls are on the lead's history.
  const { listEventRecords } = await import("../work/storage.js");
  const message = byLead.get("910000000002") as any;
  const events = (await listEventRecords(orgId, { project_id: message.id, type: "lead.conversation" })) as any[];
  assert.equal(events.length, 2);
  assert.ok(events.some((e) => e.payload.participant === "CONSUMER" && /loose shingles/.test(e.payload.text)));
  const callEvents = (await listEventRecords(orgId, { project_id: call.id, type: "lead.conversation" })) as any[];
  assert.equal(callEvents.length, 1);
  assert.equal(callEvents[0].payload.duration_seconds, 154);
});

test("the poll reads from its cursor, and won leads send feedback to Google once", async () => {
  const client = sessionClient();
  const { orgId } = await register(client);
  const lsa = await import("../integrations/google-lsa.js");
  const queries: string[] = [], feedback: Array<{ resource: string; body: any }> = [];
  lsa.setGoogleLsaClientForTests((_org, acct) => {
    const sample = lsa.sampleClient(acct);
    return { ...sample, async search(query) { queries.push(query); return sample.search(query); }, async feedback(resource, body) { feedback.push({ resource, body }); return { creditIssuanceDecision: "SUCCESS_NOT_REACHED_THRESHOLD" }; } };
  });
  try {
    const { account } = await client.request("POST", base(orgId), { mode: "sample" });
    await client.request("POST", `${base(orgId)}/${account.id}/poll`, {});
    const lastLead = /creation_date_time >= '([^']+)'/.exec(queries.filter((q) => /FROM local_services_lead WHERE/.test(q)).at(-1)!)![1]!;
    await client.request("POST", `${base(orgId)}/${account.id}/poll`, {});
    const next = /creation_date_time >= '([^']+)'/.exec(queries.filter((q) => /FROM local_services_lead WHERE/.test(q)).at(-1)!)![1]!;
    assert.ok(next > lastLead, "the second poll starts at the newest lead already seen");

    const { account: updated } = await client.request("PATCH", `${base(orgId)}/${account.id}`, { feedback: { enabled: true }, expectedRevision: (await client.request("GET", base(orgId))).accounts[0].revision });
    assert.equal(updated.feedback.enabled, true);
    const { leadDeliveries } = await import("../leads/intake.js");
    const won = ((await leadDeliveries(orgId, { connectionId: account.id })).items as any[]).find((d) => d.state === "imported")!;
    const { emitWorkEvent } = await import("../work/engine.js");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await emitWorkEvent({ organization_id: orgId, branch_id: "default", project_id: won.project_id, type: "opportunity.won", idempotency_key: `test-won:${won.project_id}`, payload: { reason: "Signed" } });
    await client.request("POST", `${base(orgId)}/${account.id}/poll`, {});
    await client.request("POST", `${base(orgId)}/${account.id}/poll`, {});
    assert.equal(feedback.length, 1, "feedback goes to Google once per lead");
    assert.match(feedback[0]!.resource, /^customers\/1234567890\/localServicesLeads\/\d+$/);
    assert.deepEqual(feedback[0]!.body, { surveyAnswer: "VERY_SATISFIED", surveySatisfied: { surveySatisfiedReason: "BOOKED_CUSTOMER" } });
  } finally { lsa.setGoogleLsaClientForTests(null); }
});

test("lead mapping: wiped-out leads are skipped and tracking numbers never reach contact matching", async () => {
  const { mapLead } = await import("../integrations/google-lsa.js");
  const acct = { id: "lsa_test", branchId: "default", customerId: "1234567890" };
  const wiped = mapLead({ localServicesLead: { id: "1", leadStatus: "WIPED_OUT", leadType: "MESSAGE" } }, acct);
  assert.equal(wiped.skip, true);
  const direct = mapLead({ localServicesLead: { id: "2", leadType: "BOOKING", leadStatus: "BOOKED", contactDetails: { consumerName: "Ana", phoneNumber: "+15125550101" }, serviceId: "roof_repair" } }, acct);
  assert.equal(direct.skip, false);
  if (!direct.skip) {
    assert.deepEqual(direct.lead.contacts, [{ name: "Ana", email: "", phones: ["+15125550101"] }]);
    assert.equal(direct.lead.provider, "google_lsa");
    assert.match(String(direct.lead.summary), /booking for roof repair/);
  }
});

test("audio fields hold audio from the record's own library, and URLs are fetched only from public addresses", async () => {
  const client = sessionClient();
  const { orgId } = await register(client);
  const storage = await import("../platform/storage.js");
  const { validateField, fieldSchema } = await import("../custom_fields/contracts.js");
  const { validateReference } = await import("../contacts/service.js");
  const { audioUrlOf, keepAudio, importAudioUrl } = await import("../custom_fields/audio-import.js");
  const field = { entity: "project", path: "intake_call", key: "intake_call", type: "audio", label: "Intake call", cardinality: "one" };
  assert.equal((fieldSchema(field as any) as any).properties.media_id.type, "string");
  validateField(field as any, { media_id: "media_1" });
  assert.throws(() => validateField(field as any, { media_id: "media_1", url: "https://x" }));

  const project = await storage.upsertDocument(orgId, "projects", { data: { title: "Audio field project", branch_id: "default" } });
  const other = await storage.upsertDocument(orgId, "projects", { data: { title: "Someone else's project", branch_id: "default" } });
  const { sampleRecording } = await import("../integrations/google-lsa-fixtures.js");
  const kept = await keepAudio(orgId, { type: "project", id: project.id }, { source: "test", bytes: sampleRecording(1), contentType: "audio/wav", label: "Intake call" });
  const again = await keepAudio(orgId, { type: "project", id: project.id }, { source: "test", bytes: sampleRecording(1), contentType: "audio/wav", label: "Intake call" });
  assert.equal(again.reference.media_id, kept.reference.media_id, "the same source is kept once");
  await validateReference(orgId, field, kept.reference, { id: project.id }, "project");
  await assert.rejects(validateReference(orgId, field, kept.reference, { id: other.id }, "project"), { code: "media_reference_owner" });
  const image = await storage.storeMediaUpload(orgId, { ownerType: "project", ownerId: project.id, slot: "photos", fileName: "roof.png", contentType: "image/png", bytes: Buffer.from("89504e470d0a1a0a", "hex") });
  await assert.rejects(validateReference(orgId, field, { media_id: image.id }, { id: project.id }, "project"), { code: "media_reference_type" });

  assert.equal(audioUrlOf("https://example.com/a.mp3"), "https://example.com/a.mp3");
  assert.equal(audioUrlOf({ url: "https://example.com/a.mp3" }), "https://example.com/a.mp3");
  assert.equal(audioUrlOf({ media_id: "m" }), "");
  assert.equal(audioUrlOf("ftp://example.com/a.mp3"), "");
  // Never our own network: loopback and private addresses are refused before any request.
  await assert.rejects(importAudioUrl(orgId, { type: "project", id: project.id }, "http://127.0.0.1:8011/v1/health"), { code: "audio_url" });
  await assert.rejects(importAudioUrl(orgId, { type: "project", id: project.id }, "http://169.254.169.254/latest/meta-data"), { code: "audio_url" });
});

test("trying sample data again is the same account, and lead-import.sources shows it on the Google LSA tile (GP-585)", async () => {
  const client = sessionClient();
  const { orgId } = await register(client);
  const first = await client.request("POST", base(orgId), { mode: "sample", branchId: "default" });
  const again = await client.request("POST", base(orgId), { mode: "sample", branchId: "default" });
  assert.equal(again.account.id, first.account.id, "a second click never makes a second sample account (its leads would import twice)");
  assert.equal((await client.request("GET", base(orgId))).accounts.length, 1);
  await client.request("POST", `${base(orgId)}/${first.account.id}/poll`, {});

  const read = await client.request("POST", `/v1/publication/organizations/${encodeURIComponent(orgId)}/data/read`, { provider: "lead-import", export: "sources", target: { scope: "organization", organizationId: orgId } });
  assert.equal(read.status, "ready", JSON.stringify(read));
  const sources = read.value.sources as any[];
  assert.deepEqual(sources.slice(0, 2).map((source) => source.id), ["google_lsa", "email_inbox"], "tiles follow the library order");
  const lsa = sources.find((source) => source.id === "google_lsa");
  assert.equal(lsa.status, "connected");
  assert.equal(lsa.items.length, 1);
  assert.equal(lsa.items[0].sample, true);
  assert.match(lsa.items[0].detail, /3 leads/);
  const webhook = sources.find((source) => source.id === "webhook");
  assert.equal(webhook.setup, "connection");
  assert.deepEqual(webhook.requires.map((requirement: any) => requirement.key), ["platform.connections"]);
  assert.equal(webhook.status, webhook.ready ? "available" : "off");
  assert.ok(!JSON.stringify(read.value).includes("token"), "no credentials in the export");
});

test("lead connections are claimed by the source whose words they carry, else by the generic one for their protocol", async () => {
  const { claimConnection, leadSourceCatalog } = await import("../leads/sources.js");
  const catalog = leadSourceCatalog();
  assert.equal(claimConnection(catalog, { name: "Angi leads", provider: "", protocol: "webhook" })?.id, "angi");
  assert.equal(claimConnection(catalog, { name: "Leads", provider: "HomeAdvisor", protocol: "api" })?.id, "angi");
  assert.equal(claimConnection(catalog, { name: "Our CRM", provider: "", protocol: "webhook" })?.id, "webhook");
  assert.equal(claimConnection(catalog, { name: "Our CRM", provider: "", protocol: "api" })?.id, "api");
});
