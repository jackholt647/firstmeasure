import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

function realtimeHarness({random=()=>0.5,respond}={}){
  const timers=new Map(), sources=[], requests=[];
  let timerId=0;
  class EventSource {
    constructor(url){this.url=url;this.listeners={};sources.push(this);}
    addEventListener(name,fn){this.listeners[name]=fn;}
    close(){this.closed=true;}
  }
  const window={EventSource,dispatchEvent(){},addEventListener(){}};
  const document={hidden:false,addEventListener(){}};
  const context=vm.createContext({window,EventSource,console,location:{origin:'https://example.test',hostname:'example.test'},document,CustomEvent:class {},
    setTimeout:(fn,ms)=>{timers.set(++timerId,{fn,ms});return timerId;},clearTimeout:id=>timers.delete(id),
    fetch:async url=>{requests.push(url);return respond(requests.length);}});
  vm.runInContext('Math.random=()=>__random();',Object.assign(context,{__random:()=>random()}));
  // Runs the one pending timer whose delay passes `match`, and answers that delay.
  const run=async match=>{
    const found=[...timers].find(([,timer])=>match(timer.ms));
    assert.ok(found,`no timer matched; pending: ${[...timers.values()].map(timer=>timer.ms).join(', ')}`);
    timers.delete(found[0]); await found[1].fn(); await new Promise(resolve=>setImmediate(resolve));
    return found[1].ms;
  };
  return {timers,sources,requests,window,document,context,run};
}
const loadRealtime=async context=>vm.runInContext(await readFile(new URL('../../libraries/platform-realtime/platform-realtime.js',import.meta.url),'utf8'),context);

test('SSE failure falls back to polling within the first interval and recovers SSE with its cursor', async () => {
  const received=[];
  const {timers,sources,requests,window,context,run}=realtimeHarness({
    respond:()=>({ok:true,json:async()=>({events:[{seq:1,topic:'channels.typing',payload:{typing:true}}],next:1})})});
  await loadRealtime(context);
  const unsubscribe=window.PlatformRealtime.subscribe('org','channels.',event=>received.push(event));
  assert.equal(sources.length,1);
  sources[0].onerror();
  assert.equal(requests.length,0,'the first poll is spread over the first interval, not sent at the instant every page lost its stream');
  assert.equal(await run(ms=>ms<=2000),1000,'the first poll waits a random part of the interval');
  assert.equal(requests.length,1);
  assert.equal(received.length,1);
  assert.equal(await run(ms=>ms===2000),2000,'while events arrive the fallback polls every two seconds');
  assert.equal(received.length,1,'duplicate cursor events should not dispatch twice');
  assert.equal(await run(ms=>ms===30000),30000);
  assert.equal(sources.length,2,'SSE must recover after fallback');
  assert.match(sources[1].url,/after=1/);
  sources[1].listeners.platform({lastEventId:'2',data:JSON.stringify({topic:'channels.typing',payload:{typing:false}})});
  assert.equal(received.length,2);
  unsubscribe();
  assert.ok(sources[1].closed);
  assert.equal(timers.size,0);
});

// Scaling audit 2026-12-04, browser finding 7: every tab polled once a second and reconnected in step.
test('fallback polls and stream reconnects are spread at random and back off while trouble lasts', async () => {
  let random=0.5, ok=true, events=[], retryAfter=null;
  const {timers,sources,requests,window,document,context,run}=realtimeHarness({random:()=>random,
    respond:()=>ok?{ok:true,json:async()=>({events:events.splice(0),next:0})}:{ok:false,headers:{get:name=>name==='Retry-After'?retryAfter:null}}});
  await loadRealtime(context);
  let unsubscribe=window.PlatformRealtime.subscribe('org','projects.',()=>{});
  const pending=()=>[...timers.values()].map(timer=>timer.ms).sort((a,b)=>a-b);
  const polls=()=>pending().slice(0,-1);

  // Two pages losing the stream at the same instant act at different times.
  random=0; sources[0].onerror();
  assert.deepEqual(pending(),[0,15000],'earliest: poll now, reconnect at half the base');
  unsubscribe(); assert.equal(timers.size,0);
  unsubscribe=window.PlatformRealtime.subscribe('org','projects.',()=>{});
  random=1; sources[1].onerror();
  assert.deepEqual(pending(),[2000,90000],'latest: poll after a full interval; a second loss in a row doubles the reconnect wait (60 s, spread to 90 s)');

  // Polls that bring nothing slow down to ten seconds; one that brings events returns to two.
  random=0.5;
  await run(ms=>ms===2000);
  const quiet=[];
  for(let index=0;index<6;index+=1){ quiet.push(polls()[0]); await run(ms=>ms===quiet.at(-1)); }
  assert.deepEqual(quiet,[3000,4500,6750,10000,10000,10000]);
  events=[{seq:5,topic:'projects.updated',payload:{}}];
  await run(ms=>ms===10000);
  assert.deepEqual(polls(),[2000]);

  // Failed polls double up to a minute, and the server's Retry-After is honoured.
  ok=false;
  await run(ms=>ms===2000);
  const failing=[];
  for(let index=0;index<6;index+=1){ failing.push(polls()[0]); await run(ms=>ms===failing.at(-1)); }
  assert.deepEqual(failing,[4000,8000,16000,32000,60000,60000]);
    unsubscribe(); assert.equal(timers.size,0);
  assert.ok(requests.length>10);

  // A stream that keeps failing is retried later each time; a hidden page polls no faster than every ten seconds.
  unsubscribe=window.PlatformRealtime.subscribe('org','projects.',()=>{});
  const retries=[];
  for(let index=0;index<5;index+=1){
    sources.at(-1).onerror();
    const retry=pending().at(-1); retries.push(retry);
    await run(ms=>ms===retry);
  }
  assert.deepEqual(retries,[120000,240000,300000,300000,300000],'the stream was already lost twice: the wait keeps doubling, to five minutes at most');
  // An event on the stream ends the backoff.
  sources.at(-1).listeners.platform({lastEventId:'9',data:JSON.stringify({topic:'projects.updated',payload:{}})});
  ok=true; document.hidden=true;
  sources.at(-1).onerror();
  assert.equal(pending().at(-1),30000);
  await run(ms=>ms<=2000);
  assert.equal(polls()[0],10000);
  retryAfter='20'; ok=false; document.hidden=false;
  await run(ms=>ms===10000);
  assert.equal(pending().find(ms=>ms===20000),20000,'Retry-After from the server sets the next poll');
  unsubscribe(); assert.equal(timers.size,0);
});

test('only a page on dev.1m8.ai watches the live layer, on the same stream as presence', async () => {
  const run = async (hostname) => {
    const timers=[], sources=[];
    class EventSource { constructor(url){this.url=url;this.listeners={};sources.push(this);} addEventListener(name,fn){this.listeners[name]=fn;} close(){this.closed=true;} }
    const window={EventSource,location:{origin:`https://${hostname}`,hostname},dispatchEvent(){},addEventListener(){},__APP:{userOrgId:'org1'}};
    const context=vm.createContext({window,EventSource,console,location:window.location,document:{hidden:false,addEventListener(){},cookie:''},CustomEvent:class {},
      setTimeout:(fn,ms)=>{timers.push(fn);return timers.length;},clearTimeout(){},fetch:async()=>({ok:true,json:async()=>({})})});
    vm.runInContext(await readFile(new URL('../../libraries/platform-realtime/platform-realtime.js',import.meta.url),'utf8'),context);
    timers.splice(0).forEach(fn=>fn());
    return sources.map(source=>decodeURIComponent(source.url));
  };
  const dev = await run('dev.1m8.ai');
  assert.equal(dev.length, 1, 'presence and the live layer share one connection');
  assert.match(dev[0], /watch=presence:online/);
  assert.match(dev[0], /watch=live-assets/);
  const production = await run('app.1m8.ai');
  assert.equal(production.length, 1);
  assert.doesNotMatch(production[0], /live-assets/);
});

test('a portal without platform.expanded_access opens no event stream and polls nothing', async () => {
  const timers=new Map(), sources=[], requests=[], listeners={};
  let timerId=0, expanded=false;
  class EventSource {
    constructor(url){this.url=url;this.listeners={};sources.push(this);}
    addEventListener(name,fn){this.listeners[name]=fn;}
    close(){this.closed=true;}
  }
  const window={EventSource,__APP:{userOrgId:'org',platformExpandedAssets:false},dispatchEvent(){},addEventListener(name,fn){listeners[name]=fn;}};
  const context=vm.createContext({window,EventSource,console,location:{origin:'https://example.test',hostname:'example.test'},document:{hidden:false,cookie:'',addEventListener(){}},CustomEvent:class {},
    setTimeout:(fn,ms)=>{timers.set(++timerId,{fn,ms});return timerId;},clearTimeout:id=>timers.delete(id),
    fetch:async url=>{requests.push(url);return {ok:false};}});
  vm.runInContext(await readFile(new URL('../../libraries/platform-realtime/platform-realtime.js',import.meta.url),'utf8'),context);
  const flush=()=>{for(const [id,timer] of [...timers]){timers.delete(id);timer.fn();}};
  // Account presence starts at load; the page also subscribes and watches a channel.
  window.PlatformRealtime.subscribe('org','projects.',()=>{});
  window.PlatformRealtime.watchPresence('org','project:1',()=>{});
  flush(); flush();
  assert.equal(sources.length,0,'no stream for an organization the server refuses');
  assert.equal(requests.length,0,'no poll fallback either');
  assert.equal(timers.size,0,'nothing left to retry');

  // The portal's own check decides once it is loaded, and access turning on connects.
  window.Portal={platformExpandedAccess:()=>expanded};
  listeners['fm:capabilities:updated']();
  assert.equal(sources.length,0);
  expanded=true;
  listeners['fm:capabilities:updated']();
  assert.equal(sources.length,1,'one stream once expanded access is on');
  assert.match(sources[0].url,/watch=presence%3Aonline/);
});
