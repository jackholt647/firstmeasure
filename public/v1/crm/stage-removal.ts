import { z } from "zod";
import { badRequest, conflict } from "../platform/errors.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import type { JsonObject } from "../platform/storage.js";

// Removing a stage from a pipeline asks what happens to everything that depends on it
// (docs/architecture/crm-overview.md, "Removing a stage"). `stageImpact` lists it; `removeStage` refuses without the
// choices the impact needs (400 `choices_required`, with the impact), then does each choice through the existing
// writers: leads move with the board's own stage move (`setManualPlanStage`, which records project history) or are
// marked lost (`setOpportunityOutcome`); automations and arrows change in the template, saved once through the scope
// template writer; automations in other pipelines through the same writer; intake rules through the routing writer;
// views through the view writer. Funnel steps, scheduled actions, pay rules and pay sheets are warned about, never
// changed and never blocking.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const isStage = (node: JsonObject) => text(node.terminology_key).endsWith("stage");
const OPEN_PLAN = ["pending", "active", "paused"];

export const removalChoicesSchema = z.object({
  leads: z.discriminatedUnion("action", [
    z.object({ action: z.literal("move"), to_stage_id: z.string().trim().min(1).max(200) }).strict(),
    z.object({ action: z.literal("leave") }).strict(),
    z.object({ action: z.literal("lost"), reason: z.string().trim().min(1).max(500) }).strict()
  ]).optional(),
  automations: z.discriminatedUnion("action", [
    z.object({ action: z.literal("move"), to_stage_id: z.string().trim().min(1).max(200) }).strict(),
    z.object({ action: z.literal("delete") }).strict()
  ]).optional(),
  arrows: z.discriminatedUnion("action", [
    z.object({ action: z.literal("reconnect") }).strict(),
    // For each stage that waited for the removed one: what it waits for now ([] = it starts with the pipeline).
    z.object({ action: z.literal("pick"), depends_on: z.record(z.string(), z.array(z.string().trim().min(1).max(200)).max(20)) }).strict()
  ]).default({ action: "reconnect" }),
  inbound: z.discriminatedUnion("action", [
    z.object({ action: z.literal("retarget"), to_stage_id: z.string().trim().min(1).max(200).optional() }).strict(),
    z.object({ action: z.literal("delete") }).strict()
  ]).optional(),
  // Rewrite the stage in views the person may edit (to the stage leads move to, else the inbound target).
  references: z.object({ fix: z.boolean().default(false), to_stage_id: z.string().trim().min(1).max(200).optional() }).strict().optional()
}).strict();
export type RemovalChoices = z.infer<typeof removalChoicesSchema>;

type Path = (string | number)[];
/** Every string in `value` equal to one of `targets`, with its path. */
function find(value: unknown, match: (value: string) => boolean, path: Path = [], out: Path[] = []): Path[] {
  if (typeof value === "string") { if (match(value.trim())) out.push(path); return out; }
  if (Array.isArray(value)) value.forEach((item, index) => find(item, match, [...path, index], out));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) find(item, match, [...path, key], out);
  return out;
}
const at = (root: unknown, path: Path) => path.reduce<unknown>((value, key) => (value as Record<string | number, unknown> | undefined)?.[key as never], root);
function setAt(root: unknown, path: Path, next: unknown) { (at(root, path.slice(0, -1)) as Record<string | number, unknown>)[path.at(-1) as never] = next; }

/** The automation or trigger a path sits in: `[...owner, "automation_bindings", hook, i]` or `[...owner, "external_triggers", i]`. */
function container(path: Path): Path | null {
  for (let i = path.length - 1; i >= 0; i -= 1) {
    if (path[i] === "automation_bindings" && typeof path[i + 2] === "number") return path.slice(0, i + 3);
    if (path[i] === "external_triggers" && typeof path[i + 1] === "number") return path.slice(0, i + 2);
  }
  return null;
}
const describe = (item: JsonObject) => text(item.title) || text(item.automation) || text(item.event) || text(item.id);

function stagesOf(definition: JsonObject) {
  const stages: JsonObject[] = [];
  const visit = (nodes: unknown[], parent: unknown[]) => nodes.forEach((value) => { const node = object(value); if (isStage(node)) stages.push(node); visit(list(node.children), list(node.children)); });
  const roots = list(object(definition.work_plan).root_nodes);
  visit(roots, roots);
  return stages;
}
const idsIn = (node: JsonObject, into = new Set<string>()) => { into.add(text(node.id)); for (const child of list(node.children)) idsIn(object(child), into); return into; };
const deps = (node: JsonObject) => list(node.depends_on).map(text).filter(Boolean);
const bare = (templateId: string, id: string) => text(id).startsWith(`${templateId}:`) ? text(id).slice(templateId.length + 1) : text(id);

/** Where an outside record names this pipeline's stage: `tpl:stage`, or the bare stage id beside the template id. */
function namesStage(value: unknown, templateId: string, stageId: string) {
  const qualified = `${templateId}:${stageId}`;
  if (find(value, (item) => item === qualified).length) return true;
  return JSON.stringify(value ?? "").includes(JSON.stringify(templateId)) && find(value, (item) => item === stageId).length > 0;
}

/** The leads in a stage now: open plans of this template whose stage node is ready or active. */
async function leadsInStage(orgId: string, templateId: string, stageId: string) {
  const { getWorkDatabase } = await import("../work/storage.js");
  return await getWorkDatabase().prepare(`SELECT p.id AS plan_id, p.project_id, p.title, p.sales, n.status FROM work_plans p
    JOIN work_nodes n ON n.plan_id = p.id AND n.template_node_id = ?
    WHERE p.organization_id = ? AND p.template_id = ? AND p.status IN ('pending','active','paused') AND n.status IN ('ready','active')
    ORDER BY p.created_at`).all(stageId, orgId, templateId) as JsonObject[];
}

export async function stageImpact(ctx: PlatformAuthContext, templateId: string, stageValue: string) {
  const orgId = ctx.orgId, stageId = bare(templateId, stageValue);
  const { readScopeTemplate, listScopeTemplates } = await import("../scopes/storage.js");
  const template = object(await readScopeTemplate(orgId, "default", templateId));
  const definition = object(template.definition);
  const stages = stagesOf(definition);
  const stage = stages.find((node) => text(node.id) === stageId);
  if (!stage) throw badRequest("pipeline_stage_not_found", "That stage is no longer in this pipeline. Reload it.");
  const title = (id: string) => text(stages.find((node) => text(node.id) === id)?.title) || id;
  const inside = idsIn(stage);
  const { isSalesTemplate } = await import("../scopes/categories.js");

  const leads = await leadsInStage(orgId, templateId, stageId);
  const bindings = object(stage.automation_bindings);
  const automations = [
    ...Object.entries(bindings).flatMap(([hook, entries]) => list(entries).map((entry) => ({ kind: "automation", hook, id: text(object(entry).id), title: describe(object(entry)), automation: text(object(entry).automation) }))),
    ...list(stage.external_triggers).map((entry) => ({ kind: "trigger", hook: "", id: text(object(entry).id), title: describe(object(entry)), automation: text(object(entry).event) })),
    ...list(stage.timers).map((entry) => ({ kind: "timer", hook: "onTimer", id: text(object(entry).id), title: text(object(entry).id), automation: "" }))
  ];
  const waiting = stages.filter((node) => deps(node).includes(stageId));
  const own = deps(stage);
  const siblings = stages.filter((node) => text(node.id) !== stageId && own.length && deps(node).length === own.length && own.every((dep) => deps(node).includes(dep)));

  // Inbound: what else in this pipeline names the stage or its work (other than the arrows above), then other
  // pipelines' automations that move leads into it, then intake rules that start leads there.
  const pruned = structuredClone(definition);
  for (const node of stagesOf(pruned)) if (deps(node).includes(stageId)) node.depends_on = deps(node).filter((dep) => dep !== stageId);
  const strip = (nodes: unknown[]): unknown[] => nodes.filter((value) => text(object(value).id) !== stageId).map((value) => ({ ...object(value), children: strip(list(object(value).children)) }));
  object(pruned.work_plan).root_nodes = strip(list(object(pruned.work_plan).root_nodes));
  const inbound: JsonObject[] = [];
  const seen = new Set<string>();
  for (const path of find(pruned, (value) => inside.has(value))) {
    const owner = container(path) || path;
    const key = owner.join(".");
    if (seen.has(key)) continue;
    seen.add(key);
    const item = object(at(pruned, owner));
    inbound.push({ where: "this_pipeline", template_id: templateId, path: key, title: container(path) ? describe(item) : `Refers to it at ${key}`, deletable: !!container(path) || path.at(-2) === "depends_on" });
  }
  const others = (await listScopeTemplates(orgId, "default", { include_disabled: true }).catch(() => [])) as JsonObject[];
  for (const other of others) {
    if (text(other.id) === templateId) continue;
    for (const path of find(object(other.definition), (value) => value === stageId || value === `${templateId}:${stageId}`)) {
      const owner = container(path);
      if (!owner) continue;
      const item = object(at(object(other.definition), owner));
      if (!namesStage(item, templateId, stageId)) continue;
      const key = `${text(other.id)}:${owner.join(".")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      inbound.push({ where: "other_pipeline", template_id: text(other.id), template_name: text(other.name), path: owner.join("."), title: describe(item), deletable: true });
    }
  }
  const { readIntakeRouting } = await import("../scopes/router.js");
  const routing = await readIntakeRouting(orgId, "default").catch(() => null);
  for (const rule of (routing?.rules || []) as JsonObject[]) {
    if (text(rule.template_id) === templateId && text(rule.stage_id) === stageId) inbound.push({ where: "intake_rule", rule_id: text(rule.id), title: text(rule.title) || text(rule.id), deletable: true });
  }

  // Other references: warnings; views can be fixed by rewriting the stage id.
  const references: JsonObject[] = [];
  const { listViews } = await import("./views.js");
  for (const view of await listViews(ctx).catch(() => [])) if (namesStage(view.definition, templateId, stageId)) references.push({ kind: "view", id: view.id, name: view.name, fixable: view.editable === true, ...(view.editable ? {} : { note: "Someone else's view: they can change it." }) });
  const { readFunnel } = await import("./funnel.js");
  for (const step of (await readFunnel(orgId).catch(() => ({ milestones: [] }))).milestones as JsonObject[]) if (namesStage(step, templateId, stageId)) references.push({ kind: "funnel_step", id: text(step.id), name: text(step.label) || text(step.id), fixable: false });
  const { crmViewStore } = await import("./views.js");
  const scheduled = await crmViewStore().prepare("SELECT id, label, title, input_json, audience_json FROM schedule_actions WHERE organization_id = ? AND status <> 'deleted'").all(orgId).catch(() => [] as JsonObject[]);
  for (const row of scheduled as JsonObject[]) {
    const value = [JSON.parse(text(row.input_json) || "{}"), JSON.parse(text(row.audience_json) || "{}")];
    if (namesStage(value, templateId, stageId)) references.push({ kind: "scheduled_action", id: text(row.id), name: text(row.title) || text(row.label) || text(row.id), fixable: false });
  }
  const { listPayRules } = await import("../payroll/pay-rules.js");
  for (const rule of await listPayRules(orgId).catch(() => [])) if (namesStage(rule, templateId, stageId)) references.push({ kind: "pay_rule", id: text((rule as unknown as JsonObject).id), name: text((rule as unknown as JsonObject).name) || text((rule as unknown as JsonObject).id), fixable: false });
  const { listPaySheets } = await import("../labor/pay-sheets.js");
  for (const sheet of await listPaySheets(orgId).catch(() => [])) if (namesStage(sheet, templateId, stageId)) references.push({ kind: "pay_sheet", id: sheet.id, name: sheet.name, fixable: false });

  const sales = isSalesTemplate(definition);
  const needs = [...(leads.length ? ["leads"] : []), ...(automations.length ? ["automations"] : []), ...(inbound.length ? ["inbound"] : [])];
  return {
    template_id: templateId, revision: Number(template.version || 0),
    stage: { id: `${templateId}:${stageId}`, stage_id: stageId, title: text(stage.title), work: inside.size - 1 },
    last_stage: stages.length <= 1,
    leads: { count: leads.length, items: leads.slice(0, 50).map((row) => ({ plan_id: text(row.plan_id), project_id: text(row.project_id), title: text(row.title), status: text(row.status) })),
      options: ["move", "leave", ...(sales ? ["lost"] : [])] },
    automations: { count: automations.length, items: automations, options: ["move", "delete"] },
    arrows: {
      into: own.map((id) => ({ stage_id: id, title: title(id) })), out: waiting.map((node) => ({ stage_id: text(node.id), title: text(node.title) })),
      // What `reconnect` (the default) makes each following stage wait for.
      reconnect: waiting.map((node) => ({ stage_id: text(node.id), depends_on: [...new Set([...deps(node).filter((dep) => dep !== stageId), ...own])] })),
      options: ["reconnect", "pick"]
    },
    inbound: { count: inbound.length, items: inbound, options: ["retarget", "delete"] },
    references: { count: references.length, items: references },
    parallel_siblings: siblings.map((node) => ({ stage_id: text(node.id), title: text(node.title), note: "Stays; it no longer runs beside this stage." })),
    needs_choices: needs
  };
}

/** Removes a stage with the person's choices. Throws 400 `choices_required` (with the impact) when one is missing. */
export async function removeStage(ctx: PlatformAuthContext, templateId: string, stageValue: string, input: { expected_revision: number; choices?: unknown; apply_to_instances?: "none" | "open"; removed_work?: "keep" | "skip" }) {
  const orgId = ctx.orgId, stageId = bare(templateId, stageValue);
  const choices = removalChoicesSchema.parse(input.choices ?? {});
  const impact = await stageImpact(ctx, templateId, stageId);
  if (impact.revision !== input.expected_revision) throw conflict("pipeline_changed", "This pipeline changed since it was read. Reload it.", { revision: impact.revision });
  if (impact.last_stage) throw badRequest("pipeline_stage_last", "A pipeline needs at least one stage.");
  const missing = impact.needs_choices.filter((key) => !choices[key as keyof RemovalChoices]);
  if (missing.length) throw badRequest("choices_required", "Choose what happens to what this stage holds before removing it.", { missing, impact });
  if (choices.leads?.action === "lost" && !impact.leads.options.includes("lost")) throw badRequest("choices_lost_not_sales", "Only leads in a sales pipeline can be marked lost.");

  const { readScopeTemplate, saveScopeTemplate } = await import("../scopes/storage.js");
  const template = object(await readScopeTemplate(orgId, "default", templateId));
  const definition = structuredClone(object(template.definition));
  const stages = stagesOf(definition);
  const valid = (id: string | undefined, what: string) => {
    const target = bare(templateId, text(id));
    if (!target || target === stageId || !stages.some((node) => text(node.id) === target)) throw badRequest("choices_stage_invalid", `Pick another stage of this pipeline for ${what}.`);
    return target;
  };
  const leadsTo = choices.leads?.action === "move" ? valid(choices.leads.to_stage_id, "its leads") : "";
  const automationsTo = choices.automations?.action === "move" ? valid(choices.automations.to_stage_id, "its automations") : "";
  const inboundTo = choices.inbound?.action === "retarget" ? valid(choices.inbound.to_stage_id || leadsTo, "automations that move leads into it") : "";
  const stage = stages.find((node) => text(node.id) === stageId)!;
  const inside = idsIn(stage);

  // 1. Automations on the stage: onto the chosen stage (ids kept unique), or gone with it.
  if (automationsTo) {
    const target = stages.find((node) => text(node.id) === automationsTo)!;
    const taken = new Set([...Object.values(object(target.automation_bindings)).flatMap((entries) => list(entries).map((entry) => text(object(entry).id))), ...list(target.external_triggers).map((entry) => text(object(entry).id)), ...list(target.timers).map((entry) => text(object(entry).id))]);
    const unique = (entry: unknown) => { const item = { ...object(entry) }; let id = text(item.id) || "moved"; while (taken.has(id)) id = `${id}_moved`; taken.add(id); item.id = id; return item; };
    const bindings = { ...object(target.automation_bindings) };
    for (const [hook, entries] of Object.entries(object(stage.automation_bindings))) bindings[hook] = [...list(bindings[hook]), ...list(entries).map(unique)];
    if (Object.keys(bindings).length) target.automation_bindings = bindings;
    if (list(stage.external_triggers).length) target.external_triggers = [...list(target.external_triggers), ...list(stage.external_triggers).map(unique)];
    // A moved timer keeps its id: the onTimer bindings that moved with it name it.
    if (list(stage.timers).length) target.timers = [...list(target.timers), ...list(stage.timers).filter((timer) => !list(target.timers).some((own) => text(object(own).id) === text(object(timer).id)))];
  }
  delete stage.automation_bindings; delete stage.external_triggers; delete stage.timers;

  // 2. Inbound in this pipeline: retarget the stage id, or delete the automation (or the arrow) that names it.
  const removeAt: Path[] = [];
  for (const path of find(definition, (value) => inside.has(value))) {
    if (path.length && isInside(definition, path, stageId)) continue;
    const parentKey = path.at(-2);
    if (parentKey === "depends_on" && stages.some((node) => text(node.id) !== stageId && at(definition, path.slice(0, -2)) === node)) continue; // arrows: step 3
    const owner = container(path);
    if (choices.inbound?.action === "retarget" && at(definition, path) === stageId) { setAt(definition, path, inboundTo); continue; }
    if (owner) removeAt.push(owner);
    else if (parentKey === "depends_on") removeAt.push(path);
    else throw conflict("pipeline_stage_in_use", "Something in this pipeline refers to this stage's work. Change it in the scope editor first.", { path: path.join(".") });
  }
  removeIndexed(definition, removeAt);

  // 3. Arrows: reconnect (the edit's own rule), then, if picked, what each following stage waits for.
  const { applyStageEdit } = await import("./pipeline-edit.js");
  const waiting = stages.filter((node) => deps(node).includes(stageId)).map((node) => text(node.id));
  applyStageEdit(definition, { op: "remove", stage_id: stageId });
  if (choices.arrows.action === "pick") {
    const remaining = stagesOf(definition);
    for (const [dependent, picked] of Object.entries(choices.arrows.depends_on)) {
      const node = remaining.find((item) => text(item.id) === bare(templateId, dependent));
      if (!node || !waiting.includes(text(node.id))) throw badRequest("choices_arrows_invalid", "Pick arrows only for the stages that came after the removed one.");
      const next = [...new Set(picked.map((id) => bare(templateId, id)))];
      if (next.some((id) => id === text(node.id) || !remaining.some((item) => text(item.id) === id))) throw badRequest("choices_arrows_invalid", "An arrow must come from another stage of this pipeline.");
      if (next.length) node.depends_on = next; else delete node.depends_on;
    }
    assertAcyclic(remaining);
  }

  const { withChangeSource } = await import("../history/source.js");
  return await withChangeSource({ kind: "person", user_id: ctx.userId, tool: "crm_pipeline" }, async () => {
    // 4. Leads first, on the version they run: moved like a board drag (recorded in project history), or lost.
    const leads = await leadsInStage(orgId, templateId, stageId);
    const leadResults: JsonObject[] = [];
    if (choices.leads?.action === "move") {
      const { setManualPlanStage } = await import("../work/service.js");
      for (const lead of leads) leadResults.push({ plan_id: text(lead.plan_id), project_id: text(lead.project_id), moved_to: leadsTo, ...(await setManualPlanStage(orgId, text(lead.plan_id), leadsTo, { actor_user_id: ctx.userId }).then(() => ({ ok: true }), (error) => ({ ok: false, error: text((error as Error).message) }))) });
    } else if (choices.leads?.action === "lost") {
      const { setOpportunityOutcome } = await import("../work/opportunities.js");
      for (const lead of leads) leadResults.push({ plan_id: text(lead.plan_id), project_id: text(lead.project_id), lost: true, ...(await setOpportunityOutcome(orgId, { plan_id: text(lead.plan_id), outcome: "lost", reason: choices.leads.reason, actor_user_id: ctx.userId }).then(() => ({ ok: true }), (error) => ({ ok: false, error: text((error as Error).message) }))) });
    }

    // 5. The pipeline, once.
    const saved = object(await saveScopeTemplate(orgId, "default", { ...definition, expected_version: input.expected_revision }, { publicationAuthorId: ctx.userId }));
    const revision = Number(saved.version || input.expected_revision + 1);

    // 6. Other pipelines' automations that move leads here, and intake rules that start leads here.
    const outside: JsonObject[] = [];
    const byTemplate = new Map<string, JsonObject[]>();
    for (const item of impact.inbound.items as JsonObject[]) if (item.where === "other_pipeline") byTemplate.set(text(item.template_id), [...(byTemplate.get(text(item.template_id)) || []), item]);
    for (const [otherId, items] of byTemplate) {
      const other = object(await readScopeTemplate(orgId, "default", otherId));
      const otherDefinition = structuredClone(object(other.definition));
      const drop: Path[] = [];
      for (const item of items) {
        const owner = text(item.path).split(".").map((key) => /^\d+$/.test(key) ? Number(key) : key);
        const entry = object(at(otherDefinition, owner));
        if (choices.inbound?.action === "retarget") {
          for (const path of find(entry, (value) => value === stageId)) setAt(entry, path, inboundTo);
          for (const path of find(entry, (value) => value === `${templateId}:${stageId}`)) setAt(entry, path, `${templateId}:${inboundTo}`);
        } else drop.push(owner);
      }
      removeIndexed(otherDefinition, drop);
      const result = object(await saveScopeTemplate(orgId, "default", { ...otherDefinition, expected_version: Number(other.version || 0) }, { publicationAuthorId: ctx.userId }));
      outside.push({ template_id: otherId, revision: Number(result.version || 0), changed: items.length });
    }
    const rules = (impact.inbound.items as JsonObject[]).filter((item) => item.where === "intake_rule").map((item) => text(item.rule_id));
    if (rules.length) {
      const { readIntakeRouting, saveIntakeRouting } = await import("../scopes/router.js");
      const routing = await readIntakeRouting(orgId, "default");
      const { revision: routingRevision, updated_at: _u, ...data } = routing as JsonObject & { revision: number };
      // Delete: the rule stays and its leads start at the beginning of the pipeline.
      const next = (routing.rules as JsonObject[]).map((rule) => !rules.includes(text(rule.id)) ? rule
        : choices.inbound?.action === "retarget" ? { ...rule, stage_id: inboundTo } : (({ stage_id: _s, ...rest }) => rest)(rule));
      await saveIntakeRouting(orgId, "default", { expected_revision: routingRevision, data: { ...data, rules: next } });
      outside.push({ intake_rules: rules });
    }

    // 7. Views the person may edit, when asked.
    const fixed: JsonObject[] = [];
    const viewTo = bare(templateId, text(choices.references?.to_stage_id)) || leadsTo || inboundTo;
    if (choices.references?.fix && viewTo) {
      const { readView, saveView } = await import("./views.js");
      for (const item of (impact.references.items as JsonObject[]).filter((ref) => ref.kind === "view" && ref.fixable)) {
        const view = await readView(ctx, text(item.id));
        const next = structuredClone(view.definition) as unknown as JsonObject;
        for (const path of find(next, (value) => value === `${templateId}:${stageId}`)) setAt(next, path, `${templateId}:${viewTo}`);
        for (const path of find(next, (value) => value === stageId)) setAt(next, path, viewTo);
        await saveView(ctx, view.id, { name: view.name, collection: view.collection, definition: next, visibility: view.visibility, role_ids: view.role_ids, default_role_ids: view.default_role_ids, position: view.position, expected_revision: view.revision });
        fixed.push({ kind: "view", id: view.id });
      }
    }

    // 8. Optionally the new version for the leads already running it, except those left on the old one.
    let instances: unknown;
    if (input.apply_to_instances === "open") {
      const { updateScopeInstances } = await import("../scopes/instances.js");
      const { listPlanRecords } = await import("../work/storage.js");
      const left = new Set(choices.leads?.action === "leave" ? leads.map((lead) => text(lead.plan_id)) : []);
      const planIds = (await listPlanRecords(orgId, {})).filter((plan) => text(plan.template_id) === templateId && OPEN_PLAN.includes(text(plan.status)) && !left.has(text(plan.id))).map((plan) => text(plan.id));
      instances = planIds.length ? await updateScopeInstances(orgId, "default", templateId, { mode: "apply", plan_ids: planIds, removed_work: input.removed_work || (choices.leads?.action === "move" ? "skip" : "keep"), actor_user_id: ctx.userId }) : { results: [] };
    }
    return { ok: true, stage_id: `${templateId}:${stageId}`, revision, leads: leadResults, outside, fixed, warnings: (impact.references.items as JsonObject[]).filter((ref) => !fixed.some((item) => item.id === ref.id)), ...(instances ? { instances } : {}) };
  });
}

/** Whether a path lies inside the stage being removed (its own node, children and bindings go with it). */
function isInside(definition: JsonObject, path: Path, stageId: string) {
  for (let i = 0; i <= path.length; i += 1) { const node = object(at(definition, path.slice(0, i))); if (isStage(node) && text(node.id) === stageId) return true; }
  return false;
}
/** Removes array items by path, later indexes first so earlier paths stay valid. */
function removeIndexed(root: JsonObject, paths: Path[]) {
  const unique = [...new Map(paths.map((path) => [path.join("."), path])).values()].sort((a, b) => Number(b.at(-1)) - Number(a.at(-1)));
  for (const path of unique) { const array = at(root, path.slice(0, -1)); if (Array.isArray(array)) array.splice(Number(path.at(-1)), 1); }
}
function assertAcyclic(stages: JsonObject[]) {
  const byId = new Map(stages.map((node) => [text(node.id), node]));
  const state = new Map<string, number>();
  const visit = (id: string): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) throw badRequest("choices_arrows_cycle", "Those arrows would make the stages wait for each other in a loop.");
    state.set(id, 1);
    for (const dep of deps(byId.get(id) || {})) if (byId.has(dep)) visit(dep);
    state.set(id, 2);
  };
  for (const id of byId.keys()) visit(id);
}
