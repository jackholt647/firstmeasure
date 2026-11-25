import test from 'node:test';
import assert from 'node:assert/strict';
import {access,mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';

test('unified subscription controls show tiers, allowances, automatic payments and credit-inclusive statements',{skip:process.env.SKIP_BILLING_BROWSER==='1'},async()=>{
 let executablePath;for(const candidate of [process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].filter(Boolean))try{await access(candidate);executablePath=candidate;break;}catch{}
 assert.ok(executablePath);const browser=await chromium.launch({executablePath,headless:true});
 try{
 const page=await browser.newPage({viewport:{width:1366,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setContent('<body style="font-family:Arial;margin:32px"><main id="billing"></main></body>');
 await page.evaluate(()=>{
 const basic={id:'sms_v1',product_id:'sms',plan_key:'basic',name:'SMS Basic',description:'Customer conversations and project updates.',highlights:['1,000 outgoing messages each month','Sending pauses at the allowance. No overage charges.'],monthly_cents:3000,rates:[],published:true,version:1};
 const advanced={...basic,id:'sms_v2',plan_key:'advanced',name:'SMS Advanced',monthly_cents:10000,version:2,highlights:['5,000 outgoing messages each month']};
 const now=new Date().toISOString(),end=new Date(Date.now()+30*86400000).toISOString();
 window.fixture={can_manage:true,has_customer:true,payment_details:{has_payment_method:true,status:'active'},account:{enforce:true},prices:[basic,advanced],subscriptions:[{id:'subscription',product_id:'sms',price:basic,starts_at:now,ends_at:null,paid_through:end}],sms_allowance:{used:1000,limit:1000,paused:true,renews_at:end},invoices:[{id:'usage',period:now.slice(0,7),status:'open',total_cents:800,created_at:now,lines:[{label:'Usage',amount_cents:800}]}],recurring_invoices:[],purchases:[],estimate:{lines:[],total_cents:0},storage:null,late_usage:[],meters:[]};
 window.PlatformAPI={baseUrl:()=>'/v1/platform',appFlags:{load:async()=>{}},request:async(url,options)=>{
 if(url.includes('/subscription-quotes'))return {quote:{id:'quote',price:advanced,replaces_id:'subscription',subscription_id:'sub',items:[{name:'SMS Advanced',monthly_cents:10000,added:true}],current_monthly_cents:3000,new_monthly_cents:10000,due_now_cents:3500,renewal_at:end}};
 if(url.endsWith('/cancel'))window.fixture.subscriptions[0].ends_at=end;
 if(url.endsWith('/resume'))window.fixture.subscriptions[0].ends_at=null;
 return structuredClone(window.fixture);
 }};
 });
 await page.addScriptTag({path:path.resolve('../libraries/platform-commerce/platform-commerce.js')});await page.evaluate(()=>window.PlatformCommerce.set({currency:'USD',credit_display:'currency'}));
 await page.addScriptTag({path:path.resolve('../libraries/apps/settings/platform-billing.js')});
 await page.evaluate(()=>window.FirstMatePlatformBilling.mountWorkspace(document.querySelector('#billing'),{orgId:'fixture',credits:{settings:()=>({enabled:true,amount:100,threshold:50,card:'Visa •••• 4242'}),refreshBalance:()=>{document.querySelector('.credits-val-target').textContent='$75.00';},statement:async()=>({ok:true,transactions:[]}),open:()=>{}}}));
 await page.getByText('Sending paused.',{exact:false}).waitFor();assert.equal(await page.getByRole('button',{name:'Pay invoice',exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Manage payment details'}).count(),1);assert.equal(await page.getByRole('heading',{name:'Monthly statement'}).count(),1);
 await mkdir('../../output/subscription-service/ui',{recursive:true});await page.screenshot({path:'../../output/subscription-service/ui/desktop.png',fullPage:true});
 await page.getByRole('button',{name:'Change plan',exact:true}).click();await page.getByText('SMS Enterprise',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Current plan'}).isDisabled(),true);
 await page.screenshot({path:'../../output/subscription-service/ui/plans.png',fullPage:true});await page.getByRole('button',{name:'Review change',exact:true}).click();
 await page.getByRole('heading',{name:'Due today'}).waitFor();const text=await page.locator('dialog.pbs').innerText();for(const value of ['$30.00','$100.00','$35.00','Prorated difference'])assert.ok(text.includes(value));
 await page.screenshot({path:'../../output/subscription-service/ui/review.png',fullPage:true});await page.getByRole('button',{name:'Back',exact:true}).click();
 page.on('dialog',d=>d.accept());await page.getByRole('button',{name:'Cancel renewal'}).click();await page.getByRole('button',{name:'Resume renewal'}).click();await page.getByRole('button',{name:'Cancel renewal'}).waitFor();
 await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:'../../output/subscription-service/ui/mobile.png',fullPage:true});
 // GP-218: review() alone is a bottom sheet on a phone.
 await page.evaluate(()=>{void window.FirstMatePlatformBilling.review({orgId:'fixture',priceId:'sms_v2'});});await page.getByRole('heading',{name:'Due today'}).waitFor();
 await page.locator('dialog.pbs').evaluate(d=>Promise.all(d.getAnimations().map(a=>a.finished)));const sheet=await page.locator('dialog.pbs').boundingBox();assert.equal(Math.round(sheet.y+sheet.height),844);assert.equal(Math.round(sheet.width),390);
 await page.screenshot({path:'../../output/subscription-service/ui/review-mobile.png'});await page.getByRole('button',{name:'Back',exact:true}).click();assert.equal(await page.locator('dialog.pbs').count(),0);
 // GP-218: Get more storage is the setup wizard: choose a plan, then review and pay; full screen on a phone.
 await page.addScriptTag({path:path.resolve('../libraries/setup-wizard/setup-wizard.js')});
 await page.evaluate(()=>{const storage={...window.fixture.prices[0],product_id:'storage',plan_key:'10gb',description:'More room for photos and documents.',highlights:['10 GB total media storage','Includes stored originals'],monthly_cents:500};window.fixture.prices.push({...storage,id:'storage_v1',name:'Storage 10 GB'},{...storage,id:'storage_v2',plan_key:'100gb',name:'Storage 100 GB',monthly_cents:1500,highlights:['100 GB total media storage','Includes stored originals']});window.storageChoice=window.FirstMatePlatformBilling.choose({orgId:'fixture',productId:'storage',title:'Get more storage',icon:'fa-hard-drive'});});
 const wizard=page.locator('[data-fm-wizard="platform-billing-plans"]');await wizard.getByRole('heading',{name:'Choose a plan'}).waitFor();
 const shell=await wizard.locator('.fm-wizard').boundingBox();assert.deepEqual([Math.round(shell.width),Math.round(shell.height)],[390,844]);
 assert.equal(await wizard.locator('.fm-wizard-pane').evaluate(pane=>pane.scrollWidth<=pane.clientWidth),true);
 assert.equal(await wizard.locator('.pbx-included').innerText().then(text=>text.split('Includes stored originals').length-1),1);
 assert.equal(await wizard.locator('.pbx-plan.selected').innerText().then(text=>text.includes('Storage 10 GB')),true);
 await wizard.getByText('Storage 100 GB',{exact:true}).click();assert.equal(await wizard.locator('.pbx-plan.selected').innerText().then(text=>text.includes('Storage 100 GB')),true);
 await page.screenshot({path:'../../output/subscription-service/ui/storage-plans-mobile.png'});
 await wizard.getByRole('button',{name:'Review plan'}).click();await wizard.getByRole('heading',{name:'Due today'}).waitFor();assert.ok((await wizard.locator('.pbx').innerText()).includes('$35.00'));
 await page.screenshot({path:'../../output/subscription-service/ui/storage-review-mobile.png'});
 await wizard.getByRole('button',{name:'Back',exact:true}).click();await wizard.getByRole('heading',{name:'Choose a plan'}).waitFor();
 await page.setViewportSize({width:1366,height:900});const desktop=await wizard.locator('.fm-wizard').boundingBox();assert.ok(desktop.width<=1000&&desktop.height<=760);
 await page.screenshot({path:'../../output/subscription-service/ui/storage-plans.png'});
 await wizard.locator('[data-fm-close]').click();assert.equal(await page.evaluate(()=>window.storageChoice),false);
 // The platform font comes from /fonts.css element rules; an invalid `font:… inherit` shorthand drops the whole declaration.
 assert.doesNotMatch(await readFile(path.resolve('../libraries/apps/settings/platform-billing.js'),'utf8'),/font:\s*[^;}'"`]*\s\binherit\b/);
 assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
// GP-228: a checkout left pending never strands the review. The conflict offers Resume/Cancel in place, and a page
// that comes back from Stripe (back/forward cache, or the phone app returning from the browser) gets its buttons back.
test('a pending checkout can be cancelled from the review, and coming back from Stripe re-enables it',{skip:process.env.SKIP_BILLING_BROWSER==='1'},async()=>{
 let executablePath;for(const candidate of [process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].filter(Boolean))try{await access(candidate);executablePath=candidate;break;}catch{}
 assert.ok(executablePath);const browser=await chromium.launch({executablePath,headless:true});
 try{
 const page=await browser.newPage({viewport:{width:390,height:844}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 // The review runs in a frame, as comms setup runs it in the project window. Stripe Checkout cannot run framed, so the
 // whole page must go. Stripe is answered with 204, so the page stays as it would after Back.
 const stripeFrames=[];await page.route('https://checkout.stripe.com/**',route=>{stripeFrames.push(route.request().frame()===page.mainFrame()?'top':'frame');return route.fulfill({status:204});});
 await page.route('https://portal.test/**',route=>route.fulfill({contentType:'text/html',body:route.request().url().endsWith('/frame')?'<body></body>':'<body style="margin:0"><iframe src="/frame" style="border:0;width:390px;height:844px"></iframe></body>'}));
 await page.goto('https://portal.test/');const frame=page.frames().find(f=>f.url().endsWith('/frame'));await frame.waitForLoadState();
 await frame.evaluate(()=>{
 const price={id:'sms_v1',product_id:'sms',name:'SMS Basic',description:'',monthly_cents:3000,currency:'USD',rates:[],published:true,version:1};
 window.calls=[];let pending=true;
 window.PlatformAPI={baseUrl:()=>'/v1/platform',appFlags:{load:async()=>{}},request:async(url,options)=>{
 window.calls.push((options.method||'GET')+' '+url.replace(/^.*\/organizations\/fixture/,''));
 if(url.includes('/subscription-quotes')){if(pending){const error=new Error('Finish or cancel your pending checkout first.');error.status=409;error.data={ok:false,error:'billing_checkout_pending'};throw error;}return {quote:{id:'quote',price,items:[{name:'SMS Basic',monthly_cents:3000,added:true}],current_monthly_cents:0,new_monthly_cents:3000,due_now_cents:3000,renewal_at:null}};}
 if(url.endsWith('/cancel')){pending=false;return {ok:true};}
 if(url.endsWith('/subscription-checkouts'))return {ok:true,pending:true,url:'https://checkout.stripe.com/c/pay/fixture'};
 return {can_manage:true,prices:[price],subscriptions:[],purchases:pending?[{id:'11111111-1111-4111-8111-111111111111',name:'SMS Basic',status:'pending'}]:[]};
 }};
 });
 await frame.addScriptTag({path:path.resolve('../libraries/apps/settings/platform-billing.js')});
 await frame.evaluate(()=>{window.reviewResult=window.FirstMatePlatformBilling.review({orgId:'fixture',priceId:'sms_v1'});});
 await frame.getByRole('button',{name:'Resume checkout'}).waitFor();await frame.getByRole('button',{name:'Cancel checkout'}).click();
 await frame.getByRole('heading',{name:'Due today'}).waitFor();
 assert.ok(await frame.evaluate(()=>window.calls.includes('POST /subscription-checkouts/11111111-1111-4111-8111-111111111111/cancel')));
 await frame.getByRole('button',{name:'Continue to checkout'}).click();
 await frame.waitForFunction(()=>window.calls.includes('POST /subscription-checkouts'));
 await frame.waitForFunction(()=>document.querySelector('[data-accept]')?.disabled===true);
 assert.deepEqual(stripeFrames,['top']);
 await frame.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
 await frame.waitForFunction(()=>document.querySelector('[data-accept]')?.disabled===false);
 assert.match(await frame.locator('[data-pbx-status]').innerText(),/still open/);
 await frame.getByRole('button',{name:'Back',exact:true}).click();assert.equal(await frame.evaluate(()=>window.reviewResult),false);
 assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
