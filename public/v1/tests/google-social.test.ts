// Google Business Profile and YouTube as social connections (integrations/google-social.ts, social/publishers/google.ts
// and youtube.ts). Google is never called: a fake answers its endpoints and records what FirstMate sent.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let root = "";
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "fm-google-social-"));
  Object.assign(process.env, {
    NODE_ENV: "test", V1_LOG_LEVEL: "error", PLATFORM_STORAGE_ROOT: path.join(root, "platform"),
    GOOGLE_CALENDAR_CLIENT_ID: "client-id.apps.googleusercontent.com", GOOGLE_CALENDAR_CLIENT_SECRET: "client-secret",
    CONNECTIONS_PUBLIC_ORIGIN: "https://dev.example.test",
  });
});
after(async () => {
  const gs = await import("../integrations/google-social.js");
  gs.setGoogleSocialFetchForTests(null);
  const { closeSqlStoresForTests } = await import("../platform/sql_store.js");
  await closeSqlStoresForTests().catch(() => undefined);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

type Sent = { method: string; url: string; headers: Record<string, string>; body: unknown };
function fakeGoogle(sent: Sent[], overrides: Record<string, (s: Sent) => Response> = {}) {
  const json = (value: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" }, ...init });
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input), method = init.method || "GET";
    const headers = Object.fromEntries(Object.entries((init.headers || {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body ? `<${(init.body as Uint8Array).length} bytes>` : undefined;
    const s = { method, url, headers, body };
    sent.push(s);
    for (const [pattern, answer] of Object.entries(overrides)) if (url.includes(pattern)) return answer(s);
    if (url === "https://www.googleapis.com/oauth2/v2/userinfo") return json({ email: "office@blueroofing.example" });
    if (url.startsWith("https://mybusinessaccountmanagement.googleapis.com/v1/accounts")) return json({ accounts: [{ name: "accounts/111", accountName: "Blue Roofing" }] });
    if (url.includes("/v1/accounts/111/locations")) return json({ locations: [{ name: "locations/222", title: "Blue Roofing Cincinnati", storefrontAddress: { addressLines: ["1 Main St"], locality: "Cincinnati" } }, { name: "locations/333", title: "Blue Roofing Dayton" }] });
    if (url === "https://mybusiness.googleapis.com/v4/accounts/111/locations/333/localPosts") return json({ name: "accounts/111/locations/333/localPosts/999", searchUrl: "https://local.google.com/place?id=1&use=posts&lpsid=999" });
    if (url.startsWith("https://www.googleapis.com/youtube/v3/channels")) return json({ items: [{ id: "UCabcdef123456", snippet: { title: "Blue Roofing", customUrl: "@blueroofing" } }] });
    if (url.includes("upload_id=xyz") && method === "PUT") return json({ id: "dQw4w9WgXcQ", status: { privacyStatus: "unlisted" } });
    if (url.startsWith("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=")) return new Response("", { status: 200, headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=xyz" } });
    return new Response(JSON.stringify({ error: { message: "unexpected " + url } }), { status: 404 });
  }) as typeof fetch;
}

const ctx = { orgId: "org_gs", userId: "u_owner", permissions: { manage_company_settings: true, manage_projects: true } } as never;

async function signIn(channel: "google" | "youtube") {
  const gs = await import("../integrations/google-social.js");
  const pa = await import("../integrations/provider-apps.js");
  const { storeCredentials } = await import("../integrations/credentials.js");
  const started = await gs.connectGoogleSocial(ctx, channel, { mode: "google" });
  // Google's consent and token exchange happen outside; the stored tokens are what a finished sign-in leaves.
  await storeCredentials("org_gs", String((await gs.currentAccount("org_gs", channel))!.connection), pa.appVault(pa.GOOGLE_APP), { accessToken: `tok-${channel}`, refreshToken: "refresh", expiresAt: Date.now() + 3_600_000 });
  const done = await gs.googleSocialConsumer(channel).authorized(ctx, String((await gs.currentAccount("org_gs", channel))!.connection), {});
  return { started, account: (done as { account: ReturnType<typeof gs.publicAccount> }).account };
}

test("each network asks Google only for its own scopes, offline, with incremental consent", async () => {
  const gs = await import("../integrations/google-social.js");
  gs.setGoogleSocialFetchForTests(fakeGoogle([]));
  const { started } = await signIn("google");
  const url = new URL(String(started.authorizeUrl));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("scope"), "https://www.googleapis.com/auth/business.manage https://www.googleapis.com/auth/userinfo.email");
  assert.equal(url.searchParams.get("redirect_uri"), "https://dev.example.test/v1/integrations/apps/google/oauth/callback");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("include_granted_scopes"), "true");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  // Disconnecting one Google connection never revokes at Google: that would end every connection sharing the client.
  const { GOOGLE_APP } = await import("../integrations/provider-apps.js");
  assert.equal(GOOGLE_APP.revokeUrl, undefined);
  const yt = await gs.connectGoogleSocial(ctx, "youtube", { mode: "google" });
  assert.equal(new URL(String(yt.authorizeUrl)).searchParams.get("scope"), "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/userinfo.email");
  await gs.disconnectGoogleSocial(ctx, "youtube");
  await gs.disconnectGoogleSocial(ctx, "google");
});

test("Business Profile: choose a location, set a default button, post text with it", async () => {
  const gs = await import("../integrations/google-social.js");
  const sent: Sent[] = [];
  gs.setGoogleSocialFetchForTests(fakeGoogle(sent));
  const { account } = await signIn("google");
  assert.equal(account.status, "choose", "two locations: the person chooses");
  assert.equal(account.signedInAs, "office@blueroofing.example");
  assert.deepEqual(account.choices.map((c: { id: string }) => c.id), ["accounts/111/locations/222", "accounts/111/locations/333"]);
  const { socialPublisher } = await import("../social/publishers.js");
  const publisher = (await socialPublisher("google"))!;
  assert.deepEqual(await publisher.status(ctx), { connected: false, issue: "choose", account: "office@blueroofing.example" });
  await assert.rejects(gs.updateGoogleSocial(ctx, "google", { choice: "accounts/9/locations/9" }), /Choose one of your locations/);
  await gs.updateGoogleSocial(ctx, "google", { choice: "accounts/111/locations/333" });
  await assert.rejects(gs.updateGoogleSocial(ctx, "google", { settings: { action: "BOOK" } }), /web address/);
  await gs.updateGoogleSocial(ctx, "google", { settings: { action: "BOOK", url: "https://blueroofing.example/book" } });
  assert.deepEqual(await publisher.status(ctx), { connected: true, account: "Blue Roofing Dayton" });

  const { postSchema } = await import("../social/posts.js");
  const post = postSchema.parse({ text: "Free roof inspections this week.", channels: ["google"] });
  const result = await publisher.publish(ctx, post, []);
  assert.equal(result.externalId, "accounts/111/locations/333/localPosts/999");
  assert.equal(result.url, "https://local.google.com/place?id=1&use=posts&lpsid=999");
  const posted = sent.find((s) => s.url.endsWith("/localPosts"))!;
  assert.equal(posted.headers.authorization, "Bearer tok-google");
  assert.deepEqual(posted.body, { languageCode: "en-US", summary: "Free roof inspections this week.", topicType: "STANDARD", callToAction: { actionType: "BOOK", url: "https://blueroofing.example/book" } });

  // The post's own choice wins over the default; "NONE" sends no button.
  sent.length = 0;
  await publisher.publish(ctx, postSchema.parse({ text: "Hi", channels: ["google"], options: { google: { action: "NONE" } } }), []);
  assert.equal((sent.find((s) => s.url.endsWith("/localPosts"))!.body as { callToAction?: unknown }).callToAction, undefined);
  await assert.rejects(publisher.publish(ctx, post, [{ id: "v", type: "video/mp4", name: "a.mp4", read: async () => ({ bytes: Buffer.alloc(1), contentType: "video/mp4", fileName: "a.mp4" }) }]), /photo, not a video/);

  // Google refusing says why; an expired grant asks for sign-in again and the row shows it.
  gs.setGoogleSocialFetchForTests(fakeGoogle([], { "/localPosts": () => new Response(JSON.stringify({ error: { message: "Request contains an invalid argument." } }), { status: 400 }) }));
  await assert.rejects(publisher.publish(ctx, post, []), /Google said: Request contains an invalid argument/);
  await gs.disconnectGoogleSocial(ctx, "google");
  assert.deepEqual(await publisher.status(ctx), { connected: false });
});

test("a Google account with no channel says which account it is, as a question still open, not an error", async () => {
  const gs = await import("../integrations/google-social.js");
  const empty = () => new Response(JSON.stringify({ items: [] }), { status: 200 });
  gs.setGoogleSocialFetchForTests(fakeGoogle([], { "/youtube/v3/channels": empty }));
  const { account } = await signIn("youtube");
  assert.deepEqual([account.status, account.choices.length, account.lastError, account.signedInAs], ["choose", 0, "", "office@blueroofing.example"]);
  await gs.disconnectGoogleSocial(ctx, "youtube");
  // A brand account's made-up address is not shown.
  gs.setGoogleSocialFetchForTests(fakeGoogle([], { "/youtube/v3/channels": empty, "/userinfo": () => new Response(JSON.stringify({ email: "blue-123@pages.plusgoogle.com" }), { status: 200 }) }));
  assert.equal((await signIn("youtube")).account.signedInAs, "");
  await gs.disconnectGoogleSocial(ctx, "youtube");
});

test("YouTube: the one channel is taken at once; the video goes up with a resumable upload", async () => {
  const gs = await import("../integrations/google-social.js");
  const sent: Sent[] = [];
  gs.setGoogleSocialFetchForTests(fakeGoogle(sent));
  const { account } = await signIn("youtube");
  assert.equal(account.status, "active");
  assert.equal(account.chosen.title, "Blue Roofing");
  const { socialPublisher } = await import("../social/publishers.js");
  const publisher = (await socialPublisher("youtube"))!;
  assert.deepEqual(await publisher.status(ctx), { connected: true, account: "Blue Roofing" });
  await gs.updateGoogleSocial(ctx, "youtube", { settings: { privacy: "public" } });
  const { postSchema } = await import("../social/posts.js");
  const bytes = Buffer.from("fake mp4 bytes");
  const video = { id: "m1", type: "video/mp4" as const, name: "roof.mp4", read: async () => ({ bytes, contentType: "video/mp4", fileName: "roof.mp4" }) };
  const post = postSchema.parse({ title: "Roof replacement", text: "A full tear-off in a day.", channels: ["youtube"], options: { youtube: { privacy: "unlisted" } } });
  const result = await publisher.publish(ctx, post, [video]);
  assert.deepEqual(result, { externalId: "dQw4w9WgXcQ", url: "https://youtu.be/dQw4w9WgXcQ" });
  const session = sent.find((s) => s.url.includes("uploadType=resumable&part="))!;
  assert.equal(session.method, "POST");
  assert.equal(session.headers["x-upload-content-length"], String(bytes.length));
  assert.equal(session.headers["x-upload-content-type"], "video/mp4");
  assert.deepEqual(session.body, { snippet: { title: "Roof replacement", description: "A full tear-off in a day.", categoryId: "22" }, status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false } });
  const upload = sent.find((s) => s.method === "PUT")!;
  assert.equal(upload.body, `<${bytes.length} bytes>`);
  assert.equal(upload.headers.authorization, "Bearer tok-youtube");

  // YouTube keeps uploads from unreviewed apps private: the outcome says so.
  gs.setGoogleSocialFetchForTests(fakeGoogle([], { "upload_id=xyz": () => new Response(JSON.stringify({ id: "abcdefghijk", status: { privacyStatus: "private" } }), { status: 200 }) }));
  assert.match(String((await publisher.publish(ctx, post, [video])).note), /kept the video private/);
  // An upload address that is not Google's is never sent the bytes.
  const elsewhere: Sent[] = [];
  gs.setGoogleSocialFetchForTests(fakeGoogle(elsewhere, { "uploadType=resumable&part=": () => new Response("", { status: 200, headers: { location: "https://evil.example/upload" } }) }));
  await assert.rejects(publisher.publish(ctx, post, [video]), /unexpected upload address/);
  assert.equal(elsewhere.some((s) => s.url.startsWith("https://evil.example")), false);
  await gs.disconnectGoogleSocial(ctx, "youtube");
});

test("sample accounts post nothing and say so", async () => {
  const gs = await import("../integrations/google-social.js");
  const sent: Sent[] = [];
  gs.setGoogleSocialFetchForTests(fakeGoogle(sent));
  await gs.connectGoogleSocial(ctx, "google", { mode: "sample" });
  const { socialPublisher } = await import("../social/publishers.js");
  const publisher = (await socialPublisher("google"))!;
  assert.deepEqual(await publisher.status(ctx), { connected: true, account: "Sample location (FirstMate) · Sample" });
  const { postSchema } = await import("../social/posts.js");
  const result = await publisher.publish(ctx, postSchema.parse({ text: "Hi", channels: ["google"] }), []);
  assert.match(String(result.note), /nothing was sent to Google/);
  assert.equal(sent.length, 0);
  await gs.disconnectGoogleSocial(ctx, "google");
});
