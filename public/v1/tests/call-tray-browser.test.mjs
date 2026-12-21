// GP-694: a call-list entry opens in the call tray (comms/call-tray.js), not the phone: who and what the call is about,
// the number and Start call, the script, and their texts; no dialer, contacts or voicemail. Without FirstMate calling
// (comms.voice off) the phone is never shown: its launcher is hidden and every call opens in the call tray.
// CALL_TRAY_SCREENSHOTS=<dir> writes desktop and phone screenshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const library=file=>readFile(new URL('../../libraries/'+file,import.meta.url),'utf8');
const shots=process.env.CALL_TRAY_SCREENSHOTS;

async function setUp(browser,{voice,viewport,isMobile=false}){
  const context=await browser.newContext({viewport,isMobile,hasTouch:isMobile}),page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.stack||error.message));
  await page.route('https://phone.test/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'+(shots?'<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">':'')+'<style>body{margin:0;font-family:Arial,sans-serif}.main{height:100vh;position:relative}</style><main class="main"><header id="platformTopbar" style="height:50px"></header><div id="platformPhoneSlot"><button id="platformPhoneBtn">Phone</button></div><div id="mainPanels"></div></main>'}));
  await page.goto('https://phone.test');
  await page.evaluate(voice=>{
    window.__APP={orgId:'org-test',userId:'user-test'};
    window.Portal={appFlags:{has:()=>true,value:(_app,key)=>key==='voice'?voice:null},can:()=>true,modules:{},navigation:{registerSchema(){},registerHandler(){},push(){},replace(){}},project:id=>{window.openedProject=id;}};
    window.PlatformAPI={projects:{listForContact:async()=>({documents:[]}),list:async()=>({documents:[]})},media:{fileUrl:(_org,id)=>`/media/${id}`}};
    window.TelnyxWebRTC={TelnyxRTC:class{constructor(){this.handlers={};}on(n,cb){this.handlers[n]=cb;}connect(){this.handlers['telnyx.ready']?.();}async setAudioSettings(){}disconnect(){}}};
    window.created=[];
    window.CommsAPI={customer:async(_org,path,data)=>{
      if(path==='voice/status')return {voice_feature:voice,settings:{enabled:voice,require_disposition:true,allowed_destination_countries:['US'],allowed_country_prefixes:['+1']},permissions:{manage:true},numbers:voice?[{phone_number:'+12065550199',label:'Main line',status:'active'}]:[],sms_numbers:[{phone_number:'+12065550199',label:'Main line'}],default_number:'+12065550199'};
      if(path==='voice/endpoint/token')return {token:'fixture',expires_at:new Date(Date.now()+3600000).toISOString()};
      if(path.startsWith('call-context'))return {projects:[]};
      if(path==='call-lists/queue')return {columns:[]};
      if(path==='calls'){window.created.push(data);return {call:{id:'call-one',customer_name:'Jordan Moreau',customer_number:data.customer_number,state:data.mode==='browser'?'agent_connecting':'created',mode:data.mode,owner_user_id:'user-test',wrap_up_state:'draft',direction:'outbound',project_id:data.project_id,entry_id:data.entry_id,metadata:{purpose:'Roof estimate follow-up'}}};}
      if(path.startsWith('calls/'))return {call:{id:'call-one',state:'created',mode:'external',owner_user_id:'user-test',wrap_up_state:'draft',metadata:{}},participants:[],operations:[]};
      return {};
    },customerUrl:(_org,path)=>`https://phone.test/v1/comms/organizations/org-test/${path}`,
    inbox:async()=>({conversations:[{id:'text-one',channel:'sms',contact_name:'Jordan Moreau',contact_address:'+15125550142',last_message:{text:'Is Thursday OK?'}}]}),
    conversation:async()=>({conversation:{messages:[{id:'m1',channel:'sms',direction:'inbound',text:'Is Thursday OK for the estimate?',created_at:new Date().toISOString()},{id:'m2',channel:'sms',direction:'outbound',text:'Thursday works. I will call you first.',created_at:new Date().toISOString()}]}}),
    reply:async(_org,_id,body)=>{window.lastReply=body;return {ok:true};},sms:{groups:{list:async()=>({items:[]})}}};
  },voice);
  for(const file of ['window-manager/window-manager.js','window-manager/window-shell.js','audio-player/audio-player.js','apps/comms/communications-ui.js','channels-ui/channels-ui.js','apps/comms/phone-tray.js','apps/comms/calling-runtime.js','apps/comms/call-tray.js'])await page.addScriptTag({content:await library(file)});
  await page.addStyleTag({content:await library('apps/comms/communications.css')});
  return {context,page,errors};
}
const entry={id:'entry-one',project_id:'project-one',contact_id:'contact-one',name:'Jordan Moreau',phone:'+15125550142',title:'Roof estimate follow-up',address:'1420 Maple Ave',city:'Austin',state:'TX',postal_code:'78701',ready:true,blocked_reason:'',attempt_count:2,last_attempt:{id:'call-old',state:'ended',result:{disposition:'no_answer'},created_at:'2026-12-18T15:00:00Z',ended_at:'2026-12-18T15:01:00Z'},
  project:{id:'project-one',contacts:[{id:'contact-one',name:'Jordan Moreau',phone:'+15125550142',email:'jordan@example.com',primary:true}]}};

test('a call-list entry opens the call tray: who, what about, the number and Start call, texts; no dialer',async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
  try{
    for(const [name,viewport,isMobile] of [['desktop',{width:1280,height:860},false],['phone',{width:433,height:870},true]]){
      const {context,page,errors}=await setUp(browser,{voice:true,viewport,isMobile});
      await page.evaluate(entry=>Portal.CallTray.open({entry,project_id:entry.project_id,entry_id:entry.id},{list:'New leads'}),entry);
      const tray=page.locator('.fm-call-tray');
      await tray.locator('[data-phone=start]').waitFor();
      assert.equal(await tray.isVisible(),true);
      assert.equal(await page.locator('.fm-phone-tray:not(.fm-call-tray)').isVisible(),false,'the phone stays closed');
      assert.equal(await tray.locator('.fm-phone-pad, .fm-phone-recent, [data-phone-device-call]').count(),0,'no dialer or recent calls');
      assert.deepEqual(await tray.locator('[data-tray-tab]:visible').allTextContents(),['Call','Text']);
      assert.equal(await tray.locator('.fm-call-who strong').textContent(),'Jordan Moreau');
      assert.equal(await tray.locator('.fm-call-number').textContent(),'+15125550142'.replace(/^\+1(\d{3})(\d{3})(\d{4})$/,'($1) $2-$3'));
      assert.match(await tray.locator('.fm-call-who').textContent(),/1420 Maple Ave, Austin, TX 78701/);
      assert.match(await tray.locator('.fm-call-who').textContent(),/jordan@example\.com/);
      assert.match(await tray.locator('.fm-call-about').textContent(),/Calling about\s*Roof estimate follow-up/);
      assert.match(await tray.locator('.fm-call-about').textContent(),/New leads/);
      assert.match(await tray.locator('.fm-call-about').textContent(),/2 earlier calls · No answer/);
      assert.equal(await tray.locator('[name=customer_number]').isVisible(),false,'the number is known: no number field');
      assert.match(await tray.locator('[data-phone=start]').textContent(),/Start call/);
      assert.equal(await tray.locator('[data-call-device]').isVisible(),true);
      assert.equal(await tray.locator('[data-phone=skip]').isVisible(),true);
      if(shots)await page.screenshot({path:`${shots}/entry-${name}.png`});
      await tray.locator('[data-tray-tab=text]').click();
      await tray.getByText('Thursday works. I will call you first.').waitFor();
      assert.equal(await tray.locator('.fm-phone-compose textarea').isVisible(),true);
      if(shots)await page.screenshot({path:`${shots}/text-${name}.png`});
      await tray.locator('.fm-phone-compose textarea').fill('Calling you now');
      await tray.locator('[data-send-text]').click();
      await page.waitForFunction(()=>window.lastReply?.text==='Calling you now');
      assert.equal(await page.evaluate(()=>window.lastReply.business_number),'+12065550199');
      assert.deepEqual(errors,[]);
      await context.close();
    }
  }finally{await browser.close();}
});

test('without FirstMate calling the phone never shows: no launcher, and calls open in the call tray from the person’s phone',async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
  try{
    const {context,page,errors}=await setUp(browser,{voice:false,viewport:{width:433,height:870},isMobile:true});
    await page.evaluate(()=>window.dispatchEvent(new Event('fm:app-flags:updated')));
    await page.waitForFunction(()=>Portal.CustomerPhone.status);
    assert.equal(await page.locator('#platformPhoneSlot').isHidden(),true,'no phone launcher');
    await page.evaluate(entry=>Portal.CallTray.open({entry,project_id:entry.project_id,entry_id:entry.id},{list:'New leads'}),entry);
    const tray=page.locator('.fm-call-tray');
    await tray.locator('[data-phone=start]').waitFor();
    assert.match(await tray.locator('[data-phone=start]').textContent(),/Call from my phone/);
    assert.equal(await tray.locator('[data-call-device]').count(),0);
    if(shots)await page.screenshot({path:`${shots}/entry-voice-off-phone.png`});
    // A call opened from anywhere else (New call, the launcher's own code) goes to the call tray, never the phone.
    await page.evaluate(()=>Portal.PhoneTray.action('close'));
    await page.waitForFunction(()=>document.querySelector('.fm-call-tray').hidden);
    await page.evaluate(()=>Portal.CustomerPhone.open({customer_number:'+15125550199',customer_name:'Taylor Rivera'}));
    await tray.locator('[data-phone=start]').waitFor();
    assert.equal(await page.locator('.fm-phone-tray:not(.fm-call-tray)').isVisible(),false,'the phone stays closed');
    assert.equal(await tray.locator('.fm-call-who strong').textContent(),'Taylor Rivera');
    await page.evaluate(()=>{window.dialed=[];Portal.CustomerPhone.deviceCall=number=>{window.dialed.push(number);return true;};});
    await tray.locator('[data-phone=start]').click();
    await page.waitForFunction(()=>window.created.length===1);
    assert.equal(await page.evaluate(()=>window.created[0].mode),'external');
    assert.deepEqual(await page.evaluate(()=>window.dialed),['+15125550199'],'the phone dials the number on the same tap');
    await tray.locator('[name=notes]').waitFor();
    if(shots)await page.screenshot({path:`${shots}/notes-voice-off-phone.png`});
    assert.deepEqual(errors,[]);
    await context.close();
  }finally{await browser.close();}
});
