// Presenting: a slide as a column on a phone, the presenter's tools, slides kept back, a showroom screen (GP-808).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const libraries=new URL('../../libraries/',import.meta.url);
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const PHONE={viewport:{width:390,height:844},isMobile:true,hasTouch:true},LAPTOP={viewport:{width:1280,height:720}};

async function open(browser,how,options=''){
 const context=await browser.newContext(how),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://present.test/**',async route=>{const pathname=new URL(route.request().url()).pathname;
  if(pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});
  return route.fulfill({contentType:'text/html; charset=utf-8',body:'<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%}#host{width:100vw;height:100vh}</style><div id="host"></div>'});
 });
 await page.goto('http://present.test/');
 for(const file of ['doc-model/firstmate-doc-model.js','doc-markdown/firstmate-markdown.js','doc-renderer/firstmate-doc-renderer.js','doc-present/firstmate-present-actions.js','doc-present/firstmate-doc-present.js'])await page.addScriptTag({url:'/libraries/'+file});
 await page.evaluate(async options=>{
  const M=FMDocModel,doc=M.createDocument({kind:'document'});doc.settings.paper={size:{w_pt:960,h_pt:540}};
  const text=(id,x,y,w,h,value,size=14,more={})=>M.createNode('text',{id,name:id,frame:{x,y,w,h},props:{blocks:[{type:'paragraph',runs:[{text:value,marks:{size_pt:size}}]}],...more}});
  const box=(id,x,y,w,h,fill='#2563eb')=>M.createNode('shape',{id,name:id,frame:{x,y,w,h},props:{shape:'rect',fill}});
  const next=M.createNode('frame',{id:'own_next',frame:{x:160,y:470,w:110,h:40},props:{action:{type:'next'}},children:[text('own_next_label',0,10,110,20,'Next')]});
  doc.pages=[
   M.createPage('custom',{id:'p1',name:'Welcome',section:'Us',children:[box('bg',0,0,960,540,'#0f1b2d'),text('t1',60,60,420,60,'Your new roof',34),text('t2',60,160,300,60,'Three generations of roofers'),box('photo',540,60,360,300),next],
    steps:[{id:'s1',name:'More',actions:[{node:'t2',effect:'rise'}]}],notes:'Ask about the leak.'}),
   M.createPage('custom',{id:'p2',name:'Gutters',transition:{type:'slide',duration_ms:200},children:[text('g1',60,60,500,40,'Seamless gutters',30),...Array.from({length:22},(_,i)=>text('g_'+i,60,112+i*18,700,16,'What we do, part '+(i+1)+': the old gutter comes down and the new one is made at the house'))]}),
   M.createPage('custom',{id:'p3',name:'Warranty',section:'The offer',locked:true,transition:{type:'fade',duration_ms:200},children:[text('w1',60,60,500,40,'Fifty years',30)]}),
   M.createPage('custom',{id:'p4',name:'Not ready',hidden:true,children:[text('n1',60,60,500,40,'Draft',30)]}),
   M.createPage('custom',{id:'p5',name:'Sign',children:[text('z1',60,60,500,40,'Ready when you are',30)]})
  ];
  window.kept=[];window.drawings=[];window.left=0;window.notes=[];
  const own=(0,eval)('('+(options||'{}')+')');
  window.player=FMDocPresent.mount(document.querySelector('#host'),{document:doc,onActivity:n=>notes.push(n.type),onExit:()=>{left+=1},...own});await player.ready();
 },options);
 return {page,errors,context};
}
const at=page=>page.evaluate(()=>player.position().page_id);
const shown=(page,id)=>page.waitForFunction(id=>Array.from(document.querySelectorAll('.fmdoc-page[data-fmdp-on]')).map(el=>el.dataset.pageId).join(',')===id,id);
const box=(page,id)=>page.evaluate(id=>{const r=document.querySelector(`.fmdp-stage [data-node-id="${id}"]`).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}},id);
const PRESENTER="{presenter:{onKeepBack:ids=>{kept=ids},onSaveDrawing:async d=>{drawings.push(d);return {}}}}";
async function touch(page,from,to,{steps=6,hold}={}){const cdp=await page.context().newCDPSession(page);await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[from]});
 for(let k=1;k<=steps;k++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:from.x+(to.x-from.x)*k/steps,y:from.y+(to.y-from.y)*k/steps}]});await page.waitForTimeout(12);}
 if(hold)await hold();await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}

test('held upright a slide is one column; sideways it is the slide',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,PHONE);
  assert.equal(await page.locator('.fmdp').getAttribute('data-column'),'');
  const title=await box(page,'t1'),words=await box(page,'t2'),photo=await box(page,'photo');
  assert.ok(title.w>330&&title.right<=391,'as wide as the phone: '+JSON.stringify(title));
  assert.ok(words.y>=title.bottom-1&&photo.y>=words.bottom-1||photo.y>=title.bottom-1,'one under the other');
  assert.ok(photo.w>=330,'a picture is as wide as the phone: '+photo.w);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('[data-node-id="own_next"]')).display),'none','the slide\'s own Next gives way to the one under the thumb');
  assert.equal(await page.evaluate(()=>document.querySelector('[data-node-id="t2"]').hasAttribute('data-fmdp-hidden')),false,'steps play by themselves');
  const go=await page.locator('.fmdp-thumb [data-fmdp=next]').boundingBox();
  assert.ok(go.height>=44&&go.y>760&&go.width>120,'Next is under the thumb');
  await page.locator('.fmdp-thumb [data-fmdp=next]').tap();await shown(page,'p2');
  const scroll=await page.evaluate(()=>{const s=document.querySelector('.fmdp-slide[data-on]');return [s.scrollHeight,s.clientHeight,s.scrollWidth,s.clientWidth]});
  assert.ok(scroll[0]>scroll[1]&&scroll[2]<=scroll[3],'a tall slide scrolls, down only: '+scroll);
  await page.setViewportSize({width:844,height:390});
  await page.waitForFunction(()=>!document.querySelector('.fmdp').hasAttribute('data-column'));
  const side=await box(page,'g1');
  const stage=await page.locator('.fmdp-stage').boundingBox();
  assert.ok(Math.abs(stage.height-390)<1&&Math.abs((side.x-stage.x)/(stage.width/960)-60)<1.5,'turned, the slide is as it was made');
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>document.querySelector('.fmdp').hasAttribute('data-column'));
  assert.equal(await at(page),'p2','the place stays');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('a slide follows the finger, and two fingers zoom',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,PHONE);
  await page.waitForFunction(()=>document.querySelector('.fmdp-slide[data-slide=p2]:not([data-far]) .fmdoc-page'));
  let mid;
  await touch(page,{x:340,y:300},{x:90,y:306},{hold:async()=>{mid=await page.evaluate(()=>Array.from(document.querySelectorAll('.fmdp-slide[data-on]')).map(s=>[s.dataset.slide,Math.round(s.getBoundingClientRect().x)]));}});
  assert.equal(mid.length,2,'both slides are there while the finger is down');
  assert.ok(mid.find(([id])=>id==='p1')[1]<-150&&mid.find(([id])=>id==='p2')[1]<200,JSON.stringify(mid));
  await shown(page,'p2');
  await touch(page,{x:120,y:300},{x:160,y:302},{steps:10,hold:()=>page.waitForTimeout(400)});
  await page.waitForTimeout(260);await shown(page,'p2');
  assert.equal(await page.evaluate(()=>document.querySelector('.fmdp-slide[data-on]').style.transform),'','let go early, it goes back to its place');
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:180,y:300,id:1},{x:210,y:300,id:2}]});
  for(let k=1;k<=5;k++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:180-k*12,y:300,id:1},{x:210+k*12,y:300,id:2}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.match(await page.evaluate(()=>document.querySelector('.fmdp-stage').style.transform),/scale\((2|3|4|5)/);
  await page.evaluate(()=>player.next());await shown(page,'p3');
  assert.equal(await page.evaluate(()=>document.querySelector('.fmdp-stage').style.transform),'','the next slide is whole again');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('the slide menu shows every slide, finds one and keeps one back',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,LAPTOP,PRESENTER);
  assert.equal(await page.evaluate(()=>player.position().pages),4,'a hidden slide is not shown');
  await page.keyboard.press('g');
  await page.locator('.fmdp-sheet .fmdp-card').first().waitFor();
  assert.equal(await page.locator('.fmdp-card').count(),5,'the presenter sees it, marked');
  assert.equal(await page.locator('.fmdp-card[data-kept]').count(),1);
  assert.deepEqual(await page.locator('.fmdp-part').allTextContents(),['Us','The offer']);
  await page.waitForFunction(()=>document.querySelectorAll('.fmdp-shot .fmdoc-page').length>=3);
  assert.equal(await page.locator('.fmdp-shot [data-node-id]').count(),0,'a picture holds nothing that can be pressed');
  assert.equal(await page.locator('[data-keep=p3]').isDisabled(),true,'a locked slide stays');
  await page.locator('[data-keep=p2]').click();
  await page.waitForFunction(()=>kept.join()==='p2');
  assert.equal(await page.evaluate(()=>player.position().pages),3);
  await page.locator('[data-go=p5]').click();await shown(page,'p5');
  await page.waitForFunction(()=>!document.querySelector('.fmdp-sheet'));
  await page.evaluate(()=>player.goTo(0,'end',{animate:false}));
  await page.keyboard.press('ArrowRight');await shown(page,'p3');
  await page.evaluate(()=>player.navigate('p2'));await shown(page,'p3');
  await page.evaluate(()=>player.update({keptBack:[]}));
  assert.equal(await page.evaluate(()=>player.position().pages),4);
  assert.equal(await at(page),'p3','the place stays');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('drawing stays with its slide, can be undone and saved, and changes nothing',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,LAPTOP,PRESENTER);
  await page.keyboard.press('d');
  await page.locator('.fmdp-draw').waitFor();
  const stroke=async(x,y)=>{await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+80,y+30,{steps:4});await page.mouse.move(x+200,y,{steps:4});await page.mouse.up();};
  await stroke(300,300);await page.locator('[data-ink=marker]').click();await stroke(300,400);
  assert.equal(await page.locator('.fmdp-slide[data-on] .fmdp-ink path').count(),2);
  assert.equal(await at(page),'p1','drawing does not turn the slide');
  await page.locator('[data-ink=undo]').click();
  assert.equal(await page.locator('.fmdp-slide[data-on] .fmdp-ink path').count(),1);
  await page.locator('[data-ink=save]').click();await page.waitForFunction(()=>drawings.length===1);
  const saved=await page.evaluate(()=>drawings[0]);
  assert.deepEqual([saved.page_id,saved.layout,saved.width,saved.height,saved.strokes.length],['p1','slide',1280,720,1]);
  assert.ok(Math.abs(saved.strokes[0].points[0][0]-300)<2,'in the slide\'s own measure');
  await page.locator('[data-ink=erase]').click();await page.mouse.move(380,340);await page.mouse.down();await page.mouse.move(380,300,{steps:8});await page.mouse.up();
  assert.equal(await page.locator('.fmdp-slide[data-on] .fmdp-ink path').count(),0);
  await page.locator('[data-ink=undo]').click();
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.fmdp-draw'));
  assert.equal(await page.evaluate(()=>left),0,'Escape put the pen away, not the presentation');
  await page.evaluate(()=>player.goTo(1,0,{animate:false}));
  assert.equal(await page.locator('.fmdp-slide[data-on] .fmdp-ink path').count(),0);
  await page.evaluate(()=>player.goTo(0,'end',{animate:false}));
  assert.equal(await page.locator('.fmdp-slide[data-on] .fmdp-ink path').count(),1);
  assert.ok(await page.evaluate(()=>notes.includes('draw')));
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('black screen, pointer and the menu come and go',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,LAPTOP,PRESENTER);
  await page.evaluate(()=>document.documentElement.style.setProperty('--fm-text','#f8fafc'));
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.fmdp .fmdoc-root')).getPropertyValue('--fm-text').trim()),'#101828','a dark page does not change what is on a slide');
  await page.keyboard.press('b');await page.locator('.fmdp-black').waitFor();
  await page.keyboard.press('ArrowRight');await page.waitForFunction(()=>!document.querySelector('.fmdp-black'));
  assert.deepEqual(await page.evaluate(()=>[player.position().page,player.position().step]),[0,0],'the first press only brings the slide back');
  await page.keyboard.press('l');await page.mouse.move(400,300);
  await page.locator('.fmdp-dot[data-on]').waitFor();
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.fmdp-dot'));
  await page.mouse.move(640,4);await page.waitForFunction(()=>document.querySelector('.fmdp').dataset.controls==='on');
  await page.locator('.fmdp-top [data-fmdp=more]').click();
  await page.locator('.fmdp-item').first().waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.className),'fmdp-item');
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.fmdp-sheet'));
  assert.equal(await page.evaluate(()=>left),0);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('notes and the next slide on the rep\'s own screen follow the presentation',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,LAPTOP,PRESENTER);
  const opened=page.waitForEvent('popup');await page.evaluate(()=>{player.tool('notes')});const desk=await opened;
  await desk.waitForFunction(()=>document.querySelector('[data-notes]')?.textContent==='Ask about the leak.');
  assert.match(await desk.locator('[data-next]').textContent(),/Next: Gutters/);
  await desk.waitForFunction(()=>/^0:0[1-9]$/.test(document.querySelector('[data-clock]').textContent));
  await desk.locator('[data-do=next]').click();await desk.locator('[data-do=next]').click();await shown(page,'p2');
  await desk.waitForFunction(()=>document.querySelector('[data-at]').textContent==='2 / 5'||document.querySelector('[data-at]').textContent==='2 / 4');
  await desk.close();
  const again=page.waitForEvent('popup');await page.evaluate(()=>{player.tool('notes')});const second=await again;
  await second.locator('[data-clock]').waitFor();
  const gone=second.waitForEvent('close');await page.evaluate(()=>player.destroy());await gone;
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('a showroom screen goes round by itself and cannot be left',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,LAPTOP,'{kiosk:{idle_s:5,slide_s:2},reducedMotion:true}');
  await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>left),0);
  assert.equal(await page.locator('[data-fmdp=close]').count(),0);
  assert.ok((await page.locator('.fmdp-way[data-fmdp=next]').boundingBox()).width>=70);
  await page.evaluate(()=>player.goTo(3,0));await shown(page,'p5');
  await page.locator('.fmdp-way[data-fmdp=next]').click();await shown(page,'p1');
  await page.evaluate(()=>player.goTo(2,0));await shown(page,'p3');
  await page.waitForFunction(()=>player.position().page===0,null,{timeout:9000});
  await page.waitForFunction(()=>player.position().page===1,null,{timeout:9000});
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('a presentation played from another comes back to the same slide',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,PHONE,"{openPresentation:async id=>{const M=FMDocModel,d=M.createDocument({kind:'document'});d.settings.paper={size:{w_pt:960,h_pt:540}};d.pages=[M.createPage('custom',{id:'other',name:id,children:[]})];return {document:d}}}");
  await page.evaluate(()=>player.goTo(1,0,{animate:false}));
  await page.evaluate(()=>player.run({type:'presentation',module:'gutters'}));
  await page.locator('.fmdp-linked .fmdoc-page[data-page-id=other]').waitFor({state:'attached'});
  await page.locator('.fmdp-linked [data-fmdp=close]').click();
  await page.waitForFunction(()=>!document.querySelector('.fmdp-linked'));
  assert.equal(await at(page),'p2');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('on a phone a view the steps speak to stays at the top, and the words tell it when they are reached',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,PHONE);
  await page.addScriptTag({url:'/libraries/doc-widgets/firstmate-doc-widgets.js'});
  await page.evaluate(async()=>{
   window.told=[];
   FMDocWidgets.register({id:'doc.visual',version:1,title:'View',defaults:{config:{}},renderInteractive(el){const f=document.createElement('div');f.dataset.fmdpCommands='';f.style.cssText='width:100%;height:100%;background:#ccd';el.appendChild(f);f.addEventListener('fmdp:command',e=>told.push(e.detail.show||e.detail.do));},renderStatic(el){el.textContent='';}});
   const M=FMDocModel,doc=M.createDocument({kind:'document'});doc.settings.paper={size:'slide'};
   const words=(id,x,y,w,h,value)=>M.createNode('text',{id,frame:{x,y,w,h},props:{blocks:[{type:'paragraph',runs:[{text:value}]}]}});
   const part=n=>M.createNode('frame',{id:'part_'+n,frame:{x:616,y:100+n*60,w:304,h:52},children:[words('n_'+n,14,12,24,22,String(n)),words('w_'+n,44,10,246,22,'Layer number '+n+' keeps the water out and holds the next one where it should be')]});
   doc.pages=[M.createPage('custom',{id:'story',name:'Story',children:[M.createNode('shape',{id:'ground',frame:{x:0,y:0,w:960,h:540},props:{shape:'rect'},style:{fill:{type:'solid',color:'#eef1f6'}}}),M.createNode('widget',{id:'view',frame:{x:0,y:76,w:600,h:464},props:{widget:'doc.visual@1',config:{}}}),words('head',56,30,848,40,'How it is built'),...[1,2,3,4,5,6].map(part)],
     steps:[1,2,3,4,5,6].map(n=>({id:'s'+n,auto:n===1,actions:[{node:'view',effect:'visual',command:{do:'layers',show:'l'+n}},{node:'part_'+n,effect:'fade_in'}]}))})];
   player.destroy();window.player=FMDocPresent.mount(document.querySelector('#host'),{document:doc});await player.ready();
  });
  await page.waitForFunction(()=>document.querySelector('[data-node-id=part_6][data-fmdp-cue]'));
  const slide='.fmdp-slide[data-on]',cues=()=>page.evaluate(()=>Array.from(document.querySelectorAll('[data-fmdp-cue=now]')).map(n=>n.dataset.nodeId));
  const first=await cues();assert.ok(first.length>=1&&first.length<6,'what is further down waits: '+first);
  assert.notEqual(await page.evaluate(()=>told.at(-1)),'l6','it does not start at the end');
  const room=await page.evaluate(s=>{const e=document.querySelector(s);return e.scrollHeight-e.clientHeight},slide);
  assert.ok(room>24,'there is something to scroll: '+room);
  await page.evaluate(s=>{const e=document.querySelector(s);e.scrollTop=e.scrollHeight},slide);
  await page.waitForFunction(()=>told.at(-1)==='l6');
  assert.equal((await cues()).length,6);
  const view=await box(page,'view');assert.ok(view.y>=-1&&view.bottom<430,'the view is still in sight: '+JSON.stringify(view));
  const last=await box(page,'w_6');assert.ok(last.y>=view.bottom-1,'and not over the words');
  const number=await box(page,'n_6');assert.ok(number.right<=last.x+1&&Math.abs(number.y-last.y)<16,'a number stands beside its words: '+JSON.stringify([number,last]));
  await page.evaluate(s=>{document.querySelector(s).scrollTop=0},slide);
  await page.waitForFunction(first=>document.querySelectorAll('[data-fmdp-cue=now]').length===first,first.length);
  assert.notEqual(await page.evaluate(()=>told.at(-1)),'l6','going back up goes back');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('Esc puts away one thing at a time, a number and Enter goes to that slide, and the keys come back after the menu',async()=>{
 const browser=await launch();try{
  const {page,errors}=await open(browser,LAPTOP,PRESENTER);
  for(const [key,what] of [['g','.fmdp-sheet'],['d','.fmdp-draw']]){
   await page.keyboard.press(key);await page.locator(what).waitFor();
   assert.equal(await page.evaluate(()=>player.over()),true);
   await page.keyboard.press('Escape');await page.locator(what).waitFor({state:'detached'});
   assert.equal(await page.evaluate(()=>left),0,'still presenting after '+key);
  }
  await page.keyboard.press('g');await page.locator('.fmdp-card').first().waitFor();await page.locator('[data-go=p2]').click();await shown(page,'p2');
  await page.keyboard.press('ArrowRight');await shown(page,'p3');
  await page.keyboard.press('1');await page.keyboard.press('Enter');await shown(page,'p1');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>left),1,'with nothing over the slide it leaves');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
