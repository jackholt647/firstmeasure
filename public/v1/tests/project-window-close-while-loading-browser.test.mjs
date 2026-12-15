// GP-653: a project window can be closed while it is still opening. Its document attaches (with a header of its own,
// still hidden) well before the project is shown; until then the window's controls, the close X above all, stay in the
// opening header the person sees, and they move to the document's header only when it is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const read=p=>readFile(new URL('../../../'+p,import.meta.url),'utf8');
const scripts=await Promise.all(['window-manager.js','window-shell.js','project-windows.js'].map(file=>read('public/libraries/window-manager/'+file)));

async function harness(viewport){
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,channel:process.env.CHROME_PATH ? undefined : 'chrome',headless:true});
  const page=await browser.newPage({viewport});
  await page.route('https://close.test/**',route=>route.fulfill({contentType:'text/html',body:'<main class="main"></main>'}));
  await page.goto('https://close.test/');
  await page.evaluate(()=>{window.Portal={modules:{request:{openingHeader:()=>({title:'Project',identityHtml:'Project',pillsHtml:''})}}};});
  for(const content of scripts)await page.addScriptTag({content});
  await page.evaluate(()=>{window.record=FirstMateProjectWindows.open({id:'project_test'},{tab:'viewer'});});
  await page.waitForFunction(()=>record.frame.contentDocument?.querySelector('main.main'));
  // The project's document attaches its own (hidden) header, as project-request's ensureProjectWindow does.
  await page.evaluate(()=>{
    const child=record.frame.contentWindow,doc=child.document;
    const element=doc.createElement('section'),header=doc.createElement('header');header.className='r-window-bar';
    const title=doc.createElement('span'),actions=doc.createElement('div');actions.className='r-window-bar-actions';
    header.append(title,actions);element.append(header);doc.body.append(element);
    window.childWindow=FirstMateProjectWindows.attach(record.token,child,{element,host:doc.body,header,title,controlsHost:actions,customChrome:true,presentationModes:true,allowFullscreen:false,name:'project',mode:'modal'});
  });
  const where=()=>page.evaluate(()=>{
    const close=document.querySelector('.fm-project-window-loading [data-window-action=close]') || record.frame.contentDocument.querySelector('[data-window-action=close]');
    return close?.ownerDocument===document ? (record.loading.isConnected && !record.loading.hidden ? 'opening header' : 'detached') : close ? 'project header' : 'missing';
  });
  return {browser,page,where};
}

for(const [name,viewport] of [['desktop',{width:1400,height:900}],['phone',{width:390,height:844}]]){
  test(`${name}: the close X stays in the opening header while the project loads, and closes the window at once`, async()=>{
    const {browser,page,where}=await harness(viewport);
    try{
      assert.equal(await page.evaluate(()=>record.childAttached),true);
      assert.equal(await where(),'opening header');
      await page.locator('.fm-project-window-loading [data-window-action=close]').click();
      assert.equal(await page.evaluate(()=>FirstMateProjectWindows.size),0);
      assert.equal(await page.locator('.fm-project-window-layer').count(),0);
      assert.equal(await page.evaluate(()=>record.ready),null,'ready settles with nothing');
    }finally{await browser.close();}
  });
}

test('the controls move to the project header once it is shown', async()=>{
  const {browser,page,where}=await harness({width:1400,height:900});
  try{
    await page.evaluate(()=>childWindow.setVisible(true));
    assert.equal(await page.evaluate(()=>record.loading.isConnected),false);
    assert.equal(await where(),'project header');
    assert.equal(await page.evaluate(()=>record.frame.contentDocument.querySelectorAll('.fm-window-controls').length),1);
  }finally{await browser.close();}
});
