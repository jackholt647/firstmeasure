// The synthetic category `lead_import` (development/lead-import-samples.ts): a sample Google LSA account polled once
// and a few email and API deliveries, one uncertain; off unless asked for, and a second run adds nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
test('lead import sample data is opt-in, populated and repeat-safe',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'dev-lead-import-'));
 Object.assign(process.env,Object.fromEntries(['PLATFORM','PRICEBOOK','SIGNUP_SANDBOX','MESSAGING','CHANNELS','CALLS','CRM'].map(key=>[key+'_STORAGE_ROOT',path.join(root,key.toLowerCase())])));
 Object.assign(process.env,{FIRSTMATE_ENV:'test',NODE_ENV:'test',FIRSTMEASURE_DATA_ENVIRONMENT:'development',PLATFORM_HEARTBEAT_DISABLED:'1',EMAIL_OUTBOUND_DISABLED:'1',PLATFORM_SESSION_SECRET:'development-lead-import-test-secret'});
 const signup=await import('../signup-sandbox/service.js');await signup.ensureSeedData();
 const {authContext:ctx}=await signup.createTestInstance('swf_instant_full_org');
 const tools=await import('../development/synthetic-data.js');
 const only=(...keys:string[])=>({company:'roofing',categories:Object.fromEntries(tools.CATEGORIES.map(c=>[c.id,keys.includes(c.id)]))});
 assert.equal(tools.CATEGORIES.find(c=>c.id==='lead_import')?.label,'Lead import');
 const {saveCapabilityValues}=await import('../platform/capabilities.js');
 await saveCapabilityValues(ctx.orgId,{'platform.lead_import':false});
 await assert.rejects(tools.generateSyntheticData(ctx,{company:'roofing',categories:{lead_import:true,events:false,equipment:false,projects:false,contacts:false,material_lists:false,document_types:false,users:false,channels:false,communication:false}}),/Enable lead import/);
 await saveCapabilityValues(ctx.orgId,{'platform.lead_import':true,'platform.contacts':true});
 const {leadDeliveries}=await import('../leads/intake.js');const ads=await import('../integrations/google-ads.js');
 const delivered=async()=>(await leadDeliveries(ctx.orgId,{limit:100})).items as any[];
 // Not asked for: callers that leave it out (every category on by default) get no lead import.
 const keys=tools.CATEGORIES.map(c=>c.id).filter(id=>id!=='lead_import');
 const off=await tools.generateSyntheticData(ctx,{company:'roofing',categories:Object.fromEntries(keys.map(k=>[k,k==='contacts']))});
 assert.equal(off.results.lead_import,undefined);assert.equal((await delivered()).length,0);
 const first=await tools.generateSyntheticData(ctx,only('lead_import'));
 const result=first.results.lead_import as any;
 assert.equal(result.status,'complete',JSON.stringify(first.results));
 assert.equal(result.created,2);assert.equal(result.google_ads.connected,true);assert.equal(result.google_ads.leads,3);assert.equal(result.google_ads.skipped,1);
 const rows=await delivered();
 assert.equal(rows.length,8,JSON.stringify(rows));
 assert.deepEqual([...new Set(rows.map(d=>d.state))].sort(),['imported','rejected','uncertain']);
 assert.equal(rows.filter(d=>String(d.source_id).startsWith('google-ads:')).length,4);
 assert.ok(rows.some(d=>d.source_id==='email:default')&&rows.some(d=>d.source_id==='publication:roof-quote-widget'));
 const connection=(await ads.googleAdsState(ctx)).connection as any;assert.equal(connection.mode,'sample');
 const {readSourceCatalog}=await import('../crm/sources.js');
 assert.ok((await readSourceCatalog(ctx.orgId)).sources.some(s=>s.id==='google_lsa'),'Connecting adds Google LSA to the source catalog');
 const again=(await tools.generateSyntheticData(ctx,only('lead_import'))).results.lead_import as any;
 assert.equal(again.created,0);assert.equal(again.google_ads.connected,false);
 const after=await delivered();
 assert.equal(after.length,8);assert.equal(((await ads.googleAdsState(ctx)).connection as any).mode,'sample');
 assert.ok(after.every(d=>d.attempts===rows.find(r=>r.id===d.id)?.attempts||String(d.source_id).startsWith('google-ads:')),'A repeat run leaves the sample rows as they were');
});
