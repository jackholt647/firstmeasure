import { listDocumentFields, listDocumentStamps, readDocumentFieldsStamped, type JsonObject } from "../platform/storage.js";

// The projects the CRM's collections are built from (crm/records.ts `crmSources`), read once per change rather than
// once per request (docs/architecture/crm.md, "Views"; docs/optimization-backlog.md, "CRM views build every row on
// every query").
//
// - Only the fields the row builders and the access check read are fetched (CRM_PROJECT_FIELDS), not whole project
//   documents with their reports and measurements.
// - On PostgreSQL each organization's projects are kept with the write stamp they were read at. Every request reads
//   only the ids and stamps (storage `listDocumentStamps`), then re-reads just the projects whose stamp changed, in one
//   query; a project that is gone is dropped. Each document carries the stamp it was read with, so a write landing
//   between the two reads is simply read again next time. The list is in the stamps' order (newest first), as
//   listDocuments gives it.
// - The documents are shared between requests: the row builders only read them.
//
// A row builder that starts reading another project field must add it here, or it reads nothing.

/** Every top-level project field the CRM reads: the row builders in records.ts and rowAccess's department check. */
export const CRM_PROJECT_FIELDS = [
  // crmSources spreads `data` over the document id, so a stored `data.id` wins there as it always has.
  "id",
  // Rows.
  "title", "address", "branch_id", "created_at", "updated_at", "customer_name", "customer_phone", "customer_email",
  "primary_contact_id", "primary_contact_name", "primary_contact_phone", "primary_contact_email", "source", "lead_source",
  "lifecycle", "work_projection", "won_at", "lost_at", "lost_reason", "merged_into", "deleted_at", "events", "proposals",
  "active_proposal_id", "feedback", "tags", "custom_field_values", "custom_fields", "custom_field_schema",
  // Where it is, for the map layout and widget (GP-700, records.ts projectPoint).
  "lat", "lng", "latitude", "longitude", "pins",
  // rowAccess: branch scope and department access (workforce/department-access.ts DepartmentResource).
  "organization_id", "department_ids", "department_id", "region_id", "branch_ids", "department_access"
];

const KEPT = 8;
type Kept = Map<string, { stamp: string; document: { id: string; data: JsonObject } }>;
const cache = new Map<string, Kept>();

export async function crmProjectDocuments(org: string) {
  const stamps = await listDocumentStamps(org, "projects");
  if (stamps === null) return listDocumentFields(org, "projects", CRM_PROJECT_FIELDS);
  const kept: Kept = cache.get(org) || new Map();
  cache.delete(org); cache.set(org, kept);
  while (cache.size > KEPT) cache.delete(cache.keys().next().value!);
  const changed = stamps.filter(entry => kept.get(entry.id)?.stamp !== entry.stamp).map(entry => entry.id);
  for (let i = 0; i < changed.length; i += 500) {
    for (const row of await readDocumentFieldsStamped(org, "projects", changed.slice(i, i + 500), CRM_PROJECT_FIELDS)) kept.set(row.key, { stamp: row.stamp, document: row.document });
  }
  const present = new Set(stamps.map(entry => entry.id));
  for (const id of kept.keys()) if (!present.has(id)) kept.delete(id);
  // A project removed between the two reads has no document: it is left out, as a fresh read would.
  return stamps.flatMap(entry => { const hit = kept.get(entry.id); return hit ? [hit.document] : []; });
}
