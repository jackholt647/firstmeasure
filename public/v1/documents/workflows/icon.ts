// A workflow's icon (docs/architecture/document-thumbnails.md, "Workflows are icons"). A picture of one step of a
// workflow does not say what the workflow is for, so Template Studio shows an icon instead, chosen in this order:
//   1. the icon set on the workflow itself (`definition.icon`, versioned with the rest of the workflow);
//   2. the icon of the document type it makes: the type of the templates that start with it, as New document shows it;
//   3. what it does, from its name and its pages (a new lead, signing, payment, an inspection, scheduling);
//   4. one neutral workflow icon.
// Nothing here is stored: a list asks for the icons of the workflows it shows.

import type { AgentTool } from "../../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../../agents/util.js";
import { can, type PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden } from "../../platform/errors.js";
import { DOCUMENT_CAPABILITIES } from "../capability_policy.js";
import { readOrganizationDocumentTypes, type OrganizationDocumentType } from "../settings.js";
import { listDocumentTemplates, listDocumentWorkflows, publishDocumentWorkflow, readDocumentWorkflow, readDocumentWorkflowVersion } from "../storage.js";
import { documentType } from "../types/registry.js";

export const WORKFLOW_ICON = "fa-diagram-project";
export const isIconName = (value: unknown) => typeof value === "string" && /^fa-[a-z0-9-]{1,60}$/.test(value);
export type WorkflowIconSource = "workflow" | "document_type" | "purpose" | "default";
export type WorkflowIcon = { icon: string; source: WorkflowIconSource };

/**
 * The icons a person chooses from (the searchable list in a workflow's setup). The studio adds the icons its workflows
 * already have, so one can always be given the icon of what it makes.
 */
export const WORKFLOW_ICON_CHOICES = [
  "fa-diagram-project", "fa-route", "fa-list-check", "fa-clipboard-list", "fa-clipboard-check", "fa-file-signature",
  "fa-file-invoice-dollar", "fa-file-invoice", "fa-file-contract", "fa-file-lines", "fa-pen-to-square", "fa-signature",
  "fa-credit-card", "fa-money-bill-wave", "fa-hand-holding-dollar", "fa-receipt", "fa-calculator", "fa-scale-balanced",
  "fa-user-plus", "fa-user-check", "fa-users", "fa-handshake", "fa-phone", "fa-envelope", "fa-comments", "fa-bullhorn",
  "fa-magnifying-glass", "fa-ruler-combined", "fa-camera", "fa-images", "fa-house", "fa-house-chimney", "fa-building",
  "fa-hammer", "fa-screwdriver-wrench", "fa-helmet-safety", "fa-toolbox", "fa-paint-roller", "fa-truck", "fa-boxes-stacked",
  "fa-basket-shopping", "fa-calendar-days", "fa-calendar-check", "fa-clock", "fa-flag-checkered", "fa-shield-halved",
  "fa-certificate", "fa-award", "fa-star", "fa-chart-column", "fa-cloud-rain", "fa-wind", "fa-sun", "fa-leaf", "fa-bolt",
  "fa-droplet", "fa-fire", "fa-triangle-exclamation", "fa-circle-question", "fa-gear"
];

/** What a workflow is for, when no document type says it: a word in its name first, then the kinds of its fields. */
const PURPOSES: Array<{ icon: string; words: RegExp; kinds: string[] }> = [
  { icon: "fa-user-plus", words: /\b(new lead|leads?|intake|inquir(y|ies)|enquir(y|ies))\b/i, kinds: [] },
  { icon: "fa-magnifying-glass", words: /\b(inspect(ion)?s?|assessments?|surveys?|site visits?)\b/i, kinds: ["measurements"] },
  { icon: "fa-calendar-days", words: /\b(schedul(e|ing)|appointments?|bookings?|calendar)\b/i, kinds: ["appointment", "schedule", "schedule_picker"] },
  { icon: "fa-signature", words: /\b(sign(ing|ed|ature|-off| off)?|e-?sign)\b/i, kinds: ["signature"] },
  { icon: "fa-credit-card", words: /\b(payments?|deposits?|pay|collect)\b/i, kinds: ["payment"] }
];

function fieldKinds(definition: JsonObject) {
  const kinds = new Set<string>();
  for (const step of Array.isArray(definition.steps) ? definition.steps : []) {
    const page = asObject(step);
    const items = [...(Array.isArray(page.items) ? page.items : []), ...(Array.isArray(page.sections) ? page.sections : []).flatMap((section) => asObject(section).items as unknown[] || [])];
    for (const item of items) kinds.add(cleanText(asObject(item).kind));
  }
  return kinds;
}

/** What an organization's lists need to tell a workflow's document type: its types and its templates. */
export type IconContext = { types: OrganizationDocumentType[]; assignments: Record<string, string>; templates: JsonObject[] };
export async function iconContext(orgId: string): Promise<IconContext> {
  const [filed, templates] = await Promise.all([readOrganizationDocumentTypes(orgId), listDocumentTemplates(orgId)]);
  return { types: filed.types.filter((type) => !type.archived), assignments: filed.assignments, templates };
}

/** The icon of the document type a workflow makes, as New document shows that type; empty when nothing says. */
function documentTypeIcon(workflow: JsonObject, context: IconContext) {
  const id = cleanText(workflow.id), metadata = asObject(workflow.metadata);
  const templates = context.templates.filter((template) => cleanText(asObject(template.metadata).default_workflow_id) === id && cleanText(template.status) !== "archived");
  for (const template of templates) {
    const moved = context.assignments[cleanText(template.id)];
    const type = context.types.find((entry) => entry.id === moved) || context.types.find((entry) => entry.kind === cleanText(template.document_type));
    const icon = type?.icon || documentType(cleanText(template.document_type))?.icon;
    if (isIconName(icon)) return icon!;
  }
  for (const kind of [asObject(metadata.document_setup).document_kind, metadata.document_type]) {
    const type = context.types.find((entry) => entry.kind === cleanText(kind));
    const icon = type?.icon || documentType(cleanText(kind))?.icon;
    if (cleanText(kind) && isIconName(icon)) return icon!;
  }
  return "";
}

export function workflowIcon(workflow: JsonObject, definition: JsonObject, context: IconContext): WorkflowIcon {
  if (isIconName(definition.icon)) return { icon: cleanText(definition.icon), source: "workflow" };
  const typed = documentTypeIcon(workflow, context);
  if (typed) return { icon: typed, source: "document_type" };
  const name = `${cleanText(workflow.name)} ${cleanText(definition.name)}`;
  const named = PURPOSES.find((purpose) => purpose.words.test(name));
  if (named) return { icon: named.icon, source: "purpose" };
  const kinds = fieldKinds(definition), used = PURPOSES.find((purpose) => purpose.kinds.some((kind) => kinds.has(kind)));
  if (used) return { icon: used.icon, source: "purpose" };
  return { icon: WORKFLOW_ICON, source: "default" };
}

const currentDefinition = async (orgId: string, row: JsonObject) => Number(row.current_version)
  ? asObject(asObject(await readDocumentWorkflowVersion(orgId, cleanText(row.id), Number(row.current_version)).catch(() => null)).definition) : {};

/** Rows of a workflows list with their icons: `icon` and `icon_source` (whether it was set or worked out). */
export async function withWorkflowIcons(orgId: string, rows: JsonObject[]) {
  if (!rows.length) return rows;
  const [context, definitions] = await Promise.all([iconContext(orgId), Promise.all(rows.map((row) => currentDefinition(orgId, row)))]);
  return rows.map((row, at) => {
    const { icon, source } = workflowIcon(row, definitions[at]!, context);
    // What it would be without its own, for the setup's "Use automatic".
    const automatic = source === "workflow" ? workflowIcon(row, { ...definitions[at]!, icon: undefined }, context).icon : icon;
    return { ...row, icon, icon_source: source, icon_automatic: automatic };
  });
}

/** A workflow's published versions, newest first, each with when, who and the icon it had. */
export async function workflowVersionIcons(orgId: string, id: string): Promise<JsonObject[]> {
  const { listAssetVersionDetails } = await import("../storage.js");
  const [row, versions, context] = await Promise.all([readDocumentWorkflow(orgId, id), listAssetVersionDetails(orgId, "workflow", id), iconContext(orgId)]);
  const current = Number(row.current_version || 0);
  // The newest versions say which icon and pages they had; older ones are listed with what the workflow is for.
  const definitions = await Promise.all(versions.map((entry, at) => at >= 24 ? Promise.resolve({} as JsonObject) : readDocumentWorkflowVersion(orgId, id, Number(entry.version)).then((saved) => asObject(asObject(saved).definition)).catch(() => ({}) as JsonObject)));
  return versions.map((entry, at) => {
    const definition = definitions[at]!, { icon, source } = workflowIcon(row, definition, context);
    const steps = (Array.isArray(definition.steps) ? definition.steps : []).map((step) => cleanText(asObject(step).title) || cleanText(asObject(step).id)).filter(Boolean);
    return { ...entry, current: Number(entry.version) === current, icon, icon_source: source, steps };
  });
}

/**
 * Sets a workflow's icon (or takes it off, `icon: ""`, so it is worked out again) by publishing its current definition
 * with the icon as a new version. Documents keep the version they were made with; nothing else in it changes.
 */
export async function setWorkflowIcon(ctx: PlatformAuthContext, id: string, icon: string) {
  if (!await can(ctx, DOCUMENT_CAPABILITIES.workflowAuthoring).catch(() => false)) throw forbidden("capability_disabled", "Workflow authoring is disabled for this organization.");
  if (icon && !isIconName(icon)) throw badRequest("workflow_icon", "An icon is a Font Awesome name such as fa-file-signature.");
  const row = await readDocumentWorkflow(ctx.orgId, id), version = Number(row.current_version || 0);
  if (!version) throw badRequest("workflow_unpublished", "This workflow has no published version yet; set its icon in the editor's Setup and publish it.");
  const definition = await currentDefinition(ctx.orgId, row);
  if ((cleanText(definition.icon) || "") === icon) return { id, icon: icon || null, version, changed: false };
  const next: JsonObject = { ...definition };
  if (icon) next.icon = icon; else delete next.icon;
  const published = await publishDocumentWorkflow(ctx.orgId, id, { definition: next, expected_version: version }, ctx);
  return { id, icon: icon || null, version: Number(published.current_version || version + 1), changed: true };
}

export const workflowIconTools: AgentTool[] = [{
  name: "document_workflow_icon_set",
  description: `Set the icon a document workflow shows in Template Studio, or clear it (icon: "") so it is worked out again from the document type the workflow makes and what it does. This publishes the workflow's current definition with the icon as a new version; documents keep their version and nothing else changes. Use one of: ${WORKFLOW_ICON_CHOICES.join(", ")}.`,
  parameters: {
    type: "object",
    properties: { name: { type: "string", description: "The workflow's id or name." }, icon: { type: "string", description: "A Font Awesome icon name, or an empty string to clear it." } },
    required: ["name", "icon"], additionalProperties: false
  },
  permission: "manage_company_settings",
  gate: (run) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const,
  async execute(run, args) {
    try {
      if (!run.ctx) throw forbidden("workflow_icon_user", "A signed-in user is required to set a workflow's icon.");
      const wanted = cleanText(args.name), rows = (await listDocumentWorkflows(run.orgId)).filter((row) => cleanText(row.status) !== "archived");
      const byId = rows.filter((row) => cleanText(row.id) === wanted), found = byId.length ? byId : rows.filter((row) => cleanText(row.name).toLowerCase() === wanted.toLowerCase());
      if (found.length !== 1) return toolError(found.length ? `More than one workflow is called "${wanted}": ${found.slice(0, 8).map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ")}. Use its id.` : `There is no workflow "${wanted}".`);
      return { ok: true, ...await setWorkflowIcon(run.ctx, cleanText(found[0]!.id), cleanText(args.icon)) };
    } catch (error) {
      return toolError(errorMessage(error));
    }
  }
}];
