// Settings › Project Scopes for the assistant and every other program acting as a person (docs/architecture/settings.md):
// what its pages save, as actions. Each one is the page's own writer run as the person, at the version it just read, so a
// change someone else makes in between is refused and not undone. A change names only what changes; a list is replaced
// whole. A scope saved here is for projects that start from now on, as on the page; the running ones keep their version.

import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import type { JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { JsonObject } from "../platform/storage.js";
import { buildScopeArtifactMap } from "./artifacts.js";
import { writeScopeArtifact } from "./artifact-writes.js";
import { INTAKE_CATEGORY, readScopeCategories, SALES_CATEGORY, saveScopeCategories, templateCategoryIds } from "./categories.js";
import { readIntakeRouting, saveIntakeRouting } from "./router.js";
import { listScopeLibrary, listScopeTemplates, patchScopeFlags, readScopeFlagState, readScopeTemplate, saveScopeTemplate } from "./storage.js";

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const array = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(object) : [];
const text = (value: unknown) => String(value ?? "").trim();
const branch = (ctx: PlatformAuthContext) => ctx.branchId || "default";
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const id = z.string().trim().min(1).max(200), ids = z.array(id).max(50), anything = z.record(z.string(), z.unknown());
const scopeId = id.describe("The scope's id, from scopes.settings.read.");
const color = z.string().trim().regex(/^#[0-9a-f]{6}$/i, "Give the color as #rrggbb.");
const icon = z.string().trim().regex(/^fa-[a-z0-9-]+$/, "Give a Font Awesome solid icon, such as fa-house.");
const saved = z.object({ scope_id: z.string(), name: z.string(), version: z.number() });

type Definition<I extends z.ZodTypeAny> = { id: string; description: string; read?: boolean; input: I; output: z.ZodTypeAny; execute: (ctx: PlatformAuthContext, input: z.infer<I>) => Promise<unknown> };
function publish<I extends z.ZodTypeAny>(def: Definition<I>) {
  const person = (ctx: PublicationContext) => { if (!ctx.auth?.userId || ctx.auth.orgId !== ctx.organizationId) throw forbidden("scopes_user_required", "Project scopes are changed by a signed-in person."); return ctx.auth; };
  registerAction({
    id: def.id, version: "1", implementation: backendImplementationDigest(), domain: "scopes", description: def.description,
    inputSchema: json(def.input), outputSchema: json(def.output), effect: def.read ? "read" : "write", idempotency: def.read ? "none" : "required", executionKinds: ["api", "agent"],
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], systemKinds: [], authorize: (ctx) => { person(ctx); } },
    validateInput: (value) => { const parsed = def.input.safeParse(value); if (!parsed.success) throw badRequest("action_input_invalid", parsed.error.issues[0]?.message || "That request is not valid.", { issues: parsed.error.issues }); },
    execute: async (ctx, _target, value) => plain(await def.execute(person(ctx), def.input.parse(value)))
  });
}

/** The scope as it is now; one that was archived is not on the page, so it is not here either. */
async function open(ctx: PlatformAuthContext, scope: string) {
  const template = await readScopeTemplate(ctx.orgId, branch(ctx), scope) as JsonObject;
  if (text(template.status) === "archived") throw notFound("scope_template_not_found", "Scope template was not found.");
  return template;
}
const short = (template: JsonObject) => ({ scope_id: text(template.id), name: text(template.name), version: Number(template.version || 1) });
async function save(ctx: PlatformAuthContext, template: JsonObject, definition: JsonObject) {
  return short(object(await saveScopeTemplate(ctx.orgId, branch(ctx), { ...definition, id: text(template.id), expected_version: Number(template.version || 0) }, { publicationAuthorId: ctx.userId })));
}
async function checkCategories(ctx: PlatformAuthContext, wanted: string[]) {
  const known = (await readScopeCategories(ctx.orgId)).categories.map((one) => one.id), missing = wanted.find((one) => !known.includes(one));
  if (missing) throw badRequest("scope_category_unknown", `There is no scope category ${missing}. scopes.settings.read lists them.`);
  if (wanted.includes(SALES_CATEGORY) && wanted.includes(INTAKE_CATEGORY)) throw badRequest("scope_category_conflict", "A scope is Sales or Intake, not both.");
}
async function checkScope(ctx: PlatformAuthContext, scope: string) {
  const template = await open(ctx, scope);
  if (template.enabled === false) throw badRequest("scope_turned_off", `${text(template.name)} is turned off. Turn it on first with scopes.scope.turn.`);
}
/** The stages of a scope's board: what the columns are. */
const stages = (definition: JsonObject) => array(object(definition.work_plan).root_nodes).flatMap((root) => array(root.children)).filter((node) => text(node.terminology_key).endsWith("stage"));

/** The board a library scope names is itself: the copy's names the copy. */
const renameBoard = (value: unknown, from: string, to: string): unknown => Array.isArray(value) ? value.map((one) => renameBoard(one, from, to))
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, key === "board_id" && one === from ? to : renameBoard(one, from, to)])) : value;
/** What "Start from nothing" makes on the page (libraries/apps/settings/scopes.js). */
const blank = (scope: string, name: string): JsonObject => ({
  schema_version: 1, category_ids: ["production"], description: "", details: "", color: "#2563eb", icon: "fa-diagram-project", proposal: { piece_types: [scope], selectable: true }, fields: [],
  work_plan: { terminology: { phase: "Phase", stage: "Stage", task: "To-do", board: "Board" }, metadata: { board_color: "#2563eb" }, root_nodes: [{ id: `${scope}_phase`, title: name, terminology_key: "work.phase", completion_mode: "all_children", metadata: { color: "#2563eb", board_id: scope },
    children: [{ id: "newly_sold_stage", title: "Newly sold", terminology_key: "work.stage", actionable: true, completion_mode: "manual", metadata: { color: "#2563eb" } }] }] }
});

const routing = (value: JsonObject) => ({
  new_leads_scope_id: value.default_entry === "unscoped" ? "" : text(value.default_template_id), manual_scope_id: text(value.manual_template_id),
  missed_call_new_number: text(object(value.call_leads).unknown_numbers), missed_call_known_contact: text(object(value.call_leads).known_contacts),
  max_open_sales: Number(value.max_open_opportunities || 0), rules_on: value.routing_mode === "formula",
  rules: array(value.rules).map((rule) => ({ id: text(rule.id), title: text(rule.title), on: rule.enabled !== false, match: text(object(rule.formula).match) || "all",
    conditions: array(object(rule.formula).conditions).map((one) => ({ field: text(one.field), operator: text(one.operator) || "equals", value: text(one.value) })), scope_id: rule.entry === "unscoped" ? "" : text(rule.template_id), stage_id: text(rule.stage_id) }))
});
const rule = z.object({
  id: id.optional().describe("Keep a rule's id when changing it; leave it out for a new one."), title: z.string().trim().max(300).optional(), on: z.boolean().default(true),
  match: z.enum(["all", "any"]).default("all"),
  conditions: z.array(z.object({
    field: id.describe("A field of the project: lead_source.kind (web_form, missed_call, manual_lead, live_chat, email_lead, connection_lead, canvassing, publication), lead_source.source_path, lead_source.source_id, address, title, summary, lead_source.received_local.hour or .weekday, or another path."),
    operator: z.enum(["equals", "not_equals", "in", "contains", "is_present", "is_missing"]).default("equals"), value: z.string().trim().max(2000).default("").describe("For in: several, with commas between.")
  }).strict()).min(1).max(20),
  scope_id: z.string().trim().max(200).describe("The scope it starts in, or empty for none yet (a new lead)."), stage_id: z.string().trim().max(200).optional().describe("The stage it enters at; empty is the first.")
}).strict();
const rescheduling = z.object({
  enabled: z.boolean(), min_notice_minutes: z.number().int().min(0).max(525600), booking_horizon_days: z.number().int().min(1).max(365), max_reschedules: z.number().int().min(0).max(20),
  assignment_mode: z.enum(["best_available", "preserve", "customer_choice"]), reschedule_approval: z.enum(["automatic", "required"]), reschedule_customer_notification: z.enum(["none", "sms", "email", "both"]).describe("none leaves it in the customer portal."),
  reschedule_staff_notification: z.boolean(), reschedule_review_todo: z.boolean(), reschedule_review_role_ids: ids
}).partial().strict();

let registered = false;
export function registerScopesPublication() {
  if (registered) return; registered = true;

  publish({
    id: "scopes.settings.read", read: true,
    description: "Read Settings › Project Scopes. Without scope_id: every scope (scope_id, name, description, category_ids, on), the categories, how new projects start (starting) and what a new scope can start from (library). With scope_id: that scope's own settings, its stages and everything it makes (items: to-dos, checklists, documents, events, messages, materials, calls...), each with its item_id, what can be changed on it and its values. Set definition to true for the whole raw definition.",
    input: z.object({ scope_id: scopeId.optional(), definition: z.boolean().optional() }).strict(),
    output: z.object({ scopes: z.array(anything), categories: z.array(anything), starting: anything, library: z.array(anything), scope: anything.optional(), stages: z.array(anything).optional(), items: z.array(anything).optional(), definition: anything.optional() }),
    execute: async (ctx, input) => {
      const [list, categories, start, library] = await Promise.all([
        listScopeTemplates(ctx.orgId, branch(ctx), { include_disabled: true }), readScopeCategories(ctx.orgId), readIntakeRouting(ctx.orgId, branch(ctx)), input.scope_id ? [] : listScopeLibrary(ctx.orgId, branch(ctx))
      ]);
      const out = {
        scopes: list.map((one) => ({ scope_id: one.id, name: one.name, description: one.description, category_ids: templateCategoryIds(one.definition), on: one.enabled !== false, version: one.version })),
        categories: categories.categories.map((one) => ({ id: one.id, label: one.label, built_in: one.builtin })), starting: routing(start as JsonObject),
        library: library.map((one) => ({ library_id: one.id, name: one.name, description: one.description }))
      };
      if (!input.scope_id) return out;
      const template = await open(ctx, input.scope_id), definition = object(template.definition), plan = object(definition.work_plan);
      return { ...out,
        scope: { ...short(template), on: template.enabled !== false, description: template.description, details: template.details, color: template.color, icon: template.icon, category_ids: templateCategoryIds(definition),
          department_ids: Array.isArray(plan.department_ids) ? plan.department_ids : [], new_leads_column: object(plan.metadata).new_leads_column === true, rescheduling: object(definition.customer_scheduling) },
        stages: stages(definition).map((node) => ({ stage_id: node.id, title: node.title, description: node.description, department_ids: Array.isArray(node.department_ids) ? node.department_ids : null })),
        items: buildScopeArtifactMap(definition).artifacts.map((one) => ({ item_id: one.id, type: one.type, title: one.title, when: one.timing, on: one.enabled, can_change: one.editable_fields, values: Object.fromEntries(Object.entries(one.config).filter(([key]) => one.editable_fields.includes(key))), ...(one.edit_targets && one.edit_targets.length > 1 ? { used_at: one.edit_targets.map((use) => ({ usage_id: use.id, where: use.location })) } : {}) })),
        ...(input.definition ? { definition } : {}) };
    }
  });

  publish({
    id: "scopes.scope.save",
    description: "Change one project scope: its name, short description, notes (details), color, icon, categories, departments, whether its board starts with new leads, the departments of one stage, and customers moving their own appointments (rescheduling). Give only what changes. definition with expected_version replaces the whole raw definition and is for someone who asked for exactly that; read it first. New projects use the change; running ones keep theirs.",
    input: z.object({
      scope_id: scopeId, name: z.string().trim().min(1).max(300).optional(), description: z.string().max(5000).optional(), details: z.string().max(20000).optional(), color: color.optional(), icon: icon.optional(),
      category_ids: ids.optional().describe("All of its categories. Sales and Intake cannot be together."), department_ids: ids.optional().describe("All of its departments; an empty list is everyone."), new_leads_column: z.boolean().optional().describe("Sales scopes only."),
      stages: z.array(z.object({ stage_id: id, department_ids: ids.nullable().describe("null is the same as the scope.") }).strict()).max(50).optional(), rescheduling: rescheduling.optional(),
      definition: anything.optional(), expected_version: z.number().int().positive().optional()
    }).strict(),
    output: saved,
    execute: async (ctx, { scope_id: scope, definition: whole, expected_version: version, ...change }) => {
      if (!whole && !Object.values(change).some((one) => one !== undefined)) throw badRequest("scope_change_empty", "Say what to change.");
      const template = await open(ctx, scope);
      if (whole) {
        if (Object.values(change).some((one) => one !== undefined)) throw badRequest("scope_change_mixed", "Change the whole definition or single settings, not both at once.");
        if (!version) throw badRequest("scope_version_required", "Give the version of the definition you read.");
        return save(ctx, { ...template, version }, whole);
      }
      if (change.category_ids) await checkCategories(ctx, change.category_ids);
      const next = plain(object(template.definition)), plan = next.work_plan = object(next.work_plan);
      for (const key of ["name", "description", "details", "color", "icon"] as const) next[key] = change[key] ?? template[key];
      Object.assign(next, { status: template.status || "active", sort_order: Number(template.sort_order || 0) });
      if (change.category_ids) next.category_ids = change.category_ids;
      if (change.department_ids) next.department_ids = plan.department_ids = change.department_ids;
      if (change.new_leads_column !== undefined) {
        if (change.new_leads_column && !templateCategoryIds(next).includes(SALES_CATEGORY)) throw badRequest("scope_not_sales", "Only a Sales scope's board starts with new leads.");
        const metadata = plan.metadata = object(plan.metadata);
        if (change.new_leads_column) metadata.new_leads_column = true; else delete metadata.new_leads_column;
      }
      for (const one of change.stages || []) {
        const node = stages(next).find((stage) => stage.id === one.stage_id);
        if (!node) throw notFound("scope_stage_not_found", `${text(template.name)} has no stage ${one.stage_id}.`);
        if (one.department_ids) node.department_ids = one.department_ids; else delete node.department_ids;
      }
      if (change.rescheduling) next.customer_scheduling = { ...object(next.customer_scheduling), ...change.rescheduling, actions: ["reschedule"] };
      return save(ctx, template, next);
    }
  });

  publish({
    id: "scopes.scope.add",
    description: "Add a project scope, turned on: a copy of one in the library (library_id from scopes.settings.read) or, without one, a scope with one stage to build on. Give it a name of its own.",
    input: z.object({ name: z.string().trim().min(1).max(300), library_id: id.optional(), category_id: id.optional().describe("Without one: the copied scope's own categories, or Production.") }).strict(), output: saved,
    execute: async (ctx, input) => {
      const [list, library] = await Promise.all([listScopeTemplates(ctx.orgId, branch(ctx), { include_disabled: true, include_archived: true }), listScopeLibrary(ctx.orgId, branch(ctx))]);
      if (list.some((one) => text(one.status) !== "archived" && text(one.name).toLowerCase() === input.name.toLowerCase())) throw badRequest("scope_name_taken", `There already is a scope called ${input.name}.`);
      const from = input.library_id ? library.find((one) => one.id === input.library_id) : undefined;
      if (input.library_id && !from) throw notFound("scope_library_not_found", "The library has no such scope. scopes.settings.read lists what it has.");
      if (input.category_id) await checkCategories(ctx, [input.category_id]);
      const taken = new Set([...list, ...library].map((one) => text(one.id))), base = input.name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 150) || "project_scope";
      let scope = base; for (let next = 2; taken.has(scope); next += 1) scope = `${base}_${next}`;
      const next = from ? renameBoard(plain(object(from.definition)), text(from.id), scope) as JsonObject : blank(scope, input.name);
      Object.assign(next, { id: scope, name: input.name, status: "active", ...(input.category_id ? { category_ids: [input.category_id] } : {}), work_plan: { ...object(next.work_plan), title: input.name },
        metadata: { ...object(next.metadata), preset: false, created_in: "assistant", ...(from ? { based_on_preset: from.id, library_template_id: from.id } : { scratch: true }) } });
      delete next.expected_version;
      return short(object(await saveScopeTemplate(ctx.orgId, branch(ctx), next, { publicationAuthorId: ctx.userId })));
    }
  });

  publish({
    id: "scopes.scope.turn", description: "Turn a project scope on or off for new projects. The one new leads start in stays on: choose another with scopes.starting.save first.",
    input: z.object({ scope_id: scopeId, on: z.boolean() }).strict(), output: z.object({ scope_id: z.string(), on: z.boolean() }),
    execute: async (ctx, input) => {
      await open(ctx, input.scope_id);
      const start = await readIntakeRouting(ctx.orgId, branch(ctx));
      if (!input.on && start.default_entry !== "unscoped" && start.default_template_id === input.scope_id) throw badRequest("scope_starts_leads", "New leads start in this scope. Choose another one for them first.");
      const now = await readScopeFlagState(ctx.orgId, branch(ctx));
      await patchScopeFlags(ctx.orgId, { expected_revision: now.revision, flags: { [input.scope_id]: input.on } }, branch(ctx));
      return input;
    }
  });

  publish({
    id: "scopes.item.save",
    description: `Change one thing a project scope makes, or add one. To change: item_id from scopes.settings.read and only the fields it says can_change. To add: type (todos, checklists, documents, events, notifications, communications, calls or transitions), its fields in changes (title and message for a to-do, title and items for a checklist, template_id for a document or a scope to start, event_type_default_id for an event, title and body for a notification) and when: the whole scope or one stage or step, when it starts, is done or can be started.`,
    input: z.object({
      scope_id: scopeId, item_id: z.string().trim().min(1).max(1000).optional(), usage_id: z.string().trim().min(1).max(1000).optional().describe("Which use, where the item has used_at."), type: z.enum(["todos", "checklists", "documents", "events", "notifications", "communications", "calls", "transitions"]).optional(), changes: anything,
      when: z.object({ at: id.default("plan").describe("plan for the whole scope, or a stage or step id."), it: z.enum(["starts", "is_done", "can_start"]).default("starts") }).strict().optional()
    }).strict(),
    output: saved.extend({ item_id: z.string() }),
    execute: async (ctx, input) => {
      if (!input.item_id === !input.type) throw badRequest("scope_item_choice", "Give item_id to change an item, or type to add one.");
      const template = await open(ctx, input.scope_id), when = input.when || { at: "plan", it: "starts" as const };
      const out = await writeScopeArtifact(ctx.orgId, branch(ctx), input.scope_id, { expected_version: Number(template.version), artifact_id: input.item_id, usage_id: input.usage_id, type: input.type, changes: input.changes as JsonObject,
        trigger: { node_id: when.at, hook: { starts: "onStarted", is_done: "onCompleted", can_start: "onReady" }[when.it], conditions: {} } }, ctx.userId);
      return { ...short(object(out.template)), item_id: text(out.artifact_id) || text(input.item_id) };
    }
  });

  publish({
    id: "scopes.starting.save",
    description: "Change how new projects start: the scope new leads start in (empty for none yet: they stay new leads), the scope chosen for a project made by hand, whether a missed call or voicemail becomes a lead, how many open sales a project may have (0 is no limit), and the rules that start some leads somewhere else. Give only what changes; rules is the whole list, first match wins.",
    input: z.object({
      new_leads_scope_id: z.string().trim().max(200).optional(), manual_scope_id: id.optional(), missed_call_new_number: z.enum(["new_lead", "log"]).optional(), missed_call_known_contact: z.enum(["new_lead", "log"]).optional(),
      max_open_sales: z.number().int().min(0).max(999).optional(), rules_on: z.boolean().optional(), rules: z.array(rule).max(100).optional()
    }).strict(),
    output: anything,
    execute: async (ctx, input) => {
      if (!Object.values(input).some((one) => one !== undefined)) throw badRequest("scope_change_empty", "Say what to change.");
      const { revision, updated_at: _at, ...now } = await readIntakeRouting(ctx.orgId, branch(ctx)) as JsonObject, old = array(now.rules);
      // Only what is being chosen has to be on: a rule left as it was may name a scope that is off by now.
      const chosen = [input.new_leads_scope_id, input.manual_scope_id, ...(input.rules || []).filter((one) => old.find((was) => was.id === one.id)?.template_id !== one.scope_id).map((one) => one.scope_id)];
      for (const scope of new Set(chosen.filter(Boolean) as string[])) await checkScope(ctx, scope);
      for (const one of input.rules || []) if (one.scope_id && one.stage_id && !stages(object((await open(ctx, one.scope_id)).definition)).some((stage) => stage.id === one.stage_id)) throw notFound("scope_stage_not_found", `${one.scope_id} has no stage ${one.stage_id}.`);
      const next = await saveIntakeRouting(ctx.orgId, branch(ctx), { expected_revision: revision, data: { ...now,
        ...(input.new_leads_scope_id !== undefined ? input.new_leads_scope_id ? { default_entry: "scope", default_template_id: input.new_leads_scope_id } : { default_entry: "unscoped" } : {}),
        ...(input.manual_scope_id ? { manual_template_id: input.manual_scope_id } : {}),
        call_leads: { ...object(now.call_leads), ...(input.missed_call_new_number ? { unknown_numbers: input.missed_call_new_number } : {}), ...(input.missed_call_known_contact ? { known_contacts: input.missed_call_known_contact } : {}) },
        ...(input.max_open_sales !== undefined ? { max_open_opportunities: input.max_open_sales } : {}), ...(input.rules_on !== undefined ? { routing_mode: input.rules_on ? "formula" : "default" } : {}),
        ...(input.rules ? { rules: input.rules.map((one, index) => ({ ...(old.find((was) => was.id === one.id) || {}), id: one.id || `intake_rule_${Date.now().toString(36)}_${index}`, title: one.title || "", enabled: one.on, entry: one.scope_id ? "scope" : "unscoped", template_id: one.scope_id, stage_id: one.stage_id || "",
          formula: { match: one.match, conditions: one.conditions.map((condition, place) => ({ id: `condition_${place + 1}`, ...condition })) } })) } : {}) } });
      return routing(next as JsonObject);
    }
  });

  publish({
    id: "scopes.categories.save", description: "Save the categories project scopes are grouped by: the whole list, in order. Keep a category's id when renaming it and leave the id out for a new one. Sales and Intake are built in: they can be renamed and always stay. One that scopes are still in cannot be left out.",
    input: z.object({ categories: z.array(z.object({ id: id.optional(), label: z.string().trim().min(1).max(80) }).strict()).min(1).max(100) }).strict(), output: z.object({ categories: z.array(anything) }),
    execute: async (ctx, input) => {
      const now = (await readScopeCategories(ctx.orgId)).categories, kept = new Set(input.categories.map((one) => one.id));
      const used = (await listScopeTemplates(ctx.orgId, branch(ctx), { include_disabled: true })).flatMap((one) => templateCategoryIds(one.definition));
      const lost = now.find((one) => !one.builtin && !kept.has(one.id) && used.includes(one.id));
      if (lost) throw badRequest("scope_category_used", `Scopes are in ${lost.label}. Move them to another category first.`);
      const taken = new Set([...now.map((one) => one.id), ...kept]);
      const named = (label: string) => { const base = label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "category"; let next = base; for (let n = 2; taken.has(next); n += 1) next = `${base}_${n}`; taken.add(next); return next; };
      const next = await saveScopeCategories(ctx.orgId, { categories: input.categories.map((one) => ({ id: one.id || named(one.label), label: one.label, ...(now.find((was) => was.id === one.id)?.enabled === false ? { enabled: false } : {}) })) });
      return { categories: next.categories.map((one) => ({ id: one.id, label: one.label, built_in: one.builtin })) };
    }
  });
}
