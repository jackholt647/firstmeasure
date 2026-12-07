// GP-617, GP-624: an app's gear opens its settings in the one shared settings window (AppChrome.settingsModal), never
// as a view that replaces the app nor as a modal of the app's own. This guards the project tabs converted in GP-624:
// Checklists, Operations (materials/settings.js) and every version of the project Financials tab (money/project*.js).
// Their behaviour is in tests/checklist-settings-browser.test.mjs and public/v1/tests/materials-settings-browser.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');

test('Checklist settings open in the shared settings window, not as a view of the tab', () => {
  const app = read('apps/checklists/app.js');
  assert.match(app, /chrome\.settingsModal\(\{\s*id:'checklist-settings'/);
  assert.doesNotMatch(app, /activeView = 'settings'|activeView === 'settings'/, 'settings are never the tab\'s view');
  assert.doesNotMatch(app, /data-fmcl-settings-close/, 'no Back button: the window has its X');
  assert.doesNotMatch(app, /checklistView:'settings'/, 'opening the settings does not push a route');
});

test('Operations settings open in the shared settings window wherever AppChrome is loaded', () => {
  const settings = read('apps/materials/settings.js');
  assert.match(settings, /if \(typeof root\.AppChrome\?\.settingsModal === 'function'\) return openInWindow\(options\);/);
  assert.match(settings, /root\.AppChrome\.settingsModal\(\{\s*id:'materials-settings'/);
});

test('the project Financials tab opens its settings in the shared settings window', () => {
  for (const file of ['project.js']) {
    const money = read(`apps/money/${file}`);
    assert.match(money, /if \(modal\.type === 'settings'\) \{ openSettingsWindow\(\); return; \}/, file);
    assert.match(money, /chrome\.settingsModal\(\{ id:'money-settings', size:'small', title:settingsTitle\(\)/, file);
    assert.doesNotMatch(money, /settingsModalHtml|settings:settings/, `${file}: settings are not one of the tab's modals`);
    assert.match(money, /aria-label="\$\{escapeHtml\(settingsTitle\(\)\)\}"[^>]*><i class="fas fa-gear"/, `${file}: the gear is named for the app`);
  }
});
