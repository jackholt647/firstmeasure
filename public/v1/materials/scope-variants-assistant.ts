// Scope-of-work variants in the material calculations editor (GP-298): the assistant's tools for the questions a job is
// asked and the plain-English groups they pick (materials/scope-variants.ts), the editor's tabs, and how the editor is
// opened with a starting configuration and context (launch parameters). Same rules as calculations-assistant.ts: the
// tools are the shared assistant's, under the person's own `manage_company_settings`, and each change is one save of the
// organization's measurement defaults with its revision checked.

import { z, ZodError } from "zod";
import { appendAgentMessage, createAgentThread, getAgentsDatabase } from "../agents/storage.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { parseMeasurementDefaults, readMeasurementDefaults, saveMeasurementDefaults, type MeasurementDefaults } from "./measurement-defaults.js";
import { describeScope, scopeConditionText, scopeFlowDefinition, scopeGroup, scopeGroupSchema, scopeWorkflowSchema } from "./scope-variants.js";

const PERMISSION = "manage_company_settings";
/** The conversation's subject; a launch with a `topic` has its own conversation, `material-calculations:<topic>`. */
const SUBJECT = "material-calculations";
/** The editor's tabs: the lists it can show side by side, and the scope-of-work questions. */
export const CALCULATION_TABS = ["materials", "labor", "equipment", "workflow"] as const;

/**
 * How the editor is opened (GP-298): which lists it shows side by side, which tab it starts on, which groups it brings
 * up, and, for a launch with its own purpose ("we are setting up roof-type variants"), a `topic` with the `context` the
 * assistant starts from and its own `opening` message. An upsell or a setup opens it with these; none are required.
 */
export const calculationsLaunchSchema = z.object({
  lists: z.array(z.enum(CALCULATION_TABS)).min(1).max(4).optional(),
  tab: z.enum(CALCULATION_TABS).optional(),
  groups: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  topic: z.string().trim().regex(/^[a-z][a-z0-9_-]{0,39}$/).optional(),
  context: z.string().trim().max(1000).optional(),
  opening: z.string().trim().max(2000).optional()
}).strict();
export type CalculationsLaunch = z.infer<typeof calculationsLaunchSchema>;
export function parseCalculationsLaunch(value: unknown): CalculationsLaunch { return calculationsLaunchSchema.parse(value ?? {}); }

const FORMAT = `Scope-of-work variants (all optional; none by default):
- workflow: { enabled: true, title: "Scope of work", questions: [{ key: "roof_type", label: "What kind of roof is this?", help?, options: [{ value: "shingles", label: "Shingles" }, { value: "metal", label: "Metal" }, { value: "shake", label: "Shake" }, { value: "tile", label: "Tile" }], default: "shingles" }] }. Keys and values are lowercase letters, digits and _. Up to 8 questions, each with 2 to 12 answers and a default. enabled false asks nothing and every job takes the defaults.
- groups: one per category (the name the lines use as their category): { name: "Shake dry-in", applies_when: "Shake roofs only, instead of Dry-in.", when: [{ question: "roof_type", in: ["shake"] }] }. when: every condition must hold, each { question, in: [answers] } or { question, not_in: [answers] }; empty means every job. A category with no group is on every job.
- Labor items can be put in a category too (material_calculations_labor_group), so labor follows the same answers.
Pattern for roof types: keep Shingles / Dry-in / Accessories for the default answer (tag them not_in the other types they do not fit), and add parallel categories per type (Shake, Shake dry-in, Shake accessories; Metal panels, Metal dry-in...) with in: [that type]. Categories every roof needs (Ventilation, Fasteners, Gutters) usually stay untagged.`;

export const scopeVariantsInstructions = `## Scope-of-work variants (material calculations)
The default material calculations can vary by a few questions asked about each job before its lists are made ("What kind of roof is this? Shingles / metal / shake / tile"). No organization has this until it asks: offer it when the user wants lists to differ by kind of roof or job ("shake roofs need different materials"), never set it up unasked. Categories are tagged in plain English with when they apply; read them with material_calculations_variants_read and use those words, not the names alone, to decide which categories a request is about. material_calculations_workflow_save sets the questions, material_calculations_group_save tags a category, material_calculations_copy_group starts a variant's category from an existing one, and material_calculations_show switches the editor's tab or brings up categories.`;

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("material_calculations_user", "A signed-in user is required to change material calculations.");
  if (!hasPermission(run.ctx, PERMISSION)) throw forbidden("material_calculations_permission", "Changing material calculations needs permission to manage company settings.");
  return run.ctx;
}
const issues = (error: unknown) => error instanceof ZodError ? error.issues.map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`) : [errorMessage(error)];
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What the editor shows for a tab and its groups: the reply's render, which the editor follows (switches tab, scrolls). */
function show(run: AgentRun, view: { tab?: string; groups?: string[]; lists?: string[] }, revision?: number) {
  run.renders.push({ type: "material_calculations_view", ...(view.tab ? { tab: view.tab } : {}), ...(view.groups?.length ? { groups: view.groups } : {}), ...(view.lists?.length ? { lists: view.lists } : {}), ...(revision !== undefined ? { revision } : {}) });
}
/** Saves the defaults with one change, checked against the revision just read. */
async function change(run: AgentRun, edit: (settings: MeasurementDefaults) => { change: string; tab: string; groups?: string[]; keys?: string[] }) {
  const ctx = auth(run);
  const current = await readMeasurementDefaults(ctx.orgId);
  const next = structuredClone(current.settings) as MeasurementDefaults;
  const done = edit(next);
  const saved = await saveMeasurementDefaults(ctx.orgId, { settings: next, expected_revision: current.revision });
  run.changeLog.push(done.change);
  show(run, { tab: done.tab, groups: done.groups }, saved.revision);
  for (const key of done.keys || []) run.renders.push({ type: "material_calculation", key, revision: saved.revision });
  return { ok: true, revision: saved.revision, scope: describeScope(saved.settings) };
}
function tool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return {
    name, description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: PERMISSION,
    ...(effect === "read" ? { publication: { effect: "read" as const } } : {}),
    async execute(run, args, key) {
      try { return await execute(run, args, key); } catch (error) { return toolError(...issues(error)); }
    }
  };
}
/** Every category the lines use, in order, with its group's tags. */
function categories(settings: MeasurementDefaults) {
  const names: string[] = [];
  for (const rule of settings.materials.rules) if (!names.some((name) => same(name, rule.group))) names.push(rule.group);
  for (const entry of settings.labor.items) if (entry.group && !names.some((name) => same(name, entry.group!))) names.push(entry.group);
  for (const group of settings.groups || []) if (!names.some((name) => same(name, group.name))) names.push(group.name);
  return names.map((name) => {
    const group = scopeGroup(settings, name);
    return {
      name, applies_when: group?.applies_when || "", when: (group?.when || []).map((condition) => scopeConditionText(settings, condition)).join("; ") || "every job",
      material_lines: settings.materials.rules.filter((rule) => same(rule.group, name)).map((rule) => rule.label),
      labor_items: settings.labor.items.filter((entry) => entry.group && same(entry.group, name)).map((entry) => entry.item)
    };
  });
}
const slugOf = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(?=[0-9])/, "g_") || "variant";

export const scopeVariantsTools: AgentTool[] = [
  tool("material_calculations_variants_read", "The scope-of-work variants of the default material calculations: the questions a job is asked (or none), every category with its plain-English tag, which answers it needs and the lines in it, and the format. Read before changing them, and to find which categories a request is about (\"how we do shake roofs\").", {}, [], "read", async (run) => {
    const ctx = auth(run);
    const { settings, revision } = await readMeasurementDefaults(ctx.orgId);
    return { revision, set_up: !!settings.workflow, workflow: settings.workflow || null, categories: categories(settings), defaults: describeScope(settings).answers, format: FORMAT };
  }),
  tool("material_calculations_workflow_save", "Set the scope-of-work questions asked about each job before its lists are made, with their answers and defaults: the whole workflow, replacing what is there. Pass \"null\" to remove the questions (every category then applies to every job, so remove the groups' conditions first).", {
    workflow: { type: "string", description: "The whole workflow as a JSON object string, in the format material_calculations_variants_read gives, or \"null\"." }
  }, ["workflow"], "write", async (run, args) => change(run, (settings) => {
    const raw = cleanText(args.workflow);
    if (raw === "null") { delete settings.workflow; return { change: "Removed the scope-of-work questions.", tab: "workflow" }; }
    settings.workflow = scopeWorkflowSchema.parse(parseJsonArg(args.workflow, "workflow"));
    return { change: `Set the scope-of-work questions: ${settings.workflow.questions.map((question) => question.label).join("; ")}.`, tab: "workflow" };
  })),
  tool("material_calculations_group_save", "Tag a category in plain English with when it applies and which answers it needs, adding or replacing its group. Optionally renames the category on every line in it.", {
    group: { type: "string", description: "JSON object string: { name, applies_when, when: [{ question, in | not_in }] }." },
    rename_from: { type: "string", description: "Optional: the category's current name, to rename it to group.name on its lines and labor items." }
  }, ["group"], "write", async (run, args) => change(run, (settings) => {
    const group = scopeGroupSchema.parse(parseJsonArg(args.group, "group")), from = cleanText(args.rename_from) || group.name;
    if (!same(from, group.name)) {
      for (const rule of settings.materials.rules) if (same(rule.group, from)) rule.group = group.name;
      for (const entry of settings.labor.items) if (entry.group && same(entry.group, from)) entry.group = group.name;
    }
    const list = (settings.groups || []).filter((entry) => !same(entry.name, from) && !same(entry.name, group.name));
    const at = (settings.groups || []).findIndex((entry) => same(entry.name, from) || same(entry.name, group.name));
    list.splice(at >= 0 ? at : list.length, 0, group);
    settings.groups = list;
    return { change: `Tagged the category "${group.name}": ${group.applies_when || "every job"}.`, tab: "materials", groups: [group.name] };
  })),
  tool("material_calculations_group_remove", "Remove a category's tag: its lines stay and apply to every job again.", {
    name: { type: "string", description: "The category's name." }
  }, ["name"], "write", async (run, args) => change(run, (settings) => {
    const name = cleanText(args.name);
    if (!scopeGroup(settings, name)) throw new Error(`The category ${name} has no tag.`);
    settings.groups = (settings.groups || []).filter((entry) => !same(entry.name, name));
    if (!settings.groups.length) delete settings.groups;
    return { change: `Removed the tag on "${name}".`, tab: "materials", groups: [name] };
  })),
  tool("material_calculations_copy_group", "Start a variant's category from an existing one: copies every line of a category into a new category (new keys) and tags it, e.g. Dry-in to \"Shake dry-in\" for shake roofs. Then change the copied lines with material_calculations_save_line.", {
    from: { type: "string", description: "The category to copy." },
    group: { type: "string", description: "JSON object string for the new category: { name, applies_when, when: [{ question, in | not_in }] }." }
  }, ["from", "group"], "write", async (run, args) => change(run, (settings) => {
    const from = cleanText(args.from), group = scopeGroupSchema.parse(parseJsonArg(args.group, "group"));
    const source = settings.materials.rules.filter((rule) => same(rule.group, from));
    if (!source.length) throw new Error(`No lines are in the category ${from}.`);
    if (settings.materials.rules.some((rule) => same(rule.group, group.name))) throw new Error(`The category ${group.name} already has lines.`);
    const taken = new Set(settings.materials.rules.map((rule) => rule.key)), renamed = new Map<string, string>();
    for (const rule of source) {
      let key = `${rule.key}_${slugOf(group.name)}`.slice(0, 60), n = 2;
      while (taken.has(key)) key = `${rule.key.slice(0, 50)}_${slugOf(group.name).slice(0, 6)}${n++}`;
      taken.add(key); renamed.set(rule.key, key);
    }
    const copies = source.map((rule) => ({ ...structuredClone(rule), key: renamed.get(rule.key)!, group: group.name, alternatives: rule.alternatives.map((entry) => ({ ...entry, when: { ...entry.when, rule: renamed.get(entry.when.rule) || entry.when.rule } })) }));
    const last = settings.materials.rules.lastIndexOf(source[source.length - 1]!);
    settings.materials.rules.splice(last + 1, 0, ...copies);
    settings.groups = [...(settings.groups || []).filter((entry) => !same(entry.name, group.name)), group];
    parseMeasurementDefaults(settings);
    return { change: `Copied ${source.length} lines from "${from}" into "${group.name}".`, tab: "materials", groups: [group.name], keys: copies.map((rule) => rule.key) };
  })),
  tool("material_calculations_labor_group", "Put labor items in a category so they follow its tag (shake installation only on shake roofs), or out of any category (every job).", {
    items: { type: "array", items: { type: "string" }, description: "Labor work item ids, as material_calculations_variants_read or the labor list gives them." },
    group: { type: "string", description: "The category's name; empty takes them out of any." }
  }, ["items", "group"], "write", async (run, args) => change(run, (settings) => {
    const wanted = new Set((Array.isArray(args.items) ? args.items : []).map(cleanText)), group = cleanText(args.group);
    const found = settings.labor.items.filter((entry) => wanted.has(entry.item));
    if (found.length !== wanted.size) throw new Error(`Not labor items here: ${[...wanted].filter((item) => !found.some((entry) => entry.item === item)).join(", ")}.`);
    for (const entry of found) { if (group) entry.group = group; else delete entry.group; }
    return { change: group ? `Put ${found.length} labor items in "${group}".` : `Took ${found.length} labor items out of their category.`, tab: "labor", ...(group ? { groups: [group] } : {}) };
  })),
  tool("material_calculations_show", "Switch the calculations editor's tab (materials, labor, equipment, or workflow: the scope-of-work questions) and bring up categories, e.g. the categories tagged for shake roofs when the user wants to change how they do shake roofs. Changes nothing.", {
    tab: { type: "string", enum: [...CALCULATION_TABS], description: "The tab to show." },
    groups: { type: "array", items: { type: "string" }, description: "Optional: the categories to bring up, by name." },
    lists: { type: "array", items: { type: "string", enum: [...CALCULATION_TABS] }, description: "Optional: the lists to show side by side." }
  }, ["tab"], "read", async (run, args) => {
    const ctx = auth(run);
    const { settings } = await readMeasurementDefaults(ctx.orgId);
    const tab = z.enum(CALCULATION_TABS).parse(cleanText(args.tab));
    const known = categories(settings).map((entry) => entry.name);
    const groups = (Array.isArray(args.groups) ? args.groups : []).map(cleanText).filter(Boolean);
    const unknown = groups.filter((name) => !known.some((entry) => same(entry, name)));
    if (unknown.length) return toolError(`No category is called ${unknown.join(", ")}. Categories: ${known.join(", ")}.`);
    const lists = (Array.isArray(args.lists) ? args.lists : []).map(cleanText).filter((entry) => (CALCULATION_TABS as readonly string[]).includes(entry));
    show(run, { tab, groups, lists });
    return { ok: true, shown: { tab, groups, lists } };
  }),
  tool("material_calculations_workflow_preview", "The scope-of-work questions as the form a job would be asked, and as a flow-library definition, with which categories each answer turns on. Changes nothing.", {
    answers: { type: "string", description: "Optional JSON object string of answers to try, e.g. {\"roof_type\":\"shake\"}; missing answers are the defaults." }
  }, [], "read", async (run, args) => {
    const ctx = auth(run);
    const { settings } = await readMeasurementDefaults(ctx.orgId);
    if (!settings.workflow) return { set_up: false, note: "No scope-of-work questions are set up; every job uses the default calculations." };
    return { set_up: true, ...describeScope(settings, cleanText(args.answers) ? parseJsonArg(args.answers, "answers") : {}), flow: scopeFlowDefinition(settings) };
  })
];

/** The launch a conversation was opened with, kept on its opening message. */
async function launchOf(ctx: PlatformAuthContext, subject: string) {
  const row = await getAgentsDatabase().prepare(`SELECT m.data_json FROM agent_messages m JOIN agent_threads t ON t.id = m.thread_id
    WHERE t.agent_id='assistant' AND t.organization_id=? AND t.created_by_user_id=? AND t.subject_id=? ORDER BY m.created_at LIMIT 1`).get(ctx.orgId, ctx.userId, subject);
  try { return calculationsLaunchSchema.parse(asObject(JSON.parse(String(asObject(row).data_json || "{}"))).launch ?? {}); } catch { return {}; }
}

/**
 * The conversation a launch opens: the person's own calculations conversation, or with a `topic`, the person's
 * conversation for that topic, opened with the launch's message and keeping its context. `ensureDefault` is the
 * editor's own conversation (calculations-assistant.ts), used when the launch names no topic.
 */
export async function ensureLaunchedCalculationsConversation(ctx: PlatformAuthContext, launch: CalculationsLaunch, ensureDefault: (ctx: PlatformAuthContext) => Promise<JsonObject>, opening: string) {
  if (!launch.topic) return ensureDefault(ctx);
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("material_calculations_permission", "Material calculations need permission to manage company settings.");
  await requireCapability(ctx, "apps.assistant");
  const subject = `${SUBJECT}:${launch.topic}`;
  let created = false;
  const thread = asObject(await getAgentsDatabase().transaction(async (database) => {
    const existing = await database
      .prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at LIMIT 1")
      .get("assistant", ctx.orgId, ctx.userId, subject);
    if (existing) return existing;
    created = true;
    return createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: ctx.branchId || "default", subject_id: subject, title: "Material calculations", created_by_user_id: ctx.userId });
  }, `material-calculations-thread:${ctx.orgId}:${ctx.userId}:${launch.topic}`));
  if (created) await appendAgentMessage("assistant", ctx.orgId, cleanText(thread.id), { role: "assistant", content: launch.opening || opening, data: { source: "material_calculations_opening", launch } });
  return thread;
}

/** Whether a conversation subject is the calculations editor's, its own or a launch's. */
export const isCalculationsSubject = (subject: string) => subject === SUBJECT || subject.startsWith(`${SUBJECT}:`);

/** The assistant's context for a launched conversation: what it was opened for and with which lists. */
export async function calculationsLaunchContext(ctx: PlatformAuthContext, subject: string) {
  if (!subject.startsWith(`${SUBJECT}:`)) return "";
  const launch = await launchOf(ctx, subject);
  const lines = [
    launch.context ? `- What this conversation is for, from whoever opened it: ${launch.context}` : "",
    launch.lists?.length ? `- The editor was opened showing: ${launch.lists.join(", ")}${launch.tab ? `, on ${launch.tab}` : ""}.` : launch.tab ? `- The editor was opened on ${launch.tab}.` : "",
    launch.groups?.length ? `- Categories brought up: ${launch.groups.join(", ")}.` : ""
  ].filter(Boolean);
  return lines.length ? `## How the editor was opened\n${lines.join("\n")}\nStart from this: read what is there (material_calculations_read, material_calculations_variants_read) and carry on with that purpose.` : "";
}
