// GP-411 (GP-398): the shared calendar library, the project Schedule panel, the Channels Files tab and the People entity
// window patch what changed when they draw again; they never redraw the whole calendar, panel, gallery or summary
// (docs/architecture/incremental-refresh.md). Browser check: public/v1/tests/schedule-view-patch-browser.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schedulingCode as scheduling } from '../public/v1/tests/helpers/scheduling-source.mjs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const view = read('platform-schedule-view/platform-schedule-view.js');
const panel = read('apps/project-schedule/panel.js');
const channels = read('channels-ui/channels-ui.js');
const entityModal = read('apps/people/entity-modal.js');
const fn = (source, name, end = '\n  }\n') => {
  const start = source.search(new RegExp(`\\n {2,4}(async )?function ${name}\\(`));
  assert.ok(start > 0, name);
  return source.slice(start, source.indexOf(end, start + 1));
};
const between = (source, from, to) => {
  const start = source.indexOf(from);
  const stop = source.indexOf(to, start + from.length);
  assert.ok(start > 0 && stop > start, `${from} .. ${to}`);
  return source.slice(start, stop);
};

// Each `x.addEventListener(...)` call, whole: brackets balanced, skipping strings, template literals and comments.
function listenerCalls(source){
  const calls = [];
  for (const match of source.matchAll(/[\w?.\]]+\.addEventListener\(/g)) {
    const stack = ['('];
    let index = match.index + match[0].length;
    for (; index < source.length && stack.length; index += 1) {
      const char = source[index];
      if (stack.at(-1) === '`') {
        if (char === '\\') index += 1;
        else if (char === '`') stack.pop();
        else if (char === '$' && source[index + 1] === '{') { stack.push('${'); index += 1; }
        continue;
      }
      if (char === "'" || char === '"') { for (index += 1; source[index] !== char; index += 1) if (source[index] === '\\') index += 1; continue; }
      if (char === '/' && source[index + 1] === '/') { index = source.indexOf('\n', index); continue; }
      if (char === '/' && source[index + 1] === '*') { index = source.indexOf('*/', index) + 1; continue; }
      if ('`([{'.includes(char)) stack.push(char);
      else if (')]}'.includes(char)) stack.pop();
    }
    calls.push(source.slice(match.index, index));
  }
  return calls;
}

test('the calendar draws again by patching its mount, keyed by event id', () => {
  const patch = fn(view, 'patchScheduleMount');
  assert.match(patch, /root\.PlatformUI\?\.patchChildren/);
  assert.match(patch, /drawn\.signature === signature && drawn\.node\?\.parentNode === container/, 'only the same view is patched');
  assert.match(patch, /querySelectorAll\(SCHEDULE_DRAWN_MARK_SELECTOR\)/, 'marks set after drawing are cleared before comparing');
  assert.match(patch, /patch\(container, html, \{ key:scheduleNodeKey \}\)/);
  assert.match(fn(view, 'scheduleNodeKey'), /if \(data\.prsEventId\) return `event:\$\{data\.prsEventId\}`;/);
  for (const mark of ['data-prs-drag-refused', 'data-prs-overlap-depth', 'data-prs-lane-hidden', 'data-prs-viewport']) assert.ok(view.includes(`'${mark}'`), mark);
});

test('month, week and day patch; the Timeline patches its scroll surface', () => {
  const range = between(view, '\n  function renderProjectRangeScheduler(', '\n  function normalizeResource(');
  assert.doesNotMatch(range, /container\.innerHTML = wrapHtml/);
  assert.match(range, /patchScheduleMount\(container, wrapHtml, drawnSignature\);/);
  const gantt = between(view, '\n  function renderGanttScheduler(', '\n  function mobileCalendarToolbarHtml(');
  assert.match(gantt, /if \(reuseToolbar && existingScroll\.__psvDrawn\?\.signature === scrollSignature\) patchScheduleMount\(existingScroll, scrollInnerHtml, scrollSignature\);/);
});

test('a kept node is bound once per render and never by an earlier render', () => {
  const range = between(view, '\n  function renderProjectRangeScheduler(', '\n  function normalizeResource(');
  assert.doesNotMatch(range, /dataset\.prsBound/);
  assert.match(range, /if \(!bindOncePerRender\(chip, 'chip', listenerSignal\)\) return;/);
  // Every listener on a calendar node goes with the render's signal; only the document's (a gesture in flight) and the
  // swipe hand-off's own (released by the next render) do not.
  const unsignalled = listenerCalls(range).filter((call) => !/signal/.test(call) && !/^(document|listenerSignal\?)\./.test(call) && !/, release, /.test(call));
  assert.deepEqual(unsignalled.map((call) => call.split('\n')[0]), []);
  const gantt = between(view, '\n  function renderGanttScheduler(', '\n  function mobileCalendarToolbarHtml(');
  assert.match(gantt, /container\.__psvGanttAbort\?\.abort\?\.\(\)/);
  for (const helper of ['bindEventLockControl', 'bindEdgeResizeCursor', 'bindDraftConfirm']) assert.match(fn(view, helper), /signal/, helper);
});

test('the project Schedule panel keeps its calendar mount for the same view and binds only what it put in', () => {
  const replace = fn(panel, 'replaceSchedulePanelHtml');
  assert.match(replace, /window\.PlatformUI\.patchChildren\(panel, body\.innerHTML\)\.added/);
  assert.match(replace, /kept\.setAttribute\('data-patch-opaque', ''\)/, 'the calendar draws inside its mount');
  const home = fn(panel, 'renderProjectScheduleHome');
  assert.match(home, /panel\.__scheduleHomeMount === homeMount && panel\.__scheduleHomeView === homeView/);
  assert.match(home, /const scopes = added \? added\.filter\(.*?\)\.map\(scheduleBindingScope\) : \[panel\];/);
  assert.match(fn(panel, 'revealMonthAnchor'), /surface\.__revealMonthRelease\?\.\(\);/, 'a kept surface is not bound twice');
});

test('the Channels Files tab updates its gallery in place', () => {
  const refresh = fn(channels, 'refreshFilesTab', '\n    }\n');
  assert.match(refresh, /files\.gallery\.setItems\(channelFilePhotos\(resources\)\)/);
  assert.match(channels, /state\.filesGallery=gallery \? \{gallery,panel\} : null;/);
});

test('the entity window summary is patched, not redrawn', () => {
  const refresh = between(entityModal, 'refreshSummary(){', '\n      },');
  assert.match(refresh, /kit\.patch\(summaryHost, draft\.innerHTML\)/);
  assert.doesNotMatch(refresh, /options\.summary\?\.\(summaryHost/);
});

test('Scheduling\'s keyboard placement survives a patched calendar', () => {
  const enable = fn(scheduling, 'enableKeyboardPlacement');
  assert.match(enable, /cell\.classList\.add\('dash-key-place'\)/);
  assert.match(enable, /if \(keyPlaceBound\.has\(cell\)\) return;/);
  assert.doesNotMatch(enable, /dataset\.dashKeyPlace/, 'a data-* mark would make the patch swap the cell');
});
