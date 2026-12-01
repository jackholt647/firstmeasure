// GP-430: a project window that does not finish opening reloads its own document until it does; it never tells the
// person to close it and try again. Only a project that is gone stops it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const read=p=>readFile(new URL('../../../'+p,import.meta.url),'utf8');
// The frame's request reaches the route a moment after the timer fires.
async function settled(loads,count){for(let i=0;i<100 && loads.length<count;i++)await new Promise(r=>setTimeout(r,20));await new Promise(r=>setTimeout(r,100));return loads.length;}
const scripts=await Promise.all(['window-manager.js','window-shell.js','project-windows.js'].map(file=>read('public/libraries/window-manager/'+file)));

async function harness(){
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,channel:process.env.CHROME_PATH ? undefined : 'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:433,height:870}});
  const loads=[];
  await page.route('https://retry.test/**',route=>{
    const url=new URL(route.request().url());
    if(url.searchParams.has('projectWindow'))loads.push(url.searchParams.get('projectWindow'));
    return route.fulfill({contentType:'text/html',body:'<main class="main"></main>'});
  });
  await page.clock.install();
  await page.goto('https://retry.test/');
  await page.evaluate(()=>{window.Portal={modules:{request:{openingHeader:()=>({title:'Project',identityHtml:'Project',pillsHtml:''})}}};});
  for(const content of scripts)await page.addScriptTag({content});
  await page.evaluate(()=>{window.record=FirstMateProjectWindows.open({id:'project_test'},{tab:'viewer'});});
  const status=()=>page.locator('.fm-project-window-loading [role=status]').textContent();
  // The frame (this page again) reports ready with an openProject the test controls.
  const childReady=openProject=>page.evaluate(body=>{
    const child=record.frame.contentWindow;
    child.eval('window.__open='+body);
    return FirstMateProjectWindows.ready(record.token,child,{openProject:(...args)=>child.__open(...args),close(){}});
  },openProject);
  return {browser,page,loads,status,childReady};
}

test('a window whose document never reports ready reloads it, with no close-and-retry message', async()=>{
  const {browser,page,loads,status}=await harness();
  try{
    await page.clock.runFor(1000);
    assert.equal(await settled(loads,1),1);
    await page.clock.runFor(31000);
    assert.equal(await settled(loads,2),2,'reloaded after 25 s');
    assert.equal(await status(),'Opening project…');
    await page.clock.runFor(41000);
    assert.equal(await settled(loads,3),3,'and again, later');
    assert.equal(await page.locator('.fm-project-window-loading.failed').count(),0);
    // Going back online retries at once.
    await page.clock.runFor(6000);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.clock.runFor(500);
    assert.equal(await settled(loads,4),4);
    assert.equal(new Set(loads).size,1,'the same window token each time');
  }finally{await browser.close();}
});

test('a project read that failed opens again by itself; a missing project says so and stops', async()=>{
  const {browser,page,loads,status,childReady}=await harness();
  try{
    await page.clock.runFor(1000);
    await childReady("()=>Promise.reject(Object.assign(new Error('network'),{code:'project_load_failed',cause:Object.assign(new Error('502'),{status:502})}))");
    await page.clock.runFor(100);
    assert.equal(await status(),'Opening project…');
    assert.equal(await page.locator('.fm-project-window-loading.failed').count(),0);
    await page.clock.runFor(2500);
    assert.equal(await settled(loads,2),2,'reloaded after the failed read');
    await page.clock.runFor(1000);
    await childReady("()=>Promise.resolve({ok:true})");
    await page.clock.runFor(100);
    assert.equal(await page.evaluate(()=>record.ready.then(value=>value?.ok)),true);
    await page.clock.runFor(120000);
    assert.equal(await settled(loads,3),2,'nothing reloads an opened window');
  }finally{await browser.close();}
  const second=await harness();
  try{
    await second.page.clock.runFor(1000);
    await second.childReady("()=>Promise.reject(Object.assign(new Error('This project could not be found.'),{code:'project_not_found'}))");
    await second.page.clock.runFor(100);
    assert.equal(await second.status(),'This project could not be found.');
    await second.page.clock.runFor(120000);
    assert.equal(await settled(second.loads,2),1);
  }finally{await second.browser.close();}
});

test('a refused project read (403) is not retried', async()=>{
  const {browser,page,loads,status,childReady}=await harness();
  try{
    await page.clock.runFor(1000);
    await childReady("()=>Promise.reject(Object.assign(new Error('This project could not be loaded. Nothing was changed.'),{code:'project_load_failed',cause:Object.assign(new Error('403'),{status:403})}))");
    await page.clock.runFor(120000);
    assert.equal(await settled(loads,2),1);
    assert.equal(await status(),'This project could not be loaded. Nothing was changed.');
  }finally{await browser.close();}
});
