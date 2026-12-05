import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
// GP-559: the conversation goes where the person goes. The portal's assistant hands its thread to a project window's
// Agent tray when the agent moves it there (move_conversation), and the project tray hands it back.
const asset=async f=>readFile(new URL('../../libraries/'+f,import.meta.url),'utf8');
test('a conversation moves from the portal into a project window and back, the same thread both ways',async()=>{
 const browser=await chromium.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'}),headless:true});
 try{
 const page=await browser.newPage({viewport:{width:1280,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://agent.test/**',async route=>{const path=new URL(route.request().url()).pathname;if(path.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript',body:await asset(path.slice('/libraries/'.length))});return route.fulfill({contentType:'text/html',body:'<html></html>'});});
 await page.goto('http://agent.test/');
 await page.setContent('<main class="main" style="height:850px"><div id="mainPanels"></div><iframe id="project" style="width:1000px;height:700px"></iframe><iframe id="project2" style="width:1000px;height:700px"></iframe></main>');
 await page.evaluate(()=>{
  window.__APP={userOrgId:'org'};window.Portal={can:()=>true,tabs:{activateTab(){}},util:{currentBranchId:()=>'default'}};
  const threads={main:{id:'main',subject_id:'main'},p1:{id:'p1',subject_id:'project:1'}};
  const messages={main:[],p1:[]};window.sent=[];window.projectConversations=0;window.goes=[];window.replyRenders={};
  window.AssistantAPI={context:async()=>({main_thread:threads.main,threads:[threads.main],agents:[],dashboard:[]}),
   projectConversation:async(_o,p)=>{projectConversations++;return {thread:threads['p'+p]};},thread:async(_o,t)=>({thread:threads[t],messages:messages[t]}),
   send:async(o,t,b)=>{sent.push({o,t,b});const data={renders:replyRenders[b.message]||[]};messages[t].push({role:'user',content:b.message},{role:'assistant',content:'Done: '+b.message,data});return{actions:[],thread:threads[t],assistant_message:{role:'assistant',content:'Done: '+b.message,data}};}};
  // The navigator opens the project's Agent tray as the page would: a click on its tray button.
  window.PlatformNavigator={go:async target=>{goes.push(target);const doc=document.querySelector(target.project_id==='2'?'#project2':'#project').contentDocument;const button=target.tray&&doc.querySelector(`[data-tray="${target.tray}"]`);if(button)button.click();return {arrived:!target.tray||!!button};},playRenders:async()=>[],describe:()=>'',where:()=>({}),context:()=>({})};
 });
 for(const f of ['doc-markdown/firstmate-markdown.js','window-manager/window-manager.js','platform-assistant/platform-assistant.js'])await page.addScriptTag({content:await asset(f)});
 const frameOf=async id=>(await page.locator(id).elementHandle()).contentFrame();
 const mountProject=async(frame,id)=>{
  await frame.setContent('<style>html,body,#shell{height:100%;margin:0}#shell{display:flex;flex-direction:column}.r-preview{flex:1}</style><div id="shell"><header class="r-modal-header"></header><main class="r-preview"></main></div>');
  await frame.evaluate(()=>{window.__APP={userOrgId:'org'};window.Portal={can:k=>k!=='channels.separate_project_notes',ProjectNotes:{mount(node){node.innerHTML='<textarea aria-label="Note"></textarea>';return {destroy(){}};}}};window.PlatformAssistant={mountProject:(...a)=>parent.PlatformAssistant.mountProject(...a)};});
  await frame.addScriptTag({content:await asset('project-trays/project-trays.js')});
  await frame.addScriptTag({url:'http://agent.test/libraries/platform-widgets/runtime.js'});
  await frame.evaluate(id=>window.trays=FirstMateProjectTrays.mount(document.querySelector('#shell'),{project:{id}}),id);
 };
 const frame=await frameOf('#project'),frame2=await frameOf('#project2');
 await mountProject(frame2,'2');
 await frame.setContent('<style>html,body,#shell{height:100%;margin:0}#shell{display:flex;flex-direction:column}.r-preview{flex:1}</style><div id="shell"><header class="r-modal-header"></header><main class="r-preview"></main></div>');
 await frame.evaluate(()=>{window.__APP={userOrgId:'org'};window.Portal={can:k=>k!=='channels.separate_project_notes',ProjectNotes:{mount(node){node.innerHTML='<textarea aria-label="Note"></textarea>';return {destroy(){}};}}};window.PlatformAssistant={mountProject:(...a)=>parent.PlatformAssistant.mountProject(...a)};});
 await frame.addScriptTag({content:await asset('project-trays/project-trays.js')});
 await frame.addScriptTag({url:'http://agent.test/libraries/platform-widgets/runtime.js'});
 await frame.evaluate(()=>window.trays=FirstMateProjectTrays.mount(document.querySelector('#shell'),{project:{id:'1'}}));

 // In the portal's assistant (the main thread), the agent takes the conversation into project 1.
 await page.evaluate(()=>{replyRenders['Go to project 1 and add a Malarkey shingle']=[{type:'conversation_move',to:'project',project_id:'1'}];PlatformAssistant.open();});
 const portalBox=page.getByRole('textbox',{name:'Message',exact:true});
 await portalBox.waitFor();
 await portalBox.fill('Go to project 1 and add a Malarkey shingle');
 await page.getByRole('button',{name:'Send',exact:true}).click();
 await frame.waitForFunction(()=>document.querySelector('[data-tray=agent]')?.getAttribute('aria-selected')==='true');
 await frame.getByText('Done: Go to project 1 and add a Malarkey shingle').waitFor();
 assert.deepEqual(await page.evaluate(()=>goes),[{project_id:'1',tray:'agent'}]);
 // The project tray holds the main thread, not its own project conversation, and the portal's tray let go of it.
 assert.equal(await page.evaluate(()=>projectConversations),0);
 assert.equal(await page.evaluate(()=>PlatformAssistant.isOpen()),false);

 // Talking there is the same thread, sent from the project window (the server adds that project and checks access).
 await page.evaluate(()=>{replyRenders['Back to the main assistant']=[{type:'conversation_move',to:'portal'}];});
 await frame.getByRole('textbox',{name:'Message',exact:true}).fill('Back to the main assistant');
 await frame.getByRole('button',{name:'Send',exact:true}).click();
 await page.waitForFunction(()=>sent.length===2);
 assert.equal(await page.evaluate(()=>sent[1].t),'main');
 assert.equal(await page.evaluate(()=>sent[1].b.ui_context.surface),'project');
 assert.equal(await page.evaluate(()=>sent[1].b.ui_context.projectId),'1');

 // And back: the portal's assistant opens the same thread beside the page; the project tray returns to its own conversation.
 await page.waitForFunction(()=>PlatformAssistant.isOpen());
 await page.getByText('Done: Back to the main assistant').waitFor();
 assert.equal(await page.evaluate(()=>PlatformAssistant.isFull()),false);
 await page.waitForFunction(()=>projectConversations===1);
 await frame.waitForFunction(()=>!document.body.textContent.includes('Done: Back to the main assistant'));
 // The page can carry a conversation by itself (no surface it comes from): project 2's Agent opens holding it.
 await page.evaluate(()=>PlatformAssistant.carryConversation('main',{to:'project',project_id:'2'},null));
 await frame2.waitForFunction(()=>document.querySelector('[data-tray=agent]')?.getAttribute('aria-selected')==='true');
 await frame2.getByText('Done: Back to the main assistant').waitFor();
 assert.equal(await page.evaluate(()=>projectConversations),1);
 assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
