# Flows: the one runtime for every step-by-step UI

See [Social posts](social-posts.md) for the reusable staff composer, destination checks and calendar handoff.

Status: v1 (call scripts and staff workflows) built and live on dev since 2026-11-23. The unified
library below was decided by Jack on 2026-11-27; **phase 0 (foundations) is built** (2026-11-27, see
"What phase 0 built" below) and the later phases are designed, not built; the build order is
[the flow library build plan](flows-build-plan.md). Until a phase lands, the surface it migrates
keeps working exactly as its own doc describes.

A **flow** is a sequence of steps a person goes through to say things, give information, choose
and do things, in order, with branches. Every step-by-step UI in the platform is a flow, played by
one runtime from one block library:

| Today | Becomes |
|---|---|
| Call scripts and staff workflows (`/v1/flows`, live) | Flows (they already are) |
| Website forms (`forms.md`, compiled into document workflow modules) | **Public flows** |
| Document workflows (`documents/workflows/kinds.ts`, `schemas.ts`, `FMDocWorkflow`) | **Document flows**: flows that also produce a deliverable |
| What a modal or agentic guided setup plays (`guided-setup.js`) | A flow; the setup keeps its triggers, eligibility, `requires`, variants and agent |
| Closeout's step modal (`apps/materials/closeout.js`) | A flow in the rail style |

Not flows: overlay tours, announcements and tab FAQs (they point at the page; they stay in guided
experiences), a setup's triggers, eligibility, `requires`, answered-once semantics, variants and
agentic assistant (they stay in guided experiences and *start* a flow), and FirstMeasure's
internal call scripts (`/v1/internal` `call_scripts`, a separate product whose UI is retired).

Three rules hold everything together:

1. **Capability is a block kind.** Never a mode, a per-flow switch, a form type or a per-setup
   widget. One registry of kinds, each with a server schema and one browser renderer.
2. **Blocks never draw navigation.** A **style** owns how steps are shown, the header and footer,
   the sheet's size and fill, transitions and room for an agent. Any flow can be opened in any
   style that fits it and still works.
3. **The run is on the server.** Answers, the path, effects and the outcome are kept by the
   server, validated against the version the run pinned. Back re-opens answers; effects are
   idempotent and re-run only when their inputs change.

## The words

| Word | Means |
|---|---|
| **flow** | The definition: steps of blocks, outcomes, a default style, optionally what it produces. Versioned data. |
| **step** | One page of the flow. Has blocks, says where to go next, and who may play it. |
| **block** | One thing on a step. Its **kind** comes from the block registry. |
| **block registry** | `flows/blocks/` (server: schema, value, audiences, needs, effects) plus `libraries/flows/blocks/` (one renderer per kind). The only place capability is added. |
| **style** | How a flow is presented: step display, header and footer, sheet, transitions, agent room. Data plus one browser frame module. Blocks declare needs, styles declare offers. |
| **surface** | Where the player is hosted and what the host adds: a call (dialer, recording, wrap-up), a project window, a document tab (the live preview), a setup (the assistant), a public page, a preview, the editor. A surface picks a style unless the flow or the instance says otherwise. |
| **run** | One time someone plays a flow: answers, the path, the records it found or made, its effects, its outcome. Server-authoritative, pinned to a version. |
| **outcome** | How a run ended, with the effects that follow. |
| **audience** | Who plays a step: `staff` (signed in, plays as the person), `customer` (a portal or guest link to one record), `public` (anyone with the link, anonymous). |
| **deliverable** | What a document flow produces: a document instance filled from the module its `produces` names. |
| **decoder** | Pure code that reads a stored definition in an older schema (a v1 document workflow, a form, a v1 flow, old setup steps) as a flow. Never writes anything back. |

## The definition (schema version 2)

```ts
// flows/contracts.ts
Flow = {
  schema_version: 2,
  id, name, description, icon, color,
  kind: "call" | "workflow",          // only says whether a call may play it (the call surface); not a mode
  audience: "staff" | "customer" | "public",   // the widest audience any step has (checked against blocks)
  style: StyleRef,                    // the default style; a surface or an instance may override it
  start: StepId,
  steps: Step[],
  outcomes: Outcome[],
  produces?: { module: ModuleRef, document_type?, template_id?, title? },   // a document flow
  contract?: { inputs: JsonSchema, outputs?: JsonSchema },                // only with produces: the module's, copied at publish
  entry: { new_menu?, project?, contact? },                               // as in v1
  metadata: { template_id?, created_from?, decoded_from? }
}
StyleRef = { id: StyleId, params?: object }
Step = {
  id, title, subtitle?,
  audience?: Audience[],              // default: the flow's; a document flow hands a run from staff to customer this way
  when?: Conditions,                  // a step whose `when` is false is skipped (document workflow steps have this)
  blocks: Block[],
  agent?: { say: Copy[] },            // lines a style with agent room speaks on entering (setups); ignored elsewhere
  next: StepId | null | { branches: [{ when: Conditions, to: StepId | "$finish" }], otherwise: StepId | "$finish" | null }
}
Block = { id, kind, key?, label?, description?, required?, when?: Conditions, fills?: Path, saves_to?: Path, each?: EachRef, ...kind fields }
Outcome = { id, label, color, effects: Effect[], call?: { disposition, next_action } }
```

- **One answer key.** A block that collects a value has a `key`; the run's `answers.<key>` holds
  it. The old names map onto it: a form block's `param`, a document item's `writes`, a setup
  step's `selects`, a v1 flow `ask`/`choice` `key`.
- **Where a value goes**, besides the run: `saves_to` (a contact or project field or custom
  field, through the existing writers, as in v1) and, only in a document flow, `fills` (a path in
  the deliverable's contract: `params.<x>` or `outputs.<y>`; default `params.<key>`). Publishing
  checks every `fills` against the module's contract, as `workflows/schemas.ts` checks `writes`
  today.
- **One condition contract.** Branch `when`, step `when` and block `when` are
  [`work/conditions.ts`](automation-authoring.md) over the run context (`answers`, `contact`,
  `project`, `run`, `organization`, `user`, and `deliverable` in a document flow). Forms'
  `visible_when` (`{ param, op, value }`) decodes into it mechanically. Document workflows' `when`
  is an `FMDocModel` expression string; decoded v1 definitions keep it as `when_expr`, evaluated by
  the document model's evaluator on both sides, and new definitions cannot write it (the editor
  offers conditions). No third matcher is added.
- **`each`** repeats a block once per row of a published read (`{ read: "<provider>.<export>",
  args?, path?, row_key }`); its value is keyed by row. Closeout's "a completion widget for each
  open work order" is one block with `each`, not code.
- Step and block ids are stable within a flow; answers are keyed by `key`, never by position.
- Limits stay as v1 (80 steps, 40 blocks a step); a document flow may have 60 blocks a step,
  which the largest library workflow needs.

## The block registry

**Server** (`public/v1/flows/blocks/`, one file per family, registered at load, data that only
grows):

```ts
registerBlockKind({
  kind: "ask",
  schema: z.object({...}),            // the block's own fields, on the shared envelope
  value: (block) => JsonSchema | null,  // what its answer is; null: it collects nothing
  audiences: ["staff", "customer", "public"],
  needs: { width: 280, fill: false, agent: false, deliverable: false, record: null },
  effects: "none" | "declared" | "authored",   // see "Audiences" below
  capability?: "lead_forms.appointment_form",  // a feature the organization must have
  validate?: (block, flow) => Issue[],         // cross-checks, each with a path
  server?: { onLeave?(ctx) }                   // only for kinds with server effects (contact, project, action, consent, appointment)
})
```

**Browser** (`public/libraries/flows/blocks/<family>.js`, loaded by the player on demand):

```js
FirstMateFlows.registerBlock(kind, {
  mount(el, ctx) -> { valid(), hint(), summary(), value(), escape?(), destroy() }
})
// ctx: block, value (this block's answer so far, kept across Back), change(value, summary), advance(),
//      answers, context (contact, project, run, user), read(provider, export, {path, args}),
//      services (host-given: pricebook, pieceCatalog, media, deliverable preview), audience, space ({ width, fill }),
//      L, H, esc, actions (the style's title row, for a control such as "Use all"), place ({ keep, restored })
```

This is the setup-step module contract (`setup-steps.md`, "Steps with their own code"), which is
the most complete of the four contracts in use today (`FMDocWorkflow.registerKind` returns
`validate`/`destroy`; guided `registerWidget` gets `change(patch, summary)`; the v1 flow player
draws blocks inline). A block reads only through the publication layer and writes nothing
itself: its value goes to the run, and the run's writers do the rest. A block never re-renders the
element a click landed on.

### Audiences

Every kind declares the audiences it may be used in; publishing refuses a block on a step whose
audience it does not allow (`steps.<i>.blocks.<j>.kind`).

- **`effects: "authored"`** (organization-authored reads or effects: `contact`, `project`,
  `action`, `module`, `widget`, `outcome` effects): `staff` only, `customer` only where the kind
  says (`payment`, `signature`). **`public` gets no data and no action blocks**, which is forms'
  rule: a public flow's calculation runs evaluate-only in the module sandbox with no reads or
  actions.
- **`effects: "declared"`** (an effect the platform owns, fixed in code, not configurable to reach
  other data: `appointment` books through `bookPlannedAppointment`; `property_measurement` calls a
  measurement source; `consent` records an SMS opt-in): allowed for `public`, because they are
  today's form blocks with today's rate limits and boundaries.
- **`effects: "none"`**: any audience.

### Mapping: every block in use today onto the registry

v1 flow blocks (9); document workflow items (21 kinds registered in `documents/workflows/kinds.ts`
on the `documents` surface, audited 2026-11-27, plus a step's `sections`, the 22nd thing a
document workflow step holds); form blocks (13, `FORM_BLOCKS`: 6 reuse document kinds, 7 are
registered on the `forms` surface); setup widgets (the registered widgets, `FLOW_MODULES` and
setup-step modules); and the platform widgets closeout uses.

| Today | Where | Flow block kind | How |
|---|---|---|---|
| `say` | flow | **`say`** | Kept. Gains optional `heading` and `image` (from form `content`). A style decides how it looks (the call-script style draws it large, as `kind: call` did). |
| `note` | flow | **`note`** | Kept. Shown to the person playing (staff), never to a customer or the public. |
| `content` | form | `say` | Merged: `heading`, `body` → `text`, `image_url` → `image`. |
| `ask` | flow | **`ask`** | Kept; the one kind for primitive answers. `input` grows: text, paragraph, number, money, percent, select, multi, yes_no, date, phone, email, address. Gains `display` (`cards`, `list`, `dropdown`, from forms' `style`), `unit`, `min`/`max`, `options_from`, `prefill`. |
| `text` | doc, form | `ask` `input: text` | Merged. |
| `paragraph` | form | `ask` `input: paragraph` | Merged. |
| `number` | doc, form | `ask` `input: number` | Merged (`min`, `max`, `unit`). |
| `currency` | doc | `ask` `input: money` | Merged, renamed. |
| `percent` | doc | `ask` `input: percent` | Merged (0–100, as GP-104). |
| `select` | doc, form | `ask` `input: select` | Merged; doc `options_from` kept. |
| `multi_select` | doc, form | `ask` `input: multi` | Merged. |
| `boolean` | doc, form | `ask` `input: yes_no` | Merged. |
| `date` | doc, form | `ask` `input: date` | Merged. |
| `address` | form | `ask` `input: address` | Merged. |
| `choice` | flow | **`choice`** | Kept: options that route (`to`, `outcome`). Gains `display: tiles` (the setups' shared choice row, GP-46, `.gxs-choices`, moved out of `guided-setup.js` into the choice renderer), `options_from` and option `icon`/`description`/`image`. |
| `choice_group` | doc | `choice` | Merged: options that do not route, `fills: outputs.<x>`, `display: cards`. The customer's pick among packages. |
| `contact` | form | **`contact_details`** | Renamed: collects name, email, phone (`fields` as today); any audience; creates nothing by itself (in a public flow the submission does). |
| `contact` | flow | **`contact`** | Kept (find, create, find_or_create). Staff only. |
| `project` | flow | **`project`** | Kept (find, create a lead through `receiveLead`, create a project through `createProject`). Staff only. |
| `action` | flow | **`action`** | Kept, with `via`: `automation` (v1 behaviour: queued to the work engine on leaving the step, like organization rules) or `action` (a published action run as the person when the step is left; a failure keeps the person on the step with the reason, which is how setups' completion actions and closeout's finalize work). |
| `generate_document` | doc | `action` | Merged: `via: action`, the published action `documents.generate` (to be published; today the step completion in documents does it), its result at `fills: outputs.<x>`. |
| `outcome` | flow | **`outcome`** | Kept. |
| `buttons` | flow | **`buttons`** | Kept: end-of-run choices (`open_project`, `start_flow`...). Not navigation: Back/Next belong to the style. |
| `consent` | form | **`consent`** | Kept (`sms_opt_in`). Declared effect, any audience. |
| `appointment` | form | **`appointment`** | Kept: an appointment type, `min_notice_hours`, `horizon_days`; availability through `previewAppointment`; booked by the run's submit through `bookPlannedAppointment`. Declared effect. Capability `lead_forms.appointment_form`. |
| `property_measurement` | form | **`property_measurement`** | Kept: a measurement source, signed values. Declared effect. Capability `lead_forms.instant_estimate`. |
| `measurements` | doc | **`measurements`** | Kept (fields from the measurement dictionary). Staff, customer. |
| `media_picker` | doc | **`media`** | Renamed. Staff, customer. |
| `piece_select` | doc | **`piece_select`** | Kept. |
| `piece_picker` | doc | `piece_select` | Merged: the browser already renders both with `renderPieceSelectKind`; the decoder maps the name. |
| `line_items_review` | doc | **`line_items_review`** | Kept. Needs `deliverable`. |
| `line_item_editor` | doc | **`line_item_editor`** | Kept. Needs `deliverable`, `width: 640`. |
| `content_blocks` | doc | **`content_blocks`** | Kept (an editor of content rows, not display content). |
| `payment_schedule` | doc | **`payment_schedule`** | Kept. |
| `review` | doc | **`review`** | Kept: the deliverable's preview, full width. Needs `deliverable`. A style with a pinned preview may show the preview beside every step instead (see styles). |
| `signature` | doc | **`signature`** | Kept; e-sign writes `outputs`, unchanged. Customer, staff. |
| `payment` | doc | **`payment`** | Kept; payments' `requirePaymentsReady` and the prepared checkout, unchanged. Customer, staff. |
| step `sections` | doc | **`group`** | A block that holds blocks: `title`, `when`, `layout`, `blocks` (one level). Layout only, never a page. |
| setup step `module` and `FLOW_MODULES` entries | setups | **`module`** | `src` (an ES module under `/libraries/`, `?v=` allowed, allow-listed by the registry as `FLOW_MODULES` is today) or `legacy_widget` (a registered id). Same `mount(el, ctx)` contract. `fill` is the block's `needs.fill`. Staff only (authored code). |
| widgets `roof-types`, `brand-cards`, `material-defaults`, `default-material`, `supplier-columns`, `labor-assignees` | setups | `module` | Already `FLOW_MODULES` entries over `pricebook-setup.js`; become `module` blocks with `src`. |
| setup step with fixed `options` / server `source` and a simple widget | setups | `choice` or `ask` | Where the widget only picks among options, it becomes `choice` `display: tiles` with `options_from` naming the guided source (`sources.ts`). |
| platform widgets (`work.completion`, `project.photos.review`, catalog.json) | closeout, Pay out | **`widget`** | A catalog widget with its parameters; its selection is the block's value; authorized against its source export as the widget runtime does. Staff only. |
| closeout check rows a–g | closeout | **`check`** | Shows one step of a published checks read (`project-closeout.checks`): status, why, what is missing. Warns, never blocks. Staff only. |

New kinds are added the same way; nothing else adds capability. A setup module that draws its own
pages (`handlesNavigation`, today only the older one-step widgets
`comms-setup`, `appointments-setup`, `equipment-setup`, `workforce-setup`, `sales-team-setup`, `team-setup`) is
a violation of rule 2 that the migration removes: its pages become steps of the setup's flow, and
the module keeps only the page's content (build plan, phase 2).

## Styles

A style is how a flow is presented. It is data (a `flow_style` config library entry: id, label,
parameters and their defaults, what it offers) plus one browser frame module
(`public/libraries/flows/styles/<id>.js`). The player owns the run and the blocks; the style
owns everything around them.

```js
FirstMateFlows.registerStyle(id, {
  mount(host, ctx) -> {
    show(stepEl, { step, direction: 'forward'|'back'|'jump', index, path, known: [...] }),  // put a step on screen, with the transition
    nav({ canBack, canNext, nextLabel, busy, hint, finishing }),                          // the style draws Back/Next/Submit
    agent() -> Element | null,                                                            // the room it gives an agent, if any
    title(text), destroy()
  }
})
```

**Parameters every style has** (a style may fix some and expose others):

| Parameter | Values | Today's examples |
|---|---|---|
| `steps` | `none`, `rail`, `top`, `stepper`, `dots` (+ `numbered`, `titles`, `jump_back`: whether a passed step can be clicked) | Setups: `none` (no step count, `setup-steps.md`). Closeout: `rail`. Document workflow: `stepper`, or `none` for one step (GP-104), `phone: bottom` row. Forms: `presentation.progress` bar/dots/none → `top`/`dots`/`none`. |
| `header` | `none`, `title`, `badge_title`, `brand` (+ `close`: `x`, `x_confirm`, `none`) | Setup: badge and title, X that asks before skipping. Form: `plain`/`band`/`centered` with logo. |
| `footer` | `back_next`, `next_only`, `host` (the host draws its own buttons; Finances' invoice dialog), labels (`next_label`, `back_label`, `submit_label`), `sticky` | Forms' labels; `footer: false` in `FMDocWorkflow`. |
| `sheet` | `container`: `inline`, `panel`, `modal`, `sheet`, `page`, `fullscreen`; `size`: `fit` (as tall as the step, `--gxs-fit`), `fixed`, `fill`; `max_width`; `phone`: `bottom_sheet`, `fullscreen`, `inline` | Setup sheet 960px (modal) / 1120px (agentic), fit up to 760px, bottom sheet under 760px. |
| `transition` | `rise`, `slide`, `fade`, `none`; always `none` under reduced motion | Setup: rise and lift, one owner per step change (generation counter). |
| `agent` | `none`, `side`, `below`, `fold` | Agentic setup: side, folded below behind a handle on a phone; `flyToTray` on finish. |
| `preview` | `none`, `pinned`, `collapsible`, `review_only` (a document flow's deliverable beside the steps) | Document stepper: pinned, folded on a phone, open by itself on the review step. |
| `layout` | `one_step`, `all_steps` (every step stacked on one page) | Forms' `presentation.layout` `steps`/`page`. |
| `theme` | `brand` (follow the company's colors and font) or explicit colors, font, corners | Forms' `presentation.style`. |

**What a style offers and a block needs.** A style declares `offers: { width: [min, max],
fill: bool, agent: bool, preview: bool, audiences, surfaces }`; a block kind declares `needs`. The
editor checks a flow against its default style and every style its surfaces may use, and **warns**
(never refuses): "`line_item_editor` needs 640px; the call-script panel is 420px wide", "`review`
needs the deliverable's preview; this style has none", "`module` operations-document fills the
sheet; this style fits its content". A run still plays in a style that warns; the block gets the
space there is.

**Which style plays.** Instance (`mount(el, { style })`, a setup's variant, a link's `?style=`
for staff previews) → surface override (the call surface always uses the call-script style
unless the flow names another that offers `surfaces: ["call"]`) → the flow's `style` → the
surface's default. The surface's own wrapper (call controls, the document tab's preview, the
setup's assistant) is not the style and is there in every style.

**The styles.**

Final list (2026-11-27), from the style inventory
([flow-styles-inventory](../research/flows-slots-20261127/flow-styles-inventory.md), section 3,
which defines every parameter and value). Each style is a set of parameter values; a
**preset** is a named set of overrides inside a style. "Maps exactly" means today's UI is
drawn by that style with no visible change.

| Style id | Maps exactly | Defining parameters |
|---|---|---|
| `setup_sheet` | guided setup modal (A1), iframe setup (A5) | `steps:none`, `header:badge+title`, `close:x-confirm`, `footer:right`, `skip:step`, `sheet:fit-960`, `phone:bottom-sheet`, `transition:vertical` |
| `setup_agentic` | agentic setup (A2) | `setup_sheet` + `agent:column-360`, `sheet:fit-1120`, `phone:full` with an agent handle |
| `modal` | v1 player modal (D1), editor Play (D4, `sheet:dialog-560`) | `steps:none`, `header:close-only`, `footer:right`, `sheet:dialog-620`, `phone:bottom-sheet`, `back:server` |
| `stepped_dialog` | hand-built stepped dialogs (F1, F2, F3) | `header:title+divider`, `steps:segments`, `footer:split`, `sheet:dialog-560…760`, `phone:full`, `transition:slide-x\|none` |
| `rail` | presets by look (decision 20; stored ids in brackets): **Checklist** (`closeout`, B2), **Sheet** (`wizard`, A1's look; what new workflows play), **Stepper** (`stepper`: for general staff workflows, a task done in order with its progress across the top) | `transition:none`. Checklist: lettered steps in a rail with status icons, a window with `header:icon+title+subtitle+divider`, `eyebrow:step x of y`, a tinted footer with compact buttons and a status note, `sheet:wide-1080`, free navigation. Sheet: numbered steps in a rail with a status line, a sheet with a badge (the flow's icon and name) and the step's title large (no title line, GP-223), a bottom sheet on a phone, a white footer with roomy buttons and no note, `sheet:wide-1180`, `back:history`. Stepper: numbered steps along the top with status icons, a titled window, `eyebrow:step x of y`, roomy buttons, no note, `sheet:wide-1080`, `back:history`. Each part is a parameter that follows the preset unless set, in two groups. Steps: `step_list` (left as a rail, top or bottom as a strip of pills with marker, name and status that shows markers only on a narrow window, or hidden), `markers` (letters, numbers, none), `status` (icon, line, none), `eyebrow`, `navigation`. Window: `frame` (window, sheet), `head` (title, badge), `footer` (tint, sheet), `foot_note`, `size`. Every value draws differently; the description edit mode reads carries `presets`, `preset_groups` and `resolved` (every value concrete). A flow opened in its own window (`FirstMateFlows.open`) plays the style that window belongs to, and edit mode's picker offers only that one |
| `document_stepper` | document workflows (B3, B3a portal, B3b, the operations module, Money invoice) | `steps:rail` (hidden for one step), `steps_phone:strip\|bottom`, `header:title`, `footer:split`, `sheet:host`, `preview:side-44%`, `transition:per-item`, `theme:platform\|portal` |
| `booking_dialog` | the New appointment pop-up (GP-325, below) | `layout:auto\|steps\|page`, `header:icon+title+actions+x`, `steps:progress\|panels`, `footer:split+summary`, `sheet:dialog-1120`, `phone:full`, `transition:slide-x\|none` |
| `full_screen` | onboarding pager (C1), training (C2), sandbox stage card (C3) | `sheet:full`, column 660–680, `steps:dots\|segments` + `count`, `header:kicker+h1`, `close:none`, `footer:split`, `skip:page`, `transition:slide-x` |
| `call_script` | v1 player in the call panel (D2) | `steps:none`, `theme:call`, `footer:right`, `sheet:host` |
| `panel` | v1 player in a host pane (D3) | `steps:none`, `sheet:host`, `footer:right`, host extra action |
| `public_page` | forms embed (E1), editor device preview (E2), staff form body (E3) | `steps:bar\|dots\|none`, `layout:steps\|page`, `footer:split`, `sheet:720\|920`, `transition:fade-up`, `theme:form`, `close:none` |

`signup_panel` (flows-arch's provisional name) is `full_screen` (decision 8: signup reuses its
look only). Not styles of the player: overlay tours and coach marks (A4, guided experiences),
presentations (H1, documents), login and register, the flow editor, the camera panel and
Forward's frame content.

**Rules every style follows** (inventory section 4):
- A style owns its transition, its back mechanism (in-flow, route history, the phone gesture
  through `Portal.navigation.steps`, or a server run back) and its close rule (`x`,
  `x-confirm`, none, host veto).
- Rail, dot and segment markers need a list of steps. For a branching flow they draw the
  **known path so far** (steps taken plus the single next step when there is one way on).
- Phone layout follows the style's own container width (container queries), never the screen.
- Button order is a style parameter (`footer:right` or `footer:split`). Blocks never draw
  Back or Continue: the eight `handlesNavigation` setup modules lift their rows into the
  style's footer in phase 2. That is the one intended visible change, listed per setup.
- `tests/setup-flow-heads.test.mjs` (no title line on the `wizard` preset) stays.

### Newest on top (GP-580)

Flows open flows: a launcher opens a setup, a setup's block opens a picker, an agentic flow opens a
top-up. Whatever opened last is on top, whoever opened it, in the page or in a project window's frame.
Every overlay a style, the launcher or a setup opens registers with the page's one modal stack,
`Portal.modals.register(el, { id, closeOnEscape, onClose })`, when it opens and unregisters when it goes
(public/portal/scripts/core.js, `createModalManager`). The stack sets the z-index from the order (never
lower than the overlay's own CSS), and when a native modal (`dialog.showModal()`, such as Send materials)
is open it moves the overlay into the browser's top layer after it, in a transparent host `<dialog>`, and
back again when it leaves. Never give an overlay a higher z-index to beat another one. A frame has its own
stack (`Portal.modals` of that document). Guided tours (`.gx-ov`, `.gx-pop`) stay off the stack: they point
at the page and must leave it usable. Run `tests/modal-stack-topmost-browser.test.mjs` for changes here.

## Runs

A run is server-authoritative, as in v1: the browser sends a step's answers; the server validates
them against the definition the run pinned, runs the step's effects, saves, resolves where to go
and returns the next step.

**Pinning.** A run pins `flow_version` and the **hash of the resolved definition** it plays (the
decoded definition for an old schema; with a setup's injected setup steps resolved, below).
Editing a flow affects new runs only. Reaching open runs is an explicit **push**
(`POST flows/:id/push { run_ids | open: true }`, `manage` on the flow): a run moves to the new
version only where its current step and every answered key still exist; the others stay and are
listed. Every push is a run event.

**Back and forward.** `path` is the steps taken; `forward` the steps after the current one the
person went back over. Going back re-opens that step's answers (they stay filled and editable).
Leaving it again with the same answers retraces `forward`; a changed answer that changes where the
flow goes drops `forward` beyond the fork, but the dropped steps' answers stay on the run
(`answers` is keyed by block key, not by path) so coming back to them restores them. The style
shows Back whenever `path` is not empty; the phone's back gesture is the style's Back
(`Portal.navigation.steps()`, as setups do, FM-554).

**Effects are idempotent per run, step and block, and re-run only when their inputs changed.**
The key is `flow:<run>:<step>:<block>:<sha256 of the block's resolved input>`. Leaving a step
again with the same input does nothing new; with a changed input the effect runs again and the
run records both. Records are reused, not duplicated: a `contact`/`project` block that already
made a record on this run updates or re-finds it; `saves_to` writes again with the record's
`expected_revision`; `fills` writes the deliverable again through `saveDocumentInstance`. (Audit
2026-11-27: v1 keys project writes on `run.revision` and actions on `path.length`, so going back
and forward re-runs them; the v2 key fixes that.)

**Rollback.** `POST runs/:id/rollback { to_event }` returns the run to an earlier point: position,
path and answers as they were. Effects after that point are not silently undone: an `action`
block may declare `undo` (a published action with fixed input that reverses it, such as
`labor.list.reopen` with a reason), which runs; every other effect is listed in the response as
**kept**, and the style tells the person what stayed done. A run never rolls back past an outcome
whose effects ran, or past a signature or a payment (those have their own reversal: void,
refund).

**Events.** `flow_run_events` is append-only: started, step entered, answered, left, effect run
(key, result), back, forward, rollback, push, outcome, abandoned. The run row is the projection;
history is the events. Analytics (forms' funnel, setups' progress, call-script comparison) read
events, never the row.

**Storage.** `flow_runs` (v1 columns) gains `schema_version`, `definition_hash`, `forward_json`,
`style_json`, `audience`, `deliverable_json` (`{ document_id, module_ref }`), `subject_json`
(what it is about: `{ project_id, contact_id, call_id, experience_id, closeout_project_id }`).
Bump the SQL store's `schemaVersion` when adding columns.
`source.kind` gains `slot` (a button in an app slot started it: `{ slot, item, project_id |
contact_id }`, [slots](slots.md), the slot item action `{ type: "flow", flow_id, surface, input }`),
`experience` (a guided setup) and `document` (a document's workflow).

**Who plays which step.** A step's `audience` decides who may advance it. A document flow handed
to a customer (signing, paying) is the same run; the customer's portal link is a capability for
that run's `customer` steps only. Public runs (below) are not stored before submission.

Routes stay at `/v1/flows/organizations/:orgId/...` (each in the plugin's access table per
[request security](request-security.md)), plus `POST runs/:id/forward`, `POST runs/:id/rollback`,
`POST flows/:id/push`. Customer and public routes live under `/v1/public/flows` with their own
access entries and rate limits.

### Reading a run back

Added 2026-12-07 (a salesperson's disposition after a sales visit: "Dispo done" → tap → the answers). Every run is
stored as it is played (`flow_runs`): flow id and pinned version, subject (`project_id`, `event_id` for a visit, which
is one of the project's events and is checked when the run starts, `contact_id`, `subject_json`), who ran it
(`started_by`), when (`started_at`, `finished_at`), the answers by block key, the path and the outcome.
`flows/readback.ts` reads one back: the steps in the order taken (an agentic flow's in the flow's order), each with its
answered questions (`{ key, label, kind, input, value, options }`), answers a newer version no longer asks under
`other`, who, when, what it was about and the outcome.

- **Who may read a run** comes from the run, never from ids the caller sends: whoever ran it, someone who may edit
  flows, anyone who may see its project (`readProjectForAccess`: branches and departments) or its document, or, for a
  run about a contact only, anyone with `view_contacts`. A test run is its player's and editors' only. Anything else
  answers 404.
- **Routes:** `GET runs/:runId/readback`; `GET readback?flow_id&project_id&event_id&contact_id`, the latest finished
  run of a flow about a subject (the subject is checked first; null when there is none; with no subject, your own).
- **Published:** `flows.run_readback` (`args: { run_id } | { flow_id, event_id?, contact_id? }`, project or
  organization target; a project target only reads that project's runs).
- **Browser:** `FirstMateFlowRunView.open(options)` (a bottom tray when the overlay is narrow, a window when it is
  wide: container queries on the overlay, not the screen) and `.mount(host, options)`; the catalog widget
  `flow.run_view` (a card with View answers, for overview and job view `widget` tiles); the injectable slot handler
  `flows.run_view`, so a "View dispo" button is an ordinary item `{ type: "handler", id: "flows.run_view", input:
  { flow_id } }` reading the visit, project and contact from the slot's context. The agent how-to `show_flow_answers`.
- **Visits:** a run about a visit carries `source.event_id` (one of its project's events; a slot `flow` button with an
  `event` in its context sends it). The job view's visit stages start theirs with `source: { kind: "visit", project_id,
  event_id, step_id, action_id }`; `step_id` and `action_id` are kept in the source and come back in the read-back's
  `run.source`, so a finished run maps back to its stage.
- **Later, not built:** a manager's list of every disposition. `listFinishedRuns` filters by flow, subject, person and
  finish date on indexes added for it (schemaVersion 4); it would be a `list` on `flows.run_readback` checking each run
  with `canReadRun`.

### Test runs

Added 2026-11-29 for test mode ([edit mode](edit-mode.md#test-mode)). A run started with `source.test: true` (a Test
button) is a **test run** (`flow_runs.test`, schemaVersion 3):

- Only someone who may edit flows starts one, and it plays the flow's **newest** version, published or not. A call's
  script is never a test run.
- **Every effect is a dry run, on the server.** Leaving a step calls the block kind's `preview` instead of `onLeave`
  (`BlockServer.preview`, `effects.ts`): it may read (a contact match is looked up) and never writes, and it records
  `{ dry_run: true, would, summary }` under the same key, so leaving again records nothing new. A kind without
  `preview` is recorded by its kind. `saves_to` answers are recorded, not written; no work event is emitted (so no
  automation runs); a button action records what it would invoke (`previewPublishedAction`); a call or call list
  hears nothing; a rollback never runs an `undo` for a dry effect.
- **It never counts.** `listRuns` leaves test runs out unless asked (`includeTest`), so run lists, pushes and reports
  never see them.
- The run view carries `run.test` and `test.would` (summaries, oldest first); the player draws a **Test** note above
  the step with the latest ones. A `start_flow` end button in a test run starts its flow as a test run too.

A new kind with effects adds `preview` beside `onLeave` in its family file.

### Authoring from the assistant

The assistant builds a flow and the button that opens it in test mode (`flows/authoring.ts`, how-to
`build_workflow_with_button`): `flows_save_draft`, `slots_list`, `slots_draft_item` (add, restyle, move, hide, show,
remove), `test_mode_list`, `test_mode_publish` (only on the person's quoted yes) and `test_mode_discard`, all
needing `manage_company_settings`. `flows_guide` is built from the registries on each call (block kinds and their
fields, styles and their parameters, automations), so it is never stale; `flows_guide { kind }` gives one kind's full
fields. Where a flow is opened is a slot item, never `entry.new_menu` (decision 12). After adding a button the tool
returns `show`: the `platform_navigate` arguments (`target`, `focus: { slot, item_id }`) when that tool is
registered, else an Open chip for the project. Every `flows_save_draft` also adds a `preview` render: the chat's card opens the assistant's large view with the
workflow's editor beside the conversation, saving into the same test draft (global-assistant.md, "Large view").

## Agentic flows (GP-317)

Decided by Jack on 2026-11-29. Some flows are inherently agentic: instead of Back and Next through steps of blocks, the
agent works through the steps with the person in a conversation, and what it works on is shown beside it, one widget at
a time. The first one is **Generate Proposal** (`flow_template/proposal_generate`, documents): the measurements, then
the document's preview, then sending or presenting it. It looks like the Ops configuration editor (the assistant's
workspace, GP-311): the conversation on the left, the widget on the right, the header with the title on the left and
the widgets opened so far on the right (as the editor switches materials, labor and equipment). There is no step count.

**The definition** is an ordinary flow (schema 2) with `kind: "agentic"` and an `agent` section
(`flows/contracts.ts`, `agentSchema`); the checks refuse an agent on any other kind, a widget declared twice, and any
widget named (`open`, an opening line's `widgets`, a step's `agent.widgets`) that is not declared:

```ts
agent: {
  title?, icon?,                 // the header ("Generate Proposal"); default: the flow's name and icon
  instructions,                  // what the agent is doing and how it guides the person (its prompt in this conversation)
  open?: WidgetId,               // the default open state: the widget shown first
  opening: [{ content, suggested_replies?, composer_placeholder?, widgets?: WidgetId[] }],   // played in when new
  widgets: [{ id, label, icon?, source: "host" | "platform" | "step" | "setup_step" | "guided_step" | "automations"
             | "project_picker" | "report_order" | "report_status", widget?, version?, config?, step?, setup_step?, show_title?, description?, ask? }],
  ensure: (SetupStepId | "project")[],  // setup steps it needs answered: asked as widgets while unanswered; "project" (GP-342): below
  next?: { flow, label? },      // the agentic flow it chains into, in the same workspace
  subject: "document" | "project" | "form" | "none"   // one conversation per document, per project, per website form (GP-584), or for the organization (GP-331)
}
Step.agent = { say: [], instructions?, widgets?: WidgetId[],     // what the agent is told about the step, and its widgets
  replies?: [{ label, say?: [], open?: WidgetId, next?: true }], composer_placeholder?, done?: [],
  when?: { read: "provider.export", conditions } }               // answers from the data (GP-356), below
```

- **Steps are the agent's checklist.** A step's `title`, `agent.instructions` and `agent.widgets` are given to the
  agent in order; blocks are optional. The person never sees step numbers; the header lists only the widgets opened.
- **Widgets.** `host`: the surface that opens the flow draws it (the documents app draws the proposal's measurements,
  preview, send and present widgets with its own code: the real document viewer, the existing Send dialog drawn in
  place, the presentation launch). `platform`: any catalog widget (`platform/widgets/catalog.ts`), mounted with
  `FirstMateWidgets.mount` as anywhere else. A widget can be shown inline in a message as a compact card; a tap opens it
  large on the other side.
- **Steps as widgets** (Jack, 2026-11-29): a regular flow becomes agentic quickly. `step` shows one of the flow's own
  steps (its blocks, drawn by the flow player's renderers, with or without its title) as the widget while the agent asks
  its question beside it; answers go to the flow's run and are checked on the server as in any flow. `setup_step` does
  the same for a setup step ("What kind of company are you?", select all that apply), answered through its published
  action. **Ensure rules** stay: a setup step the flow needs (`agent.ensure`, a setup's `requires`) that is unanswered
  is asked by the agent as a widget in the same conversation, never by switching to a non-agentic flow. Built in GP-321:
  - **The run.** A flow with a `step` widget gets one flow run per person and conversation, started by the conversation
    route with an id made from it (`agenticRunId`; source `agentic`, the thread in the run's `subject`). Showing a step
    widget jumps the run there; Done answers it with the ordinary `POST /runs/:runId/steps/:stepId`, checked by the
    step's blocks as in any flow. An agentic run goes to **any** step (a jump or an answer out of order puts it there,
    logged `jump` with `via: agentic`; nothing in between runs) and ends only with an outcome: answering the last step
    without one leaves it open. Someone who may not play flows gets no run (the step widget says so). A run stays on the
    version it started on, as every run does.
  - **Setup steps.** The flow's `setup_step` widgets and its `agent.ensure` steps, with what each needs first (`requires`),
    in order, each with whether it is answered (a published read as the person, as a setup reads it). A step the person
    may not answer (its `eligibility`) is left out: its widget is not offered and the agent is not told of it. An ensured
    step without a widget of its own gets one, `setup_step.<id>` (no title). Done saves through the step's `writes`
    action as the person.
  - **The prompt.** The widgets say what they ask (and whether it is answered); the ensured steps are listed with
    `NOT ANSWERED: ask it now with agentic_flow_show widget "<id>"` or `answered`; the steps' answers so far are listed.
    `agentic_flow_show` checks the run or the setup step exists for the person before showing one.
  - **The answer comes back as words.** When a widget saves, the person says the answer (`ctx.say`: a choice's label, the
    setup module's summary), so the agent reads it as their next message and goes on.
  - **Browser:** `libraries/flows/agentic-widgets.js` registers the sources `step` (the flow player's renderers through
    `FirstMateFlows.prepareStep(step)` and `blockRenderer(kind)`; a step whose only answer is a choice is answered by the
    tap) and `setup_step` (the step's module through the `module` block, the setup-step module contract) with
    `FirstMateAgenticFlow.registerSource`. Tests: `public/v1/tests/agentic-flows.test.ts`,
    `tests/agentic-flow-widgets-browser.test.mjs`.
  - **Pages of a guided setup** (GP-327): `guided_step` shows one step of a guided setup as the widget, drawn by that
    step's own module (`FLOW_MODULES`, the setup-step module contract) as the setup draws it: `config: { experience,
    step, complete?, skip? }` names the experience and step, so the module, its `each` rows and options stay the setup's
    data. A step repeated per row (`each`) shows its rows one after the other (Next, Back); the answers are the setup's
    selections, one object per setup in the page, carried from one guided step widget to the next as the setup carries
    them. The page's own primary runs first (`commit()`: the business phone offer plays its registration in the widget);
    its `nav().skip` is the second button unless `skip: false`; a page whose `applies()` says no is passed. `complete:
    true` finishes the setup through the guided runtime (`FirstMateGuides.api.complete`: its completion action with the
    selections, and the setup marked done), so the agent never calls the action itself. The first is the **agentic
    appointments setup**, `flow_template/appointments_setup` (config library): the company's type, work, sales team,
    workforce and appointment kinds ensured as `setup_step` widgets, then `appointment_types` (`appointments.setup` step
    `types`, one page per kind: its texts, how it is booked, who goes), `business_phone` (`types_texting`, only when a
    text was asked for and texting is not ready: the kinds' widget says so in its answer) and `appointments_finish`
    (`types_done`, `complete: true`, which runs `appointments.setup.apply`).
  - **The agentic leads setup** (GP-334), `flow_template/leads_setup`: the CRM's new leads setup (`leads.setup`) has no
    pages of its own, only setup steps, so the flow is nine `setup_step` widgets (`leads.sources` … `leads.new_menu`,
    ensured through `leads.new_menu`'s chain). An answer that settles later steps (straight onto the board: no script)
    leaves them answered in the prompt, so the agent skips them. A step module that plays another setup from inside it
    (`ctx.runGuide`: the phone step's Communications setup) plays it embedded in the widget pane, since the workspace
    covers the page. GP-337 makes it the CRM's whole setup (the CRM's first visit plays it): after the lead questions,
    `lead_import` (lead emails and lead services: the lead inbox, and connecting services with the `connections_*`
    tools), `views` (the agent's `crm_views` and `crm_save_view`) and `automations` ("Do you want to set up your
    automated triggers?", then the `automations` widget). Those three are agent pages with no setup step, so the prompt
    does not mark them answered.
  - **Automations** (GP-337): the `automations` source is a mini Automations hub any agentic flow can show: the hub
    itself (`apps/automations-hub/app.js`) mounted embedded through `FirstMateEmbeddableApps.mount(el,
    'portal.automations_hub', { params: { embedded: true } })`, its chart (where new leads go, boards, flows) with its
    setup panel beside it or under it. People build in place (the hub's setup `automations.setup`, splitting leads,
    connecting boards), saved through the hub's own routes; Done, or the hub's setup finishing (`fmah:setup-finished`),
    says what the chart shows now. The agent has no tool that changes boards or rules here.
- **Fast open** (the [automation editor](automation-editor.md), Jack 2026-12-15): `FirstMateAgenticFlow.open(el, { fast: true })`
  is an option of the call, never of the flow's data: any opener may open any agentic flow fast. The flow's view and
  opening lines are kept per organization for the page (from any open's answer, or `FirstMateAgenticFlow.preload(orgId,
  flowId)`, which reads the flow once). With them known, the title, the opening lines and the opener's own (host) widget
  the opening shows come with the window, before the conversation's request answers: the assistant shows the lines at
  once (`surface.fast` with `surface.provisional`: no intro, no typing bubble, no entrance; the pop sound plays) and puts
  the conversation's own messages in their place when it loads. A platform widget still waits for its source. A message
  written before the conversation has loaded waits for it and goes into it (never a new thread). Later replies are as
  on any open. `onError(error)` tells the opener the flow or its conversation could not be opened.
- **The Ops configuration editor as an agentic flow** (GP-374), `flow_template/ops_configuration` (config library):
  `FirstMateCalculationsEditor.open` (the Ops tab's Materials header, Settings > Reports > Default materials and labor;
  same API) plays it over the page with the editor's host widgets (`calculations-editor.js`): `lists` (materials, labor
  and equipment side by side, with the list chips and Collapse all; on a phone the one pane) and `workflow` (the
  scope-of-work questions), which are the header's tabs on a desktop as before. Each step is a group of lines
  (shingles with starter and ridge cap, underlayment with ice and water, fasteners, flashing and metal, ventilation,
  accessories, low slope, the waste, labor, equipment), its widget a host widget that names the host's `ops_group`
  (`widget: "ops_group"`, `config: { list, groups?, keys?, exclude? }` choosing the lines). **A host widget a ref
  names by `widget`** draws every ref that names it, each with its own `config` (the player looks a host widget up by
  the ref's id, then its `widget`). On a phone (Jack) the setup goes one group at a time: each question shows its
  step's group in the chat with just those lines, and the agent's changes are typed out there; on a desktop showing a
  group brings its categories up in the lists instead. The order of the groups is the steps' order, so it is data.
  The conversation is the flow's (`agentic-flow:ops_configuration`, the organization's); `materials/ops-configuration-flow.ts`
  adds the calculations guide, a setup checklist seeded from the flow's steps, and the walk's taps answered without
  the model (`registerAgenticContext`, `registerAgenticPresets`).
  **The guided walk** (GP-379, Jack): a desktop draws the groups in the conversation too (the player's `inChat` option),
  with nothing beside it until the person asks for the whole lists (`lists`, `workflow`: `phone: "pane"`, so they open on
  the other side); a group that names two categories draws them side by side, and a reply that shows a group folds the
  earlier ones away (their cards stay; a tap opens one again). The opening asks "Just materials" or "Both" (typing that
  they only want labor goes to the model, which starts at the work orders); the steps then say their own lines and offer
  their own answers (`agent.say`, `agent.replies`): sloped shingle roofs (shingles and dry-in, the brand, the brand's ice
  and water and underlayment, how much ice and water, flashing, accessories and fasteners, pitch), other slopes (Shake,
  Metal, Tile) and flat roofs (TPO, Torch down, PVC), each its own category tagged by a scope-of-work question, then
  "back to the lists or the work orders?" and the work orders (tear-off, install, metal, other work, equipment). The
  walk's data is the template's `metadata.walk` (`materials_only`, `close`, `product_steps`, `brand_products`): a tap on
  a brand, a product or the generic item puts it on the line and enters the next step; a reply with `next` enters the
  next step (its say, its group, its replies, the checklist kept); a `close` reply pushes `{ type:
  "ops_configuration_close" }` and the editor closes once it is read. Tests: `public/v1/tests/ops-configuration-flow.test.ts`,
  `tests/calculations-editor-agent-change-browser.test.mjs`, `public/v1/tests/calculations-workflow-browser.test.mjs`.
- **Ordering a report as an agentic flow** (GP-342), `flow_template/measurement_order` (config library): FirstMeasure's
  report order with the agent asking each question (the project, the address, the property type, the pins, what to
  order, the review) and the order itself on the other side, then the report's status. Built on:
  - **Ensuring a project.** A flow about a project (`subject: "project"`) that names `"project"` in `agent.ensure` also
    opens without one (the global assistant, a contact). Until it has one its conversation is the person's own
    (`agentic-flow:<flow>:~<user id>[~<contact id>]`), and the prompt says to find the project first: the
    `project_picker` widget (the shared project selector inline: search, recent projects, New project), a search
    (`search_platform`, `list_projects`), or the contact's projects. `agentic_flow_set_project { project_id }` (a project the
    person may see) and `agentic_flow_new_project { address, title?, contact_id? }` (`projects/create.ts` `createProject`,
    linked to the contact) push `{ type: "agentic_flow_project", project_id }`; the workspace (and a picker tap,
    `ctx.setProject`) opens the same flow about that project in place, the conversation carried to the project's
    (`continue_thread`; the project's own conversation, when nobody wrote in it, gives way). Only its owner carries a
    person's own conversation.
  - **A document flow that ensures a project** (GP-512, Documents' New): a flow about a document may name `"project"` too
    (Generate Proposal, Change Order, Completion Certificate). Opened with no document, its conversation is the person's
    own, its opening is the platform's "Let's make a new <kind>. Which project is it for?" with the project picker (added
    to its widgets when it declares none; the domain's opening, canned answers and ensured setup steps wait for the
    document), and the prompt says to do nothing else until the project is set. On the pick the workspace asks its host
    (`onProjectPicked({ projectId, flowId, thread })`): the company Documents app (`apps/documents/company.js`) mounts
    the document engine for that project, which makes the draft and opens the flow on it carrying the conversation
    (embed API `startDocumentFlow(flowId, { thread })`), and the picker's workspace closes. A host may instead return
    `{ subject, widgets? }` to go on in place; with neither, a document flow's pick is refused. Opened from a document, it
    is that document's conversation as before and never asks for a project. New in Documents asks which type (only types
    with an agentic flow: proposal, invoice, measurement report, change order, completion certificate); New in a view of
    one category (Proposals, Invoices, Reports) starts that one at once; Receipts has none.
  - **Starting it from the global assistant**: `agentic_flow_start { flow, project_id?, contact_id? }` (not in an agentic
    workspace) pushes `{ type: "agentic_flow_open", flow, title, project_id?, contact_id? }`; the assistant opens the
    workspace over the page (`FirstMateAgenticFlow.open(null, …)`) and keeps an Open chip in the message.
  - **Going on to another flow by name**: `agentic_flow_next { flow? }` (and `pushNextRender(run, flow)`) hands off to any
    agentic flow, not only `agent.next`. Generate Proposal with no measurements asks "Do you want to order a measurement
    report, or enter them manually now?" (`documents/proposal-assistant.ts`); "Order a measurement report" goes on to
    `measurement_order` about the document's project (the documents host's `onNext`), and after ordering the agent can go
    back with `agentic_flow_next { flow: "proposal_generate" }`.
  - **The domain**: `firstmeasure/order-agent.ts` writes the opening from the project (or the contact's projects: one is
    asked about, "Yes, that one" is answered at once) and adds to every turn the project's address and report and what
    the company may order (`firstmeasure.report_orders`, `firstmeasure.exteriors`, `order_reports`), through
    `registerAgenticContext(flowId, (ctx, { project_id?, contact_id? }) => string)`.
  - **The order's widgets** (`libraries/flows/agentic-order-widgets.js`, loaded by agentic.js before the conversation
    draws). Jack (GP-364): the conversation **is** the normal order's left column, one part at a time with the agent's
    lines between them, and the other side is what the order shows on its right. `report_order` with `config.section`
    `map` is the other side: the project pane (the report workflow itself, `options.agentic`) showing only its right
    side, the map with its pins (the address field over it while the project has none), a Full Exterior's walkaround
    once its pins are placed, then `report_status` (the project's report: pending, expedite, the 3D model). The other
    sections are **parts**, drawn only in the conversation (the source's `inline(ref)`; agentic.js never opens them on
    the right): `type`, `report` (Roof or Full Exterior, where offered), `pins` (the pin count and **Pins placed**),
    `addons`, `delivery`, `notes` (and CC), `review` (what will be ordered and the order's own Order button) and
    `resume` (below). Each part is the workflow's own markup as it stands (`agenticOrder.parts()` in project-request:
    the same classes, so the same buttons, prices, selection and disabled states; the type buttons without prices),
    and a tap presses the same control in the pane (`press`, `input`, or the setters by value).
  - **Answered at once** (GP-364): a tap that answers a part (a type, Roof or Full Exterior, Pins placed, Continue) is
    said as the person's message with what the order asks next in that message's ui_context (`order_said`,
    `order_next`: the next part the order offers now, `order_price`, `order_balance`, `order_short`), and
    `firstmeasure/order-agent.ts` (`registerAgenticFollowUps`) answers it with the next part's line and card, with no
    model call. A project that already has a property type is not asked it (GP-380): the opening says it in one line
    ("Residential, as before.") and goes on to the report choice or the pins; with none, the type buttons show none
    selected (the order's `type_chosen`), not the residential default. A delivery speed tapped in the part or as its
    reply goes on at once, with no Continue. Anything typed goes to the model, which shows
    a part with `agentic_flow_show` (a part is always inline, never open) and `set` (`property_type`, `scope`,
    `addons`, `expedite`, `notes`, `confirm_location`, `place`).
  - **Credit** (GP-364): Order with too little credit opens the order's own top-up (billing, over the workspace) and its
    checkout. The waiting order carries `agentic: { flow, project_id }`; back from the checkout billing places nothing
    by itself: it marks it `topped_up` and opens the same flow about the project, whose map says "I topped up my
    credits." once; the order answers "I see your credits are topped up. Should I place the order now?" with the
    `resume` part (the waiting order and Place order). "Yes, place it" (or Place order) places it through billing
    (`tryAutoSubmitPending('agentic')`), and the reply shows the report's status. Tests:
    `public/v1/tests/agentic-flow-project.test.ts`.
- **The agent has every assistant tool**, as everywhere; an agentic flow adds instructions, not powers. Domain tools
  (the proposal's `proposal_builder_*`) are ordinary assistant tools that name their record.
- **Style.** `agentic_workspace` (`flows/styles.ts`): `container` (`host`: full screen in its app; `modal`), `chat_side`,
  `chat_width`. Not a modal in documents: it takes the tab full screen as a document does.
- **The card** (GP-599, the form builder): an opener that fills its own container may pass `card: true` (a desktop): the
  agent sits on the page's background with the opener's way back (`back: { label, run }`, in place of the X) and the
  flow's title as a pill over it, and the widgets are in a card beside it whose top row holds the opener's own controls
  (`bar: { before, after }`: the form's name and save state before the widget tabs, Publish after them) and the tabs.
  `tabs` (ids, or a function the player reads again on `refreshTabs()`) are offered from the start, in that order, and
  drawn the first time they are shown; a host widget's `label` names its tab; `onShow(id)` tells the opener which widget
  shows. On a phone the bar and the tabs are rows under the title, and a tab draws its widget in the conversation. While
  the conversation is hidden (`setChatHidden`) the back button moves to the card's top row.
- **The open layout** (the theme workspace): `canvas: true` with `card: true` draws no card. The widgets sit on the page's
  own background, the opener's bar is a plain row over them (name and state in `bar.before`, the main button in
  `bar.after`), and `--fmaf-canvas-margin` is the room around the whole workspace. A widget draws the one card it needs
  itself (the settings, inset). The header is a row of its own over both sides: the
  way back, the thing's name and its state at the left, the buttons at the right, and no title for the agent. The agent
  starts under it, so opening, closing or resizing the agent moves nothing in it. There is no agent button in the
  workspace (the top bar's assistant button, `PlatformAssistant.dock.host`, opens and closes it). With `ownHead` a widget
  draws that row itself: `var(--fmaf-lead-room,0px)` at its left, `margin-left:var(--fmaf-chat-room,0px)` on what is
  under it, and its height through `setHeadHeight(px)`. Phones and openers without `canvas` are unchanged.

- **Templates' New** (GP-707, Jack 2026-12-21), `flow_template/studio_new` (config library, `subject: "person"`: the
  person's own conversation until something is made): New in Templates (Documents, Workflows, Themes, Websites, Portal,
  and the Branding/Settings menu) opens this workspace over the section in the open layout, with the way back and "New
  <thing>" where the editor's name will be, and no editor yet. The agent asks "What do you want to make?" and the host
  widget `make` (`apps/documents/studio.js` `openMaker`) is the picker beside it: the kinds of document, the themes and
  workflows to start from, a website, the portal's page templates (`web-editor/app.js` `makeOptions()`/`make()`). A tap,
  or the agent (`agentic_flow_show { widget: "make", set: { make, name } }`, matched against the picker's names, which
  the page sends as ui_context `make_options`), makes it, and its editor opens in the same place: the template, theme
  and page workspaces open with `thread`, so the same conversation goes on there (their opening line follows the
  question). A new website opens its starter home page there; a site's own New page buttons ask the same way (the web
  editor's `embed.onNewPage`, with the site's page templates). Workflows still open their own editor (not agentic yet). Without the assistant or the flow, New opens the
  old dialogs; "Upload examples or more options" under the document kinds opens the document dialog. Call scripts
  (`scriptsOnly`) never come here: their New opens a blank script beside its agent (GP-706). Marketing and custom
  folders keep their own New.
- **The agentic SMS setup** (GP-676), `flow_template/sms_setup`: business texting set up in a conversation, carrier
  registration (10DLC) in small pieces, the number, the plan and the carriers' review. Widgets `sms`
  (`agentic-sms-widgets.js`), launch point `comms.texting.setup`, where it is the platform's default. The agent has no
  tool for the tax ID, agreeing, submitting, reserving or paying. See
  [guided experiences](guided-experiences.md), "The agentic SMS setup".
- **The agentic supplier setup** (GP-575), `flow_template/suppliers_setup`: who the company buys from, what each one
  charges and how each one takes orders, with the source `suppliers` (picker, price list, ordering) and the assistant's
  supplier tools; the launch point `operations.suppliers.setup` ([guided experiences](guided-experiences.md), "Supplier
  setup").

- **The price book agent** (Jack, 2026-12-07), `flow_template/pricebook_agent` (config library, `subject: "none"`: the
  organization's one conversation about its price book): the assistant docked beside the price book item in Settings >
  Pricebook (`apps/settings/company.js`) and on the Pricebook page (`apps/pricebook/app.js`). It is the default way to
  set how items are calculated: the person says how they figure a material ("this is how I figure my starter", "3
  bundles per square") and the agent sets the item's quantity formula, waste, unit and order packaging. It never adds
  prices. `libraries/pricebook/pricebook-agent.js` (`FirstMatePricebookAgent.prepare({ orgId })`) makes the dock
  element and the mount options (`FirstMatePricebook.mount`'s `dock`, its own rounded card to the right of the item
  card, and `onActiveItemChange`), then `attach(handle)` opens the player in it headless (`header: false`) with no
  widgets, so the conversation fills the card edge to edge, with no head of its own (GP-596). It is the page's
  assistant, not a second one: the dock registers as the global assistant's dock host (`PlatformAssistant.dock.host`,
  `tray: true`), so the top bar button opens and folds it, and folded it leaves no rail (`dockRail: false`). A drag bar
  on the dock's left edge sets its width (`fm_pricebook_dock_width`, per browser). The open item goes to the model
  as plain ui_context values (`pricebook_view`, `pricebook_item_id`, `pricebook_item_name`, `pricebook_item_category`:
  ui_context takes scalars beside its known keys, and an object there drops the whole context); after each reply the
  price book reads its state again (`loadState(true)`, `refresh()`). Only with the assistant (`apps.assistant`) and
  wider than 900px (the player's phone width); otherwise the price book is unchanged. Tools: the published actions
  `pricebook.item.read` (by id or query: unit, formula as text, waste, the measurements it reads, order packaging) and
  `pricebook.item.calculation.set` (a formula over the measurement dictionary's keys, checked for the price book's
  grammar; `include_waste`, `unit`, `order_packaging` with `units_per_package` or `packages_per_unit`; only what is
  given changes), in `pricebook/item-calculation-publication.ts`, and the how-to `set_item_calculation`. Tests:
  `public/v1/tests/pricebook-item-calculation.test.ts`.

**The title never changes** (Jack, GP-366): the workspace's header is the workflow the person started, read once from
the conversation's own title (which a chain keeps, so reopening the chained conversation shows it too). A flow it goes
on into (a proposal ordering its measurement report, the documents setup going on to the first proposal) never renames it.
A **switch** to another kind of document (below) does: the work is that document now.

**Switching between document flows** (Jack, GP-390): the document flows (a proposal, an invoice, a change order, a
completion certificate) are one family, so one conversation serves them all. Where it was started ("New Proposal") only
sets where it begins; when the person says they meant another kind ("actually I need an invoice"), the agent says "No
worries, let's do the invoice instead." and switches, keeping everything said so far.

- A domain registers each member with `registerAgenticSwitch({ flow, label, about, document_type?, host? })`
  (`flows/agentic.ts`; the proposal and the invoice in `documents/invoice-assistant.ts`, the change order and the
  completion certificate in `documents/document-flows.ts`). Every member's prompt lists
  the others this organization has, and the agent calls `agentic_flow_switch { flow }`, which pushes
  `{ type: "agentic_flow_next", flow, switch: true, document_type?, project_id }` (the conversation's project, or the
  project of the document it is about).
- `host: true`: the flow works on a draft its host makes (a proposal's document), so the tool refuses it unless the
  workspace said it can make one: its ui_context `switch_to` (a comma-separated list of flow ids; the documents tab sends
  all four, `DOCUMENT_FLOW_SWITCHES`). A flow about the project (Generate Invoice) opens anywhere.
- The player asks the host (`onNext({ flow, from, render })`, `render.switch`); a host that makes no draft (null) still
  goes on to a flow about the project with the render's `project_id`. The conversation route takes `switch: true`: the
  carried thread takes the new flow's subject **and title**, and the header follows it. The documents tab
  (`switchDocumentFlow`) makes the new draft from the company's default template of the type (`startFromTemplate(...,
  { open: false })`), and archives the draft it leaves when the switch left it empty (no lines, no change described, no
  items still to finish).

**Generate Invoice** (GP-390), `flow_template/invoice_generate` (config library), about the project (`ensure: ["project"]`):
opened from Finances › Generate invoice (`money/project.js`, over the page; the GP-104 dialog stays for a company with the
assistant off), the Invoices tab's New invoice (`apps/invoices/app.js`: pick the project, and the flow opens over the tab
about it, with no project window, GP-531; with the assistant off it opens the project's Finances dialog), Documents › New ›
Invoice (full screen in the tab, as the proposal builder), a switch, or the global assistant. It always makes the
**Finances invoice** (`payments/invoices.ts`), as Finances' dialog does. Closing it is final: the Finances route
`moneyView=new_invoice` that opened it is cleared on close and never opens it again while it is open (GP-531).

- **The draft** is kept on the server per project (platform collection `invoice_flow_drafts`, `documents/invoice-assistant.ts`):
  `POST /v1/payments/organizations/:orgId/projects/:projectId/invoices/draft { flow: true, params?, fresh?, made? }`
  reads it (a new one the first time, or after one was made when `fresh`), saves `params`, and answers what
  `resolveInvoiceDraft` resolves (the same workflow, template and figures as Finances' dialog) with `invoice`, the Finances
  invoice it describes (`invoiceInputFromDraft`), and `made`. The form, the invoice and the agent read and write that one
  draft, so a conversation opened again finds it as it was.
- **The widgets** are the source `invoice` (`libraries/flows/agentic-invoice-widgets.js`, loaded by the player on
  demand), `config.section`. Jack (GP-531): the invoice is a widget of its own on the right that works without the agent.
  `settings` is **the invoice itself** (the invoice document's workflow `wfl_invoice`, drawn by `FMDocWorkflow` as
  Finances draws it: what it bills, its charges, dates, sales tax, paid in full, the note), filling its side with the
  form scrolling and the total, **Preview**, **Download** and **Send** under it (a phone's pane). Send or Download opens
  the send section's form under the invoice (a render's `set.mode` `send` / `download` does too); once it is made the bar
  says so and offers Start another invoice. `preview` is the invoice as the customer gets it, drawn again after every
  change; `send` is sending on its own (older conversations). Pressing Send or Download makes the Finances invoice,
  records it on the draft (`made`) and says "I sent the invoice." or "I downloaded the invoice." A hidden ⓘ tooltip of
  the form is not drawn at all (`firstmate-doc-workflow.js`), so a narrow side has no stray horizontal scroll.
- **The agent** reads and changes the draft with `invoice_flow_read` and `invoice_flow_set` (what it bills, other
  charges, the dates, sales tax, paid in full, the note; `new_invoice` starts the next one), and every turn's prompt
  carries the draft and the project's account (`project_account`: the agreement's total, paid, still owed and each
  payment), so it answers "how much do they owe". The opening (GP-531) says the project, its customer and account
  ("Let's generate an invoice for 12 Oak St (Jane Doe). The agreement is $12,000.00: $3,000.00 paid so far and $9,000.00
  still owed. Next up is the progress payment, …"), then "What do you want to charge for?" with the invoice opened on
  the right and the payments it could bill as replies ("Progress payment ($4,000.00)", the final payment, the remaining
  balance; with no agreement Deposit, Progress payment, Final payment, which the agent asks the amount of) and Something
  else. A payment reply bills it at once; it, Something else, Show me the invoice, Send it, Download it, Change something
  and Make another invoice are answered without the model, and so is what the send widget says. Its work is done once the draft was made into an
  invoice; opened again then (`registerAgenticReopen`, a domain's own line instead of "How can I help"), it starts the
  next invoice. Tests: `public/v1/tests/agentic-flow-switch.test.ts`.

**Generate Change Order and Generate Completion Certificate** (GP-395), `flow_template/change_order_generate` and
`flow_template/completion_certificate_generate` (config library), about a document (`subject: "document"`): each works on
a real draft of its type (`change_order` from `tpl_change_order_default`, `completion_certificate` from
`tpl_roofing_completion_certificate`) that the documents tab makes: Documents › New › Change order / Completion
certificate opens it (with the assistant on; else the template's steps), as does a switch from any other document flow.
Built as Generate Invoice is (`documents/document-flows.ts`, one entry per kind):

- **The questions are the document's own workflow steps**, one at a time, in the conversation: the widget source
  `document` (`libraries/flows/agentic-document-widgets.js`, `config.step`) draws that step of the draft's workflow with
  `FMDocWorkflow` (a workflow of one step: no step list, title or Previous / Next), always inline, the newest card live
  and earlier ones folded, with **These look right**. Each change is a `PATCH` of the draft's params and tells the page
  (`fm:agentic-document:saved`), which draws the open document again. The host lends the form its services (the price
  book picker) with `window.__fmAgenticDocumentHosts.set(documentId, () => ({ services, scope }))`. A change order asks
  `change` (what is changing and why, the work it adds) then `payment` (wfl_change_order); a certificate asks
  `st_completion_details` then `st_completion_terms` (wfl_roofing_completion_signoff). Its dates start as today.
- **The document and Send** are the proposal builder's own host widgets (`proposalWidgets`: `preview`, `send`):
  the document with Print, Download and Edit manually, and the Send dialog; the customer signs from the email.
- **The agent** reads and changes the draft with `document_flow_read` and `document_flow_set` (a change order's reason,
  date, lines, payment `on_receipt` / `with_final` / `half` from the workflow's presets, tax; a certificate's dates, work
  completed, items still to finish, warranty, collecting the balance), each a `patchDocumentInstance`; the step it changed
  and the document are drawn again, and every turn's prompt carries the draft (`registerAgenticContext`, which gets the
  `document_id` of a flow about a document). These look right (the next step, or what is still missing, then the
  document), Send it (after the quiet pre-send check), Download it and Change something are answered without the
  model. Its work is done once the document leaves draft. Tests: `public/v1/tests/agentic-flow-switch.test.ts`.

**Chaining** (Jack, 2026-11-29): agentic flows run back to back in one workspace, so a person who picks the agentic
path stays agentic until the work is done: the documents setup's agentic flow (`documents_setup`: the company's type and
details ensured first, then the proposal template) chains into Generate Proposal for the first proposal. A flow names its
successor in `agent.next`; when its work is done the agent calls `agentic_flow_next`, whose render
`{ type: "agentic_flow_next", flow, label? }` asks the host (`onNext({ flow, from })` in `FirstMateAgenticFlow.open`) for
the next flow's record (`{ document_id? , project_id? }`, or null to stay); the workspace then opens the next flow in
place (its header, widgets and conversation) and its opening plays on. Without `onNext`, a next flow whose subject is
`none` or the same record opens in place by itself.
The chat goes on (`continue_thread`): it never jumps to another conversation (GP-377). When the next flow's record
already has a conversation someone wrote in (a second proposal ordering its report for the same project), the carried
chat keeps its own subject, `agentic-flow:<flow>:<record>@<thread id>` (its run, and the report order's saved state and
waiting order in the browser, are that chat's own too); the workspace names its thread on every later read, and opening
the flow about the record alone still opens the record's own conversation.
The prompt names the next flow and offers the tool only while `agent.next` names an agentic flow; a domain's canned
answer hands off the same way (`pushNextRender`). A flow that names itself is refused on save; a next flow that is not
an agentic flow (yet) is a save warning. The old flow's widgets are destroyed, the dev console hears
`fm:agentic-flow:close` then `open`, and `onClose` still means only that the person closed the workspace.

**Sub-workflows** (GP-393, Jack 2026-11-30): small reusable flows that a tool's answer hands the agent when something
its work needs is not set up, so the agent never has to work out those checks itself. A domain registers one with
`registerAgenticSubflow(id, build)` (`flows/agentic.ts`): built from what is true now (null when nothing is needed), it
has a state, why, its default opening line, its replies (each may answer itself), placeholder and steps. A tool puts
`agenticSubflowNotice(flow)` in its result as `needs`: the whole default flow, so the agent can run it as written
(`agentic_subflow_start`, optionally with its own opening line so it follows the conversation), change it (its own
replies) or handle it by hand with its other tools. `startAgenticSubflow` marks the reply's `reply_options` render with
the sub-workflow (`subflow: { id, input }`), so a tap on one of its replies is answered by the sub-workflow before the
domain's canned answers; an answer that ends it (`done`) hands back to the flow it ran in
(`registerAgenticSubflowDone`), which says its next line, so a canned path never stalls. Registered today:
- `notifications` (`assistant/agent/notification-checks.ts`): the person's notifications for something they are
  promised (a document signed, a reminder) are off: turn them on (`notifications_turn_on`, the ordinary preference
  writer) or not now; with the Notifications app off for the company it says who can turn it on.
  `notificationReach` (`platform/notifications/reach.ts`) is the one check: the app, the person's preferences as delivery
  reads them, and active phones for push. Every tool that promises a notification or makes one (`create_agent`
  reminders, `configure_notification`, `save_delivery_rule`, the proposal's e-signature) puts it in its answer.
- `payments` (`payments/agent-setup.ts`): the company cannot take payments online yet (`paymentsSetupState` in
  `payments/setup.ts`: not started or started and not finished; someone who manages company settings): set them up
  (`payments.setup.start`, then the full-width `payments_setup` widget with the partner's application), skip for now, or a
  reminder tomorrow morning (a one-time `create_agent`, with its own notification check). Waiting for approval or
  declined is a line, not a question (`paymentsNote`).
- `feedback` (`feedback/assistant.ts`): someone asks a project's customer for a review (`feedback_request_send`) before
  the company's feedback is set up: the quick feedback setup in the project's conversation (how the request looks, who
  is sent on to a public review and where), the feedback setup flow's steps without its automation step, then the
  request goes out and the automation is offered ([guided experiences](guided-experiences.md), "Feedback setup").

**Delivering a proposal** (GP-393, `documents/proposal-delivery.ts`): after the first proposal's preview (style and
wording) the flow asks the company's usual payment schedule once (canned 50/50, 40/30/30, 30% down, paid when done, or
the person's words through `proposal_builder_payment_schedule`); it goes on this proposal and is kept as the company's
default (`proposal_delivery` module), which every generated proposal takes. Sending then asks, each once and only while
not known: the schedule, payments (the sub-workflow, once per proposal), the e-signature (with the notification check
for a signed document) and, the first time, a customer portal link or a PDF (kept in document settings), then shows the
send screen. The steps are read from what is true, never from where the conversation is, so the model
(`proposal_builder_delivery` with `next`) and the canned answers land on the same next step.

**Launch points everywhere** (Jack, 2026-11-29): anything that launches a flow with more than one candidate asks its
launch point (`FirstMateFlowLaunch.choose`, "Launch points"); on development the selector shows. A guided setup is a
candidate like any flow: an experience that names a `launch_point` is asked before it plays (`documents.setup` for the
first New document: the guided setup, or the agentic `documents_setup` flow).

**The conversation** is the shared assistant's, in the thread with subject
`agentic-flow:<flow id>[:<document or project id>]` (`flow:<id>` is the flow editor's conversation). It is kept at the
scope of what the flow sets (GP-331, [global assistant](global-assistant.md#conversation-scope-gp-331)): the
document's or project's, or the organization's for a flow about neither, shared by everyone who may open it; its run
stays each person's. A document a flow opens on remembers it (`metadata.agentic_flow_id`, the last flow to open it
while it is a draft), and opening that draft again from Documents opens the flow and its conversation instead of the
editor (`documents/project.js` `openEditor`; Edit manually still opens the editor). Opened again after someone wrote
in it, the agent asks how it can help, once (`agentic_flow_reopen`, never stacked).

- `POST /v1/flows/organizations/:orgId/agentic/:flowId/conversation { document_id?, project_id?, reopen? }` makes it (or
  finds it) and answers `{ thread, flow: { id, version, name, agent, steps }, run, setup_steps }`: `run` is the
  conversation's flow run (`{ id, revision, status, step_id, flow_version, answered: { <step id>: { <key>: answer } } }`,
  or null), `setup_steps` the setup steps it asks or ensures (`{ id, version, widget, title, subtitle?, ui, options,
  writes, answered, ensured }`), and `agent.widgets` includes the widgets made for ensured steps. A new thread gets the opening lines,
  each `data: { source: "agentic_flow_opening", flow_id, suggested_replies?, composer_placeholder?, renders }`, where
  an opening widget is `{ type: "agentic_widget", widget, inline: true }`.
- While the thread is the flow's, the assistant's prompt carries the flow (`flows/agentic.ts`): the instructions, the
  steps in order with theirs, the widgets with their descriptions, and the subject; with question widgets, what must
  be answered (ensure) and what is (Steps as widgets, above).
- **No dashes** (GP-371): the prompt tells the model never to write an em or en dash, the assistant's `finishReply`
  turns any it still writes into a comma (`withoutDashes`), and a flow's copy (flow, setup step and guided entries)
  has none: rewrite the sentence with a comma, a colon or a full stop. `tests/agentic-flows.test.ts` checks the snapshot.
- **Renders** (on any reply): `{ type: "agentic_widget", widget, open?: true, inline?: true, title?, rows?: [{ label,
  value }], note? }`. `open` shows the widget on the other side (adding it to the header); `inline` draws the compact
  card in the message. `agentic_flow_show` makes one; `agentic_flow_reply_options` sets the suggested replies and the
  composer's placeholder (`reply_options`, as GP-310; the same helper as every agent's `suggest_replies`, GP-553).
- **Canned answers** (GP-315): a tap on an opening reply that a domain answers itself skips the model, as the
  calculations editor's do (the proposal's roof types generate the proposal at once).
- **Answers from the data** (GP-356): a setup's taps and finished questions never wait for the model. When a domain has
  no answer, `agenticFlowPresetReply` answers from the flow's data, with no model call:
  - a tap on an opening reply enters the first step with work left;
  - a tap on a step's reply (`agent.replies`) says its `say`, opens its `open` widget and, with `next`, enters the next
    step;
  - a question widget (`setup_step`, `step`) the last message showed and that is now answered (its Done says the answer
    as the person's message): "Got it." and the step's next unanswered question (the widget's `ask`, else the setup
    step's title), or the step's `done` lines and the next step.

  Entering a step says its `say` lines, opens its first unanswered question and offers its replies; when an earlier
  answer already settled its first question, the open one is asked instead, and a step with no question left and no
  replies opens its first other widget (a page of a setup). A step is passed
  when its `when` is false (a published read, as the person, and the one condition contract over its value) or its
  questions are all answered (an earlier answer settled them). A step with no `say`, a reply with nothing to say, and
  anything typed go to the model, which reads the conversation as always. Only a flow whose steps declare `say` or
  `replies` is answered this way; the CRM setup (`flow_template/leads_setup`) is the example. An agentic
  conversation's canned answers are tried before the assistant prepares the prompt (`presetFirst`, after the same
  access check), and the setup steps answered by one export read it once, so a tap is answered in the time of a save.

**The browser** (`libraries/flows/agentic.js`, `FirstMateAgenticFlow`):

```js
FirstMateAgenticFlow.open(container, {
  orgId, flowId, subject: { document_id?, project_id? },
  widgets: { <id>: { mount(el, ctx) -> { refresh?(), destroy?() }, card?(render) -> html } },  // the host's widgets
  getContext?() -> {},           // added to ui_context
  onClose?()
}) -> { show(widgetId), refresh(widgetId?), close(), assistant }
// mount ctx: { orgId, subject, flow, widget (its ref), render (the render that opened it), open(id), say(text), close() }
```

It draws the header, the workspace (`PlatformAssistant.workspace`), mounts the assistant on the conversation above,
opens `agent.open`, and opens or refreshes a widget for each `agentic_widget` render. The assistant draws an inline card
through the surface (`surface.widgetCard(render)`, else a plain card with the title and rows) and tells the surface when
one is tapped (`surface.onWidgetOpen(id, render)`).

**Widget layout** (GP-383, Jack 2026-11-30). On a desktop a widget is `padded` (the default: it sits in its side
with room around it) or `expanded`: a viewer that runs to the frame's top (under the header), right and bottom, with
the header's buttons (the widget tabs, Edit agent, the widget's own buttons and the X) floating over it as dark pills,
the look of the document viewer's zoom tools. The ref's `layout` says which, else the host's widget or the source
(`layout`, or the source's `layout(ref)`); the proposal's document is `expanded`. A widget's own buttons come from
`ctx.paneAction({ icon, label, confirm?, go?, run })` on a desktop too: in the header, before the widget tabs, while
it is shown (Edit manually). A phone keeps its pane (below), where those buttons float top right of it.

**Widget size** (GP-394, Jack: "those styles should probably be paired"). The two big styles go together: `size:
"large"` (on the ref, the host's widget or the source, or the source's `size(ref)`) is `expanded` on a desktop and a
pane on a phone (`phone: "pane"`); `size: "normal"` is `padded` and inline. A `layout` or `phone` at the same place
wins over its `size`, and each is looked up ref first, then the host's widget, then the source. The proposal's
document (`preview`) and the payments setup (`payments_setup`) are `large`; a new viewer or embedded page should say
`size: "large"` rather than the two settings apart.

**Payments setup** (GP-394): the `payments_setup` source embeds Forward's hosted merchant application, the same embed
as the payment setup window (`FirstMatePaymentsSetup.embed(container, { orgId, onReturn, onStatus })`,
`libraries/payments-setup/payments-setup.js`; [payments](payments.md)). It is `large`. When Forward's finishing page
(`/portal/payments-setup-complete.html`) asks to go back, the widget reads Forward's answer
(`FirstMatePaymentsSetup.outcome`) and the person says "I submitted the payments application"; an application already
submitted shows that with Continue, which says the same (never by itself on mount). A refusal (no company settings
access) says who can. The server turns online processing on before it shows the widget (`payments.setup.start`).

**Agentic flows on a phone** (GP-366, Jack 2026-11-30). On a phone (900px wide or less, decided when the workspace
opens) an agentic flow is one chat, never two sides to switch between:

- The header is a back arrow (always leaves the workflow, back to where it was opened) and the title: no icon, widget
  tabs, Agent button or X. The phone's own back (the host's back, e.g. documents `pressBack` → the workspace's
  `back()`) instead scrolls up to the turn before, animated, and leaves only from the top (or goes from the pane to
  the chat).
- Every widget is drawn in the conversation. The assistant gives the surface a card for every widget a reply shows
  (`surface.inChat`, also for `open` renders) and calls `surface.onRender(msgs)` after each redraw; the flow puts the
  live widget in the newest card of it (`.fmaf-slot.is-live`, the widget in `.fmaf-live[data-fma-live]`), older cards
  stay compact (a tap scrolls to the live one), and a widget no message shows waits under the messages. A question's
  options shown "on the right" (`reply_options` with `display: widget`) are the conversation's own answers to tap.
  Widgets get `ctx.phone` and `ctx.inline` to draw their short version (setup steps get `ctx.phone`: the company type
  shows only its likely kinds, without search, `setup_step/company.type` options `likely` and `unlikely`, ordered by
  likelihood; a desktop shows them all in that order).
- **Where the conversation rests** (desktop too): the last message's answers to tap are fixed just above the message
  box (out of the scrolling conversation), and under the thread, above them, is room (about an inch; half on a phone;
  none under a phone's pane) so its end shows. After a reply it rests at the bottom with that room when the newest message and its
  widget fit with it, tight to the bottom when they fit only without it, else at the newest message's first line.
- At most one widget is a **pane**: something to look at (the proposal's document and styles, the report order's map).
  A widget is a pane when its ref says `phone: "pane"` (or `size: "large"`, above), else when the host's widget or the
  source says so (`phone` or `size`, or the source's `phone(ref)`). The header's chat / pane toggle grows it down over the conversation (its height
  animates) and leaves a mini chat under it: the newest reply (or the typing dots) and its answers, at most a third
  of the room, without "What changed", then the message box. A pane widget's own buttons (`ctx.paneAction({ icon,
  label, confirm?, run })`, the document's Edit manually, which asks first) float in the pane's top right, so they
  show only with it. Opening another pane widget replaces it; its card in the conversation opens it again. Documents
  open these workflows full screen on a phone (over the project window's header and tabs).
- The flow's message box is the bottom bar: while one is open, `<html data-fmaf-phone>` is set (and
  `fm:agentic-flow:phone` fires), so the project window's footer bar (notes, to-do, camera, activity, Agent) is hidden
  and an open tray closes. There is one agent on screen, the flow's.
- **One player for every agentic workflow.** The phone layout lives in `libraries/flows/agentic.js` only, so a workflow
  that draws the assistant's workspace itself (`PlatformAssistant.workspace`) does not get it.
  `tests/agentic-workspace-single-player.test.mjs` fails on a new one; the Ops configuration editor is on the player
  (GP-374, below) and Operations settings (GP-375) is being moved onto it.
- The agent is told the layout (`layout: phone` in the navigation metadata) and never says where a widget is on the
  screen; fixed copy says "from the list", "in the measurements", never "on the right".

**The agentic document viewer** (GP-577, Jack 2026-12-07). A document opened from the Docs tab to look at (not onto its
steps, and not Generate Proposal's Edit manually) is the agentic flow `flow_template/document_view` on a desktop: the
conversation about it on the left, on when it opens, and the whole document screen (its top bar, the viewer or the
editor, History, Send) on the right as the host widget `preview` (`documents/project.js` `attachAgenticViewer`). The
screen draws at once and moves into the widget when the player is ready (opener options `open: 'preview'`, shown at once
whatever the opening asks, and `header: false`, the screen's top bar is the header; `setChatHidden` turns the
conversation off and on). The screen's Agent button and the project window's (registered with
`PlatformAssistant.dock.host`, found by `project-trays.js` with `dock.hostIn`) turn it off and on, so the window's agent
never docks over the document. `documents/viewer-flow.ts` gives the agent the document every turn and its opening line
and answers by kind and status; the shared document tools edit it. A viewer is registered with
`registerAgenticDocumentViewer`: it is never remembered on a draft as its flow. Viewing a document holds the project
window's details tray like a document flow (`syncDetailsTrayHold`). Run `tests/document-viewer-flow.test.ts`.

**The form builder** (GP-584, Jack 2026-12-07). A website form opened from Settings › Forms is the agentic flow
`flow_template/form_build` about it (`subject: "form"`, opener subject `{ form_id }`; the route checks
`manage_company_settings` and that the form is the organization's), full screen over the Settings app
(`FirstMateSettingsFullScreen`) with `header: false` and the builder's own bar (back, name, widget tabs, Agent, Publish).
Its widgets are host widgets drawn by `apps/settings/forms.js` (preview; build, style, pricing and settings beside the
preview; submissions); `forms/form-flow.ts` registers its context, opening and reopen line. See
[forms](forms.md), "Authoring".

**Dev mode** (GP-319). The dev console's **Agentic flows** section ([dev console](dev-console.md),
`dev-console/sections/agentic-flows.js`) lists the flow open on the page first, then the organization's agentic flows
and the library's (`flow_template` entries of kind `agentic`), and opens one in the agentic flow editor
(`libraries/flows/agentic-flow-editor.js`, data only, no flow-specific code):

- **Agent**: header title and icon, the instructions (its prompt), the widget it opens on, the subject, and each opening
  line with its suggested replies, composer placeholder and inline widgets. **Steps**: each step's title,
  `agent.instructions`, `agent.say` and `agent.widgets` (blocks and branches are in **JSON**). **Widgets**: the declared
  widgets (id, label, icon, description; a catalog widget's id, version and configuration). Renaming a widget carries the
  new id to everything that names it; removing one takes it out of `open`, the opening lines and the steps.
- **The widget picker** (every widget list and **Declare a widget**) offers the flow's own widgets, the surface's widgets
  the open workspace announced and every widget of the platform catalog (`libraries/platform-widgets/catalog.json`, the
  browser copy of `platform/widgets/catalog.ts`), grouped by app. A catalog pick declares `{ id, label, source:
  "platform", widget, version, config: {}, description }` (id from the catalog id, made unique).
- **Code**: where the definition lives (the organization's copy and version, or `flow_template/<id>` and its revision),
  the files the workspace announced (each host widget's `files`, its `files`), the files the definition names in
  `metadata.code_files` (`[{ label, path }]`, for the domain tools), the catalog widgets it uses with their data
  providers, and the files every agentic flow runs on, each with the served copy (browser files) and GitHub. Code is
  changed in a checkout and shipped, not here.
- **Check** sends the draft to `POST …/flows/preview`, which parses it with the contract; **Save for this organization**
  is `PUT …/flows/:id` (`saveFlow`, published, `expected_version`: 0 over the library default, which then stops playing
  for this organization); **Save to the library** writes the `flow_template` entry's `definition` through the config
  library (other fields kept, `expected_revision`), checked by the same contract. Every refusal's issues are shown beside
  the field their path names and listed under the tabs. Nothing is checked in the browser.
- **The workspace tells the console it is open.** On development the player dispatches on `window`
  `fm:agentic-flow:open` with `{ key?, orgId, flowId, name?, widgets, files?, reload?(definition) }` (`widgets`: its
  `widgets` option, or `[{ id, label?, icon?, files? }]`; `files`: `[{ label, path }]`), `fm:agentic-flow:close` with
  `{ key }` when it closes, and answers `fm:agentic-flow:query` by announcing again (the section loads late and asks).
  After a save the editor calls `reload(definition)` and dispatches `fm:agentic-flow:saved` `{ orgId, flowId, version,
  definition }`.

**Talking to the editor** (GP-363, Jack: "restart the chat, see the beginning conditions, alter them, alter the entire
flow, and do it all agentically, within seconds, with feedback while it happens"). Development and the development tools
audience only (`guidedDevAccess`, as the dev console; everyone else gets 404 or 403), in `flows/agentic-editor.ts`:

- **The chat column** (`libraries/flows/agentic-flow-chat.js`): beside the tabs on a wide panel (the workspace's Edit
  agent panel), its own **Chat** tab on a narrow one (the dev console). It is the shared assistant (there is no flows
  agent, and it is the assistant's model, recorded in the AI usage ledger by the agent runtime) in the person's own
  conversation with subject `agentic-editor:<flow id>` (`POST …/agentic/:flowId/editor/conversation { fresh? }`; New
  chat sets the last one aside). Multi-turn: ask about the flow, then have it changed. While that conversation is open
  the prompt carries the whole definition (up to 40,000 characters; longer: `agentic_editor_read`), where it lives and
  what the beginning conditions are, so a question needs no tool round and a change is one, and a plain reply ends the
  turn (`textAnswers`).
- **Its tools**, offered only in that conversation (`allowTool`): `agentic_editor_read` (the definition, where it lives,
  the live beginning conditions) and `agentic_editor_change { changes: [{ op: set|remove|insert, path, value (JSON) }] |
  definition, note, save_to: auto|organization|library }`, which applies dotted-path changes to the stored definition,
  checks it with the contract and saves it at once where it lives: this organization's copy (`saveFlow`, published) or
  the library's `flow_template` entry (`saveEntry`, note `In-app agent tweak: …`, author kind `agent`). A refusal
  returns the contract's issues for the agent to fix.
- **In-app tweaks** (Jack: something to denote they were tweaks made in the app): every save from the editor, the
  agent's and the person's, appends `{ at, via: agent|editor, by, saved_to, note }` to `metadata.in_app_tweaks` (the
  last 30), listed on the **Code** tab; library saves also say so in the revision's note.
- **Feedback while it works**: the assistant's `onProgress` (agents/runtime.ts) publishes each tool it starts and ends,
  its interim text and the save itself as platform events, topic `flows.agentic-editor.<flow id>`, to that person only
  (never another stream, [realtime](realtime.md)); the column shows them as steps with a clock. The save event carries
  the render `{ type: "agentic_editor_saved", flow_id, saved_to, version, revision, note }`, so the editor reads the flow
  again and calls the workspace's `reload(definition)` the moment it is saved, before the reply (the reply's renders
  carry it again; each save is applied once). Unsaved edits in the editor are kept (Discard shows the agent's version).
- **Beginning** tab: what a conversation of the flow starts from. The definition's part is edited with the draft (the
  opening lines, `agent.open`, `agent.subject`, `agent.ensure`, `agent.next`); `GET …/agentic/:flowId/beginning
  { document_id?, project_id?, contact_id? }` (the open workspace's record) answers what it starts from here, as saved:
  the opening as a domain writes it (`agenticOpeningLines`), the setup steps it asks or ensures and whether this
  organization answered them, and the flow's part of the agent's prompt.
- **Restart**: `POST …/agentic/:flowId/conversation { …, restart: true }` (development tools audience) sets the
  conversation of the flow and record aside (its subject becomes `restarted:<time>:<subject>`, kept) and opens a new
  one with the opening; the workspace's `restart()` (announced with `fm:agentic-flow:open` beside `reload` and
  `subject`) opens it in place. Answers already saved (setup steps, a run's step answers) are the organization's data
  and stay.
- **Roll back to a message** (GP-466): in an open workspace every stored message but the last has a small button beside
  it (on hover; after a tap on the message on a phone), for the development tools audience (the dev console is on the
  page). `POST …/agentic/:flowId/rollback { thread_id, message_id }` (`rollbackAgenticConversation`, development tools
  audience) makes that message the last one: the conversation's flow run (`agenticRunId`) goes back to its last event
  at or before the message through `rollbackRun` (effects with `undo` undone, the rest listed as kept; refused past a
  signature, a payment or an outcome, and then nothing is deleted), and the later messages are deleted. The workspace
  then opens the flow again in place, so every widget is drawn again from the server. Setup steps answered through
  their published actions stay, as with Restart; a hand-off to another flow or project among the later messages is
  refused (Restart instead). Message bubbles carry their stored id (`data-fma-mid`, platform-assistant.js).
- A Claude model was asked for: dev web has no Anthropic key and the agent runtime speaks the OpenAI Responses API, so
  the chat runs on the assistant's model until a provider is added there.

Run `tests/agentic-flow-editor-browser.test.mjs` in `public/v1` (`--import tsx`) for changes to the editor, its chat or
the section, `tests/agentic-flow-editor-agent.test.ts` for the editor's conversation, tools, beginning and Restart, and
`tests/agentic-flow-rollback.test.ts` for rolling back to a message.

## Launch points (GP-320)

Decided by Jack on 2026-11-29: anywhere we launch into a flow, several **candidate** flows can be developed for it and
one picked. Which one an organization gets is a configuration setting, not a feature flag. On development the
development tools audience gets a **flow selector** instead; everyone else launches the default with no UI.

- **A launch point** is declared in code (`flows/launch-points.ts`, `LAUNCH_POINTS`): `{ id, label, description,
  candidates_from }`. The first is `documents.new_proposal` (Documents › New › Proposal).
- **Candidates** are what the caller offers (the browser passes them; e.g. `agentic` → `flow_template/proposal_generate`
  and `stepped`, the template's document workflow) followed by every published organization flow, and every library
  flow template that plays as it is and the organization has no copy of, whose `metadata.launch_points` lists the point
  (id `flow:<flow id>`, with kind, style, steps, version and source).
- **Which one launches**: the organization's default if it is offered, else the platform's, else the first offered.
  The organization's default is the branch module `flow_launch_defaults` on the default branch (`points[pointId] =
  { candidate_id, set_by_user_id, set_at }`, plus a `history` of every change: from, to, who, when; the generic branch
  module route needs company settings for it too). The platform's is config library data: kind `flow_launch_default`,
  entry id = the point, `{ candidate_id, note }`. Never hard-code a default in a caller.
- **Routes** (each declares `customer_or_staff` in its options, ready for when `/v1/flows` is a covered prefix):
  `GET /v1/flows/organizations/:orgId/launch-points` (the declared points);
  `GET …/launch-points/:pointId?offered=a,b` → `{ point, candidates, default_id, organization_default,
  platform_default, revision, selector, can_set_default }` (`selector`: the guided experiences' development tools
  audience, `guidedDevAccess`, so development only); `PUT …/launch-points/:pointId { candidate_id | null,
  expected_revision? }` (company settings; null goes back to the platform's); `GET …/launch-points/:pointId/history`.
- **Browser** (`libraries/flows/launch.js`): `FirstMateFlowLaunch.choose(pointId, { orgId, candidates, context })` →
  `Promise<candidate | null>`. It asks the route; without `selector` it answers the default at once. With it, it shows
  the selector: each candidate with its kind (agentic or not), where it comes from, its flow, style, steps and version
  (a caller's flow candidate is described from the flow itself), the default marked and where the default comes from,
  **Launch**, and **Make default for this organization** (the PUT). × or Escape answers null (Escape is kept from a
  project window). If the route cannot answer, the first candidate launches. The answer carries `source` and
  `is_default`; the caller opens it (a `flow_id` with the flow player or `FirstMateAgenticFlow`, its own ids itself).

- **Every flow is a point of its own** (GP-324): `flow:<flow id>`, wherever that flow is opened (a slot item's `flow`
  action, a CRM worklist row's call script). Its candidates are the flow (`{ id: "flow:<id>", flow_id }`) and every flow
  whose `metadata.launch_points` lists `flow:<id>`; its default can be set per organization like any point's (the
  platform's `flow_launch_default` entries are for declared points). `FirstMateFlowLaunch.chooseFlow(flowId, { label })`
  asks it. A Test button tests its own flow and asks nothing.
- **One candidate opens at once** (GP-324): a launch that offers one candidate of its own at a point no flow is tagged
  for opens it with no UI and no read of the point. `GET …/launch-points` answers `tagged: { <point id>: ["flow:<id>",
  …] }` as well, which the browser reads once per organization and keeps a minute (a stale answer is used while it is
  read again; `fm:flows:changed` drops it; `FirstMateFlowLaunch.warm(orgId)` reads it ahead).
- **Guided setups are candidates** (GP-324): an experience's `launch_point` ([guided
  experiences](guided-experiences.md), "Data model"); the runtime offers `{ id: "guided", kind: "guided_setup",
  experience_id, label, steps }` and plays the setup only when that is the pick. `documents.setup` ("Set up documents:
  the first New document") is declared for the documents setup, and `appointments.setup` (GP-327: Scheduling's first
  visit or first New appointment) for the appointments setup, whose platform default is the agentic
  `flow:appointments_setup` (config `flow_launch_default/appointments.setup`; with no opener registered it opens over
  the page, style param `container: modal`), and `leads.setup` (GP-334: the CRM's first visit, or Automations') for
  the new leads setup, whose platform default is the agentic `flow:leads_setup` (config `flow_launch_default/leads.setup`),
  and `feedback.setup` (GP-517: adding the Feedback app, or its first visit) for the feedback setup, whose platform
  default is the agentic `flow:feedback_setup` ([guided experiences](guided-experiences.md#feedback-setup)).
- **Opening the pick**: `FirstMateFlowLaunch.registerOpener(pointId, (candidate, context) => boolean | Promise)` (returns
  an unregister; a page that may run before `launch.js` loads queues `(window.__fmFlowLaunchOpeners ||= []).push([pointId,
  fn])`) lets the app that owns a point open a pick its own way (true: opened; resolve once open, not when closed).
  `FirstMateFlowLaunch.open(pointId, candidate, context)` tries that opener, else opens a `flow_id` candidate itself: an
  agentic flow with `FirstMateAgenticFlow.open(null, { orgId, flowId, subject: { project_id } })` over the page, any
  other with `FirstMateFlows.open`. The guided runtime's context also carries `point`, `experience_id`, `trigger`,
  `held` (the held element) and `selector`.

Run `tests/flow-launch-points.test.ts`, `tests/flow-launch-selector-browser.test.mjs` and
`tests/guided-launch-points-browser.test.mjs` in `public/v1` for changes here.

## The New appointment pop-up (GP-325)

Decided by Jack on 2026-11-29: the New appointment pop-up (`FirstMateBooking.open`, opened from Scheduling, a project's
schedule, the CRM and the assistant) is a flow, so its look can be restyled and steps added without code.

- **The definition** is the library flow `flow_template/appointment_new` (`plays: true`; an organization's own copy
  plays instead): steps `type`, `project`, `new` (a new project, counted as `project` in the progress), `when` and
  `done`, each with one `module` block over `/libraries/appointment-booking/booking-blocks.js` naming its piece in
  `options.part`. A step's `presentation` says what the style reads: `progress` (its name in the progress),
  `progress_of`, `page` (shown on the one-page layout), `icon` (a Font Awesome name beside its panel's name on a page),
  `column` (`main`: the page's right-hand column; the rest stack on the left), `done` (the finish),
  `skip_when: ["project_locked"]` (left out when the caller fixed the project). Every other block kind still draws
  where it is put (a `note` on the time step).
- **One design, two layouts (2026-12-20).** A phone and a page draw the same pieces: the type cards in their
  department's colour, the inline project search with New project and No project, the duration row and the calendar.
  A phone walks them one step at a time; a page (wider screens) shows them at once: Type and Project on the left,
  Time on the right, the booking so far as chips in the footer beside Create event (a type that needs a project marks
  Project and its chip in red until one is chosen), New project and Advanced as sheets from the right, and what was
  made in place of the panels. A page starts with the type used last. It wears the agentic workflows' look
  (`agentic_workspace`): a window over the blurred page, the flow's icon in a tinted mark beside its name, no header or
  footer bars, plain headings, one white canvas, sheets as the workspace's side editor. Jack's rule for this pop-up: it explains itself
  by design (colour, selection, layout), never with instruction text; a control without a label gets a tooltip.
- **The style** `booking_dialog` (`flows/styles.ts`, `libraries/flows/styles/booking-dialog.js`, the look in
  `appointment-booking/booking.css`): the dialog, the head (the flow's name, a head action a block asks for: Advanced,
  ×), the progress, the step stage with its slide, the status line, the footer (Previous, a step's own actions such as
  New project, Next / its submit / Done), the sheets over the dialog and the phone's back. Parameters `layout` (`auto`:
  steps on a phone, one page on a wider screen; `steps`; `page`), `progress`, `transition`.
- **The host** (`booking.js`) plays it as a guided setup plays its flow (`FirstMateFlows.host`): it keeps where the
  booking is, mounts every step's blocks once and moves between them; a block's handle (the setup-step module
  contract) says if its step is answered (`valid`), what the footer shows (`nav`: `actions`, `submit`, `finish`,
  `back`) and does its primary (`commit`). The pieces share one booking; it is booked through the appointments writer
  (`PlatformAPI.appointments.book`) with the type's configuration, as before. The run is not a server run yet: that
  comes with the `appointment` block kind (forms).
- **Which types** is the host's option, not a mode (GP-658): `open({ typeIds })` offers only those types (no Custom,
  no New type). With one, the host passes over the step whose only block is the `type` piece: it is mounted (it holds
  the type's configuration and the Advanced sheet) but is not on the path, so neither Previous nor the progress leads
  to it; on a page the type line is locked. Ids the catalog lacks are dropped; none left offers every type.

- **Its pieces are platform widgets (2026-12-21).** The type step mounts `appointment.type`'s inline mount and the
  time step `appointment.slots`'s (`libraries/appointment-booking/widgets.js`), the project step the selector
  `project.picker` mounts (platform-widgets.md, "Appointment widgets"). The pop-up looks and behaves as before.
- **Filled in ahead.** `open({ prefill: { type, project, date, time, duration_minutes, duration_days }, onProgress })`
  starts the booking with those answers (the type chosen, the project set, the day shown, the time picked); the person
  still presses Create event. `onProgress({ answers, done, summary })` follows what is chosen.

Run `tests/appointment-booking-browser.test.mjs` and `tests/flows.test.ts` in `public/v1` for changes here.

## Playing a flow from the assistant (2026-12-21)

Jack's rule: a window that walks someone through something is a flow, a piece worth using alone is a platform widget,
a view of panels is a dashboard; the assistant gets generic verbs, never a render type per feature. Its verb for flows
is `flows_play` (`flows/assistant.ts`):

- **What it plays**: any flow the person may play (`flows.playable`, `flows/publication.ts`: the same check as a run,
  `requirePlayer`; agentic flows are opened by their own hosts), and the flows an app plays in its own window: style
  `booking_dialog` (`appointment_new`, needs schedule or project editing and the appointment slots switch) and style
  `event_editor` (`schedule_event`, needs schedule or project viewing and Scheduling; `event_id` is required).
- **With answers filled in**: `answers` by answer key, plain values only (40 at most, no markup). The flow player takes
  them as `prefill` (`FirstMateFlows.mount/open`); the booking host as its `prefill`.
- **Where**: `display: inline` mounts the flow player in the chat; `window` opens it as it opens in the app. A flow its
  app plays in a window always opens as that window. The window opens once, when the assistant has just asked (an old
  conversation drawn again shows the card with Open).
- **How it shows**: the `flow.play` widget in a panel (`libraries/flows/play-widget.js`), authorized like any widget.
  Apps register the hosts of their own windows with `FirstMateFlowPlay.registerHost(flowId, { open })`.
- **What comes back**: the widget's selection `{ flow_id, done, summary, answers }`, reported as the person chooses
  and confirmed when they finish; the assistant hears it as any widget selection (`platform_visible_widgets`) and, on
  finishing, the chat says so itself. Playing books, saves or sends nothing: the person does that in the flow.

`open_scheduling_widget` and the `appointment_booking` render are gone. Run `tests/assistant-api.test.ts` (the
`flows_play` cases) and `tests/appointment-widgets.test.ts` for changes here.

## The appointment editor (2026-12-21)

The editor that opens when someone clicks an item on the calendar is the library flow `schedule_event`
(`flow_template/schedule_event`), played by Scheduling (`apps/scheduling/app.js`, `renderEventDraftPopover`):

- **Its parts are blocks.** Each step holds one `module` block over `apps/scheduling/event-blocks.js` whose
  `options.part` names the part: `title`, `when`, `recurrence` (steps with `presentation.region: head`, drawn in the
  head), `details`, `customer`, `who`, `project`. Their order is the flow's. A block of any other kind an organization
  adds is drawn by its renderer in its place. The parts' markup and their binders stay Scheduling's, because they read
  and write the item being edited.
- **Its window is the style `event_editor`** (`flows/styles/event-editor.js`): the head with its close button, the
  page of parts, and a footer with the item's own actions (Delete, View project, Lock) and Save, which the host
  passes as `nav`. It plays only on the `modal` surface, for staff.
- **One page everywhere.** On a desktop it sits beside the item as before; on a phone the same page is the event
  tray (`PlatformScheduleView.presentEventTray`). An edit is usually one field, so the phone does not step through it.
- **Saves are unchanged.** Save, Delete and Lock call `saveEventEditor`, `deleteEventEditor` and the lock toggle, the
  same domain writers with their overlap and roster warnings. The flow records no run.
- **Loaded once.** Scheduling reads the flow and loads the style and blocks when it mounts, then draws the editor
  synchronously on every render; the flow is read again after a minute.
- **From the assistant.** `flows_play` with `schedule_event` and `event_id` opens Scheduling at the item's day and its
  editor, as a click would (`FirstMateScheduleEvent.open`). What was saved comes back as the `flow.play` selection.

Run `tests/flows.test.ts`, `tests/scheduling-ui-contract.test.mjs`, `tests/scheduling-new-event-title-browser.test.mjs`
and `tests/scheduling-equipment-picker-browser.test.mjs` for changes here.

## Document flows: `produces`

A document flow is a flow with `produces: { module: { id, version? }, document_type?,
template_id?, title? }`. It is composition, not inheritance: the flow is an ordinary flow, and
the link says that its answers fill a module's inputs.

- **Answers fill the module's inputs.** Every `fills` path is a key in the module's contract
  (`params.*` for inputs; `outputs.*` only for the kinds that may write outputs: `choice` with
  `fills: outputs`, `signature`, `payment`, `action` results; the rule in `kinds.ts`'s
  `validate_write` moves to the block kinds). A programmable module's outputs stay owned by its
  code, as `module_workflow_write` enforces today.
- **The deliverable is the authority for filled values.** A filled answer is written to the
  document instance through `saveDocumentInstance` (so [document history](document-history.md)
  records it), as the person types, exactly as `FMDocWorkflow`'s `onWrite` does today; the run
  keeps the path, step state and answers that fill nothing. The document's `workflow_state`
  becomes `{ run_id }` beside the legacy fields, which stay readable.
- **Rendering, PDF, as-sent editing and document history stay in documents.** The flow never
  renders the document; a style's preview mounts the documents renderer the host gives it
  (`services.preview`). "Edit manually" and `/as-sent` are untouched
  ([editing a document as sent](document-as-sent-editing.md)).
- **Forms are document flows too**: a public flow that `produces` the form's compiled estimator
  module (its `estimate` export is the "deliverable"; there is no rendered document unless the
  organization has Documents, when today's frozen instance is recorded). See "Forms".

### One proposal for every trade (2026-12-04)

The instant proposal workflows (`wfl_instant_roofing_options`, `_detailed`, `_onepage`) open with a `piece_select`
step, "What does the job cover?", that lists its own `pieces` (roof replacement, gutters, siding, each with the
measurement schemas it is measured as). The host's `services.offeredPieces` keeps the ones the company does (the
company.services answer, as Operations offers its pieces); a piece already chosen stays offered. A new document's
`params.scope_pieces` is filled in from the project when the step says `prefill: "project.work"`
(`documents/proposal-pieces.ts`): the measurement schemas of the scope templates the project's work plans run, and any
project tag naming a kind of work. Nothing known keeps the template's default (the roof).

The measurements step's fields name the `pieces` they are for, so a gutter job is asked for its gutter run and a
siding job for its wall area; a roof-only job is asked exactly the fields it always was. Price book generation sizes
gutters by `gutterLf` (else the eaves) and siding by `wallNetArea` and `wallTerminationsLf`; a line whose measurement
was never taken comes out with no quantity and `quantity_unresolved`, never at zero. The templates' materials recipe
reads the same pieces: it orders only accepted lines that have a quantity, lists each trade's work
(`gutters.*`, `siding.*` sized as Operations' scope work is), and warns where it once refused.

### The old-definition decoder

Published document workflow definitions and module versions are **immutable and exist on
production**. They are never migrated. A **decoder** (`public/v1/flows/decode/`) reads a stored
definition as a flow, keyed on what it is and its schema version:

| Key | Reads | Into |
|---|---|---|
| `document_workflow@1` | `{ schema_version: 1, name, contract, steps[{ items, sections, when, audience }], audiences }` (workflow asset versions, module `workflow`, `document_workflow` library entries) | Steps keep ids; `items` → blocks by the mapping table, `writes` → `key` (its last segment) + `fills`; `sections` → `group`; step and item `when` → `when_expr`; `audience` `internal`/`field` → `staff`, `customer` → `customer`; `audiences.customer.hide_steps` and `theme` → style params of `document_stepper`; `next` is "the next step whose `when` holds". `produces` is the document's module or template, from the `workflow_ref` the document already holds. |
| `form@1` | `{ presentation, steps, calculation, settings }` (form drafts, and the `workflow` of their compiled module versions) | `items` → blocks; `param` → `key`; `visible_when` → conditions; `maps_to` → `saves_to: project.cf.<path>`; `presentation` → `public_page` params; `calculation` → `produces` the compiled module; `settings` stay the form's. |
| `flow@1` | v1 flows (no `schema_version`) | `kind: call` → style `call_script`; blocks unchanged. |
| `guided_steps@1` | a `guided_experience`'s `steps` (modal, agentic) | `widget`/`module` → `module` block; `options`/`source` → block `options`/`options_from`; `selects` → `key`; `say` → `agent.say`; `next`/`branches`/`$finish` unchanged; `completion.action` → a final `action via: action`. |

Rules: decoding is pure and deterministic (same stored bytes, same flow, same hash); it never
writes the decoded form back; a run of an old definition pins the stored version and the decoder
version (`decoded_from: { key, decoder }`), so a decoder fix never changes a run in flight. A
decoder only grows: a change that would decode a stored definition differently is a new decoder
version, and runs pinned to the old one keep it. Golden tests decode every `document_workflow`
library entry and a sample of production versions (exported read-only) and compare the decoded
flow's rendered steps with what `FMDocWorkflow` draws today.

New document flows are authored as schema 2. Organization copies made after the migration are
schema 2; library entries are rewritten as schema 2 with config library history (they are our
data, not published versions), while every published version stays as it was.

## Forms are public flows

This settles `forms.md` against v1 phase 3: a form is a flow with `audience: public`, the
`public_page` style, and `produces` its estimator module. What `forms.md` says about the public
boundary stays true, word for word:

- The calculation runs evaluate-only in the document-module sandbox with no reads and no actions;
  a public flow cannot contain an `effects: authored` block.
- **A public run is not stored before submission.** The page plays the flow in the browser over
  the published definition (`GET /v1/forms/public/:key`, which serves the flow); activity stays
  anonymous counts. `POST .../submit` sends the path and answers; the server replays the path
  against the pinned definition (every `when` and branch, discarding answers to steps or blocks
  not shown), then runs `submitLiveForm` as today. The run is recorded at submission, with the
  path, for the Submissions funnel.
- Keys, routes, rate limits, the honeypot, the retry identity, booking, measurement signing and
  the confirmation email are unchanged. Staff entry plays the same flow in the `modal` style over
  the staff routes (`settings.staff`).
- The forms builder (Templates › Forms since GP-728; it was Settings → Forms and Workflows) stays the authoring home for public flows; in phase 3 its Build
  tab is still the forms block editor (see "What phase 3 built").

## Setups are flows

A modal or agentic guided experience keeps everything that decides *whether, when and to whom* it
plays (triggers, eligibility, `requires` and answered-once setup steps, variants and the chooser,
progress, the agentic assistant, completion `then`). What it *plays* is a flow:

- The experience entry's `steps` become `flow` (an inline schema-2 definition in the
  `guided_experience` entry; organizations keep no copies, as now). Variants choose a style and a
  subset or order of steps as today (`variant.steps` becomes a list of step ids the resolver
  keeps).
- **Setup steps are injected at resolve time.** The guided server resolves the experience as
  today (`entryOf`: the first unanswered setup step injected before a step that requires it) into
  the run's definition: each unanswered setup step is a step with one `module` block and an
  `action via: action` (its own save action), with `audience: staff`. The resolved definition's
  hash is what the run pins; resolving again happens only when the run reaches a step with
  `requires` (a step answered elsewhere meanwhile drops out). A setup step's answer stays apart
  from the experience's selections and never reaches the completion action, as now.
- The setup players become styles: `setup_sheet` and `setup_agentic` own the sheet, fit
  measuring (`--gxs-fit`), `holdPage`, the X that asks before skipping, rise/lift transitions with
  one owner per step change, the phone's back, and (agentic) the assistant's room and the
  `flyToTray` finish. The shared choice row moves to the `choice` block's `tiles` display. Step
  `agent.say` lines are the scripted turns, written into the person's conversation as now; the
  real assistant answers only when the person types.
- Progress and events stay guided experiences' (`guided_progress`), linked to the run
  (`run_id`); the run's events are the step detail.
- Editing live is unchanged in spirit: `hot-edit.mjs` and the live layer swap a `module` block's
  module in place (`ctx.place.keep`/`restored`), and the flow comes from the config library.
  `FLOW_MODULES` becomes the `module` kind's allow list.

## Closeout is a flow

Built 2026-11-27 (phase 1). The closeout dialog is the platform flow template `project_closeout`
(config library `flow_template`, `plays: true`; the entry's data is
`public/v1/tests/fixtures/flow-template-project-closeout.json`), played in the `rail` style with its
`closeout` preset, over the same published reads and actions. Closeout's rules do not move: checks
warn and never block; only `labor.list.finalize` finalizes; the only thing that stops a close is an
unfinalized work order (`closeout_work_orders_open`). It is opened with
`FirstMateFlows.open('project_closeout', { style: 'rail', projectId })` (`closeout.js`
`openCloseoutFlow(host)`); the Operations header's Closeout item plays it when its action is
`flow:project_closeout`. Until then today's dialog runs; `window.__fmCloseoutFlow = true` (tests only)
makes the Closeout button play the flow.

The flow reads `reads.state` (`project-closeout.state`: closed or not, each open work order with what
of it is paid out) and `reads.settings` (`labor-completion.settings`) as the person on every request,
so conditions, templates and `each` see the project as it stands after each payout.

| Step | Blocks |
|---|---|
| a–e | one `check` (`project-closeout.checks`, the step's id, `display: banner`) with its advice ("This is a check, not a requirement…"); the step's `status` is "N of 7 checks have something to look at" |
| f. Finalize work orders | the check (banner and rows when nothing is open; banner only otherwise); a `say`; per open work order (`each` over `project-closeout.state` `open_work_orders`, `row_key: list_id`) a **Cancel the rest…** `action` (`labor.list.cancel-remaining`, `run: button`, asks a reason, only on a row paid out in part) and a `widget` `work.completion` (`method` from `reads.settings`, `partial: true`); `widget` `project.photos.review` placed `aside`; the footer's **Finalize N work orders** is `action` `labor.list.finalize`, `run: button`, `rows_from: completion`: once per confirmed work order, each keyed by its input |
| g. Final expenses | `hide_next`; the check (expenses) or, once closed, the `closed` check from `project-closeout.state`; "Finalize the work orders first: …" (`open_work_orders` check) with **Go to step F** (`goto`); the note (`ask` placed `footer`); **Close out project** (`project-closeout.close`, enabled only when nothing is open, closes the window with a toast); **Reopen closeout…** (`project-closeout.reopen`, with a reason, once closed) |

What closeout added to the library, all of it general:

- **`reads`** on a flow (published reads in the run context as `reads.<name>`), **`start_branches`**
  (a closed-out project opens on the last step) and **`resume: false`** (a run left before it ends is
  abandoned; closeout starts from its checks each time).
- **`each`** is played: the server sends a block once per row (`instances`, each filled from its
  `row` and its `when` checked per row); its answer is keyed by row. Consecutive blocks with `each`
  draw one box per row; a block placed `aside` goes beside them; a block placed `footer` goes into a
  style's footer note area.
- **`action` `run: button`** (`POST runs/:id/steps/:step/blocks/:block { answers, reason?, row? }`):
  pressed, not run on Next; the step stays and is read again. `rows_from` runs it once for each ready
  row of another answer (a row that fails is named, the others still run); `enabled_when`, `after`
  (`to` a step when a condition holds, `close`, `toast`), `button` (labels with `{n}`, tone, a
  `reason` asked first). An input field `{ "$when": conditions, "$value": x }` is sent only while it
  holds.
- **Free navigation** (`POST runs/:id/jump { step_id }`): straight to a step the run knows; back is
  always allowed, ahead never past a step that does something when left. `runView` returns `outline`
  (the steps the run knows, each with its first check's status) for a style's step list.
- **Step `icon`, `status` and `hide_next`**; check `display: banner`, `parts`, `advice`, `goto`, `icon`.
- **Templates that play**: `readFlow` falls back to a `flow_template` entry with `plays: true` when
  the organization has no flow of that id; its own copy wins once saved. A run of a template pins it
  by its hash (`flow_version: 0`) and refuses to go on if the entry changed since.

The checks are read again on every step, and after every button action, so g counts what f
finalized. Reopening a closeout or a work order stays its own action with a reason
(`reopen_finalized_work`), never a flow rollback: no closeout action declares `undo`, so a rollback
keeps them and lists them. Pay out (one work order) stays the Project tab's More menu with the same
widget; it may be a one-step flow later. Proof: `tests/closeout-flow-browser.test.mjs` (end to end on
the real server, and before/after screenshots at 1440, a docked 760 window and 375).

## Editing

One editor for every flow: the map editor and the script editor (below, "The editor" and "Editing
as a script") gain the block palette from the registry, a **style picker with live preview** in
every style the flow's surfaces may use, and the style-fit warnings. A block kind's editor fields
come from its schema plus an optional `editor` module beside its renderer. Forms keep their own
tabs over the same editor (above). Document flows are edited in Doc Studio's workflow tab over the
same editor; setups and closeout are platform data edited through the config library and
hot-edit.

### What both editors share (2026-11-27)

`public/libraries/flows/flow-editor-kit.js` (`FirstMateFlowEditorKit`), loaded on demand beside the
editors, holds everything the map and the script editor have in common. None of it is a fixed list
of kinds or styles: it draws whatever the registries hold.

- **The registry as data.** `GET .../flows` (for editors) and `GET .../flows/library` return
  `block_kinds`, each with `fields`: the kind's own fields as JSON Schema
  (`blocks/registry.ts` `kindFields`, from its zod schema; the envelope's `id`, `kind`, `when`,
  `each` and `fills` are left to the editor, and a `group`'s `blocks` is a plain list). A kind added
  in another session appears in both palettes with a generated form and no editor change.
- **Palette.** Grouped by family, filtered by the step's audience (its own, else the flow's): a
  public flow is offered no data or action blocks. The map editor shows it under each open step;
  the script editor keeps its own + Line, + Note, + Input, + Action and lists every other kind
  under **+ More**.
- **Settings forms** are generated from `fields`: an enum is a select, a long string a textarea
  (templates typed as words), booleans, numbers, and objects or arrays as a JSON box. A kind with no
  fields gets the whole block as JSON (id and kind kept). Every generated block has
  **Only when** (`when`) and **For each row of** (`each`: read, row key, rows at, arguments); an
  `each` left empty is removed rather than saved half-typed. The kinds the editors always had keep
  their own hand-made fields.
- **`widget`** picks from the platform widget catalog (`libraries/platform-widgets/catalog.json`),
  and the widget's own settings form comes from its `configSchema`; another widget starts from
  empty settings and its own version. **`check`** names a published checks read (default
  `project-closeout.checks`) and the check in it.
- **Templates** are one vocabulary in both editors: `{{contact.first_name}}` is read and typed as
  `[first name]` (also `[name]`, `[phone]`, `[your name]`, `[company name]`...), an answer as
  `[<key>]`, any other path as `[a.b]`; saved as the template. The map's text boxes show the words
  and its chips insert them; closed cards and the script's lines show them as pills.
- **Style picker.** The flow's default style (`flow.style`, `{ id, params }`) and the style's
  parameters, from the styles the server returns (frames with their `flow_style` entries); a new
  style starts from its own defaults. Beside it, the step being edited plays in the chosen style
  (`FirstMateFlows.preview` with `stepId` and `editable: false`, in a sheet as wide as the style
  draws), redrawn as the style or the flow changes. Map: **Style** in the header opens a row under
  it (stacked under 760px of editor width). Script: **Style** in the top bar opens a panel over the
  right of the path (a sheet at the bottom when narrow).
- **Fit warnings** (`fit` mirrors `fit.ts`: the flow's own style and the default style of every
  surface it may play on, the call's only for a call script) are drawn under the block they name,
  as a mark on a closed step card, as a count on the Style button, and under the picker for the
  chosen style. After a save the map uses the server's `fit` until the next change. They never stop
  a save.
- **Edit mode.** `FirstMateFlowEditor.edit(flowId, { readOnly, onSave })` opens the right editor:
  the script editor when every block is one it writes as lines (say, note, ask, choice, action,
  contact, project, outcome, buttons) and no step branches by condition, otherwise the map. Edit
  mode's **Edit flow ↗** calls it. Saving there calls `FirstMateFlows.reloadFlow(flowId)`: a run on
  the page is pushed to the saved version (`POST flows/:id/push`, for people who may edit flows;
  never a run on a step the new version lacks) and redrawn at its step with what was typed.

Tests: `tests/flows.test.ts` (each kind's `fields`), `tests/flow-editor-browser.test.mjs` (the
palette by family and by audience, the widget and check forms and `each` as saved, the JSON
fallback, the style picker and its preview in both editors, fit warnings beside the block, the map
in a 760px panel, "Edit flow" choosing the editor and the run redrawn after a save).

## The phases

Order and open questions settled on 2026-11-27: see [decisions](flows-slots-decisions.md).

| Phase | What | Risk |
|---|---|---|
| 0. Foundations | Schema 2, the block registry (server and browser) holding today's v1 blocks, the `flow@1` decoder, runs v2 (forward, rollback, events, the idempotency key), the style contract with `modal`, `panel`, `call_script` styles extracted from the v1 player. | **Low.** Dev only; v1 flows behave the same. Watch the call surface (wrap-up from outcome). |
| 1. Closeout (built 2026-11-27) | `check`, `widget` (with `each`), button actions, free navigation, the `rail` style (`closeout` preset), the `project_closeout` template. | **Low–medium.** Small surface, but it finalizes pay; the server rules are unchanged and keep it safe. |
| 2. Setups | `guided_steps@1` decoder, `module`/`choice tiles` blocks, the `setup_sheet` and `setup_agentic` styles, injection into the resolved definition; then lift every `handlesNavigation` module's pages into steps, one setup at a time; rewrite the library entries as schema 2. | **Medium.** Our own data, dev first, but the most polished UI and the largest browser suites; agentic choreography and phone back are easy to regress. |
| 3. Forms (built 2026-12-07, dev, flag `platform.flows_forms`) | `form@1` decoder, the declared-effect blocks (`contact_details`, `consent`, `appointment`, `property_measurement`), `public_page` style, the replay-at-submit path; the forms editor over the flow editor. | **Medium–high.** Public and on production; rate limits, booking and pricing must be identical. Keep routes and keys; ship behind a flag per organization. |
| 4. Document workflows | `document_workflow@1` decoder with golden tests over every library entry and sampled production versions, the document kinds' renderers moved from `firstmate-doc-workflow.js` into `libraries/flows/blocks/` unchanged, the `document_stepper` style, `produces`; `FMDocWorkflow.mount` becomes a shim over the player. | **High.** Immutable production data, signatures and payments, the customer portal. Last, flagged, and soaked on dev before production. |
| 5. Retire | Remove the shim, the `documents/workflows/kinds.ts` registry (it delegates to the block registry from phase 4), the forms renderer, the setup players' step code, and v1 storage paths no run uses. | **Low**, once nothing reads them; the decoders stay forever. |

Each phase's tests and its meaning of "unchanged behaviour" are in the
[build plan](flows-build-plan.md).

---

## What phase 3 built (2026-12-07, forms; dev, flagged)

Behind the organization switch `platform.flows_forms` (feature, under `platform.website_embed_import`, off unless
set). With it off nothing about forms changes; with it on the same keys, routes and embed code play the form as a
flow.

**The decoder** (`v1/flows/decode/form-v1.ts`, `form@1`, decoder 1). `decodeForm(definition, { name, module })`
reads a stored form definition (draft or published version) as a schema 2 flow and never writes it back:
`audience: public`, kind `workflow`, the `public_page` style with the form's presentation as its params, `produces`
the estimator module when the form has a calculation, `metadata.decoded_from = { key: "form", version: 1 }`. Each
item becomes a block: content is `say`; text, paragraph, number, select, multi select, yes/no, date and address are
`ask` (with `display` and `unit`); contact, consent, appointment and property measurement are the public kinds.
`maps_to` becomes `saves_to: project.cf.<field>`. Options keep their stored value (`value` when it is not a safe id).
Show-when rules are rewritten into the one condition contract so that every rule decides exactly as
`forms/answers.ts` `conditionMatches` does (proven over a matrix in `tests/forms-flows.test.ts`): `answered`/`empty`
count `false` as empty, `in` with a non-list never matches, numeric rules against a non-number never match, `eq`/`neq`
against a list compare the joined text of a one-item list. A step is shown when its own rule holds and, if every one
of its blocks has a rule, at least one of them does. `publicFlowView` strips what never leaves the server
(`saves_to`, `preset_id`, `min_notice_hours`, `produces`, the module id).

**The public kinds** (`v1/flows/blocks/public.ts`, family `public`, `effects: declared`): `contact_details`,
`consent`, `appointment` (staff and public; needs `lead_forms.appointment_form`), `property_measurement` (staff and
public; needs `lead_forms.instant_estimate`). Their answers are coerced by the same rules as forms
(`forms/answer-rules.ts`, moved out of `answers.ts` unchanged); their effects (the lead, the booking, the signed
measurement) are still made by `submitLiveForm`, unchanged.

**The style** (`v1/flows/styles.ts` `public_page`; browser `libraries/flows/styles/public-page.js`): header band,
centered or plain, brand colours and font, progress bar, dots or none, one step or all on a page, labels, the success
screen; its params are the form's `presentation`. The browser renderers of the four kinds and of every form
question are `libraries/flows/blocks/public.js`, moved from the embed byte for byte (CSS included), so a published
form looks the same.

**The public routes** (`v1/forms/service.ts`, `api.ts`). `GET /v1/forms/public/:key` adds `flow` (the public view of
the decoded flow) beside today's shape when the switch is on. The embed (`firstmate-forms-embed.js`) then loads
`conditions.js`, `blocks/public.js` and `styles/public-page.js` and plays the flow; if they fail to load, or the
switch is off, it draws the form as before. `POST .../submit` sends the path it walked; the server replays it with
`replayPath` (`flows/runs.ts`) over the pinned published version (each step's and block's `when` in order, answers to
anything not shown dropped) and then runs `submitLiveForm` with the replayed answers. The server's path is the
authority: a path the browser sent that differs is recorded (`flow_run.path_sent_differs`), never trusted. The
submission records `flow_run { path, decoded_from }`. Nothing is stored before submission; rate limits, honeypot,
retry identity, measurement signing, booking, `estimate_error`, the confirmation email, submissions, activity counts
and events are the same code.

**Allowed websites.** A form may list the websites it may run on (`embed.allowed_domains` on the form record, set in
the builder's Settings › Share, `PATCH /forms/:id { embed: { allowed_domains } }`; a host or `*.host`). It is kept on
the record, not in the definition, so it applies at once without publishing. When the list is set, every public
route refuses a request whose `Origin` is another site (403 `form_domain_not_allowed`); our own host (the hosted link)
and requests with no `Origin` (a direct link) are always allowed. Staff routes are not affected.

**Not in this phase.** The forms builder's Build tab is still the forms block editor beside the agentic builder
(GP-599), and its preview still the embed's own renderer; the embed's old renderer stays as the fallback until phase
5 removes it.

**One library, two places: Forms and Workflows.** Every flow an organization has is listed by one component,
`libraries/apps/settings/forms.js` (`FirstMateFormsAndWorkflows`, also `FirstMateFormsSettings`): website forms
(kind, steps, submissions, status; marked Embeddable, with embed code, link and allowed websites a click away) and
call scripts and staff workflows (kind, version, New menu; marked Staff only; Edit opens the flow editor, Archive and
Restore, Show archived). Create new offers the form templates and the blank call script, blank staff workflow and
flow templates. It is mounted in Templates' Forms section (`documents/studio.js`, GP-728: Templates' tiles, New workspace and editor
space; it was Global Settings' Forms and Workflows category, whose old links open it) and in CRM settings' Forms and Workflows tab (`crm/app.js`, behind
`can_share_views`), which replaced the Flows tab: CRM settings has exactly General, Automations and Forms and
Workflows (`crmSettings=flows` links open the new tab). The server still decides each part: website forms need
`manage_company_settings` (a 403 leaves them out of the list), call scripts and workflows are editable where the flows
API answers `can_edit`.

**Tests.** `npm run test:forms:flows` (`tests/forms-flows.test.ts`: every form template decoded, the condition
equivalence matrix, replay equals `collectAnswers` and the embed's path over random answers; and the whole forms API
suite again with the switch on, `tests/forms-api-flows.test.ts`); `tests/forms-api.test.ts` covers the served flow,
the recorded run and allowed websites; `tests/flow-editor-browser.test.mjs` drives the CRM tab.

## What phase 4 built (2026-11-28, document workflows)

**The decoder** (`v1/flows/decode/document-workflow-v1.ts`, `document_workflow@1`, decoder 1), as "The old-definition
decoder" says, with these decisions:

- Each stored item becomes a block by the mapping table and keeps the stored item **verbatim** in the block's `doc`
  (an envelope field). The document renderers draw from it exactly as the stepper always did; the block's own fields
  (`kind`, `key`, `fills`, `label`, `required`, `input`, `options_from`) are what the registry, runs and the editor
  read. `writes` is `fills`; the answer `key` is the path after `params.`/`outputs.`, its dots joined by `__`.
- `when` on a step, section or item is `when_expr` (an envelope and step field): a document model expression,
  evaluated with `FMDocModel` exactly as the stepper does (`{{...}}` interpolation; empty or undefined is false; no
  model shows everything). The one condition contract (`when`) is untouched.
- Audiences: `internal` and `field` play to `staff`, `customer` to `customer`. The stored lists stay (a step's
  `presentation.audience`, an item's or section's in its `doc`), because the renderers draw differently for field
  staff; the style decides with them. A step's other settings (description, preview, navigation title, `kind`
  sugar, `auto_skip_when_complete`) are its `presentation` (a new step field a style reads; runs never do).
- Sections are `group` blocks (the section verbatim, less its items, in `doc`), then the step's own items (or its
  `kind` sugar): the style shows the sections that show, or the step's items when none shows any, as before.
- `audiences.<audience>` (`theme`, `hide_steps`) is the `document_stepper` style's `audiences` param.
- `produces` is what the caller says (the document's module or template); a library entry decoded on its own gets
  `{ module: { id: "document" } }`, the document the run is for.
- Two blocks that fill the same path share its key (an internal and a customer step may show one value); the flow
  contract refuses any other key asked twice. A block's `fills` follows its stored kind's write rule.
- `choice` gains `display: cards` and `options_from` (then `options` may be empty); `ask` gains `percent` and
  `options_from`; an answer to a block that fills a document is passed through as typed (the deliverable and the
  document's contract are its authority).

**The write rule moved.** Which side of a document's contract each of the 21 stored kinds may write
(`DOCUMENT_ITEM_WRITES`, `validateDocumentWrite`) lives in `v1/flows/blocks/documents.ts`;
`documents/workflows/kinds.ts` registers its kinds from that table and validates `writes` through it, unchanged.
The ten document block kinds (`measurements`, `media`, `piece_select`, `line_items_review`, `line_item_editor`,
`content_blocks`, `payment_schedule`, `review`, `signature`, `payment`) are registered there, staff and customer.

**What a decoded flow shows** is decided by `libraries/flows/document-plan.js` (`FirstMateDocumentPlan`: steps,
sections, items for an audience and the document's data), loadable in a page and in node.

**Goldens** (`tests/document-workflow-decoder.test.ts`): the corpus is every config-library snapshot entry and every
revision of every `document_workflow` library entry on dev (`tests/fixtures/document-workflows/`, 21 definitions,
exported read-only: definitions only). Each decodes to a valid flow, purely (the stored bytes are unchanged, the
same bytes give the same hash), with every stored item verbatim; the decoded corpus is pinned by hash
(`fixtures/document-workflows.decoded.sha256.json`; a change is a new decoder version); and for every definition,
audience (internal, field, customer) and two data states, the steps, sections and items the decoded flow shows equal
what the stepper's own code (read from `firstmate-doc-workflow.js` at test time) shows for the stored definition. A
production sample is not in the corpus yet: production was not read from this machine.

**Lossless.** A decoded flow keeps each stored step (less its items and sections) in its `presentation` (`step`,
`lists`, `sugar`), each item in its block's `doc`, each section in its group's `doc` and the definition's other
fields in `metadata.stored`, so `FirstMateDocumentPlan.stored(flow)` rebuilds the stored definition exactly (tested
over the corpus). The page decodes with the same code as the server (`FirstMateDocumentPlan.decode`, tested equal).

**The switch: `platform.flows_documents`** (a feature under Documents, off by default everywhere). With it on,
`FMDocWorkflow.mount` (the shim) plays the stored workflow as its decoded flow: the steps, sections and items it
shows come from the flow through `FirstMateDocumentPlan`; the step objects the renderers get are rebuilt from it,
once per mount (the stepper compares steps by identity). The browser reads the switch from
`PlatformAPI.appFlags`; the customer portal, which has no organization flags, from `flows_documents` in the public
workflow payload (which never carries the run's id), passed as `flows`. With it off nothing extra loads or runs.
The plan library loads the first time a stepper plays a decoded flow; until it is there the stepper's own selection
decides, which shows the same. `handle.flow()` says which flow a stepper plays.

**The style and the adapter** (decision 18). `libraries/flows/styles/document-stepper.js` is the `document_stepper`
style (surface `document`): `FirstMateFlows.host({ flow, style: 'document_stepper', frame })` plays a decoded flow
through the stepper with the switch on. `libraries/flows/blocks/documents.js` registers the ten document kinds for
the flow player, each drawn by the stepper's renderer for its stored kind (`FMDocWorkflow.renderer(kind)`),
`validate` becoming `valid`. The document kinds are `documentOnly`: the editors offer them only in a flow that
produces a document.

**Runs** (decision 19). `documents/flow-runs.ts` `syncDocumentRun`: inside the `updateDocumentWorkflowState` save
(after its checks, so a refused save moves nothing), the document's run (`flow_id` `document_workflow:<workflow>`,
the workflow version, the decoded flow's hash, `deliverable` naming the document) is started or set to the saved
state, and its id is written into that same save as `workflow_state.run_id` (one "workflow" revision, as before).
Events: `started`, `left` per step completed, `entered`; `done` when every step is completed; a run of another
workflow or version is `abandoned` and a new one starts (a re-template keeps the old `run_id` so this happens). The
run holds no answers: fills keep their write path. Token routes write no workflow state, so they start no run.

**Unchanged behaviour, tested:** where a document opens and which steps are done; the steps, sections, items, labels
and conditions per audience (decoder goldens, and the browser goldens at 1280 and 375); the writes for the same
typing; pinned and collapsible previews (pixel-identical); one workflow revision per save; the signature gate and
`generate_document` (the same document either way); the customer's payload (`tests/document-workflow-decoder.test.ts`,
`tests/document-flows-golden-browser.test.mjs`, `tests/document-flow-runs.test.ts`). Signing, payments, "Edit
manually" and `/as-sent` do not read the switch; their suites run unchanged.

**Operations lifted** (on phase 4). Its pages draw their buttons in the sheet's footer and none hides it
(`FLOW_MODULES` `pages: false`): the workflow step hands the stepper the footer (`footer: ctx.footer()`, its
Previous, Next and on the last step Send proposal, Present and Finish); the ready page's last row ("Or skip it"
and its button, or the scope prompt's button) is the footer; the path tiles leave it empty, so it hides as before.
On a phone a workflow's last step puts Previous beside Send and Present, with Finish across under them.

## What phase 2 built (2026-11-27, setups)

Modal and agentic guided setups play through the flow player in the setup styles; guided experiences keep resolve,
the chooser, triggers, eligibility, `requires`, answered-once setup steps, variants, events, progress and the
assistant. Nothing a person sees changes except the lifted pages below.

**Server.**
- `decode/guided-steps-v1.ts`: `guided_steps@1` (`DECODERS["guided_steps@1"]`). A resolved setup (variant steps in
  order, options filled, unanswered setup steps injected) as a schema-2 flow in `setup_sheet` or `setup_agentic`: one
  `module` block per step (`src` for a step's `module`, `legacy_widget` for a FLOW_MODULES id; `options`, `selects`,
  `required`, `skip_label`, `setup_step`); an injected setup step's block collects its answer under the setup step's
  id and an `action via: action` with `input_from` is its save; `say` → `agent.say`; `next`/`branches`/`$finish` kept,
  "next in order" written out, a target the variant left out goes on in order. The completion stays the experience's
  (`metadata.completion`). Pure; `flowHash` is sha256 of the canonical JSON. `service.ts` `resolve()` adds
  `flow: { decoder: "guided_steps@1", hash }` to every modal and agentic experience it sends.
- `blocks/module.ts`: the `module` kind (staff only, `effects: authored`); `src` must be one of the setups' own files
  (`/libraries/guided-experiences/` or `/libraries/setup-steps/`, `?v=` allowed), `legacy_widget` one of
  `FLOW_MODULE_IDS` (the browser's FLOW_MODULES, checked equal by `tests/setup-modules-contract.test.mjs`).
- `blocks/core.ts`: `choice` `display: "buttons" | "tiles"`; options gain `icon` and `description`.
  `blocks/actions.ts`: `input_from` (the input is that answer).
- `styles.ts`: frames `setup_sheet` and `setup_agentic`, surface `setup` (default `setup_sheet`); the library entries
  are in `tests/fixtures/flow-styles-library.json`.
- `guided-experiences/contracts.ts`: a step may carry `next_label` (the primary when it is not Continue).

**Browser.**
- `flow-player.js`: `FirstMateFlows.host({ flow, style, surface, frame, draw })`: a run its host keeps. It loads the
  style and every block family the flow uses (and the style's `blocks`), mounts the style's frame and mounts a step's
  blocks with `mountStep(step, body, context)`.
- `styles/setup-sheet.js`: the A1/A2 sheet moved from `guided-setup.js` unchanged (CSS, markup, `--gxs-fit`,
  `holdPage`, vertical rise and lift with one owner per step change, the X that asks before skipping, the phone's
  bottom sheet and back through `Portal.navigation.steps()`, the agent's column and handle, `flyToTray`).
- `blocks/module.js`: the module loader, `ctx.place`, `ctx.mountStep`, `FLOW_MODULES` and the live module swap
  (`__fmHotHandlers`; players register in `FirstMateFlows.moduleHosts`). A handle may add `commit()` and `nav()`.
- `blocks/core.js`: `choice` tiles; the shared choice row CSS (`choiceCss`, GP-46) lives here.
- `guided-setup.js`: decodes (`FirstMateGuidedSetup.decode`, the server decoder's copy) and plays through `host`; it
  keeps the run (visited, decided branches, `entryOf`, setup-step saves through the step's `action` block, events,
  place, welcome, the price-book finish, the agent's scripted lines and uploads, `runGuide`, embedded containers). It
  loads `flow-player.js` beside itself where a page has not (the portal loads it first).

**Steps that do not apply, and a step's own Skip** (player features, any setup step's code may use them):
- *A step that does not apply* is passed in the direction of travel: never drawn, never recorded (no `step_view`). The
  `module` block asks the step's code before showing it: an ES module may export `applies(widgetId, ctx, direction)`
  (or a registered widget `applies(ctx, direction)`), with `ctx` `{ step, options, selections, read, orgId, where, L }`
  and `direction` 1 going on, -1 going back; anything that says nothing applies. Going on, the run passes to the step
  after it (`next`); going back, to the step before it along the way taken. The first step that applies is where the
  setup opens; Back still reaches the steps before it that apply going back. Nothing left to show finishes
  (`satisfied`). A step's code that plays several steps keeps what was chosen by the run (its `selections` object), so
  it can answer at once.
- *A step's own Skip*: a module handle's `nav()` may return `skip: <copy>`; the footer then shows that Skip, and
  pressing it runs the handle's `skip()` (its answer instead of Continue's; `false` or a throw stays with the reason)
  and moves on as Continue does, recording `step_skip`. `nav().next` names the primary, `nav().back: false` hides Back,
  `commit()` is what Continue does first.

**Repeated steps and step conditions** (player features):
- *A repeated step* plays once per row of a published read: the step's module block carries `each` (the block
  envelope's shape, `{ read: "<provider>.<export>", args?, path?, row_key }`; a guided step's `each` decodes to it).
  When the run enters the step from outside it, it reads the rows as the person and lays out one copy per row, in the
  rows' order (at most 30); no rows passes the step, a read that fails gives one copy with no row so the step's code
  says why. Each copy's code gets `ctx.item` (`{ key, row, at, count }`, `key` the row's `row_key`); its events keep the
  step's own id and add `properties.item`, and a reload reopens on the copy its place names. Copies follow one another;
  the last goes where the step goes. Back walks the copies. Entering again from outside lays them out again.
- *A step condition* is the step's `when`, in the one condition contract (`work/conditions.ts`) over `{ selections }`.
  It is decided on the server with branches: `nextStep` (guided-experiences/service.ts) passes a step whose condition
  does not hold, as if its `next` were taken, and the browser waits for the server's answer before moving to a step that
  has one, as it does for a branch. A condition is asked again each time the step before it is left; it is not kept as a
  branch decision is. No other matcher is added: a fact only a step's code knows (whether texting is ready) is its
  `applies`, above.

**Host footer** (2026-11-28): a step whose own pages are choices rather than a sequence, or that draws a workflow
inside itself, keeps its pages in the step and draws its buttons in the sheet's footer instead of a row of its own.
- `ctx.footer()` (the player, for a step's code) hands the step an element in the footer in place of Back, Skip and
  the primary (`frame.ownFooter(true)` in the setup styles); `ctx.footer(false)` gives the places back, and moving to
  another step always does. The buttons keep the sheet's look (a `primary` class is the filled button, a back control
  is the ghost one); while the element is empty the footer is hidden, and it is measured again as buttons change.
- The inline setup wizard (`setup-wizard.js`) takes `footer` (an element): each step's buttons, its default
  Back/Continue or its `renderFooter`'s, are drawn there with their own listeners, the status note stays under the
  step, and the element is emptied on close. SMS registration (`sms-registration.js` `open({ footer })`) and the
  domains workflow (`domains.js` `openForEmail({ footer })`) pass it on.
- `texting-setup.js` takes `footer` in `setUpTexting` and `drawRegistrationIntro`: the explanation's Back and
  "Register for texting" move there, and registration is given it.
- The document workflow runtime (`FMDocWorkflow.mount`) takes `footer` as an element too: its bar's controls
  (Previous, the note, the deliverables, Next and the finish) are drawn there with their own listeners and the bar of
  its own is hidden; destroy empties it (`footer: false` still means the host draws its own buttons). The Docs embed
  passes it through `embed.workflowOptions`. The document setup's first proposal (`documents.setup` step `first`,
  FM-614) gives it the sheet's footer: the workflow's Previous (back a step of the setup on its first step), Next and
  Send are the footer, and the step no longer hides the footer with `handlesNavigation`; Back and the phone's back
  still walk the workflow's steps first. A workflow that could not start gives the footer back (Back, or Continue to
  finish the setup and make the proposal in Docs). The price step's estimates page (`uploads`, GP-51) draws its Back
  and Continue there too, and leaving it gives the footer back.
- A page of a step that would only lead somewhere already done is passed by its own Back, not shown: the Call center
  (`only: 'phone'`) opens on its done page when the business is registered, and that page's Back passes the texting
  explanation (it only leads to registering) for the setup's step before (`ctx.back()`), showing only when there is one
  (`ctx.canBack()`). `applies` decides whole steps; these pages are inside one step.
- On a phone a footer with Back, a page's own Skip and the primary puts Back and Skip side by side with the primary
  across the sheet under them, as the pages' three-button rows did; an own footer of three buttons does the same.

The Communications setup (`comms.setup`, `comms.call_center_setup`, `documents.send_email_setup`) is the widget
`comms-hub`: one step, because its pages (the start, the business phone, email, the done page, the texting plan) are
choices with returns, not a sequence; every page's row, the business phone's explanation and registration, and the
domain workflow draw in the footer. The older widget `comms-setup` keeps its rows. The appointment setup's business
phone step (`appointments-texting`) plays texting with the footer the same way.

**Lifted pages** (the one visible change: each page's own Back/Continue row is now the sheet's footer, right aligned
with the Back ghost button and the primary; before, the module drew a split row inside the page):

| Setup | Steps now | Library entry to write |
|---|---|---|
| `sales.team.setup` | `salespeople` (`sales-team-people`, primary "Save salespeople"), `salespeople_done` (`sales-team-done`, primary Done) | `tests/fixtures/sales-team-setup-library.json` |
| `team.setup` | `members` (`team-people`, primary Save), `members_done` (`team-done`) | same file |
| `equipment.setup` | `equipment` (`equipment-locations`), `equipment_kinds`, `equipment_units` (primary "Set up my equipment", applies), `equipment_done` (no Back) | `tests/fixtures/equipment-setup-library.json` |
| `appointments.setup` | `types` (`appointments-kind`, repeated per chosen kind: `each` over `appointment-setup.status` `kinds`), `types_texting` (`appointments-texting`: passed unless a text is wanted and texting is offered and not ready; primary "Set up phone", which plays the business phone's own pages in the step with their buttons in the footer, Skip "Skip for now"), `types_done` (`appointments-done`: primary "Book an appointment"; "Set up crews" as the footer Skip when the workforce setup can play) | `tests/fixtures/appointment-setup-library.json` |
| `comms.setup`, `comms.call_center_setup`, `documents.send_email_setup` | `channels` / `phone` / `email` (`comms-hub`, one step; its pages' buttons in the footer: Host footer, above) | `tests/fixtures/comms-setup-library.json` |
| `documents.setup` | `first` (the first proposal's workflow draws Previous, Next and Send in the footer) and `prices` while its estimates page shows (its Back and Continue); the other steps were already steps. The entry's `module` `?v=` changes so the new module loads | the entry file in the coordinator's notes (dev r39 plus the `?v=`) |
| `operations.workforce.setup` | `workforce` (`workforce-who`: passed going on once answered, reached going back), `workforce_count` (passed for "just me"), `workforce_work`, `workforce_pay` (passed without Operations), `workforce_invite` (primary "Yes, invite them", Skip "Not now"; passed when nobody can be invited), `workforce_see` (primary "Save and send invites"; passed unless Yes), `workforce_done`. The last page that applies before done saves (its primary says Save). | `tests/fixtures/workforce-setup-library.json` |

The old one-step widgets (`sales-team-setup`, `team-setup`, `equipment-setup`, `workforce-setup`, `appointments-setup`, `comms-setup`) still draw every page themselves, so the
entries on dev play as before until the new ones are written. Every setup is lifted: the Operations pages and the
document setup's first proposal and estimates page draw their buttons in the footer ("Host footer"; Operations in
"What phase 4 built").

**Not yet:** setups do not start a server flow run (`/v1/flows` runs with `subject.experience_id`, and
`guided_progress.run_id`); the run is the browser's over guided progress, pinned to the decoded definition it
started with (a live edit's definition reload is the explicit push). `guided_experience` entries do not accept an
inline schema-2 `flow` yet; they are still `steps`, read through `guided_steps@1`.

**Tests:** `tests/guided-steps-decoder.test.ts` (decoder validity, parity with the browser, purity and hash, the
module kind's allow list, tiles and the setup styles), `tests/setup-lift-browser.test.mjs` (the lifted salespeople
equipment, workforce, appointment and Communications setups through the real player and style, the host footer),
`tests/setup-wizard-navigation-browser.test.mjs` (the wizard's host footer), every setup suite in the build plan.

## What phase 0 built (2026-11-27)

Phase 0 is the foundation every later phase sits on; call scripts, the CRM worklist panel, the New
menu flows and the hub behave as they did (proven pixel for pixel, below).

**Server** (`public/v1/flows/`):

- `contracts.ts`: schema 2 (`schema_version: 2`, `style`, step `subtitle`/`audience`/`when`/`agent`,
  branch `to: "$finish"`, the block envelope `when`/`fills`/`each`/`description`, `produces`,
  `contract`), the same issue paths as v1 plus `steps.<i>.blocks.<j>.kind` for an audience a kind
  does not allow and each kind's own cross-checks. `flowDefinitionSchema` reads any stored schema
  through the decoders; every save is schema 2. `stepBlocks`/`collectingBlocks` walk a step,
  `group` members included.
- `blocks/`: the registry (`registry.ts`: `registerBlockKind`, `blockKind`, `listBlockKinds`,
  `describeBlockKinds`, the envelope) and the families `core.ts` (`say`, `note`, `ask`, `choice`,
  `buttons`, `outcome`, `group`), `records.ts` (`contact`, `project`), `actions.ts` (`action` with
  `via: automation | action` and `undo`), `widget.ts` and `check.ts` (decision 1, for closeout).
  Each kind declares `collects`, `value`, `audiences`, `needs`, `effects`, `validate`, `answer`.
  The server half of a kind with effects registers `registerBlockServer` (on leaving a step),
  `registerBlockUndo` (rollback) or `registerBlockView` (what the player gets, read as the person:
  a check's `result`, a widget's `widget_ref`), in `effects.ts`.
- `decode/`: dispatch and `flow@1` (adds `schema_version: 2`, and `style: call_script` for a call
  flow; nothing else changes, metadata included). A run of a stored v1 flow records
  `decoded_from` in its `started` event and `schema_version: 1` on the run.
- `runs.ts` (split out of `service.ts`): start, advance, back, `forwardRun`, `rollbackRun`,
  `pushRuns`, abandon, `runEvents`. Effects are keyed `flow:<run>:<step>:<block>:<sha256(input)>`
  and kept on the run (`effects_json`); a key that ran is not run again, so **Back then Next no
  longer re-runs actions or makes a second contact or lead** (the v1 bug). A changed input runs
  again on the records this run already made (`made: true` on the block's effects). Actions for
  the work engine go in one `flow.step.completed` whose payload adds `block_ids` (only the new
  ones) and whose idempotency key is the hash of their keys. A published action (`via: action`)
  runs as the person in `mode: command`; a failure keeps the person on the step and what already
  ran is recorded first. Rollback restores the state saved with the chosen event, runs `undo`
  where a block declares it (a later identical run gets `:again<n>` on its key) and lists every
  other effect as kept; it refuses an ended run and kinds with `rollback: "never"`.
- `storage.ts`: `flow_runs` gains `schema_version`, `definition_hash`, `forward_json`,
  `style_json`, `audience`, `deliverable_json`, `subject_json`, `effects_json`; the append-only
  `flow_run_events` (seq, type, at, actor, step, block, data, the run's state after it). Store
  `schemaVersion` 2.
- `styles.ts`: the frames code implements (`STYLE_FRAMES`: `modal` with `size` and `header`,
  `panel` with `header`, `call_script` with `header` and `say_label`; each with the surfaces it
  can host), `SURFACE_DEFAULT_STYLE`, `flowStyles()` (frames with the `flow_style` library
  entries over them), `resolvePresentation(surface, layers, instance)` and
  `presentationIssues(value)` (edit mode's publish check). Config library kind `flow_style`
  (`config-library/kinds/flow_style.ts`); its entries are in
  `tests/fixtures/flow-styles-library.json`.
- `fit.ts`: `styleFitIssues(flow, style)`; `saveFlow` returns `fit` for the flow's style and its
  surfaces' defaults.
- Routes: `POST runs/:id/forward`, `POST runs/:id/rollback { to_event, reason? }`,
  `GET runs/:id/events`, `POST flows/:id/push { run_ids | open }`, `GET flows/library`
  (`block_kinds`, `styles`, `can_edit`); `GET flows` adds `block_kinds` and `styles` for editors.
  `source.kind` gains `slot` (`slot`, `item`), `experience` (`experience_id`) and `document`.

**Browser** (`public/libraries/flows/`): `flow-player.js` keeps `FirstMateFlows.mount/open/preview/newMenu`
and adds `registerBlock`, `registerStyle`, `blockRenderer`, `setPresentationSource`,
`resolvePresentation`, `presentationOf` and `frames.card` (the v1 card both v1 wrappers drew). Block
renderers are `blocks/core.js`, `records.js`, `actions.js`, `widget.js`, `check.js`; styles are
`styles/modal.js` (which owns the window), `panel.js`, `call-script.js`. They load on demand beside
the player with its own `?v=` (plus `ASSET_REV`; bump it when one of them changes without the
player). Each block mounts in a `display: contents` box, so spacing is v1's; the player keeps blocks
mounted while saving, and a failed save keeps what was typed. `open()` returns at once; its window
appears when the modal style has loaded (`holder.ready`).

**Presentation** (decision 16): layers from weakest: the organization's `flows:<kind>`, the flow's
own `style`, the organization's `flow:<id>`, an edit-mode draft; each a `{ id?, params?,
surfaces?: { <surface>: { id?, params? } } }` (edit mode's flat `{ style, ...params }` is accepted
too). An instance's `style` wins; a style that does not offer the surface is passed over for the
surface's default. Edit mode's published overlays reach players through
`FirstMateFlows.setPresentationSource((target) => presentation | null)`.

**Edit mode** (`edit-mode.md`, "What a flow describes"): every mounted flow marks its outer box
(`data-fm-flow-surface`, `data-fm-editable="flow:<id>"`) and registers with
`window.FirstMateEditables` when present; `describe()` returns `style` and the style's parameters
(choices only among styles that offer the surface) and `editable.flow`; `preview(draft)` redraws
the same run at the same step with what was typed, writing nothing; `preview(null)` drops the
draft.

**Tests:** `tests/flows.test.ts` (schema 2, the decoder, the registry and audiences, styles and fit,
the `flow_style` entries, keyed effects, forward, rollback with undo and kept effects, a failing
published action, `check` reads, push), `tests/flow-player-golden-browser.test.mjs` (the v1 player,
kept as `tests/fixtures/flow-player-v1.js`, and the new one on the call, panel and modal surfaces at
1280×800 and 390×844: same steps, text, writes and pixels; edit-mode registration and drafts; the
`check` and `widget` renderers).

**Not yet:** `each` is checked and edited (see "What both editors share") but not played (phase 1
plays it for closeout's work orders).

## What is built (v1, live on dev since 2026-11-23)

Everything below describes the v1 flows that run today: schema 1, blocks drawn inline by
`flow-player.js`, `kind` choosing the call wrapper. Phase 0 keeps all of it working through the
`flow@1` decoder.

### v1 blocks, runs and sources

v1 blocks: `say`, `note`, `ask` (input text, paragraph, number, money, select, multi, yes_no,
date, phone, email, address), `choice`, `contact`, `project`, `action` (automations, run by the
work engine on `flow.step.completed`), `outcome`, `buttons`; `saves_to` writes contact and
project fields and custom fields. Templating (`{{...}}`) and conditions read `answers`, `contact`,
`project`, `run`, `organization`, `user`.

`flow_runs` (SQL): `id, organization_id, flow_id, flow_version, status (open|done|abandoned),
step_id, path_json, answers_json, contact_id, project_id, call_id, outcome_id, started_by,
started_at, finished_at, source_json`. Routes: list/read/save/publish flows, `POST runs`,
`POST runs/:id/steps/:stepId`, `POST runs/:id/back`, `POST runs/:id/abandon`, `GET runs/:id`.
Published reads (`flows` provider: `catalog`, `flow`, `run`) and actions (`flows.save`,
`flows.start`, `flows.advance`); the automation `flows.start.v1`. Library defaults are
`flow_template` config library entries; an organization's flow is its own copy
(`created_from`).

`public/libraries/flows/flow-player.js`: `FirstMateFlows.mount(el, { orgId, flowId | runId |
definition, surface, context })`, surfaces `modal`, `call`, `panel`, `preview` (`page` was phase
3). Both libraries call `/v1/flows` beside the platform API's base (`PlatformAPI.baseUrl()` with
`/platform` replaced by `/flows`), as an absolute URL, because `PlatformAPI.request` prefixes
relative paths with `/v1/platform`.

### The editor

`public/libraries/flows/flow-editor.js` is the one editor, for call scripts and workflows alike:

```js
FirstMateFlowEditor.mount(el, { flowId | definition, readOnly, onSave, onChange, onClose })  // → { save, destroy, definition, dirty() }
FirstMateFlowEditor.open(flowId | null, { readOnly, definition, onSave, onClose })            // its own window; asks before closing unsaved
FirstMateFlowEditor.blankFlow('call' | 'workflow')
```

- **A map, not a list.** Steps are cards in columns by their shortest distance from the start
  ("Start", "Then 1", ...); steps nothing reaches are in a "Not reached yet" column; outcomes
  are the last column. Every way out of a step (a choice's options, an `outcome` block, branches,
  "then") is a row on its card with a line to the step or outcome it leads to. When the editor is
  narrower than 760px (a container query on its own width) the columns stack and the lines are
  left out; each row still names where it goes, and a step name jumps there.
- **Edits in place.** Clicking a card opens it where it is: its title, every block (`say`/`note`
  text with template chips for `{{answers.<key>}}`, `{{contact.first_name}}`...; `ask` question,
  input kind, options, required, `saves_to` including custom fields; `choice` options with where
  each goes, including "+ A new step" / "+ A new outcome"; `contact` and `project` modes and what
  they take; `action` with an automation picker and that automation's input fields, the copy of a
  text or an email kept as the block's `preview` until it is written separately; `outcome`;
  end `buttons`), add/remove/reorder blocks and steps, "after this step" or branches. Outcome cards
  edit the label, color and effects. The header has the name, the call script / workflow switch,
  Settings (description, icon, color, the New menu entry: enabled, label, icon, order; where it
  starts), Play and Save.
- **Play** opens `FirstMateFlows.preview` on the unsaved definition: nothing is saved.
- **Save** is `PUT .../flows/:id` with `expected_version` (or `POST .../flows` for a new flow) and
  publishes. A conflict (someone saved meanwhile) offers Reload. Validation issues carry a `path`
  (`steps.2.blocks.1.options.0.to`, below); each is drawn next to the field it names, the step or
  outcome it is in opens, and anything that names nothing drawn goes in the banner.
- **Read-only** (`readOnly: true`, how the automations hub opens a flow) is the same map with every
  field read-only and no add, remove or save; it reads the published version.

The list route (`GET .../flows`) also returns, for editors, `templates` (library `flow_template`
entries) and `actions`: the automation catalog's non-internal actions with their input schemas
(`flowActions()`), which the editor's action picker offers.

Every cross-reference issue from the contract names where it is: `start`, `steps.<i>.id`,
`steps.<i>.next`, `steps.<i>.next.branches.<b>.to`, `steps.<i>.next.otherwise`,
`steps.<i>.blocks.<j>.id|key|outcome`, `steps.<i>.blocks.<j>.options.<k>.to|outcome`,
`outcomes.<o>.id` (an outcome id used twice), `audience`.

Where it is embedded:

- **CRM settings › Flows** (`apps/crm/app.js`; CRM settings has subtabs General and Flows, route
  key `crmSettings`): the organization's flows with their kind, New menu entry and version; New
  flow (blank call script, blank workflow, or a library template, copied with
  `metadata.created_from`), Edit (read-only for people who cannot edit flows), Archive / Restore,
  Show archived.
- **Communications › Call scripts** (`apps/comms/workspace.js`): the flows of kind `call`, opened in
  the same editor; New script starts a blank call flow. The old `customer_call_scripts` are not
  shown or migrated here (the call surface's migration does that).
- The setup's script step and the hub's flow box (their own sessions) mount it the same way.

### The call surface

Built 2026-11-23. A call's script is a run of a `call` flow, linked both ways:
the call keeps `metadata.flow_run_id` and `metadata.flow` (`{id, version, name}`),
the run keeps `call_id`. `comms/calls/flow-runs.ts` owns the link.

- **Starting.** `POST /v1/comms/.../calls` with `flow_id` (refused before dialing
  when it is not published) or `flow_run_id` (carry on the lead's open run), or
  during the call `POST calls/:id/flow` `{ flow_id | run_id }`. A run started
  through `POST /v1/flows/.../runs` with `source.call_id` is checked the same way
  (only someone who may change the call, and not after its outcome is saved) and
  linked. A carried-on run must be for the call's project or contact; a run
  waiting on a lead (`source.kind` `automation` or `call_list_entry`) is anyone's
  to carry on, a person's own run only theirs.
- **Playing.** The call's owner plays it (`FirstMateFlows.mount(el, { runId,
  surface: 'call' })`), including after a transfer or takeover: `load` lets
  whoever has the call now play its run. Observers read `flow_run` from
  `GET calls/:id` (`runSummary`: step, labelled answers, outcome).
- **Ending.** The run's outcome is the call's result: `result.flow_outcome`
  `{run_id, flow_id, outcome_id, label, color, disposition, next_action}`. The
  wrap-up is pre-filled from it and the saved wrap-up keeps it;
  `require_disposition` is unchanged. The outcome's effects run in the work engine
  like any flow's. An outcome says which wrap-up it means with
  `call: { disposition, next_action }`; without it, common ids read as usual
  (`ready`/`booked` answered, `call_back` callback, `no_answer`, `voicemail`,
  `busy`, `not_a_lead`/`wrong_number` wrong number, `do_not_call`) and anything
  else pre-fills nothing (`callResultForOutcome`, `flows/contracts.ts`).
- **Without a call.** The CRM worklist plays the lead's open run (from a rule, a
  call list entry, the CRM or a call) or the published flow its call list entry
  names (`metadata.flow_id`, on the row as `flow_id`) in the panel instead of the
  fixed result form, which stays for leads with neither ("Record a result
  instead" switches). A run played for a call list entry with no call completes
  the entry with its outcome.
- **Migration.** `comms/calls/script-migration.ts` copied `customer_call_scripts`
  into flows `call_script_<id>` once at startup (each section a step of `say`
  lines, the questions a last step of `ask` blocks `q_<n>`; the newest published
  version stays what plays, a newer draft follows as a draft; archived scripts are
  dropped) and dropped the table. `script_answers`, the `call-scripts` routes and
  the Comms Scripts editor are gone; Comms › Scripts lists call flows and opens
  them in the flow editor (`FirstMateFlowEditor.open`) or a preview.
- **Call scripts are workflows (2026-12-21).** Comms › Call scripts is now Templates' workflows
  list and editor showing only call scripts; publishing one compiles the `call` flow calls play,
  under the script's id. See [call scripts](call-scripts.md).

### The New menu

Any flow with `entry.new_menu.enabled` is a New menu item, `flow:<id>`, beside the
built-in items, in the order `platform.new_button_items` gives. Choosing it opens the flow
in a modal. A T-shirt order is a flow like any other: no code.

### The automations hub

A flow started by a rule or a board is drawn as a box between what starts it and where
its outcomes lead: "New lead → New lead call → (Booked → Sales board, Not a lead → Lost,
No answer → retry)". An outcome's wire is read from its effects
(`scopes.activateTemplate.v1`, `sales.markLost.v1`, the retry follow-up). Clicking the box
opens the flow in the editor.

### The leads setup (setup steps, asked once)

Asked on the first visit to the CRM or the Automations Hub (`requires`, setup steps):

1. `leads.sources`: where leads come in (website, the lead inbox, lead services, calls) and
   turns those on.
2. `leads.contact`: "When a new lead comes in, how do you usually contact them?" Call
   (default), text, email.
3. `leads.no_answer` (call only): "If they don't answer, what do we do?" Text them, email
   them, try again later (any of them).
4. `leads.questions`: "If they do answer, what do you want to find out?" (suggested
   questions for the company type, each saved to a field, plus their own).
5. `leads.script`: "Here's your new lead call script": the flow those answers make, in the
   editor, played in preview, editable there. Says where to edit it later (CRM settings ›
   Flows, call center settings).
6. `leads.new_menu`: how a lead is added by hand: the New menu with its items and order,
   drawn as it will look; New › Lead starts the new-lead flow in a modal.

Saving the setup: new leads from outside sources arrive as new leads (intake routing's
default `unscoped`), the new-lead flow is started for each one, and New › Project still
goes straight to the default board.

### Editing as a script (prototype, 2026-11-23)

`public/libraries/flows/flow-script-editor.js` (`FirstMateFlowScriptEditor.mount/open`) edits a flow the way it is
read, beside the map editor (`flow-editor.js`) until Jack picks one; each has a switch to the other. CRM settings ›
Flows and the leads setup's script step open it first.

- **Left:** the steps as a thin tree. Branches indent; a step reached twice is listed once and linked. Hovering a
  step lights every step that can come before it (all branches into it, merged ones too). ⚠ marks a button with no
  label; a purple ? marks a choice on the current path not made yet.
- **Middle:** the path, one step at a time: the step you are on, the bottom of the one before fading in above, the top
  of the next below, once the next is known (one way on, or a button already chosen; choices are remembered when you
  go back). Wheel, arrow keys or a click on a peeking step move along it, animated; a step taller than the screen
  scrolls through first. Edit mode (the default) edits in place: titles and lines as plain text with [first name]
  style words for templates, + Line / Note / Input / Send a text, + beside the buttons adds a parallel step and a
  button for it (a one-way step becomes a choice), + between two steps inserts one. View mode plays it.
- **Floating box:** to the right of what is selected, centered on it: an input's label, variable, type, range (`min`,
  `max` on number and money inputs) or choices and where it is saved; a button's label and where it goes (a step, a
  new step, an outcome, the end); a line's said / not said and words to insert; a step's title and what comes next.
- **Right:** the shared assistant in a private `flow:<id>` conversation (`flows/assistant.ts`, `flows_*` tools,
  `POST /flows/:id/conversation`); the editor reloads the flow after the assistant saves.

Not yet: rich formatting in lines (plain text with line breaks), branches by condition (`next.branches`) are shown but
edited in the map editor, and undo.

### Built so far (2026-11-23, on dev)

- Server: `public/v1/flows/` (contract, versions and runs in `flows.sqlite`/Postgres, routes at `/v1/flows`,
  `previewStep` with a sample lead), the work-engine hook (`work/engine.ts` 1b), events `flow.step.completed` and
  `flow.run.completed`, the `flow_template` library kind (no entries yet).
- Player: `public/libraries/flows/flow-player.js`, loaded by `portal/index.php`; New menu `flow:<id>` items (the
  capability `platform.new_button_items` accepts `flow:`/`form:` values through its `option_pattern`). The default
  New menu, before any setup, is Project, Contact, Report, and Appointment (the booking dialog) where Scheduling is on.
- Leads setup: `public/v1/leads/setup.ts` (`lead-setup.status`, `leads.setup.save`), the step module
  `public/libraries/setup-steps/leads-setup.js`, and its library entries (`tests/fixtures/leads-setup-library.json`,
  as put on dev): setup steps `leads.sources` → `leads.contact` → `leads.no_answer` → `leads.questions` →
  `leads.script` → `leads.new_menu`, required by the experience `leads.setup`, which plays on the first visit to
  the CRM or the Automations Hub. Saving the script publishes the flow `new_lead_call` and names it on the New Leads
  call list (`platform_queue_new_lead_calls` list metadata `flow_id`); New › Lead is the flow `new_lead`.
- Then (same day): the flow editor and CRM settings › Flows, the hub's flow boxes, and calls playing flows with
  `customer_call_scripts` migrated (see their sections). Not yet: forms on flows. Until the hub's autoplay knows about
  `leads.setup`, an organization whose intake routing was never saved can see both setups on its first hub visit.

### Tests

`tests/flows.test.ts` (contract and its issue paths, runs, branches, saves_to, actions, outcomes,
access, the editor's action list), `tests/flow-editor-browser.test.mjs` (CRM settings › Flows, the
map and its lines, in-place edits, preview, save with `expected_version`, server issues beside
their field, a conflict, a new flow in the New menu, archive, read-only and narrow),
`tests/lead-setup.test.ts` (the leads setup's effects), `tests/customer-calls.test.ts`
(flows on calls, outcome to wrap-up, the script migration), `tests/call-flow-script-browser.test.mjs` (the call panel),
`tests/automations-hub-model.test.mjs` (flow boxes and their wires).
