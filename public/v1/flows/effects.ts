import { createHash } from "node:crypto";
import type { PlatformAuthContext } from "../platform/auth.js";
import type { JsonObject } from "../platform/storage.js";
import type { FlowDefinition, FlowStep } from "./contracts.js";
import type { FlowRun } from "./storage.js";
import type { AnyBlock } from "./blocks/registry.js";

/**
 * Effects of a run (docs/architecture/flows.md, "Runs"): every effect is keyed `flow:<run>:<step>:<block>:<sha256 of
 * the block's resolved input>`. Leaving a step again with the same input finds its key and does nothing new; a changed
 * input gets a new key, runs again, and the run keeps both. The run row keeps the effects that ran (`effects_json`);
 * the events keep when.
 */
export type EffectRecord = {
  key: string; step_id: string; block_id: string; kind: string; at: string;
  /** What it did: `{ record_id, action: created|found|reused|updated }`, `{ queued: automation }`, `{ action, receipt }`. */
  result: JsonObject;
  /** Set when a rollback reversed it with the block's `undo`. */
  undone_at?: string;
};
export type Loaded = { run: FlowRun; definition: FlowDefinition; contact: JsonObject; project: JsonObject;
  /** The flow's `reads`, as the person, read again for each request (runs.ts `refreshReads`). */
  reads?: JsonObject;
  /** Published reads as the person, once per request for the same read, arguments and target. */
  read?: (read: string, args: JsonObject, target?: "project" | "organization") => Promise<{ status: string; value?: unknown; message?: string }> };

/** Canonical JSON: object keys sorted, so the same input always hashes the same. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as JsonObject)[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}
export const sha256 = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : stableJson(value)).digest("hex");
export function effectKey(runId: string, stepId: string, blockId: string, input: unknown) {
  return `flow:${runId}:${stepId}:${blockId}:${sha256(input)}`;
}

/** What a block's server effect gets when its step is left. */
export type LeaveContext = {
  auth: PlatformAuthContext;
  loaded: Loaded;
  step: FlowStep;
  block: AnyBlock;
  /** The run context templates and conditions read (answers, contact, project, run, user, organization). */
  context: () => JsonObject;
  key: (input: unknown) => string;
  /** The effect with this key, if it already ran on this run (and was not undone). */
  ran: (key: string) => EffectRecord | null;
  /** The newest effect this block had on this run, whatever its input. */
  previous: () => EffectRecord | null;
  record: (key: string, result: JsonObject) => void;
  /** An action for the work engine (`via: automation`); queued together in one `flow.step.completed`. */
  queueAutomation: (key: string, automation: string) => void;
};
/**
 * `onLeave` does the effect. `preview` is what a test run does instead (flows.md, "Test runs"): it may read, must not
 * write, and records `{ dry_run: true, would, summary }` with `ctx.record` under the same key `onLeave` would use.
 */
export type BlockServer = { onLeave: (ctx: LeaveContext) => Promise<void>; preview?: (ctx: LeaveContext) => Promise<void> };
const servers = new Map<string, BlockServer>();
/** The server side of a kind with effects (contact, project, action). Registered by its family file. */
export function registerBlockServer(kind: string, server: BlockServer) { servers.set(kind, server); }
export function blockServer(kind: string) { return servers.get(kind) || null; }

/** Reverses an effect on rollback: only kinds that declare `undo` register one. */
export type UndoContext = { auth: PlatformAuthContext; loaded: Loaded; block: AnyBlock; effect: EffectRecord; reason: string };
const undoers = new Map<string, (ctx: UndoContext) => Promise<JsonObject | null>>();
export function registerBlockUndo(kind: string, undo: (ctx: UndoContext) => Promise<JsonObject | null>) { undoers.set(kind, undo); }
export function blockUndo(kind: string) { return undoers.get(kind) || null; }

/** What the player gets for a block beyond its definition (a check's status, a widget's reference), read as the person. */
export type ViewContext = { auth: PlatformAuthContext; project: JsonObject; contact: JsonObject; answers: JsonObject;
  /** A published read as the person, once per request for the same read, arguments and target (runs.ts). */
  read?: (read: string, args: JsonObject, target?: "project" | "organization") => Promise<{ status: string; value?: unknown; message?: string }>;
  /** The run context (answers, reads, project...) and, for a block repeated by `each`, its `row`. */
  context?: JsonObject };
const views = new Map<string, (block: AnyBlock, ctx: ViewContext) => Promise<JsonObject>>();
export function registerBlockView(kind: string, view: (block: AnyBlock, ctx: ViewContext) => Promise<JsonObject>) { views.set(kind, view); }
export function blockView(kind: string) { return views.get(kind) || null; }

// ── Templates ──────────────────────────────────────────────────────────────

const pathValue = (context: JsonObject, path: string) => path.split(".").reduce<unknown>((value, key) => value && typeof value === "object" ? (value as JsonObject)[key] : undefined, context);
export { pathValue };
/** `{{answers.name}}`, `{{contact.first_name}}`, `{{organization.name}}`; a template that names nothing becomes empty. */
export function fill(value: string, context: JsonObject) {
  return value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, path: string) => { const found = pathValue(context, path); return found === undefined || found === null || typeof found === "object" ? "" : String(found); });
}
/** Words read out loud: who or what is not known is a line to say by hand ("Hi, is this ___?"), never a hole. */
export function fillSaid(value: string, context: JsonObject) {
  return fill(value.replace(/\{\{\s*((?:contact|user|organization|project)\.[A-Za-z0-9_.-]+)\s*\}\}/g, (gap, path: string) => { const found = pathValue(context, path); return found === undefined || found === null || String(found).trim() === "" ? "___" : gap; }), context);
}
/** Fills only the flow's own heads (answers, run, user); project, contact and organization stay for the work engine. */
export function fillOwn(value: unknown, context: JsonObject): unknown {
  if (typeof value === "string") return value.replace(/\{\{\s*((answers|run|user)\.[A-Za-z0-9_.-]+)\s*\}\}/g, (_match, path: string) => { const found = pathValue(context, path); return found === undefined || found === null ? "" : typeof found === "object" ? JSON.stringify(found) : String(found); });
  if (Array.isArray(value)) return value.map((entry) => fillOwn(entry, context));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fillOwn(entry, context)]));
  return value;
}
/** Fills every head of the run context (a published action runs here, not in the engine). Whole objects stay objects. */
export function fillAll(value: unknown, context: JsonObject): unknown {
  if (typeof value === "string") {
    const whole = value.match(/^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/);
    if (whole) { const found = pathValue(context, whole[1]!); return found === undefined ? "" : found; }
    return fill(value, context);
  }
  if (Array.isArray(value)) return value.map((entry) => fillAll(entry, context));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fillAll(entry, context)]));
  return value;
}
/** `from` maps a record field to `answers.<key>` (or any context path); empty values are left out. */
export function fromAnswers(from: Record<string, string>, context: JsonObject) {
  return Object.fromEntries(Object.entries(from).map(([field, path]) => [field, pathValue(context, path.replace(/^\{\{\s*|\s*\}\}$/g, ""))])
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== ""));
}
