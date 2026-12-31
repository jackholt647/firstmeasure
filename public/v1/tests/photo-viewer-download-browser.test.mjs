import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const libraries=new URL('../../libraries/',import.meta.url);
const svg=(hue)=>`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450"><rect width="600" height="450" fill="hsl(${hue},28%,62%)"/><path d="M0 330L160 190L300 300L420 220L600 340V450H0Z" fill="hsl(${hue},30%,40%)"/></svg>`;

// The photo viewer's actions menu offers "Download without Markup" only on a photo that has markup.
test('the photo viewer offers a download without markup only when the photo has markup',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1200,height:820}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://photos.test/**',async route=>{
   const pathname=new URL(route.request().url()).pathname;
   if(pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});
   if(pathname.startsWith('/media/'))return route.fulfill({contentType:'image/svg+xml',body:svg(Number(pathname.match(/\d+/)?.[0]||0)*29%360)});
   return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><meta charset="utf-8"><main id="mainPanels" style="position:fixed;inset:60px 0 0 0"></main>'});
  });
  await page.goto('http://photos.test/');
  await page.evaluate(()=>{
   window.__APP={userOrgId:'org',userId:'sam'};
   const stroke={id:'s1',type:'stroke',color:'#d92d20',size:2,points:[{x:.1,y:.1},{x:.5,y:.5}]};
   window.PlatformAPI={media:{getMarkup:async(org,id,layer)=>({layer:{data:{items:layer==='photo_markup'&&id==='m1'?[stroke]:[]}}})}};
  });
  await page.addScriptTag({url:'/libraries/markup/firstmate-markup.js'});
  await page.evaluate(()=>{window.viewer=FirstMateMarkup.openPhotoViewer({photos:[0,1].map(i=>({media_id:'m'+i,url:'/media/'+i+'.svg',content_type:'image/svg+xml',label:'Roof '+(i+1)})),index:0,project:{title:'12 Stage Street'}});});
  await page.waitForSelector('.fm-photo-modal [data-photo-img]');
  const offered=()=>page.evaluate(()=>[...document.querySelectorAll('[data-photo-actions-menu] [data-photo-download-markup], [data-photo-actions-menu] [data-photo-download-plain]')].filter(b=>!b.hidden).map(b=>b.textContent.trim()));
  await page.locator('[data-photo-actions]').click();
  assert.deepEqual(await offered(),['Download'],'no markup: one plain Download');
  // The next photo has markup: Download (with markup) first, then without.
  await page.evaluate(()=>window.viewer.show(1));
  await page.waitForFunction(()=>window.viewer.markup.items.length===1);
  assert.deepEqual(await offered(),['Download','Download without Markup']);
  // Back to the first, then drawing on it offers the plain download too.
  await page.evaluate(()=>window.viewer.show(0));
  await page.waitForFunction(()=>window.viewer.index===0&&!window.viewer.markup.items.length);
  await page.waitForTimeout(50);
  assert.deepEqual(await offered(),['Download']);
  await page.evaluate(()=>{window.viewer.markup.items=[{id:'s2',type:'stroke',points:[{x:.2,y:.2},{x:.6,y:.6}]}];window.viewer.markup.emitChange();});
  assert.deepEqual(await offered(),['Download','Download without Markup']);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
