// The automation editor's agent (docs/architecture/automation-editor.md). The editor is the agentic flow
// `automation_edit` (config library `flow_template/automation_edit`), played by the flow player with its one host widget,
// `automation`, drawn in the conversation (libraries/automation-editor/automation-editor.js). The agent fills the draft;
// the person saves it, through the writers the CRM's automation editor already uses (the scope template save, the
// organization rules, the inventory's PATCH). So this file adds one tool, `automation_editor_fill`, which checks a draft
// and hands it to the widget as a render, and the flow's per-turn context. It saves nothing.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";
import { validateConditions } from "../work/conditions.js";
import { parseAgenticSubject, pushWidgetRender, registerAgenticContext, registerAgenticOpening } from "../flows/agentic.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";

export const AUTOMATION_EDIT_FLOW_ID = "automation_edit";
/** The render the widget applies: `{ type, draft, note? }`. */
export const AUTOMATION_DRAFT_RENDER = "automation_draft";
/** The flow's host widget the draft is drawn in. */
export const AUTOMATION_WIDGET = "automation";

/** What the editor's form can say an automation does: the CRM automation's actions (libraries/apps/crm/automations.js). */
export const DRAFT_ACTION_TYPES = ["text", "email", "call_list", "todo"] as const;
export const DRAFT_TRIGGERS = ["enter", "wait", "new_lead"] as const;
const UNITS = ["minutes", "hours", "days", "weeks"] as const;
const MAX_STEPS = 8, MAX_ACTIONS = 4;

type DraftAction = { type: (typeof DRAFT_ACTION_TYPES)[number]; text?: string; subject?: string; list_title?: string; title?: string };
type DraftStep = { wait: { value: number; unit: (typeof UNITS)[number] }; conditions: JsonObject | null; actions: DraftAction[] };
export type AutomationDraft = { title: string; description: string; trigger: (typeof DRAFT_TRIGGERS)[number]; all_stages: boolean; stop_on_reply: boolean; stage_id: string; steps: DraftStep[] };

const clip = (value: unknown, max: number) => cleanText(value).slice(0, max);
const dashless = (value: string) => value.replace(/\s*[–—]\s*/g, ", ");

/**
 * A draft from the agent, checked: known action types, waits in whole units, conditions in the one condition contract
 * (work/conditions.ts). Returns the draft and every problem found; a draft with problems is not handed on.
 */
export function normalizeAutomationDraft(input: unknown): { draft: AutomationDraft; errors: string[] } {
  const raw = asObject(input);
  const errors: string[] = [];
  const trigger = (DRAFT_TRIGGERS as readonly string[]).includes(cleanText(raw.trigger)) ? cleanText(raw.trigger) as AutomationDraft["trigger"] : "enter";
  if (cleanText(raw.trigger) && trigger !== cleanText(raw.trigger)) errors.push(`trigger must be one of ${DRAFT_TRIGGERS.join(", ")}.`);
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).slice(0, MAX_STEPS + 1).map((value, index): DraftStep => {
    const step = asObject(value), wait = asObject(step.wait);
    const unit = (UNITS as readonly string[]).includes(cleanText(wait.unit)) ? cleanText(wait.unit) as DraftStep["wait"]["unit"] : "days";
    if (cleanText(wait.unit) && unit !== cleanText(wait.unit)) errors.push(`steps[${index}].wait.unit must be one of ${UNITS.join(", ")}.`);
    const amount = Number(wait.value ?? 0);
    if (!Number.isFinite(amount) || amount < 0 || Math.round(amount) !== amount) errors.push(`steps[${index}].wait.value must be a whole number of ${unit}.`);
    let conditions: JsonObject | null = null;
    if (step.conditions && Object.keys(asObject(step.conditions)).length) {
      const problems = validateConditions(step.conditions, `steps[${index}].conditions`);
      if (problems.length) errors.push(...problems); else conditions = asObject(step.conditions);
    }
    const actions = (Array.isArray(step.actions) ? step.actions : []).slice(0, MAX_ACTIONS + 1).map((entry, at): DraftAction => {
      const action = asObject(entry), type = cleanText(action.type);
      const where = `steps[${index}].actions[${at}]`;
      if (!(DRAFT_ACTION_TYPES as readonly string[]).includes(type)) { errors.push(`${where}.type must be one of ${DRAFT_ACTION_TYPES.join(", ")}.`); return { type: "todo", title: "" }; }
      if (type === "text") { const text = dashless(clip(action.text, 600)); if (!text) errors.push(`${where}.text is required.`); return { type, text }; }
      if (type === "email") { const subject = dashless(clip(action.subject, 160)), text = dashless(clip(action.text, 4000)); if (!subject || !text) errors.push(`${where} needs a subject and text.`); return { type, subject, text }; }
      if (type === "call_list") { const listTitle = clip(action.list_title, 80); if (!listTitle) errors.push(`${where}.list_title is required.`); return { type, list_title: listTitle }; }
      const title = dashless(clip(action.title, 160)); if (!title) errors.push(`${where}.title is required.`); return { type: "todo", title };
    });
    if (actions.length > MAX_ACTIONS) errors.push(`steps[${index}] has more than ${MAX_ACTIONS} actions.`);
    if (!actions.length) errors.push(`steps[${index}] needs at least one action.`);
    return { wait: { value: Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0, unit }, conditions, actions: actions.slice(0, MAX_ACTIONS) };
  });
  if (!steps.length) errors.push("steps needs at least one step.");
  if (steps.length > MAX_STEPS) errors.push(`An automation has at most ${MAX_STEPS} steps.`);
  if (trigger === "new_lead" && (steps.length > 1 || steps.some((step) => step.wait.value))) errors.push("A new lead automation runs once when the lead arrives: one step, no wait.");
  // "Entering" runs its first step at once; "after a wait" needs the wait.
  if (trigger === "wait" && steps[0] && !steps[0].wait.value) errors.push("trigger wait needs steps[0].wait.value above 0.");
  if (trigger === "enter" && steps[0]?.wait.value) steps[0].wait = { value: 0, unit: steps[0].wait.unit };
  return {
    draft: {
      title: dashless(clip(raw.title, 120)), description: dashless(clip(raw.description, 600)), trigger,
      all_stages: raw.all_stages === true && trigger !== "new_lead", stop_on_reply: raw.stop_on_reply === true && trigger !== "new_lead",
      stage_id: clip(raw.stage_id, 160), steps: steps.slice(0, MAX_STEPS)
    },
    errors
  };
}

const inFlow = (run: AgentRun) => parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId === AUTOMATION_EDIT_FLOW_ID;
/** A compact editor open on the page (a popover beside a board) says so in ui_context; the page's assistant fills it. */
const compactEditor = (run: AgentRun) => {
  const editor = asObject(asObject(run.input?.ui_context).automation_editor);
  return editor.ae_compact === true && ["new", "edit"].includes(cleanText(editor.ae_mode));
};
/** The editor in the flow says read_only when the person may only look (or a host showed it so): never filled then. */
const readOnlyFlow = (run: AgentRun) => cleanText(asObject(run.input?.ui_context).ae_mode) === "read_only";
const inEditor = (run: AgentRun) => (inFlow(run) && !readOnlyFlow(run)) || compactEditor(run);

const actionSchema = { type: "object", properties: {
  type: { type: "string", enum: [...DRAFT_ACTION_TYPES], description: "text: a text to the customer; email: an email to the customer; call_list: add the lead to a call list; todo: a to-do for the team." },
  text: { type: "string", description: "text: the message. email: the body. May use {{contact.first_name}}, {{contact.name}}, {{contact.company}}." },
  subject: { type: "string", description: "email: the subject." },
  list_title: { type: "string", description: "call_list: the call list's name." },
  title: { type: "string", description: "todo: what the to-do says." }
}, required: ["type"], additionalProperties: false };

export const automationEditorTools: AgentTool[] = [{
  name: "automation_editor_fill",
  description: "In the automation editor only (its own conversation, or ui_context automation_editor when one is open on the page): fill the editor's form with the automation the person described, replacing what it shows. The person reviews it and presses Save themselves; this saves nothing. Send the whole automation every time (read the current one from the conversation and ui_context ae_draft, or automations_get for ae_ref), with a short title and a plain-English description.",
  parameters: { type: "object", properties: {
    title: { type: "string", description: "A short name, e.g. \"Text new appointments a reminder\"." },
    description: { type: "string", description: "Plain English for the people who run the business: when it runs, what it does and why." },
    trigger: { type: "string", enum: [...DRAFT_TRIGGERS], description: "enter: when a lead enters the stage (the first step runs at once); wait: some time after it entered, if it is still there; new_lead: when a new lead arrives (only when the editor is on New leads)." },
    stage_id: { type: "string", description: "Optional: another stage of the same pipeline (ui_context ae_stage_ids lists them). Omit to keep the stage the editor shows." },
    all_stages: { type: "boolean", description: "Run it on every stage of the pipeline." },
    stop_on_reply: { type: "boolean", description: "Stop the rest of the steps when the customer replies (cadences)." },
    steps: { type: "array", minItems: 1, maxItems: MAX_STEPS, description: "In order. Each step waits after the one before (the first waits after entering when the trigger is wait).", items: { type: "object", properties: {
      wait: { type: "object", properties: { value: { type: "integer", minimum: 0 }, unit: { type: "string", enum: [...UNITS] } }, additionalProperties: false },
      conditions: { type: "object", description: "Optional: run this step only if these match, in the one condition contract, e.g. {\"match\":\"all\",\"rules\":[{\"field\":\"project.contacts.0.phone\",\"operator\":\"is_present\"}]}." },
      actions: { type: "array", minItems: 1, maxItems: MAX_ACTIONS, items: actionSchema }
    }, required: ["actions"], additionalProperties: false } },
    note: { type: "string", description: "Optional: one short line shown with the form, e.g. what you assumed." }
  }, required: ["title", "description", "trigger", "steps"], additionalProperties: false },
  permission: "manage_company_settings",
  publication: { effect: "read" },
  gate: (run) => inEditor(run) ? true : "This is only for the automation editor.",
  async execute(run, args) {
    if (!run.ctx) return toolError("This needs a signed-in person.");
    if (!inEditor(run)) return toolError("This is only for the automation editor.");
    const { draft, errors } = normalizeAutomationDraft(args);
    if (errors.length) return toolError(...errors);
    run.renders.push({ type: AUTOMATION_DRAFT_RENDER, draft: draft as unknown as JsonObject, ...(cleanText(args.note) ? { note: dashless(clip(args.note, 200)) } : {}) });
    if (inFlow(run)) pushWidgetRender(run, { widget: AUTOMATION_WIDGET, inline: true });
    return { ok: true, filled: true, steps: draft.steps.length, next: "Say in one or two short lines what you filled in, and that they can change anything or press Save." };
  }
}];

export const automationEditorInstructions = `In the automation editor (ui_context surface agentic_flow, flow_id ${AUTOMATION_EDIT_FLOW_ID}) the person makes or changes ONE automation. When they say what they want, call automation_editor_fill with the whole automation, then say in a line or two what you filled in. Never claim it is saved: they press Save, and Save asks them whether it should also reach the leads already in the pipeline. Ask only what you cannot reasonably assume (default to texts for short reminders, and to the stage the editor shows). A move (to another stage, won or lost, starting another pipeline) is not made here: it is an arrow on the pipeline. For anything the form cannot express (another trigger such as a document being viewed, leaving the stage), say so plainly and offer the closest it can do.`;

/** Who may change automations (the editor's reads and saves); anyone else with the conversation may only ask about one. */
export const mayChangeAutomations = (ctx: PlatformAuthContext) => hasPermission(ctx, "manage_company_settings");

/**
 * The opening for someone who may only look: no presets to create from, questions to ask instead. It does not say what
 * the automation does: they may not read automations (the inventory needs manage_company_settings), and the form beside
 * it already shows what the page they opened it from could show them.
 */
export const READ_ONLY_OPENING = {
  content: "You can look at this automation here; changing it needs company settings access. Ask me anything about it.",
  suggested_replies: ["When does this run?", "Who does it affect?", "What does it send?"],
  composer_placeholder: "Ask about this automation"
};
registerAgenticOpening(AUTOMATION_EDIT_FLOW_ID, async (ctx, _subject, lines) => {
  if (mayChangeAutomations(ctx)) return lines;
  const widgets = lines.find((line) => Array.isArray(line.widgets) && line.widgets.length)?.widgets;
  return [{ ...READ_ONLY_OPENING, suggested_replies: [...READ_ONLY_OPENING.suggested_replies], ...(widgets ? { widgets } : {}) }];
});

/** The editor's per-turn context: where it is, the presets it offers, what its form can say. */
registerAgenticContext(AUTOMATION_EDIT_FLOW_ID, async (ctx, about) => {
  const key = cleanText(about.automation_key);
  if (!mayChangeAutomations(ctx)) return `In the automation editor (flow_id ${AUTOMATION_EDIT_FLOW_ID}) this person may look at ONE automation but not change it (that needs company settings access). Explain it and answer their questions from ui_context ae_draft and ae_where only: when it runs, what it does, who it reaches. Do not fill the form, do not offer to change it, and do not call automations_* tools. If they want a change, say who can make it (someone with company settings access).`;
  return `${automationEditorInstructions}
${key.startsWith("A-") ? `This conversation is about the automation ${key}: read it with automations_get before changing it.` : "This conversation makes a new automation."}
The editor's ui_context says where it is: ae_mode (new, edit or read_only), ae_where (pipeline and stage, in words), ae_template_id, ae_stage_id, ae_stage_ids (the pipeline's stages, id=title), ae_ref, ae_draft (the form now, in words) and ae_presets (the preset automations it offers, by title). In read_only mode (the person may look but not change automations) explain it and answer their questions from ae_draft and ae_where; do not fill it, do not offer to change it, and say that changing it needs company settings access.`;
});

/** For tests and the inventory: the widget's render of a reply, if any. */
export const draftRenderOf = (renders: JsonObject[]) => renders.find((render) => cleanText(asObject(render).type) === AUTOMATION_DRAFT_RENDER) || null;
