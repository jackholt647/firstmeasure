// GP-557: one contact identity. Whatever an opener hands the contact window (a search row, a project's contact card,
// the phone tray, a notification), the window works on the stored record read by id: its profile photo and fields
// come from the record, a save sends only what the window changed, an id that is no contact never gets media or a
// record of its own, and a failed save after a photo upload is never reported as "Saved".
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const lib=new URL('../../libraries/',import.meta.url);
const CHROME=process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function contactPage(browser){
 const page=await browser.newPage({viewport:{width:1500,height:950}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://contact.test/**',r=>r.fulfill({contentType:'text/html',body:'<style>body{margin:0}main{position:relative;width:100vw;height:100vh}</style><main class="main"><div id="mainPanels"></div></main>'}));
 await page.route('https://contact.test/libraries/**',async r=>r.fulfill({contentType:'text/javascript',body:await readFile(new URL(new URL(r.request().url()).pathname.replace('/libraries/',''),lib),'utf8')}));
 await page.goto('https://contact.test/');
 await page.evaluate(()=>{
  const stored={
   c1:{id:'c1',contact_kind:'human',name:'Kevin Turner',first_name:'Kevin',last_name:'Turner',email:'kevin@example.test',phone:'513-555-1420',address:'',
    tags:['vip'],time_zone:'America/New_York',company:'Turner Roofing',notes:'Gate code 42',birthday:'',profile_media_id:'m_profile',
    custom_field_values:{profile_photo:{media_id:'m_profile'}},revision:3}
  };
  window.calls={get:[],media:[],update:[],create:[]};
  window.failUpdate=false;
  window.Portal={cfg:{orgId:'org'},modules:{},ui:{showToast(){}},navigation:{replace(route){(window.replaced=window.replaced||[]).push(route);}},PhotoFeed:{mountProjectGallery(node){node.innerHTML='<p>Media</p>';}}};
  window.PlatformAPI={contacts:{
   settings:async()=>({settings:{tags:[{id:'vip',label:'VIP'}]}}),
   get:async(_o,ref)=>{const id=ref?.contact_id||ref;calls.get.push(id);if(!stored[id])throw Object.assign(Error('The contact is not available in this organization.'),{status:404,code:'contact_not_found'});return {contact:structuredClone(stored[id]),project_ids:['p1']};},
   media:async(_o,id)=>{calls.media.push(id);return {media:[]};},
   create:async(_o,contact)=>{calls.create.push(contact);return {contact:{...contact}};},
   update:async(_o,id,changes)=>{calls.update.push({id,changes});if(failUpdate)throw Object.assign(Error('Media must belong to this record\'s library.'),{status:400,code:'media_reference_owner'});return {contact:{...stored[id],...changes}};}
  },media:{fileUrl:(_o,id)=>'https://contact.test/media/'+id,thumbnailUrl:(_o,id)=>'https://contact.test/thumb/'+id,upload:async()=>({media:{id:'m_new'}})}};
 });
 for(const file of ['window-manager/window-manager.js','window-manager/window-shell.js','apps/contacts/modal.js'])await page.addScriptTag({content:await readFile(new URL(file,lib),'utf8')});
 return {page,errors};
}

test('a partial copy of a contact opens the stored record, photo and all, and a save sends only what changed',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const {page,errors}=await contactPage(browser);
  // What a project's contact card or the phone tray hands over: an id, a name and a phone, nothing else.
  await page.evaluate(()=>Portal.modules.contacts.open({id:'c1',name:'K Turner',phone:'513-555-1420',project_id:'p1'},{projects:[]}));
  await page.waitForSelector('#fmContactOverlay.active');
  assert.equal(await page.locator('#fmContactFirstName').inputValue(),'Kevin');
  assert.equal(await page.locator('#fmContactEmail').inputValue(),'kevin@example.test');
  assert.equal(await page.locator('#fmContactProfile img').getAttribute('src'),'https://contact.test/thumb/m_profile','the profile photo comes from the record');
  await page.locator('#fmContactEmail').fill('kevin.turner@example.test');
  await page.locator('#fmContactEmail').dispatchEvent('input');
  await page.waitForFunction(()=>calls.update.length>0,null,{timeout:5000});
  const {id,changes}=await page.evaluate(()=>calls.update[0]);
  assert.equal(id,'c1');
  assert.equal(changes.email,'kevin.turner@example.test');
  for(const kept of ['tags','time_zone','company','notes','birthday','custom_field_values'])assert.ok(!(kept in changes),`${kept} was not touched, so it is not sent`);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('an id that is no contact (an old search or project-copy id) never gets media or a record of its own',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const {page,errors}=await contactPage(browser);
  // Opened from an address naming it: nothing opens and the address forgets it.
  assert.equal(await page.evaluate(()=>Portal.modules.contacts.open({id:'project_demo:contact:0'},{fromRoute:true})),false);
  assert.equal(await page.locator('#fmContactOverlay.active').count(),0);
  assert.deepEqual(await page.evaluate(()=>window.replaced),[{contact:null}]);
  // Opened from a stale row with details: a new contact with those details and an id of its own.
  await page.evaluate(()=>Portal.modules.contacts.open({id:'project_demo:contact:0',name:'Kevin Turner',email:'kevin@example.test'},{projects:[]}));
  await page.waitForSelector('#fmContactOverlay.active');
  assert.equal(await page.locator('#fmContactEmail').inputValue(),'kevin@example.test');
  await page.evaluate(()=>Portal.modules.contacts.setLayout({panes:[{tab:'media'}]}));
  await page.locator('#fmContactLastName').fill('Turner Jr');
  await page.locator('#fmContactLastName').dispatchEvent('input');
  await page.waitForFunction(()=>calls.create.length>0,null,{timeout:5000});
  const created=await page.evaluate(()=>calls.create[0]);
  assert.notEqual(created.id,'project_demo:contact:0');
  assert.match(created.id,/^contact_/);
  assert.ok(!(await page.evaluate(()=>calls.media)).includes('project_demo:contact:0'),'no media is read for an id that is no contact');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('a profile photo whose save fails says why, never "Saved"',async()=>{
 const browser=await chromium.launch({executablePath:CHROME,headless:true});
 try{
  const {page}=await contactPage(browser);
  await page.evaluate(()=>Portal.modules.contacts.open({id:'c1'},{projects:[]}));
  await page.waitForSelector('#fmContactOverlay.active');
  await page.evaluate(()=>{window.failUpdate=true;});
  // A picture the cropper cannot read uploads as it is, through the ordinary profile upload.
  await page.locator('#fmContactPhotoUpload').setInputFiles({name:'face.png',mimeType:'image/png',buffer:Buffer.from('not a picture')});
  await page.waitForFunction(()=>calls.update.some(call=>call.changes.custom_field_values?.profile_photo?.media_id==='m_new'),null,{timeout:5000});
  await page.waitForTimeout(200);
  const meta=await page.locator('#fmContactOverlay').innerText();
  assert.match(meta,/Media must belong/);
  assert.doesNotMatch(meta,/\bSaved\b/);
 }finally{await browser.close();}
});
