# QuickBooks Online

An organization connects its QuickBooks Online company in **Settings › Connections** (the QuickBooks Online card).
FirstMate then sends what happens here to its books and brings back what QuickBooks knows about them. The organization
switch is `platform.quickbooks`: on by default, under `platform.connections`. Nothing is sent until an administrator
connects a company, finishes setup and starts sending. Managing it needs `manage_company_settings`.

The code is `public/v1/integrations/quickbooks/`:

| File | What it holds |
| --- | --- |
| `connection.ts` | The account, its settings, connect and disconnect. |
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
- **Disconnect.** Disconnecting revokes the tokens and stops sending. What is already in QuickBooks stays. Links are
  kept unless `forget` is passed, so a reconnect to the same company does not send everything twice.
- **Sample company.** On development hosts (`QUICKBOOKS_SAMPLES=1` elsewhere) a **sample company** stands in for
  QuickBooks, seeded with a small chart of accounts, items, tax codes, payment methods and one customer.
  - It behaves like QuickBooks: ids, SyncToken checks, unique names, request ids that return the first result,
    invalid references, invoice balances that payments reduce, voids, and change data.
  - The view lists its books.
- **Environment.** `intuit_environment` (server config or `INTUIT_ENVIRONMENT`) set to `sandbox` makes new
  connections use Intuit's sandbox API host. Each connection keeps the environment it was made in.

## Setup

Setup reads the company's lists (accounts, items, tax codes, payment methods, locations, classes) and never changes
them. It guesses each choice from the names and types QuickBooks uses and never overwrites a choice once made. Sending
cannot start while a needed choice is missing (`setupProblems`). Each choice has a default; nothing is decided in code.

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
| `send.*` | Turn off customers, invoices, payments, refunds or deposits. |

## What goes out

The sync is `syncAccount` in `sync.ts`, run by the platform worker (`quickbooks` lane, 30 s) for due companies.

- **When it runs.** Every 5 minutes; 15 s later when its write budget (60) ran out; on **Send now**; and at once when
  Intuit's webhook names the company.
- **Order.** Invoices first, each making its customer (and project) as needed; then payments, refunds and deposits.

| Ours | QuickBooks |
| --- | --- |
| Contact | **Customer**: name (colons replaced), given and family name, company, email, phone, billing address. |
| Project | **Customer** with `Job`, `ParentRef` the customer, `BillWithParent`, its address as the shipping address. |
| Invoice marked due | **Invoice**. |
| Invoice voided | The invoice is **voided** there. |
| Customer payment (settled) | **Payment**. |
| Payment failed, returned or voided | The payment is **voided** there. |
| Refund | **RefundReceipt**: from the refunds account, on the sales item. |
| Processor payout (arrived) | **Deposit**. |

- **Invoice.**
  - Customer: the project's sub-customer, or the customer.
  - Number: our invoice number. Dates: issue date and due date.
  - One line per invoice line on the sales item, then tax as set.
  - Also the customer's email, the invoice notes as the customer memo, and its location or class.
  - With tax as a line, a QuickBooks total that differs from ours is flagged on the record.
- **Payment.**
  - Applied to the invoices its allocations belong to. An invoice not yet in QuickBooks makes the payment wait.
  - The part applied to no invoice stays on the customer as a credit. That covers a deposit taken before invoicing,
    or a payment for an invoice older than the start date.
  - Deposited to the deposit account, with a payment method matched by name and the check number or last four
    digits.
- **Deposit.**
  - One line per payment in the payout (each must be in QuickBooks first), into the bank account.
  - Processing fees as a negative line to the fees account.
  - Whatever else the processor netted (refunds, disputes) as one more line to the fees account, so the deposit
    equals what reached the bank.

## Customers already in QuickBooks

- **Matching.** **Match customers** (`GET`/`POST /quickbooks/matches`) lists the company's customers next to the
  contact with the same email, then phone, then name, when exactly one contact has it. Confirmed pairs are linked as
  `matched`, and their QuickBooks record is left as it is until the contact changes here.
- **On its own.** The sync also adopts an unlinked customer with the same email, or the same name where no email or
  phone disagrees. QuickBooks refuses a name that is already used (error 6240). Any other clash gets the record's
  short id appended. So skipping matching still makes no duplicates.

## What comes back

Each pass first reads QuickBooks' change data (`cdc`, Invoice and Payment) since the last pass, at most 29 days back.

- **Invoice.** The QuickBooks balance and total of each of our invoices is kept on its link.
- **Payment.** With `paymentsFromQuickBooks: record`, a payment entered in QuickBooks and applied to one of our
  invoices is recorded here with `createPayment`:
  - as the person who connected QuickBooks, applied to that invoice's obligations;
  - method cash or check when QuickBooks' method says so, otherwise other, labelled "Recorded in QuickBooks";
  - with `metadata.source: "quickbooks"` and the QuickBooks payment id. That payment is recorded once and never sent
    back.
  - A later change to it in QuickBooks is not followed; correct it here.

## Links, failures and retries

- **Link.** Every record sent has a link (`quickbooks-link`, `<account>:<kind>:<our id>`) and a ref back
  (`quickbooks-ref`, `<account>:<entity>:<QuickBooks id>`). The link holds the QuickBooks id, the last SyncToken, a
  hash of what was sent and a state:
  - `synced`, `matched` or `voided`;
  - `failed`, with QuickBooks' own message, retried on its own after 15 min, doubling to a day.
- **Re-sending.** A record is written again only when what we would send changes, as a sparse update. A stale
  SyncToken is read again once. Writes carry a request id derived from the record and its content, so a retried write
  returns the first result instead of a second record.
- **Failures.** One refused record does not stop the pass. QuickBooks being down, rate limits and an expired sign-in
  do stop it, with backoff (6 h when the person must reconnect).
- **The view.** **Needs attention** lists failed records with their reason and **Try again now**, and flagged ones.
  `GET /quickbooks/records` lists links, and `POST /quickbooks/records/:kind/:id/retry` queues one.

## Routes

Under `/v1/integrations/organizations/:orgId/quickbooks`, all with `manage_company_settings`, `platform.quickbooks`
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
| `GET /records`, `POST /records/:kind/:id/retry` | Links and retries. |
| `GET` / `POST /matches` | Customer matching. |
| `GET /sample/:entity` | The sample company's books. |

Sign-in and webhooks are the app-wide provider-app routes.

## Going live

These steps are Jack's: they need an Intuit developer account.

1. **Create the app.** In the Intuit developer portal, create an app with the QuickBooks Online Accounting scope.
2. **Redirect URI.** Add `https://<portal origin>/v1/integrations/apps/intuit/oauth/callback`.
3. **Webhooks.** Point webhooks at `https://<portal origin>/v1/integrations/apps/intuit/webhook` for Invoice and
   Payment.
4. **Server config.** Put the client id, client secret and webhook verifier token in server config
   (`intuit_client_id`, `intuit_client_secret`, `intuit_webhook_verifier`).
5. **Sandbox.** Set `intuit_environment` to `sandbox` while testing with the development keys.
6. **Production.** Intuit reviews an app before production keys are issued.

## Not built

- Phase 2, the cost side: estimates from proposals and documents, purchase orders from material orders (suppliers as
  vendors), supplier bills and receipts, and supplemental project expenses.
- Tax outside the US: lines carry no tax code unless the company is in the US, which is enough for `tax: "line"`
  only.
- Price book items are not created as QuickBooks items: every invoice line goes to the one sales item, because our
  invoice lines name no item.
- A per-record "in QuickBooks" badge on invoices and payments in the Money app (the links are there; `GET
  /quickbooks/records?id=`).
- Full scans on each pass ([optimization backlog](../optimization-backlog.md#quickbooks-sync-reads-every-invoice-and-payment-on-each-pass)).

Run `tests/quickbooks.test.ts` for changes here.
