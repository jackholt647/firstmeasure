// GP-528: My Projects' Stages and the CRM's boards are one stage board (public/libraries/stage-board/stage-board.js):
// one stylesheet, one drag and drop, one move. A drop moves the card at once in the app's own data, flies it into place
// following the card's live position (it never lands short and snaps), tells the server in the background, says
// nothing on success and moves the card back with a toast only when the server refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const shared = read('public/libraries/stage-board/stage-board.js');
const viewer = read('public/libraries/apps/projects/viewer.js');
const crm = read('public/libraries/apps/crm/app.js');
const crmActions = read('public/libraries/apps/crm/actions.js');
const selection = read('public/libraries/apps/projects/selection.js');
const crmCss = read('public/libraries/apps/crm/crm.css');
const manifest = read('public/libraries/apps/firstmate-apps-manifest.js');
const portal = read('public/portal/index.php');

function functionSource(source, name){
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} found`);
  let depth = 0;
  for (let index = source.indexOf('{\n', start); index < source.length; index++) {
    if (source[index] === '{') depth++;
    else if (source[index] === '}' && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`${name} not closed`);
}
// Top-level rules only: an app's phone layout (@media, @container) may still size its cards.
const topLevel = (css) => css.replace(/@(media|container)[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
const rulesOf = (css) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.replace(/\/\*[\s\S]*?\*\//g, '').trim(), body }));
const sharedCss = shared.slice(shared.indexOf('const CSS = `') + 13, shared.indexOf('`;', shared.indexOf('const CSS = `')));
const sharedRules = rulesOf(sharedCss);

test('both boards load the shared stage board before their own code', () => {
  for (const app of ["versionedBundle('projects/viewer.js'", "versionedBundle('crm/app.js'"]) {
    const line = manifest.split('\n').find((text) => text.includes(app));
    assert.ok(line, app);
    assert.ok(line.indexOf("'../stage-board/stage-board.js'") >= 0 && line.indexOf("'../stage-board/stage-board.js'") < line.indexOf(app), `${app} after stage-board.js`);
  }
  assert.ok(portal.indexOf('libraries/stage-board/stage-board.js') >= 0 && portal.indexOf('libraries/stage-board/stage-board.js') < portal.indexOf('libraries/apps/projects/viewer.js'));
});

test('both boards draw with the shared classes and drag through the shared library', () => {
  for (const name of ['fm-stage-col', 'fm-stage-list', 'fm-stage-empty', 'fm-stage-card', 'fm-stage-card-name', 'fm-stage-handle', 'fm-stage-card-foot']) {
    assert.match(viewer, new RegExp(`\\b${name}\\b`), `projects uses ${name}`);
    assert.match(crm, new RegExp(`\\b${name}\\b`), `crm uses ${name}`);
    assert.ok(sharedRules.some((rule) => rule.selector.split(/[\s>,:.\[]+/).includes(name)), `shared css styles ${name}`);
  }
  // One header and one stage menu: the library draws them; no board builds its own.
  for (const name of ['fm-stage-head', 'fm-stage-title', 'fm-stage-name', 'fm-stage-icon', 'fm-stage-count', 'fm-stage-menu', 'fm-stage-action']) {
    assert.ok(sharedRules.some((rule) => rule.selector.split(/[\s>,:.\[]+/).includes(name)), `shared css styles ${name}`);
    for (const [app, source] of [['projects', viewer], ['crm', crm]]) assert.doesNotMatch(source, new RegExp(`class="[^"]*\\b${name}\\b`), `${app} draws no ${name} of its own`);
  }
  assert.match(viewer, /FirstMateStageBoard\.head\(/);
  assert.match(crm, /FirstMateStageBoard\.headHtml\(/);
  assert.match(selection, /board\.menu\(column/);
  assert.match(crmActions, /FirstMateStageBoard\?\.menu\(col/);
  for (const source of [selection, crmActions]) assert.doesNotMatch(source, /\.button\(\w+, \{\s*surface: '(crm|projects)\.stage'/, 'no stage button of its own');
  for (const source of [viewer, crm]) {
    assert.match(source, /FirstMateStageBoard[^\n]*bindCard|\.bindCard\(/);
    assert.match(source, /\.bindColumn\(/);
    assert.match(source, /\.move\(/);
    assert.doesNotMatch(source, /(card|row)\.addEventListener\('drag(start|end)'|\.ondrag(over|leave)\s*=|\.ondrop\s*=/, 'no drag code of its own');
  }
});

test('the apps no longer style what the shared board styles', () => {
  const crmRules = rulesOf(topLevel(crmCss));
  for (const selector of ['.crm-card', '.crm-card:hover', '.crm-col-head', '.crm-col-body', '.crm-col-count', '.crm-col-icon', '.crm-col.drop-target']) {
    assert.ok(!crmRules.some((rule) => rule.selector === selector), `crm.css has no ${selector}`);
  }
  const col = crmRules.find((rule) => rule.selector === '.crm-col');
  assert.doesNotMatch(col.body, /border|box-shadow|background/);
  const viewerCss = viewer.slice(0, viewer.indexOf('const __fileExistsCache'));
  const viewerRules = rulesOf(topLevel(viewerCss));
  // Its phone layout still resizes a card (padding, radius); the look itself (border, shadow, motion, drop hint) is shared.
  for (const selector of ['.v-stage-card', '.v-stage-card:hover', '.v-stage-col', '.v-stage-col.is-drop-target', '.v-stage-head::after', '.v-stage-icon', '.v-stage-count']) {
    for (const rule of viewerRules.filter((item) => item.selector === selector)) assert.doesNotMatch(rule.body, /border:1px|border-top|box-shadow:0 (6px 14px|10px 24px)|content:|transition:(?!none)|background:linear/, `${selector}{${rule.body}}`);
  }
});

test('the drop target eases in rather than swapping', () => {
  const col = sharedRules.find((rule) => rule.selector === '.fm-stage-col');
  assert.match(col.body, /transition:border-color[^;}]*box-shadow/);
  const hint = sharedRules.find((rule) => rule.selector === '.fm-stage-head[data-drop-label]::after');
  assert.match(hint.body, /content:attr\(data-drop-label\)/);
  assert.match(hint.body, /height:0/);
  assert.match(hint.body, /transition:height/);
  assert.ok(sharedRules.some((rule) => rule.selector === '.fm-stage-col.is-drop-target .fm-stage-head[data-drop-label]::after' && /opacity:1/.test(rule.body)));
});

test('the flight follows the landed card every frame, so it never lands short and snaps', () => {
  const animate = functionSource(shared, 'animate');
  assert.match(animate, /const frame = \(now\) => \{[\s\S]*landed\.getBoundingClientRect\(\)[\s\S]*requestAnimationFrame\(frame\)/);
});

test('move: applied at once, committed after, rolled back only on a refusal, silent on success', async () => {
  const calls = [];
  const context = { window: {}, document: undefined, setTimeout, performance };
  context.globalThis = context;
  vm.runInNewContext(shared.replace('typeof window !== \'undefined\' ? window : globalThis', 'window'), context);
  const board = context.window.FirstMateStageBoard;
  const ok = await board.move({ root: null, id: 'p1', apply: () => { calls.push('apply'); return () => calls.push('undo'); }, render: () => calls.push('render'), commit: async () => calls.push('commit'), onError: () => calls.push('error') });
  assert.equal(ok, true);
  assert.deepEqual(calls, ['apply', 'render', 'commit']);
  calls.length = 0;
  const refused = await board.move({ root: null, id: 'p1', apply: () => { calls.push('apply'); return () => calls.push('undo'); }, render: () => calls.push('render'), commit: async () => { calls.push('commit'); throw new Error('no'); }, onError: (error) => calls.push(`error:${error.message}`) });
  assert.equal(refused, false);
  assert.deepEqual(calls, ['apply', 'render', 'commit', 'undo', 'render', 'error:no']);
  calls.length = 0;
  assert.equal(await board.move({ root: null, id: 'p1', apply: () => null, render: () => calls.push('render'), commit: async () => calls.push('commit') }), false);
  assert.deepEqual(calls, [], 'nothing moved, nothing sent');
});

test('Projects moves the card in the board data itself, and undo puts it back', () => {
  const boards = () => [{ id: 'b1', columns: [
    { id: 's1', cards: [{ project_id: 'p1', plan_id: 'pl1' }, { project_id: 'p2', plan_id: 'pl2' }] },
    { id: 's2', cards: [{ project_id: 'p3', plan_id: 'pl3' }] },
    { id: 's3' }
  ] }];
  const data = boards();
  const move = new Function('workBoards', 'activeWorkBoardId', `${functionSource(viewer, 'moveBoardCardLocally')}; return moveBoardCardLocally;`)(data, 'b1');
  const undo = move('p1', 'pl1', 's2', { manual_stage_override: true });
  assert.equal(typeof undo, 'function');
  assert.deepEqual(data[0].columns[0].cards.map((card) => card.project_id), ['p2']);
  assert.deepEqual(data[0].columns[1].cards.map((card) => [card.project_id, card.stage_id, card.manual_stage_override]), [['p3', undefined, undefined], ['p1', 's2', true]]);
  undo();
  assert.deepEqual(data, boards());
  assert.ok(move('p2', 'pl2', 's3', {}));
  assert.equal(move('nope', 'pl9', 's2', {}), null);
});

test('Projects: success is silent and polls neither start nor apply during a commit', () => {
  const move = functionSource(viewer, 'moveProjectToBoardStage');
  assert.doesNotMatch(move, /m_1bdd4e384f01a8|Stage updated/, 'no success toast');
  assert.match(move, /Stage not changed/);
  const load = functionSource(viewer, 'loadWorkBoards');
  assert.ok((load.match(/options\.refresh && manualStageMoveInFlight/g) || []).length >= 2);
});

test('CRM: a drop changes the row and its group sums at once, undo restores them; success shows no toast', () => {
  const source = functionSource(crm, 'moveRowLocally');
  const state = { result: { groups: [{ value: 't:a', value_cents: 500 }, { value: 't:b', value_cents: 0 }] } };
  const arr = (value) => Array.isArray(value) ? value : [];
  const text = (value) => value == null ? '' : String(value).trim();
  const moveRowLocally = new Function('state', 'arr', 'text', `${source}; return moveRowLocally;`)(state, arr, text);
  const row = { id: 'r1', stage_id: 't:a', scope_template_id: 't', value_cents: 200, days_in_stage: 9 };
  const undo = moveRowLocally(row, 'stage_id', 't:b');
  assert.equal(row.stage_id, 't:b');
  assert.equal(row.days_in_stage, 0);
  assert.deepEqual(state.result.groups.map((g) => g.value_cents), [300, 200]);
  undo();
  assert.deepEqual(row, { id: 'r1', stage_id: 't:a', scope_template_id: 't', value_cents: 200, days_in_stage: 9, stage_entered_at: undefined });
  assert.deepEqual(state.result.groups.map((g) => g.value_cents), [500, 0]);
  const moveCard = functionSource(crm, 'moveCard');
  assert.doesNotMatch(moveCard, /L\('moved'/, 'no success toast');
  assert.match(moveCard, /query\(\{ quiet: true \}\)/, 'the refresh after a move shows no loading bar');
});
