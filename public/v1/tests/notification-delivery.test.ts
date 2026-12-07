import assert from "node:assert/strict";
import test from "node:test";
import { notificationPresentation, notificationPreferenceEnabled, categoryForNotification, normalizeNotificationPreferences, notificationCategories, preferenceKeyForNotification } from "../platform/notification_delivery.js";
import { measurementNotificationTransition } from "../firstmeasure/notifications.js";

test("notification categories are stable and producers map to mobile channels", () => {
  assert.deepEqual(notificationCategories, ["leads", "messages", "mentions", "tasks", "scheduling", "payments", "celebrations", "measurements", "system"]);
  assert.equal(categoryForNotification({ kind: "comms_message" }), "messages");
  assert.equal(categoryForNotification({ kind: "mention" }), "mentions");
  assert.equal(categoryForNotification({ source: "payments" }), "payments");
  assert.equal(categoryForNotification({ kind: "celebration" }), "celebrations");
  assert.equal(categoryForNotification({ category: "scheduling", kind: "passive" }), "scheduling");
  assert.equal(categoryForNotification({ source: "firstmeasure" }), "measurements");
  assert.equal(preferenceKeyForNotification({ category: "measurements", preference_key: "measurements.report_delivered" }), "measurements.report_delivered");
});

test("notification preferences keep desktop and push independent", () => {
  const defaults = normalizeNotificationPreferences({});
  assert.equal(defaults.in_app.celebrations, true);
  assert.equal(defaults.push.celebrations, false);
  assert.equal(defaults.push.messages, true);
  assert.equal(defaults.push["measurements.report_delivered"], true);
  assert.equal(defaults.push["measurements.report_status"], false);
  const custom = normalizeNotificationPreferences({ in_app: { messages: false }, push: { messages: true, celebrations: true } });
  assert.equal(custom.in_app.messages, false);
  assert.equal(custom.push.messages, true);
  assert.equal(custom.push.celebrations, true);
});

test("measurement events follow committed delivery and status transitions", () => {
  const base = { id:"report_1", status:"processing", delivery:{} };
  assert.deepEqual(measurementNotificationTransition(base, { ...base, status:"completed" }), null);
  assert.deepEqual(measurementNotificationTransition(base, { ...base, status:"completed", delivery:{ report_sent_at:"2026-09-25T12:00:00Z" } }), { event:"report_delivered", status:"delivered" });
  assert.deepEqual(measurementNotificationTransition(base, { ...base, delivery:{ rework_report_sent_at:"2026-09-25T12:00:00Z" } }), { event:"report_revised", status:"revised" });
  assert.deepEqual(measurementNotificationTransition(base, { ...base, status:"cancelled" }), { event:"report_canceled", status:"canceled" });
  assert.deepEqual(measurementNotificationTransition(base, { ...base, status:"rejected_no_coverage" }), { event:"report_rejected", status:"rejected" });
  assert.deepEqual(measurementNotificationTransition(base, { ...base, status:"queued" }), { event:"report_status", status:"queued" });
});


test("in-app sound, bell and badge remain independent of push", () => {
  const note = { category: "system" };
  assert.deepEqual(notificationPresentation({}, note), { sound: true, bell: true, badge: true });
  const silent = { in_app_sound: { system: false }, in_app_badge: { system: false }, push: { system: true } };
  assert.deepEqual(notificationPresentation(silent, note), { sound: false, bell: true, badge: false });
  assert.equal(notificationPreferenceEnabled(silent, note, "push"), true);
  assert.deepEqual(notificationPresentation({ ...silent, in_app: { system: false } }, note), { sound: false, bell: false, badge: false });
  assert.equal(notificationPresentation({}, { kind: "channel_message" }).bell, false);
  assert.equal(notificationPresentation({ in_app_bell: { messages: true } }, { kind: "channel_message" }).bell, false);
  assert.equal(notificationPresentation({ in_app_bell: { messages: true } }, { source: "channels", kind: "huddle_invite" }).bell, false);
  assert.equal(notificationPresentation({ in_app_bell: { system: true } }, { source: "calls", category: "system" }).bell, true);
});


test('message bell fallback preserves delivery opt-outs and badge choices', () => {
 const note={kind:'channel_message',category:'messages'};
 assert.deepEqual(notificationPresentation({in_app_bell:{messages:false},in_app_badge:{messages:false}},note,{messagesInboxEnabled:false}),{sound:true,bell:true,badge:false});
 assert.deepEqual(notificationPresentation({in_app:{messages:false}},note,{messagesInboxEnabled:false}),{sound:false,bell:false,badge:false});
 assert.equal(notificationPresentation({in_app_bell:{system:false}},{category:'system'},{messagesInboxEnabled:false}).bell,false);
});

test("a company rule names its notification's kind (its icon) and keeps tasks when it names none (GP-582)", async () => {
  const { workflowNotificationInput } = await import("../platform/notification_events.js");
  const event = { id: "event_1", type: "lead.received", branch_id: "default" };
  const binding = { automation: "notification.create.v1" };
  const lead = await workflowNotificationInput(event, {}, {}, binding, "org_rule:platform_notify_new_lead", { title: "New lead", category: "leads", sound: "ding" });
  assert.equal(lead.category, "leads");
  assert.equal(lead.sound, "ding");
  assert.match(String(lead.preference_key), /^workflow\.[a-f0-9]{64}$/);
  const plain = await workflowNotificationInput(event, {}, {}, binding, "org_rule:other", { title: "Other" });
  assert.equal(plain.category, "tasks");
});
