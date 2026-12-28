import type { HowToEntry } from "../types.js";

// Saving, previewing and effective dates are exercised in tests/pay-rules.test.ts.
export const changeSomeonesPay: HowToEntry = {
  id: "change_someones_pay",
  title: "Give someone a raise, set a missing pay rate or change how they are paid",
  use_when: "The user asks to raise, set or change what one person is paid (an hourly rate, a salary, a commission percentage), from today, a past or a coming date, or a pay rate is missing.",
  keywords: ["raise", "pay rate", "hourly rate", "salary", "wage", "missing rate", "new hire pay", "per hour", "pay cut", "commission rate"],
  steps: [
    {
      title: "Find the person and what they are paid now",
      detail: "When someone is open on screen ui_context names them; otherwise find them by name in payroll.directory (`users`; `resource_groups` and `connections` for groups and outside companies). Then read payroll.pay_setup with target.id \"organization_user:<their id>\". `effective` lists each rule that pays them today with its `params` (amounts in cents: rate_cents 2300 is 23.00 an hour), `entries` is their own setup and `revision` its revision. A parameter that is missing from `params` is what an `unresolved` problem asks for; payroll.pay_rules names every parameter of a rule.",
      refs: { data: ["payroll.directory", "payroll.pay_setup", "payroll.pay_rules"] }
    },
    {
      title: "Save the change from its date",
      detail: "Call payroll.paySetup.save with the payee, expected_revision and `entries` = every entry they have now, unchanged and without entered_at, entered_by and entered_by_name, plus one new entry: { kind: \"override\", rule_id, params: { <the parameter>: <the new amount> }, effective_from: \"YYYY-MM-DD\" }. Keep the older entry: earnings before the date keep the old amount. Leave `schedules` and `distribution` out. The new amount and its date must be the user's: ask for whichever is missing. When the date is in the past, call payroll.paySetup.preview first with the same input and say what would change before saving.",
      refs: { actions: ["payroll.paySetup.preview", "payroll.paySetup.save"] }
    },
    {
      title: "Bring what they earned up to date",
      detail: "Run payroll.earnings.refresh with payees [the payee], then say the old and new amount and from when. A rate that was missing is settled when payroll.attention no longer lists the person.",
      refs: { data: ["payroll.attention"], actions: ["payroll.earnings.refresh"] }
    }
  ],
  notes: [
    "Never type in an amount for hours already worked: change the rate and refresh.",
    "A raise for everyone with a role is payroll.payDefault.save for that role; someone with a rate of their own keeps theirs."
  ]
};
