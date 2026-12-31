// Saving an event in the Scheduling editor shows no success toast: the event
// is on the calendar, and on a phone the toast covered it (GP-146). A toast
// stays for failures and for what the calendar does not show.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schedulingFunction } from '../public/v1/tests/helpers/scheduling-source.mjs';

const saveEditor = schedulingFunction('saveEventEditorNow');

test('the event editor save path is where expected', () => {
  assert.ok(saveEditor.length > 1000, 'saveEventEditorNow not found');
});

test('adding an event shows no "Event added" toast', () => {
  assert.doesNotMatch(saveEditor, /m_event_added|is on the calendar\./);
  assert.doesNotMatch(saveEditor, /Recurring item created/);
});

test('a plain update shows no toast; notes and failures still do', () => {
  assert.match(saveEditor, /if \(notes\) showToast\(T\('sch_saved', 'Saved'\), notes, !reportNote\)/);
  assert.match(saveEditor, /T\('sch_not_saved', 'Not saved'\)/);
});
