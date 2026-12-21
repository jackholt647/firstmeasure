// GP-693: Call lists, Follow-ups, History and Call scripts each have one header with no title, the one Show menu
// (PlatformScheduleHeader's) in place of selects, no New call on History; on a phone the call lists are one at a
// time with a pill per list under them; a door follow-up says what it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const workspace = read('libraries/apps/comms/workspace.js');
const css = read('libraries/apps/comms/communications.css');

test('the views draw one header: no title, a Show menu, no department select', () => {
  assert.doesNotMatch(workspace, /toolbar\('(Call lists|Follow-ups|Call history|Call scripts)'/, 'no view titles its own header');
  assert.match(workspace, /function showMenu\(label,section\)\{[\s\S]*?header\.menuHtml\(/, 'the Show menu is the schedule header menu');
  assert.match(workspace, /viewToolbar\(\{menu:showMenu\('Follow-ups to show'/);
  assert.match(workspace, /viewToolbar\(\{menu:showMenu\('Calls to show',whoseSection\('Calls'\)\),search:searchBox\(\)\}\)/, 'History has no call buttons');
  for (const attr of ['data-shown-department', 'data-shown-filter', 'data-shown-lists']) assert.match(workspace, new RegExp(`dataset\\.${attr.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())}!==undefined`), attr);
});

test('on a phone the call lists turn one at a time with pills under them', () => {
  assert.match(workspace, /\$\{listPills\(columns\)\}/);
  assert.match(workspace, /root\.addEventListener\('scroll',onListBoardScroll,\{capture:true,passive:true\}\)/);
  assert.match(css, /\.fmcm-lists-view \.fmcm-list-board\{[^}]*scroll-snap-type:x mandatory/);
  assert.match(css, /\.fmcm-lists-view \.fmcm-list-card\{flex:0 0 100%[^}]*scroll-snap-align:center/);
  assert.match(css, /\.fmcm-lists-view \.fmcm-new-call>\.fmcm-button-words\{display:none\}/, 'New call is an icon on a phone');
});

test('a door follow-up shows a door, "Follow up on door", its address, and its buttons stacked on the right', () => {
  assert.match(workspace, /door=f\.channel==='door'\|\|tags\.includes\('canvassing'\)/);
  assert.match(workspace, /door\?'door-closed'/);
  assert.match(workspace, /door\?'Follow up on door'/);
  assert.match(css, /\.fmcm-row-actions\{flex-direction:column\}/);
});
