import assert from "node:assert/strict";
import test from "node:test";
import { company, refused } from "./helpers/scheduling-settings.js";

// GP-786: Scheduling's settings (appointments/settings.ts) as the pages and the assistant use them: published data and
// actions that take only what changes. What the settings then do is in scheduling-settings-effects.test.ts.

test("time between visits of 0 is saved as 0, and read back as 0 everywhere", async () => {
  const at = await company();
  const { rules } = await at.save("rules.save", { buffer_minutes: 0 });
  assert.equal(rules.buffer_minutes, 0);
  assert.equal((await at.read()).rules.buffer_minutes, 0);
  const module = await at.module();
  assert.equal(module.event_types.sales_appointment.buffer_minutes, 0);
  assert.equal(module.availability.sales_appointment_buffer_minutes, 0);
  await at.save("rules.save", { buffer_minutes: 45 });
  await at.save("rules.save", { horizon_days: 20 });
  assert.equal((await at.read()).rules.buffer_minutes, 45, "another change leaves it alone");
});

test("two people changing different things keep both; a caller that asks is refused when something changed", async () => {
  const at = await company();
  const first = await at.read();
  // What other parts of the platform keep in the same module stays.
  const { readBranchModule, saveBranchModule } = await import("../platform/storage.js");
  const now = await readBranchModule(at.org, "default", "scheduling").catch(() => null);
  await saveBranchModule(at.org, "default", "scheduling", { data: { ...(now?.data as object || {}), schedule_board: { colour: "kept" } }, expected_revision: Number(now?.revision || 0) }, { replace: true });
  await Promise.all([at.save("rules.save", { buffer_minutes: 15 }), at.save("rescheduling.save", { max_changes: 7 }), at.save("rules.save", { daily_limit: 4 }), at.save("assignee-rules.save", { assignee: { type: "organization_user", id: "owner" }, buffer_minutes: 10 })]);
  const after = await at.read();
  assert.deepEqual([after.rules.buffer_minutes, after.rules.daily_limit, after.rescheduling.max_changes, after.assignee_rules[0]?.buffer_minutes], [15, 4, 7, 10]);
  assert.deepEqual((await at.module()).schedule_board, { colour: "kept" });
  await assert.rejects(at.save("rules.save", { buffer_minutes: 60, revision: first.revision }), refused("scheduling_settings_stale"));
  assert.equal((await at.read()).rules.buffer_minutes, 15, "a refused save writes nothing");
  await at.save("rules.save", { buffer_minutes: 60, revision: (await at.read()).revision });
  assert.equal((await at.read()).rules.buffer_minutes, 60);
});

test("messages: a partial save keeps the hours nobody is shown, a chosen time makes room for itself, a stale one is refused", async () => {
  const at = await company();
  const { writeConfirmationSettings } = await import("../appointments/storage.js");
  await writeConfirmationSettings(at.org, "default", { schedule: { mode: "days_before", days_before: 1, time_of_day: "15:00", earliest_hour: 10, latest_hour: 17 } });
  await at.save("messages.save", { enabled: true, schedule: { days_before: 2 } });
  let { schedule, revision } = await at.read("messages");
  assert.deepEqual([schedule.days_before, schedule.time_of_day, schedule.earliest_hour, schedule.latest_hour], [2, "15:00", 10, 17]);
  await at.save("messages.save", { schedule: { time_of_day: "07:30" } });
  ({ schedule } = await at.read("messages"));
  assert.deepEqual([schedule.time_of_day, schedule.earliest_hour, schedule.latest_hour], ["07:30", 7, 17]);
  const { computeSendAt, zonedParts } = await import("../appointments/service.js");
  const sends = zonedParts(computeSendAt(new Date("2027-03-04T20:00:00Z"), schedule, "America/Chicago"), "America/Chicago");
  assert.equal(sends.hour, 7, "it goes out when they said");
  await assert.rejects(at.save("messages.save", { enabled: false, revision }), refused("confirmation_settings_stale"));
  assert.equal((await at.read("messages")).enabled, true);
});

test("appointment types: add, change a part, copy, order, archive and bring back", async () => {
  const at = await company();
  const before = (await at.read()).types.map((one: any) => one.id);
  const added = await at.save("types.save", { label: "Gutter check", color: "#2f6fed", icon: "fa-house", configuration: { duration_minutes: 45, location: { mode: "custom", address: "9 Dock Road" } } });
  assert.deepEqual([added.type.id, added.type.color, added.type.configuration.duration_minutes, added.type.configuration.window_minutes, added.type.configuration.title], ["gutter-check", "#2f6fed", 45, 45, "Gutter check"]);
  const longer = await at.save("types.save", { id: "gutter-check", label: "Gutter visit", configuration: { duration_minutes: 90 } });
  assert.deepEqual([longer.type.configuration.location.address, longer.type.configuration.window_minutes, longer.type.configuration.title, longer.type.icon], ["9 Dock Road", 90, "Gutter visit", "fa-house"], "what is left out stays");
  const quiet = await at.save("types.save", { id: "gutter-check", color: null, configuration: { customer_texts: { on_my_way: false }, visit_timing: "location" } });
  assert.deepEqual([quiet.type.color, quiet.type.configuration.customer_texts, quiet.type.configuration.visit_timing], [undefined, { reminder: true, on_my_way: false }, "location"], "leaving one message out leaves the others in");
  const asked = await at.save("types.save", { id: "gutter-check", configuration: { customer_texts: { confirm: true } } });
  assert.deepEqual(asked.type.configuration.customer_texts, { reminder: true, on_my_way: false, confirm: true });
  const follows = await at.save("types.save", { id: "gutter-check", configuration: { customer_texts: { confirm: null } } });
  assert.deepEqual(follows.type.configuration.customer_texts, { reminder: true, on_my_way: false }, "null follows the company again, and leaves the other messages alone");
  const cleared = await at.save("types.save", { id: "gutter-check", configuration: { visit_timing: null, customer_texts: null } });
  assert.equal("visit_timing" in cleared.type.configuration || "customer_texts" in cleared.type.configuration, false);
  const copy = await at.save("types.save", { copy_of: "gutter-check" });
  assert.equal(copy.type.label, "Gutter visit copy");
  assert.equal(copy.types.findIndex((one: any) => one.id === copy.type.id), copy.types.findIndex((one: any) => one.id === "gutter-check") + 1);
  const ordered = await at.save("types.order", { ids: [copy.type.id, "gutter-check", ...before] });
  assert.deepEqual(ordered.types.slice(0, 2).map((one: any) => one.id), [copy.type.id, "gutter-check"]);
  const away = await at.save("types.archive", { id: "gutter-check" });
  assert.equal(away.types.some((one: any) => one.id === "gutter-check"), false);
  assert.equal(away.archived[0].id, "gutter-check");
  assert.equal((await at.save("types.archive", { id: "gutter-check", archived: false })).types.some((one: any) => one.id === "gutter-check"), true);
  await assert.rejects(at.save("types.save", { id: "nobody" }), refused("appointment_type_not_found"));
});

test("a type a website form books cannot be archived, and the page is told which form", async () => {
  const at = await company();
  const id = (await at.read()).types[0].id, { FORMS } = await import("../forms/storage.js"), { upsertDocument } = await import("../platform/storage.js");
  await upsertDocument(at.org, FORMS, { id: "form_book", data: { id: "form_book", name: "Book an inspection", status: "published", definition: { steps: [{ id: "one", items: [{ id: "when", kind: "appointment", preset_id: id }] }] } } });
  assert.deepEqual((await at.read()).forms[id], [{ id: "form_book", name: "Book an inspection" }]);
  await assert.rejects(at.save("types.archive", { id }), refused("appointment_type_on_form"));
});

test("hours: the same every day, or a day's own; the end is after the start", async () => {
  const at = await company();
  await at.save("rules.save", { days: [1, 2, 3], start: "08:00", end: "16:00" });
  await at.save("rules.save", { different_by_day: true, by_day: { 3: { end: "12:00" } } });
  let { rules } = await at.read();
  assert.deepEqual([rules.days, rules.by_day[1], rules.by_day[3]], [[1, 2, 3], { start: "08:00", end: "16:00" }, { start: "08:00", end: "12:00" }]);
  await assert.rejects(at.save("rules.save", { by_day: { 3: { start: "13:00" } } }), refused("booking_hours_order"));
  ({ rules } = await at.save("rules.save", { different_by_day: false }));
  assert.deepEqual(rules.by_day[3], { start: "08:00", end: "16:00" });
});

test("travel is one spare time, counted once, and setting it turns on what it needs", async () => {
  const at = await company({ "scheduling.travel_time": false });
  const { saveBranchModule } = await import("../platform/storage.js"), { isCapabilityEnabled, saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(at.org, { "scheduling.travel_time": false });
  await saveBranchModule(at.org, "default", "scheduling", { data: { travel: { enabled: true, fixed_buffer_minutes: 10, slack_minutes: 5 } } }, { replace: true });
  let { travel } = (await at.read()).rules;
  assert.deepEqual([travel.enabled, travel.slack_minutes, "fixed_buffer_minutes" in travel], [false, 15, false], "off for the organization reads as off");
  await at.save("rules.save", { travel: { enabled: true } });
  ({ travel } = (await at.read()).rules);
  assert.deepEqual([travel.enabled, travel.slack_minutes], [true, 15]);
  assert.equal(await isCapabilityEnabled(at.org, "scheduling.travel_time"), true);
  const stored = (await at.module()).travel;
  assert.equal(stored.fixed_buffer_minutes + stored.slack_minutes, 15);
});

test("letting customers cancel gives them the portal to do it in; nowhere to do it reads as not", async () => {
  const at = await company();
  const on = (await at.save("rescheduling.save", { can_cancel: true, can_move: false, change_notice_minutes: 60 })).rescheduling;
  assert.deepEqual([on.can_cancel, on.can_move, on.portal, on.change_notice_minutes], [true, false, true, 60]);
  const off = (await at.save("rescheduling.save", { portal: false })).rescheduling;
  assert.equal(off.can_cancel, false);
});

test("only somebody who may change company settings can save; the actions say what they do", async () => {
  const at = await company();
  const crew = at.person({ userId: "crew", role: "member", permissions: { view_projects: true } });
  for (const [action, input] of [["rules.save", { buffer_minutes: 5 }], ["types.save", { label: "Mine" }], ["types.order", { ids: ["x"] }], ["types.archive", { id: "x" }], ["assignee-rules.save", { assignee: { type: "organization_user", id: "owner" }, bookable: false }], ["rescheduling.save", { can_move: true }], ["messages.save", { enabled: true }]] as const)
    await assert.rejects(at.save(action, input as any, crew), (error: any) => error.statusCode === 403 || /denied|permission|forbidden/i.test(`${error.code} ${error.message}`), action);
  await assert.rejects(at.save("rules.save", { buffer: 5 }), (error: any) => error.code === "publication_schema_invalid", "a name that is not a setting is said, not ignored");
});

