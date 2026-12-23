/**
 * Model tests: blind attempts at drawing a property's roof, run side by side for comparison (measure/internal/model_tests).
 *
 * An attempt reads the project's stored pictures and writes only here, never to the project, its status or the queues. What
 * can be run (approaches, models) comes from the drafting pipeline in `measure/internal/.auto_draft/`, so new ones ship with
 * the measure editor and need nothing here. See docs/architecture/auto-draft.md.
 */
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";

import { deleteInternalDocument, listInternalDocuments, readInternalDocument, saveInternalDocument } from "../internal/storage.js";
import { readAppleKeyStore } from "./apple.js";
import { anthropicKey, autoDraftReady, loadPipeline, noteUsage } from "./auto_draft.js";
import { shouldRunFirstMeasureBackgroundProcessor } from "./background_role.js";
import { conflict, FirstMeasureError } from "./errors.js";
import { acquireFirstMeasureLock } from "./locks.js";
import { readAppMetadata, readArtifact, readManifest } from "./storage.js";

type Json = Record<string, unknown>;
const RUNS = "model_test_runs", DRAWINGS = "model_test_drawings", OPEN = "model_test_open", NOTES = "model_test_notes", HOUSES = "model_test_houses", STATE = "model_test_state";
const BEAT_MS = 20_000, SILENT_MS = 90_000, MAX_STARTS = 3, MAX_AT_ONCE = 20;

const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? "").trim();
const now = () => new Date().toISOString();
const bad = (message: string) => new FirstMeasureError("invalid_model_test", 400, message);
const all = async (collection: string) => (await listInternalDocuments(collection)).map((d) => record(d.data));
const one = async (collection: string, id: string) => record((await readInternalDocument(collection, id))?.data);
const patchRun = (id: string, patch: Json) => saveInternalDocument(RUNS, id, { data: { ...patch, updated_at: now() } });

/** The outlines of a drawing's faces in a 100-wide box, for a small picture of it. */
export function sketchOf(geometry: unknown) {
  const g = record(geometry), points = list(g.points).map(record), faces = list(g.manualFaces).map(record).filter((f) => list(f.pointIndices).length > 2);
  const used = faces.flatMap((f) => list(f.pointIndices).map((i) => points[Number(i)])).filter(Boolean) as Json[]; if (!used.length) return null;
  const xs = used.map((p) => Number(p.x)), ys = used.map((p) => Number(p.y)), x0 = Math.min(...xs), y0 = Math.min(...ys), k = 100 / (Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0) || 1), n = (v: number) => Math.round(v * 10) / 10;
  return { w: n((Math.max(...xs) - x0) * k), h: n((Math.max(...ys) - y0) * k), faces: faces.map((f) => [Number(f.layer) || 1, list(f.pointIndices).map((i) => { const p = points[Number(i)]; return p ? `${n((Number(p.x) - x0) * k)},${n((Number(p.y) - y0) * k)}` : ""; }).join(" ")]).sort((a, b) => Number(a[0]) - Number(b[0])) };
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

/** Lines up `count` attempts for each choice. Each is numbered within its property, so "#4" always means the same one. */
export async function addRuns(projectId: string, choices: Json[], count: number) {
  if (!choices.length || !(count >= 1) || choices.length * count > MAX_AT_ONCE) throw bad(`Pick between 1 and ${MAX_AT_ONCE} attempts at a time.`);
  const manifest = await readManifest(projectId), offered = record(await one(STATE, "options")), known = (group: string, id: unknown) => list(offered[group]).some((x) => record(x).id === id);
  const clean = choices.map((c) => {
    if (!known("approaches", c.approach) || !known("models", c.model) || (c.check_model && !known("models", c.check_model))) throw bad("That approach or model is not available on this server.");
    if (c.effort && !list(offered.efforts).includes(c.effort)) throw bad("That thinking level does not exist.");
    const extra = record(c.extra); if (JSON.stringify(extra).length > 4000) throw bad("Those extra settings are too long.");
    return { approach: c.approach, model: c.model, ...(c.check_model ? { check_model: c.check_model } : {}), ...(c.effort ? { effort: c.effort } : {}), ...(Object.keys(extra).length ? { extra } : {}) };
  });
  const release = await acquireFirstMeasureLock(`model_test_add:${projectId}`, { ttlMs: 30_000, waitMs: 20_000 });
  try {
    let n = Math.max(0, ...(await all(RUNS)).filter((r) => r.project_id === projectId).map((r) => Number(r.n) || 0)); const made: Json[] = [];
    for (const choice of clean) for (let i = 0; i < count; i++) {
      const id = randomBytes(8).toString("hex"), run = { id, project_id: projectId, address: manifest.address, n: ++n, choice, status: "waiting", starts: 0, turns: [], cost_usd: 0, created_at: now() };
      await saveInternalDocument(RUNS, id, { data: run }); await saveInternalDocument(OPEN, id, { data: { id, created_at: run.created_at, n } }); made.push(run);
    }
    return made.map(brief);
  } finally { await release().catch(() => null); }
}

async function finish(id: string, patch: Json) { await patchRun(id, { ...patch, finished_at: now() }); await deleteInternalDocument(OPEN, id); }

async function runOne(id: string) {
  const run = await one(RUNS, id), projectId = text(run.project_id), beat = setInterval(() => { void patchRun(id, { beat_at: now() }).catch(() => null); }, BEAT_MS);
  try {
    const { pipeline, version } = await loadPipeline() as unknown as { version: string; pipeline: { runModelTest: (r: Json, save: (p: Json) => Promise<void>, deps: Json) => Promise<unknown> } };
    await patchRun(id, { version }); // which edition of the prompts and settings drew it
    const [manifest, apple] = await Promise.all([readManifest(projectId), readAppleKeyStore().catch(() => null)]), file = (name: string) => import.meta.resolve(name);
    await pipeline.runModelTest(run, async (patch) => { await patchRun(id, patch); }, {
      functions: {
        read: async (name: string) => { try { return Buffer.from((await readArtifact(projectId, name)).content); } catch { return null; } },
        saveDrawing: async (drawing: Json) => { await saveInternalDocument(DRAWINGS, id, { data: { ...drawing, id, project_id: projectId } }); await patchRun(id, { sketch: sketchOf(record(drawing.metadata).geometry) }); },
        onUsage: (turn: Json) => noteUsage(turn, text(record(manifest.organization_ref).id), "model_test")
      },
      data: { manifest: JSON.parse(JSON.stringify(manifest)), apiKey: await anthropicKey(), apple: apple ? { key: apple.key, tile_version: apple.tile_version } : null, modules: { sharp: file("sharp"), geotiff: file("geotiff"), playwright: file("playwright-core") } }
    });
    await finish(id, { status: "done", reason: null });
  } catch (error) {
    await finish(id, { status: "failed", reason: text((error as Error)?.message || error).replace(/accessKey=[^&\s]+|sk-ant-[\w-]+/g, "***").slice(0, 400) });
  } finally { clearInterval(beat); }
}

/** One pass over the open attempts. Exported for tests. */
export async function tickModelTests(running: Set<string>, limit: number) {
  if (running.size >= limit) return;
  const open = (await all(OPEN)).sort((a, b) => text(a.created_at).localeCompare(text(b.created_at)) || Number(a.n) - Number(b.n)); if (!open.length) return;
  const ready = await autoDraftReady();
  for (const item of open) {
    const id = text(item.id); if (!id || running.has(id)) continue; if (running.size >= limit) return;
    const release = await acquireFirstMeasureLock(`model_test:${id}`, { ttlMs: 30_000, waitMs: 0 }).catch(() => null); if (!release) continue;
    try {
      const run = await one(RUNS, id); if (!run.id || run.finished_at) { await deleteInternalDocument(OPEN, id); continue; }
      if (!ready) { await finish(id, { status: "failed", reason: "This server has no Anthropic key." }); continue; }
      if (run.status === "running" && Date.now() - Date.parse(text(run.beat_at)) < SILENT_MS) continue; // another worker has it
      const starts = Number(run.starts || 0) + 1; if (starts > MAX_STARTS) { await finish(id, { status: "failed", reason: "The server restarted during each try." }); continue; }
      await patchRun(id, { status: "running", starts, started_at: now(), beat_at: now() }); running.add(id);
    } finally { await release().catch(() => null); }
    void runOne(id).catch((error) => console.warn("[model-test]", id, text((error as Error)?.message || error).slice(0, 200))).finally(() => running.delete(id));
  }
}

export function startModelTests(app: FastifyInstance) {
  // `?runs=1` leaves out the properties, for a page that is only waiting for attempts.
  app.get("/admin/model-tests", async (request) => {
    const only = record(request.query).runs === "1", [runs, notes, options, places] = await Promise.all([all(RUNS), all(NOTES), one(STATE, "options"), only ? null : houses()]);
    return { ok: true, runs: runs.map(brief).sort((a, b) => text((a as Json).created_at).localeCompare(text((b as Json).created_at))), notes, options, ...(places ? { houses: places } : {}) };
  });
  app.post("/admin/model-tests/runs", async (request) => {
    const body = record(request.body), projectId = text(body.project_id); if (!projectId) throw bad("Pick a property first.");
    return { ok: true, runs: await addRuns(projectId, list(body.choices).map(record), Math.floor(Number(body.count) || 1)) };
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
  app.post("/admin/model-tests/houses", async (request) => {
    const body = record(request.body), manifest = await readManifest(text(body.project_id)), projectId = text(manifest.id) || text(body.project_id);
    await saveInternalDocument(HOUSES, projectId, { data: { project_id: projectId, address: manifest.address, added_at: now() } }); return { ok: true, project_id: projectId };
  });
  app.get("/admin/model-tests/houses/:id/sketch", async (request) => ({ ok: true, sketch: sketchOf(record(await readAppMetadata(text(record(request.params).id)).catch(() => null)).geometry) }));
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
  timer.unref(); app.addHook("onClose", async () => clearInterval(timer));
}
