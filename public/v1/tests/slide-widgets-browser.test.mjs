import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {chromium} from 'playwright-core';

// What is tapped, swiped and played on a slide (libraries/doc-widgets/slide-widgets.js), in the player a customer sees and
// as it is printed. The video is a few seconds of a test pattern.
const libraries=new URL('../../libraries/',import.meta.url),film=new URL('./fixtures/slide-video.webm',import.meta.url);
const FILES=['doc-model/firstmate-doc-model.js','doc-markdown/firstmate-markdown.js','doc-renderer/firstmate-doc-renderer.js','doc-widgets/firstmate-doc-widgets.js','doc-widgets/slide-widgets.js','doc-present/firstmate-present-actions.js','doc-present/firstmate-doc-present.js'];
const PHOTO='data:image/svg+xml;utf8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#7fa7c9"/></svg>');
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--autoplay-policy=document-user-activation-required']});});
after(()=>browser?.close());

async function blank(options={viewport:{width:1280,height:720}}){
 const page=await browser.newPage(options),errors=[],outside=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route(/^https?:/,async route=>{const url=new URL(route.request().url());
  if(url.hostname!=='present.test'){outside.push(url.href);return route.request().resourceType()==='script'?route.abort():route.fulfill({contentType:'text/html',body:'<p>Elsewhere</p>'});}
  if(url.pathname==='/film.webm'){const all=await readFile(film),asked=/bytes=(\d+)-(\d*)/.exec(route.request().headers().range||'');if(!asked)return route.fulfill({contentType:'video/webm',headers:{'accept-ranges':'bytes'},body:all});const from=Number(asked[1]),to=asked[2]?Number(asked[2]):all.length-1;return route.fulfill({status:206,contentType:'video/webm',headers:{'accept-ranges':'bytes','content-range':`bytes ${from}-${to}/${all.length}`},body:all.subarray(from,to+1)});}
  if(url.pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(url.pathname.slice('/libraries/'.length),libraries))});
  return route.fulfill({contentType:'text/html; charset=utf-8',body:'<meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body{margin:0;height:100%}#host{width:100vw;height:100vh}</style><div id="host"></div>'});
 });
 await page.goto('http://present.test/');
 for(const file of FILES)await page.addScriptTag({url:'/libraries/'+file});
 return {page,errors,outside};
}
/** A presentation of these slides: { id, children: [[widget or starter, id, config]], ...page }. */
async function show(slides,options){
 const opened=await blank(options);
 await opened.page.evaluate(async({slides,PHOTO})=>{
  const M=FMDocModel,doc=M.createDocument({kind:'document'});doc.settings.paper={size:{w_pt:960,h_pt:540}};
  doc.pages=slides.map(({children,...page})=>M.createPage('custom',{name:page.id,...page,children:(children||[]).map(([kind,id,config,frame])=>{
   const at={x:180,y:80,w:600,h:360,...frame},starter=FMSlideWidgets.starters.find(entry=>entry.id===kind),node=starter?starter.build(M,at):M.createNode(kind,{frame:at,props:config});
   node.id=id;if(starter&&node.type==='widget')node.props.config={...node.props.config,...JSON.parse(JSON.stringify(config||{}).replaceAll('$PHOTO',PHOTO))};return node;})}));
  window.told=[];window.player=FMDocPresent.mount(document.querySelector('#host'),{document:doc,onActivity:event=>told.push(event)});await player.ready();
 },{slides,PHOTO});
 return opened;
}
const node=(page,id)=>page.locator(`[data-node-id="${id}"]`);
const told=(page,type)=>page.evaluate(type=>told.filter(event=>event.type===type),type);
const going=(page,id)=>node(page,id).locator('video').evaluate(video=>!video.paused&&!video.ended);

test('the server can read every widget: what it is called, what finds it and what goes in it',()=>{
 const require=createRequire(import.meta.url),widgets=require('../../libraries/doc-widgets/firstmate-doc-widgets.js'),slides=require('../../libraries/doc-widgets/slide-widgets.js');
 for(const {id} of slides.definitions){const widget=widgets.get(id);assert.ok(widget?.title&&widget.about&&widget.tags.length&&widget.terms.length&&widget.defaults.config,id);assert.ok(widget.guide.length>60&&!/undefined/.test(widget.guide),id);}
});

test('every widget in every look is drawn on a slide and as a still, with nothing to press on paper',async()=>{
 const {page,errors}=await blank(),drawn=await page.evaluate(async PHOTO=>{
  const M=FMDocModel,out=[],host=document.querySelector('#host'),pictures={media:PHOTO,before:PHOTO,after:PHOTO};
  for(const starter of FMSlideWidgets.starters){const def=starter.widget&&FMDocWidgets.get(starter.widget),looks=(def?.configPanel.find(field=>field.key==='look')?.options||[{value:''}]).map(option=>option.value);
   for(const look of looks)for(const mode of ['static','interactive','canvas']){const doc=M.createDocument({kind:'document'});doc.settings.paper={size:{w_pt:starter.size.w,h_pt:starter.size.h}};
    const made=starter.build(M,{x:0,y:0,...starter.size});if(def){made.props.config.look=look;if(starter.widget==='doc.reviews')Object.assign(made.props.config,{source:'typed',items:[{text:'On time and tidy',author:'Sam',rating:5}]});for(const key of ['media','before','after'])if(starter.id!=='number'&&key in made.props.config)made.props.config[key]=Array.isArray(made.props.config[key])?[1,2,3].map(n=>({url:pictures[key],caption:'Side '+n})):{url:pictures[key]};}
    doc.pages=[M.createPage('custom',{children:[made]})];host.replaceChildren();const handle=FMDocRenderer.render(host,{document:doc,mode:mode==='static'?'static':'interactive',widgetContext:{authoring:mode==='canvas'}});await handle.ready?.();await new Promise(done=>requestAnimationFrame(done));
    const box=host.querySelector('.fmdoc-page');out.push({id:starter.id,look,mode,looks:looks.length,failed:!!host.querySelector('.fmdoc-widget-placeholder,.fmdoc-unknown-widget')||/render failed/.test(host.textContent),empty:!box.querySelector(def?'.fmsw *':'[data-node-id] [data-node-id]'),wide:box.scrollWidth-box.clientWidth,live:!!host.querySelector('[data-live]'),frames:host.querySelectorAll('iframe').length});handle.destroy?.();}}
  return out;},PHOTO);
 assert.ok(new Set(drawn.map(entry=>entry.id)).size>=19);
 // A company with no jobs nearby shows nothing to a customer.
 for(const entry of drawn){const what=`${entry.id} ${entry.look} ${entry.mode}`;assert.equal(entry.failed,false,what);if(!(entry.id==='nearby_jobs'&&entry.mode!=='canvas'))assert.equal(entry.empty,false,what+' draws something');assert.ok(entry.wide<=1,what+' stays in its frame');if(entry.mode!=='interactive')assert.equal(entry.live,false,what+' does nothing');if(entry.mode==='static')assert.equal(entry.frames,0,what+' has no other page in it');}
 for(const id of ['doc.video','doc.photo_carousel','doc.before_after','doc.hotspots','doc.steps','doc.compare_table','doc.calculator','doc.quiz','doc.reviews','doc.nearby_jobs','doc.number','doc.countdown'])assert.ok(drawn.find(entry=>'doc.'+entry.id===id).looks>=2,id+' has more than one look');
 // The search over things to add reads these.
 assert.deepEqual(await page.evaluate(()=>FMSlideWidgets.starters.filter(entry=>!entry.about||!entry.tags?.length||!entry.terms?.length).map(entry=>entry.id)),[]);
 assert.deepEqual(errors,[]);await page.close();
});

test('a video starts from a tap with sound, by itself without, opens a pop-up at a chapter and stops when its slide goes',async()=>{
 const {page,errors}=await show([
  {id:'one',children:[['video','tapped',{url:'/film.webm',chapters:[{at:'0:01',title:'The ridge',action:{type:'open',page:'pop'}}]}]]},
  {id:'pop',popup:{style:'window',w_pt:400,h_pt:240},children:[['shape','in',{shape:'rect'}]]},
  {id:'two',children:[['video','alone',{url:'/film.webm',autoplay:true,loop:true}]]},{id:'three',children:[]}]);
 assert.equal(await going(page,'tapped'),false,'nothing plays until it is asked to');
 await node(page,'tapped').locator('button.big').click();await page.waitForFunction(()=>document.querySelector('[data-node-id=tapped] video').currentTime>.3);
 assert.equal(await node(page,'tapped').locator('video').evaluate(video=>video.muted),false);
 await page.waitForSelector('.fmdp-box');assert.equal(await going(page,'tapped'),false,'it waits while the pop-up is open');
 assert.ok(await node(page,'tapped').locator('video').evaluate(video=>video.currentTime)<2);
 await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.fmdp-pop'));
 await node(page,'tapped').locator('video').click();await page.waitForFunction(()=>document.querySelector('[data-node-id=tapped] video').currentTime>1.9);
 await page.evaluate(()=>player.goTo(1));await page.waitForFunction(()=>!document.querySelector('[data-node-id=alone] video').paused);
 assert.equal(await going(page,'tapped'),false,'the slide before is quiet');
 const seen=(await told(page,'video')).at(-1);assert.match(seen.what,/^file:/);assert.ok(seen.value>15&&seen.value<80&&seen.ms>=700,JSON.stringify(seen));
 assert.equal(await node(page,'alone').locator('video').evaluate(video=>video.muted),true);
 await node(page,'alone').locator('.fmsw-hear').click();assert.equal(await node(page,'alone').locator('video').evaluate(video=>video.muted),false,'one tap gives it sound');
 await page.evaluate(()=>player.goTo(2));await page.waitForFunction(()=>document.querySelector('[data-node-id=alone] video').paused);
 await page.evaluate(()=>player.goTo(1));await page.waitForFunction(()=>!document.querySelector('[data-node-id=alone] video').paused);
 assert.deepEqual(errors,[]);await page.close();
});

test('addresses of the video sites play in their own player, only while seen; a page that says no is a link',async()=>{
 const {page,outside}=await show([{id:'one',children:[['video','tube',{url:'https://youtu.be/aqz-KE-bpKQ?t=3',start:'0:05',end:'0:20'}]]},{id:'two',children:[['web_page','web',{url:'https://site.example/colors'}],['web_page','no',{url:'https://closed.example/',embed:'no',embed_url:'https://closed.example/'},{y:400,h:100}]]}]);
 assert.deepEqual(outside.filter(url=>/youtube-nocookie|site\.example/.test(url)),[],'nothing is asked of another site before it is needed');
 await node(page,'tube').locator('button.big').click();const frame=await node(page,'tube').locator('iframe').getAttribute('src');
 assert.match(frame,/^https:\/\/www\.youtube-nocookie\.com\/embed\/aqz-KE-bpKQ\?/);assert.match(frame,/start=5&end=20/);
 for(const [url,host] of [['https://vimeo.com/76979871','player.vimeo.com'],['https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184','www.loom.com'],['https://acme.wistia.com/medias/e4a27b971d','fast.wistia.net']])assert.equal(await page.evaluate(url=>new URL(FMSlideWidgets.videoSource({url},{}).embed({play:true})).hostname,url),host);
 await page.evaluate(()=>player.goTo(1));await page.waitForFunction(()=>!document.querySelector('[data-node-id=tube] iframe'));
 await node(page,'web').locator('iframe').waitFor({state:'attached'});assert.match(await node(page,'web').locator('iframe').getAttribute('sandbox'),/^allow-scripts allow-same-origin allow-forms allow-popups$/);
 assert.equal(await node(page,'no').locator('iframe').count(),0);assert.match(await node(page,'no').textContent(),/closed\.example/);
 await page.close();
});

test('tabs, a list that opens and a card that turns hold other elements and show one side at a time',async()=>{
 const {page,errors}=await show([{id:'one',children:[['tabs','tabs',{}]]},{id:'two',children:[['accordion','list',{}]]},{id:'three',children:[['flip','card',{}]]}]);
 const up=id=>node(page,id).evaluate(holder=>[...holder.querySelectorAll('.fmdoc-node')].filter(el=>el.parentElement.closest('.fmdoc-node')===holder&&!el.querySelector('.fmsw')&&!el.hasAttribute('data-fmdp-hidden')).length);
 assert.equal(await up('tabs'),1);await node(page,'tabs').getByRole('tab').nth(2).click().catch(()=>node(page,'tabs').locator('[data-fmsw-pane]').nth(2).click());await page.waitForTimeout(350);
 assert.equal(await up('tabs'),1);assert.equal(await node(page,'tabs').locator('[data-fmsw-pane]').nth(2).evaluate(el=>el.hasAttribute('data-on')),true);
 await page.evaluate(()=>player.goTo(1));await page.waitForTimeout(500);const head=node(page,'list').locator('[data-fmsw-pane]').first();
 assert.equal(await up('list'),1);await head.click();await page.waitForTimeout(350);assert.equal(await up('list'),0,'the open one closes when it is tapped');
 await page.evaluate(()=>player.goTo(2));await page.waitForTimeout(500);const said=()=>node(page,'card').evaluate(holder=>[...holder.querySelectorAll('.fmdoc-node')].filter(el=>el.parentElement.closest('.fmdoc-node')===holder&&!el.hasAttribute('data-fmdp-hidden')).map(el=>el.textContent.trim()).join());
 const front=await said();await node(page,'card').click();await page.waitForTimeout(700);const back=await said();assert.notEqual(back,front);
 await node(page,'card').click();await page.waitForTimeout(700);assert.equal(await said(),front);
 assert.deepEqual(errors,[]);await page.close();
});

test('answers and points say what was tapped, go where they point, and a drag on a picture never turns the slide',async()=>{
 const {page,errors}=await show([
  {id:'one',children:[['quiz','ask',{questions:[{title:'What matters most?',answers:[{text:'How long it lasts',points_to:'A'},{text:'The price',points_to:'B'}]},{title:'What have you noticed?',several:true,answers:[{text:'A leak',points_to:'B'},{text:'Nothing yet'}]}],results:[{id:'A',title:'Look at metal'},{id:'B',title:'Look at shingles',button:'Show me',action:{type:'goto',page:'three'}}]}]]},
  {id:'two',children:[['before_after','ba',{before:{url:'$PHOTO'},after:{url:'$PHOTO'}}]]},{id:'three',children:[['hotspots','dots',{media:{url:'$PHOTO'},points:[{x:.3,y:.3,title:'Ridge vent',text:'Lets the attic breathe.'},{x:.7,y:.6,title:'More',action:{type:'back'}}]}]]}]);
 await node(page,'ask').getByRole('button',{name:'The price'}).click();await node(page,'ask').getByRole('button',{name:'A leak'}).click();await node(page,'ask').getByRole('button',{name:'Next'}).click();
 await node(page,'ask').getByText('Look at shingles').waitFor();
 assert.deepEqual((await told(page,'answer')).map(({what,value})=>[what,String(value)]),[['1','2'],['2','1'],['result','B']]);
 await node(page,'ask').getByRole('button',{name:'Show me'}).click();await page.waitForFunction(()=>player.position().page_id==='three');await page.waitForTimeout(500);
 await node(page,'dots').getByRole('button',{name:'Ridge vent'}).click();await node(page,'dots').getByText('Lets the attic breathe.').waitFor();
 await node(page,'dots').getByRole('button',{name:'More'}).click();await page.waitForFunction(()=>player.position().page_id!=='three');
 await page.evaluate(()=>player.goTo(1));await page.waitForTimeout(500);const box=await node(page,'ba').boundingBox(),bar=()=>node(page,'ba').locator('.fmsw-bar').evaluate(el=>(el.getBoundingClientRect().x-el.parentElement.getBoundingClientRect().x)/el.parentElement.getBoundingClientRect().width);
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width*.2,box.y+box.height/2,{steps:6});await page.mouse.up();
 assert.ok(Math.abs(await bar()-.2)<.04,`the line follows the hand: ${await bar()}`);assert.equal(await page.evaluate(()=>player.position().page_id),'two');
 assert.deepEqual(errors,[]);await page.close();
});

test('the calculator does arithmetic and nothing else',async()=>{
 const {page,errors}=await show([{id:'one',children:[['calculator','sum',{}]]}]),work=(formula,values)=>page.evaluate(([formula,values])=>FMSlideWidgets.evaluate(formula,values),[formula,values||{}]);
 assert.equal(Math.round(await work('pay(9, 120, 15000)')*100),19001);assert.equal(await work('pay(0, 10, 1000)'),100);
 assert.equal(await work('2 + 3 * 4 ^ 2 / 8'),8);assert.equal(await work('if(area > 20, area * 2, 0)',{area:25}),50);assert.equal(await work('round(10 / 3, 2)'),3.33);assert.equal(await work('-(2 - 5)'),3);
 for(const wrong of ['window','constructor','area.constructor','fetch("x")','(1','1 +','unknown * 2','1 / 0','','alert(1)','a = 1; b'])assert.equal(await work(wrong,{area:1}),null,wrong);
 const main=()=>node(page,'sum').locator('.fmsw-out.main b').textContent(),first=await main();
 await node(page,'sum').locator('input[type=range]').first().evaluate(input=>{input.value=30000;input.dispatchEvent(new Event('input',{bubbles:true}));});assert.notEqual(await main(),first);
 assert.equal((await told(page,'action')).filter(event=>event.what==='calculator').length,1,'that it was used, once; not the numbers');assert.deepEqual(errors,[]);await page.close();
});

test('words are light on a dark slide and on a dark panel, dark on a light one, unless a colour was chosen',async()=>{
 const {page}=await blank(),inks=await page.evaluate(async()=>{
  const M=FMDocModel,host=document.querySelector('#host'),out={},number=(id,config)=>{const node=FMSlideWidgets.starters.find(entry=>entry.id==='number').build(M,{x:40,y:40,w:200,h:100,z:3});node.id=id;Object.assign(node.props.config,config);return node;};
  const draw=async(name,background,children)=>{const doc=M.createDocument({kind:'document'});doc.settings.paper={size:{w_pt:960,h_pt:540}};doc.pages=[M.createPage('custom',{children:[M.createNode('shape',{name:'Background',frame:{x:0,y:0,w:960,h:540,z:0},style:{fill:background},props:{shape:'rect'}}),...children]})];host.replaceChildren();await FMDocRenderer.render(host,{document:doc,mode:'static'}).ready?.();await new Promise(done=>setTimeout(done,60));out[name]=getComputedStyle(host.querySelector('.fmsw')).color;};
  const panel=color=>M.createNode('shape',{frame:{x:0,y:0,w:400,h:300,z:1},style:{fill:{type:'solid',color}},props:{shape:'rect'}});
  await draw('dark',{type:'solid',color:'#0f1a2e'},[number('a',{})]);await draw('shaded',{type:'linear',angle_deg:90,stops:[{at:0,color:'#0f1a2e'},{at:1,color:'#16356d'}]},[number('a',{})]);await draw('light',{type:'solid',color:'#ffffff'},[number('a',{})]);await draw('chosen',{type:'solid',color:'#0f1a2e'},[number('a',{ink:'#ff0000'})]);
  await draw('card',{type:'solid',color:'#0f1a2e'},[panel('#ffffff'),number('a',{})]);await draw('panel',{type:'solid',color:'#ffffff'},[panel('#101828'),number('a',{})]);return out;});
 const white='rgb(255, 255, 255)';assert.equal(inks.dark,white);assert.equal(inks.shaded,white);assert.notEqual(inks.light,white);assert.equal(inks.chosen,'rgb(255, 0, 0)');assert.notEqual(inks.card,white,'on a white card on a dark slide');assert.equal(inks.panel,white);await page.close();
});

test('on a phone a pop-up uses the screen, and a swipe through a gallery stays in it',async()=>{
 const {page,errors}=await show([{id:'one',children:[['photo_carousel','more',{media:[1,2,3].map(n=>({url:'$PHOTO',caption:'Side '+n}))}],['shape','tap',{shape:'rect',action:{type:'open',page:'pop'}},{x:20,y:20,w:120,h:50}]]},{id:'pop',popup:{style:'window',w_pt:480,h_pt:300},children:[['shape','in',{shape:'rect'}]]},{id:'two',children:[]}],{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const client=await page.context().newCDPSession(page),box=await node(page,'more').boundingBox(),y=box.y+box.height/2,touch=(type,x)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y}]});
 await touch('touchStart',box.x+box.width*.8);// At a finger's pace: one that jumps leaves Chrome flinging, and the next tap only stops that.
 for(let step=1;step<=12;step+=1){await page.waitForTimeout(14);await touch('touchMove',box.x+box.width*(.8-step*.05));}await touch('touchEnd');await page.waitForTimeout(500);
 assert.equal(await page.evaluate(()=>player.position().page_id),'one');assert.equal((await told(page,'action')).some(event=>event.what==='gallery'),true);
 await node(page,'tap').tap();await page.waitForSelector('.fmdp-box');await page.waitForTimeout(450);const pop=await page.locator('.fmdp-box').boundingBox();assert.ok(pop.width>=340,`wide enough to read: ${pop.width}`);
 assert.deepEqual(errors,[]);await page.close();
});

test('on a phone a table, a calculator, a list and points are as tall as what is in them',async()=>{
 const {page,errors}=await show([{id:'one',children:[['compare_table','table',{}]]},{id:'two',children:[['calculator','sum',{}]]},{id:'three',children:[['hotspots','dots',{media:{url:'$PHOTO'},points:[{x:.3,y:.3,title:'Ridge vent',text:'Lets the attic breathe.'}]}]]}],{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 for(const id of ['table','sum','dots']){
  const seen=await node(page,id).evaluate(el=>{const box=el.getBoundingClientRect(),inside=[...el.querySelectorAll('*')].filter(e=>!e.childElementCount&&e.textContent.trim()&&e.checkVisibility()).map(e=>e.getBoundingClientRect());return{tall:box.height,over:Math.max(0,...inside.map(r=>r.bottom-box.bottom)),wide:Math.max(0,...inside.map(r=>r.right-innerWidth))};});
  assert.ok(seen.tall>=120&&seen.over<=2&&seen.wide<=1,`${id}: ${JSON.stringify(seen)}`);await page.evaluate(()=>player.next());await page.waitForTimeout(600);}
 assert.deepEqual(errors,[]);await page.close();
});
