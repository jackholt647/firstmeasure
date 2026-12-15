import { listDocuments, readDocument, readOrganization, readGlobal, listMedia } from "../storage.js";
import { badRequest, forbidden, PlatformError } from "../errors.js";
import type { AccessPolicy, JsonSchema, PublicationContext, SourceRef, TargetRef } from "./contracts.js";
import { registerDataProvider, type DataExport } from "./providers.js";
import { contentHash } from "./validation.js";
import { registerDatasetProvider, measurementDatasetSchema } from "./datasets.js";
import { registerDomainDataProviders } from "./provider-adapters-domains.js";
import { canReadReceiptMedia, isReceiptMedia, publicMediaMetadata } from "../media_access.js";

type Obj=Record<string,unknown>;
const object=(v:unknown):Obj=>v&&typeof v==="object"&&!Array.isArray(v)?v as Obj:{};
const scalarSchema:JsonSchema={type:["string","number","boolean","null"]};
/** Never copy arbitrary nested domain blobs across the publication boundary. */
function pick(input:unknown,fields:string[]):Obj{const data=object(input);return Object.fromEntries(fields.filter(k=>data[k]===null||["string","number","boolean"].includes(typeof data[k])).map(k=>[k,data[k]]));}
function shape(fields:string[]):JsonSchema{return {type:"object",properties:Object.fromEntries(fields.map(k=>[k,scalarSchema])),additionalProperties:false};}
const projectAccess:AccessPolicy={scopes:["project"],permissions:["view_projects"],systemKinds:["work","module","agent"],authorize:async(ctx,target)=>{await readDocument(ctx.organizationId,"projects",target.projectId!);}};
const orgAccess:AccessPolicy={scopes:["organization"],permissions:["view_projects"],systemKinds:["work","module","agent"]};
function id(ref:SourceRef){if(!ref.target.id)throw badRequest("source_id_required","Source instance identity is required.");return ref.target.id;}
function projectCheck(data:Obj,target:TargetRef){if(target.scope==="project"&&String(data.project_id||data.projectId||"")!==target.projectId)throw forbidden("source_project_denied","Resource belongs to another project.");}
function pageRows(rows:Obj[],ref:SourceRef,page:{limit:number;cursor?:string}){
  rows.sort((a,b)=>String(a.id).localeCompare(String(b.id)));const signature=contentHash({ref,rows});let offset=0;
  if(page.cursor){try{const c=JSON.parse(Buffer.from(page.cursor,"base64url").toString());if(c.signature!==signature||!Number.isInteger(c.offset)||c.offset<0)throw Error();offset=c.offset;}catch{throw badRequest("source_cursor_invalid","The source list changed or its cursor is invalid.");}}
  const items=rows.slice(offset,offset+page.limit);return {items,...(offset+items.length<rows.length?{nextCursor:Buffer.from(JSON.stringify({signature,offset:offset+items.length})).toString("base64url")}: {})};
}
function collectionProvider(provider:string,apps:string[],collection:string,fields:string[],access:AccessPolicy,projectOwned=false,description=`Published ${provider} business fields.`){
  registerDataProvider({id:provider,version:"1",apps,exports:{record:{description,schema:shape(["id",...fields]),schemaVersion:"1",access:{...access,authorize:async(ctx,target)=>{await access.authorize?.(ctx,target);if(target.id&&projectOwned){const row=await readDocument(ctx.organizationId,collection,target.id);projectCheck(object(row.data),target);}}},read:async(ctx,ref)=>{const row=await readDocument(ctx.organizationId,collection,id(ref));const data=object(row.data);if(projectOwned)projectCheck(data,ref.target);return {value:{...pick(data,fields),id:row.id},revision:String(row.revision),provenance:{collection}};},list:async(ctx,ref,page)=>{const rows=await listDocuments(ctx.organizationId,collection);return pageRows(rows.filter(r=>provider==="projects"?r.id===ref.target.projectId:!projectOwned||object(r.data).project_id===ref.target.projectId).map(r=>({...pick(r.data,fields),id:r.id})),ref,page);}}}});
}
let registered=false;
export function registerBuiltinDataProviders(){
  if(registered)return;registered=true;registerDatasetProvider();
  collectionProvider("projects",["projects","project-map","project-request"],"projects",["name","address","status","stage","city","state","postal","lat","lng","customer_id","created_at","updated_at"],{...projectAccess,authorize:async(ctx,target)=>{if(target.id&&target.id!==target.projectId)throw forbidden("source_project_denied","Project identity must match its target.");await projectAccess.authorize?.(ctx,target);}},false,"One project's basic fields: name, address and location, status, stage, its customer and when it was created and updated. Needs a project target with id set to the same project id. For lists of projects with sales detail use crm.opportunities.");
  collectionProvider("customers",["contacts"],"customers",["name","first_name","last_name","email","phone","address","city","state","postal"],orgAccess,false,"One customer record by id (target.id): name, email, phone and address. Listable. For searching people and companies prefer contacts.records.");
  collectionProvider("calendar",["scheduling","project-schedule"],"calendar_events",["title","project_id","start","end","start_at","end_at","status","timezone"],projectAccess,true,"A project's calendar events: title, start and end, status and time zone. Needs a project target; read one with target.id or list them all.");
  collectionProvider("materials",["materials"],"material_orders",["project_id","name","status","ordered_at","delivered_at","supplier","total_cents"],{...projectAccess,capabilities:["platform.materials"]},true,"A project's material orders: name, supplier, status, when ordered and delivered, and total in cents. Needs a project target; read one with target.id or list them all.");
  collectionProvider("feedback",["feedback"],"feedback_requests",["project_id","status","rating","created_at","completed_at"],projectAccess,true,"A project's customer feedback requests: status, the rating given and when it was asked and answered. Needs a project target.");
  collectionProvider("proposals",["proposals"],"proposals",["project_id","name","status","created_at","updated_at","signed_at","total_cents"],projectAccess,true);
  collectionProvider("websites",["web-editor"],"websites",["name","status","domain","created_at","updated_at"],{...orgAccess,permissions:["manage_company_settings"],capabilities:["apps.web_editor"]});
  collectionProvider("customer-portal",["customer-portal"],"customer_portals",["project_id","name","status","created_at","updated_at"],{...projectAccess,permissions:["view_reports"]},true);
  const profileFields=["id","name","display_name","phone","email","website"];
  registerDataProvider({id:"organization",version:"1",apps:["settings","onboarding"],exports:{profile:{description:"The organization itself: its id and name (the company name), and its display name, phone, email and website when they are set (fields not set are left out). No settings or credentials. For what kind of company it is and the work it does, read company-profile.profile.",schema:shape(profileFields),schemaVersion:"1",access:orgAccess,read:async(ctx)=>{const r=await readOrganization(ctx.organizationId);return {value:{...pick(object(r).data||r,profileFields),id:ctx.organizationId},revision:String(object(r).revision||contentHash(pick(r,profileFields)))};}}}});
  registerDataProvider({id:"billing",version:"1",apps:["billing"],exports:{balance:{description:"Organization credit balance and billing configuration summary without payment credentials.",schema:shape(["credits_balance","auto_topup_enabled","has_payment_method"]),schemaVersion:"1",access:{...orgAccess,permissions:["manage_billing"]},read:async(ctx)=>{const r=await readGlobal(ctx.organizationId);const data=object(r.data),billing=object(data.billing);return {value:{...pick(data,["credits_balance"]),auto_topup_enabled:object(billing.auto_topup).enabled===true,has_payment_method:object(billing.stripe).has_payment_method===true},revision:String(r.revision)};}}}});
  registerDataProvider({id:"referrals",version:"1",apps:["referrals"],exports:{eligibility:{description:"Organization referral eligibility; does not create referral partners or codes.",schema:shape(["show","reason","bonus_first_shown_at","eligible_at","seconds_until_eligible"]),schemaVersion:"1",access:orgAccess,read:async(ctx)=>({value:await (await import("../../internal/crm/referrals.js")).customerReferralEligibility(ctx.organizationId)})}}});
  const mediaFields=["id","kind","content_type","file_name","created_at","updated_at"],libraryFields=["id","content_type","file_name","created_at","project_id","label"];
  const mediaFor=async(ctx:PublicationContext,ref:SourceRef)=>(await listMedia(ctx.organizationId)).filter(r=>{const d=object(r),o=object(d.owner),m=object(d.metadata);return String(m.project_id||(o.type==="project"?o.id:""))===ref.target.projectId&&canReadReceiptMedia(r,ctx.auth||{permissions:{view_projects:true}});}).map(publicMediaMetadata);
  registerDataProvider({id:"media",version:"1",apps:["photos","receipts"],exports:{metadata:{description:"Project media metadata, without storage paths or access tokens.",schema:shape(mediaFields),schemaVersion:"1",access:{...projectAccess,authorize:async(ctx,target)=>{await projectAccess.authorize?.(ctx,target);if(target.id&&!(await mediaFor(ctx,{provider:"media",export:"metadata",target})).some(m=>object(m).id===target.id))throw forbidden("source_project_denied","Media is outside the project.");}},read:async(ctx,ref)=>{const r=(await mediaFor(ctx,ref)).find(m=>object(m).id===id(ref));return r?{value:pick(r,mediaFields)}:{status:"missing",code:"media_missing",message:"Media does not exist."};},list:async(ctx,ref,page)=>pageRows((await mediaFor(ctx,ref)).map(r=>pick(r,mediaFields)),ref,page)},
    // Picker listing: references only. Files and thumbnails stay behind the media routes, which authorize each request.
    library:{description:"Newest pickable project photos and videos (references only; no storage paths, bytes or access tokens). Project target: that project. Organization target: project media across the organization, optionally narrowed with project_id.",schema:{type:"object",properties:{items:{type:"array",items:shape(libraryFields)},truncated:{type:"boolean"}},required:["items","truncated"],additionalProperties:false},schemaVersion:"1",argsSchema:{type:"object",properties:{project_id:{type:"string",maxLength:160},kind:{type:"string",enum:["image","image_video"]},limit:{type:"integer",minimum:1,maximum:200}},additionalProperties:false},access:{...projectAccess,scopes:["project","organization"],authorize:async(ctx,target)=>{if(target.scope==="project")await projectAccess.authorize?.(ctx,target);}},read:async(ctx,ref)=>{
      const args=object(ref.args),projectId=ref.target.scope==="project"?ref.target.projectId!:String(args.project_id||""),limit=Number(args.limit||120);
      if(ref.target.scope!=="project"&&projectId)await readDocument(ctx.organizationId,"projects",projectId);
      const rows=(await listMedia(ctx.organizationId)).flatMap((r):Obj[]=>{const d=object(r),o=object(d.owner),m=object(d.metadata),owner=String(m.project_id||(o.type==="project"?o.id:"")),type=String(d.content_type||"").toLowerCase();
        if(!owner||(projectId&&owner!==projectId)||isReceiptMedia(r)||!canReadReceiptMedia(r,ctx.auth||{permissions:{view_projects:true}})||m.trashed_at||m.deleted_at||m.in_trash||d.trashed_at||d.deleted_at)return [];
        if(!type.startsWith("image/")&&!(args.kind==="image_video"&&type.startsWith("video/")))return [];
        return [{...pick(d,["id","content_type","file_name","created_at"]),project_id:owner,label:String(m.title||m.label||d.file_name||"")}];
      }).sort((a,b)=>String(b.created_at||"").localeCompare(String(a.created_at||""))||String(a.id).localeCompare(String(b.id)));
      return {value:{items:rows.slice(0,limit),truncated:rows.length>limit}};
    }}}});
  registerPricebook();registerDocuments();registerDomainDataProviders();registerFirstMeasure();
}
function registerFirstMeasure(){
 const access:AccessPolicy={scopes:["organization"],permissions:["view_reports"],systemKinds:["work","module"],authorize:async(ctx,t)=>{const m=await (await import("../../firstmeasure/storage.js")).readManifest(t.id||"");if(m.id.startsWith("fullhouse_")||String(object(m.organization_ref).id)!==ctx.organizationId)throw forbidden("report_owner_denied","Report belongs to another organization.");}};
 registerDataProvider({id:"firstmeasure",version:"1",apps:["firstmeasure/order","measurements"],exports:{status:{description:"A FirstMeasure measurement report order: its status (ordered, in production, completed and so on), project type, address and report mode. Pass the report id as target.id.",schema:shape(["id","status","project_type","address","report_mode"]),schemaVersion:"1",access,read:async(_ctx,ref)=>{const m=await (await import("../../firstmeasure/storage.js")).readManifest(id(ref));return {value:pick(m,["id","status","project_type","address","report_mode"])};}},measurements:{description:"Completed roof, exterior and instant report quantities with explicit units and artifact references.",schema:measurementDatasetSchema,schemaVersion:"1",access,read:async(_ctx,ref)=>{const s=await import("../../firstmeasure/storage.js");const m=await s.readManifest(id(ref));if(m.status!=="completed")return {status:"pending",code:"report_pending",message:"The measurement report is not complete."};const {readFirstMeasureMeasurements}=await import("./firstmeasure-datasets.js");const value=await readFirstMeasureMeasurements(m);return {value,revision:`sha256:${contentHash(value)}`,provenance:{reportId:m.id,sourceFormat:"firstmeasure-report",unitsContract:"explicit-per-value"}};}}}});
}
function registerPricebook(){
  const fields=["id","name","description","category","manufacturer","unit","unitPrice","unit_price","basePrice","base_price"];
  const access:AccessPolicy={scopes:["global","organization"],permissions:["view_projects"],systemKinds:["work","module","agent"],authorize:async(ctx,target)=>{
    const s=await import("../../pricebook/storage.js");const manifest=await s.readManifest(target.id||"");const org=String(object(object(manifest).organization_ref).id||"");
    if(target.scope==="organization"&&org!==ctx.organizationId)throw forbidden("pricebook_owner_denied","Pricebook belongs to another organization.");
    if(target.scope==="global"){const global=await s.getGlobalMarketPricebook();if(String(object(global).id||object(object(global).manifest).id)!==target.id)throw forbidden("pricebook_global_denied","Only the published global market pricebook is available.");}
  }};
  registerDataProvider({id:"pricebook",version:"1",apps:["pricebook"],exports:{items:{description:"Explicit pricebook catalog items, without default or branch fallback.",schema:{type:"array",items:shape(fields)},schemaVersion:"1",access,read:async(_ctx,ref)=>{const s=await import("../../pricebook/storage.js");const catalog=object(await s.readCatalog(id(ref)));return {value:(Array.isArray(catalog.items)?catalog.items:[]).map(item=>pick(item,fields)),provenance:{pricebookId:ref.target.id!}};}}}});
}
function registerDocuments(){
  const access:AccessPolicy={...projectAccess,scopedPermissions:true,authorize:async(ctx,target)=>{await projectAccess.authorize?.(ctx,target);if(target.id){const r=await readDocument(ctx.organizationId,"documents",target.id);projectCheck(object(r.data),target);if(ctx.auth)(await import("../../documents/service.js")).requireDocumentDepartmentAccess(ctx.auth,object(r.data),"view_projects");}}};
  const exports:Record<string,DataExport>={};
  for(const kind of ["params","outputs"]){exports[kind]={description:kind==="params"?"A document's published input fields (the values filled into it, such as customer name or price) by name. Only fields its template publishes are returned. Needs a project target and the document id as target.id.":"A document's published computed results (such as totals) by name. Only outputs its template publishes are returned. Needs a project target and the document id as target.id.",schema:{type:"object",additionalProperties:true},schemaVersion:"1",access,authorizeSnapshot:async(ctx,ref,result)=>{const row=await readDocument(ctx.organizationId,"documents",id(ref));const current=object(object(row.data).publication)[kind];const captured=result.provenance.publishedKeys;if(!Array.isArray(current)||!Array.isArray(captured)||captured.some(k=>typeof k!=="string"||!current.includes(k)))throw forbidden("document_export_revoked","A captured document variable is no longer published.");},read:async(ctx,ref)=>{
    const row=await readDocument(ctx.organizationId,"documents",id(ref));const data=object(row.data);projectCheck(data,ref.target);
    const keys=object(data.publication)[kind];if(!Array.isArray(keys))return {status:"missing",code:"document_exports_undeclared",message:"This document has not declared published variables."};
    const values=object(data[kind]);const value=Object.fromEntries(keys.filter((k):k is string=>typeof k==="string"&&Object.hasOwn(values,k)&&!["__proto__","constructor","prototype"].includes(k)).map(k=>[k,values[k]]));
    return {value,revision:String(row.revision),provenance:{documentId:row.id,publishedKeys:Object.keys(value)}};
  }};}
  // Metadata selection is separate from variable reads; selected instances still
  // use each export's normal authorization and explicit publication keys.
  for(const kind of ['params','outputs']) {
    exports[kind]!.listItemSchema=shape(['id','template_id','template_version_id','status','created_at','updated_at']);
    exports[kind]!.list=async(ctx,ref,page)=>{
      const rows=[];
      for(const row of await listDocuments(ctx.organizationId,'documents')) {
        const data=object(row.data);if(data.project_id!==ref.target.projectId || !Array.isArray(object(data.publication)[kind]))continue;
        if(ctx.auth){try{(await import('../../documents/service.js')).requireDocumentDepartmentAccess(ctx.auth,data,'view_projects');}catch(error){if(error instanceof PlatformError && error.statusCode===403)continue;throw error;}}
        rows.push({...pick(data,['template_id','template_version_id','status','created_at','updated_at']),id:row.id});
      }
      return pageRows(rows,ref,page);
    };
  }
  exports.signed = {description:'Published parameters from one accepted document snapshot. Requires the exact signed snapshot ID; never recalculates.', schema:{type:'object',additionalProperties:true},schemaVersion:'1',access,
    argsSchema:{type:'object',properties:{snapshotId:{type:'string'}},required:['snapshotId'],additionalProperties:false},
    read:async(ctx,ref)=>{
      const row=await readDocument(ctx.organizationId,'documents',id(ref));const data=object(row.data);projectCheck(data,ref.target);
      const snapshot=await (await import('../../documents/storage.js')).readDocumentSnapshot(ctx.organizationId,String(ref.args?.snapshotId));
      if(snapshot.document_id!==row.id)throw forbidden('document_snapshot_mismatch','Snapshot does not belong to this document.');
      const pkg=await (await import('../../documents/signing/store.js')).packageForSnapshot(ctx.organizationId,String(ref.args?.snapshotId));
      if(!pkg||pkg.status!=='completed')return {status:'missing',code:'document_not_signed',message:'The snapshot has not completed signing.'};
      const keys=object(data.publication).params;if(!Array.isArray(keys))return {status:'missing',code:'document_exports_undeclared',message:'No parameters have been published.'};
      const values=object(pkg.content.params);const value=Object.fromEntries(keys.filter((k):k is string=>typeof k==='string'&&Object.hasOwn(values,k)&&!['__proto__','prototype','constructor'].includes(k)).map(k=>[k,values[k]]));
      return {value,revision:pkg.content_hash,provenance:{documentId:row.id,snapshotId:pkg.snapshot_id,publishedKeys:Object.keys(value)}};
    },authorizeSnapshot:async(ctx,ref,result)=>{const row=await readDocument(ctx.organizationId,'documents',id(ref));const keys=object(object(row.data).publication).params;const captured=result.provenance.publishedKeys;if(!Array.isArray(keys)||!Array.isArray(captured)||captured.some(k=>!keys.includes(k)))throw forbidden('document_export_revoked','Captured parameters are no longer published.');}
  };
  registerDataProvider({id:"documents",version:"1",apps:["documents","docs","signatures"],exports});
}
