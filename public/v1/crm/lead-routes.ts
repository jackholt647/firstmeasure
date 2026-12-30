import { randomBytes } from "node:crypto";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { validateConditions } from "../work/conditions.js";
import { matchIntakeRule, readIntakeRouting, routeKey, saveIntakeRouting } from "../scopes/router.js";
import { nextOwner, readRouting, ROUTING_MODULE, saveRouting, type RoutingSettings } from "./routing.js";
import { leadRouteInput, leadRoutesInput, type LeadRoute, type LeadRoutesInput } from "./settings-schemas.js";

// Who gets leads (docs/architecture/crm.md): one list of routes, read top to bottom, the first match wins, and
// everyone else last. A route says where a lead goes (intake routing, scopes/router.ts: conditions, pipeline, stage),
// whose it is (crm/routing.ts: people and how they share), who is told and whether a first call is queued. This file
// stores nothing of its own: it reads those settings as rows and writes them back through their own writers.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const SOURCE_FIELD = "lead_source.source_id";
const NOTIFY_RULE = "platform_notify_new_lead", CALL_RULE = "platform_queue_new_lead_calls", ROUTE_FIELD = "project.lead_source.route_id";

/** A rule's conditions as clauses, the older dot-path equality spelling included. */
export function ruleClauses(rule: JsonObject) {
  const formula = object(rule.formula), clauses = list(formula.conditions).map(object);
  return { match: (text(formula.match) === "any" ? "any" : "all") as "all" | "any", when: clauses.length ? clauses.map(({ field, operator, value }) => ({ field: text(field), operator: text(operator) || "equals", value }))
    : Object.entries(object(rule.conditions)).map(([field, value]) => ({ field, operator: Array.isArray(value) ? "in" : "equals", value })) };
}

async function moduleRevision(orgId: string) {
  const { readBranchModule } = await import("../platform/storage.js");
  return Number((await readBranchModule(orgId, "default", ROUTING_MODULE).catch(() => null))?.revision || 0);
}

/** The two organization rules a row shows: who is told, and the first call. */
async function atOnce(orgId: string, branchId: string) {
  const { readAutomationRules } = await import("../work/rules.js");
  const { rules, revision } = await readAutomationRules(orgId, branchId);
  const find = (id: string) => rules.find((rule) => text(rule.id) === id) as JsonObject | undefined;
  const notify = find(NOTIFY_RULE), call = find(CALL_RULE), input = object(notify?.input);
  // Somebody rewrote the call rule's conditions: whether a row's leads are called is theirs to say, in the Automations app.
  const clauses = list(object(call?.conditions).rules).map(object), byRoute = clauses.find((one) => text(one.field) === ROUTE_FIELD);
  const plain = !!call && text(object(call.conditions).match) !== "any" && clauses.every((one) => !Array.isArray(one.rules));
  const named = list(byRoute?.value).map(text), only = text(byRoute?.operator) === "in";
  return {
    rules, revision, notify, call, plain,
    told: notify && notify.enabled !== false ? { role_ids: list(input.target_role_ids).map(text), user_ids: list(input.target_user_ids).map(text) } : { role_ids: [], user_ids: [] },
    calls: (key: string, everybody = false) => !plain ? null : call!.enabled !== false && (everybody ? !only : only ? named.includes(key) : !named.includes(key))
  };
}

type Owners = RoutingSettings["routing"]["rules"][number];
export async function readLeadRoutes(orgId: string, branchId = "default") {
  const branch = text(branchId) || "default";
  const [intake, settings, now, revision] = await Promise.all([readIntakeRouting(orgId, branch), readRouting(orgId), atOnce(orgId, branch), moduleRevision(orgId)]);
  const by = new Map(settings.routing.rules.map((one) => [one.id, one]));
  const of = (own: Owners | undefined) => ({ user_ids: own?.user_ids || [], method: own?.method || "rotation", weights: own?.weights || {} });
  // Another branch's everyone else is its own, or the company's until it has people.
  const rest = branch === "default" ? undefined : by.get(routeKey(branch, ""));
  const mode = intake.routing_mode === "formula", company = { user_ids: settings.routing.user_ids, method: settings.routing.method, weights: settings.routing.weights };
  return {
    branch_id: branch, revision: `${intake.revision}.${revision}`,
    routes: intake.rules.map((rule) => {
      const key = routeKey(branch, rule.id), own = by.get(key);
      return { id: rule.id, on: mode && rule.enabled, title: rule.title, description: text((rule as JsonObject).description), ...ruleClauses(rule as unknown as JsonObject),
        entry: rule.entry as "scope" | "unscoped", template_id: rule.template_id, stage_id: text((rule as JsonObject).stage_id), ...of(own), tell: own?.tell || null, call: now.calls(key) };
    }),
    everyone: { entry: intake.default_entry as "scope" | "unscoped", template_id: intake.default_template_id, stage_id: "", ...(rest && (rest.user_ids.length || rest.method === "none") ? of(rest) : company), tell: now.told, call: now.calls("", true) },
    limits: { max_open_leads: settings.routing.max_open_leads, reassign_after_minutes: settings.routing.reassign_after_minutes, reassign_limit: settings.routing.reassign_limit, fallback_user_ids: settings.routing.fallback_user_ids, notify: settings.routing.notify,
      max_open_opportunities: intake.max_open_opportunities, manual_template_id: intake.manual_template_id, unknown_numbers: intake.call_leads.unknown_numbers, known_contacts: intake.call_leads.known_contacts },
    score: { enabled: settings.scoring.enabled, rules: settings.scoring.rules },
    /** A company's own programs in place of the standard ones. */
    custom: { routing: !!settings.custom.routing_source, scoring: !!settings.custom.scoring_source }
  };
}
export type LeadRoutes = Awaited<ReturnType<typeof readLeadRoutes>>;

export async function saveLeadRoutes(orgId: string, branchId: string, value: unknown, authorUserId: string) {
  const branch = text(branchId) || "default", input = leadRoutesInput.parse(value);
  const [intake, settings, revision, now] = await Promise.all([readIntakeRouting(orgId, branch), readRouting(orgId), moduleRevision(orgId), atOnce(orgId, branch)]);
  if (input.revision && input.revision !== `${intake.revision}.${revision}`) throw conflict("lead_routes_revision_conflict", "Who gets leads changed since it was read.");
  const pipelines = new Set((await templates(orgId, branch)).map((one) => one.id));
  const seen = new Set<string>();
  for (const one of input.routes || []) {
    if (seen.has(one.id)) throw badRequest("lead_route_duplicate", `Two rows are called "${one.id}".`);
    seen.add(one.id);
    const issues = validateConditions({ match: one.match, rules: one.when }, "row");
    if (issues.length) throw badRequest("lead_route_conditions_invalid", issues[0]!, { issues });
  }
  for (const one of [...(input.routes || []), ...(input.everyone ? [input.everyone] : [])]) if (one.template_id && one.entry !== "unscoped" && !pipelines.has(one.template_id) && !intake.rules.some((rule) => rule.template_id === one.template_id) && one.template_id !== intake.default_template_id) throw badRequest("lead_route_pipeline_missing", "That pipeline does not exist.");

  // Where a lead goes.
  const { revision: _revision, updated_at: _updated, ...data } = intake, was = new Map(intake.rules.map((rule) => [rule.id, rule]));
  const next = { ...data,
    ...(input.routes ? { routing_mode: "formula", rules: input.routes.map((one) => ({ ...was.get(one.id), id: one.id, enabled: one.on, title: one.title, description: one.description, conditions: {}, formula: { match: one.match, conditions: one.when }, entry: one.entry, template_id: one.template_id, stage_id: one.stage_id })) } : {}),
    ...(input.everyone?.entry !== undefined ? { default_entry: input.everyone.entry } : {}), ...(input.everyone?.template_id ? { default_template_id: input.everyone.template_id } : {}),
    ...(input.limits?.max_open_opportunities !== undefined ? { max_open_opportunities: input.limits.max_open_opportunities } : {}), ...(input.limits?.manual_template_id ? { manual_template_id: input.limits.manual_template_id } : {}),
    call_leads: { ...data.call_leads, ...(input.limits?.unknown_numbers ? { unknown_numbers: input.limits.unknown_numbers } : {}), ...(input.limits?.known_contacts ? { known_contacts: input.limits.known_contacts } : {}) } };
  if (JSON.stringify(next) !== JSON.stringify(data)) await saveIntakeRouting(orgId, branch, { expected_revision: intake.revision, data: next });

  // Whose it is.
  const mine = (id: string) => branch === "default" ? !/^[^:]+:/.test(id) || was.has(id) : id.startsWith(`${branch}:`);
  let rules = settings.routing.rules, routing = { ...settings.routing };
  const keep = (own: Owners) => own.user_ids.length > 0 || own.method === "none" || !!own.tell;
  if (input.routes) rules = [...rules.filter((one) => !mine(one.id) || one.id === `${branch}:*`), ...input.routes.map((one) => ({ id: routeKey(branch, one.id), user_ids: one.user_ids, method: one.method, weights: one.weights, ...(one.tell ? { tell: one.tell } : {}) })).filter(keep)];
  if (input.everyone && ["user_ids", "method", "weights"].some((key) => object(input.everyone)[key] !== undefined)) {
    const { user_ids, method, weights } = input.everyone;
    if (branch === "default") routing = { ...routing, ...(user_ids ? { user_ids } : {}), ...(method ? { method } : {}), ...(weights ? { weights } : {}) };
    else { const key = routeKey(branch, ""), old = rules.find((one) => one.id === key); rules = [...rules.filter((one) => one.id !== key), { id: key, user_ids: user_ids || old?.user_ids || [], method: method || old?.method || "rotation", weights: weights || old?.weights || {} }].filter(keep); }
  }
  const { max_open_opportunities: _open, manual_template_id: _manual, unknown_numbers: _unknown, known_contacts: _known, ...shares } = input.limits || {};
  routing = { ...routing, ...shares, rules };
  // On as soon as somebody is named: there is no second switch to forget.
  routing.enabled = !!routing.user_ids.length || !!routing.fallback_user_ids.length || rules.some((one) => one.user_ids.length > 0);
  const changed: RoutingSettings = { ...settings, routing, scoring: { ...settings.scoring, ...input.score } as RoutingSettings["scoring"], custom: { ...settings.custom, ...input.custom } };
  if (JSON.stringify(changed) !== JSON.stringify(settings)) await saveRouting(orgId, changed, authorUserId, { expectedRevision: revision });

  await saveAtOnce(orgId, branch, input, now.plain, authorUserId);
  return readLeadRoutes(orgId, branch);
}

/** Who is told when a row does not say, and which rows' leads are called first: both live in the organization's own rules. */
async function saveAtOnce(orgId: string, branch: string, input: LeadRoutesInput, plain: boolean, authorUserId: string) {
  const told = input.everyone?.tell, calls = plain && (input.everyone?.call !== undefined || input.routes?.some((one) => one.call !== undefined));
  if (!told && !calls) return;
  const { saveAutomationRules } = await import("../work/rules.js"), now = await atOnce(orgId, branch);
  let rules = now.rules;
  if (told && now.notify && JSON.stringify(told) !== JSON.stringify(now.told)) rules = rules.map((rule) => text(rule.id) !== NOTIFY_RULE ? rule : { ...rule, enabled: told.role_ids.length + told.user_ids.length > 0, input: { ...object(rule.input), target_role_ids: told.role_ids, target_user_ids: told.user_ids } });
  if (calls && now.call) {
    const every = input.everyone?.call ?? now.calls("", true) ?? true, ids = (input.routes || (await readIntakeRouting(orgId, branch)).rules).map((one) => ({ key: routeKey(branch, one.id), call: (one as Partial<LeadRoute>).call ?? now.calls(routeKey(branch, one.id)) }));
    const named = ids.filter((one) => !!one.call !== every).map((one) => one.key), others = list(object(now.call.conditions).rules).map(object).filter((one) => text(one.field) !== ROUTE_FIELD);
    const next = { ...now.call, enabled: every || named.length > 0, conditions: named.length ? { match: "all", rules: [...others, { field: ROUTE_FIELD, operator: every ? "not_in" : "in", value: named }] } : others.length ? { match: "all", rules: others } : {} };
    rules = rules.map((rule) => text(rule.id) === CALL_RULE ? next : rule);
  }
  if (JSON.stringify(rules) !== JSON.stringify(now.rules)) await saveAutomationRules(orgId, branch, { expected_revision: now.revision, rules }, { authorUserId });
}

export async function saveLeadRoute(orgId: string, branchId: string, value: unknown, authorUserId: string) {
  const input = leadRouteInput.parse(value), now = await readLeadRoutes(orgId, branchId), at = now.routes.findIndex((one) => one.id === input.id);
  if (input.id && at < 0) throw notFound("lead_route_missing", "That row is gone.");
  const old = now.routes[at], rest = now.routes.filter((_one, index) => index !== at);
  if (input.remove) return saveLeadRoutes(orgId, branchId, { revision: now.revision, routes: rest }, authorUserId);
  let when = input.when ?? old?.when ?? [];
  if (!input.when) {
    const put = (field: string, values: string[] | undefined) => { if (values) when = [...when.filter((one) => one.field !== field), ...(values.length ? [{ field, operator: "in", value: values }] : [])]; };
    put(SOURCE_FIELD, input.source_ids && await withInside(orgId, input.source_ids)); put("place.city", input.cities); put("place.state", input.states?.map((one) => one.toUpperCase()));
  }
  if (!old && !when.length) throw badRequest("lead_route_matches_everything", "Say which leads the row is for. For every other lead, change everyone else.");
  const pick = <K extends keyof LeadRoute>(key: K, fallback: LeadRoute[K]) => (input as Partial<LeadRoute>)[key] ?? (old as LeadRoute | undefined)?.[key] ?? fallback;
  const made: LeadRoute = { id: old?.id || `route_${randomBytes(5).toString("hex")}`, on: input.on ?? old?.on ?? true, title: pick("title", ""), description: pick("description", ""), match: old?.match || "all", when,
    entry: input.template_id ? "scope" : pick("entry", now.everyone.entry), template_id: pick("template_id", now.everyone.template_id), stage_id: input.template_id && input.template_id !== old?.template_id ? input.stage_id || "" : pick("stage_id", ""),
    user_ids: pick("user_ids", []), method: input.method ?? (input.user_ids?.length && old?.method === "none" ? "rotation" : pick("method", "rotation")), weights: pick("weights", {}), tell: input.tell === undefined ? old?.tell ?? null : input.tell, ...(input.call !== undefined ? { call: input.call } : { call: old?.call }) };
  const place = Math.min(input.position ?? (at < 0 ? rest.length : at), rest.length);
  return saveLeadRoutes(orgId, branchId, { revision: now.revision, routes: [...rest.slice(0, place), made, ...rest.slice(place)] }, authorUserId);
}

/** Sources with everything inside them, so "Google leads" are its campaigns' too. */
async function withInside(orgId: string, ids: string[]) {
  const { inside, readSourceCatalog } = await import("./sources.js"), { sources } = await readSourceCatalog(orgId);
  for (const id of ids) if (!sources.some((one) => one.id === id)) throw badRequest("crm_source_missing", `There is no lead source "${id}".`);
  return [...new Set(ids.flatMap((id) => [id, ...inside(sources, id)]))];
}

// ---- What the rows are made of ---------------------------------------------------------------------------------

async function templates(orgId: string, branchId: string) {
  const { listScopeTemplates } = await import("../scopes/storage.js"), { isSalesTemplate } = await import("../scopes/categories.js");
  const found = (await listScopeTemplates(orgId, branchId, { include_disabled: true }).catch(() => [])) as JsonObject[];
  return found.filter((one) => one.enabled !== false && text(one.status) !== "archived").map((one) => {
    const stages: Array<{ id: string; title: string }> = [];
    const visit = (nodes: unknown[]) => nodes.map(object).forEach((node) => { if (text(node.terminology_key).endsWith("stage")) stages.push({ id: text(node.id), title: text(node.title) || text(node.id) }); visit(list(node.children)); });
    visit(list(object(object(one.definition).work_plan).root_nodes));
    return { id: text(one.id), name: text(one.name) || text(one.id), sales: isSalesTemplate(one), stages };
  });
}

/** What a row can choose from: pipelines and their stages, and what leads have arrived with. */
export async function leadRouteOptions(orgId: string, branchId = "default") {
  const { crmProjectDocuments } = await import("./project-source.js"), { placeOf } = await import("../scopes/router.js");
  const cities = new Map<string, number>(), states = new Map<string, number>(), kinds = new Map<string, number>();
  const count = (into: Map<string, number>, value: string) => { if (value) into.set(value, (into.get(value) || 0) + 1); };
  for (const one of await crmProjectDocuments(orgId)) {
    const data = object(one.data), at = placeOf(data);
    count(cities, at.city); count(states, at.state); count(kinds, text(object(data.lead_source).kind));
  }
  const most = (from: Map<string, number>, limit: number) => [...from].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([value]) => value);
  return { pipelines: await templates(orgId, branchId), cities: most(cities, 60), states: most(states, 60), kinds: most(kinds, 40) };
}

/** Whom a lead's row says to tell, or null when the organization's own rule decides. */
export async function toldByRoute(orgId: string, _branchId: string, key: string) {
  if (!key) return null;
  return (await readRouting(orgId)).routing.rules.find((one) => one.id === key)?.tell || null;
}

/** Which row a lead like this would take, and whose it would be, without making one. */
export async function tryLead(orgId: string, branchId: string, lead: { source_id?: string; kind?: string; city?: string; state?: string }) {
  const branch = text(branchId) || "default", now = await readLeadRoutes(orgId, branch), { localArrival } = await import("../leads/receive.js"), { resolveOrganizationTimezone } = await import("../platform/timezone.js");
  const at = new Date().toISOString();
  const project = { branch_id: branch, place: { city: text(lead.city), state: text(lead.state) }, lead_source: { source_id: text(lead.source_id), kind: text(lead.kind), received_at: at, received_local: localArrival(at, await resolveOrganizationTimezone(orgId, branch).catch(() => "UTC")) } };
  const rule = matchIntakeRule(await readIntakeRouting(orgId, branch) as unknown as JsonObject, project), row = rule ? now.routes.find((one) => one.id === text(rule.id))! : null;
  const settings = await readRouting(orgId), { collectionFor } = await import("./collections.js");
  const key = routeKey(branch, row?.id || ""), rows = settings.routing.enabled && !settings.custom.routing_source ? (await collectionFor(null, orgId, "opportunities")).rows : [];
  const to = row || now.everyone;
  return { route_id: row?.id || "", user_id: rows.length || settings.routing.enabled ? nextOwner(settings.routing, key, rows as JsonObject[]) : "", entry: to.entry, template_id: to.entry === "scope" ? to.template_id : "", stage_id: to.stage_id };
}

/** Which row each website form's leads take: what the Forms page says beside it. */
export async function formRoutes(orgId: string, branchId: string, formIds: string[]) {
  const { matchSource, readSourceCatalog } = await import("./sources.js"), branch = text(branchId) || "default";
  const [now, intake, catalog] = await Promise.all([readLeadRoutes(orgId, branch), readIntakeRouting(orgId, branch), readSourceCatalog(orgId)]);
  return Object.fromEntries(formIds.map((id) => {
    const lead: JsonObject = { kind: "web_form", provider: "Web form", form_id: id }, source = matchSource(catalog.sources, { lead_source: lead });
    const rule = matchIntakeRule(intake as unknown as JsonObject, { branch_id: branch, lead_source: { ...lead, source_id: source?.id || "" } }), to = (rule && now.routes.find((one) => one.id === text(rule.id))) || now.everyone;
    const people = to.user_ids.length || to.method === "none" ? to.user_ids : now.everyone.user_ids;
    return [id, { route_id: rule ? text(rule.id) : "", source_id: source?.id || "", template_id: to.entry === "scope" ? to.template_id : "", user_ids: people }];
  }));
}
