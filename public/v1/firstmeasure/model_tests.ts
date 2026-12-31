/**
 * Model tests: blind attempts at drawing a property's roof, run side by side for comparison (measure/internal/model_tests).
 *
 * An attempt reads the project's stored pictures and writes only here, never to the project, its status or the queues. What
 * can be run (approaches, models) comes from the drafting pipeline in `measure/internal/.auto_draft/`, so new ones ship with
 * the measure editor and need nothing here. See docs/architecture/auto-draft.md.
 */
import { env } from "../src/config/env.js";
import { withAiUsage } from "../ai-usage/context.js";
import { registerPhotos, searchPhotos } from "./photo_tests.js";
import { isAnswerFile, isAnswerProject, registerExteriorTests } from "./exterior_tests.js";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";

import { deleteInternalDocument, listInternalDocuments, readInternalDocument, saveInternalDocument } from "../internal/storage.js";
import { readAppleKeyStore } from "./apple.js";
import { anthropicKey, autoDraftReady, loadPipeline, noteUsage, pipelineFolder } from "./auto_draft.js";
import { shouldRunFirstMeasureBackgroundProcessor } from "./background_role.js";
import { again as laterOn, alive, claudeWaits, dropOldLives, endLife, fresh as beating, isPassing, lent, lifeOf, placesFor, rememberWaits, surely, workbench, type Ask, type Bench, type Wait } from "./drafting.js";
import { conflict, FirstMeasureError } from "./errors.js";
import { ensureProjectGoogle3dCapture } from "./google3d.js";
import { acquireFirstMeasureLock } from "./locks.js";
import { dropKeptFiles, fetchFailed, forgetData, inTurn, keptFor, openCopy, startingData, type Gather, type Needs, type Start } from "./model_test_data.js";
import { closeUp } from "./closeups.js";
import { photographPlaces, sides, type Photos } from "./quad_capture.js";
import { quadImage, quadsAt } from "./quad.js";
import { readAppMetadata, readArtifact, readManifest } from "./storage.js";

type Json = Record<string, unknown>;
const RUNS = "model_test_runs", DRAWINGS = "model_test_drawings", OPEN = "model_test_open", NOTES = "model_test_notes", HOUSES = "model_test_houses", STATE = "model_test_state", SHOTS = "model_test_shots", VIEWS = "model_test_views", ANSWERS = "model_test_answers", PROMPTS = "model_test_prompts", INPUTS = "model_test_inputs";
/** LIMIT_MS: computing and answers of one attempt together, not its waits. MAX_SILENT: a server that died this often without the attempt getting any further. */
const MAX_CRASHES = 3, MAX_SILENT = 10, MAX_HICCUPS = 40, LIMIT_MS = 2 * 3_600_000, ANSWER_MS = 40 * 60_000, STUCK_MS = 4 * 3_600_000, SWEEP_MS = 5 * 60_000;
export { workbench };
/** How many one click may line up. Not a limit on how many run, which has none: it only catches a slip while typing. */
const MOST_PER_CLICK = 1000;

const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? "").trim();
const now = () => new Date().toISOString();
const bad = (message: string) => new FirstMeasureError("invalid_model_test", 400, message);
const all = async (collection: string) => (await listInternalDocuments(collection)).map((d) => record(d.data));
const one = async (collection: string, id: string) => record((await readInternalDocument(collection, id))?.data);
const patchRun = (id: string, patch: Json) => saveInternalDocument(RUNS, id, { data: { ...patch, updated_at: now() } });

type Spot = { x: number; y: number; z: number };
type Flat = { rings: Spot[][]; at: (x: number, y: number) => number };
/** The best flat surface through a face's corners, or null when a corner has no height. */
function flatOf(rings: Spot[][]): Flat | null {
  const r = rings[0]!; if (r.some((p) => !Number.isFinite(p.z))) return null; const n = r.length, mx = r.reduce((s, p) => s + p.x, 0) / n, my = r.reduce((s, p) => s + p.y, 0) / n, mz = r.reduce((s, p) => s + p.z, 0) / n;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0; for (const p of r) { const x = p.x - mx, y = p.y - my, z = p.z - mz; xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z; }
  const d = xx * yy - xy * xy; if (d < 1e-6) return null; const a = (xz * yy - yz * xy) / d, b = (yz * xx - xz * xy) / d; return { rings, at: (x, y) => mz + a * (x - mx) + b * (y - my) };
}
const insideRing = (r: Spot[], x: number, y: number) => { let c = false; r.forEach((a, i) => { const b = r[(i + 1) % r.length]!; if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) c = !c; }); return c; };
const offLine = (a: Spot, b: Spot, x: number, y: number) => { const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - a.x - t * dx, y - a.y - t * dy); };
/** Well inside a face: a line along its own edge is not under or over it. */
const within = (f: Flat, x: number, y: number) => insideRing(f.rings[0]!, x, y) && !f.rings.slice(1).some((h) => insideRing(h, x, y)) && f.rings.every((r) => r.every((a, i) => offLine(a, r[(i + 1) % r.length]!, x, y) > .5));

/**
 * Which lines of a drawing another roof lies over, going by the drawing's own heights, and from which face to which one is above.
 * A line is cut wherever it crosses the edge of another face, so that only the part under that face counts as covered.
 */
function overlaps(faces: (Flat | null)[]) {
  const seen = new Set<string>(), open: Spot[][] = [], covered: Spot[][] = [], above = faces.map(() => new Set<number>());
  faces.forEach((f, n) => f?.rings.forEach((r) => r.forEach((a, i) => {
    const b = r[(i + 1) % r.length]!, name = [`${a.x},${a.y},${a.z}`, `${b.x},${b.y},${b.z}`].sort().join(" "); if (seen.has(name)) return; seen.add(name);
    const cuts = [0, 1], dx = b.x - a.x, dy = b.y - a.y;
    faces.forEach((g, m) => { if (g && m !== n) for (const q of g.rings) q.forEach((c, j) => { const e = q[(j + 1) % q.length]!, ex = e.x - c.x, ey = e.y - c.y, d = dx * ey - dy * ex; if (Math.abs(d) < 1e-9) return; const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / d, u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / d; if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t); }); });
    cuts.sort((p, q) => p - q); const at = (t: number) => ({ x: a.x + dx * t, y: a.y + dy * t, z: a.z + (b.z - a.z) * t }); let from = 0, was: boolean | null = null;
    for (let k = 1; k < cuts.length; k++) {
      if (cuts[k]! - cuts[k - 1]! < 1e-6) continue; const p = at((cuts[k]! + cuts[k - 1]!) / 2); let under = false;
      faces.forEach((g, m) => { if (!g || m === n || !within(g, p.x, p.y)) return; const up = g.at(p.x, p.y) - p.z; if (up > .05) { under = true; above[n]!.add(m); } else if (up < -.05) above[m]!.add(n); });
      if (was !== null && was !== under) { (was ? covered : open).push([at(from), at(cuts[k - 1]!)]); from = cuts[k - 1]!; } was = under;
    }
    if (was !== null) (was ? covered : open).push([at(from), at(1)]);
  })));
  // From the bottom up: a face comes after every face it lies over.
  const order: number[] = [], left = new Set(faces.keys()); while (left.size) { const next = [...left].find((n) => ![...left].some((m) => m !== n && above[m]!.has(n))) ?? [...left][0]!; order.push(next); left.delete(next); }
  return { open, covered, order };
}

/** The outlines of a drawing's faces in a 100-wide box, for a small picture of it: faces from the bottom up, and the lines that another roof covers apart from the rest. */
const SKETCH_V = 3; // raise it when sketches change: older ones are drawn again the next time the page asks
export function sketchOf(geometry: unknown) {
  const g = record(geometry), points = list(g.points).map(record), faces = list(g.manualFaces).map(record).filter((f) => list(f.pointIndices).length > 2);
  const used = faces.flatMap((f) => list(f.pointIndices).map((i) => points[Number(i)])).filter(Boolean) as Json[]; if (!used.length) return null;
  const xs = used.map((p) => Number(p.x)), ys = used.map((p) => Number(p.y)), x0 = Math.min(...xs), y0 = Math.min(...ys), boxed = new Set(list(g.connections).map(record).filter((c) => /chimney|skylight/.test(text(c.type))).flatMap((c) => [Number(c.startIdx), Number(c.endIdx)])), k = 100 / (Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0) || 1), n = (v: number) => Math.round(v * 10) / 10;
  const ring = (ids: unknown) => list(ids).map((i) => { const p = points[Number(i)]; return p ? `${n((Number(p.x) - x0) * k)},${n((Number(p.y) - y0) * k)}` : ""; }).join(" ");
  // A lower roof can show through a hole in a higher one, so real holes are kept; chimneys and skylights are not holes in the roof.
  const holes = (f: Json) => list(f.holeIndices).filter((h) => list(h).length > 2 && !list(h).every((i) => boxed.has(Number(i)))).map(ring);
  const real = (ids: unknown) => list(ids).flatMap((i) => { const p = points[Number(i)]; return p ? [{ x: Number(p.x), y: Number(p.y), z: typeof p.z === "number" ? p.z : NaN }] : []; });
  const flats = faces.map((f) => flatOf([real(f.pointIndices), ...list(f.holeIndices).filter((h) => list(h).length > 2 && !list(h).every((i) => boxed.has(Number(i)))).map(real)])), known = flats.every(Boolean), found = known ? overlaps(flats) : null; // without heights nobody can tell what is on top
  const line = (l: Spot[]) => l.map((p) => `${n((p.x - x0) * k)},${n((p.y - y0) * k)}`).join(" "), shapes = faces.map((f) => [Number(f.layer) || 1, ring(f.pointIndices), ...holes(f)]);
  return { v: SKETCH_V, ...(found ? { lines: found.open.map(line), covered: found.covered.map(line) } : {}), w: n((Math.max(...xs) - x0) * k), h: n((Math.max(...ys) - y0) * k), faces: found ? found.order.map((i) => shapes[i]!) : shapes.sort((a, b) => Number(a[0]) - Number(b[0])) };
}

/** What each paid answer cost, without the long lists of remarks. */
const calls = (turns: unknown) => list(turns).map(record).map((t) => { const u = record(t.usage), n = (k: string) => Number(u[k]) || 0; return { model: t.model, check: t.check || null, verdict: t.verdict, kept: t.kept, problem: t.problem, cost: t.cost, ms: t.ms, tokens_in: n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens"), tokens_cached: n("cache_read_input_tokens"), tokens_out: n("output_tokens") }; });
/** draw_ms is what the drawing itself took. An attempt also stands in line and waits while Claude is busy, which says nothing about it. */
const seconds = (r: Json) => r.draw_ms ? Math.round(Number(r.draw_ms) / 1000) : lasted(r), lasted = (r: Json) => r.finished_at && r.started_at ? Math.round((Date.parse(text(r.finished_at)) - Date.parse(text(r.started_at))) / 1000) : null;
/** Which system prompt an attempt ran with. Its text is read with the attempt itself. */
const promptName = (value: unknown) => { const { text: _text, ...prompt } = record(value); return Object.keys(prompt).length ? { prompt } : {}; };
/** "exterior" when the whole house is wanted, walls and all; "roof" for the rest. */
const projectKind = (manifest: Json, asked: unknown = "") => manifest.measurement_scope === "full_house" || asked === "exterior" ? "exterior" : "roof";
/** What an attempt draws. Those from before there were stages are all roofs. */
const stageOf = (r: Json) => text(r.stage) || "roof";
const brief = ({ turns, answers: _answers, prompt, finish, ...run }: Json): Json => ({ ...run, ...(finish ? { finishing: true } : {}), ...promptName(prompt), calls: calls(turns), seconds: seconds(run), waited: Math.max(0, (lasted(run) ?? 0) - (seconds(run) ?? 0)) });

/** Every property drafted by software so far, plus any added by hand. The first draft is the one its order got. */
async function houses(): Promise<Json[]> {
  const drafts = await all("auto_drafts"), added = await all(HOUSES), seen = new Set(drafts.map((d) => text(d.project_id))), kinds = new Map(added.map((h) => [text(h.project_id), h.kind]));
  const every: Json[] = [...drafts.map((d) => ({ project_id: d.project_id, address: d.address, added_at: d.requested_at, first: { id: `first-${text(d.project_id)}`, status: d.status, reason: d.reason, cost_usd: d.cost_usd, quality: d.quality, config: d.config, calls: calls(d.turns), seconds: seconds(d), finished_at: d.finished_at } })), ...added.filter((h) => !seen.has(text(h.project_id))).map((h) => ({ ...h, first: null }))].map((h: Json) => ({ ...h, kind: kinds.get(text(h.project_id)) || "roof" }));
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

/**
 * The roof an exterior attempt stands on, copied when the attempt is lined up. Picking another input roof later, or a change to the order's own
 * draft, never reaches it. Attempts from the same roof share one copy, named after its content.
 */
export async function takeRoof(projectId: string, id: string): Promise<Json> {
  const run = id.startsWith("first-") ? {} : await one(RUNS, id), found = await drawingOf(projectId, id); if (!found || (run.id && stageOf(run) !== "roof")) throw bad("Pick a finished roof to build the exterior from.");
  const metadata = record(found.metadata), { exteriorsWalls: _walls, exteriorsRoofTrim: _trim, ...roof } = metadata, words = JSON.stringify(roof), copy = `${projectId}-${createHash("sha256").update(words).digest("hex").slice(0, 16)}`;
  if (!(await one(INPUTS, copy)).metadata) await saveInternalDocument(INPUTS, copy, { data: { id: copy, project_id: projectId, metadata: JSON.parse(words), created_at: now() } });
  return { roof: id, copy, label: found.label, from: id.startsWith("first-") ? "order" : text(record(run.choice).approach) };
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
  for (const id of parents) if (!await drawingOf(projectId, id)) throw bad("One of those has no drawing to work from."); else if (stageOf(await one(RUNS, id)) !== "roof") throw bad("Only roofs can be asked about or fixed.");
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

/** The same short name for the same text as the pipeline gives (prompts.mjs), so the page can tell which attempts ran with the same one. */
const hashOf = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 12);
const standardPrompt = (offered: Json, base: unknown) => list(offered.prompts).map(record).find((p) => p.id === base);

/** Saves an edited system prompt: a new one, or another text for one there is. Attempts carry a copy of the text they were made with, so this never changes them. */
export async function savePrompt(value: Json) {
  const id = text(value.id), was = id ? await one(PROMPTS, id) : {}; if (id && !was.id) throw new FirstMeasureError("model_test_not_found", 404, "That version is gone. Save it as a new one.");
  const base = was.base ?? value.base, name = text(value.name).replace(/\s+/g, " ").slice(0, 60), words = String(value.text ?? "").replace(/\r\n?/g, "\n");
  if (!standardPrompt(await one(STATE, "options"), base)) throw bad("There is no such system prompt on this server."); if (!name) throw bad("Give this version a name."); if (!words.trim()) throw bad("The system prompt is empty.");
  if (words.length > 100_000) throw bad("That is too long: 100,000 characters is the most."); if (/^standard$/i.test(name)) throw bad("That name is taken by the standard one.");
  if ((await all(PROMPTS)).some((p) => p.base === base && p.id !== id && text(p.name).toLowerCase() === name.toLowerCase())) throw bad(`There is already a version called "${name}".`);
  const saved = { id: id || randomBytes(8).toString("hex"), base, name, text: words, hash: hashOf(words), created_at: was.created_at ?? now(), updated_at: now() }; await saveInternalDocument(PROMPTS, saved.id, { data: saved }); return saved;
}

/** Lines up `count` attempts for each choice. Each is numbered within its property, so "#4" always means the same one. */
export async function addRuns(projectId: string, choices: Json[], count: number, followed: Json | null = null, again = false, roofId = "", photos: Json = {}) {
  const fresh = { ...(again ? { again: randomBytes(8).toString("hex") } : {}), ...(!followed ? photoOptions(photos) : {}) }; // all of one click share what is fetched again
  if (!choices.length || !(count >= 1)) throw bad("Pick at least one attempt."); if (choices.length * count > MOST_PER_CLICK) throw bad(`That is ${choices.length * count} attempts. ${MOST_PER_CLICK} is the most for one click, in case of a typing slip; click again for more.`);
  const manifest = await readManifest(projectId), offered = record(await one(STATE, "options")), known = (group: string, id: unknown) => list(offered[group]).some((x) => record(x).id === id), wayOf = (id: unknown) => record(list(offered.approaches).find((x) => record(x).id === id)), kindOf = (id: unknown) => wayOf(id).kind, onRoof = (id: unknown) => list(wayOf(id).needs).includes("roof");
  const clean = choices.map((c) => {
    if (!known("approaches", c.approach) || !known("models", c.model) || (c.check_model && !known("models", c.check_model))) throw bad("That approach or model is not available on this server.");
    const kind = kindOf(c.approach); if ((kind === "fix" || kind === "ask") !== Boolean(followed)) throw bad(followed ? "That approach cannot follow up on a drawing." : "That approach needs a drawing to work from.");
    if (c.effort && !list(offered.efforts).includes(c.effort)) throw bad("That thinking level does not exist.");
    const extra = record(c.extra); if (JSON.stringify(extra).length > 4000) throw bad("Those extra settings are too long.");
    return { approach: c.approach, model: c.model, ...(c.check_model ? { check_model: c.check_model } : {}), ...(c.effort ? { effort: c.effort } : {}), ...(Object.keys(extra).length ? { extra } : {}) };
  });
  // The text goes on the attempt itself. It starts again after every answer and has to ask exactly the same each time, whatever happens to the version meanwhile.
  const prompts = await Promise.all(choices.map(async (c) => {
    if (!c.prompt) return {}; const saved = await one(PROMPTS, text(c.prompt)), base = record(list(offered.approaches).find((x) => record(x).id === c.approach)).prompt; if (!saved.id) throw bad("That version of the system prompt is gone. Pick another."); if (!base || saved.base !== base) throw bad("That version of the system prompt is for another approach.");
    return { prompt: { base, id: saved.id, name: saved.name, text: saved.text, hash: saved.hash } };
  }));
  const ask = clean.some((c) => kindOf(c.approach) === "ask"); if (ask && (clean.length > 1 || count > 1)) throw bad("Ask one model at a time.");
  if (isAnswerProject(manifest)) throw bad("That is a person's finished drawing, kept to compare with. Pick the test copy.");
  const release = await acquireFirstMeasureLock(`model_test_add:${projectId}`, { ttlMs: 180_000, waitMs: 60_000 });
  try {
    const roof = clean.some((c) => onRoof(c.approach)) ? await takeRoof(projectId, roofId) : null, follow: Json | null = followed ? await cleanFollow(projectId, followed) : null;
    if (ask) { // a question has no number: only drawings do
      const id = randomBytes(8).toString("hex"), run = { id, kind: "ask", project_id: projectId, address: manifest.address, choice: clean[0], ...fresh, ...prompts[0], follow: { ...follow, talk: follow!.talk || id }, status: "waiting", starts: 0, turns: [], cost_usd: 0, created_at: now() };
      await saveInternalDocument(RUNS, id, { data: run }); await saveInternalDocument(OPEN, id, { data: { id, kind: "ask", created_at: run.created_at } }); return [brief(run)];
    }
    let n = Math.max(0, ...(await all(RUNS)).filter((r) => r.project_id === projectId).map((r) => Number(r.n) || 0)); const made: Json[] = [];
    for (const [k, choice] of clean.entries()) for (let i = 0; i < count; i++) {
      const id = randomBytes(8).toString("hex"), run = { id, project_id: projectId, address: manifest.address, n: ++n, choice, ...fresh, ...(wayOf(choice.approach).stage ? { stage: wayOf(choice.approach).stage } : {}), ...(roof && onRoof(choice.approach) ? { input: roof } : {}), ...prompts[k], ...(follow ? { follow } : {}), status: "waiting", starts: 0, turns: [], cost_usd: 0, created_at: now() }; made.push(run);
    }
    for (let i = 0; i < made.length; i += 4) await Promise.all(made.slice(i, i + 4).map(async (run) => { await saveInternalDocument(RUNS, text(run.id), { data: run }); await saveInternalDocument(OPEN, text(run.id), { data: { id: run.id, created_at: run.created_at, n: run.n } }); })); // a few at a time: the database has few connections
    return made.map(brief);
  } finally { await release().catch(() => null); }
}

/**
 * Paid answers of an unfinished attempt. Each time it goes on it starts from the top and gets these back instead of paying again, also after
 * a restart. The attempt's own record lists them (`answers`), with which of its questions each was for and the edition that asked.
 */
const answerKey = (id: string, key: string) => `${id}-${key.replace(/[^\w-]/g, "")}`;
async function finish(id: string, patch: Json, keepAnswers = false) {
  const over = keepAnswers ? [] : list((await one(RUNS, id)).answers).map(record); await patchRun(id, { doing: null, wait: null, ...patch, ...(keepAnswers ? {} : { answers: [] }), finished_at: now() }); await deleteInternalDocument(OPEN, id);
  for (const a of over) await deleteInternalDocument(ANSWERS, answerKey(id, text(a.key))).catch(() => null);
}

/** The worker is stopping, usually for a release: its attempts go back in line at once, and this does not count against them. */
const parkings = new WeakMap<Set<string>, Promise<void>>(), ending = new Set<string>();
export function parkModelTests(running: Set<string>) {
  const under = parkings.get(running); if (under) return under; endLife(running);
  const parking = Promise.all([...running].filter((id) => !/^(views|data)-/.test(id) && !ending.has(id)).map((id) => patchRun(id, { status: "waiting", cut_off: true, beat_at: null, doing: null }).catch(() => null))).then(() => undefined);
  parkings.set(running, parking); return parking;
}

/** Runs a failed or stopped attempt again under its own number, with the same settings, system prompt, notes and screenshots. What it cost before stays on it. */
export async function retryRun(id: string) {
  const release = await acquireFirstMeasureLock(`model_test:${id}`, { ttlMs: 30_000, waitMs: 5_000 });
  try {
    const run = await one(RUNS, id); if (!run.id) throw new FirstMeasureError("model_test_not_found", 404, "There is no such attempt.");
    if (!["failed", "stopped"].includes(text(run.status))) throw conflict("model_test_not_failed", "Only an attempt that failed or was stopped can be tried again.");
    await patchRun(id, { status: "waiting", starts: 0, crashes: 0, silent: 0, hiccups: 0, wait: null, cut_off: false, reason: null, started_at: null, beat_at: null, finished_at: null, rounds: null, draw_ms: null, retries: Number(run.retries || 0) + 1 });
    await saveInternalDocument(OPEN, id, { data: { id, created_at: run.created_at, ...(run.kind ? { kind: run.kind } : { n: run.n }) } }); return brief(await one(RUNS, id));
  } finally { await release().catch(() => null); }
}

const modules = () => { const file = (name: string) => import.meta.resolve(name); return { sharp: file("sharp"), geotiff: file("geotiff"), playwright: file("playwright-core") }; };
type Pipeline = {
  /** Runs an attempt up to its next question, or to its end. Older editions of the pipeline do not have it. */
  stepTest?: (run: Json, save: (p: Json) => Promise<void>, deps: Json, options: { limitMs: number; signal: AbortSignal }) => Promise<{ ask?: Ask }>;
  askClaude: (ask: Ask, options: Json) => Promise<{ message: string; ms: number }>;
  /** Which parts of the starting data a choice uses, and making them. Editions without these load everything themselves, every time. */
  startNeeds?: (choice: unknown, manifest: unknown) => Promise<Needs>;
  gatherStart?: (need: string[], deps: Json, options: { limitMs: number }) => Promise<unknown>;
  keepWaits?: (saved: unknown, onChange: () => void) => void; waiting?: () => Json[];
  makeTestViews: (save: (p: Json) => Promise<void>, deps: Json) => Promise<unknown>;
};
/** As `reader`, for what is kept: a file that is there but cannot be read is an error, not a photo the property does not have. */
const strictReader = (projectId: string) => async (name: string) => { if (isAnswerFile(name)) return null; for (let i = 0; ; i++) try { return Buffer.from((await readArtifact(projectId, name)).content); } catch (error) { if ((error as FirstMeasureError)?.statusCode === 404) return null; if (i >= 2) throw error; await new Promise((go) => setTimeout(go, 500 * (i + 1))); } };
/** What an attempt can read of its property: never a finished measurement, which would give it the answer. */
const reader = (projectId: string) => async (name: string) => { if (isAnswerFile(name)) return null; try { return Buffer.from((await readArtifact(projectId, name)).content); } catch { return null; } };

// A drawing can use fewer than four views. Keep every verified photograph even when the mesh is unavailable.
const quads = new Map<string, Promise<Json>>(), QUADS_KEPT = 6, QUAD_KEPT_MS = 10 * 60_000;
const complete = (photos: Photos) => sides.every(side => photos[side]?.length);
function combine(photos: Photos, tiles: Json = {}): Json {
  const images = { ...record(tiles.images) };
  for (const side of sides) if (photos[side]?.length) images[side] = photos[side];
  // photos: which of them are real, since the model is told so. The rest are drawn from the mesh.
  return Object.keys(images).length ? { images, photos: sides.filter(side => photos[side]?.length) } : tiles;
}
async function centerPhotos(projectId: string): Promise<Photos> {
  const { lat, lng } = await readManifest(projectId);
  if (lat == null || lng == null) return {};
  return (await photographPlaces([{ lat, lon: lng }]))[0] ?? {};
}
export async function captureFor(projectId: string, capture: (input: Parameters<typeof ensureProjectGoogle3dCapture>[0]) => Promise<unknown> = ensureProjectGoogle3dCapture) {
  const m = record(await readManifest(projectId)), lat = Number(m.lat), lon = Number(m.lng); if (m.lat == null || m.lng == null || !Number.isFinite(lat) || !Number.isFinite(lon)) throw bad("This property has no position.");
  const reach = list(m.pins).map(record).map((p) => Math.hypot((Number(p.lat) - lat) * 110950, (Number(p.lng) - lon) * 111320 * Math.cos(lat * Math.PI / 180)) + 45).filter(Number.isFinite);
  await capture({ projectId, address: text(m.address), lat, lon, radiusMeters: Math.max(Number(m.radius_meters) || 0, ...reach) || null });
}
export function quadFor(projectId: string, { photograph = centerPhotos, image = quadImage as (id: string, side: string) => Promise<Uint8Array>, capture = captureFor as (id: string) => Promise<unknown>, waitMs = 2000, fresh = false } = {}): Promise<Json> {
  if (fresh) quads.delete(projectId); const known = quads.get(projectId); if (known) return known;
  const tiles = async (photos: Photos): Promise<Json> => {
    for (let busy = 0, failed = 0, captured = false; ;) try { return { images: Object.fromEntries(await Promise.all(sides.filter(side => !photos[side]?.length).map(async (side) => [side, await image(projectId, side)]))) }; } catch (error) {
      const { code, statusCode } = error as FirstMeasureError; if (code === "google_3d_manifest_not_found" && !captured) {
        captured = true; try { await capture(projectId); continue; } catch (e) { const why = (e as FirstMeasureError).code; console.warn("model tests: no Google 3D capture", projectId, why); return { missing: why === "google_3d_tiles_not_found" ? "Google has no 3D pictures of this place" : why === "missing_google_api_key" ? "this server has no key for Google's 3D pictures" : "Google's 3D pictures could not be fetched, try again" }; }
      }
      if (statusCode === 404) return { missing: "its Google 3D capture shows nothing at the centre" };
      if (code === "quad_busy" ? ++busy > 60 : ++failed > 1) return { missing: "the server could not draw it" }; await new Promise((go) => setTimeout(go, waitMs)); // it draws two properties at a time, for people too
    }
  };
  const making = (async () => {
    const photos: Photos = await photograph(projectId).catch(() => ({}));
    return combine(photos, complete(photos) ? {} : await tiles(photos));
  })();
  quads.set(projectId, making); for (const old of [...quads.keys()].slice(0, -QUADS_KEPT)) quads.delete(old);
  const forget = () => { if (quads.get(projectId) === making) quads.delete(projectId); }; void making.then((got) => { if (got.missing) forget(); else setTimeout(forget, QUAD_KEPT_MS).unref(); }); return making;
}

/**
 * The same four pictures of each of several places on a property, for buildings far from its middle. Not kept here: the pipeline puts them in the starting data.
 * places: [{ lat, lng }]. Resolves, for each, { images } or { missing: why }.
 */
export async function quadPlaces(projectId: string, places: Json[], { photograph = photographPlaces, draw = quadsAt, capture = captureFor as (id: string) => Promise<unknown>, waitMs = 2000 } = {}): Promise<Json[]> {
  const at = places.map(p => ({ lat: Number(p.lat ?? NaN), lon: Number(p.lng ?? NaN) }));
  const photos: Photos[] = await photograph(at).catch(() => []);
  const missing = at.filter((_, i) => !complete(photos[i] ?? {}));
  const tiles = missing.length ? await drawMissing(projectId, missing, draw, capture, waitMs) : [];
  let next = 0;
  return at.map((_, i) => {
    const shot = photos[i] ?? {};
    return combine(shot, complete(shot) ? {} : tiles[next++]);
  });
}

async function drawMissing(projectId: string, at: Parameters<typeof quadsAt>[1], draw: typeof quadsAt,
  capture: (id: string) => Promise<unknown>, waitMs: number): Promise<Json[]> {
  const all = (missing: string) => at.map(() => ({ missing }));
  for (let busy = 0, failed = 0, captured = false; ;) try { return (await draw(projectId, at)).map((images) => images ? { images } : { missing: "the property's Google 3D capture does not reach it" }); } catch (error) {
    const { code } = error as FirstMeasureError; if (code === "google_3d_manifest_not_found") { if (captured) return all("there is no Google 3D capture"); captured = true; try { await capture(projectId); continue; } catch (e) { return all((e as FirstMeasureError).code === "google_3d_tiles_not_found" ? "Google has no 3D pictures of this place" : "Google's 3D pictures could not be fetched, try again"); } }
    if (code === "quad_busy" ? ++busy > 60 : ++failed > 1) return all("the server could not draw it"); await new Promise((go) => setTimeout(go, waitMs));
  }
}

/**
 * Stills taken from a project's videos (model_tests/stills.php makes them, since only the web hosts have ffmpeg), waiting to be chosen from when the
 * starting data is fetched. One index per property, and the pictures in batches of their own: never list this collection.
 */
const STILLS = "model_test_stills", stillKey = (projectId: string, video: string, n: number) => `${projectId}-${createHash("sha256").update(video).digest("hex").slice(0, 12)}-${n}`;
const videosOf = (manifest: Json) => list(manifest.exterior_reference_videos).map(record).filter((v) => text(v.file_name));
export async function stillsOf(projectId: string) {
  const videos = record((await one(STILLS, projectId)).videos), out: Json[] = [];
  for (const [file, about] of Object.entries(videos).map(([k, v]) => [k, record(v)] as const)) { const stills: Json[] = []; for (let n = 0; n < Number(about.batches || 0); n++) for (const s of list((await one(STILLS, stillKey(projectId, file, n))).stills).map(record)) stills.push({ at: Number(s.at) || 0, image: Buffer.from(String(s.image), "base64") }); out.push({ file, stills, failed: about.failed ?? null, length: Number(about.length) || 0 }); }
  return out;
}
/** What the page needs to know about stills it cut before: `cut` goes up when they are cut in another way, and then it cuts them again. */
const cutFacts = (from: Json) => Object.fromEntries(["cut", "length", "count", "width", "height"].map((k) => [k, Math.max(0, Number(from[k]) || 0)]));
export async function forgetStills(projectId: string) {
  for (const [file, about] of Object.entries(record((await one(STILLS, projectId)).videos))) for (let n = 0; n < Number(record(about).batches || 0); n++) await deleteInternalDocument(STILLS, stillKey(projectId, file, n)).catch(() => null);
  await deleteInternalDocument(STILLS, projectId).catch(() => null);
}
/** { file, n, stills } adds a batch. { file, batches, cut } says that was all of them, and what the page says about them (its way of cutting, length, how many, size); { file, failed } that there are none, and why. */
export async function keepStills(projectId: string, body: Json) {
  const manifest = record(await readManifest(projectId)), file = text(body.file); if (!videosOf(manifest).some((v) => v.file_name === file)) throw bad("That is not a video of this project.");
  if (body.stills) {
    const stills = list(body.stills).map(record).map((s) => ({ at: Number(s.at) || 0, image: String(s.image ?? "") })), n = Math.floor(Number(body.n)); if (!(n >= 0 && n < 40) || !stills.length || stills.length > 12 || stills.some((s) => !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(s.image) || s.image.length > 2_000_000)) throw bad("Those stills could not be read.");
    await saveInternalDocument(STILLS, stillKey(projectId, file, n), { data: { stills } }); return;
  }
  await inTurn(`stills-${projectId}`, async () => { const videos = record((await one(STILLS, projectId)).videos); await saveInternalDocument(STILLS, projectId, { data: { videos: { ...videos, [file]: body.failed ? { failed: String(body.failed).slice(0, 300), batches: 0, at: now() } : { batches: Math.min(40, Math.max(0, Math.floor(Number(body.batches) || 0))), ...cutFacts(body), at: now() } } } }); });
}

const appleFor = async () => { const apple = await readAppleKeyStore().catch(() => null); return apple ? { key: apple.key, tile_version: apple.tile_version } : null; };
/** Makes parts of the starting data in a process of its own, in turn with the other computing. It serves everybody who waits for it, so stopping one attempt does not stop it. */
const gatherer = (projectId: string, manifest: unknown, bench: Bench, pipeline: Pipeline): Gather => (need, files, keep, lack) => bench(1, async () => {
  await pipeline.gatherStart!(need, { functions: { read: strictReader(projectId), quad: () => quadFor(projectId, { fresh: true }), quadPlaces: (places: Json[]) => quadPlaces(projectId, places), closeUp: (place: Parameters<typeof closeUp>[0]) => closeUp(place), stills: () => stillsOf(projectId), keep, lack }, data: { manifest: JSON.parse(JSON.stringify(manifest)), apple: await appleFor(), modules: modules(), start: { files } } }, { limitMs: 6 * 60_000 });
});
// Only an explicit paid fetch may call the companion. A use-only request can
// read the saved part but must never turn a cache miss into a provider call.
function photoOptions(body: Json) {
  if(env.dataEnvironment!=="development") return {};
  return { ...(body.fetch_companion===true ? { photo_token: randomBytes(16).toString("hex") } : {}),
    ...(body.use_companion===true ? { use_companion:true } : {}) };
}
function withCompanion(projectId:string,manifest:unknown,gather:Gather,token:string):Gather {
  return async(need,files,keep,lack)=>{
    const regular=need.filter(name=>name!=="companion");
    if(regular.length) await gather(regular,files,keep,lack);
    if(!need.includes("companion")||!token) return;
    const m=record(manifest);
    try {
      const {bytes,about}=await withAiUsage({organization_id:text(record(m.organization_ref).id)||text(m.organization_id),
        app:"firstmeasure",purpose:"model_test.companion"},()=>searchPhotos(projectId,text(m.address),token,text(record(m.organization_ref).id)||text(m.organization_id)));
      await keep("companion",bytes,about);
    } catch(error) {
      await lack("companion",error instanceof FirstMeasureError?error.message:"Photo search failed. No photos passed to the model.");
    }
  };
}
const partTimes = (parts: Json[]) => Object.fromEntries(parts.map((p) => [text(p.part), p])), known = (parts: Json[]) => parts.reduce((s, p) => s + (Number(p.cost_usd) || 0), 0);
/** What an attempt starts from. One that goes on, or follows up on a drawing, gets the copy that was used before, whatever has been fetched since. */
async function startOf(run: Json, manifest: unknown, bench: Bench, pipeline: Pipeline) {
  const projectId=text(run.project_id),own=record(run.data),needs=await pipeline.startNeeds!(run.choice,manifest);
  let copy=text(own.copy), wants=[...needs.wants], use=run.use_companion===true;
  const token=copy||run.follow?"":text(run.photo_token);
  if(copy){
    wants=list(own.parts).map(p=>text(record(p).part));
    use=own.used_companion===true;
  }else if(run.follow){
    for(const id of list(record(run.follow).parents)){
      const from=record((await one(RUNS,text(id))).data);
      if(!from.copy) continue;
      copy=text(from.copy);
      if(!list(from.parts).some(p=>record(p).part==="apple")) wants=wants.filter(p=>p!=="apple");
      use=from.used_companion===true;
      break;
    }
  }
  if((use||token)&&!wants.includes("companion")) wants.push("companion");
  if(wants.includes("companion")&&!needs.format.companion) throw bad("This editor does not support Photo Companion yet.");
  const start=await startingData(projectId,{...needs,wants,photoFirst:true},{copy,token:text(run.again),since:text(run.created_at),reuseCompanion:!token},
    withCompanion(projectId,manifest,gatherer(projectId,manifest,bench,pipeline),token));
  const part=start.parts.find(p=>p.part==="companion");
  const used=use&&!!part?.count;
  if(!used) delete start.files.companion;
  if(copy===start.copy.id && own.copy){
    if(use&&!used){start.release();throw bad("The matched photos for this attempt are no longer available.");}
    return {start,data:{...own,missing:record(own.missing)}};
  }
  // Reusing a copy with use off is a control. A search purchased by this run
  // still counts even if no matches were found or its photos were withheld.
  const parts=start.parts.filter(p=>p.part!=="companion"||use||start.fetched.includes(p.part))
    .map(({items:_items,format:_format,...p})=>({...p,reused:!start.fetched.includes(p.part)}));
  if(use&&!part&&!token) start.missing.companion="No saved matches. Paid fetch was off.";
  return {start,data:{copy:start.copy.id,parts,missing:start.missing,cost_usd:known(parts),used_companion:used,
    ...(copy&&copy!==start.copy.id?{replaced:true}:{})}};
}
/** Fetches everything there can be for a property, because somebody asked on the page. `forget`: throws it all away instead. */
async function fetchData(item: Json, bench: Bench) {
  const projectId = text(item.project_id);
  try {
    if (item.forget) { const copies = await forgetData(projectId); for (const key of [projectId, ...copies]) { for (const l of list((await one(VIEWS, key)).layers)) await deleteInternalDocument(VIEWS, `${key}-${text(record(l).id)}`); await deleteInternalDocument(VIEWS, key); } quads.delete(projectId); return; }
    const { pipeline } = await loadPipeline() as unknown as { pipeline: Pipeline }, manifest = await readManifest(projectId); if (!pipeline.startNeeds) throw new Error("the measure editor on this server is older");
    const needs=await pipeline.startNeeds(null, manifest),token=text(item.photo_token);
    if(token&&!needs.format.companion) throw bad("This editor does not support Photo Companion yet.");
    if(token) needs.wants=[...needs.wants,"companion"];
    (await startingData(projectId,{...needs,photoFirst:true},{token:text(item.again),reuseCompanion:!token},
      withCompanion(projectId,manifest,gatherer(projectId,manifest,bench,pipeline),token))).release();
  } catch (error) { await fetchFailed(projectId, text((error as Error)?.message || error).replace(/accessKey=[^&\s]+/g, "***").slice(0, 300)); } finally { await deleteInternalDocument(OPEN, `data-${projectId}`); }
}

/** Raise it when the pipeline makes more pictures for the fix window: older sets are made again the next time somebody opens it. */
const VIEWS_V = 2;
/** The pictures for the page's windows, made once per copy of the starting data by the worker, which has everything that takes. Attempts from before copies have the property's own set. */
const partsKey = (parts: Json[]) => parts.map((p) => text(p.id)).sort().join();
async function makeViews(projectId: string, copy = "") {
  const key = copy || projectId; let start: Start | null = null;
  try {
    if (copy && !(start = await openCopy(projectId, copy))) throw new Error("the data these pictures are made from is gone");
    const { pipeline } = await loadPipeline() as unknown as { pipeline: Pipeline }, [manifest, apple] = await Promise.all([readManifest(projectId), readAppleKeyStore().catch(() => null)]); let made: Json = {};
    await pipeline.makeTestViews(async (patch) => { made = { ...made, ...patch }; }, {
      functions: { read: reader(projectId), quad: () => quadFor(projectId), saveView: async (name: string, jpeg: Uint8Array) => { await saveInternalDocument(VIEWS, `${key}-${name}`, { data: { image: Buffer.from(jpeg).toString("base64") } }); } },
      data: { manifest: JSON.parse(JSON.stringify(manifest)), apiKey: "", apple: apple ? { key: apple.key, tile_version: apple.tile_version } : null, modules: modules(), ...(start ? { start: { files: start.files, parts: partTimes(start.parts), missing: start.missing } } : {}) }
    });
    await saveInternalDocument(VIEWS, key, { data: { ...made, v: VIEWS_V, ...(start ? { copy, parts: partsKey(start.parts) } : {}), status: "ready", made_at: now() } });
  } catch (error) { await saveInternalDocument(VIEWS, key, { data: { status: "failed", reason: text((error as Error)?.message || error).replace(/accessKey=[^&\s]+/g, "***").slice(0, 300), made_at: now() } }); } finally { start?.release(); await deleteInternalDocument(OPEN, `views-${key}`); }
}

let scratch = ""; const PARKED = new Error("the server is stopping"), STOPPED = new Error("stopped"), STUCK = Object.assign(new Error("it stopped getting anywhere"), { crashed: true });
const stops = new Map<string, AbortController>(); // how to stop each attempt that is under way here
const pulse = new Map<string, { at: number; doing: string }>(); // when each last got any further
const solo = workbench(1); // those that were computing when a server died compute one at a time, so that only the one to blame dies again
/** What an attempt can be doing while it does no computing: it cannot have brought a server down. */
const IDLE = new Set(["claude", "busy", "line"]);

/**
 * One attempt, from start to end. Its computing runs in short pieces at the workbench. In between this holds only an open connection to
 * Claude: no process, no pictures, not even the question, which lies in a file. The answer is saved before anything else happens.
 */
async function runOne(id: string, running: Set<string>, bench: Bench, pipeline: Pipeline, version: string) {
  const stop = new AbortController(), parked = () => parkings.has(running), over = () => parked() || stop.signal.reason === STUCK, folder = path.join(scratch ||= mkdtempSync(path.join(tmpdir(), "fm-model-tests-")), id), unsaved = new Map<string, Json>(); stops.set(id, stop);
  const end = async (patch: Json, keepAnswers = false) => { ending.add(id); try { await parkings.get(running); await told; await surely(() => finish(id, patch, keepAnswers)); } finally { ending.delete(id); } };
  let first: Json = {}, doing = "", told: Promise<unknown> = Promise.resolve(), used = 0, crashes = 0, was: Wait | null = null, letGo = () => undefined as void;
  const say = (what: string, wait: Wait | null = null) => { if (wait) was = wait; const mark = `${what}${wait ? `${wait.cause}${wait.next_at ?? ""}` : ""}`; pulse.set(id, { at: Date.now(), doing: what }); if (mark === doing || over()) return; doing = mark; told = told.then(() => over() ? null : patchRun(id, { doing: what, wait: was })).catch(() => null); };
  /** Another answer is saved, so whatever went wrong before is not its fault. Computing alone says nothing: it starts from the top each time. */
  const further = async () => { pulse.set(id, { at: Date.now(), doing: "" }); if (first.crashes || first.silent || first.hiccups) { first = { ...first, crashes: 0, silent: 0, hiccups: 0 }; crashes = 0; await patchRun(id, { crashes: 0, silent: 0, hiccups: 0 }); } };
  try {
    await mkdir(folder, { recursive: true });
    first = await one(RUNS, id); crashes = Number(first.crashes || 0); const projectId = text(first.project_id), asked = record(first.follow), [manifest, apple] = await Promise.all([readManifest(projectId), readAppleKeyStore().catch(() => null)]), rank = first.kind === "ask" ? 0 : 2; let answers = list(first.answers).map(record); if (first.wait && record(first.wait).cause !== "server_here") was = record(first.wait) as Wait; // how long it has been waiting for Claude survives a restart
    await patchRun(id, { version }); // which edition of the prompts and settings drew it
    let begin: Json = {};
    if (pipeline.startNeeds && pipeline.gatherStart) {
      say("data"); const coming = startOf(first, manifest, bench, pipeline); letGo = () => { void coming.then((s) => s.start.release(), () => null); }; let left = () => {};
      const { start, data } = await Promise.race([coming, new Promise<never>((_, no) => { left = () => no(stop.signal.reason); stop.signal.addEventListener("abort", left, { once: true }); if (stop.signal.aborted) left(); })]).finally(() => stop.signal.removeEventListener("abort", left));
      if (parked()) throw PARKED; await patchRun(id, { data, cost_usd: Math.max(Number(first.cost_usd)||0, Number(record(data).cost_usd)||0) }); const shared = path.join(start.folder, `made-${version}`); await mkdir(shared, { recursive: true });
      begin = { start: { files: start.files, parts: partTimes(list(record(data).parts).map(record)), missing: record(data).missing, cost_usd: record(data).cost_usd, shared } };
    }
    const answer = async (ask: Ask): Promise<Json> => {
      const ready = () => { if (parked()) throw PARKED; };
      const got = await pipeline.askClaude(ask, { apiKey: anthropicKey, signal: stop.signal, ready, onState: say, was, rank: rank ? 2 : 1, limitMs: Math.max(1000, Math.min(ANSWER_MS, LIMIT_MS - used)) }); used += got.ms; was = null; // time spent waiting for a turn is not counted
      const kept = { run: id, key: ask.key, message: got.message, ms: got.ms, created_at: now() }; try { await surely(() => saveInternalDocument(ANSWERS, answerKey(id, ask.key), { data: kept })); } catch { unsaved.set(ask.key, kept); }
      answers = [...answers.filter((a) => a.key !== ask.key), { key: ask.key, at: ask.at, version, ...(ask.words ? { words: ask.words } : {}) }]; await surely(() => patchRun(id, { answers })); await rm(ask.file, { force: true }).catch(() => null); await further(); return kept;
    };
    const follow = async () => {
      const said = await saidBefore(asked), before = await Promise.all(said.map(async (s) => ({ ...s, notes: await withShots(s.notes) }))), ids = [...new Set(said.flatMap((s) => list(s.parents).map(text)))];
      const parents = await Promise.all(list(asked.parents).map(async (p) => { const d = await drawingOf(projectId, text(p)); if (!d) throw new Error("A drawing this follows up on is gone."); return d; }));
      return JSON.parse(JSON.stringify({ text: asked.text, parents, notes: await withShots(asked.notes), before, drawings: (await Promise.all(ids.map((d) => drawingOf(projectId, d)))).filter(Boolean) }));
    };
    const deps = {
      functions: lent({
        read: reader(projectId), quad: () => quadFor(projectId), follow, answer, before: async () => JSON.parse(JSON.stringify((await one(INPUTS, text(record(first.finish).copy))).before ?? null)),
        input: async () => { const { metadata } = await one(INPUTS, text(record(first.input).copy)); if (!metadata) throw new Error("The roof this was to be built on is gone."); return JSON.parse(JSON.stringify(metadata)); },
        saveDrawing: async (drawing: Json) => { if (over()) return; await surely(() => saveInternalDocument(DRAWINGS, id, { data: { ...drawing, id, project_id: projectId } })); if (record(drawing.metadata).geometry) await patchRun(id, { sketch: sketchOf(record(drawing.metadata).geometry) }); },
        recall: async (key: string) => { const kept = unsaved.get(key) ?? await surely(() => one(ANSWERS, answerKey(id, key))); return kept.message ? { message: kept.message, ms: kept.ms ?? null } : null; },
        onUsage: (turn: Json) => noteUsage(turn, text(record(manifest.organization_ref).id), "model_test")
      }),
      data: { manifest: JSON.parse(JSON.stringify(manifest)), apple: apple ? { key: apple.key, tile_version: apple.tile_version } : null, modules: modules(), version, folder, ...begin, follows: Boolean(first.follow), onRoof: Boolean(first.input), editorScripts: path.join(pipelineFolder()!, "..", "editor_scripts") }
    };
    for (let again = answers.length > 0; ; again = true) { // those under way go before new ones, so each is over soon after it began
      const compute = () => bench(rank && again ? 1 : rank, async () => {
        if (parked()) throw PARKED; stop.signal.throwIfAborted(); say("computing"); await told; const run = await one(RUNS, id), began = Date.now();
        try { return await pipeline.stepTest!({ ...run, answers }, async (patch) => { if (!over()) await surely(() => patchRun(id, patch)); }, deps, { limitMs: Math.max(1000, LIMIT_MS - used), signal: stop.signal }); } finally { used += Date.now() - began; }
      }, () => say("line"));
      const { ask } = await (crashes ? solo(1, compute, () => say("line")) : compute());
      if (!ask) break; await answer(ask);
    }
    await end({ status: "done", reason: null, finish: null });
  } catch (error) {
    const e = error as Json & Error, said = text(e?.message || error).replace(/accessKey=[^&\s]+|sk-ant-[\w-]+/g, "***").slice(0, 400);
    if (parked()) { /* cut off by a restart: it is in line again already */ }
    else if (stop.signal.reason === STOPPED) await end(first.finish ? { ...backTo(first), reason: null } : { status: "stopped", reason: null }, !first.finish);
    else if (e?.crashed || isPassing(error)) await putBack(id, first, said, Boolean(e?.crashed));
    else await end(first.finish ? { ...backTo(first), reason: `The missing buildings could not be drawn: ${said}` } : { status: "failed", reason: said }, Boolean(e?.keep) && !first.finish);
  } finally { stops.delete(id); pulse.delete(id); letGo(); await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => null); }
}
/** An attempt that was being finished and could not be is what it was before: done, without those buildings. */
const backTo = (run: Json): Json => ({ status: "done", finish: null, ...record(record(run.finish).was) });

/** Back in line after trouble that can pass: this server's own, or a process that died. The time of the next try is stored. Too often, and it ends as failed, with its paid answers. */
async function putBack(id: string, run: Json, said: string, crashed: boolean) {
  const crashes = Number(run.crashes || 0) + (crashed ? 1 : 0), hiccups = Number(run.hiccups || 0) + (crashed ? 0 : 1);
  if (crashes >= MAX_CRASHES || hiccups >= MAX_HICCUPS) return surely(() => finish(id, run.finish ? { ...backTo(run), reason: `The missing buildings could not be drawn: ${said}` } : { status: "failed", reason: crashed ? `It broke off ${crashes} times: ${said}.` : `This server had trouble ${hiccups} times: ${said}` }, true));
  const next = laterOn(crashed ? crashes : hiccups); await surely(() => patchRun(id, { status: "waiting", doing: null, beat_at: null, crashes, hiccups, wait: { cause: "server_here", said: "This server had trouble", since: now(), next_at: next, tries: crashed ? crashes : hiccups } }));
  await saveInternalDocument(OPEN, id, { data: { id, created_at: run.created_at, ...(run.kind ? { kind: run.kind } : { n: run.n }), next_at: next } }); console.warn("[model-test] tried again later", id, said.slice(0, 200));
}

/** One pass over the open attempts: starts every one that is waiting. Exported for tests. */
export async function tickModelTests(running: Set<string>, bench: Bench) {
  const waiting = await all(OPEN); for (const v of waiting) if (v.stop) stops.get(text(v.id))?.abort(STOPPED);
  // One that computes or fetches and has not moved for hours hangs somewhere. It is let go here and goes back in line.
  for (const [id, { at, doing }] of pulse) if (!["busy", "line"].includes(doing) && Date.now() - at > STUCK_MS && running.has(id)) { stops.get(id)?.abort(STUCK); pulse.delete(id); setTimeout(() => { if (stops.get(id)?.signal.reason === STUCK) { stops.delete(id); running.delete(id); } }, 60_000).unref(); }
  const fresh = waiting.filter((v) => text(v.id) && !running.has(text(v.id)) && !(text(v.next_at) > now() && !v.stop)); if (!fresh.length || parkings.has(running)) return;
  for (const v of fresh.filter((x) => x.kind === "views")) { const key = text(v.id); running.add(key); void bench(0, () => makeViews(text(v.project_id), text(v.copy))).catch((error) => console.warn("[model-test]", key, text((error as Error)?.message || error).slice(0, 200))).finally(() => running.delete(key)); }
  for (const v of fresh.filter((x) => x.kind === "data")) { const key = text(v.id); running.add(key); void fetchData(v, bench).catch((error) => console.warn("[model-test]", key, text((error as Error)?.message || error).slice(0, 200))).finally(() => running.delete(key)); }
  const open = fresh.filter((v) => v.kind !== "views" && v.kind !== "data").sort((a, b) => Number(b.kind === "ask") - Number(a.kind === "ask") || byTime(a, b) || Number(a.n) - Number(b.n)); if (!open.length) return;
  const ready = await autoDraftReady(), { pipeline, version } = ready ? await loadPipeline() as unknown as { pipeline: Pipeline; version: string } : { pipeline: null, version: "" }; if (pipeline && !pipeline.stepTest) return; // the measure editor on this server is older; they wait for its next release
  if (pipeline) await rememberWaits(pipeline);
  const life = await lifeOf(running), signs = new Map<string, Json>();
  for (const item of open) {
    const id = text(item.id); if (parkings.has(running)) return;
    const release = await acquireFirstMeasureLock(`model_test:${id}`, { ttlMs: 30_000, waitMs: 0 }).catch(() => null); if (!release) continue;
    try {
      const run = await one(RUNS, id); if (!run.id || run.finished_at) { await deleteInternalDocument(OPEN, id); continue; }
      if (run.status === "running" && (beating(run.beat_at) || await alive(text(run.worker), life, signs))) continue; // another worker has it
      if (item.stop) { await finish(id, run.finish ? backTo(run) : { status: "stopped", reason: null }, !run.finish); continue; }
      if (!pipeline) { if (record(run.wait).cause !== "key" || run.status !== "waiting") await patchRun(id, { status: "waiting", doing: null, wait: { cause: "key", said: "There is no Anthropic key on this server", since: now() } }); continue; } // it starts once there is one
      // Silence without being put back in line means the server died. Whoever was computing may have caused it, so that counts for more.
      const died = run.status === "running", starts = Number(run.starts || 0) + 1, silent = Number(run.silent || 0) + (died ? 1 : 0), crashes = Number(run.crashes || 0) + (died && !IDLE.has(text(run.doing)) ? 1 : 0);
      if (crashes >= MAX_CRASHES || silent >= MAX_SILENT) { const reason = `The server stopped unexpectedly during ${Math.max(crashes, silent)} tries.`; await finish(id, run.finish ? { ...backTo(run), reason } : { status: "failed", reason }, true); continue; }
      if (parkings.has(running)) return; running.add(id); await patchRun(id, { status: "running", starts, crashes, silent, cut_off: false, started_at: now(), beat_at: null, worker: life, doing: "line" }).catch((error) => { running.delete(id); throw error; });
    } catch (error) { console.warn("[model-test]", id, text((error as Error)?.message || error).slice(0, 200)); continue; // the others go on; this one's turn comes again in seconds
    } finally { await release().catch(() => null); }
    void runOne(id, running, bench, pipeline!, version).catch((error) => console.warn("[model-test]", id, text((error as Error)?.message || error).slice(0, 200))).finally(() => running.delete(id));
  }
}

/** Finds attempts that nobody has in line any more, for whatever reason, and puts them back. Exported for tests. */
export async function sweepModelTests(running: Set<string>) {
  const runs = (await all(RUNS)).filter((r) => r.id && !r.finished_at && !running.has(text(r.id)) && Date.now() - Date.parse(text(r.updated_at || r.created_at)) > 60_000); let found = 0; await dropOldLives();
  for (const r of runs) { const id = text(r.id); if ((await one(OPEN, id)).id || (await one(RUNS, id)).finished_at) continue; found++; await saveInternalDocument(OPEN, id, { data: { id, created_at: r.created_at, ...(r.kind ? { kind: r.kind } : { n: r.n }) } }); }
  if (found) console.warn("[model-test] back in line after they had dropped out:", found); return found;
}

/** Draws only the buildings an attempt lacks, under its own number, from the same starting data. What it has stays as it is; the price is added. */
export async function finishRun(id: string) {
  const release = await acquireFirstMeasureLock(`model_test:${id}`, { ttlMs: 30_000, waitMs: 5_000 });
  try {
    const run = await one(RUNS, id), drawing = await one(DRAWINGS, id), had = record(run.buildings), each = list(had.list).map(record), drawn = each.filter((b) => b.drawn).flatMap((b) => list(b.pins)); if (!run.id) throw new FirstMeasureError("model_test_not_found", 404, "There is no such attempt.");
    if (run.status !== "done" || !record(drawing.metadata).geometry || stageOf(run) !== "roof" || run.kind || !drawn.length || drawn.length === each.flatMap((b) => list(b.pins)).length) throw conflict("model_test_nothing_missing", "This attempt has no missing buildings to draw.");
    const before = JSON.parse(JSON.stringify({ metadata: drawing.metadata, answer: drawing.answer ?? null, rounds: drawing.rounds ?? null, drawn, list: each, other: had.other_sf ?? 0, buildings: had, quality: run.quality, notes: run.notes, steps: run.steps ?? null, straight: run.straight ?? null, draw_ms: run.draw_ms ?? 0 })), copy = `finish-${id}-${randomBytes(4).toString("hex")}`;
    await saveInternalDocument(INPUTS, copy, { data: { id: copy, project_id: run.project_id, before, created_at: now() } });
    const was = Object.fromEntries(["quality", "notes", "steps", "rounds", "draw_ms", "finished_at", "straight", "buildings"].map((k) => [k, run[k] ?? null]));
    await patchRun(id, { status: "waiting", finish: { copy, was }, starts: 0, crashes: 0, silent: 0, hiccups: 0, wait: null, cut_off: false, reason: null, started_at: null, beat_at: null, finished_at: null });
    await saveInternalDocument(OPEN, id, { data: { id, created_at: run.created_at, n: run.n } }); return brief(await one(RUNS, id));
  } finally { await release().catch(() => null); }
}

/** Attempts keep a small sketch of their drawing. Ones made by an older version of `sketchOf` are made again. */
export async function redrawSketches() {
  const runs = await all(RUNS), old = runs.filter((r) => r.sketch && record(r.sketch).v !== SKETCH_V); if (!old.length) return runs;
  await Promise.all(old.map(async (r) => { const sketch = sketchOf(record((await one(DRAWINGS, text(r.id))).metadata).geometry); await patchRun(text(r.id), { sketch: sketch ?? { ...record(r.sketch), v: SKETCH_V } }); })); return all(RUNS);
}

export function startModelTests(app: FastifyInstance) {
  registerPhotos(app, houses); registerExteriorTests(app);
  // `?runs=1` leaves out the properties and the texts of prompts, for a page that is only waiting for attempts.
  app.get("/admin/model-tests", async (request) => {
    const only = record(request.query).runs === "1", [runs, notes, { prompts, messages, ...options }, places, versions] = await Promise.all([redrawSketches(), all(NOTES), one(STATE, "options"), only ? null : houses(), only ? null : all(PROMPTS)]);
    return { ok: true, claude: await claudeWaits(), runs: runs.map(brief).sort((a, b) => text((a as Json).created_at).localeCompare(text((b as Json).created_at))), notes, options: only ? options : { ...options, prompts, messages }, ...(places ? { houses: places } : {}), ...(versions ? { prompts: versions.sort(byTime) } : {}) };
  });
  app.post("/admin/model-tests/runs", async (request) => {
    const body = record(request.body), projectId = text(body.project_id); if (!projectId) throw bad("Pick a property first.");
    return { ok: true, runs: await addRuns(projectId, list(body.choices).map(record), Math.floor(Number(body.count) || 1), body.follow ? record(body.follow) : null, body.again === true, text(body.roof), body) };
  });
  app.post("/admin/model-tests/prompts", async (request) => ({ ok: true, prompt: await savePrompt(record(request.body)) }));
  app.post("/admin/model-tests/prompts/:id/delete", async (request) => { await deleteInternalDocument(PROMPTS, text(record(request.params).id)); return { ok: true }; });
  // Everything about one attempt, its drawing included: what the editor opens, and what to read when looking into it.
  app.get("/admin/model-tests/runs/:id", async (request) => {
    const id = text(record(request.params).id), run = await one(RUNS, id); if (!run.id) throw new FirstMeasureError("model_test_not_found", 404, "There is no such attempt.");
    return { ok: true, run, note: await one(NOTES, `run-${id}`), drawing: await one(DRAWINGS, id) };
  });
  app.post("/admin/model-tests/runs/:id/stop", async (request) => {
    const id = text(record(request.params).id), release = await acquireFirstMeasureLock(`model_test:${id}`, { ttlMs: 30_000, waitMs: 5_000 });
    try {
      const run = await one(RUNS, id), { status } = run; if (status === "waiting") { await finish(id, run.finish ? backTo(run) : { status: "stopped", reason: null }, !run.finish); return { ok: true }; }
      if (status !== "running") throw conflict("model_test_over", "It is over already."); await saveInternalDocument(OPEN, id, { data: { id, stop: true } }); return { ok: true, soon: true }; // the worker that has it sees this within seconds
    } finally { await release().catch(() => null); }
  });
  app.post("/admin/model-tests/runs/:id/retry", async (request) => ({ ok: true, run: await retryRun(text(record(request.params).id)) }));
  app.post("/admin/model-tests/runs/:id/finish", async (request) => ({ ok: true, run: await finishRun(text(record(request.params).id)) }));
  app.post("/admin/model-tests/houses", async (request) => {
    const body = record(request.body), manifest = await readManifest(text(body.project_id)), projectId = text(manifest.id) || text(body.project_id); if (isAnswerProject(manifest)) throw bad("That is a person's finished drawing, kept to compare with. Pick the test copy.");
    await saveInternalDocument(HOUSES, projectId, { data: { project_id: projectId, address: manifest.address, kind: projectKind(record(manifest), body.kind), added_at: now() } }); return { ok: true, project_id: projectId };
  });
  app.get("/admin/model-tests/houses/:id/sketch", async (request) => { const id = text(record(request.params).id), drawing = await drawingOf(id, `first-${id}`); return { ok: true, sketch: sketchOf(record(drawing?.metadata).geometry), drawing: drawing ? { metadata: drawing.metadata } : null }; });
  // The fix window's pictures. The first ask lines them up; the page asks again until they are ready. `?again=1` retries after a failure.
  app.get("/admin/model-tests/houses/:id/views", async (request) => {
    // ?copy=<id>: from that copy of the starting data. `copy` in the answer says which set it is; when that copy is gone, the property's own.
    const id = text(record(request.params).id), asked = text(record(request.query).copy), copy = asked ? (await keptFor(id)).copies?.[asked] : undefined, key = copy?.id ?? id, made = await one(VIEWS, key), same = !copy || made.parts === partsKey(Object.values(copy.parts));
    if ((made.status === "failed" || (made.status === "ready" && made.v === VIEWS_V && same)) && record(request.query).again !== "1") return { ok: true, views: made };
    await readManifest(id); if (!(await one(OPEN, `views-${key}`)).id) { if (made.status) await saveInternalDocument(VIEWS, key, { data: { status: "making" } }); await saveInternalDocument(OPEN, `views-${key}`, { data: { id: `views-${key}`, kind: "views", project_id: id, ...(copy ? { copy: copy.id } : {}), created_at: now() } }); }
    return { ok: true, views: { status: "making" } };
  });
  // What attempts on a property start from: which copies are kept, what each part took and cost, and what could not be had. Fetching is the worker's work.
  app.get("/admin/model-tests/houses/:id/data", async (request) => {
    const id = text(record(request.params).id), [kept, { starting }, open] = await Promise.all([keptFor(id), one(STATE, "options"), one(OPEN, `data-${id}`)]), copies = Object.values(kept.copies ?? {}).sort((a, b) => b.made_at.localeCompare(a.made_at));
    return { ok: true, data: { supported: Boolean(starting), companion: env.dataEnvironment==="development" && Boolean(record(record(starting).format).companion), working: open.id ? (open.forget ? "forgetting" : "fetching") : null, current: kept.current ?? null, copies, missing: kept.missing ?? {}, failed: kept.failed ?? null } };
  });
  // What was sent with a full exterior order, and which of its videos have had stills taken from them.
  app.get("/admin/model-tests/houses/:id/stills", async (request) => {
    const id = text(record(request.params).id), [manifest, index] = await Promise.all([readManifest(id), one(STILLS, id)]), made = record(index.videos);
    return { ok: true, footage: { photos: list(record(manifest).elevation_photos).length, videos: videosOf(record(manifest)).map((v) => { const m = record(made[text(v.file_name)]); return { file: v.file_name, view: v.view ?? "", ready: Boolean(m.at), failed: m.failed ?? null, ...cutFacts(m) }; }) } };
  });
  app.post("/admin/model-tests/houses/:id/stills", { bodyLimit: 16 * 1024 * 1024 }, async (request) => { await keepStills(text(record(request.params).id), record(request.body)); return { ok: true }; });
  const lineUp = async (id: string, more: Json) => { await readManifest(id); if ((await one(OPEN, `data-${id}`)).id) throw conflict("model_test_data_busy", "It is being fetched already."); await saveInternalDocument(OPEN, `data-${id}`, { data: { id: `data-${id}`, kind: "data", project_id: id, ...more, created_at: now() } }); return { ok: true }; };
  app.post("/admin/model-tests/houses/:id/data", async (request) => lineUp(text(record(request.params).id), { ...photoOptions(record(request.body)), ...(record(request.body).again === true ? { again: randomBytes(8).toString("hex") } : {}) }));
  app.post("/admin/model-tests/houses/:id/data/delete", async (request) => {
    const id = text(record(request.params).id); if ((await all(RUNS)).some((r) => r.project_id === id && !r.finished_at)) throw conflict("model_test_data_used", "Attempts on this property are still using it. Wait for them, or stop them first."); return lineUp(id, { forget: true });
  });
  const picture = (reply: FastifyReply, image: unknown, type: string) => { if (!image) throw new FirstMeasureError("model_test_not_found", 404, "There is no such picture."); return reply.header("cache-control", "private, max-age=86400").header("x-content-type-options", "nosniff").type(type).send(Buffer.from(String(image), "base64")); };
  app.get("/admin/model-tests/houses/:id/views/:layer", async (request, reply) => { const p = record(request.params); return picture(reply, (await one(VIEWS, `${text(record(request.query).copy) || text(p.id)}-${text(p.layer)}`)).image, "image/jpeg"); });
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
    if ("input_roof" in body) { // the roof new exterior attempts are built on; those there are keep the copy they were made from
      const id = text(body.input_roof), projectId = target.slice(6); if (!target.startsWith("house-") || (id && !await drawingOf(projectId, id)) || (id && !id.startsWith("first-") && stageOf(await one(RUNS, id)) !== "roof")) throw bad("That is not a finished roof of this property."); patch.input_roof = id || null;
    }
    if ("facts" in body) patch.facts = record(body.facts); // known answers to compare with, such as how many faces a person drew
    await saveInternalDocument(NOTES, target, { data: patch }); return { ok: true, note: await one(NOTES, target) };
  });

  if (!shouldRunFirstMeasureBackgroundProcessor()) return;
  // How many compute at the same moment, not how many run.
  const running = new Set<string>(), bench = workbench(placesFor(process.env.FIRSTMEASURE_MODEL_TEST_COMPUTE)); let busy = false, told = "", swept = 0;
  // Only the worker says what can be run, because it is the one that runs it. A new approach is offered as soon as it arrives.
  const tell = async () => { const { pipeline, version } = await loadPipeline() as unknown as { version: string; pipeline: { testOptions?: () => Promise<Json> } }, ready = await autoDraftReady(), key = `${version} ${ready}`; if (key === told || !pipeline.testOptions) return; await saveInternalDocument(STATE, "options", { data: { ...await pipeline.testOptions(), version, ready, most: MOST_PER_CLICK } }, { replace: true }); told = key; };
  const timer = setInterval(() => { if (busy) return; busy = true; void tell().catch((error) => app.log.warn({ err: error }, "model test options failed")).then(async () => { if (Date.now() - swept > SWEEP_MS) { swept = Date.now(); await sweepModelTests(running).catch((error) => app.log.warn({ err: error }, "model test sweep failed")); } }).then(() => tickModelTests(running, bench)).catch((error) => app.log.warn({ err: error }, "model test check failed")).finally(() => { busy = false; }); }, 4_000);
  const park = () => { clearInterval(timer); return parkModelTests(running); }, stopping = () => { void park(); }; process.once("SIGTERM", stopping);
  timer.unref(); app.addHook("onClose", async () => { process.removeListener("SIGTERM", stopping); await park(); await dropKeptFiles(); });
}
