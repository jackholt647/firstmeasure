// GP-592: every navigation re-applies the whole route, so a minimized project the route still names was opened again
// from it whenever another app switched a sub-tab (Payroll's Pay runs, Timesheets, ...), and since GP-544 that restored
// it. A minimized window comes back from a route only when the route has just come to name it (Back/Forward) or the
// navigation named it (a link to the project); opening it any other way still brings it back (GP-544).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const read=p=>readFile(new URL('../../../'+p,import.meta.url),'utf8');
const scripts=await Promise.all(['window-manager.js','window-shell.js','project-windows.js'].map(file=>read('public/libraries/window-manager/'+file)));

test('re-applying an unchanged route leaves a minimized project minimized; naming it brings it back', async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,channel:process.env.CHROME_PATH ? undefined : 'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1400,height:900}});
    await page.route('https://minimized.test/**',route=>route.fulfill({contentType:'text/html',body:'<main class="main"></main>'}));
    await page.goto('https://minimized.test/');
    await page.evaluate(()=>{
      const route={tab:'payroll'};
      const emit=()=>window.dispatchEvent(new CustomEvent('fm:route-state:updated',{detail:{route:{...route}}}));
      window.Portal={modules:{request:{openingHeader:()=>({title:'Project',identityHtml:'Project',pillsHtml:''})}},routeState:{
        get:()=>({...route}),
        set:patch=>{for(const [key,value] of Object.entries(patch)){if(value)route[key]=value;else delete route[key];}emit();return {...route};}
      }};
      window.__route=route;
    });
    for(const content of scripts)await page.addScriptTag({content});
    const mode=()=>page.evaluate(()=>FirstMateProjectWindows.list()[0].mode);
    const minimize=()=>page.evaluate(()=>FirstMateProjectWindows.list()[0].minimize());
    // What the project route handler does on every navigation: open the routed project with fromRoute.
    const applyRoute=(named=[])=>page.evaluate(named=>FirstMateProjectWindows.open({id:Portal.routeState.get().project},{fromRoute:true,routeNamed:named.includes('project')}),named);
    await page.evaluate(()=>FirstMateProjectWindows.open({id:'project_a'},{}));
    assert.equal(await page.evaluate(()=>Portal.routeState.get().project),'project_a');
    await minimize();
    assert.equal(await mode(),'minimized');

    // Payroll switches to Pay runs: the route still names the project, and it stays minimized.
    await page.evaluate(()=>Portal.routeState.set({payrollView:'runs'}));
    await applyRoute(['tab','payrollView']);
    assert.equal(await mode(),'minimized');
    await page.evaluate(()=>Portal.routeState.set({payrollView:'timesheets'}));
    await applyRoute(['tab','payrollView']);
    await applyRoute();
    assert.equal(await mode(),'minimized','an unchanged route applied again (session refresh, flags) leaves it too');

    // A link to the project (the navigation names it) brings it back.
    await applyRoute(['project','projectTab']);
    assert.notEqual(await mode(),'minimized');

    // Back to a route without the project and Forward to it again: the route has just come to name it.
    await minimize();
    await page.evaluate(()=>Portal.routeState.set({project:null}));
    await page.evaluate(()=>Portal.routeState.set({project:'project_a'}));
    await applyRoute();
    assert.notEqual(await mode(),'minimized');

    // Only once: the next unchanged apply leaves it where the person put it.
    await minimize();
    await applyRoute();
    assert.equal(await mode(),'minimized');

    // Opening it any other way (a project card, search) brings it back (GP-544).
    await page.evaluate(()=>FirstMateProjectWindows.open({id:'project_a'},{}));
    assert.notEqual(await mode(),'minimized');
  }finally{await browser.close();}
});
