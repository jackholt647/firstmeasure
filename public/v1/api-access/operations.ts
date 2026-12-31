import { howToEntry, howToSummary, howTosFor, presentHowToStep, searchHowTos } from "../agents/how-tos/index.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { describeAction, invokeAction, type ActionDescription } from "../platform/publication/actions.js";
import { initializePublication } from "../platform/publication/bootstrap.js";
import { authorizePublication, authorizePublicationDiscovery } from "../platform/publication/context.js";
import type { AccessPolicy, Lifecycle, PublicationContext, SourceRef, TargetRef, TargetScope } from "../platform/publication/contracts.js";
import { actionExposure, dataExposure } from "../platform/publication/exposure.js";
import { describeDataProvider, listPublishedData, readPublishedData } from "../platform/publication/providers.js";
import type { Caller } from "./keys.js";
import { apiActions, apiActionVersion, apiExports, apiExportVersion, deprecationWarning, type VersionWarning } from "./versions.js";

/**
 * What a connection can do, shared by every transport (docs/architecture/api-access.md, "Transports"): HTTP and MCP
 * call these functions and nothing else. Every read and action runs in the connection's `client` context, so the
 * publication layer checks the person, the scope, the restricted list and the record on every call.
 */
export type Availability = "available" | "read_only" | "restricted" | "not_permitted";
export type OperationSummary = {
  kind: "data" | "action"; id: string; version: string; effect: string; description: string; scopes: readonly TargetScope[];
  availability: Availability; reason?: string; listable?: boolean;
  /** beta or stable, and the deprecation if any (docs/architecture/api-access.md, "Versions and deprecation"). */
  lifecycle: Lifecycle;
};

/** Collects the deprecation warnings of one call, for the transport to show (HTTP headers, MCP `warnings`). */
export type Notices = VersionWarning[];
function notice(notices: Notices | undefined, kind: "data" | "action", id: string, version: string, lifecycle: Lifecycle) {
  const warning = deprecationWarning(kind, id, version, lifecycle);
  if (warning && notices && !notices.some((known) => known.id === id && known.version === version)) notices.push(warning);
}

const READ_ONLY_REASON = "This connection can only read. A key that can make changes needs a role that allows it.";
const NOT_PERMITTED_REASON = "The person this connection acts for is not allowed to use this.";

async function loadOrganization(organizationId: string) {
  initializePublication();
  await (await import("../integrations/publication.js")).loadConnectionPublications(organizationId);
}

/** Discovery checks the person's grants for some supported scope, not a record nobody has chosen yet. */
async function permitted(ctx: PublicationContext, policy: AccessPolicy, scopes: readonly TargetScope[], id: string) {
  for (const scope of scopes) {
    const candidate: TargetRef = scope === "global" ? { scope } : scope === "project" ? { scope, organizationId: ctx.organizationId, projectId: "$project" } : { scope, organizationId: ctx.organizationId };
    try {
      if (id.startsWith("external.")) await authorizePublication(ctx, candidate, policy, id);
      else await authorizePublicationDiscovery(ctx, candidate, policy, id);
      return true;
    } catch { /* another scope may be allowed */ }
  }
  return false;
}

async function actionSummary(caller: Caller, ctx: PublicationContext, action: ActionDescription): Promise<OperationSummary | null> {
  const exposure = actionExposure("client", action);
  if (exposure.level === "never") return null;
  const base = { kind: "action" as const, id: action.id, version: action.version, effect: action.effect, description: action.description, scopes: action.policy.scopes, lifecycle: action.lifecycle };
  if (exposure.level === "restricted" && !caller.restrictedOpen.includes(action.id)) return { ...base, availability: "restricted", reason: exposure.reason };
  if (!(await permitted(ctx, action.policy as AccessPolicy, action.policy.scopes, action.id))) return { ...base, availability: "not_permitted", reason: NOT_PERMITTED_REASON };
  if ((action.effect === "write" || action.effect === "external") && caller.scope !== "read_write") return { ...base, availability: "read_only", reason: READ_ONLY_REASON };
  return { ...base, availability: "available" };
}

/**
 * The catalog as this connection sees it: every data export and every action a person can run through the API, each
 * with whether this connection can use it and why not. Restricted operations are listed on purpose, so an agent can
 * tell its person instead of guessing.
 */
export async function catalog(caller: Caller, options: { query?: string; kind?: "all" | "data" | "action"; available_only?: boolean; limit?: number } = {}) {
  await loadOrganization(caller.auth.orgId);
  const ctx = caller.context();
  const words = String(options.query || "").toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const kind = options.kind || "all";
  const out: OperationSummary[] = [];
  if (kind !== "action") for (const { provider, name, entry, lifecycle } of apiExports()) {
    const id = `${provider.id}.${name}`;
    if (dataExposure("client", id).level === "never" || !matches(`${id} ${entry.description} ${provider.apps.join(" ")}`)) continue;
    const ok = await permitted(ctx, entry.access as AccessPolicy, entry.access.scopes, id);
    out.push({ kind: "data", id, version: provider.version, effect: "read", description: String(entry.description || ""), scopes: entry.access.scopes, listable: !!entry.listable, lifecycle,
      availability: ok ? "available" : "not_permitted", ...(ok ? {} : { reason: NOT_PERMITTED_REASON }) });
  }
  if (kind !== "data") for (const action of apiActions()) {
    if (!matches(`${action.id} ${action.description} ${action.domain}`)) continue;
    const summary = await actionSummary(caller, ctx, action);
    if (summary) out.push(summary);
  }
  const rank = (entry: OperationSummary) => (entry.availability === "available" ? 0 : entry.availability === "read_only" ? 1 : entry.availability === "restricted" ? 2 : 3);
  const shown = (options.available_only ? out.filter((entry) => entry.availability === "available") : out).sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  const limit = Math.min(1000, Math.max(1, options.limit ?? 1000));
  return { operations: shown.slice(0, limit), total: shown.length, more: shown.length > limit };
}

/**
 * One operation's contract: schemas, version, lifecycle, effect and whether this connection can use it. Without a
 * version it describes the version an unpinned call would get; a retired version is still described, marked.
 */
export async function describeOperation(caller: Caller, kind: "data" | "action", id: string, version?: string, notices?: Notices) {
  await loadOrganization(caller.auth.orgId);
  const ctx = caller.context();
  if (kind === "action") {
    const action = version ? describeAction(id, version) : apiActionVersion(id);
    const summary = action ? await actionSummary(caller, ctx, action) : null;
    if (!action || !summary) return { found: false as const, kind, id };
    notice(notices, "action", action.id, action.version, action.lifecycle);
    return { found: true as const, ...summary, idempotency: action.idempotency, input_schema: action.inputSchema, output_schema: action.outputSchema };
  }
  const dot = id.lastIndexOf(".");
  const providerId = id.slice(0, Math.max(0, dot)), name = id.slice(dot + 1);
  const provider = dot > 0 ? (version ? describeDataProvider(providerId, version) : apiExportVersion(providerId, name)?.provider ?? null) : null;
  const entry = provider && Object.hasOwn(provider.exports, name) ? provider.exports[name] : undefined;
  if (!provider || !entry) return { found: false as const, kind, id };
  const lifecycle = (entry as { lifecycle?: Lifecycle }).lifecycle ?? { stability: "beta" as const };
  notice(notices, "data", id, provider.version, lifecycle);
  const ok = await permitted(ctx, entry.access as AccessPolicy, entry.access.scopes, id);
  return { found: true as const, kind, id, version: provider.version, effect: "read", description: entry.description, scopes: entry.access.scopes, lifecycle, availability: ok ? "available" : "not_permitted",
    ...(ok ? {} : { reason: NOT_PERMITTED_REASON }), schema: entry.schema, args_schema: entry.argsSchema, units: entry.units, listable: entry.listable };
}

/** A target always belongs to the connection's organization; a caller may leave the organization out. */
export function normalizeTarget(caller: Caller, value: unknown): TargetRef {
  const raw = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const scope = String(raw.scope || "organization");
  if (!["global", "organization", "project"].includes(scope)) throw badRequest("api_target_invalid", "target.scope is global, organization or project.");
  if (raw.organizationId !== undefined && String(raw.organizationId) !== caller.auth.orgId) throw forbidden("api_tenant_denied", "A connection only reaches its own organization.");
  if (scope === "project" && !String(raw.projectId || "")) throw badRequest("api_project_required", "A project target needs projectId.");
  const target: TargetRef = { scope: scope as TargetScope };
  if (scope !== "global") target.organizationId = caller.auth.orgId;
  if (raw.projectId) target.projectId = String(raw.projectId);
  if (raw.branchId) target.branchId = String(raw.branchId);
  if (raw.id) target.id = String(raw.id);
  return target;
}

/** The source an API read names, at the version a connection gets (see versions.ts); an unknown one is left for the read to refuse. */
function sourceRef(caller: Caller, input: { id?: unknown; provider?: unknown; export?: unknown; version?: unknown; target?: unknown; args?: unknown }, notices?: Notices): SourceRef {
  let provider = String(input.provider || ""), exportId = String(input.export || "");
  if (!provider && input.id) { const id = String(input.id); const dot = id.lastIndexOf("."); provider = id.slice(0, dot); exportId = id.slice(dot + 1); }
  if (!provider || !exportId) throw badRequest("api_source_invalid", "Name the data export by id (provider.export).");
  const requested = input.version ? String(input.version) : undefined;
  const chosen = apiExportVersion(provider, exportId, requested);
  if (chosen) notice(notices, "data", `${provider}.${exportId}`, chosen.version, chosen.lifecycle);
  const version = chosen?.version ?? requested;
  return { provider, export: exportId, ...(version ? { version } : {}), target: normalizeTarget(caller, input.target),
    ...(input.args && typeof input.args === "object" ? { args: input.args as Record<string, unknown> } : {}) };
}

export async function readData(caller: Caller, input: Parameters<typeof sourceRef>[1], notices?: Notices) {
  await loadOrganization(caller.auth.orgId);
  return readPublishedData(caller.context(), sourceRef(caller, input, notices));
}

export async function listData(caller: Caller, input: Parameters<typeof sourceRef>[1] & { limit?: unknown; cursor?: unknown }, notices?: Notices) {
  await loadOrganization(caller.auth.orgId);
  const limit = Math.min(200, Math.max(1, Number(input.limit) || 50));
  return listPublishedData(caller.context(), sourceRef(caller, input, notices), { limit, ...(input.cursor ? { cursor: String(input.cursor) } : {}) });
}

/**
 * Run an action. The idempotency key makes a retry safe: the same key with the same input returns the first result
 * and never repeats the effect. Both transports require the caller to supply the key.
 */
export async function invoke(caller: Caller, input: { action?: unknown; version?: unknown; target?: unknown; input?: unknown }, idempotencyKey?: string, notices?: Notices) {
  await loadOrganization(caller.auth.orgId);
  const action = String(input.action || "");
  if (!action) throw badRequest("api_action_required", "Name the action to run.");
  const chosen = apiActionVersion(action, input.version ? String(input.version) : undefined);
  if (chosen) notice(notices, "action", chosen.id, chosen.version, chosen.lifecycle);
  const version = chosen?.version ?? (input.version ? String(input.version) : undefined);
  const args = input.input && typeof input.input === "object" && !Array.isArray(input.input) ? input.input : {};
  const key = idempotencyKey?.trim();
  if (!key || key.length > 200) throw badRequest("api_idempotency_required", "Supply a unique idempotency key (1–200 characters) and reuse it for retries.");
  return invokeAction(caller.context("command"), { action, ...(version ? { version } : {}), target: normalizeTarget(caller, input.target) }, args, { idempotencyKey: `client:${caller.connection.id}:${key}` });
}

export async function howTos(orgId: string, query?: string) {
  return { how_tos: searchHowTos(String(query || ""), await howTosFor(orgId)).map(howToSummary) };
}

/** A how-to names tools of FirstMate's own assistant; for a connection they map onto the API's tools. */
const TOOL_NAMES: Record<string, string> = { platform_search: "firstmate_search", platform_describe: "firstmate_describe", platform_read: "firstmate_read", platform_list: "firstmate_list", platform_invoke: "firstmate_invoke" };

export async function howTo(orgId: string, id: string) {
  const offered = await howTosFor(orgId), entry = howToEntry(id, offered);
  if (!entry) return { found: false, known_ids: offered.map((known) => known.id) };
  const steps = entry.steps.map((step, index) => {
    const shown = presentHowToStep(step, index) as Record<string, unknown>;
    return JSON.parse(JSON.stringify(shown).replace(/\bplatform_(search|describe|read|list|invoke)\b/g, (name) => TOOL_NAMES[name] || name));
  });
  return { found: true, id: entry.id, title: entry.title, use_when: entry.use_when, steps, ...(entry.notes?.length ? { notes: entry.notes } : {}),
    note: "Steps that name another FirstMate assistant's tools are things a person does in FirstMate; tell them instead of attempting it." };
}
