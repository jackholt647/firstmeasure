import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// GP-701: the portal loads Font Awesome 6.0.0 (portal/index.php), which lacks
// icons added later. Subcontractor rows on the Scheduling Routing view fell back
// to fa-building-user (added in 6.1), so their "Open organization" button was
// clickable but drew nothing. Before using an icon here, confirm
// `.fa-<name>:before` is in
// https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css
const NOT_IN_FA_6_0 = ['fa-building-user', 'fa-people-group', 'fa-person-digging'];
const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const view = read('libraries/platform-schedule-view/platform-schedule-view.js');

test('schedule resource row buttons fall back to icons that exist in Font Awesome 6.0', () => {
  const start = view.indexOf('function resourceActionPresentation(');
  const body = view.slice(start, view.indexOf('function resourceCornerHtml(', start));
  const fallbacks = [...body.matchAll(/configuredIcon \|\| (?:\([^)]*'(fa-[a-z0-9-]+)'[^)]*'(fa-[a-z0-9-]+)'\)|'(fa-[a-z0-9-]+)')/g)]
    .flatMap((m) => m.slice(1).filter(Boolean));
  assert.ok(fallbacks.includes('fa-building'), 'organization_connection falls back to fa-building');
  assert.deepEqual(fallbacks.filter((icon) => NOT_IN_FA_6_0.includes(icon)), []);
});

test('a configured resource icon from after Font Awesome 6.0 is swapped for one that draws', () => {
  const map = view.match(/const RESOURCE_ICONS_AFTER_FA_6_0 = (\{[^}]*\})/);
  assert.ok(map, 'RESOURCE_ICONS_AFTER_FA_6_0 not found');
  const swaps = Function(`return ${map[1]}`)();
  for (const icon of NOT_IN_FA_6_0) assert.ok(swaps[icon] && !NOT_IN_FA_6_0.includes(swaps[icon]), icon);
  assert.match(view, /const configuredIcon = RESOURCE_ICONS_AFTER_FA_6_0\[configured\] \|\| configured;/);
});

test('outside-company icons elsewhere do not use fa-building-user', () => {
  for (const path of [
    'libraries/platform-schedule-view/platform-schedule-view.js',
    'libraries/availability/firstmate-availability-editor.js',
    'libraries/custom-fields/firstmate-custom-fields.js',
    'portal/signup-sandbox/pages/spg_channels_preferences/page.js',
    'portal/signup-sandbox/pages/spg_roofing_team/page.js',
  ]) {
    const src = read(path).replace(/const RESOURCE_ICONS_AFTER_FA_6_0 = \{[^}]*\}/, '');
    assert.doesNotMatch(src, /fa-building-user/, path);
  }
});
