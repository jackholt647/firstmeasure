import { nextTestPhone, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

type TestClient = ReturnType<typeof createSessionClient>;

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown, omitCsrf = false) => {
    const response = await (app.inject as any)({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(!omitCsrf && csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [
        sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "",
        csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""
      ].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    let data: any = null;
    try {
      data = response.body ? JSON.parse(response.body) : null;
    } catch {
      data = null;
    }
    return { statusCode: response.statusCode, body: response.body, data };
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.data;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-apptconf-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.WORK_SCHEDULER_DISABLED = "1";
  process.env.APPOINTMENT_CONFIRMATIONS_DISABLED = "1";
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.OPENAI_API_KEY = "";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.MESSAGING_STORAGE_ROOT = path.join(storageRoot, "messaging");
  process.env.V1_LOG_LEVEL = "error";
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  await (await import("../firstmeasure/job_runtime.js")).stopFirstMeasureJobRuntime();
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkDatabase } = await import("../work/storage.js");
  const { closeAppointmentsDatabase } = await import("../appointments/storage.js");
  (await closeWorkDatabase());
  (await closeAppointmentsDatabase());
  const { closeSqlStoresForTests } = await import("../platform/sql_store.js");
  await closeSqlStoresForTests();
  if (storageRoot) {
    try {
      await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error: any) {
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
    }
  }
});

async function registerOwner(client: TestClient) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await client.request("POST", "/v1/platform/auth/register", {
    email: `appt-owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Appointment Test Owner",
    phone: nextTestPhone(),
    company: "Appointment Confirmation Test Org",
    organization_id: `org_apptconf_${suffix}`
  });
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(String(registered.organization.id), { "platform.expanded_access": true });
  return { orgId: String(registered.organization.id), userId:String(registered.user.id), suffix };
}

async function createProject(orgId: string, projectId: string, name: string, contact: { email: string; phone: string }) {
  const { upsertProjectWithContacts } = await import("./helpers/project-contacts.js");
  await upsertProjectWithContacts(orgId, {
    id: projectId,
    data: {
      id: projectId,
      title: `${name} Roof Replacement`,
      branch_id: "default",
      status: "open",
      address: "1200 Example Ave",
      contacts: [{ id: `contact_${projectId}`, name, email: contact.email, phone: contact.phone, primary: true }]
    }
  });
}

// ── Pure timing / parsing units ─────────────────────────────────────────────


test('staff booking validates authority, rechecks availability, and retries without duplication', async () => {
  const client = createSessionClient();
  const {orgId} = await registerOwner(client);
  const {saveBranchModule, upsertDocument, readDocument} = await import('../platform/storage.js');
  const {saveCapabilityValues} = await import('../platform/capabilities.js');
  await saveCapabilityValues(orgId, {'platform.scheduling':true,'scheduling.appointment_slots':true});
  await saveBranchModule(orgId, 'default', 'scheduling', {data:{
    self_service:{default_policy:{min_notice_minutes:0}},
    event_types:{sales_appointment:{duration_minutes:60,slot_minutes:30,assignment_policy:{allow_unassigned:true,rules:[]}}}
  }}, {replace:true});
  await createProject(orgId, 'booking_project', 'Customer', {email:'',phone:''});
  const day = new Date(Date.now()+48*3600000).toISOString().slice(0,10);
  const availability = await client.request('GET', `/v1/appointments/organizations/${orgId}/availability?project_id=booking_project&start_date=${day}&end_date=${day}`);
  const slot = availability.slots.find((row:any) => row.available);
  assert.ok(slot);
  const url = `/v1/appointments/organizations/${orgId}/book`;
  const body = {project_id:'booking_project',event_id:'appointment_0123456789abcdef',start_at:slot.start_at};
  const anonymous = await app.inject({method:'POST',url,payload:body});
  assert.equal(anonymous.statusCode,401);
  assert.equal((await client.raw('POST',url,body,true)).statusCode,403);
  assert.equal((await client.raw('POST',url,{...body,assigned_user_id:'arbitrary'})).statusCode,400);
  const booked = await client.request('POST',url,body);
  assert.equal(booked.event.start_at,slot.start_at);
  assert.equal(booked.event.customer_visible,false,'a staff booking is not shared with the customer until someone shares it');
  const again = await client.request('POST',url,body);
  assert.equal(again.event.id,booked.event.id);
  const stored = await readDocument(orgId,'projects','booking_project');
  assert.equal((stored.data.events as any[]).length,1);
  const invalid = await client.raw('POST',url,{...body,event_id:'appointment_1123456789abcdef',start_at:'2020-01-01T00:00:00.000Z'});
  assert.equal(invalid.statusCode,409);
  await upsertDocument(orgId,'projects',{id:'other_branch',data:{branch_id:'other',title:'Other'}});
  assert.equal((await client.raw('POST',url,{...body,project_id:'other_branch'})).statusCode,403);
  const next = await client.request('GET', `/v1/appointments/organizations/${orgId}/availability?start_date=${day}&end_date=${day}`);
  const free = next.slots.find((row:any) => row.available);
  assert.ok(free);
  const standaloneBody = {event_id:'appointment_standalone0123456789',start_at:free.start_at};
  const standalone = await client.request('POST',url,standaloneBody);
  assert.equal(standalone.event.start_at,free.start_at);
  assert.equal(standalone.event.project_id,undefined);
  assert.equal((await client.request('POST',url,standaloneBody)).event.id,standalone.event.id);
  const calendarDoc = await readDocument(orgId,'calendar_events',standalone.event.id);
  assert.equal(calendarDoc.data.branch_id,'default');
  const after = await client.request('GET', `/v1/appointments/organizations/${orgId}/availability?start_date=${day}&end_date=${day}`);
  assert.equal(after.slots.find((row:any)=>row.start_at===free.start_at)?.available,false);
  assert.equal((await client.raw('POST',url,{...standaloneBody,event_id:'appointment_conflicting0123456789'})).statusCode,409);
  await client.request('PATCH',`/v1/platform/organizations/${orgId}/calendar_events/${standalone.event.id}`,{data:{project_id:'booking_project'}});
  const linked = await readDocument(orgId,'calendar_events',standalone.event.id);
  assert.equal(linked.data.project_id,'booking_project');
  assert.equal(linked.data.start_at,free.start_at);
  await saveCapabilityValues(orgId, {'scheduling.appointment_slots':false});
  assert.equal((await client.raw('POST',url,body)).statusCode,403);
});

test('configured appointments preserve departments, delivery, staffing and recurring arrival windows',async()=>{
  const client=createSessionClient();const {orgId}=await registerOwner(client);
  const storage=await import('../platform/storage.js');
  const {saveCapabilityValues}=await import('../platform/capabilities.js');
  await saveCapabilityValues(orgId,{'platform.scheduling':true,'scheduling.appointment_slots':true});
  await storage.saveBranchModule(orgId,'default','scheduling',{data:{self_service:{default_policy:{min_notice_minutes:0}}}},{replace:true});
  await createProject(orgId,'configured_project','Configured',{email:'',phone:''});
  const base=`/v1/appointments/organizations/${orgId}`;
  const catalog=await client.request('GET',base+'/catalog');
  const person=catalog.resources.find((r:any)=>r.subject_type==='organization_user');assert.ok(person);
  const departmentUrl=`/v1/workforce/organizations/${orgId}/departments`;
  const initialDepartments=await client.request('GET',departmentUrl);
  catalog.catalog.departments.push({id:'sales',label:'Sales',subject_keys:[person.key]});
  catalog.catalog.departments.push({id:'consulting',label:'Consulting',subject_keys:[person.key],color:'#123456'});
  await client.request('PUT',departmentUrl,{departments:catalog.catalog.departments,revision:initialDepartments.revision,legacy_token:initialDepartments.legacy_token});
  const fresh=await client.request('GET',base+'/catalog');
  const saved=await client.request('PUT',base+'/catalog',{catalog:fresh.catalog,revision:fresh.revision});
  assert.equal((await client.raw('PUT',base+'/catalog',{catalog:catalog.catalog,revision:catalog.revision})).statusCode,409);
  assert.equal(saved.catalog.departments.at(-1).label,'Consulting');
  const date=new Date(Date.now()+72*3600000).toISOString().slice(0,10);
  const configuration={title:'Joint consultation delivery',department_ids:['sales','consulting'],delivery:true,duration_minutes:60,window_minutes:240,slot_minutes:30,requirements:[{department_id:'consulting',subject_type:'organization_user',mode:'specific',subject_keys:[person.key]}],recurrence:{frequency:'weekly',interval:1,occurrence_count:2}};
  const preview=await client.request('POST',base+'/preview',{project_id:'configured_project',date,configuration});
  const slot=preview.slots.find((s:any)=>s.available);assert.ok(slot);
  assert.equal(Date.parse(slot.window_end_at)-Date.parse(slot.start_at),240*60000);
  const body={project_id:'configured_project',event_id:'appointment_configured0123456789',start_at:slot.start_at,configuration};
  const result=await client.request('POST',base+'/book',body);assert.ok(result.series);
  const again=await client.request('POST',base+'/book',body);assert.equal(again.series.id,result.series.id);
  const project=await storage.readDocument(orgId,'projects','configured_project');const events=project.data.events as any[];assert.equal(events.length,2);
  for(const event of events){assert.deepEqual(event.department_ids,['sales','consulting']);assert.equal(event.delivery,true);assert.equal(event.assigned_user_ids[0],person.id);assert.equal(Date.parse(event.end_at)-Date.parse(event.start_at),60*60000);assert.equal(Date.parse(event.arrival_window_end_at)-Date.parse(event.arrival_window_start_at),240*60000);}
  assert.notEqual(events[0].arrival_window_start_at,events[1].arrival_window_start_at);
  const singleConfig={title:'Uncategorized',department_ids:[],requirements:[],delivery:false};
  const single=await client.request('POST',base+'/preview',{project_id:'configured_project',date,configuration:singleConfig});
  const booked=await client.request('POST',base+'/book',{project_id:'configured_project',event_id:'appointment_single0123456789012',start_at:single.slots.find((s:any)=>s.available).start_at,configuration:singleConfig});
  assert.deepEqual(booked.event.department_ids,[]);
  assert.equal(booked.event.delivery,false);
  assert.equal(booked.event.event_type_default_id,'appointment');
  assert.equal(booked.event.customer_visible,false,'a planned booking is not shared with the customer until someone shares it');
  // GP-471: many dates in one request answer exactly what one preview per date does, now that the days have bookings.
  const dates=[0,1,7,8].map(offset=>new Date(Date.parse(date+'T12:00:00Z')+offset*86400000).toISOString().slice(0,10));
  const strip=(preview:any)=>{const {slots:_slots,...rest}=preview;return rest;};
  for(const config of [configuration,singleConfig]){
    const many=await client.request('POST',base+'/preview/days',{project_id:'configured_project',requests:dates.map(day=>({date:day})),configuration:config});
    assert.equal(many.days.length,dates.length);
    for(const [index,day] of dates.entries()){
      const one=await client.request('POST',base+'/preview',{project_id:'configured_project',date:day,configuration:config});
      assert.deepEqual(many.days[index],{date:day,slots:one.slots},`${config.title} on ${day}`);
      const {days:_days,...rest}=many;assert.deepEqual(rest,strip(one));
    }
    assert.ok(many.days.every((day:any)=>day.slots.length),'every date has times');
  }
  const fullDays={title:'Installation',department_ids:[],requirements:[],delivery:false,timing_mode:'days',duration_days:2};
  const ranges=await client.request('POST',base+'/preview/days',{requests:dates.map((day,index)=>({date:day,duration_days:index+1})),configuration:fullDays});
  for(const [index,day] of dates.entries()){
    const one=await client.request('POST',base+'/preview',{date:day,configuration:{...fullDays,duration_days:index+1}});
    assert.deepEqual(ranges.days[index],{date:day,duration_days:index+1,slots:one.slots},`${index+1} full days from ${day}`);
  }
  assert.equal((await client.raw('POST',base+'/preview/days',{requests:[],configuration:fullDays})).statusCode,400);
});


// FM-504: an organization nobody gave a zone to booked in the server's zone (UTC on dev), so a 1:00 PM slot
// picked on a phone in Seattle was saved as 1:00 PM UTC and shown as 5 AM.
test('an organization without a time zone books in the device zone and keeps it',async()=>{
  const client=createSessionClient();const {orgId}=await registerOwner(client);
  const storage=await import('../platform/storage.js');
  const {saveCapabilityValues}=await import('../platform/capabilities.js');
  const {configuredOrganizationTimezone}=await import('../platform/timezone.js');
  await saveCapabilityValues(orgId,{'platform.scheduling':true,'scheduling.appointment_slots':true});
  await storage.saveBranchModule(orgId,'default','scheduling',{data:{self_service:{default_policy:{min_notice_minutes:0}}}},{replace:true});
  await storage.patchOrganization(orgId,{timezone:''});
  assert.equal(await configuredOrganizationTimezone(orgId,'default'),'');
  const base=`/v1/appointments/organizations/${orgId}`,zone='America/Los_Angeles';
  const wall=(iso:string)=>new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'numeric',minute:'2-digit'}).format(new Date(iso));
  const date=new Date(Date.now()+96*3600000).toISOString().slice(0,10);
  const configuration={title:'Sales appointment',department_ids:[],requirements:[],delivery:false,duration_minutes:60,window_minutes:60,slot_minutes:30};
  const preview=await client.request('POST',base+'/preview',{date,configuration,timezone:zone});
  assert.equal(preview.timezone,zone);
  const slot=preview.slots.find((s:any)=>s.label==='1:00 PM');assert.ok(slot,'business hours are the device zone\'s, not the server\'s');
  assert.equal(wall(slot.start_at),'1:00 PM');
  assert.equal(await configuredOrganizationTimezone(orgId,'default'),'','a preview never writes the organization');
  const booked=await client.request('POST',base+'/book',{event_id:'appointment_devicezone0123456789',start_at:slot.start_at,configuration,timezone:zone});
  assert.equal(booked.event.start_at,slot.start_at);assert.equal(wall(booked.event.start_at),'1:00 PM');
  assert.equal(await configuredOrganizationTimezone(orgId,'default'),zone,'the first booking keeps the zone for reminders and later bookings');
  const later=await client.request('POST',base+'/preview',{date,configuration});assert.equal(later.timezone,zone);
  const elsewhere=await client.request('POST',base+'/preview',{date,configuration,timezone:'Asia/Tokyo'});assert.equal(elsewhere.timezone,zone,'the organization\'s zone wins over a device\'s');
});

// FM-557: an appointment type says whether it needs a project; sales and production types do by default, and the
// server refuses to book one without a project whatever the booking's copy of the type says.
test('a type that needs a project is never booked without one',async()=>{
  const client=createSessionClient();const {orgId}=await registerOwner(client);
  const storage=await import('../platform/storage.js');
  const {saveCapabilityValues}=await import('../platform/capabilities.js');
  await saveCapabilityValues(orgId,{'platform.scheduling':true,'scheduling.appointment_slots':true});
  await storage.saveBranchModule(orgId,'default','scheduling',{data:{self_service:{default_policy:{min_notice_minutes:0}}}},{replace:true});
  await createProject(orgId,'needs_project','Needs project',{email:'',phone:''});
  const base=`/v1/appointments/organizations/${orgId}`;
  const catalog=await client.request('GET',base+'/catalog');
  assert.deepEqual(catalog.catalog.presets.map((p:any)=>[p.id,p.configuration.requires_project]),[['sales',true],['production',true]]);
  const sales=catalog.catalog.presets.find((p:any)=>p.id==='sales');
  const configuration={...sales.configuration,preset_id:'sales',requires_project:false,department_ids:[],requirements:[]};
  const date=new Date(Date.now()+120*3600000).toISOString().slice(0,10);
  const slot=(await client.request('POST',base+'/preview',{date,configuration})).slots.find((s:any)=>s.available);assert.ok(slot,'a preview needs no project');
  const refused=await client.raw('POST',base+'/book',{event_id:'appointment_needsproject012345678',start_at:slot.start_at,configuration});
  assert.equal(refused.statusCode,400);assert.match(refused.body,/appointment_project_required/);
  const custom={title:'Custom',requires_project:true,department_ids:[],requirements:[]};
  assert.equal((await client.raw('POST',base+'/book',{event_id:'appointment_customproject01234567',start_at:slot.start_at,configuration:custom})).statusCode,400);
  const linked=await client.request('POST',base+'/book',{project_id:'needs_project',event_id:'appointment_withproject0123456789',start_at:slot.start_at,configuration});
  assert.equal(linked.event.start_at,slot.start_at);
  // Turning it off in Settings lets the type be booked with no project.
  sales.configuration.requires_project=false;
  await client.request('PUT',base+'/catalog',{catalog:catalog.catalog,revision:catalog.revision});
  const after=await client.request('GET',base+'/catalog');assert.equal(after.catalog.presets.find((p:any)=>p.id==='sales').configuration.requires_project,false);
  const free=(await client.request('POST',base+'/preview',{date,configuration})).slots.find((s:any)=>s.available&&s.start_at!==slot.start_at);assert.ok(free);
  const standalone=await client.request('POST',base+'/book',{event_id:'appointment_noproject01234567890',start_at:free.start_at,configuration});
  assert.equal(standalone.event.project_id,undefined);
});

test('Instant Full presets use day installations, quarterly maintenance and office meetings; days check every date',async()=>{
  const client=createSessionClient();const {orgId}=await registerOwner(client);
  const storage=await import('../platform/storage.js');
  const {instantFullAppointmentCatalog,seedInstantFullAppointmentCatalog}=await import('../appointments/defaults.js');
  const {saveCapabilityValues}=await import('../platform/capabilities.js');
  await saveCapabilityValues(orgId,{'platform.scheduling':true,'scheduling.appointment_slots':true});
  await storage.saveBranchModule(orgId,'default','scheduling',{data:{availability:{timezone:'America/New_York'},self_service:{default_policy:{min_notice_minutes:0}}}},{replace:true});
  await seedInstantFullAppointmentCatalog(orgId);await seedInstantFullAppointmentCatalog(orgId);
  const seeded=instantFullAppointmentCatalog();assert.equal(seeded.presets.length,7);
  assert.equal(seeded.presets.find(p=>p.id==='maintenance')?.configuration.recurrence?.frequency,'quarterly');
  assert.equal(seeded.presets.find(p=>p.id==='repair')?.configuration.recurrence,null);
  assert.equal(seeded.presets.find(p=>p.id==='sales')?.configuration.window_minutes,60);
  assert.equal(seeded.presets.find(p=>p.id==='delivery')?.configuration.delivery,true);
  await storage.upsertDocument(orgId,'branch',{id:'default',data:{contact:{business_address:{address1:'100 Office Lane',city:'Austin',state:'TX',postal_code:'78701'}}}});
  const base=`/v1/appointments/organizations/${orgId}`;
  const catalog=await client.request('GET',base+'/catalog');assert.match(catalog.company_office.address,/100 Office Lane/);
  const person=catalog.resources.find((r:any)=>r.subject_type==='organization_user');assert.ok(person);
  // Cross next year's spring DST transition: two local days are 47 elapsed hours.
  const year=new Date().getUTCFullYear()+1,firstSunday=1+(7-new Date(Date.UTC(year,2,1)).getUTCDay())%7,day=firstSunday+6;
  const date=`${year}-03-${String(day).padStart(2,'0')}`;
  assert.equal(seeded.presets.find(p=>p.id==='installation')?.configuration.requires_project,true);assert.equal(seeded.presets.find(p=>p.id==='company-meeting')?.configuration.requires_project,false);
  // Booked here as a custom appointment with no project (FM-557: the type itself needs one).
  const configuration={...seeded.presets.find(p=>p.id==='installation')!.configuration,requires_project:false,requirements:[{subject_type:'organization_user',mode:'specific',subject_keys:[person.key]}]};
  const preview=await client.request('POST',base+'/preview',{date,configuration});assert.equal(preview.slots.length,1);assert.equal(preview.slots[0].available,true);
  assert.equal(Date.parse(preview.slots[0].plan.end_at)-Date.parse(preview.slots[0].plan.start_at),47*3600000);
  const result=await client.request('POST',base+'/book',{event_id:'appointment_installation123456789',start_at:preview.slots[0].start_at,configuration});assert.equal(result.event.all_day,true);assert.equal(result.event.duration_minutes,2880);
  const busy=await client.request('POST',base+'/preview',{date,configuration});assert.equal(busy.slots[0].available,false);
  const secondDay=`${year}-03-${String(day+1).padStart(2,'0')}`;
  const meetings=await client.request('POST',base+'/preview',{date:secondDay,configuration:seeded.presets.find(p=>p.id==='company-meeting')!.configuration});assert.ok(meetings.slots.every((s:any)=>!s.available));
  const nextDate=`${year}-03-${String(day+3).padStart(2,'0')}`,meeting=seeded.presets.find(p=>p.id==='company-meeting')!.configuration;
  const free=await client.request('POST',base+'/preview',{date:nextDate,configuration:meeting});
  await storage.upsertDocument(orgId,'branch',{id:'default',data:{contact:{address:'200 New Office Road'}}});
  const booked=await client.request('POST',base+'/book',{event_id:'appointment_officemeeting123456',start_at:free.slots.find((s:any)=>s.available).start_at,configuration:meeting});
  assert.equal(booked.event.location.mode,'company_office');assert.equal(booked.event.address,'200 New Office Road');assert.ok(booked.event.assigned_user_ids.includes(person.id));
  const blocked=await client.request('POST',base+'/preview',{date:nextDate,configuration:{...meeting,location:{mode:'none'}}});assert.equal(blocked.slots.find((s:any)=>s.start_at===booked.event.start_at)?.available,false);
});


test('organization departments preserve branch catalogs and support generic type defaults and multiple direct assignments',async()=>{
  const client=createSessionClient();const {orgId,userId}=await registerOwner(client);
  const storage=await import('../platform/storage.js');
  const {defaultAppointmentCatalog}=await import('../appointments/defaults.js');
  const workforce=await import('../workforce/storage.js');
  const service=await import('../workforce/departments.js');
  const base=`/v1/workforce/organizations/${orgId}/departments`;
  const legacy=defaultAppointmentCatalog();
  legacy.departments.push({id:'support',label:'Support',color:'#123456',branch_id:'east',status:'active',default_channel:true,app_defaults:{},subject_keys:[`organization_user:${userId}`],role_ids:[],group_kind_ids:[]});
  await storage.upsertDocument(orgId,'branch',{id:'east',data:{name:'East'}});
  await storage.saveBranchModule(orgId,'east','scheduling',{data:{appointment_catalog:legacy}});
  const initial=await client.request('GET',base);
  assert.equal(initial.revision,0);assert.ok(initial.departments.some((d:any)=>d.id==='support'));
  // An older per-branch catalog's departments are read into the branch they were found in.
  assert.equal(initial.departments.find((d:any)=>d.id==='support').branch_id,'east');
  await assert.rejects(storage.readDocument(orgId,'organization_departments','catalog'));
  const configuration=await workforce.readWorkforceConfiguration(orgId);
  await workforce.saveWorkforceConfiguration(orgId,{...configuration,resource_group_kinds:[...configuration.resource_group_kinds,{id:'dispatch-team',name:'Dispatch team'}],expected_revision:configuration.revision});
  const group=await workforce.createResourceGroup(orgId,{name:'Dispatch A',kind_id:'dispatch-team',branch_id:'default',members:[{user_id:userId}]});
  const role=initial.roles[0];assert.ok(role);
  const departments=[...initial.departments,{id:'dispatch',label:'Dispatch',color:'#654321',subject_keys:[],role_ids:[role.id],group_kind_ids:['dispatch-team']}];
  let saved=await client.request('PUT',base,{departments,revision:0,legacy_token:initial.legacy_token});
  assert.equal(saved.revision,1);
  assert.equal(((await storage.readBranchModule(orgId,'east','scheduling')).data.appointment_catalog as any).departments.length,legacy.departments.length);
  assert.equal((await client.raw('PUT',base,{departments,revision:0,legacy_token:initial.legacy_token})).statusCode,409);
  saved=await client.request('PATCH',base+'/assignments',{kind:'user',id:userId,department_ids:['sales','support'],revision:saved.revision});
  assert.equal(saved.departments.filter((d:any)=>d.subject_keys.includes(`organization_user:${userId}`)).length,2);
  saved=await client.request('PATCH',base+'/assignments',{kind:'group',id:group.id,department_ids:['support'],revision:saved.revision});
  const {selectAppointmentResources,appointmentConfigurationSchema,readAppointmentCatalog}=await import('../appointments/planning.js');
  const config=appointmentConfigurationSchema.parse({department_ids:['dispatch'],requirements:[{department_id:'dispatch',subject_type:'resource_group',mode:'all',crew_member_percent:100}]});
  const subjects=[{id:group.id,subject_type:'resource_group',group_kind_id:'dispatch-team',member_user_ids:[userId]},{id:userId,subject_type:'organization_user',role_ids:[role.id]}];
  const selected=selectAppointmentResources(config,saved.departments,subjects,new Set([`resource_group:${group.id}`,`organization_user:${userId}`]));
  assert.deepEqual(selected?.map((r:any)=>r.id),[group.id,userId]);
  const ctx={orgId,userId,branchId:'east',role:'member',applicationAccess:{management:{enabled:true,permissions:{}}},permissions:{manage_company_settings:true}} as any;
  // The east branch's catalog offers the east branch's departments only.
  assert.deepEqual((await readAppointmentCatalog(ctx)).catalog.departments,saved.departments.filter((d:any)=>d.branch_id==='east'));
  const reader={...ctx,permissions:{view_projects:true}};
  const {initializePublication}=await import('../platform/publication/bootstrap.js');initializePublication();
  const {userPublicationContext}=await import('../platform/publication/context.js');
  const {readPublishedData}=await import('../platform/publication/providers.js');
  const {invokeAction}=await import('../platform/publication/actions.js');
  const ref={provider:'workforce-departments',export:'catalog',target:{scope:'organization',organizationId:orgId}} as const;
  const published=await readPublishedData(userPublicationContext(reader),ref);
  assert.equal(published.status,'ready');
  assert.equal((await readPublishedData(userPublicationContext({...ctx,permissions:{}}),ref)).status,'denied');
  assert.equal((await readPublishedData(userPublicationContext(reader),{...ref,target:{scope:'organization',organizationId:'foreign'}})).status,'denied');
  await assert.rejects(invokeAction(userPublicationContext(reader,{mode:'command'}),{action:'workforce.departments.save',target:ref.target},{values:{departments:saved.departments,revision:saved.revision}},{idempotencyKey:'denied-write'}));

  assert.equal((await service.departmentSettings(reader)).users,undefined);
  await assert.rejects(service.saveDepartmentSettings(reader,{departments:saved.departments,revision:saved.revision}),(e:any)=>e.statusCode===403);
  const userAdmin={...ctx,permissions:{manage_company_users:true}};
  await assert.rejects(service.saveDepartmentAssignment(userAdmin,{kind:'group_kind',id:'dispatch-team',department_ids:['sales'],revision:saved.revision}),(e:any)=>e.statusCode===403);
  await assert.rejects(service.saveDepartmentAssignment(ctx,{kind:'user',id:'foreign-user',department_ids:['sales'],revision:saved.revision}),(e:any)=>e.statusCode===400);
  const result=await Promise.allSettled([service.saveDepartmentAssignment(ctx,{kind:'user',id:userId,department_ids:['sales'],revision:saved.revision}),service.saveDepartmentAssignment(ctx,{kind:'group',id:group.id,department_ids:['production'],revision:saved.revision})]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(result.filter(r=>r.status==='rejected').length,1);
  const latest=await service.readOrganizationDepartments(orgId);
  const input={departments:latest.departments,terminology:latest.terminology,revision:latest.revision};
  // Units and categories are gone from the save; a department must name a branch of this organization.
  await assert.rejects(service.saveDepartmentSettings(ctx,{...input,divisions:[{id:'a',label:'A'}]}),(e:any)=>e.name==='ZodError');
  await assert.rejects(service.saveDepartmentSettings(ctx,{...input,groups:[]}),(e:any)=>e.name==='ZodError');
  await assert.rejects(service.saveDepartmentSettings(ctx,{...input,departments:[...input.departments,{id:'nowhere',label:'Nowhere',branch_id:'missing'}]}),(e:any)=>e.code==='unknown_department_branch');
  await assert.rejects(service.saveDepartmentSettings(ctx,{...input,departments:[...input.departments,{id:'foreign',label:'Foreign',subject_keys:['organization_user:foreign']}]}),(e:any)=>e.code==='unknown_department_member');
  const outsider=createSessionClient();await registerOwner(outsider);
  assert.equal((await outsider.raw('GET',base)).statusCode,403);
  assert.ok((await client.raw('GET',`/v1/platform/organizations/${orgId}/organization_departments`)).statusCode>=400);
});

test('scoped scheduling checks both stored appointments and every destination department',async()=>{
  const client=createSessionClient();const {orgId,userId}=await registerOwner(client);
  const store=await import('../platform/storage.js');const {departmentCatalogSchema}=await import('../workforce/department-contracts.js');
  const {buildOrganizationStructure}=await import('../workforce/organization-structure.js');
  const {assertAppointmentDepartmentPermission}=await import('../appointments/department-access.js');
  const catalog=departmentCatalogSchema.parse({departments:[{id:'sales',label:'Sales',subject_keys:[`organization_user:${userId}`]},{id:'production',label:'Production'}]});
  await store.upsertDocument(orgId,'organization_departments',{id:'catalog',data:catalog});
  const ctx={orgId,userId,branchId:'default',role:'member',permissions:{},organizationStructure:buildOrganizationStructure(catalog,[{id:userId}],[]),scopedAccessGrants:[{scope:{kind:'department',id:'sales'},permissions:{manage_schedule:true}}]} as any;
  assert.doesNotThrow(()=>assertAppointmentDepartmentPermission(ctx,{department_ids:['sales']}));
  assert.throws(()=>assertAppointmentDepartmentPermission(ctx,{department_ids:['sales','production']}),/not permitted/);
  assert.throws(()=>assertAppointmentDepartmentPermission(ctx,{}),/not permitted/);
  const api=await import('../platform/api.js');
  const when={start_at:'2027-01-10T15:00:00Z',end_at:'2027-01-10T16:00:00Z',branch_id:'default',type:'appointment',status:'scheduled'};
  await store.upsertDocument(orgId,'calendar_events',{id:'production-existing',data:{...when,department_ids:['production']}});
  await assert.rejects(api.saveCalendarEventDocument(orgId,'production-existing',{data:{...when,department_ids:['sales']}},true,ctx),(e:any)=>e.statusCode===403);
  await store.upsertDocument(orgId,'calendar_events',{id:'sales-existing',data:{...when,department_ids:['sales']}});
  await assert.rejects(api.saveCalendarEventDocument(orgId,'sales-existing',{data:{department_ids:['production']}},false,ctx),(e:any)=>e.statusCode===403);
  await assert.rejects(api.saveCalendarEventDocument(orgId,'sales-existing',{data:{...when,department_ids:[]}},true,ctx),(e:any)=>e.statusCode===403);
  const {readAppointmentCatalog}=await import('../appointments/planning.js');const bundle=await readAppointmentCatalog(ctx);
  assert.equal(bundle.department_context.show_selector,false);assert.deepEqual(bundle.department_context.department_ids,['sales']);
});

test('a branch appointment catalog and its booking offer only that branch\'s departments and assignees',async()=>{
  const client=createSessionClient();const {orgId,userId}=await registerOwner(client);
  const storage=await import('../platform/storage.js');
  const {saveCapabilityValues}=await import('../platform/capabilities.js');
  await saveCapabilityValues(orgId,{'platform.scheduling':true,'scheduling.appointment_slots':true});
  await storage.upsertDocument(orgId,'branch',{id:'east',data:{name:'East'}});
  await storage.upsertDocument(orgId,'branch',{id:'west',data:{name:'West'}});
  await storage.upsertDocument(orgId,'users',{id:'east_rep',data:{name:'East rep',status:'active',branch_id:'east'}});
  await storage.upsertDocument(orgId,'users',{id:'west_rep',data:{name:'West rep',status:'active',branch_id:'west'}});
  await storage.upsertDocument(orgId,'organization_departments',{id:'catalog',data:{departments:[
    {id:'east-sales',label:'East sales',branch_id:'east',subject_keys:['organization_user:east_rep']},
    {id:'west-sales',label:'West sales',branch_id:'west',subject_keys:['organization_user:west_rep']}
  ]}});
  // A stored east catalog that still names the west department reads without it.
  await storage.saveBranchModule(orgId,'east','scheduling',{data:{appointment_catalog:{departments:[],presets:[{id:'visit',label:'Visit',configuration:{title:'Visit',department_ids:['east-sales','west-sales'],requirements:[{department_id:'west-sales'},{department_id:'east-sales'}]}}]}}});
  const planning=await import('../appointments/planning.js');
  const ctx={orgId,userId,branchId:'east',role:'member',user:{branch_id:'east'},applicationAccess:{management:{enabled:true,permissions:{}}},permissions:{manage_company_settings:true,manage_schedule:true,view_schedule:true,view_projects:true}} as any;
  const read=await planning.readAppointmentCatalog(ctx);
  assert.deepEqual(read.catalog.departments.map((d:any)=>d.id),['east-sales']);
  assert.deepEqual(read.catalog.presets[0]!.configuration.department_ids,['east-sales']);
  assert.deepEqual(read.catalog.presets[0]!.configuration.requirements.map((r:any)=>r.department_id),['east-sales']);
  assert.equal(read.resources.some((r:any)=>r.id==='west_rep'),false,'another branch\'s people are not offered');
  assert.ok(read.resources.every((r:any)=>r.department_ids.every((id:string)=>id==='east-sales')));
  // Saving a department or preset of another branch is a validation error.
  const withWest={...read.catalog,presets:[{id:'bad',label:'Bad',configuration:planning.appointmentConfigurationSchema.parse({department_ids:['west-sales']})}]};
  await assert.rejects(planning.saveAppointmentCatalog(ctx,{catalog:withWest,revision:read.revision}),(e:any)=>e.code==='department_other_branch');
  await assert.rejects(planning.saveAppointmentCatalog(ctx,{catalog:{...read.catalog,departments:[...read.catalog.departments,{id:'west-sales',label:'West sales',branch_id:'west'}]},revision:read.revision}),(e:any)=>e.code==='department_other_branch');
  const saved=await planning.saveAppointmentCatalog(ctx,{catalog:read.catalog,revision:read.revision});
  assert.deepEqual(saved.catalog.departments.map((d:any)=>d.id),['east-sales']);
  // Booking in the east branch cannot ask for the west department.
  const westVisit=planning.appointmentConfigurationSchema.parse({department_ids:['west-sales'],requirements:[{department_id:'west-sales'}]});
  await assert.rejects(planning.previewAppointment(ctx,{date:'2031-03-04',configuration:westVisit}),(e:any)=>e.code==='unknown_department');
});

test('a time offers only people the event type lets go, so what is offered can be saved (GP-775)',async()=>{
  const client=createSessionClient();const {orgId,userId}=await registerOwner(client);
  const storage=await import('../platform/storage.js'),planning=await import('../appointments/planning.js');
  await storage.upsertDocument(orgId,'users',{id:'aaron_viewer',data:{name:'Aaron',status:'active',role_ids:[]}});
  const policy=(role:string)=>({event_types:{sales_appointment:{assignment_policy:{allow_unassigned:true,rules:[{subject_types:['organization_user'],role_ids:[role]}]}}}});
  await storage.saveBranchModule(orgId,'default','scheduling',{data:policy('sales_appointments')},{replace:true});
  const ctx={orgId,userId,branchId:'default',role:'owner',user:{},applicationAccess:{management:{enabled:true,permissions:{}}},permissions:{'*':true,manage_schedule:true,view_schedule:true,view_projects:true}} as any;
  const configuration=planning.appointmentConfigurationSchema.parse({title:'Visit',event_type_id:'sales_appointment',department_ids:[],duration_minutes:60,requirements:[{subject_type:'organization_user',mode:'count',count:1}]});
  const date=new Date(Date.now()+96*3600000).toISOString().slice(0,10);
  const slot=(await planning.previewAppointment(ctx,{date,configuration,timezone:'America/New_York'} as any,{unstaffed:'allow'})).slots.find((entry:any)=>entry.available) as any;
  // Only the owner sells here: Aaron is free too, and is neither counted nor picked.
  assert.equal(slot.free,1);
  assert.deepEqual(slot.plan.resources.map((entry:any)=>entry.id),[userId]);
});
