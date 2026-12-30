import { z } from "zod";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import type { JsonObject } from "../platform/storage.js";

// "What happens to a new lead from this source", read and written as one automation (docs/architecture/crm-overview.md,
// "Routing by source"). It is a view over intake routing (scopes/router.ts), the rules `receiveLead` runs in order: the
// rules that can match this source's leads become ordered branches `{when, then}` and the rest of routing is left
// alone. A rule whose only source clause names this source is the source's own; one that also matches other sources
// (or every source) is `shared`, and changing it for this source needs `split` (the source gets its own copy and the
// shared rule stops matching it). Saved through `saveIntakeRouting`, so it keeps version history.
//
// A source is a catalog source (its id) or a kind of lead with no catalog source (`raw:<kind>`, the map's other
// boards: Referral, Door knocking, ...). A raw source's own rule names `lead_source.kind` and an empty
// `lead_source.source_id`, so it never catches a catalog source's leads.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const SOURCE_FIELD = "lead_source.source_id";

type Clause = { id?: string; field: string; operator: string; value: unknown };
/** How a source's leads are told apart in a rule: the field and value that name it, and the clauses its own rule starts with. */
type SourceKey = { id: string; raw: boolean; field: string; value: string; clauses: Clause[] };
const RAW = "raw:";
const KIND_FIELD = "lead_source.kind";
export function sourceKey(sourceId: string): SourceKey {
  if (sourceId.startsWith(RAW)) {
    const kind = sourceId.slice(RAW.length);
    return { id: sourceId, raw: true, field: KIND_FIELD, value: kind, clauses: [{ field: KIND_FIELD, operator: "equals", value: kind }, { field: SOURCE_FIELD, operator: "is_missing", value: "" }] };
  }
  return { id: sourceId, raw: false, field: SOURCE_FIELD, value: sourceId, clauses: [{ field: SOURCE_FIELD, operator: "equals", value: sourceId }] };
}
const humanize = (value: string) => { const words = value.replace(/[_-]+/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };
type Then = { entry: "scope" | "unscoped"; template_id?: string; stage_id?: string };

/** The values a clause on the source's field names (`equals`/`in`), or null when it is not such a clause. */
function sourceIds(clause: Clause, field = SOURCE_FIELD): string[] | null {
  if (clause.field !== field || !["equals", "in"].includes(clause.operator)) return null;
  const values = Array.isArray(clause.value) ? clause.value : String(clause.value ?? "").split(",");
  return values.map(text).filter(Boolean);
}

/** How a rule relates to a source: its own, shared with others (or every source), or not matching it at all. */
function relation(rule: JsonObject, sourceId: string): { kind: "own" | "shared" | "none"; others: string[]; when: JsonObject | null } {
  const key = sourceKey(sourceId);
  const formula = object(rule.formula);
  let clauses = list(formula.conditions).map((value) => object(value) as unknown as Clause);
  // The older spelling: dot-path equality conditions.
  if (!clauses.length) clauses = Object.entries(object(rule.conditions)).map(([field, value]) => ({ field, operator: Array.isArray(value) ? "in" : "equals", value }));
  const any = text(formula.match).toLowerCase() === "any";
  const values = (clause: Clause) => (Array.isArray(clause.value) ? clause.value : String(clause.value ?? "").split(",")).map(text).filter(Boolean);
  if (!any) {
    // Clauses that rule this source out: it is excluded by name, or the rule is for leads with(out) a catalog source.
    const out = clauses.some((clause) => (clause.field === key.field && ["not_equals", "not_in"].includes(clause.operator) && values(clause).includes(key.value))
      || (clause.field === SOURCE_FIELD && (key.raw ? ["equals", "in", "is_present"].includes(clause.operator) : clause.operator === "is_missing")));
    if (out) return { kind: "none", others: [], when: null };
  }
  // A raw source's marker (no catalog source) is part of naming it, not a condition.
  if (key.raw) clauses = clauses.filter((clause) => !(clause.field === SOURCE_FIELD && clause.operator === "is_missing"));
  const named = clauses.map((clause) => sourceIds(clause, key.field));
  const rest = clauses.filter((_clause, index) => named[index] === null).map(({ field, operator, value }) => ({ field, operator, value }));
  const when = rest.length ? { match: any ? "any" : "all", rules: rest } : null;
  const sources = named.filter((ids): ids is string[] => ids !== null);
  if (!sources.length) return { kind: "shared", others: ["*"], when };
  if (any) {
    // Either the source clause or the others: it always matches this source when it names it, and other leads too.
    return sources.some((ids) => ids.includes(key.value)) ? { kind: "shared", others: ["*"], when: null } : { kind: "none", others: [], when: null };
  }
  if (!sources.every((ids) => ids.includes(key.value))) return { kind: "none", others: [], when: null };
  const others = [...new Set(sources.flat())].filter((id) => id !== key.value).map((id) => key.raw ? `${RAW}${id}` : id);
  return { kind: others.length ? "shared" : "own", others, when };
}

const thenOf = (rule: JsonObject): Then => text(rule.entry) === "unscoped" ? { entry: "unscoped" }
  : { entry: "scope", template_id: text(rule.template_id), ...(text(rule.stage_id) ? { stage_id: text(rule.stage_id) } : {}) };
const sameThen = (a: Then, b: Then) => a.entry === b.entry && text(a.template_id) === text(b.template_id) && text(a.stage_id) === text(b.stage_id);
const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${key}:${stable((value as JsonObject)[key])}`).join(",")}}` : JSON.stringify(value ?? null);

/** Recent leads of a kind with no catalog source (a raw source), newest first. */
async function rawLeads(orgId: string, kind: string) {
  const { crmProjectDocuments } = await import("./project-source.js");
  return (await crmProjectDocuments(orgId)).map((document) => ({ id: document.id, data: object(document.data) })).filter((document) => {
    const lead = object(document.data.lead_source);
    return !text(lead.source_id) && (text(lead.kind) || text(document.data.source)) === kind;
  });
}

/** A raw source as the catalog would give it: named by its leads' most common label, as the map names its board. */
async function rawSource(orgId: string, key: SourceKey): Promise<JsonObject> {
  const counts = new Map<string, number>();
  for (const document of (await rawLeads(orgId, key.value)).slice(0, 200)) {
    const label = text(object(document.data.lead_source).label);
    if (label) counts.set(label, (counts.get(label) || 0) + 1);
  }
  const label = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || humanize(key.value);
  return { id: key.id, label, path_label: label, channel: "", raw: true };
}

async function context(orgId: string, sourceId: string) {
  const { readSourceCatalog, withPaths } = await import("./sources.js");
  const catalog = await readSourceCatalog(orgId);
  const key = sourceKey(sourceId);
  const source = key.raw ? await rawSource(orgId, key) : withPaths(catalog.sources).find((item) => text(item.id) === sourceId);
  if (!source || (key.raw && !key.value)) throw notFound("crm_source_not_found", "That lead source is not in the catalog.");
  const { readIntakeRouting } = await import("../scopes/router.js");
  const routing = await readIntakeRouting(orgId, "default") as unknown as JsonObject;
  const { listScopeTemplates } = await import("../scopes/storage.js");
  const templates = (await listScopeTemplates(orgId, "default", { include_disabled: true }).catch(() => [])) as JsonObject[];
  const labels = new Map(withPaths(catalog.sources).map((item) => [text(item.id), text(item.path_label || item.label)]));
  if (key.raw) labels.set(sourceId, text(source.label));
  return { catalog, source: source as unknown as JsonObject, routing, templates, labels, key };
}

/** The stage a pipeline's leads enter when nothing names one: its first stage that waits on no other. */
function firstStage(template: JsonObject | undefined) {
  const stages: JsonObject[] = [];
  const visit = (nodes: unknown[]) => nodes.map(object).forEach((node) => {
    const children = list(node.children);
    if (text(node.terminology_key) === "work.stage" || !children.length) stages.push(node); else visit(children);
  });
  visit(list(object(object(template?.definition).work_plan).root_nodes));
  return stages.find((node) => !list(node.depends_on).length) || stages[0];
}

/**
 * Where a rule's leads land, in words: the pipeline and the stage. A rule with no stage enters the pipeline's first
 * stage, which is named (`entry_stage_id`, `stage_title`) and never left blank; `stage_id` stays as the rule has it.
 */
function destination(then: Then, templates: JsonObject[]) {
  if (then.entry === "unscoped" || !then.template_id) return { words: "arrives as a new lead with no pipeline", template_name: "", stage_title: "", entry_stage_id: "" };
  const template = templates.find((item) => text(item.id) === then.template_id);
  const name = text(template?.name) || then.template_id;
  let stageTitle = "", entryStage = "";
  const visit = (nodes: unknown[]) => nodes.map(object).forEach((node) => { if (text(node.id) === then.stage_id) { stageTitle = text(node.title); entryStage = text(node.id); } visit(list(node.children)); });
  if (then.stage_id) visit(list(object(object(template?.definition).work_plan).root_nodes));
  else { const first = firstStage(template); if (first) { stageTitle = text(first.title) || text(first.id); entryStage = text(first.id); } }
  return { words: `starts “${name}”${stageTitle ? ` at “${stageTitle}”` : ""}`, template_name: name, stage_title: stageTitle, entry_stage_id: entryStage };
}

/** Which `lead.received` organization rules run for a source's leads: a rule whose conditions name the source
 * (`lead_source.source_id`, `source_path` or `source_channel`) and match it is `this_source`; one that names no source
 * runs for `every_source`. Its other conditions stay in its words ("only if"). */
export function sourceRuleMatch(conditions: unknown, source: { id: string; path: string; channel: string; kind?: string }, evaluate: (conditions: unknown, context: JsonObject) => boolean): "this_source" | "every_source" | "none" {
  const group = object(conditions);
  const grouped = Array.isArray(group.rules) || Array.isArray(group.conditions);
  const clauses = grouped ? [...list(group.rules), ...list(group.conditions)].map(object)
    : Object.entries(group).map(([field, value]) => ({ field, operator: Array.isArray(value) ? "in" : "equals", value }) as JsonObject);
  const isSource = (clause: JsonObject) => /^lead_source\.source_(id|path|channel)$/.test(text(clause.field || clause.path));
  const named = clauses.filter(isSource);
  if (!named.length) return "every_source";
  const context = { lead_source: { source_id: source.id, source_path: source.path, source_channel: source.channel, ...(source.kind ? { kind: source.kind } : {}) } };
  const any = grouped && text(group.match).toLowerCase() === "any";
  if (any) return named.some((clause) => evaluate({ match: "all", rules: [clause] }, context)) ? "this_source" : clauses.length > named.length ? "every_source" : "none";
  return evaluate({ match: "all", rules: named }, context) ? "this_source" : "none";
}

/** The `lead.received` organization rules that run for this source's leads, as the inventory's entries. */
async function sourceRules(orgId: string, source: JsonObject) {
  const [{ readAutomationEntries }, { readAutomationRules }, { evaluateConditions }] = await Promise.all([import("../automations/inventory.js"), import("../work/rules.js"), import("../work/conditions.js")]);
  const [entries, { rules }] = await Promise.all([readAutomationEntries(orgId, "default"), readAutomationRules(orgId, "default")]);
  const byId = new Map(rules.map((rule) => [text(rule.id), rule as JsonObject]));
  // A raw source's leads have no catalog source: a rule naming one never runs for them.
  const raw = sourceKey(text(source.id));
  const at = raw.raw ? { id: "", path: "", channel: "", kind: raw.value } : { id: text(source.id), path: text(source.path_label || source.label), channel: text(source.channel) };
  return entries.filter((entry) => entry.source === "org_rule" && entry.trigger.event === "lead.received").flatMap((entry) => {
    const rule = byId.get(text(entry.edit.rule_id));
    const match = sourceRuleMatch(rule?.conditions, at, (conditions, context) => evaluateConditions(conditions, context as never));
    return match === "none" ? [] : [{ ...entry, match }];
  });
}

/** The source's routing as one automation: ordered branches and a default. */
export async function readSourceRouting(orgId: string, sourceId: string) {
  const { source, routing, templates, labels } = await context(orgId, sourceId);
  const rules = await sourceRules(orgId, source).catch(() => []);
  const { conditionWords } = await import("../automations/inventory.js");
  const label = text(source.path_label || source.label);
  const on = text(routing.routing_mode) === "formula";
  const branches: JsonObject[] = [];
  let own: JsonObject | null = null, ownWords = "";
  for (const rule of list(routing.rules).map(object)) {
    const related = relation(rule, sourceId);
    if (related.kind === "none") continue;
    const then = thenOf(rule);
    const where = destination(then, templates);
    const entry = {
      rule_id: text(rule.id), title: text(rule.title), ...(text(rule.description) ? { description: text(rule.description) } : {}), enabled: rule.enabled !== false,
      when: related.when, then: { ...then, template_name: where.template_name, stage_title: where.stage_title, entry_stage_id: where.entry_stage_id },
      shared: related.kind === "shared", ...(related.kind === "shared" ? { other_sources: related.others.map((id) => id === "*" ? { id: "*", label: "Every source" } : { id, label: labels.get(id) || (id.startsWith(RAW) ? humanize(id.slice(RAW.length)) : id) }) } : {}),
      english: `${related.when ? `If ${conditionWords(related.when)}, it` : "It"} ${where.words}.`
    };
    // The source's own rule with no other condition is its default; rules after it never run for this source.
    if (related.kind === "own" && !related.when && rule.enabled !== false) { own = entry; ownWords = where.words; break; }
    branches.push(entry);
  }
  const fallback = thenOf({ entry: routing.default_entry, template_id: routing.default_template_id });
  const fallbackWhere = destination(fallback, templates);
  const byDefault = own ? { ...own, from: "source", english: `Otherwise it ${ownWords}.` } : {
    rule_id: "", from: "organization", shared: true, other_sources: [{ id: "*", label: "Every source" }],
    then: { ...fallback, template_name: fallbackWhere.template_name, stage_title: fallbackWhere.stage_title, entry_stage_id: fallbackWhere.entry_stage_id }, english: `Otherwise it ${fallbackWhere.words}.`
  };
  const active = on ? branches.filter((branch) => branch.enabled !== false) : [];
  return {
    source: { id: sourceId, label, channel: text(source.channel) },
    revision: Number(routing.revision || 0), routing_on: on,
    trigger: { event: "lead.received", label: `A new lead arrives from “${label}”` },
    branches, default: byDefault,
    english: [`When a new lead arrives from “${label}”:`, ...active.map((branch) => text(branch.english)), active.length ? text(byDefault.english) : text(byDefault.english).replace(/^Otherwise it/, "it")].join(" "),
    // What a branch cannot set yet: who the lead is assigned to and its tags are organization rules on lead.received.
    unsupported: ["assignee", "tags"], supports: { assignee: false, tags: false },
    // What happens next (who is told, who is assigned, tags): organization rules on lead.received, edited through the
    // rules route (`edit`), each the inventory's entry plus `match` (this_source | every_source).
    rules
  };
}

const clauseSchema = z.object({ field: z.string().trim().min(1).max(200), operator: z.string().trim().min(1).max(40), value: z.unknown().optional() }).passthrough();
const whenSchema = z.object({ match: z.enum(["all", "any"]).default("all"), rules: z.array(clauseSchema).max(20).default([]) }).passthrough().nullable().optional();
const thenSchema = z.object({ entry: z.enum(["scope", "unscoped"]).default("scope"), template_id: z.string().trim().max(200).optional(), stage_id: z.string().trim().max(200).optional() }).passthrough();
export const sourceRoutingInputSchema = z.object({
  branches: z.array(z.object({
    rule_id: z.string().trim().max(200).optional(), title: z.string().trim().max(160).optional(), description: z.string().trim().max(600).optional(),
    enabled: z.boolean().optional(), when: whenSchema, then: thenSchema
  }).passthrough()).max(20),
  /** The source's own default, or null to use the organization's. */
  default: z.object({ then: thenSchema }).passthrough().nullable().optional(),
  /** Change shared rules for this source by giving it its own copy (and taking it out of the shared rule). */
  split: z.union([z.boolean(), z.array(z.string().trim().min(1).max(200)).max(50)]).optional(),
  expected_revision: z.number().int().min(0)
}).strict();
export type SourceRoutingInput = z.infer<typeof sourceRoutingInputSchema>;

/** Checks a draft (for the save and the assistant's fill): conditions in the contract, pipelines and stages that exist. */
export async function checkSourceRouting(orgId: string, input: SourceRoutingInput, sourceId = "") {
  const key = sourceKey(sourceId);
  const { validateConditions } = await import("../work/conditions.js");
  const { listScopeTemplates } = await import("../scopes/storage.js");
  const templates = (await listScopeTemplates(orgId, "default", { include_disabled: true }).catch(() => [])) as JsonObject[];
  const errors: string[] = [];
  const checkThen = (then: z.infer<typeof thenSchema>, where: string) => {
    if (then.entry === "unscoped") return;
    const template = templates.find((item) => text(item.id) === text(then.template_id));
    if (!template) { errors.push(`${where}.then.template_id must be a pipeline of this organization.`); return; }
    if (text(then.stage_id) && !destination({ entry: "scope", template_id: text(then.template_id), stage_id: text(then.stage_id) }, templates).stage_title) errors.push(`${where}.then.stage_id is not a stage of “${text(template.name)}”.`);
  };
  input.branches.forEach((branch, index) => {
    if (branch.when) {
      errors.push(...validateConditions(branch.when, `branches[${index}].when`));
      if (branch.when.match === "any" && branch.when.rules.length > 1) errors.push(`branches[${index}].when: routing joins a source's conditions with "all"; split an "any" into one branch per condition.`);
      for (const field of new Set([SOURCE_FIELD, key.field])) if (branch.when.rules.some((rule) => rule.field === field)) errors.push(`branches[${index}].when: the source is already this one; leave ${field} out.`);
    }
    checkThen(branch.then, `branches[${index}]`);
  });
  if (input.default) checkThen(input.default.then, "default");
  return errors;
}

/** Saves the source's routing through the intake routing writer. */
export async function saveSourceRouting(ctx: PlatformAuthContext, sourceId: string, value: unknown) {
  const orgId = ctx.orgId;
  const input = sourceRoutingInputSchema.parse(value);
  const { routing, key } = await context(orgId, sourceId);
  if (Number(routing.revision || 0) !== input.expected_revision) throw conflict("routing_changed", "Lead routing changed since it was read. Reload it.", { revision: Number(routing.revision || 0) });
  const errors = await checkSourceRouting(orgId, input, sourceId);
  if (errors.length) throw badRequest("source_routing_invalid", errors[0]!, { errors });

  const rules = list(routing.rules).map((rule) => structuredClone(object(rule)));
  const related = new Map(rules.map((rule) => [text(rule.id), relation(rule, sourceId)]));
  // The rules that decide this source's leads, as the read gives them: up to and including its own default.
  const read = new Map<string, JsonObject>();
  for (const rule of rules) {
    const rel = related.get(text(rule.id))!;
    if (rel.kind === "none") continue;
    read.set(text(rule.id), rule);
    if (rel.kind === "own" && !rel.when && rule.enabled !== false) break;
  }
  const sourceClauses = key.clauses;
  const taken = new Set(rules.map((rule) => text(rule.id)));
  const newId = (base: string) => { let id = base.replace(/[^a-z0-9_]+/gi, "_").slice(0, 80) || "source_rule"; while (taken.has(id)) id = `${id}_1`; taken.add(id); return id; };
  const ownRule = (branch: { rule_id?: string; title?: string; description?: string; enabled?: boolean; when?: z.infer<typeof whenSchema>; then: z.infer<typeof thenSchema> }, id: string) => ({
    id, enabled: branch.enabled !== false, title: text(branch.title) || `Leads from this source`, ...(text(branch.description) ? { description: text(branch.description) } : {}),
    formula: { match: "all", conditions: [...sourceClauses, ...list(branch.when?.rules).map((rule) => ({ field: text(object(rule).field), operator: text(object(rule).operator), value: object(rule).value ?? "" }))] },
    entry: branch.then.entry, ...(branch.then.entry === "scope" ? { template_id: text(branch.then.template_id), ...(text(branch.then.stage_id) ? { stage_id: text(branch.then.stage_id) } : {}) } : {})
  });

  // Shared rules the source keeps unchanged stay where they are; changed or dropped ones need `split`.
  const keptShared = new Set<string>();
  // split: true for every shared rule, or the ids of the shared rules to split.
  const splits = (id: string) => input.split === true || (Array.isArray(input.split) && input.split.includes(id));
  const excludeFrom = new Set<string>();
  // Own rules go right after the kept shared rule before them in the branches' order (null: before the first one).
  const groups = new Map<string | null, JsonObject[]>();
  let anchor: string | null = null;
  const place = (rule: JsonObject) => groups.set(anchor, [...(groups.get(anchor) || []), rule]);
  const sharedIds = [...read.keys()].filter((id) => related.get(id)!.kind === "shared");
  for (const branch of input.branches) {
    const id = text(branch.rule_id);
    const current = id ? read.get(id) : undefined;
    if (current && related.get(id)!.kind === "shared") {
      const was = related.get(id)!;
      const unchanged = stable(was.when) === stable(branch.when ?? null) && sameThen(thenOf(current), { entry: branch.then.entry, template_id: text(branch.then.template_id), stage_id: text(branch.then.stage_id) }) && (branch.enabled ?? true) === (current.enabled !== false);
      if (unchanged) { keptShared.add(id); anchor = id; continue; }
      if (!splits(id)) throw conflict("routing_rule_shared", `“${text(current.title) || id}” also routes other sources. Save with split to give this source its own copy.`, { rule_id: id });
      excludeFrom.add(id);
      place(ownRule(branch, newId(`${id}_${sourceId.replace(RAW, "")}`)));
      continue;
    }
    place(ownRule(branch, current ? id : newId(`${sourceId.replace(RAW, "")}_route`)));
  }
  for (const id of sharedIds) if (!keptShared.has(id) && !excludeFrom.has(id)) {
    if (!splits(id)) throw conflict("routing_rule_shared", `“${text(read.get(id)!.title) || id}” also routes other sources. Save with split to stop it routing this one.`, { rule_id: id });
    excludeFrom.add(id);
  }
  // The source's own default keeps its rule's id and words.
  const ownDefault = [...read.values()].find((rule) => related.get(text(rule.id))!.kind === "own" && !related.get(text(rule.id))!.when);
  if (input.default) place(ownRule({ title: text(ownDefault?.title) || "Other leads from this source", description: text(ownDefault?.description) || undefined, enabled: true, then: input.default.then }, text(ownDefault?.id) || newId(`${sourceId.replace(RAW, "")}_default`)));

  // Take this source out of the shared rules it no longer follows.
  for (const id of excludeFrom) {
    const rule = rules.find((item) => text(item.id) === id)!;
    const formula = object(rule.formula);
    if (!list(formula.conditions).length && Object.keys(object(rule.conditions)).length) {
      rule.formula = { match: "all", conditions: Object.entries(object(rule.conditions)).map(([field, value]) => ({ field, operator: Array.isArray(value) ? "in" : "equals", value })) };
      delete rule.conditions;
    }
    const next = object(rule.formula);
    if (text(next.match).toLowerCase() === "any") throw badRequest("routing_split_any", `“${text(rule.title) || id}” matches any of its conditions, so it cannot leave out one source. Change it in Views settings › Who gets leads.`, { rule_id: id });
    const clauses = list(next.conditions).map(object);
    const named = clauses.find((clause) => sourceIds(clause as unknown as Clause, key.field)?.includes(key.value));
    if (named) {
      const remaining = sourceIds(named as unknown as Clause, key.field)!.filter((item) => item !== key.value);
      Object.assign(named, { operator: "in", value: remaining });
    } else clauses.push({ field: key.field, operator: "not_equals", value: key.value });
    rule.formula = { ...next, conditions: clauses };
  }

  // This source's own rules, in the branches' order, where its first rule was (else before every other rule).
  const ownIds = new Set([...read.keys()].filter((id) => related.get(id)!.kind === "own"));
  const firstRelated = rules.findIndex((rule) => read.has(text(rule.id)));
  const kept = rules.filter((rule) => !ownIds.has(text(rule.id)));
  // After each kept shared rule, the own rules that follow it; the rest where this source's first rule was.
  for (const [after, group] of groups) if (after !== null) kept.splice(kept.findIndex((rule) => text(rule.id) === after) + 1, 0, ...group);
  const at = firstRelated < 0 ? 0 : kept.findIndex((rule) => rules.indexOf(rule) >= firstRelated);
  kept.splice(at < 0 ? kept.length : at, 0, ...(groups.get(null) || []));

  const { readIntakeRouting, saveIntakeRouting } = await import("../scopes/router.js");
  const current = await readIntakeRouting(orgId, "default") as unknown as JsonObject;
  const { revision: _revision, updated_at: _updated, ...data } = current;
  const { withChangeSource } = await import("../history/source.js");
  await withChangeSource({ kind: "person", user_id: ctx.userId, tool: "crm_source_routing" }, () =>
    saveIntakeRouting(orgId, "default", { expected_revision: input.expected_revision, data: { ...data, routing_mode: kept.length ? "formula" : text(data.routing_mode), rules: kept } }));
  return readSourceRouting(orgId, sourceId);
}

/** What leads from this source carry, so conditions can be built from real fields, with samples from recent leads. */
export async function sourceFields(orgId: string, sourceId: string) {
  const { source, key } = await context(orgId, sourceId);
  const { crmProjectDocuments } = await import("./project-source.js");
  const recent = (key.raw ? await rawLeads(orgId, key.value) : (await crmProjectDocuments(orgId)).map((document) => ({ id: document.id, data: object(document.data) }))
    .filter((document) => text(object(document.data.lead_source).source_id) === sourceId)).slice(0, 25);
  const samples = new Map<string, Set<string>>();
  const note = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === "" || typeof value === "object") return;
    const set = samples.get(key) || new Set<string>();
    if (set.size < 5) set.add(String(value).slice(0, 120));
    samples.set(key, set);
  };
  const providerKeys = new Set<string>(), tags = new Map<string, number>();
  for (const document of recent) {
    const lead = object(document.data.lead_source);
    for (const [key, value] of Object.entries(lead)) note(`lead_source.${key}`, value);
    for (const [key, value] of Object.entries(object(lead.provider_fields))) { if (key === "answers") continue; providerKeys.add(key); note(`lead_source.provider_fields.${key}`, value); }
    for (const tag of list(document.data.tags).map(text).filter(Boolean)) tags.set(tag, (tags.get(tag) || 0) + 1);
  }
  const LEAD_FIELDS: [string, string][] = [["lead_source.kind", "Kind of source"], ["lead_source.provider", "Provider"], ["lead_source.form_name", "Form"], ["lead_source.page_url", "Page"],
    ["lead_source.referrer", "Referrer"], ["lead_source.utm_source", "UTM source"], ["lead_source.utm_medium", "UTM medium"], ["lead_source.utm_campaign", "UTM campaign"], ["lead_source.channel", "Channel"]];
  // Never the fields that name the source itself (a branch's `when` may not use them): the catalog id, and a raw source's kind.
  const fields: JsonObject[] = LEAD_FIELDS.filter(([name]) => name !== SOURCE_FIELD && !(key.raw && name === key.field))
    .filter(([name]) => samples.has(name) || ["lead_source.kind", "lead_source.provider"].includes(name))
    .map(([key, label]) => ({ key, label, type: "text", group: "lead_source", samples: [...(samples.get(key) || [])] }));
  for (const key of [...providerKeys].sort()) fields.push({ key: `lead_source.provider_fields.${key}`, label: key.replace(/[_-]+/g, " "), type: "text", group: "provider", samples: [...(samples.get(`lead_source.provider_fields.${key}`) || [])] });

  // A website form: its questions, from the form's definition, answered under form_submission.answers.
  const formNames = new Set<string>(), formIds = new Set<string>();
  for (const rule of list(object(source.rules).rules).map(object)) {
    if (text(rule.field) === "lead_source.form_name") formNames.add(text(rule.value).toLowerCase());
    if (text(rule.field) === "lead_source.form_id") formIds.add(text(rule.value));
  }
  for (const document of recent) { const lead = object(document.data.lead_source); if (text(lead.form_id)) formIds.add(text(lead.form_id)); }
  const forms: JsonObject[] = [];
  if (formNames.size || formIds.size) {
    const { listRecords } = await import("../forms/storage.js");
    const { formItems } = await import("../forms/contracts.js");
    const records = await listRecords(orgId, "forms").catch(() => [] as JsonObject[]);
    const { readDocument } = await import("../platform/storage.js");
    const answers = await Promise.all(recent.slice(0, 10).map((document) => readDocument(orgId, "projects", document.id).then((full) => object(object(object(full.data).form_submission).answers), () => ({}))));
    for (const record of records as JsonObject[]) {
      if (!formIds.has(text(record.id)) && !formNames.has(text(record.name).toLowerCase())) continue;
      forms.push({ id: text(record.id), name: text(record.name) });
      const definition = object(record.definition);
      for (const item of formItems({ steps: list(definition.steps) as never }) as unknown as JsonObject[]) {
        const param = text(item.param);
        if (!param || text(item.kind) === "content") continue;
        const kind = text(item.kind);
        const type = kind === "number" ? "number" : kind === "boolean" || kind === "consent" ? "boolean" : kind === "date" ? "date" : kind === "select" || kind === "multi_select" ? "select" : "text";
        const seen = [...new Set(answers.map((row) => (row as JsonObject)[param]).filter((value) => value !== undefined && value !== null && value !== "" && typeof value !== "object").map((value) => String(value).slice(0, 120)))].slice(0, 5);
        fields.push({ key: `form_submission.answers.${param}`, label: text(item.label) || param, type, group: "form", form_id: text(record.id), ...(type === "number" && text(item.unit) ? { unit: text(item.unit) } : {}),
          ...(list(item.options).length ? { options: list(item.options).map(object).map((option) => ({ value: text(option.value ?? option.id ?? option.label), label: text(option.label ?? option.value) })) } : {}), samples: seen });
      }
    }
  }
  if (tags.size) fields.push({ key: "tags", label: "Tags", type: "select", group: "tags", options: [...tags.keys()].sort().map((tag) => ({ value: tag, label: tag })), samples: [...tags.keys()].slice(0, 5) });
  return { source: { id: sourceId, label: text(source.path_label || source.label) }, recent_leads: recent.length, forms, fields, tags: [...tags.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count })) };
}
