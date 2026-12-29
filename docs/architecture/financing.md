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
| Availability, placements, signed project reference, redirect | `financing/service.ts` |
| The page | `financing/page.ts`, served by `financing/api.ts` at `GET /v1/financing/:orgId` |
| An offer's button | posts the page's one form to `/v1/financing/:orgId/go/:offerId`; the answer is `renderFinancingHandoff`, which opens the lender's page by itself with no script |
| Page for one offer | `?offer=<offer id>`: that offer alone, an unknown id is a 404 |
| Portal card | `financingPlacement(…, "portal")` in `publicCustomerPortalPayload` (`platform/api.ts`), drawn by `financingCardHtml` in `customer_portal/customer_portal.js` |
| Document block | widget `doc.financing` (`libraries/doc-widgets/firstmate-doc-widgets.js`), resolver in `documents/widgets/builtins.ts`; its `offer` setting links to the page (empty) or straight to the first active offer of a `type` (`personal_loan`, `home_equity_line`), with only that offer's disclosure |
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
- **Nothing about the homeowner leaves.** The redirect adds only what an offer's
  `tracking_params` names: `org` (organization id), `placement`, and `project`
  (only from a reference signed for that organization). A reference opens
  nothing.
- **The lender's own look.** An offer's button takes its `color`, darkened until white text on it is 4.5:1
  (`financingButtonColor`). A lender without an approved logo is its name in plain type.
- **Offers are data.** A new provider, a changed disclosure or a new link is a
  library edit on dev, not code.

## Funding

A loan is paid to the homeowner, never to the company. What a company learns is a **financing record**
(`financing/records.ts`, collection `financing_applications`): one per project and offer, opened to applied to funded.

- **No record without a yes.** The homeowner ticks "Tell {company} when my loan is funded" on the financing page. Without
  it the click carries only the organization (`anonymousClickId`), and nothing about them is kept.
- **What is kept:** how far it got, when, and who said so (`lender`, `homeowner`, `company`). Never a rate, a refusal or
  what the lender approved.
- **The click id** is the only thing of ours a lender gets: letters and digits naming the organization and the record. It
  opens nothing; a notice that names one is believed because of how it arrived, not because of the id.
- **Every change goes through `changeFinancing`**, which says whether it changed anything. The same notice twice changes
  nothing, a late "applied" never moves a funded record back, and only the lender's own funded notice can be reversed;
  the record is then `check` and somebody asks the homeowner. Whoever tells people does it only when `changed`.
- **Funded is not paid.** No figure, invoice or payment reads the record. Financials shows it as a row with no amount
  (`financials/financing.ts` works out its state; `paid` is funded, paid for since and nothing left to pay), and Needs
  attention points at the invoice to send or the amount to invoice.
- An offer's `notices` name which of the network's events mean `applied` and `funded`; others are ignored.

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

- Funding notifications. Impact can post conversions (Got Rate, Funding Form
  Submit, Funded Loan) to us; with `subId3` set to the project, a "Funded Loan"
  could tell the company and offer to send the invoice or payment link. Needs
  the postback set up in Impact and the homeowner's consent wording on the page.
- Contractor terms accepted when a company turns financing on (the HELOC
  contract's "4th Party Integrations" clause asks for notice to Upstart
  Mortgage, diligence and similar terms).

Run `tests/financing.test.ts`, `tests/financing-page.test.ts`, `tests/financing-email.test.ts` and
`tests/customer-portal-financing-browser.test.mjs` for changes here.
