// A contact's own notes thread (GP-523, channels/contact-notes.ts): the project Notes contract, the contact's access,
// carried through a contact merge.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {PlatformAuthContext} from '../platform/auth.js';
let root:string,store:typeof import('../channels/storage.js'),domain:typeof import('../channels/service.js'),notes:typeof import('../channels/contact-notes.js'),contacts:typeof import('../contacts/records.js');
const org='contact-notes';
before(async()=>{
 root=await mkdtemp(path.join(os.tmpdir(),'contact-notes-'));
 Object.assign(process.env,{NODE_ENV:'test',FIRSTMATE_ENV:'test',FIRSTMEASURE_DATABASE_MODE:'sqlite',FIRSTMEASURE_ARTIFACT_STORAGE:'local',LOG_LEVEL:'error',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),CRM_STORAGE_ROOT:path.join(root,'crm'),CHANNELS_STORAGE_ROOT:path.join(root,'channels'),WORKFORCE_STORAGE_ROOT:path.join(root,'workforce'),MESSAGING_STORAGE_ROOT:path.join(root,'messaging'),CALLS_STORAGE_ROOT:path.join(root,'calls'),PLATFORM_HEARTBEAT_DISABLED:'1',WORK_SCHEDULER_DISABLED:'1',FIRSTMEASURE_JOB_WORKERS:'0',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure','index.sqlite'),INTERNAL_STORAGE_ROOT:path.join(root,'internal'),PRICEBOOK_STORAGE_ROOT:path.join(root,'pricebook')});
 const platform=await import('../platform/storage.js');await platform.createOrganization({id:org});
 for(const id of ['owner','sales','field'])await platform.upsertDocument(org,'users',{id,data:{name:id,status:'active'}});
 store=await import('../channels/storage.js');domain=await import('../channels/service.js');notes=await import('../channels/contact-notes.js');contacts=await import('../contacts/records.js');
});
after(async()=>{await store.closeChannelsDatabase();await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
function ctx(id:string,permissions:Record<string,boolean>={view_contacts:true,send_channel_messages:true}){return {orgId:org,userId:id,branchId:'default',identity:{name:id,preferences:{}},organization:{},role:'member',user:{},permissions,scopedAccessGrants:[],applicationAccess:{management:{enabled:true,permissions:{}},field:{enabled:false,permissions:{}}}} as unknown as PlatformAuthContext;}

test('a contact has one notes thread of its own, read and written with the contact\'s access',async()=>{
 const jo=await contacts.createContact(org,{name:'Jo Quinn'}),kim=await contacts.createContact(org,{name:'Kim Lee'});
 assert.equal(await notes.findContactNotes(ctx('owner'),jo.id),null,'reading makes nothing');
 const [a,again]=await Promise.all([notes.ensureContactNotes(ctx('owner'),jo.id),notes.ensureContactNotes(ctx('owner'),jo.id)]);
 assert.equal(a.id,again.id);assert.equal(a.name,'Jo Quinn');assert.equal(a.type,'project');assert.equal(a.project_id,null);
 assert.equal((await notes.findContactNotes(ctx('owner'),jo.id))!.id,a.id);
 const b=await notes.ensureContactNotes(ctx('sales'),kim.id);assert.notEqual(a.id,b.id);
 const posted=await domain.postMessage(ctx('sales'),String(a.id),{text:'Prefers a call after 5',project_note:true});
 assert.equal((posted.message!.metadata as any).project_note,true);
 assert.deepEqual((await domain.listMessages(ctx('owner'),String(a.id),{view:'notes'})).messages.map(row=>row.id),[posted.message!.id]);
 assert.equal((await domain.listMessages(ctx('owner'),String(b.id),{view:'notes'})).messages.length,0);
 // Reached from the contact only: never in the channel list.
 assert.ok(!(await domain.listChannelsForUser(ctx('sales'),{initialize:false})).some(row=>row.id===a.id));
 // Without view_contacts nothing is reachable, by contact or by channel id; no such contact is not found.
 const outsider=ctx('field',{view_projects:true,send_channel_messages:true});
 await assert.rejects(()=>notes.ensureContactNotes(outsider,jo.id),/not available/);
 await assert.rejects(()=>notes.findContactNotes(outsider,jo.id),/not available/);
 await assert.rejects(()=>domain.listMessages(outsider,String(a.id),{view:'notes'}),/not available/);
 await assert.rejects(()=>domain.postMessage(outsider,String(a.id),{text:'Denied',project_note:true}),/not available/);
 await assert.rejects(()=>notes.ensureContactNotes(ctx('owner'),'contact_missing'),/does not exist/);
 await assert.rejects(()=>notes.ensureContactNotes({...ctx('owner'),orgId:'other-org'},jo.id));
 // The thread belongs to its contact: a channel manager cannot rename it or point it at another contact.
 const manager=ctx('owner',{view_contacts:true,manage_channels:true});
 await assert.rejects(()=>domain.updateChannel(manager,String(a.id),{name:'Renamed'}));
 const project=await store.createChannelRecord({organization_id:org,type:'project',name:'Project',project_id:'project_x',created_by:'owner'});
 await assert.rejects(()=>domain.updateChannel(manager,project.id,{settings:{contact_id:kim.id}}));
});

test('a merge carries the merged contact\'s notes to the survivor',async()=>{
 const merge=await import('../contacts/merge.js');
 // The survivor has no thread: the merged contact's thread becomes the survivor's.
 const a=await contacts.createContact(org,{name:'Ana Diaz'}),b=await contacts.createContact(org,{name:'Ana Díaz'});
 const bThread=await notes.ensureContactNotes(ctx('owner'),b.id);
 const first=await domain.postMessage(ctx('owner'),String(bThread.id),{text:'Gate code 1234',project_note:true});
 await merge.mergeContacts(org,a.id,b.id,{actor_user_id:'owner'});
 const survivor=await notes.ensureContactNotes(ctx('owner'),a.id);
 assert.equal(survivor.id,bThread.id);
 assert.equal((await notes.ensureContactNotes(ctx('owner'),b.id)).id,bThread.id,'the merged id resolves to the survivor\'s thread');
 assert.deepEqual((await domain.listMessages(ctx('owner'),String(survivor.id),{view:'notes'})).messages.map(row=>row.id),[first.message!.id]);

 // Both have threads: the merged contact's notes, replies and reactions move after the survivor's own.
 const c=await contacts.createContact(org,{name:'Lee Park'}),d=await contacts.createContact(org,{name:'Lee Park Jr'});
 const cThread=await notes.ensureContactNotes(ctx('owner'),c.id),dThread=await notes.ensureContactNotes(ctx('sales'),d.id);
 const own=await domain.postMessage(ctx('owner'),String(cThread.id),{text:'Survivor note',project_note:true});
 const moved=await domain.postMessage(ctx('sales'),String(dThread.id),{text:'Duplicate note',project_note:true});
 const reply=await domain.postMessage(ctx('owner'),String(dThread.id),{text:'Reply',parent_id:String(moved.message!.id)});
 await domain.toggleReaction(ctx('owner'),String(moved.message!.id),'👍',true);
 const result=await merge.mergeContacts(org,c.id,d.id,{actor_user_id:'owner'});
 assert.ok(Number(result.moved['contact-notes'])>0);
 const rows=(await domain.listMessages(ctx('owner'),String(cThread.id),{view:'notes'})).messages;
 assert.deepEqual(rows.map(row=>row.id),[own.message!.id,moved.message!.id]);
 assert.ok(Number(rows[1]!.seq)>Number(rows[0]!.seq));
 assert.equal(rows[1]!.reply_count,1);
 assert.deepEqual((await domain.listThread(ctx('owner'),String(moved.message!.id),{})).replies.map(row=>row.id),[reply.message!.id]);
 assert.deepEqual((await store.getChannelsDatabase().prepare('SELECT channel_id FROM message_reactions WHERE message_id=?').all(String(moved.message!.id))).map((row:any)=>row.channel_id),[cThread.id]);
 assert.ok(await store.readChannelMember(String(cThread.id),'sales'),'the merged thread\'s members join');
 const old=await store.readChannelRecord(org,String(dThread.id));
 assert.ok(old!.archived_at);assert.equal(old!.dm_key,null);
 // New notes continue the survivor's sequence.
 const later=await domain.postMessage(ctx('sales'),String(cThread.id),{text:'After the merge',project_note:true});
 assert.ok(Number(later.message!.seq)>Number(rows[1]!.seq));
});
