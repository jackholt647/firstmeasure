// GP-398 GP-403: the project header pills, the Projects list, tiles, map and Manage view, the Measurements weather poll
// and the activity tray patch what changed on a background refresh; none of them redraws its region
// (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const body = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  const end = source.indexOf('\n  }\n', start);
  return source.slice(start, end > start ? end : undefined);
};

test('the project header pills are patched and the 10 s tick never closes the property-type menu', () => {
  const app = read('apps/project-request/app.js');
  const render = body(app, 'renderProjectStageBar');
  assert.doesNotMatch(render, /innerHTML/, 'no innerHTML on the pill bar');
  assert.doesNotMatch(render.split('\n').slice(1, 4).join('\n'), /closeHeaderPropertyTypeMenu\(\);\n/, 'no unconditional close at the top');
  assert.match(render, /patchProjectStageBar\(bar,/);
  const patch = body(app, 'patchProjectStageBar');
  assert.match(patch, /PlatformUI\?\.patchChildren/);
  assert.match(patch, /if \(!trigger\.isConnected\) closeHeaderPropertyTypeMenu\(\);/, 'the menu closes only when its pill is gone');
  assert.match(patch, /key:\(node\) => node\.classList\?\.contains\('r-project-tag'\)/, 'pills are keyed, so one changing never shifts the others');
  assert.doesNotMatch(app, /window\.addEventListener\('resize', \(\) => closeHeaderPropertyTypeMenu\(\)\);/, 'a synthetic resize does not close the menu');
  assert.match(app, /JSON\.stringify\(previousItems\)===JSON\.stringify\(items\)\)return;/, 'an unchanged priority read draws nothing');
  assert.match(app, /priorityFieldStates\.forEach\(state=>\{state\.stale=true;\}\)/, 'events keep the pills on screen while they re-read');
  assert.doesNotMatch(app, /priorityFieldStates\.clear\(\);renderProjectStageBar\(\)/);
});

test('the Projects poll skips unchanged boards and reconciles the list and tiles in place', () => {
  const viewer = read('apps/projects/viewer.js');
  const load = body(viewer, 'loadWorkBoards');
  assert.match(load, /options\.refresh && workBoardsSignature === signature && workBoards\.length\) \{ workBoardsLoaded = true; return workBoards; \}/);
  assert.match(load, /withBackgroundRender\(!!options\.refresh,/);
  const results = body(viewer, 'renderResults');
  assert.match(results, /if \(backgroundRender && patchListInPlace\(results\)\) return;/);
  assert.match(results, /reconcileBuiltChildren\(liveGrid, fresh\)/);
  assert.match(body(viewer, 'patchListInPlace'), /reconcileBuiltChildren\(liveScroll, freshScroll\)/);
  assert.doesNotMatch(body(viewer, 'patchListInPlace'), /(results|liveList|liveScroll)\.innerHTML/, 'the live list is never rewritten');
  assert.match(body(viewer, 'reconcileBuiltNode'), /__refreshSignature === fresh\.__refreshSignature \? live : fresh/);
  assert.match(viewer, /withBackgroundRender\(!redraw && !optimisticConsumed, \(\) => \{ applyQueryFilterSort\(\); renderPagination\(\); \}\)/);
  assert.match(body(viewer, 'refreshSignature'), /\\\?\[\^"\]\*"/, 'signed URL queries are not a change');
});

test('Manage view is not redrawn while its content is the same', () => {
  const viewer = read('apps/projects/viewer.js');
  const render = body(viewer, 'renderManageViewPanel');
  assert.match(render, /if \(panel\.__manageSignature === signature\) return;/);
  assert.doesNotMatch(body(viewer, 'manageViewPanelHtml'), /innerHTML/);
});

test('the map list is patched by row id', () => {
  const map = read('apps/projects/map-view.js');
  const render = body(map, 'renderList');
  assert.match(render, /PlatformUI\.patchChildren\(list, html, \{ key:/);
  assert.doesNotMatch(render, /^\s*list\.innerHTML = html;\n\s*list\.scrollTop = scroll;\n\s*state\.seenRowIds/m);
});

test('the weather poll redraws only the weather pane, and only when it changed', () => {
  const measurements = read('apps/measurements/project.js');
  const poll = body(measurements, 'scheduleWeatherReportPoll');
  assert.doesNotMatch(poll, /renderMeasurementsPanel\(\)/, 'the report panes and their iframes are left alone');
  assert.match(poll, /refreshWeatherPane\(\)/);
  const pane = body(measurements, 'refreshWeatherPane');
  assert.match(pane, /if \(weather\.__weatherKey === key\) return;/);
  assert.doesNotMatch(pane, /rMeasurement(Standard|Customer)/);
});

test('the activity tray patches its entries by key', () => {
  const trays = read('project-trays/project-trays.js');
  assert.match(trays, /<article data-activity-key="\$\{esc\(key\)\}">/);
  assert.match(trays, /patch\(log,markup,\{key:entry=>entry\.dataset\?\.activityKey\|\|null\}\)/);
});
