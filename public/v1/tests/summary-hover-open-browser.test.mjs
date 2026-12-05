import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// GP-545: a summary hover opens at once at full size with one animation while it loads; the card fills in place.
const executablePath=process.env.CHROME_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe';
async function open(browser,{reducedMotion='no-preference'}={}){
 const page=await browser.newPage({viewport:{width:900,height:800},reducedMotion}),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('http://hover.test/**',async route=>{const url=new URL(route.request().url());if(url.pathname.startsWith('/libraries/'))return route.fulfill({contentType:url.pathname.endsWith('.json')?'application/json':'application/javascript; charset=utf-8',body:await readFile(new URL('../../'+url.pathname.slice(1),import.meta.url))});return route.fulfill({contentType:'text/html',body:'<body style="margin:0;font-family:Arial"><button id="a" data-fm-summary-type="summary.project" data-fm-summary-project="a">Maple</button> <button id="b" data-fm-summary-type="summary.project" data-fm-summary-project="b">Birch</button><p id="away" style="margin-top:600px">away</p></body>'});});
 await page.goto('http://hover.test/');
 await page.evaluate(()=>{window.__APP={userOrgId:'org'};window.release=[];window.Portal={modules:{request:{openProject(){}}}};window.PlatformAPI={media:{fileUrl:()=>'/cover.jpg'},publication:{resolveWidget:()=>new Promise(resolve=>release.push(()=>resolve({status:'ready',widget:{id:'project.summary',version:'1'}}))),read:async(_org,source)=>({status:'ready',value:source.provider==='priority-fields'?{items:[]}:{id:source.target.projectId,title:source.target.projectId==='a'?'Maple project':'Birch project',address:'10 Maple',primary_contact_name:'Jane',primary_contact_phone:'5551234567',primary_contact_email:'jane@example.test'}})}};});
 await page.addScriptTag({url:'/libraries/platform-widgets/runtime.js'});await page.evaluate(()=>FirstMateWidgets.ready);
 return {page,errors};
}
const box=page=>page.locator('[aria-label="Project preview"]');
test('summary hover opens at full size while loading and fills in without a snap',async()=>{
 const browser=await chromium.launch({headless:true,executablePath});try{
  const {page,errors}=await open(browser);
  await page.locator('#a').hover();await box(page).waitFor();
  const loading=await page.evaluate(()=>{const el=document.querySelector('[aria-label="Project preview"]');return {busy:el.getAttribute('aria-busy'),height:el.offsetHeight,skeleton:!!el.querySelector('.fm-summary-hover-skeleton'),animating:el.getAnimations().some(a=>a.playState==='running')};});
  assert.deepEqual({...loading,height:loading.height>=280},{busy:'true',height:true,skeleton:true,animating:true},'the box is drawn at full size and animates open before the widget resolves');
  // Moving to another card while loading leaves exactly one box, for the new card.
  await page.locator('#b').hover();await page.waitForFunction(()=>release.length===2);
  assert.equal(await box(page).count(),1);
  await page.evaluate(()=>release.forEach(go=>go()));
  await box(page).locator('.fm-project-summary-name').waitFor();
  assert.equal(await box(page).locator('.fm-project-summary-name').innerText(),'Birch project');
  const drawn=await page.evaluate(()=>{const el=document.querySelector('[aria-label="Project preview"]');return {busy:el.hasAttribute('aria-busy'),skeleton:!!el.querySelector('.fm-summary-hover-skeleton'),card:el.querySelector('.fm-project-summary').offsetHeight};});
  assert.equal(drawn.busy,false);assert.equal(drawn.skeleton,false);
  // The next open starts at the height the card had, so nothing changes size when it fills in.
  await page.mouse.move(10,700);await box(page).waitFor({state:'detached'});
  await page.locator('#a').hover();await box(page).waitFor();
  assert.ok(Math.abs(await page.evaluate(()=>document.querySelector('.fm-summary-hover-skeleton').offsetHeight)-drawn.card)<=2,'the skeleton opens at the remembered card height');
  await page.keyboard.press('Escape');await page.evaluate(()=>release.forEach(go=>go()));
  assert.equal(await box(page).count(),0,'closing while loading leaves nothing behind');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
test('summary hover does not animate with reduced motion',async()=>{
 const browser=await chromium.launch({headless:true,executablePath});try{
  const {page,errors}=await open(browser,{reducedMotion:'reduce'});
  await page.locator('#a').hover();await box(page).waitFor();
  assert.equal(await page.evaluate(()=>document.querySelector('[aria-label="Project preview"]').getAnimations().length),0);
  await page.evaluate(()=>release.forEach(go=>go()));await box(page).locator('.fm-project-summary-name').waitFor();
  assert.equal(await page.evaluate(()=>document.querySelector('[aria-label="Project preview"]').getAnimations({subtree:true}).length),0);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
