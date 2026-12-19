// Which record and which of its fields a formula points at, and how to write one. The one place that knows how a
// document's data is addressed; names are fields.ts, sentences describe.ts.

import { asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { call, literal, parse, path, pathParts, type Ast, type VariableContext } from "./expression.js";
import {
  AGREEMENT_FIELDS, CALCULATION_FIELDS, capital, COMPANY_FIELDS, CONTACT_FIELDS, DOC_FIELDS, DOCUMENT_FIELDS, fieldFor, humanize, inSentence, listWords, lowered, PROJECT_DOCUMENT_FIELDS, PROJECT_FIELDS,
  type FieldType, type VariableField
} from "./fields.js";

/** What an organization's templates can reach, for one person (variables/catalog.ts builds it). */
export type VariableCatalog = {
  words: { customer: string; project: string; company: string; contact: string; primaryContact: string };
  contact: VariableField[];
  project: VariableField[];
  company: VariableField[];
  /** Roles its contacts have on projects. */
  roles: string[];
  documentTypes: Array<{ id: string; label: string; internal: boolean }>;
  documentType: string;
  /** The customer sees this kind of document, so what is for the company only is marked. */
  customerFacing: boolean;
  measurements: VariableField[];
};

export type ContactChoice = "primary" | "first" | { role: string };
export type DocumentChoice = { type: string; signed: boolean; order: "latest" | "first" };
export type Ref =
  | { on: "contact"; which: ContactChoice; field: string }
  | { on: "project"; field: string }
  | { on: "company"; field: string }
  | { on: "agreement"; field: string }
  | { on: "project_document"; which: DocumentChoice; field: string }
  | { on: "document"; field: string }
  | { on: "calculation"; field: string }
  | { on: "doc"; field: string }
  | { on: "answer"; key: string; field: string }
  | { on: "row"; as: string; list: string; field: string }
  | { on: "row_number"; as: string }
  | { on: "today"; field: "" };

/** Which agreement a document's account is read from (documents/account.ts `pick`). */
export const AGREEMENT_PICKS = [
  { id: "", label: "The main agreement", hint: "With every amount agreed on the project" },
  { id: "latest_signed", label: "Latest signed agreement", hint: "Only that one, and the change orders made to it" },
  { id: "first_signed", label: "First signed agreement", hint: "Only that one, and the change orders made to it" },
  { id: "latest_signed_contract", label: "Latest signed contract", hint: "Only that one, and the change orders made to it" },
  { id: "latest_signed_proposal", label: "Latest signed proposal", hint: "Only that one, and the change orders made to it" }
] as const;

export const accountDeclared = (context: VariableContext) => cleanText(asObject(context.params.account).source) === "project_account";

/** The list a row's formula repeats: "scope_rows" for coalesce(params.scope_rows, params.scope_items). */
export function listKey(source: string): string {
  const ast = parse(source);
  const first = (node: Ast | null): string => {
    if (!node) return "";
    if (node.type === "call" || node.type === "format") return (node.type === "call" ? node.args : [node.input]).map(first).find(Boolean) || "";
    const parts = pathParts(node);
    return parts ? (parts[0] === "params" ? parts.slice(1) : parts).join(".") : "";
  };
  return first(ast);
}

/** first(filter_by(filter_by(<list>, 'k', v), 'k2', v2)): the list's path and its conditions. */
function picked(ast: Ast): { list: string; order: "latest" | "first"; where: Record<string, unknown> } | null {
  if (ast.type !== "call" || (ast.name !== "first" && ast.name !== "last") || ast.args.length !== 1) return null;
  const where: Record<string, unknown> = {};
  let node = ast.args[0]!;
  while (node.type === "call" && node.name === "filter_by" && node.args.length === 3) {
    const [, key, value] = node.args;
    if (key?.type !== "literal" || value?.type !== "literal") return null;
    where[String(key.value)] = value.value;
    node = node.args[0]!;
  }
  const parts = pathParts(node);
  return parts ? { list: parts.join("."), order: ast.name === "first" ? "latest" : "first", where } : null;
}

export function refOf(ast: Ast, context: VariableContext): Ref | null {
  // A field of a chosen record: walk down to the choice.
  const fields: string[] = [];
  let node: Ast = ast;
  while (node.type === "member" || (node.type === "index" && node.index.type === "literal")) { fields.unshift(node.type === "member" ? node.property : String((node.index as { value: unknown }).value)); node = node.object; }
  const choice = picked(node);
  if (choice) {
    const field = fields.join("."), keys = Object.keys(choice.where);
    if (choice.list === "project.contacts" && choice.order === "latest") {
      if (!keys.length) return { on: "contact", which: "first", field };
      if (keys.length === 1 && choice.where.primary === true) return { on: "contact", which: "primary", field };
      if (keys.length === 1 && typeof choice.where.role === "string") return { on: "contact", which: { role: choice.where.role }, field };
    }
    if (choice.list === "project.job_documents" && keys.every((key) => key === "type" || key === "signed")) return { on: "project_document", which: { type: String(choice.where.type ?? ""), signed: choice.where.signed === true, order: choice.order }, field };
    return null;
  }
  const parts = pathParts(ast);
  if (!parts) return null;
  const [root, ...rest] = parts, field = rest.join(".");
  const row = [...context.rows].reverse().find((entry) => entry.as === root);
  if (row) return { on: "row", as: row.as, list: listKey(row.source), field };
  if (root === "index") return { on: "row_number", as: "" };
  if (root === "now") return { on: "today", field: "" };
  // A list's own name, read without the list around it (a component that is not on a page).
  if (!["params", "outputs", "computed", "theme", "org", "project", "customer", "doc", "checkout"].includes(root!)) return { on: "row", as: root!, list: "", field };
  if (!rest.length) return null;
  if (root === "customer") return { on: "contact", which: "primary", field };
  if (root === "project") return { on: "project", field };
  if (root === "org") return { on: "company", field };
  if (root === "doc") return { on: "doc", field };
  if (root === "computed") return { on: "calculation", field };
  if (root === "outputs") return { on: "answer", key: rest[0]!, field: rest.slice(1).join(".") };
  if (root !== "params") return null;
  if (rest[0] === "customer" && rest.length > 1) return { on: "contact", which: "primary", field: rest.slice(1).join(".") };
  if (rest[0] === "project" && rest.length > 1) return { on: "project", field: rest.slice(1).join(".") };
  if (rest[0] === "account" && rest.length > 1) return { on: "agreement", field: rest.slice(1).join(".") };
  return { on: "document", field };
}

const at = (root: string[], field: string) => path([...root, ...(field ? field.split(".") : [])]);
/** The formula for a reference, as new ones are written. */
export function refAst(ref: Ref): Ast {
  const inside = (base: Ast, field: string): Ast => field.split(".").filter(Boolean).reduce<Ast>((node, part) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(part) ? { type: "member", object: node, property: part } : { type: "index", object: node, index: literal(part) }, base);
  switch (ref.on) {
    case "contact": {
      if (ref.which === "primary") return at(["customer"], ref.field);
      const contacts = path(["project", "contacts"]);
      return inside(call("first", ref.which === "first" ? contacts : call("filter_by", contacts, literal("role"), literal(ref.which.role))), ref.field);
    }
    case "project_document": {
      let list = path(["project", "job_documents"]);
      if (ref.which.type) list = call("filter_by", list, literal("type"), literal(ref.which.type));
      if (ref.which.signed) list = call("filter_by", list, literal("signed"), literal(true));
      return inside(call(ref.which.order === "latest" ? "first" : "last", list), ref.field);
    }
    case "project": return at(["project"], ref.field);
    case "company": return at(["org"], ref.field);
    case "agreement": return at(["params", "account"], ref.field);
    case "document": return at(["params"], ref.field);
    case "calculation": return at(["computed"], ref.field);
    case "doc": return at(["doc"], ref.field);
    case "answer": return at(["outputs", ref.key], ref.field);
    case "row": return at([ref.as], ref.field);
    case "row_number": return path(["index"]);
    case "today": return path(["now"]);
  }
}
/** Two formulas that name the same thing (params.customer.name and customer.name). */
export const sameRef = (a: Ref, b: Ref) => JSON.stringify(a) === JSON.stringify(b);

// --- A reference's field, name and surroundings ---

const PARAM_TYPE: Record<string, FieldType> = { currency: "money", percent: "percent", number: "number", integer: "number", date: "date", datetime: "date", boolean: "yes_no", media: "image", image: "image", list: "list", payment_schedule: "list", phone: "phone", email: "email", address: "address", object: "record", entity: "record", measurements: "record" };
/** Details a template asks for (or is given), as fields: its own label first, then the platform's word for it. */
export function documentFields(context: VariableContext): VariableField[] {
  return Object.entries(context.params).filter(([key]) => !["customer", "project", "account"].includes(key)).map(([key, raw]) => {
    const def = asObject(raw), known = DOCUMENT_FIELDS.find((field) => field.key === key), guess = known || fieldFor([], key);
    const declared = PARAM_TYPE[cleanText(def.type)];
    return { ...guess, key, label: capital(cleanText(def.label) || (known ? known.label : humanize(key))), type: declared && !(declared === "record" && guess.type !== "text") ? declared : guess.type, unlisted: known?.unlisted === true || asObject(def).disabled === true };
  });
}
export function calculationFields(context: VariableContext): VariableField[] {
  return Object.keys(context.computed).map((key) => { const known = CALCULATION_FIELDS.find((field) => field.key === key); return known ? known : { ...fieldFor([], key), unlisted: false }; });
}

/** A picture is a record: its address or id is still the picture. */
const whole = (fields: VariableField[], key: string) => { const parent = key.replace(/\.(url|media_id)$/, ""); return parent !== key && !fields.some((field) => field.key === key) && fields.some((field) => field.key === parent) ? parent : key; };
export function refField(ref: Ref, catalog: VariableCatalog, context: VariableContext): VariableField {
  switch (ref.on) {
    case "contact": return fieldFor(catalog.contact, ref.field);
    case "project": return ref.field.startsWith("measurements.") ? measurementField(ref.field.slice(13), catalog) : fieldFor(catalog.project, ref.field);
    case "company": return fieldFor(catalog.company, ref.field);
    case "agreement": return fieldFor(AGREEMENT_FIELDS, ref.field);
    case "project_document": return fieldFor(PROJECT_DOCUMENT_FIELDS, ref.field);
    case "document": return ref.field.startsWith("measurements.") ? measurementField(ref.field.slice(13), catalog) : fieldFor([...documentFields(context), ...DOCUMENT_FIELDS], ref.field);
    case "calculation": return fieldFor([...calculationFields(context), ...CALCULATION_FIELDS], ref.field);
    case "doc": return fieldFor(DOC_FIELDS, ref.field);
    case "answer": return ref.field ? fieldFor([], ref.field) : { key: "", label: humanize(ref.key.replace(/^sig_/, "signature_")), type: "record" };
    case "row": return ref.field ? fieldFor(listWords(ref.list).fields, whole(listWords(ref.list).fields, ref.field)) : { key: "", label: `The whole ${inSentence(listWords(ref.list).one)}`, type: "record" };
    case "row_number": return { key: "", label: "Number in the list", type: "number" };
    case "today": return { key: "", label: "Today's date", type: "date" };
  }
}
function measurementField(key: string, catalog: VariableCatalog): VariableField {
  return catalog.measurements.find((field) => field.key === key) || { ...fieldFor([], key), type: "number" };
}

export const documentTypeLabel = (id: string, catalog: VariableCatalog) => id ? catalog.documentTypes.find((type) => type.id === id)?.label || humanize(id) : "Document";
export const documentChoiceLabel = (which: DocumentChoice, catalog: VariableCatalog) => `${which.order === "latest" ? "Latest" : "First"}${which.signed ? " signed" : ""} ${lowered(documentTypeLabel(which.type, catalog))}`;
export function contactLabel(which: ContactChoice, catalog: VariableCatalog) {
  return which === "primary" ? catalog.words.customer : which === "first" ? `First ${lowered(catalog.words.contact)}` : capital(which.role);
}

/** The name a person sees for a value: "Customer phone", "Latest signed contract title", "Line amount". */
export function refTitle(ref: Ref, catalog: VariableCatalog, context: VariableContext): string {
  const field = refField(ref, catalog, context);
  if (field.hidden) return "A field you can't see";
  const of = (owner: string) => `${owner} ${inSentence(field.label)}`;
  switch (ref.on) {
    case "contact": return field.label.toLowerCase().startsWith(contactLabel(ref.which, catalog).toLowerCase()) ? field.label : of(contactLabel(ref.which, catalog));
    case "project": return field.custom || ref.field.startsWith("measurements.") || ref.field === "measurements" || ref.field === "customer_name" ? field.label : of(catalog.words.project);
    case "company": return field.custom ? field.label : of(catalog.words.company);
    case "agreement": return field.key === "contract_cents" ? "Original agreement amount" : field.key === "contract_title" || field.key === "total_cents" ? of("Agreement") : field.label;
    case "project_document": return of(documentChoiceLabel(ref.which, catalog));
    case "row": return ref.field && field.type !== "yes_no" ? of(listWords(ref.list).one) : field.label;
    case "answer": return ref.field ? `${humanize(ref.key.replace(/^sig_/, "signature_"))}: ${inSentence(field.label)}` : field.label;
    default: return field.label;
  }
}
/** Only for the company: the customer would see it if it were printed in a document they get. */
export function refInternal(ref: Ref, catalog: VariableCatalog, context: VariableContext): boolean {
  return refField(ref, catalog, context).internal === true || (ref.on === "project_document" && catalog.documentTypes.find((type) => type.id === ref.which.type)?.internal === true);
}

export const paramDefs = (context: VariableContext): JsonObject => asObject(context.params);
