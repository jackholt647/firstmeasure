# The Financials app

One app at two sizes: the company (`portal.financials`) and one project (`project.money`). Same record list, same
panels, same forms, same server figures. The project tab is the company app with a project in its scope.

FirstMate runs **job money**. QuickBooks stays the accounting books: no general ledger, bank feed, 1099 or tax filing
here ([quickbooks.md](quickbooks.md)). Payments rules are [payments.md](payments.md).

## Screens

| Screen | Company | Project |
|---|---|---|
| `overview` | Five figures, Needs attention, cash chart | none |
| `list` with direction `in` | Money in | the one list, filtered All / In / Out |
| `list` with direction `out` | Money out | same |
| `jobs` | Jobs: profit per project | none |
| `profit` | none | the rail: profit, collected, materials, labor, commission, receipts drop |
| `record` | the panel a row opens | same |
| `new` | the forms behind + New | same |
| `attention`, `export`, `settings` | header | header menu |

Simple first: a view, a figure, a menu item or a mark for something the company does not use is not drawn
(`used` in the summary: `payouts`, `disputes`, `bills`, `receipts`, `recurring`, `retainage`, `credits`, `quickbooks`,
`autopay`, `tax`, `payments_ready`, `financing`).

## One record

Everything money does is a **record**, one shape, from one read (`financials/records.ts`):

```
{ id: "invoice:inv_1", type, direction: "in"|"out", title, number,
  party: { name, contact_id?, vendor_id? } | null, project: { id, title, address } | null, branch_id,
  date, due_date, days_late,                      // YYYY-MM-DD; days_late 0 unless open and past due
  state,                                          // see below; words and colours are the browser's
  amount_cents, open_cents, currency,             // open_cents: still owed on it (in) or to pay (out)
  method, method_detail, category, memo, files,   // method_detail: "#1044", "Visa ending in 1111"; files: count
  payout_id?, invoice_ids?, parent_id?,
  quickbooks: { state: "sent"|"waiting"|"failed", message, url } | null,   // null: not connected or never goes
  can: ["remind", "record_payment", ...],         // what its state allows; permission is checked apart
  next: "remind" }                                // the one of `can` it waits for now, or ""
```

| type | is | states |
|---|---|---|
| `invoice` | a customer invoice | `draft` `due` `partial` `overdue` `paid` `void` |
| `scheduled` | a payment-schedule amount not invoiced yet | `upcoming` `ready` `overdue` |
| `payment` | money received | `pending` `received` `cleared` `refunded` `part_refunded` `failed` `void` |
| `refund` | money given back | `pending` `done` `failed` |
| `credit` | a credit or a write-off on an invoice or project | `applied` `open` `void` |
| `payout` | processor money to the bank | `on_the_way` `arrived` `failed` |
| `dispute` | a customer disputed a card payment | `needs_response` `open` `won` `lost` |
| `bill` | owed to a vendor (payable) | `open` `partial` `overdue` `paid` `void` |
| `expense` | a cost paid | `planned` `paid` `void` |
| `receipt` | an uploaded receipt | `reading` `review` `applied` `void` |
| `financing` | a customer's loan with a lender; never an amount ([below](#a-customers-loan)) | `opened` `submitted` `funded` `check` `paid` `void` |

A type's `can` words are the actions of the same name (`record.<action>` below). The words `open`, `money in`, `owed`
mean one thing each: owed = `open_cents` of records in state due, partial or overdue.

`next` is what a row and "Due next" offer as their button: a draft is sent, an invoice due today or late reminded (not again
on the day of a reminder: `reminded_on`, a bell beside the state), a
receipt read and not accepted reviewed. A paid invoice still has `send` in `can` and no `next`. Only a check or bank
transfer recorded by hand is marked cleared, and undone (`unclear`), or sent back by its bank (`bounce`: `payments/:id/void`
with the reason `returned`, so what it paid is owed again and its history says so). What the processor charged it also clears and refunds.
`move` puts a received payment on another project (`payments/corrections.ts`): what it paid is owed again, and there it
pays what is due next. A refunded, disputed or QuickBooks payment stays.

Someone who asks to be paid back for a receipt (`crew.reimbursements`) is decided on that receipt: `reimburse_approve`
(on the next pay run, or now), `reimburse_ask` (say what is missing) and `reimburse_decline` (give a reason). A person decides it: there is no
published action, and the assistant shows the receipt instead.

**Reads** (all `/v1/financials/organizations/:orgId/…`, access `view_financials`; branch scope applied on the server):

- `GET records?project_id&direction&types&states&stage&party&category&from&through&date_field=date|due&q&sort=date|due|amount|open|name&dir&limit&cursor&branch_id&format=csv`
  (`stage=to_invoice`: scheduled amounts that can be billed now and invoices not sent yet, one list of what to invoice)
  → `{ records, next_cursor, count, totals: { amount_cents, open_cents }, counts: { <state or type>: n } }`
- `GET records/:id` → `{ record, lines, allocations, history, files, links }`. What it is made of is
  `lines` `{ id, label, note, quantity, unit_cents, amount_cents, kind }`; `allocations` what paid it or what it paid,
  `{ record_id, title, date, amount_cents, state }`; `history` `{ at, kind, by, note }`; `files` `{ id, name, url,
  content_type }`; `links` related records, as list rows.
- `GET summary?project_id&from&through&today&branch_id` → `{ figures, used, currency, settings }`.
  Company `figures`: `owed_cents overdue_cents to_pay_cents to_pay_overdue_cents cash_cents cash_projected_cents
  cash_projected_on cash_unknown profit_cents open_jobs_profit_cents open_jobs_without_costs open_jobs_unpriced open_jobs_so_far collected_cents spent_cents`. Project `figures`: `contract_cents collected_cents
  owed_cents overdue_cents invoiced_cents to_invoice_cents retained_cents credited_cents cost_cents cost_to_date_cents
  profit_cents profit_to_date_cents margin unpriced: [{ key, label }] so_far finished
  costs: [{ key, label, planned_cents, actual_cents, records, record_id }] next_due`. `records` is how many bills, receipts and
  expenses are behind a cost, `record_id` which when it is one.
- `GET attention?project_id` → `{ total, counts, items: [{ id, kind, title, count, amount_cents, record_id, project, party, due_date, act }] }`
  kinds: `overdue` `ready_to_invoice` `receipt_review` `bill_due` `dispute` `payment_failed`
  `invoice_draft` (a draft from an earlier day that no loan already asks for) `financing_funded` `financing_check` `reimbursement` `payment_unmatched` `quickbooks` `production_hold` `payments_setup`. One reader each; a reader that fails is named in `unavailable`. A failed payment asks for the money again (`record_payment`) and leaves the list once the project was paid in another way, or its customer was sent or reminded of an invoice since.
- `GET jobs?…` → `{ items: [{ project, state, window, contract_cents, collected_cents, owed_cents, cost_cents, profit_cents, margin, unpriced, so_far }], next_cursor, count, totals }`
- `POST payments/:paymentId/move` `{ project_id }` (`manage_project_billing` on both projects; published as `payments.payment.move`).
- `GET cash-flow?from&through&today&grain=day|week|month&branch_id` → `{ currency, today, opening_on, opening_cents, balance_today_cents,
  points: [{ from, through, in_cents, in_expected_cents, out_cents, out_expected_cents, balance_cents }], totals, balance_unknown }`:
  7-day steps from `from`, or calendar months. `opening_cents` is the balance at the end of `opening_on`, the day before
  `from` or the day the balance was given, whichever is later: a balance is never worked back from what is on record. Balances are null when not known, and the chart draws none; `balance_unknown`
  says why: `opening_balance` (nobody said what the bank had), `payroll` (pay runs this person may not see) or `part` (one
  branch or project: the bank balance is the company's). `items=1` adds the movements of those days, `items: [{ id, kind,
  record_id, direction, title, party, project, date, due_date, basis, amount_cents, expected, late }]`: what a bar opens.
  `items=undated` gives those with no day instead.

**One calculation.** `financials/figures.ts` is the only place that works out owed, collected, cost and profit. The
project summary, Jobs, Overview, `payments.project.summary`, the project overview tile, Stats and the profit chart all
call it. The browser adds nothing up and never guesses: an unknown figure is said in words, never $0.

- A list with things on it and no price is said (`unpriced`: "Materials not priced"), and while there is one there is no margin. A job under way with nothing planned is `so_far` ("Only costs so far"), the same way.
- A cost never stands for a plan of another kind: a receipt or bill for materials on a labor list is a material cost, and the labor stays planned.
- Late money in is listed as late and is in no projected day or balance until it comes; late bills count today.
- The job cost report has one row for each kind of cost, the same rows as the project's own costs.

**Views are data.** The choices above a list (Open, Overdue, To invoice, Payments, Payouts…) are config library entries
of kind `collection_view`, collection `finance.in`, `finance.out`, `finance.project` (records) or `finance.jobs` (jobs, with the filters `state` and `result`): title, icon, `filters` (the query above), columns, sort, order, and `used` (which
`summary.used` flag it needs), `group` (`month`, `party` or none) and `action` (`remind_all`, `invoice_all`, `accept_all` or none). Expenses lists what was spent, expenses and accepted
receipts, never voided ones; To review the receipts nobody accepted yet. Pay runs are Payroll's: no list here has them, and in the cash chart they open there. A new view needs no release. Columns are declared in `list.js`.

## Addresses, tiles and closing

- `financePeriod` is a period's id (`month`, also `this_month`) or two days, `2026-11-01..2026-11-30`; a month (`2026-11`)
  and other ways to join two days are read too (`core.periodId`). `financeList` without `financeView` opens the tab that
  has that list. Jobs keeps its search, period and sort in the address as the lists do.
- A panel that is no record is a place too (`core.places` in `app.js`), written in `financeRecord`: `cash:<from>:<through>`
  (the days behind a bar, which stays marked), `attention`, `export` and `export:<report>`. So Back from a record opened
  in one comes back to it, and a link opens it.
- An invoice, bill or scheduled payment that is partly open leads with what is open (`core.leads`); its total is a fact.
- The buttons under a record keep their words: up to three, fewer when they do not fit, the rest under the menu.
- A dashboard tile under 420 by 340 px has no room for a panel: what is pressed there opens in Financials, or in its
  project (`elsewhere` in `core.js`). A list in a tile is as tall as its row, at most 440 px in a row of its own.
- The project window sends `fm:project:closing` (cancelable, `detail.goOn`) before it closes; a form with something typed
  holds it and asks (`record.js`).

## A customer's loan

A `financing` record ([financing.md](financing.md), "Funding") is a row like any other, in `in`, with one difference: it
is a notice, not money. It has no amount, and no figure, total or report reads it. The lender pays the homeowner, so a
funded loan means "ask for the money now". A company with no loan sees nothing about financing anywhere (`used.financing`).

- **What to ask for** is worked out once, by `financingSteps` in `financials/financing.ts`: the project's open invoice due
  first (a draft counts), or the next schedule amount that can be invoiced, never retainage. The record names it in
  `next_id`, and its `can` follows: funded gives `send` or `invoice`, with `close`; opened, applied and to check give
  `funded` and `close`; put away gives `reopen`; paid gives nothing. A row, the panel, the project and Needs attention
  all read that `can`. `send` and `invoice` run on `next_id`; the others are `financing.record.funded|close|reopen`.
- **Needs attention.** `financing_funded` names the loan and carries what to ask for (amount, number, due date); it goes
  once that invoice was emailed or shared after the loan came through (`askedSince`), or was paid. While it is there,
  `overdue` and `ready_to_invoice` leave that same invoice or amount out, so one thing to do is one row.
  `financing_check` is a loan the lender took back after reporting it.
- **The panel** shows the lender, who reported it, what the project still owes, the steps with their dates and the invoice.
  A payment since the loan came through is listed as that, never as the lender's.
- **The project's rail** has a line after Owed for each loan not put away.
- **The list** is a `collection_view` entry with `used: financing` (`finance.in`), and the dashboard kind
  `finance_financing` is the same list, offered while `financing.offers` is on.
- **Settings › Customer financing** has the three placements' switches, saved with `financing.settings.save`, drawn only
  while `financing.offers` is on. A placement whose app is off (the customer portal, documents) has no switch.
- To try it on development: the dev console's Financing section ([dev console](dev-console.md)).

Run `tests/financials-attention.test.ts`, `tests/financials-records.test.ts`, `tests/financials-financing-flow.test.ts` (the
whole way from opened to paid, on the real routes) and `tests/finance-financing-browser.test.mjs` in `public/v1` for changes
here. `node public/v1/tests/helpers/finance-loans.mjs <screen> <width>` draws one screen.

## Browser files: `public/libraries/apps/finance/`

| File | What | Built from |
|---|---|---|
| `core.js` | words, money, permissions (`ACTIONS`), store, `perform`, markup, `defineView`, routes | loaded at start |
| `app.js` | registers `portal.financials` and `project.money`; headers, tabs, routes | loaded at start |
| `list.js` | the record list and its views | data-grid |
| `record.js` | the panel: header, figures, lines, history; asks the type's **part** | side-panel |
| `records-in.js` | parts for invoice, scheduled, payment, refund, credit, payout, dispute, financing | `core.definePart` |
| `records-out.js` | parts for bill, expense, receipt | `core.definePart` |
| `forms-in.js`, `forms-out.js` | the forms, as panels | `core.defineForm` |
| `overview.js`, `jobs.js`, `attention.js`, `export.js`, `settings.js` | the other screens | `core.defineView` |
| `profit.js` | what one job makes, and the records behind each of its figures (`figure_items`) | `core.defineView` |
| `chart.js` | the cash chart (`cash`) and the records behind a bar (`cash_items`) | `core.defineView` |
| `dashboard.js` | dashboard kinds | the same screens |
| `finance.css` | the look; classes `fmf-`; tokens only | |

The assistant's and dashboards' widgets (`platform-widgets/finance-widgets.js`) mount these screens; neither draws.
Every control is an entry of `ACTIONS` in `core.js` with the permission, flag and published operation it uses.
Header buttons are the slots `financials.header.end` and `project.financials.header.end`.

`core.definePart(type, part)`: `{ icon, title(record), actions(record, ctx): [{ id, label, icon, tone, primary }],
body(detail, ctx): html, run(actionId, detail, ctx, anchor) }`. The panel draws the first (primary) action as the
button, two more beside it as room allows, the rest under ⋯.

`core.defineForm(id, form)`: `{ title, icon, needs, mount(body, ctx, params): { submit(), dirty(), destroy() }, submitLabel }`.
What a form is opened with (`params`, the assistant's `values`) goes in by its fields' own names: `fields.js` `sheet` sets any
value whose name is one of its fields (`amount_cents` is the field `amount`). A new field is named so the assistant can
fill it, and the names are listed in the `financials.form` entry of `platform-widgets/catalog.json`.
A form is the same panel; opened with `ctx.openNew(id, params)`.

**Branch.** One chooser in the company header (`branchPicker` in `app.js`) sets `branch_id` in the scope of every screen and
is kept per organization in the browser. A company with one branch has none.

## Routes

Company: `tab=financials`, `financeView` (`overview` `in` `out` `jobs`), `financeList` (a view id), `financeRecord`
(`invoice:inv_1`), `financeNew` (a form id). Project: `projectTab=money` with `financeList`, `financeRecord`,
`financeNew`. Links other apps still make are read once and rewritten: `financialView`, `invoice`, `receipt`,
`moneyView=take_payment|new_invoice|…`.

## Reports and settings

- `GET reports/:kind?from&through&project_id&branch_id&contact_id&format=json|csv|pdf` (`financials/reports.ts`), kind
  `profit`, `invoices`, `payments`, `costs`, `tax`, `statement` → `{ report: { figures, bars, bars_title, columns, rows, total } }`.
  A value of null is not known. The page, the CSV and the PDF (documents library `tpl_money_report_table`, saved
  nowhere) are one answer. Costs come from `projectCosts`: a bill, its receipt and its list are one purchase, so a
  report never adds up papers. The figures of Profit lead from the contracts to the profit (what has no costs yet, credits and
  sales tax are lines of their own), and projects with no money at all are not in it. A row with `record_id` or `project_id` opens it.
- `GET`/`PATCH company-settings?branch_id` (`financials/company_settings.ts`): invoices (numbers, tax, terms, note),
  retainage, expense categories, receipts, what a recorded payment needs, and `cash` (what the cash
  chart starts from). It is the one read and the one save. They stay where they were, in the branch
  modules `payment_settings` and `money_settings`; a branch without its own reads the default branch's. `GET`/`PATCH settings`
  is `cash` alone, for the page until it reads it from here. Payment reminders are `payments/…/reminders`.
- The assistant has both: `financials.settings` (nothing sent is a read) and `financials.export` (the report with
  links to its CSV and PDF), in `financials/actions.ts`.
- Invoice numbers: with a next number set, every new invoice takes it and the next one waits
  (`payments/invoice_numbers.ts`); without one a number is made from the date.
- Settings are five pages on [the settings kit](settings.md): Online payments, Invoices, Payment reminders, Costs, Accounting
  (`apps/finance/settings.js`; `SECTIONS` are the parts, `page(...)` which page has them). `core.openSettings(context, scope,
  { section })` opens the page a part is on; the main Settings mounts the same pages (`core.settings()`).

## Permissions

`view_financials` reads. `manage_project_billing` writes. `refund_payments` refunds, credits and write-offs.
`manage_company_settings` settings, disputes, QuickBooks. Money in the field stays `crew.payments.*`, `crew.receipts.*`.
The routes, the published operations and `ACTIONS` ask the same key.

## The assistant

No agent or AI button in the app. Each screen's `context()` is on the page's assistant context, with `suggest`, a word
for the state shown; suggested questions are config library `guided_tab_faqs` (`portal.financials.<view>.<suggest>`,
`project.money.<suggest>`). Everything a control does is a published operation in `financials/publication.ts`; after an
agent's write the server publishes `published.financials` on the event stream and open screens read again.
