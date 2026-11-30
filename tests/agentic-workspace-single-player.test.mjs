// GP-366: every agentic workflow is played by the one agentic flow player (public/libraries/flows/agentic.js), so the
// phone's one-chat layout, its header, pane, keyboard guard and scrolling reach all of them (docs/architecture/flows.md,
// "Agentic flows on a phone"). A library that draws the assistant's workspace itself (PlatformAssistant.workspace,
// mountWorkspace) gets none of that. This lists every one that still does; a new one fails here: open an agentic flow
// instead (FirstMateAgenticFlow.open). Moving one onto the player removes it from PENDING.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('../public/libraries/', import.meta.url).pathname;
// Not agentic workflows: the player itself, a dashboard with its assistant, and a development tool.
const ALLOWED = new Set([
  'flows/agentic.js',
  'apps/stats/app.js',            // Stats: a dashboard beside the assistant, not a workflow
  'flows/flow-script-editor.js'   // development tools audience: the flow script editor's chat
]);
// Agentic workflows still drawing their own workspace, each with the issue moving it onto the player.
const PENDING = new Map([
  ['apps/materials/calculations-editor.js', 'GP-374'],
  ['apps/materials/settings.js', 'GP-375']
]);

function files(dir){
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' || name === 'vendor' ? [] : files(path);
    return name.endsWith('.js') && !name.endsWith('.min.js') ? [path] : [];
  });
}

test('only the agentic flow player draws an agentic workspace (GP-366)', () => {
  const drawing = files(ROOT)
    .filter((path) => /PlatformAssistant\??\.(workspace|mountWorkspace)\s*\(/.test(readFileSync(path, 'utf8')))
    .map((path) => relative(ROOT, path).split('\\').join('/'))
    .filter((path) => path !== 'platform-assistant/platform-assistant.js');
  const unexpected = drawing.filter((path) => !ALLOWED.has(path) && !PENDING.has(path));
  assert.deepEqual(unexpected, [], `These draw the assistant's workspace themselves: open an agentic flow instead (FirstMateAgenticFlow.open), so the phone layout reaches them`);
  const moved = [...PENDING.keys()].filter((path) => !drawing.includes(path));
  assert.deepEqual(moved, [], `Moved onto the player: remove them from PENDING`);
});
