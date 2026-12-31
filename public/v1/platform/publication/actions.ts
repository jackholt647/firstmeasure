import { changeKindForExecution, withChangeSource } from "../../history/source.js";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { env } from "../../src/config/env.js";
import { openSqlStore, type SqlStore } from "../sql_store.js";
import { badRequest, forbidden, conflict, notFound } from "../errors.js";
import type { AccessPolicy, ActionRef, Deprecation, Effect, ExecutionKind, InvocationOptions, JsonSchema, Lifecycle, PublicationContext, Stability, TargetRef } from "./contracts.js";
import { normalizeLifecycle } from "./lifecycle.js";
import { authorizePublication, requireClientGrant } from "./context.js";
import { actionExposure } from "./exposure.js";
import { contentHash, jsonClone, validateJson } from "./validation.js";
import { publishedActionPermission } from "./permission-bundles.js";
import { fieldRules, redactFields } from "./sensitive.js";
import { plainRecordIds, takesNamedRecords } from "./record-ids.js";

export type ActionDefinition = {
  id: string; version: string; implementation: string; domain: string; description: string;
  inputSchema: JsonSchema; outputSchema: JsonSchema; effect: Effect;
  executionKinds: readonly ExecutionKind[]; policy: AccessPolicy;
  /** host is exclusively for compatibility runtimes that already own durable execution receipts. */
  idempotency: "none" | "required" | "host";
  /** `execute` writes under the receipt's id, so running it again can never do it twice: a retry of a call that failed
   *  part-way runs again instead of being refused as uncertain. Only for an action whose every effect is keyed that way. */
  repeatable?: boolean;
  /** The version's promise to outside builders (docs/architecture/api-access.md, "Versions and deprecation"). Default beta. */
  stability?: Stability;
  /** Deprecated versions keep working, with a warning, until the sunset; then the FirstMate API refuses them. */
  deprecated?: Deprecation;
  /** Pure validation of refinements that JSON Schema cannot represent; runs before receipt acquisition. */
  validateInput?: (input: Record<string, unknown>) => void;
  execute: (ctx: PublicationContext, target: TargetRef, input: Record<string, unknown>, execution: { receiptId: string; idempotencyKey?: string }) => Promise<unknown> | unknown;
};
export type ActionDescription = Omit<ActionDefinition, "execute" | "validateInput" | "repeatable" | "policy" | "stability" | "deprecated"> & { policy: Omit<AccessPolicy, "authorize" | "departmentResource">; lifecycle: Lifecycle };
const definitions = new Map<string, ActionDefinition>();
const latest = new Map<string, string>();
const fingerprints = new Map<string, string>();
let db: SqlStore | null = null;
let dbPath = "";
export async function closeActionDatabase() { const old = db; db = null; dbPath = ""; await old?.close(); }
function database() {
  const filename = path.resolve(process.cwd(), env.platformStorageRoot, "publication-actions.sqlite");
  if (db && dbPath === filename) return db;
  void closeActionDatabase(); dbPath = filename;
  db = openSqlStore({ id: "publication_actions", filename, schemaVersion: 2, initialize: async store => {
    await store.exec(`CREATE TABLE IF NOT EXISTS publication_action_receipts (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, request_hash TEXT NOT NULL,
      state TEXT NOT NULL, result_json TEXT NOT NULL DEFAULT 'null', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`);
    await store.exec("CREATE INDEX IF NOT EXISTS publication_action_receipts_org ON publication_action_receipts(organization_id, created_at)");
  } });
  return db;
}
function describe(def: ActionDefinition): ActionDescription {
  const { execute: _execute, validateInput: _validateInput, repeatable: _repeatable, policy, stability, deprecated, ...publicFields } = def;
  const { authorize: _authorize, departmentResource: _departmentResource, ...publicPolicy } = policy;
  return jsonClone({ ...publicFields, policy: publicPolicy, lifecycle: normalizeLifecycle(def.id, stability, deprecated) });
}
export function registerAction(definition: ActionDefinition): void {
  const bundledPermission = publishedActionPermission(definition.id);
  if (bundledPermission !== undefined) definition = {
    ...definition,
    policy: { ...definition.policy, permissions: bundledPermission ? [bundledPermission] : [] }
  };
  if (!definition.id || !definition.version || !definition.implementation) throw badRequest("action_identity_required", "An action needs an id, version and implementation identity.");
  if ((definition.effect === "write" || definition.effect === "external") && definition.idempotency === "none") throw badRequest("action_receipt_required", "Mutating actions require an execution receipt strategy.");
  const key = `${definition.id}@${definition.version}`;
  const fingerprint = contentHash({ ...describe(definition), handler: definition.execute.toString(), validation: definition.validateInput?.toString() || "", authorization: definition.policy.authorize?.toString() || "", departmentResource:definition.policy.departmentResource?.toString() || '' });
  if (definitions.has(key)) {
    if (fingerprints.get(key) !== fingerprint) throw conflict("action_version_immutable", "A registered action version cannot change implementation or contract.");
    return;
  }
  // Copy serializable contracts so later caller mutations cannot change a registered version.
  const { lifecycle, ...description } = describe(definition);
  definitions.set(key, { ...description, stability: lifecycle.stability, ...(lifecycle.deprecated ? { deprecated: lifecycle.deprecated } : {}), policy: { ...description.policy, authorize: definition.policy.authorize, departmentResource:definition.policy.departmentResource }, execute: definition.execute, validateInput: definition.validateInput, repeatable: definition.repeatable });
  fingerprints.set(key, fingerprint);
  latest.set(definition.id, definition.version);
}
export function describeAction(id: string, version?: string): ActionDescription | null {
  const def = definitions.get(`${id}@${version || latest.get(id)}`);
  return def ? describe(def) : null;
}
/** Every registered version of one action, oldest first by registration. */
export function listActionVersions(id: string): ActionDescription[] { return [...definitions.values()].filter((def) => def.id === id).map(describe); }
export function listActions(): ActionDescription[] { return [...definitions.values()].map(describe).sort((a,b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version)); }
export function selectExternalActionVersion(id:string,version:string){
  if(!id.startsWith('external.')||!definitions.has(`${id}@${version}`))throw notFound('action_not_found','Unknown external action version.');
  latest.set(id,version);
}

/** What an outside connection's grant takes away (docs/architecture/api-access.md): restricted and read-only. */
function authorizeClientAction(ctx: PublicationContext, def: ActionDefinition) {
  const grant = requireClientGrant(ctx);
  const exposure = actionExposure("client", def);
  if (exposure.level === "never") throw forbidden("api_operation_unavailable", exposure.reason || "This action is not available to connected agents.");
  if (exposure.level === "restricted" && !grant.restrictedOpen.includes(def.id)) throw forbidden("api_operation_restricted", exposure.reason || "This action is off for connected agents.", { operation: def.id });
  if ((def.effect === "write" || def.effect === "external") && grant.scope !== "read_write") throw forbidden("api_scope_read_only", "This connection can only read. Make a key that can make changes, if your role allows it.", { operation: def.id });
}

export async function authorizeAction(ctx: PublicationContext, ref: ActionRef): Promise<ActionDescription> {
  if (ref.action.startsWith('external.')) await (await import('../../integrations/publication.js')).loadConnectionPublications(ctx.organizationId);
  const def = definitions.get(`${ref.action}@${ref.version || latest.get(ref.action)}`);
  if (!def) throw notFound("action_not_found", "The requested action version is unavailable.");
  // A custom app or an outside connection runs what the person could run through the API, and nothing that is
  // agent-, work- or module-only.
  const apiLike = ctx.executionKind === "app" || ctx.executionKind === "client";
  if (!def.executionKinds.includes(apiLike ? "api" : ctx.executionKind)) throw forbidden("action_execution_kind_denied", "This action is unavailable in this runtime.");
  if (ctx.executionKind === "client" || ctx.client) authorizeClientAction(ctx, def);
  if (ctx.mode !== "command" && (def.effect === "write" || def.effect === "external")) throw forbidden("action_effect_denied", "Evaluation cannot perform actions with side effects.");
  await authorizePublication(ctx, ref.target, def.policy, def.id);
  return describe(def);
}

/** Reading retained calculation evidence never executes the action. Read/compute
 * actions are data dependencies and must retain their current resource access. */
export async function authorizeActionResult(ctx: PublicationContext, ref: ActionRef) {
  if (ref.action.startsWith('external.')) await (await import('../../integrations/publication.js')).loadConnectionPublications(ctx.organizationId);
  const def = definitions.get(`${ref.action}@${ref.version || latest.get(ref.action)}`);
  if (!def) throw notFound("action_not_found", "The requested action version is unavailable.");
  if (def.effect === "read" || def.effect === "compute") await authorizePublication(ctx, ref.target, def.policy, def.id);
}

/** An action result as this caller receives it: fields the field rules hold back removed and named (sensitive.ts). */
function withheldFor<T extends { value: unknown }>(ctx: PublicationContext, schema: JsonSchema, result: T): T & { withheld?: string[] } {
  const rules = fieldRules(ctx);
  if (!rules) return result;
  const redacted = redactFields(schema, result.value, rules);
  return redacted.withheld.length ? { ...result, value: redacted.value, withheld: redacted.withheld } : result;
}

/** An action that can be taken back says how in its answer (`undo`: an action, its input, a label): the page offers it. */
function undoOf(value: unknown): { undo?: Record<string, unknown> } {
  const undo = (value as { undo?: { action?: unknown; input?: unknown; label?: unknown } } | null)?.undo;
  return undo && typeof undo.action === "string" && definitions.has(`${undo.action}@${latest.get(undo.action)}`) && undo.input && JSON.stringify(undo.input).length < 2000 ? { undo: { action: undo.action, input: undo.input, label: String(undo.label || "").slice(0, 200) } } : {};
}

/**
 * A page reads its data again after its own writes, but not after one its person's assistant made: that ran on the
 * server. So it is said on the page's one stream as `published.<domain>`, to that person only
 * (docs/architecture/realtime.md "Changes an agent made"), with how to take it back. It never fails the write.
 */
async function announceChange(ctx: PublicationContext, def: { id: string; domain: string; effect: string }, value: unknown) {
  if (!ctx.auth?.userId || !["agent", "client"].includes(ctx.executionKind) || !["write", "external"].includes(def.effect)) return;
  try {
    const { publishRealtimeEvent } = await import("../realtime.js");
    await publishRealtimeEvent({ organization_id: ctx.organizationId, topic: `published.${def.domain}`, user_ids: [ctx.auth.userId], payload: { action: def.id, ...undoOf(value) } });
  } catch { /* the change is made; the page shows it when it next reads */ }
}

export async function invokeAction(ctx: PublicationContext, ref: ActionRef, input: unknown, options: InvocationOptions = {}) {
  if (ref.action.startsWith('external.')) await (await import('../../integrations/publication.js')).loadConnectionPublications(ctx.organizationId);
  const def = definitions.get(`${ref.action}@${ref.version || latest.get(ref.action)}`);
  if (!def) throw notFound("action_not_found", "The requested action version is unavailable.");
  if (options.expectedImplementation && options.expectedImplementation !== def.implementation) throw conflict("action_implementation_changed", "The pinned action implementation does not match.");
  if (takesNamedRecords(def.domain)) { ref = { ...ref, target: plainRecordIds(ref.target) }; input = plainRecordIds(input); }
  await authorizeAction(ctx, ref);
  const clean = jsonClone(input);
  validateJson(def.inputSchema, clean, "action input");
  if (!clean || typeof clean !== "object" || Array.isArray(clean)) throw badRequest("action_input_object_required", "Action arguments must be a JSON object.");
  def.validateInput?.(clean as Record<string, unknown>);
  let receiptId = ctx.invocationId || randomUUID();
  let store: SqlStore | null = null;
  if (def.idempotency === "required" || (def.idempotency === "host" && options.idempotencyKey)) {
    if (!options.idempotencyKey || options.idempotencyKey.length > 512) throw badRequest("action_idempotency_required", "An idempotency key is required.");
    receiptId = contentHash({ organization: ctx.organizationId, action: def.id, version: def.version, target: ref.target, key: options.idempotencyKey });
    const requestHash = contentHash({ input: clean, implementation: def.implementation, principal: ctx.auth ? { userId: ctx.auth.userId } : { kind: ctx.system!.kind, projectId: ctx.system!.projectId || "" } });
    store = database();
    const now = new Date().toISOString();
    const inserted = await store.prepare("INSERT INTO publication_action_receipts(id,organization_id,request_hash,state,created_at,updated_at) VALUES(?,?,?,'running',?,?) ON CONFLICT(id) DO NOTHING").run(receiptId, ctx.organizationId, requestHash, now, now);
    if (!inserted.changes) {
      const previous = await store.prepare("SELECT * FROM publication_action_receipts WHERE id=? AND organization_id=?").get(receiptId, ctx.organizationId);
      if (!previous || previous.request_hash !== requestHash) throw conflict("action_idempotency_conflict", "This idempotency key was already used with different input.");
      if (previous.state !== "succeeded" && !def.repeatable) throw conflict("action_outcome_uncertain", "This operation is running or its outcome requires reconciliation; it will not be repeated automatically.");
      if (previous.state === "succeeded") return withheldFor(ctx, def.outputSchema, { value: JSON.parse(String(previous.result_json)), receipt: { id: receiptId, status: "succeeded" as const, replayed: true, action: def.id, version: def.version, implementation: def.implementation } });
    }
  }
  try {
    // What the action changes is recorded as its caller's: a person, an agent, an automation or a module (project history).
    const value = jsonClone((await withChangeSource({ kind: changeKindForExecution(ctx.executionKind), action: def.id, invocation_id: receiptId, ...(ctx.auth?.userId ? { user_id: ctx.auth.userId } : {}), ...(ctx.app ? { tool: `app:${ctx.app.appId}` } : {}), ...(ctx.client ? { tool: `client:${ctx.client.connectionId}` } : {}) }, async () => def.execute(ctx, ref.target, clean as Record<string, unknown>, { receiptId, ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}) }))) ?? null);
    validateJson(def.outputSchema, value, "action output");
    if (store) await store.prepare("UPDATE publication_action_receipts SET state='succeeded',result_json=?,updated_at=? WHERE id=?").run(JSON.stringify(value), new Date().toISOString(), receiptId);
    await announceChange(ctx, def, value);
    // The receipt keeps the whole output; only what this caller receives follows the field rules.
    return withheldFor(ctx, def.outputSchema, { value, receipt: { id: receiptId, status: "succeeded" as const, replayed: false, action: def.id, version: def.version, implementation: def.implementation } });
  } catch (error) {
    // A thrown error does not prove the effect did not happen (provider timeout, lost DB response).
    if (store) await store.prepare("UPDATE publication_action_receipts SET state='uncertain',updated_at=? WHERE id=?").run(new Date().toISOString(), receiptId).catch(() => undefined);
    throw error;
  }
}
