/**
 * Auto draft: orders placed with `auto_draft: true` are drafted by software and sent to QA through the normal editor.
 *
 * This file is the server's side only: the order flag, a small queue of its own, the drafting account's session and the
 * cost records. The drafting itself is in `measure/internal/.auto_draft/`, loaded from the running editor release, so it
 * changes without a platform release. Only the worker needs the Anthropic key. Where it has none (or no such folder), it
 * passes a flagged order straight to the drafting queue. See docs/architecture/auto-draft.md.
 */
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";

import { env } from "../src/config/env.js";
import { PROVIDER_KEYS_PATH } from "../src/config/provider_keys.js";
import { deleteInternalDocument, listInternalDocuments, readInternalDocument, readInternalUser, saveInternalDocument, saveInternalUser } from "../internal/storage.js";
import { createAuthSession, deleteAuthSession } from "../platform/storage.js";
import { readAppleKeyStore } from "./apple.js";
import { shouldRunFirstMeasureBackgroundProcessor } from "./background_role.js";
import { alive, claudeWaits, endLife, isPassing, lent, lifeOf, placesFor, rememberWaits, surely, workbench, type Ask, type Bench, type Wait } from "./drafting.js";
import { conflict } from "./errors.js";
import { acquireFirstMeasureLock } from "./locks.js";
import { releaseAssignment, releaseReservation, reserveProject } from "./queue.js";
import { patchManifest, readAppMetadata, readArtifact, readManifest, saveAppMetadata, saveManifest } from "./storage.js";

type Json = Record<string, unknown>;
const COLLECTION = "auto_drafts";
const OPEN = "auto_draft_open"; // one small document per unfinished order, so the worker never reads the whole history
const STATE = "auto_draft_state", ANSWERS = "auto_draft_answers";
const POLL_MS = 5_000;
const MAX_ATTEMPTS = 3; // a retry reuses the paid drawing, so it only costs time
const RETRY_MS = 60_000;
/** When a person gets the order instead: after Claude has refused for this long, after this much work of its own, or after this long in all without a drawing. */
const PATIENCE_MS = Math.max(1, Number(process.env.FIRSTMEASURE_AUTO_DRAFT_PATIENCE_MIN) || 7) * 60_000, LIMIT_MS = 13 * 60_000, ORDER_MS = 45 * 60_000, STUCK_MS = 6 * 3_600_000, SWEEP_MS = 5 * 60_000;
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DRAFTER = {
  email: String(process.env.FIRSTMEASURE_AUTO_DRAFT_EMAIL || "drafting-desk@internal.invalid").trim().toLowerCase(),
  name: String(process.env.FIRSTMEASURE_AUTO_DRAFT_NAME || "Drafting Desk").trim()
};

const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const text = (value: unknown) => String(value ?? "").trim();
const now = () => new Date().toISOString();

export const wantsAutoDraft = (order: unknown) => record(order).auto_draft === true;

/** Throws when the database cannot be asked just now: that is not the same as having no key. The key saved on the provider keys page first (integrations/provider-app-keys.ts), then this server's own settings. */
export async function anthropicKey() {
  const saved = text(record(record((await readInternalDocument("server_config", "firstmeasure_auto_draft_api_key"))?.data)).value);
  if (saved) return saved;
  const direct = text(process.env.FIRSTMEASURE_AUTO_DRAFT_API_KEY || process.env.ANTHROPIC_API_KEY);
  if (direct) return direct;
  try { return text(record(record(JSON.parse(readFileSync(PROVIDER_KEYS_PATH, "utf8"))).anthropic).api_key); } catch { return ""; }
}

export function pipelineFolder() {
  const roots = [process.env.FIRSTMEASURE_EDITOR_RUNTIME_ROOT?.trim(), path.resolve(process.cwd(), "../measure/internal"), path.resolve(MODULE_DIR, "../../measure/internal"), path.resolve(MODULE_DIR, "../../../measure/internal")];
  return roots.filter(Boolean).map((root) => path.join(root!, ".auto_draft")).find((folder) => existsSync(path.join(folder, "index.mjs.php"))) || "";
}

/**
 * The pipeline's files end in .php and start with a line that answers 404, so no web server shows them. That line is taken off
 * into a private temporary folder, one per version: a new editor release is picked up at the next order, without a restart.
 */
const unpacked = new Map<string, string>();
export function unpackPipeline(folder: string) {
  const files = readdirSync(folder).filter((name) => name.endsWith(".php")).sort().map((name) => [name.slice(0, -4), readFileSync(path.join(folder, name), "utf8").replace(/^<\?php[^\n]*\n/, "")] as const);
  const version = createHash("sha256").update(JSON.stringify(files)).digest("hex"), known = unpacked.get(version);
  if (known && existsSync(path.join(known, "index.mjs"))) return path.join(known, "index.mjs");
  const target = mkdtempSync(path.join(tmpdir(), "fm-auto-draft-")); for (const [name, content] of files) writeFileSync(path.join(target, name), content);
  unpacked.set(version, target); return path.join(target, "index.mjs");
}

/** The drafting pipeline of the running editor release, and which edition of it this is. */
export async function loadPipeline() {
  const folder = pipelineFolder(); if (!folder) throw new Error("this server has no drafting pipeline");
  const file = unpackPipeline(folder), version = [...unpacked].find(([, at]) => path.join(at, "index.mjs") === file)?.[0].slice(0, 12) || "";
  return { pipeline: await import(/* @vite-ignore */ pathToFileURL(file).href) as Json, version };
}

export const autoDraftReady = async () => process.env.FIRSTMEASURE_AUTO_DRAFT !== "off" && Boolean(pipelineFolder() && await anthropicKey());

async function readRecord(projectId: string) { return record((await readInternalDocument(COLLECTION, projectId))?.data); }
async function patchRecord(projectId: string, patch: Json) {
  await saveInternalDocument(COLLECTION, projectId, { data: { ...patch, ...(patch.finished_at ? { doing: null, wait: null, handing: null } : {}), updated_at: now() } });
  if (!patch.finished_at) return; const { answers } = await readRecord(projectId); await deleteInternalDocument(OPEN, projectId);
  if (Array.isArray(answers) && answers.length) { for (const a of answers) await deleteInternalDocument(ANSWERS, answerKey(projectId, text(record(a).key))).catch(() => null); await saveInternalDocument(COLLECTION, projectId, { data: { answers: [] } }); }
}

/** Called once when a flagged order is created: keeps it out of the drafting queue and lines it up here. Never fails an order. */
export async function requestAutoDraft(projectId: string) {
  try {
    // In line first: cut off at any point, the order is found again, and never stays reserved for an account that does not know of it.
    const manifest = await readManifest(projectId);
    await patchRecord(projectId, { lined_up: false, project_id: projectId, address: manifest.address, organization_id: text(record(manifest.organization_ref).id), status: "waiting", attempts: 0, requested_at: now(), turns: [], cost_usd: 0 });
    await saveInternalDocument(OPEN, projectId, { data: { project_id: projectId, requested_at: now() } });
    await reserveProject(projectId, { reserved_for: DRAFTER }); await patchRecord(projectId, { lined_up: true });
    return true;
  } catch (error) {
    console.warn(JSON.stringify({ event: "auto_draft_request_failed", project_id: projectId, message: String((error as Error)?.message || error).slice(0, 200) }));
    await releaseReservation(projectId, {}).catch(() => null);
    await patchRecord(projectId, { status: "handed_over", reason: "it could not be lined up", finished_at: now() }).catch(() => null);
    return false;
  }
}

/** Lines up an order that went to people once more, with the drawing already paid for. Refused once a person has it. */
export async function sendAutoDraftAgain(projectId: string) {
  const saved = await readRecord(projectId);
  if (text(saved.status) !== "handed_over" || !saved.answer) throw conflict("auto_draft_no_drawing", "There is no saved drawing to send again.");
  const manifest = await readManifest(projectId), workflow = record(manifest.workflow);
  if (!["requeue", "queued", "ready"].includes(text(manifest.status)) || text(record(workflow.assigned_to).email) || text(record(workflow.reserved_to).email)) throw conflict("auto_draft_taken", "Someone already has this order.");
  await reserveProject(projectId, { reserved_for: DRAFTER });
  await patchManifest(projectId, { status: "ready" });
  await patchRecord(projectId, { status: "waiting", attempts: 0, reason: null, retry_at: null, finished_at: null, begun_at: null, started_at: null, wait: null, doing: null, cut_off: false, handing: null });
  await saveInternalDocument(OPEN, projectId, { data: { project_id: projectId, requested_at: now() } });
}

/** The drafting account: a technician nobody can sign in to (no password), always shown offline so QA corrections go to people. */
async function drafterSession() {
  // One at a time: several drafts starting together on a new server would each try to create the account.
  const release = await acquireFirstMeasureLock("auto_draft:account", { ttlMs: 60_000, waitMs: 45_000 });
  try { return await openDrafterSession(); } finally { await release().catch(() => null); }
}

async function openDrafterSession() {
  const existing = await readInternalUser(DRAFTER.email).catch(() => null);
  const user = existing ?? await saveInternalUser({ id: DRAFTER.email, email: DRAFTER.email, name: DRAFTER.name, role: "technician", account_type: "employee", status: "active", department: "production", is_offline: true });
  const { ensureInternalUserPlatformLogin } = await import("../internal/api.js");
  const login = await ensureInternalUserPlatformLogin(user as Json);
  const { sessionId, session } = await createAuthSession({ identity_id: login.identity_id, organization_id: login.org_id, user_id: login.user_id, role: login.role, ttl_seconds: 1800, metadata: { source: "auto_draft" } });
  const signature = createHmac("sha256", env.platformSessionSecret).update(sessionId).digest("base64url");
  return { sessionId, value: `${sessionId}.${signature}`, csrf: text(record(session).csrf_token) };
}

/** The worker has no web server of its own, and PUBLIC_BASE_URL is unset on some servers, so it opens the environment's public site. */
export const editorUrl = () => text(process.env.FIRSTMEASURE_AUTO_DRAFT_EDITOR_URL)
  || `${text(process.env.PUBLIC_BASE_URL) ? env.publicBaseUrl : env.dataEnvironment === "production" ? "https://app.1m8.ai" : "https://dev.1m8.ai"}/measure/internal/editor.php`;

async function browserPath() {
  const list = [process.env.FIRSTMEASURE_PDF_BROWSER, "/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/chromium", "/snap/bin/chromium", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  const found = list.find((file) => file && existsSync(file)); if (!found) throw new Error("no browser on this server"); return found;
}

/** Assigns the reserved project to the drafting account, as claiming it from the queue would. */
async function claim(projectId: string) {
  const manifest = await readManifest(projectId), workflow = record(manifest.workflow), holder = text(record(workflow.assigned_to).email).toLowerCase();
  if (holder && holder !== DRAFTER.email) throw Object.assign(new Error("someone else is drafting it"), { taken: true });
  if (holder) return manifest;
  const reserved = text(record(workflow.reserved_to).email).toLowerCase();
  if (reserved && reserved !== DRAFTER.email) throw Object.assign(new Error("it is reserved for someone else"), { taken: true });
  manifest.workflow = { ...workflow, assigned_to: DRAFTER, assigned_at: now(), reserved_to: null, reserved_at: null, history: [...(Array.isArray(workflow.history) ? workflow.history : []), { ts: now(), event: "claimed_new", actor: DRAFTER }] };
  manifest.status = "in_progress";
  await saveManifest(projectId, manifest);
  return readManifest(projectId);
}

/** Gives the order to the people in the drafting queue. The draft's geometry stays out of it: they start clean. Cut short, it is done again from the start. */
async function handToPeople(projectId: string, reason: string, status = "handed_over") {
  await surely(() => patchRecord(projectId, { handing: reason.slice(0, 400) }));
  await surely(async () => {
    const here = (error: unknown) => { if (isPassing(error)) throw error; return null; }, held = (m: Json | null) => text(record(record(m?.workflow).assigned_to).email).toLowerCase() === DRAFTER.email && text(m?.status) === "in_progress"; // here: only what cannot pass may be skipped
    await releaseReservation(projectId, {}).catch(here); const manifest = await readManifest(projectId).catch(here) as Json | null; if (!held(manifest)) return;
    const metadata = record(await readAppMetadata(projectId).catch(here)); if (metadata.geometry) { delete metadata.geometry; await saveAppMetadata(projectId, metadata).catch(here); }
    await releaseAssignment(projectId, {}).catch(here); if (held(await readManifest(projectId) as Json)) throw new Error("the order is still with the drafting account");
  });
  await surely(() => patchRecord(projectId, { status, reason: reason.slice(0, 400), finished_at: now() }));
}

/** Paid answers of an unfinished order, given back when it goes on from the top. */
const answerKey = (projectId: string, key: string) => `${projectId}-${key.replace(/[^\w-]/g, "")}`;
type Saved = { message: string; ms: number };
type Pipeline = {
  stepOrder?: (r: Json, save: (p: Json) => Promise<void>, deps: Json, options: Json) => Promise<{ ask?: Ask }>; sendOrder: (r: Json, save: (p: Json) => Promise<void>, deps: Json, options: Json) => Promise<unknown>;
  askClaude: (ask: Ask, options: Json) => Promise<Saved>; notSuitable: (m: Json) => string;
};
/** Where orders compute, and where their browsers run that send the drawings to QA. An order that waits for Claude is at neither. */
export type OrderBenches = { compute: Bench; browser: Bench };
export const orderBenches = (size = placesFor(process.env.FIRSTMEASURE_AUTO_DRAFT_COMPUTE)): OrderBenches => ({ compute: workbench(size), browser: workbench(size) });

const PARKED = new Error("the server is stopping"), parkings = new WeakMap<Set<string>, Promise<void>>();
/** The worker is stopping, usually for a release: its orders are in line again at once, and this is not one of their tries. */
export function parkAutoDrafts(running: Set<string>) {
  const under = parkings.get(running); if (under) return under; endLife(running);
  const parking = Promise.all([...running].map(async (id) => { if (!(await readRecord(id)).finished_at) await patchRecord(id, { status: "waiting", cut_off: true, doing: null }); }).map((p) => p.catch(() => null))).then(() => undefined); parkings.set(running, parking); return parking;
}

/**
 * One order, from start to end. Like a test attempt it computes in short pieces and holds nothing while Claude answers. What it may take is limited, because
 * customers wait: Claude refusing for PATIENCE_MS, LIMIT_MS of its own work, or ORDER_MS in all without a drawing, and a person gets it.
 */
async function draftOne(projectId: string, running: Set<string>, benches: OrderBenches, pipeline: Pipeline, version: string, life: string) {
  const manifest = await readManifest(projectId), saved = await readRecord(projectId), unsuitable = pipeline.notSuitable(manifest);
  if (unsuitable) return handToPeople(projectId, unsuitable);
  const idle = saved.status === "drafting" && ["claude", "busy", "line"].includes(text(saved.doing)), attempts = Number(saved.attempts || 0) + (saved.cut_off || idle ? 0 : 1); if (attempts > MAX_ATTEMPTS) return handToPeople(projectId, text(saved.reason) || "the server stopped during every try");
  const stop = new AbortController(), parked = () => parkings.has(running), folder = await mkdtemp(path.join(tmpdir(), "fm-order-")), save = async (patch: Json) => { if (!parked()) await surely(() => patchRecord(projectId, patch)); };
  let sessionId = "", doing = "", told: Promise<unknown> = Promise.resolve(), used = 0, was = saved.wait ? record(saved.wait) as Wait : null, late: NodeJS.Timeout | undefined;
  const say = (what: string, wait: Wait | null = null) => { if (wait) was = wait; const mark = `${what}${wait ? `${wait.cause}${wait.next_at ?? ""}` : ""}`; if (mark === doing || parked()) return; doing = mark; told = told.then(() => save({ doing: what, wait: was })).catch(() => null); };
  try {
    const claimed = await claim(projectId), began = Date.parse(text(saved.begun_at)) || Date.now();
    await save({ status: "drafting", attempts, worker: life, cut_off: false, doing: "line", retry_at: null, started_at: text(saved.started_at) || now(), begun_at: new Date(began).toISOString() });
    if (!saved.answer) { late = setTimeout(() => stop.abort(Object.assign(new Error("it could not be drafted in time"), { final: true })), Math.max(0, began + ORDER_MS - Date.now())); late.unref(); }
    const apple = await readAppleKeyStore().catch(() => null), file = (name: string) => import.meta.resolve(name), unsaved = new Map<string, Json>(); let answers = (Array.isArray(saved.answers) ? saved.answers : []).map(record);
    const functions = lent({
      read: async (name: string) => { try { return Buffer.from((await readArtifact(projectId, name)).content); } catch (error) { if (isPassing(error)) throw error; return null; } },
      readMetadata: () => readAppMetadata(projectId), saveMetadata: async (value: unknown) => { if (parked()) throw PARKED; await saveAppMetadata(projectId, value); },
      recall: async (key: string) => { const kept = unsaved.get(key) ?? record((await surely(() => readInternalDocument(ANSWERS, answerKey(projectId, key))))?.data); return kept.message ? { message: kept.message, ms: kept.ms ?? null } : null; },
      onUsage: (turn: Json) => noteUsage(turn, text(saved.organization_id))
    });
    const data = { manifest: JSON.parse(JSON.stringify(claimed)), apple: apple ? { key: apple.key, tile_version: apple.tile_version } : null, modules: { sharp: file("sharp"), geotiff: file("geotiff"), playwright: file("playwright-core") }, version, folder };
    const work = <T>(bench: Bench, what: string, piece: (record: Json, options: Json) => Promise<T>) => bench(1, async () => {
      if (parked()) throw PARKED; stop.signal.throwIfAborted(); if (used >= LIMIT_MS) throw Object.assign(new Error("the draft took too long"), { final: true }); say(what); await told; const from = Date.now();
      try { return await piece({ ...await readRecord(projectId), answers }, { limitMs: LIMIT_MS - used, signal: stop.signal }); } finally { used += Date.now() - from; }
    }, () => say("line"));
    while (!(await readRecord(projectId)).answer) {
      const { ask } = await work(benches.compute, "computing", (r, options) => pipeline.stepOrder!(r, save, { functions, data }, options)); if (!ask) break;
      const ready = () => { if (parked()) throw PARKED; }, got = await pipeline.askClaude(ask, { apiKey: anthropicKey, signal: stop.signal, ready, onState: say, was, rank: 0, patienceMs: PATIENCE_MS, limitMs: Math.max(1000, LIMIT_MS - used) }); used += got.ms; was = null;
      const kept = { project: projectId, key: ask.key, message: got.message, ms: got.ms, created_at: now() }; try { await surely(() => saveInternalDocument(ANSWERS, answerKey(projectId, ask.key), { data: kept })); } catch { unsaved.set(ask.key, kept); }
      answers = [...answers.filter((a) => a.key !== ask.key), { key: ask.key, at: ask.at, version, ...(ask.words ? { words: ask.words } : {}) }]; await surely(() => patchRecord(projectId, { answers })); await rm(ask.file, { force: true }).catch(() => null);
    }
    clearTimeout(late); used = 0;
    await work(benches.browser, "sending", async (r, options) => {
      const [session, executablePath] = await Promise.all([drafterSession(), browserPath()]); sessionId = session.sessionId; const url = editorUrl(), cookie = { url: new URL(url).origin, secure: url.startsWith("https:"), sameSite: "Lax" };
      return pipeline.sendOrder(r, save, { functions, data: { ...data, executablePath, editorUrl: url, cookies: [{ ...cookie, name: env.platformSessionCookieName, value: encodeURIComponent(session.value), httpOnly: true }, { ...cookie, name: `${env.platformSessionCookieName}_csrf`, value: encodeURIComponent(session.csrf) }] } }, options);
    });
    await told; await sentToQa(projectId, null);
  } catch (error) {
    if (parked()) return; // cut off by a restart: it is in line again already
    await told; const e = error as Error & { final?: boolean; over?: boolean; waited?: boolean; taken?: boolean; alerts?: string[]; pageErrors?: string[] }, status = text((await readManifest(projectId).catch(() => null))?.status);
    const message = String(e?.message || e).replace(/accessKey=[^&\s]+|sk-ant-[\w-]+/g, "***").slice(0, 400);
    console.warn(JSON.stringify({ event: "auto_draft_failed", project_id: projectId, attempts, message, alerts: e.alerts, page_errors: e.pageErrors }));
    if (SENT.includes(status)) await sentToQa(projectId, `after submission: ${message}`);
    else if (e.taken) await surely(() => patchRecord(projectId, { status: "handed_over", reason: message, finished_at: now() }));
    else if (e.final || e.over || e.waited || attempts >= MAX_ATTEMPTS) await handToPeople(projectId, message);
    else await surely(() => patchRecord(projectId, { status: "waiting", doing: null, reason: message, retry_at: new Date(Date.now() + attempts * RETRY_MS).toISOString() }));
  } finally { clearTimeout(late); if (sessionId) await deleteAuthSession(sessionId).catch(() => null); await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => null); }
}
const SENT = ["awaiting_review", "in_review", "completed", "awaiting_manager_review"];
/** Without the first line QA would see the drafter as still in the editor for a while and return corrections to it, not to a person. */
async function sentToQa(projectId: string, reason: string | null) { await patchManifest(projectId, { editor_presence: null }).catch(() => null); await surely(() => patchRecord(projectId, { status: "submitted", reason, finished_at: now() })); }

/** The platform's AI usage ledger, where this server has one (development; not yet production). */
export async function noteUsage(turn: Json, organizationId: string, purpose = "auto_draft") {
  try {
    const file = "../ai-usage/ledger.js", { recordAiUsage } = await import(file) as { recordAiUsage: (call: Json) => void }, u = record(turn.usage), n = (k: string) => Number(u[k] || 0), cached = n("cache_read_input_tokens");
    recordAiUsage({ provider: "anthropic", endpoint: "messages", model: turn.model, ok: true, status: 200, duration_ms: turn.ms, input_tokens: n("input_tokens") + n("cache_creation_input_tokens") + cached, cached_input_tokens: cached, output_tokens: n("output_tokens"), images: Number(turn.images || 0), attribution: { organization_id: organizationId || undefined, app: "firstmeasure", purpose } });
  } catch { /* no ledger here: the project's own record still has the usage */ }
}

/** One pass over the open orders: starts every one that can start. Exported for tests. */
export async function tickAutoDrafts(running: Set<string>, benches: OrderBenches) {
  const open = (await listInternalDocuments(OPEN)).map((d) => record(d.data)).filter((o) => text(o.project_id) && !running.has(text(o.project_id))).sort((a, b) => text(a.requested_at).localeCompare(text(b.requested_at))); if (!open.length || parkings.has(running)) return;
  const ready = await autoDraftReady(), { pipeline, version } = ready ? await loadPipeline() as unknown as { pipeline: Pipeline; version: string } : { pipeline: null, version: "" }; if (pipeline) await rememberWaits(pipeline as object);
  const life = await lifeOf(running), signs = new Map<string, Json>();
  for (const { project_id } of open) {
    const projectId = text(project_id); if (parkings.has(running)) return;
    const release = await acquireFirstMeasureLock(`auto_draft:${projectId}`, { ttlMs: 60_000, waitMs: 0 }).catch(() => null); if (!release) continue;
    try {
      const item = await readRecord(projectId); if (!item.project_id || item.finished_at) { await deleteInternalDocument(OPEN, projectId); continue; }
      if (item.status === "drafting" && await alive(text(item.worker), life, signs)) continue; // another worker has it
      if (item.handing) { await handToPeople(projectId, text(item.handing)); continue; }
      if (item.lined_up === false && Date.now() - Date.parse(text(item.requested_at)) < 60_000) continue; // it is being placed at this moment
      if (!pipeline?.stepOrder) { await handToPeople(projectId, pipeline ? "the measure editor on this server is too old for auto draft" : "auto draft is off on this server"); continue; }
      if (text(item.retry_at) > now()) continue;
      const manifest = await readManifest(projectId).catch((error) => { if (isPassing(error)) throw error; return null; }); if (!manifest) { await patchRecord(projectId, { status: "gone", finished_at: now() }); continue; }
      const status = text(manifest.status), waited = Date.now() - Date.parse(text(item.requested_at));
      if (status === "awaiting_review") { await sentToQa(projectId, null); continue; } if (["completed", "cancelled", "rejected", "rejected_no_coverage"].includes(status)) { await patchRecord(projectId, { status: "closed", finished_at: now() }); continue; }
      if (status === "needs_structure_pins") continue; // staff place the pins first, as for any order
      const mine = text(item.status) === "drafting" || status === "in_progress";
      if (status !== "ready" && !mine) { if (waited > 20 * 60_000) await handToPeople(projectId, "imagery did not arrive"); continue; }
      running.add(projectId);
    } catch (error) { console.warn("[auto-draft]", projectId, text((error as Error)?.message || error).slice(0, 200)); continue; // the others go on; this one's turn comes again in seconds
    } finally { await release().catch(() => null); }
    let timer: NodeJS.Timeout | undefined; const stuck = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("it hangs")), STUCK_MS); timer.unref(); });
    void Promise.race([draftOne(projectId, running, benches, pipeline!, version, life), stuck]).catch((error) => console.warn("[auto-draft]", projectId, String((error as Error)?.message || error).slice(0, 200))).finally(() => { clearTimeout(timer); running.delete(projectId); });
  }
}

/** Finds orders that nobody has in line any more, for whatever reason, and puts them back. Exported for tests. */
export async function sweepAutoDrafts(running: Set<string>) {
  let found = 0;
  for (const d of await listInternalDocuments(COLLECTION)) {
    const r = record(d.data), id = text(r.project_id); if (!id || r.finished_at || running.has(id) || Date.now() - Date.parse(text(r.updated_at || r.requested_at)) < 60_000) continue;
    if (record((await readInternalDocument(OPEN, id))?.data).project_id || (await readRecord(id)).finished_at) continue; found++; await saveInternalDocument(OPEN, id, { data: { project_id: id, requested_at: r.requested_at } });
  }
  if (found) console.warn("[auto-draft] back in line after they had dropped out:", found); return found;
}

export function startAutoDraft(app: FastifyInstance) {
  // Costs per order, for the internal cost page. Admin only (firstmeasure/route-access.ts).
  app.get("/admin/auto-drafts", async (request) => {
    const days = Math.min(366, Math.max(1, Number(record(request.query).days) || 30)), from = Date.now() - days * 86_400_000;
    const drafts = (await listInternalDocuments(COLLECTION)).map((d) => record(d.data)).filter((d) => Date.parse(text(d.requested_at)) >= from).sort((a, b) => text(b.requested_at).localeCompare(text(a.requested_at)))
      .map(({ answer: _answer, answers: _answers, ...d }) => ({ ...d, seconds: d.finished_at && d.started_at ? Math.round((Date.parse(text(d.finished_at)) - Date.parse(text(d.started_at))) / 1000) : null }));
    const worker = record((await readInternalDocument(STATE, "worker"))?.data);
    return { ok: true, ready: worker.ready === true, drafter: DRAFTER.name, days, drafts, claude: await claudeWaits() };
  });
  app.post("/admin/auto-drafts/:id/send-again", async (request) => { await sendAutoDraftAgain(text(record(request.params).id)); return { ok: true }; });
  if (!shouldRunFirstMeasureBackgroundProcessor()) return;
  let said: boolean | null = null; // what the cost page was last told; a key can be saved while the worker runs
  const report = async () => { const ready = await autoDraftReady(); if (ready !== said) { await saveInternalDocument(STATE, "worker", { data: { ready, checked_at: now() } }); said = ready; } };
  const running = new Set<string>(), benches = orderBenches(); let busy = false, swept = 0;
  const sweep = async () => { if (Date.now() - swept < SWEEP_MS) return; swept = Date.now(); await sweepAutoDrafts(running); };
  const timer = setInterval(() => { if (busy) return; busy = true; void report().catch(() => null).then(sweep).catch((error) => app.log.warn({ err: error }, "auto draft sweep failed")).then(() => tickAutoDrafts(running, benches)).catch((error) => app.log.warn({ err: error }, "auto draft check failed")).finally(() => { busy = false; }); }, POLL_MS);
  const park = () => { clearInterval(timer); return parkAutoDrafts(running); }, stopping = () => { void park(); }; process.once("SIGTERM", stopping);
  timer.unref(); app.addHook("onClose", async () => { process.removeListener("SIGTERM", stopping); await park(); });
}
