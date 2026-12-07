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

// A Fully set up launch: the organization's own name (made unique), its logo and colors where branding keeps them, the
// company profile and trades carried into synthetic data, and every guided experience finished, so no tab plays one.
test('a Fully set up launch takes a unique name and a logo, keeps profile and trades, and leaves no guide to play',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'fm-signup-suite-configured-'));
 Object.assign(process.env,{FIRSTMATE_ENV:'development',FIRSTMEASURE_DATA_ENVIRONMENT:'development',FIRSTMEASURE_DATABASE_MODE:'sqlite',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),SIGNUP_SANDBOX_STORAGE_ROOT:path.join(root,'sandbox'),PLATFORM_SESSION_SECRET:'isolated-signup-suite-test-secret',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure-index.sqlite')});
 await import('../platform/capability_defs.js');
 await import('../platform/widgets/catalog.js');
 const {saveLibraryEntry}=await import('../platform/capability-library.js');
 const suite=await import('../signup-suite/service.js');
 const {registerExperienceForTests}=await import('../guided-experiences/registry.js');
 const guides=await import('../guided-experiences/service.js');
 const {listProgress}=await import('../guided-experiences/store.js');
 const t=(key:string,text:string)=>({key,text});
 // One of each: an organization setup on a tab, a person's tour on a tab, an announcement when the app loads.
 registerExperienceForTests({id:'test.suite_setup',version:1,kind:'overlay',scope:'organization',title:t('gx_test_suite_setup','Setup'),variants:[{id:'a',weight:1}],triggers:[{kind:'tab_opened',tab:'portal.scheduling'}],steps:[{id:'one',title:t('gx_test_suite_s1','One'),body:t('gx_test_suite_s1b','First'),targets:[]}]} as any);
 registerExperienceForTests({id:'test.suite_tour',version:1,kind:'overlay',scope:'person',replayable:true,title:t('gx_test_suite_tour','Tour'),variants:[{id:'a',weight:1},{id:'b',weight:1}],triggers:[{kind:'tab_opened',tab:'project.photos'},{kind:'manual'}],steps:[{id:'one',title:t('gx_test_suite_1','One'),body:t('gx_test_suite_1b','First'),targets:['#one']}]} as any);
 registerExperienceForTests({id:'test.suite_news',version:1,kind:'overlay',scope:'person',title:t('gx_test_suite_news','News'),variants:[{id:'a',weight:1}],triggers:[{kind:'app_loaded'}],steps:[{id:'one',title:t('gx_test_suite_n1','One'),body:t('gx_test_suite_n1b','First'),targets:[]}]} as any);
 const home=process.cwd();
 process.chdir(root);
 try {
  const author={kind:'person' as const,id:'operator@1m8.test'};
  await saveLibraryEntry('signup_suite_preset','test_demo',{title:'Demo roofing company',layer:'configured',signup:{variables:{},app_flags:{},settings:{},app_offers:[]},setup:{synthetic:{company:'roofing',categories:{projects:true},profile:'roofing_with_subs',trades:{siding:false}}},tags:['default']},author);
  await assert.rejects(saveLibraryEntry('signup_suite_preset','test_bad_profile',{title:'Bad',layer:'configured',setup:{synthetic:{categories:{},profile:'no_such_profile'}}},author),/company profile/);
  await assert.rejects(saveLibraryEntry('signup_suite_preset','test_bad_trade',{title:'Bad',layer:'configured',setup:{synthetic:{categories:{},trades:{plumbing:true}}}},author),/not a trade/);

  // The launch's own profile and trades are laid over the preset's, trade by trade; its categories only when it picks any.
  const plan=await suite.planLaunch({layer:'configured',preset_id:'test_demo',setup:{synthetic:{categories:{},trades:{gutters:false}}}});
  assert.deepEqual(plan.plan.setup.synthetic,{company:'roofing',categories:{projects:true},profile:'roofing_with_subs',trades:{siding:false,gutters:false}});
  // The one-line summary's numbers: what the demo history would write for this profile and these trades.
  assert.equal(plan.preview?.profile,'roofing_with_subs');
  assert.ok(plan.preview&&plan.preview.projects>0&&plan.preview.minutes>0,JSON.stringify(plan.preview));
  assert.equal((await suite.planLaunch({layer:'configured',setup:{synthetic:{categories:{}}}})).preview,null);

  assert.throws(()=>suite.launchOrganization({name:'X',logo:{content_type:'application/pdf',data_base64:'AAAA'}}),/PNG, JPEG/);
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const {readGlobal}=await import('../platform/storage.js');
  // Whatever synthetic data does here (it is the history session's to test), the guides are finished after it.
  const first=await suite.launch({layer:'configured',preset_id:'test_demo',setup:{synthetic:{categories:{}}},organization:{name:'Summit  Ridge Roofing',logo:{filename:'logo.png',content_type:'image/png',data_base64:png},colors:{primary:'#2E7D32',secondary:'#1B1B1B'}}});
  assert.equal(first.org_name,'Summit Ridge Roofing');
  assert.equal(first.name_suffixed,false);
  const branding=((await readGlobal(String(first.testOrg.org_id))).data as any).branding;
  assert.match(branding.logo,/\/media\/.+\/logo\?rev=/,'the logo is where the branding page puts it');
  assert.equal(branding.logo_node_url,branding.logo);
  assert.deepEqual([branding.colors.primary,branding.colors.accent,branding.colors.secondary],['#2E7D32','#2E7D32','#1B1B1B']);
  assert.deepEqual(((await readGlobal(String(first.testOrg.org_id))).data as any).app_offers,[],'the preset starts every offered app');

  // A demo company's owner is the profile's owner (John Doe), on their user and their account, and in every department.
  {
   const orgId=String(first.testOrg.org_id),ownerId=String((first.authContext as any).userId);
   const {readDocument,readIdentity}=await import('../platform/storage.js');
   const user=(await readDocument(orgId,'users',ownerId)).data as any;
   assert.deepEqual([user.name,user.display_name,user.job_title,user.role],['John Doe','John Doe','Owner','owner']);
   assert.match(user.email,/@/,'the login email stays the sandbox address');
   assert.equal((await readIdentity(String(user.identity_id))).name,'John Doe');
   assert.deepEqual((first.setup_report as any[]).find((entry)=>entry.owner)?.owner,{name:'John Doe',title:'Owner'});
   const {readOrganizationDepartments}=await import('../workforce/departments.js');
   const active=(await readOrganizationDepartments(orgId)).departments.filter((row)=>row.status!=='archived');
   assert.ok(active.length,'the demo company has departments');
   for (const row of active) assert.ok(row.subject_keys.includes(`organization_user:${ownerId}`),`the owner is in ${row.label}`);
  }

  const second=await suite.launch({layer:'configured',preset_id:'test_demo',setup:{synthetic:{categories:{}}},organization:{name:'summit ridge roofing'}});
  assert.equal(second.org_name,'summit ridge roofing 2','a name in use gets a number');
  assert.equal(second.name_suffixed,true);

  // Nothing is left to play for the owner: every experience they could see is finished and arms no trigger but manual.
  const owner=first.authContext as any;
  const listed=(await guides.availableExperiences(owner,{tab:'project.photos'})).experiences;
  for (const entry of listed) {
   assert.notEqual(entry.progress?.status??'none','started',`${entry.id} is finished`);
   assert.ok(entry.progress,`${entry.id} has progress`);
   assert.deepEqual(entry.triggers.filter((trigger:any)=>trigger.kind!=='manual'),[],`${entry.id} arms no trigger`);
  }
  assert.equal(listed.some((entry)=>entry.id==='test.suite_setup'),false,'a finished setup that is not replayable is not listed');
  assert.ok(listed.some((entry)=>entry.id==='test.suite_tour'),'a replayable tour stays listed, finished, for "show me again"');
  // Everyone the launch made is covered too, and again it is a no-op.
  const report=(first.setup_report as any[]).find((entry)=>entry.guides)?.guides;
  assert.ok(report && report.finished>=3,'the launch reports what it finished');
  const again=await guides.finishEveryGuide(owner,['usr_crew_lead']);
  const rows=await listProgress(String(first.testOrg.org_id),['usr_crew_lead']);
  assert.deepEqual(rows.filter((row)=>row.experience_id.startsWith('test.suite_')).map((row)=>[row.experience_id,row.status]).sort(),[['test.suite_news','completed'],['test.suite_tour','completed']]);
  assert.equal((await guides.finishEveryGuide(owner,['usr_crew_lead'])).finished,0,'already finished rows are left alone');
  assert.ok(again.finished>=2);
 } finally { process.chdir(home); }
});

// Sign in as: a generated person has no login, gets one the first time (no password, this organization only, removed
// with the company) and the same one after that; the session is theirs, not the owner's.
test('the Signup Suite lists a launched company\'s people and signs in as one of them',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'fm-signup-suite-people-'));
 Object.assign(process.env,{FIRSTMATE_ENV:'development',FIRSTMEASURE_DATA_ENVIRONMENT:'development',FIRSTMEASURE_DATABASE_MODE:'sqlite',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),SIGNUP_SANDBOX_STORAGE_ROOT:path.join(root,'sandbox'),PLATFORM_SESSION_SECRET:'isolated-signup-suite-test-secret',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure-index.sqlite')});
 await import('../platform/capability_defs.js');
 await import('../platform/widgets/catalog.js');
 const suite=await import('../signup-suite/service.js');
 const people=await import('../signup-suite/people.js');
 const storage=await import('../platform/storage.js');
 const {loginPlatformVerifiedIdentity}=await import('../platform/auth.js');
 const home=process.cwd();
 process.chdir(root);
 try {
  const org=await suite.launch({layer:'org',label:'People org'});
  const orgId=String(org.testOrg.org_id);
  await storage.upsertDocument(orgId,'users',{id:'user_crew_jamie',data:{name:'Jamie Reyes',title:'Installer',email:'jamie.abc12345@example.test',role:'member',access_role_ids:['crew_member']}});
  const listed=await people.listSuitePeople(orgId);
  assert.equal(listed[0]!.owner,true,'the owner is first');
  const jamie=listed.find((entry)=>entry.id==='user_crew_jamie')!;
  assert.equal(jamie.has_login,false);
  assert.ok(jamie.roles.length===1&&jamie.roles[0]!.length>0);

  const identity=await people.loginForPerson(orgId,'user_crew_jamie');
  assert.equal(identity.password_hash,'','nobody knows its password');
  assert.deepEqual((identity.memberships as any[]).map((entry)=>[entry.organization_id,entry.user_id]),[[orgId,'user_crew_jamie']]);
  assert.equal((identity.metadata as any).org_copy.organization_id,orgId,'deleting the company removes it');
  assert.equal(((await storage.readDocument(orgId,'users','user_crew_jamie')).data as any).identity_id,identity.id);
  assert.equal(((await storage.readDocument(orgId,'users','user_crew_jamie')).data as any).title,'Installer','the rest of the person is kept');
  assert.equal((await people.loginForPerson(orgId,'user_crew_jamie')).id,identity.id,'the same login the second time');
  const ctx=await loginPlatformVerifiedIdentity({identity,organizationId:orgId});
  assert.equal(ctx.userId,'user_crew_jamie');
  assert.equal(ctx.orgId,orgId);
  await assert.rejects(people.loginForPerson(orgId,'user_nobody'),/not in this company/);
 } finally { process.chdir(home); }
});

test('the Signup Suite controls a launched company: demo mode and leads, acting as its owner',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'fm-signup-suite-controls-'));
 Object.assign(process.env,{FIRSTMATE_ENV:'development',FIRSTMEASURE_DATA_ENVIRONMENT:'development',FIRSTMEASURE_DATABASE_MODE:'sqlite',PLATFORM_STORAGE_ROOT:path.join(root,'platform'),SIGNUP_SANDBOX_STORAGE_ROOT:path.join(root,'sandbox'),PLATFORM_SESSION_SECRET:'isolated-signup-suite-test-secret',FIRSTMEASURE_STORAGE_ROOT:path.join(root,'firstmeasure'),FIRSTMEASURE_INDEX_DB_PATH:path.join(root,'firstmeasure-index.sqlite'),EMAIL_OUTBOUND_DISABLED:'1',WORK_SCHEDULER_DISABLED:'1'});
 await import('../platform/capability_defs.js');
 await import('../platform/widgets/catalog.js');
 const suite=await import('../signup-suite/service.js');
 const storage=await import('../platform/storage.js');
 const home=process.cwd();
 process.chdir(root);
 const {default:Fastify}=await import('fastify');const app=Fastify();
 try {
  const {registerSignupSuiteApi}=await import('../signup-suite/api.js');await app.register(registerSignupSuiteApi,{prefix:'/v1/signup-suite'});
  const org=await suite.launch({layer:'org',label:'Controls org'});
  const id=String(org.testOrg.id), orgId=String(org.testOrg.org_id);
  const base=`/v1/signup-suite/instances/${id}`;
  const controls=(await app.inject({method:'GET',url:`${base}/controls`})).json();
  assert.equal(controls.ok,true,JSON.stringify(controls));
  assert.equal(controls.demo_mode,false);
  assert.ok(controls.leads.sources.length>0,'sources to pick from');
  assert.deepEqual(controls.leads.fields.map((f:any)=>f.id),['name','phone','email','address','source','note']);

  // Demo mode is the organization's, and the development tools audience follows it.
  assert.equal((await app.inject({method:'POST',url:`${base}/demo-mode`,payload:{demo:true}})).json().demo_mode,true);
  assert.equal(((await storage.readOrganization(orgId)).metadata as any).demo_mode,true);
  assert.equal((await app.inject({method:'GET',url:`${base}/controls`})).json().demo_mode,true);
  assert.equal((await app.inject({method:'POST',url:`${base}/demo-mode`,payload:{demo:false}})).json().demo_mode,false);

  // Leads: a specific one with a chosen source, then random ones; nothing here signs the browser in.
  const source=controls.leads.sources[0];
  const specific=await app.inject({method:'POST',url:`${base}/leads`,payload:{count:1,source_id:source.id,custom:{name:'Pat Demo',phone:'(555) 010-0100'}}});
  assert.equal(specific.statusCode,200,specific.body);
  assert.equal(specific.headers['set-cookie'],undefined,'the Suite window stays signed out of the company');
  const made=specific.json();
  assert.equal(made.organization_id,orgId);
  assert.deepEqual([made.leads[0].name,made.leads[0].phone,made.leads[0].source],['Pat Demo','(555) 010-0100',source.label]);
  const random=(await app.inject({method:'POST',url:`${base}/leads`,payload:{count:3}})).json();
  assert.equal(random.created,3);
  assert.equal((await app.inject({method:'POST',url:`${base}/leads`,payload:{count:99}})).statusCode,400);
  assert.equal((await app.inject({method:'GET',url:'/v1/signup-suite/instances/sbi_nowhere/controls'})).statusCode,404);
 } finally { await app.close(); process.chdir(home); }
});
