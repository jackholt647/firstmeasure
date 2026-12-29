import { z } from "zod";
import { AUDIENCES, blockKind, blockUnion } from "./blocks/index.js";
import { ASK_INPUTS, BUTTONS, type AskBlock, type ButtonsBlock, type ChoiceBlock, type GroupBlock, type NoteBlock, type OutcomeBlock, type SayBlock } from "./blocks/core.js";
import type { ContactBlock, ProjectBlock } from "./blocks/records.js";
import type { ActionBlock } from "./blocks/actions.js";
import type { WidgetBlock } from "./blocks/widget.js";
import type { CheckBlock } from "./blocks/check.js";
import { SAVES_TO, conditions, id, label } from "./blocks/registry.js";
import { decodeFlow } from "./decode/index.js";
import { DOCUMENT_BLOCK_KINDS, fillsIssues } from "./blocks/documents.js";

/**
 * Flows, schema version 2 (docs/architecture/flows.md, "The definition"): one definition for call scripts, workflows,
 * and (later phases) closeout, setups, forms and document workflows. A flow is steps of blocks; a run plays it one step
 * at a time on the server. Capability is a block kind (`blocks/`), never a mode: `kind` only says whether a call may
 * play it. How it looks is a style (`styles.ts`). A stored v1 flow is read through the `flow@1` decoder (`decode/`)
 * and is never rewritten.
 */
export { ASK_INPUTS, BUTTONS, SAVES_TO };
/** `agentic` (GP-317): the agent plays it in a workspace (`agent` below); its steps are what the agent works through. */
export const FLOW_KINDS = ["call", "workflow", "agentic"] as const;
export const FLOW_AUDIENCES = AUDIENCES;
/** Where a player is hosted. A surface picks a style unless the flow or the instance says otherwise. */
export const FLOW_SURFACES = ["modal", "panel", "call", "preview", "page", "setup", "document"] as const;
export type FlowSurface = (typeof FLOW_SURFACES)[number];

export type FlowBlock = SayBlock | NoteBlock | AskBlock | ChoiceBlock | ButtonsBlock | OutcomeBlock | GroupBlock | ContactBlock | ProjectBlock | ActionBlock | WidgetBlock | CheckBlock;
export const blockSchema = blockUnion() as unknown as z.ZodType<FlowBlock, z.ZodTypeDef, unknown>;

const styleId = z.string().trim().min(1).max(60).regex(/^[a-z][a-z0-9_]*$/, "A style id is lowercase letters, numbers and underscores.");
const styleParams = z.record(z.unknown()).default({});
/** A style and its parameters; `surfaces` overrides them on one surface (decision 16: per flow, a surface may override). */
export const styleRefSchema = z.object({
  id: styleId,
  params: styleParams,
  surfaces: z.record(z.enum(FLOW_SURFACES), z.object({ id: styleId.optional(), params: styleParams }).strict()).optional()
}).strict();
export type StyleRef = z.infer<typeof styleRefSchema>;

const finish = z.literal("$finish");
const next = z.union([id, z.null(), z.object({ branches: z.array(z.object({ when: conditions, to: z.union([id, finish]) }).strict()).max(20),
  otherwise: z.union([id, finish]).nullable().default(null) }).strict()]);
/**
 * A reply an agentic step offers (GP-356): a tap says `label`; `say` is the agent's answer, `open` a widget it shows and
 * `next` goes on to the next step. A reply with none of them is the model's to answer.
 */
const agenticReply = z.object({ label: z.string().trim().min(1).max(60), say: z.array(z.string().trim().max(1000)).max(4).optional(), open: id.optional(), next: z.boolean().optional() }).strict();
export const stepSchema = z.object({
  id, title: label(300),
  subtitle: z.string().trim().max(1200).optional(),
  /** Who may play this step; default: the flow's audience. */
  audience: z.array(z.enum(AUDIENCES)).min(1).max(3).optional(),
  /** A step whose `when` is false is skipped: the run goes on to where it would have gone next. */
  when: conditions.optional(),
  /** A document flow: a document model expression; the step is skipped while it is not truthy (as `when`). */
  when_expr: z.string().trim().max(2000).optional(),
  /**
   * What a style reads about the step beyond its blocks, as data (a decoded document workflow step's own settings:
   * its description, preview, navigation title, document audiences). Runs never read it.
   */
  presentation: z.record(z.unknown()).optional(),
  blocks: z.array(blockSchema).max(60).default([]),
  /**
   * Lines a style with room for an agent speaks on entering the step (setups); ignored elsewhere. In an agentic flow
   * (GP-317): what the agent is told about this step (`instructions`) and the widgets it uses for it (`widgets`, ids of
   * the flow's `agent.widgets`).
   */
  agent: z.object({ say: z.array(z.string().trim().max(1000)).max(6).default([]),
    instructions: z.string().trim().max(4000).optional(),
    widgets: z.array(id).max(12).optional(),
    /*
     * An agentic flow's step answered from its data, with no model call (GP-356, flows.md "Answers from the data"):
     * `say` is what the agent says entering it (it opens the step's first unanswered question widget), `replies` the
     * answers it offers and what a tap on each does, `done` what it says when the step's questions are all answered,
     * and `when` a published read and conditions (the one condition contract) the step is skipped without.
     */
    replies: z.array(agenticReply).max(6).optional(),
    composer_placeholder: z.string().trim().max(80).optional(),
    done: z.array(z.string().trim().max(1000)).max(4).optional(),
    when: z.object({ read: z.string().trim().max(160).regex(/^[a-z0-9_-]+\.[a-z0-9_-]+$/i, "A read is provider.export."), conditions }).strict().optional() }).strict().optional(),
  /** A Font Awesome icon a style with a step head shows beside the title (the rail). */
  icon: z.string().trim().max(60).regex(/^fa-[a-z0-9-]+$/).optional(),
  /** A line a style shows beside its buttons (the rail's footer note), filled from the run; `when` hides it. */
  status: z.object({ text: z.string().trim().max(300), when: conditions.optional() }).strict().optional(),
  /** No Next on this step: it is left only by a button action or the step list (closeout's last step). */
  hide_next: z.boolean().optional(),
  next: next.default(null)
}).strict();
export type FlowStep = z.infer<typeof stepSchema>;

/** A call's wrap-up results (comms/calls wrap-up). A `call` flow's outcome names the one it means; see `callResultForOutcome`. */
export const CALL_DISPOSITIONS = ["answered", "voicemail", "no_answer", "busy", "wrong_number", "callback", "do_not_call", "technical_failure"] as const;
export const CALL_NEXT_ACTIONS = ["none", "complete", "follow_up", "scheduled"] as const;
/** `title`, `description`: optional words for the people who run the business (docs/architecture/automations-app.md); `explainer` is the customer-facing words. */
const automationWords = { title: z.string().trim().max(300).optional(), description: z.string().trim().max(4000).optional() };
const automation = z.object({ automation: z.string().trim().min(1).max(120), input: z.record(z.unknown()).default({}), when: conditions.optional(), explainer: label(300), ...automationWords }).strict();
/** An outcome with effects is one automation in the Automations app; its `title` and `description` name it there. */
export const outcomeSchema = z.object({ id, label: label(120), color: z.string().trim().max(20).default("#667085"), effects: z.array(automation).max(12).default([]), ...automationWords,
  /** On the call surface: the wrap-up this outcome pre-fills. Unset falls back to the outcome id's usual meaning. */
  call: z.object({ disposition: z.enum(CALL_DISPOSITIONS).optional(), next_action: z.enum(["none", "complete"]).optional() }).strict().optional() }).strict();
export type FlowOutcome = z.infer<typeof outcomeSchema>;

/** The industry-default reading of common outcome ids, used when an outcome does not say which call result it is. */
const DISPOSITION_BY_OUTCOME: Record<string, (typeof CALL_DISPOSITIONS)[number]> = {
  ready: "answered", booked: "answered", appointment: "answered", interested: "answered", answered: "answered", not_interested: "answered",
  call_back: "callback", callback: "callback", no_answer: "no_answer", voicemail: "voicemail", busy: "busy",
  not_a_lead: "wrong_number", wrong_number: "wrong_number", do_not_call: "do_not_call"
};
/** The call wrap-up an outcome pre-fills: its own `call` mapping, else the default for its id; no disposition when neither says. */
export function callResultForOutcome(outcome: Pick<FlowOutcome, "id"> & { call?: FlowOutcome["call"] }) {
  return { disposition: outcome.call?.disposition || DISPOSITION_BY_OUTCOME[outcome.id] || "", next_action: outcome.call?.next_action || "none" };
}

/** Every block of a step with where it is, `group` members included (one level). */
export function stepBlocks(step: { blocks: FlowBlock[] }): Array<{ block: FlowBlock; path: Array<string | number> }> {
  return step.blocks.flatMap((block, b) => block.kind === "group"
    ? [{ block, path: ["blocks", b] }, ...(block.blocks as FlowBlock[]).map((inner, i) => ({ block: inner, path: ["blocks", b, "blocks", i] }))]
    : [{ block, path: ["blocks", b] }]);
}
/** The blocks of a step that collect an answer under their `key`. */
export function collectingBlocks(step: { blocks: FlowBlock[] }) {
  return stepBlocks(step).map((entry) => entry.block).filter((block): block is FlowBlock & { key: string } => Boolean(blockKind(block.kind)?.collects && (block as { key?: string }).key));
}

/**
 * An agentic flow's agent (GP-317, docs/architecture/flows.md, "Agentic flows"): what its workspace opens on and what the
 * agent is told. The workspace (`libraries/flows/agentic.js`, style `agentic_workspace`) shows the conversation on one
 * side and one widget at a time on the other; the header lists the widgets opened so far. A widget is `host` (the
 * surface that opens the flow draws it: the documents app's proposal preview) or `platform` (any catalog widget,
 * `platform/widgets/catalog.ts`, mounted with `FirstMateWidgets.mount`). The agent has every assistant tool; the
 * instructions and steps say how to guide the person.
 */
const widgetRef = z.object({
  id,
  label: label(80),
  icon: z.string().trim().max(60).regex(/^fa-[a-z0-9-]+$/).optional(),
  /**
   * `host`: drawn by the surface that opened the flow; `platform`: a catalog widget; `step`: one of this flow's own steps,
   * its blocks drawn by the flow player (answers kept on the flow's run, as in any flow); `setup_step`: a setup step
   * (setup-steps.md), answered through its published action, as a setup asks it; `guided_step` (GP-327): a page of a
   * guided setup (`config.experience`, `config.step`), drawn by that step's own module with the setup's `each` rows,
   * its answers the setup's selections; `config.complete: true` finishes the setup with them (its completion action);
   * `automations` (GP-337, GP-618): the organization's automations as CRM settings › Automations shows them (the
   * Automations app without its own assistant), changed in place. The report order (GP-342): `project_picker` (search, recent projects
   * and New project, for a flow that ensures a project), `report_order` (a part of FirstMeasure's report order,
   * `config.section`: map, the right side; type, report, pins, addons, delivery, notes, review, resume, parts of its left column drawn in the conversation, GP-364; drawn by the order workflow itself) and `report_status` (the
   * project's measurement report: pending, expedite, the 3D model). `invoice` (GP-390): Generate Invoice's parts over the
   * project's saved invoice draft (`config.section`: settings, the invoice form itself in the conversation; preview, the
   * invoice; send, its email or download, which makes the Finances invoice). `payments_setup` (GP-394): Forward's hosted
   * merchant application, embedded; the person says they submitted it when its finishing page returns. `document`
   * (GP-395): one step of the workflow of the document the flow is about (`config.step`), the form in the conversation,
   * each change saved on the draft (a change order's or a completion certificate's). `feedback` (GP-517): the agentic
   * feedback setup's widgets (`config.section`: review_pages, the company's review pages it found; summary, Feedback as it
   * stands), libraries/flows/agentic-feedback-widgets.js. `suppliers` (GP-575): the agentic supplier setup's widgets
   * (`config.section`: picker, the suppliers to choose from and the ones saved; prices, a supplier's price list and price
   * sheet; ordering, its order email, delivery fee and branches), libraries/flows/agentic-supplier-widgets.js. `sms`
   * (GP-676): the agentic SMS setup's widgets (`config.section`: one small piece of carrier registration each, the number,
   * the plan, review and submit, the identity code, the carriers' review), libraries/flows/agentic-sms-widgets.js.
   */
  source: z.enum(["host", "platform", "step", "setup_step", "guided_step", "automations", "project_picker", "report_order", "report_status", "invoice", "payments_setup", "document", "feedback", "suppliers", "sms", "social_post"]).default("host"),
  /** `platform`: the catalog widget's id, version and configuration. */
  widget: z.string().trim().max(120).regex(/^[a-z0-9_.-]+$/i).optional(),
  /** `step`: the step's id. */
  step: id.optional(),
  /** `setup_step`: the setup step's id. */
  setup_step: z.string().trim().max(120).regex(/^[a-z0-9_.-]+$/i).optional(),
  /** `step`, `setup_step`: show the step's title in the widget (default), or only its blocks under the agent's question. */
  show_title: z.boolean().optional(),
  version: z.string().trim().max(20).optional(),
  config: z.record(z.unknown()).optional(),
  /** What the agent is told the widget is for. */
  description: z.string().trim().max(600).optional(),
  /** `step`, `setup_step`: the question said when a step's answer from its data opens it (GP-356); default: a setup step's title. */
  ask: z.string().trim().max(600).optional(),
  /**
   * On a phone (GP-366) the workspace is one chat: `inline` (the default) draws the widget in the conversation, `pane`
   * makes it the one full-screen pane over it (a document to look at). Default: what the widget itself says.
   */
  phone: z.enum(["inline", "pane"]).optional(),
  /**
   * On a desktop (GP-383): `padded` (the default) sits in its side with room around it; `expanded` (a viewer, the
   * proposal's document) runs to the frame's top, right and bottom, the header's buttons floating over it. Default:
   * what the widget itself says.
   */
  layout: z.enum(["padded", "expanded"]).optional(),
  /**
   * Both at once (GP-394): `large` is `expanded` on a desktop and `pane` on a phone (a document, the payments setup);
   * `normal` is `padded` and `inline`. A `layout` or `phone` given beside it wins. Default: what the widget itself says.
   */
  size: z.enum(["normal", "large"]).optional()
}).strict();
export type AgenticWidgetRef = z.infer<typeof widgetRef>;
const openingLine = z.object({
  content: z.string().trim().min(1).max(2000),
  /** Short answers to tap, just above the composer while this is the last message. */
  suggested_replies: z.array(z.string().trim().min(1).max(80)).max(6).optional(),
  composer_placeholder: z.string().trim().max(80).optional(),
  /** Widgets shown in the message as compact cards; a tap opens one large on the other side. */
  widgets: z.array(id).max(4).optional(),
  /** An upload offer under the line (as the Ops configuration's "Attach my material sheet"): the file goes to the agent with `message`. */
  upload: z.object({ label: z.string().trim().min(1).max(80), accept: z.string().trim().max(200).optional(), message: z.string().trim().min(1).max(600) }).strict().optional()
}).strict();
const editorWhen = conditions.optional();
export const agentSchema = z.object({
  /** The header's title ("Generate Proposal"); default: the flow's name. */
  title: z.string().trim().max(80).optional(),
  icon: z.string().trim().max(60).regex(/^fa-[a-z0-9-]+$/).optional(),
  /** What the agent is doing and how it guides the person: added to its instructions in this conversation. */
  instructions: z.string().trim().min(1).max(20000),
  /** The widget the workspace opens on (its default open state); none: the content side waits for the first one. */
  open: id.optional(),
  /** The conversation's first messages, played in when it is new. */
  opening: z.array(openingLine).min(1).max(4),
  widgets: z.array(widgetRef).max(24).default([]),
  /**
   * Setup steps the flow needs answered (a setup's `requires`): while one is unanswered the agent asks it by showing it
   * as a widget (`setup_step`), never by switching to another flow. `"project"` (GP-342, a flow about a project): the
   * project itself, so the flow also opens without one (the global assistant, a contact) and the agent finds it first.
   * A flow about a document may ensure it too (GP-512, Documents' New): opened with no document, the project is picked
   * first and the host then makes the draft on it, the conversation going on.
   */
  ensure: z.array(z.string().trim().max(120).regex(/^[a-z0-9_.-]+$/i)).max(12).default([]),
  /**
   * Chaining (Jack, 2026-11-29): the agentic flow that follows this one in the same workspace. When the agent has done
   * this flow's work it hands off (`agentic_flow_next`); the host gives the next flow its record (the new draft for
   * Generate Proposal) and its opening plays on. The documents setup chains into Generate Proposal this way.
   */
  next: z.object({ flow: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9_.-]*$/i), label: z.string().trim().max(120).optional() }).strict().optional(),
  /**
   * Beside a visual editor (flows/editor-assistant.ts): what fits the record that is open. `when` is a condition
   * (work/conditions.ts) over what the editor says is in it (its facts: docs/architecture/visual-editors.md); {name} in
   * a text is the record's name.
   */
  editor: z.object({
    /** The first line whose `when` fits is said; none fits: `opening`. */
    opening: z.array(z.object({ when: editorWhen, content: z.string().trim().min(1).max(600), suggested_replies: z.array(z.string().trim().min(1).max(60)).max(4).optional(), composer_placeholder: z.string().trim().max(80).optional() }).strict()).max(8).default([]),
    /** What is said when the conversation is opened again. */
    reopen: z.string().trim().max(300).optional(),
    /** Things to do to this one, best first: the first few that fit are offered, again after every change. */
    suggestions: z.array(z.object({ say: z.string().trim().min(1).max(60), when: editorWhen }).strict()).max(80).default([])
  }).strict().optional(),
  /** Opened again it is a new conversation, once someone wrote in the last one (Templates' New: each time is about something new). */
  starts_over: z.boolean().optional(),
  /**
   * The conversation is one per person per subject (`document`: one per document, `project`, `form`: one per website
   * form, GP-584's form builder, `automation`: the person's own about one automation, the automation editor, `blast`:
   * the person's own about one text or email blast, docs/architecture/blasts.md, `connection`: the person's own about one
   * custom connection, docs/architecture/external-connections.md "Custom connections", `person`: the person's own, one
   * each, GP-680's notification settings, `call_script`: one per call script, GP-706's call script workspace, `workflow`: one per document workflow, GP-709's workflow workspace, `web_page`: one per website or portal page, the page workspace, websites/page-flow.ts, `folder_document`: one per document kept in a folder of Templates, `marketing_piece` and `presentation`: one per each, or `none`:
   * one only).
   */
  subject: z.enum(["document", "project", "form", "theme", "template", "call_script", "workflow", "web_page", "folder_document", "marketing_piece", "presentation", "automation", "blast", "connection", "person", "none"]).default("none")
}).strict();
export type AgenticFlowAgent = z.infer<typeof agentSchema>;
/** A flow cannot chain into itself (`agent.next`); the definition has no id of its own, so its save checks this. */
export function chainIssue(id: string, definition: { agent?: { next?: { flow: string } } }) {
  return definition.agent?.next && definition.agent.next.flow === id ? `This flow goes on to itself: "next" must name another agentic flow.` : "";
}

const entry = z.object({ enabled: z.boolean().default(false), label: label(60), icon: z.string().trim().max(60).default(""), role_ids: z.array(z.string().trim().max(120)).max(40).default([]), sort_order: z.number().int().default(0) }).strict();
export const flowSchemaV2 = z.object({
  schema_version: z.literal(2),
  name: z.string().trim().min(1).max(120),
  description: label(1000),
  icon: z.string().trim().max(60).default("fa-diagram-project"),
  color: z.string().trim().max(20).default("#2563eb"),
  kind: z.enum(FLOW_KINDS).default("workflow"),
  audience: z.enum(AUDIENCES).default("staff"),
  /** The default style; a surface, the organization's presentation or an instance may override it (styles.ts). */
  style: styleRefSchema.optional(),
  start: id,
  steps: z.array(stepSchema).min(1).max(80),
  outcomes: z.array(outcomeSchema).max(30).default([]),
  /** A document flow (phase 4): its answers fill this module's inputs. */
  produces: z.object({ module: z.object({ id: z.string().trim().min(1).max(120), version: z.number().int().positive().optional() }).strict(),
    document_type: z.string().trim().max(80).optional(), template_id: z.string().trim().max(120).optional(), title: z.string().trim().max(200).optional() }).strict().optional(),
  contract: z.object({ inputs: z.record(z.unknown()), outputs: z.record(z.unknown()).optional() }).strict().optional(),
  entry: z.object({ new_menu: entry.optional(), project: entry.optional(), contact: entry.optional() }).strict().default({}),
  /**
   * Published reads in the run context as `reads.<name>`, read as the person each time a step is drawn or left, so
   * conditions, templates and `each` see the project as it is now (closeout reads its checks after each payout).
   */
  reads: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.object({ read: z.string().trim().regex(/^[a-z0-9-]+\.[a-z0-9_-]+$/i, "Name a published read as provider.export."),
    args: z.record(z.unknown()).default({}), target: z.enum(["project", "organization"]).default("project") }).strict()).optional(),
  /** Where a run starts when one holds (the first that does), instead of `start`; the steps before it stay behind it. */
  start_branches: z.array(z.object({ when: conditions, to: id }).strict()).max(10).optional(),
  /** `false`: a run left before it ends is abandoned rather than kept to resume (closeout starts from its checks each time). */
  resume: z.boolean().optional(),
  /** An agentic flow's agent (kind `agentic`, GP-317). */
  agent: agentSchema.optional(),
  metadata: z.record(z.unknown()).default({})
}).strict().superRefine((flow, ctx) => {
  // Every issue names where it is (`path`), so the editor shows it next to the step, block or option it is about.
  const issue = (message: string, path: Array<string | number>) => ctx.addIssue({ code: z.ZodIssueCode.custom, message, path });
  const steps = new Set<string>(), outcomes = new Set(flow.outcomes.map((outcome) => outcome.id));
  flow.steps.forEach((step, s) => {
    if (steps.has(step.id)) issue(`Step "${step.id}" is used twice.`, ["steps", s, "id"]);
    steps.add(step.id);
  });
  const outcomeIds = new Set<string>();
  flow.outcomes.forEach((outcome, o) => { if (outcomeIds.has(outcome.id)) issue(`Outcome "${outcome.id}" is used twice.`, ["outcomes", o, "id"]); outcomeIds.add(outcome.id); });
  if (!steps.has(flow.start)) issue(`The flow starts at "${flow.start}", which is not a step.`, ["start"]);
  // An agentic flow (GP-317) has an agent, and only it does; every widget it names is one it declares.
  if (flow.kind === "agentic" && !flow.agent) issue("An agentic flow needs its agent: instructions and an opening.", ["agent"]);
  if (flow.kind !== "agentic" && flow.agent) issue("Only an agentic flow has an agent.", ["agent"]);
  if (flow.agent) {
    const widgets = new Set<string>();
    flow.agent.widgets.forEach((widget, w) => {
      if (widgets.has(widget.id)) issue(`Widget "${widget.id}" is declared twice.`, ["agent", "widgets", w, "id"]);
      widgets.add(widget.id);
      if (widget.source === "social_post") {
        const options = z.object({ section:z.enum(["all","compose","destinations","delivery"]).optional(), timing:z.enum(["schedule","now"]).optional() }).strict();
        if (flow.audience !== "staff" || !options.safeParse(widget.config || {}).success)
          issue("Social post widgets need a staff flow and a valid section and timing.", ["agent","widgets",w]);
      }
      if (widget.source === "platform" && !widget.widget) issue(`Widget "${widget.id}" needs the catalog widget it shows.`, ["agent", "widgets", w, "widget"]);
      if (widget.source === "step" && !steps.has(widget.step || "")) issue(`Widget "${widget.id}" shows a step this flow does not have.`, ["agent", "widgets", w, "step"]);
      if (widget.source === "setup_step" && !widget.setup_step) issue(`Widget "${widget.id}" needs the setup step it asks.`, ["agent", "widgets", w, "setup_step"]);
      if (widget.source === "guided_step" && (typeof widget.config?.experience !== "string" || !widget.config.experience.trim() || typeof widget.config?.step !== "string" || !widget.config.step.trim()))
        issue(`Widget "${widget.id}" needs the guided setup and its step it shows (config.experience, config.step).`, ["agent", "widgets", w, "config"]);
    });
    const named = (value: string | undefined, path: Array<string | number>) => { if (value && !widgets.has(value)) issue(`"${value}" is not one of this flow's widgets.`, path); };
    // A document flow ensures one too (GP-512): started with no document, its project is picked first, then its draft made.
    if (flow.agent.ensure.includes("project") && flow.agent.subject !== "project" && flow.agent.subject !== "document") issue(`Only a flow about a project or a document ensures "project": set subject to project or document.`, ["agent", "ensure"]);
    named(flow.agent.open, ["agent", "open"]);
    flow.agent.opening.forEach((line, l) => (line.widgets || []).forEach((widget, w) => named(widget, ["agent", "opening", l, "widgets", w])));
    flow.steps.forEach((step, s) => (step.agent?.widgets || []).forEach((widget, w) => named(widget, ["steps", s, "agent", "widgets", w])));
    flow.steps.forEach((step, s) => (step.agent?.replies || []).forEach((reply, r) => { if (reply.open) named(reply.open, ["steps", s, "agent", "replies", r, "open"]); }));
  }
  (flow.start_branches || []).forEach((branch, b) => { if (!steps.has(branch.to)) issue(`The flow starts at "${branch.to}", which is not a step.`, ["start_branches", b, "to"]); });
  const step = (to: string | null | undefined, where: string, path: Array<string | number>) => { if (to && to !== "$finish" && !steps.has(to)) issue(`${where} goes to "${to}", which is not a step.`, path); };
  const outcome = (to: string | undefined, where: string, path: Array<string | number>) => { if (to && !outcomes.has(to)) issue(`${where} ends with "${to}", which is not an outcome.`, path); };
  const keys = new Set<string>(), keyOwners = new Map<string, string>();
  const limit = flow.produces ? 60 : 40;
  flow.steps.forEach((entry, s) => {
    const next = entry.next;
    if (typeof next === "string") step(next, `Step "${entry.id}"`, ["steps", s, "next"]);
    else if (next) { next.branches.forEach((branch, b) => step(branch.to, `Step "${entry.id}"`, ["steps", s, "next", "branches", b, "to"])); step(next.otherwise, `Step "${entry.id}"`, ["steps", s, "next", "otherwise"]); }
    if (entry.blocks.length > limit) issue(`Step "${entry.id}" has more than ${limit} blocks.`, ["steps", s, "blocks"]);
    const audiences = entry.audience || [flow.audience];
    const blocks = new Set<string>();
    for (const { block, path } of stepBlocks(entry)) {
      const at = ["steps", s, ...path];
      if (blocks.has(block.id)) issue(`Step "${entry.id}" uses block id "${block.id}" twice.`, [...at, "id"]);
      blocks.add(block.id);
      const definition = blockKind(block.kind);
      const key = (block as { key?: string }).key;
      if (definition?.collects && key) {
        // A document flow may show the same document value in two places (an internal and a customer step): blocks
        // that fill the same path share its key. Anything else asked twice is a mistake.
        const fills = (block as { fills?: string }).fills;
        const owner = fills ? `fills:${fills}` : "";
        if (keys.has(key) && !(owner && keyOwners.get(key) === owner)) issue(`The answer "${key}" is asked twice.`, [...at, "key"]);
        keys.add(key);
        if (!keyOwners.has(key)) keyOwners.set(key, owner);
      }
      const options = (block as { options?: Array<{ to?: string; outcome?: string }> }).options;
      if ((block.kind === "ask" || block.kind === "choice") && Array.isArray(options)) {
        const name = `"${block.label || key}"`;
        options.forEach((choice, o) => { step(choice.to, name, [...at, "options", o, "to"]); outcome(choice.outcome, name, [...at, "options", o, "outcome"]); });
      }
      if (block.kind === "outcome") outcome(block.outcome, `Step "${entry.id}"`, [...at, "outcome"]);
      // Audiences: a block on a step must allow everyone the step plays to (public gets no data or action blocks).
      if (definition) for (const audience of audiences) if (!definition.audiences.includes(audience))
        issue(`"${definition.title}" cannot be shown to ${audience === "public" ? "the public" : audience === "customer" ? "a customer" : "staff"}.`, [...at, "kind"]);
      for (const problem of definition?.validate?.(block as never, flow) || []) issue(problem.message, [...at, ...problem.path]);
      if ((block as { fills?: string }).fills && !flow.produces) issue("Only a document flow (one that produces a document) fills a document.", [...at, "fills"]);
      // A merged kind (`ask`, `choice`, `action`) that fills a document follows its stored kind's write rule too.
      if (!DOCUMENT_BLOCK_KINDS.includes(block.kind)) for (const problem of fillsIssues(block as never)) issue(problem.message, [...at, ...problem.path]);
    }
  });
});
export type FlowDefinition = z.infer<typeof flowSchemaV2>;
/** What code that builds a flow writes (new-lead, the call script migration): schema 2 or a v1 flow without `schema_version`. */
export type FlowDefinitionInput = Omit<FlowDefinition, "schema_version"> & { schema_version?: 1 | 2 };

/** A flow in any stored schema version, read as schema 2 (decoders in `decode/`). What every save and every run parses. */
export const flowDefinitionSchema = z.preprocess((value) => decodeFlow(value), flowSchemaV2) as unknown as z.ZodType<FlowDefinition, z.ZodTypeDef, unknown>;

export const RUN_SOURCE_KINDS = ["new_menu", "project", "contact", "crm", "call", "call_list_entry", "automation", "setup_preview", "manual", "slot", "experience", "document", "agentic", "visit"] as const;
export const runSourceSchema = z.object({
  kind: z.enum(RUN_SOURCE_KINDS).default("manual"),
  project_id: z.string().trim().max(160).optional(),
  contact_id: z.string().trim().max(160).optional(),
  call_id: z.string().trim().max(160).optional(),
  entry_id: z.string().trim().max(160).optional(),
  /** `slot`: the button that started it (docs/architecture/slots.md). */
  slot: z.string().trim().max(120).optional(),
  item: z.string().trim().max(120).optional(),
  /** A test run (test mode): started from a draft button, every effect a dry run (runs.ts). */
  test: z.boolean().optional(),
  experience_id: z.string().trim().max(160).optional(),
  /** The visit (an event of `project_id`) the run is about: a sales visit's disposition, a crew visit's wrap-up. */
  event_id: z.string().trim().max(160).optional(),
  /** `visit`: the job view's visit stage that started it (its step and the stage action), so a finished run maps back to its step. */
  step_id: z.string().trim().max(160).optional(),
  action_id: z.string().trim().max(160).optional()
}).strict();
