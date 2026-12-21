import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/* The appointment.type / appointment.slots widgets (docs/architecture/platform-widgets.md, "Appointment widgets") and
   flow.play (flows.md, "Playing a flow from the assistant"): published data read as the person, strict selections. */
test('appointment widgets read types and times as the person, book nothing, and keep strict selections',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'appointment-widgets-'));
 Object.assign(process.env,{NODE_ENV:'test',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),FIRSTMEASURE_STORAGE_ROOT:path.join(root,'reports'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'index.sqlite')});
 const s=await import('../platform/storage.js'),w=await import('../platform/widgets/catalog.js'),p=await import('../platform/publication/providers.js');
 const {saveCapabilityValues}=await import('../platform/capabilities.js'),{userPublicationContext}=await import('../platform/publication/context.js');
 try{
  await s.createOrganization({id:'org_book',name:'Book'});await s.createOrganization({id:'org_other',name:'Other'});
  await saveCapabilityValues('org_book',{'platform.scheduling':true,'scheduling.appointment_slots':true});
  const auth:any={orgId:'org_book',userId:'member',role:'member',permissions:{view_projects:true,manage_schedule:true},applicationAccess:{management:{enabled:true,permissions:{'*':true}}},capabilities:{effectiveByKey:{'platform.scheduling':true,'scheduling.appointment_slots':true}}};
  const ctx=userPublicationContext(auth),org={scope:'organization' as const,organizationId:'org_book'};
  (await import('../platform/publication/bootstrap.js')).initializePublication();
  const read=(name:string,args?:Record<string,unknown>,target:any=org)=>p.readPublishedData(ctx,{provider:'appointment-booking',export:name,target,...(args?{args}:{})});

  // Definitions: both widgets are listed with strict selection schemas, flow.play with its own.
  const byId=new Map((await w.listWidgets(ctx)).map(d=>[d.id,d]));
  for(const id of ['appointment.type','appointment.slots','flow.play'])assert.equal(byId.get(id)?.selection?.schema.additionalProperties,false,id);

  const types=await read('types');assert.equal(types.status,'ready',JSON.stringify(types));
  const list=(types as any).value.types;assert.ok(list.length>0,'the organization has appointment types');
  for(const type of list)assert.deepEqual(Object.keys(type).sort(),['color','department_ids','duration','duration_days','duration_minutes','id','label','requires_project','timing_mode']);
  const type=list.find((entry:any)=>!entry.requires_project)||list[0];

  const day=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  const before=(await s.listDocuments('org_book','calendar_events').catch(()=>[])).length;
  const times=await read('availability',{type_id:type.id,dates:[day]});assert.equal(times.status,'ready',JSON.stringify(times));
  const value=(times as any).value;assert.equal(value.type_id,type.id);assert.equal(value.days[0].date,day);
  for(const slot of value.days[0].slots){assert.ok(Date.parse(slot.start_at)<=Date.parse(slot.end_at));assert.deepEqual(Object.keys(slot).sort(),['available','end_at','free','label','resource_keys','start_at']);}
  assert.equal((await s.listDocuments('org_book','calendar_events').catch(()=>[])).length,before,'reading times books nothing');
  assert.equal((await read('availability',{type_id:type.id,dates:[]})).status,'error','arguments are schema-checked');
  assert.equal((await read('availability',{type_id:type.id,dates:[day],extra:1})).status,'error');
  assert.notEqual((await read('availability',{type_id:'no_such_type',dates:[day]})).status,'ready');
  assert.equal((await read('types',undefined,{scope:'organization',organizationId:'org_other'})).status,'denied','another organization is refused');

  // Without the scheduling permissions, or the appointment slots switch, nothing is read and the widgets are not offered.
  auth.permissions={};assert.equal((await read('types')).status,'denied');assert.ok(!(await w.listWidgets(ctx)).some(d=>d.id==='appointment.slots'));
  auth.permissions={view_projects:true,manage_schedule:true};await saveCapabilityValues('org_book',{'scheduling.appointment_slots':false});auth.capabilities.effectiveByKey['scheduling.appointment_slots']=false;
  assert.notEqual((await read('types')).status,'ready');assert.ok(!(await w.listWidgets(ctx)).some(d=>d.id==='appointment.type'));
  await saveCapabilityValues('org_book',{'scheduling.appointment_slots':true});auth.capabilities.effectiveByKey['scheduling.appointment_slots']=true;

  // Selections: only the declared shape is relayed to the assistant.
  assert.deepEqual(w.widgetSelection('appointment.type','1',{type_id:'sales'}),{type_id:'sales'});
  assert.equal(w.widgetSelection('appointment.type','1',{type_id:'sales',html:'<b>'}),null);
  const slot={type_id:'sales',start_at:`${day}T14:00:00.000Z`,end_at:`${day}T15:00:00.000Z`,resource_keys:['user:u1']};
  assert.deepEqual(w.widgetSelection('appointment.slots','1',slot),slot);
  assert.equal(w.widgetSelection('appointment.slots','1',{type_id:'sales'}),null,'a time needs its start and end');
  assert.deepEqual(w.widgetSelection('flow.play','1',{flow_id:'appointment_new',done:true,summary:'Booked',answers:{type:'sales'}}),{flow_id:'appointment_new',done:true,summary:'Booked',answers:{type:'sales'}});
  assert.equal(w.widgetSelection('flow.play','1',{flow_id:'appointment_new'}),null,'done is required');

  // flow.play: a config is schema-checked before it is shown.
  await w.authorizeWidget(ctx,'flow.play','1',org,{flow_id:'appointment_new',display:'window',answers:{date:day}});
  await assert.rejects(w.authorizeWidget(ctx,'flow.play','1',org,{flow_id:'appointment_new',display:'tray'}));
  await assert.rejects(w.authorizeWidget(ctx,'flow.play','1',org,{flow_id:'appointment_new',answers:{nested:{a:1}}}));
  const playable=await p.readPublishedData(ctx,{provider:'flows',export:'playable',target:org,args:{flow_id:'appointment_new'}});
  assert.equal(playable.status,'ready',JSON.stringify(playable));assert.equal((playable as any).value.window,true,'the pop-up opens as its own window');
  assert.notEqual((await p.readPublishedData(ctx,{provider:'flows',export:'playable',target:org,args:{flow_id:'no_such_flow'}})).status,'ready');
 }finally{await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();await rm(root,{recursive:true,force:true}).catch(()=>{});}
});
