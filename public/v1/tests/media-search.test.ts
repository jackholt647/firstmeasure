/**
 * Photo search by content (docs/architecture/media-search.md): the indexer keeps one entry per media item of an
 * organization (a photo is embedded once; moving it to another project only updates its project), and search
 * answers for an organization or one project with only what this person may see in the Photos app.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { EmbedderUnavailableError, MEDIA_EMBEDDING_DIMENSIONS, normalizeVector, type EmbeddingImage, type MediaEmbedder } from "../media-search/embedder.js";
import { indexMediaTick, isSearchablePhoto, photoProjectId, resetIndexPauseForTests } from "../media-search/indexer.js";
import { MATCH_FLOOR, relevantMatches, searchPhotos } from "../media-search/search.js";
import { createMemoryMediaIndexStore } from "../media-search/store.js";

type Row = { organization_id: string; id: string; document: Record<string, unknown>; updated_at: string };

const CONCEPTS = ["dumpster", "ladder", "chimney", "gutter", "truck", "bird"];
/** A stand-in model: a photo's bytes name what it shows; text and photo of one thing land close together. */
function conceptVector(text: string) {
  const values = Array.from({ length: MEDIA_EMBEDDING_DIMENSIONS }, (_value, index) => 0.02 * Math.sin(index + text.length));
  CONCEPTS.forEach((concept, index) => { if (text.includes(concept)) values[index] = 1; });
  return normalizeVector(values);
}
function fakeEmbedder(model = "fake-embedding-1") {
  const calls = { images: 0, texts: 0 };
  const embedder: MediaEmbedder & { calls: typeof calls; down: boolean } = {
    model, calls, down: false,
    configured: () => true,
    async embedImages(images: EmbeddingImage[]) {
      if (embedder.down) throw new EmbedderUnavailableError("403 Permission denied", 403);
      calls.images += images.length;
      return images.map((image) => image.bytes.toString() === "broken" ? new Error("400 unreadable image") : conceptVector(image.bytes.toString()));
    },
    async embedText(text: string) { calls.texts += 1; return conceptVector(text); }
  };
  return embedder;
}

let clock = Date.parse("2026-11-25T12:00:00.000Z");
const stamp = () => new Date(clock += 1000).toISOString();
function photo(orgId: string, id: string, shows: string, owner: { type: string; id: string; slot?: string }, extra: Record<string, unknown> = {}): Row {
  return {
    organization_id: orgId, id, updated_at: stamp(),
    document: { id, owner: { slot: "photos", ...owner }, metadata: owner.type === "project" ? { project_id: owner.id } : {}, created_at: "2026-11-01T00:00:00.000Z",
      variants: { original: { path: "original/original.jpg", size_bytes: 1000, content_type: "image/jpeg" } }, shows, ...extra }
  };
}

function library() {
  const rows: Row[] = [
    photo("org_a", "m_dumpster", "dumpster", { type: "project", id: "p1" }),
    photo("org_a", "m_ladder", "ladder", { type: "project", id: "p1" }),
    photo("org_a", "m_chimney", "chimney", { type: "project", id: "p2" }),
    photo("org_a", "m_bird", "bird", { type: "organization", id: "org_a" }),
    photo("org_a", "m_logo", "truck", { type: "organization", id: "org_a", slot: "logo" }),
    { ...photo("org_a", "m_video", "truck", { type: "project", id: "p1" }), document: { ...photo("org_a", "m_video", "truck", { type: "project", id: "p1" }).document, variants: { original: { path: "v.mp4", content_type: "video/mp4" } } } },
    photo("org_b", "m_other_dumpster", "dumpster", { type: "project", id: "p9" })
  ];
  const read = async (orgId: string, mediaId: string) => {
    const row = rows.find((entry) => entry.organization_id === orgId && entry.id === mediaId)!;
    return { bytes: Buffer.from(String(row.document.shows)), contentType: "image/jpeg" };
  };
  return { rows, read, store: createMemoryMediaIndexStore(() => rows) };
}

test("which media is a searchable photo, and under which project", () => {
  assert.equal(isSearchablePhoto(photo("o", "a", "x", { type: "project", id: "p" }).document), true);
  assert.equal(isSearchablePhoto(photo("o", "a", "x", { type: "organization", id: "o" }).document), true);
  assert.equal(isSearchablePhoto(photo("o", "a", "x", { type: "organization", id: "o", slot: "logo" }).document), false);
  assert.equal(isSearchablePhoto(photo("o", "a", "x", { type: "user", id: "u" }).document), false);
  assert.equal(photoProjectId(photo("o", "a", "x", { type: "project", id: "p7" }).document), "p7");
  assert.equal(photoProjectId({ owner: { type: "organization", slot: "photos" }, metadata: { project_id: "p8" } }), "p8", "a paired Feed photo");
});

test("the indexer embeds each photo once, follows moves without embedding again, and re-embeds a new file", async () => {
  resetIndexPauseForTests();
  const { rows, read, store } = library();
  const embedder = fakeEmbedder();
  const first = await indexMediaTick({ store, embedder, read });
  assert.equal(first.state, "worked");
  assert.equal(embedder.calls.images, 5, "five photos; the logo and the video are not embedded");
  assert.equal(store.entries.get("org_a\u0000m_logo")?.status, "skipped");
  assert.equal(store.entries.get("org_a\u0000m_video")?.status, "skipped");
  assert.equal(store.entries.get("org_a\u0000m_dumpster")?.status, "indexed");

  // Nothing changed: nothing is embedded again.
  assert.equal((await indexMediaTick({ store, embedder, read })).state, "idle");
  assert.equal(embedder.calls.images, 5);

  // A move to another project (and a tag) changes the row's project only.
  const moved = rows.find((row) => row.id === "m_ladder")!;
  moved.document = { ...moved.document, owner: { type: "project", id: "p2", slot: "photos" }, metadata: { project_id: "p2" }, tags: ["roof"] };
  moved.updated_at = stamp();
  await indexMediaTick({ store, embedder, read });
  assert.equal(embedder.calls.images, 5, "a move is not embedded again");
  assert.equal(store.entries.get("org_a\u0000m_ladder")?.project_id, "p2");

  // A new file under the same id is.
  const replaced = rows.find((row) => row.id === "m_bird")!;
  replaced.document = { ...replaced.document, shows: "gutter", variants: { original: { path: "original/original.jpg", size_bytes: 2222, content_type: "image/jpeg" } } };
  replaced.updated_at = stamp();
  await indexMediaTick({ store, embedder, read });
  assert.equal(embedder.calls.images, 6);
  const nearest = await store.nearest("org_a", embedder.model, conceptVector("gutter"), { limit: 1 });
  assert.equal(nearest[0]?.media_id, "m_bird");

  // A new model re-embeds everything once.
  const next = fakeEmbedder("fake-embedding-2");
  await indexMediaTick({ store, embedder: next, read });
  assert.equal(next.calls.images, 5);
});

test("a write that commits late (an earlier updated_at than the cursor) is still indexed", async () => {
  resetIndexPauseForTests();
  const { rows, read, store } = library();
  const embedder = fakeEmbedder();
  await indexMediaTick({ store, embedder, read });
  const late = photo("org_a", "m_late", "truck", { type: "project", id: "p1" });
  late.updated_at = new Date(clock - 60_000).toISOString();
  rows.push(late);
  await indexMediaTick({ store, embedder, read });
  assert.equal(store.entries.get("org_a\u0000m_late")?.status, "indexed");
});

test("a provider outage saves nothing and pauses; one bad photo is retried later", async () => {
  resetIndexPauseForTests();
  const { rows, read, store } = library();
  const embedder = fakeEmbedder();
  embedder.down = true;
  const down = await indexMediaTick({ store, embedder, read });
  assert.equal(down.state, "provider_unavailable");
  assert.equal(store.entries.size, 0, "nothing is marked failed while the provider is down");
  assert.equal((await indexMediaTick({ store, embedder, read })).state, "paused", "the next ticks wait");
  embedder.down = false;
  resetIndexPauseForTests();
  rows.push({ ...photo("org_a", "m_broken", "broken", { type: "project", id: "p1" }) });
  const up = await indexMediaTick({ store, embedder, read });
  assert.equal(up.state, "worked");
  assert.equal(store.entries.get("org_a\u0000m_dumpster")?.status, "indexed");
  const broken = store.entries.get("org_a\u0000m_broken")!;
  assert.equal(broken.status, "failed");
  assert.equal(broken.attempts, 1);
  assert.ok(Date.parse(broken.next_attempt_at!) > Date.now(), "retried later, not on every tick");
});

function access(options: { trashed?: string[]; hidden?: string[]; assigned?: string[] } = {}) {
  const projects: Record<string, Record<string, unknown>> = {
    p1: { title: "Bluewater roof", address: "12 Bluewater Lane", photos: [{ id: "m_dumpster", label: "IMG_1.jpg" }, { id: "m_ladder" }] },
    p2: { title: "Hill house", photos: [{ id: "m_chimney" }, { id: "m_ladder" }] }
  };
  for (const id of options.trashed || []) for (const project of Object.values(projects)) for (const entry of project.photos as Array<Record<string, unknown>>) if (entry.id === id) entry.in_trash = true;
  return {
    async checkMedia(_ctx: unknown, mediaId: string) { if ((options.hidden || []).includes(mediaId)) throw new Error("not available"); },
    async readProject(_ctx: unknown, projectId: string) { const project = projects[projectId]; if (!project) throw new Error("404"); return project; },
    async readMedia(_orgId: string, mediaId: string) { return { id: mediaId, file_name: `${mediaId}.jpg`, metadata: {} }; },
    async assignedProjectIds() { return options.assigned ? new Set(options.assigned) : null; }
  };
}
const ctx = { orgId: "org_a", userId: "user_1" } as never;

test("search finds photos by what they show, across the organization or in one project, only where visible", async () => {
  resetIndexPauseForTests();
  const { read, store } = library();
  const embedder = fakeEmbedder();
  await indexMediaTick({ store, embedder, read });

  const org = await searchPhotos(ctx, { query: "Dumpster" }, { store, embedder, access: access() });
  assert.equal(org.available, true);
  assert.deepEqual(org.results.map((result) => result.media_id), ["m_dumpster"], "never another organization's photo");
  assert.equal(org.results[0]!.project_title, "Bluewater roof");
  assert.equal(org.results[0]!.title, "IMG_1.jpg");
  assert.match(org.results[0]!.thumb_url, /\/media\/m_dumpster\/file\?variant=thumb_320$/);

  const bird = await searchPhotos(ctx, { query: "a bird on the roof" }, { store, embedder, access: access() });
  assert.deepEqual(bird.results.map((result) => [result.media_id, result.project_id]), [["m_bird", ""]], "an unpaired photo");

  const inProject = await searchPhotos(ctx, { query: "chimney", projectId: "p1" }, { store, embedder, access: access() });
  assert.deepEqual(inProject.results, [], "the chimney is in another project");
  const inOther = await searchPhotos(ctx, { query: "chimney", projectId: "p2" }, { store, embedder, access: access() });
  assert.deepEqual(inOther.results.map((result) => result.media_id), ["m_chimney"]);

  assert.deepEqual((await searchPhotos(ctx, { query: "dumpster" }, { store, embedder, access: access({ trashed: ["m_dumpster"] }) })).results, [], "trashed");
  assert.deepEqual((await searchPhotos(ctx, { query: "dumpster" }, { store, embedder, access: access({ hidden: ["m_dumpster"] }) })).results, [], "not visible to this person");
  assert.deepEqual((await searchPhotos(ctx, { query: "dumpster" }, { store, embedder, access: access({ assigned: ["p2"] }) })).results, [], "outside their assigned projects");
  assert.deepEqual((await searchPhotos(ctx, { query: "bird" }, { store, embedder, access: access({ assigned: ["p1"] }) })).results, [], "unpaired photos need every project");
  await assert.rejects(searchPhotos(ctx, { query: "dumpster", projectId: "nope" }, { store, embedder, access: access() }));

  // The words are embedded once however often they are searched.
  const before = embedder.calls.texts;
  await searchPhotos(ctx, { query: "dumpster " }, { store, embedder, access: access() });
  assert.equal(embedder.calls.texts, before);
});

test("search says why it cannot run instead of failing", async () => {
  const { store } = library();
  const unconfigured = { ...fakeEmbedder(), configured: () => false };
  assert.equal((await searchPhotos(ctx, { query: "dumpster" }, { store, embedder: unconfigured, access: access() })).reason, "not_configured");
  const unavailable = { ...store, ready: async () => false };
  assert.equal((await searchPhotos(ctx, { query: "dumpster" }, { store: unavailable, embedder: fakeEmbedder(), access: access() })).reason, "unavailable");
  await assert.rejects(searchPhotos(ctx, { query: "d" }, { store, embedder: fakeEmbedder(), access: access() }), /two letters/);
});

test("a match clears the floor and is near the best one", () => {
  const rows = [{ score: 0.44 }, { score: 0.41 }, { score: 0.35 }, { score: MATCH_FLOOR - 0.01 }];
  assert.deepEqual(relevantMatches(rows).map((row) => row.score), [0.44, 0.41]);
  assert.deepEqual(relevantMatches([{ score: 0.28 }, { score: 0.27 }]), [], "nothing looks like the words");
});

test("an exact visual keyword rescues a detail below the similarity cutoff, subject to the same access checks", async () => {
  resetIndexPauseForTests();
  const { rows, read, store } = library();
  const embedder = fakeEmbedder("keyword-test");
  embedder.embedText = async () => conceptVector("truck"); // Deliberately unrelated to every indexed photo.
  await indexMediaTick({ store, embedder, read });
  const find = (scope = access(), projectId = "p1") => searchPhotos(ctx, { query:"Window", projectId }, { store, embedder, access:scope });
  assert.deepEqual((await find()).results, []);
  // Descriptions arrive after the vector. No re-embedding needed.
  rows[0]!.document.metadata = { project_id:"p1", ai_keywords:["window"] };
  rows[1]!.document.metadata = { project_id:"p1", ai_keywords:["window trim"] };
  assert.deepEqual((await find()).results.map(r => r.media_id), ["m_dumpster"]);
  assert.deepEqual((await find(access(), "")).results.map(r => r.media_id), ["m_dumpster"]);
  assert.deepEqual((await find(access(), "p2")).results, []);
  assert.deepEqual((await find(access({ hidden:["m_dumpster"] }))).results, []);
  assert.deepEqual((await find(access({ trashed:["m_dumpster"] }))).results, []);
});
