import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const libraries=new URL('../../libraries/',import.meta.url);
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});

// GP-197: quantity modifiers in the line items. Waste (+10%) comes from the price book; a person adds their own
// (Steep +50%) with an automatic letter badge in an unused colour, turns any modifier on or off for a line from the
// pill beside its name (a dotted circle on hover when it has none), and switches a modifier between percent,
// multiplier and add. Quantities follow base_quantity with the same steps as the server's scope generation.
const WASTE={id:'waste',label:'Waste',badge:'W',description:'Extra material.',operation:'percent',variable:'wastePercent',value:10};
const ITEMS=[{id:'scope',name:'Roof Replacement',quantity:'1',unit_price:0,quantity_modifiers:[WASTE],
 children:[
  {id:'shingles',name:'Shingles',quantity:'22',unit:'sq',unit_price:100,base_quantity:20,quantity_rounding:{mode:'up',decimals:0},
   quantity_adjustments:[{id:'waste',label:'Waste',badge:'W',operation:'percent',variable:'wastePercent',value:10}]},
  {id:'vent',name:'Ridge Vent',quantity:'40',unit:'ft',unit_price:5,base_quantity:40,quantity_rounding:{mode:'up',decimals:0},quantity_adjustments:[]},
  {id:'labor',name:'Cleanup',quantity:'2.5',unit:'hr',unit_price:50}]}];

async function mount(page,{readonly=false}={}){
 await page.route('https://mods.test/**',async route=>{const url=new URL(route.request().url());
  if(url.pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(url.pathname.slice('/libraries/'.length),libraries))});
  return route.fulfill({contentType:'text/html; charset=utf-8',body:'<meta charset="utf-8"><div id="host"></div>'});
 });
 await page.goto('https://mods.test/');
 await page.addScriptTag({url:'/libraries/doc-model/firstmate-doc-model.js'});
 await page.addScriptTag({url:'/libraries/doc-workflow/firstmate-doc-workflow.js'});
 await page.evaluate(({ITEMS,readonly})=>{
  window.__APP={userOrgId:'org'};window.writes=[];
  window.windowClosed=0;document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented)window.windowClosed+=1;},true);
  const workflow={schema_version:1,steps:[{id:'lines',title:'Lines',items:[{kind:'line_items_review',writes:'params.scope_items',generate:false}]}]};
  FMDocWorkflow.mount(document.getElementById('host'),{workflow,audience:'internal',readonly,state:{params:{scope_items:ITEMS,measurements:{wastePercent:10}}},scope:{project:{id:'p'}},onWrite:(path,value)=>writes.push({path,value}),services:{}});
 },{ITEMS,readonly});
 await page.waitForSelector('[data-fmdw-lir="shingles"]');
}
const saved=page=>page.evaluate(()=>{const tree=writes.filter(w=>w.path==='params.scope_items').at(-1).value;const out={};
 const walk=list=>list.forEach(item=>{out[item.id]=item;walk(item.children||[]);});walk(tree);return out;});
const lastWrite=(page,path)=>page.evaluate(path=>writes.filter(w=>w.path===path).at(-1)?.value,path);
const qty=(page,id)=>page.locator(`[data-fmdw-lir="${id}"] [data-fmdw-lir-qty]`).inputValue();
const pill=(page,id)=>page.locator(`[data-fmdw-lir="${id}"] [data-fmdw-lir-mods]`);
const opacity=locator=>locator.evaluate(node=>getComputedStyle(node).opacity);
const settled=(locator,value)=>locator.evaluate((node,value)=>new Promise(done=>{const tick=()=>getComputedStyle(node).opacity===value?done(true):requestAnimationFrame(tick);tick();}),value);

test('add a modifier, apply it per line, and switch how it adjusts',async()=>{
 const browser=await launch();
 try{
  const page=await browser.newPage();await mount(page);
  // Waste shows as its W badge in the pill; a line with none has a dotted circle only while hovered.
  assert.equal(await pill(page,'shingles').locator('.fmdw-lir-mod').textContent(),'W');
  await page.mouse.move(0,0);
  assert.equal(await opacity(pill(page,'vent')),'0');
  await page.locator('[data-fmdw-lir="vent"] .fmdw-lir-amount').hover();
  await settled(pill(page,'vent'),'1');
  assert.equal(await pill(page,'vent').locator('.fmdw-lir-mod.none').count(),1);

  // Toolbar: Modifiers -> Add modifier -> Steep, letter S in a colour Waste does not use, +50%.
  await page.locator('[data-fmdw-lir-modifiers]').click();
  const pop=page.locator('.fmdw-mod-pop');
  assert.match(await pop.locator('[data-fmdw-mod-row="waste"]').textContent(),/\+10% · 1 line/);
  await pop.locator('[data-fmdw-mod-new]').click();
  await pop.locator('[data-fmdw-mod-label]').fill('Steep');
  assert.equal(await pop.locator('[data-fmdw-mod-look] .fmdw-lir-mod').textContent(),'S');
  await pop.locator('[data-fmdw-mod-edit-value]').fill('50');
  await pop.locator('[data-fmdw-mod-save]').click();
  await pop.locator('[data-fmdw-mod-row]').nth(1).waitFor();
  const declared=(await saved(page)).scope.quantity_modifiers;
  const steep=declared.find(m=>m.label==='Steep');
  assert.deepEqual([steep.badge,steep.operation,steep.value],['S','percent',50]);
  assert.notEqual(steep.color,'#e8a317','a colour no other modifier uses');
  await page.keyboard.press('Escape');
  assert.equal(await pop.count(),0);
  assert.equal(await page.evaluate(()=>windowClosed),0,'Escape closed only the popover');

  // The vent line's pill opens its modifiers; checking Steep takes 40 ft to 60.
  await page.locator('[data-fmdw-lir="vent"] .fmdw-lir-amount').hover();
  await pill(page,'vent').click();
  await pop.locator(`[data-fmdw-mod-apply="${steep.id}"]`).check();
  assert.equal(await qty(page,'vent'),'60');
  assert.equal(await pill(page,'vent').locator('.fmdw-lir-mod').textContent(),'S');
  // On shingles too, after waste: 20 sq × 1.1 × 1.5 = 33.
  await page.locator('[data-fmdw-lir="shingles"] .fmdw-lir-amount').hover();
  await pill(page,'shingles').click();
  assert.equal(await pop.locator('[data-fmdw-mod-apply="waste"]').isChecked(),true);
  await pop.locator(`[data-fmdw-mod-apply="${steep.id}"]`).check();
  assert.equal(await qty(page,'shingles'),'33');
  let lines=await saved(page);
  assert.deepEqual(lines.shingles.quantity_adjustments.map(a=>a.id),['waste',steep.id]);
  assert.equal(lines.shingles.quantity,'33');

  // Edit Steep: Multiplier turns +50% into × 1.5; × 1.25 gives vent 50, shingles ceil(27.5) = 28.
  await pop.locator(`[data-fmdw-mod-row="${steep.id}"] .fmdw-mod-pen`).click();
  await pop.locator('[data-fmdw-mod-op="multiply"]').click();
  assert.equal(await pop.locator('[data-fmdw-mod-edit-value]').inputValue(),'1.5');
  await pop.locator('[data-fmdw-mod-edit-value]').fill('1.25');
  await pop.locator('[data-fmdw-mod-save]').click();
  assert.equal(await qty(page,'vent'),'50');
  assert.equal(await qty(page,'shingles'),'28');

  // Waste switched to add 4: (20 + 4) × 1.25 = 30. An amount has no percent, so the measurements keep 10.
  await pop.locator('[data-fmdw-mod-row="waste"] .fmdw-mod-pen').click();
  await pop.locator('[data-fmdw-mod-op="add"]').click();
  await pop.locator('[data-fmdw-mod-edit-value]').fill('4');
  await pop.locator('[data-fmdw-mod-save]').click();
  assert.equal(await qty(page,'shingles'),'30');
  // Back to multiply × 1.2: (20 × 1.2) × 1.25 = 30, and wastePercent follows as 20.
  await pop.locator('[data-fmdw-mod-row="waste"] .fmdw-mod-pen').click();
  await pop.locator('[data-fmdw-mod-op="multiply"]').click();
  await pop.locator('[data-fmdw-mod-edit-value]').fill('1.2');
  await pop.locator('[data-fmdw-mod-save]').click();
  assert.equal((await lastWrite(page,'params.measurements')).wastePercent,20);

  // Unchecking waste on shingles (clicking its name works like its box): 20 × 1.25 = 25.
  await pop.locator('[data-fmdw-mod-toggle="waste"]').click();
  assert.equal(await pop.locator('[data-fmdw-mod-apply="waste"]').isChecked(),false);
  assert.equal(await qty(page,'shingles'),'25');

  // A line added by hand takes its quantity as the base: 2.5 hr + 50% = 3.75.
  await page.keyboard.press('Escape');
  await page.locator('[data-fmdw-lir="labor"] .fmdw-lir-amount').hover();
  await pill(page,'labor').click();
  await pop.locator(`[data-fmdw-mod-row="${steep.id}"] .fmdw-mod-pen`).click();
  await pop.locator('[data-fmdw-mod-op="percent"]').click();
  assert.equal(await pop.locator('[data-fmdw-mod-edit-value]').inputValue(),'25');
  await pop.locator('[data-fmdw-mod-edit-value]').fill('50');
  await pop.locator('[data-fmdw-mod-save]').click();
  await pop.locator(`[data-fmdw-mod-apply="${steep.id}"]`).check();
  lines=await saved(page);
  assert.equal(lines.labor.base_quantity,2.5);
  assert.equal(lines.labor.quantity,'3.75');

  // Badge colour and letter change from its edit view; every line shows the new look.
  await pop.locator(`[data-fmdw-mod-row="${steep.id}"] [data-fmdw-mod-open-look]`).click();
  await pop.locator('[data-fmdw-mod-letter]').fill('ST');
  await pop.locator('[data-fmdw-mod-color="#7a5af8"]').click();
  await pop.locator('[data-fmdw-mod-save]').click();
  assert.equal(await pill(page,'vent').locator('.fmdw-lir-mod').textContent(),'ST');
  assert.equal(await pill(page,'vent').locator('.fmdw-lir-mod').evaluate(n=>n.style.getPropertyValue('--fmdw-mod')),'#7a5af8');

  // Deleting a modifier added here takes it off every line.
  page.once('dialog',dialog=>dialog.accept());
  await pop.locator(`[data-fmdw-mod-row="${steep.id}"] .fmdw-mod-pen`).click();
  await pop.locator('[data-fmdw-mod-delete]').click();
  assert.equal(await qty(page,'vent'),'40');
  lines=await saved(page);
  assert.equal(lines.scope.quantity_modifiers.length,1);
  assert.equal(lines.vent.quantity_adjustments.length,0);
 }finally{await browser.close();}
});

test('a read-only list shows the badges but no pill to change them',async()=>{
 const browser=await launch();
 try{
  const page=await browser.newPage();await mount(page,{readonly:true});
  assert.equal(await page.locator('[data-fmdw-lir-mods]').count(),0);
  assert.equal(await page.locator('[data-fmdw-lir="shingles"] .fmdw-lir-mod').textContent(),'W');
 }finally{await browser.close();}
});
