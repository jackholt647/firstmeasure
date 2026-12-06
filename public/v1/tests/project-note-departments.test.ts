import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {PlatformAuthContext} from '../platform/auth.js';
let root:string,store:typeof import('../channels/storage.js'),domain:typeof import('../channels/service.js'),structure:any,channel:any;
const org='project-note-departments';
before(async()=>{
 root=await mkdtemp(path.join(os.tmpdir(),'note-departments-'));
 Object.assign(process.env,{NODE_ENV:'test',FIRSTMATE_ENV:'test',FIRSTMEASURE_DATABASE_MODE:'sqlite',FIRSTMEASURE_ARTIFACT_STORAGE:'local',LOG_LEVEL:'error',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),CHANNELS_STORAGE_ROOT:path.join(root,'channels'),WORKFORCE_STORAGE_ROOT:path.join(root,'workforce'),MESSAGING_STORAGE_ROOT:path.join(root,'messaging'),CALLS_STORAGE_ROOT:path.join(root,'calls'),PLATFORM_HEARTBEAT_DISABLED:'1',WORK_SCHEDULER_DISABLED:'1',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure','index.sqlite'),INTERNAL_STORAGE_ROOT:path.join(root,'internal'),PRICEBOOK_STORAGE_ROOT:path.join(root,'pricebook')});
 const platform=await import('../platform/storage.js');await platform.createOrganization({id:org});
 for(const id of ['owner','sales','crew','office'])await platform.upsertDocument(org,'users',{id,data:{name:id,status:'active'}});
 const {departmentCatalogSchema}=await import('../workforce/department-contracts.js');
 const catalog=departmentCatalogSchema.parse({departments:['sales','crew','office'].map(id=>({id:'dept-'+id,label:id,subject_keys:['organization_user:'+id]}))});
 await platform.upsertDocument(org,'organization_departments',{id:'catalog',data:catalog});structure=await (await import('../workforce/organization-structure.js')).resolveOrganizationStructure(org);
 store=await import('../channels/storage.js');domain=await import('../channels/service.js');channel=await store.createChannelRecord({organization_id:org,type:'project',name:'Project notes',project_id:'project',created_by:'owner'});
});
after(async()=>{await store.closeChannelsDatabase();await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
function ctx(id:string){return {orgId:org,userId:id,branchId:'default',identity:{preferences:{}},organization:{},role:id==='owner'?'owner':'member',user:{},permissions:{view_projects:true,send_channel_messages:true,...(id==='owner'?{manage_company_settings:true}:{})},organizationStructure:structure,scopedAccessGrants:[],applicationAccess:{management:{enabled:true,permissions:{}},field:{enabled:false,permissions:{}}}} as unknown as PlatformAuthContext;}
test('note department selections reject unknown, foreign, unavailable and non-note targets',()=>{
 assert.deepEqual(domain.projectNoteDepartmentVisibility(ctx('owner'),'project',true,['dept-crew','dept-sales','dept-sales']),{department_ids:['dept-crew','dept-sales'],note_audience_crew:false,department_access:'restricted'});
 for(const id of ['dept-office','other-org','missing'])assert.throws(()=>domain.projectNoteDepartmentVisibility(ctx('sales'),'project',true,[id]));
 assert.throws(()=>domain.projectNoteDepartmentVisibility(ctx('owner'),'public',true,['dept-sales']));assert.throws(()=>domain.projectNoteDepartmentVisibility(ctx('owner'),'project',false,['dept-sales']));
 assert.equal(domain.projectNoteDepartmentVisibility(ctx('owner'),'project',true,undefined),undefined);
});
test('department notes and replies remain private across reads, mentions and realtime',async()=>{
 const posted=await domain.postMessage(ctx('owner'),channel.id,{text:'Crew and sales only',project_note:true,department_ids:['dept-crew','dept-sales'],mention_users:[{id:'office',name:'office'}]});const id=String(posted.message!.id);
 for(const person of ['sales','crew'])assert.ok((await domain.listMessages(ctx(person),channel.id,{view:'notes'})).messages.some(m=>m.id===id));
 assert.ok(!(await domain.listMessages(ctx('office'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));await assert.rejects(()=>domain.listThread(ctx('office'),id,{}));
 const reply=await domain.postMessage(ctx('crew'),channel.id,{text:'Restricted reply',parent_id:id,metadata:{department_access:'shared',department_ids:[]}});
 assert.equal((reply.message!.metadata as any).department_access,'restricted');assert.deepEqual((reply.message!.metadata as any).department_ids,['dept-crew','dept-sales']);
 const realtime=await import('../platform/realtime.js');const events=await realtime.pollRealtimeEvents(org,'office',0);
 const created=events.events.find((e:any)=>e.topic==='channels.message.created' && e.payload.message_id===id);assert.ok(created);assert.equal(created.payload.stub,true);assert.equal(created.payload.message,undefined);
 await domain.editMessage(ctx('owner'),id,{text:'Crew only',department_ids:['dept-crew']});assert.ok(!(await domain.listMessages(ctx('sales'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));
 assert.deepEqual((await store.readMessageRecord(org,String(reply.message!.id)))?.metadata.department_ids,['dept-crew']);await assert.rejects(()=>domain.listThread(ctx('sales'),id,{}));assert.equal((await domain.listThread(ctx('crew'),id,{})).replies.length,1);
 await domain.editMessage(ctx('owner'),id,{text:'Shared with everyone',department_ids:[]});assert.ok((await domain.listMessages(ctx('office'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));assert.equal((await store.readMessageRecord(org,String(reply.message!.id)))?.metadata.department_access,'shared');
});
test('text-only edits preserve legacy audiences and department metadata; non-authors cannot edit',async()=>{
 const posted=await domain.postMessage(ctx('owner'),channel.id,{text:'Original',project_note:true,audience:['crew'],department_ids:['dept-crew']});const id=String(posted.message!.id);
 await assert.rejects(()=>domain.editMessage(ctx('crew'),id,{text:'Not mine',department_ids:[]}));await domain.editMessage(ctx('owner'),id,{text:'Changed'});
 const saved=await store.readMessageRecord(org,id);assert.deepEqual(saved?.audience,['crew']);assert.deepEqual(saved?.metadata.department_ids,['dept-crew']);assert.equal(saved?.metadata.department_access,'restricted');
});


test('the retired Application access audience: existing notes keep it, nothing new may choose it, any change replaces it',async()=>{
 const crewCtx=ctx('office');(crewCtx.permissions as Record<string,boolean>)['crew.projects.view']=true;
 await assert.rejects(()=>domain.postMessage(ctx('owner'),channel.id,{text:'New crew note',project_note:true,department_ids:['dept-sales'],include_crew:true}),/no longer available/);
 // A note saved before the change: Sales, or anyone holding crew.projects.view.
 const posted=await domain.postMessage(ctx('owner'),channel.id,{text:'Sales or field crew',project_note:true,department_ids:['dept-sales']});const id=String(posted.message!.id);
 const saved=(await store.readMessageRecord(org,id))!;await store.getChannelsDatabase().prepare('UPDATE messages SET metadata_json = ? WHERE organization_id = ? AND id = ?').run(JSON.stringify({...saved.metadata,note_audience_crew:true}),org,id);
 assert.ok((await domain.listMessages(ctx('sales'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));
 assert.ok((await domain.listMessages(crewCtx,channel.id,{view:'notes'})).messages.some(m=>m.id===id),'Stored crew audiences stay readable');
 assert.ok(!(await domain.listMessages(ctx('office'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));
 const roleNameOnly=ctx('office');roleNameOnly.role='production_manager';assert.ok(!(await domain.listMessages(roleNameOnly,channel.id,{view:'notes'})).messages.some(m=>m.id===id),'A role-name match does not grant the crew audience');
 const reply=await domain.postMessage(crewCtx,channel.id,{text:'Field reply',parent_id:id});assert.equal((reply.message!.metadata as any).note_audience_crew,true,'Replies inherit the stored audience');
 await domain.editMessage(ctx('owner'),id,{text:'Text only'});assert.equal((await store.readMessageRecord(org,id))?.metadata.note_audience_crew,true,'A text edit leaves the audience alone');
 await assert.rejects(()=>domain.updateMessageVisibility(ctx('owner'),id,{department_ids:['dept-sales'],include_crew:true,audience:[]}),/no longer available/);
 // The picker sends departments and references only; that replaces the whole audience and never carries the retired one over.
 await domain.updateMessageVisibility(ctx('owner'),id,{department_ids:['dept-sales'],audience_refs:[],audience:[]});
 assert.equal((await store.readMessageRecord(org,id))?.metadata.note_audience_crew,false);assert.equal((await store.readMessageRecord(org,String(reply.message!.id)))?.metadata.note_audience_crew,false);
 assert.ok(!(await domain.listMessages(crewCtx,channel.id,{view:'notes'})).messages.some(m=>m.id===id),'Narrowed, never widened');
 assert.ok((await domain.listMessages(ctx('sales'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));
});
test('visibility-only updates preserve the latest text, edit timestamp and text revision history',async()=>{
 const posted=await domain.postMessage(ctx('owner'),channel.id,{text:'Original',project_note:true,department_ids:[]});const id=String(posted.message!.id);
 await domain.updateMessageVisibility(ctx('owner'),id,{department_ids:['dept-sales'],include_crew:false,audience:[]});
 assert.equal((await store.readMessageRecord(org,id))?.edited_at,null);assert.equal((await store.listMessageRevisions(id)).length,0);
 await domain.editMessage(ctx('owner'),id,{text:'Changed on another screen'});const before=(await store.readMessageRecord(org,id))!;
 await domain.updateMessageVisibility(ctx('owner'),id,{department_ids:['dept-crew'],include_crew:false,audience:[]});const after=(await store.readMessageRecord(org,id))!;
 assert.equal(after.text,before.text);assert.equal(after.edited_at,before.edited_at);assert.equal((await store.listMessageRevisions(id)).length,1);
 await assert.rejects(()=>domain.updateMessageVisibility(ctx('crew'),id,{department_ids:[]}));
 const reply=await domain.postMessage(ctx('crew'),channel.id,{text:'Legacy reply',parent_id:id});await store.getChannelsDatabase().prepare('UPDATE messages SET audience_json = ? WHERE organization_id = ? AND id = ?').run(JSON.stringify(['crew']),org,String(reply.message!.id));
 await domain.updateMessageVisibility(ctx('owner'),id,{department_ids:['dept-sales'],include_crew:false,audience:[]});assert.deepEqual((await store.readMessageRecord(org,String(reply.message!.id)))?.audience,[]);assert.equal((await domain.listThread(ctx('sales'),id,{})).replies.length,1);
});
test('authorized readers can see archived note text; ordinary deleted messages remain tombstones',async()=>{
 const posted=await domain.postMessage(ctx('owner'),channel.id,{text:'Retained archive text',project_note:true,department_ids:['dept-sales']});const id=String(posted.message!.id);
 await domain.deleteMessage(ctx('owner'),id);
 const readable=(await domain.listMessages(ctx('sales'),channel.id,{view:'notes'})).messages.find(m=>m.id===id)!;assert.equal(readable.text,'Retained archive text');assert.equal((readable.metadata as any).project_note,true);assert.ok(readable.deleted_at);
 assert.ok(!(await domain.listMessages(ctx('office'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));
 const row=(await store.readMessageRecord(org,id))!;assert.equal((await domain.hydrateMessages(ctx('office'),channel,[row]))[0]?.text,'');
 const ordinary=await domain.postMessage(ctx('owner'),channel.id,{text:'Deleted channel message'});const plainId=String(ordinary.message!.id);await domain.deleteMessage(ctx('owner'),plainId);
 assert.equal((await domain.hydrateMessages(ctx('owner'),channel,[(await store.readMessageRecord(org,plainId))!]))[0]?.text,'');
 await assert.rejects(()=>domain.updateMessageVisibility(ctx('owner'),id,{department_ids:[]}));
});

test('note reply counts exclude archives and correct historical counts without a migration',async()=>{
 const posted=await domain.postMessage(ctx('owner'),channel.id,{text:'Count replies',project_note:true,department_ids:['dept-sales']});const id=String(posted.message!.id);
 const a=await domain.postMessage(ctx('sales'),channel.id,{text:'First',parent_id:id}),b=await domain.postMessage(ctx('sales'),channel.id,{text:'Second',parent_id:id});
 assert.equal((await domain.listThread(ctx('sales'),id,{})).root!.reply_count,2);
 await domain.deleteMessage(ctx('sales'),String(a.message!.id));await store.getChannelsDatabase().prepare('UPDATE messages SET reply_count = 999 WHERE organization_id = ? AND id = ?').run(org,id);
 assert.equal((await domain.listMessages(ctx('sales'),channel.id,{view:'notes'})).messages.find(m=>m.id===id)?.reply_count,1);assert.equal((await domain.listThread(ctx('sales'),id,{})).root!.reply_count,1);
 await domain.restoreMessage(ctx('sales'),String(a.message!.id));assert.equal((await domain.listThread(ctx('sales'),id,{})).root!.reply_count,2);
 await domain.deleteMessage(ctx('sales'),String(a.message!.id));await domain.deleteMessage(ctx('sales'),String(b.message!.id));assert.equal((await domain.listThread(ctx('sales'),id,{})).root!.reply_count,0);
});

function advancedCtx(id:string){const viewer=ctx(id);viewer.organizationStructure={...structure,groups:[{id:'install-team',kind_id:'crew',label:'Install Team',department_ids:['dept-crew']}],users:structure.users.map((u:any)=>({...u,resource_group_ids:u.id==='crew' ? ['install-team'] : []}))};return viewer;}
test('advanced note audiences use typed IDs, current active memberships and inherited reply policy',async()=>{
 const posted=await domain.postMessage(advancedCtx('sales'),channel.id,{text:'Selected crew and person',project_note:true,department_ids:[],audience_refs:[{kind:'user',id:'sales'},{kind:'resource_group',id:'install-team'}]}).catch(()=>null);
 assert.equal(posted,null,'A sales-only member cannot select an unrelated crew group');
 const result=await domain.postMessage(advancedCtx('owner'),channel.id,{text:'Selected crew and person',project_note:true,department_ids:[],audience_refs:[{kind:'user',id:'sales'},{kind:'resource_group',id:'install-team'}]});const id=String(result.message!.id);
 await assert.rejects(()=>domain.updateMessageVisibility(advancedCtx('owner'),id,{department_ids:[],include_crew:false}));await assert.rejects(()=>domain.editMessage(advancedCtx('owner'),id,{text:'Old client',department_ids:[],include_crew:false}));
 for(const person of ['owner','sales','crew'])assert.ok((await domain.listMessages(advancedCtx(person),channel.id,{view:'notes'})).messages.some(m=>m.id===id));assert.ok(!(await domain.listMessages(advancedCtx('office'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));await assert.rejects(()=>domain.listThread(advancedCtx('office'),id,{}));
 const reply=await domain.postMessage(advancedCtx('crew'),channel.id,{text:'Team reply',parent_id:id,metadata:{note_audience_refs:[{kind:'user',id:'office'}],note_audience_owner_id:'office'}});const replyId=String(reply.message!.id);assert.equal((reply.message!.metadata as any).note_audience_owner_id,'owner');assert.deepEqual((reply.message!.metadata as any).note_audience_refs,(result.message!.metadata as any).note_audience_refs);
 const removed=advancedCtx('crew');removed.organizationStructure!.users.find(u=>u.id==='crew')!.resource_group_ids=[];assert.ok(!(await domain.listMessages(removed,channel.id,{view:'notes'})).messages.some(m=>m.id===id));
 await domain.editMessage(advancedCtx('owner'),id,{text:'Only sales person',department_ids:[],audience_refs:[{kind:'user',id:'sales'}]});assert.deepEqual((await store.readMessageRecord(org,replyId))?.metadata.note_audience_refs,[{kind:'user',id:'sales'}]);await assert.rejects(()=>domain.listThread(advancedCtx('crew'),id,{}));
 await domain.updateMessageVisibility(advancedCtx('owner'),id,{department_ids:[],audience_refs:[{kind:'resource_group_kind',id:'crew',department_ids:['dept-crew']}]});assert.ok((await domain.listThread(advancedCtx('crew'),id,{})).replies.some(r=>r.id===replyId));assert.ok(!(await domain.listMessages(advancedCtx('sales'),channel.id,{view:'notes'})).messages.some(m=>m.id===id));
 const before=await store.readMessageRecord(org,id);await domain.updateMessageVisibility(advancedCtx('owner'),id,{department_ids:[],audience_refs:[]});const after=await store.readMessageRecord(org,id);assert.equal(before?.edited_at,after?.edited_at);assert.equal(after?.metadata.department_access,'shared');assert.deepEqual((await store.readMessageRecord(org,replyId))?.metadata.note_audience_refs,[]);
});
test('advanced references reject foreign IDs, unbounded types, unavailable departments and metadata injection',async()=>{
 const {validateNoteAudienceRefs}=await import('../workforce/note-audiences.js');
 for(const ref of [{kind:'user',id:'missing'},{kind:'user',id:'office'},{kind:'resource_group',id:'foreign'},{kind:'resource_group_kind',id:'crew',department_ids:[]},{kind:'resource_group_kind',id:'crew',department_ids:['dept-crew']}])assert.throws(()=>validateNoteAudienceRefs(advancedCtx('sales'),[ref as any]));
 const result=await domain.postMessage(ctx('owner'),channel.id,{text:'Ordinary note',project_note:true,department_ids:[],metadata:{note_audience_refs:[{kind:'user',id:'office'}],note_audience_owner_id:'office'}});assert.equal((result.message!.metadata as any).note_audience_owner_id,undefined);assert.equal((result.message!.metadata as any).note_audience_refs,undefined);
 const {postMessageSchema}=await import('../channels/schemas.js');assert.throws(()=>postMessageSchema.parse({text:'Invalid',audience_refs:[{kind:'role',id:'owner'}]}));
});
test('author filters include complete authorized history, exclude private authors and filter before pagination',async()=>{
 const result=await domain.postMessage(advancedCtx('crew'),channel.id,{text:'Private crew authored',project_note:true,department_ids:[],audience_refs:[{kind:'user',id:'crew'}]});
 const authors=await domain.listProjectNoteAuthors(advancedCtx('office'),channel.id);assert.ok(!authors.authors.some(a=>a.id==='crew'));
 const own=await domain.listProjectNoteAuthors(advancedCtx('crew'),channel.id);assert.ok(own.authors.some(a=>a.id==='crew' && a.count>0));
 const filtered=await domain.listMessages(advancedCtx('crew'),channel.id,{view:'notes',author_ids:['crew'],limit:1});assert.equal(filtered.messages.length,1);assert.equal(filtered.messages[0]!.id,result.message!.id);
});
test('pinning a project note for the crew needs manage_projects; the crew reads the pins',async()=>{
 const office=ctx('office');(office.permissions as Record<string,boolean>).manage_projects=true;
 const posted=await domain.postMessage(ctx('owner'),channel.id,{text:'Here is what you need to do: tear off to the deck.',project_note:true,department_ids:[]});const id=String(posted.message!.id);
 assert.equal((await domain.listMessages(ctx('crew'),channel.id,{view:'notes'})).messages.find(m=>m.id===id)?.can_pin,false,'a field role is not offered the pin');
 await assert.rejects(()=>domain.setPinned(ctx('crew'),id,true),/manage projects/);
 await assert.rejects(()=>domain.postMessage(ctx('crew'),channel.id,{text:'Pinned by crew',project_note:true,pin:true}),/manage projects/);
 const pinned=await domain.setPinned(office,id,true);assert.ok(pinned?.pinned_at);assert.equal(pinned?.can_pin,true);
 const pins=await domain.pinnedMessages(ctx('crew'),channel.id,'notes');assert.ok(pins.some(m=>m.id===id),'the crew sees what was pinned for them');
 const byProject=await domain.projectPinnedNotes(ctx('crew'),'project');assert.ok(byProject.some(m=>m.id===id),'read by project, by someone who never joined the thread');
 assert.equal(await (await import('../channels/storage.js')).readChannelMember(channel.id,'crew'),null,'reading the pins joins nobody');assert.deepEqual(await domain.projectPinnedNotes(ctx('crew'),'no-such-project'),[]);
 await assert.rejects(()=>domain.setPinned(ctx('crew'),id,false),/manage projects/);
 const added=await domain.postMessage(office,channel.id,{text:'Pinned straight away',project_note:true,pin:true});assert.ok(added.message?.pinned_at);
});
