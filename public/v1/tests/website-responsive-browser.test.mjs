import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// Website pages at phone and tablet widths (GP-731): a section nobody made a mobile version for reads as one column on
// a phone, and between a phone and the design width nothing is cut off or drawn over anything else. The published site
// lays pages out at the visitor's width instead of shrinking the desktop page. Nothing of it reaches the document.
const root=new URL('../../',import.meta.url);
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const types={js:'application/javascript; charset=utf-8',css:'text/css; charset=utf-8',ttf:'font/ttf',html:'text/html; charset=utf-8'};
const libraries=['doc-model/firstmate-doc-model','doc-widgets/firstmate-doc-widgets','doc-widgets/slide-widgets','doc-markdown/firstmate-markdown','doc-renderer/firstmate-doc-renderer','web-widgets/firstmate-web-widgets','visual-editor/firstmate-visual-editor','doc-editor/firstmate-doc-editor','site-runtime/firstmate-site-runtime'];

async function open(browser,width,answers={}){
 const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://site.test/**',async route=>{const path=new URL(route.request().url()).pathname;
  if(answers[path])return route.fulfill({contentType:'application/json',body:JSON.stringify(answers[path])});
  if(path==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><meta charset="utf-8"><style>body{margin:0}</style><div id="fmSiteRoot"></div>${libraries.map(name=>`<script src="/libraries/${name}.js"></script>`).join('')}`});
  try{return await route.fulfill({contentType:types[path.split('.').pop()]||'text/plain',body:await readFile(new URL('.'+path,root))});}catch{return route.fulfill({status:404,body:''});}
 });
 await page.goto('http://site.test/');
 return {page,errors};
}

// The seeded Home page as the editor saves it, the built-in section templates, and layouts people make.
const build=()=>{
 const M=FMDocModel,VE=FMVisualEditor,s=VE.sections({}),{tplText:T,tplSection:S,tplButton:B,tplImage}=VE.builders;
 const image=(x,y,w,h,z)=>{const n=tplImage({x,y,w,h,z});n.props.media={url:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"/>')};return n;};
 const home=S('Home hero',276,[T('Summit Ridge Roofing and Exteriors',{x:48,y:72,w:281,h:47},{size_pt:34,weight:900}),T('Quality work, honest pricing, and a team that shows up. See what we can do for your home.',{x:48,y:133.5,w:638,h:19.5},{size_pt:14}),B('Get in touch',{x:48,y:167,w:145,h:37})]);
 const overlay=S('Overlay',300,[image(0,0,720,300,0),T('Storm damage?',{x:60,y:80,w:400,h:90,z:2},{size_pt:36}),T('Free inspections this week.',{x:60,y:190,w:400,h:24,z:3},{size_pt:14})]);
 const columns=S('Columns',250,[image(48,30,190,110,1),image(265,30,190,110,2),T('Roofing',{x:48,y:150,w:190,h:22,z:4},{size_pt:14}),T('Siding',{x:265,y:150,w:190,h:22,z:5},{size_pt:14})]);
 // A page published before anyone opened it in the editor: its sections still flow.
 const flow=(name,padding,children)=>M.createNode('frame',{name,frame:{x:0,y:0,w:720,h:'auto',layout:'flow'},props:{flow:{direction:'column',gap:14,padding,align:'start',wrap:false}},children});
 const words=(text,size)=>{const n=T(text,{},{size_pt:size});n.frame={x:0,y:0,w:'auto',h:'auto',layout:'flow'};return n;};
 const seeded=flow('Seeded hero',[72,48,72,48],[words('Summit Ridge Roofing',34),words('Honest pricing.',14),B('Get in touch',{w:160,h:'auto'})]);
 const doc=M.createDocument({kind:'view'});
 doc.root.frame={...doc.root.frame,w:720,h:0,layout:'flow'};doc.settings.paper={size:{w_pt:720}};
 doc.root.children=[seeded,home,...Object.values(s).map(make=>make()),overlay,columns];
 return M.normalizeViewHorizontalPositions(doc,{parent_width_pt:720});
};
// Text clipped by its own box, items outside the page, and items over one another that were not designed so.
const faults=()=>{
 const out=[],shown=el=>el.offsetWidth>0&&el.offsetHeight>0;
 const width=document.documentElement.clientWidth;
 if(document.documentElement.scrollWidth>width)out.push('page scrolls sideways');
 for(const el of document.querySelectorAll('.fmdoc-text')){if(!shown(el))continue;
  if(el.scrollHeight>el.clientHeight+2)out.push('cut off: '+el.textContent);
  const r=el.getBoundingClientRect();if(r.left<-1||r.right>width+1)out.push('outside: '+el.textContent);
 }
 for(const run of document.querySelectorAll('.fmdoc-run'))if(run.textContent==='Get in touch'&&run.closest('.fmdoc-frame .fmdoc-frame .fmdoc-frame')&&run.getClientRects().length>1)out.push('a button breaks its words');
 for(const frame of document.querySelectorAll('.fmdoc-frame')){
  const items=[...frame.children].filter(el=>el.dataset&&el.dataset.nodeId&&shown(el)&&!/fmdoc-(image|shape)/.test(el.className)).map(el=>[el,el.getBoundingClientRect()]);
  for(let i=0;i<items.length;i+=1)for(let j=i+1;j<items.length;j+=1){const [a,ra]=items[i],[b,rb]=items[j];
   if(Math.min(ra.right,rb.right)-Math.max(ra.left,rb.left)>2&&Math.min(ra.bottom,rb.bottom)-Math.max(ra.top,rb.top)>3)out.push(`overlap: ${a.textContent.slice(0,30)} / ${b.textContent.slice(0,30)}`);}
 }
 return out;
};
const draw=(page,source)=>page.evaluate(async source=>{window.doc=eval(`(${source})`)();window.saved=JSON.stringify(doc);window.handle=FMDocRenderer.render(document.getElementById('fmSiteRoot'),{document:doc,mode:'static',widgetContext:{preview:true}});await handle.ready();},build.toString());

test('sample sections read well at phone, tablet and desktop widths',async()=>{
 const browser=await launch();
 try{await Promise.all([360,390,600,620,744,820,1024,1440].map(async width=>{
  const {page,errors}=await open(browser,width);
  await draw(page,build.toString());
  assert.deepEqual(await page.evaluate(faults),[],`${width}px`);
  assert.equal(await page.evaluate(()=>JSON.stringify(doc)===saved),true,'the document is not touched');
  assert.deepEqual(errors,[]);
  await page.close();
 }));}finally{await browser.close();}
});

test('a phone gets one column in reading order, and the desktop layout comes back',async()=>{
 const browser=await launch();
 try{
  const {page}=await open(browser,1100);
  await draw(page,build.toString());
  const styles=()=>page.evaluate(()=>[...document.querySelectorAll('.fmdoc-view .fmdoc-node')].map(el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round).join();}));
  const desktop=await styles();
  await page.setViewportSize({width:390,height:900});
  await page.waitForFunction(()=>document.querySelector('[data-view-stacked]'));
  const phone=await page.evaluate(()=>{
   const section=name=>{const node=doc.root.children.find(n=>n.name===name);return document.querySelector(`[data-node-id="${node.id}"]`);};
   const top=el=>el.getBoundingClientRect().top;
   const columns=[...section('Columns').children].sort((a,b)=>top(a)-top(b)).map(el=>el.textContent||'image');
   const cards=[...section('Services').children].map(el=>Math.round(el.getBoundingClientRect().width));
   const [picture,title]=section('Overlay').children,p=picture.getBoundingClientRect(),t=title.getBoundingClientRect();
   const heading=section('Home hero').querySelector('.fmdoc-run'),px=heading.getBoundingClientRect().height/heading.getClientRects().length;
   return {columns,cards,held:p.top<=t.top&&p.bottom>=t.bottom&&Math.round(p.width)===390,px};
  });
  assert.deepEqual(phone.columns,['image','Roofing','image','Siding'],'a picture keeps its own words under it');
  assert.ok(phone.cards.slice(1).every(width=>width===342),'cards are as wide as the page inside its margins');
  assert.ok(phone.held,'words placed on a picture stay on it');
  assert.ok(phone.px<48,'headings come down');
  await page.setViewportSize({width:1100,height:900});
  await page.waitForFunction(()=>!document.querySelector('[data-view-stacked]'));
  assert.deepEqual(await styles(),desktop);
 }finally{await browser.close();}
});

test('the published site is laid out at the visitor\'s width, not shrunk',async()=>{
 const browser=await launch();
 try{
  const source=await open(browser,800);
  const definition=await source.page.evaluate(code=>eval(`(${code})`)(),build.toString());
  const base='/v1/websites/public/site/s1';
  const {page,errors}=await open(browser,390,{[base+'/manifest']:{name:'Summit'},[base+'/page/~home']:{page:{title:'Home'},definition}});
  await page.evaluate(()=>FirstMateSiteRuntime.boot({siteKey:'s1'}));
  await page.waitForFunction(()=>document.querySelector('[data-view-stacked]'));
  const text=await page.evaluate(()=>{const el=[...document.querySelectorAll('.fmdoc-run')].find(run=>run.textContent.startsWith('Quality work'));return el.getClientRects()[0].height;});
  assert.ok(text>14,`body text is readable (${text}px line)`);
  assert.deepEqual(await page.evaluate(faults),[]);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('a workflow page keeps its own layout, and a made mobile version wins over the column',async()=>{
 const browser=await launch();
 try{
  const {page}=await open(browser,390);
  const seen=await page.evaluate(async code=>{
   const host=document.getElementById('fmSiteRoot'),make=eval(`(${code})`);
   const flow=make();flow.metadata={...flow.metadata,workflow_page:true,workflow_max_width_px:560};
   const a=FMDocRenderer.render(host,{document:flow,mode:'static'});await a.ready();
   const workflow=host.querySelectorAll('[data-view-stacked]').length;a.destroy();
   const doc=make(),desktop=doc.root.children[1];desktop.props.mobile_variant_enabled=true;
   doc.root.children=[desktop,FMDocModel.createMobileViewSection(desktop,{magic:true,parent_width_pt:720})];
   const b=FMDocRenderer.render(host,{document:doc,mode:'static'});await b.ready();
   return {workflow,stacked:host.querySelectorAll('[data-view-stacked]').length,mobile:host.querySelector('[data-view-variant=mobile]').offsetWidth};
  },build.toString());
  assert.deepEqual(seen,{workflow:0,stacked:0,mobile:390});
  assert.deepEqual(await page.evaluate(faults),[],'the mobile version has nothing over anything else');
 }finally{await browser.close();}
});

// GP-726: the sample footer's menu was dark on dark. A menu has no colour to set, so it follows what it is painted on.
test('a navigation menu is readable on a dark section and keeps the text colour on a light one',async()=>{
 const browser=await launch();
 try{
  const {page,errors}=await open(browser,1024);
  const tone=await page.evaluate(async()=>{
   const M=FMDocModel,bar=fill=>{const nav=M.createNode('widget',{frame:{x:0,y:0,w:'auto',h:'auto',layout:'flow'},props:{widget:'web.nav_menu@1',config:{source:'footer',layout:'horizontal'}}});
    return M.createNode('frame',{frame:{x:0,y:0,w:720,h:'auto',layout:'flow'},style:fill?{fill:{type:'solid',color:fill}}:{},props:{flow:{direction:'column',gap:0,padding:[20,20,20,20]}},children:[nav]});};
   const doc=M.createDocument({kind:'view'});doc.root.frame={...doc.root.frame,w:720,h:0,layout:'flow'};doc.settings.paper={size:{w_pt:720}};
   doc.root.children=[bar('#111827'),bar('#ffffff'),bar('')];
   const handle=FMDocRenderer.render(document.getElementById('fmSiteRoot'),{document:doc,mode:'static',widgetContext:{preview:true}});await handle.ready();
   await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
   return [...document.querySelectorAll('.fm-webw-nav')].map(nav=>{const [r,g,b]=getComputedStyle(nav.querySelector('a')).color.match(/[\d.]+/g).map(Number);return r+g+b>600?'light':'dark';});
  });
  assert.deepEqual(tone,['light','dark','dark']);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
