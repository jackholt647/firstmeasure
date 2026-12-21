import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "assignee-availability-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_availability", LEGACY = "org_availability_legacy";
const owner = (orgId = ORG) => ({ orgId, userId: "owner", role: "owner", permissions: {}, branchId: "default", identity: {}, organization: {}, user: {}, capabilities: { effectiveByKey: {} }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const meta = { reason: "", category: "", revision: 1, updated_at: "", updated_by_user_id: "" };
const whole = [{ start: "00:00", end: "24:00" }];
const subject = (over: Record<string, unknown> = {}) => ({ key: "organization_user:ana", kind: "organization_user" as const, name: "Ana", status: "active", type_ids: ["crew_foreman"], department_ids: ["production"], branch_ids: ["default"], group_ids: ["resource_group:crew_a"], group_type_ids: ["crew"], ...over });
const day = (date: string) => ({ from: `${date}T00:00:00.000Z`, until: `${date}T23:59:59.999Z` });

test("working hours come from the most specific target; any block that reaches someone takes them off", async () => {
  const { resolveAvailability } = await import("../assignees/availability.js");
  const entries: any[] = [
    { ...meta, id: "org", target: { kind: "organization", id: "" }, kind: "weekly_hours", days: { "1": [{ start: "07:00", end: "15:00" }] } },
    { ...meta, id: "prod", target: { kind: "department", id: "production" }, kind: "weekly_hours", days: { "1": [{ start: "06:00", end: "14:00" }] } },
    { ...meta, id: "crews_off", target: { kind: "group_type", id: "crew" }, kind: "block", all_day: true, start_date: "2027-01-05", end_date: "2027-01-05", reason: "Safety day" }
  ];
  // Monday 2027-01-04: the department is more specific than the organization.
  const monday = resolveAvailability(entries, subject(), day("2027-01-04"), "UTC");
  assert.deepEqual([monday.hours_defined, monday.available, monday.hours[0]!.entry_id], [true, [{ from: "2027-01-04T06:00:00.000Z", until: "2027-01-04T14:00:00.000Z" }], "prod"]);
  assert.deepEqual(monday.off.map((off) => off.source), ["outside_hours", "outside_hours"]);
  // A person's own hours beat their group's, which beat their department's.
  const own = [...entries, { ...meta, id: "crew", target: { kind: "assignee", id: "resource_group:crew_a" }, kind: "weekly_hours", days: { "1": [{ start: "08:00", end: "12:00" }] } }];
  assert.equal(resolveAvailability(own, subject(), day("2027-01-04"), "UTC").hours[0]!.entry_id, "crew");
  own.push({ ...meta, id: "ana", target: { kind: "assignee", id: "organization_user:ana" }, kind: "weekly_hours", days: { "1": [{ start: "10:00", end: "18:00" }] } });
  assert.equal(resolveAvailability(own, subject(), day("2027-01-04"), "UTC").hours[0]!.entry_id, "ana");
  // Tuesday: no hours said for that weekday by the most specific target means not working; the crew block reaches Ana through her group's type.
  const tuesday = resolveAvailability(entries, subject(), day("2027-01-05"), "UTC");
  assert.deepEqual([tuesday.available, tuesday.off.find((off) => off.source === "block")?.reason], [[], "Safety day"]);
  // Someone the block does not reach, and with no hours anywhere, is available all day.
  const office = resolveAvailability([entries[2]], subject({ key: "organization_user:eve", department_ids: ["office"], group_ids: [], group_type_ids: [] }), day("2027-01-05"), "UTC");
  assert.deepEqual([office.hours_defined, office.available], [false, [day("2027-01-05")]]);
  // A group as a target reaches the group itself and its people; the group's type reaches the group too.
  const group = subject({ key: "resource_group:crew_a", kind: "resource_group", type_ids: ["crew"], group_ids: [], group_type_ids: [] });
  assert.equal(resolveAvailability(entries, group, day("2027-01-05"), "UTC").available.length, 0);
});

test("dated hours, recurring time off, overnight hours and exact intervals", async () => {
  const { resolveAvailability } = await import("../assignees/availability.js");
  const ana = { kind: "assignee" as const, id: "organization_user:ana" };
  const entries: any[] = [
    { ...meta, id: "week", target: ana, kind: "weekly_hours", days: { "5": [{ start: "22:00", end: "06:00" }] } },
    { ...meta, id: "sat", target: { kind: "organization", id: "" }, kind: "day_hours", date: "2027-01-09", ranges: [{ start: "09:00", end: "13:00" }] },
    { ...meta, id: "every_other", target: ana, kind: "recurring_block", days: [5], starts_on: "2027-01-01", every_weeks: 2, reason: "Custody" },
    { ...meta, id: "dentist", target: ana, kind: "block", all_day: false, from: "2027-01-15T23:00:00.000Z", until: "2027-01-16T01:00:00.000Z" }
  ];
  // Friday 2027-01-08 is the second week after starts_on: not blocked. The overnight shift runs into Saturday.
  const friday = resolveAvailability(entries, subject(), { from: "2027-01-08T00:00:00.000Z", until: "2027-01-09T12:00:00.000Z" }, "UTC");
  assert.deepEqual(friday.available, [{ from: "2027-01-08T22:00:00.000Z", until: "2027-01-09T06:00:00.000Z" }], "a weaker target's dated hours do not beat a person's own weekly hours");
  // Friday 2027-01-01 and 2027-01-15 are blocked by the every-other-week time off.
  assert.equal(resolveAvailability(entries, subject(), day("2027-01-01"), "UTC").available.length, 0);
  const fifteenth = resolveAvailability(entries, subject(), { from: "2027-01-15T00:00:00.000Z", until: "2027-01-16T08:00:00.000Z" }, "UTC");
  assert.deepEqual([fifteenth.available, fifteenth.off.filter((off) => off.source === "block").map((off) => off.entry_id)], [[{ from: "2027-01-16T01:00:00.000Z", until: "2027-01-16T06:00:00.000Z" }], ["every_other", "dentist"]]);
  // Someone with no weekly hours of their own gets the organization's Saturday hours.
  const eve = resolveAvailability(entries, subject({ key: "organization_user:eve" }), day("2027-01-09"), "UTC");
  assert.deepEqual(eve.available, [{ from: "2027-01-09T09:00:00.000Z", until: "2027-01-09T13:00:00.000Z" }]);
  // Local days are read in the organization's time zone.
  const chicago = resolveAvailability([{ ...meta, id: "x", target: ana, kind: "block", all_day: true, start_date: "2027-01-04", end_date: "2027-01-04" }], subject(), { from: "2027-01-04T00:00:00.000Z", until: "2027-01-05T12:00:00.000Z" }, "America/Chicago");
  assert.deepEqual(chicago.off.map((off) => [off.from, off.until]), [["2027-01-04T06:00:00.000Z", "2027-01-05T06:00:00.000Z"]]);
});

test("writes check the target, schedule permission and branch scope; reads resolve real people", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ORG, name: "Availability" });
  await s.saveGlobal(ORG, { data: { timezone: "UTC", app_flags: { platform: { expanded_access: true } } } }, { replace: false });
  await enableExpandedPlatformFixture(ORG, {});
  for (const id of ["ana", "ben"]) await s.upsertDocument(ORG, "users", { id, data: { name: id.toUpperCase(), status: "active", access_role_ids: id === "ana" ? ["sales"] : ["crew_member"] } });
  const workforce = await import("../workforce/storage.js");
  const crew = String((await workforce.createResourceGroup(ORG, { name: "Crew A", kind_id: "crew", member_user_ids: ["ben"] })).id);
  const avail = await import("../assignees/availability.js");
  const ownerCtx = owner();
  await assert.rejects(() => avail.saveAvailabilityEntry(ORG, { kind: "block", target: { kind: "department", id: "nope" }, all_day: true, start_date: "2027-01-04" }, ownerCtx), /department is not in this organization/);
  await assert.rejects(() => avail.saveAvailabilityEntry(ORG, { kind: "block", target: { kind: "role", id: "" }, all_day: true, start_date: "2027-01-04" }, ownerCtx), /Name who this is for/);
  await assert.rejects(() => avail.saveAvailabilityEntry(ORG, { kind: "block", target: { kind: "role", id: "sales" }, all_day: true, start_date: "2027-01-04" }, { ...ownerCtx, role: "member", permissions: { manage_schedule: false }, accessProfile: { roles: [] } }), /schedule management access/);
  // A branch-limited scheduler cannot switch off everyone.
  const limited = { ...ownerCtx, role: "member", permissions: { manage_schedule: true }, accessProfile: { roles: [] }, capabilities: { effectiveByKey: { "platform.multiple_branches": true } }, organizationStructure: { branches: [{ id: "default" }, { id: "north" }] }, user: { branch_id: "north" } };
  await assert.rejects(() => avail.saveAvailabilityEntry(ORG, { kind: "block", target: { kind: "organization", id: "" }, all_day: true, start_date: "2027-01-04" }, limited), /branch you cannot manage/);

  // "All salespeople off" and "all crews off" are one entry each.
  const sales = await avail.saveAvailabilityEntry(ORG, { kind: "block", target: { kind: "role", id: "sales" }, all_day: true, start_date: "2027-01-04", category: "hold", reason: "Sales meeting" }, ownerCtx);
  await avail.saveAvailabilityEntry(ORG, { kind: "block", target: { kind: "group_type", id: "crew" }, all_day: true, start_date: "2027-01-05" }, ownerCtx);
  const read = async (date: string) => Object.fromEntries((await avail.effectiveAvailability(ORG, { date })).rows.map((row) => [row.assignee_id, row.status]));
  assert.deepEqual(await read("2027-01-04"), { "organization_user:ana": "off", "organization_user:ben": "on", [`resource_group:${crew}`]: "on" });
  assert.deepEqual(await read("2027-01-05"), { "organization_user:ana": "on", "organization_user:ben": "off", [`resource_group:${crew}`]: "off" });
  assert.deepEqual((await avail.effectiveAvailability(ORG, { date: "2027-01-05", target: { kind: "assignee", id: `resource_group:${crew}` } })).rows.map((row) => row.assignee_id), ["organization_user:ben", `resource_group:${crew}`], "a group reaches itself and its people");
  await avail.removeAvailabilityEntry(ORG, { id: sales.id }, ownerCtx);
  assert.equal((await read("2027-01-04"))["organization_user:ana"], "on");
  const unavailable = await avail.availabilityUnavailability(ORG, day("2027-01-05"));
  assert.deepEqual(unavailable.map((entry) => [entry.assignee_id, entry.source]), [["organization_user:ben", "block"]], "the roster hears about people and companies, not groups");
});

test("part of a day: all day, start only, end only, start and end, in the company's time zone", async () => {
  const ZONED = "org_availability_zoned";
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ZONED, name: "Zoned" });
  await s.saveGlobal(ZONED, { data: { timezone: "America/New_York", app_flags: { platform: { expanded_access: true } } } }, { replace: false });
  await enableExpandedPlatformFixture(ZONED, {});
  await s.upsertDocument(ZONED, "users", { id: "cy", data: { name: "Cy", status: "active" } });
  const avail = await import("../assignees/availability.js");
  const ctx = owner(ZONED), target = { kind: "assignee", id: "organization_user:cy" };
  const save = (extra: Record<string, unknown>) => avail.saveAvailabilityEntry(ZONED, { kind: "block", target, category: "day_off", ...extra }, ctx);
  const row = async (date: string) => (await avail.effectiveAvailability(ZONED, { date })).rows.find((r) => r.assignee_id === "organization_user:cy")!;
  // Eastern standard time is UTC-5 on these dates.
  const allDay = await save({ all_day: true, start_date: "2027-01-11", end_date: "2027-01-11" });
  assert.equal((await row("2027-01-11")).status, "off");
  const startOnly = await save({ all_day: false, date: "2027-01-12", start: "13:00" });
  assert.deepEqual([startOnly.from, startOnly.until], ["2027-01-12T18:00:00.000Z", "2027-01-13T05:00:00.000Z"], "from that time to the end of the day");
  const endOnly = await save({ all_day: false, date: "2027-01-13", end: "10:30" });
  assert.deepEqual([endOnly.from, endOnly.until], ["2027-01-13T05:00:00.000Z", "2027-01-13T15:30:00.000Z"], "from the start of the day until that time");
  const both = await save({ all_day: false, date: "2027-01-14", start: "09:00", end: "11:00" });
  assert.deepEqual([both.from, both.until], ["2027-01-14T14:00:00.000Z", "2027-01-14T16:00:00.000Z"]);
  assert.equal((both as any).date, undefined, "stored as the exact interval only");
  for (const date of ["2027-01-12", "2027-01-13", "2027-01-14"]) {
    const r = await row(date);
    assert.equal(r.status, "partial", `${date} is part of the day`);
    assert.ok(r.off.some((entry: any) => entry.source === "block"), `${date} names the block`);
  }
  assert.deepEqual((await row("2027-01-14")).available, [{ from: "2027-01-14T05:00:00.000Z", until: "2027-01-14T14:00:00.000Z" }, { from: "2027-01-14T16:00:00.000Z", until: "2027-01-15T05:00:00.000Z" }]);
  // Editing keeps the entry; a start after the end, or a day with an interval too, is refused.
  const edited = await save({ id: both.id, expected_revision: both.revision, all_day: false, date: "2027-01-14", start: "09:00", end: "12:00" });
  assert.equal(edited.id, both.id);
  assert.equal(edited.until, "2027-01-14T17:00:00.000Z");
  await assert.rejects(() => save({ all_day: false, date: "2027-01-14", start: "12:00", end: "09:00" }), /end after it starts/);
  await assert.rejects(() => save({ all_day: false, date: "2027-01-14", from: "2027-01-14T14:00:00Z", until: "2027-01-14T15:00:00Z" }), /not both/);
  for (const entry of [allDay, startOnly, endOnly, both]) await avail.removeAvailabilityEntry(ZONED, { id: entry.id }, ctx);
});

test("the three old stores move in once and leave the scheduling settings", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: LEGACY, name: "Legacy" });
  await s.saveGlobal(LEGACY, { data: { timezone: "UTC" } }, { replace: false });
  for (const id of ["rep", "tech"]) await s.upsertDocument(LEGACY, "users", { id, data: { name: id, status: "active" } });
  await s.saveBranchModule(LEGACY, "default", "scheduling", { data: {
    event_types: { sales_appointment: { duration_minutes: 60 } },
    availability_weekdays: { rep: [1, 2, 3, 4, 5] },
    unavailability: { rep: ["2027-01-08", "2027-01-09"] },
    resource_availability: { "organization_user:tech": { buffer_minutes: 15, working_hours: [{ days: [1, 2], start: "08:00", end: "16:00" }], exceptions: [{ date: "2027-01-05", available: false, reason: "Training" }, { date: "2027-01-06", available: true }] } }
  } });
  const avail = await import("../assignees/availability.js");
  const entries = await avail.listAvailabilityEntries(LEGACY);
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.target.id, entry.reason]).sort(), [
    ["block", "organization_user:rep", "Day off"], ["block", "organization_user:tech", "Training"],
    ["day_hours", "organization_user:rep", ""], ["weekly_hours", "organization_user:rep", ""], ["weekly_hours", "organization_user:tech", ""]
  ]);
  const settings = (await s.readBranchModule(LEGACY, "default", "scheduling"))!.data as any;
  assert.deepEqual([settings.availability_weekdays, settings.unavailability, settings.resource_availability, !!settings.event_types.sales_appointment], [undefined, undefined, { "organization_user:tech": { buffer_minutes: 15 } }, true], "booking settings stay; when people work leaves");
  const read = async (date: string) => Object.fromEntries((await avail.effectiveAvailability(LEGACY, { date })).rows.map((row) => [row.assignee_id, row.status]));
  assert.deepEqual(await read("2027-01-08"), { "organization_user:rep": "off", "organization_user:tech": "off" });
  assert.deepEqual(await read("2027-01-09"), { "organization_user:rep": "on", "organization_user:tech": "off" });
  assert.deepEqual(await read("2027-01-04"), { "organization_user:rep": "on", "organization_user:tech": "on" });
  // Done once: settings written again later are not read as availability.
  avail.forgetAvailabilityMigrations();
  await s.saveBranchModule(LEGACY, "default", "scheduling", { data: { unavailability: { rep: ["2027-01-04"] } } });
  assert.equal((await avail.listAvailabilityEntries(LEGACY)).length, 5);
});
