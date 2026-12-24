import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// One tray at a time (GP-739): the palette's panel (Templates, Elements, ...) and the editor's settings panel take the
// same room beside the page, so opening one closes the other. Both are as wide, and the palette's has an X at its top
// right. A palette on the left of a wide editor leaves room for both. SHOTS=<folder> keeps a picture of every tray.
const libraries=new URL('../../libraries/',import.meta.url);
const types={js:'application/javascript; charset=utf-8',html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml'};

async function open(browser,width,kind,chrome,shell){
 const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
 page.setDefaultTimeout(8000);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://editor.test/**',async route=>{const pathname=new URL(route.request().url()).pathname;
  try{return await route.fulfill({contentType:types[pathname.split('.').pop()]||'text/plain',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});}
  catch{return route.fulfill({status:404,body:''});}
 });
 await page.goto('http://editor.test/libraries/doc-editor/dev-editor.html');
 await page.waitForFunction(()=>window.editor&&document.querySelector('.fmde-stage .fmdoc-page'));
 await page.addScriptTag({url:'http://editor.test/libraries/visual-editor/firstmate-visual-editor.js'});
 await page.addScriptTag({url:'http://editor.test/libraries/doc-workflow/firstmate-workflow-editor.js'});
 await page.evaluate(({kind,chrome,shell})=>{
  const document_=window.editor.getDocument();window.editor.destroy();
  try{localStorage.removeItem('fmde_insp_collapsed');}catch{}
  document.body.innerHTML='<div id="ed" style="position:fixed;inset:20px;display:flex;flex-direction:column"></div>';
  const host=document.getElementById('ed'),common={catalog:{widgets:window.FMDocWidgets.list(),fonts:['Inter'],themes:[],params:[]},shell:shell&&{layout:'open',...shell},chrome,
   sidePanels:[{id:'setup',label:'Setup',render(el){el.textContent='Setup';}}]};
  window.ed=kind==='workflow'
   ?window.FMWorkflowEditor.mount(host,{...common,profile:'website',definition:{name:'Test',steps:[{id:'one',title:'One',sections:[{id:'s',title:'S',items:[{kind:'text',label:'Name',writes:'params.name'}]}]}]}})
   :window.FMVisualEditor.mount(host,{...common,profile:'document',mode:'visual',document:document_});
 },{kind,chrome,shell});
 await page.waitForSelector('.fmde-canvas .fmdoc-page');await page.waitForTimeout(500);
 const trays=()=>page.evaluate(()=>{const box=s=>{const e=document.querySelector(s),r=e.getBoundingClientRect();return {x:Math.round(r.x),right:Math.round(r.right),w:Math.round(r.width)};};
  const panel=document.querySelector('[data-ch-panel]');
  return {palette:!panel.classList.contains('hidden'),settings:!document.querySelector('.fmde-root').classList.contains('fmde-insp-collapsed'),paletteBox:box('[data-ch-panel]'),settingsBox:box('.fmde-inspector'),canvas:box('.fmde-canvas').w,active:window.ed.getChromeTab()};});
 const tab=async id=>{await page.locator(`[data-ch-tab="${id}"]`).click();await page.waitForTimeout(400);return trays();};
 return {page,errors,trays,tab};
}
const shot=async(page,name)=>{if(!process.env.SHOTS)return;await mkdir(process.env.SHOTS,{recursive:true});await page.screenshot({path:`${process.env.SHOTS}/${name}.png`});};
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});

test('in the workflow editor the palette and the settings panel take each other\'s place',async()=>{
 const browser=await launch();
 try{
  const {page,errors,trays,tab}=await open(browser,1400,'workflow',{palette:'right'},{panel:'closed',panelLabel:'Details'});
  await page.locator('.fmde-open-panel-btn').click();await page.waitForTimeout(400);
  const settings=await trays();assert.equal(settings.settings,true);await shot(page,'workflow-details');
  let now=await tab('templates');
  assert.deepEqual([now.palette,now.settings],[true,false],'opening a palette tray closes the settings panel');
  assert.deepEqual(now.paletteBox,settings.settingsBox,'it is as wide, in the same place');
  assert.ok(now.canvas>settings.canvas+300,'and the page has the room the panel took');
  for(const id of await page.locator('[data-ch-tab]').evaluateAll(n=>n.map(b=>b.dataset.chTab))){
   if(id==='markup')continue;
   if((await trays()).active!==id)await tab(id);
   await shot(page,`workflow-${id}`);
   const fit=await page.evaluate(()=>{const b=document.querySelector('[data-ch-panel-body]'),x=document.querySelector('[data-ch-collapse]').getBoundingClientRect(),t=document.querySelector('.fmwe-ch-panel').getBoundingClientRect(),h=b.querySelector('strong');
    const r=document.createRange();if(h)r.selectNodeContents(h);return {over:b.scrollWidth-b.clientWidth,right:t.right-x.right,top:x.top-t.top,clear:!h||r.getBoundingClientRect().right<=x.left};});
   assert.ok(fit.over<=0,`${id} fits the tray (${fit.over}px too wide)`);
   assert.ok(fit.right<20&&fit.top<20&&fit.clear,`${id} has its X at the top right, clear of its name`);
  }
  await page.locator('.fmde-open-panel-btn').click();await page.waitForTimeout(400);
  now=await trays();assert.deepEqual([now.palette,now.settings,now.active],[false,true,''],'opening the settings panel closes the palette');
  await tab('elements');await page.locator('[data-ch-collapse]').click();await page.waitForTimeout(400);
  now=await trays();assert.deepEqual([now.palette,now.settings],[false,false],'the X closes the tray');
  assert.equal(await page.locator('[data-ch-collapse]').isVisible(),false);
  await tab('elements');await page.evaluate(()=>window.ed.openSidePanel('setup'));await page.waitForTimeout(400);
  now=await trays();assert.deepEqual([now.palette,now.settings],[false,true],'also when the host opens it');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('beside the page: one on the right, both where there is room on two sides, one again when narrow',async()=>{
 const browser=await launch();
 try{
  // The website page workspace: the palette takes room beside the canvas, and the panel follows what is selected.
  let view=await open(browser,1400,'document',{palette:'right'},{panel:'selection'});
  const select=()=>view.page.evaluate(()=>{const walk=n=>n.children?.length?walk(n.children[0]):n,doc=window.ed.getDocument();window.ed.select([]);window.ed.select([walk((doc.pages||[doc.root])[0]).id]);});
  await select();await view.page.waitForTimeout(400);
  const settings=await view.trays();assert.equal(settings.settings,true);
  let now=await view.tab('elements');
  assert.deepEqual([now.palette,now.settings],[true,false]);assert.ok(Math.abs(now.paletteBox.w-settings.settingsBox.w)<=1);
  assert.ok(Math.abs(now.canvas-settings.canvas)<=1,'the page keeps its size when one takes the other\'s place');
  await shot(view.page,'right-elements');
  await select();await view.page.waitForTimeout(400);now=await view.trays();
  assert.deepEqual([now.palette,now.settings],[false,true],'selecting something brings its settings back');
  assert.deepEqual(view.errors,[]);await view.page.close();

  view=await open(browser,1500,'document',{},{});
  now=await view.tab('elements');assert.deepEqual([now.palette,now.settings],[true,true],'left and right of a wide page');await shot(view.page,'left-elements');
  await view.page.setViewportSize({width:800,height:900});await view.page.waitForTimeout(400);
  if(!(await view.trays()).palette)await view.tab('elements');
  await view.page.evaluate(()=>window.ed.openSidePanel('setup'));await view.page.waitForTimeout(400);
  now=await view.trays();assert.deepEqual([now.palette,now.settings],[false,true]);
  now=await view.tab('elements');assert.deepEqual([now.palette,now.settings],[true,false],'one at a time over a narrow page');await shot(view.page,'mid-elements');
  assert.deepEqual(view.errors,[]);await view.page.close();

  for(const palette of ['top','bottom']){view=await open(browser,1400,'document',{palette},{});now=await view.tab('elements');assert.deepEqual([now.palette,now.paletteBox.w],[true,336]);await shot(view.page,palette);
   await view.page.locator('[data-ch-collapse]').click();assert.equal((await view.trays()).palette,false);await view.page.close();}
  view=await open(browser,1400,'document',{});now=await view.tab('elements');assert.deepEqual([now.palette,now.settings,now.paletteBox.w],[true,true,336]);await shot(view.page,'framed');
 }finally{await browser.close();}
});
