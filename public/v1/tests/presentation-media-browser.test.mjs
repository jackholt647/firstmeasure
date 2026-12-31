import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// Uploads for a presentation (libraries/doc-present/presentation-media.js): on the slide at once, one line that says how
// far it is, and a video too large to send made smaller here first.
const file=new URL('../../libraries/doc-present/presentation-media.js',import.meta.url),film=new URL('./fixtures/slide-video.webm',import.meta.url);
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--autoplay-policy=no-user-gesture-required']});});
after(()=>browser?.close());
async function open(){
 const page=await browser.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('http://media.test/**',async route=>new URL(route.request().url()).pathname==='/film.webm'?route.fulfill({contentType:'video/webm',body:await readFile(film)}):route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><body></body>'}));
 await page.goto('http://media.test/');
 await page.evaluate(()=>{window.calls=[];window.dropped=[];let step;window.gate=new Promise(resolve=>step=resolve);window.go=step;let id=0;
  window.PlatformAPI={media:{newId:()=>'media_'+(++id),fileUrl:(org,media,variant)=>`/files/${org}/${media}/${variant}`,list:async()=>({media:[]}),
   upload:async(org,sent,options)=>{calls.push(['upload',org,options.id,sent.type,options.ownerId]);if(window.refuse){window.refuse=false;throw new Error('The connection was lost.');}(options.onProgress||options.progress)?.(.4);await Promise.race([gate,new Promise((_,no)=>options.signal?.addEventListener('abort',()=>no(new DOMException('Stopped','AbortError'))))]);return {};}},
   request:async(path,options)=>{calls.push(['request',path,options.method,String(options.body.image).slice(0,22)]);return {};}};});
 await page.addScriptTag({content:await readFile(file,'utf8')});
 await page.evaluate(async()=>{window.media=FMPresentationMedia.create({orgId:'org_a',owner:{type:'presentation',id:'deck_a'},dropped:id=>dropped.push(id)});window.film=new File([await (await fetch('/film.webm')).blob()],'Ridge walk.webm',{type:'video/webm'});});
 return {page,errors};
}

test('a video is on the slide and plays while it is sent, with its still and how far it is',async()=>{
 const {page,errors}=await open(),ref=await page.evaluate(()=>media.send(film));
 assert.deepEqual(ref,{media_id:'media_1',file_name:'Ridge walk.webm',content_type:'video/webm',still:true});
 assert.match(await page.evaluate(()=>media.url({media_id:'media_1'})),/^blob:/);assert.match(await page.evaluate(()=>media.url({media_id:'media_1'},'thumb_1280')),/^data:image\/jpeg/);
 assert.equal(await page.evaluate(()=>media.busy()),true);assert.match(await page.locator('.fmpm').innerText(),/Ridge walk\.webm[\s\S]*Uploading 40%/);
 await page.evaluate(()=>go());await page.waitForFunction(()=>!document.querySelector('.fmpm'));assert.equal(await page.evaluate(()=>media.busy()),false);
 assert.deepEqual(await page.evaluate(()=>calls),[['upload','org_a','media_1','video/webm','deck_a'],['request','/organizations/org_a/media/media_1/poster','PUT','data:image/jpeg;base64']]);
 assert.match(await page.evaluate(()=>media.url({media_id:'media_1'})),/^blob:/,'the page goes on with what it has');
 assert.equal(await page.evaluate(()=>media.url({media_id:'other'},'thumb_640')),'/files/org_a/other/thumb_640');assert.deepEqual(errors,[]);await page.close();
});

test('an upload that failed is tried again, and a stopped one leaves the slide',async()=>{
 const {page,errors}=await open();await page.evaluate(()=>{window.refuse=true;return media.send(film);});
 await page.waitForSelector('.fmpm .bad');assert.match(await page.locator('.fmpm').innerText(),/The connection was lost\./);assert.equal(await page.evaluate(()=>media.busy()),false);
 await page.locator('.fmpm .again').click();await page.waitForFunction(()=>/40%/.test(document.querySelector('.fmpm')?.innerText));assert.deepEqual(await page.evaluate(()=>dropped),[]);
 await page.getByRole('button',{name:'Stop'}).click();await page.waitForFunction(()=>dropped.length===1);assert.deepEqual(await page.evaluate(()=>dropped),['media_1']);await page.waitForFunction(()=>!document.querySelector('.fmpm'));
 assert.deepEqual(errors,[]);await page.close();
});

test('a video too large to send is made smaller, or left alone where the browser cannot',async()=>{
 const {page,errors}=await open(),made=await page.evaluate(async()=>{
  const able=typeof MediaRecorder==='function'&&MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.42E01F'),steps=[],small=await FMPresentationMedia.smaller(film,{most:900000,far:share=>steps.push(share)});
  if(!small)return {able,small:null};const video=document.createElement('video');video.src=URL.createObjectURL(small);await new Promise((yes,no)=>{video.onloadeddata=yes;video.onerror=()=>no(new Error('does not play'));});
  return {able,small:{name:small.name,type:small.type,size:small.size,wide:video.videoWidth},steps:steps.length};});
 if(!made.able)assert.equal(made.small,null);else{assert.equal(made.small.name,'Ridge walk.mp4');assert.equal(made.small.type,'video/mp4');assert.ok(made.small.size>1000&&made.small.size<900000);assert.ok(made.small.wide>0);assert.ok(made.steps>0);}
 // Longer than its size allows: nothing is recorded, the person is told.
 assert.equal(await page.evaluate(()=>FMPresentationMedia.smaller(film,{most:20000})),null);assert.deepEqual(errors,[]);await page.close();
});
