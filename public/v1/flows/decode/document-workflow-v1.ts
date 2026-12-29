/**
 * Decoder `document_workflow@1` (docs/architecture/flows.md, "The old-definition decoder"; flows-build-plan.md, phase
 * 4): a stored document workflow definition (`{ schema_version: 1, name, contract, steps[{ items, sections, when,
 * audience }], audiences }`: published workflow asset versions, a module's `workflow`, `document_workflow` library
 * entries) read as a schema-2 flow played in the `document_stepper` style. Stored definitions are immutable and exist
 * on production; they are read, never rewritten.
 *
 * - Steps keep their ids and order; "next" is the following step, and a step whose `when` (now `when_expr`) is not
 *   truthy is passed, as the stepper always did. A step's own settings beyond its items (description, preview,
 *   navigation title, `kind` sugar, `auto_skip_when_complete`...) are its `presentation`: the stored step, raw, less
 *   its items and sections (`presentation.step`), and which of those lists it had (`presentation.lists`). With the
 *   blocks' `doc` and `metadata.stored`, the stored definition is rebuilt exactly (`FirstMateDocumentPlan.stored`).
 * - `audience`: `internal` and `field` play to `staff`, `customer` to `customer`. Which of internal and field sees a
 *   step, section or item is still the stored list, read by the style (the renderers draw differently for field).
 * - Items become blocks by the mapping table (`blocks/documents.ts`): `writes` becomes `fills` and the answer's `key`
 *   (its path, dotted parts joined by `__`); `when` becomes `when_expr`; the stored item is the block's `doc`, verbatim.
 * - `sections` become `group` blocks (the section verbatim, less its items, in `doc`), followed by the step's own
 *   `items` (or, with none, one block from its `kind` sugar, `{ kind: "review" }`). The style draws them as the stepper
 *   did: the sections that show, or, when none shows an item, the step's own items.
 * - `audiences.<audience>.hide_steps` and `theme` are the `document_stepper` style's params (`audiences`).
 * - `produces` is what the caller says the document is (its module or template, from the document's `workflow_ref`);
 *   without one, `{ module: { id: "document" } }`: the document the run is for.
 *
 * - What is only shown (GP-746: `say`, `heading`, `image`, `note`, `widget`, `divider`) becomes the `say`, `note` or
 *   `widget` block that says it. A page whose words were only drawn (a `design`, with no item in its lists) is read as
 *   lines first (`FMWorkflowLines.page`).
 *
 * Pure and deterministic: the same stored bytes give the same flow (and `flowHash`); the input is never modified. A
 * change that would decode a stored definition differently is DOCUMENT_WORKFLOW_V1_DECODER + 1.
 */
export const DOCUMENT_WORKFLOW_V1_DECODER = 1;
import { DOCUMENT_ASK_INPUT, DOCUMENT_KIND_TO_BLOCK } from "../blocks/documents.js";
import { workflowLines } from "../../documents/workflows/lines.js";

type Json = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
/** A deep copy through JSON: what is stored is JSON, and the flow must never share objects with it. */
const copy = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
const ID = /^[A-Za-z0-9_.:-]+$/;
/** An id the flow schema accepts (letters, numbers, `_ . : -`, at most 80), derived deterministically. */
const safeId = (value: string, fallback: string) => {
  const cleaned = value.replace(/[^A-Za-z0-9_.:-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
  return cleaned && ID.test(cleaned) ? cleaned : fallback;
};
const without = (value: Json, keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

export type DocumentFlowProduces = { module: { id: string; version?: number }; document_type?: string; template_id?: string; title?: string };
export type DecodeDocumentWorkflowOptions = { produces?: DocumentFlowProduces; id?: string };

const DEFAULT_AUDIENCE = ["internal"];
const storedAudiences = (value: unknown) => { const list = array(value).map(text).filter(Boolean); return list.length ? list : null; };
/** internal and field are staff; customer is the customer. Order: staff first, as listed. */
function playAudience(list: string[]) {
  const out: Array<"staff" | "customer"> = [];
  for (const entry of list) { const mapped = entry === "customer" ? "customer" : entry === "internal" || entry === "field" ? "staff" : null; if (mapped && !out.includes(mapped)) out.push(mapped); }
  return out.length ? out : ["staff" as const];
}

/** One stored item as a block. `at` makes its id unique within the step. */
function itemBlock(item: Json, at: string, used: Set<string>): Json {
  const stored = text(item.kind).toLowerCase();
  const kind = DOCUMENT_KIND_TO_BLOCK[stored] || stored;
  const writes = text(item.writes);
  let blockId = safeId(text(item.id) || at, at);
  for (let n = 2; used.has(blockId); n += 1) blockId = `${safeId(text(item.id) || at, at).slice(0, 76)}_${n}`;
  used.add(blockId);
  const key = writes ? safeId(writes.replace(/^(params|outputs)\./, "").replace(/\[(\d+)\]/g, ".$1").split(".").join("__"), blockId) : "";
  const block: Json = { id: blockId, kind, label: text(item.label).slice(0, 300) };
  if (text(item.description)) block.description = text(item.description).slice(0, 1000);
  if (text(item.when)) block.when_expr = text(item.when).slice(0, 2000);
  if (writes) block.fills = writes;
  if (kind === "ask") {
    Object.assign(block, { key: key || blockId, input: DOCUMENT_ASK_INPUT[stored] || "text", required: item.required === true, placeholder: text(item.placeholder).slice(0, 200) });
    if (typeof item.options_from === "string" && text(item.options_from)) block.options_from = text(item.options_from).slice(0, 500);
  } else if (kind === "choice") {
    Object.assign(block, { key: key || blockId, required: item.required === true, display: "cards" });
    if (typeof item.options_from === "string" && text(item.options_from)) block.options_from = text(item.options_from).slice(0, 500);
    // Static options live in `doc` (they may be any strings); the block has none of its own, so it never routes.
    if (!block.options_from) block.options_from = "doc.options";
  } else if (kind === "action") {
    // generate_document: done when its step is completed (documents), as the published action documents.generate.
    Object.assign(block, { via: "action", action: "documents.generate", target: "project", input: copy(object(item.config)) });
  } else if (kind === "say") {
    // A heading and a picture are words to a player: `doc` says which line it is.
    const image = text(stored === "image" ? item.url : item.image).slice(0, 2000), heading = text(stored === "heading" ? item.text : item.heading).slice(0, 300);
    Object.assign(block, { text: stored === "say" ? text(item.text).slice(0, 4000) : "", ...(heading ? { heading } : {}), ...(image ? { image } : {}) });
  } else if (kind === "note") {
    block.text = text(item.text).slice(0, 4000);
  } else if (kind !== "review") {
    if (kind === "widget") Object.assign(block, { widget: text(item.widget), version: text(item.version) || "1", config: copy(object(item.config)) });
    if (key) block.key = key;
    if (item.required === true) block.required = true;
  }
  block.doc = copy(item);
  return block;
}

/** A page that was only drawn, its words kept nowhere else, as its lines; every other page as it is stored. */
function readStep(step: Json): Json {
  const items = [...array(step.items), ...array(step.sections).flatMap((section) => array(object(section).items))];
  return !items.length && !text(step.kind) && step.design && workflowLines().isDrawn(step) ? workflowLines().page(step) : step;
}

/** A stored document workflow definition as a schema-2 flow. */
export function decodeDocumentWorkflow(stored: unknown, options: DecodeDocumentWorkflowOptions = {}): Json {
  const definition = object(stored);
  const steps = array(definition.steps).map(object).filter((step) => text(step.id)).map(readStep);
  const contract = object(definition.contract);
  const audiences = copy(object(definition.audiences));
  const decodedSteps = steps.map((step, index) => {
    const stepId = text(step.id);
    const used = new Set<string>();
    const blocks: Json[] = [];
    array(step.sections).map(object).forEach((section, s) => {
      const sectionId = text(section.id) || `section_${s + 1}`;
      const group: Json = { id: safeId(`section.${sectionId}`, `section_${s + 1}`), kind: "group", title: text(section.title).slice(0, 200), layout: "stack",
        blocks: array(section.items).map(object).map((item, i) => itemBlock(item, `${sectionId}.${i + 1}`, used)),
        doc: copy(without(section, ["items"])) };
      used.add(String(group.id));
      if (text(section.when)) group.when_expr = text(section.when).slice(0, 2000);
      blocks.push(group);
    });
    const items = array(step.items).map(object);
    const sugar = !items.length && Boolean(text(step.kind));
    if (items.length) items.forEach((item, i) => blocks.push(itemBlock(item, `item.${i + 1}`, used)));
    // `kind` sugar stands in for items (the stepper draws it when the step has no items and no section shows any).
    else if (sugar) blocks.push(itemBlock({ kind: step.kind, ...object(step.item) }, "item.1", used));
    const audience = storedAudiences(step.audience) || DEFAULT_AUDIENCE;
    // The stored step, raw, less its items and sections, and which of those lists it had: the style reads its
    // settings (audience, description, preview...) from here, and the stored definition is rebuilt from it exactly.
    const presentation = { step: copy(without(step, ["items", "sections"])), lists: ["items", "sections"].filter((key) => Array.isArray(step[key])), ...(sugar ? { sugar: true } : {}) };
    return {
      id: safeId(stepId, `step_${index + 1}`),
      title: (text(step.title) || stepId).slice(0, 200),
      audience: playAudience(audience),
      ...(text(step.when) ? { when_expr: text(step.when).slice(0, 2000) } : {}),
      presentation,
      blocks,
      next: steps[index + 1] ? safeId(text(object(steps[index + 1]).id), `step_${index + 2}`) : null
    };
  });
  const playsTo = decodedSteps.flatMap((step) => step.audience);
  return {
    schema_version: 2,
    name: (text(definition.name) || "Document workflow").slice(0, 120),
    description: text(definition.description).slice(0, 1000),
    icon: "fa-file-signature",
    kind: "workflow",
    audience: playsTo.includes("staff") ? "staff" : "customer",
    style: { id: "document_stepper", params: { audiences } },
    start: decodedSteps[0]?.id || "step_1",
    steps: decodedSteps,
    outcomes: [],
    produces: copy(options.produces || { module: { id: "document" } }),
    contract: { inputs: copy(object(contract.params)), outputs: copy(object(contract.outputs)) },
    entry: {},
    metadata: {
      decoded_from: { key: "document_workflow", version: 1, decoder: DOCUMENT_WORKFLOW_V1_DECODER },
      ...(options.id ? { workflow: options.id } : {}),
      // The stored definition beyond its steps, verbatim (its full name, contract, audiences, completion...).
      stored: copy(without(definition, ["steps"]))
    }
  };
}
