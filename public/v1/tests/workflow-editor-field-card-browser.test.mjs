import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// The workflow editor in the open layout (GP-738): the page is fitted to all its room, a field is edited in a card at the
// field and never opens the settings panel, the field's controls stay on it while the panel opens and closes, and the
// palette's panel opens over the canvas, Fields with the same head and search as the others.
const libraries=new URL('../../libraries/',import.meta.url);
const types={js:'application/javascript; charset=utf-8',html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml'};

test('a workflow field is edited at the field and its controls follow the page',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://editor.test/**',async route=>{const pathname=new URL(route.request().url()).pathname;
   try{return await route.fulfill({contentType:types[pathname.split('.').pop()]||'text/plain',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});}
   catch{return route.fulfill({status:404,body:''});}
  });
  await page.goto('http://editor.test/libraries/doc-editor/dev-editor.html');
  await page.waitForFunction(()=>window.editor&&document.querySelector('.fmde-stage .fmdoc-page'));
  await page.addScriptTag({url:'http://editor.test/libraries/visual-editor/firstmate-visual-editor.js'});
  await page.addScriptTag({url:'http://editor.test/libraries/doc-workflow/firstmate-workflow-editor.js'});
  await page.evaluate(()=>{
   window.editor.destroy();
   document.body.innerHTML='<div id="wf" style="position:fixed;inset:20px;display:flex;flex-direction:column"></div>';
   window.wf=window.FMWorkflowEditor.mount(document.getElementById('wf'),{
    definition:{name:'Test',steps:[{id:'one',title:'One',sections:[{id:'s',title:'S',items:[{kind:'select',label:'Your options',writes:'params.pick',options:[{value:'a',label:'A'},{value:'b',label:'B'}]}]}]},{id:'two',title:'Two',sections:[{id:'s2',title:'S2',items:[{kind:'select',label:'Your roof',writes:'params.roof',options:[{value:'tile',label:'Tile'},{value:'slate',label:'Slate'}]}]}]}]},
    catalog:{widgets:window.FMDocWidgets.list(),fonts:['Inter'],themes:[],params:[]},profile:'website',
    shell:{layout:'open',panel:'closed',panelLabel:'Details'},chrome:{palette:'right'}});
  });
  const field=page.locator('.fmde-canvas [data-node-type="widget"]').first();
  await field.waitFor();await page.waitForTimeout(500);
  const config=()=>page.evaluate(()=>window.wf.getDefinition().steps[0].sections[0].items[0]);
  const place=()=>page.evaluate(()=>{const b=document.querySelector('.fmwfe-field-actions').getBoundingClientRect(),f=document.querySelector('.fmde-canvas [data-node-type="widget"]').getBoundingClientRect();return {across:Math.abs(b.x+b.width/2-f.x-f.width/2),below:b.y-f.bottom,width:f.width};});
  const collapsed=()=>page.evaluate(()=>document.querySelector('.fmde-root').classList.contains('fmde-insp-collapsed'));
  const room=()=>page.evaluate(()=>{const c=document.querySelector('.fmde-canvas'),s=document.querySelector('.fmdoc-scale').getBoundingClientRect();return {canvas:c.clientWidth,sheet:s.width,zoom:window.wf.zoom()};});

  const wide=await room();
  assert.ok(wide.zoom>1.3,`the page is drawn larger where there is room (${wide.zoom})`);
  assert.ok(Math.abs(wide.sheet-600*wide.zoom)<2,'and is still laid out 600px wide');

  const box=await field.boundingBox();
  await page.mouse.click(box.x+30,box.y+12);await page.waitForTimeout(400);
  assert.equal(await collapsed(),true,'selecting a field does not open the panel');
  let at=await place();
  assert.ok(at.across<2&&at.below>=4&&at.below<14,'its controls are under it');

  // Through the whole motion, both ways, and at rest.
  for(const opening of [true,false]){
   await page.locator('.fmde-open-panel-btn').click();
   const widths=[];
   for(let i=0;i<5;i++){at=await place();widths.push(at.width);assert.ok(at.across<3&&Math.abs(at.below-8)<4,`the controls stay on the field (${JSON.stringify(at)})`);await page.waitForTimeout(40);}
   await page.waitForTimeout(400);at=await place();
   assert.ok(at.across<2&&Math.abs(at.below-8)<2,'and are on it at the end');
   assert.equal(await collapsed(),!opening);
   assert.ok(new Set(widths.map(Math.round)).size>1,'the page grows and shrinks on the way, it does not jump');
   const now=await room();assert.ok(now.sheet<=now.canvas&&now.sheet>now.canvas-60,'the page fills its room');
  }

  await page.locator('[data-fmwfe-action="settings"]').click();await page.waitForTimeout(350);
  assert.equal(await collapsed(),true);
  await page.locator('[data-fmwfe-set="label"]').fill('Pick a roof');
  await page.locator('[data-fmwfe-option-add]').click();await page.keyboard.type('C');await page.keyboard.press('Tab');
  await page.locator('[data-fmwfe-set="required"]').click();await page.waitForTimeout(300);
  let item=await config();
  assert.equal(item.label,'Pick a roof');assert.equal(item.required,true);assert.deepEqual(item.options.map(o=>o.label),['A','B','C']);
  // The editor reports a change after a short pause; the open card then shows what the undo brought back.
  await page.evaluate(()=>window.wf.undo());
  await page.waitForFunction(()=>document.querySelector('[data-fmwfe-set="required"]')?.checked===false,null,{timeout:4000});
  await page.locator('[data-fmwfe-action="condition"]').click();await page.waitForTimeout(300);
  // When it shows is said in words: which answer, how it compares, with which of its choices.
  const shown=page.locator('.fmwfe-field-actions [data-when="key"]');await shown.locator('option:nth-child(2)').waitFor({state:'attached'});
  assert.equal((await shown.locator('option').allTextContents()).some(text=>/options/i.test(text)),false,'a field is not asked about itself');
  await shown.selectOption('params.roof');await page.locator('.fmwfe-field-actions [data-when="value"]').selectOption({label:'Slate'});
  assert.equal(await page.locator('.fmwfe-field-actions input[data-when="text"]').count(),0,'no formula to read');
  await page.locator('.fmwfe-field-actions [data-when="value"]').focus();
  await page.keyboard.press('Escape');await page.waitForTimeout(300);
  item=await config();assert.equal(item.when.replace(/"/g,"'"),"{{ params.roof == 'slate' }}",'what was chosen is kept when the card closes');
  assert.equal(await page.locator('.fmwfe-field-actions.open').count(),0,'Escape closes the card');
  assert.equal(await page.evaluate(()=>window.wf.selection().length),1,'and keeps the field selected');

  const before=await room();
  await page.locator('[data-ch-tab="fields"]').click();await page.waitForTimeout(400);
  assert.deepEqual(await room(),before,'the palette opens over the canvas');
  await page.locator('[data-fmwfe-search]').fill('num');
  assert.deepEqual(await page.locator('[data-fmwfe-kind]:visible').evaluateAll(n=>n.map(x=>x.dataset.fmwfeKind)),['number']);
  const card=await page.locator('[data-fmwfe-kind="number"]').boundingBox(),sheet=await page.locator('.fmde-canvas .fmdoc-scale').boundingBox();
  await page.mouse.move(card.x+20,card.y+20);await page.mouse.down();
  await page.mouse.move(card.x-80,card.y+60,{steps:4});await page.mouse.move(sheet.x+sheet.width-60,sheet.y+sheet.height-60,{steps:4});await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(()=>window.wf.getDefinition().steps[0].sections[0].items.length),2,'a field can be dropped where the panel was');

  // Templates have one plain search, like Elements and Widgets: the assistant designs, the panel does not (GP-740).
  await page.locator('[data-ch-tab="templates"]').click();await page.waitForTimeout(400);
  const cards=page.locator('[data-ch-tpl-card]:visible'),all=await cards.count(),none=page.locator('[data-ch-tpl-empty]');
  if(process.env.SHOT)await page.screenshot({path:process.env.SHOT});
  assert.ok(all>1);
  assert.equal(await page.locator('.fmwe-ch-search button').count(),0,'nothing to press beside the search');
  const search=page.locator('[data-ch-tpl-search]');
  assert.equal(await search.getAttribute('placeholder'),'Search templates');
  await search.fill('gallery');
  const found=await cards.count();assert.ok(found>0&&found<all,'typing filters the templates');
  assert.equal(await none.isVisible(),false);
  await search.fill('zzzz');
  assert.equal(await cards.count(),0);assert.equal(await none.isVisible(),true,'a search with no match says so');
  await search.fill('');
  assert.equal(await cards.count(),all);assert.equal(await none.isVisible(),false);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
