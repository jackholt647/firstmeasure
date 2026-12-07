import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../libraries/platform-notifications/platform-notifications.js', import.meta.url), 'utf8');
test('message fallback follows server bell presentation for retained and current deliveries', async () => {
  let bell = true;
  const window = { PlatformAPI: { notifications: { list: async () => ({ notifications: [1,2].map(version => ({ id:String(version), source:'channels', delivery_version:version, presentation:{bell,badge:true,sound:false} })) }) } } };
  runInNewContext(source, {window,setTimeout});
  let state=await window.PlatformNotifications.load('org');
  assert.equal(state.notifications.length,2);assert.equal(state.unread_count,2);
  bell=false;state=await window.PlatformNotifications.load('org');
  assert.equal(state.notifications.length,0);assert.equal(state.unread_count,0);
});
test('silent deliveries remain visible without alerts; hidden bell items can still alert', async () => {
  let response = { notifications: [] }, sounds = 0, celebrations = 0;
  const window = {
    PlatformAPI: { notifications: { list: async () => response, setUserState: async () => ({}) } },
    PlatformCelebrations: { indicator: () => sounds++, fromNotification: () => celebrations++ }
  };
  runInNewContext(source, { window, setTimeout });
  const load = () => window.PlatformNotifications.load('org');
  await load();
  response = { notifications: [{ id: 'silent', presentation: { sound: false, badge: false, bell: true } }] };
  let state = await load();
  assert.equal(state.notifications.length, 1);
  assert.equal(state.unread_count, 0);
  assert.equal(sounds, 0);
  response.in_app_alerts = [{ id: 'message', presentation: { sound: true, bell: false } }];
  state = await load();
  assert.equal(state.notifications.length, 1);
  assert.equal(sounds, 1);
  await load();
  assert.equal(sounds, 1, 'polling does not repeat alerts');
  response.notifications.push({ id: 'celebration', kind: 'celebration', presentation: { sound: false, bell: true } });
  state = await load();
  assert.equal(state.notifications.length, 2);
  assert.equal(celebrations, 0);
  assert.equal(sounds, 1);
});


test('recipient surface claims deduplicate tabs and grouped actions apply to all members',async()=>{
 const claims=new Set(),changed=[];let sounds=0,celebrations=0;
 const response={notifications:['a','b'].map(id=>({id,title:'Signed',delivery_version:2,presentation:{bell:true,sound:true,celebration:true},deliveries:{groups:[{group:'same-channel'}],methods:{audio:{id:id+'-audio',state:'available'},celebration:{id:id+'-celebration',state:'available'}}}}))};
 const window={PlatformAPI:{notifications:{list:async()=>response,acknowledge:async(_org,id)=>{if(claims.has(id))return {claimed:false};claims.add(id);return {claimed:true};},setUserState:async(_org,id)=>{changed.push(id);return {};}}},PlatformCelebrations:{indicator:()=>sounds++,fromNotification:()=>celebrations++}};
 runInNewContext(source,{window,setTimeout});
 const result=await window.PlatformNotifications.load('org');
 assert.equal(result.notifications.length,1);assert.equal(result.notifications[0].group_count,2);assert.equal(result.unread_count,1);
 assert.equal(sounds,2);assert.equal(celebrations,2);
 await window.PlatformNotifications.load('org');assert.equal(sounds,2);assert.equal(celebrations,2);
 await window.PlatformNotifications.dismiss('org','a');assert.deepEqual(changed,['a','b']);
});

// GP-582: a lead's ding, a desktop-only celebration left for the desktop, and a celebration replacing the arrival sound.
const celebrationsSource = readFileSync(new URL('../../libraries/platform-celebrations/platform-celebrations.js', import.meta.url), 'utf8');
test('named sounds, desktop-only celebrations and celebration sounds', async () => {
 const claims=[],played=[];
 const delivery=(id,extra={})=>({id,title:id,delivery_version:2,created_at:new Date().toISOString(),presentation:{bell:true,sound:true,celebration:!!extra.celebration},deliveries:{methods:{audio:{id:id+'-audio',state:'available'},celebration:{id:id+'-celebration',state:'available'}}},...extra});
 const response={notifications:[delivery('lead',{sound:'ding',category:'leads'}),delivery('sold',{kind:'celebration',celebration:{size:'large',text:'Job sold',devices:['desktop']}})]};
 const run=(type)=>{
  const window={innerWidth:type==='mobile'?400:1400,FirstMateEmbeddableApps:{device:()=>({type})},
   PlatformAPI:{notifications:{list:async()=>response,acknowledge:async(_org,id)=>{claims.push(id);return {claimed:true};},setUserState:async()=>({})}}};
  runInNewContext(celebrationsSource,{window,setTimeout});
  window.PlatformCelebrations.sound=(name)=>{played.push(type+':sound:'+name);return {ok:true};};
  window.PlatformCelebrations.indicator=()=>played.push(type+':indicator');
  window.PlatformCelebrations.fromNotification=(note)=>{played.push(type+':'+note.celebration.size);return {ok:true};};
  runInNewContext(source,{window,setTimeout});
  return window.PlatformNotifications.load('org');
 };
 const phone=await run('mobile');
 assert.equal(phone.notifications.length,2,'both stay in the bell');
 assert.deepEqual(played,['mobile:sound:ding','mobile:indicator']);
 assert.ok(!claims.includes('sold-celebration'),'the phone leaves a desktop celebration for the desktop');
 played.length=0;claims.length=0;
 await run('desktop');
 assert.deepEqual(played,['desktop:sound:ding','desktop:large'],'a celebration that plays brings its own sound');
 assert.ok(claims.includes('sold-celebration')&&claims.includes('sold-audio'));
});
