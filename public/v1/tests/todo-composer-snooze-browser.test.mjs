// GP-427: the to-do composer's submit is dimmed until something is typed, and snoozing a row slides it away into one
// "Snoozed until tomorrow · Undo" line (a later snooze replaces it; Undo puts it back).
// GP-475: the composer is compact: no decorative plus, bare assign/schedule icons, and a small primary plus circle.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

test('composer Add button and the single snoozed line with Undo',async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,channel:process.env.CHROME_PATH?undefined:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:433,height:870}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.setContent('<div id="list" style="height:700px"></div>');
    await page.evaluate(()=>{
      const today=new Date().toISOString().slice(0,10);
      window.__APP={userOrgId:'org',userId:'user'};window.patches=[];window.created=[];
      window.store=[
        {id:'a',title:'Call Jane',kind:'manual',status:'open',due_at:today,assigned_user_ids:['user']},
        {id:'b',title:'Send the proposal',kind:'manual',status:'open',due_at:today,assigned_user_ids:['user']},
        {id:'c',title:'Order shingles',kind:'manual',status:'open',due_at:today,assigned_user_ids:['user']}
      ];
      window.PlatformAPI={work:{configuration:async()=>({})},actionItems:{
        list:async()=>({items:store.map(item=>({...item}))}),
        create:async(org,item)=>{created.push(item);return {action_item:item};},
        patch:async(org,id,data)=>{patches.push({id,...data});Object.assign(store.find(item=>item.id===id),data);return {action_item:store.find(item=>item.id===id)};}
      }};
    });
    await page.addScriptTag({content:await readFile(new URL('../../libraries/platform-action-items/platform-action-items.js',import.meta.url),'utf8')});
    await page.evaluate(()=>{window.list=PlatformActionItems.renderTodayList(document.querySelector('#list'),{orgId:'org',userId:'user',dockDeferredSections:true,showFuture:true});return list.load();});
    await page.getByText('Call Jane',{exact:true}).waitFor();

    const add=page.locator('.pai-add');
    assert.equal(await add.locator('i.fa-plus').count(),1,'the submit is a plus');
    assert.equal((await add.innerText()).trim(),'','no text in the submit');
    assert.equal(await page.locator('.pai-composer-icon').count(),0,'no decorative plus before the input');
    const box=await add.boundingBox();
    assert.ok(box.width<=22&&Math.abs(box.width-box.height)<1,`small circle, got ${box.width}x${box.height}`);
    for(const toggle of ['.pai-assign-toggle','.pai-schedule-toggle']){
      const style=await page.locator(toggle).evaluate(element=>{const s=getComputedStyle(element);return {border:s.borderTopWidth,background:s.backgroundColor};});
      assert.equal(style.border,'0px',`${toggle} has no ring`);
      assert.equal(style.background,'rgba(0, 0, 0, 0)',`${toggle} has no filled circle`);
    }
    const input=await page.locator('.pai-composer input[type=text]').boundingBox(),composer=await page.locator('.pai-composer').boundingBox();
    assert.ok(input.width>composer.width-100,`the input takes the free width (${input.width} of ${composer.width})`);
    assert.equal(await add.getAttribute('aria-label'),'Add to-do');
    assert.equal(await add.isDisabled(),true,'dimmed until something is typed');
    await page.locator('.pai-composer input[type=text]').fill('Measure the porch');
    assert.equal(await add.isDisabled(),false);
    assert.notEqual(await add.evaluate(element=>getComputedStyle(element).backgroundColor),await page.locator('.pai-schedule-toggle').evaluate(element=>getComputedStyle(element).backgroundColor),'the submit is filled, unlike the option toggles');
    await add.click();
    await page.waitForFunction(()=>created.length===1);
    assert.equal(await page.evaluate(()=>created[0].title||created[0].text||''),'Measure the porch');
    await page.waitForFunction(()=>document.querySelector('.pai-add').disabled);

    const row=name=>page.locator('.pai-item-stack',{hasText:name}).first();
    await row('Call Jane').locator('.pai-snooze').click();
    const line=page.locator('.pai-snoozed-line');
    await line.waitFor();
    assert.match(await line.innerText(),/Snoozed until tomorrow · Call Jane/);
    assert.equal(await page.locator('.pai-active-items .pai-item-stack',{hasText:'Call Jane'}).count(),0,'the snoozed row left the list');
    assert.equal(await page.evaluate(()=>document.querySelector('.pai-snoozed-line').nextElementSibling?.dataset.actionItemId),'b','the line sits where the row was');

    await row('Send the proposal').locator('.pai-snooze').click();
    await page.waitForFunction(()=>patches.length===2);
    await page.waitForFunction(()=>/Send the proposal/.test(document.querySelector('.pai-snoozed-line')?.textContent||''));
    assert.equal(await line.count(),1,'one snoozed line at a time');

    await line.getByRole('button',{name:'Undo',exact:true}).click();
    await page.waitForFunction(()=>patches.length===3);
    assert.equal(await page.evaluate(()=>patches[2].id),'b');
    await page.locator('.pai-active-items .pai-item-stack',{hasText:'Send the proposal'}).waitFor();
    assert.equal(await line.count(),0);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
