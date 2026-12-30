import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { closePlatformFixtureStores, nextTestPhone } from "./helpers/platform-fixture.js";

// Requests to FirstMate (docs/architecture/product-requests.md): anyone signed in sends one as themselves through the
// published action, an organization never sees another's, and only platform administrators or a staff key read them all.
let app: any = null, root = "";
type Caller = { cookie: string; csrf: string; orgId: string; email: string };
const ORIGIN = "https://app.example.test";

async function caller(label: string, staff?: Record<string, unknown>): Promise<Caller> {
  const suffix = Math.random().toString(36).slice(2, 10), email = `${label}-${suffix}@example.test`, orgId = `org_${label}_${suffix}`;
  const register = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { phone: nextTestPhone(), email, password: "correct horse battery staple", name: label, company: `${label} Co`, organization_id: orgId } });
  assert.equal(register.statusCode, 201, register.body);
  const cookie = String(register.headers["set-cookie"]).match(/fm_platform_session=[^;,]+/)?.[0] || "";
  const session = await app.inject({ method: "GET", url: "/v1/platform/auth/session", headers: { cookie } });
  if (staff) {
    await (await import("../internal/storage.js")).saveInternalUser({ email, name: label, status: "active", ...staff });
    const storage = await import("../platform/storage.js");
    const identity = await storage.findIdentityByEmail(email);
    await storage.readOrganization("legacy_internal").catch(() => storage.createOrganization({ id: "legacy_internal", name: "Internal staff" }));
    const user = await storage.upsertDocument("legacy_internal", "users", { id: `staff_${suffix}`, data: { email, name: label }, email, name: label, role: "owner", status: "active" });
    await storage.addIdentityMembership(String(identity!.id), "legacy_internal", String(user.id), "owner");
  }
  return { email, cookie, csrf: String(session.json().csrf_token || ""), orgId };
}
const as = (who: Caller, method: string, url: string, payload?: unknown) => app.inject({ method, url, payload, headers: { cookie: who.cookie, origin: ORIGIN, ...(method === "GET" ? {} : { "x-platform-csrf": who.csrf }) } });
const staffUrl = "/v1/internal/product-requests";
const ok = (response: any) => { assert.equal(response.statusCode, 200, response.body); return response.json(); };
let n = 0;
const submit = (who: Caller, input: unknown, orgId = who.orgId, key = `key-${++n}`) => as(who, "POST", `/v1/product-requests/organizations/${orgId}/requests`, { input, idempotencyKey: key });
async function upload(who: Caller, contentType: string, body: string) {
  const boundary = "x771";
  return await app.inject({ method: "POST", url: `/v1/product-requests/organizations/${who.orgId}/attachments`, headers: { cookie: who.cookie, origin: ORIGIN, "x-platform-csrf": who.csrf, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: ${contentType}\r\n\r\n${body}\r\n--${boundary}--\r\n` });
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "product-requests-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PUBLIC_BASE_URL: ORIGIN, CORS_ALLOWED_ORIGINS: ORIGIN, EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

test("staff read, count, merge and undo", async () => { await (await import("./helpers/product-request-triage.js")).checkTriage(); });

test("a person sends a request once, as themselves, and their company sees only its own", async () => {
  const ann = await caller("ann"), bob = await caller("bob");
  const file = ok(await upload(ann, "text/plain", "what I saw")).attachment;
  assert.equal((await upload(ann, "text/html", "<script>")).statusCode, 400);
  const input = { type: "problem", text: "The calendar shows the wrong day.", media_ids: [file.media_id], context: { place: "help", app: "Scheduling" } };
  const sent = ok(await submit(ann, input, ann.orgId, "same")).value;
  assert.deepEqual([sent.type, sent.source, sent.attachments], ["problem", "help", 1]);
  assert.equal(ok(await submit(ann, input, ann.orgId, "same")).value.id, sent.id, "a retried send is the same request");
  const readSent = (who: Caller) => as(who, "POST", `/v1/publication/organizations/${who.orgId}/data/read`, { provider: "product-requests", export: "sent", target: { scope: "organization", organizationId: who.orgId } });
  const read = async (who: Caller) => ok(await readSent(who));
  // A company that only orders reports has no publication API and still sends; the rest is the same published contract.
  assert.equal((await readSent(ann)).statusCode, 403);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  for (const who of [ann, bob]) await saveCapabilityValues(who.orgId, { "platform.expanded_access": true });
  assert.equal(JSON.stringify(await read(ann)).split(sent.id).length, 2, "listed once");
  assert.equal(JSON.stringify(await read(ann)).includes("status\":\"new"), false, "never where it stands with FirstMate");
  assert.equal(JSON.stringify(await read(bob)).includes(sent.id), false);
  assert.ok((await submit(bob, { type: "idea", text: "x" }, ann.orgId)).statusCode >= 400, "nobody sends as another organization");
  assert.equal((await submit(bob, { type: "problem", text: "x", media_ids: [file.media_id] })).statusCode, 403, "nor with someone else's file");
  assert.equal((await submit(bob, { type: "praise", text: "x" })).statusCode, 400);
  const blank = await submit(bob, { type: "idea", text: "   " });
  assert.deepEqual([blank.statusCode, blank.json().message], [400, "Say what the request is."]);
  // The source comes from who is calling: a form cannot claim to be the API.
  assert.equal((await submit(bob, { type: "idea", text: "x", context: { place: "api" } })).statusCode, 400);
});

test("Try again finishes a send that failed on the server, and never sends it twice", async () => {
  const eve = await caller("eve"), admin = await caller("boss", { role: "admin" });
  const { productRequestStore } = await import("../product-requests/storage.js");
  const db = productRequestStore(), input = { type: "idea", text: "Retry me please.", context: { place: "settings" } };
  const count = async () => ok(await as(admin, "GET", `${staffUrl}/requests?q=Retry%20me`)).requests.length;
  // The database refuses the write once, after the action's receipt was taken.
  const real = db.transaction;
  db.transaction = (async () => { throw new Error("database went away"); }) as typeof real;
  try { assert.equal((await submit(eve, input, eve.orgId, "retry")).statusCode, 500); } finally { db.transaction = real; }
  assert.equal(await count(), 0);
  const [one, two] = await Promise.all([submit(eve, input, eve.orgId, "retry"), submit(eve, input, eve.orgId, "retry")]);
  assert.equal(ok(one).value.id, ok(two).value.id);
  assert.equal(await count(), 1, "sent once");
  assert.equal((await submit(eve, { ...input, text: "Something else." }, eve.orgId, "retry")).statusCode, 409, "a key belongs to one request");
});

test("only platform administrators and staff keys read every organization's requests", async () => {
  const customer = await caller("customer"), tech = await caller("tech", { role: "technician" }), admin = await caller("admin", { role: "admin" });
  const file = ok(await upload(customer, "text/plain", "private words")).attachment;
  assert.equal((await submit(customer, { type: "question", text: "How do I change my logo?", media_ids: [file.media_id] })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: `${staffUrl}/topics` })).statusCode, 401);
  for (const who of [customer, tech]) for (const url of ["/topics", "/requests", "/options", "/keys"]) assert.equal((await as(who, "GET", staffUrl + url)).statusCode, 403, `${who.email} ${url}`);
  const found = ok(await as(admin, "GET", `${staffUrl}/topics?q=logo&type=question&days=1`));
  assert.deepEqual([found.totals.topics, found.topics[0].title], [1, "How do I change my logo?"]);
  const topic = ok(await as(admin, "GET", `${staffUrl}/topics/${found.topics[0].id}`));
  const request = topic.requests[0];
  assert.deepEqual([request.organization.name, request.person.email, request.email_state], ["customer Co", customer.email, "no_reply_address"]);
  const attachment = await as(admin, "GET", `${staffUrl}/requests/${request.id}/attachments/${file.media_id}`);
  assert.deepEqual([attachment.body, attachment.headers["x-content-type-options"]], ["private words", "nosniff"]);
  assert.match(String(attachment.headers["content-disposition"]), /^attachment/);
  assert.equal((await as(admin, "GET", `${staffUrl}/requests/${request.id}/attachments/other`)).statusCode, 404);
  assert.equal(ok(await as(admin, "PATCH", `${staffUrl}/topics/${topic.topic.id}`, { status: "done" })).topic.status, "done");

  for (const bad of ["from=yesterday", "limit=0", "unknown=1"]) assert.equal((await as(admin, "GET", `${staffUrl}/topics?${bad}`)).statusCode, 400, bad);

  // Keys: made by an administrator, read or write, and good for nothing but this API.
  const readKey = ok(await as(admin, "POST", `${staffUrl}/keys`, { name: "indexer" }));
  const withKey = (key: string, method: string, url: string, payload?: unknown) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${key}` } });
  assert.equal(ok(await withKey(readKey.key, "GET", `${staffUrl}/requests?q=logo`)).requests[0].id, request.id);
  assert.equal((await withKey(readKey.key, "PATCH", `${staffUrl}/topics/${topic.topic.id}`, { status: "new" })).statusCode, 403);
  assert.ok((await withKey(readKey.key, "GET", `${staffUrl}/keys`)).statusCode >= 401);
  assert.ok((await withKey(readKey.key, "GET", "/v1/internal/flags/catalog")).statusCode >= 401);
  assert.equal(JSON.stringify(ok(await as(admin, "GET", `${staffUrl}/keys`))).includes(readKey.key), false);
  ok(await as(admin, "DELETE", `${staffUrl}/keys/${readKey.id}`));
  assert.equal((await withKey(readKey.key, "GET", `${staffUrl}/requests`)).statusCode, 401);
});
