// GP-528: dropping a project on another stage of the Stages board moves it at once. The card moves in the board data
// itself (projectBoards() hands out copies of the columns, so a card put into a copy vanished until the boards were
// read again), the server is told in the background, success shows no toast, and only a refusal moves it back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const viewer = fs.readFileSync(path.join(root, 'public/libraries/apps/projects/viewer.js'), 'utf8');

function functionSource(name){
  const start = viewer.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} found`);
  let depth = 0;
  for (let index = viewer.indexOf('{\n', start); index < viewer.length; index++) {
    if (viewer[index] === '{') depth++;
    else if (viewer[index] === '}' && --depth === 0) return viewer.slice(start, index + 1);
  }
  throw new Error(`${name} not closed`);
}
const rules = [...viewer.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.replace(/\/\*[\s\S]*?\*\//g, '').trim(), body }));

function boards(){
  return [{
    id: 'b1',
    columns: [
      { id: 's1', cards: [{ project_id: 'p1', plan_id: 'pl1' }, { project_id: 'p2', plan_id: 'pl2' }] },
      { id: 's2', cards: [{ project_id: 'p3', plan_id: 'pl3' }] },
      { id: 's3' }
    ]
  }];
}
const moveBoardCardLocally = (workBoards) => new Function('workBoards', 'activeWorkBoardId', `${functionSource('moveBoardCardLocally')}; return moveBoardCardLocally;`)(workBoards, 'b1');

test('a drop moves the card in the board data itself, and undo puts it back where it was', () => {
  const data = boards();
  const move = moveBoardCardLocally(data)('p1', 'pl1', 's2', { manual_stage_override: true });
  assert.ok(move);
  assert.deepEqual(data[0].columns[0].cards.map((card) => card.project_id), ['p2']);
  assert.deepEqual(data[0].columns[1].cards.map((card) => [card.project_id, card.stage_id, card.manual_stage_override]), [['p3', undefined, undefined], ['p1', 's2', true]]);
  move.undo();
  assert.deepEqual(data, boards());
});

test('a stage with no cards yet takes the card; an unknown card or stage moves nothing', () => {
  const data = boards();
  const move = moveBoardCardLocally(data);
  assert.ok(move('p2', 'pl2', 's3', {}));
  assert.deepEqual(data[0].columns[2].cards.map((card) => card.project_id), ['p2']);
  assert.equal(move('nope', 'pl9', 's2', {}), null);
  assert.equal(move('p1', 'pl1', 'missing', {}), null);
});

test('success is silent and nothing is redrawn while the move is committing', () => {
  const move = functionSource('moveProjectToBoardStage');
  assert.doesNotMatch(move, /m_1bdd4e384f01a8|Stage updated/, 'no success toast');
  assert.match(move, /catch \(error\) \{\s*renderStageMove\(projectId, \(\) => \{ move\.undo\(\); renderResults\(\); \}\);/, 'a refusal rolls back');
  assert.match(move, /Stage not changed/);
  assert.doesNotMatch(move, /projectBoards\(\)/, 'moves the real board data, not a copy');
  const load = functionSource('loadWorkBoards');
  assert.ok((load.match(/options\.refresh && manualStageMoveInFlight/g) || []).length >= 2, 'polls neither start nor apply during a commit');
});

test('the drop target eases in rather than swapping', () => {
  const col = rules.find((rule) => rule.selector === '.v-stage-col');
  assert.match(col.body, /transition:border-color[^;}]*box-shadow/);
  const hint = rules.find((rule) => rule.selector === '.v-stage-head::after');
  assert.ok(hint, 'drop hint is always there, collapsed');
  assert.match(hint.body, /height:0/);
  assert.match(hint.body, /transition:height/);
  assert.ok(rules.some((rule) => rule.selector === '.v-stage-col.is-drop-target .v-stage-head::after' && /opacity:1/.test(rule.body)));
});
