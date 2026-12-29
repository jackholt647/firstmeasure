# QuickBooks Online

An organization connects its QuickBooks Online company in **Settings › Connections** (the QuickBooks Online card).
FirstMate then sends what happens here to its books and brings back what QuickBooks knows about them. The organization
switch is `platform.quickbooks`: on by default, under `platform.connections`. Nothing is sent until an administrator
connects a company, finishes setup and starts sending. Managing it needs `manage_company_settings`.

The code is `public/v1/integrations/quickbooks/`:

| File | What it holds |
| --- | --- |
| `connection.ts` | The account, its settings, connect and disconnect. |
| `defaults.ts` | The `quickbooks_defaults` config library entry: defaults for every setting. |
| `client.ts` | The QuickBooks API and the sample company. |
| `setup.ts` | The company's own lists and setup checks. |
| `matching.ts` | First-connect customer matching. |
| `sync.ts` | The sync. |

The card and view are `mountQuickBooks` in `libraries/apps/settings/connections.js`. Sign-in, tokens, the realm id and
webhooks are the shared [provider-app](provider-apps.md) layer (app `intuit`).

Payroll is out of scope (Jack, 2026-12-14). Pay reaches QuickBooks only as the payroll CSV exports
([pay rules](pay-rules.md)), and our own pay system will handle subcontractor bills and hours. The connector sends
no employees, time or payroll.

## One company per organization

- **Connect.** Connecting signs in through FirstMate's Intuit app. The realm id Intuit returns is the connection's
  account context.
- **Reconnect.** Reconnecting to a *different* company is refused before any token is kept: the organization's
  records would go into the wrong books. To switch companies, disconnect first.
- **Days.** Every date sent, and the day sending starts from, is the organization's own day (`days.ts`), as Financials shows it.
- **Disconnect.** Disconnecting revokes the tokens and stops sending. What is already in QuickBooks stays. Links are
  kept unless `forget` is passed, so a reconnect to the same company does not send everything twice.
- **Sample company.** On development hosts (`QUICKBOOKS_SAMPLES=1` elsewhere) a **sample company** stands in for
  QuickBooks, seeded with a small chart of accounts (with accounts payable, a job expenses cost account and a credit
  card), items, tax codes, payment methods, one customer and one vendor. Refreshing its lists adds any newer seed rows
  to an existing sample company.
  - It behaves like QuickBooks: ids, SyncToken checks, unique names, request ids that return the first result,
    invalid references, invoice balances that payments reduce, voids, and change data.
  - The view lists its books.
- **Environment.** `intuit_environment` (server config or `INTUIT_ENVIRONMENT`) set to `sandbox` makes new
  connections use Intuit's sandbox API host. Each connection keeps the environment it was made in.

## Setup

Setup reads the company's lists (accounts, items, tax codes, payment methods, locations, classes) and never changes
them. The one thing it can add is the item sales tax lines are recorded to, when a person clicks **Create it**
(`POST /quickbooks/tax-item`, `createTaxItem`): a company without one gets a "Sales Tax" service item on a "Sales Tax
Collected" liability account, because most companies have neither and sending cannot start without it. It guesses each choice from the names and types QuickBooks uses and never overwrites a choice once made. Sending
cannot start while a needed choice is missing (`setupProblems`).

**Defaults are data.** The defaults for every setting below that is not an account or item (what to send, projects,
branches, tax, payments from QuickBooks, which documents are estimates and when) are the config library entry
`quickbooks_defaults/default` (`config-library/snapshot/quickbooks_defaults/default.json`, edited through the config
library, never by hand). Without the entry nothing is sent until an administrator turns it on.

**Cost-side choices wait without blocking.** A cost-side kind whose account or item is missing is listed in the
account's `waitingOn` (`waitingChoices` in `setup.ts`) and shown on the card; that kind is not sent, everything else
keeps sending. A company connected before the cost side existed keeps working until someone makes those choices
(refreshing the lists guesses them).

| Setting | Choices (default first) |
| --- | --- |
| `startDate` | Records dated on or after it are sent (default: the day of connecting; older ones are usually in the books already). |
| `projects` | `sub_customer` (each project a sub-customer of its customer, billed with the parent), `none`. |
| `tax` | `line`: our tax as its own line on the chosen tax item, so QuickBooks' total always equals ours. `quickbooks`: lines marked taxable and QuickBooks works out the tax. |
| `paymentsFromQuickBooks` | `record` (a payment entered in QuickBooks against one of our invoices is recorded here), `show` (only its balance comes back). |
| `items.sales`, `items.tax` | The items invoice lines and tax lines are recorded to. |
| `accounts.deposit` | Where payments are deposited (Undeposited Funds). |
| `accounts.bank` | Where processor payouts arrive. |
| `accounts.fees` | The expense account for processing fees. |
| `accounts.refunds` | The account refunds are paid from. |
| `branches`, `locations` | With more than one branch: branches as QuickBooks locations or classes, one per branch. |
| `estimates.when` | `accepted` (an estimate goes once the customer signs), `sent` (it goes once sent, Pending, and becomes Accepted when signed). |
| `estimates.documentTypes` | Which document types are estimates (default proposal and change order). |
| `items.estimates` | The item estimate lines are recorded to (guess: the sales item). |
| `accounts.purchaseOrders`, `accounts.bills` | The cost account purchase order and bill lines are recorded to (guess: a materials cost of goods sold account). |
| `accounts.expenses` | The cost account project expenses are recorded to (guess: a job or other costs account). |
| `accounts.expensesPaidFrom` | The bank or credit card account project expenses and paid receipts come out of. |
| `accounts.billsPaidFrom` | The bank or credit card account supplier bills are paid from. |
| `send.*` | Customers, invoices, payments, refunds, deposits, estimates, purchase orders, bills (and receipts), bill payments, expenses. |

## What goes out

The sync is `syncAccount` in `sync.ts`, run by the platform worker (`quickbooks` lane, 30 s) for due companies.

- **When it runs.** Every 5 minutes; 15 s later when its write budget (60) ran out; on **Send now**; and at once when
  Intuit's webhook names the company.
- **Order.** Invoices first, each making its customer (and project) as needed; then payments, refunds and deposits;
  then the cost side: estimates, purchase orders, bills from payables, receipts, expenses, payments on bills.

| Ours | QuickBooks |
| --- | --- |
| Contact | **Customer**: name (colons replaced), given and family name, company, email, phone, billing address. |
| Project | **Customer** with `Job`, `ParentRef` the customer, `BillWithParent`, its address as the shipping address. |
| Invoice that is due in Finance (marked due, or billing an amount already due) | **Invoice**. |
| Invoice voided | The invoice is **voided** there. |
| Customer payment (settled) | **Payment**. |
| Payment failed, returned or voided | The payment is **voided** there. |
| Refund | **RefundReceipt**: from the refunds account, on the sales item, with its reason. FirstMate counts a refunded amount as owed again; QuickBooks leaves the invoice paid and counts the refund as less income. Paid again, it is a payment not applied to anything there (a credit). A refund the customer no longer owes also makes a credit here (`refund_id`); that one is never sent, or the income would come off twice. |
| Credit or write-off | **CreditMemo**. Once applied, one **Payment** of 0.00 joins it to the invoices it was used on, so their balance there drops by it. |
| Credit or write-off voided | That payment is **voided**, then the credit memo is **deleted** (QuickBooks cannot void one). |
| Processor payout (arrived) | **Deposit**. |
| Estimate document (proposal, change order), accepted or sent | **Estimate**, `TxnStatus` Pending, Accepted, Rejected (declined) or Closed (expired). |
| Material order or ledger order | **PurchaseOrder** to the supplier's **Vendor**. |
| Supplier payable | **Bill**, linked to its purchase order where there is one. |
| Payment recorded on a supplier payable | **BillPayment** (check or credit card) on that bill, from the bills-paid-from account. |
| Supplier receipt (applied) | **Purchase**, already paid, from the paid-from account. One with a due date is a supplier's unpaid invoice: a **Bill**. |
| Project expense with an actual amount | **Purchase** (cash or credit card) from the paid-from account. |
| A bill payment taken back | The bill payment is **voided** there, and the bill is owed again. |
| Any other cost record removed (voided, archived, cancelled, no longer counted) | **Deleted** there: QuickBooks cannot void these. |

- **Invoice.**
  - Customer: the project's sub-customer, or the customer.
  - Number: our invoice number. Dates: issue date and due date.
  - One line per invoice line on the sales item, then tax as set.
  - Also "bill to" (the customer's name and address; without it QuickBooks prints only the job's name), the customer's email, the invoice notes as the customer memo, and its location or class.
  - Retainage held back is a line below zero, on `items.retainage` when one is chosen and otherwise the sales item, so
    the balance there is what we say is due. The invoice that releases it bills it.
  - With tax as a line, a QuickBooks total that differs from what we say is due is flagged on the record.
- **Payment.**
  - Applied to the invoices its allocations belong to. An invoice not yet in QuickBooks makes the payment wait.
  - The part applied to no invoice stays on the customer as a credit. That covers a deposit taken before invoicing,
    or a payment for an invoice older than the start date.
  - Deposited to the deposit account, with a payment method matched by name and the check number or last four
    digits.
- **Credit memo** (`credit`; its uses are `credit_use`).
  - Goes with the invoices switch (`send.invoices`). A credit not used yet goes as an open credit memo and is joined to
    its invoice once applied; one used only on invoices older than the start date does not go.
  - On the sales item, or `items.writeOffs` for a write-off when one is chosen. With tax as a line, the part of it that
    was the invoice's tax goes on the tax item.
  - Where a company has "automatically apply credits" on, QuickBooks may have used the memo on another invoice before
    ours is joined to it. The record then says so; nothing else is changed there.
  - Records lists the credit only: its uses are part of it, and a refused one shows on the credit.
- **Deposit.**
  - One line per payment in the payout (each must be in QuickBooks first), into the bank account.
  - Processing fees as a negative line to the fees account.
  - Whatever else the processor netted (refunds, disputes) as one more line to the fees account, so the deposit
    equals what reached the bank.

## The cost side

Every cost line is an account line (`AccountBasedExpenseLineDetail`) with `CustomerRef` the project's sub-customer
(or the customer) and `BillableStatus: NotBillable`, so QuickBooks' job costing reports show what each job cost. A
cost record whose project has no customer is refused on the record ("no customer") and waits.

**What we store, and what goes.** Read before mapping (2026-12-14):

- **Material orders** (`material_orders`).
  - `vendor` {name, email}, `items` with `quoted_total` and `projected_total` in dollars, `status`, `ordered_at`.
  - `metadata` holds `supplier_id`, `po_number`, `po_document_id` and `combined_list_ids` (one order can cover
    several lists).
  - Each item is a purchase order line at `quoted_total`, else `projected_total`. A cancelled order is not sent;
    when every order on a purchase order is cancelled, it is deleted.
- **Ledger orders** (`orders[]` on a `materials_calculus_ledgers` document).
  - `supplier`, `reference`, `at`, lines of allocations with `quantity`, `cancelled`, `returned` and `unit_cost` in
    dollars.
  - Each line is quantity less cancelled and returned, times unit cost.
- **Purchase order documents** (`documents`, type `purchase_order`).
  - `params` {po_number, supplier, lines with `total_cents`, `delivery_cents`, notes}.
  - When an order names one (`po_document_id`), that document is the purchase order: its lines and delivery are sent,
    its number is the `DocNumber`, and every order that names it shares the one QuickBooks purchase order.
  - A document made with prices off (`materials.prices`) names no amounts; the orders' own prices go instead. An order
    with no price anywhere goes at 0.00 (QuickBooks closes it at once) and the record says why.
  - An order sent before its document existed stays the same purchase order there: the document takes over its link.
- **Suppliers** (organization connections with the material supplier or equipment rental role, `listSuppliers`).
  - Name, order email, phone. An order's supplier is its `supplier_id`, else its vendor name.
  - Vendors are adopted like customers: an unlinked vendor with the same email, then phone, then name where nothing
    disagrees. Otherwise created, with name clashes handled the same way.
- **Payables** (`payment_payables`).
  - `kind` is the expense category; `payee_ref` names an organization connection, a user, a group or a manual payee.
  - Only supplier bills go: a connection that is a supplier, or a manual payee. People, groups, outside companies
    that are not suppliers (subcontractors), and the `labor`, `reimbursement` and payroll kinds stay here.
  - A payable made from a receipt is skipped, because the receipt goes.
  - A bill's own fields go as its `TxnDate` (bill date), `DueDate`, `DocNumber` (the vendor's number, 21 characters at
    most) and `PrivateNote` (memo). One entered with a vendor always goes to that vendor.
  - The bill links its purchase order when the payable's targets name exactly one material list with one.
- **Payments on payables** (`payment_disbursements`).
  - Each settled one is a bill payment on the payable's bill, once the bill is in QuickBooks. One recorded here from
    QuickBooks is never sent back.
- **Receipts** (`payment_receipts`).
  - `extraction` overridden by `user_overrides`: vendor, total, purchase and due date, document number.
  - Only an applied receipt that Money counts as a cost goes, as a paid expense (Jack, 2026-12-27). A receipt marked
    as an invoice with a due date, or one already sent as a bill before that date, is a Bill.
  - QuickBooks' API cannot link an expense to a purchase order, so a receipt never closes one; a bill does.
- **Project expenses** (`payment_expense_items`).
  - `projected_cents` and `actual_override_cents` (null means nothing spent yet), `status`, `project_id`.
  - `spent_at` is its date and `vendor` its payee; ones entered without them go by the day entered, with no payee.
  - Only an active expense with an actual amount goes. If a counted receipt is filed under the expense, the receipt
    goes and the expense does not, so the cost is not counted twice.
- **Estimates** (`documents` whose type is in `estimates.documentTypes`).
  - Priced with `documentCheckoutPricing` from the sent snapshot's params, without pricing adjustments.
  - Each top-level row with an amount is a line on `items.estimates`, then tax as set. `AcceptedDate` is the signing
    date.
  - A draft is not sent; a voided one is deleted.

**Not sent.** Payroll, subcontractor bills and hours (Jack, 2026-12-14); legacy Proposals V1 records.

**What QuickBooks itself insists on** (proven on Intuit's sandbox, 2026-12-27; the sample company does the same):

- A bill is linked to a purchase order twice: in the bill's own `LinkedTxn` and on each line with the order's line id
  (`TxnLineId`). QuickBooks closes the order once every line is billed. If it refuses the link, the bill is sent
  without it.
- An order's lines keep their QuickBooks line ids when it is sent again; without them the order loses its bill.
- Payments and bill payments are voided with `operation=update&include=void`; `operation=void` is refused for them.
- A payment that is already in a deposit cannot be voided (error 6540): the deposit has to be changed first. The record
  says so.

## Customers already in QuickBooks

- **Matching.** The widget Customers (`GET /quickbooks/customers`, `matching.ts`) lists QuickBooks' customers beside the
  organization's contacts: matched, suggested (the same email, phone or name, and only one such contact), only in
  QuickBooks, or only here. A person confirms a suggestion, chooses any other contact, adds the customer as a contact,
  or sends a contact to QuickBooks now instead of with its first invoice. A match is stored as `matched` and writes
  nothing in QuickBooks.
- **Unmatching** is refused once a record was sent under the customer, and for a customer FirstMate made or updated. It
  keeps the refused pair (`notQbIds` on the link), so neither a suggestion nor a sync pairs the two again.
- QuickBooks' customers are kept in the process for a minute so searching does not read them all again; every write
  checks QuickBooks itself.
- **On its own.** The sync also adopts an unlinked customer with the same email, or the same name where no email or
  phone disagrees. QuickBooks refuses a name that is already used (error 6240). Any other clash gets the record's
  short id appended. So skipping matching still makes no duplicates.

## What comes back

Each pass first reads QuickBooks' change data (`cdc`, the entities in `WATCHED`) since the last pass, at most 29 days
back. Webhooks only bring that pass forward; an entity Intuit's portal does not send waits for the 5-minute pass.

- **Invoice.** The QuickBooks balance and total of each of our invoices is kept on its link.
- **Payment.** With `paymentsFromQuickBooks: record`, a payment entered in QuickBooks and applied to one of our
  invoices is recorded here with `createPayment`:
  - as the person who connected QuickBooks, applied to that invoice's obligations;
  - method cash or check when QuickBooks' method says so, otherwise other, labelled "Recorded in QuickBooks";
  - with `metadata.source: "quickbooks"` and the QuickBooks payment id. That payment is recorded once and never sent
    back.
  - Changed, voided or deleted there later, it is corrected here (`followRecorded`). That says nothing to the
    customer and starts no "payment failed" work.
- **Bill payment.** With the same setting, a bill of ours paid in QuickBooks is recorded as a payment on its payable
  (`createDisbursement`), and followed the same way.
- **Our own records, changed by someone in QuickBooks.** They are not overwritten from there: the record is flagged with
  what happened (voided, deleted, or a different amount). One deleted there is left alone, not made again on the next
  pass; **Send it again** makes it anew.
- **Not brought back**: customer edits, and records that did not start here (other invoices, bills and expenses).

## The mark in Money

An invoice, payment, cost or receipt that is in QuickBooks carries QuickBooks' logo in the project's Financials ledger
and in the Invoices tab, and its details link to it there. `GET /quickbooks/marks` answers it for anyone with
`view_projects`: only the state and the address, never settings or reasons. The browser code is
`platform-widgets/quickbooks-marks.js`, read after the screen is drawn.

## Links, failures and retries

- **Link.** Every record sent has a link (`quickbooks-link`, `<account>:<kind>:<our id>`) and a ref back
  (`quickbooks-ref`, `<account>:<entity>:<QuickBooks id>`). The link holds the QuickBooks id, the last SyncToken, a
  hash of what was sent and a state:
  - `synced`, `matched` or `voided`;
  - `deleted`, for an estimate, purchase order, bill or expense removed there (sent again as a new record if it
    comes back);
  - `failed`, with QuickBooks' own message, retried on its own after 15 min, doubling to a day.
- **Re-sending.** A record is written again only when what we would send changes, as a sparse update. A stale
  SyncToken is read again once. Writes carry a request id derived from the record and its content, so a retried write
  returns the first result instead of a second record.
- **Failures.** One refused record does not stop the pass. The usual refusals (an email address, closed books, a number already used) are
  shown in plain words with what to do (`plainRefusal` in `client.ts`, applied when read; the link keeps QuickBooks' own text).
  An address QuickBooks would refuse is left off invoices, estimates and orders (`billEmail`), so only the contact itself fails. QuickBooks being down, rate limits and an expired sign-in
  do stop it, with backoff (6 h when the person must reconnect).
- **The view.** The widget Sync filtered to **Needs attention**: refused records with their reason and **Try again**, and
  flagged ones.

## The page

Settings › Connections › QuickBooks Online is the agentic flow `quickbooks_connection` (config library
`flow_template/quickbooks_connection`, style `agentic_workspace`): the assistant on the left, the three widgets below as
tabs on the right. The conversation is the person's own (subject `connection`, key `quickbooks`). `quickbooks/flow.ts`
gives it the connection's state each turn, greets from it, and has the tool `quickbooks_show`, which filters a widget to
what the assistant is talking about. Before QuickBooks is connected only Settings is there, with the Connect button.
Where the assistant is off, the same widgets show under their own tabs (`quickbooksView` in
`apps/settings/connections.js`).

## The widgets

| Widget | Shows | Data | Configuration |
| --- | --- | --- | --- |
| `quickbooks.records` | Everything that could be in QuickBooks, where each record stands and why | `quickbooks.records` | `kind`, `state`, `text`, `project_id`, `contact_id`, `record_id`, `from`, `to`, `title` |
| `quickbooks.customers` | Customers on both sides, to match | `quickbooks.customers` | `state`, `text`, `contact_id`, `title` |
| `quickbooks.settings` | The connection, what is sent and where it goes | `quickbooks.status` | none |

A list's configuration is its data's arguments, so the assistant shows exactly what it read, in any conversation
(`platform_show_widget`; how-to `quickbooks_records`). The server filters, searches, counts and pages (`records.ts`,
`matching.ts`). A record's state is worked out when read, with the sync's own rules: `synced`, `failed`, `waiting` (goes
with the next sync), `not_sent` (with the reason) or `removed`; `connected` and `attention` are filters over them. Add a
filter to the query schema, the published arguments (`publication.ts`) and the catalog together. Matching, sending,
retrying and syncing are the published actions `quickbooks.*`; those that write to QuickBooks are restricted for outside
agents (`exposure.ts`). The browser code is `platform-widgets/quickbooks-widgets.js`, whose version, with
`connections.js`', is bumped in `connection-widgets.js`, `lead-source-widgets.js`, `connections.js` and `company.js`
together.

## Routes

Under `/v1/integrations/organizations/:orgId/quickbooks`, all but the marks with `manage_company_settings`, `platform.quickbooks`
and CSRF on writes:

| Route | What it does |
| --- | --- |
| `GET` | State: config, branches, account, reference, problems. |
| `POST` | Connect (`mode` `quickbooks` or `sample`). |
| `PATCH` | Settings, `enabled`. |
| `DELETE` | Disconnect. |
| `POST /authorize` | Sign in again. |
| `GET` / `POST /reference` | Read or refresh the company's lists. |
| `POST /sync` | Send now. |
| `GET /records`, `POST /records/:kind/:id/retry` | Links and retries. The published `quickbooks.records.retry` also finds a record by its id alone. |
| `GET /customers`, `GET /customers/choices` | Customers on both sides, a page at a time; what a row can be matched with. |
| `POST /matches`, `POST /customers/unmatch` | Match pairs a person confirmed; undo one. |
| `POST /customers/contacts`, `POST /customers/send` | Add contacts from QuickBooks customers; send contacts to QuickBooks now. |
| `GET /sample/:entity` | The sample company's books. |
| `GET /marks?ids=invoice:<id>,payment:<id>` | Which are in QuickBooks, for Money (`view_projects`). |

Sign-in and webhooks are the app-wide provider-app routes.

## Going live

These steps are Jack's: they need an Intuit developer account.

1. **Create the app.** In the Intuit developer portal, create an app with the QuickBooks Online Accounting scope.
2. **Redirect URI.** Add `https://<portal origin>/v1/integrations/apps/intuit/oauth/callback`.
3. **Webhooks.** Point webhooks at `https://<portal origin>/v1/integrations/apps/intuit/webhook` for Invoice,
   Payment and Bill Payment.
4. **Server config.** A platform administrator enters the client id, client secret and webhook verifier token, and
   chooses sandbox or production, at `/v1/integrations/provider-keys` ([provider apps](provider-apps.md))
   (`intuit_client_id`, `intuit_client_secret`, `intuit_webhook_verifier`).
5. **Sandbox.** The choice on that page is `intuit_environment`: `sandbox` while testing with the development keys.
6. **Production.** Intuit reviews an app before production keys are issued.

## Not built

- Tax outside the US: lines carry no tax code unless the company is in the US, which is enough for `tax: "line"`
  only.
- Price book items are not created as QuickBooks items: every invoice line goes to the one sales item, because our
  invoice lines name no item.
- Full scans on each pass ([optimization backlog](../optimization-backlog.md#quickbooks-sync-reads-every-invoice-and-payment-on-each-pass)).

Run `tests/quickbooks.test.ts` for changes here.
