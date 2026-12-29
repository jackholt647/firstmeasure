# Dev console

Development only. One tray on the right edge of every development page holds every
development control. On a desktop it never covers the app: the page is **docked** beside
it, like Chrome's docked devtools (below). It opens and closes, folds to a 20 px strip
down the right edge (which also takes its 20 px), its width is dragged from its left
edge, and **Expand** widens it to 60% of the window. On a phone (640 px or narrower, or
anywhere in the FirstMate app) it covers the page as a full-width tray and has no strip:
a shake opens the **dev tray** (below), whose header opens the console, and the portal's
⋯ sheet has **Dev tray** and **Dev console** entries. It remembers open
or folded, expanded, the section and the width in this browser (`localStorage` key
`fm-dev-console`; a convenience, read and written in `try`/`catch`).

## Docking

`dock.js` makes the page behave as a window narrower by the console's width (or the
folded strip's 20 px), within the page's own document:

- `<body>` is fixed to the remaining width with layout containment, so it is the
  containing block for every fixed layer: modals, trays, toasts, guided overlays, the
  sandbox stage overlay, the left sidebar, anything at `right: 0`, and the project window
  (whose frame therefore has the remaining width as its own viewport). The console and
  its strip are mounted on `<html>`, outside `<body>`.
- In every stylesheet the page can read (including ones added later, watched with a
  MutationObserver), width media queries are shifted by the console's width and `vw`
  lengths are rewritten to the remaining width (`--fm-dc-vw`).
- `window.innerWidth`, `document.documentElement.clientWidth`, `matchMedia()` width
  queries and existing `MediaQueryList.matches` answer for the remaining width, and a
  `resize` event fires on every change (folding, opening, dragging, expanding).
- The top layer ignores containing blocks: modal dialogs and their backdrops are kept
  beside the console by CSS; a popover placed from element coordinates lands where its
  element is.

Why not host the app in a frame sized to the remaining width (exact media queries for
free)? A framed app is no longer the page production runs: `window.top`/`window.parent`
checks (the project window, guided experiences, live assets) would change meaning in
development only, the realtime stream and session replay would see a host page, history
would need syncing, and moving an already loaded page into a frame needs a second load or
server routing on every PHP entry point.

Limits: stylesheets from another origin (fonts, icons) are not read; inline `style`
attributes with `vw` keep the full width; a change event on a `MediaQueryList` the page
made before the console loaded follows the real window (its `matches` does not); a page
whose document itself scrolls (the portal does not; marketing pages do) scrolls inside
`<body>` while docked, and its fixed layers scroll with it.

Production never shows it: `/v1/signup-sandbox` answers 404 there and nothing is loaded.

## Dev tray

`quick-tray.js` (with `shake.js` and `tracker-client.js`): a phone's way to file Tracker
issues fast. One quick, hard shake opens a tray over the bottom half of the page (56% of
the height, at most 560 px); tapping above it, the chevron, dragging its header down or
Esc closes it. From the top:

- a small header: "Dev tray", who is signed in to Tracker, close, and a small button in the
  top right that opens the full dev console;
- the box for the next issue, most of the width, with **Go**. Go files it straight to
  **Ready** in **General platform work** (the workspace picker under the box switches it
  for this page) and closes the tray. What is typed (often dictated) is always the
  description, never the title: the issue goes untitled and Tracker's titler names it.
  The description ends with the page,
  screen size and app version. What is typed is kept as a draft in this browser until it
  is filed;
- **Screenshot**: the page as it looks with the tray closed, attached on Go (uploaded to
  Tracker's `/uploads`, then `![Screenshot](url)` in the description);
- the workspace's issues, grouped by stage (in progress, then ready, then backlog; newest
  first), with "Titling…", agents working and "Needs input" marked; **Done this week**
  shows what closed in the last seven days. An issue opens in place with its description
  and latest comments, and links to Tracker. It reads again every 20 s while open (no
  stream: [realtime](realtime.md)).

**Shake.** In the FirstMate app the host detects it and dispatches `fm:native:shake`
(capability `shake`, development builds only: `native/firstmate/README.md`, "Development
tools"). In a browser, `devicemotion`: three strokes of at least 15 m/s², each the opposite
way, within 800 ms, then 1.5 s quiet (the Android host runs the same rule). Walking, a bump
and its rebound, or waving the phone slowly do not open it. Android Chrome reports motion
without asking; iOS Safari reports it only after the page asks from a tap, so there the
first opening is from the ⋯ sheet's **Dev tray**, which asks.

**Screenshot.** In the app, `PhoneFeatures.screenshot()` (capability `screenshot`): the tray
and its backdrop are hidden for two frames and the host captures the web view as on screen
(WebGL included). In a browser the page is drawn with html2canvas-pro
(`libraries/vendor/html2canvas-pro-2.6.4`; html2canvas 1.4 threw on the `color(...)` Chrome
reports for every `color-mix()`, FM-475) from `<body>` (the tray lives on `<html>`, outside
it). html2canvas reloads an iframe's URL in its copy of the page, so the page is drawn without
its project windows and each open one is painted over it, backdrop and panel, from its own
document. Frames from other origins and some effects (backdrop blur) do not draw.

**Tracker.** The tray talks to `https://tracker.1m8.ai/api/v1` from the page. Tracker's web
session is a SameSite=Lax cookie on its own origin and its API allows any origin only
without credentials, so the portal cannot use it: the tray signs in once per device with
Tracker's app sign-in (`POST /auth/login` with `token: true`, labelled "FirstMate dev
tray"; a one-year app token) and sends it as a bearer. The token is kept in this browser's
`localStorage` (`fm-dev-tray-tracker`) on the development origin; **Sign out** revokes it,
and a 401 forgets it. Nothing passes through FirstMate's servers, so no route was added.
Uploads send no `X-Filename` (Tracker does not allow that header across origins), so
Tracker names the file from its type.

## Who sees it

`GET /v1/signup-sandbox/development/console` (`public/v1/development/console.ts`)
answers the same audience as the guided experience development tools
(`guidedDevAccess`): the development data environment, then a platform administrator
or a sandbox test organization's settings managers. Everyone else gets 403 (401 signed
out) and no tray. The answer lists which sections apply here:

| Field | Section | Applies when |
|---|---|---|
| `setup` | Setup | always for this audience |
| `test_run` | Test run | the organization is running a sandbox workflow |
| `synthetic_data`, `synthetic_leads`, `software_layers` | Synthetic data, Leads, Software layers | the organization is a sandbox test organization (their endpoints' own gate) |
| `financing` | Financing | the organization has `financing.offers` on |
| `guided` | Guided experiences | always for this audience (the page must load the guided library) |
| `live` | Live layer | the host has a live layer folder |

**Demo mode.** An organization switched to demo mode in the Signup Suite (its
Controls panel; `organization.metadata.demo_mode`) is on someone else's screen, so
`guidedDevAccess` answers `editor: false` (and `demo: true`) for everyone in it, a
platform administrator included: no tray or console, no flow launch selector (a launch
point's answer carries `demo: true` and `libraries/flows/launch.js` opens an agentic
candidate when one is offered, else the default), no edit mode or guided experience
editors, and the Fully set up demo-history notice reads nothing running. The page hides
the Refresh pill (`live-assets.js` asks `/v1/platform/me` once, the first time a pill
would show); what is waiting still waits for a refresh of their own. Config library
writes pass `evenInDemo`, since they show nothing on the page. Switching back to dev
mode brings it all back on the next page load.

Until that endpoint is on a development host, the client pieces the same audience
together from the older answers (`/development`, `/current-instance` and the guided
library's editor flag); `readAccess` in `dev-console.js` says so.

## Sections

`public/libraries/dev-console/dev-console.js` is the shell; each section is a module in
`sections/`, loaded the first time it is opened, with `mount(root, ctx)` and an optional
`{ shown() }` called when it is opened again. Another library adds a section with
`window.FirstMateDevConsole.register({ id, icon, label: [key, English], render })`.

| Section | What | Where it came from |
|---|---|---|
| Setup | first in the rail: a checklist of every setup this organization has been through, each Done, Started, Skipped or Not started. **Questions asked once** are the [setup steps](setup-steps.md) (answered is read as setups read it); hovering or tapping one says where it was answered, asked or skipped (the newest guided event naming the step: the setup, or "on its own" for `FirstMateGuides.require`, who and when), or that no guided setup saved it (Settings, signup, an agent or an import), and which setups ask it. **Guided setups** (modal and agentic guided experiences) and **Tours** (overlays and announcements, folded) show their progress: where it stopped, who finished or skipped it. **App setups** are the app catalog's setup workflows (`FirstMateAppSetupWorkflows`, read from the page). Each question has **Test** and, once tested, **Roll back** (below, "Setup tests"). Each guided setup has **Run again** (Start, Continue) and **Reset** (below, "Running a guided setup again"). **What drives setup** opens the diagram (below) | new (FM-571, FM-589, GP-16); `GET /v1/signup-sandbox/development/console/setup` (`devConsoleSetup`) |
| Test run | the sandbox workflow's stages, the showing one, Open, the workflow builder | the bottom test-run bar (`portal/signup-sandbox/devbar.js` still runs the stages and exposes `window.SignupSandboxRun`) |
| Leads | add 1 to 25 made-up leads, choosing what each has (name, phone, email, address, source, note) and, when the organization has a source catalog, which source or a random one. Each is sent through `receiveLead`, so contact matching, source stamping, intake routing and the organization's `lead.received` rules run as for a real lead. Phones are 555-01xx and emails `@example.com`; the source carries `synthetic: true` | new (FM-552); `GET`/`POST /v1/signup-sandbox/development/synthetic-leads` (`development/synthetic-leads.ts`) |
| Flags and settings | this test organization's flags, scope flags and settings beside what it started with; flip one, Restore one, or **Restore initial state** (which also replays every Get Started tour and setup); record a start when none was | new; the config library's `/v1/config-library/organizations/:orgId/state` (`PATCH`, `/restore`, `/capture`) |
| Assistant | compare the classic assistant tray with the docked assistant live, in this browser only: Tray, Docked left, Docked right, and in project and contact windows inside the open tab or the old tray (`PlatformAssistant.dock.preview`, local storage `fma:dock:preview`); Follow the organization clears it ([assistant dock](assistant-dock.md)) | new (GP-338) |
| Guided experiences | Editing copy, the last field's history, Replay/Restart, Reset me, Reset org | the GX pill and its phone sheet; drawn by `FirstMateGuides.devPanel` |
| Agentic flows | the agentic flow open on this page first, then this organization's and the library's; each opens in the agentic flow editor: instructions, opening lines and suggested replies, steps' agent instructions and widgets, declared widgets with a picker over the surface's widgets and the whole widget catalog, the code files behind it, Check (the contract, through the flows API's preview), **Save for this organization** and **Save to the library** ([flows](flows.md), "Agentic flows (GP-317)", "Dev mode") | new (GP-319); the flows API and the config library |
| Config library | entries by kind, recent changes, edit (checked by the server; Check without saving), revisions and revert, reset this organization's copy | new; the config library's `/v1/config-library/*` ([config library](config-library.md)) |
| Financing | pick a project and an offer, then walk its loan through Opened, Applied, Funded and Taken back, as the lender's notices would: Financials, the customer portal and the notifications follow. Only the steps the loan can take are offered, and no lender's link is opened | new; `GET …/development/console/financing` reads (`development/financing.ts`), `POST /v1/financing/simulate` records ([financing](financing.md)) |
| Synthetic data | add sample records to a sandbox organization | the Development dropdown |
| Test users | turn users off, Solo one, turn everyone on; never the person using the console | the hidden developer overlay (Ctrl+Alt+Shift+D) |
| Software layers | declared contracts ([development software layers](development-software-layers.md)) | the Development dropdown |
| Brand colour | how Forward's merchant portal (Settings › Money) is recoloured to a brand colour ([payments](payments.md), "Forward's merchant portal, in the organization's colour"): pick any colour or a preset, Forward's colour only or every colour; a sample of the portal before and after, every preset at once, the colour matrix, and **Show on the open portal** (`FirstMateBrandColorize.preview`, this page only, nothing saved) | new (GP-77) |
| Phone and messages | calls and texts in development test mode: approved test phones, where other calls route, that messages are recorded but not sent, the mock registrations; **Skip to fully onboarded**; simulate the customer replying on the open project's Comms tab | the phone tray's "Test mode" note, the settings "Development tools" card and the project Comms tab's "Test mode" card and Test badges (FM-538: dev looks like production; `PhoneTray.developmentSetup` still tells pages that adapt when the console onboards, through `fm:comms:development-changed`) |
| Live layer | files dev serves ahead of its release, the checkout that put each there, recent retirements | `live-sync.mjs status` ([live layer](live-layer.md)); `GET …/development/console/live` reads the receiver's manifest |
| Dev push queue | each lane's state and last release, each submission's state and why it was rejected, recent releases; "router unavailable" while it reports nothing | new; the router's status file, on the `dev-push` channel (`development/dev-push-status.ts`, which watches `/opt/firstmeasure/dev-push/status.json`); until that channel is on the host, `/__dev-push/status.json` read every 15 s while showing |

Flags and settings and the config library show "not on dev yet" until the config
library's API answers on the host.

## Setup tests

**Test** on a question in the Setup section opens it in an overlay: `libraries/dev-console/setup-test.html?step=<id>`
in a frame, which borrows the portal's `__APP` and the exact library versions the portal loaded, starts the test
(`POST …/development/console/setup/steps/:stepId/test`) and plays what the server resolved with the real setup player
(`FirstMateGuides.test`, outside the page's one-at-a-time lock). The step is asked even when it is answered, after
its unanswered requirements; its answer is saved by its action and its events are recorded under
`setup_step.<id>`, so it counts as done. On a desktop the overlay covers the page beside the console and switches
the frame between desktop, tablet (820×1180) and phone (390×844) without restarting the step; on a phone it covers
everything and is the phone. Closing it ends the test (`…/test/end`; the overlay ends it when the frame cannot).

A step's answer lives in branch modules and nothing says which, so a test compares them
(`development/setup-tests.ts`, its own store): when it starts, the modules of the default branch and the person's
branch are read; when it ends, each top-level key that changed is kept with its value before. Several tests keep
the first value. **Roll back** (`…/rollback`, after a confirm listing what it restores) puts every such key back
(or removes it), puts the step's own `setup_step.<id>` progress back and forgets the events its tests recorded, so
the step is as before the first test: a question nobody had answered is unanswered again, side effects included
(the appointment kinds' catalog). A key something else changed while the overlay was open is rolled back too. An
answer from before any test has nothing to roll back to.

## Running a guided setup again

**Run again** on a guided setup in the Setup section plays it where the page plays guides: in the open project
window when there is one (as the Guided experiences section does), else on the page; on a phone the console folds
first. A finished or skipped setup that is `replayable` (the Communications setup is) plays as a replay
(`FirstMateGuides.play(id, { replay: true, force: true })`), as the app's own "Set up" buttons play it: its saves are
real and its progress shows where the replay got (Started, then Done or Skipped). One that is not replayable is not offered once finished, so Run again resets it first and it plays as new. A setup not
started or stopped part way shows **Start** or **Continue** instead. **Reset** clears its progress, its exposure and
its scripted lines (`POST /v1/guided-experiences/organizations/:orgId/dev/reset` with scope `me`, which for an
organization setup clears the organization's progress too), so its own triggers play it again. Neither undoes what
the setup saved; questions it asked stay answered (Test and Roll back them above). Tours keep Replay and Reset in the
Guided experiences section.

## What drives setup

**What drives setup** in the Setup section (GP-16, `sections/setup-drivers.js`) opens a full-screen diagram, placed
like the test overlay (beside the console on a desktop, over everything on a phone), of what decides each guided setup
and page. Left to right: the **questions asked once** ([setup steps](setup-steps.md)), each after the ones it
requires; the **facts** their answers set (company type, its industry, the catalog's industry sets, kinds of work) and
any other fact a setup's condition reads (assistant on, the tab it opened from); the **guided setups**, each a card
with its variants (the one chosen solid) and its pages (one the chosen variant skips, or that needs an app that is
off, faded); and **then**, the tours and setups each plays or starts next. A line is a reason: blue, a question asked
before the setup or page; purple, a condition that holds for the company shown; grey dashed, one that does not; dotted,
what plays next. Hovering a node (tapping on a phone) lights up what it touches and says why in a tooltip: the rules
with ✓ and ✗, the pages a variant plays, where a page branches. A guided setup's pages are folded under its title until
opened (GP-30): the chevron beside the title, with the number of pages, opens or folds one setup, and **Open all** in
the bar opens or folds every one; what is open stays open while the page is. A folded page's lines end at its setup's
title, one line per question however many pages ask it.

**Show for** plays it as another kind of company: This organization, any company type in the catalog, Other, or Not
answered yet. Only the company facts change (`simulatedContext`); whether apps are on and the caller's permissions
stay this organization's, and a setup that is off here shows a lock. **By company type** is every kind at once: a row
per setup and tour, a column per company type, each cell the variant that company gets, or a dash where it is not
offered; rows that differ come first. A column's name opens the diagram for it.

`GET /v1/signup-sandbox/development/console/setup/drivers?company_type=<id|other|none>` (`devConsoleSetupDrivers`,
`development/setup-drivers.ts`) builds it from the same data the runtime plays: setup step and guided experience
entries, their `requires`, `eligibility.when`, variant `when`, triggers, branches and `completion.then`, evaluated with
`explainConditions` over this organization's chooser context. It reads only.

## App versions

Split-testing versions of an app (GP-607; it replaces shipping each version as its own app, as GP-503's Overview 1, 2
and 3 were). An app's manifest entry (`libraries/apps/firstmate-apps-manifest.js`) lists `variants: [{ id, label,
bundles }]`; the first is the **control**, which is what the entry's own `bundles` load and what everyone outside the
development tools audience always gets. A version's file registers the same app id with `variant: '<id>'`
(`runtime.registerApp({ id:'project.money', variant:'a', mount, ... })`); it takes the control's name, place, switch
and access (`enabled`, `order`, `title`, ...) and brings its own code. No app has versions today: the project Financials
tab's four were replaced by one ([Financials](financials-app.md), GP-750).

In **More apps**, the portal's and a window's Edit view, the tile of an app with versions carries a small dashed purple
marker with the open version's name; it opens the list of versions, and picking one opens the app in it. A pick
belongs to the browser tab it was made in (`sessionStorage` `fm-app-variants`, which the tab's frames share; the
other frames of the tab follow at once), so two tabs can show two versions side by side. It is also saved as the
person's own (`app_variants` in `/me/preferences`, app id -> version id; the control is saved as no pick), which is
where a tab with no pick of its own starts. The runtime
(`FirstMateEmbeddableApps.variants`: `list`, `picked`, `pick`, `marker`, `bind`) follows it only while
`window.FirstMateDevConsole` is on the page (the top page, for a project window's frame): never in demo mode, on
production or for anyone else, and a pick made before the console answered takes effect when it does
(`fm:dev-console:ready`). A host reopens an app whose version changed on `fm:embeddable-apps:variant-changed` (the
project window's tab, a portal tab). A version keeps its global listeners and route handlers quiet until it is
mounted, since the control's file is loaded too. When a version wins, it becomes the app's file and the others go.

## Rules

- Everything the console draws is `data-fmr-ignore` (session replay leaves it out).
- Copy goes through `PlatformLanguage.text('dev-console', 'dc_…', English)`; a reworded
  string gets a new key.
- No stream of its own ([realtime](realtime.md)): Flags and settings refreshes on the
  `org_state.` platform events and the config library on `config_library.` (and reads
  again when opened: edits from other organizations do not reach this page); the Live
  layer section redraws on the `fm:live-assets` window event the live-assets library
  dispatches for each change on the `live-assets` channel. The push queue watches the `dev-push`
  channel, which sends the router's status document whenever the router rewrites it.
- On a phone the tray is above the project window (2147483200) and the sandbox stage
  overlay (z-index 2147483640); on a desktop nothing overlaps it.

## Tests

`public/v1/tests/dev-tray.test.mjs` (the shake rule, the Tracker client, what Go sends, the
app's screenshot bridge) and `public/v1/tests/dev-tray-browser.test.mjs` (the tray in the
app and in a phone browser: shake, sign-in, the list, the screenshot without the tray, Go,
the full menu, and a desktop keeping the strip); Android's `ShakeDetectorTest` runs the
same shake cases.

`public/v1/tests/dev-console.test.ts` (the endpoint, the Setup read and Setup tests: asked again when answered, ended, rolled back to before the first test; the What drives setup graph for this organization, another company type and every type at once), `public/v1/tests/development-leads.test.ts` (the Leads route),
`tests/guided-experiences-flow-browser.test.mjs` (the guided section, folding,
remembering, the phone tab and More entry, resizing across the project frame) and
`tests/development-layers-browser.test.mjs` (Setup, its test overlay with the real player in its frame, the
phone width, roll back, software layers and synthetic data at desktop and phone widths), `tests/dev-console-dock-browser.test.mjs` (docking: fixed
layers, vw, media queries, matchMedia, innerWidth, a modal, a frame, folded, open,
expanded, and a phone not docked), `tests/app-variants.test.mjs` (app versions: who follows a pick, what a version
inherits, picking and saving, one pick per tab), `public/v1/tests/setup-drivers-browser.test.mjs` (What drives setup: setups
folded by default with their lines to the title, opening one or all, desktop and phone).
