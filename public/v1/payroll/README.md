# Payroll API v1

The payroll domain is the durable source of truth for how people are paid (pay
rules, pay plans and each payee's pay setup), what they have earned, pay-cycle
configuration, clawbacks, pay runs, and per-payee payment history. It remains
separate from project payment collection.

Earnings are derived: pay rules read published data and a refresh posts only
the difference to the ledger. Read
[pay rules](../../../docs/architecture/pay-rules.md) before changing how anyone
is paid. There are no commission rules on scope templates and no project payee
roles. The browser app is [the Payroll app](../../../docs/architecture/payroll-app.md).

## Model

- A **schedule** is a top-level payroll group. Two schedules that happen to pay
  on the same date remain separate. Hourly, salary, piece-rate, and commission
  entries assigned to the same schedule remain together as subgroups.
- Which schedule pays someone is a **schedule choice** on their pay setup or on
  a pay default (the organization, a kind of assignee, a worker classification,
  a role, a type of group or company). Choices are dated and may name one kind
  of earning; the highest layer that says wins and the exact kind beats the
  catch-all. `resolvePaySchedule` is the one answer. There are no policies.
- A **payee** is any assignee: a user, a group of users paid as one, or an
  outside company. Who is paid for a role on a project is an assignee custom
  field on the project.
- The **ledger** stores signed projected or accrued entries. Accrued entries are
  immutable. Corrections append new entries; a reduction is a negative
  adjustment or clawback.
- A **batch** (a *pay run* on screen) snapshots accrued entries eligible for
  one schedule occurrence. Each payee can be marked run or paid independently.
  Batch history is durable. When the organization's payroll setting
  `approval_required` is on (the default; `GET|PUT .../settings`,
  `payroll.settings.save`) a run is approved by named approvers and made final
  before it is marked run or paid; with it off a run goes draft, run, paid. A
  pay date that already has a run shows that run in the upcoming preview, and
  newer earnings go to later runs. A voided run still holds its date (one run
  per schedule and date), so the date pays nobody and what it paid is on the
  next one. `owed` beside the preview is what each payee is owed in all: every
  accrued cent not paid, corrections included, the same as their earnings.
- Reimbursements are paid in full: deductions come off earnings only.
- A **payment made outside a pay run** is a negative accrued entry of the kind
  it paid (`off-cycle.ts`); the next run takes it off, in full up to what that
  run pays, before any clawback. With `entry_id` it settles back pay that was
  asked to be paid outside a run, once. See
  [pay rules](../../../docs/architecture/pay-rules.md#payments-made-outside-a-pay-run).

Employee and subcontractor items share a batch only when they share the exact
schedule ID, but API responses always keep them in separate sections.

## Paid with payroll or through payables

`payables.ts`. The ledger is the one record of what is owed. Outside companies,
and independent contractors whose payment terms are net days, are paid
through payables; everyone else with payroll (People's existing settings;
nothing new is stored on people). A pay run keeps the answer on each item
(`metadata.paid_through`, `payment_terms`, `due_date`). When the run is submitted,
each payables item becomes a bill: a payable of kind `contractor_payroll` with a
fixed id (`payment_payable_payroll_<run>_<item>`) that lists the ledger entries
it pays. Paying the bill wherever payables are paid (`createDisbursement`) marks
the item paid once (`recordBillPaid`, `metadata.settlement`); marking the item
paid here records the payment against the bill once. Marking a run paid pays
payroll payees and enters the bills; reopening or voiding removes unpaid
bills, and is refused once a bill has a payment. `payroll.bills` lists bills;
`payroll.bills.reconcile` finishes a payment payables recorded that a run does
not show yet. A reimbursement whose own payable is paid in payables is never
paid by a run as well: unused, its entry is voided; already in an unpaid run,
the run is held until reopened without it
([details](../../../docs/architecture/pay-rules.md#reimbursements-paid-in-payables)). See
[pay rules](../../../docs/architecture/pay-rules.md#paid-with-payroll-or-through-payables).

## Recognition and delay

`timing_basis: worked` recognizes each earning from `worked_at`.
`timing_basis: completed` recognizes it from `completed_at`, allowing all work
on a multi-day job to follow the completion period. Schedule delays are applied
after recognition and support both whole pay periods and calendar days.
Cutoffs are calculated at the end of the configured IANA-timezone calendar day.

## Clawbacks

Clawbacks are negative accrued ledger entries. For every check:

```text
maximum deduction = positive gross * clawback_cap_percent
applied deduction = min(outstanding clawback, maximum deduction, gross)
```

Any remainder stays open for a later batch. Payroll never creates a negative
check or initiates a bank debit.

## Main routes

Configuration:

- `GET|POST /v1/payroll/organizations/:orgId/schedules`
- `GET|PATCH|DELETE /v1/payroll/organizations/:orgId/schedules/:scheduleId`

Schedule choices, pay rules, plans, setups and defaults have no HTTP routes of
their own: they are published data and actions (`payroll.pay_setup`,
`payroll.pay_default`, `payroll.paySetup.save`, `payroll.payDefault.save`,
`payroll.paySchedule.resolve`), reached in the browser through `PayrollAPI.pay`.

Projects and earnings:

- `GET /v1/payroll/organizations/:orgId/earnings/me`
- `GET /v1/payroll/organizations/:orgId/earnings/payees/:payeeType/:payeeId`
- `GET /v1/payroll/organizations/:orgId/earnings?payee=organization_user:user_1&payee=organization_user:user_2`
- `GET|POST /v1/payroll/organizations/:orgId/ledger`
- `POST /v1/payroll/organizations/:orgId/projections`
- `POST /v1/payroll/organizations/:orgId/projections/:entryId/accrue`
- `POST /v1/payroll/organizations/:orgId/ledger/:entryId/reverse`

Payroll operations:

- `GET|POST /v1/payroll/organizations/:orgId/off-cycle-payments`, `DELETE .../off-cycle-payments/:entryId`
- `GET /v1/payroll/organizations/:orgId/approvals/me`, `POST .../batches/:batchId/decision` (a named approver; no payroll permission needed)
- `GET /v1/payroll/organizations/:orgId/timesheets/me` (Today's time clock option in the person's app experience only)
- `GET /v1/payroll/organizations/:orgId/dashboard`
- `GET /v1/payroll/organizations/:orgId/upcoming`
- `GET|POST /v1/payroll/organizations/:orgId/batches`
- `PATCH /v1/payroll/organizations/:orgId/batches/:batchId/items/:itemId`
- `POST /v1/payroll/organizations/:orgId/batches/:batchId/actions`

## Reusable earnings views

`earnings/me` is the safe self-service route. It derives the organization user
from the authenticated session and never accepts an alternate payee. It is
available to field-only users without granting access to payroll runs,
schedules, or anyone else's compensation.

The single- and multi-payee earnings routes retain the normal
`manage_payroll|manage_company_settings` boundary. They use the same report
shape as `earnings/me`, so Crew, sales, and future role-specific apps can render
the data differently without creating new payroll calculations. Reports
include projected, accrued, in-payroll, owed, and paid totals; project groups;
sanitized ledger details; and the caller's payment history. `project_id`,
`from`, `through`, `include_projected`, `entry_limit`, and `payment_limit` are
supported filters.

The browser library exposes the contract as:

```js
PayrollAPI.earnings.me(orgId, options);
PayrollAPI.earnings.forPayee(orgId, payeeType, payeeId, options);
PayrollAPI.earnings.list(orgId, [{ type: 'organization_user', id: userId }], options);
```

## Pay run files

`exports.ts`, `export-templates.ts`. The platform does not move money; a pay
run is copied out to the company's payroll or accounting software with an
export template. The built-in templates, CSV unless noted:

| Type | What |
|---|---|
| `pay_run_summary` | Everyone: employees, contractors paid with payroll, then bills; earnings by kind, reimbursements, already paid outside a run, clawbacks or corrections, amount to pay; section and run totals. Also PDF. |
| `gusto_employees` | One row per employee: Last Name, First Name, Email, an amount column per kind, Reimbursement, deductions, Total To Pay, dates, note. |
| `gusto_contractors` | One row per contractor paid with payroll: Wage, Reimbursement, Total. |
| `quickbooks_payroll` | One row per employee and pay item (Hourly pay, Salary, Piece rate, Commission, Bonus or adjustment, Reimbursement, deductions as negative amounts). |
| `quickbooks_bills` | Payees paid through payables as bills: one line per vendor and category (Subcontractor payments, Reimbursements), due on their payment terms. |

The column headers follow each product's import vocabulary; check the column
mapping on the first import. A company duplicates a built-in template and
changes who is in the file, rows, columns (header and source from the
published catalog), order and formatting; its templates are stored in the
payroll store with a revision (`payroll.exportTemplate.save`, `.archive`,
`.preview`, data `payroll.export_templates`) and used with
`POST .../artifacts` or `payroll.artifact.generate` and `template_id`. A file
records the template and revision that made it. A viewer limited to some
branches exports only those branches' payees. Reports for dates (`earnings_ledger`,
`commissions`, `reimbursements` and a company's own, one row per earning or
reimbursement) are templates too, made with `from` and `through` instead of a
pay run; every template, built in or not, makes a CSV and a PDF. See
[export templates](../../../docs/architecture/pay-rules.md#export-templates).

## What waits on a person

`attention.ts`, published as `payroll.attention`: earnings that could not be
worked out, open end times, shifts waiting for approval, held corrections, back
pay, finalized work that earned nothing, money on no schedule and bills paid
but not settled, in one list. It calls the readers that already know each and
adds no calculation; a reader that fails is listed in `unavailable`.

## Branch scope

`payee-scope.ts`. With several branches, payee lists (upcoming, runs, ledger,
timesheets, review, off-cycle payments, finalized work, projected totals) leave
out payees of branches the viewer cannot see, and take `branch_ids`
(`mine`, `region`, `all` or ids) like the People lists. Writes about one payee
need the payee in a branch the viewer manages; drafting, asking for approval,
making final, running, paying, reopening or voiding a whole run needs every
payee in it to be. Drafting and reopening ask that of everyone the run would
pay, while it is worked out (`mayPay` in `service.ts`), so earnings named by id
and what came due since are covered; the refusal keeps nothing. HTTP and the
published actions refuse alike (`branch_scope_denied`). A made file is listed
and opened only for someone who sees every branch it was made for. An approval
decision is not branch-scoped: the approver is named on the run.

## Audit and idempotency invariants

- A ledger entry's identity is its source event, trigger and payee. An earning
  from a pay rule uses `pay_rule:<rule>:<record or period>:<line>` as its source,
  so a rule's entries for one earning can always be summed and compared.
- Projected entries may transition to accrued. Accrued entries cannot be edited.
- Draft/run batches reserve their ledger allocations. Voiding an unpaid batch
  releases them; paid items require later correcting entries.
- Schedules, pay rules, pay plans, pay setups and pay defaults use revisions to
  prevent lost updates.
