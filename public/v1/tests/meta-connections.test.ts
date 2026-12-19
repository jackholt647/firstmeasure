// Meta connections (integrations/meta/, docs/architecture/meta-connections.md): signing in to Facebook and Threads
// through the platform's provider apps, posting through the social publishers, lead ads through the app-wide
// webhook, and Meta's deauthorize and data-deletion callbacks. Meta is a fixture server that answers like the
// Graph and Threads APIs.
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";
let graphOrigin = "";
let server: any = null;
const calls: { method: string; path: string; params: Record<string, string> }[] = [];
const fail: Record<string, { status: number; body: unknown }> = {};

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function sessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const response = await (app.inject as any)({ method, url, payload, headers: { ...headers, ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method) ? { "x-platform-csrf": csrf } : {}) } });
    const session = readCookie(response.headers["set-cookie"], "fm_platform_session"), token = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (session || token) {
      cookie = [session || cookie.split("; ").find((p) => p.startsWith("fm_platform_session=")) || "", token || cookie.split("; ").find((p) => p.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((token || "").split("=")[1] || csrf);
    }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown): Promise<any> => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

/** The Graph API, Graph video API and Threads API on one fixture origin. */
function graphAnswer(method: string, p: string, params: Record<string, string>): unknown {
  if (p === "/v23.0/oauth/access_token") {
    if (params.grant_type === "fb_exchange_token") return { access_token: "fb-long", token_type: "bearer", expires_in: 5_184_000 };
    return { access_token: "fb-short", token_type: "bearer", expires_in: 3600 };
  }
  if (p === "/v23.0/me/accounts") return { data: [
    { id: "1001", name: "Holt Roofing", access_token: "page-1001", instagram_business_account: { id: "17841400000000001", username: "holtroofing" } },
    { id: "1002", name: "Holt Gutters", access_token: "page-1002" },
  ] };
  if (p === "/v23.0/me") return { id: "5550001", name: "Pat Holt" };
  if (/^\/v23\.0\/\d+\/subscribed_apps$/.test(p)) return { success: true };
  if (/^\/v23\.0\/\d+\/photos$/.test(p)) return { id: `photo-${calls.length}` };
  if (/^\/v23\.0\/\d+\/feed$/.test(p)) return { id: "1001_9001" };
  if (/^\/v23\.0\/\d+\/videos$/.test(p)) return { id: "9002" };
  if (/^\/v23\.0\/\d+\/media$/.test(p)) return { id: `container-${calls.length}` };
  if (/^\/v23\.0\/container-\d+$/.test(p)) return { status_code: "FINISHED" };
  if (/^\/v23\.0\/\d+\/media_publish$/.test(p)) return { id: "ig-9003" };
  if (/^\/v23\.0\/\d+\/?$/.test(p) && method === "GET") return {
    id: p.split("/")[2], created_time: "2026-12-18T10:00:00+0000", form_id: "77", ad_id: "88", campaign_name: "Winter roofs", platform: "fb", is_organic: false,
    field_data: [{ name: "full_name", values: ["Dana Reyes"] }, { name: "phone_number", values: ["+15135550123"] }, { name: "email", values: ["dana@example.test"] }, { name: "roof_age", values: ["20 years"] }],
  };
  if (p === "/oauth/access_token") return { access_token: "th-short", user_id: 7770001 };
  if (p === "/access_token") return { access_token: "th-long", token_type: "bearer", expires_in: 5_184_000 };
  if (p === "/refresh_access_token") return { access_token: "th-renewed", token_type: "bearer", expires_in: 5_184_000 };
  if (p === "/v1.0/me") return { id: "7770001", username: "holtroofing" };
  if (/^\/v1\.0\/\d+\/threads$/.test(p)) return { id: `th-container-${calls.length}` };
  if (/^\/v1\.0\/th-container-\d+$/.test(p)) return { status: "FINISHED" };
  if (/^\/v1\.0\/\d+\/threads_publish$/.test(p)) return { id: "th-9004" };
  if (/^\/v1\.0\/th-9004$/.test(p)) return { permalink: "https://www.threads.net/@holtroofing/post/abc" };
  return null;
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-meta-test-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_LEAD_AI_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
    CONNECTIONS_PUBLIC_ORIGIN: "https://portal.example.test",
    META_APP_ID: "meta-app-1", META_APP_SECRET: "meta-secret-1", META_LOGIN_CONFIG_ID: "config-1", META_WEBHOOK_VERIFY_TOKEN: "verify-token-1",
    THREADS_APP_ID: "threads-app-1", THREADS_APP_SECRET: "threads-secret-1" });
  const http = await import("node:http");
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const url = new URL(req.url!, "http://fixture");
      const params = { ...Object.fromEntries(url.searchParams), ...Object.fromEntries(new URLSearchParams(body)) };
      calls.push({ method: req.method!, path: url.pathname, params });
      res.setHeader("content-type", "application/json");
      const failure = fail[url.pathname];
      if (failure) { res.statusCode = failure.status; return res.end(JSON.stringify(failure.body)); }
      const answer = graphAnswer(req.method!, url.pathname, params);
      if (answer === null) { res.statusCode = 404; return res.end(JSON.stringify({ error: { message: "unknown", code: 803 } })); }
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  graphOrigin = `http://127.0.0.1:${server.address().port}`;
  const { allowFixtureOrigin } = await import("../integrations/transport.js");
  allowFixtureOrigin(graphOrigin);
  const { META_GRAPH } = await import("../integrations/meta/apps.js");
  Object.assign(META_GRAPH, { facebook: graphOrigin, video: graphOrigin, threads: graphOrigin });
  const { META_WAIT } = await import("../integrations/meta/publishers.js");
  Object.assign(META_WAIT, { attempts: 3, intervalMs: 1 });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await closePlatformFixtureStores();
  const { closeWorkforceDatabase } = await import("../workforce/storage.js");
  await closeWorkforceDatabase().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function register(client: ReturnType<typeof sessionClient>, flags: Record<string, boolean> = { "platform.connections": true, "crm.views": true }) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User",
    company: "Meta Test Org", organization_id: `org_meta_${suffix}` });
  const orgId = String(data.organization.id);
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true } } } }, { replace: false });
  await enableExpandedPlatformFixture(orgId, flags);
  return { orgId, userId: String(data.user?.id || data.organization_user?.id || "") };
}
const base = (orgId: string) => `/v1/integrations/organizations/${encodeURIComponent(orgId)}/meta`;
const signed = (payload: unknown, secret: string) => {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `signed_request=${createHmac("sha256", secret).update(encoded).digest("base64url")}.${encoded}`;
};

async function connectFacebook(owner: ReturnType<typeof sessionClient>, orgId: string) {
  const started = await owner.request("POST", base(orgId), {});
  assert.equal(started.account.status, "authorizing");
  const url = new URL(started.authorizeUrl);
  assert.equal(url.pathname, "/v23.0/dialog/oauth");
  assert.equal(url.searchParams.get("client_id"), "meta-app-1");
  assert.equal(url.searchParams.get("config_id"), "config-1", "Facebook Login for Business takes its configuration");
  assert.equal(url.searchParams.get("redirect_uri"), "https://portal.example.test/v1/integrations/apps/meta/oauth/callback");
  const done = await owner.raw("GET", `/v1/integrations/apps/meta/oauth/callback?state=${url.searchParams.get("state")}&code=fb-code`);
  assert.doesNotMatch(done.body, /was not connected/, done.body);
  return started.account.id as string;
}

test("Meta routes refuse anonymous callers, other organizations and organizations without the CRM", async () => {
  const owner = sessionClient(), other = sessionClient(), anonymous = sessionClient(), off = sessionClient();
  const { orgId } = await register(owner);
  await register(other);
  const { orgId: offOrg } = await register(off, { "platform.connections": true, "crm.views": false });
  const routes = [["GET", base(orgId)], ["POST", base(orgId)], ["PATCH", base(orgId)], ["DELETE", base(orgId)], ["POST", `${base(orgId)}/authorize`], ["POST", `${base(orgId)}/threads`], ["DELETE", `${base(orgId)}/threads`]] as const;
  for (const [method, url] of routes) {
    const body = method === "GET" || method === "DELETE" ? undefined : {};
    assert.equal((await anonymous.raw(method, url, body)).statusCode, 401, `${method} ${url} anonymous`);
    assert.equal((await other.raw(method, url, body)).statusCode, 403, `${method} ${url} other organization`);
  }
  assert.equal((await off.raw("GET", base(offOrg))).statusCode, 403, "CRM off");
  const state = await owner.request("GET", base(orgId));
  assert.deepEqual(state.configured, { meta: true, threads: true });
  assert.equal(state.account, null);
});

test("signing in to Facebook keeps a long-lived token, the Page tokens and the chosen Page; posting goes to that Page", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  calls.length = 0;
  const key = await connectFacebook(owner, orgId);
  assert.ok(calls.some((c) => c.path === "/v23.0/oauth/access_token" && c.params.grant_type === "fb_exchange_token" && c.params.fb_exchange_token === "fb-short"), "the short token is swapped for a long one");
  assert.ok(calls.some((c) => c.path === "/v23.0/me/accounts" && c.params.access_token === "fb-long"));
  // Two Pages: the person chooses.
  let state = await owner.request("GET", base(orgId));
  assert.equal(state.account.status, "choose_page");
  assert.deepEqual(state.account.pages.map((p: any) => p.id), ["1001", "1002"]);
  assert.doesNotMatch(JSON.stringify(state), /page-100[12]|fb-long/, "no token leaves the server");
  const stale = await owner.raw("PATCH", base(orgId), { pageId: "1001", expectedRevision: state.account.revision - 1 });
  assert.equal(stale.statusCode, 409);
  assert.equal((await owner.raw("PATCH", base(orgId), { pageId: "999" })).statusCode, 409, "only a Page the person allowed");
  state = (await owner.request("PATCH", base(orgId), { pageId: "1001", expectedRevision: state.account.revision })).account;
  assert.equal(state.status, "connected");
  assert.equal(state.pageName, "Holt Roofing");
  assert.equal(state.instagramUsername, "holtroofing");
  const pa = await import("../integrations/provider-apps.js");
  assert.deepEqual(await pa.connectionContext(orgId, "meta", key), { metaUserId: "5550001", pageId: "1001", instagramId: "17841400000000001" });

  // Inspect says Facebook posts through the connection, as the Page; sharing posts it and leaves the rest by hand.
  const { inspectPost, sharePost } = await import("../social/posts.js");
  const ctx = { orgId, userId, permissions: { manage_projects: true } } as any;
  const link = (report: any, channel: string) => report.connections.find((c: any) => c.channel === channel);
  const report = await inspectPost(ctx, { text: "New roof on Elm St.", channels: ["facebook", "x"] });
  assert.deepEqual(link(report, "facebook"), { channel: "facebook", connected: true, account: "Holt Roofing", reconnect: false });
  assert.deepEqual(link(report, "instagram"), { channel: "instagram", connected: true, account: "@holtroofing", reconnect: false });
  calls.length = 0;
  const first = await sharePost(ctx, { text: "New roof on Elm St.", channels: ["facebook", "x"] });
  assert.deepEqual(first.outcomes, [
    { channel: "facebook", delivery: "published", externalId: "1001_9001", url: "https://www.facebook.com/1001_9001" },
    { channel: "x", delivery: "manual" },
  ]);
  const feed = calls.find((c) => c.path === "/v23.0/1001/feed")!;
  assert.equal(feed.params.message, "New roof on Elm St.");
  assert.equal(feed.params.access_token, "page-1001", "posted with the Page's token, not the person's");

  // Photos go up unpublished and are attached to one post; Instagram waits for its container.
  const { publishFacebook, publishInstagram } = await import("../integrations/meta/publishers.js");
  calls.length = 0;
  const photo = { id: "media_1", type: "image/jpeg" as const, name: "roof.jpg" };
  await publishFacebook(ctx, { title: "", text: "Before and after", media_ids: ["media_1"], channels: ["facebook"] } as any, [photo]);
  const upload = calls.find((c) => c.path === "/v23.0/1001/photos")!;
  assert.equal(upload.params.published, "false");
  assert.match(String(upload.params.url), /^https:\/\/portal\.example\.test\/v1\/integrations\/social-media\/[^/]+\/media_1\?exp=\d+&sig=/);
  assert.match(String(calls.find((c) => c.path === "/v23.0/1001/feed")!.params["attached_media[0]"]), /media_fbid/);
  calls.length = 0;
  const ig = await publishInstagram(ctx, { title: "", text: "Fresh shingles", media_ids: ["media_1"], channels: ["instagram"] } as any, [photo]);
  assert.equal(ig.externalId, "ig-9003");
  assert.equal(calls.find((c) => c.path === "/v23.0/17841400000000001/media")!.params.caption, "Fresh shingles");
  assert.ok(calls.some((c) => c.path === "/v23.0/17841400000000001/media_publish"));

  // A token Meta no longer accepts marks the connection for Reconnect.
  fail["/v23.0/1001/feed"] = { status: 400, body: { error: { message: "Session expired", code: 190 } } };
  const broken = await sharePost(ctx, { text: "Another one", channels: ["facebook"] });
  assert.equal(broken.outcomes[0]!.delivery, "failed");
  assert.match(String((broken.outcomes[0] as any).error), /Reconnect/);
  delete fail["/v23.0/1001/feed"];
  assert.equal((await owner.request("GET", base(orgId))).account.status, "reconnect");
  assert.deepEqual(link(await inspectPost(ctx, { text: "x", channels: ["facebook"] }), "facebook"), { channel: "facebook", connected: false, account: "", reconnect: true }, "a connection to reconnect posts by hand");
});

test("lead ads: the Page subscribes, a signed webhook imports the lead once, and an unsigned one is refused", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  await connectFacebook(owner, orgId);
  let state = (await owner.request("GET", base(orgId))).account;
  state = (await owner.request("PATCH", base(orgId), { pageId: "1002", expectedRevision: state.revision })).account;
  // Leads come in as the person who turns them on, who must be able to import leads.
  const refused = await owner.raw("PATCH", base(orgId), { leads: true });
  assert.equal(refused.statusCode, 403, refused.body);
  await enableExpandedPlatformFixture(orgId, { "platform.connections": true, "crm.views": true, "platform.lead_import": true });
  calls.length = 0;
  state = (await owner.request("PATCH", base(orgId), { leads: true })).account;
  assert.equal(state.leads, true);
  const subscribe = calls.find((c) => c.path === "/v23.0/1002/subscribed_apps")!;
  assert.equal(subscribe.method, "POST");
  assert.equal(subscribe.params.subscribed_fields, "leadgen");

  // Meta checks the webhook URL with the verify token.
  const check = await owner.raw("GET", "/v1/integrations/apps/meta/webhook?hub.mode=subscribe&hub.verify_token=verify-token-1&hub.challenge=12345");
  assert.equal(check.statusCode, 200);
  assert.equal(check.body, "12345");
  assert.equal((await owner.raw("GET", "/v1/integrations/apps/meta/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1")).statusCode, 403);

  const delivery = JSON.stringify({ object: "page", entry: [{ id: "1002", time: 1, changes: [{ field: "leadgen", value: { leadgen_id: "4440001", page_id: "1002", form_id: "77", created_time: 1 } }] }] });
  const sign = (raw: string) => `sha256=${createHmac("sha256", "meta-secret-1").update(raw).digest("hex")}`;
  assert.equal((await owner.raw("POST", "/v1/integrations/apps/meta/webhook", delivery, { "content-type": "application/json", "x-hub-signature-256": "sha256=" + "0".repeat(64) })).statusCode, 403);
  calls.length = 0;
  const received = await owner.raw("POST", "/v1/integrations/apps/meta/webhook", delivery, { "content-type": "application/json", "x-hub-signature-256": sign(delivery) });
  assert.equal(received.statusCode, 200, received.body);
  assert.equal(JSON.parse(received.body).delivered, 1);
  const read = calls.find((c) => c.path === "/v23.0/4440001")!;
  assert.equal(read.params.access_token, "page-1002", "the lead is read with the Page's token");
  const { leadDeliveryRecord } = await import("../leads/intake.js");
  assert.equal((await leadDeliveryRecord(orgId, `meta-leads:${state.id}`, "4440001"))?.state, "imported");
  calls.length = 0;
  await owner.raw("POST", "/v1/integrations/apps/meta/webhook", delivery, { "content-type": "application/json", "x-hub-signature-256": sign(delivery) });
  assert.equal(calls.filter((c) => c.path === "/v23.0/4440001").length, 0, "an imported lead is not read again");
  // A delivery about a Page no organization chose reaches nothing.
  const otherPage = delivery.replace(/1002/g, "1003");
  assert.equal(JSON.parse((await owner.raw("POST", "/v1/integrations/apps/meta/webhook", otherPage, { "content-type": "application/json", "x-hub-signature-256": sign(otherPage) })).body).delivered, 0);

  const { mapMetaLead } = await import("../integrations/meta/leads.js");
  const lead = mapMetaLead({ id: "1", field_data: [{ name: "first_name", values: ["Dana"] }, { name: "last_name", values: ["Reyes"] }, { name: "phone_number", values: ["+15135550123"] }, { name: "roof_age", values: ["20"] }], platform: "ig", is_organic: true }, { id: "meta_1", pageId: "1002" });
  assert.equal(lead.title, "Dana Reyes");
  assert.deepEqual(lead.contacts![0]!.phones, ["+15135550123"]);
  assert.match(String(lead.summary), /on Instagram\. roof age: 20/);
  assert.equal((lead.lead_source as any).channel, "organic");

  // Turning leads off unsubscribes the Page.
  calls.length = 0;
  await owner.request("PATCH", base(orgId), { leads: false });
  assert.equal(calls.find((c) => c.path === "/v23.0/1002/subscribed_apps")!.method, "DELETE");
});

test("Threads: its own sign-in keeps the profile, renews the token ahead of expiry and posts", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const started = await owner.request("POST", `${base(orgId)}/threads`, {});
  const url = new URL(started.authorizeUrl);
  assert.equal(url.origin + url.pathname, "https://threads.net/oauth/authorize");
  assert.equal(url.searchParams.get("client_id"), "threads-app-1");
  assert.equal(url.searchParams.get("scope"), "threads_basic,threads_content_publish");
  calls.length = 0;
  const done = await owner.raw("GET", `/v1/integrations/apps/threads/oauth/callback?state=${url.searchParams.get("state")}&code=th-code`);
  assert.doesNotMatch(done.body, /was not connected/, done.body);
  assert.ok(calls.some((c) => c.path === "/access_token" && c.params.grant_type === "th_exchange_token" && c.params.access_token === "th-short"));
  const pa = await import("../integrations/provider-apps.js");
  const { THREADS_APP } = await import("../integrations/meta/apps.js");
  const state = await owner.request("GET", base(orgId));
  assert.equal(state.threads.status, "connected");
  assert.equal(state.threads.username, "holtroofing");
  const key = state.threads.id;
  assert.deepEqual(await pa.connectionContext(orgId, "threads", key), { threadsUserId: "7770001" });

  // Within a week of expiry the token is renewed before it is used.
  const { storeCredentials, secrets } = await import("../integrations/credentials.js");
  const vault = pa.appVault(THREADS_APP);
  await storeCredentials(orgId, key, vault, { ...(await secrets(orgId, key, vault)), expiresAt: Date.now() + 2 * 86400_000 });
  assert.equal(await pa.appAccessToken(orgId, "threads", key), "th-renewed");

  const { sharePost } = await import("../social/posts.js");
  const ctx = { orgId, userId, permissions: { manage_projects: true } } as any;
  calls.length = 0;
  const out = await sharePost(ctx, { text: "Storm season tips", channels: ["threads"] });
  assert.equal((out.outcomes[0] as any).externalId, "th-9004");
  const create = calls.find((c) => c.path === "/v1.0/7770001/threads")!;
  assert.equal(create.params.media_type, "TEXT");
  assert.equal(create.params.text, "Storm season tips");
});

test("Meta's deauthorize and data-deletion callbacks forget that person's connections, and only when signed", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  const key = await connectFacebook(owner, orgId);
  let state = (await owner.request("GET", base(orgId))).account;
  await owner.request("PATCH", base(orgId), { pageId: "1001", expectedRevision: state.revision });
  const { read } = await import("../integrations/storage.js");
  assert.ok(await read("__system__", "provider-app-account", "meta:user:5550001"));

  const forged = signed({ algorithm: "HMAC-SHA256", user_id: "5550001" }, "not-the-secret");
  assert.equal((await owner.raw("POST", "/v1/integrations/apps/meta/deauthorize", forged, { "content-type": "application/x-www-form-urlencoded" })).statusCode, 403);
  assert.equal((await owner.request("GET", base(orgId))).account.status, "connected");

  // Someone else removing the app changes nothing here.
  const stranger = signed({ algorithm: "HMAC-SHA256", user_id: "5559999" }, "meta-secret-1");
  assert.equal((await owner.raw("POST", "/v1/integrations/apps/meta/deauthorize", stranger, { "content-type": "application/x-www-form-urlencoded" })).statusCode, 200);
  assert.equal((await owner.request("GET", base(orgId))).account.status, "connected");

  const deletion = await owner.raw("POST", "/v1/integrations/apps/meta/data-deletion", signed({ algorithm: "HMAC-SHA256", user_id: "5550001", issued_at: 1 }, "meta-secret-1"), { "content-type": "application/x-www-form-urlencoded" });
  assert.equal(deletion.statusCode, 200, deletion.body);
  const answer = JSON.parse(deletion.body);
  assert.match(answer.confirmation_code, /^[0-9a-f]{24}$/);
  assert.equal(answer.url, `https://portal.example.test/v1/integrations/apps/meta/data-deletion/${answer.confirmation_code}`);
  state = (await owner.request("GET", base(orgId))).account;
  assert.equal(state, null, "the connection is disconnected");
  const pa = await import("../integrations/provider-apps.js");
  assert.equal(await pa.connectionContext(orgId, "meta", key), null);
  await assert.rejects(pa.appSecrets(orgId, "meta", key).then((s) => { if (!s || !Object.keys(s).length) throw new Error("gone"); }));
  assert.equal(await read("__system__", "provider-app-account", "meta:1001"), null);
  assert.equal(await read("__system__", "provider-app-account", "meta:user:5550001"), null);
  const page = await owner.raw("GET", `/v1/integrations/apps/meta/data-deletion/${answer.confirmation_code}`);
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /deleted/);
  assert.equal((await owner.raw("GET", "/v1/integrations/apps/meta/data-deletion/000000000000000000000000")).statusCode, 404);
});
