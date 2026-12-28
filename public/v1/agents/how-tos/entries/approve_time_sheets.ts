import type { HowToEntry } from "../types.js";

// Exercised in tests/payroll-assistant.test.ts; the rule for what waits is docs/architecture/timesheets.md.
export const approveTimeSheets: HowToEntry = {
  id: "approve_time_sheets",
  title: "Approve a week of time sheets, keeping back the shifts that need a look",
  use_when: "The user asks to approve hours, shifts or time sheets, asks who is waiting for approval, or wants a shift or a forgotten clock-out put right.",
  keywords: ["timesheets", "hours", "shifts", "clock out", "forgot to clock out", "overtime", "waiting for approval", "crew hours", "week"],
  steps: [
    {
      title: "Read the week",
      detail: "Weeks run Monday to Sunday. When Timesheets is open, ui_context has the week on screen. Read payroll.timesheets with from and through: each shift has its person, times, worked and break time, approval_status, clock_out_review and revision. payroll.attention gives the same per person for last week and this week (`shifts`, `end_time`).",
      refs: { data: ["payroll.timesheets", "payroll.attention"] }
    },
    {
      title: "Settle forgotten clock-outs",
      detail: "A shift whose clock_out_review.status is open has no agreed end time and cannot be approved. payroll.timesheet.clockOutDecide with approve takes the time the person claimed, or the clocked_out_at the user gives; reject keeps the recorded one and needs a note. With no claim and no time from the user, ask: never guess when someone stopped.",
      refs: { actions: ["payroll.timesheet.clockOutDecide"] }
    },
    {
      title: "Look for what is odd",
      detail: "Before approving a whole week, name the shifts longer than 12 hours, very short ones, overlapping ones, long ones with no break and ones clocked far from the job (say miles where the company uses miles). Times are stored in UTC: say them in the time zone of the shift. If the user said to approve everything, go on and mention them; if they asked what looks wrong, stop here and tell them."
    },
    {
      title: "Approve in one go",
      detail: "payroll.timesheets.approveWaiting. Leave from and through out for everything payroll.attention lists; name days only when the user did. user_ids limits it to some people, except_ids keeps shifts back and max_hours keeps back anything longer (\"everyone except shifts over 12 hours\" is max_hours 12). It answers with `approved_count` and every shift `left` with the reason, and `still_waiting_other_days` when the same people have more waiting on other days: say all three, and never that everything is approved when some are left. One shift is payroll.timesheet.approve with its revision.",
      refs: { actions: ["payroll.timesheets.approveWaiting", "payroll.timesheet.approve"] }
    },
    {
      title: "Correct or refuse single shifts",
      detail: "payroll.timesheet.correct changes the times, break or project, with a manager_note saying why; the original punches stay on record. payroll.timesheet.reject refuses a shift so it is not paid. Both need the shift's current revision: read it again after a conflict.",
      refs: { actions: ["payroll.timesheet.correct", "payroll.timesheet.reject"] }
    },
    {
      title: "Bring pay up to date",
      detail: "For someone who manages payroll, payroll.earnings.refresh works out the pay for the approved hours, and payroll.timesheet_pay says what each person's hours are worth. Without that permission leave it: drafting the pay run does it.",
      refs: { data: ["payroll.timesheet_pay"], actions: ["payroll.earnings.refresh"] }
    }
  ],
  notes: [
    "Someone asking about their own hours uses payroll.my_timesheets, and payroll.timesheets.claimStop for their own forgotten clock-out. Nobody approves through those.",
    "Approvers see and approve only the people in their own branches unless they may manage all of them."
  ]
};
