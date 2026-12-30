import type { PlatformAuthContext } from "../platform/auth.js";
import { listDocumentFields, type JsonObject } from "../platform/storage.js";
import { listNodeRecords } from "../work/storage.js";
import { MADE_TODO_SOURCES, isCallTodo, todoCall } from "../work/followups.js";
import { isIntakePlan } from "../work/opportunities.js";
import { listAllContactLinks, listAllContacts } from "../contacts/records.js";
import { normalizeCustomFieldPath } from "../custom_fields/service.js";
import { crmProjectDocuments } from "./project-source.js";
import { crmPlans } from "./work-source.js";
import { hasResourcePermission } from "../workforce/department-access.js";
import { branchScope } from "../workforce/branch-scope.js";
import { templateLook } from "./map.js";
import { VIEW_KIND_IDS, type ViewKindId } from "./kinds/index.js";

// The CRM's collections (docs/architecture/crm.md, "Views"): flat rows built from the
// records that exist (contacts, projects, work plans and nodes, call lists, schedule
// events) and never written. Building them reads every record of a collection; that is
// in docs/optimization-backlog.md ("CRM views").

// `projects` is every project in any stage of any scope, done and closed ones included. `outreach` lists no rows: such a
// view holds what goes out (scheduled posts, campaigns, announcements), each reaching a view of people or no one.
// `assistant` lists no rows either: such a view is the assistant itself, with what it shows beside it (GP-770).
export type CrmCollection = "opportunities" | "contacts" | "follow_ups" | "appointments" | "projects" | "outreach" | "assistant" | ViewKindId;
export const CRM_COLLECTIONS: CrmCollection[] = ["opportunities", "contacts", "follow_ups", "appointments", "projects", "outreach", "assistant", ...VIEW_KIND_IDS];
/** Collections with no rows of their own; a kind of view that reads itself (crm/kinds) sends them a page at a time. */
export const ROWLESS_COLLECTIONS: CrmCollection[] = ["outreach", "assistant", ...VIEW_KIND_IDS];
export type FieldType = "text" | "number" | "money" | "date" | "bool" | "select" | "multi" | "user" | "contact";
export type CrmField = {
  key: string; label: string; term?: string; type: FieldType; group?: string;
  /** Another row key shown under this value when the field is a view's first column. */
  sub?: string;
  options?: { value: string; label: string; color?: string; icon?: string }[];
  column?: boolean; sortable?: boolean; groupable?: boolean; filterable?: boolean; writable?: boolean;
};
export type CrmRow = JsonObject & { id: string };
export type CollectionResult = { rows: CrmRow[]; fields: CrmField[]; labels: Record<string, string>;
  /** Leads: when each lost one was lost, by row id (crm/ends.ts). A scope's loss is dated on its plan, which a row's own `lost_at` does not show. */
  lostOn?: Map<string, string> };

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const strings = (value: unknown) => [...new Set(list(value).map(text).filter(Boolean))];
const DAY = 86_400_000;
const time = (value: unknown) => { const t = Date.parse(text(value)); return Number.isFinite(t) ? t : NaN; };
const latest = (...values: unknown[]) => values.map(text).filter(v => Number.isFinite(time(v))).sort().at(-1) || "";

/** What one viewer may see: rows outside it are dropped before any filter runs. */
export function rowAccess(ctx: PlatformAuthContext | null) {
  if (!ctx) return { project: () => true, contact: () => true };
  const scope = branchScope(ctx);
  const branchOk = (ids: string[]) => !scope.restricted_view || !ids.length || ids.some(id => scope.visible_branch_ids.includes(id));
  return {
    project: (project: JsonObject) => branchOk([text(project.branch_id) || "default"]) && hasResourcePermission(ctx, "view_projects", { ...project, department_ids: list(project.department_ids) }),
    contact: (branchIds: string[]) => branchOk(branchIds)
  };
}

/** Money text ("$12,345.60") or cents to cents. */
function cents(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  const parsed = Number(text(value).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) && text(value) ? Math.round(parsed * 100) : 0;
}

function proposalValue(project: JsonObject) {
  const proposals = list(project.proposals).map(object);
  const signed = proposals.find(p => text(p.status) === "signed");
  const active = signed || proposals.find(p => text(p.proposal_id || p.id) === text(project.active_proposal_id)) || proposals[0];
  if (!active) return 0;
  const totals = object(active.totals);
  return cents(active.total_cents ?? totals.total ?? object(object(active.builder_document).totals).total);
}

type CustomFieldDef = { path: string; label: string; type: string; options?: unknown[] };
const fieldDefsOf = (schema: JsonObject): CustomFieldDef[] => list(schema.fields || schema.definitions).map(object)
  .map(f => ({ path: text(f.path || f.key || f.id), label: text(f.label || f.path), type: text(f.type || "text"), options: list(f.options || f.choices) }))
  .filter(f => f.path);
// A project's schema is kept with the project between requests (project-source.ts), and its definitions with it.
const schemaDefs = new WeakMap<object, CustomFieldDef[]>();
function projectFieldDefs(project: JsonObject): CustomFieldDef[] {
  const schema = object(project.custom_field_schema);
  let defs = schemaDefs.get(schema);
  if (!defs) schemaDefs.set(schema, defs = fieldDefsOf(schema));
  return defs;
}
const FIELD_TYPE: Record<string, FieldType> = {
  text: "text", textarea: "text", long_text: "text", email: "text", phone: "text", url: "text",
  number: "number", integer: "number", decimal: "number", percent: "number", currency: "money", money: "money",
  date: "date", datetime: "date", boolean: "bool", checkbox: "bool", select: "select", single_select: "select", multi_select: "multi",
  organization_user: "user", resource_group: "select", assignable_subject: "select", organization_connection: "select", contact: "contact"
};
/** A stored custom field value as one comparable value: assignees and contacts by id. */
function flatFieldValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(flatFieldValue);
  const v = object(value);
  if (Object.keys(v).length) return text(v.subject_id || v.contact_id || v.id || v.value || v.label);
  return value;
}

async function users(org: string) {
  const out = new Map<string, string>();
  for (const doc of await listDocumentFields(org, "users", ["name", "first_name", "last_name", "email"]).catch(() => [])) {
    const d = object(doc.data);
    out.set(text(doc.id), text(d.name || [d.first_name, d.last_name].filter(Boolean).join(" ") || d.email) || text(doc.id));
  }
  return out;
}

async function stageCatalog(org: string, plans: JsonObject[]) {
  const stages = new Map<string, { label: string; color: string; icon: string }>();
  const scopes = new Map<string, string>();
  // Scope templates' custom fields, so a view can filter on a field before any project has it.
  const fields: CustomFieldDef[] = [];
  for (const plan of plans) if (text(plan.template_id)) scopes.set(text(plan.template_id), text(plan.title) || text(plan.template_id));
  const { listScopeTemplates } = await import("../scopes/storage.js");
  for (const template of await listScopeTemplates(org, "default", { include_disabled: true }).catch(() => [] as JsonObject[])) {
    const def = object(template.definition);
    scopes.set(text(template.id), text(template.name || def.name) || text(template.id));
    const root = object(list(object(def.work_plan).root_nodes)[0]);
    // Colour and icon as the pipeline map draws them (crm/map.ts): the stage's own, else its scope's.
    const look = templateLook(template, text(template.id));
    for (const node of list(root.children).map(object)) if (text(node.terminology_key).endsWith("stage")) stages.set(`${text(template.id)}:${text(node.id)}`, { label: text(node.title) || text(node.id), color: text(node.color || object(node.metadata).color) || look.color, icon: text(node.icon || object(node.metadata).icon) || look.icon });
    fields.push(...projectFieldDefs({ custom_field_schema: object(def.custom_fields) }));
  }
  return { stages, scopes, fields };
}

/** A project document as one record, made once while the document is kept (project-source.ts). For reading only. */
const projectRecords = new WeakMap<object, JsonObject>();
function projectOf(document: { id: string; data: JsonObject }): JsonObject {
  let project = projectRecords.get(document);
  if (!project) projectRecords.set(document, project = { id: text(document.id), ...object(document.data) });
  return project;
}

/** Shared context the collections read once per query. */
export async function crmSources(org: string, timing?: { time<T>(label: string, work: Promise<T>): Promise<T> }) {
  const time = <T>(label: string, work: Promise<T>) => timing ? timing.time(label, work) : work;
  const [projects, plans, links, people] = await Promise.all([
    time("projects", crmProjectDocuments(org)), time("plans", crmPlans(org)), time("contact_links", listAllContactLinks(org)), time("users", users(org))
  ]);
  const add = <T>(map: Map<string, T[]>, key: string, value: T) => { const own = map.get(key); if (own) own.push(value); else map.set(key, [value]); };
  const plansByProject = new Map<string, JsonObject[]>();
  for (const plan of plans) add(plansByProject, text(plan.project_id), plan);
  const linksByProject = new Map<string, { contact_id: string; primary: boolean }[]>();
  const linksByContact = new Map<string, string[]>();
  for (const link of links) { add(linksByProject, link.project_id, link); add(linksByContact, link.contact_id, link.project_id); }
  return { org, projects: projects.map(projectOf), plans, plansByProject, linksByProject, linksByContact, people };
}
export type CrmSources = Awaited<ReturnType<typeof crmSources>>;

function salesPlan(plans: JsonObject[]) {
  const live = (p: JsonObject) => !["completed", "canceled"].includes(text(p.status));
  return plans.find(p => p.sales === true && live(p)) || plans.find(p => p.sales === true)
    || plans.find(p => live(p) && text(p.template_id) && !isIntakePlan(p) && object(p.metadata).hide_from_boards !== true);
}

function projectEvents(project: JsonObject) {
  return list(project.events).map(object).filter(e => text(e.id) && !text(e.deleted_at) && !["canceled", "cancelled", "deleted"].includes(text(e.status).toLowerCase()));
}

/** Is this project a lead, an opportunity or a sale: arrived through intake or has a sales scope. */
export function isOpportunityProject(project: JsonObject, plans: JsonObject[]) {
  if (text(project.merged_into) || text(project.deleted_at)) return false;
  return (!!project.lead_source && typeof project.lead_source === "object") || plans.some(p => p.sales === true);
}

export function leadState(project: JsonObject) {
  const lifecycle = object(project.lifecycle), opp = object(lifecycle.opportunities);
  if (lifecycle.new_lead === true) return "new_lead";
  if (Number(opp.won || 0) > 0 || text(lifecycle.sold_at) || text(project.won_at)) return "won";
  if (text(lifecycle.status) === "lost") return "lost";
  // Lost before it had a sales scope, then started on one: the scope says where it is now, not the old date.
  if (Number(opp.open || 0) > 0) return "open";
  return text(project.lost_at) ? "lost" : "closed";
}

export async function opportunityRows(src: CrmSources, ctx: PlatformAuthContext | null, extras: { milestones?: Map<string, JsonObject>; sources?: Map<string, JsonObject>; followUps?: Map<string, string>; touches?: Map<string, string>; stageEntered?: Map<string, string> } = {}): Promise<CollectionResult> {
  const access = rowAccess(ctx);
  const { stages, scopes, fields: templateFields } = await stageCatalog(src.org, src.plans);
  const now = Date.now();
  const customDefs = new Map<string, CustomFieldDef>(templateFields.filter(f => FIELD_TYPE[f.type]).map(f => [f.path, f]));
  const fieldsOfBranch = await branchFields(src), paths = new Map<string, string[]>();
  const rows: CrmRow[] = [], lostOn = new Map<string, string>();
  for (const project of src.projects) {
    const plans = src.plansByProject.get(text(project.id)) || [];
    if (!isOpportunityProject(project, plans) || !access.project(project)) continue;
    const lead = object(project.lead_source), lifecycle = object(project.lifecycle), opp = object(lifecycle.opportunities);
    const plan = salesPlan(plans);
    const instance = list(object(project.work_projection).instances).map(object).find(i => text(i.plan_id) === text(plan?.id)) || {};
    const events = projectEvents(project);
    const future = events.filter(e => time(e.start_at) >= now).sort((a, b) => time(a.start_at) - time(b.start_at));
    const past = events.filter(e => time(e.start_at) < now).sort((a, b) => time(b.start_at) - time(a.start_at));
    const links = src.linksByProject.get(text(project.id)) || [];
    const sourceId = text(lead.source_id), source = sourceId ? extras.sources?.get(sourceId) : undefined;
    const row: CrmRow = {
      id: text(project.id), project_id: text(project.id),
      title: text(project.title || project.customer_name || project.address) || "Untitled",
      address: text(project.address), branch_id: text(project.branch_id) || "default",
      ...rowPoint(project), cover_media_id: projectCover(project),
      created_at: text(project.created_at), updated_at: text(project.updated_at),
      age_days: Number.isFinite(time(project.created_at)) ? Math.max(0, Math.floor((now - time(project.created_at)) / DAY)) : null,
      contact_id: text(project.primary_contact_id || links.find(l => l.primary)?.contact_id || links[0]?.contact_id),
      contact_ids: links.map(l => l.contact_id),
      contact_name: text(project.primary_contact_name || project.customer_name), contact_phone: text(project.primary_contact_phone || project.customer_phone),
      contact_email: text(project.primary_contact_email || project.customer_email),
      state: leadState(project), new_lead: lifecycle.new_lead === true,
      scope_template_id: text(plan?.template_id), scope_name: text(plan?.template_id) ? (scopes.get(text(plan?.template_id)) || text(plan?.title)) : "",
      stage_id: text(plan?.template_id) && text(instance.stage_id) ? `${text(plan?.template_id)}:${text(instance.stage_id)}` : "",
      stage_title: text(instance.stage_title), plan_id: text(plan?.id),
      // In its stage since the plan reached it or, with no stage yet, since it came in.
      // A stage set by hand counts from when it was set; otherwise from the stage node (stageEntered) or the projection.
      stage_entered_at: text(plan?.template_id) && text(instance.stage_id) ? text(instance.manually_set_at || extras.stageEntered?.get(`${text(plan?.id)}:${text(instance.stage_id)}`) || instance.stage_entered_at) : text(project.created_at),
      source_kind: text(lead.kind || project.source), source_provider: text(lead.provider), source_label: text(lead.label),
      source_id: sourceId, source_channel: text(source?.channel), referrer_contact_id: text(lead.referrer_contact_id),
      value_cents: proposalValue(project),
      next_appointment_at: text(future[0]?.start_at), next_appointment_title: text(future[0]?.title),
      last_appointment_at: text(past[0]?.start_at),
      next_follow_up_at: extras.followUps?.get(text(project.id)) || "",
      last_touch_at: latest(extras.touches?.get(text(project.id)), past[0]?.start_at),
      won_at: text(opp.won_at || lifecycle.sold_at || project.won_at), lost_at: text(opp.lost_at || project.lost_at),
      lost_reason: text(project.lost_reason || plans.find(p => p.outcome === "lost")?.outcome_reason),
      // A won sale still inside its cancellation window (crm/rescission.ts).
      rescission_until: (() => { const r = plans.filter(p => p.outcome === "won").map(p => object(object(p.metadata).rescission)).find(r => time(r.deadline) > now); return text(r?.deadline); })(),
      open_opportunities: Number(opp.open || 0),
      feedback_rating: object(project.feedback).rating ?? null,
      tags: strings(project.tags),
      department_ids: list(project.department_ids)
    };
    row.days_in_stage = Number.isFinite(time(row.stage_entered_at)) ? Math.max(0, Math.floor((now - time(row.stage_entered_at)) / DAY)) : null;
    projectCustomValues(row, project, fieldsOfBranch.get(text(project.branch_id) || "default") || [], customDefs, paths);
    if (row.state === "lost") lostOn.set(row.id, latest(row.lost_at, ...plans.filter(p => p.outcome === "lost").map(p => p.outcome_at || p.canceled_at)));
    const reached = extras.milestones?.get(text(project.id)) || {};
    for (const [id, at] of Object.entries(reached)) row[`milestone.${id}`] = at;
    rows.push(row);
  }
  const labels: Record<string, string> = {};
  for (const [id, name] of src.people) labels[`user:${id}`] = name;
  const fields: CrmField[] = [
    { key: "contact_name", label: "Contact", term: "contacts.contact", type: "text", column: true, sub: "title" },
    { key: "title", label: "Project", term: "projects.project", type: "text" },
    { key: "contact_phone", label: "Phone", type: "text", groupable: false },
    { key: "contact_email", label: "Email", type: "text", groupable: false },
    { key: "address", label: "Address", type: "text", groupable: false },
    { key: "state", label: "Lead state", term: "crm.lead_state", type: "select", column: true, options: [
      { value: "new_lead", label: "New lead", color: "#2563eb" }, { value: "open", label: "Open", color: "#f59e0b" },
      { value: "won", label: "Won", color: "#16a34a" }, { value: "lost", label: "Lost", color: "#dc2626" }, { value: "closed", label: "Closed", color: "#667085" }] },
    { key: "new_lead", label: "New lead", term: "crm.new_lead", type: "bool" },
    { key: "scope_template_id", label: "Scope", term: "scope.scope", type: "select", options: [...scopes].map(([value, label]) => ({ value, label })) },
    { key: "stage_id", label: "Stage", term: "work.stage", type: "select", column: true, writable: true, options: [...stages].map(([value, s]) => ({ value, label: s.label, color: s.color, icon: s.icon })) },
    { key: "source_kind", label: "Source type", term: "crm.source_type", type: "select", options: [...new Set(rows.map(r => text(r.source_kind)).filter(Boolean))].map(value => ({ value, label: value.replace(/_/g, " ") })) },
    { key: "source_id", label: "Source", term: "crm.source", type: "select", column: true, options: [...(extras.sources?.values() || [])].map(s => ({ value: text(s.id), label: text(s.path_label || s.label) })) },
    { key: "source_provider", label: "Provider", type: "text" },
    { key: "value_cents", label: "Value", type: "money", column: true, groupable: false },
    { key: "next_appointment_at", label: "Next appointment", term: "crm.next_appointment", type: "date", column: true, groupable: false },
    { key: "next_follow_up_at", label: "Next to-do", type: "date", groupable: false },
    { key: "last_touch_at", label: "Last touch", type: "date", groupable: false },
    { key: "created_at", label: "Created", type: "date", column: true, groupable: false },
    { key: "age_days", label: "Age (days)", type: "number", groupable: false },
    { key: "days_in_stage", label: "Days in stage", type: "number", groupable: false },
    { key: "won_at", label: "Won", type: "date", groupable: false },
    { key: "lost_at", label: "Lost", type: "date", groupable: false },
    { key: "rescission_until", label: "Can cancel until", term: "crm.rescission_until", type: "date", groupable: false },
    { key: "lost_reason", label: "Lost reason", type: "select", options: [...new Set(rows.map(r => text(r.lost_reason)).filter(Boolean))].map(value => ({ value, label: value.replace(/_/g, " ") })) },
    { key: "branch_id", label: "Branch", term: "branches.branch", type: "select", options: [...new Set(rows.map(r => text(r.branch_id)))].map(value => ({ value, label: value })) },
    { key: "feedback_rating", label: "Rating", term: "feedback.rating", type: "number", groupable: false },
    { key: "tags", label: "Tags", type: "multi", groupable: false }
  ];
  fields.push(...customFields(customDefs, src.people));
  return { rows, fields, labels, lostOn };
}

/** Project fields each branch declares for every project (Settings, Custom fields; the lead owner and score), for the branches the projects are in. */
async function branchFields(src: CrmSources) {
  const { readBranchModule } = await import("../platform/storage.js");
  const branches = [...new Set(src.projects.map(project => text(project.branch_id) || "default"))];
  return new Map(await Promise.all(branches.map(async (branch): Promise<[string, CustomFieldDef[]]> => {
    const module = await readBranchModule(src.org, branch, "custom_fields").catch(() => null);
    const declared = list(object(module?.data).fields).map(object).filter(f => text(f.entity || "project") === "project" && f.enabled !== false);
    return [branch, fieldDefsOf({ fields: declared })];
  })));
}

/** Writes a project's custom field values onto its row as `cf.<path>`, collecting their definitions. */
function projectCustomValues(row: CrmRow, project: JsonObject, branchDefs: CustomFieldDef[], customDefs: Map<string, CustomFieldDef>, paths: Map<string, string[]>) {
  const values = object(project.custom_field_values || project.custom_fields);
  for (const defs of [branchDefs, projectFieldDefs(project)]) for (const def of defs) {
    if (!FIELD_TYPE[def.type]) continue;
    if (customDefs.get(def.path) !== def) customDefs.set(def.path, def);
    let path = paths.get(def.path);
    if (!path) paths.set(def.path, path = normalizeCustomFieldPath(def.path).split("."));
    let value: unknown = values;
    for (const segment of path) value = value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject)[segment] : undefined;
    row[`cf.${def.path}`] = flatFieldValue(value);
  }
}

function customFields(customDefs: Map<string, CustomFieldDef>, people: Map<string, string>): CrmField[] {
  return [...customDefs.values()].map(def => {
    const type = FIELD_TYPE[def.type]!;
    const options = list(def.options).map(o => typeof o === "string" ? { value: o, label: o } : { value: text(object(o).value ?? object(o).id ?? object(o).label), label: text(object(o).label ?? object(o).value) }).filter(o => o.value);
    return { key: `cf.${def.path}`, label: def.label, type, group: "fields", ...(type === "user" ? { options: [...people].map(([value, label]) => ({ value, label })) } : options.length ? { options } : {}), groupable: ["select", "user", "bool"].includes(type) };
  });
}

/**
 * Where a project is now (the `projects` collection's `phase`): a new lead; a sale under way; work in production (a
 * live scope that is not a sale); or done: completed, lost or canceled, read from the lifecycle the work projection
 * keeps (work/service.ts projectLifecycleFacts). `none` is a project with no scope and no lead.
 */
export function projectPhase(project: JsonObject, current: JsonObject | undefined) {
  const lifecycle = object(project.lifecycle);
  const live = current && !["completed", "canceled"].includes(text(current.status));
  if (lifecycle.new_lead === true) return "new_lead";
  if (live) return current!.sales === true ? "sale" : "production";
  const status = text(lifecycle.status);
  if (status === "lost" || leadState(project) === "lost") return "lost";
  if (status === "completed" || (current && text(current.status) === "completed")) return "completed";
  if (status === "canceled" || (current && text(current.status) === "canceled")) return "canceled";
  return "none";
}

/**
 * The scope a project is in now: its newest live scope that is not a sale (work in production), else its live sale,
 * else the scope it finished last. Intake plans and scopes hidden from boards are never it.
 */
export function currentPlan(plans: JsonObject[]) {
  const shown = plans.filter(p => !isIntakePlan(p) && object(p.metadata).hide_from_boards !== true && text(p.template_id));
  const live = shown.filter(p => !["completed", "canceled"].includes(text(p.status)));
  const newest = (items: JsonObject[], key: (p: JsonObject) => string) => [...items].sort((a, b) => key(b).localeCompare(key(a)))[0];
  return newest(live.filter(p => p.sales !== true), p => text(p.started_at || p.created_at))
    || newest(live, p => text(p.started_at || p.created_at))
    || newest(shown, p => text(p.completed_at || p.canceled_at || p.started_at || p.created_at));
}

/**
 * Where a project is, for the CRM map (GP-700): its own lat/lng (the server's lookup writes them, public/v1/projects/location.ts)
 * or its first pin. Null when it has none; the map then looks the address up in the browser.
 */
export function projectPoint(project: JsonObject): { lat: number; lng: number } | null {
  const finite = (value: unknown, limit: number) => { if (value === null || value === undefined || String(value).trim() === "") return null; const n = Number(value); return Number.isFinite(n) && Math.abs(n) <= limit ? n : null; };
  const candidates: unknown[] = [project, ...list(project.pins)];
  for (const candidate of candidates) {
    const c = object(candidate), lat = finite(c.lat ?? c.latitude, 90), lng = finite(c.lng ?? c.longitude, 180);
    if (lat !== null && lng !== null && !(lat === 0 && lng === 0)) return { lat, lng };
  }
  return null;
}

/** The project's cover photo (the custom field cover_photo: one a person chose, or the satellite image set until then), for tiles. */
export function projectCover(project: JsonObject) {
  return text(object(object(project.custom_field_values).cover_photo).media_id || object(object(project.custom_fields).cover_photo).media_id);
}
const rowPoint = (project: JsonObject) => { const point = projectPoint(project); return { lat: point?.lat ?? null, lng: point?.lng ?? null }; };

export const PROJECT_PHASES = [
  { value: "new_lead", label: "New lead", color: "#2563eb" }, { value: "sale", label: "Selling", color: "#f59e0b" },
  { value: "production", label: "In production", color: "#7c3aed" }, { value: "completed", label: "Completed", color: "#16a34a" },
  { value: "lost", label: "Lost", color: "#dc2626" }, { value: "canceled", label: "Canceled", color: "#667085" }, { value: "none", label: "No scope", color: "#98a2b3" }
];

/**
 * The `projects` collection: one row per project, in any stage of any scope, done and closed ones included. Its fields
 * follow the opportunities collection's (scope, stage, contacts, value, dates, the organization's project fields) with
 * `phase` for where the project is now. Rows are limited by branch scope and department access like every collection.
 */
export async function projectRows(src: CrmSources, ctx: PlatformAuthContext | null, extras: { followUps?: Map<string, string>; touches?: Map<string, string>; stageEntered?: Map<string, string> } = {}): Promise<CollectionResult> {
  const access = rowAccess(ctx);
  const { stages, scopes, fields: templateFields } = await stageCatalog(src.org, src.plans);
  const now = Date.now();
  const customDefs = new Map<string, CustomFieldDef>(templateFields.filter(f => FIELD_TYPE[f.type]).map(f => [f.path, f]));
  const fieldsOfBranch = await branchFields(src), paths = new Map<string, string[]>();
  const rows: CrmRow[] = [];
  for (const project of src.projects) {
    if (text(project.merged_into) || text(project.deleted_at) || !access.project(project)) continue;
    const plans = src.plansByProject.get(text(project.id)) || [];
    const lifecycle = object(project.lifecycle), opp = object(lifecycle.opportunities);
    const plan = currentPlan(plans);
    const instance = list(object(project.work_projection).instances).map(object).find(i => text(i.plan_id) === text(plan?.id)) || {};
    const events = projectEvents(project);
    const future = events.filter(e => time(e.start_at) >= now).sort((a, b) => time(a.start_at) - time(b.start_at));
    const past = events.filter(e => time(e.start_at) < now).sort((a, b) => time(b.start_at) - time(a.start_at));
    const links = src.linksByProject.get(text(project.id)) || [];
    const templateId = text(plan?.template_id), stageId = text(instance.stage_id);
    const live = plans.filter(p => !isIntakePlan(p) && text(p.template_id) && !["completed", "canceled"].includes(text(p.status)));
    const row: CrmRow = {
      id: text(project.id), project_id: text(project.id),
      title: text(project.title || project.customer_name || project.address) || "Untitled",
      address: text(project.address), branch_id: text(project.branch_id) || "default",
      ...rowPoint(project), cover_media_id: projectCover(project),
      created_at: text(project.created_at), updated_at: text(project.updated_at),
      age_days: Number.isFinite(time(project.created_at)) ? Math.max(0, Math.floor((now - time(project.created_at)) / DAY)) : null,
      contact_id: text(project.primary_contact_id || links.find(l => l.primary)?.contact_id || links[0]?.contact_id),
      contact_ids: links.map(l => l.contact_id),
      contact_name: text(project.primary_contact_name || project.customer_name), contact_phone: text(project.primary_contact_phone || project.customer_phone),
      contact_email: text(project.primary_contact_email || project.customer_email),
      phase: projectPhase(project, plan), lead_state: isOpportunityProject(project, plans) ? leadState(project) : "",
      scope_template_id: templateId, scope_name: templateId ? (scopes.get(templateId) || text(plan?.title)) : "",
      scope_template_ids: [...new Set(live.map(p => text(p.template_id)))], live_scopes: live.length,
      stage_id: templateId && stageId ? `${templateId}:${stageId}` : "", stage_title: text(instance.stage_title), plan_id: text(plan?.id),
      stage_entered_at: templateId && stageId ? text(instance.manually_set_at || extras.stageEntered?.get(`${text(plan?.id)}:${stageId}`) || instance.stage_entered_at) : "",
      value_cents: proposalValue(project),
      next_appointment_at: text(future[0]?.start_at), last_appointment_at: text(past[0]?.start_at),
      next_follow_up_at: extras.followUps?.get(text(project.id)) || "",
      last_touch_at: latest(extras.touches?.get(text(project.id)), past[0]?.start_at),
      won_at: text(opp.won_at || lifecycle.sold_at || project.won_at),
      started_at: text(plan?.started_at || plan?.created_at), completed_at: text(lifecycle.completed_at || (text(plan?.status) === "completed" ? plan?.completed_at : "")),
      tags: strings(project.tags), department_ids: list(project.department_ids)
    };
    row.days_in_stage = Number.isFinite(time(row.stage_entered_at)) ? Math.max(0, Math.floor((now - time(row.stage_entered_at)) / DAY)) : null;
    projectCustomValues(row, project, fieldsOfBranch.get(text(project.branch_id) || "default") || [], customDefs, paths);
    rows.push(row);
  }
  const labels: Record<string, string> = {};
  for (const [id, name] of src.people) labels[`user:${id}`] = name;
  const scopeOptions = [...scopes].map(([value, label]) => ({ value, label }));
  const fields: CrmField[] = [
    { key: "title", label: "Project", term: "projects.project", type: "text", column: true, sub: "contact_name" },
    { key: "contact_name", label: "Contact", term: "contacts.contact", type: "text" },
    { key: "contact_phone", label: "Phone", type: "text", groupable: false },
    { key: "contact_email", label: "Email", type: "text", groupable: false },
    { key: "address", label: "Address", type: "text", groupable: false },
    { key: "phase", label: "Where it is", type: "select", column: true, options: PROJECT_PHASES },
    { key: "scope_template_id", label: "Scope", term: "scope.scope", type: "select", column: true, options: scopeOptions },
    { key: "scope_template_ids", label: "Scopes running", type: "multi", options: scopeOptions, groupable: false },
    { key: "stage_id", label: "Stage", term: "work.stage", type: "select", column: true, writable: true, options: [...stages].map(([value, s]) => ({ value, label: s.label, color: s.color, icon: s.icon })) },
    { key: "lead_state", label: "Lead state", term: "crm.lead_state", type: "select", options: [
      { value: "new_lead", label: "New lead", color: "#2563eb" }, { value: "open", label: "Open", color: "#f59e0b" },
      { value: "won", label: "Won", color: "#16a34a" }, { value: "lost", label: "Lost", color: "#dc2626" }, { value: "closed", label: "Closed", color: "#667085" }] },
    { key: "value_cents", label: "Value", type: "money", column: true, groupable: false },
    { key: "started_at", label: "Started", type: "date", groupable: false },
    { key: "completed_at", label: "Completed", type: "date", groupable: false },
    { key: "won_at", label: "Won", type: "date", groupable: false },
    { key: "next_appointment_at", label: "Next appointment", term: "crm.next_appointment", type: "date", groupable: false },
    { key: "next_follow_up_at", label: "Next to-do", type: "date", groupable: false },
    { key: "last_touch_at", label: "Last touch", type: "date", groupable: false },
    { key: "created_at", label: "Created", type: "date", column: true, groupable: false },
    { key: "age_days", label: "Age (days)", type: "number", groupable: false },
    { key: "days_in_stage", label: "Days in stage", type: "number", groupable: false },
    { key: "live_scopes", label: "Scopes under way", type: "number", groupable: false },
    { key: "branch_id", label: "Branch", term: "branches.branch", type: "select", options: [...new Set(rows.map(r => text(r.branch_id)))].map(value => ({ value, label: value })) },
    { key: "tags", label: "Tags", type: "multi", groupable: false },
    ...customFields(customDefs, src.people)
  ];
  return { rows, fields, labels };
}

export async function contactRows(src: CrmSources, ctx: PlatformAuthContext | null): Promise<CollectionResult> {
  const access = rowAccess(ctx);
  const scope = ctx ? branchScope(ctx) : null;
  const contacts = await listAllContacts(src.org, scope?.restricted_view ? scope.visible_branch_ids : null);
  const custom = await contactFieldDefs(src.org, ctx);
  const projects = new Map(src.projects.map(p => [text(p.id), p]));
  const referred = new Map<string, number>();
  for (const p of src.projects) { const r = text(object(p.lead_source).referrer_contact_id); if (r) referred.set(r, (referred.get(r) || 0) + 1); }
  const now = Date.now();
  const rows: CrmRow[] = [];
  for (const c of contacts) {
    if (!access.contact(c.branch_ids)) continue;
    const mine = (src.linksByContact.get(c.id) || []).map(id => projects.get(id)).filter((p): p is JsonObject => !!p && !text(p.merged_into));
    const states = mine.map(leadState);
    // A lead is a contact with a project whose opportunity is open and not won (docs/architecture/opportunities.md).
    const open = mine.filter(p => ["new_lead", "open"].includes(leadState(p)));
    const won = states.includes("won");
    const nextAppointment = mine.flatMap(projectEvents).filter(e => time(e.start_at) >= now).map(e => text(e.start_at)).sort()[0] || "";
    rows.push({
      id: c.id, contact_id: c.id, name: c.name || c.email || c.phone || "Unnamed", kind: c.contact_kind,
      email: c.email, phone: c.phone, address: c.address, company: c.company, tags: c.tags, branch_ids: c.branch_ids, profile_media_id: c.profile_media_id,
      created_at: c.created_at, updated_at: c.updated_at,
      project_count: mine.length, open_opportunities: open.length,
      lead: open.length > 0,
      new_lead: states.includes("new_lead"), customer: won,
      state: won ? (open.length ? "customer_lead" : "customer") : open.length ? (states.includes("new_lead") ? "new_lead" : "lead") : "contact",
      last_activity_at: latest(c.updated_at, ...mine.map(p => p.updated_at)),
      next_appointment_at: nextAppointment,
      leads_referred: referred.get(c.id) || 0,
      value_won_cents: mine.filter(p => leadState(p) === "won").reduce((sum, p) => sum + proposalValue(p), 0),
      // The contact's revision, so a board writes a field with it (custom-fields.contact.write, expectedRevision).
      revision: c.revision,
      ...Object.fromEntries(Object.entries(object(c.custom_field_values)).filter(([k]) => !custom.hidden.has(k)).map(([k, v]) => [`cf.${k}`, flatFieldValue(v)]))
    });
  }
  const tagOptions = [...new Set(rows.flatMap(r => strings(r.tags)))].map(value => ({ value, label: value }));
  const fields: CrmField[] = [
    { key: "name", label: "Name", term: "contacts.contact", type: "text", column: true },
    { key: "phone", label: "Phone", type: "text", column: true, groupable: false },
    { key: "email", label: "Email", type: "text", column: true, groupable: false },
    { key: "state", label: "Relationship", term: "crm.relationship", type: "select", column: true, options: [
      { value: "new_lead", label: "New lead", color: "#2563eb" }, { value: "lead", label: "Lead", color: "#f59e0b" },
      { value: "customer_lead", label: "Customer and lead", color: "#7c3aed" }, { value: "customer", label: "Customer", color: "#16a34a" }, { value: "contact", label: "Contact", color: "#667085" }] },
    { key: "lead", label: "Lead", term: "crm.lead", type: "bool" },
    { key: "new_lead", label: "New lead", term: "crm.new_lead", type: "bool" },
    { key: "customer", label: "Customer", term: "crm.customer", type: "bool" },
    { key: "kind", label: "Kind", type: "select", options: [{ value: "human", label: "Person" }, { value: "org", label: "Company" }] },
    { key: "company", label: "Company", type: "text" },
    { key: "tags", label: "Tags", type: "multi", column: true, options: tagOptions, groupable: false },
    { key: "project_count", label: "Projects", term: "projects.projects", type: "number", column: true, groupable: false },
    { key: "open_opportunities", label: "Open opportunities", type: "number", groupable: false },
    { key: "leads_referred", label: "Leads referred", type: "number", groupable: false },
    { key: "value_won_cents", label: "Won value", type: "money", groupable: false },
    { key: "next_appointment_at", label: "Next appointment", term: "crm.next_appointment", type: "date", groupable: false },
    { key: "last_activity_at", label: "Last activity", type: "date", column: true, groupable: false },
    { key: "created_at", label: "Created", type: "date", groupable: false },
    { key: "address", label: "Address", type: "text", groupable: false },
    ...custom.fields
  ];
  return { rows, fields, labels: {} };
}

/**
 * The organization's own contact fields (Settings › Fields, entity contact) in the CRM's field shape, so views filter,
 * group and show them. A select field is groupable and writable: a board of contacts grouped by it writes the field
 * through the published custom-fields.contact.write action with the row's `revision`. Fields the viewer may not read
 * (read_permission, private) are left out, values too.
 */
async function contactFieldDefs(org: string, ctx: PlatformAuthContext | null) {
  const { definitions } = await import("../custom_fields/records.js");
  const { hasPermission } = await import("../platform/auth.js");
  const defs = (await definitions(org, "default", "contact").catch(() => [] as JsonObject[])).map(object);
  const hidden = new Set<string>(), fields: CrmField[] = [];
  for (const def of defs) {
    const path = text(def.path || def.key);
    if (!path || def.inferred === true || def.builtin === true || def.enabled === false) continue;
    const gate = text(def.read_permission || (def.private === true ? "manage_company_settings" : ""));
    if (gate && ctx && !hasPermission(ctx, gate)) { hidden.add(path); continue; }
    const type = FIELD_TYPE[text(def.type)];
    if (!type || type === "contact" || type === "user") continue;
    const options = list(def.options || def.choices).map(o => typeof o === "string" ? { value: o, label: o } : { value: text(object(o).value ?? object(o).id ?? object(o).label), label: text(object(o).label ?? object(o).value), ...(text(object(o).color) ? { color: text(object(o).color) } : {}) }).filter(o => o.value);
    const readOnly = def.read_only === true || !!def.calculation || text(def.type) === "formula";
    fields.push({ key: `cf.${path}`, label: text(def.label) || path, type, group: "fields", ...(options.length ? { options } : {}),
      groupable: ["select", "bool"].includes(type), ...(type === "select" && !readOnly ? { writable: true } : {}) });
  }
  return { fields, hidden };
}

export async function followUpRows(src: CrmSources, ctx: PlatformAuthContext | null): Promise<CollectionResult> {
  const access = rowAccess(ctx);
  const projects = new Map(src.projects.map(p => [text(p.id), p]));
  const now = Date.now(), rows: CrmRow[] = [];
  // What people have to do that no scope says: to-dos somebody made, and everything waiting on a call list. A call to
  // make is both (docs/architecture/todos.md); its list entry is the row, with the to-do's people and place on the schedule.
  const nodes = (await listNodeRecords(src.org, { actionable: true, open_only: true, plan_source_types: MADE_TODO_SOURCES }))
    .filter(n => ["ready", "active", "pending"].includes(text(n.status)));
  const { getCallListDatabase, ensureCallListDatabase } = await import("../comms/call-lists.js");
  await ensureCallListDatabase();
  const entries = (await getCallListDatabase().prepare(`SELECT e.*, l.list_key AS list_key, l.title AS list_title FROM crm_call_list_entries e JOIN crm_call_lists l ON l.id=e.call_list_id
    WHERE e.organization_id=? AND e.status='pending' AND l.status='active' AND COALESCE(l.list_kind,'call')='call' ORDER BY e.priority DESC, e.created_at`).all(src.org)).map(object);
  const calls = new Map(nodes.filter(isCallTodo).map(node => [text(node.id), node]));
  const listed = new Set(entries.map(entry => text(entry.work_node_id)));
  for (const node of nodes) {
    if (calls.has(text(node.id)) && listed.has(text(node.id))) continue;
    const project = projects.get(text(node.project_id)) || {};
    if (Object.keys(project).length && !access.project(project)) continue;
    const call = todoCall(node), followUp: JsonObject = call || object(list(object(node.metadata).contact_refs)[0]);
    rows.push({
      id: `node:${text(node.id)}`, node_id: text(node.id), kind: call ? "call" : "todo", channel: call ? "call" : "",
      title: text(node.title) || "To-do", due_at: text(node.due_at), overdue: Number.isFinite(time(node.due_at)) && time(node.due_at) < now,
      attempts: Number(followUp.policy_step_index ?? followUp.attempt ?? 0), project_id: text(node.project_id),
      project_title: text(project.title || project.address), contact_name: text(followUp.contact_name || followUp.name || project.primary_contact_name || project.customer_name),
      phone: text(followUp.phone || project.primary_contact_phone || project.customer_phone), branch_id: text(node.branch_id || project.branch_id) || "default",
      assigned_user_ids: strings(node.assigned_user_ids), list_key: "todos", list_title: "To-dos"
    });
  }
  for (const entry of entries) {
    const project = projects.get(text(entry.project_id)) || {};
    if (Object.keys(project).length && !access.project(project)) continue;
    const todo = calls.get(text(entry.work_node_id));
    const payload = (() => { try { return object(JSON.parse(text(entry.payload_json) || "{}")); } catch { return {}; } })();
    rows.push({
      id: `entry:${text(entry.id)}`, entry_id: text(entry.id), kind: "call", channel: "call", title: text(entry.title) || text(entry.list_title),
      due_at: text(entry.due_at), overdue: Number.isFinite(time(entry.due_at)) && time(entry.due_at) < now, attempts: Number(todoCall(todo)?.policy_step_index ?? 0),
      project_id: text(entry.project_id), project_title: text(project.title || project.address),
      contact_name: text(payload.name || project.primary_contact_name || project.customer_name), phone: text(payload.phone || project.primary_contact_phone || project.customer_phone),
      branch_id: text(project.branch_id || todo?.branch_id) || "default", assigned_user_ids: strings(todo?.assigned_user_ids), list_key: text(entry.list_key), list_title: text(entry.list_title),
      // The flow the entry is worked with (docs/architecture/flows.md): the worklist plays it instead of the fixed result form.
      flow_id: text(object((() => { try { return JSON.parse(text(entry.metadata_json) || "{}"); } catch { return {}; } })()).flow_id)
    });
  }
  const listOptions = [...new Map(rows.map(r => [text(r.list_key), text(r.list_title)])).entries()].map(([value, label]) => ({ value, label }));
  const fields: CrmField[] = [
    { key: "contact_name", label: "Contact", term: "contacts.contact", type: "text", column: true, sub: "project_title" },
    { key: "phone", label: "Phone", type: "text", column: true, groupable: false },
    { key: "title", label: "To-do", type: "text", column: true, groupable: false },
    { key: "list_key", label: "List", type: "select", column: true, options: listOptions },
    { key: "due_at", label: "Due", type: "date", column: true, groupable: false },
    { key: "overdue", label: "Overdue", type: "bool" },
    { key: "attempts", label: "Attempts", type: "number", column: true, groupable: false },
    { key: "project_title", label: "Project", term: "projects.project", type: "text", groupable: false },
    { key: "channel", label: "Channel", type: "select", options: [{ value: "call", label: "Call" }, { value: "text", label: "Text" }, { value: "email", label: "Email" }] },
    { key: "assigned_user_ids", label: "Assigned to", type: "user", options: [...src.people].map(([value, label]) => ({ value, label })), groupable: false }
  ];
  return { rows, fields, labels: {} };
}

export async function appointmentRows(src: CrmSources, ctx: PlatformAuthContext | null): Promise<CollectionResult> {
  const access = rowAccess(ctx);
  const now = Date.now(), rows: CrmRow[] = [];
  const types = new Map<string, string>();
  for (const project of src.projects) {
    if (text(project.merged_into) || !access.project(project)) continue;
    for (const event of projectEvents(project)) {
      const type = text(event.event_type_default_id || event.type);
      const config = object(event.appointment_configuration);
      const isAppointment = type === "appointment" || type.includes("appointment") || Object.keys(config).length > 0 || text(event.kind) === "appointment";
      if (!isAppointment) continue;
      types.set(type, text(event.type_label || config.title || type.replace(/_/g, " ")));
      const userIds = strings([...list(event.assigned_user_ids), ...list(event.resource_refs).map(object).filter(r => text(r.kind) === "organization_user" || text(r.subject_type) === "organization_user").map(r => r.id || r.subject_id)]);
      const status = text(event.status || "scheduled").toLowerCase();
      rows.push({
        id: `${text(project.id)}:${text(event.id)}`, event_id: text(event.id), project_id: text(project.id),
        project_title: text(project.title || project.address), title: text(event.title) || types.get(type) || "Appointment",
        type, preset_id: text(config.preset_id || event.appointment_preset_id), start_at: text(event.start_at), end_at: text(event.end_at),
        upcoming: time(event.start_at) >= now, status, confirmation: text(typeof event.confirmation === "string" ? event.confirmation : object(event.confirmation).status),
        assigned_user_ids: userIds, contact_name: text(project.primary_contact_name || project.customer_name),
        phone: text(project.primary_contact_phone || project.customer_phone),
        address: (typeof event.location === "string" ? text(event.location) : text(object(event.location).address)) || text(project.address),
        branch_id: text(project.branch_id) || "default"
      });
    }
  }
  const fields: CrmField[] = [
    { key: "contact_name", label: "Contact", term: "contacts.contact", type: "text", column: true, sub: "address" },
    { key: "start_at", label: "When", type: "date", column: true, groupable: false },
    { key: "title", label: "Appointment", term: "crm.appointment", type: "text", column: true, groupable: false },
    { key: "type", label: "Type", type: "select", options: [...types].map(([value, label]) => ({ value, label })) },
    { key: "phone", label: "Phone", type: "text", groupable: false },
    { key: "assigned_user_ids", label: "With", type: "user", column: true, options: [...src.people].map(([value, label]) => ({ value, label })), groupable: false },
    { key: "confirmation", label: "Confirmation", type: "select", column: true, options: [{ value: "pending", label: "Not confirmed", color: "#f59e0b" }, { value: "confirmed", label: "Confirmed", color: "#16a34a" }, { value: "declined", label: "Declined", color: "#dc2626" }, { value: "not_required", label: "Not needed", color: "#667085" }] },
    { key: "status", label: "Status", type: "select", options: [{ value: "scheduled", label: "Scheduled" }, { value: "completed", label: "Completed" }, { value: "en_route", label: "On the way" }, { value: "arrived", label: "Arrived" }] },
    { key: "upcoming", label: "Upcoming", type: "bool" },
    { key: "project_title", label: "Project", term: "projects.project", type: "text", groupable: false },
    { key: "address", label: "Where", type: "text", groupable: false }
  ];
  return { rows, fields, labels: {} };
}
