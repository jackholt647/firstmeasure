# Customer financing

Homeowners can see financing options from a company's customer portal, its
documents (printed and online) and its document emails. Every one of those
**placements** leads to one **FirstMate financing page** for the company, which
lists the **offers** (to start, Upstart's personal loan and Upstart Home
Lending's HELOC through our Impact affiliate contracts). Homeowners apply with
the lender directly; FirstMate and the company never lend or arrange a loan.

## Pieces

| Piece | Where |
|---|---|
| Offers: provider, product, the provider's approved copy, required disclosures, tracking link | config library kind `financing_offer` (`config-library/kinds/financing_offer.ts`) |
| Placement and page copy | config library kind `financing_placement`, entry `default` |
| Availability, placements, signed project reference, what a choice sends the lender | `financing/service.ts` |
| The page | `financing/page.ts`, served by `financing/api.ts` at `GET /v1/financing/:orgId` |
| An offer's button | `POST /v1/financing/:orgId/go/:offerId` (the page's form: `p`, `placement`, `tell`), a page that moves on to the offer's link; the same address by `GET` only leads back to our page |
| Page for one offer | `?offer=<offer id>`: that offer alone, an unknown id is a 404 |
| A loan's record, steps and who is told | `financing/records.ts`, `financing/progress.ts` |
| The lender's notices and Impact's API | `financing/notices.ts`, `financing/impact.ts` |
| The homeowner's portal, staff's actions and data, the simulator | `financing/portal.ts`, `financing/publication.ts`, `financing/simulate.ts` |
| Portal card | `financingPlacement(…, "portal")` in `publicCustomerPortalPayload` (`platform/api.ts`), drawn by `financingCardHtml` in `customer_portal/customer_portal.js` |
| Document block | widget `doc.financing` (`libraries/doc-widgets/firstmate-doc-widgets.js`), resolver in `documents/widgets/builtins.ts`; its `offer` setting links to the page (empty) or to the page showing only the first active offer of a `type` (`personal_loan`, `home_equity_line`), with only that offer's disclosure |
| Email line | `documentEmailFinancing` (`documents/service.ts`), the same text in the email and in the send dialog's preview; the dialog's Financing options box sends `include_financing: false` to leave it out; never on a private document |

## Switches

`financing.offers` (Customer Financing) is the organization's switch and the
page's gate. Each placement has its own child switch: `financing.portal`,
`financing.documents`, `financing.email`. All are off by default; the Signup
Suite's fully set up roofing preset turns them on. Nothing about financing is
decided by a configuration id.

## Rules

- **Disclosures sit beside every placement.** Each active offer's
  `placement_disclosure` is printed next to the QR code, the button, the portal
  card and the email line, always visible (never a tooltip or a fold). The page
  shows each offer's full `disclosure` under it.
- **Only the provider's approved copy.** An offer's `headline`, `body` and
  `facts` come from the provider's copy bank. Placements say only that
  financing is available. Never write rates or "up to" amounts into copy.
- **A QR code on every document, a button only online.** The document block
  draws a QR code in the template editor, in every printed copy and every
  download (PDF), and a button only when the document is viewed online (the
  portal, a sent page). It is half a portrait page wide by default; the code
  sits beside the words when there is room and above them when narrow (a
  container query), and the block grows to its text.
- **The page is FirstMate's.** It names the company (name and logo, what it
  prints on a proposal) and the providers, says FirstMate may be compensated,
  and that neither FirstMate nor the company lends. A provider's logo is used
  only as an asset in its offer entry, as its licence allows.
- **Nothing about the homeowner leaves.** A choice adds only what an offer's
  `tracking_params` names: `click` (the click id below) and `placement`. No
  organization or project id is sent in the clear. The project reference in our
  own links is signed and opens nothing.
- **Only a choice on the page reaches a lender.** A placement, a document block
  set to one offer and the offer's own address all lead to our page. Never open
  an offer's real link to try something: it is a false affiliate click.
- **The lender's own look.** An offer's button takes its `color`, darkened until white text on it is 4.5:1
  (`financingButtonColor`). A lender without an approved logo is its name in plain type.
- **Offers are data.** A new provider, a changed disclosure or a new link is a
  library edit on dev, not code.

## Funding

A loan is paid to the homeowner, never to the company. What a company learns is a **financing record**
(`financing/records.ts`, collection `financing_applications`): one per project and offer, opened to applied to funded.

- **No record without a yes.** The homeowner ticks "Tell {company} when my loan is funded" on the financing page, which
  asks only when it was opened from a project's own link. The words and their note (`page.consent`, `page.consent_note` of
  the placement entry) are kept as they were shown. Without it the click carries only the organization
  (`anonymousClickId`), and nothing about them is kept. A staff preview of the portal links without the project.
- **What is kept:** how far it got, when, and who said so (`lender`, `homeowner`, `company`). Never a rate, a refusal or
  what the lender approved.
- **The click id** is the only thing of ours a lender gets: letters and digits naming the organization and the record. It
  opens nothing; a notice that names one is believed because of how it arrived, not because of the id.
- **Every change goes through `advanceFinancing`** (`changeFinancing` plus telling people), which says whether it changed anything. The same notice twice changes
  nothing, a late "applied" never moves a funded record back, and only the lender's own funded notice can be reversed;
  the record is then `check` and somebody asks the homeowner. Funded and `check` notify, once, the people who hold
  `manage_project_billing` for that project and see its branch.
- **Funded is not paid.** No figure, invoice or payment reads the record. Financials shows it as a row with no amount
  (`financials/financing.ts` works out its state; `paid` is funded, paid for since and nothing left to pay), and Needs
  attention points at the invoice to send or the amount to invoice.
- An offer's `notices` name which of the network's events mean `applied` and `funded`; others are ignored.

### The lender's notices

Impact, the network behind the links, sends `GET` or `POST /v1/financing/notices/impact`. Its notices are **not signed**:

- The secret `IMPACT_NOTICE_SECRET` must come in the `x-impact-notice-secret` header. Without one configured the route is
  404; a wrong one is 401. The click id must be one we gave out.
- Read: `action_id`, `status` (`PENDING`, `APPROVED`, `REVERSED`), the event's name (`event_name`) and `subId1`. The offer's
  `notices` map the name to a step, whatever its capitals and spacing. Anything else is answered 200 and not kept: Impact
  also sends payouts and amounts.
- Stored once per action and status in the webhook inbox and handled by the worker (`webhook-inbox-impact`), which empties
  the payload. A reversal that came before its own funding wins. A made-up click id is settled, not tried again.
- With `IMPACT_ACCOUNT_SID` and `IMPACT_AUTH_TOKEN` the action is read from Impact's API and **the API is believed over the
  notice**; while it cannot answer, the notice waits. Impact does not promise to send a notice again, so
  `financing-notices-poll` reads what changed in the last three days every hour. We stay under 400 of its 500 requests an
  hour. Without the credentials the notice alone counts.

A record goes on being followed when the switches or the offer are turned off later: the homeowner was promised it.

### Paying automatically once it is funded

Off unless the placement entry has a `charge` part (`days` to wait, and the sentence agreed to, which must name `{{limit}}`
and `{{days}}`). The usual way stays a payment link. On their portal a homeowner may choose a card or bank account and the
most that can be charged, never more than the project owes then. It is a `payment_autopay` record with `waits_for`
([payments](payments.md)), and:

- it starts `days` after **the lender or the homeowner** said the loan is there. The company's own word does not start it,
  and nothing starts on `opened`, `applied`, `check` or `closed`;
- it charges only what is due, and skips an amount larger than what is left of the limit;
- the homeowner cancels it at any time, with every switch off too: then nothing is charged, and their portal keeps the
  loan they shared with **Turn off**, without the offers. The company can pause it or take it off, never change
  the method, the limit or the words.

### Staff, assistant, simulator

Actions `financing.record.funded`, `.close`, `.reopen` (`manage_project_billing`) and `financing.settings.save`
(`manage_company_settings`, through the ordinary capability writer); data `financing.records` (`view_financials`), without
the click id. `POST /v1/financing/simulate` `{ project_id, offer_id, step }` plays `opened`, `applied`, `funded` and
`reversed` for the development tools audience, and refuses production data.

## What the homeowner sees

- **The page** has one tick box for all its offers, off until ticked, and only from a project's own link (`ref`). Its
  words are `page.consent` and `page.consent_note` of `financing_placement`; without them nobody is asked. Enter on the
  box presses no lender's button (the form's first button goes nowhere).
- **The portal card** (`financingCardHtml`) is the offers until there is a record. Then it is Opened, Applied, Funded;
  "My loan came through" for a notice that is late; and, once funded, Pay now for what is owed, into the document's own
  payment. A guest, a preview and the homeowner's other projects see only the offers. Every part is a fold that is
  always there, so a change is patched in and moves (`syncFinancingCard`); the card is read again once when the
  homeowner comes back from the lender's tab.
- **Paying automatically** opens the shared payment form with `agreement: { text(amountCents) }`: nothing is charged,
  the person sets the most that can be charged and ticks the exact sentence, and the card or bank entry stays shut until
  they do. Another amount clears the tick.

## Not built yet

- Contractor terms accepted when a company turns financing on (the HELOC
  contract's "4th Party Integrations" clause asks for notice to Upstart
  Mortgage, diligence and similar terms).

Run `tests/financing.test.ts`, `tests/financing-records.test.ts`, `tests/financing-funding.test.ts`,
`tests/financing-autopay.test.ts`, `tests/financing-page.test.ts`, `tests/financing-email.test.ts` and
`tests/customer-portal-financing-browser.test.mjs` for changes here.
