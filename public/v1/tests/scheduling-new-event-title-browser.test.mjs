import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright-core';
import { installEventEditorFlow } from './helpers/event-editor-flow.mjs';
import { schedulingFunction } from './helpers/scheduling-source.mjs';

/* A new event's default title ("New Event", or its type's) is the title
 * field's placeholder, never text to type after. Left empty, the event is
 * still saved with that title. The real editor (event-editor.js) runs here over
 * a small app; what the title does not need of the app is a no-op. */
const APP_CODE = ['clean', 'norm', 'validDate', 'eventTypeMeta', 'defaultEventTitles', 'shouldAutoTitle', 'defaultEventTitle', 'appointmentTypeTitle', 'decorateFloatingEvent', 'updateFloatingEvent'].map(schedulingFunction).join('\n');
const publicFile = (path) => readFile(new URL(`../..${path}`, import.meta.url), 'utf8');

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

async function open(event, types = []) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('http://localhost/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<main id="app"></main>' });
    return route.fulfill({ contentType: 'text/javascript', body: await publicFile(pathname) });
  });
  await page.goto('http://localhost/');
  // The editor is the flow schedule_event: its style and blocks, as Scheduling plays them.
  await installEventEditorFlow(page);
  await page.addScriptTag({ url: 'http://localhost/libraries/apps/scheduling/event-editor.js' });
  await page.evaluate(async ({ code, event, types }) => {
    const { flow, style } = window.__eventEditorFlow;
    Object.assign(window.FirstMateFlows, { host: async () => ({ frame: { destroy() {} }, renderer: () => null }), styleOf: () => style });
    window.PlatformAPI = { request: async () => ({ flow: { definition: flow } }) };
    const card = () => { document.querySelector('#app').innerHTML = scope.floatingEvents.map((item) => `<div data-prs-event-id="${item.id}">${scope.escapeHtml(item.title)}</div>`).join(''); };
    const list = () => [];
    const scope = window.app = {
      rootEl: document.querySelector('#app'), floatingEvents: [], events: [], allEvents: [], projects: [], equipmentUnits: [], workforceResources: [], schedulingConfig: {},
      eventDraftPopoverId: event.id, eventEditorEventId: '', eventEditorDraft: null, eventDraftProjectQuery: '', saved: [], toasts: [],
      T: (key, text, values = {}) => text.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all),
      escapeHtml: (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
      eventTypeId: (item) => item?.event_type_default_id || '', eventKind: (item) => item?.event_type_default_id || '',
      eventStart: (item) => new Date(item.start), eventEnd: (item) => new Date(item.end),
      appointmentTypes: () => types, canEditSchedule: () => true, addDays: (date) => date,
      requirementWarningsForEvent: list, eventChangeGroups: list, eventCrewRefs: list, eventEquipRefs: list, eventAssigneeIds: list, assignmentResourcesForEvent: list, visibleProjects: list,
      render: card, refreshActiveScheduleSurface: card, showToast: (title) => scope.toasts.push(title),
      withScheduleUndo: (label, ids, task) => task(), scheduleSky: () => null,
      persistFloatingEvent: async (item) => { scope.saved.push({ title: item.title, custom: item.title_is_custom === true }); return {}; }
    };
    const known = new Proxy(scope, { has: (target, key) => typeof key === 'string' && (key in target || !(key in window)), get: (target, key) => key === Symbol.unscopables ? undefined : key in target ? target[key] : () => '' });
    // Declared inside `with`, so the app's functions see the scope above.
    Object.assign(scope, new Function('scope', `with (scope) { ${code}\nreturn { clean, norm, validDate, eventTypeMeta, shouldAutoTitle, defaultEventTitle, appointmentTypeTitle, decorateFloatingEvent, updateFloatingEvent }; }`)(known));
    const editor = window.FirstMateSchedulingEventEditor(known);
    scope.floatingEventIsDisposableDraft = editor.floatingEventIsDisposableDraft;
    scope.updateFloatingEvent({ start: '2026-12-22T17:00:00Z', end: '2026-12-22T19:00:00Z', ...event });
    card();
    await editor.eventEditorFlow.load();
    editor.renderEventDraftPopover();
  }, { code: APP_CODE, event, types });
  const title = page.locator('[data-event-title]');
  return {
    page, title,
    card: (text) => page.waitForFunction((want) => document.querySelector('[data-prs-event-id]')?.textContent === want, text),
    placeholder: (text) => page.waitForFunction((want) => document.querySelector('[data-event-title]')?.placeholder === want, text),
    save: async () => { await page.locator('[data-event-save]').click(); await page.waitForFunction(() => app.saved.length || app.toasts.length); return page.evaluate(() => ({ saved: app.saved, toasts: app.toasts })); }
  };
}
const DRAFT = { id: 'floating_1', event_id: '', title: 'New Event', status: 'draft', floating_event: true };

test('typing in a new event enters only what was typed, and its card follows', async () => {
  const { title, card, save } = await open(DRAFT);
  assert.equal(await title.inputValue(), '');
  assert.equal(await title.getAttribute('placeholder'), 'New Event');
  await card('New Event');
  await title.pressSequentially('Test');
  assert.equal(await title.inputValue(), 'Test');
  await card('Test');
  assert.deepEqual(await save(), { saved: [{ title: 'Test', custom: true }], toasts: [] });
});

test('a new event left empty, or typed and cleared, is saved with the default title', async () => {
  const first = await open(DRAFT);
  assert.deepEqual(await first.save(), { saved: [{ title: 'New Event', custom: false }], toasts: [] });
  const { title, card, save } = await open(DRAFT);
  await title.fill('Test');
  await card('Test');
  await title.fill('');
  await card('New Event');
  assert.equal(await title.getAttribute('placeholder'), 'New Event');
  assert.deepEqual(await save(), { saved: [{ title: 'New Event', custom: false }], toasts: [] });
});

test('the type changes the placeholder until a title is typed', async () => {
  const { page, title, card, placeholder, save } = await open(DRAFT);
  await page.locator('[data-event-type="sales_appointment"]').click();
  await placeholder('Sales Appointment');
  assert.equal(await title.inputValue(), '');
  await card('Sales Appointment');
  await title.fill('Roof walk');
  await page.locator('[data-event-type="project_work"]').click();
  await placeholder('Work');
  assert.equal(await title.inputValue(), 'Roof walk');
  await title.fill('');
  await card('Work');
  assert.equal((await save()).saved[0].title, 'Work');
});

test("an organization's appointment type gives its own title as the placeholder", async () => {
  const { page, title, card, placeholder, save } = await open(DRAFT, [{ id: 'repair', label: 'Roof repair', event_type: 'project_work', configuration: {} }]);
  await page.locator('[data-event-appointment-type="repair"]').click();
  await placeholder('Roof repair');
  assert.equal(await title.inputValue(), '');
  await title.fill('Leak');
  await card('Leak');
  await title.fill('');
  await card('Roof repair');
  assert.equal((await save()).saved[0].title, 'Roof repair');
});

test("an existing event keeps its saved title as text, even a default one, and can't be saved empty", async () => {
  const { title, save } = await open({ ...DRAFT, status: 'scheduled' });
  assert.equal(await title.inputValue(), 'New Event');
  assert.equal(await title.getAttribute('placeholder'), 'Event title');
  await title.fill('');
  assert.deepEqual(await save(), { saved: [], toasts: ['Add a title'] });
});
