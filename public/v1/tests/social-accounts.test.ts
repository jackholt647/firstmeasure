// Social accounts (integrations/social/, docs/architecture/social-posts.md "Connected networks"): LinkedIn, X and
// TikTok signed in through FirstMate's provider apps and posting through social/publishers.ts. No network is called:
// every request goes to `useSocialHttpForTests`, which answers as the network would and records what was sent.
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
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method) ? { "x-platform-csrf": csrf } : {}) } });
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

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-social-test-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_LEAD_AI_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
    CONNECTIONS_PUBLIC_ORIGIN: "https://dev.example.test",
    LINKEDIN_CLIENT_ID: "li-client", LINKEDIN_CLIENT_SECRET: "li-secret", X_CLIENT_ID: "x-client", X_CLIENT_SECRET: "x-secret",
    TIKTOK_CLIENT_KEY: "tt-key", TIKTOK_CLIENT_SECRET: "tt-secret" });
  delete process.env.TIKTOK_DIRECT_POST_AUDITED;
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  (await import("../integrations/social/accounts.js")).useSocialHttpForTests(null);
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkforceDatabase } = await import("../workforce/storage.js");
  await closeWorkforceDatabase().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function register(client: ReturnType<typeof sessionClient>, flags: Record<string, boolean> = { "platform.connections": true }) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User",
    company: "Social Test Org", organization_id: `org_soc_${suffix}` });
  const orgId = String(data.organization.id);
  await enableExpandedPlatformFixture(orgId, flags);
  return { orgId, userId: String(data.user?.id || data.organization_user?.id || "") };
}
const base = (orgId: string, channel: string) => `/v1/integrations/organizations/${encodeURIComponent(orgId)}/social/${channel}`;

type Sent = { method: string; url: string; headers: Record<string, string>; body: string | Buffer | undefined };
/** Answers each request with the first route whose pattern matches; records everything sent. */
async function fakeNetwork(routes: [RegExp, (sent: Sent) => { status?: number; body?: unknown; headers?: Record<string, string> }][]) {
  const sent: Sent[] = [];
  (await import("../integrations/social/accounts.js")).useSocialHttpForTests(async (url, options) => {
    const request = { method: options.method || "GET", url, headers: options.headers || {}, body: options.body };
    sent.push(request);
    const route = routes.find(([pattern]) => pattern.test(`${request.method} ${url}`));
    if (!route) return { status: 404, headers: {}, body: JSON.stringify({ message: `unexpected ${request.method} ${url}` }) };
    const answer = route[1](request);
    return { status: answer.status ?? 200, headers: answer.headers || {}, body: answer.body === undefined ? "" : JSON.stringify(answer.body) };
  });
  return sent;
}

/** As if sign-in had finished: the connection record exists and the vault holds a current token. */
async function signedIn(orgId: string, userId: string, channel: string) {
  const owner = sessionClient();
  void owner;
  const { save, id } = await import("../integrations/storage.js");
  const { storeCredentials } = await import("../integrations/credentials.js");
  const { appVault, providerApp } = await import("../integrations/provider-apps.js");
  const key = id(`soc_${channel}`);
  await save(orgId, "social-account", key, { channel, status: "authorizing", connectedBy: userId, connectedAt: new Date().toISOString() }, 0);
  await storeCredentials(orgId, key, appVault(providerApp(channel)), { accessToken: `${channel}-token`, refreshToken: `${channel}-refresh`, expiresAt: Date.now() + 3_600_000 });
  return key;
}
const ctxOf = (orgId: string, userId: string) => ({ orgId, userId, role: "owner", permissions: {} }) as any;
// Uploads by id: the bytes publishers read through `readFile` (the media store in the app).
const files = new Map<string, { bytes: Buffer; contentType: string; fileName: string }>();
const asset = (type: "image/jpeg" | "image/png" | "video/mp4", size = 10) => {
  const id = `m_${Math.random().toString(36).slice(2)}`;
  files.set(id, { bytes: Buffer.alloc(size, 7), contentType: type, fileName: "file" });
  return { id, type, name: "file" };
};
const readFile = async (_org: string, id: string) => files.get(id)! as any;
const post = (channels: string[], extra: Record<string, unknown> = {}) => ({ text: "New roof on Elm St (before & after) #roofing", title: "", channels, media_ids: [], ...extra }) as any;

test("each network's sign-in goes to its provider with the right client, scopes and callback", async () => {
  const owner = sessionClient(), { orgId } = await register(owner);
  const li = new URL((await owner.request("POST", base(orgId, "linkedin"))).authorizeUrl);
  assert.equal(li.origin + li.pathname, "https://www.linkedin.com/oauth/v2/authorization");
  assert.equal(li.searchParams.get("client_id"), "li-client");
  assert.equal(li.searchParams.get("scope"), "w_organization_social r_organization_admin");
  assert.equal(li.searchParams.get("redirect_uri"), "https://dev.example.test/v1/integrations/apps/linkedin/oauth/callback");
  const x = new URL((await owner.request("POST", base(orgId, "x"))).authorizeUrl);
  assert.equal(x.searchParams.get("client_id"), "x-client");
  assert.equal(x.searchParams.get("code_challenge_method"), "S256");
  assert.match(x.searchParams.get("scope") || "", /tweet\.write.*media\.write.*offline\.access/);
  const tt = new URL((await owner.request("POST", base(orgId, "tiktok"))).authorizeUrl);
  assert.equal(tt.searchParams.get("client_key"), "tt-key");
  assert.equal(tt.searchParams.get("client_id"), null);
  assert.equal(tt.searchParams.get("scope"), "user.info.basic,video.publish,video.upload");
  // Starting again reuses the one connection per network.
  const again = await owner.request("POST", base(orgId, "linkedin"));
  const state = await owner.request("GET", base(orgId, "linkedin"));
  assert.equal(state.account.id, again.account.id);
  assert.equal(state.account.status, "authorizing");
  assert.equal(state.configured, true);
});

test("social routes refuse anonymous callers, other organizations, the switch off and networks not built here", async () => {
  const owner = sessionClient(), other = sessionClient(), anonymous = sessionClient(), off = sessionClient();
  const { orgId } = await register(owner);
  await register(other);
  await register(off, { "platform.connections": false });
  assert.equal((await anonymous.raw("GET", base(orgId, "linkedin"))).statusCode, 401);
  assert.equal((await other.raw("GET", base(orgId, "linkedin"))).statusCode, 403);
  assert.equal((await owner.raw("GET", base(orgId, "facebook"))).statusCode, 404);
  const offOrg = (await off.request("GET", "/v1/platform/auth/me").catch(() => null))?.organization?.id;
  if (offOrg) assert.equal((await off.raw("GET", base(offOrg, "linkedin"))).statusCode, 403);
});

test("LinkedIn lists the Pages the person administers, posts as the chosen one and uploads photos first", async () => {
  const owner = sessionClient(), { orgId, userId } = await register(owner);
  const key = await signedIn(orgId, userId, "linkedin");
  const sent = await fakeNetwork([
    [/GET https:\/\/api\.linkedin\.com\/rest\/organizationAcls/, () => ({ body: { elements: [{ organization: "urn:li:organization:11" }, { organization: "urn:li:organization:22" }] } })],
    [/GET https:\/\/api\.linkedin\.com\/rest\/organizations\/11/, () => ({ body: { localizedName: "Elm Roofing", vanityName: "elm-roofing" } })],
    [/GET https:\/\/api\.linkedin\.com\/rest\/organizations\/22/, () => ({ body: { localizedName: "Elm Gutters" } })],
    [/POST https:\/\/api\.linkedin\.com\/rest\/images\?action=initializeUpload/, () => ({ body: { value: { uploadUrl: "https://www.linkedin.com/dms-uploads/abc", image: "urn:li:image:I1" } } })],
    [/PUT https:\/\/www\.linkedin\.com\/dms-uploads\/abc/, () => ({ status: 201 })],
    [/POST https:\/\/api\.linkedin\.com\/rest\/posts/, () => ({ status: 201, headers: { "x-restli-id": "urn:li:share:99" } })],
  ]);
  const { socialConsumer } = await import("../integrations/social/accounts.js");
  const authorized = await socialConsumer("linkedin").authorized(ctxOf(orgId, userId), key, {});
  assert.equal(authorized.status, "choose");
  assert.deepEqual(authorized.choices.map((c: any) => c.name), ["Elm Roofing", "Elm Gutters"]);
  assert.equal(sent[0]!.headers["LinkedIn-Version"], "202611");
  // Not connected until a Page is chosen, and only one it offered.
  const { publisherStatuses, publishToConnected } = await import("../social/publishers.js");
  assert.equal((await publisherStatuses(ctxOf(orgId, userId), ["linkedin"]))[0]!.connected, false);
  assert.equal((await owner.raw("PATCH", base(orgId, "linkedin"), { accountId: "urn:li:organization:33" })).statusCode, 400);
  const chosen = await owner.request("PATCH", base(orgId, "linkedin"), { accountId: "urn:li:organization:11" });
  assert.equal(chosen.account.accountName, "Elm Roofing");
  assert.equal(chosen.account.accountUrl, "https://www.linkedin.com/company/elm-roofing/");
  const status = (await publisherStatuses(ctxOf(orgId, userId), ["linkedin"]))[0]!;
  assert.deepEqual([status.connected, status.account], [true, "Elm Roofing"]);
  const { connectionContext } = await import("../integrations/provider-apps.js");
  assert.equal((await connectionContext(orgId, "linkedin", key))?.accountId, "urn:li:organization:11");

  sent.length = 0;
  const outcomes = await publishToConnected(ctxOf(orgId, userId), post(["linkedin", "facebook"]), [asset("image/jpeg", 2048)] as any, readFile);
  assert.deepEqual(outcomes.map(o => [o.channel, o.delivery]), [["linkedin", "published"], ["facebook", "manual"]]);
  assert.equal((outcomes[0] as any).url, "https://www.linkedin.com/feed/update/urn:li:share:99/");
  const upload = sent.find(s => s.method === "PUT")!;
  assert.equal((upload.body as Buffer).length, 2048);
  assert.equal(upload.headers.Authorization, "Bearer linkedin-token");
  const body = JSON.parse(String(sent.find(s => /\/rest\/posts$/.test(s.url))!.body));
  assert.equal(body.author, "urn:li:organization:11");
  assert.equal(body.commentary, "New roof on Elm St \\(before & after\\) \\#roofing");
  assert.deepEqual(body.content, { media: { id: "urn:li:image:I1" } });
  assert.equal(body.visibility, "PUBLIC");
  const state = await owner.request("GET", base(orgId, "linkedin"));
  assert.equal(state.account.lastPostUrl, "https://www.linkedin.com/feed/update/urn:li:share:99/");
});

test("LinkedIn sign-in for someone who administers no Page keeps the connection waiting, with the reason", async () => {
  const owner = sessionClient(), { orgId, userId } = await register(owner);
  const key = await signedIn(orgId, userId, "linkedin");
  await fakeNetwork([[/organizationAcls/, () => ({ body: { elements: [] } })]]);
  const { socialConsumer } = await import("../integrations/social/accounts.js");
  await assert.rejects(socialConsumer("linkedin").authorized(ctxOf(orgId, userId), key, {}), /not an administrator of any company Page/);
  const state = await owner.request("GET", base(orgId, "linkedin"));
  assert.equal(state.account.status, "authorizing");
  assert.match(state.account.lastError, /company Page/);
});

test("X connects the signed-in account and posts with media uploaded in chunks", async () => {
  const owner = sessionClient(), { orgId, userId } = await register(owner);
  const key = await signedIn(orgId, userId, "x");
  let polls = 0;
  const sent = await fakeNetwork([
    [/GET https:\/\/api\.x\.com\/2\/users\/me/, () => ({ body: { data: { id: "42", username: "elmroofing", name: "Elm Roofing" } } })],
    [/POST https:\/\/api\.x\.com\/2\/media\/upload\/initialize/, () => ({ body: { data: { id: "M1" } } })],
    [/POST https:\/\/api\.x\.com\/2\/media\/upload\/M1\/append/, () => ({ status: 204 })],
    [/POST https:\/\/api\.x\.com\/2\/media\/upload\/M1\/finalize/, () => ({ body: { data: { id: "M1", processing_info: { state: "pending", check_after_secs: 1 } } } })],
    [/GET https:\/\/api\.x\.com\/2\/media\/upload\?command=STATUS/, () => ({ body: { data: { id: "M1", processing_info: { state: ++polls > 1 ? "succeeded" : "in_progress" } } } })],
    [/POST https:\/\/api\.x\.com\/2\/tweets/, () => ({ status: 201, body: { data: { id: "1800" } } })],
  ]);
  const { socialConsumer } = await import("../integrations/social/accounts.js");
  const authorized = await socialConsumer("x").authorized(ctxOf(orgId, userId), key, {});
  assert.deepEqual([authorized.status, authorized.accountName], ["connected", "@elmroofing"]);
  const { publishToConnected } = await import("../social/publishers.js");
  sent.length = 0;
  const [outcome] = await publishToConnected(ctxOf(orgId, userId), post(["x"], { text: "Storm season checklist" }), [asset("video/mp4", 5 * 1024 * 1024)] as any, readFile);
  assert.equal(outcome!.delivery, "published");
  assert.equal((outcome as any).url, "https://x.com/elmroofing/status/1800");
  const init = JSON.parse(String(sent[0]!.body));
  assert.deepEqual(init, { media_type: "video/mp4", total_bytes: 5 * 1024 * 1024, media_category: "tweet_video" });
  assert.equal(sent.filter(s => /append/.test(s.url)).length, 2, "5 MB goes in two 4 MB chunks");
  assert.equal(polls, 2);
  assert.deepEqual(JSON.parse(String(sent.at(-1)!.body)), { text: "Storm season checklist", media: { media_ids: ["M1"] } });
});

test("a scheduled run picked up again never posts a channel twice", async () => {
  const owner = sessionClient(), { orgId, userId } = await register(owner);
  const key = await signedIn(orgId, userId, "x");
  let tweets = 0;
  await fakeNetwork([[/users\/me/, () => ({ body: { data: { id: "42", username: "elmroofing" } } })], [/tweets/, () => ({ status: 201, body: { data: { id: String(1900 + ++tweets) } } })]]);
  const { socialConsumer } = await import("../integrations/social/accounts.js");
  await socialConsumer("x").authorized(ctxOf(orgId, userId), key, {});
  const { publishToConnected } = await import("../social/publishers.js");
  const first = await publishToConnected(ctxOf(orgId, userId), post(["x"]), [], readFile, "run_a");
  const again = await publishToConnected(ctxOf(orgId, userId), post(["x"]), [], readFile, "run_a");
  assert.equal(tweets, 1, "the same run posts once");
  assert.deepEqual(again, first);
  await publishToConnected(ctxOf(orgId, userId), post(["x"]), [], readFile, "run_b");
  assert.equal(tweets, 2, "another run posts again");
  // A try that stopped after claiming the channel is reported, not repeated.
  const { save } = await import("../integrations/storage.js");
  await save(orgId, "social-delivery", "run_c:x", { channel: "x", state: "posting" }, 0);
  const [stuck] = await publishToConnected(ctxOf(orgId, userId), post(["x"]), [], readFile, "run_c");
  assert.equal(stuck!.delivery, "failed");
  assert.match((stuck as any).error, /stopped part way/);
  assert.equal(tweets, 2);
});

test("a refused token marks the connection for sign-in again; the post fails for that network only", async () => {
  const owner = sessionClient(), { orgId, userId } = await register(owner);
  const key = await signedIn(orgId, userId, "x");
  await fakeNetwork([[/users\/me/, () => ({ body: { data: { id: "42", username: "elmroofing" } } })], [/tweets/, () => ({ status: 401, body: { title: "Unauthorized" } })]]);
  const { socialConsumer } = await import("../integrations/social/accounts.js");
  await socialConsumer("x").authorized(ctxOf(orgId, userId), key, {});
  const { publishToConnected, publisherStatuses } = await import("../social/publishers.js");
  const [outcome] = await publishToConnected(ctxOf(orgId, userId), post(["x"]), [], readFile);
  assert.equal(outcome!.delivery, "failed");
  assert.match((outcome as any).error, /sign in again/);
  const status = (await publisherStatuses(ctxOf(orgId, userId), ["x"]))[0]!;
  assert.deepEqual([status.connected, status.reconnect], [false, true]);
  // Signing in again clears it.
  await socialConsumer("x").authorized(ctxOf(orgId, userId), key, {});
  assert.equal((await publisherStatuses(ctxOf(orgId, userId), ["x"]))[0]!.connected, true);
});

test("TikTok posts a video privately until the app is audited, and leaves photo posts to the person", async () => {
  const owner = sessionClient(), { orgId, userId } = await register(owner);
  const key = await signedIn(orgId, userId, "tiktok");
  let fetches = 0;
  const sent = await fakeNetwork([
    [/GET https:\/\/open\.tiktokapis\.com\/v2\/user\/info/, () => ({ body: { data: { user: { open_id: "oid1", display_name: "Elm Roofing", username: "elmroofing" } }, error: { code: "ok" } } })],
    [/creator_info\/query/, () => ({ body: { data: { privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"], comment_disabled: false }, error: { code: "ok" } } })],
    [/video\/init/, () => ({ body: { data: { publish_id: "p_1", upload_url: "https://open-upload.tiktokapis.com/video/?upload_id=1" }, error: { code: "ok" } } })],
    [/PUT https:\/\/open-upload\.tiktokapis\.com/, () => ({ status: 201 })],
    [/status\/fetch/, () => ({ body: { data: ++fetches > 1 ? { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [] } : { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } } })],
  ]);
  const { socialConsumer, socialState } = await import("../integrations/social/accounts.js");
  const authorized = await socialConsumer("tiktok").authorized(ctxOf(orgId, userId), key, { openId: "oid1" });
  assert.deepEqual([authorized.status, authorized.accountName], ["connected", "Elm Roofing @elmroofing"]);
  assert.match((await socialState(ctxOf(orgId, userId), "tiktok")).limits, /visible only to the account owner/);
  const { publishToConnected } = await import("../social/publishers.js");
  const [photo] = await publishToConnected(ctxOf(orgId, userId), post(["tiktok"]), [asset("image/jpeg")] as any, readFile);
  assert.equal(photo!.delivery, "failed");
  assert.match((photo as any).error, /posts videos/);
  sent.length = 0;
  const [video] = await publishToConnected(ctxOf(orgId, userId), post(["tiktok"], { title: "Before and after" }), [asset("video/mp4", 3000)] as any, readFile);
  assert.equal(video!.delivery, "published");
  assert.match((video as any).note, /privately/);
  const init = JSON.parse(String(sent.find(s => /video\/init/.test(s.url))!.body));
  assert.equal(init.post_info.privacy_level, "SELF_ONLY");
  assert.equal(init.post_info.title, "Before and after\n\nNew roof on Elm St (before & after) #roofing");
  assert.deepEqual(init.source_info, { source: "FILE_UPLOAD", video_size: 3000, chunk_size: 3000, total_chunk_count: 1 });
  const put = sent.find(s => s.method === "PUT")!;
  assert.equal(put.headers["Content-Range"], "bytes 0-2999/3000");
  // Once audited, posts go public.
  process.env.TIKTOK_DIRECT_POST_AUDITED = "1";
  try {
    sent.length = 0; fetches = 0;
    await publishToConnected(ctxOf(orgId, userId), post(["tiktok"]), [asset("video/mp4", 3000)] as any, readFile);
    assert.equal(JSON.parse(String(sent.find(s => /video\/init/.test(s.url))!.body)).post_info.privacy_level, "PUBLIC_TO_EVERYONE");
  } finally { delete process.env.TIKTOK_DIRECT_POST_AUDITED; }
});

test("TikTok splits a large video into 10 MB chunks, the last one taking the rest", async () => {
  const { chunking } = await import("../integrations/social/tiktok.js");
  const MB = 1024 * 1024;
  assert.deepEqual(chunking(3 * MB), { chunkSize: 3 * MB, count: 1 });
  assert.deepEqual(chunking(64 * MB), { chunkSize: 64 * MB, count: 1 });
  assert.deepEqual(chunking(105 * MB), { chunkSize: 10 * MB, count: 10 });
});

test("inspect reports which networks are connected; the rest stay manual", async () => {
  const owner = sessionClient(), { orgId, userId } = await register(owner);
  const key = await signedIn(orgId, userId, "x");
  await fakeNetwork([[/users\/me/, () => ({ body: { data: { id: "42", username: "elmroofing" } } })]]);
  const { socialConsumer } = await import("../integrations/social/accounts.js");
  await socialConsumer("x").authorized(ctxOf(orgId, userId), key, {});
  const { inspectPost } = await import("../social/posts.js");
  const result = await inspectPost(ctxOf(orgId, userId), {});
  const byChannel = Object.fromEntries(result.connections.map(c => [c.channel, c]));
  assert.equal(result.connections.length, 8);
  assert.deepEqual([byChannel.x!.connected, byChannel.x!.account], [true, "@elmroofing"]);
  assert.equal(byChannel.linkedin!.connected, false);
  assert.equal(byChannel.facebook!.connected, false);
});
