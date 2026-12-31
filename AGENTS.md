# FirstMeasure working instructions

> **Directory move pending (September 23):** The physical canonical checkout is
> still `C:/Users/jackh/Code/2026/FirstMeasure`. Windows blocked the move because
> multiple Codex helpers hold this directory open. `FirstMate Platform` paths
> below describe the intended destination; it does not exist yet. No alias or
> duplicate was created. See [rename status and completion](docs/canonical-rename-status.md).


On a fresh clone or another computer, read [NEW_COMPUTER.md](NEW_COMPUTER.md)
first for the handoff branch, prerequisites, SSH setup, and Git workflow. Read
the linked release and incident records before proposing a production release.
Git push authorization does not itself authorize production activation.

For deployment, production troubleshooting, infrastructure changes, or planning a release, read [DEPLOYMENT.md](DEPLOYMENT.md) first. It records the completed migration, current architecture, deployment workflow, required production fixes, and remaining release-baseline work. Verify current state; historical IPs and release IDs may change.

Preserve unrelated changes in the existing workspace. A fresh worktree may lack uncommitted code already deployed to production. Do not bulk deploy, reset, clean, or replace the workspace without reviewing the actual source baseline.

Production deployment requires user authorization; honor authorization already given in the current conversation without requesting it again. Preparing documentation or a release does not itself authorize activation.

## Shipping code to dev: one way

Code reaches dev.1m8.ai only through the dev push router
([dev lanes](docs/architecture/dev-lanes.md)). Its repository on the dev sync
droplet is the source of truth for canonical; GitHub is a mirror. Commit on
your branch, rebased on the lane tip (`git fetch devpush && git rebase
devpush/codex/consolidated-firstmeasure-20260923`; the remote `devpush` is added
on first submit), then:

```
node tools/dev-push/submit.mjs --wait
```

It picks the lane from your changed paths, queues `HEAD` and waits until it is
live (exit 0) or rejected with the conflicting files or the failing check and
what to do next (exit 1: rebase, fix, submit again). `submit.mjs status --mine`
shows your queue. Lanes: **config** is data in the config library (never
code), **live** is a browser file you are tuning (live layer below),
**measure-internal** is `public/measure/internal/**` and `dev/**`,
**platform** is everything else. One submission holds one lane's files. Measure
editor changes ship with `node tools/dev-push/lanes/measure-internal/ship.mjs`,
which builds the lane commit itself (reverts included) and submits it.

**Fastest channel first; small things never wait.** Config library saves
(signup sandbox configurations, setup steps and guided setups, templates,
flags) and live-layer saves (CSS, images, browser libraries and apps, signup
pages, setup-step screens) are on dev in about a second and never queue behind
anyone's push. Iterate there, then submit once to make browser files
permanent. Split work so those parts go first; only server code, PHP, HTML and
language catalogs need the platform lane. Dev lanes, "What runs in parallel".

**Tests are opt-in.** Every submission gets only checks that take a second or
two (JavaScript parse, per-file transpile, PHP lint, the few suites under two
seconds). The type check (`npm run check`, about a minute) and every suite
named below under "Run ... for changes here" are **regression**. Run the ones
your change touches yourself before you submit; add `--regression` only when
you suspect a bug or Jack asks, never for small or visual changes. On the
platform lane regression runs after your release is live and never holds
anyone else's ship (`submit.mjs wait <slug> --tests-after` waits for its
result). Browser files, templates and live saves get no tests. Measured times
are in dev lanes, "Checks".

Never write or copy per-task rollout scripts (`output/<task>/rollout.py`,
`deploy.py`, `ship.sh`, `integrate.py`, ...), never SSH to a dev host to stage
or activate a release, never push canonical or a lane branch directly, and
never commit a "Record the ... development rollout" file or a DEPLOYMENT.md
pointer line for a dev release: the router keeps release records outside
canonical. The router fast-forwards canonical with your merged work; it is your
integration. Production is unchanged and still needs the user's authorization.

## Request security

Read [request security](docs/architecture/request-security.md) before adding a
route, an in-process or PHP call to Node, anything that fetches a URL a person
supplied, or anything that serves an uploaded file. Identity comes only from a
verified credential (session cookie, in-process service token, signed PHP
request, API key), never from `actor`, `actor_email`, `organization_id`,
`roles` or `X-Internal-User-*` sent by the caller. Every route under
`/v1/firstmeasure`, `/v1/internal`, `/v1/communications` and
`/v1/public/firstmeasure` declares who may call it in its plugin's access
table, and startup fails without one. In-process calls use `serviceInject`;
customer records are checked with `firstmeasure/access.ts`; user-supplied URLs
go through `safeFetch`. Run `tests/route-access.test.ts` for changes here.

## Named infrastructure

- `dev sync droplet` means the dedicated development host at SSH alias `dev-sync-droplet`.
- Its normal account is `dev`; its default project directory is `/home/dev/code`.
- Connect through the existing SSH configuration. Never expose, print, copy, or transmit a private SSH key.
- Infer sync paths/direction only from adequate context. Do not infer deletion, mirroring, or overwrite semantics from a generic sync request.

## Agent droplet

Most agent sessions (Claude Code, Codex, Antigravity) run on the agent droplet `fm-agents-1` (SSH
`agent@67.205.145.222`), not on Jack's PC. There every tool's global rules file is
`/srv/agents/ENVIRONMENT.md`. Read [agent droplet](docs/architecture/agent-droplet.md) before working there
or changing it: how Jack starts each tool, checkouts and
`fm-deps` under `/srv/agents/work`, disk rules and nightly cleanup, browsers (prefer Jack's Chrome through
Claude in Chrome for anything he is signed in to), experiments at `<name>.experimental.1m8.ai`
(`fm-experiment`), and Jack's PC at `/mnt/jack-pc`. Its setup is `tools/agent-droplet/`; change those scripts,
not the droplet by hand. It has no production access: never copy cluster keys, DigitalOcean tokens or
production secrets onto it.

## Performance work deferred on purpose

[docs/optimization-backlog.md](docs/optimization-backlog.md) is the one list of
known performance shortcuts (full scans, repeated work, things that will not
scale). Add an entry when you knowingly ship one, link it from the relevant
architecture doc, and remove it when it is done. An optimization must return
exactly the same results.

## Defaults are data: the config library

Every default the platform ships (document, workflow, presentation and form
templates, the scope library, guided setups and tutorials and their copy,
tab and app media, rule and terminology defaults, price book setups,
measurement and work dictionaries, flag defaults and presets, sandbox
configurations) is an entry in the platform
[config library](docs/architecture/config-library.md). **Edit defaults as
data on dev, not in code**: write the entry through the dev console or
`/v1/config-library` with an access key, and every dev process reads it
within a second, with no commit, merge or rollout. Never add a default to a
`.ts`/`.js` file and never hand-edit `public/v1/config-library/snapshot/`
(it is exported from the store with `scripts/config-library-snapshot.ts`).
Code declares kinds (structure, checks, how an organization's copy is reset)
and reads entries; procedural setup is a published action an entry names.

To change a default, use the CLI. Agent machines (fm-agents-1, the dev sync
droplet, Jack's PC) already hold a dev key in
`~/.config/firstmate/config-library-key` (mode 600), read automatically; do
not ask anyone for one. A new machine gets its own with
`sh tools/config-library/enroll.sh agents:<machine>` once its SSH public key
is listed in `public/v1/config-library/agent-machines.json` (see the doc's
"Agent machines"). Never print, copy or commit a key. Dev only; production has
no keys.

```bash
node tools/config-library/cli.mjs kinds
node tools/config-library/cli.mjs get document_template tpl_invoice_default --out tpl.json
node tools/config-library/cli.mjs put document_template tpl_invoice_default tpl.json --note "Shorter footer"
node tools/config-library/cli.mjs history document_template tpl_invoice_default
node tools/config-library/cli.mjs revert document_template tpl_invoice_default 3
```

Saves take milliseconds and run no tests. Only `put`'s checks run (shape,
append-only dictionaries, references to registered code); a 400 lists what to
fix, a 409 means someone else saved first (`get` again). This is not a code
change: no commit, no `submit.mjs`, no rollout.
Run `tests/config-library.test.ts` and `tests/config-library-api.test.ts` for
changes to the library.

## Apps load when they are opened

Read [lazy apps](docs/architecture/lazy-apps.md) before adding a script tag to
`portal/index.php`, a file to an app's `bundles`, or anything that expects an
app's code to be on the page at start. `portal/index.php` keeps one tag per
file (the order files run in); `libraries/app-runtime/lazy-files.json` lists
the files whose tags are taken out of the page that is sent, and the apps
runtime loads them when an app that needs them is first opened. A file may wait
only if nothing at page start refers to what it defines or relies on what it
does when it runs (a function field the shell calls, a registry it fills, a
poll it starts); code at start that must reach one uses
`FirstMateEmbeddableApps.need()`. Do not add another loader, and do not delete
a tag to make a file wait. New files an app needs go in its manifest `bundles`,
not in a new tag, unless the shell needs them at start. Run
`node tools/lazy-apps/report.mjs`, `tests/lazy-apps.test.mjs` and
`tests/lazy-apps-loader-browser.test.mjs` for changes here.

## Live frontend iteration on dev

For frontend development where you need fast iteration and feedback on quick
changes (predominantly browser code: libraries, apps, tutorial players and
widgets, CSS, images), use the **instant iteration system**, the
[live layer](docs/architecture/live-layer.md). It is the fast loop, not the only
way to ship frontend work. A file you save is served by dev.1m8.ai within about
a second, to everyone, and every open dev page swaps it in (stylesheets and
images in place; anything else shows a pill and waits for the person to tap
Refresh). Never reload a page by itself: not for a live file, not for a release. The release
itself is untouched until you commit and submit as usual.

1. **Checkout.** Work in your own clean checkout at the canonical tip: a session
   worktree, or `/home/dev/code/firstmeasure` on the dev sync droplet. Never the
   shared checkout: other sessions' uncommitted edits there would go live too.
2. **Key.** This PC and the droplet each hold a restricted key,
   `~/.ssh/fm_live_ed25519` (here `C:\Users\jackh\.ssh\fm_live_ed25519`). It can
   do one thing: write browser files into dev web's live folder through
   `fm-live-receive`. Never print or transmit it. Another machine gets access by
   copying that key pair into its `~/.ssh/`, or by authorizing its own key with
   `tools/live-layer/install-web.sh` on dev web.
3. **Run.** From the checkout root, start
   `node tools/live-layer/live-sync.mjs` in the background and leave it running.
   Edit files under `public/` (not `public/v1`). `live-sync.mjs status` lists
   what is live and which checkout owns each file.
4. **Check** in the page: open dev.1m8.ai (Chrome tools, or the frontend
   bridge's `eval`/`console`/`screenshot`); `curl -sI https://dev.1m8.ai/<path>`
   shows `X-FirstMate-Live: 1` for a layer file.
5. **Finish.** When the user is happy, commit and submit
   (`node tools/dev-push/submit.mjs --wait`); the release carries the files and
   the layer retires them as `released`. Saves you never submit are not lost
   either: the router bakes every live overlay into the next platform release
   (dev lanes, "Live layer bake-down"). To abandon, revert the files (or
   `live-sync.mjs clear`) and stop the sync.

Everyone on dev sees your saves at once, so do not leave a broken state live.
Each live file belongs to the checkout that put it there: another agent's save
of the same file is refused (`owned-by-other`; coordinate, or
`live-sync.mjs clear <path>`). `REFUSED ... dev-differs` means dev's release
changed that file since your base: update your checkout. PHP and HTML pages and
server code (`public/v1/**`) still need a rollout. Development only; production
has no layer. Run `node --test tests/live-layer.test.mjs` for changes to it.

For private experiments only your own Chrome should see, use the
[frontend bridge](docs/architecture/frontend-bridge.md) instead (skill:
`frontend-czar`): it serves your checkout's changed browser files to your Chrome
through the FirstMate Dev Bridge extension and touches nothing on the server.
Run `node --test tests/frontend-bridge.test.mjs` for changes to it.

## Shipping the measure editor to dev

The measure editor has its own dev lane
([dev lanes](docs/architecture/dev-lanes.md#measure-internal-lane)): dev.1m8.ai
serves `/measure/internal/` from branch `lane/measure-internal`, not from the
platform release, and a ship is live in seconds. The lane owns
`public/measure/internal/**` and `dev/**` (the editor's tests). Everything else,
including `public/v1/**`, `public/libraries/**` and new language keys in
`public/libraries/platform-language`, still ships through `platform`.

1. Commit the editor change (on canonical or your own branch).
2. Run `node tools/dev-push/lanes/measure-internal/ship.mjs` (ships `HEAD`;
   use it rather than `submit.mjs` for editor commits made on canonical). It
   puts only the lane's paths from the commit onto `lane/measure-internal` and
   submits that to the dev push router, which lints changed PHP, syntax-checks
   changed JavaScript, switches the release with a readiness check and
   rollback, and answers: live in about half a minute.
3. Check: `curl -sI https://dev.1m8.ai/measure/internal/<file>` shows
   `X-FirstMate-Lane: measure-internal <sha>`.

**Regression tests.** Agents do not run the editor's regression tests
(`dev/*.test.cjs`) on this machine. Ship with `--regression` (the tests the
change maps to; `--regression=all` for every one) only when you suspect a bug
or regression, when Jack asks, or when the work behind the ship took at least
about 20 minutes; quick changes never run them. They run once, on the server.
`ship.mjs regression` runs them there without shipping, for when something
looks broken.

Do not copy editor files into the platform release on dev legacy with a
per-task rollout: they are not served while the lane serves its own release.
Only the router activates lane releases: to undo a change, ship a revert.
`ship.mjs status` shows the lane. Run
`node --test tests/dev-lane-measure-internal.test.mjs` for changes to the lane
tool.

## Canonical source

The active combined platform checkout is `C:/Users/jackh/Code/2026/FirstMate Platform`
on `codex/consolidated-firstmeasure-20260923`. Read
[docs/canonical-checkout.md](docs/canonical-checkout.md) before source reconciliation
or handoff. Older worktrees preserve recovery history; do not silently switch
to them or reimport their files. Deploy immutable verified commits from the
canonical branch using the existing deployment workflow. Development deployment
authorization does not authorize production deployment or topology changes.

## Core mobile app

The sole Android/iOS app is the global FirstMate platform host at
[`native/firstmate`](native/firstmate/README.md). Measurements is one module.
Do not restore retired customer or management prototypes or infer app ownership
from legacy package identifiers.

## Architecture continuity

The sole core Android/iOS app is the global **FirstMate** platform host at
[`native/firstmate`](native/firstmate/README.md). FirstMeasure/Measurements is a
module within it. Do not recreate the removed customer or management prototypes
or infer app ownership from the checkout name or legacy package identifiers.

Before editing the global assistant, its instructions, memories or tools, read
[global assistant architecture](docs/architecture/global-assistant.md).

Before data/action publication or document/scope architecture work, read
[the agreed design and pending audit](docs/architecture/data-actions-continuity.md).
It links the full-conversation continuation. Audit the canonical integrated
source before treating earlier checkout findings as current facts.

## Flows and forms

Read [flows](docs/architecture/flows.md) before changing call scripts, staff
workflows, website forms, document workflows, what a modal or agentic setup
plays, or the closeout dialog: they are all flows, one runtime and one block
library ([build plan](docs/architecture/flows-build-plan.md); until a surface's
phase lands its own doc describes what runs). Add capability as a **block
kind** in the flow block registry (server schema plus browser renderer), never
as a mode, a form type or a per-setup widget. Blocks never draw navigation:
Back, Next, step display, header, footer, sheet and transitions belong to a
**style**. Each block kind declares the audiences it allows; `public` gets no
data or action blocks. A run is server-authoritative and pins its version;
effects are idempotent per run, step, block and input. Published document
workflow definitions, form module versions and other stored definitions are
immutable: read old ones through the decoders, never migrate stored data.

Read [forms](docs/architecture/forms.md) before changing website forms, their
public runtime, pricing or booking. A form is a public flow (today still steps
of blocks published as a workflow document module); there are no form types.
Add capability as a block kind or a template, never as a mode. There is no
forms agent: the shared assistant edits forms with its `forms_*` tools and the
editor's AI tab is that assistant in a `form:<id>` conversation. Form
calculations run evaluate-only in the module sandbox with no data or action
bindings; do not widen that for anonymous requests without a
publication-layer design. Appointment blocks book through the appointments
domain writer using an appointment type; do not compute slots or write events
in `public/v1/forms`. Run `npm run test:forms` and `npm run test:forms:browser`
in `public/v1` for changes to these contracts, and `tests/flows.test.ts` and
`tests/flow-editor-browser.test.mjs` for changes to flows. A change to the flow
player, a block renderer or a style also runs
`tests/flow-player-golden-browser.test.mjs` (the v1 surfaces, pixel for pixel).

## Editing documents as sent

Read [editing a document as sent](docs/architecture/document-as-sent-editing.md)
before changing "Edit manually", binding resolution (`resolveBindings` trace),
document input rules or `/documents/:id/as-sent`. "Edit manually" opens the full
document editor (the one Template Studio uses) for every organization; the Template
Studio flag only hides the global tab, and there is no second, separate
document editor (GP-169). Through `/as-sent`, a value from the document's data is an input:
typing writes the data through `editDocumentAsSent` (which saves with
`patchDocumentInstance`) and everything derived recomputes; totals and other
calculated values are never typed. Other text is a `props.blocks` override
whose bindings stay live, with `base` set so a later template change is
flagged, not lost. Add behavior for a kind of data as an input rule in
`documents/inputs.ts`, never per template. Run
`tests/document-as-sent-editing.test.ts` and
`tests/documents-back-control-browser.test.mjs` for changes here.

## Visual editors

Read [visual editors](docs/architecture/visual-editors.md) before changing how anything is edited by looking at it
(documents, their templates, websites, the portal, forms, workflows, call scripts, themes, marketing, messages) or
adding such an editor. There is one frame (`libraries/editor-frame`), one canvas (`doc-editor`, `visual-editor`) and a
source per record; a template and a single document differ only in their source. Never write another editor header, save
status, retry, assistant pane or "AI" button. What an editor is (icon, conversation, palette) is config library data
(`editor_kind`). Run `tests/editor-frame-browser.test.mjs`, `tests/template-workspace-browser.test.mjs` and, in
`public/v1`, `tests/document-editor-outside-change-browser.test.ts` and `tests/document-editor-one-document-browser.test.ts`
for changes here.

## Writing a text or an email

Read [message editor](docs/architecture/message-editor.md) before changing how a message template, a feedback request, an
appointment confirmation, a blast or a scheduled message is written, or adding a place that writes one. There is one
editor (`libraries/message-editor`), which shows the message as it arrives. What is stored is plain text with `{{key}}`
values, and a message nobody touched is saved back byte for byte. Never add a message textarea, merge buttons, a
character meter or a preview beside it. Templates › Messages lists every one of them and stores nothing: a new message the
company writes gets a place there. Run `tests/message-editor-browser.test.mjs` and, in `public/v1`,
`tests/message-editor-places-browser.test.mjs`, `tests/templates-messages-browser.test.mjs` and
`tests/message-email.test.ts` for changes here.

## Editing document templates

Read [document templates](docs/architecture/document-templates.md) before changing the template editor, its widgets,
its panel or `/templates/:id/editing|draft`. A template has one draft, and one editor
(`libraries/apps/documents/template-editor.js`) that Template Studio and the assistant's widgets both mount: never add
template editing code to `studio.js` or a widget. The floating layout is the document editor's `shell` option, a
parameter of the one editor, not a copy. There is one selection layer and one
way to place an item; never add a second outline or compute a frame yourself. A filled-in value is one character and one
item there ("Filled-in values"); its look is stored on its run. Run `tests/document-template-drafts.test.ts`,
`tests/document-editor-selection-browser.test.ts`, `tests/document-editor-several-browser.test.ts`, `tests/document-editor-fields-browser.test.ts`,
`tests/document-editor-insert-value-browser.test.ts`, `tests/document-editor-theme-browser.test.ts` and
`tests/template-workspace-browser.test.mjs` for changes here.

## Presentation visuals, taps, pop-ups and presenting

Read [presentation visuals](docs/architecture/presentation-visuals.md) before changing 3D views, layer diagrams, product
materials and textures, what a tap on a slide does, pop-ups, the search over things to add, or what is recorded while a
presentation is shown. A trade, product, room or diagram is config library data (`visual_trade`, `visual_brand`,
`visual_material`, `visual_scene`, `visual_set`), never code: there is one widget, `doc.visual`, and one engine. Materials
are laid at their real size in each surface's own plane. A maker's picture or logo always carries a `credit` with its
permission. What a tap can do is one list (`firstmate-present-actions.js`); a pop-up is a page that is not a slide, so count
slides with `FMPresentActions.slides`. What is tapped, swiped or played on a slide is a click widget (`slide-widgets.js`),
drawn for the canvas, a presentation and paper by one `draw`. What can be added is one list, `FMFind.things`, drawn by one
picker (`FMPicker`), never a second list or an icon for a tile. What is recorded never holds typed text or a device, and a
report reads the daily totals, never the events. On a phone a slide is one column the renderer makes from the slide itself:
it is never saved, and no slide has a second version. What a customer is not shown (hidden, left out for them, a rule) never
leaves the server. Run `tests/visuals.test.ts`, `tests/presentation-presenting.test.ts`,
`tests/doc-present-presenting-browser.test.mjs`, `tests/visual-geometry.test.ts`,
`tests/visual-library.test.ts`, `tests/presentation-library.test.ts`, `tests/visuals-browser.test.mjs`, `tests/visuals-print-browser.test.ts`,
`tests/visual-builder-browser.test.ts`, `tests/doc-present-popups-browser.test.mjs`, `tests/slide-widgets-browser.test.mjs`,
`tests/presentation-edit-flow.test.ts`, `tests/presentation-activity.test.ts` and `tests/presentation-activity-browser.test.ts`
in `public/v1`, and `tests/present-activity-recorder.test.mjs`, for changes here.

## Website pages on phones and tablets

Read [website pages at phone and tablet widths](docs/architecture/website-pages-responsive.md) before changing how a
website page (`kind: "view"`) is laid out at a width other than its design width, the site runtime or a section template.
The renderer does it for every page; it is never saved, and the published site never shrinks a desktop page to fit. Run
`tests/website-responsive-browser.test.mjs` in `public/v1` for changes here.

## Document widgets

Read [document widgets](docs/architecture/document-widgets.md) before adding or changing anything a document template can
hold (line items, payments, signature, logo, a widget an organization or the assistant builds), its preview, its settings
tray or its full view. A widget is one definition: the data it reads, sandboxed code, settings, looks and at least two
realistic samples, all checked on save. FirstMate's own are config library entries (`document_widget`, one entry per
version, never edited); an organization's are in its library. Samples are for the template editor and the assistant's
pictures only: nothing that resolves, sends, prints or signs a document may import `documents/widgets/samples.ts`. Money
comes from `pricing.*`, never a widget's own sums; signing and charging stay `doc.signature` and `doc.pay_now`. There is
one tray and one full view (`libraries/doc-editor/widget-tray.js`); never add a tab or a per-widget panel. Run
`tests/document-widgets.test.ts` and `tests/document-widget-tray-browser.test.ts` for changes here.

## Marketing suite

Read [marketing suite](docs/architecture/marketing-suite.md) before changing Template Studio's Marketing tab, its designs,
what a piece is filled in with, its print files or the `marketing_*` tools. A design is a document template of type
`marketing`; a piece is an item in the Marketing folder. Pieces are public: they read only `marketing/public-data.ts`, so
never add a project or a customer to that scope, and never write a claim the company has not entered into a design. A
photo of a real home needs a recorded confirmation, checked on the server; nothing may skip it, the assistant included.
What a design asks and the looks it comes in are data in the design (`marketing/declaration.ts`), read by the setup
window, the editor, printing and the assistant alike: never write code for one design, and marketing has no themes.
Run `tests/marketing-suite.test.ts`, `tests/marketing-looks.test.ts`, `tests/marketing-suite-logo.test.ts` and
`tests/marketing-suite-browser.test.ts` for changes here.

## Document variables

Read [document variables](docs/architecture/document-variables.md) before changing what a template can fill in, how a
value is described or changed, or `libraries/doc-fields/`. Nobody is ever shown a formula, key or path: words come from
`documents/variables/describe.ts`, with no language model, and the editor and the assistant use the same catalog, changer
and text operations. A change rewrites one step and nothing else; which agreement a document is about is stored on the
template because its amounts follow it. Sample values never become template text. Run
`tests/document-variables.test.ts` and `tests/document-variables-browser.test.ts` for changes here.

## App experience

Read [app experience](docs/architecture/app-experience.md) before changing which
apps anyone sees, on which device, an app's options, or a route's app gate.
There is no management or field application and no office/field distinction:
a role gives different apps in different places. Every app a person opens (a
portal tab, a project view, a contact view) is declared once in
`platform/app-experience/registry.ts` with the device types it exists on
(`platform/app-experience/devices.ts`, data), its organization switches and its
options. Visibility is set per device by roles, groups, departments and the
person, in People › App experience; an app the organization has off is not
offered. Whether someone has an app is not a permission: never hide an app
because of a permission, and never declare visibility in a manifest entry or
app bundle. A setting that is not about what someone may do (Today's time
clock) is an app option. A route that belongs to an app names it with
`requirePlatformAuth({ app })`. Run `tests/app-experience.test.ts`,
`tests/app-experience-registry.test.ts` and `tests/access-gates.test.ts` for
changes here.

## Colour scheme

Read [colour scheme](docs/architecture/color-scheme.md) before styling anything
drawn in the portal. A person chooses System, Light or Dark; the page carries
`<html data-fm-theme>` and `public/portal/theme.css` holds the tokens. App CSS
uses the `--fm-*` tokens with the light colour as fallback
(`var(--fm-surface,#fff)`), never new literal greys or whites; brand text and
icons on a surface use `--primary-readable`, text on the brand `--on-primary`.

## Slots: buttons are data

Settled decisions for flows, slots and edit mode are in
[docs/architecture/flows-slots-decisions.md](docs/architecture/flows-slots-decisions.md).

Read [slots](docs/architecture/slots.md) before adding or changing an app
header, a section toolbar, the top bar, the left column, a tab strip or a menu.
Every row of buttons is a **slot** declared once in
`public/v1/platform/slots/registry.ts` and drawn by `AppSlots`
(`public/libraries/app-runtime/app-slots.js`); the buttons in it are **items**,
data in the config library kind `slot_defaults` (edited on dev with the CLI,
never in code) plus each organization's overlay. Never hand-build a header or
toolbar of buttons in an app's HTML and never add click delegation for one:
declare the slot, write its defaults entry, and register each button's
behaviour with `AppSlots.handler('<app>.<verb>', ...)` (declared in
`slots/handlers.ts`). Settings is the `settings` group at priority 1000 and
nothing goes right of it. Who sees an item follows App experience (roles,
groups, departments, device) through its `when` condition (the one condition
contract); a `when` never reads a permission, and what an action does is
checked on the server. Items carry no HTML, CSS or script: an organization
changes label, icon, tooltip, emphasis, order and visibility. Migrating an
existing header keeps its look exactly (the declaration's `legacy` classes,
handler `attributes()`) and is proven with before/after screenshots (the
recipe in the doc). Run `tests/slots-contracts.test.ts`,
`tests/slots-resolve.test.ts`, `tests/slots-api.test.ts` and
`tests/slots-browser.test.mjs` for changes here.

## Edit mode

Read [edit mode](docs/architecture/edit-mode.md) before changing how slots or flows
announce themselves to the visual editor, edit-mode drafts, publishing or its routes.
`public/libraries/edit-mode/registry.js` is the contract the slot library and the flow
player implement; edit mode stores no slot data: a library registers a target adapter
(`edit-mode/targets.ts`) that reads, checks and writes its own values. A draft is the
editor's alone until Publish, which is one changeset; nothing in history is edited.
Development and platform administrators only (`editModeAccess`). **Test mode** is the same draft built by the
assistant (`flows/authoring.ts`, `authoringAccess`): only its owner sees the button, marked Test; a run from it is a
test run whose every effect is a dry run on the server; publish only on the person's quoted yes. A block kind with
effects gives a `preview` beside `onLeave`. Run `tests/flows-test-mode.test.ts` and `tests/test-mode-browser.test.mjs`
in `public/v1` for changes to test mode. Run
`tests/edit-mode-ops.test.ts`, `tests/edit-mode-overlays.test.ts` and
`tests/edit-mode-adapters.test.ts` in `public/v1`, and
`tests/edit-mode-registry.test.mjs` and `tests/edit-mode-browser.test.mjs`, for changes here.

## Payments

Read [payments](docs/architecture/payments.md) before changing how customers
pay, refunds, credits, retainage, statements, reminders, vendor bills, expenses,
autopay, payment forms or the merchant account. A credit is never money received:
read what was paid with `obligationPaidCents`, never `allocated_cents`. Every charge,
saved card, autopay enrollment and online payment request checks
`requirePaymentsReady` on the server; nothing is ever recorded as paid without
a processor charge (cash and check are recorded as such). Card and bank details
are typed only into Forward's element; a browser payment pays a prepared
checkout (`prepareCheckout`), and every Forward write carries an idempotency
key a retry reuses. The simulator never runs on production data. Run
`npm run test:payments` for changes here.

## Customer financing

Read [financing](docs/architecture/financing.md) before changing financing
offers, the financing page or its placements (portal card, the `doc.financing`
document block, the email line). Every placement links to the FirstMate
financing page, never to a lender, and prints each active offer's disclosure
beside it, always visible. Offers and their copy are config library data
(`financing_offer`, `financing_placement`), using only the provider's approved
copy. Nothing about the homeowner is sent to a provider. A loan is followed only when
the homeowner asked for it, and a funded loan is never money received: the homeowner
is billed and pays through the ordinary payments. Run `npm run test:financing` in
`public/v1` for changes here.

## Contacts, leads and opportunities

Read [contacts](docs/architecture/contacts.md) and
[opportunities](docs/architecture/opportunities.md) before changing contacts,
lead intake, matching, merging or sales scopes. A contact is its own record in
the `contacts` store; a project names contacts by link and `project.contacts`
is a read-only projection. There is no lead record or lead status. Every
project runs scopes; a lead that has none yet is a **new lead**. An opportunity
is a new lead or a work plan whose scope template has the built-in `sales`
category, and a lead is a contact with an open one. A project starts only
through `receiveLead` (every intake source) or `createProject`
(`projects/create.ts`, which always starts a scope); intake routing runs once,
at arrival, and nothing else routes a project. Other project writes pass
`mustExist` or an `expected_revision`. What happens to a new lead (who is
told, the first call) is organization rules on `lead.received`. Never
hard-code a business decision (when a sale is won, how many sales plans run):
bind an action in the scope or add a setting with a default. Every store that
keeps contact or project ids registers a reference adapter so merges reach
it. Run `tests/contacts-store.test.ts`, `tests/contact-merge.test.ts`,
`tests/lead-receive.test.ts`, `tests/new-leads.test.ts` and
`tests/project-entry.test.ts` for changes here.

## FirstMate API (outside agents and apps)

Read [the FirstMate API](docs/architecture/api-access.md) before changing
`public/v1/api-access/`, the exposure table
(`platform/publication/exposure.ts`), operation lifecycles or the API
documentation. A connection is a person: every call runs as the person who made
the key, as they are now, narrowed by the `client` grant (scope, restricted
list). Everything published through the API is listed; layers only take away.
Restricted operations (charging, refunding or saving cards, autopay, sending
texts, emails or calls, sending documents for signature, and payments and
payroll writes) refuse unless FirstMate staff opened them for one organization.
A new action with effect `external` must be classified in `exposure.ts` or
startup fails. There are no API-only endpoints: publish an operation and every
consumer has it. The FirstMeasure customer API (`public-firstmeasure/`) is
separate and unchanged. Run `tests/api-access.test.ts` and
`tests/route-access.test.ts` for changes here.

## Platform publications and programmable modules

Read [publication architecture](docs/architecture/publication-architecture.md)
before adding cross-app data access, business operations or programmable logic.
Read [permissions and agents](docs/architecture/permissions-and-agents.md)
before changing role grants, permission checks, published operation access, or
agent tools. Preserve FirstMeasure's seven production permission flags.
Publish typed data through `platform/publication/providers.ts` and business
actions through `platform/publication/actions.ts`; register adapters during
shared bootstrap. Reuse domain services and their resource authorization.
Do not expose raw collections, credentials, arbitrary HTTP proxies or privileged
work contexts to module code. Reads must not create or mutate domain records.

Update the application ownership inventory in `publication/coverage.ts` for
new apps, and add behavior tests for authorization, schemas and effects.
Run `npm run test:publication` and `npm run check` in `public/v1` for changes to
these contracts. Custom code uses the bounded document-module sandbox;
freezing belongs to consumer bindings, with immutable provenance and fresh
authorization on replay. Never substitute a new action implementation for a
pinned unavailable version. The architecture guide records migration limits;
registration coverage alone does not prove every legacy endpoint is migrated.

The concurrently maintained FirstMeasure editor under `public/measure/internal`
is outside this architecture change. Preserve its work and stage only the files
owned by the current task when preparing commits or release artifacts.

## Measurements

Read [measurement dictionary and schemas](docs/architecture/measurement-schemas.md)
before adding a measurement, a producer of measurements, or anything that binds
to one. A measurement has one shared definition in
`platform/publication/measurement-schemas.ts`; a kind of work selects from the
dictionary with a schema, and scope templates name their schemas. The dictionary
only grows: never change a definition's meaning, unit or key, and when unsure
whether two trades mean the same thing, define two. Producers such as FirstMeasure
fill dictionary keys and do not invent names. Run
`tests/publication-measurement-schemas.test.ts` for changes here.

## CRM

Read [CRM overview](docs/architecture/crm-overview.md) before changing the overview
layout, its widgets, pipeline maps, stage transitions in the inventory, contact
boards or scheduled actions. Transitions are derived from declarations, never a
category; a contact board groups by an ordinary contact select field.

Read [CRM](docs/architecture/crm.md) before changing CRM views, worklists, results,
sources and spend, the funnel, cancellation windows, the CRM presets or the CRM app.
The CRM app is **Views**: a view shows one **kind** (leads, projects, people, money, documents, photos and so on), one
declaration in `crm/kinds/`; a new thing to view is a new kind, never a new app, grid or query. The CRM adds no lead
record: kinds are read-only rows built from the stores that own them, filtered by branch and department access, and
filters are the one condition contract. Everything a view is changes in Edit view (`apps/crm/edit-view.js`); New view is
ideas plus the assistant (`flow_template/view_new`), and both ideas and default views are `crm_view_default` entries. Results, bulk actions and cancellations
reuse the existing writers. Funnel steps are read from work events and never
stored. A cancellation window is a scope step; production starts when it ends.
Presets only add what an organization lacks. What automation did on a lead is
read from the engine's own records (`crm/automation-activity.ts`), never stored;
the pipeline automation editor saves through the scope template, intake routing and
rules routes and adds no editor engine. Settings are four pages on the settings kit (`apps/crm/settings*.js`): who gets leads
is one ordered list over the existing stores (`crm/lead-routes.ts`), never a store of its own, and whatever a page saves is a
published action. Run `tests/crm-views.test.ts`, `tests/crm-view-kinds.test.ts`, `tests/crm-kinds-people-money-documents.test.ts`,
`tests/crm-view-suggestions.test.ts`, `tests/crm-assistant.test.ts`, `tests/crm-view-kinds-browser.test.mjs`, `tests/crm-views-settings.test.ts`, `tests/crm-settings-browser.test.mjs`,
`tests/crm-rescission.test.ts`, `tests/crm-automation-activity.test.ts`,
`tests/crm-automations-browser.test.mjs`, `tests/crm-query-pages.test.ts`,
`tests/crm-insights.test.ts`, `tests/crm-insight-widgets-browser.test.mjs`,
`tests/crm-groups-browser.test.mjs` and `tests/crm-app-browser.test.mjs` for changes here.

## Financials

Read [the Financials app](docs/architecture/financials-app.md) before changing the company's Financials, a project's Financials
tab, what money owes or makes, or a payment, invoice, bill, expense or receipt screen. Both are one app
(`public/libraries/apps/finance`, on [app screens](docs/architecture/app-screens.md)). Everything money does is a **record** from
one read; owed, collected, cost and profit are worked out only in `financials/figures.ts`, and the browser never adds up or
guesses. A list choice is a `collection_view` entry, never a tab; a record type is a **part**, a thing to fill in a **form**.
QuickBooks stays the accounting books. Run `tests/finance-app-browser.test.mjs` and `tests/financials-records.test.ts` in
`public/v1` for changes here.

## Settings

Read [settings](docs/architecture/settings.md) before changing anything a person or a company sets, a settings window behind a
gear, or the main Settings. An app has one set of settings pages, drawn with one kit (`libraries/settings-kit`) and shown the
same behind its gear and in Settings: never a second frame, tab row, save status or kind of switch, and never a page in only
one of the two. Everything saves itself; rows, not paragraphs. A category names its group in `settingsSections`
(`apps/settings/company.js`). After a change regenerate the search index. Run `tests/settings-layout-contract.test.mjs`,
`tests/comms-settings-browser.test.mjs`, `tests/finance-settings-browser.test.mjs` and
`tests/personal-settings-browser.test.mjs` in `public/v1` for changes here.

## Dashboards

Read [dashboards](docs/architecture/dashboards.md) before drawing widgets in a grid, changing a dashboard's
layout, height sharing, widget menu, settings panel, edit mode or widget library, or adding a dashboard to an app.
There is one renderer, `public/libraries/platform-dashboard/dashboard.js`, and one pool of kinds,
`FirstMateDashboard.pool`, declared in `platform-dashboard/pool.json` (files, picker group, scope). A kind registers
once (`pool.register(kind, { mount, height, styles, settings, unbound, thumbnail })`) and may sit on every dashboard;
hosts never build their own registry or `library` list. A host declares the scope it provides (`scope: () => ({
organization, crm_view | period | project | … })`); a kind declares what it takes, needs and carries in its own
options (pool.json), and the picker offers only kinds that fit; a kind that needs what only some hosts load lists
`hosts` instead of a private registry. A platform widget goes on a dashboard through `platform_widget`, its catalog
entry's `scopeConfig` filling its config from the scope. Hosts save what `onChange` hands back, and the
assistant's `dashboard_*` tools (`v1/platform/dashboards/tools.ts`) write through each host's adapter. Never write a second grid, drag, resize or widget menu in an app. `span` is columns
(1..12; saved `full`/`half` read as 12/6), and every change returns the whole widget with the host's own fields
untouched. Same layout redrawn must not recreate a tile. Run `tests/platform-dashboard-browser.test.mjs` in
`public/v1`, and the host's browser tests, for changes here.

## List actions

Read [list actions](docs/architecture/list-actions.md) before adding something that
is done to a set of leads, projects or contacts, or a button that offers such things.
An action is data: a config library entry of kind `list_action` (or an organization's
own, made from a flow) that menus name by id; what it does is a handler another
library registers with `FirstMateListActions.registerHandler`, going through the
existing writers as the person. A surface never hard-codes its list: it calls
`FirstMateListActions.button` or `.bar` with a surface, a scope and a function that
returns the subjects. Menus resolve stage, pipeline, surface, platform default and are
stored with the slot overlay store; do not add another menu mechanism. Changing a
menu needs `manage_company_settings`; a menu never grants what an action does. Run
`tests/list-actions.test.ts` and `tests/list-actions-browser.test.mjs` in `public/v1`
for changes here.

## Completion and closeout

Read [closeout](docs/architecture/closeout.md) before changing how a labor list
is finished, paid out or locked, the completion widgets, or project closeout.
Finished work is **finalized** (`labor/completion.ts`), never released; a
released commitment was taken back. A finalized list is locked: every writer
that can change a labor list's lines calls `assertLaborListOpen`. Piece-rate pay
is earned on `finalized_at`. Only `reopen_finalized_work` reopens finalized work
or a closeout, always with a reason. Closeout checks read other apps through the
published data layer, warn and never block; the only thing that stops a close
is an unfinalized work order. Confirmation is the `work.completion` widget with
one `method` parameter; do not add another confirmation control. Run
`tests/labor-completion.test.ts` and `tests/closeout-completion-browser.test.mjs`
for changes here.

## Labor pay

Read [pay sheets](docs/architecture/pay-sheets.md) before changing how assignees
are paid, or how labor lists are priced. There is no
shared catalogue of priced labor tasks: each party has a pay sheet that declares
its inputs and is evaluated against a job. A sheet that reads a measurement
names a measurement schema. Evaluation is deterministic and leaves a line
unresolved rather than pricing it at zero; an agent may author a sheet but never
computes pay. Run `tests/labor-pay-sheets.test.ts` and `tests/pay-sheets-editor-browser.test.mjs` for changes here.

Read [assignee location tracking](docs/architecture/assignee-tracking.md) before
changing what the phone app records, the time clock's `tracking` answer, or the
Timesheets map, or location visit timers (an appointment type's `visit_timing`).
Locations are kept only inside a person's shifts and only while
the organization's `crew.location_tracking` switch is on; the day view reads
and never writes (road snapping is a worker task, visit timers run on upload).
Run `tests/assignee-tracking.test.ts` and
`tests/assignee-tracking-visit-timers.test.ts` for changes here.

Read [time clock edge cases](docs/architecture/time-clock-edge-cases.md) before
changing clock-out, reminders, the automatic clock-out or how a shift's end time
is settled. A shift whose end time is not confirmed (`clock_out_review.status`
`open`) is never approved or paid; a settled stop time is an ordinary
`corrected` audit entry and the original punch is never changed. Every
threshold is an organization setting whose default is config library data. Run
`tests/time-clock-edge-cases.test.ts` and `tests/crew-notifications.test.ts`.

Read [pay rules](docs/architecture/pay-rules.md) before changing how anyone is
paid, payroll earnings, pay runs or time clock pay. Earnings are derived: a pay
rule declares its inputs as selections over published data, runs in the sandbox
and returns what was earned; a refresh posts only the difference to the ledger
and never edits a posted entry. Rules are grouped into pay plans and assigned,
added, removed or overridden per payee, all effective-dated. Any assignee can be
a payee. Who is paid for a role on a project is an assignee custom field on the
project; do not add payee lists, commission settings on scope templates, or
code that posts pay directly from an event. A formula that cannot be evaluated
leaves the earning unresolved, never zero. Run `tests/pay-rules.test.ts` and
`tests/pay-sources.test.ts` for changes here.

Read [assignees](docs/architecture/assignees.md) before changing who work is
assigned or committed to, units, commitments, delivery or availability. Say
**assignee** for a person, group of users or outside company that work can be
assigned to; `work_resource_ref`, "assignable subject" and "subject" are older
names for the same thing and stay only where they are stored. "Crew" is not a
platform word: what a group or unit is called comes from the terminology system,
so do not write it into contracts, field names or fixed copy. A commitment is a
frozen copy and is never edited. Delivery code runs in the sandbox and only
returns steps. A commitment says nothing about when anyone is free. Run
`tests/labor-commitments.test.ts` for changes here.

## Payroll app

Read [the Payroll app](docs/architecture/payroll-app.md) before changing `public/libraries/apps/payroll`, its widgets,
what waits on a person (`payroll.attention`) or a payroll suggested question. Every screen is built from `core.js` and is
the same in the tab, on a dashboard and beside the assistant: data comes from its store, what a person may do from
`ACTIONS`, writes go through `perform`, and no screen works out or guesses an amount. Lists use the shared
[data grid](docs/architecture/data-grid.md), whose columns are config library data (`collection_view`), and what a row
opens uses the [side panel](docs/architecture/side-panel.md); never write a second one. Payroll has no agent or AI button
of its own: a new control is also a published action with a description the assistant can follow. Run
`tests/payroll-attention.test.ts`, `tests/payroll-assistant.test.ts`, `tests/payroll-upcoming-equality.test.ts`,
`tests/payroll-back-pay-payments.test.ts`, `tests/payroll-held-corrections.test.ts`,
`tests/payroll-off-cycle-reopen.test.ts`, `tests/payroll-branch-writes.test.ts`,
`tests/config-library-collection-view.test.ts`, `tests/payroll-app-browser.test.mjs`,
`tests/payroll-app-people-browser.test.mjs` and `tests/payroll-widgets-browser.test.mjs` in `public/v1` for changes here.

## Assignee base and roster

Read [the assignee base and the roster](docs/architecture/assignee-base.md)
before changing what every assignee has, the assignee directory, who is on a
piece of work, time off or staffing requirements. The three kinds (user, group
of users, outside company) keep their own stores and share one contract in
`public/v1/assignees/`, filled by one adapter per kind; ask a **trait**
(`has_members`, `has_login`, `external_link`, `splits_pay`), never the kind.
"Capability" is not a word for these: it means what kinds of work an assignee
can do (`labor/capabilities.ts`). A shared field is read from the home it
already had; do not copy it into the base record. **Kind** is which of the
three. **Types** are always `type_ids`, a list: a user's types are their access
roles (there is no user type and no user type list), a group has exactly one
type (its `kind_id`), and an outside company has zero or more company types.
Ask `assigneeTypeIds`. Permission defaults belong to the group type: its
`member_role_ids` are added to a user when they join a group of that type, on
every path that adds a member, and nothing is removed when they leave; setting
them needs `manage_company_user_permissions`. Pay attaches to types, never to
tags. An assignment is a list of entries that
add or remove an assignee, each optionally for part of the work; who is on the
work is the roster resolved from it, with time compared as exact intervals and
a person in two groups counted once. What is true of a person is an ordinary
user field and rolls up to groups in the data layer; do not bless a field.
Every assignee has `branch_ids` ([branches](docs/architecture/branches.md)). A
**staffing requirement** is a count and a condition in the one condition
contract; "requirements" alone means what a job needs done. Unmet staffing
requirements and conflicts warn; a save is refused only when an
organization or assignee sets double-booking to block. Run `tests/assignee-base.test.ts`,
`tests/assignee-roster.test.ts` and `tests/assignee-base-store.test.ts` for
changes here.

## Branches and regions

Read [branches](docs/architecture/branches.md) before changing branches,
regions, where departments live, who belongs to which branch or what anyone
may see of other branches. The hierarchy is organization -> optional flat
regions -> branches -> departments. Say **branch** and **region** in code; the
UI words come from the terminology system. A department belongs to one branch;
there are no department categories and no organizational units (divisions). A
user, group or outside company belongs to one or more branches in the home it
already had (`branch_id` plus `branch_ids`; a company with none works in every
branch). Multiple branches is the `platform.multiple_branches` feature; with it
off, or with one branch, the default branch is implicit, needs no name and
nothing about branches shows. **Branch scope:** with more than one branch,
People data and its writes are limited on the server to the caller's own
branches unless they have `view_region_branches`/`manage_region_branches` or
`view_all_branches`/`manage_all_branches`; scope only removes, it never grants.
`organization-structure.ts` stays the one structure resolver. Run
`tests/branches.test.ts` and `tests/organization-structure.test.ts` for
changes here.

## Requirements and coverage

Read [requirements](docs/architecture/requirements.md) before changing what a
job requires, how a line accounts for it, capabilities, or the Requirements
tray. A project has two lists that carry money (materials and the work order)
and requirements, which carry none. What a project requires is the sum of its
scope artifacts (ledger sets published by an accepted document, added by hand
or built by an agent) and never comes from the scope set, which only says what
a kind of work could include and how it is sized. A work item or function has one shared
definition in `platform/publication/work-items.ts`, sized from measurements and
never priced; the dictionary only grows. Coverage is read from the lists as
they stand: a generated line carries what it pays for, and a pay sheet maps pay
to work with `covers`, `work` and `provides`. Work is counted once: use the
measurement partitions to tell a line that pays from one that adjusts, and do
not add parts of different partitions together. A warning never blocks. Run
`tests/work-requirements.test.ts` for changes here.

## Project change history

Read [project change history](docs/architecture/project-history.md) before
adding a writer that changes a project's lists, scope or schedule, or a
generator that writes them. Every change to a project's real work is recorded
append-only by the domain writer, on the server, with its source (person,
agent, automation, module, generator or system); `history/source.ts` carries
the source, so nothing passes it by hand. A generator records its run with
`recordGeneration`, writes inside `withChangeSource({ kind: "generator" })` and
stamps `generation_id` on its lines, so what people do to generated work is
told apart from it. Read history through the `project-history` provider, never
the tables. Run `tests/project-history.test.ts` for changes here.

## Document history

Read [document history](docs/architecture/document-history.md) before adding a
writer that changes a document, a lifecycle step (send, present, sign, an
"Edit manually" override) or a new kind of document asset. Every document save
goes through `saveDocumentInstance`, which records a revision; never write the
`documents` collection another way. A lifecycle step wraps its saves in
`withDocumentChange({ cut, documentId, userId })` so they are one revision.
Revisions are checkpoints plus structural patches, rebuilt and checked by
sha256; never edit or delete a revision, and change storage only by adding an
encoding in `documents/versions/codec.ts`. Signed versions are stored whole and
the e-sign package stays the authority for what was sealed. Nothing slow
(a render, object storage, email) runs inside `withSigningLock`, which is a
database transaction: such a step holds the document with
`withDocumentWorkLock` and groups its writes in short `withSigningLock`s
("Long steps hold a lease"). Document and proposal PDFs render on the
process's shared browser (`platform/shared_browser.ts`), a page of their own
each; never launch a browser per render. Run
`tests/documents-versions.test.ts`, `tests/document-signing.test.ts`,
`tests/document-work-lock.test.ts` and `tests/shared-browser-pdf.test.ts` for
changes here.

## Weather

Read [weather](docs/architecture/weather.md) before changing storms, hail on a door or a map, the forecast, work limits or the
paid weather report. Two switches, `weather.storms` and `weather.forecast`, off by default: off means no trace (`requireWeather`,
`FirstMateWeather.on`). Every reader goes through `weather/storms.ts`, so a house has one answer; many houses are one read. Hail
on a house is an estimate and is worded as one. Sizes, colours and limits are config library data (`weather_defaults`). A limit
warns and never blocks. The forecast's pieces, settings page and widget are one set for every screen ("Forecast pieces"). Run `tests/weather-storms.test.ts`,
`tests/weather-comprehensive.test.ts`, `tests/weather-forecast.test.ts`, `tests/weather-forecast-browser.test.mjs` and
`tests/route-access.test.ts` in `public/v1` for changes here.

## Schedule events

Read [schedule events](docs/architecture/schedule-events.md) before changing
what a schedule event stores, who or what it is assigned to, how events relate
to each other, or how double-booking is checked. An event is one time range plus
the resources it uses for that whole range, in `resource_refs` and nowhere else;
anything that needs a different range is a child event (`parent_event_id` plus a
`placement`), and the parent drives it. Do not add a second field that names an
event's assignee or list, dates on a resource, or a range derived from children.
Whether an assignee is free comes from events through `assessAssigneeOverlap`,
with capacity from the assignee's units; what an overlap does (`warn`, `block`,
`allow`) is a setting of the organization and of the assignee. Run
`tests/schedule-events.test.ts` and `tests/scheduling-event-writes.test.ts` for
changes here.

## Schedule views

Read [schedule views](docs/architecture/schedule-views.md) before changing Team, the Timeline, how the schedule is dragged,
placed, undone or shown somewhere new. A view (`public/libraries/schedule-views`) draws and handles gestures; it reads and
saves only through its **source**, so the same view works in the tab, a widget and a saved view. The app draws the header.
A dragged or placed change saves at once and goes through `withScheduleUndo`. Planning a route changes who goes, never when.
Run `tests/schedule-views.test.mjs`, and `tests/scheduling-ui-contract.test.mjs` and
`tests/schedule-day-open-hover-browser.test.mjs` in `public/v1`, for changes here.

## Communications

Read [Communications](docs/architecture/communications-app.md) before changing the Communications tab, a project's
Comms tab, their widgets, the inbox read, or how a message is written and sent. There is one inbox, one conversation and
one reply box (`apps/comms/kit.js`, `kit-composer.js`); the places that show them are thin hosts, and a project's tab is
the company inbox kept to one project. Never draw a second list, thread or composer, or add something to one place only.
What the inbox shows is a view, which is data (config library kind `comms_view`); header buttons are slots. The pieces
lay themselves out by their own width, so they work on a phone, in a widget and beside the assistant. No AI buttons or
drafts of its own: the page's assistant writes into the reply box and the person sends. Run
`tests/comms-kit-browser.test.mjs` and the other `tests/comms-*.test.mjs` for changes here.

## Calendar sync

Read [calendar sync](docs/architecture/calendar-sync.md) and
[Google Calendar sync](docs/architecture/google-calendar-sync.md) before
changing how schedule events reach Google Calendar, Outlook or Apple Calendar
or come back from them. It is per person, one switch per service, in Settings ›
Connections. All three run one engine (`integrations/calendar-sync.ts`) with a
provider per service; add a service as a provider and client, never as a branch
in the engine. Edits from a calendar go through the ordinary event writers as
that person, never around them; FirstMate only touches the calendars it made.
Run `tests/calendar-providers.test.ts` and `tests/google-calendar.test.ts` for
changes here.

## Automations

Read [automation authoring](docs/architecture/automation-authoring.md) before
changing scope automations, organization rules, conditions or the Automations
Agent's tools. Conditions have one contract in `work/conditions.ts`; do not add
a second matcher. A registered automation needs a typed entry in
`work/automations/catalog.ts`. Express waits as a node `sequence`, which
compiles to timers and bindings; do not add sequencing to the engine. A template
save affects new instances only; reaching running ones is the explicit push in
`scopes/instances.ts`. Dry run is for agents and tests and is not a product UI
feature. Run `tests/automation-contracts.test.ts` for changes to these contracts.

## Automations app and inventory

Read [automations app](docs/architecture/automations-app.md) before declaring an
automation anywhere (a scope binding, trigger, timer or sequence, an
organization rule, a routing rule, a flow outcome effect, a connection
automation) or changing Settings › Automations. **Every automation you declare,
in code, a preset, a setup or an agent tool, gets a `title` and a plain-English
`description`.** Both are optional to save; never leave them out on purpose.
`explainer` is the separate customer-facing text. The inventory finds every
automation from the stores themselves: a new place that stores automations
must be read by `automations/inventory.ts`. Run
`tests/automations-inventory.test.ts` for changes here.

## Agent how-to index

Read [agent how-to index](docs/architecture/agent-how-to-index.md) before
adding or changing a recipe that tells agents how to combine capabilities into
a business task. Entries are source data in `public/v1/agents/how-tos/entries`,
one file each, listed in `how-tos/index.ts`. Agents fetch a body with
`platform_how_to_search` and `platform_how_to_read`; only ids and titles go in
the shared prompt, never an entry body. Every id a step names must be
registered. Mark a step `planned` when what it needs is not built, and verify a
recipe against the code before writing it as fact. Run
`tests/agent-how-to-index.test.ts` for changes here.

## Guided experiences

Read [guided experiences](docs/architecture/guided-experiences.md) before adding
or changing an in-app setup, tutorial, tour, or the assistant's suggested
questions. Every guide is a definition (data) played by one runtime: overlay,
modal or agentic, with triggers, variants chosen by the deterministic chooser,
progress and events kept on the server, and copy as new `gx_` language keys.
Do not add another tutorial engine, a per-app onboarding modal or progress in
browser storage. Who sees one is eligibility (capabilities, permissions,
conditions), never a configuration check. What a setup writes is a published
action run as the person. Scripted agent lines are programmatic; the real
assistant answers only when the person types. A question asked once for the
organization (what kind of company it is) is a [setup step](docs/architecture/setup-steps.md):
declared once, answered through a published action, read as published data and
`requires`d by any setup, which asks it only while unanswered; setups show no
step count. **Setups are edited live** ([editing a setup live](docs/architecture/guided-experiences.md#editing-a-setup-live)):
a setup is config library data plus one module listed in `FLOW_MODULES`; before
changing one, run `node tools/live-layer/hot-edit.mjs start <experience id>[/<step>]`
(the open setup shows a spinner beside its X), save the module through
`live-sync.mjs` and the definition through the config library (both land in the
open setup in place, no refresh), then `hot-edit.mjs done <experience id>` and
submit the module once. Never add a per-setup widget, loader or inline setup
code: every setup module says where it is with `ctx.place.keep` and reopens
there from `ctx.place.restored`. Run `tests/setup-modules-contract.test.mjs`
and `tests/guided-setup-hot-edit-browser.test.mjs` for changes to that path.
Run `tests/setup-steps.test.ts`, `tests/setup-steps-browser.test.mjs`,
`tests/guided-experiences.test.ts`, `tests/guided-experiences-dev.test.ts`,
`tests/pricebook-roofing-setup.test.ts` and
`tests/guided-experiences-browser.test.mjs`,
`tests/guided-experiences-flow-browser.test.mjs`, `tests/guided-tab-tours.test.ts` and
`tests/guided-tab-tours-browser.test.ts` for changes here.

## Offline

Read [offline](docs/architecture/offline.md) before changing the service
worker (`public/portal/sw.js`), `public/libraries/platform-offline/`,
`public/v1/platform/offline/`, an offline contract, or native file storage and
background upload. The service worker is the one interception point: do not
wrap `fetch` in an app or add another cache. A write works offline only
through a contract in `platform-offline/contracts/`; anything else fails
offline with `offline_unavailable` and is never reported as saved. Records
created offline use ids made on the device, and queued changes are replayed
with their idempotency key. Saved data and the queue belong to one person in
one organization. Online behaviour must not change, the realtime stream is
never intercepted, and no page reloads by itself. What people see of offline
is `platform-offline/offline-ui.js` (one indicator, one tray): an app marks a
waiting record with `PlatformOfflineUI.waitingBadge({ record })` and opens the
tray with `PlatformOfflineUI.open()`, and never draws its own offline banner
or sync list. A document made or edited offline is still saved by
`saveDocumentInstance` when it syncs, and the page never shows a total the
device computed: it shows the server's last figures, marked. Run
`tests/offline-core.test.mjs`, `tests/offline-sw-browser.test.mjs`,
`tests/offline-ui-browser.test.mjs`, `tests/offline-photos.test.mjs`,
`tests/offline-photos-browser.test.mjs`,
`tests/offline-native-uploads.test.mjs`,
`tests/offline-idempotency.test.ts`, `tests/offline-assets.test.ts`,
`tests/offline-routes.test.ts`, `tests/offline-photos.test.ts` and
`tests/offline-contracts.test.ts` for changes here.

## Frontend performance: one thread on a phone

Read [frontend performance](docs/architecture/frontend-performance.md) before writing browser code that runs
on every page, in a project window, during a gesture or animation, or on a timer. The portal, every project
window frame and the spare frame share **one main thread**, and a phone is about four times slower than this
machine, so work anywhere delays a finger everywhere. A sideways drag sets `touch-action: pan-y` on every
scroller inside it and moves the element with `translate`, never a custom property on a container. Read layout
once, then write; write an attribute only when it changes; a measure pass that finds nothing changed writes
nothing. No broad `:has()` (descendant argument, or anchored on body, `.r-overlay`, `.r-tab-content`, `*`): set
a class from the JS. Poll only with `PlatformAttention.every()`, never `setInterval`, so unseen documents
(the spare, minimized or covered windows, a hidden tab) do nothing. A MutationObserver watches the smallest
root and filters its records. A project window loads only what its tabs use (`portal/project-document.php`).
Load portal files with `?v=<?= portalAssetVersion(...) ?>`; a script runs once per document (compare paths
without `?v=`). Caches hand out shared data, never a `structuredClone` per call, and list endpoints return only
what their picker shows. Start slow things (the camera) on the tap and never poll for readiness. No `backdrop-filter` behind full-screen windows or at phone widths. Measure with
`tools/frontend-perf/` (phone, CPU 4x) before and after any change to these paths, and put the numbers in the
issue. Run `tests/css-has-guard.test.mjs`, `tests/hidden-documents-polls.test.mjs`,
`tests/hidden-documents-idle-browser.test.mjs`, `tests/window-manager-backdrop-perf-browser.test.mjs`,
`tests/project-window-load-budget-browser.test.mjs`, `tests/camera-fast-open-browser.test.mjs` and
`tests/script-runs-once-browser.test.mjs` for changes here.

## Background refreshes patch, never redraw

Read [incremental refresh](docs/architecture/incremental-refresh.md) before
writing or changing anything that re-reads data the person did not just ask
for: a poll, a refetch on focus or visibility, a realtime handler, a
`fm:*:refresh` listener. Such a refresh compares the new data with what it
last applied, record by record (id plus revision or the drawn fields, never
signed URLs, read times or "x ago" text), does nothing when nothing changed,
and otherwise inserts, removes or updates only the rows and cards that
differ, through the app's per-row renderers or `PlatformUI.patchChildren`. It
never sets `innerHTML` on, or re-renders, a whole list, panel or app: that
closes open menus, loses scroll and focus and flickers. While a menu, popover
or input in the region is in use, it waits or patches around it. A full
redraw from a background refresh is not accepted in review. Run
`tests/platform-ui-patch-browser.test.mjs` (with `CHROME_PATH`) for changes
to the helper.

## Shared reads: fewer requests for the same answers

Read [shared reads](docs/architecture/shared-reads.md) before changing how browser code asks the server for data
at page start, `PlatformAPI.request`, or `/v1/platform/reads`. Identical GETs in flight at once are one request and
each caller gets its own copy; nothing is cached afterwards. A library that sends its own requests calls
`(globalThis.PlatformAPI?.fetch || fetch)(...)`, never a wrapped global `fetch`. Reads a page makes many of at once
(start-up facts, one card per row) go out together with `PlatformAPI.readTogether(paths)` and are then read the
ordinary way; the server answers each part by calling that path's own route as the caller, so add a route to
`READ_ROUTES` only when it is a plain JSON GET, never a stream, file, large list or `/auth/` route. Every caller
must get exactly the answer its own request would have got. Measure a page start with
`public/v1/scripts/measure-page-start.ts` before and after. Run `tests/platform-api-shared-reads.test.mjs` and
`tests/platform-reads.test.ts` in `public/v1`, and `tests/offline-core.test.mjs`, for changes here.

## Paged lists

Read [paged lists](docs/architecture/paged-lists.md) before listing an organization's projects or users, changing
what the portal's project list shows or how it orders, or adding a collection that needs a paged list. A list is
read with `queryDocuments` (pages, filters, order and counts from the list keys `upsertDocument` writes with each
document); never write SQL for one and never read a whole collection to show a page of it. The projects keys are a
copy of the portal's list rules in `portal/scripts/core.js`: change both, bump the deriver's `version`, and keep
`tests/project-list-keys-parity.test.ts` passing. Who may see a row is a filter on the query, before the cut. A
project card (`view=card`) is never saved: it is marked, and the write routes refuse it. Tell pages about changes
with the `projects.changed` event, not a timer that reads the list again. Run
`tests/paged-lists-postgres.test.ts` and `tests/paged-list-routes-postgres.test.ts` (with
`tests/run-embedded-postgres.mjs`), `tests/project-list-keys-parity.test.ts`,
`tests/portal-paged-project-list.test.ts` and `tests/projects-selection-browser.test.mjs` for changes here.

## Company cache

Read [company cache](docs/architecture/company-cache.md) before changing what
is read through `companyCached`, a table its reads use, or how those tables are
written. Company data is reused across requests while the organization's
version is unchanged; database triggers bump the version on every write, so a
cached read may use only tables (and rows) listed in `COMPANY_VERSIONED_TABLES`,
each with its trigger installed where the table is created. Never cache
sessions, identities or per-user secrets. Run
`tests/company-cache-postgres.test.ts` and `tests/postgres-request-usage.test.ts`
for changes here.

## Provider apps and QuickBooks

Read [provider apps](docs/architecture/provider-apps.md) before adding a service
that every organization signs in to through one FirstMate-registered app, and
[QuickBooks](docs/architecture/quickbooks.md) before changing what is sent to
or read from QuickBooks Online. The app's client and webhook secret come from
server config, never from an organization; each organization's tokens stay in
the connection vault and its account context (the realm id) on its connection.
App-wide webhooks only reach connections whose own context names the account,
and adapters read the changes themselves. A connection never switches to a
different outside account. Payroll does not go to QuickBooks: it is the
payroll CSV exports. Run `tests/quickbooks.test.ts` for changes here.
Read [Meta connections](docs/architecture/meta-connections.md) before changing
Facebook, Instagram or Threads sign-in, posting or lead ads: a network posts
automatically only through a registered social publisher
(`social/publishers.ts`) for a connected account, and every other network stays
manual. Run `tests/meta-connections.test.ts` for changes here.

## Texting compliance

Read [texting compliance](docs/architecture/sms-compliance.md) before adding anything that texts a customer, a default
or template with a text in it, or changing the texting registration, STOP and START, or consent. Every text goes through
`sendCommunication`; a number that opted out is refused everywhere (`sms_opted_out`), and the first text to a number gets
the opt-out line on the server. No default has words that go out in a business's name: it ships empty and nothing is sent
until the business writes it. Everything a registration sends is in the agreement document the business ticks one box for;
submitting without it is refused. Run `tests/sms-opt-out.test.ts`, `tests/sms-own-words.test.ts` and
`tests/sms-setup.test.ts` for changes here.

## Realtime: one stream per page

Read [realtime](docs/architecture/realtime.md) before adding anything that
pushes from the server to a page. A page holds one long-lived connection, the
platform event stream. Publish facts with `publishRealtimeEvent`; carry live
per-page state (presence, collaboration) as a channel registered with
`registerRealtimeChannelKind` and watched with `PlatformRealtime.watchChannel`.
Never create an `EventSource`, `WebSocket` or streaming `fetch` in browser
code, and never add another `text/event-stream` endpoint: browsers allow six
connections per site across all tabs, and each extra stream silently starves
ordinary requests. Run `tests/realtime-single-stream.test.ts` and
`tests/view-presence-client.test.mjs` for changes here.

## Agent navigation

Read [agent navigation](docs/architecture/agent-navigation.md) before changing how the assistant moves the person
around the UI (`platform_navigate`, `public/libraries/navigation/platform-navigator.js`). Every click the navigator
makes is highlighted first and then is the page's own control (a link, row, tab, tray or minimize button); it never
owns history (`Portal.navigation` does) and never closes a project window to make room, it minimizes it. It only
goes to apps the person has (`Portal.tabs.list()`); navigating grants nothing. Respect `prefers-reduced-motion`.
Run `tests/agent-navigation-browser.test.mjs` and `public/v1/tests/assistant-navigation.test.ts` for changes here.

## App Studio: an organization's own apps

Read [App Studio](docs/architecture/app-studio.md) before changing `public/v1/app-studio/`,
`public/libraries/app-host/`, `public/libraries/apps/app-studio/`, `public/app-kit/`, or the `app` caller in the
publication layer. A custom app is an organization's own code. It **always acts as the person using it**, never as
whoever wrote or published it, and only through operations its manifest declares: the gateway
(`app-studio/gateway.ts`) and `authorizePublication` both refuse anything else, and publishing is refused for
anything the publisher could not do themselves. Never give an app, the assistant or an outside agent a way around
that: no route that takes an app's word for who it is, no tool that publishes, shares an app or gives a permission,
and no reading of app code or app data outside its organization. App code runs only in the sandboxed frame
`libraries/app-host` creates (no `allow-same-origin`, a policy with no network); never mount custom code in the
portal page, add `allow-same-origin`, or loosen `shell.html`'s policy. The content host (`1m8usercontent.com`,
`APP_STUDIO_CONTENT_ORIGIN`, off unless set) serves that frame's document and nothing else: never add another
address, a cookie or a sign-in to it, and keep the `srcdoc` fallback, which is what runs offline. A permission given in one app
(`app_studio_grants`) is off until given, only by someone who holds it, and never widens anything outside that app.
The kit (`public/app-kit/v<N>/`) is what apps run on: a frozen version never changes (copy it to the next number;
`node tools/app-kit/freeze.mjs`), FirstMate's own libraries are never loaded into a frame, and the kit's documents
are the only description of FirstMate a model gets besides the live catalog, so keep them exact. Published apps join
App experience through `registerOrganizationAppSource`; do not add them to `appDefinitions()`. Run
`tests/app-studio.test.ts`, `tests/app-host-browser.test.ts`, `tests/app-studio-browser.test.ts`,
`tests/app-studio-stress.test.ts` and `tests/app-kit.test.mjs` for changes here.

## Dev console

Read [dev console](docs/architecture/dev-console.md) before adding a development
control to a page. Every development control is a section of the one dev console
tray (`public/libraries/dev-console`), shown only to the development tools audience
on development; do not add another floating pill, bar, dropdown or hidden shortcut.
On a desktop the page is docked beside the tray (`dock.js`), never covered.
Run `tests/dev-console.test.ts`, `tests/guided-experiences-flow-browser.test.mjs`,
`tests/development-layers-browser.test.mjs` and
`tests/dev-console-dock-browser.test.mjs` for changes here.

## Feature flags

Read [feature flags](docs/architecture/feature-flags.md) before changing how an
organization's flags are read or written, or rolling one out. A flag is an
organization switch, never who sees an app. Ctrl+Shift+F on any
`/measure/internal` page opens the console; agents use
`node tools/feature-flags/cli.mjs`: agent machines on dev hold their own key
(`sh tools/feature-flags/enroll.sh agents:<machine>`, never ask for one), and a
production key is created only by a platform administrator.
Percentages are evaluated when read, never written per organization. A stored
`false` is not an explicit off: only the console's value is. Who orders exterior
reports is `firstmeasure.exteriors`, not the `FIRSTMEASURE_FULL_HOUSE_*` env,
which gates staff drafts and training. Run `tests/feature-flags.test.ts` for
changes here.

## Requests to FirstMate

Read [requests to FirstMate](docs/architecture/product-requests.md) before changing how people send FirstMate an idea, a
problem or a question, the staff Requests page, or its API. Sending is one published action (`product-requests.submit`)
from one form; never add a second form, a mailto or a contact box. A request is the person's words and never changes; staff
merge **topics**, and how many companies asked is counted, never stored. An organization reads only its own and never where
a request stands. Types and statuses are config library data. Agents read and sort them with
`node tools/product-requests/cli.mjs` (`sh tools/product-requests/enroll.sh agents:<machine>` gives this machine its dev
key; never print, copy or commit it). Run `tests/product-requests.test.ts`, `tests/product-requests-callers.test.ts`,
`tests/product-requests-cli.test.ts`, `tests/product-requests-form-browser.test.mjs`,
`tests/product-requests-staff-browser.test.mjs` and `tests/request-widgets-browser.test.mjs` in `public/v1` for changes here.

## AI usage

Read [AI usage](docs/architecture/ai-usage.md) before adding a call to an AI provider or changing what is recorded.
Every provider call is a row in the internal AI usage ledger: call OpenAI through `requestOpenAIResponse`
(`src/openai/responses.ts`) and name the `purpose` in its `usage` option, or record a direct call with
`recordAiUsage`. Work with no request names its organization with `withAiUsage`. Prices are config library
entries (`ai_model_price`), never code. The report (`/v1/internal/ai-usage`) is for staff administrators only and is
never shown to an organization or used for its billing. Run `tests/ai-usage.test.ts` for changes here.

## Session replay

Read [session replay](docs/architecture/session-replay.md) before changing what
pages record, who is recorded, the replay viewer, or anything `platform-api.js`
loads on every page. Who is recorded is a platform mode (off, only those listed,
everyone) plus rules for people and organizations in `session-replay/targeting.ts`;
nothing records until someone is listed. It is not an organization capability:
only platform administrators set it or read replays, and every change is logged.
Apps never mark elements for tracking: add `data-fmr-mask` to a field that must
not be recorded and `data-fmr-ignore` to UI that must not appear in replays.
The recorder posts chunks; it never opens a stream. Bump the `?v=` values when
a library file changes. Archives are lossless and pinned to
their vocabulary versions: never change how a stored archive decodes (a new
writer gets a new `ARCHIVE_FORMAT`), and keep customer text out of the platform
vocabulary. Run `tests/session-replay-browser.test.mjs`,
`tests/session-replay.test.ts` and `tests/session-replay-archive.test.ts` for
changes here.

## Photos, Activity and Team

Read [feed views](docs/architecture/feed-views.md) before changing the Photos app, how photos, activity or team posts are read or
drawn, the photo viewer, a gallery, or their widgets. They are kinds of view, like the CRM's: one declaration each
(`crm/kinds/`) and one renderer each (`libraries/view-kinds/`) that the Views app, the Photos app, a project, a contact, Docs, a
channel, a dashboard and the assistant all mount. Never write another photo grid, viewer, feed or composer. Pages are read with a
cursor and every row is checked for the person asking; never read the whole history. Every event type that can be a line has a
sentence, or is left out by a rule with its reason. Team posts are on by default and one switch turns them off everywhere. What
is posted by itself is config library data (`team_post_event`). Run `tests/view-kinds.test.ts`, `tests/team-posts.test.ts`,
`tests/photos-app-browser.test.mjs`, `tests/photo-gallery-browser.test.mjs` and `tests/team-view-browser.test.ts` in
`public/v1` for changes here.

## Images read straight from storage

Read [images read straight from storage](docs/architecture/media-direct.md) before changing how a page gets a
picture's address, the media file routes' redirects, `direct_urls` on media records, profile photo thumbnails or
resizing a photo before upload. A signed bucket URL is minted only with a record its route has just authorized, in
that organization (`platform/media_direct.ts`), only for raster images, and is never stored. Draw an `<img>` in a
grid with `PlatformAPI.media.imageUrl`; anything that reads the bytes (fetch, canvas, download, video) uses
`fileUrl`, because the bucket answers no CORS headers. Show a thumbnail variant, never the original, in a list or a
message. `media.upload`'s `resize` is for photos only and never for a file that is the record. Run
`tests/media-direct.test.ts` and `tests/route-access.test.ts` for changes here.

## Photo search by content

Read [photo search](docs/architecture/media-search.md) before changing how photos are
indexed or searched by what is in them. Each photo is embedded once per
organization into `platform_media_embeddings` (pgvector) with its project as a
column: a project search is the same index filtered, and a move never embeds
again. The worker's `media-search-index` task keeps it current from
`platform_media.updated_at`; never embed from an upload route. Results pass the
Photos app's own visibility (`resolveFeedSource`, the project's photo list). Photos
and searches must use the same model (`model` on every row). Run
`tests/media-search.test.ts` for changes here.

## Session replay search

Read [session replay search](docs/architecture/session-replay-search.md) before
changing how recordings are indexed or the tools a language model uses to
question them. The index is derived from recordings alone and can always be
rebuilt (bump `INDEX_VERSION`); recordings stay exact and are only opened to
drill into a moment. Element and screen ids must stay stable across sessions
and organizations. Field values never enter the index. Tools are for platform
administrators, or a coding agent holding an access key one of them created
(MCP at `/v1/platform/session-replay/mcp`); a key opens the search tools and
nothing else. Run `tests/session-replay-insights-browser.test.mjs` and
`tests/session-replay-agent-access.test.ts` for changes here.

## Signup journey

Read [signup journey](docs/architecture/signup-journey.md) before changing
signup workflows, their pages, how a new organization's flags are set, or the
Signup Suite. Each layer (incoming, signup, configuration, setup) is code; the
platform only records it. Every app flag change is recorded by the storage
writers themselves, so set flags through the ordinary writers and never record
them by hand; signup ends with `closeSignup`. Journey variables are loosely
typed and may be missing: read them with the `variables.ts` helpers (or
`ctx.journey` in a signup page), never by raw comparison, and declare a key in
`signup-journey/declarations.ts` (after checking it is not there) before
reading it. Run `tests/signup-journey.test.ts` and
`tests/signup-suite.test.ts` for changes here.

## Marketing pixels

The TikTok Pixel is printed on every customer portal page and landing page
variant from one include, `public/portal/tiktok-pixel.php`
(`<?= fm_tiktok_pixel() ?>` in `<head>`); never paste the snippet into a page.
A new portal page or variant with the Meta Pixel or Google tag needs it too.
That include also sends TikTok's `CompleteRegistration`, from the signup
widget's `firstmate:auth-success` with `first_login: true`; the widget never
calls `ttq` itself, because the website embeds it and counts signups with its
own listener. `portal/login.php` has its own signup form and calls the include's
`window.firstmateTikTokCompleteRegistration()` (same once-per-page guard) beside
each Meta `CompleteRegistration`, only when the API answers `first_login: true`.
Run `tests/portal-tracking-pixels.test.mjs` for changes here.

A TikTok Purchase is sent from the server only (`platform/tiktok-events.ts`),
beside the Meta Conversions API purchase: once per paid credit checkout, when
its credit is committed; spending credit is not a purchase. It is queued and
delivered with retries, never inline in checkout; the access token is
`TIKTOK_EVENTS_ACCESS_TOKEN`, and a Stripe test payment is sent only with
`TIKTOK_EVENTS_TEST_EVENT_CODE`. Run `tests/tiktok-events.test.ts` and
`tests/stripe-credit-fulfillment.test.ts` for changes here.

## Shared PDF runtime

The worker renders report PDFs in headless Chrome (`firstmeasure/pdf_runtime.ts`).
Chrome closes its DevTools connection, and the browser with it, on any message
over 100 MB, and a snapshot with many photos is tens of MB. Send large values
to the page with `sendJsonToPage` and read them back with `readStringFromPage`;
never pass a snapshot or a PDF as one `page.evaluate` argument or result. Run
`tests/pdf-runtime-transfer.test.ts` (with `CHROME_PATH`) for changes here.

## Production run fast path

A production release that changes nothing Node runs or reads is activated by
switching `current` and reloading PHP-FPM, without restarting Node or waiting at
the compatibility gate ([DEPLOYMENT.md](DEPLOYMENT.md#production-run-fast-path-no-node-change)).
Node keeps reading files from the release it started in, including some under
`public/measure/internal` and `public/portal` (the PDF runtime's editor scripts,
landing pages); `deploy/digitalocean/release-node-fingerprint.py` lists them.
When server code starts reading another file there, add it to that list. Run
`tests/release-node-readers.test.mjs` and `tests/release-fast-path.test.mjs`
for changes here.

## Project overview

Read [project overview](docs/architecture/project-overview.md) before changing the project window's Overview tab
(`apps/project-overview/`), its tiles or its layout. What it shows is a layout (data): the default is the config
library entry `project_overview_layout/default`, a person's own is their preferences, changed by them or their agent
through `overview.layout.save`. Add a tile kind in `platform/overview/layout.ts` and the app's renderers together;
never put markup or script in a layout. Brand colour only, no scrolling on a desktop. `project-map` keeps the report
order's map. Run `tests/project-overview-layout.test.ts` for changes here.
The field app's job view (crew Visit tab, `apps/crew/job-layout.js`) is the same layout on the `crew_job` surface,
keyed by board; the organization's layouts and any one person's are set only by someone with `manage_company_settings`
(`job-view.layout.*`, section "The crew job view"), never by the assignee. Run `tests/crew-job-layout.test.ts` too.

## Project window content ownership

Read [project content layout](docs/architecture/project-content-layout.md) before changing project modal tabs or sidebars. The project details tray (`#rDetailsTray`) owns the project-details form and measurements; Overview is just the overview. Other apps own their own content rails. There is no configurable shared modal left region or left-column override API; do not recreate one.
