// The template workspace (config `flow_template/template_edit`): a document template opened in Template Studio ›
// Templates is an agentic workspace about that template (subject `template`, one conversation per template): the
// conversation on the left, and beside it the template widgets (libraries/platform-widgets/template-widgets.js): the
// document itself in the document editor, filled with a sample job, and its settings, the same widgets the assistant
// opens anywhere with document_template_show. The agent changes the template with the shared assistant's
// document_template_* tools (documents/template-assistant.ts); every change is saved as the template's draft and the
// open editor follows it. Here: what the agent is told about the template on every turn and what is in it now. Its
// opening line and the replies offered to tap are the entry's (flows/editor-assistant.ts). A marketing design is a
// template too, so it opens here with its own ideas.

import { asArray, asObject, cleanText } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { registerEditorFlow, type EditorRecord } from "../flows/editor-assistant.js";
import { pageFacts } from "./document-facts.js";
import { readTemplateForEditing } from "./template-drafts.js";

export const TEMPLATE_EDIT_FLOW_ID = "template_edit";

export async function templateRecord(ctx: PlatformAuthContext, templateId: string): Promise<EditorRecord | null> {
  const editing = templateId ? await readTemplateForEditing(ctx.orgId, templateId).catch(() => null) : null;
  if (!editing) return null;
  const { template, definition } = editing, type = cleanText(template.document_type) || "generic", name = cleanText(template.name) || "this template";
  const asked = Object.entries(asObject(definition.params)), version = Number(template.current_version || 0);
  const params = asked.slice(0, 40).map(([key, def]) => `${key}${cleanText(asObject(def).label) ? ` (${cleanText(asObject(def).label)})` : ""}`).join(", ");
  const looks = asArray(asObject(asObject(definition.metadata).marketing).variants).length;
  return {
    name,
    facts: { ...pageFacts(definition), type, kind: type === "marketing" ? "design" : "template", published: version > 0, has_draft: editing.has_draft, asks: asked.length, looks, has_theme: !!cleanText(asObject(definition.theme_ref).theme_id) },
    context: `The open template: "${name}" (template_id ${cleanText(template.id)}), a ${type} template, ${version ? `published as version ${version}` : "never published"}${editing.has_draft ? ", with a draft not published yet" : ""}. ${asArray(definition.pages).length} page(s). Data it asks for: ${params || "none"}.

You are beside this template in the template editor. The document fills the page with a sample job in it (its sample lines, photos and amounts are not in the template). Clicking an item opens that item's settings on the right, and the settings button in the toolbar the template's own. Change it with the document_template_* tools: every change is saved as the template's draft and shows in the open editor at once. New documents use a change only after the template is published, which the person does with Publish or by asking you to (document_template_publish).

A line's quantity rule belongs to the price book, not to this template. When the person asks to change one: find the item with platform_invoke pricebook.item.read, say in one line what the rule will become and that it changes every proposal and materials list that uses it, and wait for their yes. Only then platform_invoke pricebook.item.calculation.set, which runs as them and is refused without their permission. The line items' full view shows the new result.`
  };
}
registerEditorFlow(TEMPLATE_EDIT_FLOW_ID, "template_id", templateRecord);
