// GP-514 (GP-487): the Stats period menu is grouped (this and last side by side, the recent months, all time), every
// period it offers is a server time preset, and the period button always says the period its numbers are for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../public/libraries/apps/stats/app.js', import.meta.url), 'utf8');
const metrics = readFileSync(new URL('../public/v1/stats/metrics.ts', import.meta.url), 'utf8');
const body = (name) => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return app.slice(start, app.indexOf('\n    }\n', start));
};

// The helpers above the app (periods, labels), run on their own.
const prelude = app.slice(app.indexOf('  const clean = '), app.indexOf('  // ── Formatting'));
const helpers = vm.runInNewContext(`${prelude}; ({ PERIOD_PAIRS, RECENT_PERIODS, PERIODS, periodLabel, recentLabel, storedRange })`, { globalThis: {} });
const serverPresets = JSON.parse(`[${metrics.match(/export const TIME_PRESETS = \[([\s\S]*?)\] as const/)[1]}]`);

test('the menu offers this and last week, month, quarter and year in pairs, then the recent months, then all time', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.PERIOD_PAIRS)), [['this_week', 'last_week'], ['this_month', 'last_month'], ['this_quarter', 'last_quarter'], ['this_year', 'last_year']]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.RECENT_PERIODS)), ['last_3_months', 'last_6_months', 'last_12_months']);
  assert.equal(helpers.PERIODS.at(-1), 'all_time');
  helpers.PERIODS.forEach((key) => assert.ok(serverPresets.includes(key), `${key} is a server time preset`));
  assert.equal(new Set(helpers.PERIODS.map(helpers.periodLabel)).size, helpers.PERIODS.length, 'every period has its own name');
  assert.equal(helpers.recentLabel('last_6_months'), '6 months');
  const menu = body('openPeriodMenu');
  assert.match(menu, /<div class="st-pp-grid">/);
  assert.match(menu, /<div class="st-pp-row">\$\{RECENT_PERIODS\.map/);
  assert.match(menu, /item\('all_time', periodLabel\('all_time'\)\)/);
});

test('a view saved over the last 365 days shows the last 12 months, which the menu offers', () => {
  assert.equal(helpers.storedRange('last_365_days'), 'last_12_months');
  assert.match(body('currentRange'), /storedRange\(state\.range \|\| clean\(object\(view\?\.definition\)\.time_default\)\)/);
});

test('picking a period names it on the button that was pressed and on every period button', () => {
  assert.match(body('renderRangeSelect'), /root\.querySelectorAll\('\[data-st="range"\]'\), \.\.\.\(anchor \? \[anchor\] : \[\]\)/);
  assert.match(app, /localStorage\.setItem\('fm_stats_range', state\.range\);\s*renderRangeSelect\(anchor\);/);
});
