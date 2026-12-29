# Batch invoicing

"Send an invoice to these, these, these": from the Invoices tab, see every project
with something to bill, check the ones to invoice, review, send, and know which
ones went. Built 2026-12-04, on when `money.invoices` is on (the MVP configuration
has it). Since GP-750 it is the form `invoice_many` of the [Financials app](financials-app.md), opened from the money-in
list; the server side and the rules below are the same, the sheet's layout below is history.

## What we learned from others

- **Jobber** splits it in two: *Batch create* (jobs that need invoicing → draft
  invoices, a side panel counting invoices, clients and visits, no review step) and
  *Batch deliver* (pick drafts and past-due invoices, choose email or mail, edit
  one email template, Send). Two trips for one job; the email is a separate step
  from choosing what to bill.
- **QuickBooks Online**: check invoices in the Sales list, Batch actions › Send.
  Rows without an email are skipped quietly; you find out afterwards.
- **Xero**: check invoices, Email; rows without an address are listed in the
  dialog and must be fixed or dropped before sending.
- **Stripe**: no bulk send in the Dashboard.

What we take: Jobber's one-list-of-everything-billable and its running count;
Xero's honesty about missing emails *before* sending. What we avoid: two separate
batch flows, silent skips, a send whose outcome you cannot see per row.

## Flow

One sheet over the Invoices tab, three steps. It is opened by **Batch invoice** in
the tab's header (an icon on narrow panels) and by **Invoice these** on the Needs
invoicing view.

1. **Choose.** Every project with something not yet invoiced, one row each:
   customer and project, what is due (the payments, with a count), the earliest due
   date (and how late), the amount, and whether it will be emailed. Rows with
   something due, overdue or partly paid are **checked by default**; rows with only
   future payments are shown unchecked under the same list. The header checkbox
   selects every row the filters show. Filters: *Due now*, *Overdue*, *Not due
   yet*, branch (only with several branches), stage, amount range, and a search
   over customer, project and address. A row opens (chevron, → or Enter) to choose
   its payments, turn its email off or change the address, and leave out the
   portal pay link. The footer says how many are checked and their total, and
   **Review N invoices**.
2. **Review.** Totals first: N invoices, the amount, N emailed, N need attention.
   One message for the whole batch (the default message shows as the
   placeholder), and *Include the customer portal link to pay* for all. Rows with
   problems come first, each with its fix in the row:
   - *No email address*: type one (for this batch), **Create without emailing**,
     or **Skip**.
   - *Already invoiced today* (this project or customer): shows that invoice;
     **Keep** or **Skip**.
   - *Nothing selected*: choose payments or **Skip**.
   - *Online payments are not set up* is said once, above the rows (invoices go
     out without a Pay button), with Set up payments for those who can.
   The button says exactly what will happen: **Send 8 invoices · $42,300** (or
   **Create 8 invoices** when none is emailed).
3. **Send.** Rows go four at a time; each shows queued, working, sent ("Emailed to
   ada@…"), created (not emailed), or failed with the reason. The header says
   "Sending 5 of 8", then either "8 invoices sent" or "6 sent · 2 didn't go out"
   with **Retry 2**. **See these invoices** closes the sheet and filters the list
   to the batch.

**Finding it later.** Every invoice keeps its batch id, who made it and when. The
Invoices tab's **Past batches** (in the batch sheet and on the list's batch filter)
lists batches by date and person with their counts; choosing one filters the list
to it (`invoicesBatch` in the route). The list's server filters also take
`created_by`, `created_from` and `created_to`.

**Empty state.** "Nothing to invoice": every payment from signed schedules is
invoiced, with a link to Past batches.

**Errors.** A row's failure never stops the others. A failed read of the list
shows Try again in the sheet. Closing while sending asks first; rows already
running finish, the rest are not sent (they stay in Needs invoicing).

## Layout

The sheet fills the Invoices tab's panel and lays out by its own width (container
queries on the sheet), never the screen's:

- **Wide (≥ 760 px):** a table: check, customer/project, what's due, due, amount,
  email. Opened rows expand under themselves.
- **Narrow (< 760 px, phones, a narrow panel):** each row is a card: check, the
  customer and project, the amount at the right; the due chip and the email state
  under them. Filters scroll sideways in one row. The footer is fixed at the
  bottom with the count, the total and the one primary button.

## Keyboard

`/` search · ↑ ↓ move between rows · Space check or uncheck · → or Enter open a
row · ← close it · Ctrl/⌘+A check every row shown · Ctrl/⌘+Enter the primary
button (Review, Send) · Esc close the open row, then the sheet.

## Server

`payments/invoice-batches.ts` holds the logic; the tab's routes and the assistant's
published actions both call it.

| Route (under `/v1/payments`) | Access | Also checks | What |
|---|---|---|---|
| `GET /organizations/:orgId/invoice-batch/candidates` | `customer_or_staff` | `manage_projects`; `money.invoices`; branch scope | The rows: each uninvoiced project's payments, `default_obligation_ids` (due, overdue, partly paid), `branch_id`/`branch_name`, `stage`, `has_email`, `invoiced_today`; and `online_payments`, `branches`, `settings.default_due_days` |
| `POST /organizations/:orgId/invoice-batches/:batchId/items` | `customer_or_staff` | CSRF; `manage_projects`; `money.invoices`; branch scope (outside it: 404) | One row: `{ project_id, obligation_ids?, send?, recipient?, include_portal_link?, message? }` → `{ item }` |
| `GET /organizations/:orgId/invoice-batches` | `customer_or_staff` | `manage_projects`; `money.invoices`; branch scope | Past batches, newest first: id, when, who, invoice count, total, emailed count |
| `GET /organizations/:orgId/invoices` | (unchanged) | | now also `batch_id`, `created_by`, `created_from`, `created_to` |

**One request per row, not one for the batch.** The browser sends rows four at a
time, so each row shows its own progress and failure and a retry is per row. A
single batch request would need a job record and polling to show the same thing.

**Idempotency.** A batch id is made in the browser when the sheet opens (the
assistant's is derived from its call's idempotency key). A row's invoice id is
derived from (organization, batch, project) and written create-only, so the same
row sent twice (a retry, a lost response, two tabs) finds the invoice it made. It is
marked due only if it was not, and emailed only if it was not emailed; the email
keeps `emailInvoice`'s delivery key. Nothing here records a payment. A row that
cannot be emailed is refused before an invoice is made; an email that fails after
the invoice exists comes back as `item.email_error`, and the retry only emails.
A batch has no record of its own: `invoice.batch = { id, created_by_user_id }`.

**Not covered:** two *different* batches billing the same payment at the same
moment can still both make an invoice (the same gap as quick invoice: obligations
are not locked while an invoice is made). The second sees `invoice_obligations_invalid`
only once the first is written.

## The assistant

Two published actions (`payments/invoice-batch-publication.ts`), `agent` and `api`:

- `payments.invoices.billable` (read, bundle `view_financials`): the billable rows,
  filtered by `due` (`ready`, `overdue`, `all`) and `payment_label` ("final"),
  with problems.
- `payments.invoices.batch.send` (external, bundle `manage_project_billing`,
  receipts required): `{ items: [{ project_id, obligation_ids? , send?, recipient? }], message?, include_portal_link?, batch_id? }`;
  rows one at a time, each succeeding or failing on its own; repeating with the
  same `batch_id` never bills or emails a row twice.

Both also need `manage_projects` and keep to the person's branches, as the tab
does. "Invoice everyone whose final payment is due" is billable with
`payment_label: "final"`, shown to the person, then batch.send with those rows.
The tab does not call the published actions: their permission bundle
(`manage_project_billing`) is not the tab's (`manage_projects`, like every other
invoice route), so a person who can quick-invoice one project could not batch.

## Tests

`tests/invoice-batches.test.ts` (routes, idempotency, branch scope, permissions,
the published actions) and `tests/invoice-batch-browser.test.mjs` (the sheet,
with `CHROME_PATH`).
