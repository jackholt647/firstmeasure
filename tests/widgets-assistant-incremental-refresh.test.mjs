// GP-398 / GP-405: the widget runtime's quiet refresh, the payroll widgets' tick and the assistant's history refresh
// compare data and patch; they never show Loading… on a background read or redraw a whole list
// (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const between = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, start);
  return source.slice(from, source.indexOf(end, from + start.length));
};

test('a widget refresh without its own refresh reads quietly and redraws only on a data change', () => {
  const runtime = read('platform-widgets/runtime.js');
  assert.match(between(runtime, 'async function refresh(', 'async function update('), /update\(context,\{quiet:true,visibility:options\.visibility===true\}\)/);
  const update = between(runtime, 'async function update(', 'const handle=');
  assert.match(update, /quiet=quiet&&drawnKey!=null/);
  assert.match(update, /if\(!quiet\)status\(content,'Loading…'\)/, 'no Loading… on a quiet read');
  assert.match(update, /if\(!quiet\)clear\(\)/, 'the drawn widget stays until new data is in');
  assert.match(update, /if\(quiet&&drawn===drawnKey&&\(data!==undefined\|\|visibility\)\)return;/, 'unchanged data, nothing touched');
  assert.match(runtime, /if\(seen&&visible&&!wasVisible\)this\.refresh\(\{visibility:true\}\)/, 'scrolling into view redraws nothing unchanged');
  assert.match(update, /&&!quiet\)\{drawnKey=null;clear\(\)/, 'a failed quiet read leaves the widget alone');
  assert.match(runtime, /const dataKey=.*\.replace\(/, 'URL signatures are left out of the key');
});

test('payroll widgets: no Loading… on a tick, unchanged rows untouched, rows patched', () => {
  const payroll = read('platform-widgets/payroll-widgets.js');
  assert.match(payroll, /if\(!quiet\)status\.textContent='Loading…'/);
  assert.match(payroll, /if\(quiet&&key===rowsKey\)return;/);
  assert.match(payroll, /setInterval\(\(\)=>\{if\(visible&&!document\.hidden\)void refresh\(\{quiet:true\}\);\},30000\)/);
  assert.match(payroll, /PlatformUI\?\.patchChildren;if\(patch\)patch\(body,html\)/);
  assert.doesNotMatch(between(payroll, 'function draw()', 'async function refresh('), /body\.innerHTML=(?!html)/);
});

test('the assistant history is patched by conversation id', () => {
  const assistant = read('platform-assistant/platform-assistant.js');
  const render = between(assistant, '  function renderHistory(){', '\n  }\n');
  assert.doesNotMatch(render, /innerHTML/);
  assert.match(render, /paintHistory\(parts\.join\(''\)\)/);
  const paint = between(assistant, '  function paintHistory(', '\n  }\n');
  assert.match(paint, /if \(els\.historyList\.fmaDrawn === html\) return;/);
  assert.match(paint, /patch\(els\.historyList, html, \{ key:historyKey \}\)/);
  assert.match(assistant, /const historyKey = \(node\) => node\.dataset\?\.nav \? `\$\{node\.dataset\.nav\}:\$\{node\.dataset\.id\}`/);
});
