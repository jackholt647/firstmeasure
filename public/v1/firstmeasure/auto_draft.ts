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
import { conflict } from "./errors.js";
import { acquireFirstMeasureLock } from "./locks.js";
import { releaseAssignment, releaseReservation, reserveProject } from "./queue.js";
import { patchManifest, readAppMetadata, readArtifact, readManifest, saveAppMetadata, saveManifest } from "./storage.js";

type Json = Record<string, unknown>;
const COLLECTION = "auto_drafts";
const OPEN = "auto_draft_open"; // one small document per unfinished order, so the worker never reads the whole history
const STATE = "auto_draft_state";
const POLL_MS = 5_000;
const MAX_ATTEMPTS = 3; // a retry reuses the paid drawing, so it only costs time
const RETRY_MS = 60_000;
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DRAFTER = {
  email: String(process.env.FIRSTMEASURE_AUTO_DRAFT_EMAIL || "drafting-desk@internal.invalid").trim().toLowerCase(),
  name: String(process.env.FIRSTMEASURE_AUTO_DRAFT_NAME || "Drafting Desk").trim()
};

const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const text = (value: unknown) => String(value ?? "").trim();
const now = () => new Date().toISOString();

export const wantsAutoDraft = (order: unknown) => record(order).auto_draft === true;

/** The key saved on the provider keys page first (integrations/provider-app-keys.ts), then this server's own settings. */
export async function anthropicKey() {
  const saved = text(record(record((await readInternalDocument("server_config", "firstmeasure_auto_draft_api_key").catch(() => null))?.data)).value);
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
  await saveInternalDocument(COLLECTION, projectId, { data: { ...patch, updated_at: now() } });
  if (patch.finished_at) await deleteInternalDocument(OPEN, projectId);
}

/** Called once when a flagged order is created: keeps it out of the drafting queue and lines it up here. Never fails an order. */
export async function requestAutoDraft(projectId: string) {
  try {
    await reserveProject(projectId, { reserved_for: DRAFTER });
    const manifest = await readManifest(projectId);
    await patchRecord(projectId, { project_id: projectId, address: manifest.address, organization_id: text(record(manifest.organization_ref).id), status: "waiting", attempts: 0, requested_at: now(), turns: [], cost_usd: 0 });
    await saveInternalDocument(OPEN, projectId, { data: { project_id: projectId, requested_at: now() } });
    return true;
  } catch (error) {
    console.warn(JSON.stringify({ event: "auto_draft_request_failed", project_id: projectId, message: String((error as Error)?.message || error).slice(0, 200) }));
    await releaseReservation(projectId, {}).catch(() => null);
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
  await patchRecord(projectId, { status: "waiting", attempts: 0, reason: null, retry_at: null, finished_at: null });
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

/** Gives the order to the people in the drafting queue. The draft's geometry stays out of it: they start clean. */
async function handToPeople(projectId: string, reason: string, status = "handed_over") {
  await releaseReservation(projectId, {}).catch(() => null);
  const manifest = await readManifest(projectId).catch(() => null);
  if (manifest && text(record(record(manifest.workflow).assigned_to).email).toLowerCase() === DRAFTER.email && text(manifest.status) === "in_progress") {
    const metadata = record(await readAppMetadata(projectId).catch(() => null)); if (metadata.geometry) { delete metadata.geometry; await saveAppMetadata(projectId, metadata).catch(() => null); }
    await releaseAssignment(projectId, {}).catch(() => null);
  }
  await patchRecord(projectId, { status, reason: reason.slice(0, 400), finished_at: now() });
}

async function draftOne(projectId: string) {
  const file = unpackPipeline(pipelineFolder()), pipeline = await import(/* @vite-ignore */ pathToFileURL(file).href) as { runAutoDraft: (r: Json, save: (p: Json) => Promise<void>, deps: Json) => Promise<unknown>; notSuitable: (m: Json) => string };
  const manifest = await readManifest(projectId), saved = await readRecord(projectId), unsuitable = pipeline.notSuitable(manifest);
  if (unsuitable) return handToPeople(projectId, unsuitable);
  const attempts = Number(saved.attempts || 0) + 1;
  let sessionId = "";
  try {
    const claimed = await claim(projectId);
    await patchRecord(projectId, { status: "drafting", attempts, started_at: now() });
    const [session, apple, executablePath] = await Promise.all([drafterSession(), readAppleKeyStore().catch(() => null), browserPath()]);
    sessionId = session.sessionId; const url = editorUrl(), cookie = { url: new URL(url).origin, secure: url.startsWith("https:"), sameSite: "Lax" }, file = (name: string) => import.meta.resolve(name);
    await pipeline.runAutoDraft(saved, (patch) => patchRecord(projectId, patch), {
      functions: {
        read: async (name: string) => { try { return Buffer.from((await readArtifact(projectId, name)).content); } catch { return null; } },
        readMetadata: () => readAppMetadata(projectId), saveMetadata: async (value: unknown) => { await saveAppMetadata(projectId, value); },
        onUsage: (turn: Json) => noteUsage(turn, text(saved.organization_id))
      },
      data: {
        manifest: JSON.parse(JSON.stringify(claimed)), apiKey: await anthropicKey(), executablePath, editorUrl: url, apple: apple ? { key: apple.key, tile_version: apple.tile_version } : null,
        modules: { sharp: file("sharp"), geotiff: file("geotiff"), playwright: file("playwright-core") },
        cookies: [{ ...cookie, name: env.platformSessionCookieName, value: encodeURIComponent(session.value), httpOnly: true }, { ...cookie, name: `${env.platformSessionCookieName}_csrf`, value: encodeURIComponent(session.csrf) }]
      }
    });
    // Without this QA would see the drafter as still in the editor for a while and return corrections to it, not to a person.
    await patchManifest(projectId, { editor_presence: null }).catch(() => null);
    await patchRecord(projectId, { status: "submitted", reason: null, finished_at: now() });
  } catch (error) {
    const e = error as Error & { final?: boolean; taken?: boolean; alerts?: string[]; pageErrors?: string[] }, status = text((await readManifest(projectId).catch(() => null))?.status);
    const message = String(e?.message || e).replace(/accessKey=[^&\s]+|sk-ant-[\w-]+/g, "***").slice(0, 400);
    console.warn(JSON.stringify({ event: "auto_draft_failed", project_id: projectId, attempts, message, alerts: e.alerts, page_errors: e.pageErrors }));
    if (["awaiting_review", "in_review", "completed", "awaiting_manager_review"].includes(status)) await patchRecord(projectId, { status: "submitted", reason: `after submission: ${message}`, finished_at: now() });
    else if (e.taken) await patchRecord(projectId, { status: "handed_over", reason: message, finished_at: now() });
    else if (e.final || attempts >= MAX_ATTEMPTS) await handToPeople(projectId, message);
    else await patchRecord(projectId, { status: "waiting", reason: message, retry_at: new Date(Date.now() + attempts * RETRY_MS).toISOString() });
  } finally { if (sessionId) await deleteAuthSession(sessionId).catch(() => null); }
}

/** The platform's AI usage ledger, where this server has one (development; not yet production). */
export async function noteUsage(turn: Json, organizationId: string, purpose = "auto_draft") {
  try {
    const file = "../ai-usage/ledger.js", { recordAiUsage } = await import(file) as { recordAiUsage: (call: Json) => void }, u = record(turn.usage), n = (k: string) => Number(u[k] || 0), cached = n("cache_read_input_tokens");
    recordAiUsage({ provider: "anthropic", endpoint: "messages", model: turn.model, ok: true, status: 200, duration_ms: turn.ms, input_tokens: n("input_tokens") + n("cache_creation_input_tokens") + cached, cached_input_tokens: cached, output_tokens: n("output_tokens"), images: Number(turn.images || 0), attribution: { organization_id: organizationId || undefined, app: "firstmeasure", purpose } });
  } catch { /* no ledger here: the project's own record still has the usage */ }
}

/** One pass over the open orders. Exported for tests. */
export async function tickAutoDrafts(running: Set<string>, limit: number) {
  if (running.size >= limit) return;
  const ready = await autoDraftReady(), open = (await listInternalDocuments(OPEN)).map((d) => record(d.data)).sort((a, b) => text(a.requested_at).localeCompare(text(b.requested_at)));
  for (const { project_id } of open) {
    const projectId = text(project_id); if (!projectId || running.has(projectId) || running.size >= limit) continue;
    const item = await readRecord(projectId); if (!item.project_id || item.finished_at) { await deleteInternalDocument(OPEN, projectId); continue; }
    if (!ready) { await handToPeople(projectId, "auto draft is off on this server"); continue; }
    if (text(item.retry_at) > now()) continue;
    const manifest = await readManifest(projectId).catch(() => null); if (!manifest) { await patchRecord(projectId, { status: "gone", finished_at: now() }); continue; }
    const status = text(manifest.status), waited = Date.now() - Date.parse(text(item.requested_at));
    if (["completed", "cancelled", "rejected", "rejected_no_coverage", "awaiting_review"].includes(status)) { await patchRecord(projectId, { status: status === "awaiting_review" ? "submitted" : "closed", finished_at: now() }); continue; }
    if (status === "needs_structure_pins") continue; // staff place the pins first, as for any order
    const mine = text(item.status) === "drafting" || status === "in_progress";
    if (status !== "ready" && !mine) { if (waited > 20 * 60_000) await handToPeople(projectId, "imagery did not arrive"); continue; }
    // Held for as long as a draft can take, so a second worker (or this one after a restart) cannot start it twice.
    const release = await acquireFirstMeasureLock(`auto_draft:${projectId}`, { ttlMs: 15 * 60_000, waitMs: 0 }).catch(() => null); if (!release) continue;
    running.add(projectId);
    void draftOne(projectId).catch((error) => console.warn("[auto-draft]", projectId, String((error as Error)?.message || error).slice(0, 200))).finally(async () => { running.delete(projectId); await release().catch(() => null); });
  }
}

export function startAutoDraft(app: FastifyInstance) {
  // Costs per order, for the internal cost page. Admin only (firstmeasure/route-access.ts).
  app.get("/admin/auto-drafts", async (request) => {
    const days = Math.min(366, Math.max(1, Number(record(request.query).days) || 30)), from = Date.now() - days * 86_400_000;
    const drafts = (await listInternalDocuments(COLLECTION)).map((d) => record(d.data)).filter((d) => Date.parse(text(d.requested_at)) >= from).sort((a, b) => text(b.requested_at).localeCompare(text(a.requested_at)))
      .map(({ answer: _answer, ...d }) => ({ ...d, seconds: d.finished_at && d.started_at ? Math.round((Date.parse(text(d.finished_at)) - Date.parse(text(d.started_at))) / 1000) : null }));
    const worker = record((await readInternalDocument(STATE, "worker"))?.data);
    return { ok: true, ready: worker.ready === true, drafter: DRAFTER.name, days, drafts };
  });
  app.post("/admin/auto-drafts/:id/send-again", async (request) => { await sendAutoDraftAgain(text(record(request.params).id)); return { ok: true }; });
  if (!shouldRunFirstMeasureBackgroundProcessor()) return;
  let said: boolean | null = null; // what the cost page was last told; a key can be saved while the worker runs
  const report = async () => { const ready = await autoDraftReady(); if (ready !== said) { await saveInternalDocument(STATE, "worker", { data: { ready, checked_at: now() } }); said = ready; } };
  const running = new Set<string>(), limit = Math.max(1, Math.min(8, Number(process.env.FIRSTMEASURE_AUTO_DRAFT_CONCURRENCY) || 2)); let busy = false;
  const timer = setInterval(() => { if (busy) return; busy = true; void report().catch(() => null).then(() => tickAutoDrafts(running, limit)).catch((error) => app.log.warn({ err: error }, "auto draft check failed")).finally(() => { busy = false; }); }, POLL_MS);
  timer.unref(); app.addHook("onClose", async () => clearInterval(timer));
}
