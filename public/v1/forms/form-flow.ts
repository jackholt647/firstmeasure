// The form builder (GP-584, config `flow_template/form_build`, docs/architecture/forms.md "The form builder"): a website
// form opened from Templates › Forms is an agentic workspace about that form (subject `form`, one conversation
// per form): the conversation on the left, and beside it the form's own widgets, drawn by the forms settings library
// (apps/settings/forms.js): the live preview, and Build, Style, Pricing and Settings each beside the preview, and the
// submissions. The agent builds and changes the form with the shared assistant's forms_* tools (forms/assistant.ts); the
// editor reads the form again after every reply. Here: what the agent is told about the form on every turn and what is on
// it now; its opening line and the replies offered to tap are the entry's (flows/editor-assistant.ts).

import { cleanText } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { registerEditorFlow, type EditorRecord } from "../flows/editor-assistant.js";
import { formProblems } from "./form-edits.js";
import { getForm } from "./service.js";

export const FORM_BUILD_FLOW_ID = "form_build";
/** The conversation subject's prefix: forms/assistant.ts knows its widgets are on screen there. */
export const FORM_BUILD_SUBJECT = `agentic-flow:${FORM_BUILD_FLOW_ID}:`;

type Form = Awaited<ReturnType<typeof getForm>>;
const blocks = (form: Form) => form.definition.steps.flatMap((step) => step.items);
/** A form that asks nothing of its own yet ("Create your own": contact details only): the agent builds it from what the person says. */
const isEmpty = (form: Form) => !blocks(form).some((item) => !["content", "contact", "consent"].includes(item.kind));
const STATUS: Record<string, string> = { draft: "a draft, not published yet", live: "published and live", paused: "published, paused" };

/** What is in the form now, for the entry's opening and replies. */
export function formFacts(form: Form) {
  const items = blocks(form), { presentation, settings, steps } = form.definition, kinds = [...new Set(items.map((item) => item.kind))];
  const contact = items.find((item) => item.kind === "contact");
  return {
    empty: isEmpty(form), kinds, steps: steps.length, questions: items.filter((item) => !["content", "contact", "consent"].includes(item.kind)).length,
    estimate: Boolean(form.definition.calculation), appointment: kinds.includes("appointment"), does: form.features.estimate ? "gives an instant estimate" : form.features.appointment ? "books an appointment" : "captures a lead",
    published: Boolean(form.published), paused: form.status === "paused", has_draft: form.has_unpublished_changes, submissions: form.submissions.count, consent: kinds.includes("consent"), email_asked: Boolean(contact?.fields.email.enabled),
    branches: [...steps, ...items].filter((part) => part.visible_when.length).length, one_page: presentation.layout === "page", customer_email: settings.customer_email.enabled, staff: settings.staff.enabled, company_colors: presentation.style.use_company_colors,
    unfinished: formProblems(form.definition).length,
    text: [presentation.headline, presentation.subheadline, presentation.fine_print, ...steps.flatMap((step) => [step.title, step.description, ...step.items.flatMap((item) => [item.label, item.description, item.heading, item.body, ...item.options.map((option) => option.label)])])].map(cleanText).filter(Boolean).join("\n").toLowerCase()
  };
}

/** What the agent knows about the form on every turn: enough to answer without reading it, and how the workspace works. */
export async function formRecord(ctx: PlatformAuthContext, formId: string): Promise<EditorRecord | null> {
  const form = formId ? await getForm(ctx, formId).catch(() => null) : null;
  if (!form) return null;
  const when = (rules: { param: string; op: string; value?: unknown }[]) => rules.length ? ` (only when ${rules.map((rule) => `${rule.param} ${rule.op} ${JSON.stringify(rule.value ?? "")}`).join(" and ")})` : "";
  const outline = form.definition.steps.map((step, index) => `${index + 1}. ${cleanText(step.title) || "(untitled step)"} [${step.id}]${when(step.visible_when)}: ${step.items.map((item) => `${item.kind}${cleanText(item.label) ? ` "${cleanText(item.label)}"` : ""} [${item.id}]${when(item.visible_when)}`).join(", ") || "empty"}`).join("\n");
  return {
    name: form.name, facts: formFacts(form),
    context: `The open form: "${form.name}" (form_id ${form.id}), ${STATUS[form.status] || form.status}${form.has_unpublished_changes ? ", with changes not published yet" : ""}; ${form.submissions.count} submission${form.submissions.count === 1 ? "" : "s"}${form.definition.calculation ? "; it shows an instant estimate" : ""}.
Its steps, with their ids:
${outline || "(none yet)"}

You are beside this form in its builder. Change it with forms_change, naming the step, question, choice or price by its id (forms_get has the whole draft; the person may have changed it by hand since your last turn); forms_save only to build a form that is still empty; forms_building_blocks before you add an appointment, a measurement or an estimate. Every save shows at once in the editor, so never call forms_show here. Ask only for what you cannot do without (their prices, never invented), one question at a time, and build as soon as you know enough: a short form is better than a long one.
The form is open in its editor beside this conversation, and what you change is brought into view by itself. To show something else, agentic_flow_show "preview" with set { show }: "item:<id>" (a question), "step:<id>", "intro" (the title), "buttons", "done" (the thank-you message), "prices" (the estimate), "form" (colors, font and the form's settings), "embed" (the code and link for their website), "issues" (what is left to finish), "try" (fill it in as a visitor) or "submissions". Publish (forms_publish) only when they ask; the embed code and link exist once it is published (forms_settings).`
  };
}
export const formContext = async (ctx: PlatformAuthContext, formId: string) => (await formRecord(ctx, formId))?.context || "";
registerEditorFlow(FORM_BUILD_FLOW_ID, "form_id", formRecord);
