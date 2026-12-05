import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const libraries=new URL('../../libraries/',import.meta.url);
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});

// GP-104: a workflow of one step (the invoice) has no step list; the step and its preview share the page. A question
// shown or hidden by another answer on the step (`when`) appears in place, and a host with its own buttons
// (footer:false, the Finances invoice dialog) hides the runtime's footer and checks the step with handle.validate().
const ONE_STEP={schema_version:1,name:'Invoice',steps:[{id:'invoice',title:'Invoice',sections:[
 {id:'bill',title:'What to bill',items:[{kind:'text',writes:'params.bill',label:'Bill',required:true}]},
 {id:'details',title:'Details',items:[
  {kind:'date',writes:'params.issue_date',label:'Issued'},
  {kind:'boolean',writes:'params.tax_enabled',label:'Sales tax'},
  {kind:'percent',writes:'params.tax_percent',label:'Tax %',when:'params.tax_enabled != false'},
  {kind:'boolean',writes:'params.render_paid_in_full',label:'Paid in full'}]}]}]};
const TWO_STEPS={schema_version:1,steps:[{id:'one',title:'One',items:[{kind:'text',writes:'params.a',label:'A'}]},{id:'two',title:'Two',items:[{kind:'text',writes:'params.b',label:'B'}]}]};

async function mount(page,{workflow=ONE_STEP,width=1200,params={},options={},platformUI=false,hostStyle='height:700px;display:flex'}={}){
 await page.setViewportSize({width,height:800});
 await page.route('https://single.test/**',async route=>{const url=new URL(route.request().url());
  if(url.pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(url.pathname.slice('/libraries/'.length),libraries))});
  return route.fulfill({contentType:'text/html; charset=utf-8',body:`<meta charset="utf-8"><div id="host" style="${hostStyle}"></div>`});
 });
 await page.goto('https://single.test/');
 if(platformUI)await page.addScriptTag({url:'/libraries/platform-ui/platform-ui.js'});
 await page.addScriptTag({url:'/libraries/doc-model/firstmate-doc-model.js'});
 await page.addScriptTag({url:'/libraries/doc-workflow/firstmate-doc-workflow.js'});
 await page.evaluate(({workflow,params,options})=>{
  window.writes=[];
  window.handle=FMDocWorkflow.mount(document.getElementById('host'),{workflow,audience:'internal',state:{params},scope:{},
   onWrite:(path,value)=>window.writes.push([path,value]),preview:{resolve:async()=>({}),...(options.pinned?{pinned:true,collapsible:true}:{})},
   footer:options.footer});
 },{workflow,params,options});
 await page.waitForSelector('[data-fmdw-root]');
}
const box=(page,selector)=>page.locator(selector).first().boundingBox();

test('one step: no step list, the step beside its preview; several steps keep the list',async()=>{
 const browser=await launch();
 try{
  const page=await browser.newPage();await mount(page);
  assert.equal(await page.locator('.fmdw.single-step').count(),1);
  assert.equal(await page.locator('.fmdw-rail').isVisible(),false,'no column of steps');
  const main=await box(page,'.fmdw-main');const preview=await box(page,'[data-fmdw-preview]');const frame=await box(page,'[data-fmdw-root]');
  assert.ok(Math.abs(main.x-frame.x)<2,'the step starts at the left edge');
  assert.ok(preview.x>main.x+main.width-8,'the preview is on the right');

  const several=await browser.newPage();await mount(several,{workflow:TWO_STEPS});
  assert.equal(await several.locator('.fmdw.single-step').count(),0);
  assert.equal(await several.locator('.fmdw-rail').isVisible(),true);

  // Stacked (a narrow host): one column, the questions above the pinned preview's bar.
  const narrow=await browser.newPage();await mount(narrow,{width:600,options:{pinned:true}});
  await narrow.waitForSelector('.fmdw.narrow.single-step');
  const stacked=await box(narrow,'.fmdw-main');const root=await box(narrow,'[data-fmdw-root]');
  assert.ok(Math.abs(stacked.width-root.width)<2,'the step takes the whole width');
  const bar=await box(narrow,'[data-fmdw-preview-head]');
  assert.ok(bar.y>=stacked.y+stacked.height-2,'the preview sits under the step');
 }finally{await browser.close();}
});

test('an answer that hides a question redraws the step in place; footer:false leaves finishing to the host',async()=>{
 const browser=await launch();
 try{
  const page=await browser.newPage();await mount(page,{params:{tax_enabled:true,tax_percent:8},options:{footer:false}});
  assert.equal(await page.locator('.fmdw-foot').isVisible(),false,'the host has its own buttons');
  assert.equal(await page.locator('.fmdw-percent input').inputValue(),'8');
  await page.locator('.fmdw-toggle-row',{hasText:'Sales tax'}).locator('[data-fmdw-toggle]').click();
  await page.waitForFunction(()=>!document.querySelector('.fmdw-percent'));
  assert.deepEqual(await page.evaluate(()=>writes.at(-1)),['params.tax_enabled',false]);
  await page.locator('.fmdw-toggle-row',{hasText:'Sales tax'}).locator('[data-fmdw-toggle]').click();
  await page.waitForSelector('.fmdw-percent input');
  await page.fill('.fmdw-percent input','150');await page.locator('.fmdw-percent input').blur();
  assert.deepEqual(await page.evaluate(()=>writes.at(-1)),['params.tax_percent',100],'a percentage is at most 100');

  assert.equal(await page.evaluate(()=>handle.validate()),false,'what to bill is required');
  assert.equal(await page.locator('.fmdw-item.invalid').count(),1);
  await page.fill('input[type=text][data-fmdw-control]','Final payment');await page.locator('input[type=text][data-fmdw-control]').blur();
  assert.equal(await page.evaluate(()=>handle.validate()),true);
 }finally{await browser.close();}
});

// GP-157: the invoice is one untitled, dense block of three columns; hints are info tooltips beside their labels, not
// text under them, and a choice that may be left unanswered (clearable cards) is unpicked by picking it again.
const DENSE={schema_version:1,name:'Invoice',steps:[{id:'invoice',title:'Invoice',sections:[{id:'invoice',presentation:{columns:3,dense:true,hints:'tooltip'},items:[
 {kind:'select',writes:'params.bill',label:'Bill for',description:'A payment this invoice bills.',options:[{value:'deposit',label:'Deposit'},{value:'final',label:'Final payment'}],presentation:{style:'cards',clearable:true}},
 {kind:'date',writes:'params.issue_date',label:'Issued'},
 {kind:'date',writes:'params.due_date',label:'Due',description:'Billed payments become due on this date.'},
 {kind:'boolean',writes:'params.render_paid_in_full',label:'Paid in full',description:'The invoice reads paid in full.'}]}]}]};

test('a dense section in three columns with its hints as tooltips, and clearable cards (GP-157)',async()=>{
 const browser=await launch();
 try{
  const page=await browser.newPage();await mount(page,{workflow:DENSE,options:{footer:false}});
  assert.equal(await page.locator('.fmdw-section>h3').count(),0,'no section title');
  assert.equal(await page.locator('.fmdw-field-desc, .fmdw-toggle-copy small').count(),0,'no hint text under a label');
  assert.deepEqual(await page.locator('.fmdw-item-tip').evaluateAll((tips)=>tips.map((tip)=>tip.dataset.fmdwTip)),
   ['A payment this invoice bills.','Billed payments become due on this date.','The invoice reads paid in full.']);
  await page.waitForTimeout(600);// the step's entrance
  const issued=await box(page,'.fmdw-item:has([type=date])');const paid=await box(page,'.fmdw-item:has(.fmdw-toggle-row)');
  assert.ok(Math.abs(issued.y-paid.y)<2,'the dates and the switch share a row');
  assert.ok(issued.width<(await box(page,'.fmdw-section-items')).width/2.5,'three to a row');
  // The tip opens without working the field it labels.
  await page.locator('.fmdw-item-tip').nth(2).evaluate((tip)=>tip.click());
  assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('fmdw-item-tip')),true,'a tap shows it');
  assert.equal(await page.evaluate(()=>writes.some(([path])=>path==='params.render_paid_in_full')),false);

  await page.click('[data-fmdw-choice=final]');
  assert.deepEqual(await page.evaluate(()=>writes.at(-1)),['params.bill','final']);
  await page.click('[data-fmdw-choice=final]');
  assert.deepEqual(await page.evaluate(()=>writes.at(-1)),['params.bill',null],'picked again, it is unpicked');
  assert.equal(await page.locator('.fmdw-choice-card.active').count(),0);
  assert.equal(await page.evaluate(()=>handle.validate()),true,'nothing to bill but the charges is an answer');
 }finally{await browser.close();}
});

// Flows phase 2, "Host footer": footer as an element (a guided setup sheet's footer) draws the bar's controls there:
// Previous, the note and Next/finish work from it, the runtime's own bar is hidden, and destroy empties it.
test('a host footer element: the bar\'s controls are drawn there and work',async()=>{
 const browser=await launch();
 try{
  const page=await browser.newPage();
  await page.route('https://single.test/**',async route=>{const url=new URL(route.request().url());
   if(url.pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(url.pathname.slice('/libraries/'.length),libraries))});
   return route.fulfill({contentType:'text/html; charset=utf-8',body:'<meta charset="utf-8"><div id="host" style="height:600px;display:flex"></div><div id="foot"></div>'});
  });
  await page.goto('https://single.test/');
  await page.addScriptTag({url:'/libraries/doc-model/firstmate-doc-model.js'});
  await page.addScriptTag({url:'/libraries/doc-workflow/firstmate-doc-workflow.js'});
  await page.evaluate((workflow)=>{
   window.completed=0;
   window.handle=FMDocWorkflow.mount(document.getElementById('host'),{workflow,audience:'internal',state:{params:{}},scope:{},onWrite(){},onComplete:()=>{window.completed+=1;},
    labels:{finish:'Send'},footer:document.getElementById('foot')});
  },{...TWO_STEPS,steps:TWO_STEPS.steps.map((step,at)=>at===0?{...step,items:[{...step.items[0],required:true}]}:step)});
  await page.waitForSelector('[data-fmdw-root]');
  assert.equal(await page.locator('#host .fmdw-foot').isVisible(),false,'the runtime\'s own bar is hidden');
  assert.equal(await page.locator('#foot [data-fmdw-continue]').count(),1);
  assert.equal(await page.locator('#foot [data-fmdw-back]').isVisible(),false,'no Previous on the first step');
  await page.click('#foot [data-fmdw-continue]');
  assert.match(await page.textContent('#foot [data-fmdw-foot-note]'),/highlighted/,'the note is in the host footer');
  await page.fill('#host input','x');
  await page.click('#foot [data-fmdw-continue]');
  await page.waitForFunction(()=>/Send/.test(document.querySelector('#foot [data-fmdw-continue]').textContent));
  assert.equal(await page.locator('#foot [data-fmdw-back]').isVisible(),true);
  await page.click('#foot [data-fmdw-back]');
  await page.waitForFunction(()=>handle.position().index===0);
  await page.click('#foot [data-fmdw-continue]');
  await page.waitForFunction(()=>handle.position().index===1);
  await page.click('#foot [data-fmdw-continue]');
  await page.waitForFunction(()=>window.completed===1);
  await page.evaluate(()=>handle.destroy());
  assert.equal(await page.locator('#foot').innerHTML(),'','destroy empties the host footer');
 }finally{await browser.close();}
});

// GP-561: on a page with PlatformUI (the portal, the agentic overlay) a hint's tooltip is the shared one, in the top
// layer, so a scrolling pane cannot cut it off; the runtime's own CSS bubble is drawn only without PlatformUI.
test('hint tooltips use the shared top-layer tooltip, not a bubble a scroller clips (GP-561)',async()=>{
 const browser=await launch();
 try{
  const page=await browser.newPage();
  await mount(page,{workflow:DENSE,options:{footer:false},platformUI:true,hostStyle:'height:700px;display:flex;overflow:auto;contain:paint'});
  await page.addStyleTag({content:'.fmdw-item-tip i::before{content:"i"}'});// no icon font here
  await page.waitForTimeout(600);// the step's entrance
  const tip=page.locator('.fmdw-item-tip').nth(2);
  assert.equal(await tip.getAttribute('data-fm-tooltip'),'The invoice reads paid in full.');
  await tip.hover();
  await page.waitForSelector('#fmTooltip.visible');
  const shown=await page.evaluate(()=>{const el=document.getElementById('fmTooltip');const r=el.getBoundingClientRect();
   return {text:el.textContent,top:el.matches(':popover-open'),right:r.right,left:r.left};});
  assert.equal(shown.text,'The invoice reads paid in full.');
  assert.equal(shown.top,true,'in the top layer');
  assert.equal(await tip.evaluate((el)=>getComputedStyle(el,'::after').content),'none','no CSS bubble under it');
  // A tap (no hover) shows it too.
  await page.mouse.move(5,5);
  await page.waitForFunction(()=>!document.querySelector('#fmTooltip.visible'));
  await tip.evaluate((el)=>{el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}));el.click();});
  await page.waitForSelector('#fmTooltip.visible');
  assert.equal(await page.evaluate(()=>writes.some(([path])=>path==='params.render_paid_in_full')),false,'the tap does not work the switch');

  // Without PlatformUI the runtime keeps its own bubble.
  const bare=await browser.newPage();await mount(bare,{workflow:DENSE,options:{footer:false}});
  assert.equal(await bare.locator('.fmdw-item-tip').first().getAttribute('data-fm-tooltip'),null);
 }finally{await browser.close();}
});
