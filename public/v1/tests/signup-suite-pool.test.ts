import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// docs/architecture/signup-journey.md, "Ready demo companies": the Signup Suite keeps finished demo companies so a Fully
// set up launch claims one at once; builds go one at a time; old ones are rebuilt; pool companies are nobody's launch.
test('the Signup Suite pool hands out a ready demo company once, keeps itself full one build at a time, and rebuilds old ones',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'fm-signup-suite-pool-'));
 Object.assign(process.env,{FIRSTMATE_ENV:'development',FIRSTMEASURE_DATA_ENVIRONMENT:'development',FIRSTMEASURE_DATABASE_MODE:'sqlite',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),SIGNUP_SANDBOX_STORAGE_ROOT:path.join(root,'sandbox'),PLATFORM_SESSION_SECRET:'isolated-signup-suite-test-secret',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure-index.sqlite')});
 await import('../platform/capability_defs.js');
 await import('../platform/widgets/catalog.js');
 const {saveLibraryEntry}=await import('../platform/capability-library.js');
 const suite=await import('../signup-suite/service.js');
 const pool=await import('../signup-suite/pool.js');
 const {saveStatus}=await import('../development/demo-history/status.js');
 const {sandboxStore}=await import('../signup-sandbox/storage.js');
 const {readOrganization,readGlobal}=await import('../platform/storage.js');
 const home=process.cwd();
 process.chdir(root);
 try {
  const author={kind:'person' as const,id:'operator@1m8.test'};
  await saveLibraryEntry('signup_suite_preset','test_demo',{title:'Demo roofing company',layer:'configured',signup:{variables:{},app_flags:{},settings:{},app_offers:[]},setup:{synthetic:{company:'roofing',categories:{projects:true}}},tags:['default']},author);

  // The one target: the default Fully set up preset with every trade on. The Suite page's body (profile and every trade
  // named) and the bare preset are the same company.
  const [target]=await pool.poolTargets();
  assert.ok(target,'the default preset is kept ready');
  const uiPlan=(await suite.planLaunch({layer:'configured',preset_id:'test_demo',setup:{synthetic:{company:'roofing',categories:{},profile:'roofing_with_subs',trades:{roofing:true,gutters:true,siding:true}}}})).plan as any;
  assert.equal(pool.poolKey(uiPlan),target.key);
  const noGutters=(await suite.planLaunch({layer:'configured',preset_id:'test_demo',setup:{synthetic:{categories:{},trades:{gutters:false}}}})).plan as any;
  assert.notEqual(pool.poolKey(noGutters),target.key,'other trades are another company');

  // A stand-in build: a quick organization marked as the pool's, with a finished history (the real one takes an hour).
  const built:string[]=[];
  const build=async(chosen:any)=>{
   const made=await suite.launch({layer:'org',preset_id:'test_demo'},{pool:{key:chosen.key,target:chosen.id}});
   await saveStatus(String(made.testOrg.org_id),{status:'complete',done:3,total:3,started_at:new Date().toISOString(),finished_at:new Date().toISOString(),now:Date.now()});
   built.push(String(made.testOrg.id));
   return String(made.testOrg.id);
  };
  assert.equal((await pool.refillPool({build})).started,built[0]);
  assert.equal((await pool.refillPool({build})).started,built[1],'the default size is two');
  assert.equal((await pool.refillPool({build})).full,true);
  assert.deepEqual((await suite.listInstances()).map((row:any)=>row.id).filter((id:string)=>built.includes(id)),[],'pool companies are nobody\'s launch until claimed');
  const preview=(await suite.planLaunch({layer:'configured',preset_id:'test_demo'})).preview as any;
  assert.deepEqual(preview.pool,{ready:2,building:0});
  assert.equal(((await suite.planLaunch({layer:'configured',preset_id:'test_demo',setup:{synthetic:{categories:{},trades:{gutters:false}}}})).preview as any).pool.ready,0);

  // One build at a time: while any demo history runs (a launch built now, here), the pool starts nothing.
  await pool.setPoolSize(3);
  const other=await suite.launch({layer:'org',preset_id:'test_demo'});
  await sandboxStore.saveTestOrg({...(await sandboxStore.readTestOrg(String(other.testOrg.id)))!,suite:{...(other.testOrg.suite as any),layer:'configured'}});
  await saveStatus(String(other.testOrg.org_id),{status:'running',done:1,total:400,started_at:new Date().toISOString(),heartbeat_at:new Date().toISOString(),run_id:'x'});
  assert.equal((await pool.refillPool({build})).waiting,String(other.testOrg.org_name));
  await saveStatus(String(other.testOrg.org_id),{status:'complete',done:400,total:400,started_at:new Date().toISOString(),finished_at:new Date().toISOString()});
  await pool.setPoolSize(2);

  // A launch that matches claims the oldest ready company: its name and logo go on it, it is listed as launched now,
  // and the browser signs in as its owner.
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const claimed=await suite.launch({layer:'configured',preset_id:'test_demo',organization:{name:'Claimed Roofing',logo:{filename:'logo.png',content_type:'image/png',data_base64:png},colors:{primary:'#2E7D32',secondary:'#1B1B1B'}}},{refill:false});
  assert.equal(claimed.claimed,true);
  assert.ok(built.includes(String(claimed.testOrg.id)));
  const orgId=String(claimed.testOrg.org_id);
  assert.equal((await readOrganization(orgId) as any).name,'Claimed Roofing');
  assert.equal(claimed.org_name,'Claimed Roofing');
  assert.match(((await readGlobal(orgId)).data as any).branding.logo,/\/media\/.+\/logo\?rev=/);
  assert.equal((claimed.authContext as any).orgId,orgId);
  const listed=(await suite.listInstances()).find((row:any)=>row.id===claimed.testOrg.id) as any;
  assert.ok(listed,'a claimed company is a launch');
  assert.ok(Date.now()-Date.parse(listed.created_at)<60_000,'listed as launched now');

  // Claims are atomic: of three at once for the one left, exactly one gets it.
  const ids=await Promise.all([1,2,3].map(()=>pool.claimPoolOrganization(uiPlan)));
  assert.equal(ids.filter(Boolean).length,1);
  assert.equal(await pool.claimPoolOrganization(uiPlan),'','none left');
  assert.equal(await pool.claimPoolOrganization(noGutters),'','another choice never takes this company');

  // Too old is rebuilt, never handed out: a company built more than a day ago is removed by the next refill.
  const old=await build(target);
  const doc=await import('../platform/storage.js');
  await doc.mutatePlatformConfiguration('signup_suite_pool',(current:any)=>({...current,entries:{...current.entries,[old]:{key:target.key,target:target.id,created_at:new Date().toISOString()}}}));
  await saveStatus(String((await sandboxStore.readTestOrg(old))!.org_id),{status:'complete',done:3,total:3,started_at:new Date(Date.now()-25*3600_000).toISOString(),finished_at:new Date().toISOString()});
  assert.equal((await pool.poolStatus()).entries.find((entry)=>entry.id===old)?.state,'expired');
  assert.equal(await pool.claimPoolOrganization(uiPlan),'','an old company is not handed out');
  const refill=await pool.refillPool({build});
  assert.ok(refill.removed.includes(old));
  assert.equal(await sandboxStore.readTestOrg(old),null,'the old company is deleted');
  assert.ok(refill.started,'and one is built in its place');

  // The Suite's route answers before a live Fully set up build's setup is done; the record says how it is going.
  const live=await suite.launch({layer:'configured',preset_id:'test_demo',setup:{synthetic:{categories:{},trades:{gutters:false}}}},{background:true});
  assert.equal(live.claimed,false);
  assert.equal(live.setup,'running');
  const deadline=Date.now()+120_000;
  let setup:any={};
  while (Date.now()<deadline) {
   setup=((await sandboxStore.readTestOrg(String(live.testOrg.id)))!.suite as any).setup;
   if (setup.status!=='running') break;
   await new Promise((resolve)=>setTimeout(resolve,500));
  }
  assert.equal(setup.status,'complete',JSON.stringify(setup));
 } finally { process.chdir(home); }
});
