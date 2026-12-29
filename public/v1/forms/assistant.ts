// Forms in the shared FirstMate assistant.
//
// There is no separate forms agent. The global assistant gets these tools, so
// "edit my estimate form" works the same from the dock, a side chat or the form
// editor's AI tab. The editor's tab is the same assistant in a private
// conversation whose subject is the form (`form:<id>`), which adds the form as
// context and tells the assistant the preview is already on screen.

import { panelEnvelope } from "../agents/panels.js";
import { authorizePanelWidget } from "../agents/platform_tools.js";
import { createAgentThread, getAgentsDatabase } from "../agents/storage.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { openMadeInTemplates } from "../flows/agentic.js";
import { noteChange, noteDone, registerEditorRestore, rememberEdit, summarized, takeSummary, undoing } from "../flows/editor-assistant.js";
import { compileFormModule } from "./compile.js";
import { formDefinitionSchema, type FormDefinition } from "./contracts.js";
import { applyFormChanges, FORM_CHANGES_GUIDE, formChangesProp, formProblems } from "./form-edits.js";
import { createForm, duplicateForm, formInsights, formsContext, getForm, listForms, listFormSubmissions, priceDraft, publishForm, updateForm } from "./service.js";
// The form builder (GP-584): the agentic workspace about one form, with the form's widgets beside the conversation.
import { FORM_BUILD_SUBJECT } from "./form-flow.js";

const PERMISSION = "manage_company_settings";
const SUBJECT = "form:";

const BLOCK_NOTES: Record<string, string> = {
  contact: "Name, email and phone in one block. `fields.<name|email|phone>` each take { enabled, required }. At most one per form; every form that should create a reachable lead needs one.",
  address: "A single address line. Needed before a property_measurement block and used to plan appointment travel.",
  text: "Short free-text answer.",
  paragraph: "Long free-text answer. Paragraph answers become the lead's summary.",
  number: "Numeric answer with optional min, max and unit. The usual quantity for pricing.",
  select: "Single choice. `options` are { value, label, description? }; `style` is cards, list or dropdown.",
  multi_select: "Multiple choice with the same options shape.",
  boolean: "Yes / no.",
  date: "A calendar date.",
  appointment: "Lets the visitor book an open time. `preset_id` must be one of the organization's bookable appointment types; duration, staffing and arrival windows come from that type. At most one per form.",
  property_measurement: "Measures the property at an address. `source` names a measurement source and `address_param` the answer key of an earlier address block. Its values are available to pricing and conditions as `<param>.<field>`.",
  consent: "A checkbox the visitor must tick; `label` is the sentence shown.",
  content: "Static heading, text and image. Collects nothing, so it has no `param`."
};

const GUIDE = `A form definition is { schema_version: 1, template, presentation, steps, calculation, settings }.

- steps: [{ id, title, description, visible_when, items }]. Each step is one screen (or one section when presentation.layout is "page").
- items (blocks): { id, kind, param, label, description, placeholder, required, visible_when, ...kind fields }. \`id\` is unique in the form. \`param\` is the answer key: lowercase snake_case, unique, required for every block except content.
- visible_when: a list of conditions that must all match, each { param, op, value }. op is eq, neq, in, gt, gte, lt, lte, answered or empty. \`param\` may be a dotted path such as "measurement.pitch_category". An empty list means always shown. A condition can only refer to a block that comes earlier in the form.
- presentation: { headline, subheadline, start_label, next_label, back_label, submit_label, fine_print, layout: "steps"|"page", progress: "bar"|"dots"|"none", style, success: { title, body, cta_label, cta_url } }. Leave presentation.style exactly as it is unless the user asks about colors, fonts, corners, the header or the logo.
- settings: { stage_id, notify_role_ids, tracking_key, customer_email: { enabled, subject, intro, cta_label, cta_url } }. Leave settings alone unless asked.
- calculation: null for no estimate, or { mode: "pricing", pricing } to show a price range after submitting.

Pricing: { currency, quantity: { param, label, unit, fallback, waste_percent }, options, adjustments, round_to, disclaimer }
- quantity.param is the answer path that sets the size of the job (a number block's param, or a measured value such as "measurement.roof_area_sqft"). Leave it "" for flat prices.
- options: [{ id, label, description, low_rate, high_rate, flat_low, flat_high, minimum, visible_when }]. Each option's range is (flat + quantity x rate), low to high. With a quantity use the rates; for flat pricing use flat_low and flat_high.
- adjustments: [{ id, label, percent, when }] raise or lower every option by a percentage when their conditions match, e.g. +15 for a rush timeline.
- Branching: visible_when on a step or a block, on an earlier question. A form that goes different ways asks the deciding question first; each way is a step of its own shown for one of its choices ([{ param: "service", op: "eq", value: "repair" }]), and what everyone is asked (contact details) comes after without a condition. Up to 20 steps.
- Never invent prices. If the user has not given rates, ask for them, or use clearly round placeholder numbers and say plainly that they are placeholders to replace.

Building well:
- Ask for as little as the business needs. Put easy, qualifying questions first and contact details last.
- Use the company's own trade and wording. Forms serve any industry; do not assume one.
- Prefer single-choice questions with 3 to 5 clear options over free text when the answer drives pricing or routing.
- An estimate form should end with a consent block and collect an email, since the estimate is emailed.`;

export const formsInstructions = `## Website forms
Companies build website forms (lead capture, appointment booking, instant estimates) in Templates › Forms, and you can build and edit them from any conversation. Use forms_list to find a form and forms_get to read it. Change it with forms_change: each change names one step, question, choice or price by its id and leaves the rest alone. forms_building_blocks has the blocks, appointment types and measurements this company can use; call it before adding an appointment, a measurement or an estimate. forms_save replaces the whole definition, only to build a form from nothing. Changes are the draft; visitors see them after forms_publish, which you call only when the user asks to publish. After changing pricing, check it with forms_test_estimate. forms_settings pauses a form, limits the websites that may show it, renames it and has its link and embed code; forms_duplicate copies one; forms_submissions has what people sent. Use forms_show to put the live preview or the submissions view beside the conversation. Describe changes in plain language, never as JSON or field names.`;

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("forms_user", "A signed-in user is required to work with forms.");
  return run.ctx;
}

const inEditor = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId).startsWith(SUBJECT);
/** The form builder's conversation (GP-584): its own preview and submissions widgets are beside it. */
const inBuilder = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId).startsWith(FORM_BUILD_SUBJECT);

/** Puts a form widget beside the conversation. The editor already shows the preview, so it is skipped there. */
async function present(run: AgentRun, formId: string, title: string, view: "preview" | "submissions") {
  if ((inEditor(run) && view === "preview") || inBuilder(run)) return false;
  if (view === "preview" && openMadeInTemplates(run, "form", formId, title)) return true;
  const key = `form-${view}-${formId}`;
  if (run.renders.some((render) => asObject(render).key === key)) return true;
  const widget = await authorizePanelWidget(run, { id: view === "preview" ? "forms.preview" : "forms.submissions", version: "1", target: { scope: "organization", organizationId: run.orgId }, config: { form_id: formId } });
  run.renders.push(panelEnvelope({ title: view === "preview" ? title : `${title} submissions`, key }, [widget]));
  return true;
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: PERMISSION,
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) {
      try {
        return await execute(run, args, key);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

const string = { type: "string" };
const UNDO_KIND = "form";
/** Saves a form's draft on the revision it was read at: a person's save in between wins, and the reply's Undo puts it back. */
async function save(run: AgentRun, form: Form, definition: FormDefinition, note: string, name = "") {
  const offer = undoing(run, UNDO_KIND, form.id, form.revision);
  const saved = await updateForm(auth(run), form.id, { definition, ...(name ? { name } : {}), expected_revision: form.revision });
  await rememberEdit(run, UNDO_KIND, form.id, form.definition as unknown as JsonObject, saved.revision, offer);
  noteChange(run, note);
  return saved;
}
registerEditorRestore(UNDO_KIND, async (run, formId, definition) => ({ revision: (await save(run, await getForm(auth(run), formId), definition as unknown as FormDefinition, "")).revision }));
/** Where a published form is: its own page, and what goes on a website. */
const placesOf = (form: Form) => form.public_key ? { link: `${env.publicBaseUrl}/libraries/forms-embed/form.html?k=${encodeURIComponent(form.public_key)}`, embed_code: `<script src="${env.publicBaseUrl}/libraries/forms-embed/firstmate-forms-embed.js" data-form="${form.public_key}"></script>` } : { link: "", note: "Its link and embed code exist once it is published." };
type Form = Awaited<ReturnType<typeof getForm>>;
const summary = (form: Awaited<ReturnType<typeof getForm>>) => ({ form_id: form.id, name: form.name, status: form.status, has_unpublished_changes: form.has_unpublished_changes, features: form.features, submissions: form.submissions.count });

export const formsTools: AgentTool[] = [
  tool("forms_list", "List this company's website forms with their status, what they do and how many submissions they have.", {}, [], false, async (run) => ({ forms: (await listForms(auth(run))).map(summary) })),
  tool("forms_building_blocks", "The form definition format, every block kind, and this company's bookable appointment types, measurement sources and starting templates. Call before building or editing a form.", {}, [], false, async (run) => {
    const context = await formsContext(auth(run));
    return {
      guide: GUIDE,
      blocks: context.blocks.map((block) => ({ kind: block.kind, label: block.label, available: block.available, note: BLOCK_NOTES[block.kind] || "" })),
      appointment_types: context.appointment_types.filter((type) => type.bookable_online).map((type) => ({ preset_id: type.id, label: type.label, duration_minutes: type.duration_minutes })),
      measurement_sources: context.measurement_sources.map((source) => ({ source: source.id, label: source.label, description: source.description, provides: source.fields })),
      templates: context.templates.filter((template) => template.available).map((template) => ({ template: template.id, name: template.name, description: template.description }))
    };
  }),
  tool("forms_get", "Read one form: its full draft definition, status and whether the draft differs from what visitors see.", { form_id: string }, ["form_id"], false, async (run, args) => {
    const form = await getForm(auth(run), cleanText(args.form_id));
    const problems = formProblems(form.definition);
    return { ...summary(form), definition: form.definition, ...(problems.length ? { still_to_finish: problems } : {}) };
  }),
  tool("forms_change", `Change a form's draft: its steps, questions, choices, prices, look and wording. Changes apply in order; ids come from forms_get (new ones are returned). Everything you do not name stays as it is. Ops:
${FORM_CHANGES_GUIDE}`, summarized({ form_id: string, changes: formChangesProp }), ["form_id", "changes"], true, async (run, given) => {
    const args = takeSummary(run, given), form = await getForm(auth(run), cleanText(args.form_id));
    const { definition, created, unfinished } = applyFormChanges(form.definition, asArray(args.changes).map(asObject).slice(0, 60));
    if (!unfinished.length) compileFormModule("Form", definition);
    const saved = await save(run, form, definition, `Updated the form "${form.name}".`);
    await present(run, form.id, form.name, "preview");
    return { ok: true, ...summary(saved), ...(created.length ? { new_ids: created } : {}), ...(unfinished.length ? { still_to_finish: unfinished } : {}) };
  }),
  tool("forms_create", "Create a new draft form from a starting template (see forms_building_blocks; use \"blank\" to start empty). Returns its id and definition to edit with forms_change.", { name: string, template: string }, ["name"], true, async (run, args) => {
    const form = await createForm(auth(run), { name: cleanText(args.name), template: cleanText(args.template) || "blank" });
    noteDone(run, `Created the form "${form.name}".`);
    await present(run, form.id, form.name, "preview");
    return { ...summary(form), definition: form.definition };
  }),
  tool("forms_save", "Replace a form's whole draft definition, to build a form from nothing or rebuild it entirely; forms_change is for every smaller change. Start from forms_get and submit the COMPLETE definition, never a fragment. Returns validation errors to fix when the form would not be publishable. Visitors are unaffected until the form is published.", summarized({ form_id: string, definition: { type: "string", description: "The full form definition as a JSON string." }, name: { type: "string", description: "Optional new name for the form." } }), ["form_id", "definition"], true, async (run, given) => {
    const args = takeSummary(run, given), definition = parseJsonArg(args.definition, "definition"), parsed = formDefinitionSchema.safeParse(definition);
    if (!parsed.success) return { ok: false, errors: formProblems(definition) };
    compileFormModule("Form", parsed.data);
    const form = await getForm(auth(run), cleanText(args.form_id)), saved = await save(run, form, parsed.data, `Updated the form "${form.name}".`, cleanText(args.name));
    await present(run, saved.id, saved.name, "preview");
    return { ok: true, ...summary(saved) };
  }),
  tool("forms_settings", "A form's name, whether it takes answers, which websites may show it, and where it is: with nothing to change it returns its link and embed code. Pausing and the websites apply right away, without publishing.", summarized({
    form_id: string, name: string, paused: { type: "boolean" }, allowed_websites: { type: "array", items: string, description: "Domains such as example.com or *.example.com; an empty list lets every website show it." }
  }), ["form_id"], true, async (run, given) => {
    const args = takeSummary(run, given), form = await getForm(auth(run), cleanText(args.form_id));
    const change = { ...(cleanText(args.name) ? { name: cleanText(args.name) } : {}), ...(typeof args.paused === "boolean" ? { enabled: !args.paused } : {}), ...(Array.isArray(args.allowed_websites) ? { embed: { allowed_domains: args.allowed_websites } } : {}) };
    if (!Object.keys(change).length) return { ...summary(form), allowed_websites: form.embed.allowed_domains, ...placesOf(form) };
    const saved = await updateForm(auth(run), form.id, { ...change, expected_revision: form.revision });
    noteDone(run, `Changed the settings of the form "${saved.name}".`);
    return { ok: true, ...summary(saved), allowed_websites: saved.embed.allowed_domains, ...placesOf(saved) };
  }),
  tool("forms_duplicate", "Copy a form: a new draft with the same questions, prices and look, its own name and nothing submitted yet.", { form_id: string, name: string }, ["form_id"], true, async (run, args) => {
    const ctx = auth(run);
    let copy = await duplicateForm(ctx, cleanText(args.form_id));
    if (cleanText(args.name)) copy = await updateForm(ctx, copy.id, { name: cleanText(args.name), expected_revision: copy.revision });
    noteDone(run, `Made the form "${copy.name}".`);
    return { ok: true, ...summary(copy) };
  }),
  tool("forms_submissions", "What people sent with a form, newest first: who, their answers, estimate, appointment and the project it became.", { form_id: string, limit: { type: "integer" } }, ["form_id"], false, async (run, args) => {
    const sent = await listFormSubmissions(auth(run), cleanText(args.form_id));
    return { count: sent.length, submissions: sent.slice(0, Math.min(40, Math.max(1, Number(args.limit) || 15))) };
  }),
  tool("forms_test_estimate", "Run a form's draft pricing against example answers and return the estimate a visitor would see. `answers` maps each block's param to an example answer; measured values go under the measurement block's param.", { form_id: string, answers: { type: "string", description: "Example answers as a JSON object string." } }, ["form_id", "answers"], false, async (run, args) => {
    const form = await getForm(auth(run), cleanText(args.form_id));
    const parsed = formDefinitionSchema.safeParse(form.definition);
    if (!parsed.success || !parsed.data.calculation) return toolError(parsed.success ? "This form has no estimate yet." : "Finish the form before testing its estimate.");
    return { ok: true, estimate: await priceDraft(parsed.data, parseJsonArg(args.answers, "answers")) };
  }),
  tool("forms_publish", "Publish the form's draft so visitors see it. Only when the user asks to publish or go live.", { form_id: string }, ["form_id"], true, async (run, args) => {
    const form = await publishForm(auth(run), cleanText(args.form_id));
    noteDone(run, `Published the form "${form.name}".`);
    return { ok: true, ...summary(form), ...placesOf(form) };
  }),
  tool("forms_insights", "How a form is performing: views, starts, submissions and completion rate, how far visitors get step by step, how each question is answered, average estimates, bookings and the most recent submissions.", { form_id: string }, ["form_id"], false, async (run, args) => {
    const insights = await formInsights(auth(run), cleanText(args.form_id));
    return { ...insights, daily: insights.daily.slice(-14), recent: insights.recent.slice(0, 10) };
  }),
  tool("forms_show", "Show a form beside the conversation: its live, clickable preview, or its submissions and performance view.", { form_id: string, view: { type: "string", enum: ["preview", "submissions"] } }, ["form_id"], false, async (run, args) => {
    const form = await getForm(auth(run), cleanText(args.form_id));
    const shown = await present(run, form.id, form.name, cleanText(args.view) === "submissions" ? "submissions" : "preview");
    if (!shown && inBuilder(run)) return { ok: true, status: "already_visible", note: `The form is open beside this conversation${cleanText(args.view) === "submissions" ? ": show what people sent with agentic_flow_show \"preview\" and set { show: \"submissions\" }" : ""}.` };
    return shown ? { ok: true, status: "presentation_requested" } : { ok: true, status: "already_visible", note: "The preview is already on screen beside this conversation." };
  })
];

/** One private assistant conversation per user and form, like the other focused surfaces. */
export async function ensureFormConversation(ctx: PlatformAuthContext, formId: string) {
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("forms_permission", "Company settings permission is required.");
  await requireCapability(ctx, "apps.assistant");
  const form = await getForm(ctx, formId);
  const subject = `${SUBJECT}${form.id}`;
  return getAgentsDatabase().transaction(async (database) => {
    const existing = await database
      .prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at LIMIT 1")
      .get("assistant", ctx.orgId, ctx.userId, subject);
    return existing || createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: ctx.branchId || "default", subject_id: subject, title: `Form: ${form.name}`.slice(0, 80), created_by_user_id: ctx.userId });
  }, `form-thread:${ctx.orgId}:${ctx.userId}:${form.id}`);
}

/** Prompt context for a form conversation. Also the access check for its thread. */
export async function formConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  if (!subject.startsWith(SUBJECT)) return "";
  if (!ctx) throw forbidden("forms_user", "Sign in to work on this form.");
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("forms_permission", "Company settings permission is required.");
  const form = await getForm(ctx, subject.slice(SUBJECT.length));
  return `## Form editor
You are in Templates › Forms, in the form editor, in a private conversation about the form "${form.name}" (form_id ${form.id}, ${form.status}${form.has_unpublished_changes ? ", with unpublished changes" : ""}). Requests here are about this form unless the user says otherwise. Its live preview is already displayed beside this conversation and refreshes each time you save, so do not show it again. Read the current draft with forms_get before editing; the user may also have edited it by hand since your last turn. You cannot see what the user typed into the preview.`;
}
