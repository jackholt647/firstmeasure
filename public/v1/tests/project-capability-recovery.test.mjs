import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../../libraries/apps/project-request/app.js', import.meta.url), 'utf8');
function functionSource(name) {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `Missing ${name}`);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}

function harness({ loading = false, enabled = true } = {}) {
  let root = { children: [], replaceWith(next) { root = next; } };
  let value;
  let hydrations = 0;
  let bindings = 0;
  let selectedTab;
  const listeners = {};
  const noop = () => {};
  const context = {
    document: {
      querySelector: selector => selector.includes('[data-panel') ? {prepend(){}} : root,
      getElementById: () => ({
        set innerHTML(html){ root={children:html==='enabled'?[{}]:[]}; },
        get firstElementChild(){return root;}
      }),
    },
    $: () => root,
    overviewDetailsHtml: () => enabled ? 'enabled' : 'disabled',
    activeBaseProject: { id: 'project-1', address: '418 Juniper Lane' },
    projectShellLoading: loading,
    activePreviewTab: 'docs',
    bindProjectModalFormControls() { bindings++; },
    hydrateFromBaseProject(project) {
      assert.ok(root.children.length, 'Form must exist before values hydrate');
      value = project.address;
      hydrations++;
    },
    projectOpenId: () => 'project-1',
    validPreviewTabs: () => ['map', 'docs', 'checklists'],
    projectDefaultPreviewTab: () => 'docs',
    setActivePreviewTab(tab, options) {
      assert.equal(options.syncRoute, false, 'Recovery must not write history');
      selectedTab = tab;
    },
    window: {
      Portal: { routeState: { get: () => ({ project: 'project-1', projectTab: 'checklists' }) } },
      addEventListener: (name, handler) => { listeners[name] = handler; },
    },
  };
  for (const name of ['syncContactsFeatureState', 'ensureProjectModalAppPanels', 'syncProjectViewerTabs',
    'applyProjectModalPresentation', 'renderProjectStageBar', 'renderWorkflowState',
    'mountOverviewDetails', 'mountProjectModalApps', 'syncProjectModalAppActivation']) context[name] = noop;
  vm.createContext(context);
  vm.runInContext(functionSource('ensureOverviewDetails') + functionSource('refreshProjectModalForAppFlags'), context);
  const subscription = source.match(/  window.addEventListener\('fm:capabilities:updated',[^\n]+/);
  assert.ok(subscription, 'Project modal must respond to capability completion');
  vm.runInContext(subscription[0], context);
  return {
    context,
    update: () => listeners['fm:capabilities:updated'](),
    get value() { return value; },
    edit: text => { value = text; },
    get hydrations() { return hydrations; },
    get bindings() { return bindings; },
    get selectedTab() { return selectedTab; },
    get populated() { return !!root.children.length; },
  };
}

test('capabilities arriving after project data restore controls, values, and the requested tab', () => {
  const h = harness();
  h.update();
  assert.equal(h.value, '418 Juniper Lane');
  assert.equal(h.selectedTab, 'checklists');
  h.edit('Unsaved address');
  h.update();
  assert.equal(h.value, 'Unsaved address');
  assert.equal(h.hydrations, 1);
  assert.equal(h.bindings, 1);
});

test('capabilities arriving while the project is loading prepare controls without changing the tab', () => {
  const h = harness({ loading: true });
  h.update();
  assert.equal(h.populated, true);
  assert.equal(h.selectedTab, undefined);
  h.context.projectShellLoading = false;
  h.update();
  assert.equal(h.selectedTab, 'checklists');
});

test('an unavailable Overview component does not hydrate missing controls', () => {
  const h=harness({enabled:false});h.update();assert.equal(h.populated,false);assert.equal(h.hydrations,0);
});

const railSources = ['projectTabHasSidebar', 'projectModalRailHtml', 'projectModalRail'].map(functionSource).join('');

// GP-248: an offered Operations tab is built without its rail; started from its welcome, the app mounts into the
// same panel and must get the rail (measurements, documents, photos, schedule), or the tab has no left column.
test('an app started from its welcome gets its rail in the panel it keeps', async () => {
  let inserted = '';
  let rail = null;
  const content = {
    querySelector: selector => (selector === ':scope > .r-tab-sidebar' ? rail : null),
    insertAdjacentHTML(position, html) { assert.equal(position, 'afterbegin'); inserted = html; rail = { html }; },
  };
  let mountedWith;
  const context = {
    window: { FirstMateEmbeddableApps: { mount: (_roots, _id, value) => { mountedWith = value; return Promise.resolve({}); } } },
    document: { querySelector: () => ({ parentElement: content }) },
    $: () => ({}),
    cssEscape: value => value,
    projectModalAppHandles: new Map([['project.materials', { offered: true }]]),
    projectModalAppMounts: new Map(),
    projectWorkspaceHost: () => ({}),
    projectModalRuntimeContext: value => value,
    syncDetailsTrayTab() {},
    activePreviewTab: 'materials',
    console,
  };
  vm.createContext(context);
  vm.runInContext(railSources + functionSource('projectModalOfferChanged') + functionSource('mountProjectModalApp'), context);
  assert.equal(context.projectModalRailHtml({ id: 'materials', entitlement: { offered: true } }), '', 'an offer has no rail');
  await context.mountProjectModalApp({ id: 'materials', appId: 'project.materials', entitlement: { offered: false } });
  assert.match(inserted, /class="r-tab-sidebar/);
  assert.equal(mountedWith.sidebarRoot, rail, 'the started app mounts with the rail');
  await context.mountProjectModalApp({ id: 'materials', appId: 'project.materials', entitlement: { offered: false } }, true);
  assert.equal(mountedWith.sidebarRoot, rail, 'a remount reuses the rail it has');
});

test('a late Docs mount cannot reactivate after the requested tab has recovered', async () => {
  let finishMount;
  let active;
  const context = {
    window: { FirstMateEmbeddableApps: { mount: () => new Promise(resolve => { finishMount = resolve; }) } },
    document: { querySelector: () => ({parentElement:{querySelector:()=>null}}) },
    $: () => ({}),
    cssEscape: value => value,
    projectModalAppHandles: new Map(),
    projectModalAppMounts: new Map(),
    projectWorkspaceHost: () => ({}),
    projectModalRuntimeContext: value => value,
    activePreviewTab: 'docs',
    console,
  };
  vm.createContext(context);
  vm.runInContext(railSources + functionSource('projectModalOfferChanged') + functionSource('mountProjectModalApp'), context);
  const mounted = context.mountProjectModalApp({ id: 'docs', appId: 'project.documents' });
  context.activePreviewTab = 'map';
  finishMount({ setActive: value => { active = value; } });
  await mounted;
  assert.equal(active, false);
});
