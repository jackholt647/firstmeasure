// GP-643: an appointment set at the door (libraries/apps/canvassing/appointment.js). Runs the real file in Chromium at a
// phone size, with PlatformAPI and the booking dialog (FirstMateBooking.open) stubbed: the door becomes a lead first,
// the dialog opens locked to that project, and only a booking records the knock, named by the booked event.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const source = readFileSync(new URL('../public/libraries/apps/canvassing/appointment.js', import.meta.url), 'utf8');

// `window.__book` says what the stubbed dialog does: 'event' books and hands back the event id, 'old' books like a page
// holding an older dialog (no id: the event is the one the project gained), 'close' is the rep closing it.
const STUB = `
  window.Portal = { cfg: { userOrgId: 'org_test' } };
  window.__calls = []; window.__opened = []; window.__events = ['evt_before'];
  window.PlatformAPI = {
    baseUrl: () => location.origin + '/v1/platform',
    async request(url, options = {}) {
      const path = new URL(url).pathname + new URL(url).search;
      window.__calls.push([options.method || 'GET', path, options.body || null]);
      if (path === '/v1/canvassing/organizations/org_test/doors') return { ok: true, door: { id: 'door_new', lat: options.body.door.lat, lng: options.body.door.lng, knock_count: 0 }, created: true };
      if (path.endsWith('/promote')) return { ok: true, door: { id: 'door_1', project_id: 'project_door_1' }, project: { id: 'project_door_1' }, duplicate: false };
      if (path.startsWith('/v1/platform/organizations/org_test/projects/')) return { ok: true, document: { id: 'project_door_1', data: { events: window.__events.map(id => ({ id })) } } };
      if (path.endsWith('/knocks')) return { ok: true, door: { id: options.body.door_id, outcome_id: options.body.outcome_id, knock_count: 2 }, knock: { id: 'knock_1', event_id: options.body.event_id }, duplicate: false };
      if (path.includes('/config')) return { ok: true, outcomes: [{ id: 'not_home' }, { id: 'appointment_set', appointment: true }], settings: window.__typeIds ? { appointment_type_ids: window.__typeIds } : {} };
      throw new Error('unexpected ' + path);
    }
  };
  window.FirstMateBooking = {
    async open(options) {
      window.__opened.push({ orgId: options.orgId, projectId: options.projectId, lockProject: options.lockProject, ...(options.typeIds ? { typeIds: options.typeIds } : {}) });
      const dialog = document.createElement('dialog');
      document.body.append(dialog); dialog.showModal();
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      setTimeout(() => {
        if (window.__book === 'event') { window.__events.push('evt_new'); options.onBooked({ event_id: 'evt_new', project_id: options.projectId, event: { id: 'evt_new' } }); }
        if (window.__book === 'old') { window.__events.push('evt_found'); options.onBooked(); }
        setTimeout(() => dialog.close(), 20);
      }, 20);
      return dialog;
    }
  };`;

test('setAppointment: promote, book in the dialog, then record the knock with the event', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://canvass.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body></body></html>' }));
    await page.goto('https://canvass.test/portal/');
    await page.addScriptTag({ content: STUB });
    await page.addScriptTag({ content: source });

    // A door with no lead yet, booked in the dialog.
    const booked = await page.evaluate(async () => {
      window.__book = 'event';
      const answer = await window.FirstMateCanvassing.setAppointment({ id: 'door_1', branch_id: 'default', project_id: '' }, { outcome: { id: 'appointment_set', appointment: true }, branchId: 'default', device: { lat: 47.6, lng: -122.3, accuracy_m: 5 } });
      return { answer, calls: window.__calls, opened: window.__opened, dialogs: document.querySelectorAll('dialog').length };
    });
    assert.deepEqual(booked.answer.booked, true);
    assert.equal(booked.answer.event_id, 'evt_new');
    assert.equal(booked.answer.project_id, 'project_door_1');
    assert.deepEqual(booked.opened, [{ orgId: 'org_test', projectId: 'project_door_1', lockProject: true }], 'the dialog opens for the door\'s lead only');
    const promote = booked.calls.find(([, path]) => path.endsWith('/promote'));
    assert.deepEqual(promote, ['POST', '/v1/canvassing/organizations/org_test/doors/door_1/promote', { force: true }]);
    const knock = booked.calls.find(([, path]) => path.endsWith('/knocks'));
    assert.equal(knock[1], '/v1/canvassing/organizations/org_test/knocks');
    assert.deepEqual(knock[2], { branch_id: 'default', door_id: 'door_1', outcome_id: 'appointment_set', event_id: 'evt_new', idempotency_key: 'appt:evt_new', device: { lat: 47.6, lng: -122.3, accuracy_m: 5 } });
    assert.ok(booked.calls.indexOf(promote) < booked.calls.indexOf(knock), 'the door is a lead before the knock');
    assert.equal(booked.dialogs, 0);

    // The rep closes the dialog: nothing is recorded. A door that is a lead already is not promoted again.
    const closed = await page.evaluate(async () => {
      window.__calls = []; window.__book = 'close';
      const answer = await window.FirstMateCanvassing.setAppointment({ id: 'door_1', project_id: 'project_door_1' }, { outcome: 'appointment_set' });
      return { answer, calls: window.__calls };
    });
    assert.equal(closed.answer.booked, false);
    assert.equal(closed.calls.filter(([method]) => method === 'POST').length, 0, 'no promote and no knock');

    // An older dialog that hands back no id: the knock names the event the project gained. No outcome given: the
    // branch's appointment outcome.
    const older = await page.evaluate(async () => {
      window.__calls = []; window.__book = 'old';
      const answer = await window.FirstMateCanvassing.setAppointment({ id: 'door_1', project_id: 'project_door_1' });
      return { answer, knock: window.__calls.find(([, path]) => path.endsWith('/knocks')) };
    });
    assert.deepEqual([older.answer.booked, older.answer.event_id], [true, 'evt_found']);
    assert.deepEqual([older.knock[2].outcome_id, older.knock[2].event_id, older.knock[2].idempotency_key], ['appointment_set', 'evt_found', 'appt:evt_found']);

    // GP-658: the branch names the types bookable at a door; the dialog gets them as typeIds, and the branch's config is
    // read once for both the outcome and the types.
    const limited = await page.evaluate(async () => {
      window.__calls = []; window.__opened = []; window.__book = 'close'; window.__typeIds = ['inspection', ' ', 'estimate'];
      await window.FirstMateCanvassing.setAppointment({ id: 'door_1', project_id: 'project_door_1' });
      window.__typeIds = null;
      return { opened: window.__opened, configReads: window.__calls.filter(([, path]) => path.includes('/config')).length };
    });
    assert.deepEqual(limited.opened, [{ orgId: 'org_test', projectId: 'project_door_1', lockProject: true, typeIds: ['inspection', 'estimate'] }]);
    assert.equal(limited.configReads, 1, 'one read of the branch config');

    // A door made without a connection has no server id yet: no appointment until it is saved.
    const local = await page.evaluate(() => window.FirstMateCanvassing.setAppointment({ id: 'door_local_k1' }).then(() => 'ok', error => error.message));
    assert.match(local, /not saved yet/);

    // A door tapped on the map and never knocked (GP-640): saved where it was tapped, then promoted and booked.
    const fresh = await page.evaluate(async () => {
      window.__calls = []; window.__book = 'event'; const saved = [];
      const answer = await window.FirstMateCanvassing.setAppointment({ lat: 47.69, lng: -122.37, address: '9255 Mary Ave NW', draft: true }, { onDoorSaved: (door) => saved.push(door.id) });
      return { answer, saved, calls: window.__calls.filter(([method]) => method === 'POST') };
    });
    assert.deepEqual(fresh.saved, ['door_new']);
    assert.deepEqual(fresh.calls[0], ['POST', '/v1/canvassing/organizations/org_test/doors', { branch_id: 'default', door: { lat: 47.69, lng: -122.37, address: '9255 Mary Ave NW', place_id: undefined } }]);
    assert.equal(fresh.calls[1][1], '/v1/canvassing/organizations/org_test/doors/door_new/promote');
    assert.equal(fresh.calls[2][2].door_id, 'door_new');
    assert.equal(fresh.answer.booked, true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
