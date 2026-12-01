// GP-398: the Operations tab's background refresh compares the data and patches only what changed; it never redraws
// the workspace and never runs while a menu is open (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const project = readFileSync(new URL('../public/libraries/apps/materials/project.js', import.meta.url), 'utf8');
const body = (name) => {
  const start = project.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return project.slice(start, project.indexOf('\n  }\n', start));
};

test('the background refresh never redraws the workspace', () => {
  const refresh = body('refreshWorkspace');
  assert.doesNotMatch(refresh, /\brender\(/, 'no full render');
  assert.doesNotMatch(refresh, /innerHTML/, 'no innerHTML');
  assert.match(refresh, /workspaceHasOpenMenu\(\)/, 'waits while a menu is open');
  assert.match(refresh, /if \(!changedLists\.length && !removedLists\.length && !categoriesChanged && !documentsChanged\) return;/, 'nothing changed, nothing touched');
  assert.match(refresh, /syncMaterialsGrid\(\)/, 'patches the grid');
});

test('documents are compared without URL signatures, and archived lists are not a change', () => {
  assert.match(project, /const refreshDocumentsKey = .*value\.split\('\?'\)\[0\]/);
  assert.match(body('refreshWorkspace'), /cleanText\(list\.status\)\.toLowerCase\(\) !== 'archived'/);
});

test('the grid, header and top bar are patched, not replaced', () => {
  assert.match(body('syncMaterialsGrid'), /patchRegion\(grid, renderMaterialSections\(\)/);
  assert.doesNotMatch(body('syncMaterialsGrid'), /grid\.innerHTML/);
  assert.match(body('syncTopBar'), /patchRegion\(existing,/);
  assert.match(body('syncResourceHeader'), /patchRegion\(header,/);
  assert.match(project, /patch\(target, html, \{ \.\.\.options, key:patchKey/);
});
