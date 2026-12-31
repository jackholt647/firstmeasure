import type { HowToEntry } from "../types.js";

// Availability is one store and one resolver (assignees/availability.ts, docs/architecture/assignee-base.md
// "Availability"), published as assignee-availability and assignees.availability.*; exercised in
// tests/assignee-availability.test.ts.
export const setAvailability: HowToEntry = {
  id: "set_availability",
  title: "Say who is working, set hours, or take people off (days off, holidays, holds)",
  use_when: "Who is on or off on a day; setting working hours; a day off, holiday or hold for a person, a group, a whole type, role, department or everyone; lifting a block; recurring time off",
  keywords: ["availability", "available", "day off", "days off", "time off", "vacation", "holiday", "hold", "block", "unblock", "working hours", "hours", "schedule", "off", "who is working", "team off", "sales team off", "PTO", "out of office"],
  steps: [
    {
      title: "Read who is on and off",
      detail: "platform_read assignee-availability.effective with args { date: \"YYYY-MM-DD\" } (or { from, until }; add assignees [keys] or a target to narrow it). Each row has status on, partial or off, available intervals, and off entries with the reason and the entry_id and target they came from. Answer from this; do not guess from the schedule.",
      refs: { data: ["assignee-availability.effective"], tools: ["platform_read"] }
    },
    {
      title: "Pick the target the user means",
      detail: "Find ids with platform_read assignee-directory.assignees (people organization_user:<id>, groups resource_group:<id>, outside companies organization_connection:<id>, with type_ids, department_ids, branch_ids) and assignee-directory.types (group and company types). Every group of one type (the user names the type) is target { kind: \"group_type\", id: <that type's id> }; \"all salespeople\" { kind: \"role\", id: <role id> }; \"everyone in production\" { kind: \"department\", id }; \"this sales team\" { kind: \"assignee\", id: \"resource_group:<id>\" }; \"everyone\" { kind: \"organization\", id: \"\" }. Several matches: ask which (suggest_replies with the real names). Never invent a type or role.",
      refs: { data: ["assignee-directory.assignees", "assignee-directory.types"], tools: ["platform_read"] }
    },
    {
      title: "Take them off, or set hours",
      detail: "platform_invoke assignees.availability.save. A day off or holiday: { kind: \"block\", target, all_day: true, start_date, end_date, category: \"day_off\" | \"holiday\" | \"hold\" | their word, reason }. Part of one day: { kind: \"block\", target, all_day: false, date, start?, end? } (HH:MM, company time zone; no start: from the day's start; no end: to its end); or all_day: false with from, until (ISO). Weekly hours: { kind: \"weekly_hours\", target, days: { \"1\": [{ start: \"08:00\", end: \"17:00\" }], ... } } (0 Sunday to 6 Saturday; a weekday left out is not worked). One date's hours: { kind: \"day_hours\", target, date, ranges }. Recurring time off: { kind: \"recurring_block\", target, days: [5], starts_on, every_weeks?, start?, end? }. Say back in words who it reaches and when before saving anything wide (a role, a type, a department, everyone).",
      refs: { actions: ["assignees.availability.save"], tools: ["platform_invoke"] }
    },
    {
      title: "Lift a block or drop hours",
      detail: "Find the entry: the off item's entry_id in the effective read, or platform_read assignee-availability.entries. platform_invoke assignees.availability.remove { id }. To make one person work on a day a wider block covers, add { kind: \"day_hours\", target: that person, date, ranges } only if they are not blocked: a block from any target always wins, so lifting it means removing that block (tell the user it reaches everyone it named).",
      refs: { data: ["assignee-availability.entries"], actions: ["assignees.availability.remove"], tools: ["platform_invoke", "platform_read"] }
    }
  ],
  notes: [
    "One person off for a day or a few (\"Ana's sick tomorrow\") is a change to the schedule: the assistant uses its schedule_change with day_off, together with who takes their work over (replan_the_schedule), so it is asked once and undone as one.",
    "The most specific target sets working hours (the person, then their group, type, role, department, branch, organization); any block that reaches someone takes them off. Booking, routing and the roster all read this, so a block stops new bookings and warns on scheduled work, but moves nothing already scheduled.",
    "Changing availability needs schedule management, and a branch-limited scheduler can only change entries that reach their own branches."
  ]
};
