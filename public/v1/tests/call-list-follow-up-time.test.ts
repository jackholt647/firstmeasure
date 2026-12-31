import assert from "node:assert/strict";
import test from "node:test";
import { nextFollowUpPolicySchedule } from "../work/followups.js";

const settings = (more = {}) => ({ default_time: "09:00", retry_policy: { enabled: true, triggers: ["no_answer"], after_last: "repeat_last", steps: [{ id: "a", label: "Next day", amount: 1, unit: "days" }] }, ...more });
const due = (now: string, zone: string, more = {}) => nextFollowUpPolicySchedule(settings(more), null, "no_answer", new Date(now), zone)?.due_at;

test("the next try is at the company's own time, wherever the server is", () => {
  assert.equal(due("2026-12-31T18:00:00Z", "America/Los_Angeles"), "2027-01-01T17:00:00.000Z");
  assert.equal(due("2026-07-01T18:00:00Z", "America/New_York"), "2026-07-02T13:00:00.000Z");
});

test("in the evening the next day is counted from the company's day, not from UTC's", () => {
  assert.equal(due("2027-01-01T03:00:00Z", "America/Los_Angeles"), "2027-01-01T17:00:00.000Z");
  assert.equal(due("2027-01-01T03:00:00Z", "America/Los_Angeles", { default_time: "" }), "2027-01-01");
});
