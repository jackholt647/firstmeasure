import test from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// FM-560: a project photo can be pinned to the top of the Photos tab. The pin is on the media record (PATCH
// .../media/:id {pinned}): project.js offers Pin to top / Unpin from top in the viewer and the selection bar and draws
// the gallery in place. What the gallery does with a pinned photo: photo-gallery-browser.test.mjs.
const libraries=new URL('../../libraries/',import.meta.url);
const chromePath=async()=>{for(const file of [process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium',chromium.executablePath()].filter(Boolean)){try{await access(file);return file;}catch{}}};

test('project Photos tab: Pin to top saves the pin on the media record and redraws the gallery',async()=>{
  const browser=await chromium.launch({executablePath:await chromePath(),headless:true});
  try{
    const page=await browser.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('http://photos.test/**',async route=>{
      const pathname=new URL(route.request().url()).pathname;
      if(pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});
      return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><div id="rPhotoGallery"></div>'});
    });
    await page.goto('http://photos.test/');
    await page.evaluate(()=>{
      window.project={id:'project',custom_field_values:{},photos:[
        {id:'a',media_id:'a',content_type:'image/jpeg',file_name:'Front.jpg'},
        {id:'b',media_id:'b',content_type:'video/mp4',file_name:'Walk.mp4',metadata:{pinned:true,pinned_at:'2026-11-17T00:00:00Z'}},
        {id:'local_c',media_id:'local_c',content_type:'image/png',uploading:true}
      ]};
      window.toasts=[];window.calls=[];window.refreshes=0;window.persists=0;window.failPin=false;
      window.Portal={cfg:{orgId:'org'},ui:{showToast:(...args)=>window.toasts.push(args)},PhotoFeed:{}};
      window.FirstMatePhotoGallery={of:el=>el?.__gallery||null,mount:(el,options)=>{window.gallery=options;return el.__gallery={set(){},tools(){},draw:()=>{window.refreshes++;},destroy(){}};}};
      window.projectOrgId=()=>'org';
      window.PlatformAPI={media:{
        list:async()=>({media:[]}),
        setPinned:async(org,id,pinned)=>{if(window.failPin)throw Error('offline_unavailable');window.calls.push([org,id,pinned]);return {ok:true,media:{id,metadata:pinned?{pinned:true,pinned_at:'2026-11-18T05:00:00Z'}:{pinned:false}}};}
      }};
    });
    await page.addScriptTag({url:'/libraries/apps/photos/project.js'});
    await page.evaluate(()=>{
      const host={getProject:()=>window.project,getPhotos:()=>window.project.photos,setPhotos:photos=>{window.project.photos=photos;},persistProject:()=>{window.persists++;return true;}};
      window.Portal.ProjectPhotosTab.mount({panelRoot:document.querySelector('#rPhotoGallery'),host});
      window.Portal.ProjectPhotosTab.render();
    });
    const photo=id=>`window.project.photos.find(p=>p.media_id===${JSON.stringify(id)})`;
    const action=id=>`window.gallery.viewer().actions.find(a=>a.id===${JSON.stringify(id)})`;
    const visible=(id,photoId)=>page.evaluate(`${action(id)}.visible({photo:${photo(photoId)}})`);
    const run=(id,photoId)=>page.evaluate(`${action(id)}.onClick({photo:${photo(photoId)},viewer:{refreshActions(){},refreshIndicators(){}}})`);
    const pinnedAt=photoId=>page.evaluate(`window.gallery.pinned(${photo(photoId)})`);
    // The stored pin orders the gallery; the viewer offers the matching action; an upload in progress has none.
    assert.equal(await pinnedAt('b'),'2026-11-17T00:00:00Z');
    assert.equal(await pinnedAt('a'),'');
    assert.deepEqual([await visible('pin_top','a'),await visible('unpin_top','a')],[true,false]);
    assert.deepEqual([await visible('pin_top','b'),await visible('unpin_top','b')],[false,true],'a video can be pinned too');
    assert.deepEqual([await visible('pin_top','local_c'),await visible('unpin_top','local_c')],[false,false]);
    assert.equal(await page.evaluate(()=>window.gallery.viewer().actions[0].id),'pin_top','first in the viewer\'s actions');
    // Pin: one PATCH, the local copy and the gallery follow, the project's photo list is saved.
    await run('pin_top','a');
    assert.deepEqual(await page.evaluate(()=>window.calls),[['org','a',true]]);
    assert.deepEqual(await page.evaluate(()=>window.project.photos.find(p=>p.media_id==='a').metadata),{pinned:true,pinned_at:'2026-11-18T05:00:00Z'});
    assert.equal(await pinnedAt('a'),'2026-11-18T05:00:00Z');
    assert.deepEqual(await page.evaluate(()=>[window.refreshes,window.persists]),[1,1]);
    assert.deepEqual([await visible('pin_top','a'),await visible('unpin_top','a')],[false,true]);
    const indicator=photoId=>page.evaluate(`window.gallery.viewer().indicators.find(i=>i.id==='pinned_top').visible({photo:${photo(photoId)}})`);
    assert.equal(await indicator('a'),true);
    assert.match(await page.evaluate(()=>window.toasts.at(-1)[0]),/Pinned to the top/);
    // Unpin stores pinned:false, so an older copy of the photo cannot bring the pin back.
    await run('unpin_top','b');
    assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),['org','b',false]);
    assert.deepEqual(await page.evaluate(()=>window.project.photos.find(p=>p.media_id==='b').metadata),{pinned:false});
    assert.equal(await pinnedAt('b'),'');
    // The selection toolbar: Pin to top unless everything selected is pinned; it pins only what is not.
    const selection=await page.evaluate(()=>window.gallery.actions(window.project.photos).map(a=>a.id));
    assert.deepEqual(selection,['pin_top']);
    const pin=ids=>`((photos)=>({photos,...window.gallery.actions(photos)[0]}))([${ids.map(photo).join(',')}])`;
    assert.equal(await page.evaluate(`${pin(['a'])}.label`),'Unpin from top');
    assert.equal(await page.evaluate(`${pin(['a','b'])}.label`),'Pin to top');
    await page.evaluate(`(({run,photos})=>run(photos,{clear(){},redraw(){}}))(${pin(['a','b'])})`);
    assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),['org','b',true],'a is already pinned');
    assert.equal(await page.evaluate(()=>window.calls.length),3);
    // A refused pin changes nothing and says so.
    await page.evaluate(()=>{window.failPin=true;});
    await run('unpin_top','a');
    assert.equal(await pinnedAt('a'),'2026-11-18T05:00:00Z');
    assert.match(await page.evaluate(()=>window.toasts.at(-1).join(' ')),/Pin not changed/);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
