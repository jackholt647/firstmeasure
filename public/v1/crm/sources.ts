import { randomBytes } from "node:crypto";
import { z } from "zod";
import { badRequest, notFound, PlatformError } from "../platform/errors.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { evaluateConditions, validateConditions } from "../work/conditions.js";
import { crmViewStore } from "./views.js";
import { CHANNELS, sourceInput } from "./settings-schemas.js";

// The source catalog (docs/architecture/crm.md, "Sources and attribution"): a tree of
// source, sub-source and campaign or event, each with a channel and match rules in the
// condition contract over the arriving lead. receiveLead stamps the first matching
// source; spend per source and period is entered by the organization.

export const SOURCES_MODULE = "crm_sources";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

const sourceSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "Source ids use lower-case letters, numbers, underscores and hyphens."),
  label: z.string().trim().min(1).max(120),
  parent_id: z.string().trim().max(64).default(""),
  channel: z.enum(CHANNELS).default("other"),
  rules: z.object({}).passthrough().default({}),
  active: z.boolean().default(true),
  position: z.number().int().min(0).max(100000).default(0)
}).strict();
export type LeadSource = z.infer<typeof sourceSchema> & { path_label?: string; depth?: number };
const catalogSchema = z.object({ version: z.literal(1).default(1), sources: z.array(sourceSchema).max(500).default([]) }).strict();

export function normalizeSourceCatalog(value: unknown) {
  const catalog = catalogSchema.parse({ ...object(value), version: 1 });
  const ids = new Set<string>();
  for (const source of catalog.sources) {
    if (ids.has(source.id)) throw badRequest("crm_source_duplicate", `The source id "${source.id}" is used more than once.`);
    ids.add(source.id);
    const issues = validateConditions(source.rules, `source "${source.id}" rules`);
    if (issues.length) throw badRequest("crm_source_rules_invalid", issues[0]!, { issues });
  }
  for (const source of catalog.sources) {
    if (source.parent_id && !ids.has(source.parent_id)) throw badRequest("crm_source_parent_missing", `"${source.label}" names a parent that is not in the catalog.`);
    let seen = new Set([source.id]), parent = source.parent_id;
    while (parent) {
      if (seen.has(parent)) throw badRequest("crm_source_cycle", `"${source.label}" is inside itself.`);
      seen.add(parent); parent = catalog.sources.find(s => s.id === parent)?.parent_id || "";
    }
  }
  return catalog;
}

/** Each source with its full path label ("Paid › Google › Spring roofs") and depth. */
export function withPaths(sources: LeadSource[]) {
  const byId = new Map(sources.map(s => [s.id, s]));
  return sources.map(source => {
    const chain: string[] = []; let node: LeadSource | undefined = source;
    while (node) { chain.unshift(node.label); node = node.parent_id ? byId.get(node.parent_id) : undefined; }
    return { ...source, path_label: chain.join(" › "), depth: chain.length - 1 };
  });
}

export async function readSourceCatalog(orgId: string) {
  try { return normalizeSourceCatalog((await readBranchModule(orgId, "default", SOURCES_MODULE)).data); }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return normalizeSourceCatalog({}); throw error; }
}

export async function saveSourceCatalog(orgId: string, value: unknown) {
  const catalog = normalizeSourceCatalog(object(value).data ?? value);
  const before = await readBranchModule(orgId, "default", SOURCES_MODULE).then((module) => normalizeSourceCatalog(module.data), () => normalizeSourceCatalog({}));
  await saveBranchModule(orgId, "default", SOURCES_MODULE, { data: catalog, metadata: { kind: "crm_sources" } }, { replace: true });
  // Version history (work/config-versions.ts): every save, restorable.
  await (await import("../work/config-versions.js")).recordConfigVersion(orgId, "default", SOURCES_MODULE, { before, after: catalog });
  return catalog;
}

/**
 * The first active source whose rules match the arriving project, deepest first so a
 * campaign wins over its source. A source with no rules never matches by itself.
 */
export function matchSource(sources: LeadSource[], project: JsonObject) {
  const candidates = withPaths(sources).filter(s => s.active && Object.keys(object(s.rules)).length)
    .sort((a, b) => (b.depth || 0) - (a.depth || 0) || a.position - b.position);
  const context = { ...project, project, lead_source: object(project.lead_source) };
  return candidates.find(s => evaluateConditions(s.rules, context, { caseInsensitive: true, commaLists: true, payloadFallback: false })) || null;
}

const TRACKING_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid", "msclkid"] as const;

/** The ad tracking tags in the page a lead came from, for any the source did not record itself. */
export function trackingTags(lead: JsonObject) {
  const tags: JsonObject = {};
  for (const url of [text(lead.page_url), text(object(lead.provider_fields).page_url)].filter(Boolean)) {
    let params: URLSearchParams;
    try { params = new URL(url).searchParams; } catch { continue; }
    for (const key of TRACKING_PARAMS) if (!text(lead[key]) && !text(tags[key]) && text(params.get(key))) tags[key] = text(params.get(key)).slice(0, 200);
  }
  return tags;
}

/**
 * Stamps a project that just arrived (receiveLead) with the tracking tags of its page and the
 * matching source. Never overwrites a source a person set.
 */
export async function stampLeadSource(orgId: string, projectId: string) {
  const { readDocument } = await import("../platform/storage.js");
  const { updateProjectData } = await import("../platform/project_document_mutation.js");
  const catalog = await readSourceCatalog(orgId);
  const project: JsonObject = { id: projectId, ...object((await readDocument(orgId, "projects", projectId)).data) };
  const lead = object(project.lead_source);
  const tags = trackingTags(lead);
  if (!catalog.sources.length && !Object.keys(tags).length) return null;
  const tagged = { ...project, lead_source: { ...lead, ...tags } };
  const match = text(lead.source_id) || !catalog.sources.length ? null : matchSource(catalog.sources, tagged);
  if (!match && !Object.keys(tags).length) return text(lead.source_id) || null;
  await updateProjectData(orgId, projectId, data => ({ ...data, lead_source: { ...object(object(data).lead_source), ...tags, ...(match ? { source_id: match.id, source_path: match.path_label, source_channel: match.channel } : {}) } }));
  return match?.id || text(lead.source_id) || null;
}

// ---- Spend ------------------------------------------------------------------

const spendSchema = z.object({
  source_id: z.string().trim().min(1).max(64),
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount_cents: z.number().int().min(0).max(1_000_000_000_00),
  note: z.string().trim().max(500).default("")
}).strict();

export async function listSpend(orgId: string, options: { from?: string; to?: string } = {}) {
  const rows = await crmViewStore().prepare("SELECT * FROM crm_source_spend WHERE organization_id=? AND (?='' OR period_end>=?) AND (?='' OR period_start<=?) ORDER BY period_start DESC, source_id")
    .all(orgId, text(options.from), text(options.from), text(options.to), text(options.to));
  return rows.map(r => ({ id: text(r.id), source_id: text(r.source_id), period_start: text(r.period_start), period_end: text(r.period_end), amount_cents: Number(r.amount_cents || 0), note: text(r.note), created_at: text(r.created_at) }));
}

export async function saveSpend(orgId: string, userId: string, id: string, value: unknown) {
  const input = spendSchema.parse(value);
  if (input.period_end < input.period_start) throw badRequest("crm_spend_period", "The period ends before it starts.");
  const catalog = await readSourceCatalog(orgId);
  if (!catalog.sources.some(s => s.id === input.source_id)) throw badRequest("crm_spend_source", "Choose a source from the catalog.");
  const db = crmViewStore(), time = new Date().toISOString(), spendId = id || `spend_${randomBytes(8).toString("hex")}`;
  await db.prepare(`INSERT INTO crm_source_spend(organization_id,id,source_id,period_start,period_end,amount_cents,note,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(organization_id,id) DO UPDATE SET source_id=excluded.source_id,period_start=excluded.period_start,period_end=excluded.period_end,amount_cents=excluded.amount_cents,note=excluded.note,updated_at=excluded.updated_at`)
    .run(orgId, spendId, input.source_id, input.period_start, input.period_end, input.amount_cents, input.note, userId, time, time);
  return { id: spendId, ...input };
}

export async function deleteSpend(orgId: string, id: string) {
  await crmViewStore().prepare("DELETE FROM crm_source_spend WHERE organization_id=? AND id=?").run(orgId, text(id));
  return { id, deleted: true };
}

/**
 * Spend falling inside [from, to], prorated by days when a period straddles the window,
 * per source. A source's spend also counts for its parents.
 */
/**
 * Spend in a period, prorated by the days it overlaps: `direct` is what was entered on each
 * source, `rolled` adds every source's spend to its parents for a tree.
 */
export async function spendBySource(orgId: string, from: string, to: string) {
  const day = 86_400_000;
  const catalog = withPaths((await readSourceCatalog(orgId)).sources);
  const byId = new Map(catalog.map(s => [s.id, s]));
  const direct = new Map<string, number>(), rolled = new Map<string, number>();
  const start = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`) + day;
  for (const row of await listSpend(orgId, { from, to })) {
    const ps = Date.parse(`${row.period_start}T00:00:00Z`), pe = Date.parse(`${row.period_end}T00:00:00Z`) + day;
    const overlap = Math.max(0, Math.min(pe, end) - Math.max(ps, start));
    if (!overlap || !Number.isFinite(overlap)) continue;
    const share = Math.round(row.amount_cents * overlap / Math.max(day, pe - ps));
    direct.set(row.source_id, (direct.get(row.source_id) || 0) + share);
    let node = byId.get(row.source_id);
    while (node) { rolled.set(node.id, (rolled.get(node.id) || 0) + share); node = node.parent_id ? byId.get(node.parent_id) : undefined; }
  }
  return { direct, rolled };
}

// ---- One source at a time ----------------------------------------------------------------------------------------

/** Everything inside a source, however deep. */
export function inside(sources: LeadSource[], id: string): string[] {
  return sources.filter(s => s.parent_id === id).flatMap(s => [s.id, ...inside(sources, s.id)]);
}

/** Changes the catalog as it is now: two people changing different sources never undo each other. */
const turns = new Map<string, Promise<unknown>>();
async function changeCatalog(orgId: string, change: (sources: LeadSource[]) => LeadSource[]) {
  // One at a time in this process; the revision covers the others.
  const mine = (turns.get(orgId) || Promise.resolve()).catch(() => null).then(() => changeCatalogNow(orgId, change));
  turns.set(orgId, mine);
  try { return await mine; } finally { if (turns.get(orgId) === mine) turns.delete(orgId); }
}
async function changeCatalogNow(orgId: string, change: (sources: LeadSource[]) => LeadSource[]) {
  for (let attempt = 0; ; attempt++) {
    const module = await readBranchModule(orgId, "default", SOURCES_MODULE).catch(error => { if (error instanceof PlatformError && error.statusCode === 404) return null; throw error; });
    const before = normalizeSourceCatalog(module?.data || {});
    const catalog = normalizeSourceCatalog({ sources: change(before.sources.map(s => structuredClone(s))) });
    try { await saveBranchModule(orgId, "default", SOURCES_MODULE, { data: catalog, metadata: { kind: "crm_sources" }, expected_revision: Number(module?.revision || 0) }, { replace: true }); }
    catch (error) { if (error instanceof PlatformError && error.code === "revision_conflict" && attempt < 4) continue; throw error; }
    await (await import("../work/config-versions.js")).recordConfigVersion(orgId, "default", SOURCES_MODULE, { before, after: catalog });
    return { before: before.sources as LeadSource[], sources: catalog.sources as LeadSource[] };
  }
}

/** Adds or changes one source. */
export async function saveSource(orgId: string, value: unknown) {
  const { id: asked, before: place, ...input } = sourceInput.parse(value);
  let id = asked || "";
  const { before, sources } = await changeCatalog(orgId, all => {
    let list = all.slice().sort((a, b) => a.position - b.position);
    const old = list.find(s => s.id === asked);
    if (asked && !old) throw notFound("crm_source_missing", "That source is gone.");
    if (!old) {
      if (!input.label) throw badRequest("crm_source_label", "Give it a name.");
      const base = input.label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "source";
      id = base; for (let n = 2; list.some(s => s.id === id); n++) id = `${base}_${n}`;
      const parent = list.find(s => s.id === input.parent_id);
      list.push({ id, label: input.label, parent_id: input.parent_id || "", channel: input.channel || parent?.channel || "other", rules: input.rules || {}, active: input.active !== false, position: 0 });
    } else list = list.map(s => s.id === asked ? { ...s, ...input } : s);
    if (place !== undefined) {
      const me = list.find(s => s.id === id)!, rest = list.filter(s => s.id !== id), at = place ? rest.findIndex(s => s.id === place) : -1;
      rest.splice(at < 0 ? rest.length : at, 0, me); list = rest;
    }
    return list.map((s, position) => ({ ...s, position }));
  });
  const was = before.find(s => s.id === id), now = sources.find(s => s.id === id)!;
  // "Google leads" are its new campaign's too: a row that names a source and all that was inside it names what comes in.
  if (now.parent_id && now.parent_id !== was?.parent_id) await followParent(orgId, before, id, now.parent_id);
  return { id, sources: withPaths(sources) };
}

async function followParent(orgId: string, before: LeadSource[], id: string, parentId: string) {
  const up: string[] = []; for (let at = parentId; at; at = before.find(s => s.id === at)?.parent_id || "") up.push(at);
  const whole = up.map(one => [one, ...inside(before, one).filter(s => s !== id)]);
  await changeRoutes(orgId, clause => {
    const values = sourceValues(clause);
    return values.length && ["in", "equals"].includes(text(clause.operator)) && !values.includes(id) && whole.some(all => all.every(one => values.includes(one))) ? { ...clause, operator: "in", value: [...values, id] } : clause;
  });
}

const SOURCE_KEY = /(^|\.)source_id$/;
const sourceValues = (clause: JsonObject) => SOURCE_KEY.test(text(clause.field)) ? (Array.isArray(clause.value) ? clause.value : text(clause.value).split(",")).map(text).filter(Boolean) : [];
/** Runs every clause of a stored setting through `change`; the setting comes back as it was when none changed. */
function eachClause(value: unknown, change: (clause: JsonObject) => JsonObject): unknown {
  if (Array.isArray(value)) return value.map(item => eachClause(item, change));
  if (!value || typeof value !== "object") return value;
  const at = value as JsonObject;
  if (typeof at.field === "string" && ("operator" in at || "value" in at)) return change(at);
  return Object.fromEntries(Object.entries(at).map(([key, item]) => [key, eachClause(item, change)]));
}

/** Rewrites the clauses of every branch's intake routing. */
async function changeRoutes(orgId: string, change: (clause: JsonObject) => JsonObject) {
  const { readIntakeRouting, saveIntakeRouting } = await import("../scopes/router.js");
  const { readStructureBranches } = await import("../workforce/organization-structure.js");
  for (const branch of new Set(["default", ...(await readStructureBranches(orgId).catch(() => [])).map(b => text(object(b).id)).filter(Boolean)])) {
    const { revision, updated_at: _updated, ...data } = await readIntakeRouting(orgId, branch);
    const next = eachClause(data, change);
    if (JSON.stringify(next) !== JSON.stringify(data)) await saveIntakeRouting(orgId, branch, { expected_revision: revision, data: next });
  }
}

/**
 * Two sources that are one: the leads, spend, campaigns and matching of `from` become `into`'s, and every row, rule and
 * view that names `from` names `into`.
 */
export async function mergeSources(orgId: string, fromId: string, intoId: string, userId: string) {
  let from!: LeadSource, into!: LeadSource;
  const { sources } = await changeCatalog(orgId, all => {
    from = all.find(s => s.id === fromId)!; into = all.find(s => s.id === intoId)!;
    if (!from || !into || from === into) throw badRequest("crm_source_merge", "Choose two different sources.");
    if (inside(all, fromId).includes(intoId)) throw badRequest("crm_source_merge_inside", `"${into.label}" is inside "${from.label}".`);
    const has = (rules: unknown) => Array.isArray(object(rules).rules) && (object(rules).rules as unknown[]).length > 0;
    const rules = has(into.rules) && has(from.rules) && JSON.stringify(into.rules) !== JSON.stringify(from.rules) ? { match: "any", rules: [into.rules, from.rules] } : has(into.rules) ? into.rules : from.rules;
    return all.filter(s => s.id !== fromId).map(s => ({ ...s, ...(s.id === intoId ? { rules } : {}), ...(s.parent_id === fromId ? { parent_id: intoId } : {}) }));
  });
  const swap = (clause: JsonObject) => { const values = sourceValues(clause); if (!values.includes(fromId)) return clause; const next = [...new Set(values.map(one => one === fromId ? intoId : one))]; return { ...clause, value: Array.isArray(clause.value) && next.length ? next : next.join(",") }; };
  await changeRoutes(orgId, swap);
  const { readAutomationRules, saveAutomationRules } = await import("../work/rules.js"), current = await readAutomationRules(orgId, "default");
  const rules = current.rules.map(rule => { const conditions = eachClause(rule.conditions, swap); return JSON.stringify(conditions) === JSON.stringify(rule.conditions) ? rule : { ...rule, conditions }; });
  if (JSON.stringify(rules) !== JSON.stringify(current.rules)) await saveAutomationRules(orgId, "default", { expected_revision: current.revision, rules }, { authorUserId: userId });
  const db = crmViewStore();
  for (const row of await db.prepare("SELECT id, definition_json FROM crm_views WHERE organization_id=? AND definition_json LIKE ?").all(orgId, `%${fromId}%`)) {
    const next = JSON.stringify(eachClause(JSON.parse(text(row.definition_json) || "{}"), swap));
    if (next !== text(row.definition_json)) await db.prepare("UPDATE crm_views SET definition_json=? WHERE organization_id=? AND id=?").run(next, orgId, text(row.id));
  }
  await db.prepare("UPDATE crm_source_spend SET source_id=? WHERE organization_id=? AND source_id=?").run(intoId, orgId, fromId);
  const { crmProjectDocuments } = await import("./project-source.js"), { updateProjectData } = await import("../platform/project_document_mutation.js");
  const path = withPaths(sources).find(s => s.id === intoId)!;
  let leads = 0;
  for (const project of await crmProjectDocuments(orgId)) {
    if (text(object(object(project.data).lead_source).source_id) !== fromId) continue;
    await updateProjectData(orgId, project.id, data => ({ ...data, lead_source: { ...object(object(data).lead_source), source_id: intoId, source_path: path.path_label, source_channel: path.channel } }));
    leads++;
  }
  return { id: intoId, leads, sources: withPaths(sources) };
}

/** Takes a source out of the catalog. One that leads, spend or a row still name is merged or turned off instead. */
export async function removeSource(orgId: string, id: string) {
  const { crmProjectDocuments } = await import("./project-source.js");
  const { readIntakeRouting } = await import("../scopes/router.js");
  let named = (await crmProjectDocuments(orgId)).some(p => text(object(object(p.data).lead_source).source_id) === id) || (await listSpend(orgId)).some(row => row.source_id === id);
  if (!named) eachClause((await readIntakeRouting(orgId, "default")).rules, clause => { named ||= sourceValues(clause).includes(id); return clause; });
  if (named) throw badRequest("crm_source_in_use", "Leads, spend or a row of Who gets leads name this source. Merge it into another or turn it off.");
  const { sources } = await changeCatalog(orgId, all => { const gone = all.find(s => s.id === id); if (!gone) throw notFound("crm_source_missing", "That source is gone."); return all.filter(s => s.id !== id).map(s => s.parent_id === id ? { ...s, parent_id: gone.parent_id } : s); });
  return { id, sources: withPaths(sources) };
}

/** The catalog with how many leads each source brought (its campaigns' included), and how leads arrived that no source names. */
export async function sourcesWithLeads(orgId: string) {
  const { crmProjectDocuments } = await import("./project-source.js");
  const catalog = withPaths((await readSourceCatalog(orgId)).sources), byId = new Map(catalog.map(s => [s.id, s]));
  const counts = new Map<string, number>(), arrived = new Map<string, number>();
  for (const project of await crmProjectDocuments(orgId)) {
    const lead = object(object(project.data).lead_source), id = text(lead.source_id), kind = text(lead.kind);
    if (!byId.has(id)) { if (kind) arrived.set(kind, (arrived.get(kind) || 0) + 1); continue; }
    for (let at = byId.get(id); at; at = byId.get(at.parent_id)) counts.set(at.id, (counts.get(at.id) || 0) + 1);
  }
  return { sources: catalog.map(s => ({ ...s, leads: counts.get(s.id) || 0 })), arrived: [...arrived].sort((a, b) => b[1] - a[1]).map(([kind, leads]) => ({ kind, leads })) };
}
