// FM-588: a project's Comms tab offers a text only once texts work (voice/status `channels`, comms/setup.ts
// phoneChannels). Until then it says where setup stands: Set up (the Communications setup) while texts are not set up or
// need changes, or that the carriers are still reviewing, with what was written before still there to read. Calls need no
// setup: without FirstMate calling a call is made and logged from the person's own phone (GP-749).
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {box,conversation,did,inbound,launch,openProjectTab,openRow,pane,said,start} from '../../../tests/helpers/comms-kit-page.mjs';

let browser;
before(async()=>{browser=await launch();});
after(()=>browser?.close());

const threads=()=>[conversation('c1','sms',{name:'Ada Lane',address:'+12065550100',project_id:'project_1',messages:[inbound('Hello',30)]})];
const guides=()=>{window.FirstMateGuides={play:async(id,options)=>{window.did.push(['setup',{id,options,start:window.__fmCommsSetupStart}]);return {status:'completed'};}};};
const tab=(options,run)=>async()=>{
  const opened=await openProjectTab(browser,{conversations:threads(),before:guides,...options});
  try{await run(opened);assert.deepEqual(opened.errors,[]);}finally{await opened.close();}
};
const composing=page=>page.evaluate(()=>Portal.CommsTab.context().comms_new_message);

for(const texts of ['setup','attention'])test(`texts that are ${texts==='setup'?'not set up':'waiting for changes'} offer their setup, and nothing to write`,tab({texts},async({page})=>{
  await openRow(page,'Ada');
  await pane(page).getByText(texts==='setup'?'Texts are not set up':'Texts need changes before they can go out').waitFor();
  assert.deepEqual(await said(page).allInnerTexts(),['Hello']);
  assert.equal(await box(page).count(),0,'no reply box for a text that cannot be sent');
  await pane(page).getByRole('button',{name:texts==='setup'?'Set up':'Fix'}).click();
  await page.waitForFunction(()=>window.did.some(([kind])=>kind==='setup'));
  assert.deepEqual((await did(page,'setup'))[0],[{id:'comms.setup',options:{replay:true},start:'phone'}]);
  await start(page,'Text');
  await page.waitForFunction(()=>window.did.filter(([kind])=>kind==='setup').length===2);
  assert.equal(await composing(page),undefined,'a new text is its setup too');
}));

test('someone who cannot set texts up is not sent to the setup',tab({texts:'setup',manages:false},async({page})=>{
  await openRow(page,'Ada');
  await pane(page).getByText('Texts are not set up').waitFor();
  assert.equal(await pane(page).getByRole('button',{name:'Set up'}).count(),0);
  assert.equal(await box(page).count(),0);
}));

test('pending approval says so and offers nothing to send; earlier texts can still be read',tab({texts:'pending'},async({page})=>{
  await openRow(page,'Ada');
  await pane(page).getByText('Texts are waiting for carrier approval').waitFor();
  assert.deepEqual(await said(page).allInnerTexts(),['Hello']);
  assert.equal(await box(page).count(),0,'a reply can be sent while texting is pending');
  assert.equal(await pane(page).getByRole('button',{name:'Set up'}).count(),0,'nothing to continue while carriers review it');
  await start(page,'Text');
  await page.waitForFunction(()=>window.did.some(([kind])=>kind==='toast'));
  assert.match(JSON.stringify(await did(page,'toast')),/carrier approval/);
  assert.equal(await composing(page),undefined);
  assert.deepEqual(await did(page,'setup'),[]);
}));

test('texts that work are answered and started',tab({},async({page})=>{
  await openRow(page,'Ada');
  assert.equal(await box(page).count(),1);
  assert.equal(await pane(page).getByText(/not set up|approval/).count(),0);
  await start(page,'Text');
  await page.waitForFunction(()=>Portal.CommsTab.context().comms_new_message==='sms');
}));

test('a call can be started while calls are not set up',tab({texts:'setup',phone:false},async({page})=>{
  await start(page,'Call');
  await page.waitForFunction(()=>window.did.some(([kind])=>kind==='call'));
  assert.deepEqual(await did(page,'setup'),[]);
}));
