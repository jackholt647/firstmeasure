import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const libraries=new URL('../../libraries/',import.meta.url);
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});

// GP-222: the line items' settings button (icon only) holds the modifiers on the left and, on the right, what the
// list shows: prices (on unless the workflow item says show_prices: false, as a scope of work does), costs from the
// price book, split into materials and labor, and the margin. Costs are a subline under each line, its group and
// the total; they are a view of the person's and never written to the document.
const ITEMS=[{id:'scope',name:'Roof Replacement',quantity:'1',unit_price:0,quantity_modifiers:[{id:'waste',label:'Waste',badge:'W',operation:'percent',value:10}],
 children:[
  {id:'tearoff',name:'Remove Existing Roofing',quantity:'54',unit:'sq',unit_price:85,internal_cost:20,pricebook_ref:{item_id:'tearoff'}},
  {id:'shingles',name:'Shingles',quantity:'10',unit:'sq',unit_price:100,material_cost:40,labor_cost:25},
  {id:'vent',name:'Ridge Vent',quantity:'40',unit:'lf',unit_price:5}]}];
// The price book says the tear-off is labor; anything else with one cost is materials.
const PRICEBOOK=[{id:'tearoff',name:'Remove Existing Roofing',type:'Labor'}];

async function mount(page,{showPrices}={}){
 await page.route('https://settings.test/**',async route=>{const url=new URL(route.request().url());
  if(url.pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(url.pathname.slice('/libraries/'.length),libraries))});
  return route.fulfill({contentType:'text/html; charset=utf-8',body:'<meta charset="utf-8"><div id="host"></div>'});
 });
 await page.goto('https://settings.test/');
 await page.addScriptTag({url:'/libraries/doc-model/firstmate-doc-model.js'});
 await page.addScriptTag({url:'/libraries/doc-workflow/firstmate-doc-workflow.js'});
 await page.evaluate(({ITEMS,PRICEBOOK,showPrices})=>{
  window.__APP={userOrgId:'org'};window.writes=[];
  window.FirstMatePricebook={loadState:async()=>{},getState:()=>({items:PRICEBOOK})};
  const item={kind:'line_items_review',writes:'params.scope_items',generate:false,...(showPrices===undefined?{}:{show_prices:showPrices})};
  const workflow={schema_version:1,steps:[{id:'lines',title:'Lines',items:[item]}]};
  FMDocWorkflow.mount(document.getElementById('host'),{workflow,audience:'internal',state:{params:{scope_items:ITEMS}},scope:{project:{id:'p'}},onWrite:(path,value)=>writes.push({path,value}),services:{}});
 },{ITEMS,PRICEBOOK,showPrices});
 await page.waitForSelector('[data-fmdw-lir="tearoff"]');
}
const text=locator=>locator.evaluate(node=>[...node.childNodes].map(child=>child.textContent.replace(/\s+/g,' ').trim()).filter(Boolean).join(' '));
const flip=(page,key)=>page.locator(`.fmdw-set-pop [data-fmdw-view="${key}"]`).click();

test('a proposal shows prices; costs, their split and the margin turn on from settings',async()=>{
 const browser=await launch();
 try{
  const context=await browser.newContext();
  const page=await context.newPage();await mount(page);
  const button=page.locator('[data-fmdw-lir-settings]');
  assert.equal((await text(button)),'','the settings button is an icon');
  assert.equal(await page.locator('[data-fmdw-lir="tearoff"] [data-fmdw-lir-price]').count(),1);
  assert.equal(await text(page.locator('[data-fmdw-lir-total]')),'$5,790.00');
  assert.equal(await page.locator('[data-fmdw-lir-cost]').count(),0,'costs are off by default');

  await button.click();
  const pop=page.locator('.fmdw-set-pop');
  assert.equal(await pop.locator('[data-fmdw-set-modifiers] [data-fmdw-mod-row="waste"]').count(),1,'modifiers on the left');
  assert.equal(await pop.locator('[data-fmdw-view="prices"]').getAttribute('aria-checked'),'true');
  assert.equal(await pop.locator('[data-fmdw-view="costs"]').getAttribute('aria-checked'),'false');
  assert.equal(await pop.locator('[data-fmdw-view="split"]').isDisabled(),true,'split waits for costs');

  await flip(page,'costs');
  await page.waitForFunction(()=>/Cost \$1,080\.00/.test(document.querySelector('[data-fmdw-lir-cost="tearoff"]')?.textContent||''));
  assert.match(await text(page.locator('[data-fmdw-lir-cost="shingles"]')),/Cost \$650\.00/);
  assert.match(await text(page.locator('[data-fmdw-lir-cost="vent"]')),/No cost in the price book/);
  assert.match(await text(page.locator('[data-fmdw-lir-cost-total]')),/1 without a cost.*Cost \$1,730\.00/);

  await flip(page,'split');
  await flip(page,'margin');
  // The tear-off is labor in the price book; the shingles name both parts.
  assert.match(await text(page.locator('[data-fmdw-lir-cost="tearoff"]')),/Materials \$0\.00 Labor \$1,080\.00 Cost \$1,080\.00 Margin \$3,510\.00 76\.5%/);
  assert.match(await text(page.locator('[data-fmdw-lir-cost="shingles"]')),/Materials \$400\.00 Labor \$250\.00 Cost \$650\.00 Margin \$350\.00 35%/);
  assert.match(await text(page.locator('[data-fmdw-lir-cost="scope"]')),/Materials \$400\.00 Labor \$1,330\.00 Cost \$1,730\.00/);
  // A line with no cost (the vent, $200) is left out of the margin too: (4,590 + 1,000) − 1,730.
  assert.match(await text(page.locator('[data-fmdw-lir-cost-total]')),/Margin \$3,860\.00 69\.1%/);

  // A quantity change moves the cost in place.
  await page.locator('[data-fmdw-lir="shingles"] [data-fmdw-lir-qty]').fill('20');
  await page.locator('[data-fmdw-lir="shingles"] [data-fmdw-lir-qty]').dispatchEvent('change');
  assert.match(await text(page.locator('[data-fmdw-lir-cost="shingles"]')),/Cost \$1,300\.00/);

  // Nothing about costs or the view reaches the document.
  const written=JSON.stringify(await page.evaluate(()=>writes));
  assert.doesNotMatch(written,/show_prices|"costs"|margin/);
  // The view is the person's: a new page opens as it was left.
  const page2=await context.newPage();await mount(page2);
  assert.ok(await page2.locator('[data-fmdw-lir-cost="tearoff"]').count());
 }finally{await browser.close();}
});

test('a scope of work (show_prices: false) shows each line as an item and its count',async()=>{
 const browser=await launch();
 try{
  const page=await browser.newPage();await mount(page,{showPrices:false});
  assert.equal(await page.locator('[data-fmdw-lir="tearoff"] [data-fmdw-lir-qty]').inputValue(),'54');
  assert.equal(await page.locator('[data-fmdw-lir-price]').count(),0);
  assert.equal(await page.locator('[data-fmdw-lir-amount], [data-fmdw-lir-subtotal], [data-fmdw-lir-total]').count(),0);
  await page.locator('[data-fmdw-lir-settings]').click();
  assert.equal(await page.locator('.fmdw-set-pop [data-fmdw-view="prices"]').getAttribute('aria-checked'),'false');
  await flip(page,'prices');
  assert.equal(await page.locator('[data-fmdw-lir-price]').count(),3);
  assert.equal(await text(page.locator('[data-fmdw-lir-total]')),'$5,790.00');
 }finally{await browser.close();}
});
