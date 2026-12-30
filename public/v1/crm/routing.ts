import { z } from "zod";
import { badRequest, PlatformError } from "../platform/errors.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { validateConditions } from "../work/conditions.js";
import { ROUTING_METHODS } from "./settings-schemas.js";

// Lead routing and scoring (docs/architecture/crm.md, "Lead routing and scoring"). Nothing here routes a
// lead: the settings generate organization rules whose action is custom code in the bounded sandbox
// (scope.code.run.v1). The code below is the preset program; a company can replace it with its own,
// which may declare any published data. The programs read the CRM's published leads (crm provider),
// select with the shared condition contract, and write through crm.leads.update.

export const ROUTING_MODULE = "crm_routing";
export const ROUTING_RULE_PREFIX = "crm_routing_";
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const id = z.string().trim().min(1).max(160);
const conditions = z.object({}).passthrough().default({});
const method = z.enum(ROUTING_METHODS).default("rotation");
const weights = z.record(z.number().min(0).max(100)).default({});
/** Who hears about a new lead; absent: the organization's own rule on lead.received decides. */
const tell = z.object({ role_ids: z.array(id).max(50).default([]), user_ids: z.array(id).max(100).default([]) }).strict().optional();

const settingsSchema = z.object({
  version: z.literal(1).default(1),
  routing: z.object({
    enabled: z.boolean().default(false),
    /** Everyone else, and any route with no people of its own. rotation: next in turn; weighted: by share; balanced: fewest open leads. */
    method,
    user_ids: z.array(id).max(500).default([]),
    weights,
    /** Skip anyone who already has this many open leads (0: no limit). */
    max_open_leads: z.number().int().min(0).max(10000).default(0),
    /**
     * The people of an intake route, by the route's key (crm/lead-routes.ts): intake routing (scopes/router.ts) decides which
     * route a lead takes and stamps the key on it, so the person and the pipeline always come from the same row.
     */
    rules: z.array(z.object({ id: z.string().trim().min(1).max(260), user_ids: z.array(id).max(500).default([]), method, weights, tell }).strict()).max(200).default([]),
    /** Who gets a lead when nobody in the pool can take it. */
    fallback_user_ids: z.array(id).max(50).default([]),
    /** Move a lead nobody has touched after this many minutes (0: never). */
    reassign_after_minutes: z.number().int().min(0).max(10080).default(0),
    reassign_limit: z.number().int().min(0).max(20).default(2),
    notify: z.boolean().default(true)
  }).strict().default({}),
  scoring: z.object({
    enabled: z.boolean().default(false),
    rules: z.array(z.object({ id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), label: z.string().trim().max(120).default(""), conditions, points: z.number().int().min(-1000).max(1000) }).strict()).max(40).default([])
  }).strict().default({}),
  /**
   * Title, description and explainer of a generated rule, by its id without the crm_routing_ prefix (assign, reassign,
   * score_lead_received, ...), written from the Automations app (docs/architecture/automations-app.md).
   */
  texts: z.record(z.object({ title: z.string().trim().max(300).optional(), description: z.string().trim().max(4000).optional(), explainer: z.string().trim().max(2000).optional() }).strict()).default({}),
  /** A company's own programs in place of the presets (the same inputs, bindings and outputs). */
  custom: z.object({ routing_source: z.string().max(64000).default(""), scoring_source: z.string().max(64000).default("") }).strict().default({})
}).strict();
export type RoutingSettings = z.infer<typeof settingsSchema>;

export function normalizeRouting(value: unknown) {
  const settings = settingsSchema.parse({ ...object(value), version: 1 });
  for (const rule of settings.scoring.rules) {
    const issues = validateConditions(rule.conditions, `score rule "${rule.id}"`);
    if (issues.length) throw badRequest("crm_scoring_conditions_invalid", issues[0]!, { issues });
  }
  if (settings.routing.enabled && !settings.routing.user_ids.length && !settings.routing.rules.some(r => r.user_ids.length) && !settings.routing.fallback_user_ids.length) {
    throw badRequest("crm_routing_nobody", "Choose the people leads are routed to.");
  }
  return settings;
}

export async function readRouting(orgId: string) {
  try { return normalizeRouting((await readBranchModule(orgId, "default", ROUTING_MODULE)).data); }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return normalizeRouting({}); throw error; }
}

/** The fields routing and scoring write, declared on projects in every branch so a new lead with no scope has them. */
export const ROUTING_FIELDS: JsonObject[] = [
  { entity: "project", path: "crm.owner", key: "crm.owner", type: "organization_user", cardinality: "one", label: "Lead owner", required: false, enabled: true, location: "overview", order: 5 },
  { entity: "project", path: "crm.score", key: "crm.score", type: "integer", label: "Lead score", required: false, enabled: true, location: "overview", order: 6 },
  { entity: "project", path: "crm.routed_at", key: "crm.routed_at", type: "datetime", label: "Routed at", required: false, enabled: true, background_only: true, show_in_overview: false },
  { entity: "project", path: "crm.route_count", key: "crm.route_count", type: "integer", label: "Times routed", required: false, enabled: true, background_only: true, show_in_overview: false }
];

async function branchIds(orgId: string) {
  const { readStructureBranches } = await import("../workforce/organization-structure.js");
  return [...new Set(["default", ...(await readStructureBranches(orgId).catch(() => [])).map(b => text(object(b).id)).filter(Boolean)])];
}

async function ensureFields(orgId: string) {
  const branches = await branchIds(orgId);
  for (const branch of branches) {
    for (let attempt = 0; ; attempt++) {
      const module = await readBranchModule(orgId, branch, "custom_fields").catch(() => null);
      const data = object(module?.data), fields = Array.isArray(data.fields) ? data.fields.map(object) : [];
      const missing = ROUTING_FIELDS.filter(f => !fields.some(x => text(x.path || x.key) === f.path && text(x.entity || "project") === "project"));
      if (!missing.length) break;
      try {
        await saveBranchModule(orgId, branch, "custom_fields", { data: { ...data, fields: [...fields, ...missing] }, metadata: object(module?.metadata), expected_revision: Number(module?.revision || 0) }, { replace: true });
        break;
      } catch (error) { if (!(error instanceof PlatformError) || error.code !== "revision_conflict" || attempt >= 2) throw error; }
    }
  }
}

const BINDINGS = {
  leads: { kind: "data", policy: "live", source: { provider: "crm", export: "opportunities", target: { scope: "organization", organizationId: "$organization" } } },
  update: { kind: "action", policy: "live", action: { action: "crm.leads.update", target: { scope: "organization", organizationId: "$organization" } } },
  notify: { kind: "action", policy: "live", action: { action: "notification.create.v1", target: { scope: "organization", organizationId: "$organization" } } }
};

/**
 * The preset routing program. inputs.settings is the routing settings; inputs.mode is "assign" (a new lead,
 * state.trigger.project_id) or "reassign" (a sweep of leads nobody touched in time). Writes crm.owner,
 * crm.routed_at and crm.route_count, and tells the new owner.
 */
export const ROUTING_PROGRAM = String.raw`
const s = inputs.settings || {};
const mode = inputs.mode || 'assign';
const OWNER = 'cf.crm.owner', AT = 'cf.crm.routed_at', COUNT = 'cf.crm.route_count', ROUTE = 'route_id';
const openRows = (await api.data.select('leads', { where: { match: 'all', rules: [{ field: 'state', operator: 'in', value: ['new_lead', 'open'] }] }, fields: ['id', 'title', OWNER, AT, COUNT, ROUTE, 'last_touch_at', 'created_at'], limit: 5000 })).map(r => r.value);
const recent = (await api.data.select('leads', { where: { match: 'all', rules: [{ field: AT, operator: 'after', value: 'now-30d' }] }, fields: ['id', OWNER, AT], limit: 5000 })).map(r => r.value);
const openCount = {}, lastAt = {}, recentCount = {};
for (const r of openRows) if (r[OWNER]) openCount[r[OWNER]] = (openCount[r[OWNER]] || 0) + 1;
for (const r of recent) { const o = r[OWNER]; if (!o) continue; recentCount[o] = (recentCount[o] || 0) + 1; if (!lastAt[o] || String(r[AT]) > lastAt[o]) lastAt[o] = String(r[AT]); }
// PICK (nextOwner runs these lines too)
// The people of the route the lead arrived by, or everyone else's when it names none.
function poolFor(row) {
  const rule = (s.rules || []).find(r => r.id === row[ROUTE]);
  if (rule && (rule.method === 'none' || (rule.user_ids || []).length)) return { people: rule.user_ids || [], method: rule.method, weights: rule.weights, rule: rule.id };
  return { people: s.user_ids || [], method: s.method, weights: s.weights, rule: '' };
}
function pick(pool, exclude) {
  const people = pool.people;
  let list = people.filter(u => !exclude.includes(u));
  if (s.max_open_leads > 0) list = list.filter(u => (openCount[u] || 0) < s.max_open_leads);
  if (!list.length) return '';
  const order = (u) => people.indexOf(u);
  const by = (score) => list.slice().sort((a, b) => score(a) - score(b) || order(a) - order(b))[0];
  if (pool.method === 'balanced') return by(u => openCount[u] || 0);
  if (pool.method === 'weighted') return by(u => (recentCount[u] || 0) / Math.max(0.01, (pool.weights || {})[u] ?? 1));
  return list.slice().sort((a, b) => String(lastAt[a] || '').localeCompare(String(lastAt[b] || '')) || order(a) - order(b))[0];
}
// /PICK
async function route(row, exclude) {
  const pool = poolFor(row);
  if (pool.method === 'none') return { project_id: row.id, owner: '', rule: pool.rule, reason: 'left_unowned' };
  let owner = pick(pool, exclude);
  if (!owner) owner = pick({ people: s.fallback_user_ids || [] }, exclude);
  if (!owner) return { project_id: row.id, owner: '', reason: 'nobody_available' };
  const values = { 'crm.owner': { subject_type: 'organization_user', subject_id: owner }, 'crm.routed_at': api.now, 'crm.route_count': Number(row[COUNT] || 0) + 1 };
  await api.actions.invoke('update', { project_id: row.id, values });
  openCount[owner] = (openCount[owner] || 0) + 1; lastAt[owner] = api.now;
  if (s.notify !== false) await api.actions.invoke('notify', {
    id: 'crm_routed_' + row.id + '_' + (Number(row[COUNT] || 0) + 1), title: exclude.length ? 'A lead was passed to you' : 'New lead assigned to you',
    body: String(row.title || 'A new lead') + (exclude.length ? ' was not worked in time and is yours now.' : ' is yours.'),
    target_user_ids: [owner], frontend_action: { kind: 'open_project', project_id: row.id, project_tab: 'overview' }
  });
  return { project_id: row.id, owner, rule: pool.rule, reason: exclude.length ? 'reassigned' : 'assigned' };
}
const results = [];
if (mode === 'assign') {
  const projectId = (state.trigger || {}).project_id;
  const row = openRows.find(r => r.id === projectId);
  if (!row) results.push({ project_id: projectId || '', owner: '', reason: 'not_an_open_lead' });
  else if (row[OWNER]) results.push({ project_id: row.id, owner: row[OWNER], reason: 'already_owned' });
  else results.push(await route(row, []));
} else {
  const minutes = Number(s.reassign_after_minutes || 0);
  if (minutes > 0) {
    const stale = (await api.data.select('leads', { where: { match: 'all', rules: [
      { field: 'state', operator: 'in', value: ['new_lead', 'open'] }, { field: OWNER, operator: 'is_present' },
      { field: AT, operator: 'before', value: 'now-' + minutes + 'm' }, { field: COUNT, operator: 'less_than', value: Number(s.reassign_limit ?? 2) + 1 }
    ] }, fields: ['id', 'title', OWNER, AT, COUNT, ROUTE, 'last_touch_at'], limit: 200, orderBy: { field: AT, direction: 'asc' } })).map(r => r.value)
      .filter(r => !r.last_touch_at || String(r.last_touch_at) < String(r[AT])).slice(0, 15);
    for (const row of stale) results.push(await route(row, [row[OWNER]]));
  }
}
return { outputs: { results } };
`;

/** The preset scoring program: the points of every score rule the lead matches, written to crm.score. */
export const SCORING_PROGRAM = String.raw`
const projectId = (state.trigger || {}).project_id;
if (!projectId) return { outputs: { score: null } };
const found = await api.data.select('leads', { where: { match: 'all', rules: [{ field: 'id', operator: 'equals', value: projectId }] }, fields: ['id', 'cf.crm.score'], limit: 5 });
if (!found.length) return { outputs: { score: null } };
let score = 0; const reasons = [];
for (const rule of inputs.rules || []) {
  const c = rule.conditions || {};
  if (!Array.isArray(c.rules) || !c.rules.length) { score += Number(rule.points || 0); reasons.push(rule.id); continue; }
  const hit = await api.data.select('leads', { where: { match: 'all', rules: [{ field: 'id', operator: 'equals', value: projectId }, c] }, fields: ['id'], limit: 5 });
  if (hit.length) { score += Number(rule.points || 0); reasons.push(rule.id); }
}
if (Number(found[0].value['cf.crm.score']) !== score) await api.actions.invoke('update', { project_id: projectId, values: { 'crm.score': score } });
return { outputs: { score, reasons } };
`;

/** The part of the program that chooses a person, run here too so "who would get it" is the program's own answer. */
export function nextOwner(settings: RoutingSettings["routing"], route: string, rows: JsonObject[]): string {
  const shared = ROUTING_PROGRAM.slice(ROUTING_PROGRAM.indexOf("// PICK"), ROUTING_PROGRAM.indexOf("// /PICK"));
  const run = new Function("s", "ROUTE", "openCount", "lastAt", "recentCount", "row", `${shared}
    const pool = poolFor(row); if (pool.method === 'none') return '';
    return pick(pool, []) || pick({ people: s.fallback_user_ids || [] }, []);`);
  const openCount: Record<string, number> = {}, recentCount: Record<string, number> = {}, lastAt: Record<string, string> = {}, since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  for (const row of rows) {
    const owner = text(row["cf.crm.owner"]), at = text(row["cf.crm.routed_at"]);
    if (!owner) continue;
    if (["new_lead", "open"].includes(text(row.state))) openCount[owner] = (openCount[owner] || 0) + 1;
    if (at > since) { recentCount[owner] = (recentCount[owner] || 0) + 1; if (at > (lastAt[owner] || "")) lastAt[owner] = at; }
  }
  return text(run(settings, "route_id", openCount, lastAt, recentCount, { route_id: route }));
}

const anyObject = { type: "object", additionalProperties: true };
function program(idValue: string, source: string, inputs: JsonObject, bindings: JsonObject) {
  return { id: idValue, source, policy: "live", mode: "command", inputs, inputSchema: anyObject, outputSchema: anyObject, bindings };
}

/** The organization rules the settings stand for; every rule id starts with crm_routing_. */
export function routingRules(settings: RoutingSettings): JsonObject[] {
  const rules: JsonObject[] = [];
  const r = settings.routing, routingSource = text(settings.custom.routing_source) || ROUTING_PROGRAM;
  if (r.enabled) {
    rules.push({ id: `${ROUTING_RULE_PREFIX}assign`, enabled: true, title: "Route each new lead to an owner", explainer: "Views settings › Who gets leads: picks the lead's owner when it arrives.",
      event: "lead.received", conditions: {}, automation: "scope.code.run.v1", input: program("crm_lead_routing", routingSource, { settings: r, mode: "assign" }, BINDINGS) });
    if (r.reassign_after_minutes > 0) rules.push({ id: `${ROUTING_RULE_PREFIX}reassign`, enabled: true, title: "Pass on leads nobody worked in time", explainer: `Views settings › Who gets leads: a lead untouched ${r.reassign_after_minutes} minutes after it was routed goes to the next person.`,
      schedule: { cron: "*/5 * * * *" }, conditions: {}, automation: "scope.code.run.v1", input: program("crm_lead_reassign", routingSource, { settings: r, mode: "reassign" }, BINDINGS) });
  }
  // A route that names who hears about its leads: receiveLead marks the notice, and the organization's own rules stay quiet.
  if (r.rules.some(rule => rule.tell)) rules.push({ id: `${ROUTING_RULE_PREFIX}tell`, enabled: true, title: "Tell the people a route names about its lead", explainer: "Views settings › Who gets leads: a new lead's row names who is told.",
    event: "lead.received", conditions: { match: "all", rules: [{ field: "payload.notice.by_route", operator: "equals", value: "true" }] }, automation: "notification.create.v1",
    input: { id: "notification_new_lead_{{project.id}}", title: "{{event.payload.notice.title}}", body: "{{event.payload.notice.body}}", target_role_ids: "{{event.payload.notice.target_role_ids}}", target_user_ids: "{{event.payload.notice.target_user_ids}}", push: true,
      source: "{{event.payload.notice.source}}", context: { lead_source: "{{event.payload.source_kind}}" }, frontend_action: { kind: "open_project", project_id: "{{project.id}}", project_tab: "overview" } } });
  const sc = settings.scoring, scoringSource = text(settings.custom.scoring_source) || SCORING_PROGRAM;
  if (sc.enabled && sc.rules.length) {
    const when = { "lead.received": "it arrives", "crm.disposition.recorded": "a call's result is recorded", "project.event_scheduled": "an appointment is booked", "project.event.completed": "an appointment is held", "opportunity.won": "it is won", "opportunity.lost": "it is lost" };
    for (const [event, words] of Object.entries(when)) {
      rules.push({ id: `${ROUTING_RULE_PREFIX}score_${event.replace(/[^a-z]+/g, "_")}`, enabled: true, title: "Score the lead", explainer: `Views settings › Lead score: scores the lead again when ${words}.`,
        event, conditions: {}, automation: "scope.code.run.v1", input: program("crm_lead_scoring", scoringSource, { rules: sc.rules }, { leads: BINDINGS.leads, update: BINDINGS.update }) });
    }
  }
  // What the organization wrote about a generated rule replaces the preset words.
  return rules.map((rule) => {
    const own = settings.texts[text(rule.id).slice(ROUTING_RULE_PREFIX.length)];
    if (!own) return rule;
    return { ...rule, ...(own.title ? { title: own.title } : {}), ...(own.description ? { description: own.description } : {}), ...(own.explainer ? { explainer: own.explainer } : {}) };
  });
}

/** Saves the settings and replaces the generated rules (and only those) in the organization's rules. */
export async function saveRouting(orgId: string, value: unknown, authorUserId: string, options: { expectedRevision?: number } = {}) {
  const settings = normalizeRouting(object(value).data ?? value);
  if (settings.routing.enabled || settings.scoring.enabled) await ensureFields(orgId);
  await saveBranchModule(orgId, "default", ROUTING_MODULE, { data: settings, metadata: { kind: "crm_routing" },
    ...(options.expectedRevision !== undefined ? { expected_revision: options.expectedRevision } : {}) }, { replace: true });
  const { readAutomationRules, saveAutomationRules } = await import("../work/rules.js");
  // A lead's rules are its branch's: every branch runs the same settings. The sweep for leads nobody worked reads them all, once.
  for (const branch of await branchIds(orgId)) {
    const current = await readAutomationRules(orgId, branch);
    const kept = current.rules.filter(rule => !text(rule.id).startsWith(ROUTING_RULE_PREFIX));
    const next = [...kept, ...routingRules(settings).filter(rule => branch === "default" || !rule.schedule)];
    if (branch !== "default" && next.length === kept.length && kept.length === current.rules.length) continue;
    await saveAutomationRules(orgId, branch, { expected_revision: current.revision, rules: next }, { authorUserId });
  }
  return settings;
}
