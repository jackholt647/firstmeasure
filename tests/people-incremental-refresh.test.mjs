// GP-409 (GP-398): People's store updates, visibility refetches and presence changes patch only what changed and touch
// nothing when nothing did (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../public/libraries/apps/people/${name}`, import.meta.url), 'utf8');
const listPage = read('list-page.js');
const kit = read('people-kit.js');
const home = read('people-home.js');
const branches = read('branches.js');
const lists = read('people-lists.js');
const slice = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, start);
  return source.slice(from, source.indexOf(end, from));
};

test('the shared list draws rows by key: unchanged rows are left alone, nothing is touched when nothing changed', () => {
  const render = slice(listPage, '    function render(){', '\n    }\n');
  assert.doesNotMatch(render, /body\.innerHTML = (sectionList|items)/, 'rows are not assigned straight into the body');
  assert.match(render, /if \(drawn && drawn\.mode === mode && drawn\.html === html\) return;/, 'nothing changed, nothing touched');
  assert.match(render, /patch\(body, html, \{ key:patchKey, added:/, 'keyed patch');
  assert.match(render, /fresh\.forEach\(\(row\) => kit\.presence\.paint\(row\)\); fit\(fresh\);/, 'only new rows are painted and fitted');
  assert.match(listPage, /data-row-sig="\$\{rowSignature\(inner\)\}" data-patch-opaque/, 'a row is opaque with a signature');
});

test('the Filter button and subtitle are written only when they change', () => {
  // GP-498: the filters are one button and a menu; a store update rewrites the button only where it differs.
  const draw = slice(listPage, 'function drawFilters(', '\n    }\n');
  assert.doesNotMatch(draw, /innerHTML/);
  assert.match(draw, /if \(label\.textContent !== text\) label\.textContent = text;/);
  assert.match(draw, /if \(filterButton\.classList\.contains\('on'\) !== narrowed\)/);
  assert.match(listPage, /setSubtitle\(text\)\{ const sub = root\.querySelector\('\.pp-list-sub'\); if \(sub\.textContent !== \(text \|\| ''\)\)/);
});

test('kit.patch skips unchanged markup and otherwise patches in place', () => {
  const patch = slice(kit, '  function patch(host, html', '\n  }\n');
  assert.match(patch, /if \(held && drawn\.html === html\) return false;/);
  assert.match(patch, /if \(held && helper\) helper\(host, html, options\);/);
  assert.match(kit, /presence, patch, place/, 'exported');
});

test('People Overview: a presence change rewrites only the online count', () => {
  assert.match(home, /kit\.presence\.onChange\(paintOnline\)/);
  assert.doesNotMatch(home, /kit\.presence\.onChange\(draw\)/);
  const paint = slice(home, '    function paintOnline(){', '\n    }\n');
  assert.doesNotMatch(paint, /innerHTML|draw\(/);
  assert.match(paint, /if \(note && note\.textContent !== next\) note\.textContent = next;/);
  assert.doesNotMatch(home, /host\.innerHTML = `<div class="pp pp-home"/, 'the page itself is patched');
  assert.match(home, /kit\.patch\(host, `<div class="pp pp-home"/);
});

test('Branches, its filter panel and the short lists are patched on store updates', () => {
  assert.doesNotMatch(branches, /host\.innerHTML = `<div class="pp-tab-bar">/);
  assert.match(branches, /kit\.patch\(host, `<div class="pp-tab-bar">/);
  assert.doesNotMatch(branches, /panel\.innerHTML = `<div class="pp-bf-quick"/);
  assert.match(branches, /kit\.patch\(panel, `<div class="pp-bf-quick"/);
  assert.doesNotMatch(lists, /host\.innerHTML = `<div class="pp-tab-bar">/);
  assert.match(lists, /kit\.patch\(host, `<div class="pp-tab-bar">/);
  assert.match(lists, /if \(!editing && next !== drawnSummary\) \{ drawnSummary = next; modal\.refreshSummary\(\); \}/, 'type summary only when it changed');
});
