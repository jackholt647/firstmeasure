# Forms

Forms are the platform's embeddable intake surface: a company builds a form
from blocks, publishes it, and puts it on any website, a FirstMate site, or a
shareable link. A submission always creates a lead; depending on its blocks it
can also book an appointment and show a calculated price estimate.

Forms are industry-neutral. Nothing in the engine knows about roofing or any
other trade; trade-specific behaviour is seed content (templates and
measurement sources) that an organization edits like anything else.

**Forms are public flows** (decided 2026-11-27; [flows](flows.md), "Forms are public
flows"). A form is a flow with `audience: public`, played in the `public_page` style, that
`produces` its compiled estimator module. Until the flow library's forms phase lands
([build plan](flows-build-plan.md), phase 3) the code below is what runs; after it, the
definition is a schema-2 flow, form blocks are flow block kinds (`ask`, `contact_details`,
`consent`, `appointment`, `property_measurement`, `say`), published forms are read through the
`form@1` decoder and never migrated, and everything this page says about the public boundary,
routes, keys, rate limits, booking, measurement, staff entry and submissions stays true. A new
capability is then a flow block kind that allows the `public` audience, never a form-only block.

Code: [`public/v1/forms`](../../public/v1/forms/README.md) (API),
`public/libraries/forms-embed` (public renderer), `public/libraries/forms-api`
(authenticated client), `public/libraries/platform-widgets/forms-widgets.js`
(the preview and submissions widgets), `public/libraries/apps/settings/forms.js`
(the list and starting points, in Templates › Forms since GP-728; Views settings shows it too),
`public/libraries/apps/settings/form-editor.js` (the editor, GP-754).

## Model

A form definition is `{ presentation, steps, calculation, settings }`.

- **Steps** are screens. Each holds **blocks**: `contact`, `address`, `text`,
  `paragraph`, `number`, `select`, `multi_select`, `boolean`, `date`,
  `appointment`, `property_measurement`, `consent`, `content`. A `consent`
  block with `sms_opt_in` also records an SMS opt-in for customer care when
  ticked, with its label as the disclosure ([opportunities](opportunities.md#intake)).
- A block that collects a value has a `param`, its answer key. Blocks and steps
  can be shown conditionally with `visible_when` over earlier answers.
- **Calculation** is optional. `pricing` mode is a declarative price table
  (a quantity taken from an answer or measurement, priced options, percentage
  adjustments). `code` mode is author-written JavaScript.
- **Settings** hold what happens on submission: who is notified, the
  confirmation email, a tracking key.

There are no form "types". Appointment, estimate and contact forms are
templates that arrange the same blocks. A new kind of form is a new template; a
new capability is a new block kind: today registered in `forms/contracts.ts`,
rendered in the embed and added to the editor's block editor; once forms are
flows, a [flow block kind](flows.md#the-block-registry) whose audiences include
`public`.

Templates are [config library](config-library.md) entries of the kind
`form_template` (`config-library/kinds/form_template.ts`), edited as data on
dev, not in code: the picker card (name, description, icon, category,
industry, `requires`, `sort_order`) and the `definition` a new form starts
as. `forms/templates.ts` reads them. A save checks the definition with
`formDefinitionSchema`, that `requires` covers what the blocks need
(`requiredFormFlags`) and names real `lead_forms` capabilities, and that
measurement sources exist. A form copies its template once and has no tie to
it, so organizations keep no copies to report or reset.

## Forms are document modules

Publishing compiles the definition into a **workflow document module**
(`forms/compile.ts`) and stores it content-addressed through the document
module store:

| Form | Module |
| --- | --- |
| Answers | `inputSchema`, and the `answers` read export |
| Blocks and steps | `workflow` (the document workflow definition contract; blocks are workflow item kinds) |
| Calculation, with its price table inlined | `source` |
| Estimate | `outputSchema`, and the `estimate` read export |

So a published form — questions and pricing together — is one immutable
version. Editing a live form changes only the draft; visitors keep the last
published version until the draft is published again.

When a submission produces an estimate and the organization has Documents
enabled, the submission is also recorded on the new project as a **frozen
instance** of that module version, with the answers as inputs and the estimate
as its evaluated output. Staff see it with the project's other workflow
instances, and it can feed documents through the normal `document-modules`
provider.

Form block kinds are registered in the shared workflow item-kind registry on a
`forms` surface, so they validate inside module workflows without appearing in
the document workflow editor.

When forms become flows, the module stays: the flow `produces` it, its
`inputSchema` is the flow's contract, and published module versions are read
through the flow decoder (`form@1`), never rewritten.

## Calculations on anonymous requests

This boundary is the flow library's `public` audience rule: a public flow may
hold no block that reads organization data or runs an authored action; only
blocks with a fixed, platform-owned effect (appointment, measurement, consent)
are allowed ([flows](flows.md#audiences)).

A public submission runs tenant-authored code, so the boundary is deliberately
narrow:

- The calculation runs in the existing document-module sandbox (QuickJS in a
  worker, bounded time and memory), **evaluate-only**.
- Its broker exposes **no** data reads and **no** actions. The only inputs are
  the validated answers and the parameters inlined at publish time. A form
  calculation cannot reach organization data or cause an effect.
- Output must match the estimate contract in `forms/contracts.ts`
  (`{ currency, low, high, options?, quantity?, adjustments?, disclaimer? }`).

This is why form calculations declare no publication bindings. Reading live
organization data (for example pricebook items) from a public calculation would
need a new anonymous execution kind in the publication layer; that is a
separate design decision and is not implemented.

## Measurements

A `property_measurement` block names a **measurement source**
(`forms/sources.ts`) that turns the visitor's address into typed values. The
first source, `solar_roof`, measures roof area and steepness from imagery. Its
values land under the block's `param` (for example
`measurement.roof_area_sqft`), where pricing and conditions read them like any
other answer.

The measurement shown to the visitor is HMAC-signed and returned with the
submission, so pricing uses exactly what the visitor saw without a second
provider call. Client-supplied values are ignored; an invalid or missing token
makes the server measure again, and an unavailable measurement falls back to the
pricing's typical size. Provider keys never leave the server.

## Appointments

The `appointment` block selects one of the organization's **appointment types**
(the presets in Settings → Scheduling). Duration, arrival window, departments,
staffing and working hours all come from that type; the block adds only
web-facing limits (minimum notice, how far ahead to book).

- Availability calls `previewAppointment`, the engine behind staff booking,
  planned against the address the visitor entered.
- Submission re-checks the slot, creates the lead, then calls
  `bookPlannedAppointment`: the same writer staff use. The result is a real
  scheduled event with assignees, customer visibility, confirmation and the
  `project.event_scheduled` work event.
- If the slot is taken before submission, the visitor is asked to choose again
  and no lead is created. If booking fails after the lead exists, the lead is
  kept and marked with the requested time for staff to confirm.

Multi-day and recurring appointment types cannot be booked from a form.

## Public surface

With the organization switch `platform.flows_forms` on, the public `GET` also serves the form as a flow and the
embed plays it with the flow library's `public_page` style; `submit` replays the visitor's path on the server first.
Keys, routes and embed code are the same. See [flows](flows.md#what-phase-3-built-2026-12-07-forms-dev-flagged).
A form may list **allowed websites** (`embed.allowed_domains`, on the record, no publish needed): public requests
from any other site's `Origin` are refused with 403 `form_domain_not_allowed`; the hosted link and direct requests
always work.

| Route | Purpose |
| --- | --- |
| `GET /v1/forms/public/:key` | The published form: presentation and blocks only |
| `GET /v1/forms/public/:key/availability` | Open times for an appointment block |
| `POST /v1/forms/public/:key/measurement` | Measure and preview a property |
| `POST /v1/forms/public/:key/submit` | Validate, price, create the lead, book |

- The **key** encodes the organization and form, so a request resolves in one
  read, and carries a secret segment. Resetting it revokes every embed and link.
- Every public route is rate limited per visitor and per form; the measurement
  route, which reaches a metered provider, is the tightest.
- Limits key on the visitor's address: the right-most public entry of
  `X-Forwarded-For` when the request arrives through our own proxies.
- Submissions carry a client id that the embed keeps across retries. The lead
  and the booking get identities derived from it, so a retry after a lost
  response resolves to the same lead and appointment instead of repeating them.
- A honeypot field drops bots silently; the server re-validates every answer
  against the published definition and discards answers to hidden blocks. A
  "show when" rule may only depend on an earlier block, so browser and server
  always agree on what is shown; publishing rejects forward references.
- A calculation that fails (nothing measurable, no matching option, a timeout)
  never fails the submission: the lead is created with `estimate_error` and the
  visitor is told pricing will follow.
- The confirmation email goes to an address the visitor typed, so it carries
  only company-authored text and computed values. The visitor's name is used in
  the greeting only when it is plainly a name.
- Responses never include project or staff data. Scheduling configuration,
  notification roles and field mappings never leave the server.

## Where answers go

- A lead via `receiveLead` (`source: "web_form"`, or `manual_lead` from staff
  entry), with the answers, estimate and source page under `form_submission`.
  Intake routing runs and `lead.received` fires as for any lead, so lead
  routing, scoring and the organization's rules act on it.
- A `form_submissions` record, listed in the form's Submissions tab.
- Blocks with `maps_to` write the project's declared custom fields through the
  `custom-fields.project.write` action.
- `lead.form.submitted`, and `lead.instant_estimate.generated` when priced.
- A confirmation email to the visitor when the form enables it.

Follow-ups (email, field mapping, the module instance) run after the visitor's
confirmation is returned and never fail the submission.

## Staff entry

A form can be filled in by the team as well as by visitors. `settings.staff`
(`enabled`, `only`, `label`, `role_ids`) offers the published form in the
portal's **New** menu, under its label (New › Lead, New › Service call). That
is how a call-in or walk-in lead is entered: there is no fixed "new lead"
form, so what a company asks a caller is the form it builds. The Call-in lead
template (`call_in_lead`) is a starting point.

| Route (`/v1/forms/organizations/:orgId/…`) | Purpose |
| --- | --- |
| `GET staff-forms` | The forms this person is offered |
| `GET staff-forms/:formId` | The published form, as the public route gives it |
| `GET staff-forms/:formId/availability` | Open times for an appointment block |
| `POST staff-forms/:formId/measurement` | Measure and preview a property |
| `POST staff-forms/:formId/submit` | Create the lead, book, map fields |

- Every staff route needs `manage_projects` (a submission makes a project) and
  the form's branch within the caller's branch scope. `role_ids` limits who is
  offered the form; empty means everyone who may create projects, and
  administrators are offered every staff form.
- A submission runs the same code as a website submission (`submitLiveForm`):
  the same validation, booking, field mapping, events and retry identity. It
  differs only where a person is involved: the lead's source is `manual_lead`
  with the form's name as provider and `entered_by_user_id`, the change is
  recorded as made by that person, there is no honeypot, a consent block
  records who took the consent, and the response carries `project_id` so the
  portal can open the lead.
- `only` keeps the form off the website: the public routes answer 404, no
  embed code is shown and the website builder does not list it.
- In the portal, `libraries/forms-staff/forms-staff.js` lists the offered forms
  for the New menu (`form:<id>` modes in `portal/index.php`, placed after
  Project unless `platform.new_button_items` places them) and opens one in a
  modal with the public renderer over the staff routes. After saving, the
  person can open the lead or enter another.
- Which scope a staff lead starts is intake routing's decision, as for any
  lead.

## Authoring

**The library** (GP-584) is one title ("Create your first form", or "Forms" with
the list once there are some) and a dense grid of starting points: "Create your
own" first (an empty form the builder's agent builds from what the person says;
the copy never says AI), then the `form_template` entries, each colored by its
category and tagged by where it goes (`Embed`: a website or a link; `Staff`: the
New menu) and what it does (Lead, Booking, Estimate). No descriptions. A pick
creates the form and opens its builder.

**Where it is** (GP-728): Templates › Forms (`documents/studio.js`, section `forms`, between Websites and Portal),
not Settings. Templates mounts the library with `look: 'templates'`: the forms, call scripts and staff workflows are
Templates' icon tiles (as its Workflows) with a "…" menu (Edit, embed code, Duplicate, Delete; Archive or Restore for
a flow), and Templates' New opens its New workspace (`studio_new`) offering the library's starting points
(`makeOptions()`; without the agent, `create()` shows them in a dialog). The starting-point grid is the page only
while there is nothing yet. A form's editor opens in Templates' editor space (`ctx.workspace`), as a template does.
The list has website forms only (GP-754); workflows and call scripts are Templates › Workflows'. The mount's handle gives
the page its rows (`rows()`), search (`query(text)`) and "Shown" (`shown()`, for `AppSlots.shown`). The section shows to those with
`manage_company_settings` while `platform.website_embed_import` and a `lead_forms.*` switch are on (the old Settings
gate); old Settings links (`sub=forms`, a `form:<id>` in them too) open it. Views settings has it as a page, where the
editor uses `FirstMateSettingsFullScreen`.

**The form editor** (GP-754, `FirstMateFormEditor.open`) edits a form on the form itself; there is no Build and no
separate preview. Around it is the frame every visual editor has ([visual editors](visual-editors.md);
`EF.workspace` and `EF.head`, kind `form`, flow `flow_template/form_build`, one conversation per form), and without
the assistant it stands alone.

- **The canvas is the public runtime.** The embed is asked to draw the draft for editing (`edit` in
  `FirstMateForms.render`): the page shown, every block of it whatever its conditions, with sample answers on the
  thank-you page. It plays the form the way the company's visitors get it (`plays_as_flows` in
  `GET /v1/forms/organizations/:orgId/context`), as a flow decoded in the browser by the generated
  `libraries/flows/form-as-flow.js` (the server's own decoder; rebuild with `scripts/build-browser-conditions.ts`) or
  with the embed's own renderer. The editing hooks do nothing on a visitor's page. The form keeps its own colors in dark mode.
- **One tray** holds the settings of what was clicked. What is shown is a **place**: `form` (look, steps, the team's
  entry, tracking), `intro`, `step:<id>`, `item:<id>`, `buttons`, `done` (the thank-you page, who is told, the
  confirmation email), `prices`, `embed`, `issues`. `show(place)`, the assistant's `agentic_flow_show` with
  `set.place`, and `about()` (what the assistant is told is chosen) all use it. A block kind's settings are one entry
  in `KINDS`; a new kind adds its entry, never a mode.
- **Logic is where it belongs**: "Show when" on the step, block or price it is about, with the rules' one editor
  (`rules()`), and a mark on the block that jumps to it. Prices are edited on the thank-you page, where visitors read them.
- **"+"** between blocks offers the server's block catalog (`context.blocks`) and the words missing on that page. Blocks
  are dragged, also onto another step; steps are the strip above the form; words are typed where they stand (on a phone,
  in the tray).
- **Modes** are Edit, Try it (the same runtime on the draft through the preview routes, nothing sent) and Submissions.
  Widths, undo and Settings are the head's tools; the code for a website, pausing, duplicating and deleting its menu.
- **Saving**: every change is a draft save (`EF.saver`), one undo step per change and one for all an assistant's reply
  changed. Opening a form writes nothing. Publishing shows what is left to finish, each item leading to its place.

The agent gets the form every turn from `forms/form-flow.ts` and changes it with the forms tools; the editor saves
before each turn and reads the form again after each reply.

The **form preview widget** is the real public embed running the unsaved draft
through authenticated preview routes (`/v1/forms/organizations/:orgId/preview/*`).
Submitting in the preview prices the answers and creates nothing.

Run `npm run test:forms`, `npm run test:forms:browser` and `npm run test:forms:flows:browser` for changes here.

## Widgets and the assistant

Two registered platform widgets (`forms-widgets.js`, declared in the widget
catalog, authorized against the `forms.catalog` publication export):

- `forms.preview` — the live, clickable preview of a form's draft. It follows
  the saved draft, so it refreshes when the form is edited anywhere.
- `forms.submissions` — views, starts, completion, the step funnel, how each
  question is answered, average estimates, bookings and recent submissions.

The editor's Submissions is this same renderer.

There is no separate forms agent. `forms/assistant.ts` gives the shared
FirstMate assistant forms tools (`forms_list`, `forms_building_blocks`,
`forms_get`, `forms_create`, `forms_save`, `forms_test_estimate`,
`forms_publish`, `forms_insights`, `forms_show`), so a form can be built or
changed from any conversation; the assistant places the preview or submissions
widget beside the chat. `forms_save` validates a complete definition and saves
the draft; only `forms_publish` changes what visitors see.

The editor's conversation is that same assistant in the agentic flow
`form_build` (above); there `forms_show` places nothing, since the form is
beside it (`agentic_flow_show`). The older private conversation
whose subject is `form:<id>` (`POST /v1/forms/organizations/:orgId/forms/:formId/conversation`)
is kept for conversations already in it; the settings editor no longer opens it.

## Brand

A form follows the company brand until someone gives it its own: accent color
(`use_company_colors`), font (`use_company_font`) and logo. Followed values are
resolved from the organization's branding when the public form is read, so a
rebrand reaches published forms without republishing.

## Activity

The embed reports anonymous counts — a view, a start (first answer) and each
step reached — to `POST /v1/forms/public/:key/activity`. They are stored per
form per day in `form_activity` and combined with submissions by
`forms/insights.ts`. No visitor identity is recorded before submission.

Instant Full Org development sandboxes are seeded once with three published
forms (contact, roof estimate, appointment booking).

## Capabilities

`platform.website_embed_import` enables forms. The `lead_forms.*` flags gate
blocks, not form types: `appointment_form` for the appointment block,
`instant_estimate` for pricing and measurement, `contact_form` for forms that
use neither. Authoring requires `manage_company_settings`.

## Verification

From `public/v1`:

- `npm run test:forms` — API behaviour, including booking, pricing, the module
  instance, capability gating and rate limits.
- `npm run test:forms:browser` — the embed and editor in Chrome against the
  real API, with only the assistant's model call replaced. Set
  `FORMS_SCREENSHOT_DIR` to keep screenshots.
- `npm run test:forms:frontend` — syntax checks for the browser files.
