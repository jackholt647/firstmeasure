# Flow library: build plan

For the coordinator. The architecture is [flows](flows.md); this page is the order of work,
the files, the tests that guard each migration and what "unchanged behaviour" means for each
surface. Written 2026-11-27 from an audit of the code at `443657199`. Paths are relative to
`public/` unless they start with `docs/` or `tools/`; tests are under `public/v1/tests/` unless marked *(root)*, meaning the repository's `tests/`.

`TODO(style-inventory)`: merge the final style list into flows.md "The styles" and the style
files in phase 0–4 below. `TODO(slots-arch)`, `TODO(edit-mode-design)`: where buttons launch
flows (`start_flow`, New menu `flow:<id>`) and the dev edit mode for flows, merge from those
sessions; nothing here depends on them.

Every phase ships through the dev push router (platform lane for server code and browser
libraries; config library for library entries; measure-internal is untouched). Browser-only
iteration (styles, renderers) goes through the live layer first. Production is a separate,
authorized release per phase.

## Ground rules for every phase

- **Old data is read, never rewritten.** Published document workflow versions, form module
  versions and any `flow_versions` row stay byte-identical. Decoders are pure and grow by
  version; a run pins the decoder version it used.
- **A migrated surface keeps its entry points.** `FMDocWorkflow.mount`, `FirstMateGuidedSetup`
  players, `/v1/forms/public/*`, `/v1/forms/organizations/:orgId/staff-forms/*`, the closeout
  host object in the Project tab and `FirstMateFlows.mount` keep their signatures; each becomes a
  shim over the one player until phase 5.
- **Flag per surface.** `platform.flows_setups`, `platform.flows_closeout`, `platform.flows_forms`,
  `platform.flows_documents` (feature flags, default off on production, on for dev sandboxes once
  the phase's suites pass). Off means today's code path, untouched.
- **Golden comparisons before switching.** For each surface, a browser test drives the same
  definition through the old and the new path and compares the DOM text, the step titles in
  order, the network writes (paths and bodies) and screenshots at 1280×800 and 390×844
  ([review UI before reporting](../../AGENTS.md)).
- Run the suites named per phase yourself before submitting (regression is opt-in); add
  `--regression` for phases 3 and 4.

## Phase 0: foundations (dev only)

**Server: create**

| File | What |
|---|---|
| `v1/flows/contracts.ts` (rewrite) | Schema 2 (`schema_version: 2`, `style`, step `audience`/`when`/`agent`, block envelope with `key`, `fills`, `saves_to`, `when`, `each`), `produces`, `contract`. Issue paths as today. |
| `v1/flows/blocks/registry.ts` | `registerBlockKind`, `blockKind`, `listBlockKinds({ audience, surface })`, the envelope schema, audience and capability checks, `needs`. |
| `v1/flows/blocks/core.ts` | `say`, `note`, `ask`, `choice`, `buttons`, `outcome`, `group`. |
| `v1/flows/blocks/records.ts` | `contact`, `project` (server effects moved from `service.ts`). |
| `v1/flows/blocks/actions.ts` | `action` with `via: automation` (v1 path through `work/engine.ts`) and `via: action` (published action as the person, synchronous), `undo`. |
| `v1/flows/decode/index.ts`, `decode/flow-v1.ts` | Decoder dispatch by `{ key, version }`; `flow@1`. |
| `v1/flows/runs.ts` | Split out of `service.ts`: start, advance, back, forward, rollback, push, abandon; the idempotency key `flow:<run>:<step>:<block>:<sha256(input)>`; replay-a-path validation (used by forms in phase 3). |
| `v1/flows/events.ts`, storage | `flow_run_events` (append-only); new `flow_runs` columns; bump `schemaVersion`. |
| `v1/flows/styles.ts` + config library kind `flow_style` (`v1/config-library/kinds/flow_style.ts`) | Style entries: id, label, params with defaults, `offers`. Library entries `modal`, `panel`, `call_script`. |
| `v1/flows/fit.ts` | `styleFitIssues(flow, style)`: warnings with paths, used by the editor and `flows_*` assistant tools. |

**Browser: create**

| File | What |
|---|---|
| `libraries/flows/flow-player.js` (rewrite) | Runs, the block lifecycle (`mount` → `valid`/`hint`/`summary`/`value`/`destroy`), loading block and style modules on demand, one owner per step change (the setup player's generation counter). Keeps `FirstMateFlows.mount(el, { surface })` by mapping `surface` to a default style. |
| `libraries/flows/blocks/core.js`, `records.js`, `actions.js` | Renderers for the phase-0 kinds, moved out of the v1 player. |
| `libraries/flows/styles/modal.js`, `panel.js`, `call-script.js` | The v1 wrappers as styles. |
| `libraries/flows/flow-editor.js`, `flow-script-editor.js` | Palette from `listBlockKinds`, style picker with preview, fit warnings beside the field. |

**Guards:** `tests/flows.test.ts` (extend: schema 2, decoder `flow@1` round trip, back then forward
does not re-run an action or re-create a contact, changed input re-runs, rollback with `undo` and
with kept effects, push), `tests/flow-editor-browser.test.mjs`, `tests/call-flow-script-browser.test.mjs`,
`tests/customer-calls.test.ts`, `tests/lead-setup.test.ts`, `tests/automations-hub-model.test.mjs`,
`tests/route-access.test.ts` (new routes), `npm run check`.

**Unchanged behaviour (call scripts and workflows):** every v1 flow on dev plays the same steps
with the same text; a call's outcome pre-fills the same wrap-up (`callResultForOutcome`);
`flow.step.completed` and `flow.run.completed` fire with the same payloads; the New menu lists
the same `flow:<id>` items; the hub draws the same boxes and wires; the CRM worklist plays the
lead's open run. New: Back then Next no longer runs an action twice (a fix, called out in the
release note).

## Phase 1: setups (dev only; library data)

**Create:** `v1/flows/decode/guided-steps-v1.ts`; `v1/flows/blocks/module.ts` (allow list =
today's `FLOW_MODULES` and setup-step module paths, checked in schema and in the browser);
`libraries/flows/blocks/module.js` (the `mountModule` loader from `guided-setup.js`:
style tracking for live edits, `ctx.place`, `ctx.mountStep`); `libraries/flows/blocks/choice.js`
gains `tiles` (moves `choiceCss`, GP-46/GP-220); `libraries/flows/styles/setup-sheet.js`,
`setup-agentic.js` (sheet, `--gxs-fit`, `holdPage`, X-asks-before-skip, rise/lift, phone back
through `Portal.navigation.steps()`, agent room, `flyToTray`); in
`v1/guided-experiences/service.ts` resolving an experience into a flow definition with setup
steps injected, starting a run with `subject.experience_id`, linking `guided_progress.run_id`;
`guided_experience` library kind accepts `flow` beside `steps`.

**Then, one setup at a time,** lift the pages of each `handlesNavigation` module into flow steps
(order by size, smallest first): `sales-team-setup`/`team-setup`, `equipment-setup`,
`appointments-setup`, `comms-setup`, `workforce-setup`, `operations-path`/`operations-document`
(last: it embeds `FMDocWorkflow`, so it waits for phase 4's `document_stepper` or keeps the
embedded workflow as one `module` block with `needs.fill` until then). Rewrite each library entry
as schema 2 with a history note; hot-edit keeps working throughout.

**Guards:** `tests/guided-experiences.test.ts`, `tests/guided-experiences-dev.test.ts`,
`tests/guided-experiences-browser.test.mjs`, `tests/guided-experiences-flow-browser.test.mjs`,
`tests/setup-steps.test.ts`, `tests/setup-steps-browser.test.mjs`, `tests/setup-modules-contract.test.mjs` *(root)*, `tests/guided-setup-hot-edit-browser.test.mjs`, `tests/guided-setup-back-gesture-browser.test.mjs`,
`tests/guided-setup-fit-scrollbar-browser.test.mjs`, `tests/guided-setup-scroll-browser.test.mjs`,
`tests/setup-choice-tick-browser.test.mjs` *(root)*, `tests/setup-flow-heads.test.mjs` *(root)*, per setup:
`appointment-setup*`, `comms-setup*`, `equipment-setup*`, `checklists-setup.test.ts`,
`document-setup.test.ts`, `documents-setup-*-browser.test.mjs`, `operations-setup-browser.test.mjs`,
`operations-onboarding.test.ts`, `automations-setup.test.ts`, `labor-setup.test.ts`,
`pricebook-roofing-setup.test.ts`, `lead-setup.test.ts`, `config-library-guided-kinds.test.ts`.

**Unchanged behaviour (setups):** the same experiences play for the same people on the same
triggers, with the same variant buckets; no step count or progress bar; each step's title,
subtitle, copy keys and choices identical; the sheet's size at 1280×800 and 390×844 within 2px of
today (fit, fill, bottom sheet under 760px, never under two-thirds of the screen); Back returns
along the way taken, including the phone's back; Continue saves a setup step's answer with its
own action and a failed save stays on the step; the completion action receives the same
selections (and never a setup step's answer); agentic lines land in the same conversation, the
real assistant answers only when typed, and `flyToTray` hands over the same thread; hot edit swaps
a module in place with the spinner beside the X; `guided_progress` and `guided_events` rows are
the same.

## Phase 2: closeout

**Create:** `v1/flows/blocks/check.ts` + `libraries/flows/blocks/check.js`;
`v1/flows/blocks/widget.ts` + `libraries/flows/blocks/widget.js` (mounts `FirstMateWidgets`,
authorizes against the widget's source export, `each` over a published read); `action` `undo` for
`labor.list.finalize` = person-chosen `labor.list.reopen` only; `libraries/flows/styles/closeout-rail.js`;
config library `flow_template` `closeout` and `flow_style` `closeout_rail`;
`libraries/apps/materials/closeout.js` keeps its exports and host object and plays the flow when
`platform.flows_closeout` is on.

**Guards:** `tests/labor-completion.test.ts`, `tests/closeout-completion-browser.test.mjs`,
`tests/labor-work-order-documents.test.ts`, `tests/project-tab-labor-scheduling-off-browser.test.mjs`
(Pay out beside it must not change), plus a new golden closeout test (old dialog vs flow).

**Unchanged behaviour (closeout):** the same seven steps in the same order with the same
letters, icons, statuses and "not published" reasons; checks warn and never block; step f
finalizes each confirmed work order on its own with `labor.list.finalize` and the same idempotency
per work order, supports partial payout and **Cancel the rest…**; the checks are read again after
f; g closes with `project-closeout.close` and is refused while a work order is open, pointing back
to f; the `labor_completions` and `project_closeouts` records and events are identical; Back in the
flow never reopens anything.

## Phase 3: forms (production, flagged)

**Create:** `v1/flows/decode/form-v1.ts`; `v1/flows/blocks/public.ts` (`contact_details`,
`consent`, `appointment`, `property_measurement`, each `effects: declared`, with today's server
code called from `forms/` unchanged); `libraries/flows/blocks/public.js` (renderers moved from
`libraries/forms-embed/firstmate-forms-embed.js`); `libraries/flows/styles/public-page.js`
(presentation: header band/centered/plain, brand colors and font, progress bar/dots/none, one
step or all on a page, labels, success screen); in `v1/forms/` the public `GET` serves the decoded
flow beside today's shape, and `submit` replays the path through `flows/runs.ts` before
`submitLiveForm`; the forms editor's Build tab mounts the flow editor's block editing, Style the
`public_page` params.

**Guards:** `npm run test:forms`, `npm run test:forms:browser`, `npm run test:forms:frontend`,
`tests/flows.test.ts` (public audience refusals), `tests/route-access.test.ts`,
`tests/portal-tracking-pixels.test.mjs` *(root; the embed on portal pages)*, `tests/lead-receive.test.ts`.

**Unchanged behaviour (forms):** every published form renders the same questions, options,
wording, colors and steps; keys and embed code keep working without republishing; rate limits,
honeypot, retry identity (same lead and appointment on retry), measurement signing and fallback,
slot re-check and booking, `estimate_error`, the confirmation email, `form_submissions`,
`form_activity` counts, `lead.form.submitted` and `lead.instant_estimate.generated`, staff entry
from the New menu with `manual_lead`, the frozen module instance on projects with Documents; the
public response never includes project or staff data. Nothing about a visitor is stored before
submission.

## Phase 4: document workflows (production, flagged, last)

**Create:** `v1/flows/decode/document-workflow-v1.ts` (including `when_expr` through the document
model's evaluator, `audiences.customer.hide_steps`/`theme`, sections → `group`);
`v1/flows/blocks/documents.ts` (the 21 kinds per the mapping table; `validate_write` rules move
here and `documents/workflows/kinds.ts` delegates to it); `libraries/flows/blocks/documents.js`
(renderers moved **unchanged** from `firstmate-doc-workflow.js`, adapted to the block contract:
`validate` → `valid`); `libraries/flows/styles/document-stepper.js` (step list, pinned and
collapsible preview, `onStepTitle`, `phoneSteps: 'bottom'`, `onBackFromFirst`, `footer: false`,
one-step layout, `fm:doc-workflow:opened`); `produces` in runs (fills through
`saveDocumentInstance` as typed, `workflow_state.run_id`); `FMDocWorkflow.mount` becomes a shim
that decodes and plays when `platform.flows_documents` is on; a read-only export of a sample of
production workflow versions into golden fixtures (no customer values, definitions only).

**Guards:** golden decoder tests over every `config-library/snapshot/document_workflow/*.json`
entry and the production sample; `tests/documents-api.test.ts`, `tests/document-as-sent-editing.test.ts`,
`tests/documents-versions.test.ts`, `tests/document-signing.test.ts`, `tests/document-presented-signing.test.ts`,
`tests/document-payment-checkout.test.ts`, `tests/documents-back-control-browser.test.mjs`,
every `tests/doc-workflow-*-browser.test.mjs`, `tests/document-workflow-content-blocks-browser.test.mjs`,
`tests/calculations-workflow-browser.test.mjs`, `tests/customer-portal-v2.test.ts`,
`tests/customer-portal-writes.test.ts`, `tests/roofing-sales-documents.test.ts`,
`tests/instant-roofing*.test.ts`, `tests/full-house-workflow.test.ts`,
`tests/publication-modules-*.test.ts`, `npm run test:payments`.

**Unchanged behaviour (document workflows):** every existing document opens on the same step
with the same completed steps; the same items, labels, sections and conditions show for the same
data and audience (internal, field, customer); each write reaches the document instance with the
same path and value and records the same revisions; the live preview, pinned or collapsible,
behaves the same; signature and payment produce the same e-sign packages, seals, prepared
checkouts and payment records; `generate_document` makes the same document; the customer portal
shows the customer steps only; "Edit manually" and `/as-sent` are untouched.

## Phase 5: retire

Remove the shims, `documents/workflows/kinds.ts`' own registry, the forms embed's renderer, the
setup players' step code and v1 storage paths no run reads. Decoders stay. Guards: everything
above, plus `npm run check` and a search that nothing imports the removed files.

## Open decisions for Jack

None blocks phase 0.

1. Styles: the final list and which are organization-selectable (`TODO(style-inventory)`).
2. Should organizations author their own styles, or only pick ours and set parameters?
3. Document `when` expressions: keep `when_expr` for decoded definitions only (proposed), or
   also let new document flows write expressions?
4. Rollback: is "effects are kept and listed unless the block declares `undo`" right, or should
   some effects (texts, to-dos) block going back past them?
5. Push to open runs: who may push (flow editors, proposed) and should a customer-facing document
   run ever be pushed?
6. Public runs are stored only at submission (proposed, keeps forms' privacy rule); abandoned
   public runs stay anonymous counts.
7. Closeout as an organization-editable template (proposed: platform data, not copied) or editable
   per organization like other flow templates?
8. Signup pages: is the signup journey's page sequence in scope as a flow (style `signup_panel`), or
   only its look as a style for other flows?
9. Agentic room for every staff flow: may any flow in a style with agent room open the assistant
   (proposed: yes, in a `flow:<id>` conversation), or setups only?
10. Order: setups before forms and documents (proposed, lowest production risk first) versus
    documents first for the deliverable work.
