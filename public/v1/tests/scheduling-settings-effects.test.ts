import assert from "node:assert/strict";
import test from "node:test";
import { company, refused, DAY, HOUR } from "./helpers/scheduling-settings.js";

// GP-786: what Scheduling's settings do: the reminder before a visit, and customers canceling one.

async function reminder(at: Awaited<ReturnType<typeof company>>, project: string, event: string) { return (await import("../appointments/storage.js")).readReminderByEvent(at.org, project, event); }

test("a reminder is planned, follows the visit and the settings, and goes out once", async () => {
  const at = await company();
  await at.project("p1");
  const start = new Date(Date.now() + 5 * DAY); start.setUTCMinutes(0, 0, 0);
  await at.visit("p1", "v1", start);
  assert.equal(await reminder(at, "p1", "v1"), null, "none while it is off");
  await at.save("messages.save", { reminder: { enabled: true, channels: { sms: true, email: true }, schedule: { mode: "before_offset", offset_minutes: 120 } }, messages: { reminder_sms_text: "See you {{appointment_time}}, {{customer_first_name}}." } });
  assert.equal((await reminder(at, "p1", "v1"))?.send_at, new Date(start.getTime() - 2 * HOUR).toISOString(), "a visit already booked gets it too");
  await at.save("messages.save", { reminder: { schedule: { mode: "before_offset", offset_minutes: 60 } } });
  assert.equal((await reminder(at, "p1", "v1"))?.send_at, new Date(start.getTime() - HOUR).toISOString());
  const moved = new Date(start.getTime() + DAY);
  await at.visit("p1", "v1", moved);
  assert.equal((await reminder(at, "p1", "v1"))?.send_at, new Date(moved.getTime() - HOUR).toISOString(), "it moves with the visit");
  // An installation, booked from its type, gets one as well; a type that leaves it out does not.
  await at.visit("p1", "v2", moved, { event_type_default_id: "project_work", appointment_configuration: { title: "Installation" } });
  await at.visit("p1", "v3", moved, { appointment_configuration: { customer_texts: { reminder: false, on_my_way: true } } });
  assert.equal((await reminder(at, "p1", "v2"))?.status, "pending");
  assert.equal(await reminder(at, "p1", "v3"), null);
  const { runConfirmationTick } = await import("../appointments/service.js"), due = new Date(moved.getTime() - 30 * 60_000);
  assert.equal((await runConfirmationTick({ now: new Date(moved.getTime() - 3 * HOUR) })).reminded, 0);
  await at.visit("p1", "v2", moved, { event_type_default_id: "project_work", status: "canceled", appointment_configuration: { title: "Installation" } });
  assert.equal((await runConfirmationTick({ now: due })).reminded, 1);
  const row = await reminder(at, "p1", "v1");
  assert.equal(row?.status, "sent", String(row?.last_error));
  assert.equal((await reminder(at, "p1", "v2"))?.status, "canceled");
  assert.equal((await runConfirmationTick({ now: due })).reminded, 0, "once");
  await at.save("messages.save", { reminder: { schedule: { offset_minutes: 90 } } });
  assert.equal((await reminder(at, "p1", "v1"))?.status, "sent", "a changed time does not send it again");
});

test("turned off, or with nothing written, no reminder goes out", async () => {
  const at = await company();
  await at.project("p1");
  const start = new Date(Date.now() + 5 * DAY);
  await at.save("messages.save", { reminder: { enabled: true, channels: { sms: true, email: false } } });
  await at.visit("p1", "v1", start);
  const { runConfirmationTick } = await import("../appointments/service.js");
  assert.equal((await runConfirmationTick({ now: new Date(start.getTime() - 60_000) })).reminded, 0);
  assert.match(String((await reminder(at, "p1", "v1"))?.last_error), /no_message/);
  await at.visit("p1", "v2", start);
  await at.save("messages.save", { reminder: { enabled: false } });
  assert.equal((await reminder(at, "p1", "v2"))?.status, "canceled");
});

test("a customer cancels in time, not after; the visit stays, canceled", async () => {
  const at = await company();
  const { cancelAppointmentByCustomer } = await import("../appointments/availability.js"), { readDocument } = await import("../platform/storage.js");
  await at.project("p1");
  await at.visit("p1", "later", new Date(Date.now() + 3 * DAY));
  await at.visit("p1", "soon", new Date(Date.now() + 5 * HOUR));
  await assert.rejects(cancelAppointmentByCustomer(at.org, "p1", "later"), refused("customer_cancel_disabled"));
  await at.save("rescheduling.save", { can_cancel: true, change_notice_minutes: 1440 });
  await assert.rejects(cancelAppointmentByCustomer(at.org, "p1", "soon"), (error: any) => error.statusCode === 409 || error.statusCode === 403);
  assert.equal((await cancelAppointmentByCustomer(at.org, "p1", "later", { source: "customer_portal" })).status, "canceled");
  const events = (await readDocument(at.org, "projects", "p1")).data.events as any[];
  assert.deepEqual(events.map((one) => [one.id, /cancel/.test(one.status || "")]), [["later", true], ["soon", false]]);
});
