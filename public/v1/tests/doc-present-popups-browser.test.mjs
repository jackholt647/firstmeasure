import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const libraries=new URL('../../libraries/',import.meta.url);
const FILES=['doc-model/firstmate-doc-model.js','doc-markdown/firstmate-markdown.js','doc-renderer/firstmate-doc-renderer.js','doc-present/firstmate-present-actions.js','doc-present/firstmate-doc-present.js'];
async function open(browser,viewport={width:1280,height:720}){
 const page=await browser.newPage({viewport}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://present.test/**',async route=>{const pathname=new URL(route.request().url()).pathname;
  if(pathname.startsWith('/libraries/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});
  return route.fulfill({contentType:'text/html; charset=utf-8',body:'<meta charset="utf-8"><style>html,body{margin:0;height:100%}#host{width:100vw;height:100vh}</style><div id="host"></div>'});
 });
 await page.goto('http://present.test/');
 for(const file of FILES)await page.addScriptTag({url:'/libraries/'+file});
 await page.evaluate(async()=>{
  const M=FMDocModel,doc=M.createDocument({kind:'document'});doc.settings.paper={size:{w_pt:960,h_pt:540}};
  const box=(id,x,y,props={})=>M.createNode('shape',{id,name:id,frame:{x,y,w:160,h:80},props:{shape:'rect',...props}});
  doc.pages=[
   M.createPage('custom',{id:'p1',name:'One',children:[box('more',60,60,{action:{type:'open',page:'pop'}}),box('note',60,200,{action:{type:'open',page:'side'}}),
    box('tabA',400,60,{action:{type:'show',nodes:['a'],mode:'only'}}),box('tabB',600,60,{action:{type:'show',nodes:['b'],mode:'only'}}),box('a',400,200,{group:'tabs'}),box('b',600,200,{group:'tabs',hidden:true})]}),
   M.createPage('custom',{id:'pop',name:'Details',popup:{style:'window',w_pt:480,h_pt:300},children:[box('inside',20,20,{action:{type:'goto',page:'p2'}}),box('done',220,20,{action:{type:'close'}})]}),
   M.createPage('custom',{id:'side',name:'Side',popup:{style:'side'},children:[box('sidebox',20,20)]}),
   M.createPage('custom',{id:'p2',name:'Two',children:[box('two',60,60)]})
  ];
  window.told=[];window.player=FMDocPresent.mount(document.querySelector('#host'),{document:doc,onActivity:event=>told.push(event)});await player.ready();
 });
 return {page,errors};
}
const node=(page,id)=>page.locator(`[data-node-id="${id}"]`);
const gone=page=>page.waitForFunction(()=>!document.querySelector('.fmdp-pop'));
const at=page=>page.evaluate(()=>player.position());

test('a tap opens a pop-up over the slide, and pop-ups are never counted as slides',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});try{
  const {page,errors}=await open(browser);
  assert.equal((await at(page)).pages,2);assert.equal(await page.locator('.fmdp-stage .fmdoc-page').count(),2);
  await node(page,'more').click();await page.waitForTimeout(400);
  const box=await page.locator('.fmdp-box').boundingBox();
  assert.ok(Math.abs(box.width-640)<3&&Math.abs(box.height-400)<3,`its own size, at the slide's scale: ${box.width} x ${box.height}`);
  assert.ok(Math.abs(box.x+box.width/2-640)<3,'in the middle');
  await page.keyboard.press('Escape');await gone(page);
  await node(page,'more').click();await page.waitForTimeout(400);await page.mouse.click(20,700);await gone(page);
  await node(page,'more').click();await page.waitForTimeout(400);await node(page,'done').click();await gone(page);
  await node(page,'more').click();await page.waitForTimeout(400);await page.keyboard.press('ArrowRight');await gone(page);
  assert.equal((await at(page)).page,0,'the first press only puts it away');
  await node(page,'more').click();await page.waitForTimeout(400);await node(page,'inside').click();await page.waitForFunction(()=>player.position().page_id==='p2');await gone(page);
  assert.deepEqual((await page.evaluate(()=>told.map(event=>event.type))).slice(0,4),['slide','open','close','open']);
  assert.equal(await page.evaluate(()=>told.find(event=>event.type==='open').node),'more');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
test('tabs take each other\'s place, and are as they were when the slide is opened again',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});try{
  const {page,errors}=await open(browser),hidden=id=>node(page,id).evaluate(el=>el.hasAttribute('data-fmdp-hidden'));
  assert.deepEqual([await hidden('a'),await hidden('b')],[false,true]);
  await node(page,'tabB').click();await page.waitForTimeout(350);
  assert.deepEqual([await hidden('a'),await hidden('b')],[true,false]);
  await page.evaluate(()=>{player.goTo(1);player.goTo(0)});await page.waitForTimeout(100);
  assert.deepEqual([await hidden('a'),await hidden('b')],[false,true]);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
test('on a phone a pop-up uses the screen, and a side panel its whole height',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});try{
  const {page}=await open(browser,{width:390,height:780});
  await page.evaluate(()=>player.open('pop'));await page.waitForTimeout(400);
  const box=await page.locator('.fmdp-box').boundingBox();
  assert.ok(box.width>355&&box.width<=390,`nearly as wide as the phone: ${box.width}`);
  await page.evaluate(()=>player.open('side'));await page.waitForTimeout(400);
  const side=await page.locator('.fmdp-box').boundingBox();
  assert.ok(side.x+side.width<=391&&side.height>400,`${side.width} x ${side.height}`);
 }finally{await browser.close();}
});
