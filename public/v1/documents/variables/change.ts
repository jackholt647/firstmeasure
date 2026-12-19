// Changing one step of a value: what is named changes, everything else in the formula stays as it was written.

import { asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { badRequest } from "../../platform/errors.js";
import { literal, nodeAt, parse, print, replaceAt, type VariableContext } from "./expression.js";
import type { DescribeScope } from "./describe.js";
import { accountDeclared, AGREEMENT_PICKS, refField, sameRef, type Ref } from "./references.js";
import { defaultFormats, formatChoices, readValue, writeValue, type ValueShape } from "./value.js";

export type VariableChange = {
  /** Which value inside the formula (a described part's `at`); the whole when left out. */
  at?: string;
  /** A step and one of its choices. */
  step?: string; choice?: string;
  format?: string;
  /** What prints when there is nothing; "" prints nothing. */
  empty?: string;
  /** New words for one of the formula's own texts. */
  text?: string;
};
export type VariableChanged = { expr: string; definition_patch: JsonObject | null };

const unknown = (what: string) => badRequest("document_variable_choice", `That ${what} is not one of the choices here.`);

function stepped(value: ValueShape, step: string, choice: string, scope: DescribeScope): Ref {
  const ref = value.ref;
  if (step === "field" && "field" in ref && ref.on !== "answer" && ref.on !== "today") {
    if (choice === ref.field) return ref;
    const next = { ...ref, field: choice } as Ref, field = refField(next, scope.catalog, scope.context);
    // A guessed name is not a field: only what is declared can be chosen, and never one this person cannot see.
    const declared = field.key === choice && (!!field.custom || !field.unlisted);
    if (field.hidden || !declared) throw unknown("field");
    return next;
  }
  if (ref.on === "contact" && step === "who") {
    if (choice === "primary" || choice === "first") return { ...ref, which: choice };
    const role = choice.startsWith("role:") ? choice.slice(5) : "";
    if (!role || !(scope.catalog.roles.includes(role) || (typeof ref.which === "object" && ref.which.role === role))) throw unknown("person");
    return { ...ref, which: { role } };
  }
  if (ref.on === "project_document" && step === "kind") {
    if (!scope.catalog.documentTypes.some((type) => type.id === choice)) throw unknown("document");
    return { ...ref, which: { ...ref.which, type: choice } };
  }
  if (ref.on === "project_document" && step === "which") {
    const match = /^(latest|first)(:signed)?$/.exec(choice);
    if (!match) throw unknown("document");
    return { ...ref, which: { ...ref.which, order: match[1] as "latest" | "first", signed: !!match[2] } };
  }
  throw unknown("step");
}

/** Which agreement the template is about: its printed title and every amount taken from it change together. */
export function pickAgreement(context: VariableContext, pick: string): JsonObject {
  if (!AGREEMENT_PICKS.some((entry) => entry.id === pick)) throw unknown("agreement");
  const { pick: _pick, ...account } = asObject(context.params.account);
  return { params: { account: { ...account, ...(accountDeclared(context) ? {} : { type: "object", source: "project_account" }), ...(pick ? { pick } : {}) } } };
}

export function changeVariable(expr: string, change: VariableChange, scope: DescribeScope): VariableChanged {
  const whole = parse(expr), at = cleanText(change.at), node = whole && nodeAt(whole, at);
  if (!whole || !node) throw badRequest("document_variable_unreadable", "That value can't be read. Choose a new one in its place.");
  const put = (next: ReturnType<typeof literal>): VariableChanged => ({ expr: print(replaceAt(whole, at, next)), definition_patch: null });
  if (change.text !== undefined) {
    if (node.type !== "literal" || typeof node.value !== "string") throw unknown("text");
    return put(literal(String(change.text)));
  }
  const value = readValue(node, scope.context);
  if (!value) throw badRequest("document_variable_steps", "Open one of the values it is made of to change it.");
  const field = refField(value.ref, scope.catalog, scope.context);
  if (field.hidden) throw badRequest("document_variable_hidden", "You can't see the field this prints, so you can't change it.");
  if (change.format !== undefined) {
    const choice = formatChoices(field.type, value.ref).find((entry) => entry.id === change.format);
    if (!choice) throw unknown("format");
    return put(writeValue({ ...value, formats: choice.formats }));
  }
  if (change.empty !== undefined) {
    const text = String(change.empty), number = typeof value.empty === "number" && /^-?\d+(\.\d+)?$/.test(text.trim());
    return put(writeValue({ ...value, empty: text === "" && value.empty === null ? null : number ? Number(text) : text }));
  }
  const step = cleanText(change.step), choice = String(change.choice ?? "");
  if (value.ref.on === "agreement" && step === "agreement") return { expr, definition_patch: pickAgreement(scope.context, choice) };
  const ref = stepped(value, step, choice, scope), next = refField(ref, scope.catalog, scope.context);
  if (sameRef(ref, value.ref)) return { expr, definition_patch: null };
  const sameKind = next.type === field.type;
  return put(writeValue({
    ref, own: value.own && (ref.on !== "contact" || ref.which === "primary"),
    // What stands in for an address is not what stands in for a phone number.
    fallbacks: sameKind ? value.fallbacks.filter((arm) => { const read = readValue(arm, scope.context); return !read || !sameRef(read.ref, ref); }) : [],
    formats: sameKind ? value.formats : defaultFormats(next.type, ref),
    empty: sameKind || typeof value.empty !== "string" ? value.empty : value.empty.trim() ? "" : value.empty
  }));
}
