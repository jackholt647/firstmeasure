import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// docs/architecture/signup-journey.md: the platform records each layer of the signup funnel, whoever writes it.
const root=await mkdtemp(path.join(os.tmpdir(),'fm-signup-journey-'));
Object.assign(process.env,{FIRSTMATE_ENV:'development',FIRSTMEASURE_DATA_ENVIRONMENT:'development',FIRSTMEASURE_DATABASE_MODE:'sqlite',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),PLATFORM_SESSION_SECRET:'isolated-signup-journey-test-secret',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure-index.sqlite')});
const storage=await import('../platform/storage.js');
const journey=await import('../signup-journey/service.js');
const vars=await import('../signup-journey/variables.js');

test('every flag write is recorded, whoever makes it, and signup start and close snapshot the state',async()=>{
 const org=await storage.createOrganization({name:'Journey Co',global:{app_flags:{apps:{photos:true}}}});
 const orgId=String(org.id);
 let view=await journey.readJourney(orgId);
 assert.equal(view.journey?.origin,'registration');
 assert.deepEqual(view.events.map((event)=>event.type),['organization.created']);
 assert.deepEqual((view.events[0]!.value as any).flags,{'apps.photos':true});

 const started=await journey.startSignup(orgId,{origin:'signup_suite',incoming:{sources:[{id:'companycam_replacer_ad',label:'CompanyCam replacer ad'}],variables:{'ad.variant':3,'Bad Key':1,'utm.source':'facebook'}}});
 assert.deepEqual(started.rejected,['Bad Key']);
 assert.equal(started.journey.origin,'signup_suite');
 assert.deepEqual(started.journey.incoming.variables,{'ad.variant':3,'utm.source':'facebook'});

 // Three different writers: saveGlobal naming the flags, mutateGlobal, and a replace of the whole document.
 await storage.saveGlobal(orgId,{data:{app_flags:{apps:{photos:true,crm:true}}}});
 await storage.mutateGlobal(orgId,(current)=>({data:{app_flags:{...(current.data as any).app_flags,apps:{photos:false,crm:true}}}}));
 await storage.saveGlobal(orgId,{data:{branding:{colors:{primary:'#000'}}}});
 const current=(await storage.readGlobal(orgId)).data as any;
 await storage.saveGlobal(orgId,{data:{...current,app_flag_overrides:{'apps.crm':false}}},{replace:true});
 view=await journey.readJourney(orgId);
 const changes=view.events.filter((event)=>event.type==='flag.changed').map((event)=>[event.key,event.previous,event.value,(event.source as any).via||'']);
 assert.deepEqual(changes,[['apps.crm',null,true,''],['apps.photos',true,false,''],['apps.crm',null,false,'console_override']]);

 await journey.setSignupVariables(orgId,{'signup.use_case':'photos_only','made.up':{a:1}});
 await journey.setSignupVariables(orgId,{'signup.use_case':'photos_only'});
 await journey.setSignupVariables(orgId,{'made.up':null});
 view=await journey.readJourney(orgId);
 assert.deepEqual(view.journey?.signup,{'signup.use_case':'photos_only'});
 assert.equal(view.events.filter((event)=>event.type==='variable.set').length,3,'setting the same value again records nothing');
 assert.deepEqual(view.undeclared.incoming,[],'utm.source and ad.variant are declared');

 const closed=await journey.closeSignup(orgId,{reason:'test'});
 assert.equal(closed.already_closed,false);
 assert.deepEqual((closed.journey.close_state as any).variables,{'signup.use_case':'photos_only'});
 assert.equal((closed.journey.close_state as any).stored['apps.photos'],false);
 assert.equal((closed.journey.close_state as any).overrides['apps.crm'],false);
 const again=await journey.closeSignup(orgId,{reason:'later'});
 assert.equal(again.already_closed,true);
 assert.equal(again.journey.signup_closed_at,closed.journey.signup_closed_at,'the first close is the one kept');
 view=await journey.readJourney(orgId);
 assert.equal(view.events.filter((event)=>event.type==='signup.closed').length,1);
});

test('variables are loose: missing or differently typed values never throw',()=>{
 const values={'ad.variant':'3',flag:'yes',list:['a','B'],empty:null};
 assert.equal(vars.variableIs(values,'ad.variant',3),true);
 assert.equal(vars.variableIs(values,'missing',3),false);
 assert.equal(vars.variableIs(undefined,'ad.variant',3),false);
 assert.equal(vars.variableNumber(values,'flag'),undefined);
 assert.equal(vars.variableBoolean(values,'flag'),true);
 assert.equal(vars.variableIs(values,'list','b'),true);
 assert.equal(vars.hasVariable(values,'empty'),false);
 assert.throws(()=>vars.declareJourneyVariables('test',[{key:'ad.variant',layer:'signup',description:'clash'}]),/declared as incoming/);
 assert.ok(vars.journeyVariables('incoming').some((entry)=>entry.key==='ad.id'));
});
