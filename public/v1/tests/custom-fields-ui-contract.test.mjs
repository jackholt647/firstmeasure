import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);

async function source(path){
  return readFile(new URL(path, root), 'utf8');
}

async function loadRuntime(definitions = [], extra = {}){
  const saves = [];
  const window = {
    ...extra,
    __APP:{ userOrgId:'org_test', userBranchId:'branch_test' },
    Portal:{
      cfg:{ userOrgId:'org_test' },
      branchModules:{ currentBranchId:() => 'branch_test' }
    },
    PlatformAPI:{
      branchModules:{
        get:async () => ({ data:{ fields:definitions } }),
        save:async (...args) => { saves.push(args); return { ok:true }; }
      },
      ...extra.PlatformAPI
    },
    CustomEvent:class CustomEvent { constructor(type, init = {}){ this.type = type; this.detail = init.detail; } },
    dispatchEvent(){},
    addEventListener(){},
    setTimeout,
    clearTimeout,
    Intl,
    Date,
    Math,
    console
  };
  window.window = window;
  vm.runInNewContext(await source('libraries/custom-fields/firstmate-custom-fields.js'), window, { filename:'firstmate-custom-fields.js' });
  await window.FirstMateCustomFields.load({ force:true });
  return { api:window.FirstMateCustomFields, saves };
}

test('custom fields normalize visibility, scope gates, and formula values', async () => {
  const { api } = await loadRuntime([
    { id:'hours', key:'labor_hours', label:'Labor hours', entity:'project', type:'number', show_in_scope:true, formula_available:true },
    { id:'rate', key:'hourly_rate', label:'Hourly rate', entity:'project', type:'currency', formula_available:true },
    { id:'total', key:'labor_total', label:'Labor total', entity:'project', type:'formula', formula:'{{labor_hours}} * {{hourly_rate}}', formula_available:true },
    { id:'roof', key:'roof_system', label:'Roof system', entity:'project', type:'select', scope_mode:'selected', scopes:['roof_replacement'] },
    { id:'hidden', key:'automation_score', label:'Automation score', entity:'project', type:'number', background_only:true, formula_available:true },
    { id:'contact', key:'referral_source', label:'Referral source', entity:'contact', type:'text' }
  ]);
  const project = {
    scope:{ pieces:[{ template_id:'roof_replacement' }] },
    custom_field_values:{ labor_hours:4, hourly_rate:75, automation_score:9 }
  };

  assert.equal(api.fieldsFor('project', project, { location:'overview' }).some((field) => field.key === 'roof_system'), true);
  assert.equal(api.fieldsFor('project', project, { location:'overview' }).some((field) => field.key === 'automation_score'), false);
  assert.deepEqual(Array.from(api.scopeTokens(project)).includes('roof_replacement'), true);
  assert.equal(api.scopeEntries(project).some((entry) => entry.key === 'labor_hours'), true);
  assert.deepEqual({ ...api.valuesForFormula(project) }, {
    custom_labor_hours:4,
    custom_hourly_rate:75,
    custom_labor_total:300,
    custom_automation_score:9
  });
});

// GP-448: boot spent ~5.5 s (phone, 4x CPU) cloning the definitions cache and every assignable-subject list on each
// call. Reading definitions again with the same cached revision must do no clone work, and editors rendering at once
// must share one subjects request.
test('reading definitions twice with the same revision does no clone work', async () => {
  let clones = 0, resolves = 0;
  const subjects = Array.from({ length:50 }, (_, index) => ({ subject_type:'organization_user', id:`user_${index}`, name:`User ${index}` }));
  const { api } = await loadRuntime([
    { id:'owner', key:'owner', label:'Owner', entity:'project', type:'organization_user' },
    { id:'crew', key:'crew', label:'Crew', entity:'project', type:'assignable_subject' },
    { id:'code', key:'job_code', label:'Job code', entity:'project', type:'text', ui:{ project_tag_label:'Code' } }
  ], {
    structuredClone:(value) => { clones += 1; return structuredClone(value); },
    PlatformAPI:{ workforce:{ resolveAssignableSubjects:async () => { resolves += 1; return { subjects }; } } }
  });
  const project = { id:'p1', custom_field_values:{ job_code:'A-1', owner:{ subject_type:'organization_user', subject_id:'user_3' } } };
  const first = api.definitionsFor('project', project, { location:'all' });
  clones = 0;
  for (let i = 0; i < 20; i += 1) {
    const definitions = api.definitionsFor('project', project, { location:'all' });
    api.fieldsFor('project', project, { location:'all' });
    api.cachedFields();
    api.valuesForFormula(project);
    const code = definitions.find((definition) => definition.path === 'job_code');
    api.formatValue(code, api.valueFor(code, project));
  }
  assert.equal(clones, 0, 'definitionsFor, fieldsFor, cachedFields and valueFor must not clone the cache');
  // Callers still get their own top-level objects, and the cache cannot be changed through them.
  const copy = api.definitionsFor('project', project, { location:'all' });
  assert.notEqual(copy[0], first[0]);
  copy.find((definition) => definition.path === 'job_code').label = 'Changed';
  assert.equal(api.definitionsFor('project', project).find((definition) => definition.path === 'job_code').label, 'Job code');
  assert.throws(() => { 'use strict'; api.cachedFields().find((field) => field.key === 'job_code').ui.project_tag_label = 'x'; });

  // Two editors at once: one request per policy, and the subjects list is shared, not copied.
  const mount = () => ({ innerHTML:'', querySelector:() => null, querySelectorAll:() => [], addEventListener(){}, dataset:{} });
  clones = 0;
  const before = resolves;
  await Promise.all([api.renderEditor(mount(), project, 'project', { location:'all' }).catch(() => null), api.renderEditor(mount(), project, 'project', { location:'all' }).catch(() => null)]);
  const policies = resolves - before;
  assert.ok(policies <= 2, `one request per distinct policy, got ${policies}`);
  await api.renderEditor(mount(), project, 'project', { location:'all' }).catch(() => null);
  assert.equal(resolves - before, policies, 'a later render reads the cached subjects');
  assert.equal(clones, 0, 'hydrating assignable fields must not clone the subjects');
});

test('contact values use a dedicated contact payload and definitions persist in the branch module', async () => {
  const { api, saves } = await loadRuntime([]);
  const contact = api.applyValues({ name:'Ada' }, 'contact', { referral_source:'Partner' });
  assert.equal(contact.contact_custom_field_values.referral_source, 'Partner');
  assert.equal(contact.custom_field_values.referral_source, 'Partner');

  await api.saveDefinitions([{ key:'job_code', label:'Job code', entity:'project', type:'text' }]);
  assert.equal(saves.length, 1);
  assert.equal(saves[0][2], 'custom_fields');
  assert.equal(saves[0][3].fields[0].show_in_overview, true);
});

// GP-567: the contact window hides `relationships.other` (a built-in list field) from its editor; an unset list failed
// "Value must be array." on every save, so nothing the window changed (a new profile photo) was ever stored.
test('an unset optional list or object field does not fail the editor check', async () => {
  const { api } = await loadRuntime([], { CSS:{ escape:(value) => String(value) } });
  const empty = { querySelectorAll:() => [], querySelector:() => null };
  const definitions = [
    api.normalizeDefinition({ key:'others', label:'Others', type:'array', entity:'contact', schema:{ type:'array', items:{ type:'object' } } }),
    api.normalizeDefinition({ key:'extra', label:'Extra', type:'object', entity:'contact', schema:{ type:'object' } })
  ];
  assert.equal(api.validateEditor(empty, { custom_field_values:{} }, 'contact', definitions).valid, true);
  const wrong = api.validateEditor(empty, { custom_field_values:{ others:'x' } }, 'contact', definitions);
  assert.equal(wrong.valid, false);
  assert.equal(wrong.first.key, 'others');
  const required = api.validateEditor(empty, { custom_field_values:{} }, 'contact', [{ ...definitions[0], required:true }]);
  assert.equal(required.valid, false);
  // The contact window checks only the fields its editor shows, for its own organization.
  const contact = await source('libraries/apps/contacts/modal.js');
  assert.match(contact, /validateEditor\?\.\(customFieldMount, contact, 'contact', shown\)/);
  assert.match(contact, /fieldsFor\?\.\('contact', contact, \{ orgId:orgId\(\), location:'overview' \}\)\?\.filter\(field=>!CONTACT_WINDOW_FIELDS\.includes\(field\.path\)\)/);
});

test('rich field definitions preserve real JSON data types and mirror project compatibility values', async () => {
  const { api } = await loadRuntime([]);
  const definitions = [
    api.normalizeDefinition({ key:'approved', label:'Approved', type:'toggle' }),
    api.normalizeDefinition({ key:'trades', label:'Trades', type:'multiselect', options:['Roofing', { label:'Solar work', value:'solar' }] }),
    api.normalizeDefinition({ key:'labels', label:'Labels', type:'tags' }),
    api.normalizeDefinition({ key:'equipment', label:'Equipment', type:'key_value' }),
    api.normalizeDefinition({ key:'payload', label:'Payload', type:'json' })
  ];
  assert.deepEqual(definitions.map((field) => field.data_type), ['boolean', 'array', 'array', 'object', 'json']);
  assert.deepEqual({ ...definitions[1].options[1] }, { label:'Solar work', value:'solar', color:'' });
  assert.equal(definitions[1].layout, 'full');
  assert.equal(definitions[1].formula_available, false);

  const values = {
    approved:true,
    trades:['Roofing', 'solar'],
    labels:['priority', 'repeat customer'],
    equipment:{ manufacturer:'Acme', serial:'A-100' },
    payload:{ nested:{ count:2 }, rows:[1, 2] }
  };
  const project = api.applyValues({ id:'project_rich' }, 'project', values);
  assert.deepEqual({ ...project.custom_field_values }, values);
  assert.deepEqual({ ...project.custom_fields }, values);
  assert.deepEqual({ ...api.rawValues(project) }, values);
  assert.equal(api.formatValue(definitions[1], values.trades), 'Roofing, solar');
  assert.match(api.formatValue(definitions[3], values.equipment), /manufacturer: Acme/);
});

test('project schemas add nested assignment fields without replacing global custom fields', async () => {
  const { api } = await loadRuntime([
    { id:'job', key:'job_code', label:'Job code', entity:'project', type:'text' }
  ]);
  const project = {
    custom_field_schema:{
      version:3,
      groups:[{ path:'assignments', label:'Assignments', collapsed_by_default:true }],
      fields:[{
        path:'assignments.estimator',
        label:'Estimator',
        type:'assignable_subject',
        cardinality:'one',
        sources:[{ kind:'scope', scope_template_id:'sales_pipeline' }],
        ui:{ project_tag:true }
      }]
    },
    custom_field_values:{
      assignments:{
        estimator:{ subject_type:'organization_user', subject_id:'user_1', name:'Ada' }
      }
    }
  };
  const fields = api.fieldsFor('project', project, { location:'all' });
  assert.deepEqual(Array.from(fields, (field) => field.path), ['cover_photo', 'assignments.estimator', 'job_code']);
  assert.equal(api.projectSchema(project).groups[0].collapsed_by_default, true);
  assert.equal(api.valueAtPath(api.rawValues(project), 'assignments.estimator').subject_id, 'user_1');
  assert.equal(api.formatValue(fields.find(f=>f.path==='assignments.estimator'), api.valueFor(fields.find(f=>f.path==='assignments.estimator'), project, fields)), 'Ada');

  const changed = api.applyValues(project, 'project', {
    assignments:{ project_manager:{ subject_type:'organization_user', subject_id:'user_2' } }
  });
  assert.equal(changed.custom_field_values.assignments.estimator.subject_id, 'user_1');
  assert.equal(changed.custom_field_values.assignments.project_manager.subject_id, 'user_2');
});

test('settings use responsive type sections and a structured choice builder', async () => {
  const runtime = await source('libraries/custom-fields/firstmate-custom-fields.js');
  assert.match(runtime, /\.cf-section\[hidden\]\{display:none!important\}/);
  assert.match(runtime, /data-cf-option-list/);
  assert.match(runtime, /data-cf-option-add/);
  assert.match(runtime, /data-cf-option-remove/);
  assert.doesNotMatch(runtime, /name="options"/);
});

test('portal surfaces and pricebook are wired to the shared custom-field runtime', async () => {
  const [portal, settings, overview, projectRequest, projectLeft, contact, scope, pricebook, proposals] = await Promise.all([
    source('portal/index.php'),
    source('libraries/apps/settings/configuration.js'),
    source('libraries/apps/project-map/app.js'),
    source('libraries/apps/project-request/app.js'),
    source('libraries/apps/firstmeasure/order/app.js'),
    source('libraries/apps/contacts/modal.js'),
    source('libraries/apps/materials/project.js'),
    source('libraries/pricebook/firstmate-pricebook.js'),
    source('libraries/apps/proposals/project.js')
  ]);
  assert.match(portal, /custom-fields\/firstmate-custom-fields\.js/);
  assert.match(settings, /FirstMateCustomFields\b|root\.FirstMateCustomFields/);
  assert.doesNotMatch(overview, /data-project-custom-fields/);
  assert.match(projectLeft, /rStepAddress[\s\S]*rProjectCustomFields[\s\S]*rStepType/);
  assert.match(projectRequest, /renderProjectCustomFields/);
  // Project custom fields render on the right of Overview, in its fields slot, not in the details column.
  assert.match(overview, /data-overview-fields[\s\S]*callHost\('placeProjectCustomFields'\)/);
  assert.match(projectRequest, /placeProjectCustomFields: \(\) => placeProjectCustomFields\(\)[\s\S]*\[data-overview-fields\]/);
  assert.match(projectRequest, /custom_field:/);
  assert.match(projectRequest, /close\(\{ skipHistory:true \}\);[\s\S]*modules\?\.contacts\?\.open/);
  assert.match(contact, /fmContactAddress[\s\S]*fmContactCustomFields[\s\S]*fm-contact-meta/);
  assert.match(contact, /flat:true/);
  assert.match(contact, /validateEditor/);
  assert.match(contact, /futureOpen:\s*false/);
  assert.match(contact, /dockDeferredSections:\s*true/);
  assert.match(contact, /scrollItemsOnly:\s*true/);
  assert.match(contact, /\.fm-contact-todos\{[^}]*flex:1 1 180px[^}]*overflow:hidden/);
  assert.match(contact, /\.fm-contact-actions\{[^}]*flex:0 0 auto/);
  assert.match(scope, /scopeEntries/);
  assert.match(pricebook, /type === 'custom_field'/);
  assert.match(proposals, /valuesForFormula/);
});
