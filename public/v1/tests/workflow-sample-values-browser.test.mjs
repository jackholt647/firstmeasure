import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// A workflow or call script reads as it will be read out (GP-746): a caller's name, the company and an answer are drawn
// as samples and stay values in the page, and "{" in its words offers the values it can use. On a phone the settings
// panel is a sheet from the bottom, and the page stays in reach above it.
const libraries=new URL('../../libraries/',import.meta.url);
const types={js:'application/javascript; charset=utf-8',html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml'};
async function open(browser,viewport){
 const page=await browser.newPage({viewport,reducedMotion:'reduce'}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://editor.test/**',async route=>{const pathname=new URL(route.request().url()).pathname;
  try{return await route.fulfill({contentType:types[pathname.split('.').pop()]||'text/plain',body:await readFile(new URL(pathname.slice('/libraries/'.length),libraries))});}
  catch{return route.fulfill({status:404,body:''});}
 });
 await page.goto('http://editor.test/libraries/doc-editor/dev-editor.html');
 await page.waitForFunction(()=>window.editor&&document.querySelector('.fmde-stage .fmdoc-page'));
 for(const file of ['doc-widgets/widget-previews.js','doc-editor/sample-previews.js','doc-fields/variable-blocks.js','doc-fields/doc-fields.js','visual-editor/firstmate-visual-editor.js','doc-workflow/firstmate-workflow-editor.js'])await page.addScriptTag({url:`http://editor.test/libraries/${file}`});
 await page.evaluate(()=>{
  window.editor.destroy();document.body.innerHTML='<div id="wf" style="position:fixed;inset:0;display:flex;flex-direction:column"></div>';
  const M=window.FMDocModel,design=window.FMWorkflowEditor.stepFromLines({id:'hi',title:'Hello',lines:[{say:'Hi, is this {{contact.first_name}}? This is {{user.first_name}}.'},{item:{kind:'text',label:'Name',writes:'params.name'}}]});
  const samplePreviews=window.FMDocSamplePreviews.createController({M,previews:window.FMDocWidgetPreviews,org:{name:'Sample Roofing'},spaces:()=>({contact:{first_name:'Jordan'},user:{first_name:'Sam'}})});
  window.wf=window.FMWorkflowEditor.mount(document.getElementById('wf'),{definition:{name:'Test',steps:[design]},
   catalog:{widgets:window.FMDocWidgets.list(),fonts:['Inter'],themes:[],params:[]},profile:'website',samplePreviews,
   variables:()=>({groups:[{label:'Customer',items:[{expr:'contact.first_name',title:'First name',sample:'Jordan'}]}]}),
   shell:{layout:'open',panel:'closed',panelLabel:'Details'},chrome:{palette:innerWidth<600?'bottom':'right'}});
 });
 await page.locator('.fmde-canvas .fmdoc-page').first().waitFor();await page.waitForTimeout(600);
 return {page,errors};
}
const words=page=>page.evaluate(()=>document.querySelector('.fmde-canvas .fmdoc-page').innerText);
const stored=page=>page.evaluate(()=>JSON.stringify(window.wf.getDefinition().steps[0]));

test('a script reads with a sample caller, keeps its values, and { offers more',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const {page,errors}=await open(browser,{width:1200,height:850});
  assert.match(await words(page),/is this Jordan\? This is Sam/);
  assert.match(await stored(page),/\{\{contact\.first_name\}\}/,'what is stored is the value, not the sample');
  const line=await page.locator('.fmde-canvas [data-node-type="text"]').first().boundingBox();
  await page.mouse.dblclick(line.x+line.width-30,line.y+8);await page.waitForTimeout(300);
  await page.keyboard.press('End');await page.keyboard.type(' {');
  const choice=page.getByText('First name',{exact:true}).first();
  await choice.waitFor({timeout:5000});await choice.click();await page.waitForTimeout(500);
  await page.keyboard.type('!');await page.waitForTimeout(500);
  await page.keyboard.press('Escape');await page.waitForTimeout(600);
  assert.equal((await stored(page)).match(/contact\.first_name/g).length>=2,true,'the chosen value is one in the words');
  assert.match(await words(page),/This is Sam\. Jordan!/,'and is drawn as its sample, with the typing carrying on after it');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('on a phone the panel is a sheet from the bottom with the page above it',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const {page,errors}=await open(browser,{width:390,height:844});
  const field=await page.locator('.fmde-canvas [data-node-type="widget"]').first().boundingBox();
  await page.mouse.click(field.x+20,field.y+10);await page.waitForTimeout(300);
  await page.locator('.fmde-open-panel-btn').click();await page.waitForTimeout(400);
  const at=await page.evaluate(()=>{const r=document.querySelector('.fmde-inspector').getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};});
  assert.ok(at.left<=16&&at.right>=374,`as wide as the phone (${JSON.stringify(at)})`);
  assert.ok(at.bottom<=845&&at.bottom>780,'at the bottom');
  assert.ok(at.top>844*0.4,'and the page keeps the top');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('what the assistant adds on another page is what the editor goes to, and one undo takes it back',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const {page,errors}=await open(browser,{width:1200,height:700});
  await page.evaluate(()=>{
   const lines=n=>Array.from({length:9},(_,i)=>({item:{kind:'text',label:`Question ${n}.${i}`}}));
   const W=window.FMWorkflowEditor,def={name:'Test',steps:[W.stepFromLines({id:'one',title:'One',lines:lines(1)}),W.stepFromLines({id:'two',title:'Two',lines:lines(2)})]};
   window.wf.setDefinition(def);
  });
  await page.waitForTimeout(500);
  await page.evaluate(()=>{
   // The same script as the server hands it back: its keys in another order, a question more in the middle of page two.
   const flip=v=>Array.isArray(v)?v.map(flip):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).reverse().map(k=>[k,flip(v[k])])):v;
   const next=window.wf.getDefinition(),kids=next.steps[1].design.root.children[0].children,at=kids[6],added=window.FMWorkflowEditor.stepFromLines({id:'x',title:'X',lines:[{item:{kind:'text',label:'How many stories?'}}]}).design.root.children[0].children[0];
   added.frame={...added.frame,x:at.frame.x,y:at.frame.y,w:at.frame.w};const by=added.frame.h+12;
   kids.slice(6).forEach(n=>{n.frame.y+=by});kids.splice(6,0,added);next.steps[1].design.root.children[0].frame.h+=by;
   window.wf.setDefinition(flip(next),{source:'agent'});
  });
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(()=>window.wf.activeStepId()),'two','the page that changed, not one whose keys are in another order');
  const seen=()=>page.evaluate(()=>{const c=document.querySelector('.fmde-canvas').getBoundingClientRect(),e=[...document.querySelectorAll('.fmde-canvas [data-node-type="widget"]')].find(n=>n.innerText.includes('How many stories?'))?.getBoundingClientRect();return e?e.top>=c.top&&e.bottom<=c.bottom:null;});
  assert.equal(await seen(),true,'the new question is on screen, all of it');
  await page.evaluate(()=>window.wf.undo());await page.waitForTimeout(400);
  assert.equal(await seen(),null,'undone in one');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
