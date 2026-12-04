// The customer portal's loading screen (customer_portal/boot.js, GP-199): branded with the company's logo, name and
// colour before the portal arrives, powered by FirstMate, with a slow state and failures on the same screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const publicRoot=new URL('../../',import.meta.url);
const chrome=process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe';
const shot=process.env.CP_BOOT_SHOTS||'';

const page=({preview=true,slowAfterMs=0,portalScript=''}={})=>`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<script>window.__APP={platformApiBase:'/v1/platform'};window.__CUSTOMER_PORTAL={id:'prev-123',preview:${preview}${slowAfterMs?`,slowAfterMs:${slowAfterMs}`:''}};</script>
<link rel="stylesheet" href="/customer_portal/customer_portal.css">${portalScript}</head>
<body><main id="customerPortalApp" class="cp-shell${preview?' preview':''}"><div class="cp-loading" data-cp-boot-placeholder></div></main>
<script src="/customer_portal/boot.js"></script></body></html>`;

async function open(browser,{brand={status:200,body:{ok:true,organization:{name:'Summit Roofing Co',logo:'',colors:{primary:'#0F766E'}}}},brandDelay=0,width=1280,height=800,search='',...options}={}){
  const context=await browser.newContext({viewport:{width,height}});
  const tab=await context.newPage();
  const errors=[];tab.on('pageerror',error=>errors.push(error.message));
  const requests=[];
  await tab.route('http://cp.test/**',async route=>{
    const pathname=new URL(route.request().url()).pathname;
    requests.push(pathname);
    if(pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:page(options)});
    if(pathname.endsWith('/brand')){
      if(brandDelay)await new Promise(resolve=>setTimeout(resolve,brandDelay));
      return route.fulfill({status:brand.status,contentType:'application/json',body:JSON.stringify(brand.body)});
    }
    if(pathname.startsWith('/customer_portal/')||pathname.startsWith('/images/')){
      const file=await readFile(new URL(pathname.slice(1),publicRoot));
      const type=pathname.endsWith('.css')?'text/css':pathname.endsWith('.png')?'image/png':'application/javascript';
      return route.fulfill({contentType:type,body:file});
    }
    return route.fulfill({status:404,body:''});
  });
  await tab.goto(`http://cp.test/${search}`);
  return {context,tab,errors,requests};
}

test('the loading screen is drawn at once and takes the company brand from the brand read', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const {context,tab,errors,requests}=await open(browser,{brandDelay:400});
    await tab.waitForSelector('.cp-boot.is-pending');
    assert.match(await tab.textContent('.cp-boot-text'),/Loading the customer portal preview/);
    assert.match(await tab.textContent('.cp-boot-powered'),/Powered by FirstMate/);
    if(shot)await tab.screenshot({path:`${shot}-pending.png`});
    await tab.waitForSelector('.cp-boot.is-branded');
    assert.equal(await tab.textContent('.cp-boot-name'),'Summit Roofing Co');
    assert.equal(await tab.textContent('.cp-boot-logo.is-monogram'),'SR');
    // The logo stands alone above the name: no ring around it (GP-199 review).
    assert.equal(await tab.locator('.cp-boot-ring').count(),0);
    assert.equal(await tab.evaluate(()=>document.documentElement.style.getPropertyValue('--cp-primary')),'#0F766E');
    assert.ok(requests.includes('/v1/platform/customer-portals/preview/prev-123/brand'));
    // The next visit paints the brand from the cache before the read answers.
    assert.equal(JSON.parse(await tab.evaluate(()=>localStorage.getItem('fm_cp_brand:prev-123'))).name,'Summit Roofing Co');
    await tab.waitForTimeout(500);
    if(shot)await tab.screenshot({path:`${shot}-branded.png`});
    await tab.reload();
    assert.equal(await tab.textContent('.cp-boot-name'),'Summit Roofing Co');
    assert.deepEqual(errors,[]);
    await context.close();
  }finally{await browser.close();}
});

test('a live portal reads its brand without the preview path and says so in its own words', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const {context,tab,requests}=await open(browser,{preview:false,width:390,height:780});
    await tab.waitForSelector('.cp-boot.is-branded');
    assert.match(await tab.textContent('.cp-boot-text'),/Loading your project portal/);
    assert.ok(requests.includes('/v1/platform/customer-portals/prev-123/brand'));
    if(shot){await tab.waitForTimeout(500);await tab.screenshot({path:`${shot}-phone.png`});}
    await context.close();
  }finally{await browser.close();}
});

test('a slow load offers Try again; an unreadable brand leaves the FirstMate screen without placeholders', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const {context,tab}=await open(browser,{slowAfterMs:300,brand:{status:403,body:{ok:false,error:'preview_requires_staff_session'}}});
    await tab.waitForSelector('.cp-boot.is-plain');
    await tab.waitForSelector('.cp-boot.is-slow [data-cp-boot-retry]:not([hidden])');
    assert.match(await tab.textContent('.cp-boot-text'),/taking longer than usual/);
    if(shot)await tab.screenshot({path:`${shot}-slow.png`});
    await context.close();
  }finally{await browser.close();}
});

test('a failed portal read is shown on the branded screen in plain words, never the raw error', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    // customer_portal.js with a portal read that cannot connect.
    const portalScript=`<script>window.PlatformAPI={customerPortals:{publicGet:()=>Promise.reject(new TypeError('Failed to fetch'))}};</script><script defer src="/customer_portal/customer_portal.js"></script>`;
    const {context,tab,errors}=await open(browser,{portalScript});
    await tab.waitForSelector('.cp-boot.is-error');
    assert.equal(await tab.textContent('.cp-boot-error-title'),'We couldn’t connect');
    assert.match(await tab.textContent('.cp-boot-text'),/Check your internet connection/);
    assert.ok(await tab.isVisible('[data-cp-boot-retry]'));
    assert.doesNotMatch(await tab.textContent('body'),/Failed to fetch/);
    await tab.waitForSelector('.cp-boot.is-branded');
    if(shot){await tab.waitForTimeout(500);await tab.screenshot({path:`${shot}-error.png`});}
    assert.deepEqual(errors,[]);
    await context.close();
  }finally{await browser.close();}
});

test('a gateway timeout is not shown as a status code (GP-199: "Platform API request failed (504)")', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const portalScript=`<script>window.PlatformAPI={customerPortals:{publicGet:()=>Promise.reject(Object.assign(new Error('Platform API request failed (504)'),{status:504,data:null}))}};</script><script defer src="/customer_portal/customer_portal.js"></script>`;
    const {context,tab}=await open(browser,{portalScript});
    await tab.waitForSelector('.cp-boot.is-error');
    assert.equal(await tab.textContent('.cp-boot-error-title'),'We couldn’t load this portal');
    assert.doesNotMatch(await tab.textContent('body'),/504|Platform API/);
    await context.close();
  }finally{await browser.close();}
});

test('a broken link with no company brand fails in FirstMate red, not a generic blue (GP-477)', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const portalScript=`<script>window.PlatformAPI={customerPortals:{publicGet:()=>Promise.reject(Object.assign(new Error('not found'),{status:404,data:{ok:false,error:'not_found'}}))}};</script><script defer src="/customer_portal/customer_portal.js"></script>`;
    const {context,tab}=await open(browser,{portalScript,brand:{status:404,body:{ok:false,error:'not_found'}}});
    await tab.waitForSelector('.cp-boot.is-plain.is-error');
    assert.equal(await tab.$eval('[data-cp-boot-retry]',el=>getComputedStyle(el).backgroundColor),'rgb(217, 48, 37)');
    await context.close();
  }finally{await browser.close();}
});

test('?v=1..5 layers a style variant over the portal; no v, v=0 or anything else is the portal as it is (GP-478)', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const {context,tab,errors,requests}=await open(browser,{search:'?v=3'});
    await tab.waitForSelector('.cp-boot.is-branded');
    assert.equal(await tab.evaluate(()=>document.documentElement.getAttribute('data-cp-variant')),'3');
    await tab.waitForFunction(()=>typeof window.CustomerPortalVariant?.afterRender==='function');
    assert.ok(requests.includes('/customer_portal/variants/v3.css'));
    assert.ok(requests.includes('/customer_portal/variants/v3.js'));
    assert.deepEqual(errors,[]);
    await context.close();
    for(const search of ['','?v=0','?v=9','?v=1x']){
      const plain=await open(browser,{search});
      await plain.tab.waitForSelector('.cp-boot.is-branded');
      assert.equal(await plain.tab.evaluate(()=>document.documentElement.hasAttribute('data-cp-variant')),false,search);
      assert.ok(!plain.requests.some(path=>path.includes('/variants/')),search);
      await plain.context.close();
    }
  }finally{await browser.close();}
});
