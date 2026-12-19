// The template workspace (config `flow_template/template_edit`): a document template opened in Template Studio ›
// Templates is an agentic workspace about that template (subject `template`, one conversation per template): the
// conversation on the left, and beside it the template widgets (libraries/platform-widgets/template-widgets.js): the
// document itself in the document editor, filled with a sample job, and its settings, the same widgets the assistant
// opens anywhere with document_template_show. The agent changes the template with the shared assistant's
// document_template_* tools (documents/template-assistant.ts); every change is saved as the template's draft and the
// open editor follows it. Here: what the agent is told about the template on every turn, its opening line and the
// answers offered to tap.

import { asArray, asObject, cleanText } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../flows/agentic.js";
import { readTemplateForEditing } from "./template-drafts.js";

export const TEMPLATE_EDIT_FLOW_ID = "template_edit";

const read = (ctx: PlatformAuthContext, templateId: string) => templateId ? readTemplateForEditing(ctx.orgId, templateId).catch(() => null) : Promise.resolve(null);
const REPLIES = ["Tighten the wording", "Add a warranty section", "Show me what each page says"];
const PLACEHOLDER = "Say what to change...";

export async function templateContext(ctx: PlatformAuthContext, templateId: string) {
  const editing = await read(ctx, templateId);
  if (!editing) return "";
  const { template, definition } = editing;
  const params = Object.entries(asObject(definition.params)).slice(0, 40).map(([key, def]) => `${key}${cleanText(asObject(def).label) ? ` (${cleanText(asObject(def).label)})` : ""}`).join(", ");
  return `The open template: "${cleanText(template.name)}" (template_id ${cleanText(template.id)}), a ${cleanText(template.document_type) || "generic"} template, ${Number(template.current_version || 0) ? `published as version ${Number(template.current_version)}` : "never published"}${editing.has_draft ? ", with a draft not published yet" : ""}. ${asArray(definition.pages).length} page(s). Data it asks for: ${params || "none"}.

You are beside this template in the template editor. The document fills the page with a sample job in it (its sample lines, photos and amounts are not in the template). Clicking an item opens that item's settings on the right, and the settings button in the toolbar the template's own. Change it with the document_template_* tools: every change is saved as the template's draft and shows in the open editor at once. New documents use a change only after the template is published, which the person does with Publish or by asking you to (document_template_publish).

A line's quantity rule belongs to the price book, not to this template. When the person asks to change one: find the item with platform_invoke pricebook.item.read, say in one line what the rule will become and that it changes every proposal and materials list that uses it, and wait for their yes. Only then platform_invoke pricebook.item.calculation.set, which runs as them and is refused without their permission. The line items' full view shows the new result.`;
}

registerAgenticOpening(TEMPLATE_EDIT_FLOW_ID, async (ctx, subject, lines) => {
  const editing = await read(ctx, cleanText((subject as { template_id?: string }).template_id));
  if (!editing) return lines;
  return [{ content: `This is your ${cleanText(editing.template.name) || "template"}. Tell me what to change and I'll do it here, or edit the document yourself.`, suggested_replies: REPLIES, composer_placeholder: PLACEHOLDER }];
});
registerAgenticContext(TEMPLATE_EDIT_FLOW_ID, (ctx, about) => templateContext(ctx, cleanText(about.template_id)));
registerAgenticReopen(TEMPLATE_EDIT_FLOW_ID, async (ctx, { record }) => {
  const editing = await read(ctx, record);
  return editing ? { content: `What would you like to change on ${cleanText(editing.template.name) || "this template"}?`, suggested_replies: REPLIES, composer_placeholder: PLACEHOLDER } : null;
});
registerAgenticDone(TEMPLATE_EDIT_FLOW_ID, () => true);
