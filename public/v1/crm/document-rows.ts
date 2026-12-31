import type { PlatformAuthContext } from "../platform/auth.js";
import { listDocumentFields, listDocumentStamps, readDocumentFieldsStamped, type JsonObject } from "../platform/storage.js";
import { documentRequirementsStatus } from "../documents/presentation.js";
import { FMDocModel } from "../documents/schemas.js";
import { documentCheckoutPricing } from "../documents/service.js";
import { documentType } from "../documents/types/registry.js";
import { canAccessDepartmentResource, hasResourcePermission, matchesDepartmentFilter } from "../workforce/department-access.js";
import { readStructureBranches } from "../workforce/organization-structure.js";
import type { KindScope } from "./kinds/contracts.js";
import { keptByStamp } from "./kept.js";
import { crmProjectDocuments } from "./project-source.js";
import type { CollectionResult, CrmField, CrmRow } from "./records.js";

// The rows of the `documents` kind (docs/architecture/crm.md, "People, money and documents"): what the Documents app
// lists, for whoever may see each document there.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const DAY = 86_400_000;

/**
 * Every field of a document the rows and its access check read. Never its pages: a document is not opened to be listed.
 * A row that starts reading another must add it here, or it reads nothing.
 */
const FIELDS = [
  "status", "title", "document_type", "project_id", "contact_ids", "tags", "params", "summary", "outputs", "output_defs", "delivery", "signing", "metadata",
  "created_by_user_id", "created_at", "updated_at",
  // canAccessDepartmentResource, hasResourcePermission, matchesDepartmentFilter (workforce/department-access.ts).
  "organization_id", "branch_id", "branch_ids", "region_id", "department_id", "department_ids", "department_access"
];
/** What prices a document (documents/service.ts documentCheckoutPricing). */
const PRICING = ["scope_items", "pricing_adjustments", "tax_percent"];

/** What a row says of a document, worked out once per write of it, and what is needed to say its amount. */
type Facts = {
  id: string; facts: JsonObject; access: JsonObject;
  /** `cents` once known for good; `open` while the answer can change by itself (a discount that ends), so it is asked again. */
  amount: { cents: number | null; open?: { document: JsonObject; params: JsonObject } };
};
const positive = (value: unknown) => { const n = Math.round(Number(value)); return Number.isFinite(n) && n > 0 ? n : null; };

/** The Money invoice a document was written from (doc-viewer invoiceIdOf). */
function invoiceIdOf(id: string, metadata: JsonObject) {
  if (metadata.payment_invoice === true || text(metadata.source_invoice_id)) return text(metadata.source_invoice_id);
  return /^doc_invoice_(.+)$/.exec(id)?.[1] || "";
}

const NO_ENTITIES = { project: {}, customer: {}, org: {} } as { project: JsonObject; customer: JsonObject; org: JsonObject };
/** The words that decide whether a row counts, until when and for how much, rows inside rows too (documents/service.ts buildPricedRows). */
const clausesOf = (rows: unknown): string[] => list(rows).map(object).flatMap(row => [text(row.condition), text(row.expires_at), text(object(row.pricing).formula), ...clausesOf(row.children)]).filter(Boolean);
const pricedRows = (params: JsonObject) => [...list(params.scope_items), ...list(params.pricing_adjustments)];
async function priced(orgId: string, document: JsonObject, params: JsonObject): Promise<number | null> {
  // Only a row whose own words name the project, the customer or the company needs them read.
  const names = clausesOf(pricedRows(params)).some(clause => /\b(project|customer|org)\b/.test(clause));
  try {
    const { totals } = await documentCheckoutPricing(orgId, document, params, {}, names ? undefined : NO_ENTITIES);
    const cents = Math.round(Number(totals.total_cents));
    return Number.isFinite(cents) ? cents : null;
  } catch { return null; }
}

/** Reads a batch of documents into what their rows say. A sent one is priced from what was sent: its snapshot, read with the others'. */
async function factsOf(orgId: string, documents: Array<{ id: string; data: JsonObject }>, sentParams: (ids: string[]) => Promise<Map<string, JsonObject>>): Promise<Facts[]> {
  const stored = (data: JsonObject) => positive(object(data.summary).total_cents) ?? ["amount_cents", "total_cents", "amount_due_cents"].map(key => positive(object(data.params)[key])).find(cents => cents !== null) ?? null;
  const snapshotOf = (data: JsonObject) => text(object(data.delivery).current_snapshot_id);
  const sent = await sentParams([...new Set(documents.filter(({ data }) => stored(data) === null).map(({ data }) => snapshotOf(data)).filter(Boolean))]);
  return Promise.all(documents.map(async ({ id, data }): Promise<Facts> => {
    const delivery = object(data.delivery), metadata = object(data.metadata), needs = documentRequirementsStatus(data);
    const status = text(FMDocModel.documentProgress(data)) || "draft", waits = list(needs.waiting_on).map(text);
    const out = !["draft", "needs_review", "signed", "completed", "declined", "expired", "void"].includes(status);
    const known = stored(data);
    let amount: Facts["amount"] = { cents: known };
    if (known === null) {
      const own = sent.get(snapshotOf(data)), from = own && Object.keys(own).length ? own : object(data.params);
      const params = Object.fromEntries(PRICING.filter(key => from[key] !== undefined).map(key => [key, from[key]])) as JsonObject;
      if (list(params.scope_items).length) {
        // With no condition, end date or formula on any row the total is the document's for good.
        const fixed = !clausesOf(pricedRows(params)).length;
        const document: JsonObject = fixed ? data : { id, project_id: data.project_id, outputs: data.outputs, title: data.title, document_type: data.document_type, status: data.status };
        // A condition may read any parameter, so those are kept whole for a document that has one.
        amount = fixed ? { cents: await priced(orgId, document, params) } : { cents: null, open: { document, params: from } };
      }
    }
    return {
      id, amount, access: Object.fromEntries(["organization_id", "branch_id", "branch_ids", "region_id", "department_id", "department_ids", "department_access"].filter(key => data[key] !== undefined).map(key => [key, data[key]])) as JsonObject,
      facts: {
        title: text(data.title), document_type: text(data.document_type).toLowerCase() || "document", status, waiting_for: out ? waits[0] || "" : "",
        project_id: text(data.project_id), contact_ids: list(data.contact_ids).map(text).filter(Boolean), tags: list(data.tags).map(text).filter(Boolean),
        sent_at: text(delivery.sent_at), viewed_at: text(delivery.first_viewed_at), signed_at: text(delivery.signed_at || object(data.signing).completed_at),
        created_by: text(data.created_by_user_id), created_at: text(data.created_at), updated_at: text(data.updated_at), branch_id: text(data.branch_id) || "default", invoice_id: invoiceIdOf(id, metadata)
      }
    };
  }));
}

const kept = keptByStamp<Facts>(async (org, ids) => {
  const read = await readDocumentFieldsStamped(org, "documents", ids, FIELDS), stamps = new Map(read.map(row => [row.key, row.stamp]));
  const facts = await factsOf(org, read.map(row => ({ id: row.key, data: object(row.document.data) })), async snapshots =>
    new Map((snapshots.length ? await readDocumentFieldsStamped(org, "document_snapshots", snapshots, ["params"]) : []).map(row => [row.key, object(object(row.document.data).params)])));
  return facts.map(value => ({ id: value.id, stamp: stamps.get(value.id)!, value }));
});
/** Every document of the organization. On PostgreSQL only those written since the last read are read again (crm/kept.ts). */
async function documentFacts(org: string): Promise<Facts[]> {
  const stamps = await listDocumentStamps(org, "documents");
  if (stamps) return kept(org, stamps);
  const documents = await listDocumentFields(org, "documents", FIELDS);
  return factsOf(org, documents.map(document => ({ id: text(document.id), data: object(document.data) })), async ids => {
    const wanted = new Set(ids);
    return new Map((wanted.size ? await listDocumentFields(org, "document_snapshots", ["params"]) : []).filter(row => wanted.has(text(row.id))).map(row => [text(row.id), object(object(row.data).params)]));
  });
}

const STATUSES: Array<[string, string, string]> = [
  ["draft", "Draft", "#667085"], ["needs_review", "Needs review", "#d97706"], ["issued", "Issued", "#2563eb"], ["sent", "Sent", "#2563eb"], ["viewed", "Viewed", "#d97706"], ["in_progress", "In progress", "#d97706"],
  ["signed", "Signed", "#16a34a"], ["paid", "Paid", "#16a34a"], ["completed", "Completed", "#16a34a"], ["declined", "Declined", "#dc2626"], ["expired", "Expired", "#dc2626"]
];
const words = (value: string) => value.replace(/_/g, " ").replace(/^\w/, letter => letter.toUpperCase());

export async function documentRows(ctx: PlatformAuthContext | null, orgId: string, scope?: KindScope): Promise<CollectionResult> {
  const [documents, projectList, people, branchList] = await Promise.all([documentFacts(orgId), crmProjectDocuments(orgId), listDocumentFields(orgId, "users", ["name", "email"]), readStructureBranches(orgId)]);
  const projects = new Map(projectList.map(project => [text(project.id), object(project.data)]));
  const now = Date.now(), shown: Facts[] = [];
  for (const item of documents) {
    // The Documents app's own list: not the ones voided, and each only for who may see it.
    if (item.facts.status === "void") continue;
    if (ctx && !(canAccessDepartmentResource(ctx, item.access, "view_projects") && hasResourcePermission(ctx, "view_projects", item.access) && matchesDepartmentFilter(ctx, item.access, ""))) continue;
    if (scope?.project_id && item.facts.project_id !== scope.project_id) continue;
    if (scope?.contact_id && !list(item.facts.contact_ids).includes(scope.contact_id) && text(projects.get(text(item.facts.project_id))?.primary_contact_id) !== scope.contact_id) continue;
    shown.push(item);
  }
  const rows = await Promise.all(shown.map(async ({ id, facts, amount }): Promise<CrmRow> => {
    const project = projects.get(text(facts.project_id)) || {}, sent = Date.parse(text(facts.sent_at));
    return {
      id, ...facts, title: text(facts.title) || "Untitled",
      project_title: text(project.title || project.address), customer: text(project.primary_contact_name || project.customer_name),
      amount_cents: amount.open ? await priced(orgId, amount.open.document, amount.open.params) : amount.cents,
      days_waiting: facts.waiting_for && Number.isFinite(sent) ? Math.max(0, Math.floor((now - sent) / DAY)) : null
    };
  }));
  const used = (key: string) => [...new Set(rows.flatMap(row => Array.isArray(row[key]) ? row[key] as string[] : [text(row[key])]).filter(Boolean))];
  const statuses = used("status"), known = new Set(STATUSES.map(([value]) => value)), names = new Map(people.map(person => [text(person.id), text(object(person.data).name || object(person.data).email)])), branches = new Map(branchList.map(branch => [branch.id, branch.name]));
  const fields: CrmField[] = [
    { key: "title", label: "Document", term: "documents.document", type: "text", column: true, sub: "project_title", groupable: false },
    { key: "document_type", label: "Type", type: "select", column: true, options: used("document_type").map(value => ({ value, label: documentType(value)?.label || words(value), icon: documentType(value)?.icon || "fa-file-lines" })).sort((a, b) => a.label.localeCompare(b.label)) },
    { key: "status", label: "Status", type: "select", column: true, options: [...STATUSES.filter(([value]) => statuses.includes(value)).map(([value, label, color]) => ({ value, label, color })), ...statuses.filter(value => !known.has(value)).map(value => ({ value, label: words(value) }))] },
    { key: "waiting_for", label: "Waiting for", type: "select", column: true, options: [
      { value: "customer_signature", label: "Customer to sign", color: "#d97706" }, { value: "company_signature", label: "You to sign", color: "#dc2626" },
      { value: "payment", label: "Payment", color: "#2563eb" }, { value: "customer_response", label: "Customer to answer", color: "#d97706" }] },
    { key: "customer", label: "Customer", term: "contacts.customer", type: "text", column: true },
    { key: "project_title", label: "Project", term: "projects.project", type: "text" },
    { key: "amount_cents", label: "Amount", type: "money", column: true, groupable: false },
    { key: "sent_at", label: "Sent", type: "date", column: true, groupable: false },
    { key: "viewed_at", label: "Viewed", type: "date", groupable: false },
    { key: "signed_at", label: "Signed", type: "date", groupable: false },
    { key: "days_waiting", label: "Days waiting", type: "number", groupable: false },
    { key: "created_by", label: "Made by", type: "user", options: used("created_by").map(value => ({ value, label: names.get(value) || value })) },
    { key: "created_at", label: "Created", type: "date", groupable: false },
    { key: "updated_at", label: "Last changed", type: "date", column: true, groupable: false },
    { key: "tags", label: "Tags", type: "multi", groupable: false, options: used("tags").sort().map(value => ({ value, label: value })) }
  ];
  if (used("branch_id").length > 1) fields.push({ key: "branch_id", label: "Branch", term: "branches.branch", type: "select", options: used("branch_id").map(value => ({ value, label: branches.get(value) || value })) });
  return { rows, fields, labels: {} };
}
