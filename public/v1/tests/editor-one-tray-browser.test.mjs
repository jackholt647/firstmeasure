import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {withWorkflowEditor} from './helpers/workflow-editor-page.mjs';

// One tray at a time (GP-739): the palette's panel (Templates, Elements, ...) and the editor's settings panel take the
// same room beside the page, so opening one closes the other. Both are as wide, and the palette's has an X at its top
// right. A palette on the left of a wide editor leaves room for both. SHOTS=<folder> keeps a picture of every tray.
const libraries=new URL('../../libraries/',import.meta.url);
const types={js:'application/javascript; charset=utf-8',html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml'};

async function open(browser,width,chrome,shell){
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
 await page.evaluate(({chrome,shell})=>{
  const document_=window.editor.getDocument();window.editor.destroy();
  try{localStorage.removeItem('fmde_insp_collapsed');}catch{}
  document.body.innerHTML='<div id="ed" style="position:fixed;inset:20px;display:flex;flex-direction:column"></div>';
  const host=document.getElementById('ed'),common={catalog:{widgets:window.FMDocWidgets.list(),fonts:['Inter'],themes:[],params:[]},shell:shell&&{layout:'open',...shell},chrome,
   sidePanels:[{id:'setup',label:'Setup',render(el){el.textContent='Setup';}}]};
  window.ed=window.FMVisualEditor.mount(host,{...common,profile:'document',mode:'visual',document:document_});
 },{chrome,shell});
 await page.waitForSelector('.fmde-canvas .fmdoc-page');await page.waitForTimeout(500);
 const trays=()=>page.evaluate(()=>{const box=s=>{const e=document.querySelector(s),r=e.getBoundingClientRect();return {x:Math.round(r.x),right:Math.round(r.right),w:Math.round(r.width)};};
  const panel=document.querySelector('[data-ch-panel]');
  return {palette:!panel.classList.contains('hidden'),settings:!document.querySelector('.fmde-root').classList.contains('fmde-insp-collapsed'),paletteBox:box('[data-ch-panel]'),settingsBox:box('.fmde-inspector'),canvas:box('.fmde-canvas').w,active:window.ed.getChromeTab()};});
 const tab=async id=>{await page.locator(`[data-ch-tab="${id}"]`).click();await page.waitForTimeout(400);return trays();};
 return {page,errors,trays,tab};
}
const shot=async(page,name)=>{if(!process.env.SHOTS)return;await mkdir(process.env.SHOTS,{recursive:true});await page.screenshot({path:`${process.env.SHOTS}/${name}.png`});};
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});

// The workflow editor has no palette beside the page (GP-746): what can be added is on the card. It has one panel, and what a
// line, the workflow or its host has to say takes each other's place in it.
test('in the workflow editor there is one panel, and what is in it takes each other\'s place',()=>withWorkflowEditor({document:{name:'Test',steps:[{id:'one',title:'One',audience:['internal'],sections:[{id:'s',title:'',items:[{id:'name',kind:'text',label:'Name',writes:'params.name'}]}]}]},viewport:{width:1400,height:900}},async({page,line})=>{
  const panel=page.locator('.fme-panel'),canvas=()=>page.locator('.wfc').evaluate(n=>n.getBoundingClientRect().width),about=()=>panel.getAttribute('data-about');
  const fits=async name=>{assert.equal(await panel.count(),1);const fit=await panel.evaluate(n=>{const b=n.querySelector('.fme-panel-body'),x=n.querySelector('[data-panel-close]').getBoundingClientRect(),t=n.getBoundingClientRect(),h=n.querySelector('.fme-panel-head strong');const r=document.createRange();r.selectNodeContents(h);return {over:b.scrollWidth-b.clientWidth,right:t.right-x.right,top:x.top-t.top,clear:r.getBoundingClientRect().right<=x.left};});
   assert.ok(fit.over<=0,`${name} fits the panel (${fit.over}px too wide)`);assert.ok(fit.right<20&&fit.top<20&&fit.clear,`${name} has its X at the top right, clear of its name (${JSON.stringify(fit)})`);await shot(page,`workflow-${name}`);};
  const alone=await canvas();assert.equal(await panel.isVisible(),false,'nothing is open until it is asked for');
  await line('name').locator('.wfc-box').click();await line('name').locator('[data-do=settings]').click();
  assert.equal(await about(),'step');await fits('settings');
  const beside=await canvas();assert.ok(alone>beside+300,'the page gives it room');
  await page.evaluate(()=>window.ed.openSidePanel('setup'));
  assert.equal(await about(),'panel:setup','the host\'s panel takes its place');assert.match(await panel.innerText(),/Setup of this workflow/);await fits('setup');
  assert.equal(await canvas(),beside,'and the page keeps its size');
  await page.evaluate(()=>window.ed.openSidePanel('data'));
  assert.equal(await about(),'panel:data');assert.equal(await panel.evaluate(n=>n.classList.contains('is-wide')),true,'one that asked for more room has it');await fits('data');
  await line('name').locator('.wfc-box').click();await line('name').locator('[data-do=settings]').click();
  assert.equal(await about(),'step','and back');assert.match(await panel.innerText(),/Required/);
  await panel.locator('[data-panel-close]').click();await panel.waitFor({state:'hidden'});
  assert.equal(await canvas(),alone,'the X closes it, and the page has its room again');
}));

test('beside the page: one on the right, both where there is room on two sides, one again when narrow',async()=>{
 const browser=await launch();
 try{
  // The website page workspace: the palette takes room beside the canvas, and the panel follows what is selected.
  let view=await open(browser,1400,{palette:'right'},{panel:'selection'});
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

  view=await open(browser,1500,{},{});
  now=await view.tab('elements');assert.deepEqual([now.palette,now.settings],[true,true],'left and right of a wide page');await shot(view.page,'left-elements');
  await view.page.setViewportSize({width:800,height:900});await view.page.waitForTimeout(400);
  if(!(await view.trays()).palette)await view.tab('elements');
  await view.page.evaluate(()=>window.ed.openSidePanel('setup'));await view.page.waitForTimeout(400);
  now=await view.trays();assert.deepEqual([now.palette,now.settings],[false,true]);
  now=await view.tab('elements');assert.deepEqual([now.palette,now.settings],[true,false],'one at a time over a narrow page');await shot(view.page,'mid-elements');
  assert.deepEqual(view.errors,[]);await view.page.close();

  for(const palette of ['top','bottom']){view=await open(browser,1400,{palette},{});now=await view.tab('elements');assert.deepEqual([now.palette,now.paletteBox.w],[true,336]);await shot(view.page,palette);
   await view.page.locator('[data-ch-collapse]').click();assert.equal((await view.trays()).palette,false);await view.page.close();}
  view=await open(browser,1400,{});now=await view.tab('elements');assert.deepEqual([now.palette,now.settings,now.paletteBox.w],[true,true,336]);await shot(view.page,'framed');
 }finally{await browser.close();}
});
