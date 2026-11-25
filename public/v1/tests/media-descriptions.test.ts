import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// GP-267: a vision model describes each photo in the background (platform/media_descriptions.ts) so Photos search
// finds it by what is in it. The upload never waits for it or fails with it; a listing backfills a few at a time.

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  return async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({
      method,
      url,
      payload,
      headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) }
    });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    return { statusCode: response.statusCode as number, data: response.body ? JSON.parse(response.body) : null };
  };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-media-descriptions-"));
  Object.assign(process.env, {
    NODE_ENV: "test",
    PLATFORM_HEARTBEAT_DISABLED: "1",
    WORK_SCHEDULER_DISABLED: "1",
    EMAIL_OUTBOUND_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"),
    CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
    MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"),
    MEDIA_DESCRIPTIONS_PER_MINUTE: "6000",
    V1_LOG_LEVEL: "error"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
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

async function owner() {
  const call = createSessionClient();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await call("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `media-desc-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Photo Owner",
    company: "Describe Roofing Co",
    organization_id: `org_desc_${suffix}`
  });
  assert.ok(registered.statusCode < 400, JSON.stringify(registered.data));
  const orgId = String(registered.data.organization.id);
  await enableExpandedPlatformFixture(orgId);
  return { call, orgId };
}

async function png() {
  const sharp = (await import("sharp")).default;
  return sharp({ create: { width: 40, height: 30, channels: 3, background: "#3366aa" } }).png().toBuffer();
}

function uploadBody(bytes: Buffer, fileName = "ladder.png") {
  return { base64: bytes.toString("base64"), file_name: fileName, content_type: "image/png", owner_type: "organization", slot: "photos", thumbnails: { enabled: false } };
}

test("an uploaded photo is described in the background and the description is kept on its metadata", async () => {
  const { call, orgId } = await owner();
  const descriptions = await import("../platform/media_descriptions.js");
  const seen: Array<{ contentType: string; size: number }> = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  descriptions.setMediaDescriberForTests(async (image) => {
    seen.push({ contentType: image.contentType, size: image.bytes.length });
    await gate;
    return { description: "An aluminium ladder against a grey house with a water stain under the gutter.", keywords: ["Ladder", "gutter", "water stain", "#siding", "ladder"] };
  });
  try {
    // The upload answers before the model does.
    const uploaded = await call("POST", `/v1/platform/organizations/${orgId}/media`, uploadBody(await png()));
    assert.equal(uploaded.statusCode, 201, JSON.stringify(uploaded.data));
    const mediaId = String(uploaded.data.media.id);
    assert.equal(uploaded.data.media.metadata.ai_description, undefined);
    release();
    assert.ok(await descriptions.mediaDescriptionsIdle());
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.contentType, "image/jpeg");
    const read = await call("GET", `/v1/platform/organizations/${orgId}/media/${mediaId}`);
    const metadata = read.data.media.metadata;
    assert.match(metadata.ai_description, /ladder/);
    assert.deepEqual(metadata.ai_keywords, ["ladder", "gutter", "water stain", "siding"]);
    assert.equal(metadata.ai_description_status, "complete");
    assert.equal(metadata.ai_description_version, descriptions.MEDIA_DESCRIPTION_VERSION);
    assert.equal(metadata.ai_description_claim_at, undefined);
    // Listed again: already described, so nothing is queued and the model is not asked again.
    const listed = await call("GET", `/v1/platform/organizations/${orgId}/media`);
    assert.equal(listed.statusCode, 200);
    assert.ok(await descriptions.mediaDescriptionsIdle());
    assert.equal(seen.length, 1);
  } finally {
    descriptions.setMediaDescriberForTests(null);
  }
});

test("a model failure never fails the upload; it is counted and retried at most three times", async () => {
  const { call, orgId } = await owner();
  const descriptions = await import("../platform/media_descriptions.js");
  let calls = 0;
  descriptions.setMediaDescriberForTests(async () => { calls += 1; throw new Error("model is down"); });
  try {
    const uploaded = await call("POST", `/v1/platform/organizations/${orgId}/media`, uploadBody(await png(), "roof.png"));
    assert.equal(uploaded.statusCode, 201, JSON.stringify(uploaded.data));
    const mediaId = String(uploaded.data.media.id);
    assert.ok(await descriptions.mediaDescriptionsIdle());
    let metadata = (await call("GET", `/v1/platform/organizations/${orgId}/media/${mediaId}`)).data.media.metadata;
    assert.equal(metadata.ai_description_status, "failed");
    assert.equal(metadata.ai_description_attempts, 1);
    assert.match(metadata.ai_description_error, /model is down/);
    for (let index = 0; index < 4; index += 1) {
      await call("GET", `/v1/platform/organizations/${orgId}/media`);
      assert.ok(await descriptions.mediaDescriptionsIdle());
    }
    metadata = (await call("GET", `/v1/platform/organizations/${orgId}/media/${mediaId}`)).data.media.metadata;
    assert.equal(calls, 3);
    assert.equal(metadata.ai_description_attempts, 3);
    assert.equal(metadata.ai_description, undefined);
  } finally {
    descriptions.setMediaDescriberForTests(null);
  }
});

test("listing backfills photos with no description, a few at a time; receipts, logos and files are never sent", async () => {
  const { call, orgId } = await owner();
  const descriptions = await import("../platform/media_descriptions.js");
  const { storeMediaUpload, readMediaMetadata } = await import("../platform/storage.js");
  const bytes = await png();
  const photos = [];
  for (let index = 0; index < descriptions.BACKFILL_PER_LISTING + 3; index += 1) {
    photos.push(await storeMediaUpload(orgId, { bytes, fileName: `old-${index}.png`, contentType: "image/png", ownerType: "organization", ownerId: orgId, slot: "photos", thumbnails: { enabled: false } }) as any);
  }
  const pdf = await storeMediaUpload(orgId, { bytes: Buffer.from("%PDF-1.4 quote"), fileName: "quote.pdf", contentType: "application/pdf", ownerType: "organization", ownerId: orgId, slot: "photos" }) as any;
  const logo = await storeMediaUpload(orgId, { bytes, fileName: "logo.png", contentType: "image/png", ownerType: "organization", ownerId: orgId, slot: "logo", thumbnails: { enabled: false } }) as any;
  assert.equal(descriptions.mediaDescriptionSource(pdf), "");
  assert.equal(descriptions.mediaDescriptionSource(logo), "");
  assert.equal(descriptions.mediaDescriptionSource({ content_type: "image/jpeg", size_bytes: 10, metadata: { document_type: "receipt", source: "expense_receipt_upload" } }), "");
  assert.equal(descriptions.mediaDescriptionSource({ content_type: "video/mp4", size_bytes: 10, variants: { original: { path: "original.mp4" } } }), "");
  assert.equal(descriptions.mediaDescriptionSource({ content_type: "video/mp4", size_bytes: 10, variants: { thumb_640: { path: "renditions/thumb_640.webp" } } }), "thumb_640");
  const described: string[] = [];
  descriptions.setMediaDescriberForTests(async (image) => { described.push(image.fileName); return { description: "A roof.", keywords: ["roof"] }; });
  try {
    await call("GET", `/v1/platform/organizations/${orgId}/media`);
    assert.ok(await descriptions.mediaDescriptionsIdle());
    assert.equal(described.length, descriptions.BACKFILL_PER_LISTING);
    await call("GET", `/v1/platform/organizations/${orgId}/media`);
    assert.ok(await descriptions.mediaDescriptionsIdle());
    assert.equal(described.length, photos.length);
    for (const photo of photos) assert.equal(asText((await readMediaMetadata(orgId, photo.id)).metadata), "A roof.");
    assert.equal((await readMediaMetadata(orgId, logo.id) as any).metadata.ai_description, undefined);
  } finally {
    descriptions.setMediaDescriberForTests(null);
  }
});

test("without a model (tests, or no OpenAI key) nothing is queued", async () => {
  const descriptions = await import("../platform/media_descriptions.js");
  assert.equal(descriptions.mediaDescriptionsEnabled(), false);
  assert.equal(descriptions.queueMediaDescription("org_x", { id: "media_x", content_type: "image/png", size_bytes: 10 }), false);
});

function asText(metadata: unknown) {
  return String((metadata as Record<string, unknown>)?.ai_description ?? "");
}
