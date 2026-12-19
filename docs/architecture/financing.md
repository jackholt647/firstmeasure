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
| An offer's button | `GET /v1/financing/:orgId/go/:offerId` (302 to the offer's link) |
| Portal card | `financingPlacement(…, "portal")` in `publicCustomerPortalPayload` (`platform/api.ts`), drawn by `financingCardHtml` in `customer_portal/customer_portal.js` |
| Document block | widget `doc.financing` (`libraries/doc-widgets/firstmate-doc-widgets.js`), resolver in `documents/widgets/builtins.ts`; its `offer` setting links to the page (empty) or straight to the first active offer of a `type` (`personal_loan`, `home_equity_line`), with only that offer's disclosure |
| Email line | `sendDocumentLocked` (`documents/service.ts`); a send can pass `include_financing: false`; never on a private document |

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
- **Offers are data.** A new provider, a changed disclosure or a new link is a
  library edit on dev, not code.

## Not built yet

- Funding notifications. Impact can post conversions (Got Rate, Funding Form
  Submit, Funded Loan) to us; with `subId3` set to the project, a "Funded Loan"
  could tell the company and offer to send the invoice or payment link. Needs
  the postback set up in Impact and the homeowner's consent wording on the page.
- A per-send checkbox in the send dialog (the API's `include_financing`).
- Contractor terms accepted when a company turns financing on (the HELOC
  contract's "4th Party Integrations" clause asks for notice to Upstart
  Mortgage, diligence and similar terms).

Run `tests/financing.test.ts` for changes here.
