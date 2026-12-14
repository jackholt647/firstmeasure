// The form builder (GP-584, config `flow_template/form_build`, docs/architecture/forms.md "The form builder"): a website
// form opened from Settings › Forms and Workflows is an agentic workspace about that form (subject `form`, one conversation
// per form): the conversation on the left, and beside it the form's own widgets, drawn by the forms settings library
// (apps/settings/forms.js): the live preview, and Build, Style, Pricing and Settings each beside the preview, and the
// submissions. The agent builds and changes the form with the shared assistant's forms_* tools (forms/assistant.ts); the
// editor reads the form again after every reply. Here: what the agent is told about the form on every turn, its opening
// line and the answers offered to tap.

import { cleanText } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../flows/agentic.js";
import { getForm } from "./service.js";

export const FORM_BUILD_FLOW_ID = "form_build";
/** The conversation subject's prefix: forms/assistant.ts knows its widgets are on screen there. */
export const FORM_BUILD_SUBJECT = `agentic-flow:${FORM_BUILD_FLOW_ID}:`;

type Form = Awaited<ReturnType<typeof getForm>>;
const readForm = (ctx: PlatformAuthContext, formId: string) => formId ? getForm(ctx, formId).catch(() => null) : Promise.resolve(null);
const blocks = (form: Form) => form.definition.steps.flatMap((step) => step.items);
/** A form that asks nothing of its own yet ("Create your own": contact details only): the agent builds it from what the person says. */
const isEmpty = (form: Form) => !blocks(form).some((item) => !["content", "contact", "consent"].includes(item.kind));
const STATUS: Record<string, string> = { draft: "a draft, not published yet", live: "published and live", paused: "published, paused" };

/** The opening line: an empty form asks what it is for; a started one says what it does and offers to shape it. */
export function formOpening(form: Form) {
  if (isEmpty(form)) {
    return { content: "What should this form do? Tell me what you want to ask and what should happen when someone sends it, and I'll build it here.",
      suggested_replies: ["Capture leads from my website", "Let customers book an appointment", "Give an instant price estimate"], composer_placeholder: "Describe your form..." };
  }
  const what = form.features.estimate ? "gives an instant estimate" : form.features.appointment ? "books an appointment" : "captures a lead";
  return { content: `This is your ${form.name}: it ${what}. Tell me about your business and I'll fit it to you, or change anything yourself in Build.`,
    suggested_replies: ["Fit it to my business", "Make it shorter", ...(form.published ? ["How do I put it on my website?"] : ["Publish it"])], composer_placeholder: "Say what to change..." };
}

/** What the agent knows about the form on every turn: enough to answer without reading it, and how the workspace works. */
export async function formContext(ctx: PlatformAuthContext, formId: string) {
  const form = await readForm(ctx, formId);
  if (!form) return "";
  const outline = form.definition.steps.map((step, index) => `${index + 1}. ${cleanText(step.title) || "(untitled step)"}: ${step.items.map((item) => `${item.kind}${cleanText(item.label) ? ` "${cleanText(item.label)}"` : ""}`).join(", ") || "empty"}`).join("\n");
  return `The open form: "${form.name}" (form_id ${form.id}), ${STATUS[form.status] || form.status}${form.has_unpublished_changes ? ", with changes not published yet" : ""}; ${form.submissions.count} submission${form.submissions.count === 1 ? "" : "s"}${form.definition.calculation ? "; it shows an instant estimate" : ""}.
Its steps:
${outline || "(none yet)"}

You are beside this form in its builder, full screen in Settings. Build and change it with the forms tools: forms_building_blocks before your first change, forms_get for the current draft (the person may have changed it by hand since your last turn), then forms_save with the whole definition. Every save shows at once in the preview and the widgets, so never call forms_show here, and say in one line what you changed. Ask for what you need to know (their trade, what they want to ask, their prices) a question at a time, and build as soon as you know enough: a short form is better than a long one. Never say "AI".
The widgets: preview (the form as visitors see it), build (its steps and blocks, beside the preview), style (colors, font, header, beside the preview), pricing (the instant estimate's price table), settings (embed code, link, staff entry, notifications and the confirmation email), submissions. Show the one that fits what you just did or what they ask about (agentic_flow_show): style after a color change, settings when they ask how to put it on their website. Publish (forms_publish) only when they ask; the embed code and link exist once it is published, in settings.`;
}

registerAgenticOpening(FORM_BUILD_FLOW_ID, async (ctx, subject, lines) => {
  const form = await readForm(ctx, cleanText((subject as { form_id?: string }).form_id));
  return form ? [formOpening(form)] : lines;
});
registerAgenticContext(FORM_BUILD_FLOW_ID, (ctx, about) => formContext(ctx, cleanText(about.form_id)));
/** Opened again: the work on a form is never finished, so it asks what to change. */
registerAgenticReopen(FORM_BUILD_FLOW_ID, async (ctx, { record }) => {
  const form = await readForm(ctx, record);
  if (!form) return null;
  return isEmpty(form) ? formOpening(form) : { content: `What would you like to change on ${form.name}?`, suggested_replies: formOpening(form).suggested_replies, composer_placeholder: "Say what to change..." };
});
registerAgenticDone(FORM_BUILD_FLOW_ID, () => true);
