import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// GP-648: Settings draws its `.li-switch` toggles both inside a <label> and as a bare <span> beside one (Money › Payments
// "Sales tax", payment rails, document requirements). A click on the switch itself must toggle the checkbox either way.
test('a click on a Settings .li-switch toggles its checkbox with or without a wrapping label', async () => {
  const company=await readFile(new URL('../../libraries/apps/settings/company.js',import.meta.url),'utf8');
  const rules=company.split('\n').map(line=>line.trim()).filter(line=>/^\.li-(switch|slider)\b/.test(line));
  assert.ok(rules.some(rule=>rule.startsWith('.li-switch input{')),'company.js styles the switch checkbox');
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try {
    const page=await browser.newPage();
    await page.setContent(`<style>${rules.join('\n')}</style>
      <div id="bare"><label for="bareInput">Sales tax</label> <span class="li-switch"><input type="checkbox" id="bareInput"><span class="li-slider"></span></span></div>
      <label id="wrapped"><span>Include PDF</span> <span class="li-switch"><input type="checkbox" id="wrappedInput"><span class="li-slider"></span></span></label>`);
    let changes=0;
    await page.exposeFunction('changed',()=>{changes++;});
    await page.evaluate(()=>document.querySelectorAll('input').forEach(input=>input.addEventListener('change',()=>window.changed())));
    for (const id of ['bareInput','wrappedInput']) {
      const box=await page.locator(`#${id}`).locator('xpath=..').boundingBox();
      for (const x of [0.2,0.5,0.8]) {
        const before=await page.locator(`#${id}`).isChecked();
        await page.mouse.click(box.x+box.width*x,box.y+box.height/2);
        assert.equal(await page.locator(`#${id}`).isChecked(),!before,`${id}: a click at ${x} of the switch toggles it once`);
      }
    }
    assert.equal(changes,6,'every click fires one change event (the settings autosave listens for it)');
  } finally {await browser.close();}
});
