// The Ops configuration editor as an agentic flow (GP-374, docs/architecture/flows.md, "Agentic flows" and "Agentic
// flows on a phone"; docs/architecture/global-assistant.md, "Material calculations").
//
// The editor (libraries/apps/materials/calculations-editor.js) is played by the agentic flow player as the flow
// `ops_configuration` (config library `flow_template/ops_configuration`): its conversation is the flow's
// (`agentic-flow:ops_configuration`, the organization's), its lists and Workflow tab are host widgets, and it walks the
// material groups as the flow's steps, each a host widget showing only that group's lines in the chat. The order of the
// groups, which lines each shows (`config: { list, groups, keys, exclude }`), the opening, what each step says and offers
// (`agent.say`, `agent.replies`) and the instructions are data in the template; this file adds what data cannot say: the
// calculations guide, the setup checklist (seeded from the flow's steps, so it follows their order), and the walk's taps
// answered without the model.
//
// The guided walk (GP-379, Jack): the opening asks "Just materials" or "Both" (the work orders too); then sloped shingle
// roofs a piece at a time: the shingles and dry-in side by side and the brand, the brand's own ice and water and
// underlayment offered (the template's `metadata.walk.brand_products`), how much ice and water, flashing, accessories and
// fasteners, pitch, other slopes, flat roofs, then "back to the lists or build the work orders?", and the work orders'
// own walk (tear-off, install, metal, other work, equipment). A tap on a step's reply is answered here: a brand or a
// product goes on the line (the same save the tools make), a reply with `next` enters the next step (its `say`, its
// group and its replies), and `metadata.walk.close` replies close the editor. Anything typed goes to the model, which is
// told the next step's words.

import type { AgentRun } from "../agents/types.js";
import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import type { FlowDefinition } from "../flows/contracts.js";
import { readFlow } from "../flows/service.js";
import { AGENTIC_SUBJECT, pushWidgetRender, registerAgenticContext, registerAgenticPresets, replyOptions } from "../flows/agentic.js";
import { applyLineProduct, applyShingleBrand, calculationsGuideLines, SHINGLE_BRANDS } from "./calculations-assistant.js";
import { calculationsChecklistPrompt, readCalculationsChecklist, registerCalculationsChecklistSeed, updateCalculationsChecklist, type ChecklistChange, type ChecklistItem, type ChecklistList } from "./calculations-checklist.js";
import { readMeasurementDefaults } from "./measurement-defaults.js";

export const OPS_CONFIGURATION_FLOW_ID = "ops_configuration";
export const OPS_CONFIGURATION_SUBJECT = `${AGENTIC_SUBJECT}${OPS_CONFIGURATION_FLOW_ID}`;
const PERMISSION = "manage_company_settings";
const LISTS: ChecklistList[] = ["materials", "labor", "equipment"];
/** The step a walk answer asked (kept in the reply's renders, so the next tap knows where it is), and closing the editor. */
export const OPS_STEP_RENDER = "ops_configuration_step";
export const OPS_CLOSE_RENDER = "ops_configuration_close";

type Definition = Pick<FlowDefinition, "steps" | "agent"> & { metadata?: JsonObject };
type Step = FlowDefinition["steps"][number];
type Suggestion = { label: string; product_id?: string };
type ProductStep = { line: string; name: string; generic_reply: string; generic_label: string };
/** The walk's data (`metadata.walk`): the opening replies that mean materials only, the replies that close the editor, the product steps and each brand's products. */
type Walk = { materialsOnly: string[]; close: string[]; products: Record<string, ProductStep>; brands: Record<string, Record<string, Suggestion[]>> };

const words = (value: unknown) => (Array.isArray(value) ? value : []).map((entry) => cleanText(entry)).filter(Boolean);
export function opsWalk(definition: Definition): Walk {
  const walk = asObject(asObject(definition.metadata).walk);
  const products = Object.fromEntries(Object.entries(asObject(walk.product_steps)).map(([id, value]) => {
    const step = asObject(value);
    return [id, { line: cleanText(step.line), name: cleanText(step.name) || cleanText(step.line), generic_reply: cleanText(step.generic_reply), generic_label: cleanText(step.generic_label) }];
  }).filter(([, step]) => (step as ProductStep).line));
  const brands = Object.fromEntries(Object.entries(asObject(walk.brand_products)).map(([brand, lines]) => [brand.toLowerCase(), Object.fromEntries(Object.entries(asObject(lines)).map(([line, list]) =>
    [line, (Array.isArray(list) ? list : []).map(asObject).map((entry) => ({ label: cleanText(entry.label), ...(cleanText(entry.product_id) ? { product_id: cleanText(entry.product_id) } : {}) })).filter((entry) => entry.label)]))]));
  return { materialsOnly: words(walk.materials_only).map((entry) => entry.toLowerCase()), close: words(walk.close).map((entry) => entry.toLowerCase()), products, brands };
}

/**
 * The setup checklist from the flow's steps, in their order: each step one item, its list the one its group widget shows,
 * or the step before's when it shows none (a question between groups belongs to the list it is in).
 */
export function opsConfigurationChecklist(definition: Pick<FlowDefinition, "steps" | "agent">): Omit<ChecklistItem, "status">[] {
  const refs = new Map((definition.agent?.widgets || []).map((widget) => [widget.id, widget]));
  let last: ChecklistList = "materials";
  return (definition.steps || []).map((step) => {
    const list = (step.agent?.widgets || []).map((id) => cleanText(asObject(refs.get(id)?.config).list)).find((value) => LISTS.includes(value as ChecklistList)) as ChecklistList | undefined;
    last = list || last;
    return { id: step.id, label: cleanText(step.title) || step.id, list: last };
  });
}
registerCalculationsChecklistSeed(OPS_CONFIGURATION_SUBJECT, async (ctx) => opsConfigurationChecklist((await readFlow(ctx.orgId, OPS_CONFIGURATION_FLOW_ID)).definition));

/** The shingle brand the organization's shingles line names (a key of the walk's brand products), or "". */
async function brandOf(orgId: string, walk: Walk) {
  const shingles = (await readMeasurementDefaults(orgId)).settings.materials.rules.find((rule) => rule.key === "shingles");
  const label = cleanText(shingles?.label).toLowerCase();
  return Object.keys(walk.brands).find((brand) => label.startsWith(brand)) || "";
}
/** What a product step offers first: the brand's own products for its line, at most three. */
const suggestionsFor = (walk: Walk, brand: string, step: Step) => {
  const product = walk.products[step.id];
  return product && brand ? (walk.brands[brand]?.[product.line] || []).slice(0, 3) : [];
};

/** What the agent is told every turn in the flow's conversation, beside the flow itself (its steps and widgets). */
export async function opsConfigurationContext(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, PERMISSION)) return "Changing the Ops configuration needs permission to manage company settings: say so, and that someone who has it can make the change.";
  const checklist = await readCalculationsChecklist(ctx, OPS_CONFIGURATION_SUBJECT).catch(() => null);
  const definition = await readFlow(ctx.orgId, OPS_CONFIGURATION_FLOW_ID).then((flow) => flow.definition as Definition, () => null);
  const walk = definition ? opsWalk(definition) : null;
  const brand = walk ? await brandOf(ctx.orgId, walk).catch(() => "") : "";
  const brands = walk ? Object.entries(walk.brands).map(([name, lines]) => `  - ${name}: ${Object.entries(lines).map(([line, list]) => `${line}: ${list.map((entry) => `${entry.label}${entry.product_id ? ` (${entry.product_id})` : ""}`).join(", ")}`).join("; ")}`).join("\n") : "";
  const nextId = checklist?.items.find((item) => item.status === "pending")?.id;
  const next = definition?.steps.find((step) => step.id === nextId);
  const nextWords = next?.agent?.say?.length ? `\n- The next step, ${next.title}: when you come to it, say its lines as written ("${next.agent.say.join(" ")}") and offer ${[...suggestionsFor(walk!, brand, next).map((entry) => entry.label), ...(next.agent.replies || []).map((reply) => reply.label)].map((label) => `"${label}"`).join(", ") || "short answers"} with agentic_flow_reply_options.` : "";
  return `## Ops configuration (the organization's default work order)
The widgets are the organization's default work order, each line in plain English: materials by category (what every roof report and new work order buys), labor (the work each job includes, sized from the measurements, unpriced) and equipment (the dumpster and what else they bring), and the workflow (the scope-of-work questions, GP-298). The navigation metadata's lists names the lists on screen and line any line the user opened. The user is usually a roofer, not technical: talk about shingles, bundles and squares, never JSON, keys or formulas unless they ask.
- One group at a time, in bite-sized pieces: each step has a widget showing just its group's lines. With each question, show the step's widget with agentic_flow_show (open: true; not inline). It is drawn in the conversation under your message, on a desktop as on a phone, and the groups shown before it fold away by themselves; the person can scroll back and open one again. Never paste the lines into your message.
- The whole lists (the lists widget) and the scope-of-work questions (the workflow widget) open beside the conversation: only when the person asks to see everything or a whole list, or when you change the questions. material_calculations_show does the same; do not use it to walk the groups.
- A change asked for at any point: show the group its line is in, make the change, and ask whether that looks good.
- Each step's own lines (its say) and answers are in the flow's data: say them as written when you come to the step, and offer its answers. A product step (ice and water, underlayment) offers the shingle brand's own products first, then the generic item.${brand ? ` Their shingles are ${brand}'s.` : ""}${brands ? `\n- Each brand's own products, by line:\n${brands}` : ""}${nextWords}
${calculationsGuideLines(checklist ? "their defaults: the next item on your setup checklist (below), whose items are the steps" : "the next step's group", "agentic_flow_reply_options")}
${checklist ? calculationsChecklistPrompt(checklist, { switchLists: false }) : ""}`;
}
registerAgenticContext(OPS_CONFIGURATION_FLOW_ID, (ctx) => opsConfigurationContext(ctx));

/**
 * The walk's taps answered without the model (GP-379; GP-315 for the brand): the opening's "Just materials" or "Both", a
 * brand, a product or the generic item, and any step reply with `next`, `open` or `say`. Each enters the next step as
 * the data says it, with its group shown under the answer, its replies (a product step: the brand's products first) and
 * the checklist kept. Anything else goes to the model.
 */
export async function opsConfigurationPreset(run: AgentRun, said: string, previous: JsonObject) {
  const ctx = run.ctx;
  if (!ctx) return null;
  const definition = await readFlow(ctx.orgId, OPS_CONFIGURATION_FLOW_ID).then((flow) => flow.definition as Definition, () => null);
  if (!definition?.steps?.length) return null;
  const steps = definition.steps, walk = opsWalk(definition);
  const data = asObject(previous.data), lower = cleanText(said).replace(/[.!]+$/, "").toLowerCase();
  const renders = (Array.isArray(data.renders) ? data.renders : []).map(asObject);
  const opening = [cleanText(data.source), cleanText(data.repeats)].includes("agentic_flow_opening");
  const replyOf = (step: Step | undefined) => step?.agent?.replies?.find((reply) => reply.label.toLowerCase() === lower);

  /** The checklist, changed only for items it has (a conversation older than the steps keeps its own). */
  const mark = async (change: ChecklistChange) => {
    try {
      const checklist = await readCalculationsChecklist(ctx, OPS_CONFIGURATION_SUBJECT);
      if (!checklist) return;
      const known = new Set(checklist.items.map((item) => item.id)), only = (ids?: string[]) => (ids || []).filter((id) => known.has(id));
      await updateCalculationsChecklist(ctx, OPS_CONFIGURATION_SUBJECT, { done: only(change.done), skipped: only(change.skipped), pending: only(change.pending),
        notes: Object.fromEntries(Object.entries(change.notes || {}).filter(([id]) => known.has(id))) });
    } catch { /* the checklist is the model's aid: a tap is answered without it */ }
  };
  /** Enters a step: its say after `lead`, its group shown (a step with one widget), its replies, and where the walk is. */
  const enter = async (index: number, lead: string[]) => {
    const step = steps[index];
    if (!step?.agent?.say?.length) return lead.length ? { content: lead.join("\n\n") } : null;
    const widgets = step.agent.widgets || [];
    if (widgets.length === 1) pushWidgetRender(run, { widget: widgets[0]!, open: true });
    const brand = walk.products[step.id] ? await brandOf(ctx.orgId, walk).catch(() => "") : "";
    replyOptions(run, [...suggestionsFor(walk, brand, step).map((entry) => entry.label), ...(step.agent.replies || []).map((reply) => reply.label)], step.agent.composer_placeholder || "Or tell me what to change...");
    run.renders.push({ type: OPS_STEP_RENDER, step: step.id });
    await mark({ pending: [step.id] });
    return { content: [...lead, ...step.agent.say].join("\n\n") };
  };

  // The opening: just the materials, or the work orders too; then the first step.
  if (opening && !SHINGLE_BRANDS.includes(lower)) {
    const offered = words(data.suggested_replies).map((entry) => entry.toLowerCase());
    if (!offered.includes(lower)) return null;
    if (walk.materialsOnly.includes(lower)) {
      const checklist = await readCalculationsChecklist(ctx, OPS_CONFIGURATION_SUBJECT).catch(() => null);
      const later = (checklist?.items || []).filter((item) => item.list !== "materials").map((item) => item.id);
      if (later.length) await mark({ skipped: later, notes: Object.fromEntries(later.map((id) => [id, "Just the materials for now"])) });
    }
    return enter(0, []);
  }
  // Where the walk is: the step its last answer entered, else the step that offers this reply (the model asked it).
  const asked = cleanText(renders.find((render) => render.type === OPS_STEP_RENDER)?.step);
  const index = asked ? steps.findIndex((step) => step.id === asked) : steps.findIndex((step) => !!replyOf(step) || (opening && (step.agent?.replies || []).some((reply) => SHINGLE_BRANDS.includes(reply.label.toLowerCase()))));
  const step = steps[index];
  if (!step) return null;
  const reply = replyOf(step);

  // A brand: the maker's usual line on the shingles line, then the next step (its products).
  if (SHINGLE_BRANDS.includes(lower) && (reply || opening)) {
    const applied = await applyShingleBrand(run, lower);
    if (!applied) return null;
    await mark({ done: [step.id], notes: { [step.id]: applied.line.label } });
    return enter(index + 1, [applied.done]);
  }
  // A product step: one of the brand's products, or the generic item.
  const product = walk.products[step.id];
  if (product) {
    const generic = lower === product.generic_reply.toLowerCase();
    const brand = generic ? "" : await brandOf(ctx.orgId, walk).catch(() => "");
    const picked = generic ? { label: product.generic_label } : suggestionsFor(walk, brand, step).find((entry) => entry.label.toLowerCase() === lower);
    if (picked?.label) {
      const applied = await applyLineProduct(run, product.line, picked).catch(() => null);
      if (!applied) return null;
      const lead = generic ? `Okay, I'll keep your ${product.name} generic.` : `Done: your ${product.name} is ${applied.label}.${applied.listed ? "" : " It isn't in your price book yet, so the line goes by that name."}`;
      await mark({ done: [step.id], notes: { [step.id]: applied.label } });
      return enter(index + 1, [lead]);
    }
  }
  if (!reply) return null;
  // Back to the lists (or all set): what it says, and the editor closes once it is read.
  if (walk.close.includes(lower)) {
    run.renders.push({ type: OPS_CLOSE_RENDER });
    await mark({ done: [step.id] });
    return { content: (reply.say || []).join("\n\n") || "Okay. Open Ops configuration again any time to change your lists." };
  }
  if (reply.open) pushWidgetRender(run, { widget: reply.open, open: true });
  if (reply.next) {
    await mark({ done: [step.id] });
    return enter(index + 1, reply.say || []);
  }
  if (reply.say?.length) {
    run.renders.push({ type: OPS_STEP_RENDER, step: step.id });
    return { content: reply.say.join("\n\n") };
  }
  run.renders = [];
  return null;
}
registerAgenticPresets(OPS_CONFIGURATION_FLOW_ID, (run, said, { previous }) => opsConfigurationPreset(run, said, previous));
