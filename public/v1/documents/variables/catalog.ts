// Everything a template can print, for one organization and one person: the platform's fields (fields.ts), the
// organization's custom fields, the roles its contacts have, its words, and a sample job for what each looks like.

import { asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { contactRoles } from "../../contacts/records.js";
import { canReadField, definitions } from "../../custom_fields/records.js";
import type { FieldEntity } from "../../custom_fields/owners.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { readTerminologyMappings } from "../../platform/localization/terminology-settings.js";
import { terminologyDefault, terminologyOverride } from "../../platform/localization/terminology.js";
import type { PublicationContext } from "../../platform/publication/contracts.js";
import { listMeasurementDefinitions } from "../../platform/publication/measurement-schemas.js";
import { readOrganization } from "../../platform/storage.js";
import { badRequest } from "../../platform/errors.js";
import { FMDocModel } from "../schemas.js";
import { documentTypeIsPrivate, listDocumentTypes } from "../types/registry.js";
import { builtinPreviews } from "../widgets/samples.js";
import { sampleOf, type DescribeScope } from "./describe.js";
import { print, type VariableContext } from "./expression.js";
import { AGREEMENT_FIELDS, capital, COMPANY_FIELDS, CONTACT_FIELDS, DOC_FIELDS, humanize, inSentence, listWords, lowered, PROJECT_DOCUMENT_FIELDS, PROJECT_FIELDS, type FieldType, type VariableField } from "./fields.js";
import { accountDeclared, calculationFields, documentFields, documentTypeLabel, listKey, refField, refInternal, refTitle, type Ref, type VariableCatalog } from "./references.js";
import { defaultFormats, writeValue } from "./value.js";

const FIELD_TYPES: Record<string, FieldType> = {
  text: "text", multiline: "text", email: "email", phone: "phone", platform_phone: "phone", url: "text", number: "number", integer: "number", currency: "dollars", percentage: "percent", slider: "number",
  date: "date", datetime: "date", timezone: "text", boolean: "yes_no", toggle: "yes_no", select: "text", radio: "text", tags: "text", formula: "text"
};
/** Documents that stay inside the company (a purchase order goes to a supplier): what is internal may be printed. */
const COMPANY_DOCUMENTS = new Set(["work_order", "report", "payroll_report", "shopping_list", "purchase_order"]);

async function customFields(ctx: PlatformAuthContext, branchId: string, entity: FieldEntity): Promise<VariableField[]> {
  const publication = { auth: ctx, organizationId: ctx.orgId, branchId, executionKind: "api", mode: "evaluate" } satisfies PublicationContext;
  return (await definitions(ctx.orgId, branchId, entity)).filter((field) => field.enabled !== false).map((field): VariableField => {
    const path = cleanText(field.path || field.key), type = FIELD_TYPES[cleanText(field.type)], label = cleanText(field.label), hidden = !canReadField(publication, field);
    return {
      key: `custom_field_values.${path}`, label: capital(label && label !== path ? label : humanize(path.split(".").pop()!)), type: type || "record", custom: true,
      ...(hidden ? { hidden: true } : {}), ...(type && !hidden && field.builtin !== true ? {} : { unlisted: true }), ...(field.private === true || cleanText(field.read_permission) ? { internal: true } : {}), words: "custom field"
    };
  });
}

const UNITS: Record<string, string> = { ft: "In feet", ft2: "In square feet", roofing_square: "In roofing squares" };

export async function loadCatalog(ctx: PlatformAuthContext, options: { documentType?: string; branchId?: string } = {}): Promise<VariableCatalog> {
  const branchId = cleanText(options.branchId) || "default", documentType = cleanText(options.documentType) || "generic";
  const [contact, project, company, roles, mappings] = await Promise.all([
    customFields(ctx, branchId, "contact"), customFields(ctx, branchId, "project"), customFields(ctx, branchId, "organization"), contactRoles(ctx.orgId), readTerminologyMappings(ctx.orgId, branchId)
  ]);
  const word = (key: string, fallback: string) => cleanText(terminologyOverride(key, "en-US", mappings)) || cleanText(terminologyDefault(key)) || fallback;
  return {
    words: { customer: word("contacts.customer", "Customer"), project: word("projects.project", "Project"), company: "Company", contact: word("contacts.contact", "Contact"), primaryContact: word("contacts.primary_contact", "Primary contact") },
    contact: [...CONTACT_FIELDS, ...contact], project: [...PROJECT_FIELDS, ...project], company: [...COMPANY_FIELDS, ...company], roles: roles.filter((role) => !/^(primary|customer)$/i.test(role)),
    documentTypes: listDocumentTypes().filter((type) => type.id !== "generic").map((type) => ({ id: type.id, label: capital(lowered(type.label)), internal: documentTypeIsPrivate(type.id) || COMPANY_DOCUMENTS.has(type.id) })),
    documentType, customerFacing: !COMPANY_DOCUMENTS.has(documentType) && !documentTypeIsPrivate(documentType),
    measurements: listMeasurementDefinitions().filter((entry) => entry.key).map((entry) => ({ key: entry.key!, label: capital(entry.label), type: "number", hint: UNITS[entry.unit], words: "measurement" }))
  };
}

/** The page says where a value sits; nothing in it is trusted beyond its shape. */
export function contextFrom(value: unknown): VariableContext {
  const source = asObject(value), computed: JsonObject = {};
  for (const [key, formula] of Object.entries(asObject(source.computed)).slice(0, 200)) if (typeof formula === "string" && formula.length <= 4000) computed[key] = formula;
  const rows = (Array.isArray(source.rows) ? source.rows : []).slice(0, 8).map(asObject).map((row) => ({ as: cleanText(row.as), source: cleanText(row.source) })).filter((row) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(row.as));
  const params = asObject(source.params);
  if (Object.keys(params).length > 400) throw badRequest("document_variable_context", "This template asks for too many details.");
  return { params, computed, rows };
}

const SAMPLES: Partial<Record<FieldType, unknown>> = { dollars: 1250, date: new Date().toISOString().slice(0, 10), number: 24, percent: 10, yes_no: true, phone: "(555) 010-4455", email: "jordan@example.com" };
/** The sample job the editor draws with, and a value for each custom field this person may see. Never a real customer's. */
export async function sampleScope(ctx: PlatformAuthContext, catalog: VariableCatalog, context: VariableContext): Promise<JsonObject> {
  const org = asObject(await readOrganization(ctx.orgId).catch(() => null));
  const previews = builtinPreviews() as unknown as { scope(definition: JsonObject, org?: JsonObject): JsonObject; people(roles: string[]): JsonObject[]; jobDocuments(types: string[]): JsonObject[] };
  const scope = previews.scope({ params: context.params }, cleanText(org.name) ? { name: cleanText(org.name) } : {});
  const own = (fields: VariableField[]) => {
    const values: JsonObject = {};
    for (const field of fields) if (field.custom && !field.hidden) FMDocModel.setPath(values, field.key.slice("custom_field_values.".length), field.type === "record" ? null : SAMPLES[field.type] ?? field.label);
    return values;
  };
  const data: JsonObject = {
    ...scope, now: new Date().toISOString(),
    customer: { ...asObject(scope.customer), custom_field_values: own(catalog.contact) }, org: { ...asObject(scope.org), logo_url: "logo", custom_field_values: own(catalog.company) },
    project: { ...asObject(scope.project), custom_field_values: own(catalog.project), contacts: previews.people(catalog.roles), job_documents: previews.jobDocuments(catalog.documentTypes.map((type) => type.id)) },
    doc: { ...asObject(scope.doc), title: documentTypeLabel(catalog.documentType, catalog), sent_at: SAMPLES.date, signed_at: SAMPLES.date, expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10), valid_days: 30 }
  };
  const params = asObject(data.params);
  // What a template was not asked for directly but can print: the agreement, once it is chosen.
  if (!params.account) params.account = asObject(asObject(previews.scope({ params: { account: {} } })).params).account;
  data.params = params;
  const full = FMDocModel.buildScope(data), computed: JsonObject = {};
  full.computed = computed;
  for (let pass = 0; pass < 2; pass += 1) for (const [key, formula] of Object.entries(context.computed)) { const value = FMDocModel.evaluateSafe(String(formula), full, undefined); if (value !== undefined) computed[key] = value; }
  for (const row of context.rows) {
    const list = FMDocModel.evaluateSafe(row.source.replace(/^\{\{([\s\S]*)\}\}$/, "$1"), full, []);
    full[row.as] = (Array.isArray(list) ? list[0] : list) ?? {};
  }
  full.index = 1;
  return full;
}

export async function describeScope(ctx: PlatformAuthContext, options: { documentType?: string; branchId?: string; context: VariableContext }): Promise<DescribeScope> {
  const catalog = await loadCatalog(ctx, options);
  return { catalog, context: options.context, sample: await sampleScope(ctx, catalog, options.context) };
}

// --- What can be chosen ---

export type Variable = { expr: string; title: string; sample: string | null; hint?: string; words?: string; type: FieldType; internal?: boolean; definition_patch?: JsonObject };
export type VariableGroup = { id: string; label: string; items: Variable[] };
export type Accepts = "text" | "image" | "list";

/** Adds what a template needs before a value can be read: the agreement's figures ride on its account. */
export const patchFor = (ref: Ref, context: VariableContext): JsonObject | null => ref.on === "agreement" && !accountDeclared(context) ? { params: { account: { ...asObject(context.params.account), type: "object", source: "project_account" } } } : null;

const matches = (type: FieldType, accepts: Accepts) => accepts === "text" ? !["image", "list", "record"].includes(type) : type === accepts;

/** What of the company a marketing piece is given (documents/marketing/public-data.ts publicCompany). */
const PUBLIC_COMPANY = new Set(["name", "phone", "email", "address", "website", "city", "logo_url"]);

/** Every value a template can print here, in the groups the picker shows. */
export function listVariables(scope: DescribeScope, accepts: Accepts = "text"): VariableGroup[] {
  const { catalog, context } = scope;
  const item = (ref: Ref): Variable | null => {
    const field = refField(ref, catalog, context);
    if (field.hidden || field.unlisted || !matches(field.type, accepts)) return null;
    const expr = print(writeValue({ ref, own: false, fallbacks: [], formats: accepts === "text" ? defaultFormats(field.type, ref) : [], empty: null })), patch = patchFor(ref, context);
    return { expr, title: refTitle(ref, catalog, context), sample: accepts === "image" ? null : sampleOf(expr, scope), type: field.type, ...(field.hint ? { hint: field.hint } : {}), ...(field.words ? { words: field.words } : {}), ...(catalog.customerFacing && refInternal(ref, catalog, context) ? { internal: true } : {}), ...(patch ? { definition_patch: patch } : {}) };
  };
  const group = (id: string, label: string, refs: Ref[]): VariableGroup => {
    const seen = new Set<string>();
    return { id, label, items: refs.map(item).filter((entry): entry is Variable => !!entry && !seen.has(entry.title) && !!seen.add(entry.title)) };
  };
  // Marketing is public: it can print the company and what the design asks for, and nothing of a job (marketing/public-data.ts).
  if (catalog.documentType === "marketing") return [
    group("document", "This piece", [...documentFields(context).map((field): Ref => ({ on: "document", field: field.key })), { on: "today", field: "" }]),
    group("company", `Your ${lowered(catalog.words.company)}`, catalog.company.filter((field) => PUBLIC_COMPANY.has(field.key)).map((field) => ({ on: "company", field: field.key })))
  ].filter((entry) => entry.items.length);
  const names: Array<[string, string]> = [["first_name", "first name"], ["last_name", "last name"]];
  const customer = group("customer", catalog.words.customer, catalog.contact.filter((field) => field.key !== "role").map((field) => ({ on: "contact", which: "primary", field: field.key })));
  const full = customer.items.findIndex((entry) => entry.expr === "customer.name");
  if (full >= 0) customer.items.splice(full + 1, 0, ...names.map(([format, words]) => ({ ...customer.items[full]!, expr: `customer.name | ${format}`, title: `${catalog.words.customer} ${words}`, sample: sampleOf(`customer.name | ${format}`, scope) })));
  return [
    ...[...context.rows].reverse().map((row) => { const list = listKey(row.source), words = listWords(list); return group(`row:${row.as}`, `This ${inSentence(words.one)}`, words.fields.map((field) => ({ on: "row", as: row.as, list, field: field.key }))); }),
    customer,
    group("project", catalog.words.project, catalog.project.map((field) => ({ on: "project", field: field.key }))),
    group("document", `This ${documentTypeLabel(catalog.documentType, catalog).toLowerCase()}`, [
      ...calculationFields(context).map((field): Ref => ({ on: "calculation", field: field.key })), ...documentFields(context).map((field): Ref => ({ on: "document", field: field.key })), ...DOC_FIELDS.map((field): Ref => ({ on: "doc", field: field.key })), { on: "today", field: "" }
    ]),
    group("agreement", "Signed agreement", AGREEMENT_FIELDS.map((field) => ({ on: "agreement", field: field.key }))),
    group("company", `Your ${lowered(catalog.words.company)}`, catalog.company.map((field) => ({ on: "company", field: field.key }))),
    group("people", `Other ${lowered(catalog.words.contact)}s`, catalog.roles.flatMap((role) => ["name", "phone", "email", "company"].map((field): Ref => ({ on: "contact", which: { role }, field })))),
    group("documents", "Other documents", catalog.documentTypes.filter((type) => type.id !== catalog.documentType).flatMap((type) => PROJECT_DOCUMENT_FIELDS.filter((field) => !field.unlisted && field.key !== "created_at").map((field): Ref => ({ on: "project_document", which: { type: type.id, signed: field.key !== "sent_at" && ["proposal", "contract", "change_order", "completion_certificate"].includes(type.id), order: "latest" }, field: field.key })))),
    group("measurements", "Measurements", catalog.measurements.map((field) => ({ on: "project", field: `measurements.${field.key}` })))
  ].filter((entry) => entry.items.length);
}

