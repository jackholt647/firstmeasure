import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
test('website tracking preserves attribution through tagless navigation, swaps text/tel and restores on consent withdrawal',async()=>{
 const browser=await launch();try{const page=await browser.newPage(),calls=[],errors=[];page.on('pageerror',e=>errors.push(e.message));let number='+12025550100';
 await page.route('https://roofing.test/**',r=>r.fulfill({contentType:'text/html',body:'<a href="tel:+12025550101">+12025550101</a><span data-phone-tracking>+12025550101</span>'}));
 await page.route('https://tracking.test/**',r=>{if(r.request().method()==='OPTIONS')return r.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'https://roofing.test','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST'}});calls.push({url:r.request().url(),body:r.request().postDataJSON()});return r.fulfill({contentType:'application/json',headers:{'Access-Control-Allow-Origin':'https://roofing.test'},body:JSON.stringify({number,status:number==='+12025550101'?'exhausted':'assigned',session_id:'visit-1'})});});
 const script=await readFile(new URL('../../libraries/phone-tracking/website.js',import.meta.url),'utf8');
 async function install(){await page.addScriptTag({content:script});await page.evaluate(()=>{window.allowTracking=false;window.tracker=FirstMateCallTracking.init({api:'https://tracking.test/v1/comms',organization:'org',pool:'pool',fallback:'+12025550101',consent:()=>window.allowTracking});});}
 await page.goto('https://roofing.test/?utm_source=google&utm_campaign=summer');await install();assert.equal(calls.length,0);
 await page.evaluate(()=>{window.allowTracking=true;document.dispatchEvent(new Event('firstmate:tracking-consent'));});await page.waitForFunction(()=>document.querySelector('a').getAttribute('href')==='tel:+12025550100');const key=calls[0].body.visitor_key;await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<a id="late-phone" href="tel:+12025550101">Call us</a>'));await page.waitForFunction(()=>document.querySelector('#late-phone').getAttribute('href')==='tel:+12025550100');
 await page.goto('https://roofing.test/services');await install();await page.evaluate(()=>{window.allowTracking=true;document.dispatchEvent(new Event('firstmate:tracking-consent'));});await page.waitForFunction(()=>document.querySelector('span').textContent==='+12025550100');assert.equal(calls[1].body.visitor_key,key);
 number='+12025550102';await page.evaluate(()=>window.tracker.refresh());await page.waitForFunction(()=>document.querySelector('a').getAttribute('href')==='tel:+12025550102');
 await page.evaluate(()=>{window.allowTracking=false;document.dispatchEvent(new Event('firstmate:tracking-consent'));});assert.equal(await page.locator('a').getAttribute('href'),'tel:+12025550101');assert.equal(await page.locator('span').textContent(),'+12025550101');assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
