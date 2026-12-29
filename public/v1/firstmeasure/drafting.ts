/**
 * What orders (auto_draft.ts) and test attempts (model_tests.ts) share: where their computing is done, how a worker shows that it is alive, and what is
 * kept of the waits for Claude. Neither has a limit on how many are under way. See "Waiting, and never getting lost" in docs/architecture/auto-draft.md.
 */
import { randomBytes } from "node:crypto";
import { cpus, totalmem } from "node:os";

import { deleteInternalDocument, listInternalDocuments, readInternalDocument, saveInternalDocument } from "../internal/storage.js";
import { FirstMeasureError } from "./errors.js";
import { isTransientProviderFailure } from "./transient_failure.js";

type Json = Record<string, unknown>;
const WORKERS = "model_test_workers", STATE = "model_test_state";
const BEAT_MS = 20_000, SILENT_MS = 90_000, HOLD_MS = 3 * 3_600_000;
const text = (value: unknown) => String(value ?? "").trim(), now = () => new Date().toISOString();
const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const one = async (collection: string, id: string) => record((await readInternalDocument(collection, id))?.data);

/**
 * How many compute at the same moment, for orders and for tests each. It follows the machine: each takes a processor and up to a few hundred MB, next to
 * the worker's reports and PDFs. A larger server computes more at once by itself; a setting overrules it.
 */
export const placesFor = (setting?: string) => Math.max(1, Number(setting) || Math.max(2, Math.min(cpus().length - 2, Math.floor(totalmem() / 3e9))));

/**
 * Where the computing is done: `size` places, and one more for those with somebody waiting for them (rank 0). This is not a limit on
 * attempts. One that waits for Claude, which is nearly all of the time, has no place here. Lower ranks first, then whoever came first.
 * Work that never comes back gives its place up after holdMs, so the line always moves.
 */
export function workbench(size: number, holdMs = HOLD_MS) {
  const line: { rank: number; go: () => void }[] = []; let busy = 0; const room = (rank: number) => busy < size + (rank === 0 ? 1 : 0);
  const next = () => { while (line.length && room(line[0]!.rank)) { busy++; line.shift()!.go(); } };
  return async <T>(rank: number, work: () => Promise<T>, inLine: () => void = () => undefined): Promise<T> => {
    await new Promise<void>((go) => { const at = line.findIndex((x) => x.rank > rank); line.splice(at < 0 ? line.length : at, 0, { rank, go }); const place = line.length; next(); if (line.length === place) inLine(); });
    let timer: NodeJS.Timeout | undefined; const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(Object.assign(new Error("the computing never came back"), { crashed: true })), holdMs); timer.unref(); });
    try { return await Promise.race([work(), late]); } finally { clearTimeout(timer); busy--; next(); }
  };
}
export type Bench = ReturnType<typeof workbench>;

/** One sign of life for all that a worker has under way. Without it each would write to the database every few seconds. */
const lives = new WeakMap<Set<string>, { id: string; timer: NodeJS.Timeout }>(), stopped = new WeakSet<Set<string>>();
export async function lifeOf(running: Set<string>) {
  let life = lives.get(running);
  if (!life) {
    const id = randomBytes(8).toString("hex"), timer = setInterval(() => { if (running.size && !stopped.has(running)) void beat(id).catch(() => null); }, BEAT_MS); timer.unref(); lives.set(running, life = { id, timer });
  }
  await beat(life.id); return life.id;
}
const beat = (id: string) => saveInternalDocument(WORKERS, id, { data: { id, beat_at: now() } });
export function endLife(running: Set<string>) { stopped.add(running); clearInterval(lives.get(running)?.timer); }
export const fresh = (value: unknown) => Date.now() - Date.parse(text(value)) < SILENT_MS;
/** Whether another worker than `life` has shown itself lately. seen: what this pass has already looked up. */
export async function alive(worker: string, life: string, seen: Map<string, Json>) {
  if (!worker || worker === life) return false; if (!seen.has(worker)) seen.set(worker, await one(WORKERS, worker)); return fresh(seen.get(worker)!.beat_at);
}
/** Signs of life of workers long gone. */
export async function dropOldLives() { for (const d of await listInternalDocuments(WORKERS)) { const w = record(d.data); if (Date.now() - Date.parse(text(w.beat_at)) > 86_400_000) await deleteInternalDocument(WORKERS, text(w.id)); } }

/** Something already paid for hangs on it, so one hiccup of the database is not the end. */
export async function surely<T>(work: () => Promise<T>): Promise<T> { for (let i = 0; ; i++) try { return await work(); } catch (error) { if (i >= 4) throw error; await new Promise((go) => setTimeout(go, 250 * 4 ** i)); } }

/** This server's own trouble that goes away by itself, such as a database that is full or restarting. */
export const isPassing = (error: unknown) => Boolean((error as Json | null)?.passing) || isTransientProviderFailure(error) || (error as FirstMeasureError | null)?.code === "storage_busy" || /database is locked|SQLITE_BUSY|Timed out waiting for lock/i.test(text((error as Error | null)?.message));
/** The functions lent to a piece of computing, each saying of its failures whether they pass. Otherwise a building would count as not drawn because of the database. */
export const lent = <T extends Record<string, (...args: any[]) => unknown>>(functions: T): T => Object.fromEntries(Object.entries(functions).map(([name, work]) => [name, async (...args: unknown[]) => { try { return await work(...args); } catch (error) { throw isPassing(error) ? Object.assign(new Error(text((error as Error)?.message || error)), { passing: true }) : error; } }])) as T;
/** The wait before this server's own trouble is tried again: 10 seconds, doubling up to 10 minutes. */
export const again = (tries: number) => new Date(Date.now() + Math.min(600_000, 10_000 * 2 ** Math.min(tries, 10)) * (1 + Math.random() / 3)).toISOString();

export type Ask = { key: string; words?: string; at: number; file: string; model?: string };
export type Wait = { cause: string; said: string; since: string; next_at?: string; tries?: number; cuts?: number };
type Waits = { keepWaits?: (saved: unknown, onChange: () => void) => void; waiting?: () => Json[] };
let opened = false, writing: NodeJS.Timeout | null = null;
/** What everybody waits for is stored, so the page can show it and a restart goes on waiting instead of asking everything at once. */
export async function rememberWaits(pipeline: Waits) {
  if (opened || !pipeline.keepWaits || !pipeline.waiting) return; const saved = (await one(STATE, "claude")).waits; opened = true;
  const write = async () => { await saveInternalDocument(STATE, "claude", { data: { waits: pipeline.waiting!(), at: now() } }); };
  pipeline.keepWaits(saved, () => { writing ??= setTimeout(() => { writing = null; void write().catch(() => null); }, 1000); writing.unref(); });
}
export const claudeWaits = async () => { const { waits } = await one(STATE, "claude"); return Array.isArray(waits) ? waits as Json[] : []; };
