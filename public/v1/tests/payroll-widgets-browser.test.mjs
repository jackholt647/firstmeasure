import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const TYPES={js:'application/javascript; charset=utf-8',json:'application/json',css:'text/css'};
test('payroll tab and agent widgets share native views, independent filters, typed actions and denial cleanup',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://widgets.test/**',async route=>{const p=new URL(route.request().url()).pathname;if(p.startsWith('/libraries/'))return route.fulfill({contentType:TYPES[p.split('.').at(-1)]||'application/octet-stream',body:await readFile(new URL('../../libraries/'+p.slice('/libraries/'.length),import.meta.url))});return route.fulfill({contentType:'text/html',body:'<style>body{font-family:Arial;margin:20px}#a,#b,#tab{height:650px;margin:12px 0}#a,#b{max-width:600px}</style><div id="a"></div><div id="b"></div><div id="tab"></div>'});});
  await page.goto('https://widgets.test/');await page.evaluate(()=>{
   window.__APP={userOrgId:'org',userId:'alice'};window.calls=[];window.reads=[];window.denied=false;window.confirm=()=>true;
   window.AppChrome={registerGroup:()=>{},resolve:(_a,v)=>v||'upcoming',header:o=>`<header><h2>${o.title}</h2>${o.tabs||''}${o.actions||''}</header>`,settingsModal:o=>{const el=document.createElement('div');el.className='fm-settings-modal';document.body.append(el);const inner=o.render(el);return {close(){inner?.destroy?.();el.remove();o.onClose?.();}};},tabs:(_a,view,attr)=>['upcoming','payees','timesheets','mine'].map(v=>`<button ${attr}="${v}">${v}</button>`).join(''),settings:()=>''};
   window.Portal={currentUser:{id:'alice',permissions:{'*':true},appEntitlements:[{id:'portal.crew_overview',allowed:true,option_values:{time_clock:true}}]}};
   window.FirstMatePayrollSettings={open:root=>{root.innerHTML='<p>Shared payroll settings</p>';return {destroy(){root.replaceChildren();}};}};window.FirstMatePayrollSettings.mount=window.FirstMatePayrollSettings.open;
   window.earnings=()=>[structuredClone(earning),...['Roof repair','Gutters','Siding','Skylight','Shed','Porch','Barn','Garage'].map((project_title,i)=>({...structuredClone(earning),id:'entry'+i,project_title,kind:'salary',payee:{...earning.payee,id:'bo',name:'Bo'}}))];
   window.earning={id:'entry',payee:{type:'organization_user',id:'alice',name:'Alice'},project_id:'p',project_title:'Roof',kind:'commission',state:'accrued',amount_cents:12345,remaining_cents:12345,currency:'USD',eligible_at:'2026-10-01'};
   window.dashboard={schedules:[],upcoming:[],history:[],diagnostics:[]};
   window.PlatformAPI={publication:{read:async(org,source)=>{reads.push(source);if(denied)return {status:'denied',message:'Access revoked'};return {status:'ready',value:source.export==='records'?earnings().filter(e=>!source.args?.kind||e.kind===source.args.kind):source.export==='my_earnings'||source.export==='earnings'?{earnings:[{subject:earning.payee,currency:'USD',totals:{projected_cents:100,owed_cents:12345,in_payroll_cents:0,paid_cents:500},projects:[{title:'Roof',currency:'USD',totals:{projected_cents:100,owed_cents:12345,paid_cents:500}}],payments:[]}],truncated:false}:source.export==='attention'?{total:2,counts:{unresolved:2},items:[]}:source.export==='directory'?{users:[],connections:[],groups:[]}:source.export==='timesheets'?{timesheets:[]}:source.export==='batches'?[]:source.export==='contractors'?{users:[],connections:[]}:dashboard};},invoke:async(org,action,target,input,options)=>{calls.push({org,action,target,input,options});if(denied)throw Error('Access revoked');return {receipt:{status:'succeeded'},value:action==='payroll.timesheets.list'?{timesheets:[],summary:{}}:action==='payroll.contractors.list'?{users:[],connections:[]}:action==='payroll.exports.catalog'||action==='payroll.artifacts.list'?[]:action==='payroll.schedule.create'?{id:'s',...input}:dashboard};}}};
  });
  for(const script of ['app-runtime/firstmate-embeddable-apps.js','platform-widgets/runtime.js','platform-widgets/payroll-widgets.js','payroll-api/payroll-api.js','apps/people/people-kit.js','apps/people/entity-modal.js','data-grid/data-grid.js','side-panel/side-panel.js','apps/payroll/core.js','apps/payroll/app.js'])await page.addScriptTag({url:'https://widgets.test/libraries/'+script});
  await page.evaluate(async()=>{await FirstMateWidgets.ready;window.a=FirstMateWidgets.mount(document.querySelector('#a'),{id:'payroll.upcoming',version:'1',target:{scope:'organization',organizationId:'org'},config:{from:'2026-10-01',through:'2026-10-10'}},{surface:'assistant'});window.b=FirstMateWidgets.mount(document.querySelector('#b'),{id:'payroll.upcoming',version:'1',target:{scope:'organization',organizationId:'org'},config:{from:'2026-11-01',through:'2026-11-10'}},{surface:'assistant'});await Promise.all([a.ready,b.ready]);window.tab=FirstMateEmbeddableApps.getApp('portal.payroll').mount({root:document.querySelector('#tab'),orgId:'org'});});
  // Each widget reads its own dates: the two pay run views ask for different months.
  await page.locator('#a .fmp-runs.in-widget').waitFor();await page.locator('#b .fmp-runs.in-widget').waitFor();
  await page.waitForFunction(()=>calls.some(c=>c.action==='payroll.dashboard.read'&&c.input.from==='2026-10-01'&&c.input.through==='2026-10-10')&&calls.some(c=>c.action==='payroll.dashboard.read'&&c.input.from==='2026-11-01'));
  // The widget is the same screen the tab shows, and no second header.
  assert.equal(await page.locator('#tab .fmp-runs').count(),1);assert.equal(await page.locator('#a header').count(),0);
  await page.evaluate(()=>PayrollAPI.schedules.create('org',{name:'Weekly',recurrence:{frequency:'weekly',weekday:5}}));const mutation=await page.evaluate(()=>calls.find(c=>c.action==='payroll.schedule.create'));assert.ok(mutation.options.idempotencyKey);assert.equal(mutation.target.scope,'organization');
  for(const [view,screen] of [['payees','people'],['timesheets','timesheets'],['mine','mine'],['upcoming','runs']]){await page.locator(`#tab [data-payroll-view="${view}"]`).click();await page.locator(`#tab .fmp-${screen}:not(.fmp-failed)`).waitFor();assert.equal(await page.locator('#tab [data-payroll-host]>.fmp').count(),1);}
  // Settings opens over the tab from the gear, and what needs a person is counted on its button.
  await page.locator('#tab [data-payroll-act="attention"] .fmp-count').getByText('2',{exact:true}).waitFor();
  await page.locator('#tab [data-payroll-act="settings"]').click();await page.locator('.fm-settings-modal').getByText('Shared payroll settings').waitFor();
  // Every other payroll widget id opens its own screen: saved dashboards and messages hold them.
  const every={review:'attention',timesheets:'timesheets',my_timesheets:'timesheets',payees:'people',history:'runs',exports:'export',approvals:'runs',mine:'mine',my_earnings:'mine',settings:'settings',commissions:'ledger',batch:'runs',earnings:'person'};
  for(const [id,screen] of Object.entries(every)){
   await page.evaluate(async id=>{b.destroy();window.b=FirstMateWidgets.mount(document.querySelector('#b'),{id:'payroll.'+id,version:'1',target:{scope:'organization',organizationId:'org'},config:id==='batch'?{batch_id:'run_1'}:id==='earnings'?{payee_id:'alice'}:{}},{surface:'dashboard'});await b.ready;},id);
   await page.locator(`#b .fmp.fmp-${screen}`).waitFor({timeout:5000}).catch(async()=>assert.fail(`payroll.${id}: ${await page.locator('#b').innerHTML()}`));
   assert.equal(await page.locator('#b .fmp-failed').count(),0,id);
  }
  // Their own timesheets need the time clock: without it the widget says so, and asks the server for nothing.
  await page.evaluate(async()=>{b.destroy();Portal.currentUser.appEntitlements=[];window.b=FirstMateWidgets.mount(document.querySelector('#b'),{id:'payroll.my_timesheets',version:'1',target:{scope:'organization',organizationId:'org'},config:{}},{surface:'dashboard'});await b.ready;});
  await page.locator('#b .fmp-state .fa-lock').waitFor({state:'attached'});assert.equal(await page.locator('#b [data-act]').count(),0);
  assert.ok(await page.evaluate(()=>reads.some(r=>r.export==='records'&&r.args?.kind==='commission')||calls.some(c=>c.input?.kind==='commission')));
  // One that names nothing says what it needs.
  for(const [id,words] of [['batch','Choose a batch_id'],['earnings','Choose a payee_id']]){await page.evaluate(async id=>{b.destroy();window.b=FirstMateWidgets.mount(document.querySelector('#b'),{id:'payroll.'+id,version:'1',target:{scope:'organization',organizationId:'org'},config:{}},{surface:'dashboard'});await b.ready;},id);await page.locator('#b').getByText(words).waitFor();}
  await page.evaluate(async()=>{b.destroy();window.b=FirstMateWidgets.mount(document.querySelector('#b'),{id:'payroll.ledger',version:'1',target:{scope:'organization',organizationId:'org'},config:{}},{surface:'assistant'});await b.ready;});
  await page.locator('#b').getByText('Alice',{exact:true}).waitFor();await page.locator('#b [data-search]').fill('not-found');await page.locator('#b').getByText('Nothing found',{exact:true}).waitFor();await page.locator('#b [data-search]').fill('');await page.locator('#b').getByText('Alice',{exact:true}).waitFor();
  await mkdir(new URL('../../../output/payroll-integration-20261006/',import.meta.url),{recursive:true});await page.screenshot({path:new URL('../../../output/payroll-integration-20261006/widgets-desktop.png',import.meta.url).pathname.replace(/^\/(\w:)/,'$1'),fullPage:true});
  await page.setViewportSize({width:390,height:900});await page.screenshot({path:new URL('../../../output/payroll-integration-20261006/widgets-mobile.png',import.meta.url).pathname.replace(/^\/(\w:)/,'$1'),fullPage:true});
  await page.evaluate(()=>{window.denied=true;window.dispatchEvent(new Event('fm:payroll:updated'));});await page.locator('#b').getByText('Access revoked').waitFor();assert.equal(await page.locator('#b').getByText('Alice',{exact:true}).count(),0);
  await page.evaluate(()=>{a.destroy();b.destroy();tab.destroy();});assert.equal(await page.locator('.fm-widget').count(),0);assert.equal(await page.locator('.fmp').count(),0);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
