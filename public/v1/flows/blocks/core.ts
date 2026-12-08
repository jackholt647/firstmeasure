import { z } from "zod";
import { badRequest } from "../../platform/errors.js";
import { envelope, id, label, leafBlockUnion, registerBlockKind, savesTo, type AnyBlock } from "./registry.js";

/**
 * Core block kinds (docs/architecture/flows.md, mapping table): words, questions, choices that route, outcomes, end
 * buttons and groups. None has an effect; every audience may play them except `note` (said to the person playing).
 * Renderers: `libraries/flows/blocks/core.js`.
 */
const text = (value: unknown) => String(value ?? "").trim();
/** Input kinds match the form item kinds so website forms rebuild onto them (phase 3). */
export const ASK_INPUTS = ["text", "paragraph", "number", "money", "percent", "select", "multi", "yes_no", "date", "phone", "email", "address"] as const;
export const BUTTONS = ["open_project", "open_contact", "go_to", "restart", "start_flow", "close"] as const;
export const optionSchema = z.object({ id, label: label(160), to: id.optional(), outcome: id.optional(),
  /** Drawn by `choice` `display: tiles` (the setups' choice row): an icon and a line under the label. */
  icon: z.string().trim().max(60).regex(/^fa-[a-z0-9-]+$/).optional(), description: label(300).optional(),
  /**
   * The answer this option gives, when it is not its id (phase 3: a decoded form option's stored `value`, which may hold
   * spaces); a picture drawn on the option's card (`ask` `display: cards`, form options).
   */
  value: z.string().trim().min(1).max(80).optional(), image: z.string().trim().max(2000).optional() }).strict();

export const sayBlock = z.object({ ...envelope, kind: z.literal("say"), text: z.string().trim().max(4000),
  /** Optional, from form `content` (phase 3): a heading above the words and an image. */
  heading: z.string().trim().max(300).optional(), image: z.string().trim().max(2000).optional() }).strict();
export const noteBlock = z.object({ ...envelope, kind: z.literal("note"), text: z.string().trim().max(4000) }).strict();
export const askBlock = z.object({ ...envelope, kind: z.literal("ask"), key: id, input: z.enum(ASK_INPUTS).default("text"), options: z.array(optionSchema).max(60).default([]),
  required: z.boolean().default(false), placeholder: label(200), saves_to: savesTo.optional(),
  /** number and money: the smallest and largest answer accepted. */
  min: z.number().finite().optional(), max: z.number().finite().optional(),
  /** Options read when the block is drawn: a document model expression (a document flow's `options_from`). */
  options_from: z.string().trim().max(500).optional(),
  /** select and multi (phase 3, a form's `style`): options as cards, a list or a dropdown. A style draws its default without it. */
  display: z.enum(["cards", "list", "dropdown"]).optional(),
  /** number and money: the unit shown beside the box ("sq ft"). */
  unit: z.string().trim().max(40).optional() }).strict();
export const choiceBlock = z.object({ ...envelope, kind: z.literal("choice"), key: id, options: z.array(optionSchema).max(20).default([]), required: z.boolean().default(true),
  saves_to: savesTo.optional(),
  /**
   * `tiles`: the setups' shared choice row (GP-46, `.gxs-choices`): tall tiles side by side, stacked on a phone.
   * `cards`: a document's package cards (a document flow's `choice_group`), which do not route.
   */
  display: z.enum(["buttons", "tiles", "cards"]).optional(),
  /** Options read when the block is drawn (a document model expression); then `options` may be empty. */
  options_from: z.string().trim().max(500).optional() }).strict();
export const buttonsBlock = z.object({ ...envelope, kind: z.literal("buttons"),
  buttons: z.array(z.object({ kind: z.enum(BUTTONS), label: label(80), target: z.string().trim().max(500).default("") }).strict()).min(1).max(6),
  auto: z.enum(BUTTONS).optional() }).strict();
export const outcomeBlock = z.object({ ...envelope, kind: z.literal("outcome"), outcome: id }).strict();
/** A block that holds blocks, one level: layout only, never a page (a document step's `sections`). */
export const groupBlock = z.object({ ...envelope, kind: z.literal("group"), title: label(200), layout: z.enum(["stack", "row"]).default("stack"),
  blocks: z.array(z.lazy(() => leafBlockUnion())).max(40).default([]) }).strict();

export type SayBlock = z.infer<typeof sayBlock>;
export type NoteBlock = z.infer<typeof noteBlock>;
export type AskBlock = z.infer<typeof askBlock>;
export type ChoiceBlock = z.infer<typeof choiceBlock>;
export type ButtonsBlock = z.infer<typeof buttonsBlock>;
export type OutcomeBlock = z.infer<typeof outcomeBlock>;
export type GroupBlock = Omit<z.infer<typeof groupBlock>, "blocks"> & { blocks: AnyBlock[] };

const options = (block: AnyBlock) => (Array.isArray(block.options) ? block.options : []) as Array<{ id: string; value?: string }>;
/** What an option answers: its `value` when it has one (a decoded form option), else its id. */
export const optionAnswer = (option: { id: string; value?: string }) => option.value ?? option.id;
/** One answer coerced to its input; throws with the question's label when it does not fit. */
function answerFor(block: AnyBlock, raw: unknown) {
  // A document flow's answer fills the deliverable, which is the authority for it (flows.md, "Document flows"): the
  // document's own writers and contract check it, so it is passed through as typed.
  if (block.fills) return raw;
  const empty = raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && !raw.length);
  const name = text(block.label) || text(block.key);
  if (empty) { if (block.required) throw badRequest("flow_answer_required", `${name} needs an answer.`); return undefined; }
  const ids = new Set(options(block).map(optionAnswer));
  if (block.kind === "choice" || block.input === "select") {
    if (!ids.has(text(raw))) throw badRequest("flow_answer_invalid", `${name}: pick one of the choices.`);
    return text(raw);
  }
  switch (block.input) {
    case "multi": { const list = (Array.isArray(raw) ? raw : [raw]).map(text); if (list.some((entry) => !ids.has(entry))) throw badRequest("flow_answer_invalid", `${name}: pick from the choices.`); return list; }
    case "number": case "money": {
      const number = Number(raw);
      if (!Number.isFinite(number)) throw badRequest("flow_answer_invalid", `${name} needs a number.`);
      const { min, max } = block as { min?: number; max?: number };
      if (min !== undefined && number < min) throw badRequest("flow_answer_invalid", `${name} must be at least ${min}.`);
      if (max !== undefined && number > max) throw badRequest("flow_answer_invalid", `${name} must be at most ${max}.`);
      return number;
    }
    case "yes_no": return raw === true || raw === "yes" || raw === "true";
    case "email": { const value = text(raw).toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw badRequest("flow_answer_invalid", `${name} needs an email address.`); return value; }
    default: return text(raw).slice(0, 4000);
  }
}
const ASK_VALUE: Record<string, Record<string, unknown>> = { number: { type: "number" }, money: { type: "number" }, yes_no: { type: "boolean" }, multi: { type: "array", items: { type: "string" } } };

const ANY = ["staff", "customer", "public"] as const;
registerBlockKind({ kind: "say", family: "core", title: "Words", description: "Words to read out (a call) or show (a workflow, a form).", schema: sayBlock, collects: false, value: () => null, audiences: ANY, needs: {}, effects: "none" });
registerBlockKind({ kind: "note", family: "core", title: "Note", description: "Guidance for the person playing, never shown to a customer or the public.", schema: noteBlock, collects: false, value: () => null, audiences: ["staff"], needs: {}, effects: "none" });
registerBlockKind({ kind: "ask", family: "core", title: "Question", description: "One answer: text, a number, a date, a pick from options...", schema: askBlock, collects: true,
  value: (block) => ASK_VALUE[text(block.input)] || { type: "string" }, audiences: ANY, needs: {}, effects: "none", answer: answerFor });
registerBlockKind({ kind: "choice", family: "core", title: "Choice", description: "Options that decide where the flow goes next or how it ends.", schema: choiceBlock, collects: true,
  value: () => ({ type: "string" }), audiences: ANY, needs: {}, effects: "none", answer: answerFor,
  validate: (block) => !options(block).length && !text(block.options_from) ? [{ path: ["options"], message: "Add at least one option." }] : [] });
registerBlockKind({ kind: "buttons", family: "core", title: "End buttons", description: "What the person may do when the run ends: open the project, start another flow, close.", schema: buttonsBlock, collects: false,
  value: () => null, audiences: ["staff", "customer"], needs: {}, effects: "none" });
registerBlockKind({ kind: "outcome", family: "core", title: "Outcome", description: "Ends the run with an outcome; the outcome's effects are the organization's automations.", schema: outcomeBlock, collects: false, value: () => null, audiences: ["staff"], needs: {}, effects: "authored" });
registerBlockKind({ kind: "group", family: "core", title: "Group", description: "Blocks shown together under a title (layout only).", schema: groupBlock, collects: false, value: () => null, audiences: ANY, needs: {}, effects: "none" });
