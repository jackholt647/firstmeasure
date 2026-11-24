import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
const source = await readFile(new URL('../../libraries/apps/measurements/project.js', import.meta.url), 'utf8');
const hostSource = await readFile(new URL('../../libraries/apps/project-request/app.js', import.meta.url), 'utf8');

test('the shared order entry keeps the current project and asks for a missing address without purchasing', () => {
  const start = hostSource.indexOf('  function startMeasurementOrder(');
  const body = hostSource.slice(start,hostSource.indexOf('\n  }',start)+4);
  const calls=[];
  const project={id:'project-existing'};
  const context={firstMeasureReportOrdersEnabled:()=>true,hasPerm:()=>true,hasReportOrdered:()=>false,
    activeBaseProject:project,addressSelected:false,overviewWorkflowMode:'',isMobileProjectOrder:()=>false,setDetailsTrayOpen:()=>{},
    preloadFirstReportCheckoutEligibility:()=>calls.push('eligibility'),
    setActivePreviewTab:tab=>calls.push(tab),renderWorkflowState:()=>calls.push('render'),queueAutosaveNotice:()=>calls.push('autosave'),
    $:()=>({focus:()=>calls.push('address')})};
  vm.createContext(context);vm.runInContext(body,context);
  assert.equal(context.startMeasurementOrder(),true);
  assert.equal(context.activeBaseProject,project);
  assert.equal(context.reportProjectChoice,'existing');
  assert.equal(context.requestedWorkflow,'report');
  assert.equal(context.reportSelection,'roof');
  assert.deepEqual(calls,['eligibility','map','render','autosave','address']);
  calls.length=0;context.hasPerm=()=>false;
  assert.equal(context.startMeasurementOrder(),false);assert.deepEqual(calls,[]);
  context.hasPerm=()=>true;context.hasReportOrdered=()=>true;
  assert.equal(context.startMeasurementOrder(),false);assert.deepEqual(calls,[]);
});

function hostFunction(name) {
  const start = hostSource.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  return hostSource.slice(start, hostSource.indexOf('\n  }', start) + 4);
}

// GP-205: Order measurement report from New Project is the project's order, never the standalone New Report.
test('a report order inside a new project keeps the project and leads its tabs with a cancellable Report tab', () => {
  const calls = [];
  const apps = [{ id:'comms', label:'Comms', params:{} }, { id:'map', label:'Overview', params:{ show_as_tab:false } }, { id:'docs', label:'Docs', params:{} }];
  const context = {
    firstMeasureReportOrdersEnabled:()=>true, hasPerm:()=>true, hasReportOrdered:()=>false, activeBaseProject:null,
    addressSelected:false, overviewWorkflowMode:'project', requestedWorkflow:'project', activePreviewTab:'comms', orderSubmissionPending:false,
    isMobileProjectOrder:()=>false, setDetailsTrayOpen:()=>{}, preloadFirstReportCheckoutEligibility:()=>{},
    setActivePreviewTab:(tab)=>{ calls.push(tab); context.activePreviewTab = tab; }, renderWorkflowState:()=>calls.push('render'),
    queueAutosaveNotice:()=>{}, $:()=>null, mobileProjectInfoTabEnabled:()=>false, projectModalApps:()=>apps,
    projectModalAppIsTab:(app)=>app.params.show_as_tab !== false, projectModalTabShown:(id)=>apps.find((app)=>app.id===id)?.params.show_as_tab !== false,
    projectDefaultPreviewTab:()=>'comms', projectOverviewTabLabel:()=>'Overview', window:{ Portal:{} }
  };
  vm.createContext(context);
  vm.runInContext(['startMeasurementOrder','shouldLockReportOrderingWorkflow','reportOrderTabActive','cancelReportOrder','reportHeaderPending','projectViewerTabs'].map(hostFunction).join('\n'), context);
  assert.equal(context.startMeasurementOrder(), true);
  assert.equal(context.requestedWorkflow, 'report');
  assert.equal(context.reportHeaderPending(), false, 'the window keeps its project title and tabs (no New Report)');
  const tabs = context.projectViewerTabs();
  assert.deepEqual([...tabs.map((tab)=>tab.id)], ['map','comms','docs']);
  assert.equal(tabs[0].label, 'Report');
  assert.equal(tabs[0].className, 'r-report-order-tab');
  // Another tab keeps the order's tab.
  context.activePreviewTab = 'docs';
  assert.deepEqual([...context.projectViewerTabs().map((tab)=>tab.id)], ['map','comms','docs']);
  // A Full Exterior order (map, video walkaround, review) is the same Report tab and keeps the project's tabs.
  context.window.Portal.ExteriorOrder = { active:()=>true, reset:()=>calls.push('exterior-reset') };
  assert.deepEqual([...context.projectViewerTabs().map((tab)=>tab.id)], ['map','comms','docs']);
  assert.doesNotMatch(hostSource, /ExteriorOrder\?\.active\(\)\) return apps\.filter/);
  // Cancelling leaves the order (an exterior one too) and stays in the new project.
  context.activePreviewTab = 'map'; calls.length = 0;
  assert.equal(context.cancelReportOrder(), true);
  context.window.Portal.ExteriorOrder = undefined;
  assert.equal(context.requestedWorkflow, 'project');
  assert.equal(context.overviewWorkflowMode, 'project');
  assert.deepEqual([...calls], ['exterior-reset','comms','render']);
  assert.deepEqual([...context.projectViewerTabs().map((tab)=>tab.id)], ['comms','docs']);
  assert.equal(context.cancelReportOrder(), false);
});
function functionSource(name) {
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}
test('reordering a saved report transfers confirmation and mobile form state through the host', () => {
  const host = {}, custom = {};
  const context = {
    callHost(name, ...args) { host[name] = args; if (name === 'mobileOrderUsesFinalPage') return true; },
    normalizeOrderProjectType: value => value,
    reorderSourceProjectId: value => value.reorder_source_project_id,
    isRejectedStatus: (...values) => values.includes('rejected'),
    shouldAutoOpenInstantFromMode: () => false,
    normalizeProjectPins: value => value.pins,
    $: () => custom,
    setProjectionMode: value => { host.projection = value; },
    setActivePreviewTab: value => { host.tab = value; },
    selectedReportExpedite: null,
  };
  vm.createContext(context);
  vm.runInContext(functionSource('applyReorderPrefillState'), context);
  context.applyReorderPrefillState({ reorder_source_project_id: 'report-1', status: 'rejected',
    project_type: 'residential', correct_project_type: 'commercial', address: '123 Preview Lane',
    pins: [{ lat: 47, lng: -122 }], measurement: { include_gutters: true } });
  assert.equal(context.selectedType, 'commercial');
  assert.equal(context.reorderSourceCanReopenInPlace, true);
  assert.equal(context.includeGutterMeasurements, false);
  assert.deepEqual(host.setLocationConfirmed, [true]);
  assert.deepEqual(host.setAddressSelected, [true]);
  assert.deepEqual(host.setCoords, [47, -122, true]);
  assert.deepEqual(host.setTypePickerExpanded, [false]);
  assert.deepEqual(host.setMobileOrderPage, ['final']);
  assert.equal(host.tab, 'map');
  assert.equal(custom.value, '1');
});
test('measurement purchases await a denied asynchronous credit check', async () => {
  const start = source.indexOf('  async function ensureCreditsForPurchase(');
  const line = source.slice(start, source.indexOf('\n', start));
  const context = { callHost: async () => false };
  vm.createContext(context); vm.runInContext(line, context);
  assert.equal(await context.ensureCreditsForPurchase(7), false);
  context.callHost = async () => true;
  assert.equal(await context.ensureCreditsForPurchase(7), true);
});
