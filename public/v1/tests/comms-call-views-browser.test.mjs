// GP-749: the call views Communications draws under its own header (docs/architecture/communications-calls.md): Call lists,
// Manager view, one call for a conversation's pane, and where older links go. The real files in Chromium, the API stubbed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {box,launch,open,overflows} from '../../../tests/helpers/comms-calls-page.mjs';
import {declarationsForClient} from '../platform/slots/registry.ts';

const SLOT='comms.lists.toolbar',ago=minutes=>new Date(Date.now()-minutes*60000).toISOString();
const fixture=JSON.parse(await readFile(new URL('./fixtures/slots/comms.lists.toolbar.json',import.meta.url),'utf8'));
const person=(id,name,more={})=>({id,name,phone:'+12065550101',title:'Estimate follow-up',ready:true,project_id:'project_1',...more});
const LISTS=()=>({can_manage_departments:true,columns:[
  {id:'list_a',key:'list_a',title:'Hail leads',owner_user_id:'user_2',tasks:[person('a1','Ada Price'),person('a2','Bo Lane',{ready:false,blocked_reason:'Missing phone number',phone:''}),person('a3','Cy Moss',{ready:false,upcoming:true,due_at:'2099-05-01'})]},
  {id:'list_b',key:'list_b',title:'My follow-ups',owner_user_id:'user_1',tasks:[person('b1','Di Park'),person('b2','Ed Voss')]},
  {id:'list_c',key:'list_c',title:'Empty one',tasks:[]},
]});
const MANAGE={manage:true,monitor:true,whisper:true,barge:true,takeover:true};
const run=async(options,work)=>{const browser=await launch();try{const opened=await open(browser,options);await work(opened.page,opened);assert.deepEqual(opened.errors,[]);}finally{await browser.close();}};
const receive=page=>page.evaluate(([declaration,defaults])=>AppSlots.receive({declarations:[declaration],defaults:{[declaration.id]:defaults},overlay:{}}),[declarationsForClient().find(slot=>slot.id===SLOT),fixture.items]);
const view=(page,name,options={})=>page.evaluate(([name,options])=>{window.contexts=[];window.handle=Portal.CommunicationsWorkspace.mountView(document.getElementById('root'),name,{...options,onContext:value=>contexts.push(value)});},[name,options]);
const words=page=>page.locator('#root').innerText();
const names=page=>page.locator('[data-people] [data-act=open-entry] strong').allTextContents();

test('Call lists: one picker, the people in it, and the toolbar is a slot',()=>run({answers:{'GET call-lists/queue':LISTS()},permissions:MANAGE},async page=>{
  await receive(page);await view(page,'lists');await page.waitForSelector('[data-people] [data-row=b1]');
  assert.deepEqual(await names(page),['Di Park','Ed Voss'],'a list of one’s own opens first');
  assert.deepEqual(await page.locator('[data-rail] [data-act=list] span').allTextContents(),['All lists','My follow-ups','Hail leads','Empty one']);
  assert.equal(await page.locator('#root :is(h1,h2,h3,header)').count(),0,'the view has no header of its own');
  assert.deepEqual(await page.locator('[data-tools] [data-slot-item]').evaluateAll(list=>list.map(b=>b.dataset.slotItem)),['start','mode','add','edit']);
  await page.locator('[data-rail] [data-id=list_a]').click();
  assert.deepEqual(await names(page),['Ada Price','Bo Lane','Cy Moss']);
  assert.match(await page.locator('[data-row=a2]').innerText(),/Missing phone number/);
  assert.match(await page.locator('[data-people]').innerText(),/Upcoming/i);
  assert.equal((await page.evaluate(()=>handle.context())).list,'Hail leads');
  await page.locator('[data-rail] [data-id=list_c]').click();
  assert.match(await page.locator('.fmcv-empty').innerText(),/^\s*Nobody to call\s+Add person\s*$/);
  await page.locator('[data-rail] [data-id=all]').click();
  assert.equal((await names(page)).length,5);
  await page.evaluate(()=>handle.destroy());assert.equal(await page.locator('#root').innerHTML(),'');
}));

test('Start calling opens the next person, Next goes on, and Skip and the end of a list are told to the panel',()=>run({answers:{'GET call-lists/queue':LISTS()},permissions:MANAGE},async page=>{
  await receive(page);await view(page,'lists');await page.waitForSelector('[data-slot-item=start]');
  await page.locator('[data-slot-item=start]').click();
  await page.waitForFunction(()=>opened.length===1);
  assert.equal(await page.evaluate(()=>opened[0].entry_id),'b1');
  assert.match(await page.locator('[data-slot-item=start]').innerText(),/Next/);
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fm:customer-calls:next',{detail:{entry_id:'b1',skip:true}})));
  await page.waitForFunction(()=>opened.length===2);
  assert.equal(await page.evaluate(()=>opened[1].entry_id),'b2');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fm:customer-calls:next',{detail:{entry_id:'b2'}})));
  await page.waitForFunction(()=>did.length);
  assert.deepEqual(await page.evaluate(()=>did),[['done','b2']]);
}));

test('Dialing is picked from the toolbar and starts the dialer over the chosen list',()=>run({answers:{'GET call-lists/queue':LISTS()},permissions:MANAGE},async page=>{
  await receive(page);await view(page,'lists');await page.waitForSelector('[data-slot-item=mode]');
  await page.locator('[data-slot-item=mode]').click();
  assert.deepEqual(await page.locator('.fmcv-menu [role=menuitemradio]').allInnerTexts(),['One by one','Auto dial','Power dial']);
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.fmcv-menu'));
  await page.locator('[data-slot-item=mode]').click();await page.locator('.fmcv-menu [data-value=power]').click();
  await page.locator('[data-slot-item=start]').click();await page.waitForFunction(()=>did.length);
  const [kind,options]=(await page.evaluate(()=>did))[0];
  assert.equal(kind,'dial');assert.deepEqual([options.listIds,options.power],[['list_b'],true]);
  assert.match(await page.locator('[data-slot-item=start]').innerText(),/Pause/);
}));

test('without FirstMate calling, lists work and nothing says what is off',()=>run({answers:{'GET call-lists/queue':LISTS()},permissions:MANAGE,calling:false},async page=>{
  await receive(page);await view(page,'lists');await page.waitForSelector('[data-slot-item=start]');
  assert.equal(await page.locator('[data-slot-item=mode]:visible').count(),0);
  assert.doesNotMatch(await words(page),/set up|turned? o|not available|FirstMate/i);
  await page.locator('[data-slot-item=start]').click();await page.waitForFunction(()=>opened.length===1);
  assert.equal(await page.evaluate(()=>Portal.CommunicationsWorkspace.canManage()),false);
}));

test('people are added, moved and removed; lists are made, shared and deleted',()=>run({answers:{'GET call-lists/queue':LISTS(),'GET voice/people':{people:[{id:'user_2',name:'Priya Shah'}]},'POST call-lists':{call_list:{id:'list_new'}}},permissions:MANAGE},async page=>{
  await receive(page);await view(page,'lists');await page.waitForSelector('[data-slot-item=add]');
  const last=()=>page.evaluate(()=>sent.filter(r=>r.method!=='GET').at(-1));
  const gone=()=>page.waitForFunction(()=>!document.querySelector('dialog'));
  await page.locator('[data-slot-item=add]').click();
  await page.locator('dialog [name=name]').fill('Fay Ross');await page.locator('dialog [name=phone]').fill('2065550144');await page.locator('dialog button[type=submit],dialog footer .fmcm-primary').first().click();await gone();
  let sent=await last();assert.equal(sent.path,'call-lists/list_b/entries');assert.equal(sent.body.name,'Fay Ross');
  await page.locator('[data-row=b1] [data-act=entry-menu]').click();
  assert.deepEqual(await page.locator('.fmcv-menu [role=menuitem]').allInnerTexts(),['Call','Reschedule','Open project','Remove']);
  await page.locator('.fmcv-menu [data-act=due]').click();await page.locator('dialog [name=due_at]').evaluate(input=>{input.value='2027-01-04T09:30';});await page.locator('dialog footer .fmcm-primary').click();await gone();
  sent=await last();assert.equal(sent.path,'call-list-entries/b1/due');assert.equal(new Date(sent.body.due_at).getMinutes(),30);
  await page.evaluate(()=>{PlatformUI.confirm=async()=>true;data['GET call-lists/queue'].columns[1].tasks.shift();});
  await page.locator('[data-row=b1] [data-act=entry-menu]').click();await page.locator('.fmcv-menu [data-act=remove]').click();
  await page.waitForFunction(()=>!document.querySelector('[data-row=b1]'));
  assert.deepEqual([(await last()).method,(await last()).path],['DELETE','call-list-entries/b1']);
  await page.locator('[data-slot-item=edit]').click();await page.locator('dialog [data-assignee]').check({force:true});await page.locator('dialog footer .fmcm-primary').click();await gone();
  sent=await last();assert.deepEqual([sent.path,sent.body.key,sent.body.assigned_user_ids],['call-lists','list_b',['user_2']]);
  await page.locator('[data-slot-item=edit]').click();await page.locator('dialog [data-delete-list]').click();await gone();
  assert.equal((await last()).body.status,'archived');
  await page.locator('[data-rail] [data-act=new]').click();await page.locator('dialog [name=title]').fill('Storm list');await page.locator('dialog footer .fmcm-primary').click();await gone();
  assert.equal((await last()).body.title,'Storm list');
}));

test('a refresh changes only the rows that changed',()=>run({answers:{'GET call-lists/queue':LISTS()},permissions:MANAGE},async page=>{
  await view(page,'lists');await page.waitForSelector('[data-row=b2]');
  await page.evaluate(()=>{document.querySelector('[data-row=b2]').mark=1;data['GET call-lists/queue'].columns[1].tasks[0].title='Changed';return handle.refresh();});
  await page.waitForFunction(()=>/Changed/.test(document.querySelector('[data-row=b1]').textContent));
  assert.equal(await page.evaluate(()=>document.querySelector('[data-row=b2]').mark),1);
}));

test('Call lists fit a phone: the lists become a menu and nothing scrolls sideways',async()=>{
  for(const width of [390,360,800])await run({viewport:{width,height:844},answers:{'GET call-lists/queue':LISTS()},permissions:MANAGE},async page=>{
    await receive(page);await view(page,'lists');await page.waitForSelector('[data-row=b1]');await page.waitForTimeout(100);
    assert.equal(await overflows(page),false,`fits ${width}`);
    if(width>500)return;
    assert.equal(await box(page,'[data-rail]'),null);
    assert.match(await page.locator('[data-slot-item=start]').innerText(),/Start calling/);
    await page.locator('[data-act=pick-list]').click();await page.locator('.fmcv-menu [data-id=list_a]').click();
    assert.deepEqual(await names(page),['Ada Price','Bo Lane','Cy Moss']);
  });
});

const CENTER=()=>({'GET voice/center':{department_context:{show_selector:true,department_label:'Department',departments_label:'Departments',departments:[{id:'sales',label:'Sales'},{id:'service',label:'Service'}]},agents:[{user_id:'u1',name:'Priya Shah',availability:'busy'},{user_id:'u2',name:'Marcus Bell',availability:'available'}],
  calls:[{id:'c1',state:'connected',owner_user_id:'u1',customer_name:'David Mercer',connected_at:ago(4),supervision:{permissions:{monitor:true,whisper:true,barge:true,takeover:true}}},{id:'c2',state:'queued',customer_name:'Rosa Alvarez',customer_number:'+12065550107',created_at:ago(1),supervision:{permissions:{}}}]},'GET calls':{calls:[],total:12}});
test('Manager view: who is on and waiting, with Listen, Whisper, Barge in and Take over beside a live call',()=>run({answers:CENTER(),permissions:MANAGE},async page=>{
  await view(page,'manager');await page.waitForSelector('[data-row=u1]');
  assert.equal(await page.locator('#root :is(h1,h2,h3,header)').count(),0);
  assert.match(await page.locator('[data-row=u1]').innerText(),/Priya Shah[\s\S]*David Mercer[\s\S]*4:0\d/);
  assert.match(await page.locator('[data-row=c2]').innerText(),/Rosa Alvarez/);
  assert.deepEqual(await page.locator('[data-row=u1] [data-act=supervise]').evaluateAll(list=>list.map(b=>b.dataset.mode)),['monitor','whisper','barge','takeover']);
  assert.equal(await page.locator('[data-row=c2] [data-act=supervise]').count(),0);
  await page.locator('[data-mode=whisper]').click();await page.waitForFunction(()=>did.length);
  assert.deepEqual(await page.evaluate(()=>[opened[0],did[0]]),[{call_id:'c1'},['supervise','whisper']]);
  await page.evaluate(()=>{PlatformUI.confirm=async()=>false;});await page.locator('[data-mode=takeover]').click();
  assert.equal(await page.evaluate(()=>did.length),1,'taking over asks first');
  await page.locator('[data-act=departments]').click();await page.locator('.fmcv-menu [data-value=service]').click();
  await page.waitForFunction(()=>sent.some(r=>r.path==='voice/center?department_id=service'));
  for(const width of [390,360]){await page.setViewportSize({width,height:844});assert.equal(await overflows(page),false,`fits ${width}`);}
}));
test('Manager view is only for people who may supervise, and only with FirstMate calling',async()=>{
  for(const options of [{permissions:{}},{permissions:MANAGE,calling:false}])await run({answers:CENTER(),...options},async page=>{
    assert.equal(await page.evaluate(()=>Portal.CommunicationsWorkspace.canManage()),false);
    assert.equal((await page.evaluate(()=>Portal.CommunicationsWorkspace.resolveRoute({communicationsView:'manager'}))).view,'lists');
  });
});

const CALL={id:'call_1',customer_name:'David Mercer',customer_number:'+12065550103',direction:'outbound',mode:'external',state:'ended',created_at:ago(60),wrap_up_state:'needs_wrap_up',revision:2,result:{},notes:''};
const QUICK='2027-01-05T17:00:00.000Z';
const ONE=(more={})=>({'GET calls/call_1':{call:{...CALL,...more},work:[]},'GET calls/call_1/artifacts':{artifacts:[]},'GET calls/call_1/follow-up-options':{quick_options:[{label:'Tomorrow',due_at:QUICK}],suggestions:{voicemail:{due_at:QUICK}}},
  'PATCH calls/call_1/draft':{call:{...CALL,...more,revision:3,notes:'Call after five'}},'POST calls/call_1/wrap-up':{call:{...CALL,revision:4,wrap_up_state:'saved',result:{disposition:'voicemail',next_action:'follow_up',due_at:QUICK}}}});
const one=(page,options={})=>page.evaluate(options=>{window.changes=[];window.handle=Portal.CommunicationsWorkspace.mountCall(document.getElementById('root'),{callId:'call_1',onChange:value=>changes.push(value),...options});},options);
test('one call: its outcome is chosen with a follow up, and notes save themselves',()=>run({answers:ONE()},async page=>{
  await one(page);await page.waitForSelector('[data-act=outcome]');
  assert.equal(await page.locator('[data-reveal=outcome]').evaluate(el=>el.inert),true);
  await page.locator('[data-notes]').fill('Call after five');
  await page.waitForFunction(()=>sent.some(r=>r.method==='PATCH'));
  assert.deepEqual(await page.evaluate(()=>sent.find(r=>r.method==='PATCH').body),{revision:2,notes:'Call after five'});
  await page.locator('[data-act=outcome][data-value=voicemail]').click();
  assert.equal(await page.locator(`[data-act=due][aria-pressed=true]`).innerText(),'Tomorrow','the company’s suggestion is chosen');
  await page.locator('[data-act=save-outcome]').click();
  await page.waitForFunction(()=>!document.querySelector('[data-act=outcome]'));
  const body=await page.evaluate(()=>sent.find(r=>r.path.endsWith('/wrap-up')).body);
  assert.deepEqual([body.disposition,body.next_action,body.due_at,body.revision,body.notes],['voicemail','follow_up',QUICK,3,'Call after five']);
  assert.match(await page.locator('[data-row=top]').innerText(),/Left voicemail/);
  assert.ok(await page.evaluate(()=>changes.length)>0);
  await page.locator('[data-act=call-back]').click();
  assert.equal(await page.evaluate(()=>opened[0].customer_number),'+12065550103');
}));
test('one call: notes typed just before another call is chosen are saved on the first',()=>run({answers:{...ONE(),'GET calls/call_2':{call:{...CALL,id:'call_2',customer_name:'Eva Stone'}}}},async page=>{
  await one(page);await page.waitForSelector('[data-notes]');
  await page.locator('[data-notes]').fill('First');
  await page.evaluate(()=>{const keep=CommsAPI.customer;let first=true;CommsAPI.customer=async(org,path,body,method)=>{const answer=await keep(org,path,body,method);if(method==='PATCH'&&first){first=false;await new Promise(done=>window.release=done);}return answer;};});
  await page.waitForFunction(()=>window.release,null,{timeout:5000});
  await page.locator('[data-notes]').fill('First and second');
  await page.evaluate(()=>{handle.update({callId:'call_2'});release();});
  await page.waitForFunction(()=>sent.filter(r=>r.method==='PATCH').length===2);
  assert.deepEqual(await page.evaluate(()=>{const last=sent.filter(r=>r.method==='PATCH')[1];return [last.path,last.body.notes];}),['calls/call_1/draft','First and second']);
  await page.waitForFunction(()=>document.querySelector('[data-notes]')?.value==='');
}));
test('one call: a finished one takes a follow up, and reads well from 320 to 1100 wide',()=>run({answers:{...ONE({wrap_up_state:'saved',result:{disposition:'answered'}}),'GET calls/call_1/artifacts':{artifacts:[{id:'r1',kind:'recording',state:'ready'},{id:'t1',kind:'transcript',state:'ready',data:{text:'Hello there.'}}]}}},async page=>{
  await one(page);await page.waitForSelector('.fmcv-transcript');
  for(const width of [320,390,700,1100]){await page.setViewportSize({width,height:844});assert.equal(await overflows(page),false,`fits ${width}`);}
  await page.locator('[data-act=follow]').click();await page.locator('[data-act=follow-due]').click();
  await page.waitForFunction(()=>sent.some(r=>r.path.endsWith('/todos')));
  const body=await page.evaluate(()=>sent.find(r=>r.path.endsWith('/todos')).body);
  assert.deepEqual([body.kind,body.due_at,body.metadata.follow_up.call_id],['follow_up',QUICK,'call_1']);
  await page.waitForFunction(()=>!document.querySelector('[data-act=follow]'));
}));
test('one call: motion stops for people who asked for less',()=>run({answers:ONE()},async page=>{
  await page.emulateMedia({reducedMotion:'reduce'});await one(page);await page.waitForSelector('[data-act=outcome]');
  const moving=await page.evaluate(()=>[...document.querySelectorAll('.fmcv,.fmcv *')].filter(el=>{const s=getComputedStyle(el);return s.transitionDuration.split(',').some(v=>parseFloat(v)>.01)||parseFloat(s.animationDuration)>.01;}).map(el=>el.className));
  assert.deepEqual(moving,[]);
}));

test('every view leaves nothing behind: its polls, listeners and menu go with it',()=>run({answers:{'GET call-lists/queue':LISTS(),...CENTER(),...ONE()},permissions:MANAGE},async page=>{
  await page.evaluate(()=>{window.listening=0;const add=window.addEventListener.bind(window),drop=window.removeEventListener.bind(window);window.addEventListener=(...args)=>{listening++;add(...args);};window.removeEventListener=(...args)=>{listening--;drop(...args);};});
  for(const name of ['lists','manager','call']){
    await page.evaluate(name=>{const root=document.getElementById('root'),W=Portal.CommunicationsWorkspace;window.handle=name==='call'?W.mountCall(root,{callId:'call_1'}):W.mountView(root,name);},name);
    await page.waitForFunction(()=>!document.querySelector('.fmcv-skeleton'));
    assert.ok(await page.evaluate(()=>polls.size)>0);await page.evaluate(()=>handle.destroy());
    assert.deepEqual(await page.evaluate(()=>[polls.size,listening,document.getElementById('root').childElementCount]),[0,0,0],name);
  }
}));

test('a view that cannot load says so and tries again',()=>run({answers:{'GET call-lists/queue':{fail:'No connection'}}},async page=>{
  await view(page,'lists');await page.waitForSelector('[data-act=reload]');
  assert.match(await page.locator('.fmcv-empty').innerText(),/Couldn’t load\s+Try again/);
  await page.evaluate(lists=>{data['GET call-lists/queue']=lists;},LISTS());await page.locator('[data-act=reload]').click();
  await page.waitForSelector('[data-row=b1]');
}));

test('an address that asks for Manager view before the phone status is known is applied again once it is',async()=>{
  for(const [permissions,view] of [[MANAGE,'manager'],[{},'lists']])await run({permissions,late:true},async page=>{
    await page.evaluate(()=>{window.applied=[];const at={tab:'chat',communicationsView:'manager'};Portal.navigation={read:()=>at,applyCurrent:async how=>{window.applied.push([how.only,Portal.CommunicationsWorkspace.resolveRoute(at).view]);}};});
    assert.deepEqual(await page.evaluate(()=>[Portal.CommunicationsWorkspace.canManage(),Portal.CommunicationsWorkspace.resolveRoute().view]),[false,'manager'],'not refused before it is known');
    await page.evaluate(()=>window.answerStatus());await page.evaluate(()=>window.answerStatus());
    assert.deepEqual(await page.evaluate(()=>window.applied),[['communications',view]],'applied once');
  });
});

test('older links open the view that has it now',()=>run({permissions:MANAGE},async page=>{
  const to=at=>page.evaluate(at=>Portal.CommunicationsWorkspace.resolveRoute(at),at);
  assert.deepEqual(await to({tab:'chat',communicationsView:'history'}),{view:'inbox',inboxView:'calls'});
  assert.deepEqual(await to({tab:'chat.center'}),{view:'lists'});
  assert.deepEqual(await to({tab:'chat.center',centerMode:'manager'}),{view:'manager'});
  assert.deepEqual(await to({tab:'chat.center',centerMode:'personal'}),{view:'inbox',inboxView:'calls'});
  assert.deepEqual(await to({tab:'chat',communicationsView:'scripts'}),{view:'scripts'});
  assert.deepEqual(await to({tab:'chat',communicationsEntry:'b1'}),{view:'lists',entry:'b1'});
  assert.deepEqual(await to({tab:'chat'}),{view:'inbox'});
}));
