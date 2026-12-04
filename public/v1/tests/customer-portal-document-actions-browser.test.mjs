// The customer portal's document actions (GP-478): "Change selections" goes back to the document's steps, so it is
// offered only when those steps ask the customer to choose something. Signing and paying happen on the document.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const portalDir=new URL('../../customer_portal/',import.meta.url);
const chrome=process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe';

const customerStep=(id,items)=>({id,audience:['customer'],items});
const SIGN_ONLY={workflow:{steps:[customerStep('sign',[{kind:'signature',writes:'outputs.sig'}])]},outputs:{sig:{name:'Pat'}}};
const WITH_CHOICE={workflow:{steps:[
  customerStep('pick',[{kind:'choice',label:'Pick your shingle',writes:'outputs.shingle'}]),
  customerStep('sign',[{kind:'signature',writes:'outputs.sig'}])
]},outputs:{shingle:'architectural',sig:{name:'Pat'}}};

function payload(){
  const project={id:'p1',title:'Pat Lee',name:'Pat Lee',project_title:'Pat Lee',address:'1 Main St, Springfield'};
  const customer={name:'Pat Lee',email:'pat@example.test',phone:''};
  return {
    preview:true,access:{mode:'staff_preview',read_only:true},
    organization:{id:'org1',name:'Acme Roofing',branding:{}},
    portal:{id:'cp1',customer,active_project_id:'p1'},
    project,media:[],
    resources:{documents:[{id:'d1',public_token:'tok-1',title:'Roof proposal',document_type:'proposal',status:'sent',presentation:{mode:'hybrid'}}]},
    tabs:[{id:'summary',label:'Summary'},{id:'documents',label:'Documents'}],
    contact_portal:{customer,active_project_id:'p1',projects:[]}
  };
}

async function openDocument(browser,workflow,{variant=''}={}){
  const page=await browser.newPage({viewport:{width:1280,height:860}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const boot=`window.__CUSTOMER_PORTAL={id:'prev-1',preview:true};
    const payload=${JSON.stringify(payload())};
    window.PlatformAPI={customerPortals:{publicGet:async()=>JSON.parse(JSON.stringify(payload))}};
    window.DocumentsAPI={public:{workflow:async()=>JSON.parse(${JSON.stringify(JSON.stringify(workflow))}),pdfUrl:token=>'/pdf/'+token+'.pdf'}};
    window.FMDocWorkflow={mount(){return {destroy(){}};},helpers:{
      stepVisibleFor:(step,audience)=>(step.audience||[]).includes(audience),itemVisibleFor:()=>true,whenPasses:()=>true}};`;
  await page.route('http://cp.test/**',async route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname.startsWith('/customer_portal/')){
      const file=await readFile(new URL(pathname.slice('/customer_portal/'.length),portalDir));
      return route.fulfill({contentType:pathname.endsWith('.css')?'text/css':'application/javascript; charset=utf-8',body:file});
    }
    if(pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/customer_portal/customer_portal.css"><script>${boot}</script><script defer src="/customer_portal/customer_portal.js"></script></head><body><main id="customerPortalApp" class="cp-shell preview"></main><script src="/customer_portal/boot.js"></script></body></html>`});
    return route.fulfill({status:404,body:''});
  });
  await page.goto(`http://cp.test/${variant?`?v=${variant}`:''}`);
  await page.locator('.cp-tabs-list button',{hasText:'Documents'}).click();
  // The steps arrive after the first draw; choosing the document draws it again with them.
  await page.waitForTimeout(100);
  await page.locator('.cp-doc-card[data-document-token="tok-1"]').click();
  await page.locator('.cp-documents-panel.phase-document').waitFor();
  return {page,errors};
}

test('a document whose steps only ask for a signature offers no "Change selections"', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const {page,errors}=await openDocument(browser,SIGN_ONLY);
    assert.equal(await page.locator('.cp-doc-change-step').count(),0);
    assert.equal(await page.locator('.cp-doc-icon-btn[href="/pdf/tok-1.pdf"]').count(),1,'Download PDF stays');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('a document whose steps ask for a choice offers "Change selections", which goes back to the steps', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const {page,errors}=await openDocument(browser,WITH_CHOICE);
    await page.locator('.cp-doc-change-step').click();
    await page.locator('.cp-documents-panel.phase-workflow').waitFor();
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('v5 on a computer: the actions are a rail of icons beside the document, each labelled on hover', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const {page,errors}=await openDocument(browser,WITH_CHOICE,{variant:5});
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.cp-doc-toolbar-actions')).flexDirection==='column');
    const rail=await page.locator('.cp-doc-toolbar-actions').boundingBox();
    const viewer=await page.locator('.cp-doc-viewer').boundingBox();
    assert.ok(rail.width<=44&&rail.x+rail.width>=viewer.x+viewer.width-1,`a narrow rail at the viewer's right edge ${JSON.stringify({rail,viewer})}`);
    const label=()=>page.$eval('.cp-doc-change-step span',node=>Number(getComputedStyle(node).opacity));
    assert.equal(await label(),0,'the label is hidden until hover');
    await page.locator('.cp-doc-change-step').hover();
    await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('.cp-doc-change-step span')).opacity)===1);
    assert.equal(await page.locator('.cp-doc-icon-btn[title]').count(),0,'no second, native tooltip on Download');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
