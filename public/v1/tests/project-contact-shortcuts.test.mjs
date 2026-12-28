import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {openProjectTab,pane,withBrowser} from '../../../tests/helpers/comms-kit-page.mjs';
const source=await readFile(new URL('../../libraries/apps/project-request/app.js',import.meta.url),'utf8');
test('contact call prepares the parent phone and side tray without dialing; disabled phones use tel',async()=>{
 const body=source.slice(source.indexOf('  async function prepareProjectContactCall('),source.indexOf('  async function handleProjectContactAction('));
 const calls=[],modes=[];let enabled=true,opened=true;
 const phone={refreshStatus:async()=>({settings:{enabled}}),open:async c=>{calls.push(c);return opened;}};
 const window={parent:{Portal:{appFlags:{has:()=>true},CustomerPhone:phone,PhoneTray:{showDocked:()=>calls.push('dock')}}},location:{href:''}};
 const prepare=new Function('window','projectWindowBridge','projectOpenId','projectModalWindow',body+';return prepareProjectContactCall;')(window,{},()=> 'project-one',{state:{mode:'modal'},setMode:m=>modes.push(m)});
 const contact={id:'contact-two',name:'Jane',phone:'+1 (555) 123-4567'};
 await prepare(contact);assert.deepEqual(calls,[{contact_id:'contact-two',customer_name:'Jane',customer_number:contact.phone,project_id:'project-one'},'dock']);assert.deepEqual(modes,['full']);assert.equal(window.location.href,'');
 enabled=false;await prepare(contact);assert.equal(window.location.href,'tel:+15551234567');assert.equal(calls.length,2);
 enabled=true;opened=false;await prepare(contact);assert.equal(calls.length,3);assert.equal(modes.length,1,'active call guard must not change placement');
});
test('contact email and text shortcuts use the chosen recipient without sending',()=>withBrowser(async browser=>{
 const contacts=[{id:'c1',name:'Pat Primary',email:'primary@example.test',phone:'+12065550100',primary:true}];
 const {page,server,errors,close}=await openProjectTab(browser,{contacts});
 try{
  const open=(...input)=>page.evaluate(input=>Portal.CommsTab.openContactDraft(...input),input),to=()=>pane(page).locator('.ck-chip').allInnerTexts();
  await open('email',' other@example.test ');
  await pane(page).getByRole('textbox',{name:'Subject'}).waitFor();
  assert.deepEqual(await to(),['other@example.test']);
  await open('sms','+15550001234');
  await page.waitForFunction(()=>Portal.CommsTab.context().comms_new_message==='sms');
  assert.equal((await to()).length,1);assert.match((await to())[0].replace(/\D/g,''),/5550001234$/);
  assert.equal(server.requests(/^POST (messages|.*reply)/).length,0);
  await assert.rejects(open('call','123'));
  await page.evaluate(()=>window.__off.add('comms.email'));
  await assert.rejects(open('email','other@example.test'),'a channel this person does not have');
  assert.deepEqual(errors,[]);
 }finally{await close();}
}));
test('project contact draft waits for the internal communications tab to mount',async()=>{
 const body=source.slice(source.indexOf('  async function openProjectContactDraft('),source.indexOf('  async function handleProjectContactAction('));
 const actions=[],app={id:'comms'};let finishMount;const mounted=new Promise(resolve=>finishMount=resolve);
 const window={Portal:{modules:{commsTab:{context:()=>({mounted:true}),openContactDraft:(channel,recipient)=>actions.push([channel,recipient])}}}};
 const open=new Function('projectModalApps','validPreviewTabs','closeProjectIdentityPopover','setActivePreviewTab','mountProjectModalApp','window',body+';return openProjectContactDraft;')(()=>[app],()=>['comms'],()=>actions.push('close'),tab=>actions.push(tab),()=>mounted,window);
 const pending=open('email','jane@example.test');assert.deepEqual(actions,['close','comms']);finishMount({});await pending;assert.deepEqual(actions,['close','comms',['email','jane@example.test']]);
});

test('all contact names appear in the title with shared surnames paired',()=>{
 const body=source.slice(source.indexOf('  function formatProjectContactNames('),source.indexOf('  function projectHeaderIdentityHtml('));
 const format=new Function(body+';return formatProjectContactNames;')();
 assert.equal(format(['Bill Jones','Sarah Jones']),'Bill & Sarah Jones');
 assert.equal(format(['Bill Jones','Sarah Jones','Phil Smart']),'Bill & Sarah Jones, Phil Smart');
 assert.equal(format(['Bill Jones','Phil Smart']),'Bill Jones & Phil Smart');
 assert.equal(format([{name:'Bill Jones'},{name:'Phil Smart'},{name:'Sarah Jones'}]),'Bill & Sarah Jones, Phil Smart');
 assert.equal(format(['Cher','Madonna']),'Cher & Madonna');
 assert.equal(format(['Bill Jones','Bill Jones','']),'Bill Jones');
 assert.equal(format([]),'');
});

test('All Contacts is the default and Primary Contact, Address and Manual remain distinct',()=>{
 const extract=name=>{const start=source.indexOf('  function '+name+'(');return source.slice(start,source.indexOf('\n  }',start)+4);};
 const resolve=new Function('branchProjectConfig','projectPrimaryContactAlias','projectText','projectTitleAlias',extract('formatProjectContactNames')+extract('projectDisplayTitle')+';return projectDisplayTitle;')({},p=>p.contacts.find(c=>c.primary)||p.contacts[0],(...v)=>v.find(Boolean)||'',p=>p.title);
 const project={contacts:[{name:'Bill Jones'},{name:'Sarah Jones',primary:true}],address:'123 Main',title:'Kitchen'};
 assert.equal(resolve(project),'Bill & Sarah Jones');
 assert.equal(resolve(project,{title_mode:'customer_name'}),'Sarah Jones');
 assert.equal(resolve(project,{title_mode:'address'}),'123 Main');
 assert.equal(resolve(project,{title_mode:'manual'}),'Kitchen');
});
