# Taking customer payments (Forward)

FirstMate takes card and bank (ACH) payments through Forward, a managed payment
facilitator. This page is the contract every payment path follows. The
integration history and Forward's capability list are in
[the Forward integration plan](../forward-payments-integration-plan.md); the
certification evidence is in [Forward certification](../forward-certification.md).

## One gate: can this organization take a payment now?

`payments/readiness.ts` answers it, on the server, for every path that charges,
saves a card or bank account, enrolls autopay or asks a customer to pay online.
An organization is ready only when all of these hold:

- Money is on, taking payments (`money.take_payment`) is on, and online
  processing (`money.merchant_processing`) is on.
- Its merchant account runs on Forward, the Forward keys are configured
  (private and public), and the account id is known.
- The application is `APPROVED` and Forward really charges for the account.
  Its `processing_enabled` flag is not enough: a newly approved sandbox
  account said true while every payment was refused with "Account Payment
  Processing is Disabled" (2026-12-29; it did not in October). So when the
  flag first comes on, `processingIsOn` (`payments/boarding_sync.ts`) opens
  one payment nobody pays, and records processing as off while Forward
  refuses; a checkout refused that way records the same. It is asked again on
  each read (at most once a minute) until it works.

`requirePaymentsReady(orgId, { rail })` refuses with `payments_not_ready` (409)
and a reason the person can act on, and hands back the provider to charge
through. A rail (card or bank) the organization switched off refuses too; both
default on once approved.

What the gate never does: record a payment as paid without a charge. There is
no "mock" or "recorded as paid" fallback for card or bank payments anywhere. A
payment taken outside the platform (cash, check, a card run on another
terminal) is recorded by staff as exactly that, from the record-payment forms.

Customer-facing surfaces read the same answer: the payment form shows no card
or bank entry when not ready, the customer portal's `can_pay` and
`online_payments` follow it, a document's Pay widget says online payment is
not available, and invoice emails only say "to pay" when the organization can
take the payment.

A staff page can lead to setup instead: one that passes `notReadyActions`
(and `notReadyTitle`) to the payment form gets only those in place of the
amount. Money's Take a Payment does, by the readiness reason: not started
(`online_processing_off`, `no_merchant_account`) offers "Set up payments",
which runs the Money app setup (`Portal.appSetup.run('platform.money')`) in the
portal that holds the project window; applied but not on (`not_approved`,
`processing_disabled`) offers Settings › Payments. Only people with
`manage_company_settings` get those; everyone can still record a cash or check
payment from there. Run `tests/payment-intake-not-ready-browser.test.mjs`
(with `CHROME_PATH`) for changes to the not-ready form.

A proposal's workflow says it too (GP-26). The Docs app gives the document
workflow `paymentsStatus` (`GET /payments-readiness`, with `can_set_up` for
the same reasons and permission) and `setUpPayments` (the same Money app
setup, resolving when it closes). Payment terms marks a payment due on
signature as paid in the customer portal, with a Set up pill while payments
are not set up, and the first time a callout to set them up (skippable).
Review & send shows green when the proposal carries a pay link and amber when
the payment terms print read-only, with a quiet Set up payments. Run
`tests/doc-workflow-payments-onboarding-browser.test.mjs` for changes here.

The Finance tab says it the same way (GP-17, GP-40): while payments are not
set up (`online_processing_off`, `no_merchant_account`, `not_approved`), Take a
payment carries a Setup pill on a computer, and on a phone the + button carries
a small warning triangle (`[data-money-setup-alert]`) whose menu shows the
pill. The tab's first-visit tour (`money.tab_tutorial`) ends with a skippable
step that starts the same Money app setup; the setup dialog
(`payments-setup.js`) is a bottom tray on a phone. The tab asks readiness again
whenever the setup announces `fm:payments-setup-updated`.

The in-process simulator (`providers/mock.ts`) stands in for Forward only
outside production data (`mockProviderAllowed()`); on production data it is
never selectable, never a default, and its controls refuse.

Who may change the merchant account: Forward (webhooks and boarding sync) and
FirstMate staff (Boarding Ops). An organization's own `PATCH /merchant-config`
can only choose its rails.

## Boarding: from application to "payments are on"

Merchants apply on Forward's hosted application, opened in the payment setup
window (`payments-setup/payments-setup.js`, a full-height iframe with the title
and Close floating over it) or, in an agentic flow, the full-width
`payments_setup` widget (GP-394); both use the one embed,
`FirstMatePaymentsSetup.embed`. Forward redirects to
`/portal/payments-setup-complete.html`, which asks the parent window
(`FirstMatePaymentsSetup.outcome`) for Forward's answer: reading the
application (`syncBoardingFromProvider`) records status, account, processing
and payouts even when no webhook has arrived. Instant underwriting can approve
at once, so the page says "approved, you can take payments now" when Forward
says so and "under review" otherwise, checking again for about a minute.
Settings › Financials refreshes on `fm:payments-setup-updated`.

Forward's hosted form asks for the payout bank as its last step, after submitting ("Link Your Bank Account", then a
document when it wants one, with a Skip). The setup window stays open for it; see "The payout bank account".

A *new* application in this window is refused outside the sandbox (`hosted_signup_sandbox_only` in `payments/api.ts`);
opening that is a go-live decision. An organization that has an application can always open it.

Once the application is approved and Forward has processing on, everyone who
can manage company settings gets one notification ("Payments are on", unread
in the bell; `maybeNotifyMerchantApproved`, stamped `approval_notified_at`).
A notification must name its recipients: one with no targets reaches nobody.
The money onboarding attention entry (`onboarding_attention.ts`) records what
Forward says before choosing what to show, and shows an interim entry only
while Forward reports processing or payouts off. It shows nothing until
`money.merchant_processing` is on, and only Money's setup turns that on when
someone starts it (`core.js`, the `platform.money` setup handler, through the
published action `payments.setup.start`: company settings access, run as the
person; the capabilities route is operator only, GP-128), so an
organization that has Money but has not started its setup gets no payments
onboarding banner, card or notification. A configuration that offers Money keeps
merchant processing off (the MVP platform names it in `DISABLED`).

**Where setup stands, for an agent** (GP-393): `paymentsSetupState` (`payments/setup.ts`) reads the same state as
readiness and answers `unavailable` (Money off, processor unreachable), `not_started`, `started` (an application not
submitted, or Forward needs information), `waiting` (submitted, or approved with processing off), `ready` or `declined`.
The agentic proposal flow uses it before sending (the `payments` sub-workflow, `payments/agent-setup.ts`, flows.md
"Sub-workflows"): setting up runs `startPaymentsSetup` as the person and shows the partner's hosted application full
width in the workspace; nothing is ever marked paid or ready by the agent.

## The payout bank account

A company can be approved and charging with no bank linked: its payouts then wait at Forward (`staged`). Forward's
`payouts_enabled` is on all the same, so it never means a bank is linked. `payments/payout_bank.ts` reads the account's
payout bank and the bank accounts of its business (Forward's list ignores the account header and names every merchant's
banks, so rows are matched on `business_id`) and records `forward.payout_bank`:

| State | Means | Who acts |
|---|---|---|
| `none` | No bank linked | The company |
| `information` | Forward wants a document or an answer | The company |
| `failed` | Forward did not accept it | The company |
| `checking` | Added, Forward is validating it | Nobody |
| `linked` | Payouts go there | Nobody |

It is read with the application, on `v2.bank_account.*` and account events, on the bank-accounts route and by the
comparison task. While the company has to act, Needs attention lists `payments_setup` with reason `bank_missing`,
`bank_information` or `bank_failed`, the money onboarding entry says the same, and the one button opens the payment setup
window on **Forward's own bank page**. Bank numbers are never typed into a FirstMate screen, and the server drops them
from an application an older page sends (`withoutBankNumbers`). Forward's `POST /accounts/{id}/bank_account` takes raw
numbers from us, so it is not used.

The bank page is `https://<application host>/<application id>/submit-success/setup` (`payoutBankLink`): the bank step of
the hosted application, open afterwards without signing in. It worked in the sandbox on 2026-12-29, but Forward does not
document the address, so ask them to confirm it before production. Without one, the button opens Settings › Financials ›
Payment account, Forward's portal. An organization charging through a shared sandbox account is never asked for a bank.

## What a customer is asked for

What is still owed, from the ledger, never from the figures a document was saved with. `documentPaymentTarget`
(`documents/account.ts`) reads what is behind a document: an invoice's own balance, or the amount a signed contract
takes at signing. A check, a card taken in the office or an invoice's payment counts, so the portal stops asking and
the document's checkout refuses (`document_nothing_due`) or takes only the rest. The portal asks for an amount once:
on its invoice when it was invoiced, otherwise on the contract (`payment_due`, and the rows of the Payments tab,
which come from it). An amount that came due with no invoice is listed with nothing to press. The financing card's
Pay now adds up the same rows. Run `tests/customer-portal-owed.test.ts` for changes here.

## Forward's merchant portal, in the organization's colour

Settings › Financials › Online payments › **Payment account** (GP-77) is Forward's merchant portal, whole and
interactive, in a cross-origin iframe signed in with a single-use magic link (`POST …/merchant-portal/login-url`,
`mountAccount` in `apps/finance/settings.js`): it signs out what was signed in, signs in, and shows the portal once that
has settled. No piece of it is cut out or covered. Forward draws the portal in one colour (`#007a76`). Its pixels cannot be
read or restyled from our page, so the portal's frame carries an SVG colour matrix as its CSS `filter`
(`libraries/brand-colorize/brand-colorize.js`, `FirstMateBrandColorize.attach`):
greys, white and black stay exactly as they are, Forward's colour becomes the
organization's `--primary-readable`, and each tint or shade of it the same tint or
shade of the brand colour. By default only colours leaning towards Forward's hue
are recoloured (its greens and blues lean that way and change too; reds,
ambers and its faintly blue zinc greys keep theirs). The lean is averaged over
2 px first: the frame is drawn with subpixel (LCD) text, and judged pixel by pixel
only the cyan fringe of grey text would turn, leaving it brown. The dev console's **Brand colour** section previews any
colour on a sample and on the open portal. Run
`tests/brand-colorize-browser.test.mjs` (with `CHROME_PATH`) for changes here.

## The checkout: one attempt to take one payment

Forward's secure element (card or bank) pays a payment intent that already
exists, so every browser payment is two steps:

1. **Prepare** — `prepareCheckout` (routes: staff `POST
   /payments/organizations/:org/payment-checkouts`, crew `.../crew/projects/:id/payment-checkouts`,
   customer portal `POST /documents/public/:token/payments/checkout`, partner
   `.../resources/payment-method`). The server works out the amount (a
   document's or invoice's own amount, never the browser's), writes a
   `payment_checkouts` record, then creates Forward's payment intent with:
   - `amount`, our `reference_id` (the payment id we will record) and
     `user_fields` (payment, checkout, organization, project);
   - `order_details`: `card_not_present_type` + `initiated_by` (customer at a
     checkout: `ecommerce`/`customer`; staff charging a stored card:
     `ecommerce`/`merchant`; autopay: `recurring`/`merchant` with
     `is_scheduled_payment`), `invoice_id`, the job site's ZIP as
     `ship_to_zip`, tax when known;
   - `payment_method_types` for the chosen rail;
   - idempotency key `fm-pi-<checkout id>`.
   The browser gets the client secret, Forward's public key and SDK URL.
2. **Confirm** — the browser element tokenizes (`onReady(tokenize)` for cards;
   the bank element confirms itself) and posts the token with the checkout id.
   `recordProviderChargedPayment` → `chargeCheckout` claims the checkout and
   calls `POST /payment_intents/:id/payments` with the token, billing details,
   the same order details and key `fm-pay-<checkout id>-<attempt>`.

Outcomes:

- **Captured** (card) → the payment is recorded settled and allocated.
- **Bank (ACH)**: a charge Forward answers as pending is recorded `pending`,
  not applied to anything, until the `v2.payment.captured` webhook settles it
  (`settlePendingPayment`). Forward's sandbox answers ACH debits `captured`
  (settlement pending) at once, so they are recorded as received. Either way a
  failure or return reverses it (`failRecordedPayment`, `payment.failed`).
- **Bank link windows**: Forward's bank element links the bank through
  GrailPay and MoneyKit, which add their windows to the page at z-index
  999999; `payment-intake.js` lifts them above FirstMate's windows while a bank
  element is mounted, or the bank link opens hidden behind the project window.
  While the bank link is open our form is hidden, so the customer sees one
  window. When it closes, Forward still needs a few seconds to create the bank
  payment method, so the form shows a locked "Confirming your bank payment"
  state (no close button; leaving the page asks first) until the payment is
  recorded or fails. A cancelled link (GrailPay's `ACTION_ABANDONED`, read by
  wrapping `grailpay.init` as Forward calls it) returns to the form at once; if
  no account arrives, the form comes back after a timeout saying nothing was
  charged. A card charge in progress is locked the same way.
- **Forward's "Provide bank account details" button** is inside Forward's
  iframe and has no pointer cursor; no style option reaches it, so that is
  Forward's to fix.
- **Declined** (Forward answers 200 with `status: failed` and
  `decline_category_text`) → nothing is recorded; the customer sees Forward's
  reason; the checkout stays open for another card (next attempt, new key).
- **No answer** (timeout, 5xx after retries) → the checkout is marked
  `unknown`, the intent is looked up, and a charge Forward made is recorded
  (`reconcileCheckout`, `finishCheckoutFromProvider`, also from the webhook).
  The customer is told not to pay again. Autopay retries the same checkout,
  never a new charge.

A charge never runs inside another feature's database transaction. On
PostgreSQL a transaction that throws rolls back everything written in it, so a
charge made inside one could lose its checkout attempt (the next card would
replay the first card's answer) or its payment record while Forward kept the
money. A document's payment output is therefore charged before the document's
signing transaction starts (`chargeDocumentPaymentBeforeLock` in
`documents/service.ts`); the locked step finds that payment and attaches it.
`tests/document-payment-checkout.test.ts` covers this, also on PostgreSQL
(`npm run test:payments:postgres`).

A Forward token without a checkout is refused (`checkout_required`), and raw
card or bank numbers are refused (`raw_payment_details_refused`): they are
typed only into Forward's iframe. A checkout belongs to its job, amount, rail
and (for documents) document output; paying another with it is refused.

`providers/forward.ts` retries 429/5xx and network errors with the same
idempotency key (backoff), and never retries a write without a key.

## Autopay

One `payment_autopay` record a project (`payments/autopay.ts`), charged by the worker's hourly pass as obligations fall due.
It is normally set up by staff with the customer's authorization. A homeowner may make their own while waiting for a
[financing](financing.md) loan: `waits_for` names the loan and the days to wait after it is funded, and `limit_cents` is the
most it may take in all (`charged_cents` so far). Staff can pause or remove that one, never change its method, limit or
wording. The pass claims an obligation on the record (checked by revision) before it charges, so a cancellation or a second
pass running at the same time wins or loses cleanly, and it never charges an obligation whose bank payment is still clearing.
Run `tests/payments-autopay.test.ts` and `tests/financing-autopay.test.ts` for changes here.

### Apple Pay and Google Pay

Built and switched off. The customer portal, a document's pay form and partner invoices show Forward's own wallet
buttons above the card form when the checkout the server prepared names them (`checkoutWallets` in `payments/intake.ts`:
card checkouts a customer pays, never one on a staff or crew screen, where the wallet would be the employee's). A wallet
pays the same checkout with the same kind of token as a typed card, is never saved, and is offered only on the domains
it is registered for and on a device that has it. A company turns them on itself: "Digital wallets" in Settings, Money,
Payments is off until it does.

| Setting (web servers) | Value |
|---|---|
| `FORWARD_APPLE_PAY_DOMAINS` | Comma-separated hosts registered with Forward for Apple Pay |
| `FORWARD_GOOGLE_PAY_MERCHANT_ID` | The id from Google's Pay & Wallet Console |
| `FORWARD_GOOGLE_PAY_DOMAINS` | Comma-separated hosts Google approved |

To switch **Apple Pay** on: ask Forward's representative for the domain association file and to register each host
(`app.1m8.ai`, `dev.1m8.ai` for the sandbox; up to 99, including a customer's own domain if a payment page is ever served
there). Save it, exactly as given, as `public/.well-known/apple-developer-merchantid-domain-association`: nginx already
serves that folder (without the file the address redirects to the portal). When it answers 200 on a host and Forward has
verified the host, add the host to the setting. If Forward's sandbox and live files differ, the file can no longer be one
committed file for both; serve it per environment then. Forward holds Apple's certificates; no Apple account is needed.

To switch **Google Pay** on: in the Google Pay & Wallet Console, finish the business profile, add the website with
integration type Gateway, send the five screenshots it asks for (dev with Google's test environment serves for those) and
wait for approval, about a day. Then set the merchant id and the approved hosts.

Run `tests/payment-intake-wallets-browser.test.mjs` (with `CHROME_PATH`) and `tests/payments-wallets.test.ts` for changes
here.

## Refunds and voids

`payments/provider_refunds.ts`, behind `POST /payments/:id/refunds`:

- Whole amount before the payment settles → **void**: `POST
  /payment_intents/:id/cancel` (`cancellation_reason`), payment becomes
  `voided`.
- Otherwise → **refund** (full or part): `POST /payment_intents/:id/refunds`
  with key `fm-ref-<payment>-<n>-<amount>`; the refund record carries the
  Forward refund id.
- A refund in flight is marked on the payment so Forward's `v2.refund.created`
  echo is not mirrored twice; refunds and voids made in Forward's portal are
  mirrored from webhooks.
- A payment recorded by hand is reversed on our books only.
- `id` is the page's id for the attempt. Asking again with the same one answers 200 with the refund already made
  (`created: false`) and moves no money; the same id for another payment or amount is refused (`refund_id_used`).

## Credits and write-offs

`payments/credits.ts`, collection `payment_credits`. Both lower what a customer owes; neither is ever money received.

- A **credit** is given on an invoice, or on a project and applied later. A **write-off** is always on an invoice;
  without an amount it takes everything still owed and closes the invoice.
- An invoice must be issued, and cannot be credited below zero. Tax is not worked out again: a credit takes its share
  of the invoice's tax off the sales tax report and QuickBooks.
- What is applied is kept on the amounts the invoice bills (`obligation.credits[creditId]`) and counted in
  `allocated_cents`, so everything that reads what is still open is right. **Money received is `allocated_cents` less
  `credited_cents`** (`obligationPaidCents`): never read `allocated_cents` as cash.
- Voiding a credit gives the amount back to the invoice, which is owed again. Voiding the invoice voids what
  was given on it and frees a project's credit for another invoice.
- The ledger records it against `sales_allowances` or `bad_debt`, never cash. Permission: `refund_payments`.

## Retainage

`payments/retainage.ts`. The percent is `project.money_settings.retainage_percent` (none by default); an invoice can
be made with its own `retainage_percent`.

- A project without a percent of its own uses the company's (`payment_settings.default_retainage_percent`).
- It is held on the lines before tax; the tax is due in full. A payment already partly paid, or held back itself,
  holds nothing.
- Issuing the invoice moves the held part off the amounts it bills onto one obligation
  `payment_obligation_retainage_<invoice>` with no due date and `due_rule: "retainage"`. Nothing that reads what is due
  counts it, it never offers itself for invoicing, and the project's total stays what was agreed.
- `total_cents` stays the full amount; `retained_cents` is what is held; `balance_due_cents` is what is due now. An
  invoice is paid when what is due now is paid. The customer's document and its PDF print the line.
- **Release** makes and issues one ordinary invoice for what is held. Voiding it holds the amount again; the first
  invoice cannot be voided while its release stands.

## Statements

`payments/statements.ts`, for one project or one contact (every project they are the customer of or were billed for).

- **Closing balance = what was charged − payments + refunds − credits.** A charge is an issued invoice, on its issue
  date and without its retainage, or an amount due that is on no invoice. Voided invoices and failed or voided
  payments are not on it.
- The opening balance is the same sum before `from`; without `from` it starts at zero and shows everything.
- Aging is by due date as of `through`. `unapplied_cents` is money or credit not used on anything yet: aging adds up to
  the closing balance plus it.
- The PDF is the document template `tpl_customer_statement_default` through the shared document PDF path; the document
  type is hidden from every picker.

## Reminders

`payments/reminders.ts`. The automatic ones are the organization rule `platform_payment_reminders` (automation
`payments.sendInvoiceReminders.v1`), so they are in Settings › Automations. **Off until switched on.** Days, hour and
wording are the config library entry `automation_rule_default/platform_payment_reminders`.

- A step is sent from `send_hour` in the organization's time on its day, at most two days late. When several are due
  only the latest goes. A step whose day was on or before the day the invoice was issued never goes.
- Once per invoice, step and due date; a failed email is tried at most three times.
- Never for an invoice that is paid, void, not issued, disputed or on hold, nor to someone who opted out of email; not
  on a day the invoice was already emailed.
- **Remind now** checks the same, says what happened to each invoice, and uses the wording of the step nearest to
  today unless given its own.
- A sent reminder is `invoice.reminded` in the invoice's history; sending the invoice itself is `invoice.emailed`.

## Sales tax

`payments/sales_tax.ts`, by rate over a period. The invoiced side counts invoices by issue date. The received side
counts the tax inside each payment, in proportion to what the invoice asks for, so an invoice paid in parts adds up to
its tax exactly; a credit's part is `credited_tax_cents`. Released retainage is not counted as sales a second time.

## Vendor bills

`payments/bills.ts` over the payables that were already there (`payment_payables`), and payments on them
(`payment_disbursements`). There is no second store: every payable is a bill, and `made_by` says which came from
`payroll` or a `reimbursement` (those are changed where they were made).

- Vendors are the supplier directory (organization connections that Materials uses).
- After the first payment the amount and vendor are locked; everything else stays editable. Taking the payment back
  unlocks them. A bill with a payment on it cannot be voided.
- A payment is a record of money sent some other way: FirstMate does not pay vendors.
- Up to 10 files of 10 MB (PDF or photos), served only to people who may see the bill.

## Expenses

`payments/expense_records.ts`: a cost that is already paid, kept as the project's additional expenses always were
(`payment_expense_items`) with its vendor, category, day, method and files. Something still owed is a bill.

- A project is optional, and an expense can move between projects or to none.
- `expense_target_keys` names the lists on the project it paid for (a material order, a work order). It is then what
  those lists came to, never a cost of its own beside them; moving the expense clears them.
- Where receipts are filed under an expense they say what it came to, so its amount and project are not changed here.
- Voiding keeps it (`status: "archived"`, `voided_at`) and it counts nowhere.

## Recording and correcting

`payments/corrections.ts`. None of it moves money.

- **When an invoice is due.** Sending or issuing it keeps the due date it was given. Without one
  (`due_date_from_terms`), its terms (`payment_settings.default_due_days`) count from the day it is sent, not the day it
  was drafted; without terms it is due that day. Sending it again never moves the date.
- **An invoice.** A draft is changed like it was made and keeps its number; what is left out stays. An issued one takes
  only `due_date` and `notes`: to change its amounts it is voided and made again.
- **A scheduled payment** is renamed or dated until an invoice bills it. Its amount changes only with the whole schedule:
  see "Changing a schedule".
- **A payment that arrived outside FirstMate** is recorded as cash, check, transfer or other, never as a charge. It pays
  what is named, otherwise what is due next; the rest stays unapplied.
- **What a payment pays** is replaced as a whole. All of it is checked first (no more than the payment, no more than is
  owed, same project), so a refused change leaves it as it was. A payment that was refunded stays as it is.
- **Changing a schedule** (`payments/reschedule.ts`, "Change schedule" in Financials). The payments nobody has invoiced or
  paid are split, joined, renamed, dated or given other amounts, all in one save. They must add up to what was agreed
  (`payment_schedule_total`): the total is the agreement's, changed only by a new one or a change order. One invoiced
  in the meantime refuses the save (`payment_schedule_changed`). Held-back retainage is never in it.
- **A refund the customer does not owe again** (`credit_invoices: true`): what it reopens on an invoice is credited by the same
  amount (`payments/refund_credits.ts`), once per refund and invoice. The credit names its refund (`refund_id`) and is not
  sent to QuickBooks, which has the refund itself. Without it, the money is owed again.
- **A payment recorded by mistake** is voided: what it paid is owed again and the customer is told nothing. One the
  processor took is refunded instead, and one entered in QuickBooks is voided there.

## Routes

Under `/v1/payments/organizations/:orgId`; every answer has `ok: true`, amounts are whole cents and days are
`YYYY-MM-DD`. Reading takes `view_financials`; writes take the permission named, and CSRF. A record in a branch the
person has no part in answers 404. The routes are in `payments/receivables_api.ts` and `payments/bills_api.ts`; the
published actions with the same rules are in `payments/receivables-publication.ts`.

`request_id` is any id the page makes per attempt: a repeat with the same one answers with what the first made.

| Route | Request | Answer |
| --- | --- | --- |
| `GET /credits` | `?project_id&invoice_id&status=open,applied,void` | `{ credits: Credit[], count }` |
| `POST /credits` (`refund_payments`) | `{ kind?: "credit"\|"writeoff", invoice_id? , project_id?, amount_cents?, reason?, request_id? }` | 201 `{ credit, invoice?, created }`; 200 on a repeat |
| `POST /credits/:id/apply` (`refund_payments`) | `{ invoice_id, amount_cents? }` | `{ credit, invoice }` |
| `POST /credits/:id/void` (`refund_payments`) | `{ reason? }` | `{ credit, invoices }` |
| `PATCH /invoices/:id` (`manage_project_billing`) | a draft: what creating one takes; an issued one: `{ due_date?, notes? }` | `{ invoice }` |
| `PATCH /obligations/:id` (`manage_project_billing`) | `{ label?, due_date? }` (an empty date takes it off) | `{ obligation }` |
| `PUT /projects/:projectId/schedule` (`manage_project_billing`) | `{ payments: [{ obligation_id?, label, amount_cents, due_date? }], request_id? }`: every payment still open, in order | the schedule as it is now |
| `POST /payments/:id/reallocate` (`manage_project_billing`) | `{ allocations: [{ invoice_id or obligation_id, amount_cents }] }`, all it pays | `{ payment, allocations, unapplied_cents }` |
| `POST /payments/:id/void` (`refund_payments`) | `{ reason? }` | `{ payment, invoices }` |
| `GET /projects/:projectId/retainage` | | `Retainage` |
| `PUT /projects/:projectId/retainage` (`manage_project_billing`) | `{ retainage_percent }` (0 is none) | `Retainage` |
| `POST /projects/:projectId/retainage/release` (`manage_project_billing`) | `{ invoice_ids?, due_date?, notes? }` | 201 `{ invoice, retainage: Retainage }` |
| `GET /statements` | `?project_id` or `?contact_id`, `&from&through` | `{ statement: Statement }` |
| `GET /statements/pdf` | the same | the PDF |
| `POST /statements/email` (`manage_project_billing`) | the same, `recipient?, subject?, message?, request_id?` | `{ sent, recipient, statement }` |
| `GET /reminders` | | `{ reminders: { enabled, send_hour, steps: Step[], customized } }` |
| `PUT /reminders` (`manage_company_settings`) | `{ enabled?, send_hour?, steps? }` (steps replaces all) | the same |
| `POST /invoices/remind` (`manage_project_billing`) | `{ invoice_ids (50 at most), subject?, message?, request_id?, skip_reminded_today? }` | `{ sent, results: [{ invoice_id, invoice_number, sent, recipient, reason, message }] }` |
| `GET /sales-tax` | `?from&through&branch_id` (this month) | `{ report: { from, through, rates: Rate[], totals, invoices } }` |
| `GET /vendors` | `?q` | `{ vendors: [{ id, name, email, phone, roles }], count }` |
| `POST /vendors` (`manage_project_billing`) | `{ name, email?, phone? }` | 201 `{ vendor, created }`; 200 with the one of that name |
| `GET /cost-settings` | | `{ categories, receipts: { require_date, require_time }, record_payment: { required } }`: what any cost is entered with, and what a payment recorded by hand needs by kind (an edit cannot empty it: `recorded_details.ts`) |
| `GET /bills` | `?q&state&vendor_id&project_id&due_from&due_through` | `{ bills: Bill[], count, open_cents }`, soonest due first; void only with `state=void` |
| `POST /bills` (`manage_project_billing`) | `{ vendor: { id? , name? }, amount_cents, bill_number?, bill_date?, due_date?, category?, memo?, project_id?, expense_target_keys?, request_id? }` | 201 `{ bill, created }` |
| `GET /bills/:id` | | `{ bill: Bill & { payments } }` |
| `PATCH /bills/:id` (`manage_project_billing`) | any of the fields above | `{ bill }` |
| `POST /bills/:id/void` (`manage_project_billing`) | | `{ bill }` |
| `POST /bills/:id/payments` (`manage_project_billing`) | `{ amount_cents?, paid_date?, method?, reference?, notes?, request_id? }` (all that is open) | 201 `{ bill, payment_id, created }` |
| `POST /bills/:id/payments/:paymentId/void` (`manage_project_billing`) | `{ reason? }` | `{ bill }` |
| `POST /bills/:id/attachments` (`manage_project_billing`) | `{ file_name, content_type, data_base64 }` | 201 `{ file, bill }` |
| `GET` / `DELETE /bills/:id/attachments/:mediaId` | | the file / `{ bill }` |
| `POST /expenses` (`manage_project_billing`) | `{ amount_cents, vendor?, category?, project_id?, expense_date?, method?, reference?, memo?, expense_target_keys?, request_id? }` | 201 `{ expense, created }` |
| `GET /expenses/:id`, `PATCH /expenses/:id` (`manage_project_billing`) | any of the fields above | `{ expense }` |
| `POST /expenses/:id/void` (`manage_project_billing`) | | `{ expense }` |
| `/expenses/:id/attachments` | like a bill's | `{ file, expense }` |

- **Credit**: `id, kind, project_id, invoice_id, amount_cents, applied_cents, status` (`open`, `applied`, `void`),
  `reason, applications: [{ invoice_id, obligation_id, amount_cents, applied_at }], created_at`.
- **Invoice** gains `credited_cents`, `retained_cents`, `retainage_percent`.
- **Retainage**: `project_id, retainage_percent, company_retainage_percent, held_cents, released_cents, items: [{ obligation_id, invoice_id,
  invoice_number, amount_cents, open_cents, state` (`held`, `released`, `paid`)`, release_invoice_id,
  release_invoice_number }]`.
- **Statement**: `target, customer, projects, from, through, opening_balance_cents, lines: [{ date, type` (`invoice`,
  `payment_due`, `payment`, `refund`, `credit`, `writeoff`)`, id, label, detail, project_id, charge_cents, credit_cents,
  balance_cents }], totals: { charged_cents, paid_cents, refunded_cents, credited_cents }, closing_balance_cents,
  unapplied_cents, retained_cents, aging: { current, days_1_30, days_31_60, days_61_90, days_over_90 }, open_items`.
- **Step**: `id, offset_days` (before the due date is negative)`, subject, message`; the words may use `{company}`, `{customer}`,
  `{invoice}`, `{amount}`, `{due_date}`, `{days_past_due}`. At most 12.
- **Reasons** a reminder was not sent: `paid`, `void`, `not_issued`, `disputed`, `on_hold`, `no_email`, `opted_out`, `reminded_today` (the assistant only, unless told to ask again),
  `already_sent`, `not_found`, `failed`.
- **Rate**: `tax_percent, invoice_count, sales_cents, taxable_cents, tax_cents, credited_tax_cents, net_tax_cents,
  received_cents, received_tax_cents`; each row of `invoices` has the same amounts for one invoice.
- **Bill**: `id, revision, vendor: { id, name }, bill_number, bill_date, due_date, category, memo, project_id, branch_id,
  amount_cents, paid_cents, open_cents, state` (`open`, `partial`, `overdue`, `paid`, `void`)`, attachments, made_by`;
  `expense_target_keys`; its `payments: [{ id, paid_date, amount_cents, method, reference, notes, voided, covers_bills }]`.
- **Expense**: `id, revision, project_id, branch_id, title, vendor: { id, name }, category, expense_date, method, reference,
  memo, amount_cents, state` (`paid`, `planned`, `void`)`, receipt_ids, expense_target_keys, attachments`.

Published actions, each over the same function with the same permission: `payments.invoice.send` (issues a draft,
then emails it), `.dispute.respond`, `.credits.list`, `.credit.create`,
`.credit.apply`, `.credit.void`, `.invoice.update`, `.invoices.remind`, `.scheduled.update`, `.schedule.set`, `.payment.record`,
`.payment.reallocate`, `.payment.void`, `.retainage.read`, `.retainage.set`, `.retainage.release`, `.statement.read`,
`.statement.email`, `.reminders.read`, `.reminders.save`, `.salesTax.report`, `.vendors.list`, `.vendor.create`,
`.bills.list`, `.bill.read`, `.bill.create`, `.bill.update`, `.bill.pay`, `.bill.payment.undo`, `.bill.void`,
`.expense.read`, `.expense.create`, `.expense.update` and `.expense.void`. Approving someone's reimbursement is
deliberately not one. The company's money settings and the reports are `financials.settings` and `financials.export`
([Financials](financials-app.md#reports-and-settings)). Apps cannot give credits, refund or void a payment.

## Settings › Financials

Online payments, Invoices, Payment reminders, Costs and Accounting are Financials' own pages
(`apps/finance/settings.js`, on [the settings kit](settings.md)), the same behind the gear in Financials. Online payments
has how the application stands, where money is paid into, the fees, the ways to pay (`enabled_rails`), customer financing
and, for FirstMate's staff, the dispute answers to file. Setting up is the one application window
(`FirstMatePaymentsSetup.open`); older links (`settingsView=payments|accounts|manage`, `workflow=money_onboarding`) open
the same things.

## Disputes

Forward's dispute API is read-only (`GET /disputes`, `GET /disputes/{id}`;
cursor paging, 50 a page, status the only filter). There is no endpoint to
accept, contest or upload evidence, and evidence files filed in Forward's
portal come back only as file ids, so they cannot be shown here.

- `payment_disputes` holds one record per dispute (`payments/disputes.ts`),
  projected from Forward's dispute object (reason text and network code, due
  date and original due date, dispute/received/closed dates, card last four,
  authorization code, original charge, the response and notes on file) and
  linked through the payment to our payment record and its project. Webhooks
  (`v2.dispute.*`) and a pull of every page (`POST …/disputes/sync`, at most
  every 30 s per organization; the widget asks on open) both write it.
- The company answers from the dispute in Financials (`respond` in
  `apps/finance/forms-in.js`): fight (a short letter, the
  evidence fields the card networks ask for by kind of reason, and files) or
  accept, saved as a draft and submitted (`PUT …/disputes/:id/response`,
  `manage_company_settings`). Evidence files are uploaded to the dispute
  (`POST …/disputes/:id/evidence`: PDF, images, Word or text, 10 MB each, 20
  in all), stored in the `dispute_evidence` media slot, readable only by people
  who manage company settings, and served only as downloads.
- **Nothing a company submits reaches the bank by itself.** Submitting emails
  FirstMate's staff (`payments/dispute_filing.ts`): every active platform
  administrator, or only `PAYMENTS_STAFF_EMAILS` when the server sets it. The
  email names the company, the amount, Forward's dispute number and the date,
  not the answer. Still not filed three days before the bank's date, they are
  emailed once more. An email that could not be sent is sent by the next
  comparison run. The person who submitted is notified when it is filed and
  when it is sent back. The simulator's disputes tell nobody.
- FirstMate staff (platform administrators) see every company's submitted
  responses under **Dispute answers to file** in Financials' settings, which
  nobody else is shown (`GET /staff/dispute-responses`), file each one in Forward's portal, then
  mark it filed or send it back with a note
  (`POST /staff/organizations/:org/disputes/:id/response`). A filed response
  can no longer change; Forward's own status then follows by the next pull or
  webhook. Run `npm run test:payments` and
  `tests/finance-settings-browser.test.mjs` (with `CHROME_PATH`) for changes here.

## A shared sandbox account (demo organizations, development only)

Forward cannot create an approved merchant account by API: a person finishes
the hosted application. So the demo organizations a Signup Suite launch makes
("Fully set up") all charge through **one Forward sandbox merchant account**
that a real organization boarded: `FORWARD_SHARED_SANDBOX_ACCOUNT_ID` (dev
env; defaults to the certification account until a dedicated "FirstMate Demo
Payments" account is boarded).

- `connectSharedSandboxAccount(orgId, { hideMerchantPortal })`
  (`payments/shared_sandbox.ts`) reads the account from Forward, refuses if
  Forward has processing off, turns on taking payments and merchant processing,
  and writes the organization's merchant config onto that account, approved,
  with `shared_account: true` and `approval_notified_at` set (no "Payments are
  on" notification). Readiness is then the ordinary answer: a demo payment is a
  real charge through Forward's card or bank element on Forward's sandbox.
  Refused on production data and against Forward's production API, and for an
  organization that has its own application or account.
- **Webhooks.** Several organizations name the account; the owner is the one
  without `shared_account`. Account and application events go to the owner. A
  payment, intent, refund, reversal or dispute event goes to the sharer named in
  `user_fields.organization_id` (every checkout sets it), else the sharer whose
  payment, intent or checkout id it echoes, else the owner
  (`findOrganizationByForwardIds`). The dispute pull keeps only disputes that
  name the sharer.
- **Merchant portal.** Forward's portal would show the shared account, not the
  demo company, so `merchant_portal_hidden` (set by the demo configuration
  through `hideMerchantPortal`, never a check for "demo") leaves Settings ›
  Financials › Payment account out and refuses the portal login.
- **What Settings › Financials shows.** The sharer copies the plan and gateway the
  account was boarded with from the owner's record and turns card and bank on.
  The shared account's id and the owner's bank are never shown to a sharer:
  `forward.display` (account label, plan name fallback, payout bank type and
  last four) is what the page shows instead, and the bank-accounts route
  answers from it without asking Forward. Display only: nothing charges, pays
  out or routes by it.
- **History.** The 18 months before launch are charges on the in-process
  simulator, dated in the past (`chargeSimulatorHistory`,
  `settleSimulatorHistory`, `disputeSimulatorHistory` in `providers/mock.ts`):
  each is a captured simulator charge with the plan's fees, recorded through
  `createPayment` with provider `mock` and the simulator's ids, refunded
  through the simulator (refunds follow the payment's own provider), paid out
  in one payout per day two business days later through the same
  `v2.payout.*` events Forward sends, and disputable. A payout keeps the date
  the processor made it. The simulator refuses on production data. The demo
  history calls these through `demoPayments(ctx)`
  (`development/demo-payments/index.ts`).

Run `tests/demo-payments.test.ts` (in `npm run test:payments`) for changes
here, and `scripts/demo-payments-sandbox-check.mjs` against dev (readiness,
card and void through Forward's element, the webhook reaching the demo
organization, a history refund at the simulator, the bank element).

## Webhooks

`payments/webhooks_forward.ts` verifies the Svix signature, routes by Forward
account, application, business or our organization id (`external_account_id`),
stores each event once and answers 200; only a failure to store answers 500.
The event is then processed from its stored row (`platform/webhook_inbox.ts`):
by the platform worker's `webhook-inbox-forward` task in a cluster, in the same
process otherwise. Processing is claimed, so one processor handles an event,
and a failure is recorded on the row and retried with backoff; the event is
marked processed only after its effects. A redelivery of an unfinished event
makes it due again and never applies it twice.
`v2.account.*` events (including the mandatory `v2.account.gateway_updated`)
re-read the account from Forward and keep `processing_enabled`,
`payouts_enabled`, account status and gateway MID current.

## Notices that never came

Forward sends a webhook again for about a day and switches an endpoint off after five days of failures. So the platform
worker compares (`payments/provider_reconcile.ts`, task `payments-provider-reconcile`, hourly; each merchant account every
six hours): payments, refunds, reversals and payouts from Forward's lists, bank payments still pending with us, and the
application, account, payout bank and disputes.

- A difference is not written there. It is queued as the event Forward would have sent (`queueForwardEvent`), so the
  webhook handlers write it, one at a time with real webhooks, and each still checks what is recorded. The message id is
  made from what differs (`reconcile:<id>:<type>`), so one difference is sent once.
- The first run looks back 45 days; later ones from three days before the last good run. A charge under ten minutes old
  is left alone. A run that failed changes nothing about where the next one starts. Its state is
  `payment_provider_sync/forward`.
- On a shared account a payment goes to the organization it names; payouts and what names nobody go to the owner.
- A payout event names no payments. They, and their fees, are read from Forward's ledger
  (`GET /transactions?payout_id=`, `readPayoutMembers`). A payout is recorded net of its fees, an older notice never
  replaces a newer one, `staged` is still on its way, and a payout the bank returns reopens the payments it had cleared.
- `PAYMENT_RECONCILE_DISABLED=1` on the worker switches it off. It reads every merchant config each hour ([the
  optimization backlog](../optimization-backlog.md#comparing-payments-with-forward-reads-every-merchant-config)).

## Scheduled autopay

`payments-autopay` runs hourly on the platform worker and charges what is due. It needs Forward's keys there: dev's
worker has them (checked 2026-12-29); production needs them on every role that charges.

## What Forward's sandbox can and cannot do

Walked on 2026-12-29 with new companies on dev: setup window, hosted form, instant approval, bank linked, document added,
back to our finishing page. The first payment ($123.45 by card, typed into Forward's element) was made by a company on
the shared account, because Forward still refused the new ones an hour after approval.

- A new account does not charge at first although it says it can (see the gate above); older accounts do.
- A linked bank stays `PENDING_VALIDATION`, so `linked` is never reached and payouts stay `staged`: a completed or
  returned payout is only seen on the simulator and in tests.
- No dispute can be made, and nothing answers one by API.
- Wallets need Forward's domain registration and Google's merchant id first.

## Tests

`npm run test:payments` (includes `tests/payments-forward-checkout.test.ts`,
which drives the real Forward adapter against a fake Forward API, and with
`CHROME_PATH` the statement PDF) and
`scripts/forward-checkout-ui-e2e.mjs` (the real UI against Forward's sandbox).

## Not built

- Open with Forward: that the bank page's address is meant to last; when a
  new account starts to charge and which event says so; an API for dispute
  answers; the Apple Pay domain file (see "Apple Pay and Google Pay").
- The FirstMate filing list reads every organization's disputes ([the
  optimization backlog](../optimization-backlog.md#dispute-filing-queue-scans-organizations)).
- Routing a payment-side webhook reads every organization's merchant config
  ([the optimization backlog](../optimization-backlog.md#forward-webhook-routing-reads-every-merchant-config)).
- Statements, sales tax, reminders and bills read whole collections ([the optimization
  backlog](../optimization-backlog.md#statements-sales-tax-reminders-and-bills-read-whole-collections)).
- Two full scans are listed in [the optimization backlog](../optimization-backlog.md#payment-checkouts-and-refunds-scan-collections):
  finding a checkout by payment id without its derived id, and listing a
  payment's refunds.
