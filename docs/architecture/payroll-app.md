# The Payroll app in the browser

A map of `public/libraries/apps/payroll` (GP-743). How pay is worked out is
[pay rules](pay-rules.md); hours are [timesheets](timesheets.md); the server is
`public/v1/payroll/README.md`. The browser works out no pay: an amount is
always the server's, and one that is not known is said in words, never $0.

## Files

| File | What |
|---|---|
| `core.js` | What every screen is built from; loaded at page start |
| `app.js` | The Payroll and Timesheets apps: header, tabs, routes |
| `runs.js` | Pay runs: the list by date beside the run that is open; also the approver's and the past ones |
| `people.js` | What each person is owed |
| `person.js` | One person's pay and how they are paid, as a panel; the payment made outside a pay run |
| `timesheets.js`, `time-claims.js` | The week and the list of shifts; the end time to decide inside a shift's panel |
| `attention.js` | What waits on a person, and what settles each |
| `export.js` | Files out of Payroll and the template editor |
| `my-pay.js` | A person's own pay, also in the field and sales Earnings tabs |
| `ledger.js`, `dashboard.js` | The earnings list; Payroll's dashboard kinds |
| `payroll.css` | The look, on `--fm-*` tokens |

A screen's file is loaded when it is first shown. Raise `REV` in `core.js` with
every edit of a screen file or `payroll.css`; `core.js` and the files of the
page itself are versioned by the page.

## Screens

A screen is `core.defineView(id, { mount(host, ctx) })`, and the same screen is
the tab, a dashboard tile, a widget beside the assistant and part of another
app. `core.js` "Views" lists what `ctx` offers and what `mount` returns. A
screen never asks where it is: it draws for the room it has, and
`ctx.can(action)` says what this person may do. `ACTIONS` in `core.js` names,
for every control, the permissions and switches it needs and the published
operation it calls. That only hides; the server decides.

Lists are the shared [data grid](data-grid.md). What a row opens is the shared
[side panel](side-panel.md), through `ctx.panel`.

## Data

`core.store(orgId, { branch })` is read once and shared by every open screen.
A screen watches names from `RESOURCES` and is called when one it watches has a
different answer. After a write, `core.perform` shows the wait, says an error
and reads what is watched again. Any `fm:payroll:updated` does the same, so no
screen polls or redraws by itself ([incremental refresh](incremental-refresh.md)).

Pay rules post only when asked, so a screen showing a coming run asks for that
once in five minutes (`core.freshEarnings`).

## Routes

| Key | Value |
|---|---|
| `payrollView` | `upcoming`, `payees`, `timesheets`, `mine`; older links' `history`, `review`, `approvals`, `exports` open in Pay runs, as `settings` does (with `settingsEntity`) |
| `payrollRun` | A pay run's id, or `<schedule id>~<pay date>` before it is drafted |
| `payrollWhy`, `payrollWhyTab` | A payee as `<type>:<id>`, and the part of their page |
| `payrollPeriod` | The days People is about: `2026-12`, `2026-Q4`, `2026`, or `<first day>~<last day>`; left out it is this month |
| `payrollWeek` | The Monday of a week, `YYYY-MM-DD` |
| `payrollPerson` | Whose hours are open: `<user id>` or `<user id>~<day>` |

They are declared in the apps manifest; those with an `about` are places the
assistant can open ([agent navigation](agent-navigation.md)). The Timesheets app
has all but `payrollView`, `payrollRun` and `payrollPeriod`.

## The period People shows

Every total says which days it is of. People has a period (`core.spanOf`, drawn
by `ui.span`; use both for any other screen that needs one), and its columns
name it: *Earned in Dec*, *Paid in Dec*. The figures are the server's
(`payroll.people_pay`, `payroll/people-pay.ts`): earned counts on the day it was
earned for, a correction included, and paid on the pay date. What is owed has no
period, so its column is *Owed now*. Someone is listed when they earned or were
paid something then, are owed something now, or have something to look at. The
totals of what someone was paid, on their page and in My pay, are a year's.

## The assistant

Payroll has no agent and no AI button of its own: the page's one assistant runs
it, through published operations. Everything a control does is one.

- **What to do.** Agents read `payroll.attention` first. The how-tos
  `payroll_run` and `approve_time_sheets` carry the order of the work.
- **What is on screen.** Each screen's `context()` is sent with a message. Its
  `suggest` is a word for the state shown (`draft`, `problems`, `waiting`).
- **Suggested questions** are config library data, `guided_tab_faqs`, most
  specific first: `portal.payroll.<tab>.<suggest>`, `portal.payroll.<tab>`,
  `portal.payroll`. `core.mountView` sends `fm:assistant-context:updated` when
  the word changes.
- **The screen follows.** When an agent runs a payroll write, the server tells
  that person's pages on the event stream (`published.payroll`,
  [realtime](realtime.md)) and the store reads again.

## Settings

`apps/settings/payroll.js` is one page with four places: **Who's paid** (everyone
under their role or type, what each is paid in words, what is missing), **Pay
plans** (plans, pay rules, how groups share), **Pay days** (the calendar, the
schedules, who is paid when, approval) and **Hours** (overtime, forgotten
clock-outs). The header's gear opens it in the shared settings window
(`AppChrome.settingsModal` with `icon`) through `FirstMatePayrollSettings.open`:
the settings are drawn at once and the platform's assistant comes in on the left
as the agentic flow `payroll_settings` (config library `flow_template`, one
conversation per person). `mount` is the page alone, as in an agent's widget;
`open` falls back to it where there is no assistant, no flow, or it fails.
`warm(orgId)` reads the assistant ahead, when the pointer reaches the gear.

- **What it reads.** `payroll.pay_overview` (`payroll/pay-overview.ts`): who is
  paid what, by which plan, on which schedule, what each earned in the last 30
  days and what is missing. `payroll.time_rules` (`payroll/time-rules.ts`): the
  time clock settings a customer may change. The page works out no pay.
- **Someone's pay** is People's Compensation panel (`compensation-panel.js`) with
  `bare`, so the tab in People and this page are one editor. An amount is typed
  where it stands; only what differs from the usual is stored.
- **What a change does** is beside every editor: before and after in words at
  once, then the server's preview. A change that starts today moves nothing
  earned, so the same change is also previewed as of 30 days ago ("Had it been so").
- **The assistant works the page.** `payroll_settings_fill`
  (`payroll/settings-flow.ts`) shows a place, or opens one thing and fills it in,
  unsaved (`fill`). It is offered only where the page's context says
  `settings_fill`. The person saves, or asks it to; then the form closes
  (`settled`). Suggested replies follow what is open: they are the widget's
  `config.suggestions` in the flow template, by place and by kind of editor.
- **A link** names what to open with `settingsEntity`: a place, or
  `pay:<type>:<id>`, `plan:<id>`, `rule:<id>`, `split:<id>`, `schedule:<id>`.

The app's header has no background of its own: header and page are one surface,
so do not give either a colour. Only the list on the left of Pay runs differs.

## What waits on a person

`payroll/attention.ts` publishes `payroll.attention`: one list of what other
readers already know, within the caller's branches. It works out no pay. A
reader that fails is named in `unavailable`, never counted as nothing. The
header's count, the flags on a run, a person's page and the assistant all read it.

What someone is owed is one figure, the server's (`owedCents` in
`payroll/earnings.ts`): everything accrued and not paid, corrections included,
whether or not a pay date takes it. People reads it as `owed` on the dashboard,
a person's page and My pay as `totals.owed_cents`. A voided run keeps its date,
which then pays nobody: what it paid shows on the next one.

A named approver is told by `payroll/approval-notice.ts`, a source of the
platform's attention feed (the top bar and the pinned line in the bell). It is
read from the pay runs, so it goes when they decide or the run is reopened or
voided. The feed has no push and no count on the bell. Someone whose apps do
not include Payroll gets no link, which would open nothing, but what to ask for.
The line never says an amount: it shows on every page, on shared screens.

`payroll.directory` says beforehand who that would be: `users[].opens_payroll`
is true or false for each person who can sign in, and absent for one who
cannot, so cannot approve. It follows the same layers as the person's own
access (`peopleWithApp` in `workforce/access.ts`), read once for everybody.

## Adding things

- **A column.** Declare it in the screen's list for `core.columnsFor(name, …)`,
  then add its id to the view `payroll.<name>` in the config library
  (`collection_view`: `run`, `people`, `timesheets`, `shifts`). A column a view
  does not name is not drawn while that view exists.
- **A kind of problem.** Add the reader and kind in `payroll/attention.ts` with
  its schema and what settles it in the description; its words and icon in
  `core.problem`; what its button does in `attention.js`; a case in
  `tests/payroll-attention.test.ts`.
- **A screen.** A file with `defineView`, its needs in `ACTIONS`, and a line in
  `VIEWS` (`app.js`) when a widget or a link may name it.
- **A widget.** An entry in `platform-widgets/catalog.json` and its view in
  `platform-widgets/payroll-widgets.js`; for a dashboard, a kind in
  `platform-dashboard/pool.json` and `dashboard.js`. Both mount the screen;
  neither draws.
- **A header button.** An item of the slot `payroll.header.end` ([slots](slots.md)).

## Tests

In `public/v1`: `tests/payroll-attention.test.ts`,
`tests/payroll-assistant.test.ts`, `tests/payroll-upcoming-equality.test.ts`
(the fast dashboard read answers what the plain one does),
`tests/payroll-back-pay-payments.test.ts`,
`tests/payroll-held-corrections.test.ts`,
`tests/payroll-off-cycle-reopen.test.ts`,
`tests/payroll-open-earnings-schedule.test.ts`,
`tests/payroll-approval-notice.test.ts`,
`tests/payroll-approver-directory.test.ts`, `tests/payroll-branch-writes.test.ts`,
`tests/config-library-collection-view.test.ts` and `npm run test:payroll`. In
the browser: `tests/payroll-app-browser.test.mjs`,
`tests/payroll-app-people-browser.test.mjs`,
`tests/payroll-widgets-browser.test.mjs` and
`tests/slots-migration-payroll-browser.test.mjs`.
