import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

// Images read straight from storage (docs/architecture/media-direct.md): signed URLs are minted only with a record
// its route has just allowed, only inside that organization, and identically for a whole signing window; the file
// route redirects only a plain <img>; the five surfaces that used to load originals ask for thumbnails.

let app: any = null;
let storageRoot = "";
const signed: { key: string; signedAt: string; expiresSeconds: number; response: Record<string, string> }[] = [];

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  return async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const response = await (app.inject as any)({
      method, url, payload,
      headers: { ...headers, ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) }
    });
    const sessionCookie = readCookie(response.headers["set-cookie"], "fm_platform_session");
    const csrfCookie = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    const json = String(response.headers["content-type"] || "").includes("json");
    return { statusCode: response.statusCode as number, headers: response.headers as Record<string, string>, data: json && response.body ? JSON.parse(response.body) : null, raw: response.rawPayload as Buffer };
  };
}

async function registerOrganization(label: string) {
  const call = createSessionClient();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await call("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `media-direct-${label}-${suffix}@example.test`, password: "correct horse battery staple",
    name: `${label} Owner`, company: `${label} Roofing Co`, organization_id: `org_md_${label}_${suffix}`
  });
  assert.ok(registered.statusCode < 400, JSON.stringify(registered.data));
  const orgId = String(registered.data.organization.id);
  await enableExpandedPlatformFixture(orgId);
  return { call, orgId, userId: String(registered.data.user?.id || registered.data.identity?.id || "") };
}

async function picture(edge: number) {
  const sharp = (await import("sharp")).default;
  return sharp({ create: { width: edge, height: Math.round(edge * 0.75), channels: 3, background: { r: 40, g: 110, b: 190 } } }).jpeg({ quality: 80 }).toBuffer();
}

const PLAIN_IMAGE = { "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" };

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-media-direct-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"), V1_LOG_LEVEL: "error"
  });
  delete process.env.MEDIA_DIRECT_URLS;
  delete process.env.MEDIA_DIRECT_URL_WINDOW_SECONDS;
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
  // File storage has no bucket: a recording signer stands in, so every minted URL shows the key it was minted for.
  const { setMediaDirectSignerForTests } = await import("../platform/media_direct.js");
  setMediaDirectSignerForTests((key, options) => {
    signed.push({ key, signedAt: options.signedAt.toISOString(), expiresSeconds: options.expiresSeconds, response: options.response });
    return `https://bucket.example.test/${key}?at=${options.signedAt.getTime()}&for=${options.expiresSeconds}&cc=${encodeURIComponent(options.response["response-cache-control"] || "")}`;
  });
});

after(async () => {
  const { setMediaDirectSignerForTests } = await import("../platform/media_direct.js");
  setMediaDirectSignerForTests(null);
  const { closeSqlStoresForTests } = await import("../platform/sql_store.js");
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkDatabase } = await import("../work/storage.js");
  await closeWorkDatabase();
  const { closeCommunicationsDatabase } = await import("../messaging/communications_storage.js");
  await closeCommunicationsDatabase();
  await closeSqlStoresForTests();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
});

test("a presigned GET matches the published Signature Version 4 example and is the same for the same signing time", async () => {
  const { presignGetUrl } = await import("../src/storage/presign.js");
  // docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html, "Example".
  const example = {
    endpoint: "https://s3.amazonaws.com", region: "us-east-1", bucket: "examplebucket", key: "test.txt",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    signedAt: new Date("2013-05-24T00:00:00Z"), expiresSeconds: 86400
  };
  const url = presignGetUrl(example);
  assert.equal(url, "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  assert.equal(presignGetUrl(example), url, "the same inputs sign to the same URL");
  assert.notEqual(presignGetUrl({ ...example, key: "other.txt" }), url.replace("test.txt", "other.txt"), "a signature does not carry over to another key");

  const fixed = new URL(presignGetUrl({ ...example, forcePathStyle: true, key: "a b/ü(1).jpg", response: { "response-cache-control": "private, max-age=31536000, immutable", "response-content-type": "image/webp" } }));
  assert.equal(fixed.host, "s3.amazonaws.com");
  assert.equal(fixed.pathname, "/examplebucket/a%20b/%C3%BC%281%29.jpg", "path style, each segment encoded");
  assert.equal(fixed.searchParams.get("response-cache-control"), "private, max-age=31536000, immutable");
  assert.equal(fixed.searchParams.get("response-content-type"), "image/webp");
  assert.match(fixed.searchParams.get("X-Amz-Signature") || "", /^[0-9a-f]{64}$/);
  assert.throws(() => presignGetUrl({ ...example, response: { "response-expires": "never" } }), /cannot fix/);
  assert.throws(() => presignGetUrl({ ...example, expiresSeconds: 700000 }), /between 1 and 604800/);
});

test("a URL is minted only for raster images, inside the record's own organization, and is the same for a whole window", async () => {
  const direct = await import("../platform/media_direct.js");
  const record = {
    id: "media_abc", organization_id: "org_one", content_type: "image/jpeg", owner: { type: "project", id: "p1", slot: "photos" }, created_at: "2026-12-01T00:00:00Z",
    variants: { original: { path: "original/original.jpg", content_type: "image/jpeg", size_bytes: 900000 }, thumb_320: { path: "renditions/thumb_320.webp", content_type: "image/webp", size_bytes: 26000 } }
  };
  const now = Date.UTC(2026, 11, 4, 10, 20, 0);
  const first = direct.mediaDirectUrl("org_one", record, "thumb_320", { now });
  assert.match(first, /^https:\/\/bucket\.example\.test\/platform\/organizations\/org_one\/media\/media_abc\/renditions\/thumb_320\.webp\?/);
  assert.equal(direct.mediaDirectUrl("org_one", record, "thumb_320", { now: now + 39 * 60 * 1000 }), first, "identical later in the same hour");
  assert.notEqual(direct.mediaDirectUrl("org_one", record, "thumb_320", { now: now + 41 * 60 * 1000 }), first, "a new URL once the window turns");
  const window = direct.directUrlWindow(now);
  assert.equal(window.signedAt.toISOString(), "2026-12-04T10:00:00.000Z");
  assert.equal(window.expiresSeconds, 7200, "a URL handed out at the end of a window still has a whole window left");
  assert.equal(window.secondsLeft, 2400);

  assert.match(first, /cc=private%2C%20max-age%3D31536000%2C%20immutable/, "a rendition is kept: its bytes never change");
  assert.match(direct.mediaDirectUrl("org_one", record, "original", { now }), /cc=private%2C%20no-cache/, "the original is asked about every time, as on the file route");
  assert.match(direct.mediaDirectUrl("org_one", record, "thumb_640", { now }), /original\/original\.jpg/, "a size the picture lacks is its original");

  assert.equal(direct.mediaDirectUrl("org_two", record, "thumb_320", { now }), "", "a record is never signed for another organization");
  assert.equal(direct.mediaDirectUrl("org_one/../org_two", { ...record, organization_id: "" }, "thumb_320", { now }), "", "an organization id that is not an id");
  assert.equal(direct.mediaDirectUrl("org_one", { ...record, variants: { original: { path: "../../org_two/media/x/original.jpg", content_type: "image/jpeg" } } }, "original", { now }), "", "a path that climbs out");
  assert.equal(direct.mediaDirectUrl("org_one", { ...record, content_type: "image/svg+xml", variants: { original: { path: "original/original.svg", content_type: "image/svg+xml" } } }, "original", { now }), "", "an SVG keeps its route");
  assert.equal(direct.mediaDirectUrl("org_one", { ...record, content_type: "application/pdf", variants: { original: { path: "original/original.pdf", content_type: "application/pdf" } } }, "original", { now }), "", "a document keeps its route");
  assert.equal(direct.mediaDirectUrl("org_one", { ...record, owner: { type: "project", id: "p1", slot: "receipts" } }, "thumb_320", { now }), "", "a receipt keeps its route");

  // Who is given them at all.
  assert.equal(direct.directMediaFor({ capabilities: { effectiveByKey: {} } }), true);
  assert.equal(direct.directMediaFor({ capabilities: { effectiveByKey: { "platform.offline": true } } }), false, "offline saves pictures by reading the file route");
  assert.equal(direct.withDirectUrls("org_one", record, { capabilities: { effectiveByKey: { "platform.offline": true } } }), record);
  const attachment = { ...record, owner: { type: "channel", id: "c1", slot: "attachments" }, metadata: { feed_root_id: "msg_1" } };
  assert.equal(direct.withDirectUrls("org_one", attachment, null), attachment, "a post's attachment follows the post, which only its file route checks");
  const listed = direct.withDirectUrls("org_one", record, null, { now }) as any;
  assert.deepEqual(Object.keys(listed.direct_urls).sort(), ["display", "original", "thumb_160", "thumb_320", "thumb_640"]);
  assert.equal(listed.direct_urls_until, Date.UTC(2026, 11, 4, 12, 0, 0) / 1000);

  process.env.MEDIA_DIRECT_URLS = "off";
  try { assert.equal(direct.mediaDirectUrl("org_one", record, "thumb_320", { now }), "", "the host switch"); assert.equal(direct.withDirectUrls("org_one", record, null), record); }
  finally { delete process.env.MEDIA_DIRECT_URLS; }
});

test("records carry signed URLs for whoever may read them, and for nobody else", async () => {
  const one = await registerOrganization("one");
  const two = await registerOrganization("two");
  const { storeMediaUpload } = await import("../platform/storage.js");
  const photo = await storeMediaUpload(one.orgId, { bytes: await picture(1600), fileName: "roof.jpg", contentType: "image/jpeg", ownerType: "project", ownerId: "p_direct", slot: "photos", collection: "projects", scope: "projects" }) as any;
  const receipt = await storeMediaUpload(one.orgId, { bytes: await picture(1600), fileName: "receipt.jpg", contentType: "image/jpeg", ownerType: "project", ownerId: "p_direct", slot: "receipts", collection: "projects", scope: "projects" }) as any;
  assert.ok(photo.variants.thumb_320, "a large photo gets thumbnails");

  const list = await one.call("GET", `/v1/platform/organizations/${one.orgId}/media?project_id=p_direct`);
  assert.equal(list.statusCode, 200, JSON.stringify(list.data));
  const listed = list.data.media.find((item: any) => item.id === photo.id);
  assert.match(listed.direct_urls.thumb_320, new RegExp(`/platform/organizations/${one.orgId}/media/${photo.id}/renditions/thumb_320\\.webp\\?`));
  assert.match(listed.direct_urls.original, new RegExp(`/platform/organizations/${one.orgId}/media/${photo.id}/original/original\\.jpg\\?`));
  assert.ok(listed.direct_urls_until * 1000 - Date.now() >= 3600 * 1000 - 5000, "good for at least a whole window");
  assert.equal(list.data.media.find((item: any) => item.id === receipt.id)?.direct_urls, undefined, "a receipt gets none");

  // The same read again inside the window returns the same URLs, so the browser keeps what it fetched.
  const again = await one.call("GET", `/v1/platform/organizations/${one.orgId}/media/${photo.id}`);
  assert.deepEqual(again.data.media.direct_urls, listed.direct_urls);

  // Another organization's session, and nobody: refused as before, and nothing was signed for them.
  signed.length = 0;
  const foreignList = await two.call("GET", `/v1/platform/organizations/${one.orgId}/media?project_id=p_direct`);
  const foreignRecord = await two.call("GET", `/v1/platform/organizations/${one.orgId}/media/${photo.id}`);
  const foreignFile = await two.call("GET", `/v1/platform/organizations/${one.orgId}/media/${photo.id}/file?variant=thumb_320`, undefined, PLAIN_IMAGE);
  const anonymous = await createSessionClient()("GET", `/v1/platform/organizations/${one.orgId}/media/${photo.id}/file?variant=thumb_320`, undefined, PLAIN_IMAGE);
  for (const answer of [foreignList, foreignRecord, foreignFile, anonymous]) {
    assert.ok(answer.statusCode === 401 || answer.statusCode === 403 || answer.statusCode === 404, `refused (${answer.statusCode})`);
    assert.equal(answer.headers.location, undefined);
    assert.doesNotMatch(JSON.stringify(answer.data || {}), /bucket\.example\.test/);
  }
  assert.equal(signed.length, 0, "no URL is minted for a caller the route refuses");
  // Its own organization's records never name the other's keys.
  const own = await two.call("GET", `/v1/platform/organizations/${two.orgId}/media`);
  assert.equal(own.statusCode, 200);
  assert.doesNotMatch(JSON.stringify(own.data), new RegExp(one.orgId));
});

test("the file route redirects a plain <img> after its own checks and answers everything else with the bytes", async () => {
  const one = await registerOrganization("redirect");
  const { storeMediaUpload } = await import("../platform/storage.js");
  const photo = await storeMediaUpload(one.orgId, { bytes: await picture(1600), fileName: "wall.jpg", contentType: "image/jpeg", ownerType: "project", ownerId: "p_redirect", slot: "photos", collection: "projects", scope: "projects" }) as any;
  const receipt = await storeMediaUpload(one.orgId, { bytes: await picture(1600), fileName: "receipt.jpg", contentType: "image/jpeg", ownerType: "project", ownerId: "p_redirect", slot: "receipts", collection: "projects", scope: "projects" }) as any;
  const file = (id: string, variant: string) => `/v1/platform/organizations/${one.orgId}/media/${id}/file?variant=${variant}`;

  const image = await one.call("GET", file(photo.id, "thumb_320"), undefined, PLAIN_IMAGE);
  assert.equal(image.statusCode, 302);
  assert.match(String(image.headers.location), new RegExp(`/platform/organizations/${one.orgId}/media/${photo.id}/renditions/thumb_320\\.webp\\?`));
  assert.match(String(image.headers["cache-control"]), /^private, max-age=\d+$/, "kept until the window turns: the rendition never changes");
  assert.ok(Number(String(image.headers["cache-control"]).split("=")[1]) <= 3600);
  assert.match(String(image.headers.vary), /Sec-Fetch-Dest/i, "a fetch of the same address is never answered from this redirect");
  assert.equal((await one.call("GET", file(photo.id, "thumb_320"), undefined, PLAIN_IMAGE)).headers.location, image.headers.location, "the same address inside the window");

  const original = await one.call("GET", file(photo.id, "original"), undefined, PLAIN_IMAGE);
  assert.equal(original.statusCode, 302);
  assert.equal(original.headers["cache-control"], "private, no-cache", "the original can be replaced, so the route is asked every time");

  // Anything that reads the bytes: a fetch, a canvas image, a range read, a client that does not say.
  for (const headers of [{}, { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" }, { "sec-fetch-dest": "image", "sec-fetch-mode": "cors" }, { ...PLAIN_IMAGE, range: "bytes=0-99" }]) {
    const bytes = await one.call("GET", file(photo.id, "thumb_320"), undefined, headers as Record<string, string>);
    assert.ok(bytes.statusCode === 200 || bytes.statusCode === 206, `bytes for ${JSON.stringify(headers)} (${bytes.statusCode})`);
    assert.equal(bytes.headers["content-type"], "image/webp");
    assert.equal(bytes.headers.location, undefined);
  }
  const kept = await one.call("GET", file(photo.id, "thumb_320"));
  assert.equal(kept.headers["cache-control"], "private, max-age=31536000, immutable", "the route's own caching is unchanged");

  const receiptImage = await one.call("GET", file(receipt.id, "thumb_320"), undefined, PLAIN_IMAGE);
  assert.equal(receiptImage.statusCode, 200, "a receipt is never redirected");
  assert.equal(receiptImage.headers["cache-control"], "private, no-store");

  process.env.MEDIA_DIRECT_URLS = "off";
  try { assert.equal((await one.call("GET", file(photo.id, "thumb_320"), undefined, PLAIN_IMAGE)).statusCode, 200, "off on this host: bytes as before"); }
  finally { delete process.env.MEDIA_DIRECT_URLS; }
});

test("a profile photo gets small copies whatever its size and is shown from them", async () => {
  const one = await registerOrganization("avatar");
  const { storeMediaUpload } = await import("../platform/storage.js");
  const avatar = await storeMediaUpload(one.orgId, { bytes: await picture(400), fileName: "me.jpg", contentType: "image/jpeg", ownerType: "user", ownerId: "user_1", slot: "avatar", collection: "users", replaceSlot: true }) as any;
  assert.deepEqual(Object.keys(avatar.variants).sort(), ["original", "thumb_160", "thumb_320"], "below 1024 px a profile photo still gets thumbnails");
  assert.equal(avatar.variants.thumb_160.width, 160);
  const contact = await storeMediaUpload(one.orgId, { bytes: await picture(400), fileName: "profile.jpg", contentType: "image/jpeg", ownerType: "contact", ownerId: "contact_abcdefgh", slot: "profile", collection: "contacts", scope: "contact" }) as any;
  assert.ok(contact.variants.thumb_160 && contact.variants.thumb_320);
  const small = await storeMediaUpload(one.orgId, { bytes: await picture(400), fileName: "small.jpg", contentType: "image/jpeg", ownerType: "project", ownerId: "p_small", slot: "photos" }) as any;
  assert.deepEqual(Object.keys(small.variants), ["original"], "other small pictures are unchanged");
  const none = await storeMediaUpload(one.orgId, { bytes: await picture(400), fileName: "me2.jpg", contentType: "image/jpeg", ownerType: "user", ownerId: "user_2", slot: "avatar", thumbnails: false }) as any;
  assert.deepEqual(Object.keys(none.variants), ["original"], "a caller that turned thumbnails off is obeyed");

  // The stored avatar address names no variant. In a page it is the small copy; a fetch still gets the original.
  const address = `/v1/platform/organizations/${one.orgId}/media/${avatar.id}/file`;
  process.env.MEDIA_DIRECT_URLS = "off";
  try {
    const shown = await one.call("GET", address, undefined, PLAIN_IMAGE);
    assert.equal(shown.statusCode, 200);
    assert.equal(shown.headers["content-type"], "image/webp");
    assert.equal(shown.raw.length, avatar.variants.thumb_320.size_bytes);
    const fetched = await one.call("GET", address);
    assert.equal(fetched.headers["content-type"], "image/jpeg");
    assert.equal(fetched.raw.length, avatar.size_bytes);
    assert.equal((await one.call("GET", `${address}?variant=original`, undefined, PLAIN_IMAGE)).headers["content-type"], "image/jpeg", "a named variant is obeyed");
    assert.equal((await one.call("GET", `/v1/platform/organizations/${one.orgId}/media/${small.id}/file`, undefined, PLAIN_IMAGE)).raw.length, small.size_bytes, "only profile photos default to a thumbnail");
  } finally { delete process.env.MEDIA_DIRECT_URLS; }
  const redirected = await one.call("GET", address, undefined, PLAIN_IMAGE);
  assert.equal(redirected.statusCode, 302);
  assert.match(String(redirected.headers.location), /renditions\/thumb_320\.webp/);
  assert.equal(redirected.headers["cache-control"], "private, no-cache", "an avatar is replaced in place, so its redirect is never kept");
});

test("the five surfaces that loaded originals ask for thumbnails, and photo uploads opt in to resizing", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../libraries");
  const read = (file: string) => readFile(path.join(root, file), "utf8");
  const [channelsApi, channelsUi, feed, notes, contacts, contactModal, platformApi, camera] = await Promise.all([
    read("channels-api/channels-api.js"), read("channels-ui/channels-ui.js"), read("apps/photos/feed.js"), read("project-notes/project-notes.js"),
    read("apps/contacts/app.js"), read("apps/contacts/modal.js"), read("platform-api/platform-api.js"), read("camera-capture/camera-capture.js")
  ]);
  // The address builder the chat, feed posts and notes share.
  const mediaFileUrl = new Function("APP", "cleanText", "baseUrl", "enc", `return ${channelsApi.match(/mediaFileUrl: (\(orgId, mediaId, variant = ''\) => \{[\s\S]*?\n    \})/)![1]};`)({}, (value: unknown) => String(value ?? "").trim(), () => "https://app.example.test/v1/channels", encodeURIComponent);
  assert.equal(mediaFileUrl("org_1", "media_1"), "https://app.example.test/v1/platform/organizations/org_1/media/media_1/file");
  assert.equal(mediaFileUrl("org_1", "media_1", "thumb_640"), "https://app.example.test/v1/platform/organizations/org_1/media/media_1/file?variant=thumb_640");
  // 1. Chat attachments.
  assert.match(channelsUi, /class="fm-ch-attachment-img" loading="lazy" decoding="async" src="\$\{esc\(api\.mediaFileUrl\(orgId, attachment\.media_id, 'thumb_640'\)\)\}"/);
  // 2. Feed posts and their comments.
  assert.match(feed, /<img loading="lazy" src="\$\{escapeHtml\(window\.ChannelsAPI\.mediaFileUrl\(orgId\(\),attachment\.media_id,'thumb_640'\)\)\}" alt="\$\{escapeHtml\(attachment\.file_name \|\| `Post image/);
  assert.match(feed, /img\.src=window\.ChannelsAPI\.mediaFileUrl\(orgId\(\),attachment\.media_id,'thumb_640'\);img\.alt=attachment\.file_name \|\| 'Comment image'/);
  // 3. Notes.
  assert.match(notes, /class="pn-media-item" href="\$\{escapeHtml\(url\)\}"[^>]*><img loading="lazy" decoding="async" src="\$\{escapeHtml\(api\.mediaFileUrl\(orgId\(\), item\.media_id, 'thumb_640'\)\)\}"/);
  // 4. Avatars: the server's default for a profile photo in a page (tested above); no page names the original.
  // 5. Contact photos.
  assert.match(contacts, /ct-avatar-photo"[^>]*src="\$\{escapeHtml\(window\.PlatformAPI\.media\.thumbnailUrl\(orgId\(\),contact\.profile_media_id,160\)\)\}"/);
  assert.match(contacts, /ct-profile-photo"[^>]*src="\$\{escapeHtml\(window\.PlatformAPI\.media\.thumbnailUrl\(orgId\(\),contact\.profile_media_id\)\)\}"/);
  assert.match(contactModal, /<img src="\$\{escapeHtml\(window\.PlatformAPI\.media\.thumbnailUrl\(orgId\(\),id,320\)\)\}" alt="Contact profile photo">/);
  assert.match(contactModal, /fetch\(window\.PlatformAPI\.media\.fileUrl\(orgId\(\),id\)\)/, "the photo editor still reads the original");
  // The galleries read the signed URLs their catalog sent.
  assert.match(feed, /noteDirect\?\.\(oid, catalog\.media\)/);
  assert.match(feed, /PlatformAPI\.media\.imageUrl\(orgId\(\), item\.photo\.media_id, `thumb_\$\{width\}`\)/);
  // Resizing is asked for by photo uploads only, and is never the default.
  assert.match(platformApi, /const setting = uploadResizeSetting\(options\.resize\);\s+if \(!setting\) return media\.sendUpload\(orgId, file, file, options\);/);
  assert.match(platformApi, /resize: options\.resize \?\? true,/, "project photos");
  assert.match(camera, /thumbnails: true, resize: true,/, "the project camera");
  assert.match(feed, /slot:'photos', replaceSlot:false, thumbnails:true, resize:true,/, "the feed camera");
  assert.equal((platformApi.match(/resize: ?true|resize: options\.resize \?\? true/g) || []).length, 1, "no other upload in the client library resizes");
});
