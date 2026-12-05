import { CONTACT_DEFAULT_FIELDS } from "../contacts/contracts.js";
import { normalizeContactRecord, validateReference } from "../contacts/service.js";
import { readBranchModule, readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { badRequest, forbidden, conflict, PlatformError } from "../platform/errors.js";
import { hasPermission } from "../platform/auth.js";
import { contentHash, jsonClone } from "../platform/publication/validation.js";
import type { PublicationContext, TargetRef } from "../platform/publication/contracts.js";
import { PROJECT_DEFAULT_FIELDS, empty, fieldPath, fieldSchema, getValue, normalizeDefinitions, object, putValue, validateField, validatePattern, calculateFormula, type FieldEntity } from "./contracts.js";

import { FIELD_OWNERS, ownerForCollection, readResourceOwner, resourceFieldId } from "./owners.js";
import { recordHomes, resolveHomedFields } from "./homes.js";
import { assertPlatformPhoneMutation, resolvePlatformPhone, phoneProducer } from "./platform-phone.js";
import { evaluateCalculation, inCalculationSession, normalizeCalculation } from './calculations.js';
import type { DataResult } from '../platform/publication/contracts.js';

export const valueKeys = ["custom_field_values", "custom_fields", "contact_custom_field_values"];
export async function optional<T>(run: () => Promise<T>): Promise<T | null> {
  try { return await run(); } catch (e) { if ((e instanceof PlatformError && e.statusCode === 404) || (e as any)?.code === "ENOENT") return null; throw e; }
}
export async function definitions(orgId: string, branchId: string, entity: FieldEntity, record: JsonObject = {}) {
  const module = await optional(() => readBranchModule(orgId, FIELD_OWNERS[entity].shared ? "default" : branchId, "custom_fields"));
  const declared = [...(Array.isArray(module?.data.fields) ? module.data.fields : []), ...(Array.isArray(module?.data.retired_fields) ? module.data.retired_fields : [])].map(object).filter(f => (f.entity || "project") === entity);
  // People owners take their fields from the homes the record is in (its roles, its group type, its company types,
  // the department itself). Values of fields from other homes stay stored and are not published.
  const homes = await recordHomes(orgId, entity, record);
  const { fields, hidden } = homes ? resolveHomedFields(declared, homes) : { fields:declared, hidden:[] as string[] };
  const instance = entity === "project" ? object(record.custom_field_schema) : {};
  const combined = new Map((entity === "contact" ? [...CONTACT_DEFAULT_FIELDS,...fields] : entity === "project" ? [...PROJECT_DEFAULT_FIELDS,...fields] : fields).map(f => [String(f.path || f.key), f]));
  if(entity === "contact") for(const builtin of CONTACT_DEFAULT_FIELDS){
    const prior=combined.get(String(builtin.path));
    if(prior?.type !== builtin.type) throw badRequest("contact_default_field_type","Default contact fields must keep their reference type.");
    combined.set(String(builtin.path),{...builtin,...prior,builtin:true});
  }
  for (const raw of Array.isArray(instance.fields) ? instance.fields : []) {
    const f = object(raw), path = String(f.path || f.key), prior = combined.get(path);
    if (prior && prior.type !== f.type) throw badRequest("custom_field_conflict", `Conflicting definition for ${path}.`);
    combined.set(path, { ...prior, ...f, entity });
  }
  if(entity === "project") for(const builtin of PROJECT_DEFAULT_FIELDS){
    const prior=combined.get(String(builtin.path));
    if(prior?.type !== builtin.type || prior?.cardinality === "many" || prior?.enabled === false) throw badRequest("project_cover_contract","The cover remains a single photo reference.");
    combined.set(String(builtin.path),{...builtin,...prior,builtin:true,cardinality:"one"});
  }
  // Older integrations stored variables before defining fields. Publish those
  // values in place with an inferred read-only contract; do not create records.
  const infer = (values:JsonObject, prefix = "") => {
    for (const [key,value] of Object.entries(values)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if ([...combined.keys(),...hidden].some(p => p === path || path.startsWith(p + "."))) continue;
      if (value && typeof value === "object" && !Array.isArray(value) && [...combined.keys(),...hidden].some(p => p.startsWith(path + "."))) infer(object(value),path);
      else combined.set(path,{entity,path,key:path,type:typeof value === "number" ? Number.isInteger(value) ? "integer" : "number" : typeof value === "boolean" ? "boolean" : typeof value === "string" ? "text" : "json",read_only:true,inferred:true,label:path});
    }
  };
  infer(valuesOf(record,entity));
  return normalizeDefinitions([...combined.values()]);
}
export function valuesOf(record: JsonObject, entity: FieldEntity): JsonObject {
  return object(entity === "contact" ? record.contact_custom_field_values || record.custom_field_values || record.custom_fields : record.custom_field_values || record.custom_fields);
}
export function applyValues(record: JsonObject, entity: FieldEntity, values: JsonObject) {
  return { ...record, custom_field_values:values, ...(entity === "contact" ? { contact_custom_field_values:values, profile_media_id:String(object(values.profile_photo).media_id || "") } : { custom_fields:values }) };
}

export async function prepareStoredFields(orgId:string, collection:string, incoming:JsonObject, previous:JsonObject = {}):Promise<JsonObject> {
  const entity:FieldEntity = ownerForCollection(collection,{...previous,...incoming});
  // A project's contacts are validated by the contact service (contacts/records.ts), not here.
  const data = entity === "contact" ? await normalizeContactRecord(orgId,incoming,previous) : {...incoming};
  const keys = entity === "contact" ? ["custom_field_values","contact_custom_field_values","custom_fields"] : ["custom_field_values","custom_fields"];
  const key = keys.find(k => Object.hasOwn(data,k));
  const before = valuesOf(previous,entity);
  const cover = String(object((key ? object(data[key]) : before).cover_photo).media_id || object(before.cover_photo).media_id || "");
  const identity = (raw:unknown) => { const p=object(raw); return String(p.media_id || p.mediaId || p.id || ""); };
  const removedCover = entity === "project" && cover && Array.isArray(data.photos) && (
    data.photos.some(raw => {const p=object(raw),m=object(p.metadata);return identity(p)===cover && !!(p.in_trash || p.trashed_at || p.deleted_at || m.in_trash || m.trashed_at || m.deleted_at);}) ||
    Array.isArray(previous.photos) && previous.photos.some(raw=>identity(raw)===cover) && !data.photos.some(raw=>identity(raw)===cover)
  );
  if (!key && !removedCover) return Object.keys(before).length ? applyValues(data,entity,before) : data;
  const patch = jsonClone(key ? object(data[key]) : {});
  if (removedCover) patch.cover_photo = null;
  const merge = (a:JsonObject,b:JsonObject):JsonObject => {
    const result = {...a};
    for (const [k,v] of Object.entries(b)) result[k] = v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k]) ? merge(object(a[k]),object(v)) : v;
    return result;
  };
  const merged = merge(before,patch);
  const fields = await definitions(orgId,String(data.branch_id || previous.branch_id || "default"),entity,previous);
  for (const f of fields) { const value = getValue(patch,String(f.path)); if (value !== undefined) putValue(merged,String(f.path),value); }
  return applyValues(data,entity,merged);
}
export function applies(field: JsonObject, record: JsonObject): boolean {
  if (field.entity !== "project" || field.scope_mode !== "selected") return true;
  const tokens = [record.project_type, record.scope_template_id, record.scope_template_key, ...[record.scope,record.project_scope].flatMap(v => [object(v).id,object(v).key,object(v).name]), ...(Array.isArray(record.scopes) ? record.scopes.flatMap(v => [object(v).id,object(v).key,object(v).name]) : [])].map(v => String(v || "").toLowerCase());
  for (const scope of [record.scope,record.project_scope].map(object)) for (const rows of [scope.pieces,scope.root_items]) for (const raw of Array.isArray(rows) ? rows : []) for (const key of ["id","key","name","template_id","template_key","template_name","scope_template_id","scope_template_name"]) tokens.push(String(object(raw)[key] || "").toLowerCase());
  return (Array.isArray(field.scopes) ? field.scopes : []).some(v => tokens.includes(String(v).toLowerCase()));
}
export function canReadField(ctx: PublicationContext, f: JsonObject) {
  // A field declared by several of a record's homes carries every home's gate, and all of them must be held.
  const permissions = Array.isArray(f.all_read_permissions) ? f.all_read_permissions.map(String).filter(Boolean) : [String(f.read_permission || (f.private === true ? "manage_company_settings" : ""))].filter(Boolean);
  return permissions.every(permission => !!ctx.auth && hasPermission(ctx.auth, permission));
}
function holdsWritePermissions(ctx: PublicationContext, f: JsonObject) {
  const permissions = Array.isArray(f.all_write_permissions) ? f.all_write_permissions.map(String).filter(Boolean) : [String(f.write_permission || "")].filter(Boolean);
  return permissions.every(permission => !!ctx.auth && hasPermission(ctx.auth, permission));
}
export function assertFieldWrite(ctx: PublicationContext, f: JsonObject) {
  if (f.calculation) throw forbidden('custom_field_write_denied','Calculated fields are read-only.');
  if (f.type === "platform_phone" && !phoneProducer.getStore() || !canReadField(ctx, f) || f.read_only === true && !(f.type === "platform_phone" && phoneProducer.getStore()) || f.type === "formula" || f.enabled === false && !(f.type === "platform_phone" && phoneProducer.getStore()) || !holdsWritePermissions(ctx, f)) throw forbidden("custom_field_write_denied", `Field ${f.path} is not writable in this context.`);
}
/** A department reference must name a department in the organization's catalog. */
async function validateDepartmentReference(orgId: string, f: JsonObject, value: unknown) {
  if (f.type !== "department" || empty(value) || Array.isArray(value) && !value.length) return;
  const catalog = await (await import("../workforce/departments.js")).readOrganizationDepartments(orgId);
  const known = new Set(catalog.departments.map(row => row.id));
  const ids = (Array.isArray(value) ? value : [value]).map(ref => String(object(ref).department_id || ""));
  if (new Set(ids).size !== ids.length) throw badRequest("custom_field_reference_invalid", `${f.label || f.path} names a department twice.`, { path:f.path });
  const missing = ids.filter(id => !known.has(id));
  if (missing.length) throw badRequest("custom_field_reference_invalid", `${f.label || f.path} names a department that does not exist.`, { path:f.path, missing });
}
export async function readFieldRecord(ctx: PublicationContext, target: TargetRef, entity: FieldEntity) {
  if (FIELD_OWNERS[entity].shared && (target.scope !== "organization" || target.organizationId && target.organizationId !== ctx.organizationId)) throw forbidden("custom_field_owner_target","Fields belong to a resource in this organization.");
  if (FIELD_OWNERS[entity].sidecar) {
    const owner = await readResourceOwner(ctx.organizationId,entity,target);
    const row = await optional(()=>readDocument(ctx.organizationId,"resource_custom_fields",resourceFieldId(entity,owner.id)));
    const record:JsonObject = {...object(row?.data),id:owner.id,entity,owner_id:owner.id,branch_id:owner.branchId};
    const fields = await definitions(ctx.organizationId,"default",entity,record);
    return {id:resourceFieldId(entity,owner.id),collection:"resource_custom_fields",row,record,fields,branch:"default",embedded:false,parent:record};
  }
  if (entity === "contact") {
    // Contacts live in the contact store. A project target reaches only the contacts linked to that project.
    const contactsModule = await import("../contacts/records.js");
    const contact = await contactsModule.readContact(ctx.organizationId, String(target.id || "")).catch(error => {
      if (target.scope === "project" && (error as {statusCode?:number})?.statusCode === 404) throw forbidden("custom_field_contact","Contact does not belong to this project.");
      throw error;
    });
    if (target.scope === "project" && !(await contactsModule.projectContactLinks(ctx.organizationId, String(target.projectId || ""))).some(link => link.contact_id === contact.id)) throw forbidden("custom_field_contact","Contact does not belong to this project.");
    const record:JsonObject = { ...contact, branch_id:contact.branch_ids[0] || "default" };
    const fields = await definitions(ctx.organizationId, String(record.branch_id), "contact", record);
    const row = { id:contact.id, revision:contact.revision, data:record, metadata:{} } as unknown as Awaited<ReturnType<typeof readDocument>>;
    return { id:contact.id, collection:"contacts", row, record, fields, branch:String(record.branch_id), embedded:false, parent:record };
  }
  let id = entity === "project" ? target.projectId : entity === "organization" ? "values" : target.id;
  if (!id) throw badRequest("custom_field_target", "A record identity is required.");
  if (entity === "project" && target.id && target.id !== id) throw forbidden("custom_field_target", "Project identity does not match the target.");
  if (entity === "organization" && target.id && ![ctx.organizationId,"values"].includes(target.id)) throw forbidden("custom_field_target", "Organization identity does not match the target.");
  const collection = entity === "project" ? "projects" : entity === "user" ? "users" : "organization_custom_fields";
  const row = entity === "organization" ? await optional(() => readDocument(ctx.organizationId, collection, id!)) : await readDocument(ctx.organizationId, collection, id);
  const parent = object(row?.data);
  const record = entity === "user" ? {...parent,id:row!.id} : parent;
  const branch = FIELD_OWNERS[entity].shared ? "default" : String(record.branch_id || target.branchId || ctx.branchId || "default");
  if (entity !== "user" && target.branchId && record.branch_id && target.branchId !== record.branch_id) throw forbidden("custom_field_branch", "Field target does not match the record branch.");
  const fields = await definitions(ctx.organizationId, branch, entity, record);
  return { id, collection, row, record, fields, branch, embedded:false, parent };
}
// Called by storage on every project/contact/organization-field write, including
// Work services. Unchanged legacy values do not block unrelated record edits.
export async function validateStoredFields(orgId: string, collection: string, incoming: JsonObject, previous: JsonObject = {}, replace = false, recordId?: string) {
  const entity: FieldEntity = ownerForCollection(collection,{...previous,...incoming});
  if(collection === "resource_custom_fields") {
    if(previous.entity && (incoming.entity !== previous.entity || incoming.owner_id !== previous.owner_id)) throw badRequest("custom_field_owner_immutable","Field owner identity cannot change.");
    if(recordId !== resourceFieldId(entity,String(incoming.owner_id || ""))) throw badRequest("custom_field_owner_invalid","Field record identity must match its owner.");
    await readResourceOwner(orgId,entity,{scope:"organization",organizationId:orgId,id:String(incoming.owner_id || "")});
  }
  if (entity!=="contact" && !valueKeys.some(k => k in incoming) && !("custom_field_schema" in incoming)) return;
  const next: JsonObject = { ...(replace ? incoming : { ...previous, ...incoming }), ...(recordId ? {id:collection === "resource_custom_fields" ? String(incoming.owner_id || previous.owner_id) : recordId} : {}) };
  const fields = await definitions(orgId, String(next.branch_id || previous.branch_id || "default"), entity, next);
  const values = valuesOf(next, entity), before = valuesOf(previous, entity);
  jsonClone(values);
  for (const f of fields) {
    if (!applies(f, next) && f.type !== "platform_phone") continue;
    const v = getValue(values,String(f.path)), old = getValue(before,String(f.path));
    if (JSON.stringify(v) === JSON.stringify(old) && Object.keys(previous).length) {
      // A field that came with a home (a role just given, say) must not block saving the record it landed on:
      // its required rule is enforced when field values are written.
      if (f.required===true && !f.home && (empty(v) || Array.isArray(v) && !v.length)) validateField(f,v);
      continue;
    }
    if(f.type === "platform_phone") await assertPlatformPhoneMutation(orgId,f,v,old);
    validateField(f,v); await validatePattern(f,v);
    if(entity === "project" && ["media","photo","video","audio"].includes(String(f.type)) && Array.isArray(next.photos)) {
      for(const ref of (Array.isArray(v) ? v : [v])) {
        const id=String(object(ref).media_id || "");
        const photo=next.photos.map(object).find(p=>String(p.media_id || p.mediaId || p.id || "")===id), meta=object(photo?.metadata);
        if(photo && (photo.in_trash || photo.trashed_at || photo.deleted_at || meta.in_trash || meta.trashed_at || meta.deleted_at)) throw badRequest("media_reference_unavailable","Choose an active photo from the project library.");
      }
    }
    await validateReference(orgId,f,v,next,entity);
    await validateDepartmentReference(orgId,f,v);
    if (entity !== "project" && entity !== "contact") await (await import("./service.js")).validateAssignmentFieldValue(orgId,String(next.branch_id || "default"),f,v);
  }
}
export async function readFields(ctx: PublicationContext, target: TargetRef, entity: FieldEntity, path?: string, contractOnly = false, phoneListOnly = false) {
  return inCalculationSession(()=>readFieldsInSession(ctx,target,entity,path,contractOnly,phoneListOnly));
}
async function readFieldsInSession(ctx: PublicationContext, target: TargetRef, entity: FieldEntity, path?: string, contractOnly = false, phoneListOnly = false) {
  const state = await readFieldRecord(ctx,target,entity);
  const fields = state.fields.filter(f => applies(f,state.record) || phoneListOnly && f.type === "platform_phone");
  const selected = path ? fields.filter(f => f.path === fieldPath(path)) : fields.filter(f => canReadField(ctx,f));
  if (path && selected.length && !canReadField(ctx,selected[0]!)) throw forbidden("custom_field_read_denied","This field is private in the current context.");
  if(phoneListOnly) selected.splice(0,selected.length,...selected.filter(f=>["phone","platform_phone"].includes(String(f.type))));
  const values: JsonObject = {}, stored = valuesOf(state.record,entity);
  const dependencies = new Set<string>();
  const sourceEvidence:Extract<DataResult,{status:'ready'}>[]=[];
  const resolve = async (path:string, seen = new Set<string>()):Promise<unknown> => {
    if (seen.has(path) || seen.size > 32) throw badRequest("custom_field_formula_cycle","Custom field formulas contain a cycle or exceed the dependency limit.");
    const f = fields.find(f => f.path === path);
    if (!f) throw badRequest("custom_field_formula_missing",`Unknown formula field ${path}.`);
    if (!canReadField(ctx,f)) throw forbidden("custom_field_read_denied","A formula input is private in this context.");
    dependencies.add(path);
    const identity=`field:${ctx.organizationId}:${entity}:${state.id}:${path}`;
    if(ctx.dependencyPath?.includes(identity) || (ctx.dependencyPath?.length || 0)>32)throw badRequest('custom_field_formula_cycle','Published calculated fields contain a cycle or exceed the dependency limit.');
    if(f.calculation){
      const value=await evaluateCalculation(normalizeCalculation(f.calculation),{...ctx,projectId:target.projectId || ctx.projectId,dependencyPath:[...(ctx.dependencyPath || []),identity]},{...target,branchId:state.branch},sourceEvidence);
      if(value!==undefined)validateField(f,value);
      return value;
    }
    if (f.type === "formula") {
      const expression=String(f.formula || '0'), inputs=new Map<string,unknown>();
      for(const match of expression.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g))inputs.set(match[1]!,await resolve(match[1]!,new Set([...seen,path])));
      return calculateFormula(expression,p=>inputs.get(p));
    }
    const value = getValue(stored,path);
    return value === undefined && !empty(f.default_value) ? f.default_value : value;
  };
  const phones:JsonObject[] = [];
  for (const f of selected) {
    if (contractOnly) { dependencies.add(String(f.path)); continue; }
    const v = await resolve(String(f.path));
    if (v !== undefined) putValue(values,String(f.path),v);
    if (f.type === "phone") { if(typeof v === "string" && v) phones.push({field:f.path,type:"phone",phone_number:v,available:true}); }
    if (f.type === "platform_phone") for(const ref of (Array.isArray(v)?v:[v])) if(ref) phones.push({field:f.path,type:"platform_phone",...await resolvePlatformPhone(ctx.organizationId,ref)});
  }
  return { ...state, values, phones, sourceEvidence, dependencies:[...dependencies], visible:selected, revision:contentHash({ revision:state.row?.revision || 0, fields, values, phones, sources:sourceEvidence.map(e=>e.source) }), contract:selected.map(f => ({ ...f, schema:fieldSchema(f), writable:!f.calculation && f.type !== "platform_phone" && f.read_only !== true && f.type !== "formula" && f.enabled !== false && holdsWritePermissions(ctx,f) })) };
}

/** Legacy HTTP saves use the same field write restrictions as action calls. */
export async function authorizeRecordFieldMutation(ctx: PublicationContext, collection: string, id: string, body: JsonObject) {
  if (!["projects","customers","users"].includes(collection)) return;
  const incoming = object(body.data);
  if (!valueKeys.some(k => k in incoming) && !("custom_field_schema" in incoming) && !Array.isArray(incoming.contacts)) return;
  const row = id ? await optional(() => readDocument(ctx.organizationId,collection,id)) : null;
  const previous = object(row?.data), entity:FieldEntity = collection === "projects" ? "project" : collection === "users" ? "user" : "contact";
  if (collection === "projects" && Array.isArray(incoming.contacts)) {
    const oldContacts = Array.isArray(previous.contacts) ? previous.contacts.map(object) : [];
    for (const raw of incoming.contacts) {
      const c = object(raw), old = oldContacts.find(o => String(o.id || o.contact_id) === String(c.id || c.contact_id)) || {};
      const contactFields = await definitions(ctx.organizationId,String(previous.branch_id || incoming.branch_id || "default"),"contact",old);
      for (const f of contactFields) {
        const value = getValue(valuesOf(c,"contact"),String(f.path));
        if (value !== undefined && JSON.stringify(value) !== JSON.stringify(getValue(valuesOf(old,"contact"),String(f.path)))) assertFieldWrite(ctx,f);
      }
    }
  }
  if ("custom_field_schema" in incoming && JSON.stringify(incoming.custom_field_schema) !== JSON.stringify(previous.custom_field_schema) && (!ctx.auth || !hasPermission(ctx.auth,"manage_company_settings"))) throw forbidden("custom_field_schema_denied","Changing field definitions requires company settings permission.");
  const fields = await definitions(ctx.organizationId,String(previous.branch_id || incoming.branch_id || ctx.branchId || "default"),entity,previous);
  const next = valuesOf(incoming,entity), before = valuesOf(previous,entity);
  for (const f of fields) {
    const v = getValue(next,String(f.path));
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(getValue(before,String(f.path)))) assertFieldWrite(ctx,f);
  }
}
/**
 * An audio field's value with every URL replaced by a reference to a kept copy (custom_fields/audio-import.ts).
 * Only project and contact libraries keep recordings fetched from a URL.
 */
async function audioReferences(orgId: string, entity: FieldEntity, id: string, f: JsonObject, raw: unknown, kept: JsonObject[]) {
  const { audioUrlOf, importAudioUrl } = await import("./audio-import.js");
  const many = f.cardinality === "many", items = many ? (Array.isArray(raw) ? raw : raw == null || raw === "" ? [] : [raw]) : [raw];
  if (!items.some(item => audioUrlOf(item))) return raw;
  if ((entity !== "project" && entity !== "contact") || !id) throw badRequest("audio_url_owner", "Only project and contact audio fields take a recording URL.");
  const out: unknown[] = [];
  for (const item of items) {
    const url = audioUrlOf(item);
    if (!url) { out.push(item); continue; }
    const result = await importAudioUrl(orgId, { type: entity, id }, url, String(f.label || f.path || ""));
    kept.push(result.media); out.push(result.reference);
  }
  return many ? out : out[0];
}
export async function writeFields(ctx: PublicationContext, target: TargetRef, entity: FieldEntity, input: Record<string,unknown>) {
  const state = await readFieldRecord(ctx,target,entity);
  if (Number(input.expectedRevision) !== (state.row?.revision || 0)) throw conflict("revision_conflict","Custom field record revision does not match.");
  const changes = object(input.values);
  const values = jsonClone(valuesOf(state.record,entity));
  const keptAudio: JsonObject[] = [];
  for (const [path,raw] of Object.entries(changes)) {
    const f = state.fields.find(f => f.path === fieldPath(path) && (applies(f,state.record) || f.type === "platform_phone" && phoneProducer.getStore()));
    if (!f) throw badRequest("custom_field_unknown", `Unknown field ${path}.`);
    assertFieldWrite(ctx,f);
    const value = f.type === "audio" ? await audioReferences(ctx.organizationId,entity,String(state.id || ""),f,raw,keptAudio) : raw;
    validateField(f,value); await validatePattern(f,value); putValue(values,path,value);
  }
  // Within the record's homes, a values write must leave every required field the caller can fill with a value.
  for (const f of phoneProducer.getStore() ? [] : state.fields) {
    if (!f.home || f.required !== true || f.enabled === false || f.read_only === true || f.calculation || f.type === "formula" || !canReadField(ctx,f) || !holdsWritePermissions(ctx,f)) continue;
    const value = getValue(values,String(f.path));
    if ((empty(value) || Array.isArray(value) && !value.length) && empty(f.default_value)) throw badRequest("custom_field_required", `${f.label || f.path} is required.`, { path:f.path });
  }
  if (entity === "project") await (await import("./service.js")).validateProjectCustomFieldValues(ctx.organizationId,state.branch,applyValues(state.record,entity,values),state.record);
  if (entity === "contact") {
    const saved = await (await import("../contacts/records.js")).updateContact(ctx.organizationId, state.id!, { custom_field_values:values }, { expectedRevision:Number(input.expectedRevision) });
    return { id:saved.id, revision:saved.revision };
  }
  const data:JsonObject = applyValues(state.record,entity,values);
  if (entity === "project" && keptAudio.length) {
    // Audio kept from a URL joins the project's library like an upload.
    const { projectPhotoReference } = await import("../projects/media-assignment.js");
    const photos = Array.isArray(data.photos) ? [...data.photos] : [];
    for (const media of keptAudio) if (!photos.some(p => String(object(p).media_id || object(p).id || "") === String(media.id))) photos.push(projectPhotoReference(media,String(state.id)));
    data.photos = photos;
  }
  const saved = await upsertDocument(ctx.organizationId,state.collection,{ id:state.id, expected_revision:Number(input.expectedRevision), data, metadata:state.row?.metadata || {} },{ replace:true, ...(!state.row ? {createOnly:true} : {}) });
  return { id:saved.id, revision:saved.revision };
}
