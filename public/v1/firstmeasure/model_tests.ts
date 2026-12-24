/**
 * Model tests: blind attempts at drawing a property's roof, run side by side for comparison (measure/internal/model_tests).
 *
 * An attempt reads the project's stored pictures and writes only here, never to the project, its status or the queues. What
 * can be run (approaches, models) comes from the drafting pipeline in `measure/internal/.auto_draft/`, so new ones ship with
 * the measure editor and need nothing here. See docs/architecture/auto-draft.md.
 */
import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";

import { deleteInternalDocument, listInternalDocuments, readInternalDocument, saveInternalDocument } from "../internal/storage.js";
import { readAppleKeyStore } from "./apple.js";
import { anthropicKey, autoDraftReady, loadPipeline, noteUsage } from "./auto_draft.js";
import { shouldRunFirstMeasureBackgroundProcessor } from "./background_role.js";
import { conflict, FirstMeasureError } from "./errors.js";
import { acquireFirstMeasureLock } from "./locks.js";
import { readAppMetadata, readArtifact, readManifest } from "./storage.js";

type Json = Record<string, unknown>;
const RUNS = "model_test_runs", DRAWINGS = "model_test_drawings", OPEN = "model_test_open", NOTES = "model_test_notes", HOUSES = "model_test_houses", STATE = "model_test_state", SHOTS = "model_test_shots", VIEWS = "model_test_views", ANSWERS = "model_test_answers";
const BEAT_MS = 20_000, SILENT_MS = 90_000, MAX_CRASHES = 3, MAX_STARTS = 15, MAX_AT_ONCE = 20;

const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? "").trim();
const now = () => new Date().toISOString();
const bad = (message: string) => new FirstMeasureError("invalid_model_test", 400, message);
const all = async (collection: string) => (await listInternalDocuments(collection)).map((d) => record(d.data));
const one = async (collection: string, id: string) => record((await readInternalDocument(collection, id))?.data);
const patchRun = (id: string, patch: Json) => saveInternalDocument(RUNS, id, { data: { ...patch, updated_at: now() } });

/** The outlines of a drawing's faces in a 100-wide box, for a small picture of it. */
const SKETCH_V = 2; // raise it when sketches change: older ones are drawn again the next time the page asks
export function sketchOf(geometry: unknown) {
  const g = record(geometry), points = list(g.points).map(record), faces = list(g.manualFaces).map(record).filter((f) => list(f.pointIndices).length > 2);
  const used = faces.flatMap((f) => list(f.pointIndices).map((i) => points[Number(i)])).filter(Boolean) as Json[]; if (!used.length) return null;
  const xs = used.map((p) => Number(p.x)), ys = used.map((p) => Number(p.y)), x0 = Math.min(...xs), y0 = Math.min(...ys), boxed = new Set(list(g.connections).map(record).filter((c) => /chimney|skylight/.test(text(c.type))).flatMap((c) => [Number(c.startIdx), Number(c.endIdx)])), k = 100 / (Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0) || 1), n = (v: number) => Math.round(v * 10) / 10;
  const ring = (ids: unknown) => list(ids).map((i) => { const p = points[Number(i)]; return p ? `${n((Number(p.x) - x0) * k)},${n((Number(p.y) - y0) * k)}` : ""; }).join(" ");
  // A lower roof can show through a hole in a higher one, so real holes are kept; chimneys and skylights are not holes in the roof.
  const holes = (f: Json) => list(f.holeIndices).filter((h) => list(h).length > 2 && !list(h).every((i) => boxed.has(Number(i)))).map(ring);
  return { v: SKETCH_V, w: n((Math.max(...xs) - x0) * k), h: n((Math.max(...ys) - y0) * k), faces: faces.map((f) => [Number(f.layer) || 1, ring(f.pointIndices), ...holes(f)]).sort((a, b) => Number(a[0]) - Number(b[0])) };
}

/** What each paid answer cost, without the long lists of remarks. */
const calls = (turns: unknown) => list(turns).map(record).map((t) => { const u = record(t.usage), n = (k: string) => Number(u[k]) || 0; return { model: t.model, check: t.check || null, verdict: t.verdict, kept: t.kept, problem: t.problem, cost: t.cost, ms: t.ms, tokens_in: n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens"), tokens_cached: n("cache_read_input_tokens"), tokens_out: n("output_tokens") }; });
const seconds = (r: Json) => r.finished_at && r.started_at ? Math.round((Date.parse(text(r.finished_at)) - Date.parse(text(r.started_at))) / 1000) : null;
const brief = ({ turns, ...run }: Json): Json => ({ ...run, calls: calls(turns), seconds: seconds(run) });

/** Every property drafted by software so far, plus any added by hand. The first draft is the one its order got. */
async function houses(): Promise<Json[]> {
  const drafts = await all("auto_drafts"), added = await all(HOUSES), seen = new Set(drafts.map((d) => text(d.project_id)));
  const every: Json[] = [...drafts.map((d) => ({ project_id: d.project_id, address: d.address, added_at: d.requested_at, first: { id: `first-${text(d.project_id)}`, status: d.status, reason: d.reason, cost_usd: d.cost_usd, quality: d.quality, config: d.config, calls: calls(d.turns), seconds: seconds(d), finished_at: d.finished_at } })), ...added.filter((h) => !seen.has(text(h.project_id))).map((h) => ({ ...h, first: null }))]
  return every.sort((a, b) => text(b.added_at).localeCompare(text(a.added_at)));
}

const cleanTags = (value: unknown) => [...new Set(list(value).map((t) => text(t).replace(/\s+/g, " ").slice(0, 60)).filter(Boolean))].slice(0, 40);

/** A finished drawing by the name the page uses: an attempt's id, or first-<project> for the order's own draft as it is now. */
async function drawingOf(projectId: string, id: string) {
  if (id === `first-${projectId}`) {
    const saved = await one("auto_drafts", projectId), metadata = record(await readAppMetadata(projectId).catch(() => null)); if (!record(metadata.geometry).points) return null;
    return { id, label: "the order's own draft", answer: saved.answer ?? null, view_px: saved.view_px ?? null, metadata: { imageWidth: metadata.imageWidth, imageHeight: metadata.imageHeight, imageMetersPerPx: metadata.imageMetersPerPx, ...(Number(metadata.viewRotation) ? { viewRotation: metadata.viewRotation } : {}), geometry: metadata.geometry } }; // turned as whoever drew it left it
  }
  const run = await one(RUNS, id), drawing = await one(DRAWINGS, id); if (run.project_id !== projectId || !drawing.metadata) return null;
  return { id, label: `drawing #${Number(run.n)}`, answer: drawing.answer ?? null, view_px: record(run.config).view_px ?? null, metadata: drawing.metadata };
}

const byTime = (a: Json, b: Json) => text(a.created_at).localeCompare(text(b.created_at)), sameSet = (a: unknown[], b: unknown[]) => [...a].sort().join() === [...b].sort().join();

/** Everything said before a follow-up, oldest first: the conversations and fixes its drawing came from, then its own conversation. */
export async function saidBefore(follow: Json, depth = 0): Promise<Json[]> {
  const parents = list(follow.parents).map(text), from = parents.length === 1 && depth < 12 ? await one(RUNS, parents[0]!) : {}, steps: Json[] = [];
  const step = (r: Json, kind: string) => { const f = record(r.follow); return { kind, parents: f.parents, text: f.text, notes: f.notes, reply: r.reply, marks: r.marks }; };
  if (from.follow) steps.push(...await saidBefore(record(from.follow), depth + 1), step(from, "fix"));
  for (const id of list(follow.turns)) { const r = await one(RUNS, text(id)); if (r.follow) steps.push(step(r, "ask")); }
  return steps;
}
const withShots = (notes: unknown) => Promise.all(list(notes).map(record).map(async (n) => { const shot = await one(SHOTS, text(n.shot)); return { ...n, image: shot.image, type: shot.type }; }));

/** What a follow-up works from: which drawings, the screenshots with their words, and a message about the whole. */
async function cleanFollow(projectId: string, value: Json) {
  const parents = [...new Set(list(value.parents).map(text).filter(Boolean))]; if (!parents.length || parents.length > 6) throw bad("Pick between 1 and 6 drawings to work from.");
  for (const id of parents) if (!await drawingOf(projectId, id)) throw bad("One of those has no drawing to work from.");
  const notes: Json[] = []; if (list(value.notes).length > 20) throw bad("20 screenshots is the most.");
  for (const n of list(value.notes).map(record)) {
    const shot = await one(SHOTS, text(n.shot)); if (shot.project_id !== projectId || !parents.includes(text(n.parent))) throw bad("One of the screenshots is missing. Take it again.");
    const area = list(n.area).map((v) => Math.round(Number(v))); notes.push({ shot: shot.id, parent: text(n.parent), view: text(n.view).slice(0, 120), area: area.length === 4 && area.every(Number.isFinite) ? area : null, text: String(n.text ?? "").slice(0, 4000) });
  }
  const message = String(value.text ?? "").slice(0, 10_000); if (!message.trim() && !notes.some((n) => text(n.text))) throw bad("Say what should change.");
  const talk = text(value.talk), said = talk ? (await all(RUNS)).filter((r) => r.kind === "ask" && record(r.follow).talk === talk).sort(byTime) : []; if (talk && (!said.length || said.some((r) => r.project_id !== projectId || !sameSet(list(record(r.follow).parents), parents)))) throw bad("That conversation is about something else.");
  if (said.some((r) => !r.finished_at)) throw conflict("model_test_answering", "It is still answering. Wait for that first.");
  return { parents, notes, text: message, ...(talk ? { talk } : {}), turns: said.filter((r) => r.status === "done").map((r) => r.id) }; // which answers it knows, so later ones never change what it was told
}

/** Lines up `count` attempts for each choice. Each is numbered within its property, so "#4" always means the same one. */
export async function addRuns(projectId: string, choices: Json[], count: number, followed: Json | null = null) {
  if (!choices.length || !(count >= 1) || choices.length * count > MAX_AT_ONCE) throw bad(`Pick between 1 and ${MAX_AT_ONCE} attempts at a time.`);
  const manifest = await readManifest(projectId), offered = record(await one(STATE, "options")), known = (group: string, id: unknown) => list(offered[group]).some((x) => record(x).id === id), kindOf = (id: unknown) => record(list(offered.approaches).find((x) => record(x).id === id)).kind;
  const clean = choices.map((c) => {
    if (!known("approaches", c.approach) || !known("models", c.model) || (c.check_model && !known("models", c.check_model))) throw bad("That approach or model is not available on this server.");
    const kind = kindOf(c.approach); if ((kind === "fix" || kind === "ask") !== Boolean(followed)) throw bad(followed ? "That approach cannot follow up on a drawing." : "That approach needs a drawing to work from.");
    if (c.effort && !list(offered.efforts).includes(c.effort)) throw bad("That thinking level does not exist.");
    const extra = record(c.extra); if (JSON.stringify(extra).length > 4000) throw bad("Those extra settings are too long.");
    return { approach: c.approach, model: c.model, ...(c.check_model ? { check_model: c.check_model } : {}), ...(c.effort ? { effort: c.effort } : {}), ...(Object.keys(extra).length ? { extra } : {}) };
  });
  const ask = clean.some((c) => kindOf(c.approach) === "ask"); if (ask && (clean.length > 1 || count > 1)) throw bad("Ask one model at a time.");
  const release = await acquireFirstMeasureLock(`model_test_add:${projectId}`, { ttlMs: 30_000, waitMs: 20_000 });
  try {
    const follow: Json | null = followed ? await cleanFollow(projectId, followed) : null;
    if (ask) { // a question has no number: only drawings do
      const id = randomBytes(8).toString("hex"), run = { id, kind: "ask", project_id: projectId, address: manifest.address, choice: clean[0], follow: { ...follow, talk: follow!.talk || id }, status: "waiting", starts: 0, turns: [], cost_usd: 0, created_at: now() };
      await saveInternalDocument(RUNS, id, { data: run }); await saveInternalDocument(OPEN, id, { data: { id, kind: "ask", created_at: run.created_at } }); return [brief(run)];
    }
    let n = Math.max(0, ...(await all(RUNS)).filter((r) => r.project_id === projectId).map((r) => Number(r.n) || 0)); const made: Json[] = [];
    for (const choice of clean) for (let i = 0; i < count; i++) {
      const id = randomBytes(8).toString("hex"), run = { id, project_id: projectId, address: manifest.address, n: ++n, choice, ...(follow ? { follow } : {}), status: "waiting", starts: 0, turns: [], cost_usd: 0, created_at: now() };
      await saveInternalDocument(RUNS, id, { data: run }); await saveInternalDocument(OPEN, id, { data: { id, created_at: run.created_at, n } }); made.push(run);
    }
    return made.map(brief);
  } finally { await release().catch(() => null); }
}

/** Paid answers of an unfinished attempt, so one cut off by a restart carries on from them instead of paying again. */
const answerKey = (id: string, key: string) => `${id}-${key.replace(/[^\w-]/g, "")}`;
const forgetAnswers = async (id: string) => { for (const d of await all(ANSWERS)) if (d.run === id) await deleteInternalDocument(ANSWERS, answerKey(id, text(d.key))); };
async function finish(id: string, patch: Json, keepAnswers = false) { await patchRun(id, { ...patch, finished_at: now() }); await deleteInternalDocument(OPEN, id); if (!keepAnswers) await forgetAnswers(id).catch(() => null); }

/** The worker is stopping, usually for a release: its attempts go back in line at once, and this does not count against them. */
const parkings = new WeakMap<Set<string>, Promise<void>>(), ending = new Set<string>();
export function parkModelTests(running: Set<string>) {
  const under = parkings.get(running); if (under) return under;
  const parking = Promise.all([...running].filter((id) => !id.startsWith("views-") && !ending.has(id)).map((id) => patchRun(id, { status: "waiting", cut_off: true, beat_at: null }).catch(() => null))).then(() => undefined);
  parkings.set(running, parking); return parking;
}

/** Runs a failed or stopped attempt again under its own number, with the same settings, notes and screenshots. What it cost before stays on it. */
export async function retryRun(id: string) {
  const release = await acquireFirstMeasureLock(`model_test:${id}`, { ttlMs: 30_000, waitMs: 5_000 });
  try {
    const run = await one(RUNS, id); if (!run.id) throw new FirstMeasureError("model_test_not_found", 404, "There is no such attempt.");
    if (!["failed", "stopped"].includes(text(run.status))) throw conflict("model_test_not_failed", "Only an attempt that failed or was stopped can be tried again.");
    await patchRun(id, { status: "waiting", starts: 0, crashes: 0, cut_off: false, reason: null, started_at: null, beat_at: null, finished_at: null, retries: Number(run.retries || 0) + 1 });
    await saveInternalDocument(OPEN, id, { data: { id, created_at: run.created_at, ...(run.kind ? { kind: run.kind } : { n: run.n }) } }); return brief(await one(RUNS, id));
  } finally { await release().catch(() => null); }
}

const modules = () => { const file = (name: string) => import.meta.resolve(name); return { sharp: file("sharp"), geotiff: file("geotiff"), playwright: file("playwright-core") }; };
const reader = (projectId: string) => async (name: string) => { try { return Buffer.from((await readArtifact(projectId, name)).content); } catch { return null; } };

/** The pictures for the fix window, made once per property by the worker, which has everything that takes. */
async function makeViews(projectId: string) {
  try {
    const { pipeline } = await loadPipeline() as unknown as { pipeline: { makeTestViews: (save: (p: Json) => Promise<void>, deps: Json) => Promise<unknown> } }, [manifest, apple] = await Promise.all([readManifest(projectId), readAppleKeyStore().catch(() => null)]); let made: Json = {};
    await pipeline.makeTestViews(async (patch) => { made = { ...made, ...patch }; }, {
      functions: { read: reader(projectId), saveView: async (name: string, jpeg: Uint8Array) => { await saveInternalDocument(VIEWS, `${projectId}-${name}`, { data: { image: Buffer.from(jpeg).toString("base64") } }); } },
      data: { manifest: JSON.parse(JSON.stringify(manifest)), apiKey: "", apple: apple ? { key: apple.key, tile_version: apple.tile_version } : null, modules: modules() }
    });
    await saveInternalDocument(VIEWS, projectId, { data: { ...made, status: "ready", made_at: now() } });
  } catch (error) { await saveInternalDocument(VIEWS, projectId, { data: { status: "failed", reason: text((error as Error)?.message || error).replace(/accessKey=[^&\s]+/g, "***").slice(0, 300), made_at: now() } }); } finally { await deleteInternalDocument(OPEN, `views-${projectId}`); }
}

async function runOne(id: string, running: Set<string>) {
  const end = async (patch: Json) => { ending.add(id); try { await parkings.get(running); await finish(id, patch); } finally { ending.delete(id); } };
  const run = await one(RUNS, id), projectId = text(run.project_id), beat = setInterval(() => { void patchRun(id, { beat_at: now() }).catch(() => null); }, BEAT_MS); beat.unref();
  try {
    const { pipeline, version } = await loadPipeline() as unknown as { version: string; pipeline: { runModelTest: (r: Json, save: (p: Json) => Promise<void>, deps: Json) => Promise<unknown> } };
    await patchRun(id, { version }); // which edition of the prompts and settings drew it
    const [manifest, apple] = await Promise.all([readManifest(projectId), readAppleKeyStore().catch(() => null)]), asked = record(run.follow);
    const earlier = async () => { const before = await Promise.all((await saidBefore(asked)).map(async (s) => ({ ...s, notes: await withShots(s.notes) }))), ids = [...new Set(before.flatMap((s) => list(record(s).parents).map(text)))]; return { before, drawings: (await Promise.all(ids.map((d) => drawingOf(projectId, d)))).filter(Boolean) }; };
    const follow = run.follow ? { text: asked.text, parents: await Promise.all(list(asked.parents).map(async (p) => { const d = await drawingOf(projectId, text(p)); if (!d) throw new Error("A drawing this follows up on is gone."); return d; })), notes: await withShots(asked.notes), ...await earlier() } : null;
    await pipeline.runModelTest(run, async (patch) => { await patchRun(id, patch); }, {
      functions: {
        read: reader(projectId),
        saveDrawing: async (drawing: Json) => { await saveInternalDocument(DRAWINGS, id, { data: { ...drawing, id, project_id: projectId } }); await patchRun(id, { sketch: sketchOf(record(drawing.metadata).geometry) }); },
        recall: async (key: string) => (await one(ANSWERS, answerKey(id, key))).message ?? null,
        remember: async (key: string, message: string) => { await saveInternalDocument(ANSWERS, answerKey(id, key), { data: { run: id, key, message, created_at: now() } }); },
        onUsage: (turn: Json) => noteUsage(turn, text(record(manifest.organization_ref).id), "model_test")
      },
      data: { manifest: JSON.parse(JSON.stringify(manifest)), apiKey: await anthropicKey(), apple: apple ? { key: apple.key, tile_version: apple.tile_version } : null, modules: modules(), ...(follow ? { follow: JSON.parse(JSON.stringify(follow)) } : {}) }
    });
    await end({ status: "done", reason: null });
  } catch (error) {
    await end({ status: "failed", reason: text((error as Error)?.message || error).replace(/accessKey=[^&\s]+|sk-ant-[\w-]+/g, "***").slice(0, 400) });
  } finally { clearInterval(beat); }
}

/** One pass over the open attempts. Exported for tests. */
export async function tickModelTests(running: Set<string>, limit: number) {
  const waiting = await all(OPEN);
  for (const v of waiting) { const key = text(v.id); if (v.kind !== "views" || running.has(key)) continue; running.add(key); void makeViews(text(v.project_id)).catch((error) => console.warn("[model-test]", key, text((error as Error)?.message || error).slice(0, 200))).finally(() => running.delete(key)); }
  const full = (item: Json = {}) => [...running].filter((id) => !id.startsWith("views-")).length >= limit + (item.kind === "ask" ? 3 : 0); // someone is waiting for pictures and answers, so pictures never queue and questions have room of their own
  const open = waiting.filter((v) => v.kind !== "views").sort((a, b) => Number(b.kind === "ask") - Number(a.kind === "ask") || byTime(a, b) || Number(a.n) - Number(b.n)).filter((v) => !full(v)); if (!open.length) return;
  const ready = await autoDraftReady();
  for (const item of open) {
    const id = text(item.id); if (parkings.has(running)) return; if (!id || running.has(id) || full(item)) continue;
    const release = await acquireFirstMeasureLock(`model_test:${id}`, { ttlMs: 30_000, waitMs: 0 }).catch(() => null); if (!release) continue;
    try {
      const run = await one(RUNS, id); if (!run.id || run.finished_at) { await deleteInternalDocument(OPEN, id); continue; }
      if (!ready) { await finish(id, { status: "failed", reason: "This server has no Anthropic key." }); continue; }
      if (run.status === "running" && Date.now() - Date.parse(text(run.beat_at)) < SILENT_MS) continue; // another worker has it
      // Silence without being put back in line means the server died, perhaps from this very attempt, so that counts for more.
      const starts = Number(run.starts || 0) + 1, crashes = Number(run.crashes || 0) + (run.status === "running" ? 1 : 0);
      if (crashes >= MAX_CRASHES || starts > MAX_STARTS) { await finish(id, { status: "failed", reason: crashes >= MAX_CRASHES ? `The server stopped unexpectedly during ${crashes} tries.` : `The server restarted during ${MAX_STARTS} tries.` }, true); continue; }
      await patchRun(id, { status: "running", starts, crashes, cut_off: false, started_at: now(), beat_at: now() }); running.add(id);
    } finally { await release().catch(() => null); }
    void runOne(id, running).catch((error) => console.warn("[model-test]", id, text((error as Error)?.message || error).slice(0, 200))).finally(() => running.delete(id));
  }
}

/** Attempts keep a small sketch of their drawing. Ones made by an older version of `sketchOf` are made again. */
export async function redrawSketches() {
  await Promise.all((await all(RUNS)).filter((r) => r.sketch && record(r.sketch).v !== SKETCH_V).map(async (r) => { const sketch = sketchOf(record((await one(DRAWINGS, text(r.id))).metadata).geometry); await patchRun(text(r.id), { sketch: sketch ?? { ...record(r.sketch), v: SKETCH_V } }); }));
}

export function startModelTests(app: FastifyInstance) {
  // `?runs=1` leaves out the properties, for a page that is only waiting for attempts.
  app.get("/admin/model-tests", async (request) => {
    await redrawSketches();
    const only = record(request.query).runs === "1", [runs, notes, options, places] = await Promise.all([all(RUNS), all(NOTES), one(STATE, "options"), only ? null : houses()]);
    return { ok: true, runs: runs.map(brief).sort((a, b) => text((a as Json).created_at).localeCompare(text((b as Json).created_at))), notes, options, ...(places ? { houses: places } : {}) };
  });
  app.post("/admin/model-tests/runs", async (request) => {
    const body = record(request.body), projectId = text(body.project_id); if (!projectId) throw bad("Pick a property first.");
    return { ok: true, runs: await addRuns(projectId, list(body.choices).map(record), Math.floor(Number(body.count) || 1), body.follow ? record(body.follow) : null) };
  });
  // Everything about one attempt, its drawing included: what the editor opens, and what to read when looking into it.
  app.get("/admin/model-tests/runs/:id", async (request) => {
    const id = text(record(request.params).id), run = await one(RUNS, id); if (!run.id) throw new FirstMeasureError("model_test_not_found", 404, "There is no such attempt.");
    return { ok: true, run, note: await one(NOTES, `run-${id}`), drawing: await one(DRAWINGS, id) };
  });
  app.post("/admin/model-tests/runs/:id/stop", async (request) => {
    const id = text(record(request.params).id), release = await acquireFirstMeasureLock(`model_test:${id}`, { ttlMs: 30_000, waitMs: 5_000 });
    try { if ((await one(RUNS, id)).status !== "waiting") throw conflict("model_test_started", "It has already started."); await finish(id, { status: "stopped", reason: null }); return { ok: true }; } finally { await release().catch(() => null); }
  });
  app.post("/admin/model-tests/runs/:id/retry", async (request) => ({ ok: true, run: await retryRun(text(record(request.params).id)) }));
  app.post("/admin/model-tests/houses", async (request) => {
    const body = record(request.body), manifest = await readManifest(text(body.project_id)), projectId = text(manifest.id) || text(body.project_id);
    await saveInternalDocument(HOUSES, projectId, { data: { project_id: projectId, address: manifest.address, added_at: now() } }); return { ok: true, project_id: projectId };
  });
  app.get("/admin/model-tests/houses/:id/sketch", async (request) => { const id = text(record(request.params).id), drawing = await drawingOf(id, `first-${id}`); return { ok: true, sketch: sketchOf(record(drawing?.metadata).geometry), drawing: drawing ? { metadata: drawing.metadata } : null }; });
  // The fix window's pictures. The first ask lines them up; the page asks again until they are ready. `?again=1` retries after a failure.
  app.get("/admin/model-tests/houses/:id/views", async (request) => {
    const id = text(record(request.params).id), made = await one(VIEWS, id); if (made.status === "ready" || (made.status === "failed" && record(request.query).again !== "1")) return { ok: true, views: made };
    await readManifest(id); if (!(await one(OPEN, `views-${id}`)).id) { if (made.status) await saveInternalDocument(VIEWS, id, { data: { status: "making" } }); await saveInternalDocument(OPEN, `views-${id}`, { data: { id: `views-${id}`, kind: "views", project_id: id, created_at: now() } }); }
    return { ok: true, views: { status: "making" } };
  });
  const picture = (reply: FastifyReply, image: unknown, type: string) => { if (!image) throw new FirstMeasureError("model_test_not_found", 404, "There is no such picture."); return reply.header("cache-control", "private, max-age=86400").header("x-content-type-options", "nosniff").type(type).send(Buffer.from(String(image), "base64")); };
  app.get("/admin/model-tests/houses/:id/views/:layer", async (request, reply) => { const p = record(request.params); return picture(reply, (await one(VIEWS, `${text(p.id)}-${text(p.layer)}`)).image, "image/jpeg"); });
  app.post("/admin/model-tests/shots", { bodyLimit: 6 * 1024 * 1024 }, async (request) => {
    const body = record(request.body), projectId = text(body.project_id), found = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image ?? "")); if (!projectId || !found) throw bad("That screenshot could not be read.");
    const bytes = Buffer.from(found[2]!, "base64"), jpeg = bytes[0] === 0xff && bytes[1] === 0xd8, png = bytes[0] === 0x89 && bytes[1] === 0x50; if (bytes.length > 4_000_000 || !(found[1] === "image/png" ? png : jpeg)) throw bad("That screenshot could not be read.");
    await readManifest(projectId); const id = randomBytes(8).toString("hex"); await saveInternalDocument(SHOTS, id, { data: { id, project_id: projectId, type: found[1], image: found[2], created_at: now() } }); return { ok: true, id };
  });
  app.get("/admin/model-tests/shots/:id", async (request, reply) => { const shot = await one(SHOTS, text(record(request.params).id)); return picture(reply, shot.image, shot.type === "image/png" ? "image/png" : "image/jpeg"); });
  // Notes on a property (house-<project>), an attempt (run-<id>) or the order's own draft (first-<project>). Only what is sent changes.
  app.post("/admin/model-tests/notes", async (request) => {
    const body = record(request.body), target = text(body.target); if (!/^(house|run|first)-[a-z0-9_-]{8,80}$/.test(target)) throw bad("That note has nowhere to go.");
    const patch: Json = { target, updated_at: now() };
    if ("note" in body) patch.note = String(body.note ?? "").slice(0, 10_000); if ("tags" in body) patch.tags = cleanTags(body.tags);
    if ("verdict" in body) { if (!["right", "wrong", "mixed", null].includes(body.verdict as string | null)) throw bad("A verdict is right, wrong or mixed."); patch.verdict = body.verdict; }
    if ("facts" in body) patch.facts = record(body.facts); // known answers to compare with, such as how many faces a person drew
    await saveInternalDocument(NOTES, target, { data: patch }); return { ok: true, note: await one(NOTES, target) };
  });

  if (!shouldRunFirstMeasureBackgroundProcessor()) return;
  const running = new Set<string>(), limit = Math.max(1, Math.min(16, Number(process.env.FIRSTMEASURE_MODEL_TEST_CONCURRENCY) || 6)); let busy = false, told = "";
  // Only the worker says what can be run, because it is the one that runs it. A new approach is offered as soon as it arrives.
  const tell = async () => { const { pipeline, version } = await loadPipeline() as unknown as { version: string; pipeline: { testOptions?: () => Promise<Json> } }, ready = await autoDraftReady(), key = `${version} ${ready}`; if (key === told || !pipeline.testOptions) return; await saveInternalDocument(STATE, "options", { data: { ...await pipeline.testOptions(), version, ready, at_once: limit } }, { replace: true }); told = key; };
  const timer = setInterval(() => { if (busy) return; busy = true; void tell().catch((error) => app.log.warn({ err: error }, "model test options failed")).then(() => tickModelTests(running, limit)).catch((error) => app.log.warn({ err: error }, "model test check failed")).finally(() => { busy = false; }); }, 4_000);
  const park = () => { clearInterval(timer); return parkModelTests(running); }, stopping = () => { void park(); }; process.once("SIGTERM", stopping);
  timer.unref(); app.addHook("onClose", async () => { process.removeListener("SIGTERM", stopping); await park(); });
}
