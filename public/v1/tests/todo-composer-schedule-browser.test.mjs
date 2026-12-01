import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
// GP-426: the to-do composer's schedule panel was a bare datetime-local input,
// an empty dropdown on Android. It is a labelled date field with quick picks
// and an optional time, and a date alone saves as a date-only due.
test('to-do composer schedules with quick picks, a labelled date and an optional time',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
      const page=await browser.newPage({viewport}),errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.setContent('<div id="list" style="width:360px"></div>');
      await page.evaluate(()=>{
        window.created=[];window.__APP={userOrgId:'org',userId:'user'};
        window.PlatformAPI={actionItems:{list:async()=>({items:[]}),create:async(org,item)=>{created.push(item);return {item};}},work:{configuration:async()=>({})}};
      });
      await page.addScriptTag({content:await readFile(new URL('../../libraries/platform-action-items/platform-action-items.js',import.meta.url),'utf8')});
      await page.evaluate(()=>PlatformActionItems.renderTodayList('#list',{orgId:'org'}));
      const panel=page.locator('.pai-schedule-panel');
      await page.locator('.pai-schedule-toggle').click();
      assert.equal(await panel.isVisible(),true);
      assert.equal(await panel.locator('input[type=datetime-local]').count(),0);
      assert.equal(await panel.locator('[data-due-date-text]').textContent(),'Pick a date');
      assert.equal(await panel.locator('[data-due-time-text]').textContent(),'Add a time (optional)');
      assert.equal(await panel.locator('.pai-schedule-clear').isVisible(),false);
      const day=offset=>page.evaluate(offset=>{const d=new Date();d.setDate(d.getDate()+offset);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;},offset);
      await panel.getByRole('button',{name:'Next week',exact:true}).click();
      assert.equal(await panel.locator('[data-due-date]').inputValue(),await day(7));
      assert.match(await panel.locator('[data-due-date-text]').textContent(),/\d/);
      assert.equal(await page.locator('.pai-schedule-toggle').evaluate(el=>el.classList.contains('active')),true);
      await page.locator('.pai-composer input[type=text]').fill('Order shingles');
      await page.locator('.pai-add').click();
      await page.waitForFunction(()=>created.length===1);
      assert.equal(await page.evaluate(()=>created[0].due_at),await day(7));
      await page.waitForFunction(()=>!document.querySelector('.pai-composer.is-saving'));
      await page.locator('.pai-schedule-toggle').click();
      assert.equal(await panel.locator('[data-due-date-text]').textContent(),'Pick a date');
      await panel.getByRole('button',{name:'Tomorrow',exact:true}).click();
      await panel.locator('[data-due-time]').fill('14:30');
      assert.equal(await panel.locator('[data-due-time-text]').textContent(),await page.evaluate(()=>new Date('2000-01-01T14:30').toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})));
      await page.locator('.pai-composer input[type=text]').fill('Call the supplier');
      await page.locator('.pai-add').click();
      await page.waitForFunction(()=>created.length===2);
      assert.equal(await page.evaluate(()=>created[1].due_at),await page.evaluate(date=>new Date(`${date}T14:30`).toISOString(),await day(1)));
      await page.waitForFunction(()=>!document.querySelector('.pai-composer.is-saving'));
      await page.locator('.pai-schedule-toggle').click();
      await panel.getByRole('button',{name:'Today',exact:true}).click();
      await panel.locator('.pai-schedule-clear').click();
      assert.equal(await panel.locator('[data-due-date]').inputValue(),'');
      assert.equal(await page.locator('.pai-schedule-toggle').evaluate(el=>el.classList.contains('active')),false);
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }finally{await browser.close();}
});
