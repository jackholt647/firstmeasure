// The financing part of a homeowner's portal (docs/architecture/financing.md, GP-766): the offers before a loan; how
// far a loan got, "My loan came through", paying what is owed and being charged once it is funded after they agreed.
// The real portal page and payment form; the server is stood in for and no lender or processor is reached.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const pub=new URL('../../',import.meta.url);
const chrome=process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe';
const shots=process.env.SHOTS||'';
let browser;
before(async()=>{browser=await chromium.launch({executablePath:chrome});});
after(async()=>{await browser?.close();});

const DISCLOSURES=['Lender Co (NMLS #1) is not a lender. All loans are made by regulated financial institutions.','Home Lender (NMLS #2). Equal Housing Opportunity.'];
const OFFERS={headline:'Financing available',body:'See financing options for your project.',cta:'See financing options',url:'https://cp.test/v1/financing/org1?from=portal&ref=p1.sig',disclosures:DISCLOSURES,records:[],autopay:null};
const LOAN={id:'fin1',offer_id:'lender_personal',provider:'Lender Co',product:'Personal loan',type:'personal_loan',state:'opened',opened_at:'2026-12-02T15:00:00Z',applied_at:'',funded_at:''};
const APPLIED={...LOAN,state:'applied',applied_at:'2026-12-05T15:00:00Z'};
const FUNDED={...APPLIED,state:'funded',funded_at:'2026-12-12T15:00:00Z'};
const AUTOPAY={offered:true,days:3,consent:'Acme Roofing may charge what I owe, up to {{limit}} in all, starting 3 days after my loan is funded.',owed_cents:1250000,methods:[{id:'pm1',label:'Visa ending 4242',type:'card'}],authorization:null,tokenization:{mode:'mock'},rails:{card:true,bank:true}};
const AGREED={record_id:'fin1',status:'waiting',method_label:'Visa ending 4242',limit_cents:1250000,charged_cents:0,days:3,starts_at:'',authorized_at:'2026-12-06T15:00:00Z'};
const SDK='https://forward.example.test/sdk.js';
const invoice=(token,cents,extra={})=>({kind:'obligation',id:`ob-${token}`,document_token:token,title:'Final payment',amount_cents:cents,amount_remaining_cents:cents,status:'due',...extra});

function payload(financing,{payments=[],access={mode:'owner',can_pay:true},preview=false,online=true,projects=[]}={}){
  const project={id:'p1',title:'Pat Lee',name:'Pat Lee',project_title:'Pat Lee',address:'1 Main St, Springfield'};
  const customer={name:'Pat Lee',email:'pat@example.test',phone:''};
  return {preview,access,online_payments:online,
    organization:{id:'org1',name:'Acme Roofing',branding:{colors:{primary:'#1f5f99'}}},
    portal:{id:'cp1',customer,active_project_id:'p1'},project,media:[],
    resources:{documents:[{id:'d1',public_token:'tok-1',title:'Final invoice',document_type:'invoice',status:'sent',presentation:{mode:'document'}}],payments},
    tabs:[{id:'summary',label:'Summary'},{id:'documents',label:'Documents'},{id:'payments',label:'Payments'}],
    contact_portal:{customer,active_project_id:'p1',projects},financing};
}

async function open(financing,options={},viewport={width:1280,height:900}){
  const context=await browser.newContext({viewport,hasTouch:viewport.width<600,reducedMotion:options.reduced?'reduce':'no-preference'});
  context.setDefaultTimeout(5000);
  const page=await context.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const boot=`window.__CUSTOMER_PORTAL={id:'cp1',preview:${options.preview===true}};
    window.server=${JSON.stringify(payload(financing,options))};window.calls=[];
    const copy=v=>JSON.parse(JSON.stringify(v)),fin=()=>window.server.financing;
    const call=(name,body,answer)=>{window.calls.push([name,body]);return new Promise((done,fail)=>setTimeout(()=>window.fails?fail(new Error(window.fails)):done(copy(answer())),window.slow||0));};
    window.PlatformAPI={customerPortals:{
      publicGet:async()=>{window.reads=(window.reads||0)+1;return copy(window.server);},publicTrack:async()=>({}),
      publicFinancingStep:(id,body)=>call('step',body,()=>{fin().records=fin().records.map(r=>r.id===body.record_id?{...r,state:'funded',funded_at:'2026-12-12T15:00:00Z'}:r);return {ok:true,records:fin().records};}),
      publicFinancingMethodIntent:(id,body)=>call('intent',{type:body.type,card:!!body.card},()=>({intent:{id:'pmi_1',client_secret:'secret_1'},payment_method:{id:'pm_new',type:body.type,label:'Visa ending 1111',last4:'1111'}})),
      publicFinancingAutopay:(id,body)=>call('autopay',body,()=>{fin().autopay.authorization={...${JSON.stringify(AGREED)},limit_cents:body.limit_cents};return {ok:true,autopay:fin().autopay};}),
      publicFinancingAutopayOff:()=>call('off',null,()=>{fin().autopay.authorization=null;return {ok:true,autopay:fin().autopay};})
    }};
    window.DocumentsAPI={public:{workflow:async()=>({}),pdfUrl:token=>'/pdf/'+token+'.pdf'}};`;
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.href===SDK)return route.fulfill({contentType:'application/javascript',body:`window.Forward={createCardElement:async()=>{await new Promise(done=>setTimeout(done,window.sdkSlow||0));return{mount(at,o){window.mounts=(window.mounts||0)+1;document.querySelector(at).innerHTML='<b data-secure>secure entry</b>';o.onReady(()=>o.onSuccess({token:'pm_new'}));return()=>{window.unmounts=(window.unmounts||0)+1;};}};}};`});
    if(url.host!=='cp.test')return shots&&url.host==='cdnjs.cloudflare.com'?route.continue():route.abort();
    const file=url.pathname.match(/^\/(customer_portal|libraries)\/[\w./-]+\.(js|css)$/);
    if(file)return route.fulfill({contentType:file[2]==='css'?'text/css':'application/javascript; charset=utf-8',body:await readFile(new URL(url.pathname.slice(1),pub))});
    if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">${shots?'<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">':''}<link rel="stylesheet" href="/customer_portal/customer_portal.css"><script>${boot}</script><script defer src="/libraries/payment-intake/payment-intake.js"></script><script defer src="/customer_portal/customer_portal.js"></script></head><body><main id="customerPortalApp" class="cp-shell"></main><script src="/customer_portal/boot.js"></script></body></html>`});
    if(url.pathname.startsWith('/v1/financing/'))return route.fulfill({contentType:'text/html',body:'<h1>Financing</h1>'});
    return route.fulfill({status:404,body:''});
  });
  await page.goto('https://cp.test/');
  const card=page.locator('[data-cp-financing]');
  await card.waitFor();
  const seen=async()=>(await card.innerText()).replace(/\s+/g,' ').trim();
  const at=()=>card.locator('[aria-current="step"] strong').innerText();
  const calls=()=>page.evaluate(()=>window.calls);
  const shot=async name=>{if(shots){await page.waitForTimeout(400);await card.screenshot({path:`${shots}/card-${name}-${viewport.width}.png`});}};
  const over=()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  return {page,card,seen,at,calls,errors,shot,over,close:async()=>{assert.deepEqual(errors,[]);await context.close();}};
}
const visibleDisclosures=async(card)=>{for(const text of DISCLOSURES)assert.ok(await card.getByText(text,{exact:true}).isVisible(),text);};

test('before a loan: the offers, one button to the financing page and every disclosure',async()=>{
  const {card,seen,shot,close}=await open(OFFERS);
  const link=card.getByRole('link',{name:'See financing options'});
  assert.equal(await link.getAttribute('href'),OFFERS.url);
  assert.match(await seen(),/^Financing available See financing options for your project\./);
  assert.equal(await card.getByRole('button').count(),0);
  await visibleDisclosures(card);await shot('offers');await close();
});

test('how far the loan got, and the offers still a click away',async()=>{
  for(const [record,step,name] of [[LOAN,'Opened','opened'],[APPLIED,'Applied','applied'],[{...APPLIED,state:'check'},'Applied','check']]){
    const {card,at,shot,close}=await open({...OFFERS,records:[record]});
    assert.equal(await at(),step);
    assert.deepEqual(await card.getByRole('list',{name:'Your loan'}).locator('li').allInnerTexts().then(all=>all.map(text=>text.split('\n')[0])),['Opened','Applied','Funded']);
    assert.ok(await card.getByRole('button',{name:'My loan came through'}).isVisible());
    assert.equal(await card.getByRole('button',{name:'Pay now'}).count(),0);
    assert.equal(await card.getByRole('link',{name:'See financing options'}).count(),1);
    await visibleDisclosures(card);await shot(name);await close();
  }
});

test('"My loan came through" is asked once more, moves to Funded where it is and pays what is owed',async()=>{
  const {page,card,seen,at,calls,shot,close}=await open({...OFFERS,records:[APPLIED]},{payments:[invoice('tok-1',1250000)]});
  await card.evaluate(el=>{el.dataset.same='yes';});
  const came=card.getByRole('button',{name:'My loan came through'});
  await came.focus();await page.keyboard.press('Enter');
  const yes=card.getByRole('button',{name:'Yes'});
  await yes.waitFor();await shot('asking');
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Yes','the keyboard is carried along');
  assert.deepEqual(await calls(),[]);
  await card.getByRole('button',{name:'Not yet'}).click();
  await came.waitFor();assert.deepEqual(await calls(),[]);
  await came.click();await yes.click();
  // Part of the way open: it moves, it doesn't jump.
  await page.waitForFunction(()=>{const o=Number(getComputedStyle(document.querySelector('[data-fin="pay"]')).opacity);return o>0&&o<1;},null,{polling:'raf',timeout:3000});
  await card.getByRole('button',{name:'Pay now'}).waitFor();
  assert.deepEqual(await calls(),[['step',{record_id:'fin1',step:'funded'}]]);
  assert.equal(await at(),'Funded');assert.match(await seen(),/\$12,500\.00/);
  assert.equal(await card.getAttribute('data-same'),'yes','the same card, changed in place');
  await shot('funded');
  await card.getByRole('button',{name:'Pay now'}).click();
  await page.locator('.cp-documents-panel').waitFor();
  await close();
});

test('funded with nothing to pay yet says the invoice will show; once paid it says nothing',async()=>{
  const one=await open({...OFFERS,records:[FUNDED]});
  assert.match(await one.seen(),/Your invoice from Acme Roofing will show here\./);
  assert.equal(await one.card.getByRole('button',{name:'Pay now'}).count(),0);
  await one.shot('funded-no-invoice');await one.close();
  const paid=await open({...OFFERS,records:[FUNDED],autopay:AUTOPAY},{payments:[{kind:'payment',id:'pay1',amount_cents:1250000,status:'succeeded',paid_at:'2026-12-14T15:00:00Z'}]});
  assert.doesNotMatch(await paid.seen(),/invoice from|Pay automatically|Pay now/);
  await paid.shot('paid');await paid.close();
});

test('a company that takes no payments online: what is owed, and who to ask',async()=>{
  const {card,seen,close}=await open({...OFFERS,records:[FUNDED],autopay:AUTOPAY},{payments:[invoice('tok-1',1250000)],online:false});
  assert.match(await seen(),/\$12,500\.00 Contact Acme Roofing to pay/);
  assert.equal(await card.getByRole('button',{name:/Pay/}).count(),0);
  await close();
});

test('several things owed are paid from the Payments tab',async()=>{
  const {page,card,seen,close}=await open({...OFFERS,records:[FUNDED]},{payments:[invoice('tok-1',100000),invoice('tok-2',90000,{amount_remaining_cents:50000})]});
  assert.match(await seen(),/\$1,500\.00/,'what is left of each, not its full amount');
  await card.getByRole('button',{name:'Pay now'}).click();
  assert.ok(await page.locator('.cp-tabs-list button.active',{hasText:'Payments'}).count());
  await close();
});

test('a guest, a preview and another project see the offers and nothing of a loan',async()=>{
  const loan={...OFFERS,records:[FUNDED],autopay:AUTOPAY};
  const guest=await open(loan,{access:{mode:'guest',can_pay:false},payments:[invoice('tok-1',1250000)]});
  assert.doesNotMatch(await guest.seen(),/Your loan|Funded|Pay/);
  assert.match(await guest.seen(),/Financing available/);await guest.close();
  // The homeowner's other project: its own next steps, and no loan of the first one.
  const project=id=>({project:{id,title:id==='p1'?'Roof':'Gutters',address:'1 Main St'},portal:{},media:[],resources:{documents:[],payments:[invoice(`tok-${id}`,1250000)]}});
  const other=await open(loan,{projects:[project('p1'),project('p2')]});
  assert.match(await other.seen(),/Your loan.*\$12,500\.00/);
  await other.page.locator('[data-project-switch-toggle]').first().click();
  await other.page.locator('[data-project-tab="p2"]').first().click();
  await other.page.getByText('Financing available').waitFor();
  assert.doesNotMatch(await other.seen(),/Your loan|Funded|Pay/);
  assert.equal(await other.card.getByRole('link',{name:'See financing options'}).getAttribute('href'),'https://cp.test/v1/financing/org1?from=portal','no reference to a project it is not about');
  await other.page.locator('[data-project-switch-toggle]').first().click();
  await other.page.locator('[data-project-tab="p1"]').first().click();
  await other.page.getByText('Your loan',{exact:true}).waitFor();
  await other.close();
});

test('charged by itself after funding: agreed to with a limit, then turned off',async()=>{
  const {page,card,seen,calls,shot,close}=await open({...OFFERS,records:[APPLIED],autopay:AUTOPAY});
  await card.getByRole('button',{name:'Pay automatically'}).click();
  const form=page.locator('.fmpi-modal');await form.waitFor();
  assert.match(await form.innerText(),/Nothing is charged now\./);
  const agree=form.locator('[data-fmpi-agree]');
  assert.ok(await form.getByRole('checkbox',{name:/may charge what I owe, up to \$12,500\.00 in all/}).isVisible());
  assert.equal(await agree.isChecked(),false);
  if(shots)await page.screenshot({path:`${shots}/autopay-form-1280.png`});
  await form.getByText('Visa ending 4242').first().click();
  const submit=form.locator('[data-fmpi-submit]');
  assert.equal(await submit.isDisabled(),true,'not before they agree');
  await agree.check();
  await form.locator('[data-fmpi-custom-amount]').fill('9000');
  assert.equal(await agree.isChecked(),false,'another amount is agreed to again');
  assert.equal(await submit.isDisabled(),true);
  await form.getByRole('checkbox',{name:/up to \$9,000\.00 in all/}).check();
  await submit.click();
  await page.getByText('Automatic payment is on').waitFor();
  assert.deepEqual(await calls(),[['autopay',{record_id:'fin1',saved_method_id:'pm1',limit_cents:900000,agreed:true}]]);
  await page.keyboard.press('Escape');
  if(await form.count())await form.locator('[data-fmpi-close],button').last().click();
  assert.match(await seen(),/Visa ending 4242 is charged 3 days after your loan is funded, up to \$9,000\.00\./);
  await card.getByRole('button',{name:'Pay automatically'}).waitFor({state:'hidden'});
  await shot('autopay-waiting');
  await card.getByRole('button',{name:'Turn off'}).click();
  await card.getByRole('button',{name:'Pay automatically'}).waitFor();
  assert.equal((await calls()).at(-1)[0],'off');
  await close();
});

test('a new card: the secure entry opens only while they agree, and what is sent names it',async()=>{
  const {page,card,calls,close}=await open({...OFFERS,records:[FUNDED],autopay:{...AUTOPAY,methods:[],tokenization:{mode:'forward',sdk_url:SDK,public_key:'pk_1'}}},{payments:[invoice('tok-1',1250000)]});
  await card.getByRole('button',{name:'Pay automatically'}).click();
  const form=page.locator('.fmpi-modal'),agree=form.locator('[data-fmpi-agree]'),secure=form.locator('[data-secure]');
  await form.locator('[data-fmpi-method="card"]').click();
  await form.locator('[data-fmpi-awaiting-agreement]').waitFor();
  await page.waitForTimeout(150);
  assert.deepEqual(await calls(),[],'no entry is asked for before they agree');
  await agree.check();await secure.waitFor();
  assert.equal((await calls())[0][1].type,'card');
  await agree.uncheck();await secure.waitFor({state:'detached'});
  assert.equal(await form.locator('[data-fmpi-submit]').isDisabled(),true);
  // Taken back while the entry was still opening: it stays shut.
  await page.evaluate(()=>{window.sdkSlow=250;window.mounts=0;});
  await agree.check();await page.waitForTimeout(80);await agree.uncheck();await page.waitForTimeout(400);
  assert.equal(await page.evaluate(()=>window.mounts),0);assert.equal(await secure.count(),0);
  await form.locator('[data-fmpi-awaiting-agreement]').waitFor();
  await page.evaluate(()=>{window.sdkSlow=0;});
  await agree.check();await secure.waitFor();
  await form.locator('[data-fmpi-submit]').click();
  await page.getByText('Automatic payment is on').waitFor();
  assert.deepEqual((await calls()).at(-1),['autopay',{record_id:'fin1',payment_method_id:'pm_new',limit_cents:1250000,agreed:true}]);
  await close();
});

test('what an automatic payment says in each state',async()=>{
  const say=async(authorization,record=FUNDED)=>{const p=await open({...OFFERS,records:[record],autopay:{...AUTOPAY,authorization:{...AGREED,...authorization}}},{payments:[invoice('tok-1',1250000)]});const text=await p.seen();await p.shot(`autopay-${authorization.status}`);await p.close();return text;};
  assert.match(await say({status:'active',starts_at:'2026-12-15T15:00:00Z'}),/Visa ending 4242 is charged on Dec 15, 2026, up to \$12,500\.00\./);
  assert.match(await say({status:'paused'}),/could not be charged, so automatic payment stopped\./);
  assert.match(await say({status:'check'},{...APPLIED,state:'check'}),/Nothing is charged until your lender confirms your loan\./);
  assert.match(await say({status:'active',charged_cents:500000}),/\$5,000\.00 of up to \$12,500\.00 was charged/);
});

test('a refused change says so and leaves the card as it was',async()=>{
  const {page,card,at,close}=await open({...OFFERS,records:[APPLIED]});
  await page.evaluate(()=>{window.fails='Not now.';});
  await card.getByRole('button',{name:'My loan came through'}).click();
  await card.getByRole('button',{name:'Yes'}).click();
  await page.getByText('Not now.').waitFor();
  assert.equal(await at(),'Applied');assert.equal(await card.getByRole('button',{name:'Yes'}).isEnabled(),true);
  await close();
});

test('coming back from the lender reads the card again, once, and moves it',async()=>{
  const {page,card,at,close}=await open(OFFERS);
  const [tab]=await Promise.all([page.waitForEvent('popup'),card.getByRole('link',{name:'See financing options'}).click()]);
  await tab.close();
  await page.evaluate(record=>{window.server.financing.records=[record];window.reads=0;document.dispatchEvent(new Event('visibilitychange'));document.dispatchEvent(new Event('visibilitychange'));},LOAN);
  await card.getByRole('button',{name:'My loan came through'}).waitFor();
  assert.equal(await at(),'Opened');assert.equal(await page.evaluate(()=>window.reads),1);
  await close();
});

test('with reduced motion nothing moves',async()=>{
  const {card,close}=await open({...OFFERS,records:[APPLIED]},{reduced:true});
  assert.deepEqual(await card.locator('.cp-fold').evaluateAll(all=>[...new Set(all.map(el=>getComputedStyle(el).transitionProperty))]),['none']);
  await close();
});

for(const width of [820,390,360])test(`the card fits ${width}px in every state`,async()=>{
  const states={offers:[OFFERS],applied:[{...OFFERS,records:[APPLIED],autopay:AUTOPAY}],funded:[{...OFFERS,records:[FUNDED],autopay:{...AUTOPAY,authorization:{...AGREED,status:'active',starts_at:'2026-12-15T15:00:00Z'}}},{payments:[invoice('tok-1',1250000)]}]};
  await Promise.all(Object.entries(states).map(async([name,[financing,options]])=>{
    const {card,over,shot,close}=await open(financing,options,{width,height:820});
    assert.ok(await over()<=0,`${name} is not wider than the page`);
    assert.deepEqual(await card.evaluate(el=>[...el.querySelectorAll('button,a,p,strong,small')].filter(n=>!n.closest('[inert]')&&n.scrollWidth>n.clientWidth+1&&n.clientWidth).map(n=>n.textContent)),[]);
    for(const box of await card.locator('.cp-fold.open button, a.cp-financing-button, a.cp-fin-link').evaluateAll(all=>all.map(el=>el.getBoundingClientRect().height)))assert.ok(box>=44,`${name}: ${box}px`);
    await shot(name);await close();
  }));
});

test('the company said it is funded: the homeowner confirms before the charge they agreed to starts',async()=>{
  const {card,at,calls,close}=await open({...OFFERS,records:[FUNDED],autopay:{...AUTOPAY,authorization:AGREED}},{payments:[invoice('tok-1',1250000)]});
  assert.equal(await at(),'Funded');
  await card.getByRole('button',{name:'My loan came through'}).click();
  await card.getByRole('button',{name:'Yes'}).click();
  assert.deepEqual((await calls()).at(-1),['step',{record_id:'fin1',step:'funded'}]);
  await close();
  const started=await open({...OFFERS,records:[FUNDED],autopay:{...AUTOPAY,authorization:{...AGREED,starts_at:'2026-12-15T15:00:00Z'}}},{payments:[invoice('tok-1',1250000)]});
  assert.equal(await started.card.getByRole('button',{name:'My loan came through'}).filter({visible:true}).count(),0);
  await started.close();
});
