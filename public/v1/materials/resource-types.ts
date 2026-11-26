import { z } from 'zod';
import { hasPermission, type PlatformAuthContext } from '../platform/auth.js';
import { isAppFlagEnabled } from '../platform/app_flags.js';
import { isCapabilityEnabled } from '../platform/capabilities.js';
import { forbidden, badRequest, conflict } from '../platform/errors.js';
import { listDocuments, upsertDocument, type JsonObject } from '../platform/storage.js';
export const RESOURCE_TYPE_COLLECTION='material_resource_types';
export const resourceTypeIdSchema=z.string().trim().regex(/^[a-z][a-z0-9_-]{0,79}$/);
// Where a type's line suggestions come from. Labor has none: a work order's lines are generated from its assignee's
// pay sheet (labor/generation.ts), which prices every pay line and leaves what it cannot price unresolved; a suggested
// line typed in by hand would bypass the sheet's own rules and survive regenerating as a second charge. The pay plan
// sources ('piece_rate', 'hourly_labor') that read removed compensation plans are gone; stored values are dropped on read.
export const LINE_ITEM_SOURCES=['pricebook','equipment'] as const;
// Sources a type suggests line items from until someone chooses otherwise.
const DEFAULT_LINE_ITEM_SOURCES:Record<string,string[]>={material:['pricebook'],labor:[],equipment:['equipment']};
export const resourceTypeInputSchema=z.object({id:resourceTypeIdSchema,name:z.string().trim().max(100),icon:z.string().regex(/^fa-[a-z0-9-]{1,76}$/),color:z.string().regex(/^#[0-9a-fA-F]{6}$/),line_item_sources:z.array(z.enum(LINE_ITEM_SOURCES)).max(LINE_ITEM_SOURCES.length).optional(),pricebook_sku_only:z.boolean().optional(),shown:z.enum(['always','with_assignees','when_configured']).optional(),expected_revision:z.number().int().nonnegative().optional()}).strict();
export const resourceTypeArchiveSchema=z.object({id:resourceTypeIdSchema,expected_revision:z.number().int().nonnegative().optional()}).strict();
export const defaultResourceTypes=[{id:'material',name:'Materials',icon:'fa-boxes-stacked',color:'#d93025',line_item_sources:['pricebook'],pricebook_sku_only:true,revision:0},{id:'labor',name:'Labor',icon:'fa-helmet-safety',color:'#2563eb',line_item_sources:[],pricebook_sku_only:false,revision:0},{id:'equipment',name:'Equipment',icon:'fa-truck-pickup',color:'#0f766e',line_item_sources:['equipment'],pricebook_sku_only:false,revision:0}];
// Equipment is a column of every Operations tab (GP-294): what a job needs (a dumpster for its debris) is listed and
// made by hand whatever else is on. What needs the Equipment app (apps.equipment) is the fleet: a scope's equipment
// lists with their schedule events (equipmentAppOn, materials/storage.ts) and assigning a requirement to a unit.
// Lists a scope made while the app was on are kept and read as they are. Nothing here asks what kind of organization it is.
export async function equipmentListsAllowed(orgId:string){return await isCapabilityEnabled(orgId,'platform.materials').catch(()=>false)||await equipmentAppOn(orgId);}
export async function equipmentAppOn(orgId:string){return await isCapabilityEnabled(orgId,'apps.equipment').catch(()=>false);}
/**
 * When the Labor column shows (docs/architecture/guided-experiences.md, "Who does your labor"). It follows the labor
 * type's `shown` setting and the organization's data, never its configuration:
 * - `always` (or nothing saved, as every organization had before): it shows;
 * - `with_assignees`, which skipping the price book setup's labor step saves: it shows once there is someone to do
 *   labor (an active group of users, an active outside company that is not only a supplier, or anyone with a pay
 *   sheet), or while any labor list exists, so no work is hidden. Where groups of users and outside companies are off
 *   (apps.crew) labor is plain lines and it shows.
 * - `when_configured`, used by Operations setup, waits for that same evidence even when apps.crew is off.
 *   Existing labor lists still show, and an explicit setup writes `always`.
 * Turning it on is saving `always` through materials.resource-type.update.
 */
export async function laborColumnShown(orgId:string,labor?:{shown?:unknown}){
 if(labor?.shown!=='with_assignees'&&labor?.shown!=='when_configured')return true;
 if(labor.shown==='with_assignees'&&!await isCapabilityEnabled(orgId,'apps.crew').catch(()=>false))return true;
 const [{listResourceGroups},{listOrganizationConnections},{listPaySheets}]=await Promise.all([import('../workforce/storage.js'),import('../connections/storage.js'),import('../labor/pay-sheets.js')]);
 if((await listResourceGroups(orgId,{}).catch(()=>[])).length)return true;
 if((await listOrganizationConnections(orgId,{}).catch(()=>[])).length)return true;
 if((await listPaySheets(orgId).catch(()=>[])).length)return true;
 // A full read of the lists, only for an organization with nobody to do labor (docs/optimization-backlog.md).
 return (await listDocuments(orgId,'material_lists')).some(doc=>String(doc.data.resource_type||'material')==='labor'&&String(doc.data.status||'').toLowerCase()!=='archived');
}
export async function listResourceTypes(orgId:string,options:{includeHidden?:boolean}={}){
 if(!await isAppFlagEnabled(orgId,'platform','materials'))throw forbidden('app_flag_disabled','Materials are not enabled for this organization.');
 const documents=(await listDocuments(orgId,RESOURCE_TYPE_COLLECTION)).filter(doc=>!doc.data.archived_at),rows=documents.map(doc=>resourceTypeRow({...doc.data,id:doc.id,revision:doc.revision}));
 const equipment=await equipmentListsAllowed(orgId);
 const all=[...defaultResourceTypes.map(row=>rows.find(item=>item.id===row.id)||{...row}),...rows.filter(row=>!defaultResourceTypes.some(item=>item.id===row.id))];
 const labor=options.includeHidden||await laborColumnShown(orgId,all.find(row=>row.id==='labor') as {shown?:unknown});
 return all.filter(row=>(equipment||row.id!=='equipment')&&(labor||row.id!=='labor'));
}
export async function requireResourceType(orgId:string,value:unknown){const id=resourceTypeIdSchema.parse(value||'material');if(id==='equipment'&&!await equipmentListsAllowed(orgId))throw forbidden('equipment_app_disabled','Equipment is not turned on for this organization, so an equipment list cannot be made.');if(!(await listResourceTypes(orgId)).some(row=>row.id===id))throw badRequest('resource_type_unknown','Choose a registered resource type.');return id;}
export async function saveResourceType(orgId:string,input:unknown,auth:PlatformAuthContext,create=false){
 if(!auth||auth.orgId!==orgId||!hasPermission(auth,'manage_projects'))throw forbidden('resource_type_write_denied','Resource type editing requires project management access.');
 const known=await listResourceTypes(orgId,{includeHidden:true});const {id,expected_revision,...data}=resourceTypeInputSchema.parse(input);if(id==='equipment'&&!known.some(row=>row.id===id))throw forbidden('equipment_app_disabled','Equipment is not turned on for this organization.');if(!create&&!known.some(row=>row.id===id))throw badRequest('resource_type_unknown','This resource type is unavailable.');
 const doc=await upsertDocument(orgId,RESOURCE_TYPE_COLLECTION,{id,expected_revision,data:{...data,updated_by_user_id:auth.userId},metadata:{kind:'material_resource_type'}},{replace:true,createOnly:create||expected_revision===0});
 return resourceTypeRow({...doc.data,id:doc.id,revision:doc.revision});
}
// Removal retires the record instead of deleting it, so its id is never reused by a different column.
export async function archiveResourceType(orgId:string,input:unknown,auth:PlatformAuthContext){
 if(!auth||auth.orgId!==orgId||!hasPermission(auth,'manage_projects'))throw forbidden('resource_type_write_denied','Resource type editing requires project management access.');
 const {id,expected_revision}=resourceTypeArchiveSchema.parse(input);
 if(defaultResourceTypes.some(row=>row.id===id))throw badRequest('resource_type_builtin','Materials, Labor and Equipment cannot be removed.');
 const current=(await listResourceTypes(orgId)).find(row=>row.id===id);if(!current)throw badRequest('resource_type_unknown','This resource type is unavailable.');
 const lists=(await listDocuments(orgId,'material_lists')).filter(doc=>String(doc.data.resource_type||'material')===id&&String(doc.data.status||'').toLowerCase()!=='archived');
 if(lists.length){const projects=new Set(lists.map(doc=>String(doc.data.project_id||'')));throw conflict('resource_type_in_use',`Delete the ${lists.length} ${lists.length===1?'list':'lists'} of this type (in ${projects.size} ${projects.size===1?'project':'projects'}) before removing it.`,{list_count:lists.length,project_count:projects.size});}
 const doc=await upsertDocument(orgId,RESOURCE_TYPE_COLLECTION,{id,expected_revision:expected_revision??current.revision,data:{name:current.name,icon:current.icon,color:current.color,archived_at:new Date().toISOString(),archived_by_user_id:auth.userId,updated_by_user_id:auth.userId},metadata:{kind:'material_resource_type'}},{replace:true});
 return {id:doc.id,archived:true,revision:Number(doc.revision||0)};
}
export function resourceTypeRow(input:JsonObject){const known=LINE_ITEM_SOURCES as readonly string[],sources=Array.isArray(input.line_item_sources)?[...new Set(input.line_item_sources.map(String).filter(source=>known.includes(source)))]:[...(DEFAULT_LINE_ITEM_SOURCES[String(input.id)]||[])];return {id:String(input.id),name:String(input.name||''),icon:String(input.icon||'fa-layer-group'),color:String(input.color||'#64748b'),line_item_sources:sources,pricebook_sku_only:typeof input.pricebook_sku_only==='boolean'?input.pricebook_sku_only:String(input.id)==='material',...(input.shown==='always'||input.shown==='with_assignees'||input.shown==='when_configured'?{shown:input.shown}:{}),revision:Number(input.revision||0)};}
