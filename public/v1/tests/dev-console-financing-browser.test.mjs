import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
// The dev console's Financing section (libraries/dev-console/sections/financing.js): walks a project's loan through the
// steps a lender's notices would report. The simulator (POST /v1/financing/simulate) is a stand-in here.
const lib=file=>readFile(new URL('../../libraries/'+file,import.meta.url),'utf8');
const SHOTS=new URL('../../../output/finance-ui/',import.meta.url);
const OFFERS=[{id:'loan_a',provider:'Lender A',product:'Personal loan'},{id:'loan_b',provider:'Lender B',product:'Home equity'}];
const PROJECTS=[{id:'p1',title:'12 Oak Street'},{id:'p2',title:'9 Elm Road'}];
const AFTER={opened:'opened',applied:'applied',funded:'funded',reversed:'check'};

async function open(browser,{width=1280,active='',offers=OFFERS,projects=PROJECTS,on=true}={}){
 const page=await browser.newPage({viewport:{width,height:800}}),errors=[],sent=[],states=new Map();let refuse='';
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://fin.test/**',async route=>{
  const request=route.request(),url=new URL(request.url()),json=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
  if(url.pathname.startsWith('/libraries/'))return route.fulfill({contentType:url.pathname.endsWith('.css')?'text/css':'application/javascript',body:await lib(url.pathname.replace(/^\/libraries\//,''))});
  if(url.pathname==='/v1/signup-sandbox/development/console')return json({ok:true,sections:{financing:on}});
  if(url.pathname==='/v1/signup-sandbox/development/console/financing'){
   const project=url.searchParams.get('project_id')||'';
   return json({ok:true,offers,projects,records:offers.filter(o=>states.has(`${project}/${o.id}`)).map(o=>({id:`fin_${o.id}`,offer_id:o.id,product:o.product,state:states.get(`${project}/${o.id}`)}))});
  }
  if(url.pathname==='/v1/financing/simulate'){
   const body=request.postDataJSON();sent.push(body);
   if(refuse)return json({error:'financing_not_opened',message:refuse},409);
   states.set(`${body.project_id}/${body.offer_id}`,AFTER[body.step]);return json({ok:true,changed:true,financing:{}});
  }
  return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px Arial"><main>App</main>'});
 });
 await page.goto('http://fin.test/');
 await page.evaluate(async id=>{
  window.opened=[];window.updates=0;addEventListener('fm:payments:updated',()=>window.updates++);
  window.FirstMateProjectWindows={active:id?{projectId:id}:null,open:p=>window.opened.push(p)};
  await(await import('/libraries/dev-console/dev-console.js')).mount();
 },active);
 return {page,errors,sent,refuse:message=>{refuse=message;}};
}
const show=async page=>{await page.evaluate(()=>window.FirstMateDevConsole.open('financing'));await page.waitForSelector('[data-fin-step],.fm-dc-empty:not(:empty)');await page.waitForFunction(()=>!/Loading/.test(document.querySelector('.fm-dc-empty')?.textContent||''));};
const offered=page=>page.$$eval('[data-fin-step]:not([disabled])',all=>all.map(b=>b.dataset.finStep));

test('dev console financing: only the steps the loan can take, each sent for the chosen project and offer',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const {page,errors,sent,refuse}=await open(browser,{active:'p2'});
  await show(page);
  assert.equal(await page.$eval('[data-fin-pick=project]',s=>s.value),'p2','the project open on the page');
  assert.equal(await page.textContent('[data-fin-state]'),'Not opened');
  assert.deepEqual(await offered(page),['opened']);
  const step=async(id,then)=>{await page.click(`[data-fin-step=${id}]`);await page.waitForFunction(word=>document.querySelector('[data-fin-state]').textContent===word&&!document.querySelector('[data-fin-pick]').disabled,then);};
  await step('opened','Opened');assert.deepEqual(await offered(page),['applied','funded']);
  await step('applied','Applied');assert.deepEqual(await offered(page),['funded']);
  await step('funded','Funded');assert.deepEqual(await offered(page),['reversed']);
  await mkdir(SHOTS,{recursive:true});await page.screenshot({path:new URL('dev-console-financing.png',SHOTS).pathname});
  await step('reversed','To check');
  assert.deepEqual(sent,['opened','applied','funded','reversed'].map(s=>({project_id:'p2',offer_id:'loan_a',step:s})));
  assert.equal(await page.evaluate(()=>window.updates),4,'open money screens read again');
  // Another offer and another project have their own loan.
  await page.selectOption('[data-fin-pick=offer]','loan_b');
  assert.equal(await page.textContent('[data-fin-state]'),'Not opened');
  await page.selectOption('[data-fin-pick=project]','p1');
  await page.waitForFunction(()=>!document.querySelector('[data-fin-pick]').disabled);
  // A refusal is said in the section, and the steps can be pressed again.
  refuse('Simulate the opened step first.');
  await page.click('[data-fin-step=opened]');
  await page.waitForSelector('.fm-dc-warn:not([hidden])');
  assert.match(await page.textContent('.fm-dc-warn'),/Simulate the opened step first/);
  assert.deepEqual(await offered(page),['opened']);
  await page.click('[data-fin-open]');
  assert.deepEqual(await page.evaluate(()=>window.opened),['p1']);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('dev console financing: fits a phone, says what is missing, and is not there with financing off',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const phone=await open(browser,{width:390});await show(phone.page);
  assert.equal(await phone.page.$eval('[data-fin-pick=project]',s=>s.value),'p1','no project open: the first one');
  const over=await phone.page.$$eval('[data-fin-step],[data-fin-pick]',all=>all.filter(e=>{const r=e.getBoundingClientRect();return r.left<0||r.right>innerWidth;}).length);
  assert.equal(over,0);
  await phone.page.screenshot({path:new URL('dev-console-financing-phone.png',SHOTS).pathname});
  const none=await open(browser,{offers:[]});await show(none.page);
  assert.match(await none.page.textContent('.fm-dc-empty'),/no active financing offers/);
  const off=await open(browser,{on:false});
  assert.equal(await off.page.evaluate(async()=>{window.FirstMateDevConsole.open('financing');await new Promise(r=>setTimeout(r,300));return document.querySelectorAll('[data-fin-step]').length;}),0);
  assert.deepEqual([...phone.errors,...none.errors,...off.errors],[]);
 }finally{await browser.close();}
});
