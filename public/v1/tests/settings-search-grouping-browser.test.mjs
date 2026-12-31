import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
test('People goes to the page a search result names while already open, one page alive at a time',async()=>{
 const read=name=>readFile(new URL(`../../libraries/${name}`,import.meta.url),'utf8');
 const browser=await chromium.launch({...(process.platform==='win32'?{channel:'chrome'}:{}),headless:true});
 try{
 const page=await browser.newPage();await page.setContent('<section id="fixture" style="position:fixed;inset:0"></section>');
 await page.evaluate(()=>{
  window.mounts=[];window.gone=[];window.shown=[];
  const views=new Map(['users','groups','departments','home','subcontractors'].map(id=>[id,host=>{mounts.push(id);host.textContent=id;return {refresh(){},destroy(){gone.push(id);}};}]));
  window.__APP={userOrgId:'org'};window.Portal={can:()=>true};
  window.FirstMatePeople={kit:{esc:String,t:(_,fallback)=>fallback,term:(_,fallback)=>fallback},views:{get:id=>views.get(id),register:(id,fn)=>views.set(id,fn)},data:{allows:()=>true,subscribe:()=>()=>{}},hoverCard:{hide(){}}};
 });
 for(const file of ['settings-kit/kit.js','apps/people/people-settings.js','apps/people/settings.js'])await page.addScriptTag({content:await read(file)});
 // What Settings does with an address (hostKitSettings in settings/company.js).
 await page.evaluate(()=>{window.frame=FirstMateSettingsKit.app('people').mount(document.querySelector('#fixture'),{orgId:'org',rail:false,section:'users',onView:id=>shown.push(id)});});
 const on=id=>page.waitForFunction(id=>[...document.querySelectorAll('.pp-settings-page')].at(-1)?.textContent===id,id);
 await on('users');
 for(const id of ['departments','users']){await page.evaluate(id=>window.frame.go(id,'',{quiet:true}),id);await on(id);}
 await page.waitForFunction(()=>gone.length===2);
 assert.deepEqual(await page.evaluate(()=>[mounts,gone]),[['users','departments','users'],['users','departments']]);
 await page.evaluate(()=>frame.destroy());await page.waitForFunction(()=>gone.length===3);
 }finally{await browser.close();}
});
