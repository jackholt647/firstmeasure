import test from 'node:test'; import {mkdtemp} from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path';
// The whole history on PostgreSQL, timed, with the stats the assistant reads. Slow (~15 min): run on purpose with
// DEMO_FULL=1 node tests/run-embedded-postgres.mjs tests/demo-history-postgres.test.ts (DEMO_LIMIT, DEMO_CONC to vary).
test('demo history on postgres',{skip:!process.env.TEST_POSTGRES_URL||!process.env.DEMO_FULL,timeout:3_600_000},async()=>{
 const url=String(process.env.TEST_POSTGRES_URL);
 const root=await mkdtemp(path.join(os.tmpdir(),'demo-history-pg-'));
 Object.assign(process.env,Object.fromEntries(['PLATFORM','PRICEBOOK','SIGNUP_SANDBOX','MESSAGING','CHANNELS','CALLS'].map(key=>[key+'_STORAGE_ROOT',path.join(root,key.toLowerCase())])));
 Object.assign(process.env,{FIRSTMATE_ENV:'test',NODE_ENV:'test',FIRSTMEASURE_DATA_ENVIRONMENT:'development',PLATFORM_HEARTBEAT_DISABLED:'1',EMAIL_OUTBOUND_DISABLED:'1',PLATFORM_SESSION_SECRET:'demo-history-test-secret',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'fm'),INTERNAL_STORAGE_ROOT:path.join(root,'internal'),
  FIRSTMEASURE_DATABASE_MODE:'postgres',DATABASE_URL:url,DATABASE_ADMIN_URL:url,POSTGRES_POOL_MAX:'24',POSTGRES_AUTO_MIGRATE:'true',POSTGRES_ALLOW_EMPTY_IMPORT:'true',FIRSTMEASURE_JOB_WORKERS:'0'});
 const signup=await import('../signup-sandbox/service.js');await signup.ensureSeedData();
 const {authContext:ctx}=await signup.createTestInstance('swf_instant_full_org');
 const {ensureDemoHistoryFeatures}=await import('../development/demo-history/features.js');console.log(await ensureDemoHistoryFeatures(ctx));
 const {generateDemoHistory}=await import('../development/demo-history/run.js');const T0=Date.now();
 const r=await generateDemoHistory(ctx,{limit:Number(process.env.DEMO_LIMIT||30),concurrency:Number(process.env.DEMO_CONC||4),onProgress:(d:number,t:number)=>{if(d%25===0||d===t)console.log('PROGRESS',d,'/',t,Math.round((Date.now()-T0)/1000)+'s');}});
 for(const k in r.timings_ms)console.log(k.padEnd(16),r.timings_ms[k],'ms /',r.step_counts[k],'=',Math.round(r.timings_ms[k]!/(r.step_counts[k]||1)));
 console.log('seconds',r.seconds,JSON.stringify(r.failures,null,1));
 console.log('plan summary',JSON.stringify(r.plan));
 const t=Date.now();const {syncOrganizationStats}=await import('../stats/sync.js');console.log('stats sync',JSON.stringify(await syncOrganizationStats(ctx.orgId,{force:true})).slice(0,300),(Date.now()-t)+'ms');
 const {executeMetricSpec}=await import('../stats/metrics.js');
 for(const [name,spec] of Object.entries({
  leads_by_source:{source:'projects',agg:'count',group_by:'source',time:{field:'created_at',preset:'last_365_days'}},
  sold_last_365:{source:'projects',agg:'count',filters:[{field:'sold_at',op:'is_set'}],time:{field:'sold_at',preset:'last_365_days'}},
  completed_by_month:{source:'projects',agg:'count',filters:[{field:'completed_at',op:'is_set'}],group_by:'completed_at',bucket:'month',time:{field:'completed_at',preset:'last_365_days'}},
  collected_365:{source:'projects',agg:'sum',measure:'collected_cents',time:{field:'sold_at',preset:'last_365_days'}},
  contract_365:{source:'projects',agg:'sum',measure:'contract_cents',filters:[{field:'sold_at',op:'is_set'}],time:{field:'sold_at',preset:'last_365_days'}},
  outstanding:{source:'projects',agg:'sum',measure:'outstanding_cents'},
  by_status:{source:'projects',agg:'count',group_by:'status'},
  by_rep:{source:'projects',agg:'count',group_by:'primary_user_id',filters:[{field:'sold_at',op:'is_set'}]}
 })) { try { console.log('STAT',name,JSON.stringify(await executeMetricSpec(ctx.orgId,spec)).slice(0,700)); } catch(e:any){ console.log('STAT',name,'ERR',e.message); } }
 const storage=await import('../platform/storage.js');
 for(const c of ['projects','documents','payment_obligations','payment_invoices','payment_transactions','material_lists','customer_portals'])console.log('COUNT',c,(await storage.listDocuments(ctx.orgId,c)).length);
});
