import { listDocuments, readDocument, upsertDocument, type JsonObject } from "../../platform/storage.js";
import { notFound } from "../../platform/errors.js";
export const MODULES = "document_modules";
export const VERSIONS = "document_module_versions";
export const INSTANCES = "document_module_instances";
export const EXECUTIONS = "document_module_executions";
export function view(record: { id: string; data: JsonObject; revision: number }) { return { ...record.data, id: record.id, revision: record.revision } as JsonObject; }
export async function getRecord(org: string, collection: string, id: string) {
  const record = await readDocument(org, collection, id);
  if (!record) throw notFound("module_not_found", "Document module record not found.");
  return view(record);
}
export async function saveRecord(org: string, collection: string, id: string, data: JsonObject, expectedRevision?: number, createOnly = false) {
  const result=view(await upsertDocument(org, collection, { id, data, ...(expectedRevision ? { expected_revision: expectedRevision } : {}) }, { replace: true, createOnly }));
  if(collection===MODULES||collection===INSTANCES)await (await import('../../integrations/usage.js')).indexConnectionUses(org,`${collection}:${id}`,result);
  return result;
}
/** A module as a list shows it: without the edit in progress, which is as large as the module itself. */
export function moduleRow(module: JsonObject): JsonObject {
  const { draft, ...row } = module;
  return draft ? { ...row, has_draft: true } : row;
}
export async function records(org: string, collection: string) { return (await listDocuments(org, collection)).map(view); }
