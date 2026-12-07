import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// The crew Timesheets tab (portal.crew_timesheets, docs/architecture/timesheets.md "My timesheets") on a phone and a
// desktop: one title (the phone portal header already names the tab), no explanatory subtitles, and "Show earlier
// weeks" only while there is an earlier shift, which it always brings into view without blanking the page first.
// Screenshots go to output/crew-ui/.
const shots=new URL('../../../output/crew-ui/',import.meta.url);
const shot=name=>new URL(name+'.png',shots).pathname.replace(/^\/(\w:)/,'$1');
test('My timesheets: one title, no subtitles, earlier weeks only when there are some, and no flicker',async()=>{
 await mkdir(shots,{recursive:true});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  for(const [width,height,suffix] of [[1280,900,'desktop'],[375,812,'phone']]){
   const page=await browser.newPage({viewport:{width,height}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('https://crew.test/**',async route=>{const p=new URL(route.request().url()).pathname;if(p.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL('../../libraries/'+p.slice('/libraries/'.length),import.meta.url))});return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><style>html,body{margin:0;height:100%;font:14px Inter,Arial,sans-serif}#portal{height:100%}</style><div id="portal"></div>'});});
   await page.goto('https://crew.test/');
   await page.evaluate(()=>{
    window.__APP={userOrgId:'org',userId:'ana'};window.apps={};window.calls=[];window.shifts=[];
    window.FirstMateEmbeddableApps={registerApp:def=>apps[def.id]=def,escapeHtml:value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])};
    window.Portal={apps:{registerPortalApp:def=>apps[def.id]=def},currentUser:{name:'Ana Diaz'},util:{injectCSS:(id,css)=>{const style=document.createElement('style');style.id=id;style.textContent=css;document.head.appendChild(style);},hasPerm:()=>false},navigation:{registerHandler:()=>{}},tabs:{list:()=>[]}};
    window.CrewAPI={me:{timeClock:async()=>({status:'off'}),dashboard:async()=>({projects:[]})}};
    // The server's /timesheets/me: newest first, from/through inclusive whole days, at most `limit`.
    window.PlatformAPI={publication:{invoke:async(org,action,target,input)=>{calls.push({action,input:{...input}});
     if(action!=='payroll.timesheets.me')return {receipt:{status:'succeeded'},value:{}};
     await new Promise(resolve=>setTimeout(resolve,150));
     const rows=shifts.filter(s=>(!input.from||s.clocked_in_at>=input.from+'T00:00:00.000Z')&&(!input.through||s.clocked_in_at<=input.through+'T23:59:59.999Z')).sort((a,b)=>b.clocked_in_at.localeCompare(a.clocked_in_at)).slice(0,Number(input.limit||500));
     return {receipt:{status:'succeeded'},value:{timesheets:rows,count:rows.length}};}}};
   });
   for(const script of ['payroll-api/payroll-api.js','apps/payroll/my-pay.js','apps/crew/app.js'])await page.addScriptTag({url:'https://crew.test/libraries/'+script});
   const mount=()=>page.evaluate(()=>{window.handle?.destroy?.();calls.length=0;window.handle=apps['portal.crew_timesheets'].mount(document.querySelector('#portal'),{orgId:'org',params:{}});});
   const root=page.locator('#portal');

   // Nobody has clocked a shift: plainly none, and nothing earlier to offer.
   await mount();
   await root.getByText('No shifts yet.').waitFor();
   assert.equal(await root.locator('[data-cts-earlier]').count(),0,'no Show earlier weeks without earlier shifts');
   const text=await root.innerText();
   for(const gone of ['Clock in when you start work','A manager approves each shift','Your shifts, breaks and approvals','Time clock'])assert.ok(!text.includes(gone),`no subtitle "${gone}"`);
   assert.equal(await root.locator('.cts-head').isVisible(),suffix!=='phone','the page title only where the portal has no header');
   if(suffix==='desktop')assert.equal((await root.locator('.cts-head').innerText()).trim(),'Timesheets');
   await page.screenshot({path:shot(`timesheets-empty-${suffix}`),fullPage:true});

   // One shift, two months back: offered, and one click shows it without the page going blank or to a loader.
   await page.evaluate(()=>{const d=new Date(Date.now()-60*864e5);d.setUTCHours(13,0,0,0);const out=new Date(d.getTime()+8*36e5);
    shifts.push({id:'s_old',user_id:'ana',status:'closed',approval_status:'approved',clocked_in_at:d.toISOString(),clocked_out_at:out.toISOString(),worked_seconds:28800,project:{title:'Maple St'},events:[]});});
   await mount();
   const earlier=root.locator('[data-cts-earlier]');
   await earlier.waitFor();
   assert.ok((await root.innerText()).includes('No shifts in these weeks.'));
   await page.evaluate(()=>{window.flashes=[];new MutationObserver(()=>{const html=document.querySelector('#portal').innerHTML;if(/crew-spinner|Loading your timesheets/.test(html))flashes.push('loader');if(!document.querySelector('#portal .cts-clock'))flashes.push('blank');}).observe(document.querySelector('#portal'),{childList:true,subtree:true});});
   await earlier.click();
   await root.locator('[data-cts-shift="s_old"]').waitFor();
   assert.deepEqual(await page.evaluate(()=>[...new Set(flashes)]),[],'no loader or blank page while earlier weeks load');
   assert.equal(await root.locator('[data-cts-earlier]').count(),0,'nothing earlier left: the button goes');
   assert.ok((await root.innerText()).includes('Maple St'));
   await page.screenshot({path:shot(`timesheets-earlier-${suffix}`),fullPage:true});
   if(suffix==='phone')assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'no sideways scroll');
   assert.deepEqual(errors,[]);
   await page.close();
  }
 }finally{await browser.close();}
});

// Forgotten clock-outs: a shift the clock closed by itself asks the person when they stopped, and their answer is sent
// as stopped_at (docs/architecture/time-clock-edge-cases.md).
test('My timesheets: an automatic clock-out asks when they stopped and sends it',async()=>{
 await mkdir(shots,{recursive:true});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  for(const [width,height,suffix] of [[1280,900,'desktop'],[375,812,'phone']]){
   const page=await browser.newPage({viewport:{width,height}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('https://crew.test/**',async route=>{const p=new URL(route.request().url()).pathname;if(p.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL('../../libraries/'+p.slice('/libraries/'.length),import.meta.url))});return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><style>html,body{margin:0;height:100%;font:14px Inter,Arial,sans-serif}#portal{height:100%}</style><div id="portal"></div>'});});
   await page.goto('https://crew.test/');
   await page.evaluate(()=>{
    window.__APP={userOrgId:'org',userId:'ana'};window.apps={};window.calls=[];
    const inAt=new Date(Date.now()-30*36e5);inAt.setMinutes(0,0,0);const outAt=new Date(inAt.getTime()+16*36e5);
    window.shift={id:'s_auto',user_id:'ana',status:'closed',approval_status:'pending',clocked_in_at:inAt.toISOString(),clocked_out_at:outAt.toISOString(),worked_seconds:57600,project:{title:'Maple St'},events:[],clock_out_review:{status:'open',reason:'auto_closed',auto_closed:true,auto_clock_out_hours:16,recorded_out_at:outAt.toISOString(),claimed_out_at:''}};
    window.FirstMateEmbeddableApps={registerApp:def=>apps[def.id]=def,escapeHtml:value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])};
    window.Portal={apps:{registerPortalApp:def=>apps[def.id]=def},currentUser:{name:'Ana Diaz'},util:{injectCSS:(id,css)=>{const style=document.createElement('style');style.id=id;style.textContent=css;document.head.appendChild(style);},hasPerm:()=>false},navigation:{registerHandler:()=>{}},tabs:{list:()=>[]}};
    window.PlatformAPI={publication:{invoke:async(org,action,target,input)=>{calls.push({action,input:{...input}});
     if(action!=='payroll.timesheets.me')return {receipt:{status:'succeeded'},value:{}};
     return {receipt:{status:'succeeded'},value:{timesheets:[shift],count:1}};}}};
   });
   await page.addScriptTag({url:'https://crew.test/libraries/crew-api/crew-api.js'});
   await page.evaluate(()=>{
    const question={shift_id:shift.id,clocked_in_at:shift.clocked_in_at,recorded_out_at:shift.clocked_out_at,auto_clock_out_hours:16};
    CrewAPI.me.timeClock=async()=>({status:'off',stop_questions:shift.clock_out_review.claimed_out_at?[]:[question]});
    CrewAPI.me.dashboard=async()=>({projects:[]});
    CrewAPI.me.stoppedAt=async(org,id,payload)=>{calls.push({action:'stoppedAt',id,input:payload});shift.clock_out_review={...shift.clock_out_review,claimed_out_at:payload.stopped_at};return {shift,time_clock:{status:'off',stop_questions:[]}};};
   });
   for(const script of ['payroll-api/payroll-api.js','apps/payroll/my-pay.js','apps/crew/app.js'])await page.addScriptTag({url:'https://crew.test/libraries/'+script});
   await page.evaluate(()=>{window.handle=apps['portal.crew_timesheets'].mount(document.querySelector('#portal'),{orgId:'org',params:{}});});
   const root=page.locator('#portal');
   const ask=root.locator('.cts-ask');
   await ask.waitFor();
   assert.match(await ask.innerText(),/clocked out automatically after 16 hours/);
   await page.screenshot({path:shot(`timesheets-stop-ask-${suffix}`),fullPage:true});
   await ask.locator('[data-cts-stop="s_auto"]').click();
   const dialog=page.locator('.fm-stop-ask');
   await dialog.waitFor();
   assert.match(await dialog.innerText(),/When did you stop working\?/);
   assert.equal(await dialog.locator('[data-stop="now"]').count(),0,'a closed shift has no Clock out now');
   const stopped=await page.evaluate(()=>{const d=new Date(new Date(shift.clocked_in_at).getTime()+9*36e5);const p=n=>String(n).padStart(2,'0');return {local:`${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`,iso:d.toISOString()};});
   await dialog.locator('input[name="at"]').fill(stopped.local);
   await dialog.locator('input[name="note"]').fill('Forgot at the truck');
   await page.screenshot({path:shot(`timesheets-stop-dialog-${suffix}`),fullPage:true});
   await dialog.locator('button[type="submit"]').click();
   await page.waitForFunction(()=>calls.some(call=>call.action==='stoppedAt'));
   const sent=await page.evaluate(()=>calls.find(call=>call.action==='stoppedAt'));
   assert.deepEqual(sent,{action:'stoppedAt',id:'s_auto',input:{stopped_at:stopped.iso,note:'Forgot at the truck'}});
   assert.equal(await dialog.count(),0,'the dialog closes');
   if(suffix==='phone')assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'no sideways scroll');
   assert.deepEqual(errors,[]);
   await page.close();
  }
 }finally{await browser.close();}
});
