# Guided experiences: setups, tutorials and assistant help

One data-driven system plays every in-app guide: overlay tutorials, modal setups,
agentic setups (the agent beside a widget) and the assistant's suggested
questions. An experience is a definition (data); one runtime plays it, keeps
progress on the server, decides which variant someone gets, and records
exposure and outcome events for later analysis. Nothing checks which
configuration an organization was signed up with: who sees an experience is its
eligibility and its chooser.

**What a modal or agentic setup plays is a flow** (decided 2026-11-27;
[flows](flows.md#setups-are-flows)). Guided experiences keep what decides whether,
when and to whom a setup plays: triggers, eligibility, `requires` and answered-once
setup steps, variants and the chooser, progress and events, the agentic assistant and
the completion `then`. The steps it plays become an inline flow (`flow` in the
`guided_experience` entry), a setup-step module becomes a `module` block, the shared
choice row becomes the `choice` block's `tiles` display, and the `modal` and
`agentic` players become the `setup_sheet` and `setup_agentic` flow styles. Overlay
tours, announcements and tab FAQs are not flows and stay as this page describes. Until
the setups phase of the [build plan](flows-build-plan.md) lands, the players below are
what runs; the behaviour they describe (no step count, fit-to-step sheet, one owner per
step change, the phone's back, `flyToTray`, hot editing) is what the styles must keep.

## Files

| Where | What |
|---|---|
| `public/v1/guided-experiences/contracts.ts` | The definition schema (zod): kinds, steps, triggers, variants, completion, FAQs, selection limits. |
| `public/v1/guided-experiences/registry.ts` | Reads experiences and tab FAQs from the [config library](config-library.md) (kinds `guided_experience`, `guided_tab_faqs`; derives `setup_step.<id>`), parsed once per library change; `registerGuidedSource`. |
| `public/v1/guided-experiences/sources.ts` | The guided sources (code), registered by id: `pricebook.roofing_setup`, `labor.setup`, `operations.suppliers`, `operations.workforce`. |
| `public/v1/config-library/kinds/guided_experience.ts`, `guided_tab_faqs.ts`, `setup_step.ts`, `guided_copy.ts` | The library kinds: schema and the checks a save must pass (sources, actions, capabilities, setup steps and experiences it names). |
| `public/v1/guided-experiences/chooser.ts` | Deterministic bucketing and variant choice; region and size helpers. |
| `public/v1/guided-experiences/store.ts` | SQL store `guided-experiences`: `guided_progress`, `guided_events`. |
| `public/v1/guided-experiences/service.ts` | Eligibility, resolving for a person, events, completion, the scripted conversation, the assistant hook. |
| `public/v1/guided-experiences/api.ts` | Routes under `/v1/guided-experiences`. |
| `public/libraries/guided-experiences/guided-experiences.js` | `window.FirstMateGuides`: API client, triggers, the overlay engine, the agentic tutorial player, assistant FAQs. |
| `public/libraries/guided-experiences/guided-setup.js` | `window.FirstMateGuidedSetup`: the `modal` and `agentic` players. Since flows phase 2 a player is the run (steps, Back along the way taken, branches, setup-step saves, progress, the assistant, the finish) over the flow player: it decodes the steps (`guided_steps@1`, `decode`) and plays them with `FirstMateFlows.host` ([flows](flows.md), "Setups are flows"). |
| `public/libraries/flows/styles/setup-sheet.js` | The `setup_sheet` and `setup_agentic` styles: the sheet, its fit, header, footer, vertical transitions, the X that asks first, the phone's bottom sheet and back, the agent's column and handle, `flyToTray`. |
| `public/libraries/flows/blocks/module.js` | The `module` block: a step's own code, the module loader and `FLOW_MODULES`, and the live swap of a changed module. |
| `public/v1/pricebook/setups/` | Price book setups by trade and the `pricebook.setup.apply` action, plus `pricebook.prices.list` / `pricebook.prices.update` for price sheets. Roofing is the first. |
| `public/v1/documents/setup.ts`, `public/libraries/guided-experiences/documents-setup.js` | The document setup (below): `document-setup` data, `documents.setup.apply`, its steps. |
| `public/libraries/guided-experiences/supplier-columns.js` | `window.FirstMateSupplierColumns`: supplier columns and the supplier price sheet hand-off, mountable anywhere. |
| `public/v1/materials/supplier-prices-publication.ts` | `suppliers.prices.update`: one supplier's costs from its price sheet (agent). |

Setup steps, questions answered once and required by any setup ("What kind of company are you?"),
are part of this runtime: see [setup steps](setup-steps.md).

## Data model

An **experience** (`experienceSchema`):

- `id`, `version`, `kind` (`overlay` | `modal` | `agentic` | `announcement` | `agentic_tutorial`), `scope`
  (`organization`: done once for the company, such as a setup; `person`: once per
  person, such as a tour), optional `unit` (what the A/B bucket is keyed on;
  defaults to the scope) and `salt`.
- `title`, `description`, `tab` (the project or portal tab app id it belongs to).
- `intro` (a setup's line above its first page, whichever step that is, saying why it asks) and `skip_note` (what its
  "Skip setup for now?" question says happens next, where the general text, about Materials, does not fit).
- `eligibility`: `capabilities` (each checked with `can`), `permissions` (each
  required, `a|b` allowed) and `when`, conditions over the chooser context.
- `triggers`: `before_action` (a selector; the click is held, the experience
  plays, then the click goes through), `tab_opened` (a project tab app id, or a
  portal tab's such as `portal.scheduling`; with `skip: "later"` a skip only puts
  it off, below, and its `skip_note` says when it is asked again; with `welcome`, a
  setup it starts first shows that page, below),
  `after_experience`, `app_loaded`, `workflow_opened` (a `document_type`: a document
  workflow opened for that kind of document), `panel_opened` and `panel_closed` (a
  project window `panel` that is not a tab, `project.details` for the details tray,
  opened, or closed by the person; optional `covering`: only where it does, or does
  not, cover the page), `surface_opened` (a `surface` the page shows inside a tab,
  such as the report order, `project.report_order`; below, "Surfaces"), `manual`.
  Each has `once` and optional `when`.
- `variants`: `id`, `weight`, `when`, optional `kind` (a modal where the assistant
  is off), `steps` (an order or a subset) and `content` (options merged per step).
- `steps`. Overlay steps: `title`, `body`, `targets` (selectors left undimmed;
  the first found is highlighted), `placement`, `advance` (`next` or `click`),
  `wait_ms`, and `cases` for an element that can be in more than one state: each
  case has its own `targets` and optional `title`/`body`, and the first case found
  on the page decides where the step points and what it says, so the copy names
  only what is on screen and the tour still shows one dot for the step (the
  project details tour's Measurements step has a case for each set of buttons the
  ordering widget offers, `data-measurement-options`), and `action` (`setup`, an
  app's capability key, and `label`): a button in place of Next that completes
  the tour and runs that app's setup (`Portal.appSetup.run`, in the outermost
  portal that has it), with Skip step beside it; where the page cannot run that
  setup the step shows Next (the Finance tour's payment setup, GP-40). Setup steps: `widget` (a registered browser renderer), `title`,
  `subtitle`, `say` (the agent's lines, programmatic), `options` (fixed data) or
  `source` (filled on the server), `selects` (the keys it writes), `required`.
  Either kind may have `next`: a step id, or `branches` whose `when` reads
  `selections.*`, decided on the server with `work/conditions.ts`. A `next`, a
  branch's `to` or `otherwise` may be `$finish`: the setup finishes after that
  step (GP-275: the checklists setup ends after the last picked checklist). Either kind
  may have `eligibility` (`capabilities`, `permissions`, each required, `a|b`
  either), checked like an experience's when it is resolved: a step the person
  cannot have is never sent, so a setup plays without it and a tour never points
  at a feature the organization has off.
- `completion`: `action` (a published action run as the person with the
  selections as input, plus fixed `input`), `say`, and `then`: `handoff:
  assistant_tray`, `resume` (let the held click through), `play` (another
  experience; with `held: false` only when no click was held, `held: true` only
  after one).
- `replayable`: whether "show me again" may play it after it finished.
- `launch_point` (a setup only, GP-324): the flow launch point it is a candidate at ([flows](flows.md), "Launch
  points"), a declared point or `flow:<flow id>`. Before it plays, the runtime asks the point
  (`FirstMateFlowLaunch.choose`, `libraries/flows/launch.js`, loaded beside the runtime), offering itself as
  `{ id: "guided", kind: "guided_setup", experience_id, label, steps }` beside the flows tagged for the point. With no
  flow tagged for it, it plays at once with no UI and no read of the point. Picked (the default, or on development the
  selector's Launch), it plays as always. Another pick opens instead (`FirstMateFlowLaunch.open`: the opener the app
  that owns the point registered, else the flow itself: an agentic one with `FirstMateAgenticFlow.open` over the page on
  the project) and the setup does not play: it stays to do, so the next trigger asks again, and a held click is dropped,
  as with `resume: false` (what opened instead is the action; the original must not run on top of it). Closing the
  selector plays nothing and drops the click too. A replay, a preview and a test play the setup itself.
  `documents.setup` names `documents.setup`: the first New document asks which setup to run. `appointments.setup` names
  `appointments.setup` (GP-327): Scheduling's first visit or first New appointment opens the agentic appointments setup
  (`flow_template/appointments_setup`, the platform default) or this setup. That flow draws this setup's own pages as
  `guided_step` widgets ([flows](flows.md), "Pages of a guided setup") and its finish completes this setup (its
  completion action, and the setup marked done), so the trigger does not ask again once it is finished there.
  `leads.setup` names `leads.setup` (GP-334): the CRM's (or Automations') first visit opens the agentic leads setup
  (`flow_template/leads_setup`, the platform default) or this setup. This setup has no steps of its own, so once that
  flow has answered every setup step it requires there is nothing left to ask and it does not play again.
- `reveal`: onboarding sequencing, never access. `[{ tab, until: 'finished' |
  'completed', when: { "project.<fact>": value } }]`: until this person has
  finished the experience, the tab shows only on projects matching `when`. The
  list response carries the person's unfinished `reveals`; the project window
  filters its tabs with `FirstMateGuides.filterProjectTabs(apps, project)` (order
  and pills untouched) and redraws on `fm:guides:tabs-changed`. Someone who cannot
  play the experience is never held back. Project facts come from
  `FirstMateGuides.projectFacts`: `has_report` (a report delivered: a report link
  or file, or a completed report) and `is_draft`.

**Definitions are config library data.** Every experience is a `guided_experience`
entry (id = experience id), every tab's questions a `guided_tab_faqs` entry (id =
tab app id) and every setup step a `setup_step` entry, edited on dev and checked in
as the library snapshot ([config library](config-library.md)); there are no
definition files. Organizations keep no copies: the runtime reads the library live.
What an entry names that is code stays code, registered by id: guided sources
(`sources.ts`), completion actions (published actions), step widgets and modules
(browser). A save that names one the running code does not register is refused.

Copy is `{ key, text }`: a `PlatformLanguage` key in the `guided-experiences`
namespace and its English text, as the library holds it. In English the browser
shows that text over any catalog English for the key, so an edit in the library
shows at once; other languages resolve through `PlatformLanguage.text` (the inline
text is the fallback until a catalog carries the key). A reworded text still wants
a new key, so translations are redone.

**Tab FAQs** (`faqSchema`): per tab, up to eight questions. `ask` sends
the question (or its `prompt`) to the assistant; `play` replays an experience
and is only offered when that experience exists for the person.

The tab is an app id: a project window tab (`project.money`), a portal app
(`portal.crm`, `portal.viewer` for My Projects), a sub-tab of one
(`portal.financials.cashflow`, `portal.documents.invoices`) or the contact window
(`contact`). `FirstMateGuides.faqTabs(context)` lists the ids that fit the
assistant's context, most specific first, and the first with questions is used:
the portal's context (`Portal.assistantContext`) names the app and its open
sub-tab (`subtab`, from the route param its `AppChrome.registerSubtabs` or
`registerGroup` declares), so a sub-tab without its own entry gets its app's
questions. A new app or sub-tab needs only its library entry. An app's own
assistant (a `surface` other than global, project or contact: Stats, a form
editor) gets none. **Docked** beside an app or inside a window's tab, the
assistant's greeting offers the tab's questions as its replies (asks first, at
most four; GP-513) and the strip above the composer waits until the greeting
goes; it falls back to its fixed questions only where the tab has none.

## Progress and analytics

`guided_progress` is one row per experience per subject: the organization
(`subject_id = ''`) or the person. It holds the variant, bucket, status
(`started`, `completed`, `dismissed`), the current step, the selections so far
(bounded, plain values, 16 KB) and, for an agentic setup, the conversation it is
bound to. A finished row stays finished; only a `replay` restarts it. On development, a Signup Suite
organization launched fully set up has every experience finished for the
organization and each of its users at once (`finishEveryGuide`, no action
and no events; [signup journey](signup-journey.md), "Signup Suite").

`guided_events` is append-only: `exposure` (once per unit), `start`,
`step_view`, `step_done`, `step_skip`, `back`, `dismiss`, `complete`, `replay`,
`question` (the person typed to the agent), `faq`, `defer` (a skip put off for
later, below), `pause` (a tour whose surface went, at the step it was on; below,
"Surfaces").

**Skipping for later** (FM-553). A setup can be offered before it is needed: the
appointments setup plays the first time someone opens the Scheduling tab
(`tab_opened` `portal.scheduling` with `skip: "later"`), not only on New
Appointment (`before_action`). A skip of what such a trigger started records
`defer`, not `dismiss`, with a hash of the platform session it was made in, and
progress stays `started`. Then that trigger is used up, and while the person is
still in the same platform session and within an hour of the skip, the
experience's other triggers are not armed either (they have just said "not
now"); after that the first of them plays it as usual, and a skip there is an
ordinary `dismiss`. Setup steps answered before the skip stay answered, so it
asks only what is still unknown.

**A welcome before the questions** (GP-54). A `tab_opened` trigger can carry a
`welcome` (`title`, `body`, up to four `points`, a `note`, and the labels of its
`start` and `back` buttons, all copy). A modal setup that trigger starts shows it
as its first page, before any question (`guided-setup.js` `showWelcome`; never on a
replay or a nested start): someone who opened the tab by accident is not dropped
into a setup. Set up now goes on to the first question. Back puts the setup off as
a skip does (`dismiss`, which `skip: "later"` records as `defer`) and returns to the
portal tab they were on before (`Portal.tabs.previous()`, else the first tab in the
sidebar); the X, Escape and the phone's back control put it off too, and only Back
changes tab. The appointment setup's tab trigger has one ("Welcome to Scheduling").
Tests: `tests/guided-scheduling-first-view-browser.test.mjs`. This is the one other place events are read to
decide behavior (`lastEvent`), besides counting an exposure once. Every event carries the
experience version, variant, bucket and unit. Administrators read them at
`GET /v1/guided-experiences/organizations/:org/experiences/:id/events`. The
browser also sends each event to the existing analytics
(`FirstMateStatsig.track('guided_experience', …)`); no stream is opened.

## The chooser and A/B tests

`chooserContext` gathers: `organization.{id, state, region, timezone, size.users,
size.tier, industry, industry_sets, company_type, services, flags.assistant,
flags.materials, finished}` (finished organization experiences), `person.{id, role}`
and `surface.{tab, project_id}`. Navigation fields only choose content; they never
authorize.

**Different by kind of company.** A setup, variant or page that differs by trade reads
the company profile ([setup steps](setup-steps.md), "Industry sets"), never a list of its
own: `organization.industry_sets` contains a set from the company-profile catalog
(`roofing_exteriors`), or `organization.company_type` / `organization.services` name
catalog ids. A save naming a set, type or service the catalog does not have is refused.
Per-trade content is a variant with that `when` and its own `content` for the step's
options, so it shows in the dev console's **What drives setup** diagram
([dev console](dev-console.md)).

`chooseVariant`: the variants whose `when` matches, weighted, picked by
`bucketOf(unit, experience id, salt)`, a sha256 in [0, 1). The same unit always
gets the same variant; a new salt reshuffles. The variant someone was exposed to
is kept in their progress and stays while it still suits them, so changing
weights never moves people mid-experiment. Weight 0 keeps a variant defined but
off. To run an experiment: add a variant, give it weight, and compare outcome
events by `variant_id`.

Content choice is the same mechanism: the roofing setup's prices come from the
region the context resolves (`state`, then the census region, else national).

## Kinds and the runtime

(Modal and agentic setups are moving onto the flow library: the step model below
becomes a flow, and a step widget or module a flow block. A module must not draw
its own pages (`handlesNavigation`): pages are flow steps, and Back and Next belong
to the style. See [flows](flows.md#setups-are-flows).)

**Overlay** (`FirstMateGuides.overlay.run`): an SVG mask dims the page with a
hole over each target; the hole slides between steps, a ring pulses on the
highlighted element, and the popover sits beside it with an arrow at the target (a
bottom sheet under 640px; a centred card with no arrow when a step has no target). Back, Next, Skip step, Skip tutorial
(the X), Escape and arrow keys. A step whose target never appears is skipped.
While a step shows, its target is followed every frame: when the person's action
moves it (a selection bar appears above it), the spotlight, ring and popover move
with it at once; when it goes away and its selectors match nothing, the step stays
as a centred card instead of pointing at whatever took its place.
The highlighted element can still be pressed; everything else is blocked. Above
the project window (`z-index` 2147483300) and `data-fmr-ignore`.

**Agentic tutorial** (`agentic_tutorial`, GP-326; `guided-experiences.js`, `runTutorial`): a tour the assistant gives
in the conversation that is already open beside what it explains, rather than over the page. It is the same assistant
with the tour in its context, not a separate flow: nothing of the assistant is locked while it plays. Its steps are a
tour's (the overlay's step shape: `targets` or `cases`, `advance`, `wait_ms`; no `action`), and a variant may play it as
the overlay or the overlay as it. The page that holds the conversation registers it for its tab,
`FirstMateGuides.registerChat(tab, open)`, where `open()` shows the conversation and returns its assistant surface
(`PlatformAssistant`: `say`, `post`, `offerChoices`, `dropChoices`, `provideContext`, `watchTurns`).

- Each step is a scripted assistant line: just the step's text (the case on the page, else the step's body; no title),
  copy and never a model call, typed in like the assistant's other scripted lines, with **Next** and **End tour**
  (**Got it** on the last step) under it as the line's own choices (`post({ onChoice })`). Only the newest line carries
  them. Its target gets the overlay's pulsing ring; nothing is dimmed or blocked. An `advance: 'click'` step also goes
  on when its target is pressed; a step whose target never appears is passed.
- The person may type at any time and the real assistant answers. Every turn carries the tour as
  `ui_context.tutorial` (`provideContext`; `{ id, title, step, steps: [{ id, text, target }] }`, bounded by
  `assistant/tutorial.ts`), and the shared prompt's "A guided tour in this conversation" tells the assistant how to
  give it. It points at anything on screen with `platform_navigate` focus `{ selector }` (a step's target, or any of
  `ui_context.navigation.points`; [agent navigation](agent-navigation.md#pointing-at-things-on-screen)), and the
  step's ring makes way for its spotlight. It moves the tour with `tutorial_go { step_id }` (back, ahead, again): the
  reply's `tutorial_go` render makes the page show that step next. Otherwise the tour's buttons move under its reply.
- A message sent on the last step is the person trying it out: the tour is complete.
- Events are the tour's (`step_view`, `step_done`, `step_skip`, `back`, `question`, `complete`, `dismiss`); a tab
  change or the conversation going (another view's conversation mounted) ends it with nothing recorded, so it plays on
  a later visit. Where no conversation is registered for its tab, or `open()` gives none (neither the assistant nor the
  page's own agent is on), it plays as the overlay.

The Stats tour (`stats.tab_tutorial`) is the one agentic tutorial for now, told by the Stats Agent; every other tour
stays an overlay.

**Modal / agentic** (`guided-setup.js`, played in the `setup_sheet` and `setup_agentic` flow styles): a sheet in front of a blurred dim, with
one close (X) at its top right that asks before skipping the setup. The step
widget is on the left and each new step rises into place as the last one lifts
away. The agentic kind puts the platform assistant itself on the right: a
`PlatformAssistant.mountProject` instance on the person's own project
conversation, the same component as the agent tray, running the setup as a
preprogrammed workflow (below). Each scripted turn (the person's choice in plain
words and the step's `say` lines) is written into that conversation on the server
(`POST …/conversation`) and shown in the assistant as it would type it. If the
person types, the assistant sends the turn to the real model in that thread: the
prepare hook adds `guidedConversationContext` (which setup, which step, the
choices so far, and to hand back to the steps and not write the price book
itself); after its answer the workflow says to carry on. On finish the
completion action runs and the hand-off plays as one choreographed transition
(`flyToTray`): one timeline (520 ms, `cubic-bezier(.65,0,.35,1)`) started on one
frame, in which the widget side shrinks onto the agent and fades, the backdrop
fades, the agent card (laid out once at its final size, then only transformed and
clipped) moves into the tray's rectangle, and the project window opens the tray
with the same duration and easing. The tray's own instance loads the same thread
underneath; the card fades only once the tray shows the conversation. Reduced
motion opens the tray at once. Each step change has one owner: a generation
counter removes every pane but the one on screen and stale animation callbacks
do nothing, so fast Back/Continue never stacks steps.
The sheet is a wide landscape rectangle (960px modal, 1120px agentic) as tall as
the step on screen: the player measures the step's own content (the pane let go of
the stage's bottom edge) into `--gxs-fit` whenever it changes size, and the CSS
caps it at `min(760px, --gx-vh - 32px)` (the visible height, below), past which the step scrolls. A step that
fills (`data-fill`) has no fit and takes the full height; the agentic sheet keeps
at least 600px for the conversation. Under 760px a modal setup is a sheet from the
bottom edge, as tall as its step but never under two-thirds of the visible screen
(a short step sits in the middle of the extra room, FM-484); the agentic one fills the screen and the
assistant folds below it behind an Agent handle. On a phone a setup has one title, in its top bar between the agent
and the X (with the step's (i) explanation), instead of a badge row and a title row (FM-486); the step keeps only its
title actions. `prefers-reduced-motion` turns every animation off. Without the
assistant (or without a project) the same steps play as a modal.

**Choices.** A step whose answer is one of a few choices draws them with the
player's shared choice row (GP-46, `choiceCss` in `libraries/flows/blocks/core.js`, the `choice` block's `tiles`), not a grid
of its own: the row is `.gxs-choices` with `--gxs-n` (how many), each choice a
`.gxs-choice` holding `.gxs-choice-icon`, `.gxs-choice-text` (a title and a line)
and, if it has one, `.gxs-choice-tick`. On a desktop the choices are tall,
near-square tiles side by side, evenly spaced (the room either side equals the
gap; two are 290 × 250px, more are narrower and shorter). At 640px and under they
are full-width rectangles stacked in one column, equally tall, sharing the height
the sheet gives the step (at least 104px and at most about 220px each). The setup
keeps its own border, colours and ticked look. Used by the document setup's
two-answer questions and price start, the Operations path, Who does the work and
the email address step of Communications; the document setup's first question
(a large proposal over smaller kinds) keeps its own layout.

**One scroller.** A player that covers the page (a setup sheet, an announcement)
calls `FirstMateGuides.holdPage(cover)` while it is up. The page under it no longer
scrolls (`html` and `body` `overflow: hidden`, `overscroll-behavior: none`), and
the cover follows the visual viewport: on a phone the keyboard shrinks what is
visible but not the page, so the cover's `top` and `height` and its CSS variable
`--gx-vh` become the visible screen, and every sheet height is calculated from
`--gx-vh`, never `100vh`/`100dvh`. The sheet and its steps are
`overscroll-behavior: contain`, so a step at the end of its scroll never hands the
drag on. Nothing inside a step is: a row that clips or a field is a scroll
container too, and contained it would swallow the wheel over it (FM-605, the
scope builder's line items), so it passes the wheel on to the step. Before this (FM-365) a phone had two scrollers, the page panning behind
the keyboard and the step, and a drag that landed on the one already at its end
moved nothing. A new kind that covers the page uses the same hold; overlay tours
do not, because they point at the page and it must scroll to their targets.

**Preprogrammed workflows in the assistant** (`platform-assistant.js`). A host
passes `workflow` when it mounts an instance (`mountProject`, `mountSurface`):
`onUserMessage(text)` sees a typed message first (return `true` to answer it
itself, otherwise the model answers); `onReply(message)` follows each model
answer; `onChoice(id, messageId)` receives a press on a choice. The instance adds
`say(lines)` (programmatic lines with the usual working indicator),
`post({ role, content, data })` and `sendWithFiles(text, files)` (attach and send
to the model); `data.choices: [{ id, label }]` draws choice buttons under a
message, and `data.upload: { label, message, accept }` draws an upload control
in the line: the file is attached and sent with `message` to the real model,
after `workflow.onUpload(files)` has run (the setup saves its draft there). A line the host also stored in the thread is not shown
twice when the conversation reloads. A workflow surface gets no tab questions.

Widgets are registered with `FirstMateGuidedSetup.registerWidget(id, { render(el,
{ step, options, selections, change, actions }) })`. `change(patch, summary)` merges a
selection patch and gives the plain summary the agent repeats in the person's
words (an empty summary posts nothing). `actions` is the step's title row, for a
control such as "Use all". `setTitle(text)` replaces the title in the top bar while the step shows something with a
name of its own (the Operations workflow publishes its current step's title through the workflow's `onStepTitle`, so a
phone shows "What are we working on?", not that over "What does this project need?"); an empty text restores the
step's title. On a phone the Operations workflow also puts its step numbers in one row along the bottom
(`phoneSteps: 'bottom'`) and folds its pinned proposal preview to a bar that opens and closes it, open by itself on
the review step (`preview.collapsible`). A widget declared `fill: true` gets the full sheet height
(the logo grid, supplier columns, the Operations workflow); a widget may switch it
by toggling `data-fill` on its step (the supplier step fills only once it has
columns). Other steps make the sheet as tall as they are and scroll with a fade at
the bottom past the cap. Do not size the sheet per guide. `hint()` says why Continue is disabled, as its tooltip.
Steps can branch: the player follows a step's fixed `next` itself, waits for the
server's answer only after a step with `branches`, remembers the way taken (Back
returns along it). The phone's back control (Android back, iOS swipe) is that
Back (FM-554): the sheet keeps one history entry per step behind the one on
screen plus one for its first step, through `Portal.navigation.steps()` (in
`navigation/portal-navigation.js`, the page's one owner of `window.history`;
the phone booking steps use it too). Entries are on the page's own URL, are
added only after a tap or key (Chrome skips entries added without one), never
re-apply the route, and come off when the sheet closes. Back on the first step
asks to skip, as the X does; with that question open it is Keep going; on the
finish it closes. Do not call `history.pushState` for steps yourself.
There is no step count or progress bar: a setup's length is not
known ahead ([setup steps](setup-steps.md) it requires are asked only while
unanswered), so the frame only goes on to the next step. The finished screen
is centred and waits for one of its two buttons: "Start generating materials"
(closes, hands off, and the outcome's `generate` makes the runtime press the
tab's Generate when no click was held) and "View the price book", which shows the
price book renderer (`FirstMatePricebook.mount`, as Materials settings mounts it,
read again first, with `itemFilter` keeping the items the setup returned in
`item_ids`) in the sheet, widened, with the agent still beside it. Closing the
finish generates nothing. Widgets: `roof-types` (a drawing and a name per
kind), `brand-cards` (logos only, numbered in the order picked),
`material-defaults` (the defaults on one page), `default-material` (one system
of the kinds picked), `supplier-columns`, `labor-assignees`. A step's `upload`
puts an upload control in one of its `say` lines; its `agent_note` is added to
the model's context on that step.

**Supplier columns** (`supplier-columns.js`, reusable). `window.FirstMateSupplierColumns.mount(el,
{ suppliers, items, onChange, onPriceSheet })` draws one thin column per supplier
(brand colour on top, an initials badge, what it carries with a cost each, a
Price sheet button), two at a time in a native horizontal scroller (thin
scrollbar, trackpad, shift-wheel, snapping to a column). An arrow on each side
scrolls one column and shows only while there is more that way; both follow
the scroll position, however it moved. `priceSheet({ supplier, assistant, before })` asks for a file and
sends it to the assistant (an instance, or the global one) naming the supplier
and its id, so the agent sets that supplier's costs with `suppliers.prices.update`.
It stores nothing itself; the Materials settings can mount both.

**Triggers in the browser.** `before_action` is a capture-phase click listener:
it holds the click, plays, and after `then` clicks the element again with a
bypass (found again by its selector if the page redrew it). A dismissed setup
also lets the click through. `tab_opened` listens for `fm:project-tab:opened`,
which `tab-guides.js` `opened()` dispatches in the frame that shows the tab;
route changes only refresh what is offered. `after_experience` is the `play` in
`then`. `workflow_opened` listens for `fm:doc-workflow:opened`, which `FMDocWorkflow.mount`
dispatches in its own frame with the document its host names (`document: { id, type }`; the
documents app passes the document's `document_type`). It plays once that workflow is laid out
and nothing covers it (checked with `elementFromPoint`), so the documents New dialog (z-index
2147483530, above the tour layer) closes first; a hidden host never starts it, and a play still
queued when the workflow goes away is dropped (`options.showing`). `panel_opened` and
`panel_closed` listen for `fm:project-panel:opened` and `fm:project-panel:closed`, which the
project window dispatches when the details tray opens or closes (`project-request/app.js`
`announceDetailsTray`) with `{ panel, covers, user, isOpen(), covering() }`. `panel_closed`
plays only on the person's close (`user`), and a play is dropped if the panel is open again
before it starts.

**A panel that covers the page holds the tab's tour.** On a phone the details tray is a
sheet over the whole window, so the tab under it is not what the person sees. While a
panel's `covering()` is true, a tab announced meanwhile is not armed, and a visit already
armed is suspended exactly as leaving it would (its timer and queued play cancelled, a tour
on screen ended quietly, so it plays again); when the panel closes, the visit is armed
again. What the close plays (its `panel_closed` experience) is asked for first, so the
tab's tour follows it in the queue.

**The agent navigator holds triggers while it drives.** `FirstMateGuides.defer()` (one hold for the whole page, on
the top window like the lock) makes every frame treat its tab as covered: a visit is not armed and one armed is
suspended (a tour on screen ends quietly), and a play started by a trigger (tab, panel, surface, `app_loaded`,
`before_action`, which lets the navigator's click through) is dropped. Plays asked for by name (a replay,
`require`, a setup from a button) are not held. `release({ quiet })` (quiet by default) leaves the visits shown at
that moment unarmed until the person announces another tab themselves. See [agent navigation](agent-navigation.md).

**A tour does not go on under a covering panel (GP-34).** The host also names the panel's
`element`, `closeControl()` and `close()`. When a covering panel opens over the target of
the step on screen (the window tour's first step points at the title, and tapping it
reopens the tray), the card points at the panel's close control instead, says to close it
to carry on (`gx_ui_held_title`, `gx_ui_held_body`) and holds. When the person closes it the
tour goes on with the next step; Next closes it for them first (`close()`, else a click on
the control). A step whose target is inside the panel (the tray's own tour) is not held. A
host that names no element is asked by hit test (the target's centre shows something else).

**Preload and instant tab tours.** As soon as a frame knows its project (the
first read, `fm:project-modal:hydrated`, or `FirstMateGuides.preload(projectId)`)
it reads the list once and keeps it in memory, per organization, person and
project (never browser storage). The list is the server's: only experiences this
person may see, with step eligibility applied, their progress, triggers and copy
overrides, for every tab. So when a tab is announced the runtime knows
synchronously whether a tour is still to play there. A tour (overlay) then
starts at once, with no `delay_ms` and no network wait: the scrim and its first
step are drawn in the frame of the announcement (a first step with a target
waits only for that target; the first targeted step of a tour gets the one
`wait_ms` wait, so a centred intro does not use it up). The server confirms in
the background: progress is read again and only then are `exposure` and `start`
sent; every event the tour sends waits for that answer and keeps its order. If
the server says the tour is no longer to play (finished in another tab, not
offered any more) or the route by then names another tab, it fades away and
nothing is recorded. A tour the tab change ended before the answer records
nothing either. A setup (modal, agentic) never draws before the server confirms
it, so it cannot flash: it uses the preload only to skip the list read, and
keeps its `delay_ms` and the progress read before it draws. A tour finished in
this frame is marked finished in the preload at once. Without a preload yet
(the window opened straight on a tab), the tab waits for the project's list and
then does the same.

**A tab's trigger plays only on its tab.** A visit is one stretch on one tab of
one project, from its `fm:project-tab:opened` until another tab or project is
announced, or a route change finds the host's `isActive()` false (another tab,
the window closed). A `tab_opened` trigger, and the `after_experience` play that
follows a setup, belong to the visit they were armed in (`onItsTab`): leaving
cancels the delay's timer, takes the play off the shared queue, and drops a play
still reading progress, which is asked again once the server answers. Every new
visit arms again, so a dropped trigger plays on the next real visit of its tab.
A tab's overlay tour that is playing when the tab changes ends quietly (status
`ended`: no `dismiss`, no `complete`, progress stays `started`), so it plays
again next time; this holds for a replay too. A tour already on the tab a
frame's first announcement names (a replay started before it) carries on. A setup (modal or agentic) covers
the page and writes for the organization, not the tab, so it carries on; only
the tour after it is held to the tab.

**A tour closed before it was used is not done yet** (GP-36). When a tab's tour
that its visit started (not a replay, not a `skip: "later"` trigger) is closed
before the person used it (no Next, Back or step skip of theirs), nothing is
recorded at once. The close counts, as `dismiss` with `after_skip: true`, only
once the person then does something on the tab: a tap or a key in that frame,
not on a guide, after which they are still on the tab 800 ms later. If they
leave first (another tab, the window closed, the page closed), nothing is
recorded, progress stays `started`, and the tab's next visit plays it again. A
panel over the tab meanwhile (the details tray) does not end the wait, and the
tour is not played again on that visit. Closing a tour after using it, or
finishing it, is recorded at once as before. This is all in the browser
(`holdSkip`); the server sees an ordinary `dismiss` or nothing.

**One experience at a time.** The portal and every project window (an iframe of
the portal) load this library, so the lock and queue live on the top window
(`__fmGuidedLock`): a second request waits, the same experience asked for again
is ignored, and every play re-reads progress from the server first, so nothing
finished replays. A frame that goes away holding the lock or waiting in the queue
(a project window closed in the middle of its tour: the frame is removed, so the
play never finishes) lets go of both, on its `pagehide` and whenever another
frame finds it closed (`releaseGone`); before GP-36 every later tour on the page
waited behind it for good (a preloaded tab tour re-reads it while it shows, and fades
away if it was finished). Events are sent in order in the background; nothing on screen
waits for them. In a setup, Next moves at once (only a step with `branches`
waits for the server) and a burst of presses within 250 ms counts once; in a
tour, only the first step with a target waits for it, later missing targets are
skipped at once, and a newer move cancels an older one. Back works at any time.
`tab-guides.js` no longer plays its own tutorials when this library is present.

## Announcements

"Something new is here, once." Kind `announcement`, trigger `app_loaded`, one step,
no action: an announcement is a definition played by this runtime, not a modal of
its own. `guided-announcement.js` draws a website billboard in a popup with a close
button. Close and the page's own button each finish it (`dismiss`, `complete`), in
the experience's server progress, so a popup's `scope` decides whether that is per
organization or per person; one that introduces a flag is always per person. A step's `options` name `billboard` and what the button
opens: `workflow` and `order_scope` (`fm:new-project-workflow`, which
`ExteriorOrder.prefer` answers for Roof or Full Exterior).

`app_loaded` runs once per page load in the top window, after the first list, and
not while staff act as a customer (`#impersonationBanner`), who would otherwise use
it up. An experience naming a flag as `introduces` is eligible only while that flag
is in the [introduced state](feature-flags.md#introducing-a-flag).

**Previewing.** `FirstMateGuides.preview(id)` (from the console, for example
`FirstMateGuides.preview('exteriors.introduction')`) plays one experience as this
person would see it the first time: `GET .../experiences/:id/preview` resolves it for
any signed-in person in the organization, with no progress and without its
eligibility (capabilities, permissions, conditions) or introduction checked; steps
keep their own eligibility. The player runs with a `track` that sends nothing, so a
preview records no event or progress and the real one still plays on its trigger.
Try It Now still opens the order, which checks access itself: an organization
without Exteriors can preview the popup but cannot order a Full Exterior.

**Billboards** (`guided-experiences/billboards.ts`). The website is another origin,
so a frame of it could not be reached to add a click handler. The app serves its own
copy at `GET /v1/guided-experiences/billboards/:id`: signed-in callers, listed ids
only, read from the website with a 60 second cache, with a `<base>` to the website
and a small script added. The element id is one constant per billboard
(`EXTERIORS_POPUP_TRY_BUTTON_ID`); the page may otherwise change freely. That copy
runs in a sandbox with an opaque origin (`Content-Security-Policy: sandbox`, and on
the frame), so whatever a page does, it has no cookies, storage or app access, and
the script's only way out is `postMessage`, which the runtime accepts only from that
frame's window. A consequence for the page: a font on the website needs
`Access-Control-Allow-Origin`, or the fallback font shows; images and stylesheets do
not.

Nothing shows, and nothing is used up, until the page has loaded and said so: an
unpublished billboard (404, on production) or one that does not answer in 8 seconds
leaves the announcement to play on a later load. On the development data environment
an unpublished page is replaced by a stand-in with the right button. If the page has
no element with the id, it still shows, with the platform's own Try It Now under it
and a console warning, so a renamed button cannot strand anyone.

## Assistant suggestions

The first three questions show inline above the composer, the replay ("Show me
the tutorial again", with its play icon) first, and a More chip at the end of
that row opens the rest with a height animation (Less folds them). No sideways
scrolling.


`platform-assistant.js` calls `FirstMateGuides.attachAssistant(drawer, { getContext,
ask })` when it builds. The strip of questions for the current tab sits just above
the composer in every assistant instance (the project's agent tray, the global
assistant) and follows tab changes. "Show me the tutorial again" is a `play`
question.

**Questions for the state shown.** Sets are `guided_tab_faqs` entries, chosen most
specific first: `<app>.<sub-tab>.<state>`, `<app>.<sub-tab>`, `<app>`. The sub-tab
and the state are what the open app gives `Portal.assistantContext` as `subtab`
and `suggest`, a short word for what is on screen (`draft`, `problems`); the
person never sees it. An app whose state changes while it stays open dispatches
`fm:assistant-context:updated` on the window and the strip looks again. While
the next set loads the app's last one stays, so nothing blinks. A state without
a set falls back, so write one only where the questions differ. Payroll is the
example ([Payroll app](payroll-app.md#the-assistant)).

**Questions that depend on what is there (GP-748).** Two optional conditions on a question, both the one condition
contract (`work/conditions.ts`):

- `when` is what is **open on the screen**, decided in the page and looked at again on `fm:assistant-context:updated`
  or a route change. Its fields are the open app's own values (`Portal.assistantContext`'s `detail`), flat, beside
  `app`, `tab`, `subtab` and `surface`: `{ "conversation_channel": ["sms", "email"] }`, or `{ "conversation_id": "" }`
  for nothing open. Any app can use it for what it tells the assistant; the same questions are never drawn again.
- `eligibility` is what the organization **has and the person may do**, decided on the server like a step's:
  `capabilities`, `permissions`, and a `when` over the chooser's facts or facts an app registers with
  `registerGuidedFacts(name, read)` (`sources.ts`). `comms` gives `texts`, `calls`, `email`, `chat` and `calling`, each
  `off`, `ready` or what is left to do (`setup`, `pending`, `attention`); `storms` gives counts of storms and what they hit ([weather](weather.md)). Such
  facts are read only when a question on the tab names them. The page never receives `eligibility`.

An entry holds up to 40 questions; at most 8 may be without a `when`, and at most 8 show at once. Where a sub-tab's set
has nothing that fits, its app's set is tried.

## Checklists: setup and tour

Library entries `guided_experience/checklists.setup`, `checklists.punchlist_tutorial`, `checklists.tab_tutorial` and `guided_tab_faqs/project.checklists`:

- `checklists.setup` (modal, organization, replayable): the first time someone who manages projects opens a
  project's Checklists tab. It `requires` `company.type`, so an organization that has not said what kind of company
  it is answers that first. Until it has run, a project gets no checklists at all where the organization has
  Checklists (`checklists.initializeFromScope.v1` skips with `checklists_setup_pending`): nobody has chosen them yet
  (FM-600). Its steps are one module (`guided-experiences/checklists-setup.js`) in three modes. `use_cases` picks
  the checklists to start with: crew safety (signature required), work completion and, last, a customer punch list
  (the customer ticks items off in their portal), which starts unpicked (`selected: false`) and empty. What each
  says is the step's options; the `roofing` variant (chosen when `organization.industry_sets` contains `roofing_exteriors`)
  has roofing items. Then one `edit_<use case>` page per picked checklist (branches on
  `selections.checklist_use_cases`), titled "Here's your … checklist": the default checklist as it will be, to change
  by typing or by dictating, with how to dictate on the first one. Dictating asks `/checklists/voice` in mode
  `draft` what to add and writes nothing. After the last picked checklist the setup finishes (`$finish`; the
  `review` page that showed them side by side was taken out in GP-275). Completion: `checklists.setup.apply` (`workforce/checklists-setup.ts`) saves them as the
  organization's default checklists and adds them to that project once each (source key `setup:<use case>`, which
  the Checklists app marks with a quiet Default tag, `data-fmcl-default`), then plays the punch list tour and the
  tour. Playing it again changes only its own picks. **Checklist settings** (the gear on the Checklists tab,
  `checklistView=settings`, GP-1, GP-72) edit the same defaults afterwards: the defaults listed on the left and the
  open one edited on the right like a project checklist with nothing to tick (title, items, sign-off, customer
  access; `update`), a new one (`create`), making one of the project's checklists a default, or removing one
  (`workforce/checklist-defaults.ts`; provider `checklist-defaults.settings`, action `checklists.defaults.save`).
  The stages each default is added in, per pipeline (scope template, `"all"` or stage ids), are saved by the same
  action and belong to the Automations Hub (`portal.automations_hub`, a placeholder for now), which the page's "See
  Advanced Controls" opens; a new default is on for all stages of every pipeline someone set up. A
  pipeline nobody set up adds every default when a scope starts, as before; a set-up one adds its all-stages lists
  and the starting stage's at scope start and each stage's when the project reaches it
  (`checklists.addStageDefaults.v1`, default organization rules `platform_checklists_stage_defaults` on
  `work.node.started` and `platform_checklists_stage_defaults_manual` on `work.plan.stage_manually_set`). Lists are
  added once per project, a deleted one is not added again, and nothing is taken off when a project moves on.
- `checklists.punchlist_tutorial` (overlay, person, replayable, needs `platform.customer_portal`): no `tab`, so it
  carries on across tab changes. It points at a checklist shared with the customer
  (`[data-fmcl-customer-shared=true]`), has them press the Customer Portal tab, shows the link card, and has them
  press Checklists to come back. Every step's target needs that shared list (or the portal tab it opened), so
  where the punch list was not picked it shows nothing and the Checklists tour follows.
- `checklists.tab_tutorial` (overlay, person, replayable): that new projects start with the default checklists and
  how the tag marks them, the lists, who completes them and the signature option,
  adding an item, comments, changing a list by voice, the document button and Send to crew app (each only where its
  capability is on), and last a step that waits for the person to press New from Audio and ramble about a checklist
  (or skip). It plays after the setup, or on the tab once the organization has finished it.

## Materials: the first use

Library entries `guided_experience/materials.*` and `operations.*`, with the tab questions in `guided_tab_faqs/*`:

- `materials.pricebook_setup.roofing` (agentic, organization). Eligible to
  people with `manage_company_settings` and `manage_projects` where
  `platform.materials` is on and the organization is roofing or has not said.
  Triggers: the first time they open the Materials tab (report or not, saved or
  draft: on a draft it plays as a modal, since there is no project conversation,
  and its write is organization-level, so nothing saves the project), and the
  Generate buttons for anyone the first view missed. Variants: `agentic` (assistant on),
  `agentic_express` (weight 0, no labor step), `modal` (assistant off).
  Steps: roof types ("What kinds of roofs do you install?", nine kinds, PVC apart
  from TPO), then a branch decided on the server. With shingle: manufacturers
  ("What roofing manufacturers do you use?", in the order picked) and the defaults
  ("Set your default materials", skippable). Without: the default material ("What's
  your default roofing material?", one of the systems of the kinds picked). Both
  then go to suppliers (who provides your materials, where costs are set per
  supplier) and labor (who does your labor; optional, and only where groups of
  users and outside companies are on). Completion: `pricebook.setup.apply` with
  `trade: roofing`, then the finish's two buttons, hand-off, the held (or
  requested) Generate, and the tour.
- `materials.tab_tutorial` (overlay, person, replayable): after the setup, or on
  first opening the tab once the organization has finished the setup (or straight
  away for someone not asked to set it up: `person.eligible`). Operations is visible on every project, including before measurements and on
  drafts; the tutorial never gates tab visibility.
- FAQs for Materials, Photos, Docs, Reports, Customer Portal and Overview.

**Price book setup** (`pricebook/setups/roofing.ts`). Products, rules, regions and
the kinds of roof (`roof_types`, each naming its component systems) come from
the config library entry `pricebook_setup/roofing.catalog` (the research catalog,
read in its own schema); the setup's default tables (featured brands, brand looks,
default slots, ice coverage choices, categories) are `pricebook_setup/roofing.settings`.
All of it is edited on dev as [config library](config-library.md) data, not in
code. Every manufacturer in the catalog is offered,
the four most installed first; a manufacturer's `logo` (a path under
`public/images/brands/roofing/`, checked by `logoPath`) shows in a common box on its
card, and the wordmark shows when there is none or it fails to load.

**With shingle**, every product of every picked manufacturer is written (all lines
and accessories, so it is searchable), with the common items and, when included,
labor and service lines. The defaults (`defaults`) are what generation uses when
no document has said otherwise, each a product from a dropdown:

- shingle: the first picked brand's flagship (`setup_flagship` in the catalog);
- underlayment, ice and water, ridge vent, intake vent, box vents: the first
  picked brand that makes one, its `setup_default` accessory else its first
  (another picked brand fills a gap, then a generic item); pipe boot: the generic
  lead boot first (`default_slots`, `slotDefault`);
- how far ice and water runs (`ice_coverage`): 18 in at eaves and rakes plus
  valleys (default), 36 in or 72 in at the eaves plus valleys, 36 in at the eaves
  only, valleys only, or none. The measurement rule counts 3 ft courses (half a
  course along eaves and rakes at 18 in, one down each valley); the price book
  formula the same widths in square feet, plus the 2/12 to 4/12 squares;
- the low-slope system: TPO unless they install other membranes and not TPO,
  from the first picked brand that makes one, else the generic membrane from
  the roof-type components; modified bitumen is a base and a cap sheet from the
  same company (`low_slope_cap` labelled membrane or cap sheet, `low_slope_base`
  off for a single ply). "None" switches both off;
- starter, drip edge and hip and ridge need no question: they follow the shingle's
  manufacturer as before, and the coloured starter is the starter rule's
  `alternatives` entry when the shingle has `reveals_starter`.

The step asks no waste or formulas. Pipe boots and box vents are counted on the
roof, which no dictionary measurement holds, so their default is recorded on the
item (`metadata.default_for`) and entered by hand on each job; intake vents run
along the eaves (`intake_vent` rule, added beside the ridge vent). Each quantity
formula comes from the research rule's `pricebook_formula`, uses dictionary keys
only and is divided by that product's own coverage (an Owens Corning bundle
covers 32.8 sq ft; a WeatherWatch roll 2 squares).

**Without shingle** there is no manufacturer catalog. The roof-type components
(`pricebook_setup/roofing.components`, `status:
provisional`: per system, components with a group, `standard`, dictionary `terms`,
`waste_percent`, a unit and its coverage, or `entered_by_hand`) are written as
price book items (`rtc-<system>-<key>`, cost 0 until a price sheet sets it) for
every system of every kind picked, standard or not, so they are searchable. The
default material's standard, measured components become its measurement-default
rules (`<system>_<key>`, the same rule model as shingles); the other rules stay,
switched off, and a later shingle setup starts from the industry rules again.
Components of the other kinds picked with shingle are written as items only.
Every step carries the whole options object; that is a known cost in the
[optimization backlog](../optimization-backlog.md#the-price-book-setup-sends-its-options-once-per-step).

Both are written through their own writers (`saveOrganizationCatalog`,
`saveMeasurementDefaults`). Prices are costs: research cost x the region's
material multiplier (labor uses the labor multiplier). A material's cost comes
from the supplier columns (`supplierItemCosts`): a cost typed in a supplier's
column (the first chosen supplier that carries the item), else the price seen
at that supplier, else the typical cost. The
setup writes no markup: it sets `internal_cost` (what the company pays) and
`unit_price` to the same cost; selling prices and margins belong to documents and
pricing settings. A cost a price sheet set (`metadata.price_source: price_sheet`)
is kept when the setup is finished again.

**Price sheets.** The suppliers step offers an upload in the agent's line
("If you have a price sheet from your supplier…"). Before the file goes to the
model, the setup saves what is chosen so far through the completion action (the
draft), so the agent finds the items. The agent reads them with
`pricebook.prices.list` and applies a checked list with `pricebook.prices.update`
(costs, never a markup; it asks before an uncertain match). Lines that match
nothing (usual for metal, tile, slate and flat roofs) are added, once the person
agrees, with `pricebook.items.add` (merged by name with an item already there,
`metadata.added_from: price_sheet`, entered by hand until a rule names them), and
the apply's `item_ids` include them. A sheet that names a supplier also sets that
supplier's costs (`suppliers.prices.update`).

**Suppliers.** With shingle, the suppliers step offers the researched suppliers in
`pricebook_setup/roofing.suppliers` (which manufacturers each
stocks, `full_range` or `retail_core`, a brand colour, observed prices from
`material_library/roofing`)
as pills, and any typed supplier as a tag. A researched supplier starts with the
picked brands' products it stocks (a big-box store only default lines and
plain accessories); a typed one starts empty. Without shingle nothing is
suggested: suppliers are typed, and each column keeps its own price sheet upload,
as that is how their items arrive. On finish each supplier is saved
through `suppliers.supplier.save`, invoked as the person, merged by name with a
supplier already saved: of the setup's items it carries the ticked ones; prices
are a typed cost, else one already saved (a price sheet), else the observed
price. A supplier's price sheet goes to the agent with the supplier's id, which
sets its costs with `suppliers.prices.update`. No supplier logos ship (they need
each company's permission). Another
trade plugs in with a `TradeSetup` in `pricebook/setups/index.ts` and its own
experience definition.

**Who does your labor** (`labor/labor-setup.ts`, widget `labor-assignees`, source
`labor.setup`). Labor is installed by a group of users (employees) or an outside
company (a subcontractor). The step shows the organization's groups and outside
companies (suppliers are not) as cards in two columns, and adds new ones by name
as either kind; what each kind is called comes from the terminology system
(`workforce.resource_group_singular`, `workforce.organization_connection_singular`).
A card sets the type (a group's one type, a company's type) and how it is paid for
roofing: a piece rate on a roofing measurement (per square by default), hourly, or
per job. That is saved as a one-line pay sheet through `pay-sheets.sheet.save`
([pay sheets](pay-sheets.md)); a sheet with more than one line or another way of
paying is shown as such and left to People. Each card's **Pay sheet** button sends
that party's rate card to the agent, after the draft adds them, naming their
assignee key; the agent writes their pay sheet (`pay-sheets.try`, then
`pay-sheets.sheet.save`) and never works out pay. On finish the setup invokes
`labor.setup.apply` as the person: new groups and companies through the writers
People uses (`createResourceGroup`, `createOrganizationConnection`), a changed type
through `assignees.profile.set`, pay through `pay-sheets.sheet.save`. It needs
`manage_company_settings`, `platform.materials` and `apps.crew`. Pay rules (what a
payee is paid for committed work, payroll) are not set here.

The step has its own `eligibility` (a step-level capabilities and permissions
list, checked like an experience's): `apps.crew`, `platform.people_access`,
`platform.expanded_access`, `platform.materials` and `manage_company_settings`.
A person without them plays the setup without it, and labor stays plain lines.

**The Labor column.** Skipping the step saves `shown: with_assignees` on the
Labor resource type (`materials.resource-type.update`, as the person). With that
setting the column, and the labor lists a scope generates, wait until there is
someone to do labor: an active group, an active outside company that is not only
a supplier, or anyone with a pay sheet; or while any labor list exists, so no work
is hidden (`laborColumnShown` in `materials/resource-types.ts`). Adding a group,
a subcontractor or a pay sheet brings it back with nothing else saved. With
nothing saved, or `shown: always` (turning it on by hand), it shows as it always
has; where `apps.crew` is off it always shows. The setting is data on the
organization's Labor type, never a configuration check.


## Tab tours: Photos, Docs, Reports, Customer Portal, Finance

One overlay tour per tab, each its own `guided_experience` entry:
`photos.tab_tutorial` (`project.photos`, `platform.project_photos`),
`docs.tab_tutorial` (`project.docs`, `platform.documents`),
`reports.tab_tutorial` (`project.measurements`, `apps.firstmeasure`) and
`customer_portal.tab_tutorial` (`project.customer_portal`,
`platform.customer_portal`). **The Reports tour is off for now** (Jack, Nov 2):
its entry and its replay question were removed from the library, so it is in no
snapshot; revert `reports.tab_tutorial` to revision 1 and
`guided_tab_faqs/project.measurements` to revision 1 on dev, export, and un-skip
its browser tests to bring it back. Each is per person and replayable, plays on the
first `tab_opened` of its tab wherever the tab's capability is on, and has an
intro, its steps on the tab's own hooks (a step whose control is not on the
page, such as a report's model before it is ready, is skipped) and an outro
pointing at "Show me the tutorial again". That replay question is one of the
tab's questions in its `guided_tab_faqs` entry (at most eight). A step on a feature the organization can
switch off names its capability in its `eligibility`, so it is never sent where
the feature is off rather than relying on the control being missing: Reports'
Summary (`firstmeasure.measurement_report_summary`) and Support
(`firstmeasure.report_followup`), the portal's customer options
(`scheduling.customer_rescheduling|customer_portal.guest_links`) and the photos
the customer sees (`platform.customer_portal_media`). Photos (revision 2) is
basic: upload or take photos, open one, and the cover photo (set from the viewer's "Set as cover photo"; its tile
shows a Cover pill, `[data-project-cover-current]`). Docs: measurement reports land in the tab, the Shown filter,
Upload, and New, whose dialog starts proposals, contracts, change orders, invoices and work orders. The tour points
at New and names those types rather than stepping inside the New dialog: the documents modal
(`.fmdx-modal-back`, z-index 2147483530) sits above the tour's scrim and card (2147483300/2147483400), so a step
there would be hidden behind it. Finance (`money.tab_tutorial`, `project.money`, `platform.money`, GP-40): the
totals, the ledger, the actions (the + menu on a phone), then, for someone who
may set payments up (`manage_company_settings`) and only while they are not set
up (its targets are the Setup pill and the + button's warning, drawn only then),
a step whose Set up payments button starts the Money app setup; Skip step leaves
it to the pill and the warning. `tests/guided-tab-tours.test.ts` checks the data and
that every target's hooks are in the tab's source;
`tests/guided-tab-tours-browser.test.ts` plays each tour against the real
service.

## Project window tours: the details tray, then the window

Two short per-person overlay tours, phone only (`covering: true`), both config library
entries with their copy, no tab: `project.details_tutorial` plays the first time the
details tray opens as a sheet (`panel_opened`, a new project opens it): the customer,
the address, measurements, and last the tray's close arrows, which the person presses
(`advance: click`). Their first close of the sheet plays `project.window_tutorial`
(`panel_closed`): the title and its arrows reopen the tray, the tabs along the top, and the
buttons along the bottom (notes, to-dos, activity, the agent), named together rather than
one by one. A skipped tray tour leaves the window tour waiting for that first close. The
tab's own tour (Photos on a new project) waits under the tray and plays after them. On a
phone a tour card sits along the top when its target is in the lower half of the screen,
so it never covers the bottom buttons it points at.

On a desktop the tray is the window's left column, not a sheet, and has its own tour (GP-88):
`project.column_tutorial` (`panel_opened`, `covering: false`) plays the first time the column opens: the
column, the customer, the address, measurements, the project's name that hides and shows the column, the tabs and
the trays at the top right. The window announces its first tab a moment before the column, so a tab's tour waits
(at most 1 s, `WINDOW_TOUR_WAIT_MS`) while such a tour is still to play, then queues behind it: on a new project
the column tour plays first and hands off to the Photos tour. A frame whose tray covers the page (a phone), or that
waited once for a column that did not open, does not wait again.

## Surfaces: tours tied to what the page shows (GP-204)

A click can change what a tab shows without any tab, project or panel changing: Order measurement report turns the
project window's Overview into the report order. Before, the window's column tour stayed up over it, explaining a page
that was gone. Nothing per tour handles this; the runtime ties every tour to the **surface** it explains and acts when
the surface showing is not the tour's.

- **The host names the surface.** `fm:surface:opened` with `{ surface, isOpen() }` when the frame shows one, and
  `fm:surface:closed` with `{ surface }` when it goes; with none open the frame shows its tab or window itself (surface
  `''`). `project-request/app.js` (`announceSurface`, run with every workflow render, tab change and window show/hide)
  names the report order `project.report_order`, or `project.report_order_phone` in the phone's paged order, while the
  Overview tab shows an order not yet placed. Another host names its own surfaces the same way; there is no list.
- **A tour's surface** is its `surface_opened` trigger's surface, else its tab or window itself. A tour that plays where
  its surface is not showing is out of context:
  - one playing when another surface opens, or when its own closes, **pauses** at its step: the `pause` event keeps the
    step in progress (`place: { step, paused: true }`, the place GP-203 keeps for setups) and the tour carries on from
    that step when its surface shows again, in this page, or, the page gone, the next time its trigger plays it (that
    `start` uses the place up);
  - the opened surface's own tour, if there is one still to play (`surface_opened`), plays in its place: the hand-off;
  - with none, nothing plays there. That is the default: a surface nobody wrote a tour for ends the tour on screen
    until the person is back.
  - A tour its trigger starts while another surface shows (the column tour on a window that opens straight into the
    report order, New › Report) waits for its own surface the same way. While a surface shows, the tab's own triggers
    wait as they do under a covering panel. Replays and tours played by name follow the person wherever they started.
- **Without a host.** The overlay notices it by itself: a click of the person's that is not the step's (it can only land
  inside a lit target) after which none of the step's targets is on the page once it settles (1.5 s) pauses the tour
  at that step (`pause` with `reason: lost`). A target the page only draws anew comes back within that time and the
  tour stays; a target that goes without a click still leaves the step as a centred card, as before.

**The first instance: ordering a report.** `project.report_order_tutorial` (overlay, person, replayable, a config
library entry with its copy, `gx_rot_*`) plays the first time the report order shows on a desktop (`surface_opened`
`project.report_order`): the address, the kind of property and what to measure (a step with cases: the type picker, the
Roof/Full Exterior choice, or the chosen pills), a pin on every building, then the box to tick and ordering. Pressing
Order measurement report during the column tour pauses that tour at Measurements and plays this one; when the order
goes (placed, or the person leaves it) the column tour carries on from Measurements. The phone's paged order has no
tour yet: there a tour on screen simply goes until the order closes.

Tests: `tests/guided-experiences-browser.test.mjs` (the hand-off and carrying on, a surface with no tour, a window tour
started over a surface, the off-script click), `tests/guided-experiences.test.ts` (`pause`, the trigger schema).

## Schedule: the delivery tour

`project_schedule.delivery_tutorial` (overlay, person, replayable, phone only) shows how a
delivery is scheduled from the project Schedule tab: deliveries sit under their job in the
strip above the calendar, a job or delivery is dragged down onto a day (the job, while it is
not on the calendar, brings its deliveries), or tapped and then a day held. Its trigger is
`manual`: no data trigger knows that a delivery is on screen, so the Schedule panel
(`project-schedule/panel.js`, `offerScheduleDeliveryTour`) asks `FirstMateGuides.play` once
per page, on a touch screen under 720px, when the strip shows a delivery under a job. The
runtime keeps who has seen it. Its targets are the strip's `r-schedule-waiting-family` and
`data-schedule-waiting-kind` hooks; `tests/scheduling-ui-contract.test.mjs` checks the panel
still draws each one.

## Agents can press the buttons

`pricebook.setup.apply` (organization, `manage_company_settings`) and
`materials.project.generate` (project, `manage_projects`, `platform.materials`)
are published actions, so an agent asked to "generate the materials list" calls
the same service the button does (defaults generation, then lists rebuilt from
the scope).

Materials tab audit (October 24), button to published action:

| Tab action | Published action |
|---|---|
| Generate / regenerate materials | `materials.project.generate` (new) |
| Generate a signed document's set | `materials.calculus.command` evaluate + apply |
| Calculus sets: create, amend lines, configure, retire, order, delivery, receive | `materials.calculus.command` |
| Purchase order, shopping list | `materials.purchase_order.write`, `materials.shopping_list.create` |
| Resource-type columns | `materials.resource-type.*` |
| Labor list from a pay sheet | `labor.list.generate` |
| Requirements, manual scope | `work-requirements.manual.save` |
| Pay out, reopen, close out | `labor.list.finalize`, `labor.list.reopen`, `project-closeout.*` |
| Set up the price book | `pricebook.setup.apply` (new) |
| Apply a supplier price sheet to the price book | `pricebook.prices.list`, `pricebook.prices.update` (new) |
| Add a price sheet's items the price book does not have | `pricebook.items.add` (new) |
| Set a supplier's costs from its price sheet | `suppliers.prices.update` (new) |
| Older (non-calculus) lists: add list, rename, delete, add or edit lines, mark ordered, mark delivered | missing: plain routes in `materials/api.ts` |
| Email a supplier order, share a shopping list, PO PDF, schedule a list's delivery, work order document, labor preview/compare | missing |

## Authoring

1. Write the experience as a `guided_experience` library entry on dev (the dev
   console's library editor, or `PUT /v1/config-library/entries/guided_experience/<id>`
   with an access key); it plays on the next read everywhere on dev and reaches
   production with the next snapshot. No code, no rollout. Tab questions are a
   `guided_tab_faqs` entry, setup steps a `setup_step` entry.
2. Copy: new `gx_…` keys for every text.
3. Overlay targets: stable attributes (`data-…`), never generated classes. A step
   whose target is missing is skipped, so a tour survives a hidden button; a step
   about a feature that can be switched off also names its capability in the
   step's `eligibility`.
4. Setups: a widget per step; data from a guided source (`sources.ts`, code, the
   one part of a setup that is not data); what is written is a published action
   named in `completion.action`.
5. Pick eligibility (capabilities and permissions, not configurations) and
   triggers; add a variant for anything that should differ by context.
6. Tests: `tests/guided-experiences.test.ts` (engine),
   `tests/pricebook-roofing-setup.test.ts` (the roofing setup) and
   `tests/guided-experiences-browser.test.mjs` (overlay, setup, hand-off, FAQs,
   replay, phone width) and `tests/guided-experiences-flow-browser.test.mjs`
   (portal plus project frame: one experience at a time, fast Next and Back,
   close mid-tour, reopen, reload, switch projects, the tray's lines once, dev
   editing) and `tests/guided-setup-back-gesture-browser.test.mjs` (the phone's
   back control through a setup) and `tests/guided-experiences-dev.test.ts` (dev gating, copy in the
   library, history, revert, reset), and `tests/config-library-guided-kinds.test.ts`
   (the kinds' checks). Set `GX_SHOTS=<dir>` to save screenshots.

## Editing a setup live

Status: built 2026-11-23. Development (dev.1m8.ai) only; production has no live layer.

A setup is changed while someone has it open, on any device, and the change appears in that open setup, at the step
they are on, without a refresh. Most changes take seconds to write and a second to land. Nothing goes through the dev
push router until the work is done.

**What a setup is made of.** Each part goes live through its own instant channel:

| Part | Where it lives | How a change gets to the open setup |
|---|---|---|
| Steps, their order and prerequisites, options, copy, which module a step runs | config library: `guided_experience`, `setup_step`, `guided_copy` entries | `tools/config-library/cli.mjs put`, then `hot-edit.mjs done`: the setup reads its definition again and redraws the step it is on |
| A step's screens and their CSS | one ES module per setup under `public/libraries/guided-experiences/` (or `public/libraries/setup-steps/`), listed once in `FLOW_MODULES` in `libraries/flows/blocks/module.js` (the `module` block), or named by a step's `module` path | save it with `live-sync.mjs` running: the player imports the new copy and redraws the step in place (`__fmHotHandlers` in `live-assets.js`); a change to only the module's CSS text is swapped without even a redraw |
| What a step saves or reads (published actions and providers in `public/v1/**`) | server code | the platform lane (`submit.mjs`); rarely needed for a visual change |

A setup is one module and its data, never its own widget, loader, `?v=` import line or inline code in
`guided-setup.js`. Add a setup to `FLOW_MODULES` (or give its step `widget: 'module'` and a `module` path), and its id
to `FLOW_MODULE_IDS` in `v1/flows/blocks/module.ts`. A module's pages are steps of their own (flows phase 2): it draws
no Back or Continue; the sheet's footer is its navigation (`commit()`, `nav()` below). Every
setup module, whichever page or app it plays on, uses the same contract:

- **A page is a step** (flows phase 2): its Back and Continue are the setup sheet's footer, never a row of its own. A
  page that must do something before the setup moves on returns `commit()` (it may return a promise; `false` or a
  throw stays on the step, the page saying why), and `nav()` may name the primary (`{ next: copy }`) or say there is
  nothing to go back to (`{ back: false }`). A step whose primary is not Continue says so in data too (`next_label`),
  so the footer is right before the module loads. A module that plays several pages as steps is mounted per step with
  its widget id (`mountWidget(id, el, ctx)`) and carries what was chosen between them itself (by the run's
  `selections` object) and in `ctx.place`. A page with nothing to ask now exports `applies(id, ctx, direction)` false
  and the run passes it; a page with a second answer beside its primary ("Not now") returns `nav().skip` and `skip()`
  ([flows](flows.md), "Steps that do not apply"). A step asked once per row of a published read (one per chosen kind
  of appointment) has `each`, and its code reads `ctx.item`; a step asked only while the selections say so has `when`
  (the one condition contract, decided on the server with branches) ([flows](flows.md), "Repeated steps and step
  conditions").
- **`ctx.place.keep(() => ({ page, ... }))`**, called once in `mount`: a getter of a JSON-safe snapshot of where the
  setup is. `page` names the page (`'kind:1'`, `'units'`, `'workflow:2'`); anything else is what the setup needs to
  draw that page again (answers being typed, rows added, a flow it opened such as carrier registration). The player
  calls it when a live edit redraws the step, when an issue is filed from the dev tray (`FirstMateGuidedSetup.where()`
  returns `{ experience, step, page }`), and to save it: with each step view and, as a `place` event, a moment after
  the step's content changes or the person types, and when the page goes away (GP-203). The server keeps it with the
  progress (`progress.place`, its step named, never part of the selections, at most 4 KB of plain values) and forgets
  it when the setup is finished or dismissed or a new step shows.
- **`ctx.place.restored`**: that snapshot, after a live redraw, and when the setup is reopened after a reload on the
  step it was saved for (not on a replay or a start asked for); null otherwise. A module with pages of its own reads
  it once its data has loaded and opens on that page with that state; anything that decided where it opened (an
  Overview button's channel) must be in the snapshot, because a reload does not ask again. A one-page step needs
  nothing: its answers are the player's selections, which progress keeps.
- **`ctx.mountStep(el, path, context)`**: mounts another step module inside this one (the workforce setup's "who does
  the work" page is the company profile step) through the same loader, so a live edit to it redraws too. Give the
  inner step `place: null` so the outer setup keeps the place.

Every setup is on it: the scheduling (appointments), communications, equipment, workforce, salesperson, Operations,
document, checklist, Automations Hub and price book setups and the shared setup steps. Operations' workflow keeps its
step on the server, so a redraw reopens there; its place only names it. `tests/setup-modules-contract.test.mjs`
fails any setup module that does not keep its place, any page module that does not restore it, and any setup drawn
outside the one loader. A change to a file a step module imports (a shared helper such as `texting-setup.js`) cannot
be swapped into the running module: the live layer offers the usual refresh pill for it. Keep a setup's visual code
in its own module.

**The working spinner.** Before changing a setup, the agent says so:

```bash
node tools/live-layer/hot-edit.mjs start appointments.setup/kinds --note "Bigger kind tiles" --issue GP-160
# ... save the module / CSS (live-sync running) and the config library entries ...
node tools/live-layer/hot-edit.mjs done appointments.setup
```

`start` writes a signal file, `libraries/hot-edits/<experience id>.json`, on the live layer; every open dev page that
shows that setup draws a small "Changing…" spinner beside its X within about a second (the note is its tooltip).
Module saves land in place while it spins. `done` takes the signal off: the spinner goes, the definition is read
again, the step redraws and a green "Updated" shows for a moment. Pages ignore a signal older than 15 minutes, so a
forgotten `done` never leaves a spinner for good. Signals share one owner on the layer (any agent may start or end
one) and the router never bakes them into a release (`router/live.mjs`). `hot-edit.mjs list` shows what is being
edited.

**From the phone.** The dev tray (a shake in the FirstMate app) opens above any setup, including one that opened a
modal `<dialog>`: the tray is a top-layer dialog of its own. An issue filed while a setup is open carries
``Setup: `<experience id>/<step id>` `` in its description. The Tracker router starts the spinner in that setup as soon
as it picks the issue up, before triage, so the person sees within seconds that the change is under way; the worker
then makes the change on the live layer and the config library, says `done`, and submits the module once so the
next release carries it. Visual setup changes never wait for a platform release or a test run.

## Development: reset, replay and editing copy

Development data environment only (`env.dataEnvironment === "development"`, never
production): `guided-experiences/dev.ts`. Who: a platform administrator (an active
internal admin, as session replay decides) or the development tools audience (a
settings manager in a sandbox test organization, as the [dev console](dev-console.md)). Every
route refuses elsewhere with 404, whoever asks.

- **Reset** (`POST …/organizations/:org/dev/reset { experience_id, scope: me |
  organization }`): clears progress (which also brings back a reveal), the
  exposure that counted it, and its scripted lines in conversations (`line_key`
  prefix), so it plays as new. The price book a setup wrote stays. **Replay**
  plays a tour again; **Restart** resets a setup for me and plays it from step 1.
- **Copy** (`PUT /dev/copy`, `GET /dev/copy/history?key=`, `POST /dev/copy/revert`):
  every piece of copy rendered through `copyHtml` carries its language key; for a
  development editor it is plain-text `contenteditable` and saves 700 ms after
  typing (or on leaving the field). A save is a new [config library](config-library.md)
  revision of every entry that holds the copy's `gx_` key (the experience, a tab's
  questions, a setup step; the experience, step and field where it was edited go in
  the revision's note): the `{ key, text }` with that key gets the new text, for
  everyone on their next load. A string the guided browser libraries draw themselves
  (`L('gx_ui_back', 'Back')`) is a `guided_copy` entry keyed by it, sent as
  `copy_overrides`. History is that entry's revisions where the key's text changed,
  with author and time; revert saves an earlier revision's text as a new revision,
  and revision 0 is the first text the library had (for a library string, its
  built-in text). Markup is refused, everything is shown as text. Scripted agent
  lines are editable in the assistant too (their message carries `copy_key`); lines
  already stored in a conversation keep the text they were written with. Copy
  overrides saved before copy was library data are moved into it once, at startup
  on dev (`importLegacyCopyOverrides`).
- **Languages:** the library holds English. In English it is shown over a catalog
  entry for the key, when there is one; other languages keep their translation.
  Production reads the library snapshot, so an edit reaches it with the next
  snapshot in a release; there is no export to code.
- **Seeing it:** the tools are the Guided experiences section of the
  [dev console](dev-console.md), drawn by `FirstMateGuides.devPanel`: "Editing copy"
  (off until the editor turns it on, remembered per browser; then editable copy has a
  dashed outline), the last field's history and each experience's Replay or Restart,
  Reset me and Reset org. They act on the open project frame. Everything is
  `data-fmr-ignore`.

## Operations setup

`operations.setup` plays in the shared guide runtime over Operations. It offers a
proposal or a quick scope of work; both use `FMDocWorkflow`, native document
templates and retained instances. Both select roofing, gutters and/or siding,
capture measurements and review scope lines. The quick path hides the document
preview and has no payment or signing step. The proposal keeps its ordinary
preview, payment terms and customer lifecycle. Completion publishes an explicit
internal planning scope; it does not claim customer acceptance. The hub requires
that retained artifact before allowing materials generation.

**The proposal setup** (GP-221) is one flow wherever a first proposal is made: the document setup
(`documents.setup`) played at `proposal_kinds` with `document_kind: proposal` (which kinds of proposals,
how they are presented, prices, style, wording). `guided-experiences/proposal-setup.js` is the one place
that says so: `playProposalSetup(play)` plays it, `proposalsSetUp(templates)` says whether the organization
has a proposal of its own (the setup's, or one it made or edited; library copies and uploads do not count)
and `proposalSetupNeeded` adds that the person may play it. The Docs tab's New document plays it before a
first proposal; Operations' "Create a proposal" branches to the step `proposal_setup` (widget
`operations-proposal-setup`, in `operations.setup` and `operations.proposal.setup`), which plays it in the
sheet's place while proposals are not set up and then goes on to the proposal, and the hub's Proposals card
plays it too. Change the questions in `documents.setup` and every entry point asks the new ones. Back out of
its first question returns to the choice; closed unfinished, the step offers it again. Tests:
`tests/operations-setup-browser.test.mjs` and `tests/document-create-picker-browser.test.mjs`.

**The proposal tutorial** (`documents.proposal_tutorial`: overlay, per person, replayable,
`platform.documents`) is one tour over any proposal's document workflow: the step list, the work
picker, the live preview and Next, by the workflow's own hooks (`[data-fmdw-root] …`). The
proposal path (in `operations.setup` and in the hub's `operations.proposal.setup`) plays it as a
sub-guide over its workflow (`runGuide`, the scope path plays `operations.workflow_tutorial`); the
Docs tab plays it with its `workflow_opened` trigger (`document_type: proposal`) the first time a
proposal workflow opens. Progress is the person's, on the server, so finishing it in one place
finishes it in the other. The Operations save carries on when something else saved the same
document first (its Send or Present editor, the document reopened after a reload): it reads the
latest revision and saves over it once, and the preview never waits on a save succeeding.

**The line items tour** (`documents.compare_tutorial`: overlay, per person, replayable,
`platform.documents`) covers a proposal's line items in Compare: reading the options side by side,
editing the chosen (wider) column in place, its Add line, Compare or List, the settings button
(GP-222: modifiers such as waste, and showing or hiding prices and costs) and hiding or showing the
preview (a case for each preview control the host has). Its trigger is `manual`: the workflow's
`line_items_review` asks `FirstMateGuides.play(id, { over: true, showing })` once per page, the
first time a compare view with a chosen option shows, or, in a list with no choices to compare (a
scope of work), as soon as it has lines; steps whose targets are not on the page are skipped. `over` plays it over the setup playing in the
same frame (the document setup's first proposal) as that setup's sub-guide, instead of after it;
`showing` drops it if the compare view is gone by the time it would start.

**The payment terms and review tours** (GP-26: `documents.payment_terms_tutorial` and
`documents.review_send_tutorial`, overlays like the line items tour, asked the same way once per page
by the workflow's `payment_schedule` and `review` items). Payment terms: taking the deposit online
(a case each for the setup callout, and the deposit's setup, paid-online or payments-off line), the
milestones and the preset splits. Review & send: whether the proposal carries a pay link (the
coloured payments note), the preview, Present (`[data-fmdw-deliver="present"]`, skipped where the
template has no presentation) and Send. The setup callout on payment terms shows while the person
has not finished the payment terms tour and payments can be set up; what it and the notes say comes
from the host's `paymentsStatus` (see [payments](payments.md)).

The hub offers optional supplier, equipment, workforce and proposal setup with
estimates of 5, 3, 5 and 10 minutes. Each writer is a published action run as the
person. Labor defaults to `shown: when_configured`, which waits for assignees,
pay sheets or existing labor lists even when the workforce app is off; explicit
existing configuration is preserved. Equipment remains offered until activation.
Optional setup returns to the hub; skipping it does not mark it complete.
The hub derives supplier and fleet completion from their domain readers; the
current collection reads are recorded in the [optimization backlog](../optimization-backlog.md#operations-setup-checklist-lists-suppliers-and-equipment).

The Operations tab treats a kind of resource that is not set up as not a list yet (FM-619): for someone who may run
the setups, it is a tab in the header, coloured like a minimized column's, with a Setup tag on its corner, and the
tab opens its setup. Labor is set up once its column shows (`shown: when_configured` above) and opens
`operations.workforce.setup` (after `operations.workforce.setup.start`, as the card does, and below); equipment is set up once
`operations.setup.status` says the fleet has a unit, and until then has no column and no lists in the work order
unless this project already has equipment on its lists. It opens `operations.equipment.setup`, the hub's ready step
with `options.card: equipment`, which opens that one card at once (the equipment setup, below) and finishes when it is
left. Materials are what the setup itself builds and never get a Setup tag.

This Labor visibility check shares the existing full material-list scan recorded
in the [optimization backlog](../optimization-backlog.md#the-labor-column-reads-every-material-list-when-nobody-does-labor).

### Who does the work (workforce setup)

`operations.workforce.setup` (GP-28; modal, organization, replayable; library entry with its copy) is the Workforce card
of the hub, the Labor Setup tag of the Operations tab, the button of Operations settings' Workforce sub-tab and the
Set up pill of the New appointment dialog's "No crews or subcontractors" note (GP-143; a sheet from the bottom on a
phone, a modal on a wider screen). It needs the crew app (`apps.crew`), not Operations: a company that schedules crews
before Operations is on sets them up the same way, with no pay page (pay sheets are Operations'; the status's
`can.pay` is false, `labor.setup.apply` saves no pay and the work-order column is left for Operations). It
`requires` `company.type`, `company.services` and `company.workforce`, so what kind of company it is, what work it does
and who does the jobs are asked first while unanswered. "Who does the hands-on work on your jobs?" is one question for every setup
(GP-65): the `company.workforce` [setup step](setup-steps.md), which the appointment setup requires too, asked once.
Its one step (widget `workforce-setup`, `public/libraries/guided-experiences/workforce-setup.js`) keeps its own pages
and reads `workforce-setup.status` when it shows (the steps before it may have just answered the profile):

1. **Who does the hands-on work on your jobs?** Only when it is still unanswered, or when someone goes Back to change it: the shared
   step's own part (`setup-steps/company-profile.js`, part `workforce`, the same tiles as everywhere), shown chosen and
   saved with `company-profile.save` when it changes. Answered, the setup starts at the next page. The setup never
   draws a question of its own for it.
2. **How many do you have?** A count of crews and of subcontractors, each from 0 (a company that uses subcontractors
   but has none yet), never both 0. The groups and outside companies the organization already has are counted and
   kept; "just me" skips this and makes one crew of the person.
3. **Name each one and say what they do.** One card each: its name, which of the company's services it does (all of
   them at first; **Other** searches `company-profile.catalog` for one the profile left out, which the save adds to
   the profile), its **specialties** within each service in the company's own words (offered from the step's
   `service_tags`, library data, and the ones its other crews and subcontractors already have, or typed in; GP-161: one
   short row per service, its picked specialties under it and **+ Specialties** opening the rest, one row at a time), and, for
   a crew, who is on it (optional): a dropdown of the organization's people with **New crew member** at its bottom
   (name and email; added with `workforce.users.add` when the setup is saved, only for someone with People's
   permission) and, with two or more on it, a flag for the one in charge (the group's lead). There is no lead under
   the title (GP-172): the first time the page shows, the module asks for `operations.workforce.specialties_tour`
   (overlay, person, manual; library data with its copy), played over the setup as its sub-guide (`over`): the rows,
   **+ Specialties** and **Other**.
4. **How do you pay them?** Piece rate, hourly or per job, defaulted by the step's `pay_defaults` (library data: the first
   rule whose `industry_sets` the company is in; roofing and exteriors are paid by piece rate, everyone else hourly; a
   piece rate needs roofing work). A piece rate is items (GP-162, `labor/labor-setup.ts` `pieceSheet`): **Squares**
   are one rate for each pitch range (the rule's `items`, library data; by default up to 2/12, to 8/12, to 12/12 and
   over), split or joined at the dictionary's pitch bands, and said to replace each other; or **One rate** for every
   square. **Added on top** are a bonus for squares over a pitch (shown as what such a square earns: "$65 + $2 = $67")
   and a rate per unit of any other roofing measurement. Pitch ranges are all rated or none; a sheet the setup did not
   write line for line stays People's. "Same pay as" another card copies its pay; **Upload pay sheet** saves the card and
   hands the file to the agent, which the modal setup calls in beside itself (the player's `ensureAgent`).
5. **Invite your crews to the app?** (GP-66) Only when a crew has someone who has not joined yet and the person may
   invite (People's permission). **Not now** saves the setup; **Yes** goes on to
6. **What should your crews see?** One switch per part of the crew app (the step's `crew_apps`, library data: the
   apps each choice shows or hides, or the app option it sets, such as Today's time clock, and its default; an app the
   organization has off is not asked about). They are saved as each crew's App experience settings
   ([app experience](app-experience.md): a group's setting decides over its members' roles); what members may do is
   still their roles'. **Save and send invites** saves the setup and then sends the invites with
   `workforce.users.invite` (People's invitation email); one that fails is said on the last page.
7. **Set up**, after `operations.workforce.setup.apply` wrote it; Done finishes the setup. **Back** (GP-172) returns
   to the last page to change what was saved: the cards are the saved ones then, so a second Save updates them, and
   whoever was invited is not asked about or invited again. There is no price book finish
   (`completion.screen: none`, no completion action).

Every page's Back, Continue and Save sit on a bar pinned to the bottom of the sheet (GP-161): a long page scrolls
under it, a short one keeps it at the bottom. Cards sit side by side, three at most, sharing the width evenly (two are halves; one alone is centred at a card's
width); narrower than 300 px each, they scroll sideways from the left. More than three scroll as a carousel that shows three and part of the card before and
after (three and a half card widths), and on a phone one card with its neighbours peeking in. The save is
`labor.setup.apply` with each card's `service_ids` and `service_tags` (written as its capabilities,
`assignees.capabilities.save`, so a service measured as a kind of work grants that kind's items; the specialties grant
nothing), `member_user_ids` (added through the group's member writer, which gives the group type's roles; never
removed here), `lead_user_id` (made lead through the same writer) and, from page 6, `apps` (the group's
`attributes.app_defaults`, on every device each app exists on). What a group or company is called comes from the
terminology system. Operations settings (`apps/materials/settings.js`) shows the result in its Workforce sub-tab.

## Communications setup

`comms.setup` (modal, organization, replayable; library entry with its copy) plays the first time someone who manages
company settings opens a project's Comms tab (`project.comms`) or the Communications page (`portal.chat`, whose variant
starts with texts and calls). One step, widget `comms-hub` (`guided-experiences/comms-setup.js`, its own pages with
their buttons in the sheet's footer: flows.md, "Host footer"; the older widget `comms-setup` keeps its own rows): what Communications does (texts, calls, email), where to start, then a simple page per
channel. **Business phone** (texts and calls are one phone: one 10DLC registration, GP-138) runs `comms.setup.start { channel: phone }`: Texts (`comms.sms`) and SMS settings
(`apps.messaging`, `platform.sms_settings`) on; carrier registration and the number stay the 10DLC workflow of Phone
Settings (`settings/sms-registration.js`), drawn **inline as more pages of the setup's step** (`FirstMateSmsRegistration.open({ container })`
on the setup wizard shell's inline mode: no head, step rail or step count, the tray names each step, Back on its first
step returns to the page it was started from, the phone's back walks its steps through the module's `back()`/`backDepth()`).
Settings › Phone still opens it full screen. Turning texts on and registration are `texting-setup.js`, shared with the appointment setup. On development the shared test line stands in, as
Phone Settings' "Skip to fully onboarded". Then the **texting plan**: platform billing's `comms.sms` prices, bought with
`FirstMatePlatformBilling.review` (the card on file, else Stripe Checkout); no page where platform billing is off or
nothing is for sale. **Email** runs `comms.setup.start { channel: email }`: the Email inbox (`comms.email`) on and the
company's FirstMate Mail address created (`ensureOrgEmailInbox`), shown on the page. After either, the other one or
"Go to Communications", which completes (`comms.setup.complete`) and plays `comms.tab_tutorial` (Texts, Email and Calls,
each step only where its channel is on). The actions are in `comms/setup.ts`; a channel turned on dispatches
`fm:comms:setup-changed` so the Comms tab shows its tab at once. The project Overview offers a "Set up" card for each
channel that is off, and the call center's "Browser calling is off" notice a button, both replaying the setup on that
channel's page. Tests: `tests/comms-setup.test.ts`, `tests/comms-setup-browser.test.mjs`.

## Appointment setup

`appointments.setup` (modal, organization, replayable; library entry with its copy, FM-515) plays the first time
someone who manages company settings opens the Scheduling tab (`tab_opened` `portal.scheduling`, `skip: "later"`,
FM-553); finished there, the Scheduling tour `scheduling.tab_tutorial` follows (`then: play`, `held: false`) and
points at New Appointment. Skipped there, it is only put off ("Skipping for later" above): it plays again the first
time they book an appointment, through its `before_action` on `[data-new-appointment]` (Scheduling's Appointment and
+ buttons, the project Schedule panel), unless they skipped it in the same session within the hour. On that click
the click is held, the setup plays and then the New appointment dialog opens (`then: resume`) with the types it
made, with no tour over it. Its `intro` tells them why it asks (how they manage their calendar). It `requires` the
[setup steps](setup-steps.md) `company.type`, `company.services` ("the kinds of projects we do"),
`company.sales_team`, `company.workforce` and `appointments.kinds`, each asked only while unanswered, so a company
that answered them in another setup goes straight to its own step. That one step, widget `appointments-setup`
(`guided-experiences/appointments-setup.js`, its own pages like the Communications setup), asks for each kind chosen:
text the customer before it starts, text them when we're on the way, and who goes: one or more, any one of whom goes
(GP-85). Each kind offers its own answers first (catalog `offer`: sales, me or a salesperson; work, crews,
subcontractors or me; repairs and service, a repair technician as well) and **+** shows the rest (whoever is free and
the others); crews and subcontractors are named by the terminology system. The default comes from who sells and who
does the work (both crews and subcontractors for a company that has both); a repair, service call or maintenance visit
defaults to a repair technician (catalog `goes`, GP-139) unless the person does the work themselves. Back on the first kind goes to the step
before it (the module's `back()`/`backDepth()`, and `ctx.canBack()` says whether there is one). A company with no sales
appointments sees no sales/production badges. When a
text was asked for and texting is not set up (`comms.setup.status`; not offered where Communications is off), it
offers to set it up or skip: **the same flow as the Communications setup**, `guided-experiences/texting-setup.js`
(`setUpTexting`: texts and calls on with `comms.setup.start`, then carrier registration as more pages of the step,
GP-138; test `tests/phone-setup-inline-browser.test.mjs`). Both setups
call it; do not copy it. The finish runs `appointments.setup.apply` with `appointment_types`: each type's
`customer_texts` (`{ reminder, on_my_way }` on the appointment configuration) and one staffing requirement wide enough
for every answer (`requirementsFor`: me alone, that person; a crew alone, one group with all its members; a crew with
people, one person or group; people only, one person; any answer a subcontractor, none, chosen when booked; the
department narrows it only when every answer is someone of that department), and the group and company types the
answers name (`sales_team`, `crew`, `subcontractor`, through `saveAssigneeType`; groups and their members are added in
People). Its finish page offers, besides **Book an appointment**, **Set up crews and subcontractors** where the
workforce setup (`operations.workforce.setup`, under [Operations setup](#operations-setup)) can play (it needs the crew app): that setup plays over it, then the
appointment setup finishes and goes on to scheduling as usual (GP-85). A work appointment booked while the company has
no crews or subcontractors is booked unassigned: the New appointment dialog says "No crews or subcontractors
available" with a Setup pill (the workforce setup, never Scheduling's Crew settings; none where the setup can't play,
and no note at all for a company whose `company.workforce` answer is "just me", GP-143) and shows how many are free beside each time, and the calendar item says "No crews or
subcontractors" with a Setup button (`appointment-booking/README.md`). A type with `on_my_way: false` drops the text from the visit's "On my way" step (`workforce/crew_api.ts`);
`reminder` is recorded on the type but no reminder is sent yet. Tests: `tests/appointment-setup.test.ts`,
`tests/appointment-setup-browser.test.mjs`.


### The agentic SMS setup

**The agent is the primary way to set up business texting** (Jack, GP-676): flow `sms_setup` (config library
`flow_template`), the platform's default at the launch point `comms.texting.setup`. The step by step registration
(`sms-registration.js`) stays as the other candidate, as the full application once submitted, and where the assistant is
off.

- **Where it opens.** `texting-setup.js` `textingAgent` asks the launch point for every setup that registers the business
  (`setUpTexting`: Communications, the appointment setup) and for Settings › Phone, links to `workflow=10dlc` included.
  `comms.call_center_setup` names the launch point itself, so the guided runtime asks before it plays; the apps' own
  "Set up" buttons play it with `{ replay: true, launch: true }`, because a plain replay asks nothing.
- **Data.** `comms/sms-setup.ts`: `comms.sms_setup.status` and `.save` read and write the same registration as the wizard,
  as plain answers in pieces (business, brand, contact, address, program, consent, number, review). What the company
  already gave is offered as `confirm`, never taken as said. `messaging/registration_wording.ts` writes what the carriers
  read with the wizard's own words (`tests/sms-setup.test.ts` compares the two): change both together.
- **Widgets.** `agentic-sms-widgets.js`, one question each: kind, business, brand, contact, address, program, consent,
  wording, number, plan, review, code, status. Their writes are the registration's existing routes and platform billing's
  own checkout; nothing is duplicated.
- **The next question needs no model.** `comms/sms-questions.ts` words each question from the registration as it stands. A
  form saved in a widget (its message's `sms_piece` and `sms_said`) and an offered reply tapped are answered with it at
  once; only what the person types goes to the model. Change a question there, and the flow's instructions with it.
- **How customers agree is never filled in for them**: it is a statement to the carriers, missing until they say it.
- **Test companies.** Where registration is simulated no code is texted and any code passes, so every path can be gone
  through on dev. In Settings the plan comes first only for the step by step registration; the agent asks for it itself.
- **What only the person does.** The tax ID, agreeing, submitting, reserving a number, the identity code and paying are
  taps in a widget. There is no tool or action input for them, the tax ID is never shown in the conversation, and changing
  an answer takes the agreement back. Do not add one.
- **Stripe.** Paying for a plan returns to `comms.call_center_setup`, which reopens the agent; the plan widget says how
  the payment went. `comms.setup.start` marks that setup finished once the registration is in.

Run `tests/sms-setup.test.ts` and `tests/sms-agentic-widgets-browser.test.mjs` for changes here.

### Who sells (salesperson setup)

`sales.team.setup` (GP-144, one step `salespeople`, widget `sales-team-setup`, `guided-experiences/sales-team-setup.js`;
definition and copy in the config library) sets who of the company's users do sales and which of its work each may
sell. It `requires` `company.type` and `company.services`, so what work the company does is asked first, only while
unanswered. Its page (GP-176) is every user of the organization in one ticked list, "Which of your users do sales?":
the person answering among them, marked "(you)", the ones already in Sales ticked, someone in it through a role or a
group ticked and kept. Someone new is added by name and email: made a user (`workforce.users.add`) when it is saved and
always invited (`workforce.users.invite`). Each one ticked has the company's kinds of work as chips, every one on to
start with. It adds no list of its own: `sales.team.setup.apply` makes the people the **direct members of the Sales
department** a sales type asks for (`appointments/sales-team.ts`, making the department as the appointment setup does
when the branch has none), so bookings find them at once, and saves what each sells as the company profile services in
their **assignee capabilities** (`labor/capabilities.ts`, where the workforce setup keeps what each crew does). Read
through `sales-team-setup.status`. Where it plays from: the New appointment dialog's note on a sales type, the type
step's **Add users** pill on a type nobody can go to, and the calendar's "Salesperson is not assigned" (Set up while the
organization has no salespeople; a type booked for someone of the Sales department counts as a sales appointment).
Requirement warnings are one line each beside their triangle, never a bulleted list.

**Any other role (GP-176).** `team.setup` (one step `members`, widget `team-setup`, the same module) is that page for
whoever else a type needs: a repair technician, or anyone of the type's department, and any role added later. It is
played with the department and type in its selections (`team_need`: `department_id`, `role`, `preset_id`), read through
`team-setup.status` (`args` the same) and saved with `team.setup.apply`: the people ticked become the department's direct
members with what each does as their capabilities' services (the type's work ticked to start with); the crews and
outside companies ticked are able to do the type's work (its services added to their capabilities, a direct place in
the department), and the type's who-goes answer then takes crews or subcontractors too, so a booking can go to them.
The booking preview says who each requirement wants (`staffing[].role`: `sales`, `technician`, `people` or `teams`) and
the catalog's `unstaffed` entries carry `role` and `department_id`, so the dialog's note ("No one is set up to do these
yet" / "It will be marked unassigned.", Set up on the right) and Add users play the salesperson setup, this one or the
workforce setup (`teams`). The planner still counts a department's people, not capabilities: a crew marked able is
booked as any of the department's crews would be.

**Answering "me".** Whoever answers in the appointment setup that they go to a kind themselves is made a direct member
of its department (`joinDepartments` in `appointments/setup.ts`): doing the sales makes them a salesperson, going to
repairs one of Production's people, so neither setup has anything left to ask. "Me" with a salesperson or a technician
is then narrowed to that department. Test: `tests/sales-team-setup.test.ts`.

## Feedback setup

`feedback.setup` (GP-517, agentic, organization scope) replaces the Feedback System's old form workflow (the
`apps.feedback` app setup, which now only plays this experience). It plays the first time someone who manages company
settings opens the Feedback tab (`tab_opened` `portal.feedback`, `skip: "later"`), and when the app is added from the
catalog (`Portal.appSetup.run('apps.feedback')`). Who sees it: `apps.feedback` and `manage_company_settings`. On a
portal tab there is no project, so it plays as the modal sheet; from a project it has the agent beside it.

Three one-page steps of tiles, all one module (`guided-experiences/feedback-setup.js`, the part is the step's
`options.part`), each answer a selection:

1. **When should we ask for feedback?** (`timing`) When the job is done, after the final payment, when the crew closes
   out, or only when I ask.
2. **How should we ask?** (`channels`) Text, email, customer portal; any of them.
3. **Ask happy customers for a review?** (`reviews`, `review_url`) Customers who rate 4 or 5 stars are sent on to the
   review link, or all feedback stays private.

Each page starts from what feedback is set up with (`feedback-setup.status`). Finishing runs `feedback.setup.apply`
(`feedback/setup.ts`): the channels and the first review destination go into the Feedback settings, and the timing
into **organization rules**, not a setting. Each automatic timing is a default organization rule in the config library,
off by default, running `feedback.requestReview.v1` (one request per project): `platform_feedback_after_completion`
(`work.plan.completed`), `platform_feedback_after_final_payment` (`payment.received` with `payment_kind` final) and
`platform_feedback_after_crew_closeout` (`crew.checklist.completed`). The chosen one is stored switched on, the others
are left as their defaults; "only when I ask" leaves all three off. The settings' `delivery.trigger` (Settings ›
Feedback) is read back from those rules and saving it switches them the same way; the engine has no feedback code of
its own. Messages, the survey and more review destinations stay in Settings › Feedback.

**The agentic feedback setup** (Jack, GP-517). `feedback.setup` names the launch point `feedback.setup`
([flows](flows.md), "Launch points"); its other candidate, and the platform default (config
`flow_launch_default/feedback.setup`), is the agentic flow `flow_template/feedback_setup`: the assistant on the left,
asking the same questions in a conversation with the likely answers as suggested replies, and understanding anything
else the person says. It saves as it goes with the assistant's feedback tools (`feedback/assistant.ts`, the
assistant's everywhere): `feedback_read`, `feedback_timing_set` (a timing, or a **schedule** in the person's words:
"on the 2nd of every month", "three days after the job"), `feedback_settings_save` (channels, every message, the
survey, who is offered a public review and the minimum rating), `feedback_review_pages_find` and
`feedback_review_page_add`, `feedback_request_send` and `feedback_results`. A schedule is the organization's own rule
`feedback_scheduled_requests`, a cron that runs `feedback.requestFinished.v1` (every customer whose work finished, or
final payment came in, or crew closed out, within a window of days, asked once). `feedback_review_pages_find` looks for
the company's review pages by its name and address (Settings › Company, or what the person says; never a name alone):
its Google Business profile from Google Places (the legacy Find Place and Details API; the review link is
`search.google.com/local/writereview?placeid=…`) and its pages on Yelp, Facebook, BBB, Angi, Houzz, Nextdoor and
Trustpilot from an OpenAI web search (`feedback/review-search.ts`, kept ten minutes). Its widgets are the source
`feedback` (`libraries/flows/agentic-feedback-widgets.js`): `review_pages` (what it found, each with Use this, which
saves it through `feedback.review_destination.save`, a field for their own link, and None of these are mine) and
`summary` (Feedback as it stands, drawn again after every change, with Looks good). The conversation's context is the
settings and whether a search is possible (`registerAgenticContext`). Anything it saves marks the guided setup done.
**Basics first, the automation last** (Jack, 2026-12-07). The agentic setup asks how the request reaches customers, how
the message reads, whether happy customers are sent on to a public review, where and from how many stars, and only then
when customers are asked by themselves (the step `when`, `FEEDBACK_AUTOMATION_STEP`), which is the automation.

**Asking one customer from a project** (Jack, 2026-12-07). The project Overview's **Ask for a review** (a finished,
paid job) says "Ask the customer for a review." in the project's conversation, and the assistant calls
`feedback_request_send` at once. When feedback is set up it sends, and when no automation asks by itself (only when
someone asks) its answer carries `automation_offer`: after "All right, I sent that." the agent offers to build one
(`feedback_timing_set`). When feedback is not set up (no saved settings) and the person manages company settings, it
sends nothing and hands the agent the `feedback` sub-workflow ([flows](flows.md), "Sub-workflows"): the quick setup, in
the thread. Its opening shows the text as this customer would get it (`feedbackMessagePreview`, the link as a
placeholder) and asks whether it reads right; its steps are the setup flow's own steps read from the library, without
the automation step and the finish, so both stay one setup. The agent then calls `feedback_request_send` with
`setup_done` (also when the person says to send it as is), which records Feedback as set up as it stands and sends.
Someone who may not change company settings is not asked: the request goes with the company's settings.

Run `tests/feedback-api.test.ts` for changes here.

## Supplier setup

`operations.suppliers.setup` (GP-246, a modal, organization scope) is the guided supplier setup: pick the suppliers
(`supplier-pick`), their products and costs (`supplier-products`, Settings › Suppliers' own editor) and how they take
orders (`supplier-ordering`), all in `guided-experiences/supplier-setup.js`.

**The agentic supplier setup** (Jack, GP-575) is the primary one. `FirstMateSupplierColumns.openSetup()`
(`guided-experiences/supplier-columns.js`: Order Materials' Choose supplier when there are no suppliers, and Materials
settings › Suppliers' setup card) asks the launch point `operations.suppliers.setup` ([flows](flows.md), "Launch
points"), whose platform default (config `flow_launch_default/operations.suppliers.setup`) is the agentic flow
`flow_template/suppliers_setup`. It opens in the setup's own window (a modal `<dialog>`, so it sits above the Order
Materials window) and resolves when it closes; with the assistant off, the flow unable to open, or the guided candidate
picked, the guided setup plays as before. The same file registers the point's opener, so the guided runtime's own ask
opens it the same way.

The agent works through the flow's steps (`where`, `prices`, `ordering`, `finish`) with written rules for answers off the
suggested replies (a friend down the street is a supplier named as they call him, with how they reach him; a
manufacturer is asked which distributor; branches go to the ordering step; "wherever's cheapest" asks for the two or
three most used; the homeowner or a sub buying the materials skips the setup or adds the sub; list prices with a
discount, unit conversions, sheets that cannot be read, prices that change per job). The rules are the flow's data
(`agent.instructions`), edited in the config library.

Its tools are the assistant's everywhere (`materials/suppliers-assistant.ts`): `suppliers_read`, `suppliers_add`
(through `operations.suppliers.setup.apply`; a saved name keeps its spelling), `supplier_update` (order email, phone,
address, delivery fee), `supplier_remove`, `supplier_prices_read`, `supplier_prices_set` (typed costs, a researched
supplier's typical prices from `pricebook_setup/roofing.suppliers`, copied from another supplier, new products through
`pricebook.items.add`, then `suppliers.prices.update`) and `supplier_price_sheet_read` (a file attached in the
conversation, read by `readSupplierPriceSheet` and matched to the price book; it saves nothing). Saving a supplier marks
the guided setup done. Its widgets are the source `suppliers` (`libraries/flows/agentic-supplier-widgets.js`):
`picker` (suggested suppliers as pills, any other typed, the saved ones; read through `suppliers-setup.status`,
`materials/suppliers-setup.ts`), `prices` and `ordering` (Settings › Suppliers' editor, `layout: 'setup'`, its Products
and costs tab, with its own price sheet review, or its Ordering and Details tabs). The conversation's context is the
suppliers as they stand (`registerAgenticContext`). Run `tests/suppliers-assistant.test.ts` for changes here.

## Equipment setup

`equipment.setup` (GP-15, a modal, organization scope) sets up the fleet by asking about the company rather than
showing the Equipment tab: Operations' Equipment card plays it (after starting the Equipment app when it was only
offered), so does the Operations tab's Equipment Setup tag (`operations.equipment.setup`), and so does the first view
of the Equipment tab (`tab_opened` `portal.equipment` with `skip: "later"`), whose tour (`equipment.tab_tutorial`)
follows it there (`then: play, held: false`; entries are read by id, so the setup arms before the tour). Who sees it:
`apps.equipment` and `equipment.manage|manage_company_settings`. It requires `company.type` and `company.locations`
([setup steps](setup-steps.md)), each asked only while unanswered.

Its one step (widget `equipment-setup`, `guided-experiences/equipment-setup.js`) keeps its own pages, and Back and the
phone's back walk them:

1. **Where do you keep your equipment?** One facility (the Equipment app's yard) per location the company said it
   works out of, named here; the facilities the fleet already has come back as they are, and one can be added. The
   address is added later in Equipment › Facilities (it is a Google address there).
2. **What equipment do you use?** The kinds in the step's `options.equipment`, grouped by `options.groups` and offered
   by the company's industry (`industries`, or `company_types`; none means everyone; a company that has not said what
   it is sees them all): pickup trucks, dump trucks and dump trailers, trailers, its own or rented dumpsters, porta
   potties, lifts, and the person's own by name. Each kind names its category (a built-in category's seed key), icon,
   functions (`provides`: debris disposal in cubic yards, per load or not), and whether it is rented (`ownership`,
   `units: false`: a rental company drops one off, nothing to count). The list is library data, not code.
3. **How many do you have?** A count per kind per location.
4. **We've set up your equipment.** Pressing Set up runs `equipment.setup.apply` (a key of its own each time); this page
   follows only once it succeeded, says "You can adjust your equipment at any time in the Equipment tab" and lists what
   the fleet now has. Done finishes the setup (no completion action).

`equipment/setup.ts` holds the action and the `equipment-setup` provider (`status`: facilities, the kinds the setup
made with their units per facility, totals, when it was finished). The action writes through the Equipment app's own
writers and only adds: a facility given back keeps its id (renamed if its name changed), a kind made before
(`seed_key` `setup.<key>`) is reused, and each facility gets only the units it is short of, named `<kind> <n>` with the
facility as their home. What was set up is kept in the default branch's `equipment_setup` module. Run
`tests/equipment-setup.test.ts` and `tests/equipment-setup-browser.test.mjs` for changes here.

Operations settings (the gear on the Operations tab, `materials/settings.js`, Materials settings before GP-15) has the
Equipment tab itself as a sub-tab while the app is on, mounted with `params.routed: false` so it never writes the
page's route.

## Document setup

`documents.setup` (modal, organization, replayable; library entry with its copy, FM-582) plays the first time someone
who manages company settings presses New document: the Docs tab's New (`[data-gallery-toolbar-action="new_document"]`)
or the documents app's (`[data-fmdx-new]`, `[data-fmdx-empty-new]`), through its `before_action`; when it finishes, the
held click opens the New document dialog (`then: resume`). Its intro says documents of all sorts are made here. Every
step is the module `guided-experiences/documents-setup.js` with its own `part`:

- `kind`: a proposal, an invoice, a change order or a completion certificate (`document_kind`). The proposal is the
  large, recommended choice and is already picked (Jack: most people start there); the others sit in a smaller row
  below. A proposal goes on to its questions; another kind goes straight to `style` (a branch on
  `selections.document_kind`).
- `proposal_kinds` (GP-55) requires the [setup steps](setup-steps.md) `company.type`, `company.services` and
  `company.sales_team` (who sells, the question the appointment setup asks too), each asked only while unanswered.
  Only a company whose kinds of work include insurance work (`storm_insurance`, read from `company-profile.profile`)
  sees it: retail proposals, insurance agreements, or both, as many as apply (`proposal_kinds`: `retail`, `insurance`,
  `both`). Any other company goes on past it without seeing it (`retail`), and Back from the next step passes it the
  other way (the module remembers which setups it passed). Insurance only branches straight to `style`: one default
  agreement, the library's `tpl_insurance_contingency_agreement` (a `contract`, with its workflow
  `wfl_insurance_contingency_agreement`: the claim, then review and send), made the organization's own
  `tpl_setup_insurance_agreement`. Both goes through the retail questions, uses the style for both, and after `copy`
  branches to `copy_insurance`, the agreement's wording (`insurance_copy`, `insurance_keep_edits`; `document-setup.copy`
  with `agreement: insurance`); `first` then asks which to make first (`first_kind`).
- `presentation` (the same setup steps, already asked): several options to choose from (good, better, best) or one main option (`presentation`); whether the customer
  can mix and match line items, or must pick one of the options given, or (one option) talks to us for a new estimate
  (`customer_changes`); every line item or a broad estimate (`detail`); a written scope of work with photos or just the
  proposal (`scope_write_up`).
- `prices` (optional, "Skip for now": the step's `skip_label`): the lines a proposal is made of. Every instant roofing
  proposal takes its lines from the price book assembly `roof_replacement` (`scope_pieces`), so the lines are its
  components, plus the main roofing items it lacks, off (`document-setup.price_sheet`: `items` with `on`, the rest of
  the price book as `catalog`, the `measurements`). The step widens the sheet and shows them in two columns, each with
  a picture (chosen from its name, else its category), its price per unit, its quantity formula in words and a switch
  (FM-610). It opens on two choices: review the prices by hand, or upload an estimate the company already sends, which
  `documents.setup.read_estimate` reads (a vision pass; writes nothing) into the same lines: matched items take the
  estimate's price and are on, lines the price book lacks are added new, and the rest are turned off. The upload stays
  a button above the list. "Add a line item" takes a name and offers the price book's items; one picked is added, else
  the row expands to a new line: what it is sold in (square, foot, each), its price and how much goes on each job, a sum
  of measurements (each with a factor) or a fixed number. Changed prices go to `prices` (`pricebook.prices.update`);
  `lines` (`on`, in order, and `new_items`) goes only when the lines changed: the finish makes the new items (with
  their formula, merged by name with an item already there) and sets the assembly's components to the lines left on,
  keeping how a kept line is offered (a shingle choice, an optional upgrade) and picking a choice's first when its
  picked one was turned off. Without the assembly the step shows prices only.
- `style`: every library `document_theme`, in its `order` (GP-96: a new style is a new entry, put with the config
  library CLI; the editor's Page style lists the same themes in the same order), each previewed with what the answers make:
  `document-setup.previews` resolves the planned template, unsaved, with a sample customer, roof and account
  (`resolveDocumentInstance` with `definition`), and the module renders it with `FMDocRenderer` (`theme_id`). The step
  widens the sheet (`gxs-wide`) and fills it with a looping carousel (Jack): the style in the middle is large and is
  the one chosen, its pages scroll vertically (the wheel passes on to the step at either end) with a grey gutter
  between pages; the others peek in smaller beside it, and a click on one, the arrows, the arrow keys or a sideways
  drag (mouse or finger; the cards follow it, and a short drag springs back) bring it to the middle. A card going
  round the back comes in from beyond its new side while a copy leaves past its old one (FM-608). The expand button
  (or a double click) shows the middle style full screen, with arrows to the others; Escape and a phone's back close
  that first (the step's `escape()`). The step marks itself `data-float-foot`: the player floats Back and Done over
  its bottom edge with no bar or divider and leaves them out of the sheet's height, and the step keeps that corner
  clear (the style's name and dots sit between them; on a phone, above them). A question with two answers shows them
  in the shared choice row (Choices, above): two tall, near-square tiles, stacked rectangles on a phone. Tests: `tests/documents-setup-carousel-browser.test.mjs`.
- `copy` (FM-614): the template's wording beside it. The style chosen slides to the right (the step leaving keeps a
  copy of its document and the next glides it into place), and on the left are the template's own words, top to bottom
  (`document-setup.copy`): every text node of fixed words on its pages, a heading or a sentence or more (`copyFields`
  in `documents/setup.ts`); its first heading is the title. Typing changes the document at once (the step lays the same
  rewrite the finish saves, `applyCopy`, over its preview) and the field with focus marks its text there. Changes are
  the selection `copy` (`{ node id: text }`, a blank line starts a paragraph in the same style). The words fall into
  parts (GP-97, `copyIndex` `sections`): a heading (or a short label straight over a paragraph, the one-page
  proposal's "Terms") and the nodes under it, in the same container, up to the next heading, a spacer or a page break.
  A thin list of them runs down the left (a line of chips on a phone): go to one, add a part after any one or at the
  end, delete one (the last deletion can be undone). The title and a heading over something other than text (a
  payment widget) cannot be deleted. These are the selection `copy_sections` (`{ removed: [part id], added: [{ id,
  after }] }`; an added part's heading and text are copy `<id>_h` and `<id>_t`, made like the nearest whole part), and
  `insurance_copy_sections` on the agreement's page; `applyCopy` takes them on both sides. **Advanced** (beside
  the title) saves the template now and opens it in Doc Studio's template editor over the sheet (`documents.studio`
  with `params.embed = { templateId, onClose }`); its "Back to setup" publishes what was changed and comes back, the
  wording is read again from that template and `keep_edits` is set, so the finish starts from it, not the library's.
- `first` (FM-614): the first proposal from the new template, for a proposal set up inside a project. The template is
  saved (`documents.setup.apply`), a draft is made from it for the project's customer and its own workflow runs in the
  sheet: the Docs app (`project.documents`, embed `startFromTemplate`, with `history: false`, `focus: false` and
  `workflowOptions`) with its top bar hidden, the wording's document gliding into the workflow's preview. It is how every
  proposal starts from now on. The workflow's Previous, Next and Send are drawn in the sheet's footer (`ctx.footer()`,
  passed as `workflowOptions.footer`; flows.md, "Host footer"), and the step answers `back` and `backDepth`: Previous
  on the workflow's first step goes back to the wording, a phone's back walks its steps, and Send's Done finishes the setup with `resume: false`, so New document does not open
  over the proposal. Going back and on again reopens the same draft (`first_document_id`). Anywhere else (another kind,
  no project, the setup Operations' Proposals card starts) the step finishes the setup at once. Operations' own
  `operations-document` step builds Operations' fixed proposal through the `operations.*` actions and is not this one.

A payment widget (`doc.payment_schedule`, `doc.pay_now`) in an organization with payments off (`documents.payments`,
marked `disabled` in the resolved definition or off in the renderer's `capabilities`) still draws what is owed: the
schedule and the amount due, with no Pay button, no QR to pay online and no notice that payments are off, in the
editor, the portal, these previews and the PDF (FM-608). An e-signature that is off keeps its disabled box. Tests:
`tests/doc-payments-off-browser.test.mjs`.

The finish, `documents.setup.apply` (`documents/setup.ts`), picks the library template the answers describe
(`planDocument`: options → Good / Better / Best; one option, itemized → the itemized proposal with line prices; a
broad estimate with a written scope → the itemized proposal without line prices; a broad estimate alone → the one-page
proposal; another kind → its current default), and publishes the organization's own copy, `tpl_setup_<kind>` (with
its workflow `wfl_setup_<kind>`: no Photos & description step without a written scope, no customer's choosing step
when the customer cannot change it, previews retargeted), in the chosen theme, with its page regions refitted to that
theme's margins (`FMDocModel.pageSetupOverrides`, as choosing a style in the editor does; the library proposals are
laid out for the Margin rail). It is the kind's `default_for_type`
(the mark leaves every other template of the kind), replaces the kind's first pin in New document, and is never a
library copy (no `preset`, `library`), so the library neither upgrades nor retires it. Running it again republishes
the same template; with nothing changed since (the first proposal saved it a moment before) it adds no version and
writes no prices again. `copy` is laid over the template's wording, and `keep_edits` starts from the template as it was
published in the template editor (when made from the same library template), with the style chosen applied over it.
The answers are kept in the default branch's `document_setup` module (`document-setup.status`).
Insurance agreements and no retail proposals (GP-98) also take every proposal out of the pins, and the agreement's pin
reads by its `metadata.short_name` ("Contingency Agreement"), not its type's name. In New document the library is
folded behind More under the pins, one flat set of tiles in their type's colors; the library's proposals (library
copies) are no tiles of their own: until the organization has a proposal of its own they are one Proposal, and
starting it (or a pinned library proposal) plays this setup at `proposal_kinds` for someone who may run it.
Tests: `tests/document-setup.test.ts` (library entry in `tests/fixtures/document-setup-library.json`).

## Automations setup

`automations.setup` (GP-110) plays embedded in the Automations Hub's right-hand panel, beside the flowchart it
sets up, and previews each answer on the chart before it is saved. See [Automations Hub](automations-hub.md).

## Limits (prototype)

- The scripted turns are stored in English; the person sees their own language.
- Branch conditions are evaluated on the server when a step is done; there is no
  client-side preview of a branch.
- `tab-guides.js` still plays its own minimal tutorials; moving them onto this
  runtime is the next step (docs/architecture/project-tab-guides.md lists them).
- Regional multipliers and many prices are estimates (see the research README).
- With nobody to do labor yet, the Labor column's rule reads every material list
  ([optimization backlog](../optimization-backlog.md#the-labor-column-reads-every-material-list-when-nobody-does-labor)).
