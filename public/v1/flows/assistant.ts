// Flows in the shared FirstMate assistant (docs/architecture/flows.md, docs/architecture/global-assistant.md).
//
// There is no flows agent. The global assistant gets these tools, so "add a question about the roof's age to my new
// lead script" works from the dock, a side chat or a flow editor. An editor's chat column is the same assistant in a
// private conversation whose subject is the flow (`flow:<id>`), which adds the flow as context and says the editor is
// already showing it.

import { createAgentThread, getAgentsDatabase } from "../agents/storage.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { flowDefinitionSchema } from "./contracts.js";
import { authoringInstructions, authoringTools } from "./authoring.js";
import { describeBlockKinds } from "./blocks/index.js";
import { canEditFlows, flowActions, listFlows, readFlow, saveFlow } from "./service.js";
import { flowStyles } from "./styles.js";

const SUBJECT = "flow:";

/**
 * The flow format for the model. The parts that change with the code (block kinds and their fields, styles and their
 * parameters, automations) come from the registries each time, so the guide is never stale; this text is only the
 * frame around them.
 */
const GUIDE = `A flow is steps a person goes through to say, ask and do things, with branches. One runtime plays every flow; how it looks is a style.
Definition (schema_version 2): { schema_version: 2, name, description, icon: "fa-...", color, kind: "workflow"|"call" (call: a call script the call surface may play), audience: "staff", style?: { id, params }, start: <step id>, steps, outcomes, reads? }.
- steps: [{ id, title, subtitle?, icon?, when?, blocks, next }]. next: a step id, null (the flow ends there; an outcome block or the choice decides how), or { branches: [{ when, to }], otherwise }. to may be "$finish".
- when (a step, a block, a branch) is the one condition contract: { "answers.roof_age": ["10_20", "20_plus"] } (a list is any of), or { match: "all"|"any", rules: [{ field, operator, value }] }. Fields read answers.<key>, project.<field>, contact.<field>, reads.<name>, user.*, organization.*.
- Every block has an id unique in its step and a kind from block_kinds (call flows_guide with kind for one kind's full fields). Blocks never draw navigation: Back, Next and the step display belong to the style.
- Blocks that collect an answer store it under key (lowercase snake_case, unique in the flow); saves_to writes it to contact.<field|cf.path> or project.<field|cf.path> when the step is left.
- Effects (records, actions, outcome effects) run when their step is left, once per input. In a test run every effect is a dry run: the person sees what would happen and nothing is written.
- Templates in text: {{contact.first_name}}, {{answers.<key>}}, {{user.first_name}}, {{organization.name}}, {{project.title}}.
- outcomes: [{ id, label, color, effects: [{ automation, input }] }]; scopes.activateTemplate.v1 { template_id } starts a board, sales.markLost.v1 { reason } marks a lead lost.
- Where it is opened is NOT in the definition: it is a button in a slot (slots_list, slots_draft_item). Never use entry.new_menu: the New menu is a slot too.
Keep step ids, block ids and answer keys stable when editing; add new ones for new things. Prefer short steps: a few lines and one or two inputs each.`;

function guide(kind?: string) {
  const kinds = describeBlockKinds({ audience: "staff" }).filter((entry) => !entry.document_only);
  if (kind) {
    const found = kinds.find((entry) => entry.kind === kind);
    return found ? { kind: found } : { error: `There is no block kind ${kind}.`, kinds: kinds.map((entry) => entry.kind) };
  }
  const fieldNames = (fields: unknown) => Object.keys(((fields as { properties?: Record<string, unknown> })?.properties) || {});
  return {
    guide: GUIDE,
    block_kinds: kinds.map((entry) => ({ kind: entry.kind, title: entry.title, description: entry.description, collects: entry.collects, effects: entry.effects, fields: fieldNames(entry.fields), ...(entry.capability ? { capability: entry.capability } : {}) })),
    styles: flowStyles().map((style) => ({ id: style.id, label: style.label?.[1] || style.id, surfaces: style.offers?.surfaces,
      params: (style.params || []).map((param) => ({ key: param.key, type: param.type, ...(param.options ? { options: param.options.map((option) => option.value) } : {}), default: param.default })) })),
    automations: flowActions().map((action) => ({ automation: action.id, title: action.title, description: action.description }))
  };
}

export const flowsInstructions = `## Flows (call scripts and workflows)
A flow is any step-by-step thing people go through: a call script, a workflow, closeout, a setup. Use flows_list to find one and flows_get to read it; call flows_guide before your first edit (it lists today's block kinds and styles). Always submit the COMPLETE definition built from the current one, keeping existing ids and answer keys.
New flows, and any change the person has not tried yet, go into test mode with flows_save_draft (see "Building a workflow and its button"). flows_save publishes at once (new runs use it; started runs keep their version): use it only when the person asks to change a live flow directly. Describe changes in plain language, never as JSON or ids.
${authoringInstructions}`;

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("flows_user", "A signed-in user is required to work with flows.");
  return run.ctx;
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name, description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: "manage_company_settings|manage_communications",
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) {
      try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}
const string = { type: "string" };

export const flowsTools: AgentTool[] = [
  tool("flows_list", "List this company's flows (call scripts and workflows) with their kind, newest version and published version (0: never published, only a test draft plays it).", {}, [], false, async (run) => ({
    flows: (await listFlows(auth(run))).map((flow) => ({ flow_id: flow.id, name: flow.name, kind: flow.kind, description: flow.description, version: flow.latest_version, published_version: flow.published_version }))
  })),
  tool("flows_guide", "The flow definition format, today's block kinds (with kind: one kind's full fields), styles and their parameters, and the automations an action block or outcome may run. Call before building or editing a flow.", { kind: { type: "string", description: "Optional: one block kind for its full field schema." } }, [], false, async (_run, args) => guide(cleanText(args.kind) || undefined) as unknown as JsonObject),
  tool("flows_get", "Read one flow: its newest definition and version.", { flow_id: string }, ["flow_id"], false, async (run, args) => {
    const flow = await readFlow(auth(run).orgId, cleanText(args.flow_id), { latest: true });
    return { flow_id: flow.id, name: flow.name, kind: flow.kind, version: flow.version, definition: flow.definition };
  }),
  tool("flows_save", "Validate, save AND PUBLISH a COMPLETE replacement definition for a live flow: new runs use it at once. Only when the person asked to change the live flow directly; otherwise use flows_save_draft (test mode). Start from flows_get and submit the whole definition, never a fragment. Returns validation errors to fix.", { flow_id: string, definition: { type: "string", description: "The full flow definition as a JSON string." }, change_note: { type: "string", description: "One plain-language sentence describing the change." } }, ["flow_id", "definition"], true, async (run, args) => {
    const ctx = auth(run);
    if (!canEditFlows(ctx)) return toolError("Editing flows needs company settings or communications access.");
    const parsed = flowDefinitionSchema.safeParse(parseJsonArg(args.definition, "definition"));
    if (!parsed.success) return { ok: false, errors: parsed.error.issues.slice(0, 14).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`) };
    const id = cleanText(args.flow_id);
    const current = await readFlow(ctx.orgId, id, { latest: true }).catch(() => null);
    const saved = await saveFlow(ctx, { id, definition: parsed.data, newFlowStyle: true, ...(current && current.version ? { expected_version: current.version } : {}) });
    run.changeLog.push(cleanText(args.change_note) || `Updated the flow "${saved.name}".`);
    return { ok: true, flow_id: saved.id, version: saved.version };
  }),
  ...authoringTools,
  playFlowTool()
];

/** Answers asked for ahead: plain values by answer key, bounded like a widget selection. */
function playAnswers(value: unknown): JsonObject | string {
  if (value === undefined || value === null) return {};
  const answers = typeof value === "string" ? parseJsonArg(value, "answers") : value;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return "answers is an object of answer keys and plain values.";
  const entries = Object.entries(answers as JsonObject);
  if (entries.length > 40) return "Fill in at most 40 answers.";
  for (const [key, item] of entries) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) return `"${key}" is not an answer key (lowercase snake_case).`;
    if (!["string", "number", "boolean"].includes(typeof item) || (typeof item === "string" && (item.length > 512 || /[<>]/.test(item))) || (typeof item === "number" && !Number.isFinite(item))) return `The answer for "${key}" must be a short plain value.`;
  }
  return answers as JsonObject;
}

/**
 * flows_play: plays any flow this person may play, with answers filled in, inline in the chat or as its own window
 * (docs/architecture/flows.md, "Playing a flow from the assistant"). It shows the flow.play widget; nothing is saved
 * or booked by playing: the person finishes the flow themselves, and what they choose comes back as that widget's
 * selection (platform_visible_widgets), confirmed when they finish.
 */
function playFlowTool(): AgentTool {
  return {
    name: "flows_play",
    description: "Play a flow for the person, with answers filled in: the New appointment pop-up (flow_id appointment_new; answers: type (an id from appointment-booking.types), project (a project id), date (YYYY-MM-DD), time (HH:MM), duration_minutes), an appointment's editor (flow_id schedule_event with event_id, plus project_id for a project's appointment), or any workflow they may run (answers by the flow's answer keys, see flows_get). display inline puts it in the chat, window opens it as it opens in the app; a flow its app plays in its own window (New appointment, the appointment editor) always opens as that window. Playing books, saves or sends nothing: the person checks it and confirms. Then end your turn; what they pick comes back through platform_visible_widgets (widget flow.play), and when they finish you get a message.",
    parameters: { type: "object", properties: {
      flow_id: { type: "string", description: "The flow to play: appointment_new, schedule_event, or a flow id from flows_list." },
      display: { type: "string", enum: ["inline", "window"], description: "inline: in the chat; window: its own window (default)." },
      project_id: { type: "string", description: "The project the flow is about, when there is one." },
      event_id: { type: "string", description: "The appointment to open (schedule_event)." },
      answers: { type: "object", description: "Answers filled in ahead, by answer key: plain strings, numbers or booleans." }
    }, required: ["flow_id"], additionalProperties: false },
    gate: (run: AgentRun) => run.ctx ? true : "Playing a flow needs a signed-in person looking at the screen.",
    async execute(run, args) {
      try {
        const ctx = auth(run);
        const flowId = cleanText(args.flow_id), projectId = cleanText(args.project_id), eventId = cleanText(args.event_id);
        const answers = playAnswers(args.answers);
        if (typeof answers === "string") return toolError(answers);
        const { readPlayableFlow } = await import("./publication.js");
        const playable = await readPlayableFlow(ctx, flowId, projectId);
        if (flowId === "schedule_event" && !eventId) return toolError("Name the appointment to open with event_id.");
        const display = playable.window ? "window" : cleanText(args.display) === "inline" ? "inline" : "window";
        const config: JsonObject = { flow_id: flowId, display, ...(projectId ? { project_id: projectId } : {}), ...(eventId ? { event_id: eventId } : {}),
          ...(Object.keys(answers).length ? { answers } : {}), requested_at: new Date().toISOString() };
        const { authorizePanelWidget } = await import("../agents/platform_tools.js");
        const { MAX_PANELS_PER_TURN, panelEnvelope, panelsFrom } = await import("../agents/panels.js");
        const widget = await authorizePanelWidget(run, { id: "flow.play", version: "1", target: { scope: "organization", organizationId: ctx.orgId }, config });
        if (panelsFrom(run.renders).length >= MAX_PANELS_PER_TURN) return toolError("Display at most four panels per response.");
        const panel = panelEnvelope({ title: playable.name }, [{ ...widget, title: playable.name }]);
        run.renders.push(panel);
        return { ok: true, status: "presentation_requested", flow_id: flowId, name: playable.name, display, panel_id: panel.id,
          message: `${playable.name} is open for the person${display === "inline" ? " in the chat" : " in its own window"}, filled in as asked. Nothing is ${playable.window ? "booked or saved" : "saved"} until they finish it themselves.` };
      } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}

/** One private assistant conversation per user and flow, like the form editor's. */
export async function ensureFlowConversation(ctx: PlatformAuthContext, flowId: string) {
  if (!canEditFlows(ctx)) throw forbidden("flows_edit_denied", "Editing flows needs company settings or communications access.");
  await requireCapability(ctx, "apps.assistant");
  const flow = await readFlow(ctx.orgId, flowId, { latest: true });
  const subject = `${SUBJECT}${flow.id}`;
  return getAgentsDatabase().transaction(async (database) => {
    const existing = await database.prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at LIMIT 1")
      .get("assistant", ctx.orgId, ctx.userId, subject);
    return existing || createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: ctx.branchId || "default", subject_id: subject, title: `Flow: ${flow.name}`.slice(0, 80), created_by_user_id: ctx.userId });
  }, `flow-thread:${ctx.orgId}:${ctx.userId}:${flow.id}`);
}

/** Prompt context for a flow conversation. Also the access check for its thread. */
export async function flowConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  if (!subject.startsWith(SUBJECT)) return "";
  if (!ctx) throw forbidden("flows_user", "Sign in to work on this flow.");
  if (!canEditFlows(ctx)) throw forbidden("flows_edit_denied", "Editing flows needs company settings or communications access.");
  const flow = await readFlow(ctx.orgId, subject.slice(SUBJECT.length), { latest: true });
  return `## Flow editor
You are beside the flow editor, in a private conversation about the ${flow.kind === "call" ? "call script" : "workflow"} "${flow.name}" (flow_id ${flow.id}, version ${flow.version}). Requests here are about this flow unless the user says otherwise. The editor shows it beside this conversation and reloads it after you save. Read it with flows_get before editing; the user may have edited it by hand since your last turn.`;
}
