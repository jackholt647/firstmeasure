import { randomUUID } from "node:crypto";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import type { JsonObject } from "../platform/storage.js";
import { libraryEntries, libraryEntry } from "../config-library/library.js";
import { automationCatalog } from "../work/catalog.js";
import { describeBlockKinds } from "./blocks/index.js";
import { chainIssue, flowDefinitionSchema, type FlowDefinition, type FlowSurface } from "./contracts.js";
import { decodedFrom, storedFlowVersion } from "./decode/index.js";
import { styleFitIssues } from "./fit.js";
import { previewStep as previewRunStep } from "./runs.js";
import { flowStyles, NEW_FLOW_STYLE, SURFACE_DEFAULT_STYLE } from "./styles.js";
import { archiveHead, listHeads, readHead, readVersion, writeVersion, type FlowVersion } from "./storage.js";

export { abandonRun, advanceRun, backRun, canPlayFlows, flowAutomationsForEvent, forwardRun, jumpRun, pushRuns, readRunView, rollbackRun, runButtonAction, runEvents, runsFor, runSummary, runView, startRun } from "./runs.js";

/**
 * Flows: definitions (docs/architecture/flows.md). Every save is a new version; a stored definition of any schema is
 * read as schema 2 through the decoders and never rewritten; a new save is schema 2. Runs are `runs.ts`.
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
export const FLOW_TEMPLATE_KIND = "flow_template";

/** Who may edit flows: company settings, or communications (call scripts were edited with it). */
export function canEditFlows(auth: PlatformAuthContext) {
  return hasPermission(auth, "manage_company_settings") || hasPermission(auth, "manage_communications");
}
function requireEditor(auth: PlatformAuthContext) {
  if (!canEditFlows(auth)) throw forbidden("flows_edit_denied", "Editing flows needs company settings or communications access.");
}
export function parseFlow(value: unknown): FlowDefinition {
  const parsed = flowDefinitionSchema.safeParse(value);
  if (!parsed.success) throw badRequest("flow_invalid", parsed.error.issues[0]?.message || "This flow is not valid.", { issues: parsed.error.issues.slice(0, 12).map((issue) => ({ path: issue.path.join("."), message: issue.message })) });
  return parsed.data;
}

function summary(head: { id: string; latest_version: number; published_version: number; archived: boolean; updated_at: string }, version: FlowVersion | null) {
  const definition = object(version?.definition);
  return { id: head.id, name: text(version?.name), kind: text(version?.kind) || "workflow", icon: text(definition.icon), color: text(definition.color), description: text(definition.description),
    latest_version: head.latest_version, published_version: head.published_version, archived: head.archived, updated_at: head.updated_at, entry: object(definition.entry),
    // A published call script is a workflow; its flow is only what calls play (comms/calls/script-workflows.ts).
    compiled_from: text(object(object(definition.metadata).call_script_workflow).id) ? "call_script" : "" };
}

/**
 * The organization's flows. `kinds` lists some kinds alone; `compiled: false` leaves out the flows a published call
 * script made (they are changed by changing the script, so a list of things to edit must not show both).
 */
export async function listFlows(auth: PlatformAuthContext, options: { includeArchived?: boolean | undefined; kinds?: string[] | undefined; compiled?: boolean | undefined } = {}) {
  const heads = (await listHeads(auth.orgId)).filter((head) => options.includeArchived || !head.archived);
  const versions = await Promise.all(heads.map((head) => readVersion(auth.orgId, head.id, head.latest_version)));
  return heads.map((head, index) => summary(head, versions[index] || null))
    .filter((flow) => (!options.kinds?.length || options.kinds.includes(flow.kind)) && (options.compiled !== false || !flow.compiled_from));
}

/**
 * A platform flow template that plays as it is until the organization copies it (decision 1: closeout is our
 * `flow_template`; an organization gets its own copy the first time it edits it). Only entries that say `plays`.
 */
export function templateFlow(id: string) {
  const entry = libraryEntry<JsonObject>(FLOW_TEMPLATE_KIND, id);
  if (!entry || entry.data.plays !== true) return null;
  const definition = parseFlow(entry.data.definition);
  return { id, name: definition.name, kind: definition.kind, icon: definition.icon, color: definition.color, description: definition.description, latest_version: 0, published_version: 0, archived: false,
    updated_at: "", entry: definition.entry as unknown as JsonObject, version: 0, status: "published", definition, stored_schema: 2, decoded_from: null, template_revision: entry.revision };
}

/** The flow as it plays (its published version) or, for an editor, its newest version. */
export async function readFlow(org: string, id: string, options: { version?: number; latest?: boolean } = {}) {
  const head = await readHead(org, id);
  // The organization's own copy wins; without one, a platform template that plays as it is.
  if (!head && !options.version) { const template = templateFlow(id); if (template) return template; }
  if (!head) throw notFound("flow_not_found", "This flow does not exist.");
  const version = options.version || (options.latest ? head.latest_version : head.published_version);
  if (!version) throw notFound("flow_not_published", "This flow has not been published yet.");
  const found = await readVersion(org, id, version);
  if (!found) throw notFound("flow_version_not_found", "This version of the flow does not exist.");
  return { ...summary(head, found), version: found.version, status: found.status, definition: parseFlow(found.definition), stored_schema: storedFlowVersion(found.definition), decoded_from: decodedFrom(found.definition) };
}

/** `newFlowStyle`: the assistant made this flow (its save tools), not setup code; the editor's New flow starts with the style itself. */
export async function saveFlow(auth: PlatformAuthContext, input: { id?: string; definition?: unknown; publish?: boolean; expected_version?: number; newFlowStyle?: boolean }) {
  requireEditor(auth);
  // A save is always schema 2, whatever it was read as.
  const definition = parseFlow(input.definition);
  const id = text(input.id) || `flow_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(id)) throw badRequest("flow_id_invalid", "A flow id uses letters, numbers, dots, dashes and underscores.");
  const chain = chainIssue(id, definition);
  if (chain) throw badRequest("flow_invalid", chain, { issues: [{ path: "agent.next.flow", message: chain }] });
  // A new workflow the assistant makes (flows_save, flows_save_draft) that names no style plays the default (decision 20),
  // as the editor's New flow starts with it; setup code's own flows and saved flows keep what they have.
  if (input.newFlowStyle && definition.kind === "workflow" && !definition.style && !(await readHead(auth.orgId, id))) definition.style = { id: NEW_FLOW_STYLE.id, params: { ...NEW_FLOW_STYLE.params } };
  const saved = await writeVersion(auth.orgId, id, { name: definition.name, kind: definition.kind, definition: definition as unknown as JsonObject, publish: input.publish !== false, authorId: auth.userId,
    ...(input.expected_version !== undefined ? { expectedVersion: Number(input.expected_version) } : {}) });
  if (saved.conflict) throw conflict("flow_changed", "This flow changed since you opened it. Reload it before saving.", { latest_version: saved.latest });
  return { ...(await readFlow(auth.orgId, id, { version: saved.version })), fit: flowFit(definition), ...(await chainWarnings(auth.orgId, definition)) };
}
/** A next flow (`agent.next`) that is not an agentic flow here yet: a warning, since it may be saved after this one. */
async function chainWarnings(org: string, definition: FlowDefinition) {
  const next = definition.agent?.next?.flow;
  if (!next) return {};
  const found = await readFlow(org, next).catch(() => null);
  return found?.definition.kind === "agentic" ? {} : { warnings: [`"${next}" is not an agentic flow${found ? "" : " here yet"}: the agent cannot go on to it.`] };
}

/** Where the flow's blocks need more than the styles its surfaces may use offer (warnings, never refusals). */
export function flowFit(definition: FlowDefinition) {
  const styles = flowStyles();
  const ids = new Set<string>([...(definition.style ? [definition.style.id] : []), ...(Object.entries(SURFACE_DEFAULT_STYLE) as Array<[FlowSurface, string]>)
    .filter(([surface]) => definition.kind === "call" || surface !== "call").map(([, style]) => style)]);
  return styles.filter((style) => ids.has(style.id)).flatMap((style) => styleFitIssues(definition, style));
}

/** What the editor needs beside the flows: the block palette (the registry) and the styles with their parameters. */
export function flowLibrary() {
  return { block_kinds: describeBlockKinds(), styles: flowStyles() };
}

/** A preview plays a definition without a run or any writes (setups, the editor). */
export function previewStep(definitionValue: unknown, input: { step_id?: string; answers?: unknown }, auth?: PlatformAuthContext) {
  return previewRunStep(definitionValue, input, parseFlow, auth);
}

export async function archiveFlow(auth: PlatformAuthContext, id: string, archived = true) {
  requireEditor(auth);
  if (!(await readHead(auth.orgId, id))) throw notFound("flow_not_found", "This flow does not exist.");
  await archiveHead(auth.orgId, id, archived);
  return { id, archived };
}

/** Library flow templates (config library kind `flow_template`): starting points an organization copies. */
export function flowTemplates() {
  return libraryEntries<JsonObject>(FLOW_TEMPLATE_KIND).map((entry) => ({ id: entry.id, title: text(entry.title), definition: object(entry.data.definition), description: text(entry.data.description) }));
}

/**
 * The automations an `action` block or an outcome's effect may name, for the editor's picker: the catalog's actions an
 * organization rule may use (not internal machinery), with their input schemas so the editor draws their fields.
 */
export function flowActions() {
  return automationCatalog().actions.filter((action) => !action.internal)
    .map((action) => ({ id: action.id, title: action.title, category: action.category, description: action.description, input_schema: action.input_schema }));
}

/** The flows offered in the New menu for this person: published, not archived, `entry.new_menu.enabled`, their roles. */
export async function newMenuFlows(auth: PlatformAuthContext) {
  const roles = new Set([text(auth.role), ...((auth.accessProfile?.access_role_ids || []) as string[]).map(text)]);
  return (await listFlows(auth)).filter((flow) => flow.published_version > 0)
    .map((flow) => ({ flow, entry: object(object(flow.entry).new_menu) }))
    .filter(({ entry }) => entry.enabled === true && (!Array.isArray(entry.role_ids) || !entry.role_ids.length || hasPermission(auth, "manage_company_settings") || (entry.role_ids as string[]).some((role) => roles.has(text(role)))))
    .sort((a, b) => Number(a.entry.sort_order || 0) - Number(b.entry.sort_order || 0) || a.flow.name.localeCompare(b.flow.name))
    .map(({ flow, entry }) => ({ id: flow.id, label: text(entry.label) || flow.name, icon: text(entry.icon) || flow.icon || "fa-diagram-project", kind: flow.kind }));
}

