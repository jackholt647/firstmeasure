import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const viewer = read('../../libraries/apps/projects/viewer.js');
const mapView = read('../../libraries/apps/projects/map-view.js');
const manifest = read('../../libraries/apps/firstmate-apps-manifest.js');
const portal = read('../../portal/index.php');
const registry = read('../platform/app-experience/registry.ts');
const slice = (from, to) => viewer.slice(viewer.indexOf(from), viewer.indexOf(to));

test('the map view follows the Project Map feature and falls back when it is off', () => {
  let mapOn = false;
  const context = vm.createContext({
    VIEW_MODES: new Set(['tiles', 'list', 'stages', 'map']),
    window: { FirstMateProjectsMap: {}, Portal: { appFlags: { value: (group, key, fallback) => (group === 'apps' && key === 'project_map' ? mapOn : (key === 'project_boards' || key === 'project_stages_view' ? true : fallback)) } } }
  });
  vm.runInContext(slice('  function projectBoardsEnabled(){', '  function fmtMoney('), context);
  assert.equal(vm.runInContext("normalizeViewMode('map')", context), 'stages');
  mapOn = true;
  assert.equal(vm.runInContext("normalizeViewMode('map')", context), 'map');
  context.window.FirstMateProjectsMap = undefined;
  assert.equal(vm.runInContext("normalizeViewMode('map')", context), 'stages');
  assert.match(viewer, /values:\['stages','list','tiles','map'\]/);
});

test('the Open on the map app option puts the map first and opens on it', () => {
  let mapOn = true, option = true;
  const appended = [];
  const buttons = Object.fromEntries(['vViewStages', 'vViewList', 'vViewTiles', 'vViewMap'].map((id) => [id, { id }]));
  const group = { querySelector:(selector) => buttons[selector.slice(1)], appendChild:(button) => appended.push(button.id) };
  const context = vm.createContext({
    VIEW_MODES: new Set(['tiles', 'list', 'stages', 'map']),
    panelEl:{}, $:(selector) => (selector === '.v-view-switch' ? group : null),
    window: { FirstMateProjectsMap: {}, Portal: {
      currentUser:{ get appEntitlements(){ return [{ id:'portal.viewer', option_values:{ map_first:option } }]; } },
      appFlags: { value: (group, key, fallback) => (group === 'apps' && key === 'project_map' ? mapOn : (key === 'project_boards' || key === 'project_stages_view' ? true : fallback)) } } }
  });
  vm.runInContext(slice('  function projectBoardsEnabled(){', '  function fmtMoney('), context);
  vm.runInContext(viewer.slice(viewer.indexOf('  // My Projects\' "Open on the map" app option'), viewer.indexOf('  function syncViewModeToUrl(')), context);
  assert.equal(vm.runInContext('defaultViewMode()', context), 'map');
  assert.equal(vm.runInContext("normalizeViewMode('unknown')", context), 'map');
  vm.runInContext('orderViewButtons()', context);
  assert.deepEqual(appended.splice(0), ['vViewMap', 'vViewStages', 'vViewTiles', 'vViewList']);
  for ([mapOn, option] of [[true, false], [false, true]]) {
    assert.equal(vm.runInContext('defaultViewMode()', context), 'stages');
    vm.runInContext('orderViewButtons()', context);
    assert.deepEqual(appended.splice(0), ['vViewStages', 'vViewList', 'vViewTiles', 'vViewMap']);
  }
  // A view picked by the route or the person stays; until then the view follows the default as the session and features load.
  assert.match(viewer, /const nextMode = viewModeChosen \? normalizeViewMode\(chosenViewMode \|\| viewMode\) : defaultViewMode\(\);/);
  assert.match(viewer, /addEventListener\('fm:platform-session:updated', applyStagesViewFlag\)/);
  assert.match(registry, /tab\("portal\.viewer"[\s\S]{0,400}key: "map_first"[^\n]+default: false, param: "map_first"/);
});

test('map_first opens the Map on a first visit; after that the view the person last picked wins', () => {
  const store = new Map();
  const context = vm.createContext({
    VIEW_MODES: new Set(['tiles', 'list', 'stages', 'map']),
    PROJECT_VIEW_QUERY_KEY: 'projectView', PROJECT_VIEW_STORAGE_PREFIX: 'fm_projects_view_v1',
    URLSearchParams,
    localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) },
    window: { location: { search: '' }, __APP: { userOrgId: 'org', userId: 'user_a' }, Portal: { navigation: { read: () => ({}) } } }
  });
  vm.runInContext(viewer.slice(viewer.indexOf('  function requestedViewMode(){'), viewer.indexOf('  // My Projects\' "Open on the map" app option')), context);
  assert.equal(vm.runInContext('requestedViewMode() || rememberedViewMode()', context), '', 'a first visit has no chosen view, so the default (Map with map_first) applies');
  vm.runInContext("rememberViewMode('stages')", context);
  assert.equal(vm.runInContext('rememberedViewMode()', context), 'stages');
  vm.runInContext("rememberViewMode('nonsense')", context);
  assert.equal(vm.runInContext('rememberedViewMode()', context), 'stages');
  // The route still wins, as asked for even before the map feature has loaded; another person starts fresh.
  context.window.Portal.navigation.read = () => ({ projectView: 'map' });
  assert.equal(vm.runInContext('requestedViewMode() || rememberedViewMode()', context), 'map');
  context.window.__APP.userId = 'user_b';
  context.window.Portal.navigation.read = () => ({});
  assert.equal(vm.runInContext('rememberedViewMode()', context), '');
  // Only the view buttons remember; mount and the route handler read the remembered view before the default.
  assert.equal((viewer.match(/source:'projects-view', remember:true \}\)\);/g) || []).length, 4);
  assert.match(viewer, /viewMode = requestedViewMode\(\) \|\| rememberedViewMode\(\);/);
  assert.match(viewer, /const next = routed \? route\[PROJECT_VIEW_QUERY_KEY\] : \(remembered \|\| defaultViewMode\(\)\);/);
});

function searchCreateContext({ query, typed = query, projects = [], canOrder = true }){
  const label = { textContent:'' };
  const row = { hidden:true, dataset:{}, querySelector:() => label };
  const opened = [];
  const context = vm.createContext({
    reportSearchQuery:query, filteredProjects:projects, panelEl:{},
    $:(selector) => (selector === '#vSearchCreate' ? row : selector === '#vReportSearch' ? { value:typed } : null),
    document:{ documentElement:{ dataset:{} } },
    window:{ Portal:{ util:{ hasPerm:(permission) => canOrder && permission === 'order_reports' }, modules:{ request:{ open:(project, options) => opened.push([project, options]) } } } }
  });
  vm.runInContext(viewer.slice(viewer.indexOf('  function canStartProject(){'), viewer.indexOf('  // With nothing to show the map still draws')), context);
  return { context, row, label, opened };
}

test('a search that finds no project offers to start one at the typed address', () => {
  const none = searchCreateContext({ query:'12 Oak Ln, Denver' });
  vm.runInContext('renderSearchCreate()', none.context);
  assert.equal(none.row.hidden, false);
  assert.equal(none.label.textContent, 'Create a new project for 12 Oak Ln, Denver');
  vm.runInContext('startNewProject(' + JSON.stringify(none.row.dataset.address) + ')', none.context);
  assert.deepEqual(JSON.parse(JSON.stringify(none.opened)), [[null, { workflow:'project', address:'12 Oak Ln, Denver' }]]);
  for (const options of [{ query:'12 Oak', projects:[{ id:'p1' }] }, { query:'' }, { query:'12 Oak', typed:'12 Oak Lane' }, { query:'12 Oak', canOrder:false }]) {
    const other = searchCreateContext(options);
    vm.runInContext('renderSearchCreate()', other.context);
    assert.equal(other.row.hidden, true, JSON.stringify(options));
  }
  assert.match(viewer, /<div class="v-search"><input id="vReportSearch"[^\n]+id="vSearchCreate" hidden>/);
});

function modelContext({ activeWorkBoardId }){
  const projects = [
    { id: 'p1', address: '1 Main St, Austin, TX 78701', lat: 30.26, lng: -97.74 },
    { id: 'p2', address: '2 Oak Ave, Austin, TX 78702' },
    { id: 'p3', address: '3 Elm Rd, Austin, TX 78703', pins: [{ lat: 30.3, lng: -97.7 }] },
    { id: 'p4', address: 'Not on a board' }
  ];
  const sales = { id: 'sales', title: 'Sales', color: '#2563eb', columns: [{ id: 'lead', title: 'Lead', color: '#f59e0b', items: [projects[0], projects[1]] }, { id: 'won', title: 'Won', color: '#16a34a', items: [projects[2]] }] };
  const production = { id: 'production', title: 'Production', color: '#7c3aed', columns: [{ id: 'build', title: 'Build', color: '#ef4444', items: [projects[2]] }] };
  const opened = [];
  const context = vm.createContext({
    filteredProjects: projects,
    activeWorkBoardId,
    workBoardsLoaded: true,
    lastProjectsById: new Map(projects.map((project) => [project.id, project])),
    projectBoardsEnabled: () => true,
    workBoardPickerOffered: () => true,
    projectBoards: () => [sales, production],
    orderedWorkBoards: () => [sales, production],
    selectedBoardColumns: (board) => board.columns,
    renderWorkBoardSummary: () => {},
    loadWorkBoards: () => Promise.resolve([]),
    projectSharingView: () => null,
    stageColumnsForProjects: () => [],
    normalizeProjectRecord: (project) => project,
    resolveResidentFields: () => ({ name: '' }),
    displayAddressLine1: (project) => String(project.address || '').split(',')[0],
    displayAddressLine2: (project) => String(project.address || '').split(',').slice(1).join(',').trim(),
    projectThumbnailPoint: (project) => (project.lat != null ? { lat: project.lat, lng: project.lng } : project.pins?.[0] || null),
    openModal: (project) => opened.push(project.id)
  });
  vm.runInContext(slice('  function mapViewModel(){', '  function renderMapView('), context);
  return { context, opened };
}

test('a selected board puts its projects on the map coloured by stage and keeps unlocated ones', () => {
  const { context, opened } = modelContext({ activeWorkBoardId: 'sales' });
  const live = vm.runInContext('mapViewModel()', context);
  const model = { ...JSON.parse(JSON.stringify(live)), open: live.open };
  assert.equal(model.groupLabel, 'stage');
  assert.equal(model.scopeKey, 'board:sales');
  assert.deepEqual(model.items.map((item) => [item.id, item.groupId, item.color]), [['p1', 'lead', '#f59e0b'], ['p2', 'lead', '#f59e0b'], ['p3', 'won', '#16a34a']]);
  assert.deepEqual(model.items.map((item) => item.point), [{ lat: 30.26, lng: -97.74 }, null, { lat: 30.3, lng: -97.7 }]);
  assert.equal(model.items[1].address, '2 Oak Ave, Austin, TX 78702');
  assert.deepEqual(model.groups.map((group) => group.id), ['lead', 'won']);
  model.open(model.items[1].project);
  assert.deepEqual(opened, ['p2']);
});

test('all boards colour each project by its first board', () => {
  const { context } = modelContext({ activeWorkBoardId: 'all' });
  const live = vm.runInContext('mapViewModel()', context);
  const model = { ...JSON.parse(JSON.stringify(live)), open: live.open };
  assert.equal(model.groupLabel, 'board');
  assert.deepEqual(model.items.map((item) => [item.id, item.groupId, item.color]), [['p1', 'sales', '#2563eb'], ['p2', 'sales', '#2563eb'], ['p3', 'sales', '#2563eb']]);
  assert.deepEqual(model.groups.map((group) => group.id), ['sales']);
});

test('the map module loads before the viewer, reuses the portal Google map and opens no stream', () => {
  assert.match(manifest, /versionedBundle\('projects\/map-view\.js', '[^']+'\), versionedBundle\('projects\/viewer\.js'/);
  assert.ok(portal.indexOf('apps/projects/map-view.js') > 0 && portal.indexOf('apps/projects/map-view.js') < portal.indexOf('apps/projects/viewer.js'));
  assert.match(mapView, /window\.FirstMateProjectsMap = \{/);
  assert.doesNotMatch(mapView, /EventSource|WebSocket|maps\.googleapis\.com|<script/);
  assert.match(mapView, /prefers-reduced-motion/);
});

function resultsContext({ viewMode, allProjects = [], filteredProjects = [], hideDrafts = false, totalUnfilteredCount = 0, workBoards = [], camera = false }){
  const updates = [];
  const stagesRendered = [];
  const results = { innerHTML:'' };
  const context = vm.createContext({
    viewMode, allProjects, filteredProjects, hideDrafts, totalUnfilteredCount,
    panelEl:{}, $:(selector) => (selector === '#vResults' ? results : null),
    sharedProjectRecords:() => [], renderSearchCreate:() => {}, canStartProject:() => false,
    workBoards, projectBoardsEnabled:() => true, renderStagesView:() => stagesRendered.push(true),
    mapViewModel:() => ({ items:[], groups:[], groupLabel:'stage', scopeKey:'board:sales' }),
    cameraAvailable:() => camera, openProjectCamera:(id) => updates.push({ cameraFor:id }),
    window:{ FirstMateProjectsMap:{ update:(container, model) => updates.push(model) } },
    globalThis:{}
  });
  vm.runInContext(slice('  function renderMapView(', '  function upsertProjectForViewer('), context);
  vm.runInContext('renderResults()', context);
  return { updates:updates.map((model) => JSON.parse(JSON.stringify(model))), raw:updates, results, stagesRendered:stagesRendered.length };
}

test('with no projects the map view still draws the map and its tray says there are none yet', () => {
  const { updates, results } = resultsContext({ viewMode:'map' });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].empty, 'none');
  assert.deepEqual(updates[0].items, []);
  assert.doesNotMatch(results.innerHTML, /New Project/);
});

test('filters that leave nothing keep the map and say nothing matches', () => {
  assert.equal(resultsContext({ viewMode:'map', allProjects:[{ id:'p1' }] }).updates[0].empty, 'filtered');
  assert.equal(resultsContext({ viewMode:'map', hideDrafts:true, totalUnfilteredCount:3 }).updates[0].empty, 'filtered');
});

test('stages keep their columns with no projects when the organization has a board', () => {
  const { results, stagesRendered } = resultsContext({ viewMode:'stages', workBoards:[{ id:'roofing', columns:[] }] });
  assert.equal(stagesRendered, 1);
  assert.doesNotMatch(results.innerHTML, /No projects yet\./);
});

test('other views keep their own empty states', () => {
  for (const viewMode of ['list', 'tiles', 'stages']) {
    const { updates, results } = resultsContext({ viewMode });
    assert.equal(updates.length, 0);
    assert.match(results.innerHTML, /No projects yet\./);
  }
});

test('the map tray has its own empty state with new language keys', () => {
  for (const key of ['projects_map_empty_none_title', 'projects_map_empty_none_detail', 'projects_map_empty_filtered_title', 'projects_map_empty_filtered_detail']) {
    assert.match(mapView, new RegExp(`"projects","${key}"`));
  }
  assert.match(mapView, /\.pm-empty\.is-view\{[^}]*animation:pm-row-in/);
});

test('the map preview offers the camera only when the camera library is loaded', () => {
  assert.equal(resultsContext({ viewMode:'map' }).raw[0].camera, undefined);
  const { raw } = resultsContext({ viewMode:'map', camera:true });
  raw[0].camera({ id:'p7' });
  assert.deepEqual(raw[1], { cameraFor:'p7' });
});

test('the map fills the content area under a floating header and frames pins below it', () => {
  // The viewer marks its tab panel and wrap; the portal padding goes only while the map shows.
  assert.match(viewer, /\.main-panels:has\(>\.fm-tabpanel\.active\.v-map-bleed\)\{padding:0!important;overflow:hidden!important\}/);
  assert.match(viewer, /panelEl\.classList\.toggle\('v-map-bleed', map\)/);
  assert.match(viewer, /wrap\.style\.setProperty\('--pm-top'/);
  // The tray, the controls and the camera framing start below the header.
  // The docked assistant floats over the map beside the tray (GP-348): the tray and the controls move over by its inset.
  assert.match(mapView, /\.pm-tray\{position:absolute;left:calc\(12px \+ var\(--fma-dock-inset-left,0px\)\);top:calc\(var\(--pm-top,0px\) \+ 12px\)/);
  assert.match(mapView, /\.pm-controls\{position:absolute;right:calc\(12px \+ var\(--fma-dock-inset-right,0px\)\);[^}]*top:calc\(var\(--pm-top,0px\) \+ 12px\)/);
  assert.match(mapView, /root\.dataset\.fmaDockEdge = 'float'/);
  assert.match(mapView, /<section class="pm-tray" data-fma-dock-match/);
  assert.match(mapView, /const insets = \{ top:56 \+ headerInset\(\)/);
  // On a phone Open project is an icon and the camera sits beside it; on a desktop neither changes.
  assert.match(mapView, /\.pm-camera\{display:none\}/);
  assert.match(mapView, /@media \(max-width: 820px\)\{\s*\.pm-preview-foot \.pm-open\{width:34px;[^}]*\}\s*\.pm-open-label\{display:none\}/);
});

test('stages reach nearly to the bottom of the page: no empty pagination row, little padding (GP-537)', () => {
  assert.match(viewer, /\.v-pagination:empty\{display:none\}/);
  assert.match(viewer, /\.v-stages-board\{[^}]*padding:2px 2px 4px;/);
  assert.match(viewer, /@media \(min-width: 821px\)\{\.main-panels:has\(>\.fm-tabpanel\.active\.v-stages-fit\)\{padding-bottom:8px\}\}/);
  assert.match(viewer, /panelEl\.classList\.toggle\('v-stages-fit', viewMode === 'stages'\)/);
});

test('on a phone the content has no second title; the camera never shows on a desktop', () => {
  assert.match(viewer, /\.v-camera\{display:none\}/);
  const phone = viewer.slice(viewer.indexOf('PHONE CONTROL ROW'), viewer.indexOf('MAP, FULL-BLEED'));
  assert.match(phone, /\.v-title\{display:none\}/);
  assert.match(phone, /\.v-camera\{display:inline-flex;/);
  // A stage card is a button, so its camera is a span with the button role; the panel stops its click.
  assert.match(viewer, /<span class="v-camera" role="button" tabindex="0" data-v-camera=/);
  assert.match(viewer, /panel\.addEventListener\('click', \(event\) => \{ const button = pick\(event\); if \(button\) openProjectCamera\(button\.dataset\.vCamera\); \}, true\);/);
});

test('the wheel and drags over pins and clusters reach the map; the preview card keeps its own (GP-472)', () => {
  const onAdd = mapView.slice(mapView.indexOf('onAdd(){'), mapView.indexOf('onRemove(){'));
  assert.match(onAdd, /OverlayView\.preventMapHitsFrom\?\.\(this\.div\)/);
  assert.doesNotMatch(onAdd, /preventMapHitsAndGesturesFrom/, 'gestures over the pin layer must not be swallowed');
  assert.match(onAdd, /addEventListener\('click'[\s\S]*stopPropagation\(\)/, 'a drag that ends on a pin is not a click');
  const preview = mapView.slice(mapView.indexOf('function renderPreview('), mapView.indexOf('function positionPreview('));
  assert.match(preview, /preventMapHitsAndGesturesFrom\?\.\(el\)/);
});
