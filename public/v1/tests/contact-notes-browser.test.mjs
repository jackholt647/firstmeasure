// A contact's notes (GP-523): Portal.ProjectNotes.mount(node, { contact: { id } }) is the project Notes workspace on
// the contact's own thread (ChannelsAPI.channels.ensureContact), and never touches a project thread.
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
const {chromium}=createRequire(import.meta.url)('playwright-core');
const publicRoot=fileURLToPath(new URL('../../',import.meta.url));
test('a contact\'s Notes mount the notes workspace on the contact\'s own thread',async()=>{
 const server=createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://fixture').pathname;
  if(pathname.startsWith('/libraries/')){try{res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(await readFile(publicRoot+pathname.slice(1)));}catch{res.statusCode=404;res.end();}return;}
  if(pathname.startsWith('/v1/')){res.setHeader('Content-Type','application/json');res.end('{}');return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="notes" style="width:360px;height:700px"></div></body></html>');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(()=>{
   window.__APP={userOrgId:'org',userId:'me'};window.Portal={util:{injectCSS(){}}};window.FirstMatePickerWidgets={openGifPicker(){},closeFor(){}};window.calls=[];
   const rows=[{id:'n1',text:'Prefers a call after 5',seq:1,created_at:'2026-12-01T17:00:00Z',author:{id:'me',name:'Adam Holt'},audience:[],metadata:{project_note:true},can_edit:true,can_delete:true}];
   window.ChannelsAPI={
    isLocalChannel:()=>false,
    directory:{list:async()=>({users:[],departments:[],selectable_department_ids:[]})},
    channels:{ensureContact:async(o,id)=>{calls.push(['ensureContact',o,id]);return {channel:{id:'contact-thread'}};},ensureProject:async(o,id)=>{calls.push(['ensureProject',o,id]);return {channel:{id:'project-thread'}};}},
    pins:{list:async()=>({messages:[]})},
    messages:{
     noteAuthors:async()=>({authors:[{id:'me',name:'Adam Holt',count:rows.length,archived_count:0}]}),
     list:async(o,channel)=>{calls.push(['list',channel]);return {messages:rows.map(row=>({...row}))};},
     post:async(o,channel,body)=>{calls.push(['post',channel,body.project_note]);rows.push({id:'n'+(rows.length+1),seq:rows.length+1,text:body.text,created_at:new Date().toISOString(),author:{id:'me',name:'Adam Holt'},audience:[],metadata:{project_note:true},can_edit:true,can_delete:true});return {message:rows.at(-1)};}
    }
   };
  });
  for(const url of ['/libraries/platform-widgets/gifs.js','/libraries/channels-ui/channels-ui.js','/libraries/platform-ui/platform-ui.js','/libraries/platform-tags/platform-tags.js','/libraries/project-notes/project-notes.js'])await page.addScriptTag({url});
  await page.evaluate(async()=>{window.handle=Portal.ProjectNotes.mount(document.querySelector('#notes'),{contact:{id:'contact_jo'}});await handle.ready;});
  await page.getByText('Prefers a call after 5').waitFor();
  await page.locator('.pn-composer .pn-editor-mount [contenteditable], .pn-composer .pn-editor-mount textarea').first().click();
  await page.keyboard.type('Gate code 1234');
  await page.locator('.pn-composer .pn-add [type=submit]').click();
  await page.getByText('Gate code 1234').waitFor();
  const calls=await page.evaluate(()=>window.calls);
  assert.deepEqual(calls.find(call=>call[0]==='ensureContact'),['ensureContact','org','contact_jo']);
  assert.equal(calls.some(call=>call[0]==='ensureProject'),false,'no project thread is made for a contact');
  assert.ok(calls.every(call=>call[0]!=='list' || call[1]==='contact-thread'));
  assert.deepEqual(calls.find(call=>call[0]==='post'),['post','contact-thread',true]);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();server.close();}
});
