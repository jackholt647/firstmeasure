import { CONDITION_OPERATORS, evaluateConditions } from "../work/conditions.js";
import { PlatformError } from "../platform/errors.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { readScopeTemplate } from "./storage.js";
import { instantiateScopeTemplateWorkPlan } from "./service.js";
import { listPlanRecords } from "../work/storage.js";
import { isScopePlan } from "../work/opportunities.js";
import { projectAddress } from "../crm/rescission.js";

export const INTAKE_ROUTING_MODULE_ID = "intake_routing";
export const DEFAULT_PIPELINE_TEMPLATE_ID = "sales_pipeline";
export const PIPELINE_SOURCE_TYPE = "pipeline";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function contextPath(source: JsonObject, path: string) {
  return path.split(".").reduce<unknown>((value, key) => (
    value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject)[key] : undefined
  ), source);
}

function conditionsMatchProject(conditions: JsonObject, project: JsonObject) {
  return Object.entries(conditions).every(([path, expected]) => {
    const actual = contextPath(project, path);
    if (Array.isArray(expected)) return expected.map(cleanText).includes(cleanText(actual));
    return cleanText(actual) === cleanText(expected);
  });
}

function normalizeClause(value: unknown, index: number) {
  const clause = asObject(value);
  const operator = CONDITION_OPERATORS.some((entry) => entry.id === cleanText(clause.operator))
    ? cleanText(clause.operator)
    : "equals";
  return {
    id: cleanText(clause.id) || `condition_${index + 1}`,
    field: cleanText(clause.field || clause.path),
    operator,
    value: clause.value ?? ""
  };
}

function formulaMatchesProject(value: unknown, project: JsonObject) {
  const formula = asObject(value);
  const clauses = asArray(formula.conditions).map(normalizeClause).filter((clause) => clause.field);
  if (!clauses.length) return false;
  const matches = clauses.map((clause) => {
    // Routing shares the automation condition contract; project fields are
    // matched case-insensitively and a comma-separated value is a list.
    return evaluateConditions(clause, project, { caseInsensitive: true, commaLists: true, payloadFallback: false });
  });
  return cleanText(formula.match).toLowerCase() === "any" ? matches.some(Boolean) : matches.every(Boolean);
}

export const MANUAL_TEMPLATE_ID = "manual";
type IntakeEntry = { entry: "scope"; template_id: string; stage_id?: string } | { entry: "unscoped" };

function normalizeEntry(value: unknown) {
  return cleanText(value) === "unscoped" ? "unscoped" : "scope";
}

// Until an organization saves its own routing, a missed call (nothing known
// about the caller or the work) arrives with no scope.
const DEFAULT_RULES = [{
  id: "missed_calls_unscoped",
  title: "Missed calls start without a scope",
  entry: "unscoped",
  formula: { match: "all", conditions: [{ field: "lead_source.kind", operator: "in", value: "missed_call" }] }
}];

function normalizeRouting(value: unknown) {
  const raw = asObject(value);
  const input = Object.prototype.hasOwnProperty.call(raw, "rules") ? raw : { ...raw, rules: DEFAULT_RULES };
  const calls = asObject(input.call_leads);
  return {
    schema_version: 3,
    // What a lead gets when no rule matches: a scope (`default_template_id`)
    // or nothing yet (`unscoped`: the project is a new lead). Each industry
    // preset picks the default (docs/architecture/opportunities.md).
    default_entry: normalizeEntry(input.default_entry),
    default_template_id: cleanText(input.default_template_id) || DEFAULT_PIPELINE_TEMPLATE_ID,
    // The scope the project window preselects for a project made by hand.
    manual_template_id: cleanText(input.manual_template_id) || MANUAL_TEMPLATE_ID,
    // Open opportunities a project may have at once; 0 (the default) means no limit.
    // A missed call or voicemail with no project: from a number no contact has,
    // or from a known contact, it either becomes a lead or is only logged.
    call_leads: {
      unknown_numbers: cleanText(calls.unknown_numbers) === "log" ? "log" : "new_lead",
      known_contacts: cleanText(calls.known_contacts) === "new_lead" ? "new_lead" : "log"
    },
    max_open_opportunities: Number.isInteger(Number(input.max_open_opportunities)) && Number(input.max_open_opportunities) >= 0 ? Number(input.max_open_opportunities) : 0,
    routing_mode: Object.prototype.hasOwnProperty.call(input, "routing_mode")
      ? (cleanText(input.routing_mode) === "formula" ? "formula" : "default")
      : (asArray(input.rules).length ? "formula" : "default"),
    // The default as an automation (docs/architecture/automations-app.md): its title and plain-English description.
    ...(cleanText(input.default_title) ? { default_title: cleanText(input.default_title) } : {}),
    ...(cleanText(input.default_description) ? { default_description: cleanText(input.default_description) } : {}),
    rules: asArray(input.rules).map(asObject).map((rule, index) => ({
      id: cleanText(rule.id) || `intake_rule_${index + 1}`,
      enabled: rule.enabled !== false,
      title: cleanText(rule.title),
      ...(cleanText(rule.description) ? { description: cleanText(rule.description) } : {}),
      // Dot-path equality conditions evaluated against the project document,
      // e.g. { "lead_source.template": "roofing_instant_estimate" } or { "source": ["canvassing", "call"] }.
      conditions: asObject(rule.conditions),
      formula: {
        match: cleanText(asObject(rule.formula).match).toLowerCase() === "any" ? "any" : "all",
        conditions: asArray(asObject(rule.formula).conditions).map(normalizeClause).filter((clause) => clause.field)
      },
      entry: normalizeEntry(rule.entry),
      template_id: cleanText(rule.template_id),
      // The stage of that scope the lead enters at (a free inspection skips the first call): the stages before it are
      // skipped when the scope starts. Empty enters at the start.
      ...(cleanText(rule.stage_id) && normalizeEntry(rule.entry) === "scope" ? { stage_id: cleanText(rule.stage_id) } : {})
    }))
    // Settings groups scopes by their categories (scopes/categories.ts); routing no longer stores groups.
  };
}

export async function readIntakeRouting(orgId: string, branchId = "default") {
  try {
    const document = await readBranchModule(orgId, branchId || "default", INTAKE_ROUTING_MODULE_ID);
    return {
      ...normalizeRouting(document.data),
      revision: Number(document.revision || 0),
      updated_at: cleanText(document.updated_at)
    };
  } catch (error) {
    if (error instanceof PlatformError && error.statusCode === 404) {
      return { ...normalizeRouting({}), revision: 0, updated_at: "" };
    }
    throw error;
  }
}

export async function saveIntakeRouting(orgId: string, branchId: string, value: unknown) {
  const input = asObject(value);
  const routing = normalizeRouting(input.data || input);
  const before = await readBranchModule(orgId, branchId || "default", INTAKE_ROUTING_MODULE_ID).then((module) => module.data, () => null);
  const document = await saveBranchModule(orgId, branchId || "default", INTAKE_ROUTING_MODULE_ID, {
    expected_revision: input.expected_revision,
    data: routing,
    metadata: { kind: "branch_intake_routing" }
  }, { replace: true });
  // Version history (work/config-versions.ts): every save, restorable.
  await (await import("../work/config-versions.js")).recordConfigVersion(orgId, branchId, INTAKE_ROUTING_MODULE_ID, { before: normalizeRouting(before || {}), after: normalizeRouting(document.data) });
  return {
    ...normalizeRouting(document.data),
    revision: Number(document.revision || 0),
    updated_at: cleanText(document.updated_at)
  };
}

/**
 * What a route is called where its people are kept (crm/routing.ts): its rule's id, and in a branch other than the
 * default one the branch too. No rule is that branch's "everyone else"; the default branch's needs no name.
 */
export function routeKey(branchId: string, ruleId: string) {
  const branch = cleanText(branchId) || "default";
  return branch === "default" ? cleanText(ruleId) : `${branch}:${cleanText(ruleId) || "*"}`;
}

/** The project's city, state and postal code as `place`, so a route can say "in Austin". */
export function placeOf(project: JsonObject) {
  const known = projectAddress(project);
  // "123 Main St, Austin, TX 78701, USA": only an address written that way is read.
  const written = /(?:^|,)\s*([^,\d][^,]*?)\s*,\s*([A-Za-z]{2})\.?(?:\s+(\d{5})(?:-\d{4})?)?\s*(?:,\s*(?:US|USA|United States)\.?)?\s*$/.exec(cleanText(project.address));
  return { city: known.city || cleanText(written?.[1]), state: known.state || cleanText(written?.[2]).toUpperCase(), zip: known.zip || cleanText(written?.[3]) };
}

/** Where a lead enters: the first enabled matching rule, else the default. */
export function resolveIntakeEntry(routing: JsonObject, project: JsonObject): IntakeEntry {
  const rule = matchIntakeRule(routing, project);
  if (rule) return cleanText(rule.entry) === "unscoped" ? { entry: "unscoped" }
    : { entry: "scope", template_id: cleanText(rule.template_id), ...(cleanText(rule.stage_id) ? { stage_id: cleanText(rule.stage_id) } : {}) };
  return defaultIntakeEntry(routing);
}

/** The first enabled routing rule that matches the project and leads somewhere, or null when the default applies. */
export function matchIntakeRule(routing: JsonObject, projectValue: JsonObject): JsonObject | null {
  const project: JsonObject = { ...projectValue, place: { ...placeOf(projectValue), ...asObject(projectValue.place) } };
  const rules = cleanText(routing.routing_mode) === "default" ? [] : asArray(routing.rules).map(asObject);
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    const unscoped = cleanText(rule.entry) === "unscoped";
    if (!unscoped && !cleanText(rule.template_id)) continue;
    const formula = asObject(rule.formula);
    const matches = asArray(formula.conditions).length
      ? formulaMatchesProject(formula, project)
      : conditionsMatchProject(asObject(rule.conditions), project);
    if (matches) return rule;
  }
  return null;
}

/** Where a lead goes when no routing rule matches. */
export function defaultIntakeEntry(routing: JsonObject): IntakeEntry {
  return cleanText(routing.default_entry) === "unscoped" || !cleanText(routing.default_template_id)
    ? { entry: "unscoped" }
    : { entry: "scope", template_id: cleanText(routing.default_template_id) };
}

/**
 * Starts a lead's entry scope, once, when it arrives (`receiveLead`). Nothing
 * else routes a project: opening, editing or proposing on one never does. A
 * project that already has a plan, routing that says `unscoped`, or an entry
 * template that is missing or disabled leaves the project as a new lead.
 */
export async function routeNewLead(orgId: string, projectValue: JsonObject) {
  const project = asObject(projectValue);
  const projectId = cleanText(project.id || project.project_id);
  if (!projectId) return null;
  const routedBranch = cleanText(project.branch_id || "default") || "default";
  const routing = await readIntakeRouting(orgId, routedBranch);
  // The route it took, before anything reads it: the lead's people come from the same row (crm/lead-routes.ts).
  const taken = routeKey(routedBranch, cleanText(matchIntakeRule(routing, project)?.id));
  if (taken) {
    const { updateProjectData } = await import("../platform/project_document_mutation.js");
    await updateProjectData(orgId, projectId, (data) => ({ ...data, lead_source: { ...asObject(asObject(data).lead_source), route_id: taken } }));
  }
  if ((await listPlanRecords(orgId, { project_id: projectId })).some(isScopePlan)) return null;
  const branchId = routedBranch;
  const entry = resolveIntakeEntry(routing, project);
  if (entry.entry === "unscoped") return null;
  const template: JsonObject = await readScopeTemplate(orgId, branchId, entry.template_id).catch(() => ({} as JsonObject));
  if (!cleanText(template.id) || template.enabled === false || cleanText(template.status) === "archived") {
    console.warn("[intake] entry scope unavailable; the lead stays unscoped", { orgId, projectId, template_id: entry.template_id });
    return null;
  }
  const started = await startEntryScope(orgId, projectId, branchId, template, { project_created_at: cleanText(project.created_at), intake_routing: true });
  if (entry.stage_id) await enterAtStage(orgId, started.plan as JsonObject, template, entry.stage_id);
  return started;
}

/**
 * A routing rule's entry stage: every stage the target waits for, directly or through others, is skipped with its
 * open work (reason `intake_routing`), so the target is where the lead starts. A stage that is not in the scope, or
 * that the lead already passed, changes nothing. Skipped stages' completion bindings do not run; they were not done.
 */
async function enterAtStage(orgId: string, plan: JsonObject, template: JsonObject, stageId: string) {
  const planId = cleanText(plan?.id);
  if (!planId) return;
  const stages = new Map<string, JsonObject>();
  const visit = (nodes: unknown[]) => nodes.map(asObject).forEach((node) => {
    if (cleanText(node.terminology_key).endsWith("stage")) stages.set(cleanText(node.id), node);
    visit(asArray(node.children));
  });
  visit(asArray(asObject(asObject(template.definition).work_plan).root_nodes));
  if (!stages.has(stageId)) { console.warn("[intake] entry stage is not in the scope; the lead starts at the beginning", { orgId, planId, stage_id: stageId }); return; }
  const before = new Set<string>();
  const walk = (id: string) => asArray(stages.get(id)?.depends_on).map(cleanText).forEach((dep) => { if (stages.has(dep) && !before.has(dep)) { before.add(dep); walk(dep); } });
  walk(stageId);
  if (!before.size) return;
  const { listNodeRecords } = await import("../work/storage.js");
  const { transitionWorkNode, recalculateWorkPlan } = await import("../work/service.js");
  const records = await listNodeRecords(orgId, { plan_id: planId });
  const open = (node: JsonObject) => !["completed", "skipped", "canceled"].includes(cleanText(node.status));
  const byId = new Map(records.map((node) => [cleanText(node.id), node]));
  const insideSkipped = (node: JsonObject): boolean => {
    for (let parent = byId.get(cleanText(node.parent_id)); parent; parent = byId.get(cleanText(parent.parent_id))) if (before.has(cleanText(parent.template_node_id))) return true;
    return false;
  };
  // Work inside a skipped stage first (deepest first), then the stages.
  const targets = [...records.filter((node) => open(node) && insideSkipped(node)).sort((a, b) => Number(b.depth || 0) - Number(a.depth || 0)),
    ...records.filter((node) => open(node) && before.has(cleanText(node.template_node_id)))];
  for (const node of targets) await transitionWorkNode(orgId, cleanText(node.id), "skipped", { reason: "intake_routing" });
  await recalculateWorkPlan(orgId, planId);
}

/** The entry plan of a new project, from intake routing or a project made by hand. */
export async function startEntryScope(orgId: string, projectId: string, branchId: string, template: JsonObject, context: JsonObject = {}) {
  return await instantiateScopeTemplateWorkPlan(orgId, {
    project_id: projectId,
    branch_id: branchId,
    template,
    source_type: PIPELINE_SOURCE_TYPE,
    source_id: cleanText(template.id),
    source_key: `${PIPELINE_SOURCE_TYPE}:${projectId}:${cleanText(template.id)}`,
    context
  });
}
