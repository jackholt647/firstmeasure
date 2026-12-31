import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
const source=async file=>readFile(new URL('../../libraries/'+file,import.meta.url),'utf8');
const output=fileURLToPath(new URL('../../../output/organization-structure-20261007/ui/',import.meta.url));
const departments=[{id:'sales',label:'Inside sales'},{id:'production',label:'Production and quality assurance'}];
const context={departments,department_label:'Division',departments_label:'Divisions',show_selector:true};
async function setup(){
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 const page=await browser.newPage({viewport:{width:1100,height:900}});const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('http://departments.test/**',async route=>{const p=new URL(route.request().url()).pathname;if(p.startsWith('/libraries/'))return route.fulfill({contentType:p.endsWith('.css')?'text/css':'application/javascript',body:await readFile(new URL('../..'+p,import.meta.url),'utf8')});return route.fulfill({contentType:'text/html',body:'<style>body{margin:0;font:14px Arial,sans-serif;background:#f8fafc}*{box-sizing:border-box}#host{padding:16px;max-width:100%}</style><main id="host"></main>'});});await page.goto('http://departments.test/');
 await mkdir(output,{recursive:true});return {browser,page,errors};
}
async function noOverflow(page,selector){const box=await page.locator(selector).boundingBox();assert.ok(box && box.x>=0&&box.x+box.width<=await page.evaluate(()=>innerWidth)+1,JSON.stringify(box));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
test('checklist department filter uses terminology, hides for one option and fits narrow viewports',async()=>{
 const {browser,page,errors}=await setup();try{
 await page.evaluate(context=>{window.depContext=context;window.FirstMateEmbeddableApps={registerApp:app=>window.checklistApp=app};window.Portal={util:{injectCSS:(_id,css)=>{const style=document.createElement('style');style.textContent=css;document.head.append(style);}},ui:{}};window.CrewAPI={projects:{checklists:async()=>({checklists:[{id:'sales',title:'Sales handoff',department_ids:['sales'],items:[],can_edit:true},{id:'production',title:'Production checks',department_ids:['production'],items:[],can_edit:true}],department_context:window.depContext})}};},context);
 await page.addScriptTag({content:await source('apps/checklists/app.js')});await page.evaluate(()=>window.handle=checklistApp.mount({root:document.querySelector('#host'),orgId:'org',projectId:'project'}));
 await page.getByLabel('Division',{exact:true}).waitFor();await page.getByLabel('Division',{exact:true}).selectOption('production');assert.equal(await page.getByText('Sales handoff',{exact:true}).count(),0);await page.getByText('Production checks',{exact:true}).waitFor();
 await page.screenshot({path:output+'/checklists-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});await noOverflow(page,'[data-fmcl-department]');await page.screenshot({path:output+'/checklists-mobile.png',fullPage:true});
 await page.evaluate(()=>{handle.destroy();depContext={...depContext,departments:[depContext.departments[0]],show_selector:false};window.handle=checklistApp.mount({root:document.querySelector('#host'),orgId:'org',projectId:'project'});});await page.getByText('Sales handoff',{exact:true}).waitFor();assert.equal(await page.locator('[data-fmcl-department]').count(),0);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
test('Doc Studio department setup saves restrictions and respects single-department presentation',async()=>{
 const {browser,page,errors}=await setup();try{
 await page.addStyleTag({content:await source('apps/documents/documents.css')});
 await page.evaluate(context=>{window.depContext=context;window.saved=[];window.FirstMateEmbeddableApps={registerApp:app=>window.studioApp=app};window.Portal={ui:{}};const definition={pages:[],params:{},outputs:{},edit_policy:{}};const template={id:'tpl',name:'Production handoff',document_type:'generic',status:'published',current_version:1,definition};window.DocumentsAPI={catalog:{get:async()=>({types:[{id:'generic',label:'Document'}],capabilities:{'documents.templates_studio':true}})},templates:{list:async()=>({templates:[template],department_context:depContext}),get:async()=>({template}),editing:async()=>({template,definition,has_draft:false,revision:1,department_context:depContext}),saveDraft:async(_o,_i,body)=>{saved.push(body);Object.assign(template,{department_ids:body.department_ids,department_access:body.department_access});return {template,definition,has_draft:true,revision:1};},patch:async(_o,_i,patch)=>{saved.push(patch);Object.assign(template,patch);return {template};},version:async()=>({version:{definition}})},themes:{list:async()=>({themes:[]})},workflows:{list:async()=>({workflows:[]})},folders:{list:async()=>({folders:[{id:'docfld_marketing',key:'marketing',label:'Marketing',system:true}]})}};window.FMDocEditor={mount:(el,options)=>{el.innerHTML='<div style="max-width:340px;margin-left:auto;border:1px solid #ddd;background:white" data-setup></div>';const head=document.createElement('div');el.prepend(head);options.shell.lead(head);options.sidePanels.find(p=>p.id==='setup').render(el.querySelector('[data-setup]'));return {getDocument:()=>definition,destroy(){},openSidePanel(){}};}};},context);
 await page.addScriptTag({content:await source('apps/documents/template-editor.js')});await page.addScriptTag({content:await source('apps/documents/studio.js')});await page.evaluate(()=>window.handle=studioApp.mount({root:document.querySelector('#host'),orgId:'org'}));await page.locator('[data-template-card="tpl"] [data-tpl-open]').click();await page.locator('[data-template-department-id="sales"]').waitFor();await page.locator('[data-template-department-id="production"]').check();await page.locator('[data-template-department-restricted]').check();await page.locator('[data-tpl-save]').click();await page.waitForFunction(()=>saved.at(-1)?.department_access==='restricted');assert.deepEqual(await page.evaluate(()=>saved.at(-1).department_ids),['production']);assert.equal(await page.evaluate(()=>saved.at(-1).department_access),'restricted');
 await page.locator('[data-setup]').screenshot({path:output+'/docs-setup-desktop.png'});await page.setViewportSize({width:390,height:844});await noOverflow(page,'[data-setup]');await page.screenshot({path:output+'/docs-setup-mobile.png',fullPage:true});
 await page.evaluate(()=>{handle.destroy();depContext={...depContext,show_selector:false,departments:[depContext.departments[0]]};handle=studioApp.mount({root:document.querySelector('#host'),orgId:'org'});});await page.locator('[data-template-card="tpl"] [data-tpl-open]').click();await page.locator('[data-setup]').waitFor();assert.equal(await page.locator('[data-template-department-id]').count(),0);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
// A scope's and a stage's own departments: tests/scopes-settings-browser.test.mjs.
test('board filter updates its current context',async()=>{
 const {browser,page,errors}=await setup();try{
 const viewer=await source('apps/projects/viewer.js');
 const start=viewer.indexOf('          if (workDepartmentPickerOffered()) {');const block=viewer.slice(start,viewer.indexOf("          const trigger = $('#vWorkBoardTrigger'",start));
 assert.match(viewer,/summarySignature = JSON.stringify\(\[viewMode, offerBoards, activeWorkBoardId, workDepartmentId, workDepartmentContext,/);
 const css=viewer.slice(viewer.indexOf('const ViewerCSS = `')+'const ViewerCSS = `'.length);await page.addStyleTag({content:css.slice(0,css.indexOf('`;'))});
 await page.evaluate(({block,context})=>{window.requests=[];document.querySelector('#host').innerHTML='<div class="v-wrap"><div class="v-stages-summary visible" id="summary"><button class="v-board-trigger">Production board</button></div></div>';new Function('workDepartmentContext','summary','loadWorkBoards','workDepartmentPickerOffered','offerBoards','let workDepartmentId="";'+block)(context,document.querySelector('#summary'),opts=>requests.push(opts),()=>true,true);},{block,context});
 await page.getByLabel('Division',{exact:true}).selectOption('production');assert.deepEqual(await page.evaluate(()=>requests),[{refresh:true}]);await noOverflow(page,'#summary');await page.screenshot({path:output+'/board-department-mobile.png',fullPage:true});assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
