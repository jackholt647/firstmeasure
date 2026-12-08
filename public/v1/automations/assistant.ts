// The automations inventory in the shared assistant and the Automations agent (docs/architecture/automations-app.md,
// "Agent tools"). Reading lists every automation in plain English; `automations_describe` writes only the title,
// description and explainer. Changing what an automation does still goes through the existing tools.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { createAgentThread, getAgentsDatabase } from "../agents/storage.js";
import { cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";

/** The Automations app's conversation: `automations:all`, or `automations:<template id>` opened on one pipeline. */
export const AUTOMATIONS_SUBJECT = "automations:";

const PERMISSION = "manage_company_settings";
const inventory = () => import("./inventory.js");
const string = { type: "string" };

export const automationsInstructions = `## Automations

Every automation the company has (pipeline and stage automations, organization rules, contact automations, lead routing, flow outcomes, connection automations) is in one inventory. Each has a short ref such as A-7K3Q: when someone names a ref, it means that inventory entry; read it with automations_get. automations_list finds them (by group, topic, text, or the ones missing a title or description); each entry's "words" are plain English generated from its configuration, always present even when nobody wrote a description. To explain one, use its title and description when it has them and its words and its raw declaration otherwise; never present generated words as something a person wrote.
An automation can be switched on or off with automations_describe's enabled where its kind has a switch. Whenever you create or change an automation, with any tool, ALWAYS give it a short title and a plain-English description for the people who run the business: when it runs, what it does and why. The explainer is a different field, the words customers may see; leave it as it is unless asked. To add or fix a title or description only, use automations_describe with the entry's revision; to change what an automation does, use the tools that own it (scope templates, organization rules, flows, connections).`;

function requireSettings(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("automations_denied", "Automations need company settings access.");
}

/** One private conversation per person (and per pipeline when the app is opened on one), like a flow's. */
export async function ensureAutomationsConversation(ctx: PlatformAuthContext, input: { branch_id?: unknown; template_id?: unknown } = {}) {
  requireSettings(ctx);
  await requireCapability(ctx, "apps.assistant");
  const templateId = cleanText(input.template_id).slice(0, 180);
  const subject = `${AUTOMATIONS_SUBJECT}${templateId || "all"}`;
  return getAgentsDatabase().transaction(async (database) => {
    const existing = await database.prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at LIMIT 1")
      .get("assistant", ctx.orgId, ctx.userId, subject);
    return existing || createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: cleanText(input.branch_id) || ctx.branchId || "default", subject_id: subject,
      title: templateId ? "Automations: one pipeline" : "Automations", created_by_user_id: ctx.userId });
  }, `automations-thread:${ctx.orgId}:${ctx.userId}:${subject}`);
}

/** Prompt context for the Automations app's conversation. Also the access check for its thread. */
export async function automationsConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  if (!subject.startsWith(AUTOMATIONS_SUBJECT)) return "";
  if (!ctx) throw forbidden("automations_user", "Sign in to work on automations.");
  requireSettings(ctx);
  const templateId = subject.slice(AUTOMATIONS_SUBJECT.length);
  return `## Automations app
You are beside the Automations app${templateId && templateId !== "all" ? `, opened on the pipeline ${templateId} (filter automations_list with group "pipeline:${templateId}")` : ""}. It lists every automation by ref. The turn's ui_context says what the person has in front of them: selected_refs are the rows they selected and open_ref the one open in the detail, so "this one", "these" or "it" mean those entries; filters are the list's filters. Read an entry with automations_get before explaining or changing it. The app reloads after you save.`;
}

function auth(run: AgentRun) {
  if (!run.ctx) throw forbidden("automations_user", "A signed-in person is needed to change automations.");
  return run.ctx;
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: PERMISSION,
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) {
      try { return await execute(run, args, key); }
      catch (error) { return toolError(errorMessage(error)); }
    }
  };
}

export const automationsTools: AgentTool[] = [
  tool("automations_list",
    "List the company's automations: ref, title, description, plain-English words, where it lives (group), topic, whether it is on, and what is missing. Only what the company runs is listed: include_inactive adds project scopes turned off or for work the company does not do, and archived or unpublished flows, each with active false and inactive_reason. A description may be the customer-facing explainer (description_source says which). Filter by group (new_leads, pipeline, contacts, organization, flows, connections, or a group id such as pipeline:<template id>), stage (a stage id within a pipeline), topic (messages, tasks, pipeline, notifications, payments, documents, feedback, other), missing (title, description or any) and text.",
    { group: string, stage: string, topic: string, missing: { type: "string", enum: ["title", "description", "any"] }, text: string, include_inactive: { type: "boolean" }, branch_id: string }, [], false,
    async (run, args) => {
      const { readAutomationInventory } = await inventory();
      const result = await readAutomationInventory(run.orgId, cleanText(args.branch_id) || run.branchId || "default", {
        group: cleanText(args.group), stage: cleanText(args.stage), topic: cleanText(args.topic), missing: cleanText(args.missing), text: cleanText(args.text),
        include_inactive: args.include_inactive === true
      });
      return { counts: result.counts, entries: result.entries, ...(result.errors ? { errors: result.errors } : {}) };
    }),
  tool("automations_get",
    "Read one automation by its ref (A-7K3Q): its words, its declaration as stored (raw), each action's catalog entry, input schema and handler file, the trigger event's definition, where it is stored and its revision.",
    { ref: string, branch_id: string }, ["ref"], false,
    async (run, args) => ({ entry: await (await inventory()).readAutomationDetail(run.orgId, cleanText(args.branch_id) || run.branchId || "default", cleanText(args.ref)) })),
  tool("automations_describe",
    "Set an automation's title, description and/or customer-facing explainer, or switch it on or off (enabled), by its ref; nothing else changes. Triggers that move a work item, flow outcomes, lead routing and the routing default have no switch here. Send the revision automations_get or automations_list returned; if it changed meanwhile, read it again. An empty string clears a field.",
    { ref: string, title: string, description: string, explainer: string, enabled: { type: "boolean" }, revision: { type: "number" }, branch_id: string }, ["ref", "revision"], true,
    async (run, args) => {
      const patch: JsonObject = { expected_revision: Number(args.revision) };
      for (const field of ["title", "description", "explainer"]) if (typeof args[field] === "string") patch[field] = args[field];
      if (typeof args.enabled === "boolean") patch.enabled = args.enabled;
      const entry = await (await inventory()).describeAutomation(auth(run), cleanText(args.branch_id) || run.branchId || "default", cleanText(args.ref), patch);
      run.changeLog?.push?.(`Described automation ${entry.ref}.`);
      return { ok: true, entry: { ref: entry.ref, title: entry.title, description: entry.description, description_source: entry.description_source, explainer: entry.explainer, enabled: entry.enabled, revision: entry.revision, words: entry.words } };
    })
];
