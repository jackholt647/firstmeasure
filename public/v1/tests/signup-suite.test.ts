import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// docs/architecture/signup-journey.md, "Signup Suite": launching a test organization at a layer of the signup funnel.
test('the Signup Suite launches at signup or as a signed-up org from layered presets, and saves what happened as a preset',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'fm-signup-suite-'));
 Object.assign(process.env,{FIRSTMATE_ENV:'development',FIRSTMEASURE_DATA_ENVIRONMENT:'development',FIRSTMEASURE_DATABASE_MODE:'sqlite',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),SIGNUP_SANDBOX_STORAGE_ROOT:path.join(root,'sandbox'),PLATFORM_SESSION_SECRET:'isolated-signup-suite-test-secret',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure-index.sqlite')});
 await import('../platform/capability_defs.js');
 await import('../platform/widgets/catalog.js');
 const {saveLibraryEntry}=await import('../platform/capability-library.js');
 const suite=await import('../signup-suite/service.js');
 const home=process.cwd();
 process.chdir(root);
 try {
  const author={kind:'person' as const,id:'operator@1m8.test'};
  await saveLibraryEntry('signup_suite_preset','test_ad',{title:'Came from the CompanyCam replacer ad',layer:'incoming',incoming:{sources:[{id:'companycam_replacer_ad'}],variables:{'ad.id':'companycam_replacer','ad.variant':3}}},author);
  await saveLibraryEntry('signup_suite_preset','test_photos_only',{title:'Photos only',layer:'signup',based_on:'test_ad',signup:{variables:{'signup.use_case':'photos_only'},app_flags:{'apps.crm':true},settings:{'app_placements':{'portal.automations_hub':'hidden'},'app_groups.communications.members.center':'hidden'}}},author);
  await assert.rejects(saveLibraryEntry('signup_suite_preset','test_bad_settings',{title:'Bad',layer:'signup',signup:{settings:{'app_flags.apps.crm':true}}},author),/signup\.app_flags/,'flags are set as flags, not settings');

  const plan=await suite.planLaunch({layer:'org',preset_id:'test_photos_only',incoming:{variables:{'ad.variant':4}}});
  assert.deepEqual(plan.plan.chain,['test_ad','test_photos_only']);
  assert.deepEqual(plan.plan.incoming.variables,{'ad.id':'companycam_replacer','ad.variant':4},'the launch\'s own data is laid over the preset chain');

  const org=await suite.launch({layer:'org',preset_id:'test_photos_only',label:'Suite org'});
  assert.equal(org.redirect,'/portal/');
  const view=await suite.readInstance(String(org.testOrg.id));
  assert.equal(view.journey?.origin,'signup_suite');
  assert.deepEqual((view.journey?.incoming as any).variables,{'ad.id':'companycam_replacer','ad.variant':3});
  assert.deepEqual(view.journey?.signup,{'signup.use_case':'photos_only'});
  assert.ok(view.journey?.signup_closed_at,'launching as an org closes signup');
  assert.equal((view.journey?.close_state as any).stored['apps.crm'],true);
  const crm=view.events.find((event)=>event.type==='flag.changed'&&event.key==='apps.crm');
  assert.equal(crm?.value,true);
  assert.equal((crm?.source as any).tool,'signup_suite:test_photos_only','a flag a preset set says so');
  assert.deepEqual(view.events.map((event)=>event.type).filter((type)=>type!=='flag.changed'),['organization.created','signup.started','variable.set','signup.closed']);
  assert.equal(view.current.onboarding_completed,true);
  const {readGlobal}=await import('../platform/storage.js');
  const global=(await readGlobal(String(org.testOrg.org_id))).data as any;
  assert.equal(global.app_placements['portal.automations_hub'],'hidden','signup settings are laid onto the organization');
  assert.deepEqual(global.app_groups.communications,{default:'inbox',members:{center:'hidden'}},'a dot path keeps the rest of the setting');
  assert.equal((view.instance as any).password,undefined,'the test login is never sent');

  const walking=await suite.launch({layer:'signup',preset_id:'test_ad'});
  assert.notEqual(walking.redirect,'/portal/');
  const open=await suite.readInstance(String(walking.testOrg.id));
  assert.equal(open.journey?.signup_closed_at,'','launching at signup leaves signup open for the workflow to close');
  assert.equal((await suite.listInstances()).length,2);

  const saved=await suite.snapshotPreset(String(org.testOrg.id),{layer:'signup',id:'saved_photos_only',title:'Saved photos only'},author);
  assert.equal((saved.data as any).signup.app_flags['apps.crm'],true);
  assert.deepEqual((saved.data as any).signup.variables,{'signup.use_case':'photos_only'});
  await assert.rejects(suite.snapshotPreset(String(walking.testOrg.id),{layer:'signup',id:'too_early'},author),/not closed/);
  await assert.rejects(suite.planLaunch({layer:'sideways'}),/Launch at one of/);
 } finally { process.chdir(home); }
});
