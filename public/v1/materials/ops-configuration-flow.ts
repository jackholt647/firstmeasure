// The Ops configuration editor as an agentic flow (GP-374, docs/architecture/flows.md, "Agentic flows" and "Agentic
// flows on a phone"; docs/architecture/global-assistant.md, "Material calculations").
//
// The editor (libraries/apps/materials/calculations-editor.js) is played by the agentic flow player as the flow
// `ops_configuration` (config library `flow_template/ops_configuration`): its conversation is the flow's
// (`agentic-flow:ops_configuration`, the organization's), its lists and Workflow tab are host widgets, and on a phone it
// walks the material groups as the flow's steps, each a host widget showing only that group's lines in the chat. The
// order of the groups, which lines each shows (`config: { list, groups, keys, exclude }`), the opening and the
// instructions are data in the template; this file adds what data cannot say: the calculations guide and the setup
// checklist (seeded from the flow's steps, so it follows their order), and the brand answer the opening's question gets
// without the model (GP-315). The material_calculations_* tools are the assistant's everywhere, as before.

import type { AgentRun } from "../agents/types.js";
import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import type { FlowDefinition } from "../flows/contracts.js";
import { readFlow } from "../flows/service.js";
import { AGENTIC_SUBJECT, pushWidgetRender, registerAgenticContext, registerAgenticPresets, replyOptions } from "../flows/agentic.js";
import { applyShingleBrand, calculationsGuideLines, SHINGLE_BRANDS } from "./calculations-assistant.js";
import { calculationsChecklistPrompt, readCalculationsChecklist, registerCalculationsChecklistSeed, updateCalculationsChecklist, type ChecklistItem, type ChecklistList } from "./calculations-checklist.js";

export const OPS_CONFIGURATION_FLOW_ID = "ops_configuration";
export const OPS_CONFIGURATION_SUBJECT = `${AGENTIC_SUBJECT}${OPS_CONFIGURATION_FLOW_ID}`;
const PERMISSION = "manage_company_settings";
const LISTS: ChecklistList[] = ["materials", "labor", "equipment"];

/** The setup checklist from the flow's steps, in their order: each step one item, its list the one its group widget shows. */
export function opsConfigurationChecklist(definition: Pick<FlowDefinition, "steps" | "agent">): Omit<ChecklistItem, "status">[] {
  const refs = new Map((definition.agent?.widgets || []).map((widget) => [widget.id, widget]));
  return (definition.steps || []).map((step) => {
    const list = (step.agent?.widgets || []).map((id) => cleanText(asObject(refs.get(id)?.config).list)).find((value) => LISTS.includes(value as ChecklistList)) as ChecklistList | undefined;
    return { id: step.id, label: cleanText(step.title) || step.id, list: list || "materials" };
  });
}
registerCalculationsChecklistSeed(OPS_CONFIGURATION_SUBJECT, async (ctx) => opsConfigurationChecklist((await readFlow(ctx.orgId, OPS_CONFIGURATION_FLOW_ID)).definition));

/** What the agent is told every turn in the flow's conversation, beside the flow itself (its steps and widgets). */
export async function opsConfigurationContext(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, PERMISSION)) return "Changing the Ops configuration needs permission to manage company settings: say so, and that someone who has it can make the change.";
  const checklist = await readCalculationsChecklist(ctx, OPS_CONFIGURATION_SUBJECT).catch(() => null);
  return `## Ops configuration (the organization's default work order)
The widgets are the organization's default work order, each line in plain English: materials by category (what every roof report and new work order buys), labor (the work each job includes, sized from the measurements, unpriced) and equipment (the dumpster and what else they bring), and the workflow (the scope-of-work questions, GP-298). The navigation metadata's lists names the lists on screen and line any line the user opened. The user is usually a roofer, not technical: talk about shingles, bundles and squares, never JSON, keys or formulas unless they ask.
- One group at a time: each step has a widget showing just that group's lines. With each question, show the step's widget with agentic_flow_show (open: true; not inline). On a desktop that brings those categories up in the lists beside you; on a phone (layout: phone) it draws just those lines in the chat under your message, so the person sees them while you talk about them. Never paste the lines into your message.
- The whole lists are the lists widget, and the questions the workflow widget: material_calculations_show switches to labor, equipment or the workflow, or brings up categories by name.
${calculationsGuideLines(checklist ? "their defaults: the next item on your setup checklist (below), whose items are the steps" : "the next step's group", "agentic_flow_reply_options")}
${checklist ? calculationsChecklistPrompt(checklist) : ""}`;
}
registerAgenticContext(OPS_CONFIGURATION_FLOW_ID, (ctx) => opsConfigurationContext(ctx));

/**
 * A tap on the opening's brand (GP-315, as the editor's own conversation answers it): the maker's usual line on the
 * shingles line, the next question (the starter strip) with its replies, and the shingles group shown again under it,
 * without the model. Anything else goes to the model.
 */
export async function opsConfigurationPreset(run: AgentRun, said: string, previous: JsonObject) {
  const brand = cleanText(said).toLowerCase();
  const data = asObject(previous.data);
  if (!SHINGLE_BRANDS.includes(brand) || ![cleanText(data.source), cleanText(data.repeats)].includes("agentic_flow_opening")) return null;
  const applied = await applyShingleBrand(run, brand);
  if (!applied) return null;
  try { await updateCalculationsChecklist(run.ctx!, OPS_CONFIGURATION_SUBJECT, { notes: { shingles: applied.line.label } }); } catch { /* a flow without a shingles step */ }
  // The group the opening showed (the flow's data names it), live under this answer.
  const group = (Array.isArray(data.renders) ? data.renders : []).map(asObject).find((render) => render.type === "agentic_widget" && cleanText(render.widget));
  if (group) pushWidgetRender(run, { widget: cleanText(group.widget), open: true });
  if (applied.starter) replyOptions(run, applied.starter.replies, "Or type the starter you use...");
  else replyOptions(run, [], "Tell me what to change...");
  return { content: `${applied.done}\n\n${applied.starter ? applied.starter.content : "What would you like to set up next?"}` };
}
registerAgenticPresets(OPS_CONFIGURATION_FLOW_ID, (run, said, { previous }) => opsConfigurationPreset(run, said, previous));
