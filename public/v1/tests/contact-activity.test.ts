// A contact's history (GP-533, work/storage.ts listContactActivityRecords, GET /contacts/:contactId/activity): its own
// contact events and its projects' activity, newest first, paged; never another contact's or project's.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
let root:string,work:typeof import('../work/storage.js');
const org='contact-activity';
before(async()=>{
 root=await mkdtemp(path.join(os.tmpdir(),'contact-activity-'));
 Object.assign(process.env,{NODE_ENV:'test',FIRSTMATE_ENV:'test',FIRSTMEASURE_DATABASE_MODE:'sqlite',FIRSTMEASURE_ARTIFACT_STORAGE:'local',LOG_LEVEL:'error',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),CRM_STORAGE_ROOT:path.join(root,'crm'),PLATFORM_HEARTBEAT_DISABLED:'1',WORK_SCHEDULER_DISABLED:'1',FIRSTMEASURE_JOB_WORKERS:'0',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure','index.sqlite')});
 work=await import('../work/storage.js');
});
after(async()=>{await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});

let minute=0;
const at=()=>new Date(Date.UTC(2026,0,1,0,minute++)).toISOString();
const event=(type:string,input:Record<string,unknown>={})=>work.createEventRecord({organization_id:org,branch_id:'default',type,...input},{occurredAt:at()});

test('a contact\'s history is its own events and its projects\' activity, newest first',async()=>{
 const jo='contact_jo_1',other='contactXjoX1';
 await event('contact.created',{payload:{contact_id:jo,name:'Jo'}});
 await event('contact.created',{payload:{contact_id:other,name:'Not Jo'}});
 await event('contact.updated',{payload:{contact_id:jo,changed_fields:['phones']}});
 await event('contact.date',{payload:{contact_id:jo,field:'birthday'}});
 await event('document.sent',{project_id:'project_a',payload:{document_id:'doc_1'}});
 await event('work.plan.created',{project_id:'project_a'});
 await event('document.sent',{project_id:'project_elsewhere',payload:{document_id:'doc_2'}});
 await event('payment.received',{project_id:'project_b',payload:{amount_cents:500}});
 const page=await work.listContactActivityRecords(org,{contact_id:jo,project_ids:['project_a','project_b']});
 assert.deepEqual(page.events.map(e=>[e.type,e.project_id||(e.payload as any).contact_id]),[
  ['payment.received','project_b'],['document.sent','project_a'],['contact.updated',jo],['contact.created',jo]
 ],'its projects\' activity (not system events or other projects) and its own events, not another contact\'s or contact.date');
 assert.equal(page.next_before,'');
 // Without projects (a person who may not view them) only the contact's own events.
 assert.deepEqual((await work.listContactActivityRecords(org,{contact_id:jo})).events.map(e=>e.type),['contact.updated','contact.created']);
 // Paging: `before` continues where a full page stopped.
 const first=await work.listContactActivityRecords(org,{contact_id:jo,project_ids:['project_a','project_b'],limit:2});
 assert.equal(first.events.length,2);assert.ok(first.next_before);
 const rest=await work.listContactActivityRecords(org,{contact_id:jo,project_ids:['project_a','project_b'],limit:2,before:first.next_before});
 assert.deepEqual(rest.events.map(e=>e.type),['contact.updated','contact.created']);
 // Another organization sees none of it.
 assert.equal((await work.listContactActivityRecords('another-org',{contact_id:jo,project_ids:['project_a']})).events.length,0);
});
