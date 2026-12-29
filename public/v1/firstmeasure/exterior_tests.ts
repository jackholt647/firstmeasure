/**
 * Full exteriors for the Model tests page, copied from finished orders. Development only.
 *
 * Each house is two projects. The test project holds only what an attempt may see: the roof pictures, the height map and the customer's footage. The answer
 * project holds what the person drew. Nothing in the test project points at the answer: the link is in the house's note, which attempts are never given.
 * Both keep the status "model_test" whatever happens to them, so they are in no queue, are never sent and are never billed.
 * See docs/architecture/auto-draft.md.
 */
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import type { FastifyInstance } from "fastify";

import { deleteInternalDocument, listInternalDocuments, readInternalDocument, saveInternalDocument } from "../internal/storage.js";
import { env } from "../src/config/env.js";
import { isFirstMeasurePostgresEnabled, queryPostgres } from "../src/database/postgres.js";
import { deleteProjectArtifact, isSpacesArtifactStorageEnabled } from "../src/storage/project_artifacts.js";
import { conflict, FirstMeasureError } from "./errors.js";
import { forgetData } from "./model_test_data.js";
import { forgetStills } from "./model_tests.js";
import { createProject, listProjectFiles, projectDir, readArtifact, readManifest, saveManifest, type ProjectManifest } from "./storage.js";

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? "").trim();
const bad = (message: string) => new FirstMeasureError("invalid_exterior_test", 400, message);

/** What an attempt may read, and so all a test project may hold. */
const SOURCE = /^(azure\.png|google\.png|rgb\.tif|dsm\.tif|mask\.tif|insights\.json|structure-\d+-(rgb|dsm|mask)\.tif|structure-supplemental-status\.json|customer-reference-\d+\.(jpg|jpeg|png|webp|mp4|mov|webm))$/;
const ANSWER = /^(azure\.png|google\.png|rgb\.tif|dsm\.tif|mask\.tif|insights\.json|app_metadata\.json|pdf_state\.json)$/;
/** Files of a finished measurement. An attempt never needs one, so it is never given one, whatever project it is about. */
export const isAnswerFile = (name: string) => /^(app_metadata|pdf_state|branding).*\.json$|\.xml$|\.pdf$|^editor-history|\.bin$/i.test(name);
/** Thumbnails and such that the server makes by itself. */
const own = (name: string) => /^(manifest\.json|project\.json|\.|thumb|quad|google3d)/i.test(name) || name.includes("/");

const kindOf = (manifest: unknown) => text(record(record(manifest).model_test).kind);
export const isAnswerProject = (manifest: unknown) => kindOf(manifest) === "exterior_answer";
const devOnly = () => { if (env.dataEnvironment === "production" || env.isProduction) throw new FirstMeasureError("development_only", 403, "Model test copies are only made in development."); };

const view = (item: unknown) => { const v = record(item); return { file_name: text(v.file_name), original_name: text(v.file_name), ...(v.content_type ? { content_type: text(v.content_type) } : {}), view: text(v.view), elevation_view: text(v.view), structure: Number(v.structure) || 0 }; };

/** Makes the two empty projects of one house. The files are uploaded to them afterwards, and `finishExterior` checks and lists it. */
export async function startExterior(body: Json) {
  devOnly(); const address = text(body.address), lat = Number(body.lat), lng = Number(body.lng), source = text(body.source); if (!address || !body.lat || !body.lng || !Number.isFinite(lat) || !Number.isFinite(lng)) throw bad("An address and a location are needed.");
  const make = async (kind: string, more: Json) => {
    const id = `exteriors_${randomBytes(16).toString("hex")}`, pins = list(body.pins).map(record).map((p) => ({ lat: Number(p.lat), lng: Number(p.lng) })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    await createProject({ id, address, lat, lng, pins, project_type: text(body.project_type) || "residential", measurement_scope: "full_house", status: "model_test" }, { customerExteriors: true });
    await saveManifest(id, { ...await readManifest(id), status: "model_test", model_test: { kind }, report_release_hold_enabled: false, ...more } as ProjectManifest); return id;
  };
  const test = await make("exterior", { elevation_photos: list(body.photos).map(view), exterior_reference_videos: list(body.videos).map(view) });
  return { test, answer: await make("exterior_answer", {}), source };
}

/** Checks that the files are complete and that nothing of the answer is among them, then puts the house on the page. */
export async function finishExterior(id: string, body: Json) {
  devOnly(); const manifest = await readManifest(id), answer = text(body.answer), facts = record(body.facts); if (kindOf(manifest) !== "exterior" || !isAnswerProject(await readManifest(answer))) throw bad("Those are not a test copy and its answer.");
  const names = async (project: string, allowed: RegExp) => { const all = (await listProjectFiles(project)).map((f) => f.name).filter((n) => !own(n)), wrong = all.filter((n) => !allowed.test(n)); if (wrong.length) throw bad(`These do not belong in ${project === id ? "a test copy" : "an answer"}: ${wrong.slice(0, 5).join(", ")}`); return new Set(all); };
  const files = await names(id, SOURCE), answers = await names(answer, ANSWER); for (const n of ["azure.png", "rgb.tif", "dsm.tif", "mask.tif"]) if (!files.has(n)) throw bad(`${n} is missing.`);
  // Close-ups of single buildings, one per pin. An order can hold some that show a neighbour instead; its status file says which are right.
  const near = [...files].filter((n) => /^structure-\d+-/.test(n)), status = near.length ? record(await readArtifact(id, "structure-supplemental-status.json").then((f) => JSON.parse(Buffer.from(f.content).toString("utf8"))).catch(() => null)) : {}, ready = new Set(list(status.structures).map(record).filter((s) => s.status === "ready").map((s) => Number(s.structure_index)));
  const stray = near.filter((n) => !ready.has(Number(n.split("-")[1]))); if (stray.length) throw bad(`These close-ups are not listed as ready: ${stray.slice(0, 5).join(", ")}`);
  if (!answers.has("app_metadata.json")) throw bad("The answer has no drawing.");
  const footage = [...list(manifest.elevation_photos), ...list(manifest.exterior_reference_videos)].map((v) => text(record(v).file_name)), lost = footage.find((n) => !files.has(n)); if (!footage.length) throw bad("There is no footage."); if (lost) throw bad(`${lost} was not uploaded.`);
  const at = new Date().toISOString(), note = record((await readInternalDocument("model_test_notes", `house-${id}`))?.data);
  await saveInternalDocument("model_test_notes", `house-${id}`, { data: { target: `house-${id}`, facts: { ...record(note.facts), ...facts, answer }, updated_at: at } });
  await saveInternalDocument("model_test_houses", id, { data: { project_id: id, address: manifest.address, kind: "exterior", added_at: at } });
  return { project_id: id, answer, files: files.size };
}

/** Removes a copy, its answer and everything the page keeps about it. Only ever touches projects that were made here. */
export async function deleteExterior(id: string) {
  devOnly(); const manifest = await readManifest(id); if (kindOf(manifest) !== "exterior") throw bad("That is not a full exterior test copy.");
  const every = async (name: string) => (await listInternalDocuments(name)).map((d) => ({ id: text(d.id), data: record(d.data) })).filter((d) => d.data.project_id === id);
  const runs = await every("model_test_runs"); if (runs.some((r) => ["waiting", "running"].includes(text(r.data.status)))) throw conflict("model_test_running", "Stop its attempts first.");
  const answer = text(record(record((await readInternalDocument("model_test_notes", `house-${id}`))?.data).facts).answer);
  for (const run of runs) for (const name of ["model_test_drawings", "model_test_open", "model_test_runs", "model_test_notes"]) await deleteInternalDocument(name, run.id).catch(() => null);
  for (const input of await every("model_test_inputs")) await deleteInternalDocument("model_test_inputs", input.id);
  await forgetStills(id); await forgetData(id); const gone = [id]; await wipe(id); if (answer && isAnswerProject(await readManifest(answer).catch(() => null))) { await wipe(answer); gone.push(answer); }
  await deleteInternalDocument("model_test_houses", id).catch(() => null); await deleteInternalDocument("model_test_notes", `house-${id}`).catch(() => null); return { deleted: gone, attempts: runs.length };
}
async function wipe(id: string) {
  if (!kindOf(await readManifest(id)).startsWith("exterior")) throw bad("That project was not made for tests.");
  if (isSpacesArtifactStorageEnabled()) for (const file of await listProjectFiles(id)) await deleteProjectArtifact(id, file.name);
  await rm(projectDir(id), { recursive: true, force: true });
  if (isFirstMeasurePostgresEnabled()) { await queryPostgres("DELETE FROM projects WHERE id=$1 AND manifest_json->'model_test' IS NOT NULL", [id]); return; }
  const index = await import("./project_index.js"); index.getFirstMeasureProjectIndexDb().prepare("DELETE FROM projects WHERE id = ?").run(id);
}

export function registerExteriorTests(app: FastifyInstance) {
  const id = (request: { params: unknown }) => text(record(request.params).id);
  app.post("/admin/model-tests/exteriors", async (request) => ({ ok: true, ...await startExterior(record(request.body)) }));
  app.post("/admin/model-tests/exteriors/:id/finish", async (request) => ({ ok: true, ...await finishExterior(id(request), record(request.body)) }));
  app.post("/admin/model-tests/exteriors/:id/delete", async (request) => ({ ok: true, ...await deleteExterior(id(request)) }));
}
