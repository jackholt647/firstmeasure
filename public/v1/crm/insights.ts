import { z } from "zod";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import type { JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { dayIn } from "../financials/values.js";
import { isTimePreset, resolveTimeRange } from "../stats/metrics.js";
import { assigneeKey } from "../assignees/contract.js";
import { loadAvailabilityContext, resolveFor } from "../assignees/availability.js";
import { branchScope, canSeeBranches } from "../workforce/branch-scope.js";
import { collectionFor, coreRows } from "./collections.js";
import { funnelCohorts, projectMilestones, readFunnel } from "./funnel.js";
import { viewKind } from "./kinds/index.js";
import { leadSourceId, leadSourceNames } from "./lead-source.js";
import { crmSources, isAppointmentEvent, projectEvents, rowAccess, type CollectionResult, type CrmRow, type CrmSources } from "./records.js";
import { readSourceCatalog, spendBySource, withPaths } from "./sources.js";
import { collectionOffered, matchingRows, readView, viewDefinitionSchema, type ViewDefinition, viewWith } from "./views.js";
import { stageStays } from "./work-source.js";

// The four questions a view's overview answers besides its pipeline (docs/architecture/crm-overview.md, "Insight
// widgets"): what needs someone, where leads come from, how far they get, and who is full. Each is one read, counted
// here and nowhere else, so the widget, a published read and the assistant say the same numbers. A read follows a view
// (its filter, and what is tapped over it) or, without one, every lead the person may see. `pick` asks for the rows
// behind one number of the same read.

export const INSIGHTS = ["attention", "lead_sources", "lead_funnel", "workload"] as const;
export type Insight = typeof INSIGHTS[number];
export const FUNNEL_GROUPS = ["none", "source", "person", "scope", "month", "branch", "setter", "rep"] as const;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const insightInputSchema = z.object({
  insight: z.enum(INSIGHTS),
  view_id: z.string().trim().max(120).optional(), collection: z.string().trim().max(40).optional(),
  definition: viewDefinitionSchema.partial().optional(), search: z.string().max(200).optional(),
  /** A preset, or days with both ends in it, by the organization's calendar. */
  period: z.union([z.string().trim().max(40), z.object({ from: day, through: day }).strict()]).optional(),
  /** Funnel: what to compare. Workload: `person` or `crew`. */
  group: z.string().trim().max(40).optional(),
  pick: z.object({ key: z.string().max(300).default(""), column: z.string().max(80).default("") }).strict().optional(),
  limit: z.number().int().min(1).max(500).optional()
}).strict();
export type InsightInput = z.infer<typeof insightInputSchema>;

const DAY = 86_400_000;
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const strings = (value: unknown) => [...new Set((Array.isArray(value) ? value : [value]).map(text).filter(Boolean))];
const time = (value: unknown) => Date.parse(text(value));
const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1; return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2; };
const addDays = (value: string, days: number) => new Date(Date.parse(`${value}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** The days a period covers, both ends included. `whole` runs a period that is still going to its last day. */
export function periodDays(period: InsightInput["period"], today: string, whole = false): { from: string; to: string } | null {
  if (period && typeof period === "object") { if (period.through < period.from) throw badRequest("crm_insight_period", "The period ends before it starts."); return { from: period.from, to: period.through }; }
  const preset = text(period), now = new Date(`${today}T12:00:00Z`);
  if (!preset || preset === "all_time") return null;
  if (!isTimePreset(preset)) throw badRequest("crm_insight_period", `Unknown period "${preset}".`);
  const range = resolveTimeRange({ preset }, now)!, unit = preset.match(/^this_(week|month|quarter|year)$/)?.[1];
  return { from: range.from, to: addDays(whole && unit ? resolveTimeRange({ preset: `next_${unit}` }, now)!.from : range.through, -1) };
}

/** Fields that say how a lead ended. A funnel and the sources count ended leads, whatever the view leaves out. */
const OUTCOME_FIELDS = new Set(["state", "new_lead", "won_at", "lost_at", "lost_reason", "open_opportunities", "rescission_until", "phase", "lead_state"]);
/** The filter without its rules about outcomes; null when nothing is left to ask. */
export function withoutOutcomes(node: unknown): JsonObject | null {
  const group = object(node), key = Array.isArray(group.rules) ? "rules" : Array.isArray(group.conditions) ? "conditions" : "";
  if (!key) return OUTCOME_FIELDS.has(text(group.field || group.path)) || !Object.keys(group).length ? null : group;
  const rules = list(group[key]), kept = rules.map(withoutOutcomes);
  // One that may be true either way makes a group that needs any of them true.
  if (text(group.match) === "any" && kept.some((rule, i) => !rule && Object.keys(object(rules[i])).length)) return null;
  const left = kept.filter(rule => rule !== null);
  return left.length ? { ...group, [key]: left } : null;
}
const anyOutcome = (definition: Partial<ViewDefinition>): Partial<ViewDefinition> => ({
  ...definition, filter: withoutOutcomes(definition.filter) || { match: "all", rules: [] },
  segments: list(definition.segments).map(segment => ({ ...object(segment), filter: withoutOutcomes(object(segment).filter) || { match: "all", rules: [] } })) as ViewDefinition["segments"]
});

type From = { ctx: PlatformAuthContext | null; orgId: string; input: InsightInput; collection: string; definition: Partial<ViewDefinition> | null; src: CrmSources; today: string; zone: string };
/** The view's rows; null when there is no view, or its kind lists rows that are not in memory. */
async function viewRows(from: From, definition = from.definition): Promise<{ result: CollectionResult; rows: CrmRow[] } | null> {
  const kind = viewKind(from.collection);
  if (!definition || !kind || kind.page || kind.rowless) return null;
  const result = ["opportunities", "projects", "contacts", "follow_ups", "appointments"].includes(from.collection)
    ? await coreRows(from.ctx, from.orgId, from.collection, { withMilestones: false, src: from.src }) : await collectionFor(from.ctx, from.orgId, from.collection, { withMilestones: false });
  return { result, rows: matchingRows(result, { definition, search: from.input.search }, from.ctx).rows };
}
/** The leads a view is about: its own rows when it lists leads, else the leads of the projects or contacts it lists. */
async function viewLeads(from: From, outcomes: boolean): Promise<{ result: CollectionResult; rows: CrmRow[] }> {
  const definition = from.definition && !outcomes ? anyOutcome(from.definition) : from.definition;
  const own = await viewRows(from, definition);
  if (own && from.collection === "opportunities") return own;
  const leads = await coreRows(from.ctx, from.orgId, "opportunities", { withMilestones: false, src: from.src });
  if (!own) return { result: leads, rows: leads.rows };
  const projects = new Set(own.rows.map(row => text(row.project_id)).filter(Boolean)), contacts = new Set(own.rows.filter(row => !text(row.project_id)).map(row => text(row.contact_id)).filter(Boolean));
  return { result: leads, rows: leads.rows.filter(row => projects.has(row.id) || strings(row.contact_ids).some(id => contacts.has(id))) };
}

/** What a widget draws of one row, and what an action on it needs. `facts` are the widget's own. */
const compact = (row: CrmRow, facts: JsonObject = {}): JsonObject => ({
  id: row.id, project_id: text(row.project_id), contact_id: text(row.contact_id), contact_name: text(row.contact_name), title: text(row.title || row.project_title), address: text(row.address),
  contact_phone: text(row.contact_phone || row.phone), contact_email: text(row.contact_email), stage_id: text(row.stage_id), stage_title: text(row.stage_title), scope_template_id: text(row.scope_template_id), plan_id: text(row.plan_id),
  ...(text(row.state) ? { state: text(row.state) } : {}), ...(Number(row.value_cents) ? { value_cents: Number(row.value_cents) } : {}), created_at: text(row.created_at), ...facts
});
const page = (rows: JsonObject[], input: InsightInput, fallback = 200) => ({ total: rows.length, rows: rows.slice(0, input.limit || fallback) });

/** The people a lead names: every field of the organization's that holds a person, its owner first. */
const OWNER_FIELD = "cf.crm.owner";
function peopleOf(result: CollectionResult) {
  const keys = result.fields.filter(field => field.type === "user" && field.key.startsWith("cf.")).map(field => field.key).sort((a, b) => Number(b === OWNER_FIELD) - Number(a === OWNER_FIELD));
  return { any: keys.length > 0, of: (row: CrmRow) => [...new Set(keys.flatMap(key => strings(row[key])))] };
}

// ---- Needs attention ----------------------------------------------------------------------------------------------
/** In the order they are shown: what is soonest lost first. */
const REASONS = ["unconfirmed", "no_next_step", "stuck", "unassigned"] as const;
const OPEN_PHASES = new Set(["new_lead", "sale", "production"]);
/** Fewer stays than this say nothing about what is usual. */
const STAYS_NEEDED = 5;

async function attention(from: From) {
  const projects = from.collection === "projects", now = Date.now();
  const { result, rows } = (projects ? await viewRows(from) : null) || await viewLeads(from, true);
  const open = rows.filter(row => projects ? OPEN_PHASES.has(text(row.phase)) : ["new_lead", "open"].includes(text(row.state)));
  const [todos, appointments, stays] = await Promise.all([
    coreRows(from.ctx, from.orgId, "follow_ups", { src: from.src }), coreRows(from.ctx, from.orgId, "appointments", { src: from.src }), stageStays(from.orgId)
  ]);
  const planned = new Set(todos.rows.map(row => text(row.project_id)));
  const waiting = new Map<string, CrmRow>();
  for (const row of appointments.rows) if (row.upcoming && row.confirmation === "pending" && time(row.start_at) - now < 7 * DAY) {
    const known = waiting.get(text(row.project_id));
    if (!known || time(row.start_at) < time(known.start_at)) waiting.set(text(row.project_id), row);
  }
  // A stage's usual time is its own: the middle of the stays that ended, else of the ones in it now.
  const here = new Map<string, number[]>();
  const inStage = (row: CrmRow) => (now - time(row.stage_entered_at)) / DAY;
  for (const row of result.rows) if (text(row.stage_id) && Number.isFinite(inStage(row)) && (projects ? OPEN_PHASES.has(text(row.phase)) : row.state === "open")) here.set(text(row.stage_id), [...(here.get(text(row.stage_id)) || []), inStage(row)]);
  const usual = new Map<string, number | null>();
  const usualDays = (stage: string) => {
    if (!usual.has(stage)) { const seen = [stays.get(stage), here.get(stage)].find(values => (values?.length || 0) >= STAYS_NEEDED); usual.set(stage, seen ? median(seen) : null); }
    return usual.get(stage)!;
  };
  const people = peopleOf(result), found: Record<typeof REASONS[number], JsonObject[]> = { unconfirmed: [], no_next_step: [], stuck: [], unassigned: [] };
  const leads = new Set<string>();
  for (const row of open) {
    const who = people.of(row).map(id => from.src.people.get(id)).filter(Boolean)[0] || "", facts = { person: who, days: Math.max(0, Math.floor(row.stage_id ? inStage(row) : (now - time(row.created_at)) / DAY) || 0) };
    const flag = (reason: typeof REASONS[number], more: JsonObject = {}) => { leads.add(row.id); found[reason].push(compact(row, { ...facts, ...more })); };
    const visit = waiting.get(text(row.project_id));
    if (visit) flag("unconfirmed", { at: text(visit.start_at), event_id: text(visit.event_id), event_title: text(visit.title), person: strings(visit.assigned_user_ids).map(id => from.src.people.get(id)).filter(Boolean)[0] || who });
    if (!text(row.next_appointment_at) && !planned.has(text(row.project_id))) flag("no_next_step");
    const expected = text(row.stage_id) ? usualDays(text(row.stage_id)) : null;
    if (expected !== null && inStage(row) > Math.max(expected * 2, expected + 2)) flag("stuck", { usual_days: Math.max(1, Math.round(expected)) });
    if (people.any && !people.of(row).length) flag("unassigned");
  }
  for (const reason of REASONS) found[reason].sort(reason === "unconfirmed" ? (a, b) => time(a.at) - time(b.at) : (a, b) => Number(b.days) - Number(a.days) || text(a.id).localeCompare(text(b.id)));
  if (from.input.pick) return page(found[from.input.pick.key as typeof REASONS[number]] || [], from.input);
  return { subject: projects ? "projects" : "leads", open: open.length, total: leads.size, reasons: REASONS.map(id => ({ id, count: found[id].length, rows: found[id].slice(0, from.input.limit || 25) })) };
}

// ---- Where leads come from, and how far they get ------------------------------------------------------------------
/** The leads that came in in the period, with the one rule for naming where each came from. */
async function cohort(from: From) {
  const [{ result, rows }, catalog] = await Promise.all([viewLeads(from, false), readSourceCatalog(from.orgId).then(value => withPaths(value.sources))]);
  const days = periodDays(from.input.period || "last_90_days", from.today);
  const came = days ? rows.filter(row => { const at = dayIn(row.created_at, from.zone); return at >= days.from && at <= days.to; }) : rows;
  const ids = new Set(catalog.map(source => source.id)), names = leadSourceNames(result.rows, catalog);
  return { result, rows: came, days, catalog, names, sourceOf: (row: CrmRow) => leadSourceId(row, ids) || "none" };
}
const NO_SOURCE = "none";

async function leadSourcesInsight(from: From) {
  const { rows, days, catalog, names, sourceOf } = await cohort(from), pick = from.input.pick;
  const won = (row: CrmRow) => row.state === "won";
  if (pick) return page(rows.filter(row => (pick.key === "total" || sourceOf(row) === pick.key) && (pick.column !== "won" || won(row))).sort((a, b) => time(b.created_at) - time(a.created_at)).map(row => compact(row)), from.input);
  const spends = await seesSpend(from.ctx);
  const spend = spends ? (await spendBySource(from.orgId, days?.from || "2000-01-01", days?.to || from.today)).direct : new Map<string, number>();
  type Count = { leads: number; won: number; value_cents: number };
  const counts = new Map<string, Count>();
  const count = (id: string) => { let found = counts.get(id); if (!found) counts.set(id, found = { leads: 0, won: 0, value_cents: 0 }); return found; };
  for (const row of rows) { const own = count(sourceOf(row)); own.leads++; if (won(row)) { own.won++; own.value_cents += Number(row.value_cents) || 0; } }
  // Money spent on a source that brought no leads is not hidden.
  for (const [id, cents] of spend) if (cents) count(id);
  const byId = new Map(catalog.map(source => [source.id, source]));
  const cost = (own: Count, cents: number | null) => ({ spend_cents: cents, cost_per_lead_cents: cents && own.leads ? Math.round(cents / own.leads) : null, cost_per_sale_cents: cents && own.won ? Math.round(cents / own.won) : null });
  const sources = [...counts].map(([id, own]) => ({ id, label: names.get(id) || (id === NO_SOURCE ? "No source" : id), channel: text(byId.get(id)?.channel), ...own, ...cost(own, spends && byId.has(id) ? spend.get(id) || 0 : null) }))
    .sort((a, b) => b.leads - a.leads || Number(a.id === NO_SOURCE) - Number(b.id === NO_SOURCE) || a.label.localeCompare(b.label));
  const total = [...counts.values()].reduce((sum, own) => ({ leads: sum.leads + own.leads, won: sum.won + own.won, value_cents: sum.value_cents + own.value_cents }), { leads: 0, won: 0, value_cents: 0 });
  return { period: days, total: { ...total, ...cost(total, spends ? [...spend.values()].reduce((sum, cents) => sum + cents, 0) : null) }, sources,
    can_spend: spends, ...(spends ? { catalog: catalog.filter(source => source.active).map(source => ({ id: source.id, label: source.path_label || source.label })) } : {}) };
}
/** What marketing cost is the company's: whoever manages its settings sees and enters it. */
const seesSpend = async (ctx: PlatformAuthContext | null) => !ctx || hasPermission(ctx, "manage_company_settings") && await can(ctx, "crm.source_spend").catch(() => false);

async function leadFunnel(from: From) {
  const group = (FUNNEL_GROUPS as readonly string[]).includes(text(from.input.group)) ? text(from.input.group) as typeof FUNNEL_GROUPS[number] : "none";
  const [{ result, rows, days, names, sourceOf }, funnel] = await Promise.all([cohort(from), readFunnel(from.orgId)]);
  const milestones = await projectMilestones(from.orgId, funnel), people = peopleOf(result);
  const person = (id: string, none: string) => ({ key: id || "none", label: id ? from.src.people.get(id) || id : none });
  const setter = funnel.milestones.find(step => step.credit === "actor")?.id || "", rep = funnel.milestones.find(step => step.credit === "assignee")?.id || "";
  const { total, groups } = funnelCohorts(rows, milestones, funnel, (row, reached) => {
    if (group === "source") { const id = sourceOf(row as CrmRow); return { key: id, label: names.get(id) || "No source" }; }
    if (group === "person") return person(people.of(row as CrmRow)[0] || (rep && reached[rep]?.assignees[0]) || "", "Nobody assigned");
    if (group === "scope") return { key: text(row.scope_template_id) || "none", label: text(row.scope_name) || "No scope yet" };
    if (group === "month") { const month = dayIn(row.created_at, from.zone).slice(0, 7); return { key: month || "none", label: month }; }
    if (group === "branch") { const id = text(row.branch_id) || "default"; return { key: id, label: branchName(from.ctx, id) }; }
    if (group === "setter") return person(setter ? reached[setter]?.actor || "" : "", "Not set");
    if (group === "rep") return person(rep ? reached[rep]?.assignees[0] || "" : "", "Nobody");
    return { key: "all", label: "" };
  });
  const pick = from.input.pick;
  if (pick) {
    const step = (pick.key === "total" || !pick.key ? total : groups.find(item => item.key === pick.key))?.steps.find(item => item.id === pick.column), ids = new Set(step?.ids || []);
    return page(rows.filter(row => ids.has(row.id)).sort((a, b) => time(b.created_at) - time(a.created_at)).map(row => compact(row)), from.input);
  }
  const bare = ({ steps, ...item }: typeof total) => ({ ...item, steps: steps.map(({ ids: _ids, ...step }) => step) });
  groups.sort(group === "month" ? (a, b) => a.key.localeCompare(b.key) : (a, b) => (b.steps[0]?.count || 0) - (a.steps[0]?.count || 0) || Number(a.key === "none") - Number(b.key === "none") || a.label.localeCompare(b.label));
  return { period: days, group, steps: funnel.milestones.map(({ id, label, term, color }) => ({ id, label, term, color })), total: bare(total), groups: group === "none" ? [] : groups.map(bare) };
}
function branchName(ctx: PlatformAuthContext | null, id: string) {
  const branches = list(object(ctx?.organizationStructure).branches).map(object);
  return text(branches.find(branch => text(branch.id) === id)?.name) || id;
}

// ---- Workload -----------------------------------------------------------------------------------------------------
const LOAD_COLUMNS = ["leads", "todos", "overdue", "appointments", "jobs"] as const;
type Load = Record<typeof LOAD_COLUMNS[number], Map<string, JsonObject>>;

async function workload(from: From) {
  const crews = text(from.input.group) === "crew", days = periodDays(from.input.period || "this_week", from.today, true) || { from: from.today, to: addDays(from.today, 6) };
  const [own, leads, todos, available] = await Promise.all([
    viewRows(from), coreRows(from.ctx, from.orgId, "opportunities", { withMilestones: false, src: from.src }), coreRows(from.ctx, from.orgId, "follow_ups", { src: from.src }),
    loadAvailabilityContext(from.orgId, "default", from.zone)
  ]);
  // The column a view is about counts only what it shows; the others count everything someone has.
  const shown = own && new Set(own.rows.map(row => row.id)), shows = (collection: string, id: string) => !shown || from.collection !== collection || shown.has(id);
  const scope = from.ctx ? branchScope(from.ctx) : null;
  const subjects = available.subjects.filter(subject => subject.status === "active" && (subject.kind === "organization_user") !== crews && (!scope || canSeeBranches(scope, subject.branch_ids, subject.kind === "organization_connection")));
  const loads = new Map<string, Load>(subjects.map(subject => [subject.key, Object.fromEntries(LOAD_COLUMNS.map(column => [column, new Map()])) as unknown as Load]));
  // A crew has what is given to it and what its people have.
  const groupsOf = new Map(available.subjects.map(subject => [subject.key, subject.group_ids]));
  const give = (keys: string[], column: typeof LOAD_COLUMNS[number], id: string, row: JsonObject) => {
    for (const key of new Set(crews ? keys.flatMap(item => [item, ...(groupsOf.get(item) || [])]) : keys)) loads.get(key)?.[column].set(id, row);
  };
  const user = (id: string) => assigneeKey({ type: "organization_user", id });
  const people = peopleOf(leads);
  for (const row of leads.rows) if (["new_lead", "open"].includes(text(row.state)) && shows("opportunities", row.id)) give(people.of(row).map(user), "leads", row.id, compact(row));
  for (const row of todos.rows) {
    if (!shows("follow_ups", row.id) || !text(row.due_at)) continue;
    const column = row.overdue ? "overdue" : dayIn(row.due_at, from.zone) <= days.to ? "todos" : "";
    if (column) give(strings(row.assigned_user_ids).map(user), column, row.id, compact(row, { contact_name: text(row.contact_name), title: text(row.title), project_title: text(row.project_title), at: text(row.due_at) }));
  }
  const access = rowAccess(from.ctx), perDay = new Map<string, Map<string, Set<string>>>();
  for (const project of from.src.projects) {
    if (text(project.merged_into) || text(project.deleted_at) || !access.project(project)) continue;
    const id = text(project.id);
    for (const event of projectEvents(project)) {
      const first = dayIn(event.start_at, from.zone), last = dayIn(new Date((time(event.end_at) || time(event.start_at) + 1) - 1).toISOString(), from.zone) || first;
      if (!first || first > days.to || last < days.from) continue;
      const appointment = isAppointmentEvent(event), rowId = `${id}:${text(event.id)}`;
      if (!(appointment ? shows("appointments", rowId) : shows("projects", id))) continue;
      const keys = [...strings(event.assigned_user_ids).map(user), ...list(event.resource_refs).map(object).map(ref => ({ type: text(ref.kind || ref.subject_type), id: text(ref.id || ref.subject_id) }))
        .filter(ref => ["organization_user", "resource_group", "organization_connection"].includes(ref.type) && ref.id).map(assigneeKey)];
      // Someone in a crew is on its jobs.
      const with_members = crews ? keys : [...keys, ...available.subjects.filter(subject => subject.kind === "organization_user" && subject.group_ids.some(group => keys.includes(group))).map(subject => subject.key)];
      const row = { id: rowId, project_id: id, contact_id: text(project.primary_contact_id), contact_name: text(project.primary_contact_name || project.customer_name), title: text(event.title) || text(project.title), project_title: text(project.title || project.address), address: text(project.address), at: text(event.start_at), until: text(event.end_at) };
      // A job of several visits is one job.
      give(with_members, appointment ? "appointments" : "jobs", appointment ? rowId : id, row);
      for (const key of new Set(crews ? with_members.flatMap(item => [item, ...(groupsOf.get(item) || [])]) : with_members)) if (loads.has(key)) for (let at = first < days.from ? days.from : first; at <= last && at <= days.to; at = addDays(at, 1)) {
        const mine = perDay.get(key) || new Map<string, Set<string>>(); perDay.set(key, mine);
        (mine.get(at) || mine.set(at, new Set()).get(at)!).add(rowId);
      }
    }
  }
  const pick = from.input.pick;
  if (pick) {
    const column = LOAD_COLUMNS.find(item => item === pick.column);
    const chosen = column ? pick.key === "total" ? [...new Map([...loads.values()].flatMap(load => [...load[column]])).values()] : [...(loads.get(pick.key)?.[column].values() || [])] : [];
    return page(chosen.sort((a, b) => (time(a.at || a.created_at) || 0) - (time(b.at || b.created_at) || 0)), from.input);
  }
  const dates: string[] = [];
  for (let at = days.from; at <= days.to && dates.length < 14; at = addDays(at, 1)) dates.push(at);
  const window = { from: new Date(Date.parse(`${days.from}T00:00:00Z`) - DAY).toISOString(), until: new Date(Date.parse(`${dates.at(-1)}T00:00:00Z`) + 2 * DAY).toISOString() };
  const offDays = (key: string) => {
    const resolved = available.entries.length ? resolveFor(available, key, window) : null;
    if (!resolved?.off.length) return [];
    // Free at no time that day: away, or not one of their working days.
    const free = new Set(resolved.available.flatMap(span => { const out: string[] = []; for (let at = dayIn(span.from, from.zone); at && at <= dayIn(new Date(time(span.until) - 1).toISOString(), from.zone); at = addDays(at, 1)) out.push(at); return out; }));
    return dates.filter(at => !free.has(at));
  };
  const rows = subjects.map(subject => {
    const load = loads.get(subject.key)!, counts = Object.fromEntries(LOAD_COLUMNS.map(column => [column, load[column].size])) as Record<typeof LOAD_COLUMNS[number], number>;
    const mine = perDay.get(subject.key), off = new Set(offDays(subject.key));
    return { id: subject.key, name: subject.name, ...counts, days: dates.map(date => ({ date, count: mine?.get(date)?.size || 0, ...(off.has(date) ? { off: true } : {}) })) };
  }).sort((a, b) => busy(b) - busy(a) || a.name.localeCompare(b.name));
  const total = Object.fromEntries(LOAD_COLUMNS.map(column => [column, new Set([...loads.values()].flatMap(load => [...load[column].keys()])).size]));
  return { period: days, group: crews ? "crew" : "person", dates, columns: LOAD_COLUMNS, total, rows: rows.slice(0, from.input.limit || 200) };
}
/** Who comes first: what has a time this period weighs more than a lead that is only theirs. */
const busy = (row: Record<typeof LOAD_COLUMNS[number], number>) => row.appointments * 3 + row.jobs * 3 + row.overdue * 2 + row.todos * 2 + row.leads;

const READS: Record<Insight, (from: From) => Promise<object>> = { attention, lead_sources: leadSourcesInsight, lead_funnel: leadFunnel, workload };
/** Which feature each needs besides views. */
export const INSIGHT_CAPABILITY: Partial<Record<Insight, string>> = { lead_funnel: "crm.funnel", lead_sources: "crm.sources" };

/** One read for the widget, the published data and the assistant. `ctx` null is the organization itself (a program). */
export async function readInsight(ctx: PlatformAuthContext | null, orgId: string, value: unknown) {
  const input = insightInputSchema.parse(value);
  const capability = INSIGHT_CAPABILITY[input.insight];
  if (ctx && !hasPermission(ctx, "view_projects")) throw forbidden("crm_insight_denied", "You cannot see leads.");
  if (ctx && capability && !await can(ctx, capability).catch(() => false)) throw forbidden("crm_insight_off", "This is turned off for your company.");
  const view = ctx && input.view_id ? await readView(ctx, input.view_id) : null;
  const collection = input.collection || view?.collection || "";
  if (collection && ctx && !await collectionOffered(ctx, collection)) throw forbidden("crm_collection_denied", "You cannot see that collection.");
  const definition = view || input.definition ? viewWith(view?.definition, input.definition as JsonObject | undefined) as Partial<ViewDefinition> : null;
  const [src, zone] = await Promise.all([crmSources(orgId), resolveOrganizationTimezone(orgId, "default")]);
  const today = dayIn(new Date().toISOString(), zone);
  return { insight: input.insight, ...(await READS[input.insight]({ ctx, orgId, input, collection: collection || "opportunities", definition: definition && collection ? definition : null, src, today, zone })) };
}
