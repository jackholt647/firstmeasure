// GP-510: the contact window's relationship picker is a dropdown over the details (and Call/Text/Email), not a panel
// that pushes them down: search and New at once, an X to close, the same button closes it, and "Other" with a label.
// RELATIONSHIP_SHOTS=<dir> also saves screenshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const lib=new URL('../../libraries/',import.meta.url);
const CHROME=process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const UA='Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36';
const PHONE={viewport:{width:390,height:844},userAgent:UA,isMobile:true,hasTouch:true,deviceScaleFactor:2};
const shot=async(page,name)=>{if(process.env.RELATIONSHIP_SHOTS)await page.screenshot({path:`${process.env.RELATIONSHIP_SHOTS}/${name}.png`});};
const box=locator=>locator.evaluate(e=>{const r=e.getBoundingClientRect();return{top:Math.round(r.top),bottom:Math.round(r.bottom),left:Math.round(r.left),right:Math.round(r.right)};});

async function contactWindow(browser,options,{noBusinesses=false}={}){
 const context=await browser.newContext(options),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://contact.test/**',r=>r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}main{position:relative;width:100vw;height:100vh}</style><main class="main"><div id="mainPanels"></div></main>'}));
 // Libraries the window loads on demand (the view editor) come from this checkout.
 await page.route('https://contact.test/libraries/**',async r=>r.fulfill({contentType:'text/javascript',body:await readFile(new URL(new URL(r.request().url()).pathname.replace('/libraries/',''),lib),'utf8')}));
 await page.goto('https://contact.test/');
 await page.evaluate(noBusinesses=>{
  const people=[{contact_id:'c2',name:'Jamie Morgan',contact_kind:'human'},{contact_id:'c3',name:'Morgan & Sons Roofing',contact_kind:'org'},{contact_id:'c4',name:'Riley Chen',contact_kind:'human'},{contact_id:'c1',name:'Avery Morgan',contact_kind:'human'}].filter(p=>!noBusinesses||p.contact_kind!=='org');
  window.Portal={cfg:{orgId:'org'},modules:{},ui:{showToast(){}},PhotoFeed:{mountProjectGallery(node){node.innerHTML='<p>Media</p>';}}};
  window.PlatformAPI={contacts:{
   settings:async()=>({settings:{tags:[]}}),projects:async()=>({projects:[]}),media:async()=>({media:[]}),
   options:async(_o,kind)=>{window.optionKinds=[...(window.optionKinds||[]),kind];return {contacts:people.filter(p=>kind==='either'||p.contact_kind===kind)};},
   get:async(_o,ref)=>{const id=ref?.contact_id||ref;const p=people.find(p=>p.contact_id===id);return {contact:{id,name:p?.name||'Someone',contact_kind:p?.contact_kind||'human',phone:'(555) 010-0000'}};},
   create:async(_o,contact)=>{window.created=contact;return {contact:{id:'c9',...contact}};},
   update:async(_o,id,changes)=>{(window.saved=window.saved||[]).push(changes);return {contact:{id,...changes}};}
  },media:{fileUrl:()=>''}};
 },noBusinesses);
 for(const file of ['window-manager/window-manager.js','window-manager/window-shell.js','apps/contacts/modal.js'])await page.addScriptTag({content:await readFile(new URL(file,lib),'utf8')});
 await page.evaluate(()=>Portal.modules.contacts.open({id:'c1',name:'Avery Morgan',first_name:'Avery',last_name:'Morgan',phone:'5552013344',email:'avery@example.test'},{projects:[],projectsComplete:true}));
 await page.waitForSelector('#fmContactOverlay.active');
 await page.waitForTimeout(400);
 return {context,page,errors};
}
const lastSaved=page=>page.evaluate(()=>window.saved?.at(-1)?.custom_field_values?.relationships);

test('relationship picker: a dropdown over Call/Text/Email with search and New at once, X and the same button close it, Escape closes only it',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const {page,errors,context}=await contactWindow(browser,{viewport:{width:1600,height:1000}});
  assert.deepEqual(await page.locator('.fm-contact-relationship-actions button').allTextContents(),['Employer','Spouse','Other']);
  const call=await box(page.locator('#fmContactCall'));
  await page.locator('[data-add-relationship="spouse"]').click();
  const pop=page.locator('#fmContactRelationshipPanel');
  await page.waitForSelector('.fm-contact-rel-pop-option');
  assert.equal(await page.locator('[data-add-relationship="spouse"]').getAttribute('aria-expanded'),'true');
  assert.equal(await page.evaluate(()=>document.activeElement?.matches('[data-relationship-search]')),true,'the search box is ready to type in');
  assert.equal(await pop.getByRole('button',{name:'New'}).isVisible(),true,'New is there at once');
  assert.equal(await pop.getByText('Search existing contacts').count(),0);
  assert.equal(await pop.getByText('Cancel').count(),0);
  assert.equal(await pop.locator('[data-relationship-close][aria-label="Close"]').isVisible(),true,'an X closes it');
  assert.deepEqual(await pop.locator('.fm-contact-rel-pop-option').allTextContents(),['Jamie Morgan','Riley Chen'],'people only for a spouse, never the contact itself');
  assert.deepEqual(await box(page.locator('#fmContactCall')),call,'Call/Text/Email do not move');
  const p=await box(pop),anchor=await box(page.locator('.fm-contact-relationship-actions'));
  assert.ok(p.top>=anchor.bottom&&p.top-anchor.bottom<=10,`it drops down under the buttons: ${JSON.stringify({p,anchor})}`);
  assert.equal(await pop.evaluate(e=>getComputedStyle(e).position),'absolute');
  await page.waitForTimeout(250);
  await shot(page,'desktop-spouse');
  await page.locator('[data-relationship-search]').fill('ril');
  assert.deepEqual(await pop.locator('.fm-contact-rel-pop-option').allTextContents(),['Riley Chen']);
  // The same button closes it, with the shrink animation.
  await page.locator('[data-add-relationship="spouse"]').click();
  assert.equal(await page.locator('.fm-contact-rel-pop.closing').count(),1,'closing animates');
  await page.waitForSelector('#fmContactRelationshipPanel',{state:'detached'});
  assert.equal(await page.locator('[data-add-relationship="spouse"]').getAttribute('aria-expanded'),'false');
  // X closes it.
  await page.locator('[data-add-relationship="employer"]').click();
  await page.waitForSelector('.fm-contact-rel-pop-option');
  assert.deepEqual(await pop.locator('.fm-contact-rel-pop-option').allTextContents(),['Morgan & Sons Roofing'],'organizations only for an employer');
  await pop.locator('[data-relationship-close]').click();
  await page.waitForSelector('#fmContactRelationshipPanel',{state:'detached'});
  // Escape closes the picker, not the contact window.
  await page.locator('[data-add-relationship="employer"]').click();
  await page.waitForSelector('.fm-contact-rel-pop-option');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#fmContactRelationshipPanel',{state:'detached'});
  assert.equal(await page.locator('#fmContactOverlay.active').count(),1,'the contact stays open');
  // Picking links the contact.
  await page.locator('[data-add-relationship="employer"]').click();
  await pop.locator('.fm-contact-rel-pop-option',{hasText:'Morgan & Sons'}).click();
  await page.waitForSelector('#fmContactRelationshipPanel',{state:'detached'});
  await page.waitForFunction(()=>window.saved?.length,null,{timeout:3000});
  assert.deepEqual((await lastSaved(page)).employer,{contact_id:'c3'});
  assert.match(await page.locator('.fm-contact-relationship-match').first().textContent(),/Employer.*Morgan & Sons Roofing/);
  assert.equal(await page.locator('.fm-contact-relationship-open i.fa-building').count(),1,'a linked business shows a building');
  assert.deepEqual(errors,[]);
  await context.close();
 }finally{await browser.close();}
});

test('relationship picker: Other takes a label, links any contact, lists each with its label and removes one; New creates and links',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const {page,errors,context}=await contactWindow(browser,{viewport:{width:1600,height:1000}});
  const pop=page.locator('#fmContactRelationshipPanel');
  await page.locator('[data-add-relationship="other"]').click();
  await page.waitForSelector('.fm-contact-rel-pop-option');
  assert.equal(await page.evaluate(()=>document.activeElement?.matches('[data-relationship-label]')),true,'the label comes first');
  assert.deepEqual(await pop.locator('.fm-contact-rel-pop-option').allTextContents(),['Jamie Morgan','Morgan & Sons Roofing','Riley Chen'],'people and organizations');
  await pop.locator('.fm-contact-rel-pop-option',{hasText:'Jamie'}).click();
  assert.equal(await pop.locator('[data-relationship-label].invalid').count(),1,'a label is needed first');
  await pop.locator('[data-relationship-label]').fill('Brother');
  await shot(page,'desktop-other');
  await pop.locator('.fm-contact-rel-pop-option',{hasText:'Jamie'}).click();
  await page.waitForFunction(()=>window.saved?.length,null,{timeout:3000});
  assert.deepEqual((await lastSaved(page)).other,[{contact_id:'c2',label:'Brother'}]);
  // New: the typed search fills the name; Create and link adds a second "other".
  await page.locator('[data-add-relationship="other"]').click();
  await pop.locator('[data-relationship-label]').fill('Accountant');
  await pop.locator('[data-relationship-search]').fill('Dana Price');
  await pop.getByRole('button',{name:'New'}).click();
  assert.equal(await pop.locator('[data-related-first]').inputValue(),'Dana');
  assert.equal(await pop.locator('[data-related-last]').inputValue(),'Price');
  await shot(page,'desktop-new');
  await pop.locator('[data-related-create]').click();
  await page.waitForSelector('#fmContactRelationshipPanel',{state:'detached'});
  assert.equal(await page.evaluate(()=>window.created.contact_kind),'human');
  await page.waitForFunction(()=>window.saved?.at(-1)?.custom_field_values?.relationships?.other?.length===2,null,{timeout:3000});
  assert.deepEqual((await lastSaved(page)).other,[{contact_id:'c2',label:'Brother'},{contact_id:'c9',label:'Accountant'}]);
  await page.waitForFunction(()=>document.querySelectorAll('.fm-contact-relationship-match').length===2);
  assert.deepEqual(await page.locator('.fm-contact-relationship-details strong').allTextContents(),['Brother','Accountant']);
  await page.locator('[data-remove-relationship="other:c2"]').click();
  await page.waitForFunction(()=>window.saved?.at(-1)?.custom_field_values?.relationships?.other?.length===1,null,{timeout:3000});
  assert.deepEqual((await lastSaved(page)).other,[{contact_id:'c9',label:'Accountant'}]);
  assert.deepEqual(errors,[]);
  await context.close();
 }finally{await browser.close();}
});

// GP-529: Employer listed only businesses with nothing saying so; an organization with none saw "No contacts yet".
test('relationship picker: a filter beside the X names what is listed, switches people and businesses, and the empty state offers the other kind',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const {page,errors,context}=await contactWindow(browser,{viewport:{width:1600,height:1000}},{noBusinesses:true});
  const pop=page.locator('#fmContactRelationshipPanel'),filter=pop.locator('[data-relationship-filter]');
  await page.locator('[data-add-relationship="employer"]').click();
  await page.waitForSelector('.fm-contact-rel-pop-empty:not(:has-text("Loading"))');
  assert.equal((await filter.textContent()).trim(),'Businesses','the chip says an employer lists businesses');
  assert.equal(await pop.locator('[data-relationship-search]').getAttribute('placeholder'),'Search businesses');
  assert.match(await pop.locator('.fm-contact-rel-pop-empty').textContent(),/No businesses yet\. Show people too/);
  await shot(page,'employer-empty');
  await pop.getByRole('button',{name:'Show people too'}).click();
  assert.equal((await filter.textContent()).trim(),'All');
  assert.deepEqual(await pop.locator('.fm-contact-rel-pop-option').allTextContents(),['Jamie Morgan','Riley Chen']);
  assert.deepEqual(await page.evaluate(()=>window.optionKinds),['either'],'loaded once, filtered in the page');
  // The menu: untick Businesses (people only); unticking the only kind left switches to the other.
  await filter.click();
  await shot(page,'employer-filter-menu');
  await pop.locator('[data-relationship-kind="org"]').click();
  assert.equal((await filter.textContent()).trim(),'People');
  assert.equal(await pop.locator('[data-relationship-kind="human"]').getAttribute('aria-checked'),'true');
  assert.equal(await pop.locator('[data-relationship-kind="org"]').getAttribute('aria-checked'),'false');
  await pop.locator('[data-relationship-kind="human"]').click();
  assert.equal((await filter.textContent()).trim(),'Businesses');
  await pop.locator('[data-relationship-kind="human"]').click();
  await pop.locator('[data-relationship-kind="org"]').click();
  assert.equal((await filter.textContent()).trim(),'People');
  // Escape closes the menu first, then the picker.
  await page.keyboard.press('Escape');
  assert.equal(await pop.locator('[data-relationship-kinds-menu]').isHidden(),true);
  assert.equal(await pop.count(),1);
  // New follows the filter: a person employer has first and last name.
  await pop.locator('[data-relationship-search]').fill('Pat Lee');
  await pop.getByRole('button',{name:'New'}).click();
  assert.equal(await pop.locator('[data-related-last]').inputValue(),'Lee');
  await pop.locator('[data-relationship-back]').click();
  await pop.locator('[data-relationship-search]').fill('');
  await pop.locator('.fm-contact-rel-pop-option',{hasText:'Riley'}).click();
  await page.waitForSelector('#fmContactRelationshipPanel',{state:'detached'});
  assert.equal(await page.locator('.fm-contact-relationship-open i.fa-user').count(),1,'a linked person shows a person icon');
  assert.deepEqual(errors,[]);
  await context.close();
 }finally{await browser.close();}
});

test('relationship picker on a phone: fits the screen and lies over the footer bar',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const {page,errors,context}=await contactWindow(browser,PHONE);
  await page.locator('[data-add-relationship="spouse"]').scrollIntoViewIfNeeded();
  await page.locator('[data-add-relationship="spouse"]').tap();
  await page.waitForSelector('.fm-contact-rel-pop-option');
  await page.waitForTimeout(250);
  const p=await box(page.locator('#fmContactRelationshipPanel'));
  assert.ok(p.left>=0&&p.right<=390&&p.top>=0&&p.bottom<=844,`inside the screen: ${JSON.stringify(p)}`);
  const top=await page.evaluate(()=>{const r=document.querySelector('#fmContactRelationshipPanel').getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest('#fmContactRelationshipPanel')!==null;});
  assert.equal(top,true,'nothing covers it');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await shot(page,'phone-spouse');
  await page.locator('[data-add-relationship="spouse"]').tap();
  await page.waitForSelector('#fmContactRelationshipPanel',{state:'detached'});
  assert.deepEqual(errors,[]);
  await context.close();
 }finally{await browser.close();}
});
