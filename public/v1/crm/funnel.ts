import { z } from "zod";
import { badRequest, PlatformError } from "../platform/errors.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { evaluateConditions, validateConditions } from "../work/conditions.js";
import { getWorkDatabase } from "../work/storage.js";

// The funnel (docs/architecture/crm.md, "The funnel"): an ordered list of milestones,
// each reached on a project by the first work event that matches one of its `when`
// entries, unless the project also reached a milestone it names in `unless`.
// Milestones are read from the work event log, never stored.

export const FUNNEL_MODULE = "crm_funnel";
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const parse = (value: unknown) => { try { return object(JSON.parse(text(value) || "{}")); } catch { return {}; } };

const milestoneSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  label: z.string().trim().min(1).max(80),
  term: z.string().trim().max(120).default(""),
  when: z.array(z.object({ event: z.string().trim().min(1).max(120), conditions: z.object({}).passthrough().default({}) }).strict()).min(1).max(10),
  unless: z.array(z.string().trim().max(64)).max(10).default([]),
  /** Who is credited for this milestone in reports: the event's actor, or the appointment's assignee. */
  credit: z.enum(["", "actor", "assignee"]).default(""),
  color: z.string().max(20).default("")
}).strict();
export type Milestone = z.infer<typeof milestoneSchema>;
const funnelSchema = z.object({ version: z.literal(1).default(1), milestones: z.array(milestoneSchema).max(20).default([]) }).strict();

export function normalizeFunnel(value: unknown) {
  const funnel = funnelSchema.parse({ ...object(value), version: 1 });
  const ids = funnel.milestones.map(m => m.id);
  if (new Set(ids).size !== ids.length) throw badRequest("crm_funnel_duplicate", "Each milestone needs its own id.");
  for (const m of funnel.milestones) {
    for (const [i, w] of m.when.entries()) {
      const issues = validateConditions(w.conditions, `milestone "${m.id}" when ${i + 1}`);
      if (issues.length) throw badRequest("crm_funnel_conditions_invalid", issues[0]!, { issues });
    }
    const missing = m.unless.filter(id => !ids.includes(id));
    if (missing.length) throw badRequest("crm_funnel_unless_missing", `"${m.label}" names a milestone that is not in the funnel.`);
  }
  return funnel;
}

/** The default funnel: lead, appointment set, appointment held, won. Industry presets replace it. */
export const DEFAULT_FUNNEL = normalizeFunnel({ milestones: [
  { id: "lead", label: "Lead", when: [{ event: "lead.received" }] },
  { id: "set", label: "Appointment set", credit: "actor", when: [{ event: "project.event_scheduled", conditions: { match: "any", rules: [
    { field: "payload.event_type_default_id", operator: "in", value: ["sales_appointment", "appointment"] }] } }] },
  { id: "sat", label: "Appointment held", credit: "assignee", when: [{ event: "project.event.completed", conditions: { match: "any", rules: [
    { field: "payload.event_type_default_id", operator: "in", value: ["sales_appointment", "appointment"] }] } }] },
  { id: "won", label: "Won", when: [{ event: "opportunity.won" }] }
] });

export async function readFunnel(orgId: string) {
  try { const funnel = normalizeFunnel((await readBranchModule(orgId, "default", FUNNEL_MODULE)).data); return funnel.milestones.length ? funnel : DEFAULT_FUNNEL; }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return DEFAULT_FUNNEL; throw error; }
}

export async function saveFunnel(orgId: string, value: unknown) {
  const funnel = normalizeFunnel(object(value).data ?? value);
  await saveBranchModule(orgId, "default", FUNNEL_MODULE, { data: funnel, metadata: { kind: "crm_funnel" } }, { replace: true });
  return funnel;
}

export type Reached = { at: string; actor: string; assignees: string[] };
export type ProjectMilestones = Map<string, Record<string, Reached>>;

/** Every project's milestones, read from the work event log of the types the funnel names. */
export async function projectMilestones(orgId: string, funnel = DEFAULT_FUNNEL): Promise<ProjectMilestones> {
  const types = [...new Set(funnel.milestones.flatMap(m => m.when.map(w => w.event)))];
  if (!types.length) return new Map();
  const rows = await getWorkDatabase().prepare(`SELECT project_id,node_id,type,payload_json,context_json,actor_user_id,created_at FROM work_events
    WHERE organization_id=? AND project_id IS NOT NULL AND project_id<>'' AND type IN (${types.map(() => "?").join(",")}) ORDER BY created_at`).all(orgId, ...types);
  const needsNodes = funnel.milestones.some(m => m.when.some(w => w.event.startsWith("work.node.")));
  const nodeTemplates = new Map<string, string>();
  // Only the nodes those events name, and only the one field a condition can ask about.
  if (needsNodes) for (const node of await getWorkDatabase().prepare(`SELECT id,template_node_id FROM work_nodes WHERE organization_id=? AND id IN (SELECT node_id FROM work_events
    WHERE organization_id=? AND type IN (${types.map(() => "?").join(",")}) AND node_id IS NOT NULL AND project_id IS NOT NULL AND project_id<>'')`).all(orgId, orgId, ...types)) nodeTemplates.set(text(node.id), text(node.template_node_id));
  const out: ProjectMilestones = new Map();
  for (const row of rows.map(object)) {
    const payload = parse(row.payload_json), context = parse(row.context_json);
    const nodeId = text(row.node_id);
    const event = { type: text(row.type), payload, context };
    const conditionContext = { event, payload, context, node: { id: nodeId, template_node_id: nodeTemplates.get(nodeId) || "" } };
    const projectId = text(row.project_id);
    const reached = out.get(projectId) || {};
    for (const m of funnel.milestones) {
      if (reached[m.id]) continue;
      if (!m.when.some(w => w.event === event.type && evaluateConditions(w.conditions, conditionContext, { caseInsensitive: true, payloadFallback: false }))) continue;
      const ev = object(payload.event);
      const assignees = [...new Set([...list(ev.assigned_user_ids), ...list(ev.resource_refs).map(object).filter(r => text(r.kind || r.subject_type) === "organization_user").map(r => r.id || r.subject_id)].map(text).filter(Boolean))];
      reached[m.id] = { at: text(row.created_at), actor: text(row.actor_user_id || context.actor_user_id || ev.booking_actor || ev.scheduled_by_user_id || ev.created_by_user_id), assignees };
    }
    out.set(projectId, reached);
  }
  for (const [projectId, reached] of out) {
    for (const m of funnel.milestones) if (reached[m.id] && m.unless.some(id => reached[id])) delete reached[m.id];
    out.set(projectId, reached);
  }
  return out;
}

/** Milestone dates as row fields for the opportunities collection. */
export function milestoneFields(milestones: ProjectMilestones) {
  const out = new Map<string, JsonObject>();
  for (const [projectId, reached] of milestones) out.set(projectId, Object.fromEntries(Object.entries(reached).map(([id, r]) => [id, r.at])));
  return out;
}

export type FunnelStep = { id: string; count: number; /** Of the leads that reached the step before (the last one anyone reached), how many also reached this one. */ went_on: number | null; ids: string[] };
export type FunnelCohort = { key: string; label: string; steps: FunnelStep[] };

/**
 * How far leads got: how many reached each step, and of those that reached the step before, how many went on. The
 * leads are the ones that came in in the period (the caller's choice), in one group each. Every lead has reached the
 * first step: it is here.
 */
export function funnelCohorts(rows: JsonObject[], milestones: ProjectMilestones, funnel: { milestones: Milestone[] }, groupOf: (row: JsonObject, reached: Record<string, Reached>) => { key: string; label: string }) {
  const steps = funnel.milestones, groups = new Map<string, { label: string; reached: Set<string>[] }>();
  const add = (key: string, label: string, id: string, reached: Record<string, Reached>) => {
    let group = groups.get(key);
    if (!group) groups.set(key, group = { label, reached: steps.map(() => new Set<string>()) });
    steps.forEach((step, i) => { if (!i || reached[step.id]) group!.reached[i]!.add(id); });
  };
  const shape = (key: string, group: { label: string; reached: Set<string>[] }): FunnelCohort => {
    let before: Set<string> | null = null;
    return { key, label: group.label, steps: steps.map((step, i) => {
      const own = group.reached[i]!, from = before;
      if (own.size) before = own;
      return { id: step.id, count: own.size, went_on: i && from?.size ? [...own].filter(id => from.has(id)).length / from.size : null, ids: [...own] };
    }) };
  };
  for (const row of rows) {
    const id = text(row.id), reached = milestones.get(id) || {}, group = groupOf(row, reached);
    add(group.key, group.label, id, reached);
  }
  const total = { label: "", reached: steps.map((_, i) => new Set([...groups.values()].flatMap(group => [...group.reached[i]!]))) };
  return { total: shape("total", total), groups: [...groups].map(([key, group]) => shape(key, group)) };
}
