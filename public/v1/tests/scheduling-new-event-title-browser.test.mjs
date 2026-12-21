import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright-core';
import { installEventEditorFlow } from './helpers/event-editor-flow.mjs';

/* A new event's default title ("New Event", or its type's) is the title
 * field's placeholder, never text to type after. Left empty, the event is
 * still saved with that title. The editor's own code runs here; what it does
 * not need for the title (people, equipment, customer sharing) is a no-op. */
const source = (await readFile(new URL('../../libraries/apps/scheduling/app.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
function fn(name) {
  const start = source.search(new RegExp(`\\n  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start + 1) + 4);
}
const CODE = ['clean', 'norm', 'validDate', 'eventTypeMeta', 'defaultEventTitles', 'shouldAutoTitle', 'defaultEventTitle', 'appointmentTypeTitle', 'appointmentTypeButtonLabel',
  'decorateFloatingEvent', 'updateFloatingEvent', 'floatingEventIsDisposableDraft', 'editorUsesDraftCopy', 'eventEditorContext', 'stageEditorEdit', 'discardEventEditorDraft', 'editorStillShows',
  'baseEventEditorContext', 'updateEditorTitle', 'redrawTypedDraft', 'closeEventDraftPopover', 'playEventEditor', 'renderEventDraftPopover', 'saveEventEditor'].map(fn).join('\n');

let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

async function open(event, types = []) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent('<main id="app"></main>');
  // The editor is the flow schedule_event: its style and blocks, as Scheduling plays them.
  await installEventEditorFlow(page);
  await page.evaluate(({ code, event, types }) => {
    const card = () => { document.querySelector('#app').innerHTML = scope.floatingEvents.map((item) => `<div data-prs-event-id="${item.id}">${scope.escapeHtml(item.title)}</div>`).join(''); };
    const scope = window.app = {
      rootEl: document.querySelector('#app'), floatingEvents: [], events: [], allEvents: [], projects: [], equipmentUnits: [], workforceResources: [], schedulingConfig: {},
      eventDraftPopoverId: event.id, eventEditorEventId: '', eventEditorDraft: null, eventDraftProjectQuery: '', eventDraftDocHandler: null, eventDraftKeyHandler: null,
      eventEditorFlow: { ready: () => window.__eventEditorFlow, load: async () => window.__eventEditorFlow, BLOCKS: '/libraries/apps/scheduling/event-blocks.js' },
      productionScheduleDraft: null, appointmentScheduleDraft: null, ganttPendingNewItem: null, saved: [], toasts: [], expose: (api) => { window.editor = api; },
      escapeHtml: (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
      eventTypeId: (item) => item?.event_type_default_id || '', eventKind: (item) => item?.event_type_default_id || '',
      eventStart: (item) => new Date(item.start), eventEnd: (item) => new Date(item.end),
      appointmentTypes: () => types, appointmentTypeEventTypeId: (preset) => preset.event_type,
      canEditSchedule: () => true, projectSearchResults: () => [], requirementWarningsForEvent: () => [], addDays: (date) => date,
      render: card, refreshActiveScheduleSurface: card, showToast: (title) => scope.toasts.push(title),
      checkStoredScheduleEvent: async () => ({}), eventChangeGroups: () => [],
      persistFloatingEvent: async (item) => { scope.saved.push({ title: item.title, custom: item.title_is_custom === true }); return {}; }
    };
    const known = new Proxy(scope, { has: (target, key) => typeof key === 'string' && (key in target || !(key in window)), get: (target, key) => key === Symbol.unscopables ? undefined : key in target ? target[key] : () => '' });
    // Declared inside `with`, so the app's functions see the scope above.
    new Function('scope', `with (scope) { ${code}\nexpose({ updateFloatingEvent, renderEventDraftPopover, saveEventEditor }); }`)(known);
    const pop = editor.renderEventDraftPopover;
    editor.updateFloatingEvent({ start: '2026-12-22T17:00:00Z', end: '2026-12-22T19:00:00Z', ...event });
    card();
    pop();
  }, { code: CODE, event, types });
  const title = page.locator('[data-event-title]');
  return {
    page, title,
    card: (text) => page.waitForFunction((want) => document.querySelector('[data-prs-event-id]')?.textContent === want, text),
    placeholder: (text) => page.waitForFunction((want) => document.querySelector('[data-event-title]')?.placeholder === want, text),
    save: async () => { await page.evaluate(() => editor.saveEventEditor()); return page.evaluate(() => ({ saved: app.saved, toasts: app.toasts })); }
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
