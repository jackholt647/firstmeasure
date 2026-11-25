import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { mediaQuality } from "../platform/media_variants.js";

// Browser code sends the upload's compression quality as a fraction (0.88).
// Read as a percentage it rounded to 1 and was raised to the lowest quality
// allowed, so every display rendition was encoded at WebP quality 35.

let root = "";
let storage: typeof import("../platform/storage.js");
const org = "media_quality_test";

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "media-quality-"));
  process.env.PLATFORM_STORAGE_ROOT = root;
  storage = await import("../platform/storage.js");
  await storage.createOrganization({ id: org, name: "Media quality test" });
});

after(async () => {
  try { const { closeSqlStoresForTests } = await import("../platform/sql_store.js"); await closeSqlStoresForTests(); } catch {}
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
});

test("a quality of 1 or less is a fraction of 100", () => {
  assert.equal(mediaQuality(0.88, 82, 35, 98), 88);
  assert.equal(mediaQuality(0.9, 82, 35, 98), 90);
  assert.equal(mediaQuality(".92", 82, 35, 98), 92);
  assert.equal(mediaQuality(1, 82, 35, 98), 98);
  assert.equal(mediaQuality(0.2, 82, 35, 98), 35);
});

test("a percentage is kept, limited to the allowed range", () => {
  assert.equal(mediaQuality(88, 82, 35, 98), 88);
  assert.equal(mediaQuality(100, 82, 35, 98), 98);
  assert.equal(mediaQuality(10, 82, 35, 98), 35);
  assert.equal(mediaQuality(0, 82, 35, 98), 35);
});

test("a missing or unreadable quality is the default", () => {
  assert.equal(mediaQuality(undefined, 82, 35, 98), 82);
  assert.equal(mediaQuality(null, 82, 35, 98), 82);
  assert.equal(mediaQuality("", 78, 35, 95), 78);
  assert.equal(mediaQuality("high", 78, 35, 95), 78);
});

test("a photo uploaded with quality 0.88 gets its display rendition at 88", async () => {
  const sharp = (await import("sharp")).default;
  // Noise, so the encoder's quality shows in the size of the result.
  const width = 2600, height = 1800;
  const pixels = Buffer.alloc(width * height * 3);
  for (let index = 0; index < pixels.length; index += 1) pixels[index] = (index * 2654435761) >>> 24;
  const bytes = await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  const upload = (quality: unknown) => storage.storeMediaUpload(org, {
    ownerType: "organization", ownerId: org, slot: "photos", fileName: "roof.jpg", contentType: "image/jpeg", bytes,
    thumbnails: false, compression: { quality, max_width: 2400, max_height: 2400 }
  }) as Promise<any>;

  const asFraction = await upload(0.88);
  assert.equal(asFraction.processing.compression.quality, 88);
  assert.ok(asFraction.variants.display_2400, "the display rendition is made");

  const asPercent = await upload(88);
  assert.equal(asPercent.variants.display_2400.size_bytes, asFraction.variants.display_2400.size_bytes, "0.88 and 88 encode the same file");

  const lowest = await upload(35);
  assert.ok(asFraction.variants.display_2400.size_bytes > lowest.variants.display_2400.size_bytes, "and not the lowest quality's file");
});

// GP-262: the server cannot decode video, so a video got no thumbnail and every tile showed the browser's default
// <video> poster (a huge play icon on Android). The browser now sends a still of the first frame once.
test("a video gets its thumbnails once, from the first-frame still the browser sends", async () => {
  const { mediaNeedsVideoPoster, videoPosterBytes } = await import("../platform/media_variants.js");
  const sharp = (await import("sharp")).default;
  const video = await storage.storeMediaUpload(org, {
    ownerType: "organization", ownerId: org, slot: "photos", fileName: "walk.mp4", contentType: "video/mp4", bytes: Buffer.from("not really a video")
  }) as any;
  assert.equal(mediaNeedsVideoPoster(video), true);
  assert.equal(mediaNeedsVideoPoster({ content_type: "image/jpeg", variants: { original: { content_type: "image/jpeg" } } }), false, "only videos");

  assert.equal(videoPosterBytes("data:text/html;base64,PGh0bWw+"), null, "only images");
  assert.equal(videoPosterBytes("https://example.com/a.jpg"), null);
  const still = await sharp({ create: { width: 1280, height: 720, channels: 3, background: { r: 40, g: 90, b: 160 } } }).jpeg().toBuffer();
  const bytes = videoPosterBytes(`data:image/jpeg;base64,${still.toString("base64")}`);
  assert.ok(bytes);

  const first = await storage.saveMediaVideoPoster(org, video.id, bytes!) as any;
  assert.equal(first.created, true);
  assert.deepEqual(Object.keys(first.media.variants).filter((name) => name.startsWith("thumb_")).sort(), ["thumb_160", "thumb_320", "thumb_640"]);
  assert.equal(first.media.variants.thumb_320.content_type, "image/webp");
  assert.equal(first.media.variants.thumb_640.width, 640);
  assert.equal(first.media.variants.thumb_640.height, 360);
  const file = await storage.readMediaFile(org, video.id, "thumb_320");
  assert.equal((await sharp(file.bytes).metadata()).width, 320);

  const again = await storage.saveMediaVideoPoster(org, video.id, bytes!) as any;
  assert.equal(again.created, false, "a thumbnail is never rewritten: its URL is kept for a year");
  assert.equal(again.media.variants.thumb_320.size_bytes, first.media.variants.thumb_320.size_bytes);
});
