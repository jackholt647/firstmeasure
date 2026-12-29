// The assistant's wording edits, for everything made of DocModel nodes (GP-758): a template, a document, a marketing
// piece, a slide, a website page, a workflow's page. Pure: nothing is read or saved here.

import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { FMDocModel } from "./schemas.js";

export type Found = { node: JsonObject; parent: JsonObject | null; page: JsonObject | null; index: number };
export const find = (doc: JsonObject, id: string) => (id ? FMDocModel.findNode(doc, id) as Found | null : null);

/** Replace literal text in template blocks, never inside a {{binding}} or a bound run. */
export function replaceInBlocks(blocks: JsonObject[], findText: string, replace: string) {
  let count = 0;
  const out = blocks.map((block) => ({ ...block, runs: asArray(block.runs).map(asObject).map((run) => {
    if (cleanText(run.bind) || typeof run.text !== "string" || !run.text.includes(findText)) return run;
    const parts = run.literal === true ? [run.text] : run.text.split(/(\{\{[\s\S]*?\}\})/);
    const text = parts.map((part) => (part.startsWith("{{") && run.literal !== true ? part : part.split(findText).join(replace))).join("");
    if (text !== run.text) count += 1;
    return { ...run, text, ...(text.includes("{{") && !String(run.text).includes("{{") ? { literal: true } : {}) };
  }) }));
  return { blocks: out, count };
}

/**
 * Blanks drawn with underscores are a form to print and fill in by hand. What a job knows prints by itself, and what it
 * does not is asked once, so an assistant's new words never draw them unless the person wants lines to write on.
 */
/** "[your name]", "[company]": a gap left for somebody to notice, where a value prints by itself. */
export const BRACKET_GAP = /\[\s*(your|the|customer|client|homeowner|caller|company|business|name|first name|last name|rep|agent|address|date|time|amount|phone|number|insert)\b[^\]"]{0,40}\]/i;
export function refuseDrawnBlanks(text: unknown, byHand = false) {
  if (!byHand && (/_{4,}/.test(String(text ?? "")) || BRACKET_GAP.test(String(text ?? "")))) throw new Error("Never leave blanks: no underscores, no [words in brackets]. What FirstMate knows (names, the address, dates, amounts) is a filled-in value: find its {{...}} with document_template_variables_find. What only this document needs is asked when one is made: add it with document_template_set_data and print {{params.<key>}}. A signature is the item doc.signature (document_widget_place). Only when the person asked for lines to write on by hand: by_hand true. Nothing was saved.");
}

const PARAGRAPH_LOOK = ["style", "level", "style_ref", "list_style", "indent", "line_height", "space_before_pt", "space_after_pt", "first_line_indent_pt", "direction"];
export const paragraphBlocks = (text: string, like: JsonObject | null) => {
  // Line by line, so a heading over a smaller line stays one; further lines look like the last.
  const looks = asArray(asObject(like?.props).blocks).map(asObject);
  return cleanText(text).split(/\n{2,}|\n/).map((line, index) => {
    const look = asObject(looks[Math.min(index, looks.length - 1)]);
    return {
      id: FMDocModel.generateId("blk"), type: cleanText(look.type) || "paragraph", align: cleanText(look.align) || "left",
      ...Object.fromEntries(PARAGRAPH_LOOK.filter((key) => look[key] !== undefined && look[key] !== null && look[key] !== "").map((key) => [key, look[key]])),
      runs: [{ text: line }]
    };
  });
};

/**
 * An assistant's wording edits, applied to `definition` in place: each names a text node and gives find/replace (the rest
 * of the text keeps everything) or the whole new text, whose lines keep the look the text had. Throws, saying what is
 * wrong, before anything is saved.
 */
export function applyTextEdits(definition: JsonObject, wanted: unknown[]) {
  const edits = wanted.map(asObject).slice(0, 40);
  if (!edits.length) throw new Error("Say what to change.");
  for (const edit of edits) {
    const nodeId = cleanText(edit.node_id), node = find(definition, nodeId)?.node;
    if (!node || cleanText(node.type) !== "text") throw new Error(`${nodeId || "node_id"} is not a text here${node ? ` (it is a ${cleanText(node.type)})` : ""}. Nothing was saved.`);
    const props = asObject(node.props), current = asArray(props.blocks).map(asObject);
    if (cleanText(edit.find)) {
      const replaced = replaceInBlocks(current, String(edit.find), String(edit.replace ?? ""));
      if (!replaced.count) throw new Error(`"${cleanText(edit.find)}" is not in ${nodeId} as written (it may be split by styling: use text). Nothing was saved.`);
      node.props = { ...props, blocks: replaced.blocks };
    } else if (edit.text !== undefined) {
      // Each line keeps the look of the line that was there, so a heading over a smaller line stays one.
      node.props = { ...props, blocks: paragraphBlocks(String(edit.text), node).map((block, index) => {
        const like = asObject(current[Math.min(index, Math.max(0, current.length - 1))]), { text: _text, bind: _bind, binding: _binding, ...look } = asObject(asArray(like.runs)[0]);
        return { ...block, runs: block.runs.map((entry) => ({ ...look, ...entry })) };
      }) };
    } else throw new Error("Each edit needs find and replace, or text.");
  }
}
/** A whole definition for a model to change and send back; one too large to read whole says so instead of a cut one. */
export function fullDefinition(definition: JsonObject): JsonObject {
  const size = JSON.stringify(definition).length;
  return size <= 70_000 ? { definition } : { definition_too_large: `The whole definition is ${Math.round(size / 1000)} KB, too large to send back whole: change it with the layout and wording tools, node by node (set changes any property).` };
}
