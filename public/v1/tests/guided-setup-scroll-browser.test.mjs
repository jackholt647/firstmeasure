import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// GP-179: a setup step that scrolls (a short window, a long list) stays where it was scrolled when a click redraws it,
// also when its content grows or shrinks (the sheet measures the step again, guided-setup.js fit()); and what a click
// opens is brought into view with ctx.bringIntoView, smoothly, or at once with reduced motion. A click that opens nothing
// never moves the step.
const lib=file=>readFile(new URL('../../libraries/'+file,import.meta.url),'utf8');
const LIBS=['navigation/portal-navigation.js','guided-experiences/guided-experiences.js','guided-experiences/guided-setup.js'];
const t=(key,text)=>({key,text});
const setup={id:'test.scroll_setup',version:1,kind:'modal',scope:'organization',title:t('gx_ts_title','Scroll test'),tab:'',replayable:true,
  steps:[{id:'flow',widget:'module',module:'/libraries/test/scroll-step.js',title:t('gx_ts_step','A long step'),required:false}],
  completion:{action:null,screen:'none',say:[],then:[]},triggers:[],progress:null};
// A long list with a toggle (nothing opens) and an "Add" at the bottom that opens a form under it; every click redraws
// the whole step, as the workforce setup's pages do.
const MODULE=`
  export function mount(el,ctx){
    let open=false,on=false;
    function draw(){
      const rows=(from,to)=>Array.from({length:to-from},(_,i)=>'<p style="height:40px;margin:0">Row '+(from+i)+'</p>').join('');
      el.innerHTML='<div>'+rows(0,10)
        +'<button type="button" id="toggle" aria-pressed="'+on+'">'+(on?'On':'Off')+'</button>'+(on?'<p style="height:30px;margin:0">More</p>':'')
        +rows(10,18)+'<button type="button" id="add">Add</button>'+(open?'<form id="form" style="height:220px;background:#eee">New</form>':'')+'</div>';
      el.querySelector('#toggle').onclick=()=>{on=!on;draw();};
      el.querySelector('#add').onclick=()=>{open=!open;draw();if(open)ctx.bringIntoView?.(el.querySelector('#form'));};
    }
    draw();
    return {valid:()=>true};
  }`;

const PAGE=`<!doctype html><html><head><style>body{margin:0;font:14px Arial}</style></head><body>
  <script>window.__APP={userOrgId:'o',platformApiBase:'https://fm.test/v1/platform'};</script>
  ${LIBS.map(file=>`<script src="/libraries/${file}"></script>`).join('')}
  <script>setTimeout(()=>FirstMateGuides.play('test.scroll_setup',{replay:true}),50);</script></body></html>`;

async function open(browser,reducedMotion){
  const page=await browser.newPage({viewport:{width:1000,height:520},reducedMotion}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://fm.test/**',async route=>{
    const url=new URL(route.request().url());
    const json=data=>route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,...data})});
    if(url.pathname==='/libraries/test/scroll-step.js')return route.fulfill({contentType:'text/javascript',body:MODULE});
    if(url.pathname.startsWith('/libraries/'))return route.fulfill({contentType:'text/javascript',body:await lib(url.pathname.slice(11))});
    if(url.pathname==='/portal/')return route.fulfill({contentType:'text/html',body:PAGE});
    if(url.pathname.endsWith('/experiences'))return json({experiences:[setup],reveals:[],faqs:null});
    if(url.pathname.endsWith('/events'))return json({recorded:true});
    return route.fulfill({status:404,body:''});
  }).catch(()=>{});
  await page.goto('https://fm.test/portal/');
  await page.waitForSelector('.gxs-step #add');
  await page.waitForTimeout(700);
  return {page,errors};
}
const pane=page=>page.evaluate(()=>{const p=document.querySelector('.gxs-step');return {top:Math.round(p.scrollTop),max:p.scrollHeight-p.clientHeight};});
// Scrolls the step so `selector` is in the middle of it (or as near as the step scrolls), then clicks it where it is on
// screen: the mouse never scrolls anything itself. Answers the step's scroll at the click.
async function clickAt(page,selector){
  const top=await page.evaluate(selector=>{const p=document.querySelector('.gxs-step'),r=document.querySelector(selector).getBoundingClientRect(),box=p.getBoundingClientRect();p.scrollTop+=r.top+r.height/2-(box.top+box.height/2);return Math.round(p.scrollTop);},selector);
  await page.waitForTimeout(100);
  const box=await page.locator(selector).boundingBox();
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  return top;
}
const visible=(page,selector)=>page.evaluate(selector=>{const p=document.querySelector('.gxs-step').getBoundingClientRect(),r=document.querySelector(selector).getBoundingClientRect();return r.top>=p.top-1&&r.bottom<=p.bottom+1;},selector);
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});

test('a click that redraws the step keeps its scroll; what it opens scrolls into view smoothly',async()=>{
  const browser=await launch();
  try{
    const {page,errors}=await open(browser);
    assert.ok((await pane(page)).max>150,'the step scrolls in this window');
    // A toggle that opens nothing: the step redraws (and grows, so the sheet measures it again) and stays put.
    // Rows above it scroll by first, so the toggle sits mid-step with the step scrolled part way.
    let at=await clickAt(page,'#toggle');
    assert.ok(at>40,`the step is scrolled (${at})`);
    await page.waitForTimeout(300);
    assert.equal(await page.textContent('#toggle'),'On');
    assert.equal((await pane(page)).top,at,'the step stayed where it was scrolled');
    at=await clickAt(page,'#toggle');
    await page.waitForTimeout(300);
    assert.equal(await page.textContent('#toggle'),'Off');
    assert.equal((await pane(page)).top,at,'and again as it shrinks back');

    // Add opens a form below the window: the step scrolls to it, over several frames.
    const before=await page.evaluate(()=>{const p=document.querySelector('.gxs-step');p.scrollTop=p.scrollHeight;return Math.round(p.scrollTop);});
    await page.waitForTimeout(100);
    const path=page.evaluate(()=>new Promise(done=>{const p=document.querySelector('.gxs-step'),seen=[],t0=performance.now();const tick=()=>{seen.push(Math.round(p.scrollTop));if(performance.now()-t0<1000)requestAnimationFrame(tick);else done(seen);};tick();}));
    const box=await page.locator('#add').boundingBox();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    const seen=[...new Set(await path)];
    await page.waitForTimeout(200);
    const after=(await pane(page)).top;
    assert.equal(await visible(page,'#form'),true,'the form that opened is in view');
    assert.ok(after>before,'scrolled down to it');
    assert.ok(seen.some(top=>top>before&&top<after),`the scroll is animated (${seen.join(',')})`);
    assert.ok(!seen.includes(0)||before===0,'never by way of the top');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('with reduced motion, what opens is shown at once',async()=>{
  const browser=await launch();
  try{
    const {page,errors}=await open(browser,'reduce');
    const before=await page.evaluate(()=>{const p=document.querySelector('.gxs-step');p.scrollTop=p.scrollHeight;return Math.round(p.scrollTop);});
    await page.waitForTimeout(100);
    const box=await page.locator('#add').boundingBox();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await page.waitForFunction(()=>document.querySelector('#form'));
    const seen=await page.evaluate(()=>new Promise(done=>{const p=document.querySelector('.gxs-step'),seen=[],t0=performance.now();const tick=()=>{seen.push(Math.round(p.scrollTop));if(performance.now()-t0<600)requestAnimationFrame(tick);else done(seen);};tick();}));
    assert.equal(await visible(page,'#form'),true);
    assert.ok((await pane(page)).top>before);
    assert.ok([...new Set(seen)].filter(top=>top!==before).length<=1,`one jump, no animation (${[...new Set(seen)].join(',')})`);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
