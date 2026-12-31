import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {libraryAnswer,libraryEntries} from './helpers/library-entries.mjs';
const require=createRequire(import.meta.url);
const libraries=path.resolve(import.meta.dirname,'../../libraries');
// The decks are config library entries; the checked-in snapshot is what /v1/config-library/read/presentation_deck serves.
const libraryDeck=id=>libraryEntries('presentation_deck')[id].layout;
const READ_DECKS=libraryAnswer('presentation_deck');
/** Where a slide is, by its id. */
const at=(deck,id)=>libraryDeck(deck).pages.findIndex(page=>page.id===id);
const ITEMIZED=id=>at('roofing_itemized',id),OPTIONS=id=>at('roofing_options',id);
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});

test('the roofing presentation is a valid document made of slides, steps and assemblies',()=>{
 const M=require('../../libraries/doc-model/firstmate-doc-model.js');
 const P=require('../../libraries/doc-parts/firstmate-doc-parts.js');
 const present=require('../../libraries/doc-present/firstmate-doc-present.js');
 const doc=libraryDeck('roofing_itemized');
 const result=M.validateDocument(doc);
 assert.deepEqual(result.errors,[]);
 assert.deepEqual(M.paperDimensions(doc),{w_pt:960,h_pt:540});
 assert.deepEqual(doc.pages.filter(page=>!page.popup).map(page=>page.id),['cover','about','found','built','choose_shingles','choose_underlayment','choose_leak_barrier','addons','estimate','next','sign']);
 // Pop-ups come after the slides, so a slide's place is its number.
 assert.ok(doc.pages.slice(11).every(page=>page.popup)&&doc.pages.length>11);
 // Every step acts on a node of its own slide.
 for(const page of doc.pages){const ids=new Set();M.walkNodes({kind:'document',pages:[page]},node=>{ids.add(node.id);});
  for(const step of present.pageSteps(page))for(const action of step.actions)assert.ok(ids.has(action.node),`${page.id}: ${action.node}`);}
 // The visual beside a choice follows that choice.
 for(const [id,assembly] of [['choose_shingles','asm_shingles'],['choose_underlayment','asm_underlayment'],['choose_leak_barrier','asm_leak_barrier']]){
  const links=doc.pages.find(page=>page.id===id).children.find(node=>node.id===id+'_visual').props.config.links;
  assert.deepEqual(Object.values(links).map(link=>link.group),[doc.assemblies[assembly].config.source.id],id);}
 // A selection cannot lose an option's price.
 const price=M.assemblyParts(doc,'asm_shingles').find(part=>part.role==='option.price');
 assert.equal(M.partRemovalBlock(doc,[price.node.id]).assembly,'asm_shingles');
 assert.equal(P.pageForTarget(doc,{group:'underlayment_profile'}),'choose_underlayment');
 assert.equal(P.pageForTarget(doc,{addons:true}),'addons');
});

test('choosing options on the slides changes the price, and the review leads back to each choice',async()=>{
 const browser=await launch();try{
  const page=await browser.newPage({viewport:{width:1280,height:720}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://deck.test/**',async route=>{const p=new URL(route.request().url()).pathname;
   if(p==='/v1/config-library/read/presentation_deck')return route.fulfill({contentType:'application/json',body:READ_DECKS});
   try{return route.fulfill({contentType:p.endsWith('.html')?'text/html; charset=utf-8':'application/javascript; charset=utf-8',body:await readFile(path.join(libraries,p.replace(/^\/libraries\//,'')))});}catch{return route.fulfill({status:404,body:''});}});
  await page.goto('http://deck.test/libraries/doc-present/dev-present.html');
  await page.waitForFunction(()=>window.player);await page.evaluate(()=>player.ready());
  const total=()=>page.evaluate(()=>player.state().totals.total_cents);
  const shown=selector=>page.locator(`.fmdoc-page[data-fmdp-on] ${selector}`);
  const before=await total();
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),ITEMIZED('choose_shingles'));
  const options=shown('[data-part-assembly="asm_shingles"][data-part-role="option"]');
  assert.equal(await options.count(),3);
  assert.equal(await options.nth(1).getAttribute('aria-checked'),'true');
  assert.match(await options.nth(2).getAttribute('aria-label'),/Timberline UHDZ, \$17,140/);
  await options.nth(2).click();
  await page.waitForFunction(()=>player.state().groups[0].options[2].selected);
  assert.equal(await options.nth(2).getAttribute('aria-checked'),'true');
  assert.equal(await options.nth(1).getAttribute('aria-checked'),'false','choosing one deselects the others');
  assert.equal(await total(),before+1714000-1501000);
  // Add-ons toggle independently.
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),ITEMIZED('addons'));
  const addons=shown('[data-part-assembly="asm_addons"][data-part-role="option"]');
  await addons.nth(0).click();await addons.nth(1).click();
  await page.waitForFunction(()=>player.state().addons.filter(a=>a.selected).length===2);
  assert.equal(await total(),before+1714000-1501000+248000+171000);
  // The estimate shows what was chosen and the same total; "Change" returns to that slide.
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),ITEMIZED('estimate'));
  await page.waitForTimeout(500);
  // The total has cents and still fits its box.
  assert.ok(await shown('[data-part-assembly="asm_total"][data-part-role="value"]').evaluate(el=>{const run=el.querySelector('span');return run.getBoundingClientRect().right<=el.getBoundingClientRect().right+1;}),'the amount is not cut off');
  // Slides step on with the mouse: Next on a choice slide, and a drag.
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),ITEMIZED('choose_shingles'));
  await shown('[data-node-id="choose_shingles_next"]').click();
  await page.waitForFunction(()=>player.position().page_id==='choose_underlayment');
  await page.mouse.move(300,300);await page.mouse.down();await page.mouse.move(520,310,{steps:6});await page.mouse.up();
  await page.waitForFunction(()=>player.position().page_id==='choose_shingles');
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),ITEMIZED('estimate'));
  await page.waitForTimeout(300);
  // Every selection sits beside its alternatives; clicking one switches it on the spot.
  const chips=shown('[data-part-assembly="asm_compare"][data-part-role="row.option"]');
  assert.equal(await chips.nth(2).getAttribute('aria-checked'),'true','the shingle chosen earlier');
  const beforeSwitch=await total();
  await chips.nth(5).click();
  await page.waitForFunction(()=>player.state().groups[1].options[2].selected);
  assert.equal(await total(),beforeSwitch+227000-143000,'switching underlayment on the estimate slide moves the total');
  // The i button opens that option's details over the total, and closes again.
  const detail=shown('[data-part-assembly="asm_estimate_detail"][data-part-role="detail"]');
  assert.equal(await detail.getAttribute('data-part-open'),null);
  await shown('[data-part-assembly="asm_compare"][data-part-role="row.option.info"]').nth(5).click();
  assert.equal(await detail.getAttribute('data-part-open'),'');
  assert.match(await shown('[data-part-assembly="asm_estimate_detail"][data-part-role="detail.title"]').innerText(),/^Tiger Paw$/);
  assert.equal(await chips.nth(5).getAttribute('data-part-focus'),'','the row being looked at is marked');
  await shown('[data-part-assembly="asm_estimate_detail"][data-part-role="detail.close"]').click();
  assert.equal(await detail.getAttribute('data-part-open'),null);
  await page.waitForTimeout(350);
  assert.equal((await shown('[data-part-assembly="asm_total"][data-part-role="value"]').innerText()).trim(),'$'+((await total())/100).toLocaleString('en-US',{maximumFractionDigits:0}));
  // On a choice slide, Details opens beside the options without leaving the slide; a hidden slide's panel never shows through.
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),ITEMIZED('choose_underlayment'));
  await shown('[data-part-assembly="asm_underlayment"][data-part-role="option.more"]').nth(1).click();
  assert.equal(await shown('[data-part-assembly="asm_underlayment_detail"][data-part-role="detail"]').getAttribute('data-part-open'),'');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('[data-part-assembly="asm_estimate_detail"][data-part-role="detail"]')).visibility),'hidden');
  assert.equal(await page.evaluate(()=>player.position().page_id),'choose_underlayment');
  await page.keyboard.press('Escape');
  // Buttons on slides are nodes with an action.
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),ITEMIZED('estimate'));
  // From the estimate: send it and skip the signature, or go and sign.
  await shown('[data-node-id="est_send"]').click();
  assert.equal(await page.evaluate(()=>window.lastAction),'send');
  await shown('[data-node-id="est_sign"]').click();
  await page.waitForFunction(()=>player.position().page_id==='sign');
  await page.waitForTimeout(700);
  assert.equal(await shown('[data-node-id="sign_widget"]').count(),0);
  await shown('[data-node-id="sign_accept"]').click();
  assert.equal(await page.evaluate(()=>window.lastAction),'sign');
  await shown('[data-node-id="sign_change"]').click();
  assert.equal(await page.evaluate(()=>player.position().page_id),'estimate');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('quick successive picks keep the last one on screen, and Details works when the estimate namespaces its groups',async()=>{
 const browser=await launch();try{
  const page=await browser.newPage({viewport:{width:1280,height:720}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://deck.test/**',async route=>{const p=new URL(route.request().url()).pathname;
   if(p==='/v1/config-library/read/presentation_deck')return route.fulfill({contentType:'application/json',body:READ_DECKS});
   try{return route.fulfill({contentType:p.endsWith('.html')?'text/html; charset=utf-8':'application/javascript; charset=utf-8',body:await readFile(path.join(libraries,p.replace(/^\/libraries\//,'')))});}catch{return route.fulfill({status:404,body:''});}});
  await page.goto('http://deck.test/libraries/doc-present/dev-present.html');
  await page.waitForFunction(()=>window.player);await page.evaluate(()=>player.ready());
  // The same deck on a slow server whose group ids carry a scope-piece prefix.
  await page.evaluate(async({layout,start})=>{
   const state=FMRoofingPresentation.priceSample(FMRoofingPresentation.sampleState());
   state.groups.forEach(group=>{group.id='piece_1:'+group.id;});
   window.server=JSON.parse(JSON.stringify(state));window.seen=[];
   document.querySelector('#host').replaceChildren();
   window.slow=FMDocPresent.mount(document.querySelector('#host'),{document:layout,start:{page:start},live:{state,
    onInput:input=>new Promise(resolve=>setTimeout(()=>{seen.push(input.option);const group=server.groups.find(g=>g.id===input.group_id);group.options.forEach(o=>{o.selected=o.id===input.option;});resolve(JSON.parse(JSON.stringify(FMRoofingPresentation.priceSample(server))));},400))}});
   await slow.ready();
  },{layout:libraryDeck('roofing_itemized'),start:ITEMIZED('choose_underlayment')});
  const options=page.locator('.fmdoc-page[data-fmdp-on] [data-part-assembly="asm_underlayment"][data-part-role="option"]');
  const checked=()=>options.evaluateAll(list=>list.map(el=>el.getAttribute('aria-checked')).join());
  const started=await page.evaluate(()=>slow.state().totals.total_cents);
  await options.nth(1).click();
  // The price moves at once, long before the slow server answers.
  assert.equal(await page.evaluate(()=>slow.state().totals.total_cents),started+168000-143000);
  assert.equal(await page.evaluate(()=>seen.length),0,'nothing has come back from the server yet');
  await page.waitForTimeout(150);await options.nth(2).click();
  assert.equal(await page.evaluate(()=>slow.state().totals.total_cents),started+227000-143000);
  // The answer to the first click arrives while the second is still on its way: nothing flips back.
  for(const wait of [120,200,200]){await page.waitForTimeout(wait);assert.equal(await checked(),'false,false,true');}
  await page.waitForFunction(()=>seen.length===2);
  assert.equal(await checked(),'false,false,true');
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>slow.state().totals.total_cents),started+227000-143000,'the server agrees');
  // Details opens, and the option keeps its selected look.
  await page.locator('.fmdoc-page[data-fmdp-on] [data-part-assembly="asm_underlayment"][data-part-role="option.more"]').nth(1).click();
  assert.equal(await page.locator('.fmdoc-page[data-fmdp-on] [data-part-assembly="asm_underlayment_detail"][data-part-role="detail"]').getAttribute('data-part-open'),'');
  assert.match(await page.locator('.fmdoc-page[data-fmdp-on] [data-part-assembly="asm_underlayment_detail"][data-part-role="detail.title"]').innerText(),/FeltBuster/);
  assert.equal(await options.nth(1).evaluate(el=>getComputedStyle(el).outlineStyle),'solid','looking at an option does not change its outline');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('the Good / Better / Best deck compares three options in columns; picking one moves every price',async()=>{
 const M=require('../../libraries/doc-model/firstmate-doc-model.js');
 const P=require('../../libraries/doc-parts/firstmate-doc-parts.js');
 const doc=libraryDeck('roofing_options');
 assert.deepEqual(M.validateDocument(doc).errors,[]);
 assert.deepEqual(doc.pages.filter(page=>!page.popup).map(page=>page.id),['cover','about','found','built','compare','colors','addons','estimate','next','sign']);
 assert.deepEqual(libraryDeck('roofing_gutters').pages.filter(page=>!page.popup).map(page=>page.id),['cover','about','found','built','choose_gutter','choose_guard','addons','estimate','next','sign']);
 // The comparison is an assembly: its columns cannot lose a name or a price, and a review's Change leads to it.
 assert.equal(doc.assemblies.asm_packages.type,'option_compare');
 const price=M.assemblyParts(doc,'asm_packages').find(part=>part.role==='column.price');
 assert.equal(M.partRemovalBlock(doc,[price.node.id]).assembly,'asm_packages');
 assert.equal(P.pageForTarget(doc,{group:'piece_roof_replacement:roof_package'}),'compare');
 const browser=await launch();try{
  const page=await browser.newPage({viewport:{width:1280,height:720}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://deck.test/**',async route=>{const p=new URL(route.request().url()).pathname;
   if(p==='/v1/config-library/read/presentation_deck')return route.fulfill({contentType:'application/json',body:READ_DECKS});
   try{return route.fulfill({contentType:p.endsWith('.html')?'text/html; charset=utf-8':'application/javascript; charset=utf-8',body:await readFile(path.join(libraries,p.replace(/^\/libraries\//,'')))});}catch{return route.fulfill({status:404,body:''});}});
  await page.goto('http://deck.test/libraries/doc-present/dev-present.html?deck=options');
  await page.waitForFunction(()=>window.player);await page.evaluate(()=>player.ready());
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),OPTIONS('compare'));
  const columns=page.locator('.fmdoc-page[data-fmdp-on] [data-part-role="column"]:not([data-part-empty])');
  assert.equal(await columns.count(),3);
  const read=()=>page.evaluate(()=>Array.from(document.querySelectorAll('.fmdoc-page[data-fmdp-on] [data-part-role="column"]')).map(column=>{
   const part=role=>(column.querySelector(`[data-part-role="${role}"]`)?.textContent||'').trim();const box=column.getBoundingClientRect();
   return {title:part('column.title'),price:part('column.price'),deposit:part('column.deposit'),pick:part('column.pick.label'),selected:column.hasAttribute('data-part-selected'),
    features:Array.from(column.querySelectorAll('[data-part-role="column.feature.text"]:not([data-part-empty])')).map(el=>el.textContent.trim()),
    band:getComputedStyle(column.querySelector('[data-part-role="column.band"]')).backgroundColor,left:Math.round(box.left),width:Math.round(box.width),
    clipped:Array.from(column.querySelectorAll('[data-part-role="column.title"],[data-part-role="column.price"],[data-part-role="column.feature.text"]:not([data-part-empty])')).some(el=>{const run=el.querySelector('span')||el;return run.getBoundingClientRect().right>box.right+1;})};}));
  await page.waitForTimeout(600);
  let shown=await read();
  assert.deepEqual(shown.map(column=>[column.title,column.price,column.selected,column.pick]),[['Good','$20,310',false,'Choose Good'],['Better','$22,710',true,'✓ Selected'],['Best','$26,560',false,'Choose Best']]);
  assert.deepEqual(shown[2].features,['GAF Timberline UHDZ','GAF Tiger Paw','GAF WeatherWatch','Ridge vent and caps','New pipe boots']);
  assert.equal(new Set(shown.map(column=>column.band)).size,3,'each column has its own color');
  assert.ok(shown[0].left<shown[1].left&&shown[1].left<shown[2].left&&shown[2].left+shown[2].width-shown[0].left>1100,'the columns fill the slide side by side');
  assert.ok(shown.every(column=>!column.clipped&&/deposit at signing/.test(column.deposit)),'nothing is cut off and every column states its deposit');
  // Picking Best: the column takes the selection and the total follows on this slide and the next.
  await columns.nth(2).click();await page.waitForTimeout(700);
  shown=await read();
  assert.deepEqual(shown.map(column=>column.selected),[false,false,true]);
  assert.equal(shown[2].pick,'✓ Selected');
  assert.equal(await page.evaluate(()=>player.state().totals.total_cents),2656000);
  await page.evaluate(page=>player.goTo(page,'end',{animate:false}),OPTIONS('estimate'));await page.waitForTimeout(600);
  assert.equal((await page.locator('.fmdoc-page[data-fmdp-on] [data-part-assembly="asm_total"][data-part-role="value"]').textContent()).trim(),'$26,560');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
