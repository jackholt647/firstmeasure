import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// The open layout's settings panel that follows the selection (GP-713, the page workspace: shell.panel "selection"),
// on the doc editor's dev harness (libraries/doc-editor/dev-editor.html), mounted again in the open layout:
// there is no button for the panel, selecting or clicking an element opens it, only its X closes it, one tab is not
// drawn as a tab, and what is taller than the panel scrolls.
const libraries=new URL('../../libraries/',import.meta.url);
const types={js:'application/javascript; charset=utf-8',html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml'};

test('the open layout\'s panel opens from an element, closes with its X and scrolls',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1500,height:900},reducedMotion:'reduce'}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://editor.test/**',async route=>{const pathname=new URL(route.request().url()).pathname;
   try{return await route.fulfill({contentType:types[pathname.split('.').pop()]||'text/plain',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});}
   catch{return route.fulfill({status:404,body:''});}
  });
  await page.goto('http://editor.test/libraries/doc-editor/dev-editor.html');
  await page.waitForFunction(()=>window.editor&&document.querySelector('.fmde-stage .fmdoc-page'));
  await page.evaluate(()=>{
   const doc=window.editor.getDocument(),host=document.getElementById('editor');
   window.editor.destroy();host.innerHTML='';
   window.editor=window.FMDocEditor.mount(host,{document:doc,profile:'document',mode:'visual',catalog:{widgets:window.FMDocWidgets.list(),fonts:['Inter'],themes:[],params:[]},shell:{layout:'open',panel:'selection'}});
  });
  await page.waitForSelector('.fmde-shell-open .fmde-stage [data-node-id]');await page.waitForTimeout(400);
  const open=()=>page.evaluate(()=>!document.querySelector('.fmde-root').classList.contains('fmde-insp-collapsed'));
  assert.equal(await open(),false,'closed until an element is chosen');
  assert.equal(await page.locator('.fmde-open-panel-btn').count(),0,'no button for the panel');
  const target=await page.evaluate(()=>{const node=[...document.querySelectorAll('.fmde-stage [data-node-id]')].find(n=>n.closest('.fmdoc-page')&&!n.querySelector('[data-node-id]')&&n.getBoundingClientRect().top>document.querySelector('.fmde-canvas').getBoundingClientRect().top+10&&n.getBoundingClientRect().bottom<innerHeight-60&&n.getBoundingClientRect().height>8);const r=node.getBoundingClientRect();return {id:node.getAttribute('data-node-id'),x:r.x+Math.min(20,r.width/2),y:r.y+r.height/2};});
  await page.mouse.click(target.x,target.y);await page.waitForTimeout(400);
  assert.equal(await open(),true,'selecting an element opens it');
  assert.equal(await page.locator('.fmde-insp-tabs').isVisible(),false,'Inspect alone is not drawn as a tab');
  assert.equal(await page.locator('.fmde-inspector .fmde-rail-tab:visible').count(),0);
  await page.setViewportSize({width:1500,height:480});await page.waitForTimeout(300);
  const scroll=await page.evaluate(()=>{const pane=document.querySelector('.fmde-insp-inspect');pane.scrollTop=10000;return {over:pane.scrollHeight>pane.clientHeight,top:pane.scrollTop,inside:pane.getBoundingClientRect().bottom<=document.querySelector('.fmde-inspector').getBoundingClientRect().bottom+1};});
  assert.ok(scroll.over,'the harness panel is taller than the room');
  assert.ok(scroll.top>0,'and it scrolls');
  assert.ok(scroll.inside,'inside the card');
  await page.locator('.fmde-insp-close').click();await page.waitForTimeout(400);
  assert.equal(await open(),false,'its X closes it');
  const again=await page.evaluate((id)=>{const r=document.querySelector(`.fmde-stage [data-node-id="${id}"]`).getBoundingClientRect();return {x:r.x+Math.min(20,r.width/2),y:r.y+r.height/2};},target.id);
  await page.mouse.click(again.x,again.y);await page.waitForTimeout(400);
  assert.equal(await open(),true,'clicking the selected element opens it again');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
