// Settings embedded in a window over another app (GP-120). Scheduling's Crew settings asked for the
// retired `crews` tab; embedded Settings did not map it to People and opened My settings (the AI
// assistant card) instead. Every embedded tab an app asks for is a real Settings category, an
// embedded route is normalized like a link, and People opens on the sub-page the window names
// without writing the page's route (it belongs to the app underneath).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const company = read('public/libraries/apps/settings/company.js');
const people = read('public/libraries/apps/people/settings.js');
const scheduling = read('public/libraries/apps/scheduling/app.js');

const sectionIds = new Set([...company.matchAll(/\{ id:'([a-z_]+)',[^\n]*? allowed:/g)].map((match) => match[1]));

function browserFiles(dir){
  return fs.readdirSync(dir, { withFileTypes:true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : browserFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

test('every embedded Settings tab an app opens is a Settings category', () => {
  assert.ok(sectionIds.has('people') && sectionIds.has('scheduling') && sectionIds.has('my_settings'), 'settingsSections not found');
  const asked = [];
  for (const file of [...browserFiles(path.join(root, 'public/libraries')), ...browserFiles(path.join(root, 'public/portal'))]) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/embedded:\s*true,\s*settingsTab:\s*'([a-z_]+)'/g)) asked.push({ file:path.relative(root, file), tab:match[1] });
  }
  assert.ok(asked.some((entry) => entry.tab === 'people'), 'Scheduling Crew settings no longer found');
  for (const { file, tab } of asked) assert.ok(sectionIds.has(tab), `${file} opens embedded Settings on '${tab}', which is not a Settings category`);
});

test('Scheduling Crew settings opens People on a person, a group or an outside company (GP-701)', () => {
  assert.match(scheduling, /const settingsView = person \? 'users' : company \? 'subcontractors' : 'groups';/);
  assert.match(scheduling, /const settingsEntity = resourceId \? `\$\{person \? 'user' : company \? 'company' : 'group'\}:\$\{resourceId\}` : '';/);
  assert.match(scheduling, /params:\{ embedded:true, settingsTab:'people', settingsView, settingsEntity \}/);
});

test('an embedded route is normalized like a link, and People is a settings-kit category', () => {
  assert.match(company, /if \(embeddedSettings\) Object\.assign\(embeddedRoute, normalizeSettingsLocation\(embeddedRoute\)\);/);
  assert.match(company, /if \(embeddedSettings && tabAllowed\(embeddedRoute\.sub\)\) viewState\.activeTab = embeddedRoute\.sub;/);
  assert.match(company, /people:'people\/settings\.js'/);
});

test('embedded People opens on the named sub-page and leaves the page route alone', () => {
  // The frame reads and writes the embedded route (hostKitSettings), and People itself never touches the address.
  assert.match(company, /const at = readSettingsRoute\(\), entity = String\(at\.settingsEntity \|\| ''\)/);
  assert.match(company, /if \(embeddedSettings\) return \{ \.\.\.embeddedRoute \};/);
  assert.match(people, /onEntity:\(key\) => ctx\.at\(key \|\| ''\)/);
  assert.doesNotMatch(people, /navigation/);
});

// GP-123: a card that grew to its content and still kept the mouse wheel left only the scrollbar to move
// Scheduling's settings. The frame (settings-kit) is as tall as the window it sits in and its card scrolls.
test('an embedded Settings card scrolls in the window it sits in', () => {
  const kit = read('public/libraries/settings-kit/kit.css');
  assert.match(kit, /\n\.cs-wrap\{[^}]*height:100%;min-height:0/);
  assert.match(kit, /\n\.cs-main>\.cs-card\{flex:1;[^}]*min-height:0;[^}]*overflow:hidden auto/);
  assert.match(scheduling, /\.dash-crew-settings-modal>\.dash-modal-body\{flex:1;min-height:0;overflow:auto/);
});

test("Settings' pill subtab rows never restyle an app's own row after Settings closes", () => {
  // GP-617: the settings stylesheet stays on the page, and the CRM app's settings tabs share `.crm-subtabs`.
  const selectors = company.match(/const SETTINGS_SUBTAB_SELECTOR = '([^']+)'/)?.[1].split(',');
  assert.ok(selectors?.includes('.crm-subtabs'), 'SETTINGS_SUBTAB_SELECTOR not found');
  const rules = company.split(/\r?\n/).filter((line) => /^\s*\S[^{]*\.crm-subtab/.test(line) && line.includes('{'));
  assert.ok(rules.length >= 3, 'the shared pill subtab rules were not found');
  for (const rule of rules) {
    for (const selector of rule.trim().split('{')[0].split(',')) {
      assert.match(selector, /^:where\(\.cs-wrap\) /, `"${selector}" is not scoped to the settings shell`);
    }
  }
});
