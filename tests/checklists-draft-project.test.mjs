// GP-468: a new project window with nothing saved yet opens the Lists tab on an empty list (not "Project was not
// found."), and the first list made there saves the project through the window's first-write hook before it writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/libraries/apps/checklists/app.js', import.meta.url), 'utf8');

test('an unsaved project loads as an empty list', () => {
  const load = source.match(/const load = async \(\) => \{[\s\S]*?\n    \};/);
  assert.ok(load, 'load() found');
  assert.match(load[0], /projectId\(context\) && data\?\.draft !== true \? await window\.CrewAPI\.projects\.checklists\(orgId\(context\), projectId\(context\)\) : draftData\(\)/, 'no project id reads nothing');
  assert.match(load[0], /error\?\.status === 404 && [^\n]*'project_not_found'\) \{ data = draftData\(\)/, 'a project the server does not have yet is an empty list');
});

test('creating a list on an unsaved project saves the project first', () => {
  const ensure = source.match(/const ensureProjectSaved = async \(\) => \{[\s\S]*?\n    \};/);
  assert.ok(ensure, 'ensureProjectSaved found');
  assert.match(ensure[0], /projectHost\(\)\.ensureProject \|\| window\.ensureActiveProject/, 'uses the project window first-write hook');
  assert.match(ensure[0], /context\.projectId = id/, 'adopts the saved project id');
  const create = source.match(/const createBlankChecklist = async [\s\S]*?createChecklist\(/);
  assert.ok(create && /await ensureProjectSaved\(\);/.test(create[0]), 'New checklist saves the project before creating');
  const voice = source.match(/const runVoice = async [\s\S]*?recordAndProcess\(/);
  assert.ok(voice && /await ensureProjectSaved\(\);/.test(voice[0]), 'a dictated list saves the project before recording');
});
