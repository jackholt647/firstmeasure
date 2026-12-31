# Presentation modules

A presentation is the third kind of document module, beside documents and
workflows. A workflow (internal: measure, build line items, terms, review)
produces a presentation (a slideshow shown in person or sent to the customer,
where either side picks options and the price follows), which produces the
contract document the customer signs. The presentation is optional.

This is not the per-document `customer_presentation` display setting in
`public/v1/documents/presentation.ts`. Code for this feature is named
`presentation-*` under `public/v1/documents/modules/`.

## Decision: a module kind, bridged to the legacy document at both ends

The Docs tab's roofing proposal is one legacy document with a `workflow_ref`;
its steps write `params.*` and signing reads the same params. Rebuilding that
as chained module instances would mean rewriting the workflow and the signing
inputs. A bridge with no module identity would leave presentations outside the
shared contract (inputs, exports, code, layout, versions).

So a presentation **definition and instance are module records**
(`document_modules`, `document_module_versions`, `document_module_instances`,
kind `presentation`), and the two ends of the chain go through the documents
domain:

- **in**: creating a presentation captures the draft document's params (or a
  workflow module instance's export) into the instance inputs;
- **out**: producing the contract writes the chosen lines back onto a draft
  through `patchDocumentInstance`, then the existing send and signing run.

The roofing workflow's steps are unchanged. It gains one data field naming its
presentation.

## Representation

`ModuleDefinition` with `kind: "presentation"`:

- `renderer`: any valid DocModel. The owner's presentations are paged decks
  (`kind: "document"`, custom paper `{ w_pt, h_pt }`); a fluid `view` is also
  accepted. Structure is checked by the shared validator. Editor-owned fields
  (`page.transition`, `page.steps`, `page.notes`, `props.animations`,
  `props.part`, `metadata.presentation`) are not inspected and round-trip.
- `inputSchema`, `outputSchema`, `exports`: as for every module. Writable
  exports address `/inputs/...`.
- `source`: optional code. Without it the host prices and resolves the layout.
- `bindings`: must be empty (see Left out).
- `presentation`: `{ pricing: "scope" | "none", inputs, customer, contract }`.
  `inputs` declares the interactive inputs. Each names a writable export and has
  a kind (`scope_selections`, `variant`, `value`) and an audience
  (`internal`, `customer`). `customer.exports` is the read allowlist for token
  access. `customer.contract` is `review` (default) or `direct`.

`scopePresentationDefinition()` builds the standard contract: inputs use the
document param names (`scope_items`, `payment_schedule`, `tax_percent`,
`pricing_adjustments`, `measurements`, `customer`, `project`), choices live at
`/inputs/choices/{selections,variants}`, and `scope_items` is a private export.

## Editing

A presentation is edited in the shared editor frame ([visual editors](visual-editors.md), kind `presentation`):
`apps/documents/presentation-editor.js` is the source and the host, `doc-present/firstmate-presentation-editor.js` the
canvas. The slides are the page strip, Present is the main button.

- **Changes are a draft.** They are kept on the module record a moment after they are made
  (`modules/presentation-editing.ts`), and nobody presenting sees them. Publish writes them as the next version and
  clears the draft; the button is there only when there is something to publish. Saving never publishes.
- `/presentation-modules/:id/editing` (GET), `/draft` (PUT, DELETE) and `/publish` (POST) answer `{ presentation }`.
  `/editing` also answers `company`: the company's name, logo, colors and fonts and "your customer", which fill the slides
  while no proposal is open. The pictures of a slide are drawn from the same (`modules/presentation-picture.ts`). A save
  names the revision it started from; one made over somebody else's change is refused (`presentation_changed`) and the
  frame offers both.
- A newer library deck does not replace changes somebody has started.
- **The assistant** beside it is the flow `presentation_edit` (config library, `flow_template`). Its `presentation_*` tools
  (`modules/presentation-flow.ts`) work on the draft of the presentation that is open, in that conversation only. Adding,
  moving and removing slides is separate from changing what is on a slide. It publishes only when the person asks for it.

It opens in two places, the same editor on the same record: a proposal's menu (Edit presentation, over the project) and
Templates › Presentations (in the tab's own place: the host's `container`).

Run `tests/presentation-edit-flow.test.ts` and `tests/presentation-editor-browser.test.mjs` for changes here.

## The Presentations tab

Templates › Presentations lists the organization's presentations (`apps/documents/presentations.js`, beside
`marketing.js`; the list, search, Shown menu, New and the address are the studio's own). A card is the first slide
([thumbnails](document-thumbnails.md), kind `presentation`), the name, how many slides, and how many proposals show it,
named on hover. Its address is `studioSection=presentations`, with `studioDocument=<module id>` while one is open. The tab
is there for whoever may change the company's settings, with `documents.templates_studio`; the server checks every
request the same way.

- **New** starts from one of FirstMate's decks (`GET /presentation-decks`) or one blank slide, and opens the editor.
  `POST /presentation-modules` takes `{ deck_id?, name? }`; a name already taken gets a number. Such a copy is the
  organization's own: a newer library deck does not change it.
- **Duplicate** copies what the editor shows, unpublished changes included.
- **Rename** is there at once, in the published version and in the changes somebody has started. Those stay unpublished.
- **Archive** sets `status: "archived"` on the module record. It leaves the list (Shown › Archived brings it back into
  view, and Restore back for good); a proposal that shows it goes on showing it, and it can still be opened and published.
- Only decks are listed: a fluid view has no slides and the editor does not open it.
- The company's own **visualizations** are in the same list, as cards of their own kind ("Visualization"), and New offers one
  after the blank presentation. They open in the set builder, not the slide editor
  ([making your own](presentation-visuals.md#making-your-own)); FirstMate's own are found from a slide, not here.

Everything goes through `modules/presentation-library.ts`, which the published `studio.records.*` actions use too, so the
assistant does the same to a presentation as the menu does. "Which proposals show it" is read as a new draft finds it
(`namedPresentation`: the workflow's `completion.presentation`, else the template's `metadata.presentation`). There is no
screen yet for choosing which presentation a proposal shows: that name is set in the workflow's definition only.

Run `tests/presentation-library.test.ts`, `tests/presentations-tab-browser.test.ts`, `tests/studio-records.test.ts` and
`tests/document-thumbnails.test.ts` for changes here.

## Evaluation

Each change is one request: check revision, validate the pick, re-evaluate,
save with a compare-and-set, write a receipt. Nothing is required up front;
present values must match their schemas and absent required ones are reported
as `missing`.

1. **Host pricing** (`pricing: "scope"`). Selections are applied with the
   documents write-through (`applyScopeSelections`) and priced with
   `documentCheckoutPricing`, the same call the payment path trusts. Each
   alternative is repriced whole to give an exact `delta_cents`. The payment
   schedule resolves on the basis signing uses for receivables.
2. **Code**, if any, runs evaluate-only in the module sandbox with a broker that
   refuses every read and action. It adds outputs; it cannot replace pricing.
3. **Layout** resolves once per audience against declared exports only, so a
   slide cannot bind private state. Widget data for `doc.price_display`,
   `doc.choice_selection` and `doc.selection_review` comes from the document
   widget registry, keyed by node id.

Variant picks had no server writer. `applyVariantChoices` mirrors
`applyVariants` in `doc-workflow` (offered values, exclusions, unit price from
`variant_base_price`) and must change with it.

## State, permissions, evidence

State is the instance: captured inputs, last outputs, both resolved layouts,
and `presentation` metadata (source, shares, contract, submission).

| Actor | Authority | Can |
| --- | --- | --- |
| Staff, read | `view_projects` | read state and the change log |
| Staff, write | `manage_documents`, `manage_projects` or `manage_company_settings` | create, change, refresh, leave slides out for this customer, keep a drawing, produce the contract |
| Staff, issue | `issue_documents` | share, send the contract |
| Link holder | the share's public link | read customer exports; with `choose`, change customer inputs and submit |

Shares use `public-links` (random token, SHA-256 at rest, expiry, revocation,
allowed actions). The token is returned once to the sender. A customer never
receives raw inputs, private exports, shares, source or module identity, and
priced rows are an allowlisted projection without costs.

Every accepted change writes a `document_module_executions` record: actor
(user id, or share id with IP and user agent), the change, and for a selection
the set that was presented with its prices and what was chosen. The actor is
derived by the server, never taken from the request.

A share may name the slide it opens at (`slide`), its end (`expiresAt`) and recipients by email or phone; a text needs the
company's own `message`. A link that ends in
signing names its signer: a recipient with an email, or `contract.signer: "customer"` when there is none (a link to hand
over, a text), which means the customer the draft is for; with no email on file for them, the choice comes back for review. A **showroom link** has no instance behind it: it is a public link to the published version, filled in
with the company alone (`presentation-presenting.ts`). What a customer's page is sent has gone through
[slides kept back](presentation-visuals.md#slides-kept-back) first.

## What freezes when

- **Choosing** changes only the presentation. The draft is untouched.
- **Produce contract** writes the chosen lines (customer-selectability removed),
  mapped value inputs and `presented_choices` onto the draft, after checking
  that the document's own pricing totals what the presentation shows. It can be
  repeated while the document is a draft.
- **Send** issues the document as today (snapshot, signing package) and freezes
  the presentation. The snapshot carries `presented_choices`.
- **Signature** is unchanged: the first receipt locks the contract, and
  receivables use the accepted basis. A voided contract reopens its presentation.

The generic module routes refuse presentation instances, so choices cannot
bypass validation, evidence or the freeze.

## Workflow hook

A workflow definition may declare
`completion: { offers, default?, presentation?: { module_id, version? }, share_presentation_with_estimate }`
with offers from `present`, `send_estimate`, `send_presentation`. Publishing
validates the shape and that the module exists. A template can name one in
`metadata.presentation`. Sending the estimate directly needs nothing new.

## Left out

- Bindings on presentations. Token holders evaluate them, and anonymous
  evaluation has no data or action access. Data arrives by capture.
- A presentation produced by a presentation, and proposal option slots
  (`proposal_options`).
- Resending a share (create a new one).
- A UI, and the portal page a shared link lands on
  (`PRESENTATION_PORTAL_PATH`).
- In-person signing without issuing. Accept & sign issues the contract to the
  signer the presenter names (`contract/send` with `includePortal: false`, so no
  invitation email), then the customer signs on the presenter's screen through
  the documents presenter route (see document-signing.md). A send names its
  signers before the choices are written, so a refused send leaves the
  presentation's revision unchanged.

Tests: `tests/publication-presentations.test.ts` (runs in `npm run test:publication`).
