import type { HowToEntry } from "../types.js";

// Problems, drafting, approval and paid are exercised in tests/payroll-attention.test.ts, tests/payroll-api.test.ts and
// tests/payroll-back-pay-payments.test.ts. The screens that show the same: docs/architecture/payroll-app.md.
export const payrollRun: HowToEntry = {
  id: "payroll_run",
  title: "Run payroll: fix problems, draft, approve, export (Gusto, QuickBooks), mark paid, reopen",
  use_when: "The user asks to run, check, fix, approve, export, finish or reopen a pay run, or why somebody's pay is missing, held or different.",
  keywords: ["pay run", "pay day", "payday", "pay people", "problems", "back pay", "unresolved", "held", "clawback", "gusto", "quickbooks", "approve payroll", "mark paid", "export", "csv", "pdf", "reopen", "bills"],
  steps: [
    {
      title: "See which run it is and what is in the way",
      detail: "Read payroll.upcoming (each coming pay date with its schedule, people and amounts), payroll.batches for one already drafted, payroll.configuration for approval_required, and payroll.attention for everything that needs a person. ui_context names the run, when one is open on screen. A kind in attention's `unavailable` could not be read: say so. Projected amounts are forecasts, not what will be paid.",
      refs: { data: ["payroll.upcoming", "payroll.batches", "payroll.configuration", "payroll.attention"] }
    },
    {
      title: "Get the hours decided, when the run pays hours",
      detail: "Asked only to draft a run: go straight to drafting it. Open problems never hold a draft back: it can be worked out again once they are settled. Hourly pay counts only approved shifts. When attention lists `end_time` or `shifts` for days this run pays, settle those first (how-to approve_time_sheets). Do not approve hours only to make a run bigger: if the user did not ask for it, say how many shifts wait and for whom.",
      refs: { actions: ["payroll.timesheets.approveWaiting", "payroll.timesheet.clockOutDecide"] }
    },
    {
      title: "Fix what could not be worked out",
      detail: "For `unresolved`, the reason says what is missing, usually a rate. Ask the user for it; never make one up. Set it as in the how-to change_someones_pay. For `no_schedule` and `reimbursement`, choose the pay schedule in the same setup (`schedules`), or for everyone with payroll.payDefault.save. For `finalized`, the assignee needs a rule for committed labor. Then run payroll.earnings.refresh and read payroll.attention again: what is gone is fixed.",
      refs: { data: ["payroll.pay_setup", "payroll.attention"], actions: ["payroll.paySetup.save", "payroll.payDefault.save", "payroll.earnings.refresh"] }
    },
    {
      title: "Decide held corrections and back pay",
      detail: "A `held` item goes from before_cents to after_cents: tell the user both amounts and why, then payroll.projection.accrue accepts it or payroll.correction.decline refuses it. `back_pay` was asked to be paid outside a pay run: once the user says it was paid, record it with payroll.offCycle.record, giving its id as entry_id with its kind and its whole amount. A payment for it is refused a second time. These are the user's decisions: ask when they have not said.",
      refs: { actions: ["payroll.projection.accrue", "payroll.correction.decline", "payroll.offCycle.record"] }
    },
    {
      title: "Draft the run",
      detail: "Asked to draft, draft at once, without asking about problems first; afterwards name only what is open for people and earnings this run pays (its schedule), not other people's hours or pay. payroll.batch.create with the schedule_id and pay_date of the upcoming row. It works out earnings first; read out who is in `earnings_refresh.unresolved` instead of leaving them out silently. If a draft exists already and something it pays has changed since, use payroll.batch.action reopen, which works it out afresh. Salary builds up day by day and hours count once approved, so a run drafted before its period ends is still short of the last days: say so. Someone who worked is not in it? Read payroll.projected_earnings with target.id \"organization_user:<id>\": hours of a week that has not ended are there with the day they count as earned (`expected_on`), and a run whose period has that day takes them once the week is over: tell the user that, not that the hours are outside the run. Then give the user the total, the number of people and anyone whose pay differs a lot from their last run (payroll.batches with limit 5 has what each person is paid in this one and the ones before; payroll.batch has the earnings behind one run, to explain a difference).",
      refs: { data: ["payroll.batches", "payroll.batch", "payroll.projected_earnings"], actions: ["payroll.batch.create", "payroll.batch.action"] }
    },
    {
      title: "Get it approved",
      detail: "Only when the user asked to approve or submit it: a request to draft or make a run, an extra one included, ends at the draft, with approving offered as the next step. When approval_required is on: payroll.batch.action submit_approval with approvers [{user_id}], then approve for the user if they are one of them, then finalize once everyone has approved. A named approver who does not manage payroll reads payroll.my_approvals and answers with payroll.batch.decide. Nobody can approve for somebody else: say who it still waits for. After finalize the screen says Approved although the stored `status` stays draft: call it approved, never a draft.",
      refs: { data: ["payroll.my_approvals"], actions: ["payroll.batch.action", "payroll.batch.decide"] }
    },
    {
      title: "Hand it over and mark it paid",
      detail: "FirstMate moves no money. Make the file their provider takes with payroll.artifact.generate (payroll.exports.catalog lists them) and give the link. Once the user says it is submitted there, payroll.batch.action run (the run shows Submitted); once they say people were paid, payroll.batch.action paid. One person at a time is payroll.batch.item.update with a payment_reference such as a check number. Never mark anyone paid because a date has passed. Bills paid in payables: payroll.bills.reconcile.",
      refs: { actions: ["payroll.artifact.generate", "payroll.exports.catalog", "payroll.batch.action", "payroll.batch.item.update", "payroll.bills.reconcile"] }
    },
    {
      title: "Say what was done and show it",
      detail: "Name what you fixed, what is left and what it needs. The Payroll screen updates by itself. To take them there: platform_navigate to app portal.payroll with the place of the run or person, as listed in ui_context.navigation.",
      refs: { tools: ["assistant.platform_navigate"] }
    }
  ],
  notes: [
    "Never type in an amount for hours, a commission or a piece rate: fix the hours, the rate or the rule and refresh. payroll.ledger.post is for a one-off bonus, deduction or reimbursement.",
    "An amount that is not known is \"not worked out yet\", never $0.",
    "A paid run is not changed. What was wrong in it comes in the next run as a correction."
  ]
};
