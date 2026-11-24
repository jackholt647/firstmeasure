// The project window's contact Phone box takes a phone number only and formats it as it is typed (GP-199: a last name
// typed there was saved as the contact's phone). Runs the functions and the listener from project-request/app.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const source=await readFile(new URL('../../libraries/apps/project-request/app.js',import.meta.url),'utf8');
const chrome=process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe';
const functions=source.slice(source.indexOf('  // The contact Phone box takes a phone number only'),source.indexOf('  function manualProjectTitle(){'));
const refuseListener=source.slice(source.indexOf("    // A letter typed into a contact's Phone box is refused"),source.indexOf("    $('#rOverlay')?.addEventListener('input', (e) => {"));

test('the contact phone is formatted by the Contacts window rule and other numbers keep what was typed', ()=>{
  const format=new Function(functions+';return formatContactPhone;')();
  assert.equal(format('2061234567'),'(206) 123-4567');
  assert.equal(format('12061234567'),'+1 (206) 123-4567');
  assert.equal(format('+1 206 123 4567'),'+1 (206) 123-4567');
  assert.equal(format('206123'),'206-123');
  assert.equal(format('+44 20 7946 0123'),'+44 20 7946 0123');
  assert.equal(format('+44 '),'+44 ');
  // A stored value that is not a number is shown as it is, never blanked.
  assert.equal(format('Winger'),'Winger');
  assert.equal(format(''),'');
});

test('letters cannot be typed or pasted into the contact Phone box', async()=>{
  const browser=await chromium.launch({executablePath:chrome});
  try{
    const page=await browser.newPage();
    await page.setContent('<div id="rOverlay"><form id="rForm"><div class="r-contact-card"><input data-field="name"><input data-field="phone" type="tel"></div></form></div>');
    await page.addScriptTag({content:`(()=>{const $=s=>document.querySelector(s);const projectFormListeners=new AbortController();
${functions}
${refuseListener}
$('#rOverlay').addEventListener('input',e=>{if(e.target.matches('.r-contact-card [data-field="phone"]'))normalizeContactPhoneInput(e.target);});})();`});
    const phone=page.locator('[data-field=phone]');
    await phone.click();
    await page.keyboard.type('206Winger1234567');
    assert.equal(await phone.inputValue(),'(206) 123-4567');
    assert.equal(await phone.evaluate(el=>el.classList.contains('r-phone-refused')),true,'a refused letter is shown');
    await phone.fill('');
    await phone.evaluate(el=>{el.focus();document.execCommand('insertText',false,'Winger 1 206 555 0123');});
    assert.equal(await phone.inputValue(),'+1 (206) 555-0123');
    await phone.fill('');
    await page.keyboard.type('+44 20 7946 0123');
    assert.equal(await phone.inputValue(),'+44 20 7946 0123');
    // The name box is not touched.
    await page.locator('[data-field=name]').click();
    await page.keyboard.type('Jeffrey Winger');
    assert.equal(await page.locator('[data-field=name]').inputValue(),'Jeffrey Winger');
  }finally{await browser.close();}
});
