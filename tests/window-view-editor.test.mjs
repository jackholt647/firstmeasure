// The window view editor (GP-336): pins and top-right buttons are the person's own choices over each window's defaults,
// saved as only the differences, shown at once and put back when the save fails. Runs window-view-editor.js in a stub
// window.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/libraries/window-view-editor/window-view-editor.js'), 'utf8');

function editor({ views = {}, fail = false, experience = null } = {}){
  const patches = [];
  const events = [];
  const toasts = [];
  const window = {
    Portal: { currentUser: { identity: { preferences: { window_views: views } } }, ...(experience ? { appExperience: { options: experience } } : {}) },
    PlatformAPI: { preferences: { patch: async (body) => {
      patches.push(JSON.parse(JSON.stringify(body)));
      if (fail) throw new Error('offline');
      const current = window.Portal.currentUser.identity.preferences.window_views;
      return { preferences: { window_views: current } };
    } } },
    PlatformUI: { showToast: (text) => toasts.push(text) },
    dispatchEvent: (event) => events.push(event.type),
    addEventListener(){}, removeEventListener(){},
    matchMedia: () => ({ matches: false })
  };
  vm.runInNewContext(source, { window, console, CustomEvent: class { constructor(type, init){ this.type = type; this.detail = init?.detail; } }, globalThis: {} });
  return { api: window.FirstMateWindowViewEditor, window, patches, events, toasts };
}

test('an app is a tab by its default until the person pins or unpins it', () => {
  const { api } = editor({ views: { project: { pinned: ['project.map'], unpinned: ['project.docs'] } } });
  assert.equal(api.pinned('project', 'project.map', false), true, 'pinned over a default that is not a tab');
  assert.equal(api.pinned('project', 'project.docs', true), false, 'unpinned over a default tab');
  assert.equal(api.pinned('project', 'project.photos', true), true);
  assert.equal(api.pinned('project', 'project.measurements', false), false);
  assert.equal(api.pinned('contact', 'project.docs', true), true, 'each window kind keeps its own');
});

test('top-right buttons follow their defaults until switched', () => {
  const { api } = editor({ views: { project: { header_off: ['activity'] }, contact: { header_on: ['agent'] } } });
  assert.equal(api.headerShown('project', 'activity', true), false);
  assert.equal(api.headerShown('project', 'notes', true), true);
  assert.equal(api.headerShown('contact', 'agent', false), true);
  assert.equal(api.headerShown('project', 'agent', false), false);
});

test('App experience gives a button its default and decides whether the person arranges their apps (GP-563)', () => {
  const crew = editor({ experience: { arrange_apps: false, project_button_todo: false, project_button_activity: false, project_button_notes: true } });
  assert.equal(crew.api.arrangeable(), false);
  assert.equal(crew.api.headerDefault('project', 'todo'), false);
  assert.equal(crew.api.headerDefault('project', 'activity'), false);
  assert.equal(crew.api.headerDefault('project', 'notes'), true);
  assert.equal(crew.api.headerDefault('project', 'call'), true, 'a button with no option keeps the window default');
  assert.equal(crew.api.headerDefault('contact', 'agent', false), false);
  const office = editor();
  assert.equal(office.api.arrangeable(), true, 'with no options sent everyone arranges');
  assert.equal(office.api.headerDefault('project', 'todo'), true);
  // The "+" (Edit view) is not drawn for someone who does not arrange their apps.
  assert.match(source, /add\.hidden = !isOpen\(\) && \(!arrangeable\(\) \|\|/);
  // The project window's buttons and its editor list take App experience's default.
  const trays = fs.readFileSync(path.join(root, 'public/libraries/project-trays/project-trays.js'), 'utf8');
  assert.match(trays, /headerShown\?\.\('project',key,editor\.headerDefault/);
  const project = fs.readFileSync(path.join(root, 'public/libraries/apps/project-request/app.js'), 'utf8');
  assert.match(project, /defaultShown: editor\.headerDefault\?\.\('project', item\.id, true\)/);
  // More apps is not offered to someone who does not arrange their apps.
  const core = fs.readFileSync(path.join(root, 'public/portal/scripts/core.js'), 'utf8');
  assert.match(core, /const catalogEnabled = [\s\S]{0,260}appExperience\?\.options\?\.arrange_apps !== false/);
});

test('a choice is shown at once and saved as only the difference from the default', async () => {
  const { api, window, patches, events } = editor();
  const saved = api.setPinned('project', 'project.docs', false, true);
  assert.equal(api.pinned('project', 'project.docs', true), false, 'shown before the save answers');
  assert.ok(events.includes('fm:window-views:updated'));
  await saved;
  assert.deepEqual(patches.at(-1), { window_views: { project: { pinned: [], unpinned: ['project.docs'] } } });
  await api.setPinned('project', 'project.docs', true, true);
  assert.deepEqual(JSON.parse(JSON.stringify(window.Portal.currentUser.identity.preferences.window_views.project)), {}, 'back to the default is no entry');
  await api.setHeaderShown('contact', 'agent', true, false);
  assert.deepEqual(patches.at(-1), { window_views: { contact: { header_on: ['agent'], header_off: [] } } });
});

test('a failed save puts the view back', async () => {
  const { api, toasts } = editor({ fail: true });
  await assert.rejects(api.setHeaderShown('project', 'activity', false, true));
  assert.equal(api.headerShown('project', 'activity', true), true);
  assert.equal(toasts.length, 1);
});

test('the tab order is the one the window first showed, then the person\'s; an app it does not list takes its default place', async () => {
  const { api, patches } = editor();
  const apps = ['project.photos', 'project.docs', 'project.comms'].map((appId) => ({ appId }));
  assert.deepEqual([...api.sortByOrder('project', apps).map((app) => app.appId)], ['project.photos', 'project.docs', 'project.comms'], 'no order: as given');
  await api.ensureOrder('project', ['project.photos', 'project.docs', 'project.comms']);
  assert.deepEqual(patches.at(-1), { window_views: { project: { order: ['project.photos', 'project.docs', 'project.comms'] } } });
  await api.ensureOrder('project', ['project.comms', 'project.photos', 'project.docs']);
  assert.equal(patches.length, 1, 'frozen once: a later default order does not replace it');
  const later = [{ appId: 'project.money' }, { appId: 'project.comms' }, { appId: 'project.photos' }, { appId: 'project.docs' }];
  assert.deepEqual([...api.sortByOrder('project', later).map((app) => app.appId)], ['project.money', 'project.photos', 'project.docs', 'project.comms'], 'a new app first by default stays first');
  await api.setOrder('project', ['project.comms', 'project.photos']);
  assert.deepEqual([...api.sortByOrder('project', later).map((app) => app.appId)], ['project.money', 'project.comms', 'project.photos', 'project.docs'], 'an unlisted app follows the listed app before it by default');
});

test('apps a role adds after the order was saved take their default places, not the end', async () => {
  const { api } = editor();
  // The office tabs were saved first; a crew role then adds Visit (first by default) and Earnings (after Photos).
  await api.setOrder('project', ['project.map', 'project.overview', 'project.photos', 'project.docs', 'project.materials', 'project.schedule', 'project.checklists']);
  const crew = ['project.crew_overview', 'project.materials', 'project.photos', 'project.crew_earnings', 'project.checklists'].map((appId) => ({ appId }));
  assert.deepEqual([...api.sortByOrder('project', crew).map((app) => app.appId)],
    ['project.crew_overview', 'project.photos', 'project.crew_earnings', 'project.materials', 'project.checklists'], 'Visit first; saved apps keep the order the person saved');
});

test('on a phone the editor fits without scrolling and the tab pins have room (GP-368)', () => {
  const phone = source.slice(source.indexOf('@media(max-width:700px)'));
  assert.match(phone, /\.fm-wve-head strong\{display:none\}/, 'no title on a phone');
  assert.match(phone, /\.fm-wve-howto\{display:none/, 'the how-to waits behind the info button');
  assert.match(phone, /\.fm-wve-tile\{height:78px/, 'short tiles');
  assert.match(source, /tabs\.classList\.toggle\('fm-wve-editing', isOpen\(\)\)/, 'the strip is marked while editing');
  assert.match(source, /:has\(>\.fm-shell-tabs\.fm-wve-editing\)\{grid-template-rows:48px 58px!important\}/, 'the phone header row grows for the pins');
  assert.match(source, /\.fm-shell-tabs\.fm-wve-editing>button\{height:58px!important/, 'each tab grows for its pin');
});

test('a phone strip is shared evenly, its close is a small square and its pins match the tiles (GP-480)', () => {
  assert.match(source, /tabs\.classList\.toggle\('fm-wve-has-add', !add\.hidden\)/, 'the strip knows it has the edit button');
  assert.match(source, /\.fm-shell-tabs\.fm-wve-has-add\{position:relative;padding-right:28px!important/, 'the edit button sits in the padding, not a whole column');
  assert.match(source, /\.fm-shell-tabs\.fm-wve-has-add>\.fm-wve-add\{position:absolute!important/, 'out of the grid of equal columns');
  assert.doesNotMatch(source, /\.fm-wve-add\[aria-expanded=true\]\{[^}]*background:#344054/, 'no filled dark cell for the close');
  assert.match(source, /\.fm-wve-add\[aria-expanded=true\]::before\{[^}]*width:24px;height:24px;border-radius:7px/, 'a small rounded square');
  assert.match(source, /\.fm-wve-tab-pin>i\{font-size:9px!important/, 'the strip\'s icon size does not reach the pin');
});

test('the tabs themselves are dragged into order while editing; apps that are not tabs keep their places (GP-387)', () => {
  const { api } = editor();
  const order = ['project.photos', 'project.money', 'project.docs', 'project.ops', 'project.map'];
  // project.ops is unpinned: the strip shows the other four, and Docs is dragged to the front.
  assert.deepEqual([...api.placeShown(order, ['project.docs', 'project.photos', 'project.money', 'project.map'])],
    ['project.docs', 'project.photos', 'project.money', 'project.ops', 'project.map']);
  assert.deepEqual([...api.placeShown(['project.photos'], ['project.docs', 'project.photos'])], ['project.docs', 'project.photos'], 'a tab the order did not list joins it');
  assert.match(source, /bindStripReorder\(tabs\)/, 'the strip is bound when the editor decorates it');
  assert.match(source, /button\.draggable = true;/, 'tabs are draggable while editing');
  assert.match(source, /removeAttribute\('draggable'\)/, 'and not once the editor closes');
});
