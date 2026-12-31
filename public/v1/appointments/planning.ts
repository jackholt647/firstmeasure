import {assertAppointmentDepartmentPermission,SCHEDULE_VIEW} from './department-access.js';
import {hasResourcePermission,matchesDepartmentFilter} from '../workforce/department-access.js';
import {resolveOrganizationStructure,departmentIdsForSubject} from '../workforce/organization-structure.js';
import {readOrganizationDepartments} from '../workforce/departments.js';
import {env} from '../src/config/env.js';
import {defaultAppointmentCatalog,instantFullAppointmentCatalog} from './defaults.js';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {readBranchModule,saveBranchModule,readDocument,readGlobal,readOrganization,upsertDocument,type JsonObject} from '../platform/storage.js';
import {hasPermission,relevantDepartmentContext,type PlatformAuthContext} from '../platform/auth.js';
import {badRequest,conflict,forbidden} from '../platform/errors.js';
import {withProjectDocumentLock} from '../platform/project_document_mutation.js';
import {evaluateAppointmentAvailability,prepareAppointmentAvailability,subjectMemberIds} from './availability.js';
import {resolveAssignableSubjects} from '../workforce/service.js';
import {assignmentPolicyForEventType,filterAssignableSubjects} from '../workforce/assignability.js';
import {adoptOrganizationTimezone,resolveOrganizationTimezone,zonedParts,zonedInstant} from '../platform/timezone.js';
import {occurrenceDate,createRecurrenceSeries,materializeRecurrenceSeries} from '../platform/recurrence.js';
import {isFirstMeasurePostgresEnabled,withPostgresTransaction,withPlatformPostgresClient} from '../src/database/postgres.js';

import {departmentInBranch,presetsForBranch,otherBranchDepartmentIds,appointmentCatalogSchema,appointmentConfigurationSchema,previewSchema,previewDaysSchema,plannedBookingSchema,requiresProject,type AppointmentConfiguration} from './planning-contracts.js';
export * from './planning-contracts.js';
const object=(v:unknown):JsonObject=>v&&typeof v==='object'&&!Array.isArray(v)?v as JsonObject:{};
const list=(v:unknown):JsonObject[]=>Array.isArray(v)?v.map(object):[];
const key=(v:JsonObject)=>`${v.subject_type}:${v.id}`;

const defaults=defaultAppointmentCatalog;
const optional=<T>(operation:Promise<T>)=>operation.catch((error)=>{if(error.statusCode===404)return null;throw error;});
function addressText(value:unknown):string {
  if(typeof value==='string')return value.trim();
  const a=object(value);return String(a.formatted_address||a.formatted||[a.address1||a.address_1||a.line1||a.address_line1||a.street,a.address2||a.address_2||a.line2||a.address_line2,a.city||a.locality,a.state||a.region||a.province,a.postal_code||a.postalCode||a.zip||a.zip_code,a.country||a.country_code].filter(Boolean).join(', '));
}
export async function companyOffice(orgId:string,branchId:string){
  const [global,branch]=await Promise.all([optional(readGlobal(orgId)),optional(readDocument(orgId,'branch',branchId))]);
  const globalContact=object(object(global?.data).contact),branchContact=object(object(branch?.data).contact);
  for(const contact of [branchContact,globalContact]){
    const address=addressText(contact.business_address||contact.businessAddress)||addressText(contact.address);
    if(address)return {mode:'company_office',label:'Company office',address,...object(contact.location)};
  }
  return {mode:'company_office',label:'Company office',address:''};
}
async function bookingLocation(ctx:PlatformAuthContext,config:AppointmentConfiguration,projectId?:string){
  if(config.location.mode==='none')return {mode:'none',address:''};
  if(config.location.mode==='company_office')return companyOffice(ctx.orgId,ctx.branchId||'default');
  if(config.location.mode==='custom')return {mode:'custom',address:config.location.address};
  const project=projectId?await readDocument(ctx.orgId,'projects',projectId):null,data=object(project?.data);
  return {...object(data.location),mode:'project',address:addressText(data.address||data.project_address||data.location),lat:data.lat||object(data.location).lat,lng:data.lng||object(data.location).lng};
}
export async function readAppointmentCatalog(ctx:PlatformAuthContext){
  const branch=await readBranchModule(ctx.orgId,ctx.branchId||'default','scheduling').catch((error)=>{if(error.statusCode===404)return null;throw error;});
  const stored=object(branch?.data).appointment_catalog;
  const org=await readOrganization(ctx.orgId);
  const isInstant=env.dataEnvironment==='development'&&object(org.metadata).sandbox_workflow_id==='swf_instant_full_org';
  const fallback=isInstant?instantFullAppointmentCatalog():defaults();
  const branchCatalog=stored?appointmentCatalogSchema.parse(stored):fallback;
  const structure=await resolveOrganizationStructure(ctx.orgId),organizationDepartments=structure.catalog;
  // Only this branch's departments are offered here; what a stored preset names of another branch's is dropped.
  const branchId=ctx.branchId||'default',branchDepartments=organizationDepartments.departments.filter(d=>departmentInBranch(d,branchId));
  const departmentIds=new Set(branchDepartments.filter(d=>d.status==='active').map(d=>d.id));
  const branchPresets=stored?presetsForBranch(branchCatalog.presets,organizationDepartments.departments,branchId):branchCatalog.presets.map(p=>({...p,configuration:{...p.configuration,department_ids:p.configuration.department_ids.filter(id=>departmentIds.has(id)),requirements:p.configuration.requirements.map(r=>r.department_id&&!departmentIds.has(r.department_id)?{...r,department_id:undefined}:r)}}));
  // Every type says whether it needs a project, so Settings shows and booking obeys the value the server enforces (FM-557).
  const presets:typeof branchPresets=branchPresets.map(p=>({...p,configuration:{...p.configuration,requires_project:requiresProject(p.configuration)}}));
  const catalog={...branchCatalog,presets,archived:presetsForBranch(branchCatalog.archived||[],organizationDepartments.departments,branchId),departments:branchDepartments,groups:[]};
  const branchDepartmentIds=new Set(branchDepartments.map(d=>d.id));
  const resources=await resolveAssignableSubjects(ctx.orgId,ctx.branchId||'default',{allow_unassigned:true,rules:[]},{lean_users:true});
  const visible=resources.subjects.map((r:JsonObject)=>({id:r.id,key:key(r),name:r.name||r.label||r.id,subject_type:r.subject_type,role_ids:r.role_ids,group_kind_id:r.group_kind_id,department_ids:departmentIdsForSubject(structure,String(r.subject_type),String(r.id)).filter(id=>branchDepartmentIds.has(id)),member_user_ids:subjectMemberIds(r)})).filter(r=>hasResourcePermission({...ctx,organizationStructure:structure},SCHEDULE_VIEW,{department_ids:r.department_ids,branch_id:ctx.branchId})&&matchesDepartmentFilter({...ctx,organizationStructure:structure},{department_ids:r.department_ids}));
  return {catalog,department_context:relevantDepartmentContext({...ctx,organizationStructure:structure}),company_office:await companyOffice(ctx.orgId,ctx.branchId||'default'),revision:Number(branch?.revision||0),can_manage:hasPermission(ctx,'manage_company_settings'),resources:visible,unstaffed:await unstaffedPresets(ctx.orgId,presets,branchDepartments,visible),sales_department_ids:await salesDepartments(branchDepartments,presets)};
}
const salesDepartments=async(departments:ReturnType<typeof defaults>['departments'],presets:{id:string;configuration:AppointmentConfiguration}[])=>(await import('./sales-team.js')).salesDepartmentIds(departments,presets);
/**
 * The types nobody can go to yet (GP-144): a requirement nobody could ever meet, with whether it wants a salesperson
 * (`sales`, a requirement of a Sales department or a sales appointment) or a group (`teams`), so the New appointment
 * dialog's type step offers to add people. GP-176: otherwise who it wants (`role`: a repair technician or someone of
 * the department, `department_id`), which the team setup adds. A type that needs nobody, or whose people are only
 * busy, is not one.
 */
async function unstaffedPresets(orgId:string,presets:{id:string;configuration:AppointmentConfiguration}[],departments:ReturnType<typeof defaults>['departments'],resources:JsonObject[]){
  const roleOf=await staffRoles(orgId,departments,presets),out:{id:string;sales:boolean;teams:boolean;role:string;department_id:string|null}[]=[];
  for(const preset of presets){
    let gaps:ReturnType<typeof appointmentStaffing>=[];
    try{gaps=appointmentStaffing(preset.configuration,departments,resources).filter(r=>r.unstaffed);}catch{continue;}
    if(!gaps.length)continue;
    const roles=gaps.map(r=>roleOf(r,preset.configuration,preset.id)),person=gaps.find((r,i)=>roles[i]!=='teams');
    out.push({id:preset.id,sales:roles.includes('sales'),teams:roles.includes('teams'),role:person?roleOf(person,preset.configuration,preset.id):'teams',department_id:person?.department_id||null});
  }
  return out;
}
const staffRoles=async(orgId:string,departments:ReturnType<typeof defaults>['departments'],presets:{id:string;configuration:AppointmentConfiguration}[])=>(await import('./sales-team.js')).staffRoles(orgId,departments,presets);
/** The preview's staffing, each requirement with who it wants (GP-176), so the dialog's note offers the setup that adds them. */
async function staffingWithRoles(orgId:string,config:AppointmentConfiguration,departments:ReturnType<typeof defaults>['departments'],presets:{id:string;configuration:AppointmentConfiguration}[],resources:JsonObject[]){
  const roleOf=await staffRoles(orgId,departments,presets);
  return appointmentStaffing(config,departments,resources).map(r=>({...r,role:roleOf(r,config)}));
}
export async function saveAppointmentCatalog(ctx:PlatformAuthContext,input:unknown){
  if(!hasPermission(ctx,'manage_company_settings'))throw forbidden('appointment_catalog_denied','Company settings permission is required.');
  const {catalog,revision}=z.object({catalog:appointmentCatalogSchema,revision:z.number().int().nonnegative()}).strict().parse(input);
  const organizationDepartments=await readOrganizationDepartments(ctx.orgId),branchId=ctx.branchId||'default';
  const foreign=otherBranchDepartmentIds(catalog,organizationDepartments.departments,branchId);
  if(foreign.length)throw badRequest('department_other_branch','This branch\'s appointments can only use its own departments.',{department_ids:foreign});
  if(JSON.stringify(catalog.departments)!==JSON.stringify(organizationDepartments.departments.filter(d=>departmentInBranch(d,branchId))))throw conflict('departments_owned_by_organization','Manage departments in organization Settings. Reload the appointment before saving a preset.');
  for(const rows of [catalog.departments,catalog.presets])if(new Set(rows.map(r=>r.id)).size!==rows.length)throw badRequest('duplicate_catalog_id','Each entry needs a unique ID.');
  const deps=new Set(catalog.departments.map(d=>d.id));
  if(catalog.presets.some(p=>p.configuration.department_ids.some(d=>!deps.has(d))||p.configuration.requirements.some(r=>r.department_id&&!deps.has(r.department_id))))throw badRequest('unknown_department','A preset references a missing department.');
  return withProjectDocumentLock(ctx.orgId,'appointment_catalog',async()=>{
    const current=await readBranchModule(ctx.orgId,ctx.branchId||'default','scheduling').catch((error)=>{if(error.statusCode===404)return null;throw error;});
    if(Number(current?.revision||0)!==revision)throw conflict('stale_catalog','Settings changed. Reopen the editor before saving.');
    // Whoever saves the types without the archived ones (the booking dialog, a setup) does not lose them; a type is in one of the two.
    const kept=(catalog.archived||appointmentCatalogSchema.shape.archived.parse(object(object(current?.data).appointment_catalog).archived)||[]).filter(p=>!catalog.presets.some(one=>one.id===p.id));
    await saveBranchModule(ctx.orgId,ctx.branchId||'default','scheduling',{data:{...object(current?.data),appointment_catalog:{...catalog,archived:kept}},expected_revision:revision},{replace:true});
    return readAppointmentCatalog(ctx);
  });
}
function departmentPool(resources:JsonObject[],department:ReturnType<typeof defaults>['departments'][number]){
  const rules:JsonObject[]=[];
  if(department.role_ids.length)rules.push({subject_types:['organization_user'],role_ids:department.role_ids});
  if(department.group_kind_ids.length)rules.push({subject_types:['resource_group'],group_kind_ids:department.group_kind_ids});
  const matched=rules.length?filterAssignableSubjects(resources,{rules,allow_unassigned:false}):[];
  if(department.status==='archived')return [];
  return resources.filter(r=>Array.isArray(r.department_ids)?r.department_ids.includes(department.id):department.subject_keys.includes(key(r))||matched.some(m=>key(m)===key(r)));
}
type Requirement=AppointmentConfiguration['requirements'][number];
/** Who could meet a requirement at all: its department's people and groups of the kind it names. */
function requirementPool(requirement:Requirement,departments:ReturnType<typeof defaults>['departments'],resources:JsonObject[]){
  const dep=requirement.department_id?departments.find(d=>d.id===requirement.department_id):null;
  if(requirement.department_id&&!dep)throw badRequest('unknown_department','A selected department no longer exists.');
  let pool=dep?departmentPool(resources,dep):resources;
  pool=pool.filter(r=>['organization_user','resource_group'].includes(String(r.subject_type))&&(requirement.subject_type==='any'||r.subject_type===requirement.subject_type));
  if(requirement.subject_type==='any'){const seen=new Set<string>();pool=pool.filter(r=>{const ids=r.subject_type==='organization_user'?[String(r.id)]:Array.isArray(r.member_user_ids)?r.member_user_ids.map(String):[];if(ids.some(id=>seen.has(id)))return false;ids.forEach(id=>seen.add(id));return true;});}
  return pool;
}
/** Of a requirement's pool, the ones free now (a group with enough of its members free), each person counted once. */
function freeFor(requirement:Requirement,pool:JsonObject[],available:Set<string>){
  const candidates=pool.filter(r=>available.has(key(r))&&(requirement.mode!=='specific'||requirement.subject_keys.includes(key(r))));
  const usable=candidates.filter(r=>{
    if(r.subject_type!=='resource_group'||!requirement.crew_member_percent)return true;
    const members=Array.isArray(r.member_user_ids)?r.member_user_ids as string[]:[];
    return members.length>0&&members.filter(id=>available.has(`organization_user:${id}`)).length>=Math.ceil(members.length*requirement.crew_member_percent/100);
  });
  const distinct:JsonObject[]=[];const covered=new Set<string>();
  for(const resource of usable){const memberIds=resource.subject_type==='organization_user'?[String(resource.id)]:Array.isArray(resource.member_user_ids)?resource.member_user_ids.map(String):[];if(memberIds.some(id=>covered.has(id)))continue;distinct.push(resource);memberIds.forEach(id=>covered.add(id));}
  return distinct;
}
/**
 * Staffing for the New appointment dialog (GP-85): for each requirement, how many could ever meet it (`pool`) and, with
 * `available`, how many are free (`free`). A requirement nobody can meet at all (`pool` 0: no groups of that kind yet)
 * is `unstaffed`.
 */
export function appointmentStaffing(config:AppointmentConfiguration,departments:ReturnType<typeof defaults>['departments'],resources:JsonObject[],available?:Set<string>){
  return config.requirements.map(requirement=>{
    const pool=requirementPool(requirement,departments,resources);
    return {subject_type:requirement.subject_type,department_id:requirement.department_id||null,pool:pool.length,unstaffed:!pool.length,...(available?{free:freeFor(requirement,pool,available).length}:{})};
  });
}
/**
 * The people and groups a booking takes, or null when a requirement cannot be met. With `unstaffed: 'allow'` (a person
 * booking, GP-85) a requirement nobody can meet at all, because the organization has no one of that kind yet, is left
 * unassigned instead (unmet staffing warns, docs/architecture/assignee-base.md); one whose people are only busy still
 * blocks. A customer booking never takes an unassigned time.
 */
export function selectAppointmentResources(config:AppointmentConfiguration,departments:ReturnType<typeof defaults>['departments'],resources:JsonObject[],available:Set<string>,options:{unstaffed?:'allow'|'block'}={}){
  const chosen=new Map<string,JsonObject>();
  for(const requirement of config.requirements){
    const pool=requirementPool(requirement,departments,resources);
    if(!pool.length&&options.unstaffed==='allow'&&requirement.mode!=='specific')continue;
    const count=requirement.mode==='all'?pool.length:requirement.mode==='percent'?Math.ceil(pool.length*requirement.percent/100):requirement.mode==='specific'?requirement.subject_keys.length:requirement.count;
    if(!count)return null;
    const distinct=freeFor(requirement,pool,available);
    if(distinct.length<count)return null;
    for(const resource of distinct.slice(0,count)){
      chosen.set(key(resource),resource);
      if(resource.subject_type==='resource_group'&&requirement.crew_member_percent){
        const members=(resource.member_user_ids as string[]).filter(id=>available.has(`organization_user:${id}`)).slice(0,Math.ceil((resource.member_user_ids as string[]).length*requirement.crew_member_percent/100));
        for(const id of members){const member=resources.find(r=>r.subject_type==='organization_user'&&r.id===id);if(member)chosen.set(key(member),member);}
      }
    }
  }
  return [...chosen.values()];
}
function dayKey(date:Date,zone:string){const p=zonedParts(date,zone);return `${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`;}
async function projectAccess(ctx:PlatformAuthContext,projectId?:string){if(!projectId)return;const doc=await readDocument(ctx.orgId,'projects',projectId);if((String(object(doc.data).branch_id||'default'))!==(ctx.branchId||'default'))throw forbidden('appointment_branch_mismatch','Choose a project in your current branch.');}
/** A time's free count: of the requirements someone can meet, the fewest free (how many could go then). */
function freeCount(config:AppointmentConfiguration,departments:ReturnType<typeof defaults>['departments'],resources:JsonObject[],available:Set<string>){
  const counts=appointmentStaffing(config,departments,resources,available).filter(r=>!r.unstaffed).map(r=>Number(r.free));
  return counts.length?Math.min(...counts):null;
}
async function assignableKeys(ctx:PlatformAuthContext,eventTypeId:string){
  const branchId=ctx.branchId||'default',module=await readBranchModule(ctx.orgId,branchId,'scheduling').catch(()=>null);
  const type=object(object(object(module?.data).event_types)[eventTypeId]);
  return new Set((await resolveAssignableSubjects(ctx.orgId,branchId,assignmentPolicyForEventType(type,eventTypeId),{lean_users:true})).subjects.map(key));
}
/** `unstaffed: 'allow'` is a person booking (selectAppointmentResources); a customer's booking and the forms leave it out. */
export async function previewAppointment(ctx:PlatformAuthContext,input:z.infer<typeof previewSchema>,options:{unstaffed?:'allow'|'block'}={}){
  const {days,...rest}=await previewAppointmentDays(ctx,{...(input.project_id?{project_id:input.project_id}:{}),requests:[{date:input.date}],configuration:input.configuration,...(input.timezone?{timezone:input.timezone}:{})},options);
  return {...rest,slots:days[0]!.slots};
}
/**
 * Many days of the New appointment dialog at once (GP-471): the catalog and availability's inputs are read once and
 * every requested date (each with its own `duration_days` in full-day mode) is evaluated from them, with exactly the
 * slots a preview of that date alone gives. The booking calendar asks for a whole month in one request.
 */
export async function previewAppointmentDays(ctx:PlatformAuthContext,input:z.infer<typeof previewDaysSchema>,options:{unstaffed?:'allow'|'block'}={}){
  assertAppointmentDepartmentPermission(ctx,input.configuration,SCHEDULE_VIEW);
  await projectAccess(ctx,input.project_id);
  const base=input.configuration,staff=options.unstaffed==='allow';
  const zoneRead=resolveOrganizationTimezone(ctx.orgId,ctx.branchId||'default',input.timezone);
  const preparing=Promise.all([zoneRead,bookingLocation(ctx,base,input.project_id)]).then(([zone,location])=>prepareAppointmentAvailability(ctx.orgId,ctx.branchId||'default',{project_id:input.project_id,event_type_id:'appointment',duration_minutes:base.duration_minutes,address:location,limit:500},{assignmentPolicy:{allow_unassigned:true,rules:[]},slotMinutes:base.slot_minutes,fullDay:base.timing_mode==='days',timezone:zone,staff}));
  const [bundle,zone,prepared]=await Promise.all([readAppointmentCatalog(ctx),zoneRead,preparing]);
  const catalog=bundle.catalog;
  // Who the event type lets go, as the save checks it: nobody is counted free, or picked, whom the save then refuses.
  const allowed=await assignableKeys(ctx,base.event_type_id||'appointment');
  const resources=bundle.resources.filter(r=>allowed.has(key(r))&&hasResourcePermission(ctx,hasResourcePermission(ctx,'manage_schedule',base)?'manage_schedule':SCHEDULE_VIEW,{department_ids:r.department_ids,branch_id:ctx.branchId}));
  if(base.department_ids.some(id=>!catalog.departments.some(d=>d.id===id)))throw badRequest('unknown_department','A selected department no longer exists.');
  if(base.requirements.some(r=>r.department_id&&!base.department_ids.includes(r.department_id)))throw badRequest('department_requirement','Staffing departments must also be selected for this appointment.');
  // How many groups and outside companies the organization has: the dialog says when there are none (GP-85).
  const teams={groups:resources.filter(r=>r.subject_type==='resource_group').length,companies:resources.filter(r=>r.subject_type==='organization_connection').length};
  const cache=new Map<string,ReturnType<typeof evaluateAppointmentAvailability>>();
  const daily=(date:string)=>{
    if(!cache.has(date))cache.set(date,evaluateAppointmentAvailability(prepared,{start_date:date,end_date:date,limit:500}));
    return cache.get(date)!;
  };
  const days=input.requests.map(request=>({date:request.date,...(base.timing_mode==='days'?{duration_days:request.duration_days??base.duration_days}:{}),slots:previewSlots({...base,...(request.duration_days?{duration_days:request.duration_days}:{})},request.date,zone,daily,catalog.departments,resources,options,prepared.settings.redundancy)}));
  return {ok:true,timezone:zone,staffing:await staffingWithRoles(ctx.orgId,base,catalog.departments,catalog.presets,resources),teams,sales_department_ids:await salesDepartments(catalog.departments,catalog.presets),days};
}
/** One date's preview slots from evaluated days (`daily`). */
function previewSlots(config:AppointmentConfiguration,date:string,zone:string,daily:(date:string)=>ReturnType<typeof evaluateAppointmentAvailability>,departments:ReturnType<typeof defaults>['departments'],resources:JsonObject[],options:{unstaffed?:'allow'|'block'},redundancy:{reserve_count:number;reserve_percent:number}):JsonObject[]{
  const day=daily(date),slots:JsonObject[]=[];
  const rule=config.recurrence?{...config.recurrence,end_at:''}:null;
  /** What the company holds back is never offered to a customer: of those free who could go, that many stay. */
  const heldBack=(free:number|null)=>options.unstaffed!=='allow'&&free!==null&&free-Math.max(redundancy.reserve_count,Math.ceil(free*redundancy.reserve_percent/100))<1;
  if(config.timing_mode==='days'){
    const [y,m,d]=date.split('-').map(Number),anchor=zonedInstant(y!,m!,d!,0,0,zone);
    let available:Set<string>|null=null,valid=true;
    const starts=Array.from({length:rule?.occurrence_count||1},(_,i)=>rule?occurrenceDate(anchor,rule,i,zone):anchor);
    let previousEnd:Date|null=null;
    for(const start of starts){
      const local=zonedParts(start,zone);
      if(previousEnd&&start<previousEnd){valid=false;break;}
      previousEnd=zonedInstant(local.year,local.month,local.day+config.duration_days,0,0,zone);
      for(let offset=0;offset<config.duration_days;offset++){
        const date=zonedInstant(local.year,local.month,local.day+offset,0,0,zone);
        if(date.getTime()>Date.now()+730*86400000){valid=false;break;}
        const option=daily(dayKey(date,zone)).slots[0];
        if(!option){valid=false;break;}
        const keys=new Set(list(option.candidates).filter(r=>Number(r.available_units)>0).map(r=>String(r.resource_key)));
        available=available===null?keys:new Set(Array.from(available as Set<string>).filter(k=>keys.has(k)));
      }
      if(!valid)break;
    }
    const assigned=valid&&!heldBack(freeCount(config,departments,resources,available||new Set()))?selectAppointmentResources(config,departments,resources,available||new Set(),options):null;
    const end=zonedInstant(y!,m!,d!+config.duration_days,0,0,zone);
    return [{start_at:anchor.toISOString(),window_end_at:end.toISOString(),available:!!assigned,free:valid?freeCount(config,departments,resources,available||new Set()):0,label:`${config.duration_days} full day${config.duration_days===1?'':'s'} · ${date}`,plan:assigned?{start_at:anchor.toISOString(),end_at:end.toISOString(),resources:assigned}:null}];
  }
  const label=new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'numeric',minute:'2-digit'});
  for(const raw of day.slots){
    const anchor=new Date(String(raw.start_at)),windowEnd=new Date(anchor.getTime()+config.window_minutes*60000);
    const occurrences=Array.from({length:rule?.occurrence_count||1},(_,i)=>rule?occurrenceDate(anchor,rule,i,zone):anchor);
    if(occurrences.some(date=>date.getTime()>Date.now()+730*86400000))continue;
    let plan:JsonObject|null=null,free:number|null=null;
    for(let offset=0;offset<=config.window_minutes-config.duration_minutes;offset+=config.slot_minutes){
      let available:Set<string>|null=null,valid=true;
      const starts=occurrences.map(date=>new Date(date.getTime()+offset*60000));
      for(const start of starts){
        if(dayKey(start,zone)!==dayKey(new Date(start.getTime()+config.duration_minutes*60000-1),zone)){valid=false;break;}
        const options=daily(dayKey(start,zone));
        const slot=options.slots.find(s=>s.start_at===start.toISOString());
        if(!slot){valid=false;break;}
        const keys=new Set(list(slot.candidates).filter(r=>Number(r.available_units)>0).map(r=>String(r.resource_key)));
        available=available===null?keys:new Set(Array.from(available as Set<string>).filter((k:string)=>keys.has(k)));
      }
      if(!valid)continue;
      const here=freeCount(config,departments,resources,available||new Set());
      const assigned=heldBack(here)?null:selectAppointmentResources(config,departments,resources,available||new Set(),options);
      if(here!==null)free=Math.max(free??0,here);
      if(assigned){plan={start_at:starts[0]!.toISOString(),end_at:new Date(starts[0]!.getTime()+config.duration_minutes*60000).toISOString(),resources:assigned};break;}
    }
    slots.push({start_at:anchor.toISOString(),available:!!plan,free,label:config.window_minutes>config.duration_minutes?`${label.format(anchor)} – ${label.format(windowEnd)} arrival`:`${label.format(anchor)}`,window_end_at:windowEnd.toISOString(),plan});
  }
  return slots;
}
/** A type that needs a project (FM-557) is never booked without one, whatever the booking's copy of it says; a custom
 *  appointment needs one only when it says so. */
async function assertProjectOptional(ctx:PlatformAuthContext,config:AppointmentConfiguration){
  const preset=config.preset_id?(await readAppointmentCatalog(ctx)).catalog.presets.find(p=>p.id===config.preset_id):null;
  if(preset?requiresProject(preset.configuration):config.requires_project===true)throw badRequest('appointment_project_required',`${preset?`“${preset.label}”`:'This appointment'} needs a project. Choose a project or make a new one.`);
}
// A staff booking is internal until someone shares it; a customer who books
// it themselves (a website form) already knows about it.
export async function bookPlannedAppointment(ctx:PlatformAuthContext,input:z.infer<typeof plannedBookingSchema>,options:{customerBooked?:boolean}={}){
  assertAppointmentDepartmentPermission(ctx,input.configuration,'manage_schedule');
  if(!input.project_id)await assertProjectOptional(ctx,input.configuration);
  const work=()=>withProjectDocumentLock(ctx.orgId,'\u0000appointment_bookings',async()=>{
    await projectAccess(ctx,input.project_id);
    const fingerprint=createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const prior=await readDocument(ctx.orgId,'appointment_bookings',input.event_id).catch((error)=>{if(error.statusCode===404)return null;throw error;});
    if(prior){if(prior.data.fingerprint!==fingerprint||prior.data.actor!==ctx.userId)throw conflict('appointment_booking_conflict','This booking ID has already been used.');if(prior.data.result)return prior.data.result;throw conflict('appointment_booking_pending','This booking is still being saved. Refresh the calendar before trying again.');}
    // A customer booking (a website form) is in the visitor's zone when the company has none, but never sets the company's.
    const zone=options.customerBooked?await resolveOrganizationTimezone(ctx.orgId,ctx.branchId||'default',input.timezone):await adoptOrganizationTimezone(ctx.orgId,ctx.branchId||'default',input.timezone);
    const preview=await previewAppointment(ctx,{project_id:input.project_id,date:dayKey(new Date(input.start_at),zone),configuration:input.configuration,timezone:zone},{unstaffed:options.customerBooked?'block':'allow'});
    const slot=preview.slots.find(s=>s.start_at===new Date(input.start_at).toISOString()&&s.available);
    if(!slot)throw conflict('appointment_slot_unavailable','The requirements are no longer available at that time. Choose another slot.');
    const plan=object(slot.plan),resources=list(plan.resources),config=input.configuration;
    const people=resources.filter(r=>r.subject_type==='organization_user').map(r=>r.id);
    const location=await bookingLocation(ctx,config,input.project_id);
    const event:JsonObject={id:input.event_id,title:config.title,type:'appointment',event_type_default_id:config.event_type_id||'appointment',department_ids:config.department_ids,delivery:config.delivery,appointment_configuration:config,start_at:plan.start_at,end_at:plan.end_at,duration_minutes:config.timing_mode==='days'?config.duration_days*1440:config.duration_minutes,all_day:config.timing_mode==='days',duration_days:config.timing_mode==='days'?config.duration_days:undefined,location,location_mode:config.location.mode,address:location.address,arrival_window_start_at:slot.start_at,arrival_window_end_at:slot.window_end_at,status:'scheduled',branch_id:ctx.branchId||'default',booking_actor:ctx.userId,assigned_user_ids:people,assigned_user_id:people[0]||'',resource_refs:resources.map(r=>({kind:r.subject_type,id:r.id,name:r.name})),customer_visible:options.customerBooked===true};
    await upsertDocument(ctx.orgId,'appointment_bookings',{id:input.event_id,data:{fingerprint,actor:ctx.userId,status:'saving'}},{replace:true});
    let result:JsonObject;
    if(config.recurrence){
      const created=await createRecurrenceSeries(ctx.orgId,{id:`series_${input.event_id}`,project_id:input.project_id||'',branch_id:ctx.branchId||'default',title:config.title,start_at:plan.start_at,timezone:zone,recurrence:config.recurrence,event_template:event},ctx.userId);
      const made=await materializeRecurrenceSeries(ctx.orgId,created.series,{horizonDays:730,timezone:zone,occurrences:created.occurrences});
      if(input.project_id)await (await import('./service.js')).planVisitReminders(ctx.orgId,ctx.branchId||'default',input.project_id,made.occurrences.map(one=>object(one.event))).catch(()=>{});
      result={ok:true,event,series:created.series};
    }else{
      const api=await import('../platform/api.js');
      result=input.project_id?await api.saveProjectScheduleEvent(ctx.orgId,input.project_id,ctx,{branch_id:ctx.branchId||'default',event}):{ok:true,event,document:await api.saveCalendarEventDocument(ctx.orgId,input.event_id,{data:event,metadata:{kind:'calendar_event'}},true,ctx)};
    }
    await upsertDocument(ctx.orgId,'appointment_bookings',{id:input.event_id,data:{fingerprint,actor:ctx.userId,result,status:'saved'}},{replace:true});
    return result;
  });
  if(!isFirstMeasurePostgresEnabled())return work();
  return withPostgresTransaction(client=>withPlatformPostgresClient(client,async()=>{await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[`appointment:${ctx.orgId}`]);return work();}));
}
