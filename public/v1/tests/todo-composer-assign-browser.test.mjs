import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
// GP-428: on a phone the to-do composer's assignment and priority panel was a
// cramped cloud of small chips. There it is a priority switch, a search and
// full-width rows with a check (people not on the schedule last), with Done;
// inside a project tray sheet the sheet grows while it is open. Desktop keeps chips.
const page$=async(browser,viewport)=>{
  const page=await browser.newPage({viewport,hasTouch:viewport.width<760}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setContent(`<div class="fm-project-content" data-tray-mode="sheet"><div class="fm-project-tray"><button class="fm-project-tray-grip" onclick="this.parentElement.dataset.sheetSize=this.parentElement.dataset.sheetSize==='full'?'':'full'"></button><div id="list" style="height:600px;display:flex;flex-direction:column"></div></div></div>`);
  await page.evaluate(()=>{
    window.created=[];window.__APP={userOrgId:'org',userId:'user'};
    window.PlatformAPI={
      actionItems:{list:async()=>({items:[]}),create:async(org,item)=>{created.push(item);return {item};}},work:{configuration:async()=>({})},
      workforce:{accessCatalog:async()=>({roles:[]}),users:async()=>({users:[{id:'u_off',name:'Alex Off',email:'alex@x.test'},{id:'u_on',name:'Zed On',email:'zed@x.test'}]}),resourceGroups:async()=>({resource_groups:[]})},
      documents:{getData:async()=>({events:[{kind:'project_work',assigned_user_ids:['u_on']}]})}
    };
  });
  await page.addScriptTag({content:await readFile(new URL('../../libraries/platform-action-items/platform-action-items.js',import.meta.url),'utf8')});
  await page.evaluate(()=>PlatformActionItems.renderTodayList('#list',{orgId:'org',projectId:'p1',scrollItemsOnly:true}));
  return {page,errors};
};
test('to-do composer assignment panel is a list of rows on a phone and chips on a desktop',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const {page,errors}=await page$(browser,{width:433,height:870});
    const panel=page.locator('.pai-assign-panel'),tray=page.locator('.fm-project-tray');
    await page.locator('.pai-assign-toggle').tap();
    await page.waitForSelector('[data-user="u_on"]');
    assert.equal(await tray.getAttribute('data-sheet-size'),'full');
    assert.equal(await page.locator('.pai-items').isVisible(),false);
    assert.deepEqual(await panel.locator('[data-user]').evaluateAll(rows=>rows.map(row=>row.dataset.user)),['u_on','u_off']);
    const row=await panel.locator('[data-user="u_on"]').boundingBox(),box=await panel.boundingBox();
    assert.ok(row.height>=48 && row.width>box.width*.9,`row ${row.width}x${row.height}`);
    assert.equal(await panel.locator('[data-user="u_off"] .pai-chip-detail').textContent(),'Not scheduled on this project');
    assert.ok((await panel.locator('[data-priority="1"]').boundingBox()).height>=40);
    await panel.locator('[data-user="u_on"]').tap();
    await panel.locator('[data-priority="1"]').tap();
    assert.equal(await panel.locator('[data-user="u_on"] .pai-chip-check').evaluate(el=>getComputedStyle(el).display),'grid');
    await panel.locator('.pai-assign-done').tap();
    assert.equal(await panel.isVisible(),false);
    assert.equal(await tray.getAttribute('data-sheet-size'),'');
    await page.locator('.pai-composer input[type=text]').fill('Bring the ladder');
    await page.locator('.pai-add').tap();
    await page.waitForFunction(()=>created.length===1);
    assert.deepEqual(await page.evaluate(()=>[created[0].priority,created[0].assigned_user_ids]),[1,['u_on']]);
    assert.deepEqual(errors,[]);
    await page.close();
    const desk=await page$(browser,{width:1280,height:900});
    await desk.page.locator('.pai-assign-toggle').click();
    await desk.page.waitForSelector('[data-user="u_on"]');
    assert.equal(await desk.page.locator('.fm-project-tray').getAttribute('data-sheet-size'),null);
    assert.ok((await desk.page.locator('[data-user="u_on"]').boundingBox()).height<32);
    assert.equal(await desk.page.locator('.pai-assign-done').isVisible(),false);
    assert.equal(await desk.page.locator('[data-user="u_on"] .pai-chip-check').isVisible(),false);
    assert.deepEqual(desk.errors,[]);
  }finally{await browser.close();}
});
