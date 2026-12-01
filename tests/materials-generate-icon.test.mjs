// GP-369: Operations' buttons that build or rebuild a list (Regenerate, Generate materials, Generate from pay sheet, Fix all)
// use their own icon (GENERATE_ICON, a list with a bolt), never the agent's magic wand, so they don't look like they open the agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/libraries/apps/materials/project.js'), 'utf8');

test('the Operations tab never draws the agent wand on a generate button', () => {
  assert.doesNotMatch(source, /fa-wand-magic-sparkles/);
  assert.match(source, /const GENERATE_ICON = 'fa-list-ul mt-gen-icon';/);
});

// Each button drawn with one of these markers (from its <button to its </button>) carries GENERATE_ICON.
const buttonsWith = (marker) => source.split('<button').slice(1).map((part) => part.slice(0, part.indexOf('</button>'))).filter((tag) => tag.includes(marker));

test('every list-generating button uses GENERATE_ICON', () => {
  // GP-399: a column's Regenerate is an item in its ⋯ menu (columnMenuItems), not a button of its own.
  for (const marker of ['data-mt-generate-materials', 'data-mt-quick-start="generate"', 'data-mt-labor-regenerate', 'data-mt-labor-generate=', 'aria-label="Fix all requirements"']) {
    const buttons = buttonsWith(marker);
    assert.ok(buttons.length, marker);
    for (const button of buttons) assert.match(button, /GENERATE_ICON/, `${marker} uses GENERATE_ICON`);
  }
  assert.match(source, /'Generate from pay sheet', GENERATE_ICON,/);
  assert.match(source, /<button type="submit" class="mt-labor-regenerate"><i class="fas \$\{GENERATE_ICON\}"/);
});

test('the bolt badge is drawn in CSS and the spinner replaces the whole icon', () => {
  assert.match(source, /\.mt-gen-icon::after\{content:'\\\\f0e7'/);
  assert.match(source, /icon\.className = 'fas fa-rotate mt-spin'/);
  assert.doesNotMatch(source, /classList\.replace\('fa-list-ul'/);
});
