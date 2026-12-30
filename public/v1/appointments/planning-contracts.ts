import {departmentSchema} from '../workforce/department-contracts.js';
import {z} from 'zod';
const id=z.string().trim().min(1).max(120);
const ids=z.array(id).max(200);
export const staffingSchema=z.object({department_id:id.optional(),subject_type:z.enum(['any','organization_user','resource_group']).default('any'),mode:z.enum(['count','all','percent','specific']).default('count'),count:z.number().int().min(1).max(100).default(1),percent:z.number().min(1).max(100).default(100),subject_keys:ids.default([]),crew_member_percent:z.number().min(0).max(100).default(0)}).strict();
export const appointmentConfigurationSchema=z.object({
  title:z.string().trim().min(1).max(200).default('Appointment'),preset_id:id.optional(),department_ids:ids.default([]),delivery:z.boolean().default(false),
  // The event type a booking carries (docs/architecture/crm.md, "Appointment setting"): a sales preset names sales_appointment so its bookings advance sales scopes.
  event_type_id:id.optional(),
  timing_mode:z.enum(['timed','days']).default('timed'),duration_days:z.number().int().min(1).max(31).default(2),
  location:z.object({mode:z.enum(['project','company_office','custom','none']).default('project'),address:z.string().trim().max(1000).default('')}).strict().default({mode:'project',address:''}),
  duration_minutes:z.number().int().min(5).max(1440).default(60),window_minutes:z.number().int().min(5).max(1440).default(60),slot_minutes:z.number().int().min(5).max(240).default(30),
  requirements:z.array(staffingSchema).max(12).default([]),
  // What the customer is texted (FM-515, set by the appointment setup): before it starts, and when someone is on the way. `confirm` asks the customer to confirm (or not) whatever the company does by default (GP-786). Absent, a type gets what the company sends.
  customer_texts:z.object({confirm:z.boolean().optional(),reminder:z.boolean().default(false),on_my_way:z.boolean().default(true)}).strict().optional(),
  // Whether a booking of this type must name a project (FM-557): No project and a bare address are not offered. Absent: requiresProject decides.
  requires_project:z.boolean().optional(),
  // How a visit of this type is timed (docs/architecture/assignee-tracking.md, "Visit timers"): `manual` (the person presses
  // I've arrived and Complete), `location` (the phone's location starts each person's timer on arriving at the project
  // and stops it on leaving), or `both` (whichever comes first). Absent is manual.
  visit_timing:z.enum(['manual','location','both']).optional(),
  recurrence:z.object({frequency:z.enum(['daily','weekly','monthly','quarterly','yearly']),interval:z.number().int().min(1).max(52).default(1),occurrence_count:z.number().int().min(2).max(52).default(8)}).strict().nullable().default(null)
}).strict().refine(v=>v.timing_mode==='days'||v.window_minutes>=v.duration_minutes,{message:'Arrival window must be at least the appointment duration.',path:['window_minutes']});
export type AppointmentConfiguration=z.infer<typeof appointmentConfigurationSchema>;
const PROJECT_EVENT_TYPES=new Set(['sales_appointment','sales_follow_up','project_work']);
/** A type that says whether it needs a project is taken at its word. One saved before it could say (FM-557): sales and
 *  production work does (it counts as sales or project work, or belongs to the sales or production department); a
 *  meeting at the company office does not. */
export function requiresProject(config:Pick<AppointmentConfiguration,'requires_project'|'department_ids'|'event_type_id'|'location'>){
  if(typeof config.requires_project==='boolean')return config.requires_project;
  if(config.location?.mode==='company_office')return false;
  return PROJECT_EVENT_TYPES.has(config.event_type_id||'')||(config.department_ids||[]).some(id=>id==='sales'||id==='production');
}

// Departments are the organization's (docs/architecture/branches.md). A copy saved with the older category and unit fields reads without them.
const catalogDepartmentSchema=z.preprocess(value=>{if(!value||typeof value!=='object'||Array.isArray(value))return value;const {group_id:_group,division_id:_division,...rest}=value as Record<string,unknown>;return rest;},departmentSchema);
// `groups` held department categories, which no longer exist: it is accepted and always empty.
/** An appointment type. Its colour and icon are what the calendar and the type cards show it with; absent is the look of its department. */
export const appointmentPresetSchema=z.object({id,label:z.string().trim().min(1).max(100),color:z.string().regex(/^#[0-9a-f]{6}$/i).optional(),icon:z.string().regex(/^fa-[a-z0-9-]{1,40}$/).optional(),configuration:appointmentConfigurationSchema}).strict();
// `presets` are the types on offer, in their order; `archived` the ones put away, which nothing offers and Settings can bring back.
export const appointmentCatalogSchema=z.object({departments:z.array(catalogDepartmentSchema).max(500),groups:z.array(z.object({id,label:z.string().trim().min(1).max(100)}).strict()).max(100).transform(()=>[] as Array<{id:string;label:string}>).default([]),presets:z.array(appointmentPresetSchema).max(200),archived:z.array(appointmentPresetSchema).max(200).optional()}).strict();
// The person's device zone; used only when the organization has none of its own (FM-504).
const deviceTimezone=z.string().trim().max(80).optional();
export const previewSchema=z.object({project_id:id.optional(),date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),configuration:appointmentConfigurationSchema,timezone:deviceTimezone}).strict();
// Many dates of the preview in one request (GP-471): a month of the booking calendar, each date with its own full-day length.
export const previewDaysSchema=z.object({project_id:id.optional(),requests:z.array(z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),duration_days:z.number().int().min(1).max(31).optional()}).strict()).min(1).max(100),configuration:appointmentConfigurationSchema,timezone:deviceTimezone}).strict();
export const plannedBookingSchema=z.object({project_id:id.optional(),event_id:z.string().regex(/^appointment_[a-zA-Z0-9-]{16,80}$/),start_at:z.string().datetime({offset:true}),configuration:appointmentConfigurationSchema,timezone:deviceTimezone}).strict();


/**
 * A branch's appointment catalog offers only that branch's departments (docs/architecture/branches.md). A department
 * always has a branch_id in the current model; one without it is treated as belonging to every branch.
 */
export function departmentInBranch(department:{branch_id?:string},branchId:string){
  return !department.branch_id||department.branch_id===(branchId||'default');
}
type CatalogPreset=z.infer<typeof appointmentCatalogSchema>['presets'][number];
/** Drops, without failing, what a stored preset names of another branch's departments: those department ids and those staffing requirements. */
export function presetsForBranch(presets:CatalogPreset[],departments:Array<{id:string;branch_id?:string}>,branchId:string):CatalogPreset[]{
  const elsewhere=new Set(departments.filter(d=>!departmentInBranch(d,branchId)).map(d=>d.id));
  return presets.map(p=>({...p,configuration:{...p.configuration,department_ids:p.configuration.department_ids.filter(id=>!elsewhere.has(id)),requirements:p.configuration.requirements.filter(r=>!r.department_id||!elsewhere.has(r.department_id))}}));
}
/** The department ids of other branches a catalog being saved names, in its departments or its presets. Empty when it is all this branch's. */
export function otherBranchDepartmentIds(catalog:z.infer<typeof appointmentCatalogSchema>,departments:Array<{id:string;branch_id?:string}>,branchId:string){
  const elsewhere=new Set(departments.filter(d=>!departmentInBranch(d,branchId)).map(d=>d.id));
  return [...new Set([...catalog.departments.map(d=>d.id),...catalog.presets.flatMap(p=>[...p.configuration.department_ids,...p.configuration.requirements.map(r=>r.department_id||'')])].filter(id=>elsewhere.has(id)))];
}
