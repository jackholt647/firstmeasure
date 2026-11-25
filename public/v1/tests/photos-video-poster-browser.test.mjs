import test from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// GP-262: a video tile never shows a bare <video> (Android's WebView paints a huge play icon over one with no
// poster). While a video has no thumbnail it shows a placeholder with a loader; the gallery captures the first frame
// (from the uploading file itself, else the stored video), shows it and sends it once as the video's poster.
const libraries=new URL('../../libraries/',import.meta.url);
const chromePath=async()=>{for(const file of [process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium',chromium.executablePath()].filter(Boolean)){try{await access(file);return file;}catch{}}};

async function galleryPage(browser){
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://posters.test/**',async route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});
    if(pathname.startsWith('/media/'))return route.fulfill({status:404,contentType:'application/json',body:'{"ok":false}'});
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><meta charset="utf-8"><style>body{margin:0}.pf-thumb{display:block;position:relative;width:180px;height:180px;padding:0;border:0;overflow:hidden}.pf-thumb img{width:100%;height:100%;object-fit:cover;display:block}</style><div id="tiles"></div>'});
  });
  await page.goto('http://posters.test/');
  await page.evaluate(()=>{
    const escapeHtml=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    window.__APP={userOrgId:'org',userId:'sam'};
    window.Portal={cfg:window.__APP,modules:{},util:{escapeHtml,injectCSS(){}},ui:{showToast(){}}};
    window.sent=[];
    window.PlatformAPI={
      request:async(path,options)=>{window.sent.push({path,method:options?.method,image:String(options?.body?.image||'').slice(0,23)});return {ok:true};},
      media:{fileUrl:(org,id,variant='original')=>`/media/${id}/${variant}`,thumbnailUrl:(org,id,size=320)=>`/media/${id}/thumb_${size}`}
    };
    window.showTiles=(photos)=>{
      const root=document.querySelector('#tiles');
      root.innerHTML=photos.map(photo=>`<button type="button" class="pf-thumb">${window.Portal.PhotoFeed.mediaThumbHtml({id:photo.id,photo})}</button>`).join('');
      window.Portal.PhotoFeed.bindThumbLoading(root);
    };
    // A real two-second webm, recorded from a canvas, as a file being uploaded.
    window.recordClip=async()=>{
      const canvas=document.createElement('canvas');canvas.width=320;canvas.height=240;
      const g=canvas.getContext('2d');const stream=canvas.captureStream(24);
      const recorder=new MediaRecorder(stream,{mimeType:'video/webm'});const chunks=[];
      recorder.ondataavailable=e=>chunks.push(e.data);
      let frame=0;const timer=setInterval(()=>{g.fillStyle=frame++%2?'#2e7d32':'#1565c0';g.fillRect(0,0,320,240);},40);
      recorder.start(100);await new Promise(r=>setTimeout(r,1200));recorder.stop();
      await new Promise(r=>recorder.onstop=r);clearInterval(timer);
      return URL.createObjectURL(new Blob(chunks,{type:'video/webm'}));
    };
  });
  await page.addScriptTag({url:'/libraries/apps/photos/feed.js'});
  return {page,errors};
}

test('a video tile shows a placeholder, never a bare video, and a stored video without a frame stays a placeholder',async()=>{
  const browser=await chromium.launch({executablePath:await chromePath(),headless:true});
  try{
    const {page,errors}=await galleryPage(browser);
    // No thumbnail on the server and a stored video this browser cannot read.
    await page.evaluate(()=>window.showTiles([{id:'old',media_id:'old',content_type:'video/mp4',variants:['original']}]));
    assert.equal(await page.locator('#tiles video').count(),0);
    await page.waitForFunction(()=>document.querySelector('#tiles .pf-thumb').classList.contains('video-placeholder'),null,{timeout:30000});
    assert.equal(await page.locator('#tiles .pf-video-placeholder').count(),1,'a clean placeholder, not the browser\'s video artwork');
    assert.equal(await page.locator('#tiles video').count(),0);
    assert.deepEqual(await page.evaluate(()=>window.sent),[],'nothing is sent without a frame');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('a video uploading here gets its first frame from the file and sends it as the poster once uploaded',async()=>{
  const browser=await chromium.launch({executablePath:await chromePath(),headless:true});
  try{
    const {page,errors}=await galleryPage(browser);
    const blob=await page.evaluate(()=>window.recordClip());
    await page.evaluate(src=>window.showTiles([{id:'uploading_1',src,mime_type:'video/webm',media_type:'video',uploading:true}]),blob);
    assert.equal(await page.locator('#tiles video').count(),0,'a placeholder with a loader while the frame is taken (it may already be done)');
    await page.waitForFunction(()=>/^data:image\/jpeg/.test(document.querySelector('#tiles img[data-media-kind="video"]')?.getAttribute('src')||''),null,{timeout:20000});
    assert.equal(await page.locator('#tiles video').count(),0);
    // The upload finishes: the poster goes to the server under the video's media id, once.
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fm:project-media-upload-resolved',{detail:{placeholderId:'uploading_1',mediaId:'media_new'}})));
    await page.waitForFunction(()=>window.sent.length>0);
    await page.evaluate(()=>window.showTiles([{id:'media_new',media_id:'media_new',content_type:'video/webm',variants:['original']}]));
    assert.match(await page.locator('#tiles img[data-media-kind="video"]').getAttribute('src'),/^data:image\/jpeg/,'the uploaded video keeps its frame; no 404 for a thumbnail it cannot have yet');
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(()=>window.sent),[{path:'/organizations/org/media/media_new/poster',method:'PUT',image:'data:image/jpeg;base64,'}]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
