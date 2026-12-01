import assert from 'node:assert/strict';import test from 'node:test';import {readFile,readdir} from 'node:fs/promises';import vm from 'node:vm';import {execFileSync} from 'node:child_process';import {terminologyKeys} from '../scripts/terminology-snapshot.mjs';
const read=path=>readFile(new URL(path,import.meta.url),'utf8');
const catalog=await read('../../libraries/platform-terminology/platform-terminology.js');
const manifest=await read('../../libraries/apps/firstmate-apps-manifest.js');
const editor=await read('../../libraries/platform-terminology/editor.js');
test('every registered portal and project surface declares a catalogued display key',()=>{
 const apps=[],window={FirstMateEmbeddableApps:{registerManifest:app=>apps.push(app),registerApp(){}}};
 vm.runInNewContext(catalog,{window});vm.runInNewContext(manifest,{window,document:{currentScript:{src:'https://example.test/libraries/apps/firstmate-apps-manifest.js'}},URL});
 const keys=new Set(terminologyKeys());
 const tabs=apps.filter(app=>['portal_tab','project_modal_app'].includes(app.kind));assert.ok(tabs.length>=49);assert.deepEqual(tabs.filter(app=>!keys.has(app.terminologyKey)).map(app=>app.id),[]);
});
test('source terminology references are covered by the catalog',()=>{execFileSync(process.execPath,[new URL('../scripts/terminology-audit.mjs',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')],{stdio:'pipe'});});
test('editor uses shared FirstMate conversations and one locale-scoped persistence path',()=>{
 assert.match(editor,/api\.terminologyAssistant\.send/);assert.match(editor,/FirstMateAgentChat/);assert.match(editor,/localized_labels/);assert.doesNotMatch(editor,/workforce\.saveConfiguration|work\.saveConfiguration|terminologyAgent\.ask/);
 assert.match(editor,/data-sort/);assert.match(editor,/data-reset/);assert.match(editor,/role="tooltip"/);assert.match(editor,/type="search"/);
});
test('shared resolver handles empty navigation placeholders safely',()=>{
 const window={dispatchEvent(){},PlatformLanguage:{term(){throw Error('Must not resolve an empty key');}}};vm.runInNewContext(catalog,{window});assert.equal(window.PlatformTerminology.get(undefined,'Workspace'),'Workspace');
});

test('an older organization load cannot replace newer organization terminology',async()=>{
 const pending=new Map();const window={dispatchEvent(){},PlatformScheduling:{loadBranchConfig:async()=>({mappings:{}})},PlatformAPI:{terminologyConfiguration:org=>new Promise(resolve=>pending.set(org,resolve))}};
 vm.runInNewContext(catalog,{window,CustomEvent:class{constructor(type,init){this.type=type;this.detail=init.detail;}}});
 const first=window.PlatformTerminology.load('first'),second=window.PlatformTerminology.load('second');
 const labels=org=>({mappings:{localized_labels:{'en-US':{projects:{project:org}}}}});
 pending.get('second')(labels('second'));await second;pending.get('first')(labels('first'));await first;
 assert.equal(window.PlatformTerminology.current().orgId,'second');assert.equal(window.PlatformTerminology.current().mappings.localized_labels['en-US'].projects.project,'second');
});

// FM-431: the portal's tabs wait for terminology before the boot cover goes;
// that must not also wait for the scheduling configuration and its departments.
test('terminology loads from its own read without waiting for the scheduling configuration',async()=>{
 let schedulingReads=0;const window={dispatchEvent(){},PlatformScheduling:{loadBranchConfig:()=>{schedulingReads++;return new Promise(()=>{});}},PlatformAPI:{terminologyConfiguration:async()=>({mappings:{localized_labels:{'en-US':{projects:{project:'Job'}}}}})}};
 vm.runInNewContext(catalog,{window,CustomEvent:class{constructor(type,init){this.type=type;this.detail=init.detail;}}});
 const result=await window.PlatformTerminology.load('org');
 assert.equal(result.mappings.localized_labels['en-US'].projects.project,'Job');assert.equal(schedulingReads,0);
});
test('terminology falls back to the scheduling configuration when its read fails, and a refresh refreshes both',async()=>{
 const scheduling=[];const window={dispatchEvent(){},PlatformScheduling:{loadBranchConfig:async(org,branch,options)=>{scheduling.push(options.refresh);return {mappings:{labels:{projects:{project:'Fallback job'}}}};}},PlatformAPI:{terminologyConfiguration:async()=>{throw new Error('offline');}}};
 vm.runInNewContext(catalog,{window,CustomEvent:class{constructor(type,init){this.type=type;this.detail=init.detail;}}});
 assert.equal((await window.PlatformTerminology.load('org')).mappings.labels.projects.project,'Fallback job');
 window.PlatformAPI.terminologyConfiguration=async()=>({mappings:{labels:{projects:{project:'Saved job'}}}});
 assert.equal((await window.PlatformTerminology.refresh('org')).mappings.labels.projects.project,'Saved job');
 assert.deepEqual(scheduling,[false,true]);
});

test('the browser catalog is the library terminology, loaded once, with no inline terms',async()=>{
 assert.doesNotMatch(catalog,/term\('[a-z_]+', *'[A-Z]/);
 const {terminologyNamespaces}=await import('../scripts/terminology-snapshot.mjs');
 let calls=0;const scheduling={DEFAULT_MAPPINGS:{schema_version:1,labels:{}}};
 const window={dispatchEvent(){},PlatformScheduling:scheduling,PlatformLanguage:{terminologyNamespaces:async()=>{calls++;return terminologyNamespaces();}}};
 vm.runInNewContext(catalog,{window,CustomEvent:class{constructor(type,init){this.type=type;this.detail=init.detail;}}});
 await window.PlatformTerminology.ready();await window.PlatformTerminology.ready();
 assert.equal(calls,1);
 assert.equal(window.PlatformTerminology.CATALOG[0].id,'partners');
 assert.equal(window.PlatformTerminology.get('projects.project','Fallback'),'Project');
 assert.equal(window.PlatformTerminology.get('event_types.equipment_booking'),'Equipment Booking');
 assert.equal(scheduling.DEFAULT_MAPPINGS.labels.roles.sales_appointments,'Sales Appointments');
});

// FM-603: the project finance tab names itself with terminology everywhere (header, loading, "Back to …", the
// registration's title and the portal's first-paint cover), never a hard-coded "Money".
test('the project finance tab names itself only through terminology',async()=>{
 const {terminologyNamespaces}=await import('../scripts/terminology-snapshot.mjs');
 const money=Object.fromEntries(terminologyNamespaces().find(entry=>entry.id==='money').terms.map(item=>[item.key,item.label]));
 assert.equal(money.workspace,money.project_tab_short,'the tab header says what the tab says');
 const app=await read('../../libraries/apps/money/project.js');
 assert.doesNotMatch(app,/["'`](?:Loading money\.\.\.|Back to Money|Money)["'`]/);
 assert.match(app,/workspaceText\('loading_workspace'/);assert.match(app,/workspaceText\('back_to_workspace'/);
 assert.match(app,/terminologyKey: 'money\.project_tab'/);
 // A message with a {placeholder} must be an ICU message in every language, or it shows the raw "{workspace}".
 const packs=['catalog-source.json',...(await readdir(new URL('../platform/localization/packs/',import.meta.url))).map(file=>'packs/'+file)];
 for(const file of packs){const messages=JSON.parse(await read('../platform/localization/'+file)).money;for(const key of ['loading_workspace','back_to_workspace']){assert.equal(messages[key]?.format,'icu',`${file} money.${key}`);assert.match(messages[key].message,/\{workspace\}/,`${file} money.${key}`);}}
 const portal=await read('../../portal/index.php'),keys=new Set(terminologyKeys());
 const covers=[...portal.matchAll(/'([a-z]+)'=>\['([a-z_]+\.[a-z_]+)','[^']+','fa-[a-z-]+'\]/g)];
 assert.ok(covers.length>=8);assert.deepEqual(covers.filter(([, ,key])=>!keys.has(key)).map(([, ,key])=>key),[]);
 assert.doesNotMatch(portal,/'money'=>\['Money'|'money'=>'Money'|'Scope','Money'/);
});

// GP-419: on a narrow project window the tab strip switches to short names (FM-371); long tab names declare one,
// in every language, or the strip cuts them off ("Checkli…").
test('long project tab names declare a short name in every language',async()=>{
 const {terminologyNamespaces}=await import('../scripts/terminology-snapshot.mjs');
 const terms=new Map(terminologyNamespaces().flatMap(entry=>entry.terms.map(item=>[`${entry.id}.${item.key}`,item.label])));
 const required={'checklists.project_tab':'Lists','checklists.crew_project_tab':'Lists','money.project_tab':'Finance'};
 for(const [key,short] of Object.entries(required))assert.equal(terms.get(`${key}_short`),short,`${key}_short`);
 const packs=(await readdir(new URL('../platform/localization/packs/',import.meta.url))).map(file=>'packs/'+file);
 for(const file of packs){const messages=JSON.parse(await read('../platform/localization/'+file)).terminology;for(const key of Object.keys(required))assert.ok(messages[`${key}_short`],`${file} terminology.${key}_short`);}
});
