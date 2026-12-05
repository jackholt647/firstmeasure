// A contact's history (GP-533): FirstMateProjectTrays.mountContactActivity is the project Activity timeline for a
// contact, read from PlatformAPI.contacts.activity, with the contact's own notes and each project entry named by its
// project; it reads nothing of any one project.
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
const {chromium}=createRequire(import.meta.url)('playwright-core');
const publicRoot=fileURLToPath(new URL('../../',import.meta.url));
test('a contact\'s History shows its own events, its projects\' activity and its notes',async()=>{
 const server=createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://fixture').pathname;
  if(pathname.startsWith('/libraries/')){try{res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(await readFile(publicRoot+pathname.slice(1)));}catch{res.statusCode=404;res.end();}return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="history" style="width:360px;height:700px"></div></body></html>');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(()=>{
   window.__APP={userOrgId:'org',userId:'me'};window.calls=[];
   const log=(...call)=>calls.push(call);
   window.PlatformAPI={
    contacts:{activity:async(o,id,options)=>{log('activity',o,id,options.before||'');return {project_ids:['project_a'],next_before:'',events:[
     {id:'e2',type:'document.sent',project_id:'project_a',created_at:'2026-12-04T15:00:00Z',payload:{document_title:'Roof proposal'}},
     {id:'e1',type:'contact.created',created_at:'2026-12-03T15:00:00Z',payload:{contact_id:'contact_jo'}}
    ]};}},
    userActivity:{list:async()=>({events:[
     {id:'a1',type:'project.viewed',summary:'Viewed elsewhere',target:{project_id:'project_elsewhere'},created_at:'2026-12-04T16:00:00Z'},
     {id:'a2',type:'report.requested',summary:'Ordered a roof report',target:{project_id:'project_a'},created_at:'2026-12-04T14:00:00Z'}
    ]})},
    users:{list:async()=>({users:[{id:'me',name:'Adam Holt'}]})},
    projects:{get:async(o,id)=>{log('project',id);return {};}},
    media:{list:async()=>{log('media');return {media:[]};}},
    work:{activity:async()=>{log('project activity');return {events:[]};}}
   };
   window.ChannelsAPI={
    channels:{contact:async(o,id)=>{log('contact thread',id);return {channel:{id:'contact-thread'}};},list:async()=>{log('channels');return {channels:[]};}},
    messages:{list:async(o,channel)=>{log('notes',channel);return {messages:[{id:'n1',text:'Prefers a call after 5',created_at:'2026-12-04T17:00:00Z',author:{id:'me',name:'Adam Holt'},metadata:{project_note:true}}]};}}
   };
  });
  await page.addScriptTag({url:'/libraries/project-trays/project-trays.js'});
  await page.evaluate(()=>{window.handle=FirstMateProjectTrays.mountContactActivity(document.querySelector('#history'),{orgId:'org',contactId:'contact_jo',projectTitle:id=>id==='project_a'?'12 Elm St':''});});
  const log=page.locator('[role=log]');
  await log.getByText('Added a contact note').waitFor();
  await log.getByText('Sent Roof proposal').waitFor();
  await log.getByText('Added contact').waitFor();
  assert.equal(await page.locator('section.fm-activity-widget').getAttribute('aria-label'),'Contact history');
  assert.equal(await log.locator('article',{hasText:'Sent Roof proposal'}).locator('.fm-activity-project').textContent(),'12 Elm St','a project entry names its project');
  assert.equal(await log.locator('article',{hasText:'Added contact'}).locator('.fm-activity-project').count(),0);
  assert.equal(await log.locator('article',{hasText:'Ordered a roof report'}).locator('.fm-activity-project').textContent(),'12 Elm St','an audit entry names its project too');
  assert.equal(await log.getByText('Viewed elsewhere').count(),0,'another project\'s audit entry stays out');
  const calls=await page.evaluate(()=>window.calls);
  assert.deepEqual(calls.find(call=>call[0]==='activity'),['activity','org','contact_jo','']);
  assert.deepEqual(calls.find(call=>call[0]==='notes'),['notes','contact-thread']);
  for(const name of ['project','media','project activity','channels'])assert.ok(!calls.some(call=>call[0]===name),'no project read: '+name);
  await page.evaluate(()=>handle.destroy());
  assert.deepEqual(errors,[]);
 }finally{await browser.close();server.close();}
});
