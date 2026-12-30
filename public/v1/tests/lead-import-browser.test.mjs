import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const CHROME=process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe';
// lead-import.sources as the server answers it (leads/sources.ts), GP-585.
const SOURCES=[
 {id:'google_ads',title:'Google Ads',description:'Local Services leads and lead form leads from your Google ads.',icon:'fa-brands fa-google',color:'#1a73e8',setup:'google_ads',requires:[],ready:true,status:'available',items:[]},
 {id:'email_inbox',title:'Lead inbox',description:'A unique email address for this branch.',icon:'fa-solid fa-envelope-open-text',color:'#7a5af8',setup:'email_inbox',requires:[{key:'email.inbound_lead_import',label:'Email lead import',on:true}],ready:true,status:'connected',items:[{id:'inbox',name:'Lead inbox',status:'active',detail:'Imports every email sent to it'}]},
 {id:'angi',title:'Angi',description:'Angi and HomeAdvisor leads.',icon:'fa-solid fa-house-chimney',color:'#ff5a5f',setup:'connection',protocol:'any',prompt:'Help me connect Angi (HomeAdvisor) leads.',requires:[{key:'platform.connections',label:'Connections',on:false}],ready:false,status:'off',items:[]},
 {id:'webhook',title:'Webhook',description:'Any system that can send a lead to a web address.',icon:'fa-solid fa-code-branch',color:'#475467',setup:'connection',protocol:'webhook',prompt:'Help me set up a lead webhook.',requires:[{key:'platform.connections',label:'Connections',on:true}],ready:true,status:'connected',items:[{id:'lead-source',name:'Google leads',status:'active',detail:'Webhook'}]}
];

test('lead import is a grid of source tiles: sample data, turning a switch on in place, connections and deliveries (GP-585)',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}}),errors=[],reviews=[],calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  let ads={configured:{oauth:false,forms:true},samplesAllowed:true,connection:null};
  await page.route('http://leads.test/**',async route=>{
   const url=new URL(route.request().url()),method=route.request().method();let data;
   if(url.pathname.endsWith('/data/read'))data={status:'ready',value:{sources:SOURCES}};
   else if(url.pathname.endsWith('/google-ads')&&method==='GET')data=ads;
   else if(url.pathname.endsWith('/google-ads')&&method==='POST'){calls.push('connect:'+route.request().postDataJSON().mode);ads.connection={id:'google_ads',revision:1,mode:'sample',status:'active',signedIn:true,lsaEnabled:true,accessible:[{id:'1234567890',name:'Sample roofing company',manager:false}],accounts:[{customerId:'1234567890',name:'Sample roofing company'}],counts:{},feedback:{enabled:false},forms:{enabled:false,url:''}};data={connection:ads.connection};}
   else if(url.pathname.endsWith('/google-ads/poll')){calls.push('poll');ads.connection={...ads.connection,counts:{leads:3,recordings:2,skipped:1},lastPollAt:new Date().toISOString()};data={result:{counts:ads.connection.counts},connection:ads.connection};}
   else if(url.pathname.endsWith('/connections'))data={connections:[{id:'lead-source',name:'Google leads',leadSource:true,enabled:true}]};
   else if(url.pathname.endsWith('/connections/lead-source'))data={connection:{id:'lead-source',name:'Google leads',enabled:true,revision:1},definition:{name:'Google leads',operations:[],resources:[]},automations:[],uses:[],resources:[],runs:[],summary:null};
   else if(url.pathname.endsWith('/review')){reviews.push(route.request().postDataJSON());data={state:'dismissed'};}
   else if(url.pathname.endsWith('/deliveries'))data={items:url.searchParams.has('after')?[{id:'second',state:'rejected',source_id:'email:default',external_id:'second',updated_at:new Date().toISOString(),attempts:1}]:[{id:'first',state:reviews.length?'dismissed':'uncertain',source_id:'connection:lead-source:webhook',external_id:'lead-'+('x'.repeat(150)),project_id:'project-1',updated_at:new Date().toISOString(),attempts:2}],next:url.searchParams.has('after')?null:'cursor'};
   else return route.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><style>body{margin:0;font-size:18px}#root{height:100dvh}</style><main id="root"></main>'});
   await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.goto('http://leads.test/');
  await page.evaluate(()=>{window.updates=[];window.PlatformAPI={appFlags:{has:()=>false}};window.Portal={capabilities:{update:async values=>{window.updates.push(values);}}};window.FirstMateProjectWindows={open:project=>window.openedProject=project.id};});
  await page.addScriptTag({content:await readFile(new URL('../../libraries/apps/settings/connections.js',import.meta.url),'utf8')});
  await page.evaluate(async()=>{window.leadController=await window.FirstMateConnections.mountLeadSources(document.querySelector('#root'),{orgId:'org'});});
  // Connected sources first, then the ones to add; no assistant while Connections is off.
  assert.deepEqual(await page.locator('[data-ls-grid="mine"] [data-ls-source]').evaluateAll(n=>n.map(b=>b.dataset.lsSource)),['email_inbox','webhook']);
  assert.deepEqual(await page.locator('[data-ls-grid="add"] [data-ls-source]').evaluateAll(n=>n.map(b=>b.dataset.lsSource)),['google_ads','angi']);
  assert.equal(await page.locator('[data-chat]').count(),0);
  // One type scale: the page's larger inherited text never reaches the tiles.
  const sizes=await page.evaluate(()=>[...new Set([...document.querySelectorAll('.ls-tile-text strong')].map(n=>getComputedStyle(n).fontSize))]);assert.deepEqual(sizes,['14px']);
  // A delivery names the connection it came through.
  await page.getByText('Google leads',{exact:true}).first().waitFor();
  assert.equal(await page.locator('.ls-delivery strong').first().innerText(),'Google leads');

  // Google Ads opens its own connection panel (one header), with both kinds of lead in it.
  await page.locator('[data-ls-source=google_ads]').click();
  await page.getByRole('heading',{name:'Google Ads'}).waitFor();
  assert.equal(await page.locator('[data-ls-view=google_ads] h2:visible').count(),1,'the tile shows the panel, not a second header');
  const view=page.locator('[data-ls-view=google_ads]');
  await view.getByText(/isn't available on this server yet/).waitFor();
  assert.match(await view.innerText(),/Local Services[\s\S]*Lead forms/i);
  assert.equal(await page.getByRole('button',{name:'Turn on lead forms only'}).count(),1);
  await page.getByRole('button',{name:'Try a sample account'}).click();
  await page.getByText(/3 sample leads imported/).waitFor();
  assert.deepEqual(calls,['connect:sample','poll']);
  assert.equal(await page.getByRole('button',{name:'Try a sample account'}).count(),0,'one sample account: the button goes once it exists');
  assert.match(await view.innerText(),/Sample roofing company[\s\S]*3 leads, 2 call recordings/);
  await page.getByRole('button',{name:'← All sources'}).click();

  await page.locator('[data-ls-source=angi]').click();
  assert.match(await page.locator('.ls-enable').innerText(),/Needs Connections, which is off/);
  await page.getByRole('button',{name:'Turn on Connections'}).click();
  await page.waitForFunction(()=>window.updates.length===1);
  assert.deepEqual(await page.evaluate(()=>window.updates[0]),{'platform.connections':true});
  await page.getByRole('button',{name:'← All sources'}).click();

  await page.locator('[data-ls-source=webhook]').click();
  assert.match(await page.locator('[data-ls-view=webhook]').innerText(),/Google leads[\s\S]*Importing/);
  assert.equal(await page.getByRole('button',{name:'Add another with the assistant'}).isDisabled(),true,'no assistant here, so nothing pretends to set it up');
  await page.getByRole('button',{name:'← All sources'}).click();

  await page.getByRole('button',{name:'Open project'}).click();assert.equal(await page.evaluate(()=>window.openedProject),'project-1');
  await page.getByRole('button',{name:'Load more'}).click();await page.getByText('rejected',{exact:true}).waitFor();
  assert.equal(await page.locator('.ls-delivery strong').nth(1).innerText(),'Lead inbox');
  await page.getByRole('button',{name:'Review',exact:true}).click();
  await page.getByLabel('Outcome').selectOption('dismissed');await page.getByLabel('Review note').fill('Checked the retained project; discard this delivery.');
  await page.getByRole('button',{name:'Save review'}).click();await page.getByText('dismissed',{exact:true}).waitFor();
  assert.equal(reviews[0].decision,'dismissed');
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no horizontal overflow');
  await page.evaluate(()=>window.leadController?.destroy());
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});


test('lead workspace fits the settings shell with the real shared assistant',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1360,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const companySource=await readFile(new URL('../../libraries/apps/settings/company.js',import.meta.url),'utf8');
  const companyCss=companySource.match(/injectCSS\('company_settings', `([\s\S]*?)`\);/)[1];
  const kitCss=await readFile(new URL('../../libraries/settings-kit/kit.css',import.meta.url),'utf8');
  const inboxTemplate=companySource.slice(companySource.indexOf('panelEmail.innerHTML = `',companySource.indexOf('const renderEmail = ()'))).split('`;')[0].replace('panelEmail.innerHTML = `','');
  const inboxHtml=Function('flags','email','leadSettings','escapeHtml','globalThis','return `'+inboxTemplate+'`;')({email:true},'leads+example-branch@inbound.1m8.ai',{enabled:true},value=>String(value),{});
  await page.route('http://lead-layout.test/**',async route=>{
   const p=new URL(route.request().url()).pathname;
   if(p==='/fonts.css'||p.startsWith('/fonts/')||p.startsWith('/images/'))return route.fulfill({contentType:p.endsWith('.css')?'text/css':p.endsWith('.png')?'image/png':'application/octet-stream',body:await readFile(new URL('../../'+p.slice(1),import.meta.url))});
   if(p.startsWith('/libraries/'))return route.fulfill({contentType:p.endsWith('.svg')?'image/svg+xml':'application/javascript',body:await readFile(new URL('../../libraries/'+p.slice(11),import.meta.url),'utf8')});
   if(p.startsWith('/v1/'))return route.fulfill({contentType:'application/json',body:JSON.stringify(p.endsWith('/conversation')?{thread:{id:'lead-thread',subject_id:'connection:setup'}}:p.endsWith('/data/read')?{status:'ready',value:{sources:SOURCES}}:p.endsWith('/connections')?{connections:[]}:{items:[],next:null})});
   return route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><link rel="stylesheet" href="/fonts.css"><style>body{margin:0;height:100dvh;font:14px Poppins,system-ui;--primary:#d93025;--primary-readable:#d93025}${kitCss}${companyCss}.cs-layout{display:block!important}.cs-main{height:100%}@media(max-width:820px){#tab_company_settings{box-sizing:border-box;padding:12px}}</style><main id="tab_company_settings" data-cs-tab="lead_import"><div class="cs-wrap" data-fill><div class="cs-layout"><div class="cs-main"><div class="cs-card"><section id="csPaneLeadImport" class="cs-pane active"><div id="liPanelEmail" class="li-panel active">${inboxHtml}</div></div></section></div></div></div></div></main>`});
  });
  await page.goto('http://lead-layout.test/');
  await page.evaluate(()=>{window.__APP={userOrgId:'org'};window.Portal={};window.PlatformAPI={appFlags:{has:()=>true}};window.AssistantAPI={thread:async()=>({thread:{id:'lead-thread',subject_id:'connection:setup'},messages:[]})};});
  for(const name of ['window-manager/window-manager.js','platform-assistant/platform-assistant.js','platform-ui/platform-ui.js','apps/settings/connections.js'])await page.addScriptTag({url:'/libraries/'+name});
  await page.evaluate(async()=>{window.controller=await FirstMateConnections.mountLeadSources(document.querySelector('[data-lead-sources-panel]'),{orgId:'org',inboxElement:document.querySelector('#liPanelEmail>.cs-row')});});
  await page.locator('.ic-chat [data-fma=input]').waitFor();
  await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(350);
  await page.evaluate(async()=>{const reference=document.createElement('div');reference.id='reference-assistant';reference.style='position:absolute;left:-2000px;width:600px;height:800px';document.body.append(reference);window.referenceAssistant=PlatformAssistant.mountSurface(reference,{orgId:'org',loadContext:async()=>({main_thread:{id:'reference'},threads:[{id:'reference'}],agents:[],dashboard:[]})});await window.referenceAssistant.ready;});
  const appearance=await page.evaluate(()=>{const props=['borderRadius','padding','width','height','fontSize','fontWeight','borderWidth','backgroundColor','textAlign','flexDirection'];return ['.fma-icon-btn','.fma-compose-icon','.fma-send','[data-fma=input]','.fma-welcome','.fma-suggests'].map(selector=>{const actual=getComputedStyle(document.querySelector('.ic-chat '+selector)),expected=getComputedStyle(document.querySelector('#reference-assistant '+selector));return {selector,actual:Object.fromEntries(props.filter(p=>p!=='width'&&p!=='height').map(p=>[p,actual[p]])),expected:Object.fromEntries(props.filter(p=>p!=='width'&&p!=='height').map(p=>[p,expected[p]]))};});});
  for(const row of appearance)assert.deepEqual(row.actual,row.expected,'native assistant appearance: '+row.selector);
  await page.evaluate(()=>{window.referenceAssistant.destroy();document.querySelector('#reference-assistant').remove();});
  assert.equal(await page.locator('#liPanelEmail>.cs-row').count(),0,'the inbox address is the Lead inbox tile\'s own');
  const geometry=await page.evaluate(()=>{const root=document.querySelector('.il-root').getBoundingClientRect(),chat=document.querySelector('.ic-chat').getBoundingClientRect(),input=document.querySelector('[data-fma=input]').getBoundingClientRect();document.querySelector('.il-main').insertAdjacentHTML('beforeend','<div style="height:1500px">Additional deliveries</div>');document.querySelector('.il-main').scrollTop=300;return {root,chat,input,after:document.querySelector('.ic-chat').getBoundingClientRect(),bodyScroll:document.scrollingElement.scrollTop};});
  assert.equal(geometry.chat.top,geometry.root.top);assert.ok(Math.abs(geometry.chat.bottom-900)<2);assert.ok(geometry.input.bottom<=geometry.chat.bottom);assert.equal(geometry.after.top,geometry.chat.top);assert.equal(geometry.bodyScroll,0);
  await page.evaluate(()=>{document.querySelector('.il-main').lastElementChild.remove();document.querySelector('.il-main').scrollTop=0;});
  await page.screenshot({path:'../../output/lead-ui-css-20261006/screenshots/real-assistant-desktop.png'});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:'../../output/lead-ui-css-20261006/screenshots/real-inbox-mobile.png'});
  await page.getByRole('button',{name:'Assistant',exact:true}).click();await page.screenshot({path:'../../output/lead-ui-css-20261006/screenshots/real-assistant-mobile.png'});
  assert.ok(await page.locator('.ic-chat [data-fma=input]').isVisible());assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.evaluate(()=>document.querySelector('#csPaneLeadImport').classList.remove('active'));assert.equal(await page.locator('#csPaneLeadImport').isVisible(),false,'leaving Lead Import hides its workspace');
  await page.evaluate(()=>window.controller.destroy());assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
