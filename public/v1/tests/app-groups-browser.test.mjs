import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {openPortalTab,withBrowser} from '../../../tests/helpers/comms-kit-page.mjs';

test('app groups preserve access, defaults, standalone mounting, saved layouts and responsive headers',async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('http://app-groups.test/**',route=>route.fulfill({contentType:'text/html',body:'<style>body{margin:0;font:14px Arial}main{height:600px}</style><main></main>'}));
    await page.goto('http://app-groups.test/');
    await page.evaluate(()=>{
      window.__APP={userOrgId:'org-one'};
      window.Portal={currentUser:{permissions:{manage_company_settings:true},applicationAccess:{management:{enabled:true}}}};
      window.saved={};
      window.PlatformAPI={request:async(path,options)=>{if(options?.method==='PUT'){window.saved[path.split('/').at(-1)]=options.body;return {ok:true};}return {groups:window.saved};}};
    });
    for(const file of ['app-runtime/firstmate-embeddable-apps.js','app-runtime/app-chrome.js','app-runtime/app-slots.js'])await page.addScriptTag({content:await readFile(new URL('../../libraries/'+file,import.meta.url),'utf8')});
    await page.evaluate(async()=>{
      const runtime=window.FirstMateEmbeddableApps;
      runtime.registerApp({id:'portal.test',title:'Communications',surfaces:['portal_tab'],access:{permissionsAny:['manage_company_settings']},visible:true});
      window.AppChrome.registerGroup({id:'communications',parent:'portal.test',title:'Communications',default:'inbox',members:[{id:'inbox',title:'Inbox'},{id:'center',title:'Call center'}],mount:(id,context)=>{context.root.innerHTML=window.AppChrome.header({title:id==='center'?'Call center':'Inbox',icon:'fa-headset'});return {destroy(){context.root.innerHTML='';}};}});
      await window.AppChrome.load();
    });
    assert.deepEqual(await page.evaluate(()=>window.AppChrome.members('communications').map(m=>m.id)),['inbox','center']);
    assert.equal(await page.evaluate(()=>window.AppChrome.resolve('communications','invalid')),'inbox');
    assert.deepEqual(await page.evaluate(()=>window.AppChrome.members('communications',{permissions:{manage_company_settings:false}})),[]);
    assert.equal(await page.evaluate(()=>window.AppChrome.resolve('communications','inbox',{entitlements:{'portal.test.inbox':false}})),'center');
    await page.evaluate(()=>{document.querySelector('main').innerHTML=window.AppChrome.settings('communications');});
    await page.locator('[name=center]').selectOption('both');
    await page.locator('[name=default]').selectOption('center');
    await page.locator('[type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('[data-layout-status]').textContent.includes('saved'));
    assert.equal(await page.evaluate(()=>window.AppChrome.resolve('communications')),'center');
    assert.deepEqual(await page.evaluate(()=>window.FirstMateEmbeddableApps.listApps({surface:'portal_tab'}).map(m=>m.id)),['portal.test','portal.test.center']);
    // Saving a standalone-only organization removes the group without disabling the app.
    await page.locator('[name=center]').selectOption('standalone');
    await page.locator('[name=inbox]').selectOption('hidden');
    await page.locator('[name=default]').selectOption('');
    await page.locator('[type=submit]').click();
    await page.waitForFunction(()=>window.saved.communications.default==='');
    assert.deepEqual(await page.evaluate(()=>window.FirstMateEmbeddableApps.listApps({surface:'portal_tab'}).map(m=>m.id)),['portal.test.center']);
    await page.evaluate(async()=>{window.handle=await window.FirstMateEmbeddableApps.mount(document.querySelector('main'),'portal.test.center',{surface:'portal_tab'});});
    assert.equal(await page.locator('h1').textContent(),'Call center');
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    // Explicit parent denial cannot be bypassed by changing placement.
    assert.equal(await page.evaluate(()=>window.FirstMateEmbeddableApps.evaluateAccess('portal.test.center',{surface:'portal_tab',entitlements:{'portal.test':false}}).allowed),false);
    await page.evaluate(()=>{window.handle.destroy();window.__APP.userOrgId='org-two';window.saved={};return window.AppChrome.load();});
    assert.equal(await page.evaluate(()=>window.AppChrome.resolve('communications')),'inbox');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('Financials and Payroll render declared tabs and scope their actions',async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    // An app loads its own screens when they are first opened (FirstMateEmbeddableApps.ensureFiles).
    await page.route('http://app-groups.test/libraries/**',async route=>{const file=new URL(route.request().url()).pathname;await route.fulfill({contentType:file.endsWith('.css')?'text/css':file.endsWith('.json')?'application/json':'text/javascript',body:await readFile(new URL('../../'+file.slice(1),import.meta.url))}).catch(()=>route.abort());});
    await page.route('http://app-groups.test/',route=>route.fulfill({contentType:'text/html',body:'<style>body{margin:0;font:14px Arial}main{height:850px}</style><div id="mainPanels"></div><main></main>'}));
    await page.goto('http://app-groups.test/');
    await page.evaluate(()=>{
      window.__APP={userOrgId:'test',userId:'owner'};
      window.route={tab:'financials'};
      const handlers=[];
      window.Portal={currentUser:{permissions:{'*':true}},tabs:{},appFlags:{has:()=>true},capabilities:{current:()=>({effective_by_key:{'money.merchant_processing':true}})},navigation:{read:()=>window.route,registerSchema(){},registerHandler:(_id,handler)=>{handlers.push(handler);return ()=>{};},push:patch=>{window.route={...window.route,...patch};},navigate:patch=>{window.route={...window.route,...patch};handlers.forEach(h=>h.apply(window.route));}}};
      window.PlatformAPI={request:async()=>({groups:{}})};
      window.FinancialsAPI={projects:async()=>({projects:[],totals:{}}),cashFlow:async()=>({totals:{},series:[],transactions:{items:[]}})};
      window.FirstMatePayrollSettings={open:root=>{root.innerHTML='<p>Payroll settings content</p>';return {destroy(){}};}};window.FirstMatePayrollSettings.mount=window.FirstMatePayrollSettings.open;
    });
    const script=async file=>page.addScriptTag({content:await readFile(new URL('../../libraries/'+file,import.meta.url),'utf8')});
    await script('app-runtime/firstmate-embeddable-apps.js');await script('app-runtime/app-chrome.js');await script('app-runtime/app-slots.js');
    await page.evaluate(()=>{window.Portal.apps={registerPortalApp:def=>window.FirstMateEmbeddableApps.registerApp({...def,surfaces:['portal_tab'],mount:context=>def.mount(context.root,context)})};});
    for(const file of ['apps/financials/app.js','data-grid/data-grid.js','side-panel/side-panel.js','apps/payroll/core.js','apps/payroll/app.js'])await script(file);
    await page.waitForFunction(()=>window.FirstMateEmbeddableApps.getApp('portal.financials')&&window.FirstMateEmbeddableApps.getApp('portal.payroll'));
    const mount=async(id,params={})=>page.evaluate(async({id,params})=>{window.handle?.destroy();window.handle=await window.FirstMateEmbeddableApps.mount(document.querySelector('main'),id,{surface:'portal_tab',orgId:'test',permissions:{'*':true},params});}, {id,params});
    // The declared tabs, whichever of AppChrome's two rows draws them.
    const strip=()=>page.locator('[data-app-header] :is(.app-tabs,.app-tabstrip) button').evaluateAll(list=>list.map(b=>b.dataset.fnView));
    await mount('portal.financials');
    await page.waitForSelector('[data-fn-view=payouts]');
    assert.deepEqual(await strip(),['projects','cashflow','payouts','receipts','disputes']);
    assert.equal(await page.locator('[data-app-header] [data-fn-action=refresh]').count(),0);
    await mount('portal.payroll');
    // Payroll's tabs this person may open, in one header, with what the whole app offers at its end. Attention, approvals, history and
    // Export open inside Pay runs; Settings opens over the tab from the gear.
    assert.deepEqual(await page.locator('[data-app-header] .app-tabs button').evaluateAll(list=>list.map(b=>b.dataset.payrollView)),['upcoming','payees','timesheets','mine']);
    assert.equal(await page.locator('[data-app-header] h1').textContent(),'Payroll');
    assert.deepEqual(await page.locator('[data-app-header] [data-payroll-act]').evaluateAll(list=>list.map(b=>b.dataset.payrollAct)),['export','settings']);
    await page.locator('[data-payroll-act=settings]').click();
    assert.equal(await page.locator('.fm-settings-modal-body').textContent(),'Payroll settings content');
    await page.locator('[data-settings-modal-close]').click();
    assert.equal(await page.locator('[data-app-header] .app-tabs button').count(),4);
    await page.evaluate(async()=>{window.handle.destroy();window.handle=await window.FirstMateEmbeddableApps.mount(document.querySelector('main'),'portal.financials',{surface:'portal_tab',orgId:'test',permissions:{'*':true},entitlements:Object.fromEntries(['projects','cashflow','payouts','invoices','receipts','disputes'].map(id=>['portal.financials.'+id,false]))});});
    assert.match(await page.locator('main').textContent(),/No accessible apps/);
    await mount('portal.payroll');
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if(process.env.APP_GROUP_SCREENSHOT_DIR)await page.screenshot({path:process.env.APP_GROUP_SCREENSHOT_DIR+'/payroll-mobile.png'});
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

// GP-745: one header over the inbox, Call lists and Manager view. The Call center is not an app of its own any more.
test('Communications renders its declared tabs, and its layout is set in its settings',()=>withBrowser(async browser=>{
  const {page,errors,close}=await openPortalTab(browser,{manages:false});
  try{
    assert.equal(await page.getByRole('heading',{level:1}).textContent(),'Communications');
    const tabs=()=>page.locator('[data-comms-tab]').evaluateAll(list=>list.map(b=>b.dataset.commsTab));
    assert.deepEqual(await tabs(),['inbox','lists'],'Manager view is for people who supervise calls');
    assert.equal(await page.evaluate(()=>!!window.FirstMateEmbeddableApps.getApp('portal.chat.center')),false);
    await page.locator('[data-comms-tab=lists]').click();
    assert.equal(await page.locator('[data-comms-tab=lists]').getAttribute('aria-current'),'page');
    assert.equal(await page.evaluate(()=>window.__route.communicationsView),'lists');
    await page.waitForFunction(()=>!document.querySelector('.ck')?.checkVisibility());
    await page.locator('[data-comms-tab=inbox]').click();
    await page.waitForFunction(()=>document.querySelector('.ck').checkVisibility());
    assert.equal(await page.evaluate(()=>window.__route.communicationsView),undefined);
    // GP-623: the gear opens Communications settings in the shared settings window; App layout is one of its tabs.
    await page.getByRole('button',{name:'Communications settings'}).click();
    await page.locator('.fm-settings-modal [data-settings-modal-tab=layout]').click();
    assert.equal(await page.locator('.fm-settings-modal [data-app-layout=communications]').count(),1);
    await page.locator('[data-settings-modal-close]').click();
    // An older link to the Call center lands on Call lists.
    await page.evaluate(()=>window.Portal.navigation.go({tab:'chat.center',centerMode:'call'}));
    assert.deepEqual(await page.evaluate(()=>[window.__route.tab,window.__route.communicationsView,window.__route.centerMode]),['chat','lists',undefined]);
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(errors,[]);
  }finally{await close();}
}));

test('portal eager boot loads shared chrome before grouped apps',async()=>{
  const source=await readFile(new URL('../../portal/index.php',import.meta.url),'utf8');
  const chrome=source.indexOf('app-runtime/app-chrome.js');
  assert.ok(chrome>source.indexOf('app-runtime/firstmate-embeddable-apps.js'));
  for(const app of ['apps/chat/app.js','apps/financials/app.js','apps/payroll/app.js'])assert.ok(chrome<source.indexOf(app),app);
});
