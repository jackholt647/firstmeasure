# Timesheets

Seeing everyone's shifts, approving them, and knowing what approved hours are
worth. One screen, one set of routes and published operations, and three ways
an organization can have it. Which one is only switches and app experience;
nothing checks a configuration or a plan.

The data is the time clock ([pay rules, Time clock](pay-rules.md#time-clock));
the pay is the pay engine ([pay rules](pay-rules.md)). Timesheets computes no
pay of its own.

## The three setups

| Setup | Switches | Where the screen is |
|---|---|---|
| Timesheets only | `apps.timesheets` (needs `crew.time_clock`), optionally `timesheets.hours_pay`; `apps.payroll` off | The **Timesheets** portal tab (`portal.timesheets`) |
| Payroll with Timesheets inside | `apps.payroll` on, `apps.timesheets` off | Payroll's *Timesheets* sub-tab |
| Side by side | `apps.payroll` and `apps.timesheets` on | The Timesheets tab; Payroll hides its sub-tab |

- `apps.timesheets` (app, Field & Workforce) is the Timesheets app. Its
  registry entry is `portal.timesheets`; who sees it is app experience like
  any other app ([app experience](app-experience.md)).
- `timesheets.hours_pay` ("Pay for Hours", a feature under `apps.timesheets`)
  lets Timesheets show and settle what hours are owed when Payroll is not the
  one paying them.
- Who may clock stays Today's `time_clock` option. Who may manage everyone's
  shifts stays `manage_payroll` or `manage_company_settings`.

Both portal tabs mount the same screen, `public/libraries/apps/payroll/timesheets.js`
([the Payroll app](payroll-app.md)); `portal.timesheets` is registered in
`app.js` beside it. It shows a week: people down the side and days across, or
the shifts as a list. A day opens its shifts in the
[side panel](side-panel.md), where they are approved, corrected, rejected or
given an end time. Someone with only the time clock gets their own weeks.

- `payrollWeek` is the week shown, by its Monday; `payrollPerson` is whose hours
  are open, `<user id>` or `<user id>~<day>`. Both apps have both keys.
- The view `payroll.timesheets` of the config library (`collection_view`)
  chooses the layout it starts in (`default_layout`, `week` or `list`), the
  week's columns and the sort; `payroll.shifts` the list's columns
  ([data grid](data-grid.md#views-are-data)).

A shift waits whatever its `approval_status` is called: `pending`, or any state
other than `approved` and `rejected` that another part of the time clock adds.
One with an open end time is decided on its own and never approved in bulk.
`payroll.timesheets.approveWaiting` approves every waiting shift in some days in
one go, for everyone or `user_ids`, keeping back `except_ids` and any shift
longer than `max_hours`, and answers with each shift it left and why.
Correcting a shift never approves it: it waits again. `payroll.attention` counts
the same shifts per person for last week and this week.

## Gates

Operations that only manage shifts or read pay accept either switch. The
alternatives are written as one capability string with `|`
(`payroll/capability-gates.ts`), which `can()` and `isCapabilityEnabled` read
as "any one of these":

- `TIMESHEETS_CAPABILITY` = `apps.payroll|apps.timesheets`: the timesheet
  list, correct, approve and reject; the published time clock collections.
- `PAY_CAPABILITY` = `apps.payroll|timesheets.hours_pay`: earnings and their
  refresh, pay setups and rules (so People › Compensation can set a rate),
  `timesheet_pay`, payments made outside a pay run, pay schedules and the
  organization's pay default.

Everything else in Payroll (pay runs, approvals, exports, payables) still needs
`apps.payroll`. Which kinds of pay Payroll offers (commission and piece rate are
switches) is in [pay rules, Kinds of pay offered](pay-rules.md#kinds-of-pay-offered).

## What hours are worth

The `timesheet_pay` export of the payroll provider (`timesheetPay` in
`payroll/timesheets.ts`) reads, per person and for a range of worked days,
what the pay engine already posted for hours (rules with earning kind
`hourly`, such as the sample `hourly_time_clock`):

- `earned_cents`: accrued hourly earnings for days in the range.
- `owed_cents`: what is still open on them, plus what sits in a pay run that
  is not paid yet; never below zero.
- `paid_cents`, `last_paid_on`: payments made against them.
- `worked_out`: whether any hourly rule has worked this person out at all.
  When nothing has, the screen says "Not worked out", never $0.
- `unresolved`: earnings a rule could not work out (a missing rate), shown as
  such.

Approving a shift posts nothing. The screen asks for a refresh of the people
it shows (`payroll.earnings.refresh`) when it opens and after approving,
correcting or rejecting, and then reads again. A corrected shift goes back to
pending, so its hours are not owed until approved again.

**How often hours are paid.** An earning is only posted into a pay period. An
organization that never set Payroll up has no pay schedule, so when Timesheets
pays hours itself and none is chosen it shows a choice (weekly, every two
weeks, twice a month, monthly). That creates a schedule with
`payroll.schedule.create` and adds it, for earning kind `hourly`, to the
organization's pay default with `payroll.payDefault.save`. Nothing else is
created.

**Mark paid.** When Timesheets pays hours itself (Pay for Hours on and no pay
runs), *Mark paid* records what is owed as a payment made outside a pay run of
kind `hourly` (`payroll.offCycle.record`), the same record Payroll keeps,
after a refresh and a re-read; if the amount moved, it stops and says so.
With Payroll's pay runs on, hours are paid in pay runs and the screen only
shows what is owed and links there.

## Forgotten clock-outs

A shift not clocked out on time is settled in its own panel (the view
`time-claims`, `apps/payroll/time-claims.js`), and cannot be approved until it
is; its `approval_status` is `clock_out_review`. Rows carry `overnight`,
`days_open`, `far_from_job` and `clock_out_review`. A person says when they
stopped on their own shift with `payroll.timesheets.claimStop`; whoever approves
decides with `payroll.timesheet.clockOutDecide`. The rules, settings and
record are in [time clock edge cases](time-clock-edge-cases.md).

## Extending

Another library adds to the Timesheets view without editing it, through
`window.FirstMatePayrollTimesheets.extend({ rowActions, views })` (defined in
`apps/payroll/core.js`):

- `rowActions(shift, { all })` returns buttons for a shift's actions:
  `[{ id, label, icon, tooltip, run(shift, { orgId, anchor, showView }) }]`.
  They show for anyone a library gives an action to, not only managers. `showView(viewId, params)` switches to a view and hands it `params`
  (say `{ shiftId }`).
- `views` are layouts beside the week and the list:
  `{ id, label, icon, available({ all }), mount(host, data) }` returning
  `{ update(data), destroy() }`, with `data` =
  `{ orgId, from, through, person, shifts, params }`. `available` (optional) is
  asked on every redraw; false leaves the view out.
  The view's host is kept across redraws, so what it draws survives them and
  gets `update()`. `FirstMatePayrollTimesheets.refresh()` redraws an open view
  when something `available` reads has loaded.

Extending is not a way to change who may see or do something: a library's
action is checked on the server like any other.

## My timesheets (crew)

`portal.crew_timesheets` is the signed-in person's own view, registered by
`apps/crew/app.js` (`mountCrewTimesheets`) and built for a phone: a clock card
(clock in and out, start and end a break, "On the clock since 7:02", "On
break") using the same `CrewAPI.me.clock` calls as Today, a short card about
the person (hours this week, shifts waiting for approval or sent back), and
their shifts by week with in and out times, breaks (read from the shift's
events), hours, approved / needs approval / rejected, and the manager's note.
History is `GET /timesheets/me` (`PayrollAPI.timesheets.mine`), which needs
only `crew.time_clock` and Today's time clock, not Payroll. It shows no pay; a
*My pay* button appears only for someone who also has self-service earnings.

Nobody turns it on: its registry entry has `default_visible_with: { app:
"portal.crew_overview", option: "time_clock" }`, so on every device where no
role or person decides it, it is shown exactly when Today is shown with its
time clock on ([app experience](app-experience.md)). A role or the person can
still hide it like any app.

Other libraries add buttons to a shift with
`window.FirstMateCrewTimesheets.extend({ rowActions(shift) })` returning
`[{ id, label, icon, run(shift, { orgId, anchor }) }]` (say, a journey map of
that shift). It only ever holds the person's own shifts.

## Tests

`public/v1/tests/pay-kinds.test.ts` covers the commission and piece-rate
switches. `public/v1/tests/timesheets-app.test.ts` runs the Timesheets-only setup end to
end (list, rate, schedule, approve, mark paid, a correction, an unresolved
rate, and each gate closing). `tests/payroll-assistant.test.ts` covers approving a week in one go and
saying when you stopped; `tests/payroll-app-browser.test.mjs` the screen. Run them with `tests/app-experience.test.ts` (its *My timesheets* test covers
who sees the crew view), `tests/access-gates.test.ts`, `tests/pay-rules.test.ts` and
`tests/pay-sources.test.ts` for changes here.
