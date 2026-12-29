# Slots: every row of buttons is data

Status: designed 2026-11-27 (Jack's decision of the same day); the library is built (below, "What is built"),
the AppChrome apps draw their headers through it, and seven slots are migrated (below, "Migrated slots").
Sibling designs: [flows](flows.md)
(what an item can start), the slot inventories (which slots exist today) and the edit mode design
(how a person changes a slot on the page).

## What is built (2026-11-27)

| Piece | Where |
|---|---|
| Contracts (zod, JSON Schema), styles, declarations, handler/control/source ids | `public/v1/platform/slots/contracts.ts`, `styles.ts`, `registry.ts`, `handlers.ts` |
| `resolveSlot` (server) and its generated browser copy; the browser condition contract | `slots/resolve.ts` → `libraries/app-runtime/slot-resolve.js`; `work/conditions.ts` → `libraries/conditions/conditions.js` (`npx tsx scripts/build-browser-conditions.ts`; a test fails on drift) |
| Save checks (defaults, library and organization overlays) | `slots/validate.ts` |
| Overlays: `platform_slot_overlays` + append-only `platform_slot_overlay_revisions`; the one writer `saveSlotOverlay` (validates, 409 on a lost update, announces `platform.slots.updated`) | `slots/store.ts`, `slots/service.ts` |
| Routes (all `config.access: "customer_or_staff"`) | `slots/api.ts`, registered under `/v1/platform` in `src/app.ts` |
| Config library kinds `slot_defaults` and `slot_overlay` (the edit mode's library destination) | `config-library/kinds/slot_defaults.ts`, `slot_overlay.ts` |
| `AppSlots`: mount, `header`, `items`, handlers/controls/sources, dispatch, menus by keyboard, fitting (labels → icons → More), realtime redraw, edit mode registration | `libraries/app-runtime/app-slots.js`, loaded by `portal/index.php` and the app manifest before app bundles |
| Every open and locked style with its measured look and variants (`look`: height, radius, type, border, fills per emphasis, label mode, icon size, gap, divider, badge, threshold, phone form; `slotLook(style, variant)`) | `slots/styles.ts`; the browser gets each slot's look in `declarationsForClient()` and writes it as custom properties (`--fm-slot-h`, `--fm-slot-primary-bg`...) read by zero-specificity rules, so legacy classes still win |
| Item kinds `segmented`, `popover`, `filter`, `select`, `date_range`, `toggle`, `status`, `control` beside `button`, `menu`, `search`; fields `pinned`, `overflow_priority`, `presentation` (per slot width: label, icon, overflow, hidden), `badge`, `busy`, `locked`, `autosave_exempt`; emphasis `danger` | `contracts.ts`, checked in `validate.ts` (a popover, filter, select, date range or toggle names a handler; an organization adds no status or control and pins or locks nothing; a locked item, and every built-in item of a locked style, is restyle-only: `slot_item_locked`), ordered in `resolve.ts` (`pinned`, `max_items`) |
| Runtime item sources: `AppSlots.source(id, fn | { items(ctx), subscribe(notify) })`, `AppSlots.invalidate(id)`; a source's items are data under the same overlay | `app-slots.js` |
| `AppSlots.adopt(row, slotId, { part, context })` and `AppSlots.legacy(slotId, itemId)`: mount a slot over a row an app's template drew, each child one item's markup, exactly as drawn; parts that are not buttons are `control` items naming `platform.adopted` | `app-slots.js` (below, "Migrating a template-drawn row") |
| `AppChrome.header`, `.tabStrip`, `.fitStrip` forward to the `app_header` and `tab_strip` renderers (`AppSlots.chrome`), with their CSS and the `app-tab-strip` element; `header({ end, context })` draws a declared slot in the tools with the app's `actions` as its fallback | `app-slots.js`; `app-chrome.js` keeps groups, sub-tabs and the layout dialog. Pages and harnesses that load `app-chrome.js` load `app-slots.js` too |
| Published data `slots.slot` (what a person sees on a device, given the slot's declared context fields; sources listed as unresolved) and `slots.overlay`, action `slots.saveOverlay` (`manage_company_settings`, idempotent, the same writer as the route) | `slots/publication.ts`, registered in `publication/bootstrap.ts`; Settings' entry in `publication/coverage.ts`; bundles in `permission-bundles.ts` |
| Language keys for every key a slot names | `npx tsx scripts/slot-language-keys.ts --write` adds the missing ones to `platform/localization/catalog-source.json`, then `npm run localization:build` |
| Before/after pixel diff | `tools/slots/compare-screenshots.mjs` |
| Tests | `tests/slots-contracts.test.ts`, `slots-resolve.test.ts`, `slots-defaults.test.ts`, `slots-api.test.ts` (routes and the publication), `slots-browser.test.mjs`, `slots-migration-<app>-browser.test.mjs` (one per slot, helpers in `tests/helpers/slots-migration.mjs`) (in `public/v1`) |

Flow actions call `FirstMateFlows.open(flow_id, { source })`. Converging each migrated slot's legacy classes into its
style's look is a later, visible change per slot.

### Migrated slots

Each proven in `tests/slots-migration-<app>-browser.test.mjs` (one file per slot; helpers in `tests/helpers/slots-migration.mjs`) at 1440, a 760 px panel and 375, in each state its
conditions produce: the same markup and 0 px of difference (`SLOTS_SCREENSHOTS=1` writes
`output/slots/<slot id>/before-*.png`, `after-*.png`, `diff-*.png`). Defaults are `tests/fixtures/slots/<slot id>.json`,
written to the config library with the CLI.

| Slot | Point | App file | Items (built-in; `control` = adopted, the app keeps drawing and binding it) |
|---|---|---|---|
| `projects.header.end` | My Projects | `apps/projects/viewer.js` | views (segmented), manage_view |
| (AppChrome apps) | wave 0 | `app-runtime/app-chrome.js` | Partners, Financials, Payroll, Communications, call scripts, channels: header and strip markup unchanged |
| `project.operations.header.end` | P25 | `apps/materials/project.js` | new_category, icon_toggles (control `materials.icon_toggles`: the units toggle), regenerate (handler `materials.regenerate`; while the defaults have no `regenerate` item it stays inside the control), work_order_* (source `materials.work_order_actions`), reserve_equipment, order_materials, schedule_job, closeout (`when` work order lines > 0; handler `materials.closeout` until the closeout flow), settings. GP-376: everything but the units toggle, Order Materials, Schedule and the organization's own buttons is in the More (⋯) menu by default (`presentation` in the defaults; the work order items through the library overlay `slot_overlay/project.operations.header.end`, fixture `tests/fixtures/slot-overlays/`) |
| `financials.header.end`, `project.financials.header.end` | GP-750 | `apps/finance/app.js` | attention (the count is the handler's badge), new, export, settings (company only). Each is hidden by its handler for someone who may not use it |
| `payroll.header.end` | GP-743 | `apps/payroll/app.js` | attention (`when` payroll.attention > 0; the count is the handler's badge), export, settings. Each is hidden by its handler for someone who may not use it. A pay run's steps and the Timesheets tools are not slots: a run's one button follows the server's state of that run, and the same row is on screen several times (the tab, a dashboard, the assistant) |
| `comms.lists.toolbar` | new | `apps/comms/workspace.js` | Call lists' row (GP-749): start calling, how the calls are dialed, add a person, edit the list |
| `project.comms.header` | P42 | `apps/comms/project.js` | the whole head row: icon, channels, spacer, send, search (controls), settings |
| `project.customer_portal.header.end` | P43 | `apps/customer-portal/project.js` | sync, preview (controls: the preview is a link the app keeps current) |
| `project.checklists.header.end` | P44 | `apps/checklists/app.js` | settings (`pinned: first`, as today), department (control), new_checklist, new_audio |
| `contacts.header.end` | My Contacts | `apps/contacts/app.js` | count, views, type_filter, manage_view (controls), import, new_contact |
| `photos.gallery.toolbar` | P30, P34, C13, C15 | `apps/photos/feed.js` (`renderLocal`) | search, density, tags (controls `photos.gallery_part`), the host's `toolbarActions` (source `photos.gallery.toolbar_actions`: Docs' shown, new_document, new_folder), upload; nine consumers proven (Trash, uploaded media, contact media and docs, receipts, company Documents, project Docs and Photos, channel Files) |
| `photos.gallery.dock` | P31, C14 | `apps/photos/feed.js` (`syncDock`) | selection (count, Clear, Select all), actions_separator, the host's `selectionActions` (source `photos.gallery.selection_actions`: move, trash, pin_top, share/unshare_customer_portal) and more in the `host` group's element (`group_wrappers`: `.pf-seldock-group`, `role="group"`), primary_separator, download (with its menu), restore, delete_separator, delete, delete_forever. `menu: 'more'` is `overflow_priority: 0`, listed in the dock's own More menu from the resolved items. The dock element is the slot and keeps `role="toolbar"` |
| `documents.viewer.rail` | C19 | `doc-viewer/firstmate-doc-viewer.js` (`renderRail`) | the `host` section: host_heading, the host's `actions` (source `documents.viewer.host_actions`; a link action is a control); the `document` section (`data-fmdv-document-actions`): document_heading, edit, send, pdf, project, void. Both sections are group wrappers; the slot is a column in the rail with its 14 px gap |
| `documents.studio.list` | — | `apps/documents/studio.js` (`mountListTools`) | search, shown (a popover drawn by `AppSlots.shown`, the shared Shown menu: sections of options that are on or off; it stays open while the button's label changes) |
| `crew_job.actions` | — | `apps/crew/job-layout.js` (`buttonsTile`, `mountSlot`) | none built in: an organization's own buttons, drawn where the job view layout has a `buttons` tile ([project overview](project-overview.md)) |
| `project.overview.actions` | — | `apps/project-overview/app.js` (`buttonsTile`, `mountSlots`) | none built in: drawn where the Overview layout has a `buttons` tile |
| `crm.view.header` | CRM view header | `apps/crm/app.js` (`mountHeadSlot`) | new_contact (handler `crm.new_contact`, the contact window on a blank contact; `when` `crm.collection` is `contacts`). Between Actions and the view menu; an organization's own buttons go here too, shown on the views their `when` names (`crm.collection`, `crm.view`) (GP-718) |

**Exceptions to revisit (decision 13: hidden by a permission today, kept as the app's own decision):** Money's Take a
payment, Upload receipts, Generate invoice, separator and Settings (`canManageMoney()`); Operations' gear (shown only
with an Operations settings section the person may open); Checklists' gear (`canManageDefaults()`); Payroll's three
(`FirstMatePayroll.ACTIONS`, in each handler's `state`). The template
still decides; the slot hides an item the template did not draw. Wave 1c (gallery and viewer rail) keeps as the host's decision: the gallery's Upload (`uploadLabel`/`onUpload`), Download
(`downloadEnabled`), Delete (`deleteEnabled`), Trash mode's Restore and Delete forever (`trashMode`), selection itself
(`selectionEnabled`) and Docs' New (`canCreateDocuments()`, capability `platform.documents`); the viewer's document
actions (`documentActions`, read-only status, Void only with the app runtime). None reads a permission in these files.
Added items land in the dock's host group and the rail's host section (each slot's first group that takes them). A gallery's or viewer's adopted parts are kept per gallery (its panel) or per viewer, not per slot as `AppSlots.adopt`
keeps them, because a page draws several galleries at once (a project's Docs and Photos).
Also **Settings not last:** Checklists' gear is first
today and stays first (`pinned: first`) until its head's look is converged.

### Migrating a template-drawn row

Most apps redraw a panel from one template string and bind its buttons afterwards. The migration keeps the template
and adopts the row it drew, so the markup is the template's by construction:

1. Right after the template's `innerHTML` (before the app binds), `AppSlots.adopt(row, slotId, { part, context })`
   when `AppSlots.has(slotId)`; `part(element)` names each child's item id. Without the slot's data the app's own
   row stays (the fallback).
2. Each built-in button's handler is `{ ...AppSlots.legacy(slotId, itemId), run }`; `run` calls what the click did.
   Parts that are not buttons (separators, file inputs, groups of toggles, links, a select) are `control` items naming
   `platform.adopted` and stay the app's.
3. The app's own binders skip `app-slot` descendants (`'[data-x]:not(app-slot *)'`): the slot owns the click.
4. A test block in `slots-migration-<app>-browser.test.mjs` (one per slot, helpers in `tests/helpers/slots-migration.mjs`) (`provePixels`, `proveBehaviour`) copies the real template
   functions from the app file and compares both ways.

Additions the first migration needed, all part of the contracts now:

- `legacy.item_wrappers` (`{ class, id }` around a button, for a button that sat in a wrapper with its panel),
  `legacy.option_classes`, `legacy.selected_class`, `legacy.label_class`, and `legacy.keep_hidden_options`
  (options whose `when` is false are drawn `hidden`, as today's markup kept them, so sibling rules such as
  `.v-btn+.v-btn` match exactly as before; without it the List segment of My Projects lost a 1 px divider).
- `legacy.group_wrappers` (`{ <group id>: { tag?: div|section|span, class?, role?, attributes?: { aria-*, data-* } } }`):
  the items of a group drawn inside one element, for markup that grouped them (the gallery dock's host actions in a
  `role="group"` div, the document viewer rail's sections). Declaration data only (checked by `groupWrapperProblems`
  in `contracts.ts`; never organization or overlay data, never HTML). A wrapper is drawn at its group's place and only
  while it holds an item; items stay the one slot's, so edit mode moves them in and out of the group like anywhere
  (a drop joins its neighbour's group). Slots without it draw exactly as before. Meant for `overflow: "none"` slots.
- Handler `mounted(element, ctx, item)`: called for each new element of the item, so the handler puts back
  what it owns there (My Projects' Manage view panel); handler `state().order` orders a segmented group's
  options (My Projects' "Open on the map" option puts Map first).
- `AppSlots.receive(answer)` (fixtures and tests), `AppSlots.registered()` (declared vs registered ids),
  `AppSlots.has(slotId)` (an app mounts only when the slot's data is here, else keeps its own markup until
  `AppSlots.ready`).
- Resolution order is defaults → sources → library overlay (`slot_overlay`) → organization overlay →
  the edit mode's draft (`FirstMateEditables.draftFor('slot:<id>')`), the order edit-mode.md describes.

Every place the platform shows a row or column of buttons is a **slot**, drawn by one
library from data. An app header (My Projects: icon and title on the left; the
Map / Stages / Tiles / List switch and Manage view on the right), a section toolbar
(Operations' workspace header: Category, units, Regenerate, work order actions,
Order Materials, Schedule, Closeout, the gear), the portal's left column, the top bar,
the project window's tabs and every menu (New, More, a row's ⋯) are slots. The
buttons in them are **items**, and an item is data: a built-in button and one an
organization added are the same thing, drawn the same way, ordered by the same rule.

An organization (and, for now, we, in the dev-only edit mode) can add, hide, reorder
and restyle items per slot without code. The Operations Closeout button, for
example, is an item whose action starts the closeout flow, placed at the end of the
slot and never to the right of Settings.

## The words

| Word | Means |
|---|---|
| **slot** | A named place that shows items, declared once in code: `projects.header.end`, `operations.toolbar.end`, `portal.topbar`, `portal.left_column`, `project.tabs`, `portal.new_menu`. Ids are stable forever. |
| **slot style** | How a kind of slot looks and behaves: app header, section toolbar, top bar, left column, tab strip, menu. A style defines the default look of every item kind in it, its groups, and how it gives way when space runs out. |
| **item** | One thing in a slot: a button, a segmented group, a menu, a search, or a registered control. Data. |
| **group** | A named run of items inside a slot (`views`, `actions`, `settings`). The style orders the groups; items are ordered by priority inside their group. |
| **handler** | Browser code an app registers under a stable id (`materials.closeout`, `projects.set_view`). An item names it; it never holds code. |
| **control** | A code-drawn item for the complex cases (the units toggle, a search with suggestions), registered by id like a handler. |
| **source** | Code that contributes items computed from other data (the apps a person has for the left column, flows with a New menu entry, Operations' work order actions). Registered by id; its items obey the same overlay. |
| **defaults** | The items a slot has before any organization changes it: a config library entry per slot. |
| **overlay** | One organization's changes to one slot: items added, hidden, moved, relabelled. Never a copy of the defaults. |
| **context** | What a slot is about while it is drawn (`project`, `contact`, `app`) plus who is looking and on which device. Conditions and actions read it. |

## Contracts

All contracts live in `public/v1/platform/slots/contracts.ts` (zod), shared by the
server, the config library kind and the browser (the browser receives them as JSON
Schema from the registry route).

### Slot declaration (code, once)

```ts
// public/v1/platform/slots/registry.ts
SlotDeclaration = {
  id: "operations.toolbar.end",          // [a-z0-9_.]+, stable forever
  style: "section_toolbar",               // a SlotStyleId
  side?: "start" | "end",                 // section toolbar and app header sides
  app: "project.materials",               // the app-experience registry id it belongs to
  label: LanguageRef,                     // what assistive tech hears for the whole slot ("Operations actions")
  context: ["project"],                   // what the slot is about; decides which context fields exist
  context_fields: {                       // the fields `when` and action inputs may read, beyond the common ones
    "project.labor_line_count": { type: "number", label: LanguageRef },
    "project.has_work_order":   { type: "boolean", label: LanguageRef }
  },
  groups?: SlotGroup[],                   // default: the style's groups
  sources?: string[],                     // registered sources whose items join the defaults
  accepts?: ItemKind[],                   // default: the style's accepted kinds
  overlay?: "organization" | "none",      // "none": code-owned, no overlay (the edit mode shows it locked)
  legacy?: { container_class?, item_classes?: Record<ItemId, string> }   // migration only, see "Keeping today's look"
}
SlotGroup = { id: "views" | "actions" | "settings" | string, label?: LanguageRef, overlay_add?: boolean }
```

A slot is declared in the **server** registry, not in an app bundle, because the
server validates defaults and overlays against it and the edit mode lists it. This is
the same split as the app-experience registry and the runtime manifest:
`tests/slots-registry.test.ts` fails when a declared slot is never mounted by a
browser test fixture, or a mounted slot is not declared.

### Slot style (code, a short list)

```ts
SlotStyle = {
  id: SlotStyleId,
  groups: SlotGroup[],                    // in order; the last may be `settings`
  accepts: ItemKind[],
  item_defaults: Record<ItemKind, { size, shape, label: "full" | "icon" | "both" }>,
  overflow: "compact" | "more_menu" | "scroll" | "stack" | "none",   // how it gives way (Responsive)
  max_items?: number
}
```

Final list (2026-11-27), from the two inventories
([apps](../research/flows-slots-20261127/slots-inventory-apps.md) sections 1–6,
[shell and project window](../research/flows-slots-20261127/slots-inventory-shell.md) "Slot
styles"), which give each style's measured look. A style's look is parameters: height, radius,
font size and weight, border, fill per emphasis (default, primary, quiet, danger, active, done),
label mode (full, icon, both, stacked), icon size, gap and divider, badge (count, dot, pill),
group order with a locked last group, overflow strategy and its threshold by the slot's own
width, phone form (same, scroll, sheet, footer, "+" menu) and `max_items`. A **variant** is a
named set of those parameters inside a style; `density: compact` is one.

**Open styles** (organizations add, hide, reorder, restyle):

| Style | Today | Variants | Gives way by |
|---|---|---|---|
| `app_header` | `AppChrome.header`, `data-app-header` (Projects, Contacts, Feed, Partners, Financials, Payroll, Comms, Doc Studio, Web Editor, Training, App Studio, Equipment, Invoices, Documents, People list heads; project-window headers P30/P34/P37/P39/P42–P44) | `money` (32/r9) | labels to icons at the slot's width, then a "+" or ⋮ menu; phone: title to the shell top bar, primary becomes a square "+" |
| `section_toolbar` | settings pane heads, card heads, CRM view header, Operations list head and rail (P24–P29) | `compact` (20–30px icon buttons, ⋮ overflow keeping a 96px title; list and column heads) | measured compact to icons, then ⋮; phone scrolls sideways |
| `filter_bar` | Users and pay-sheet lists, CRM, Inbox chips, History, Earnings, Timesheets, Financials, pricebook search | — | chips scroll; filters move into a sheet |
| `top_bar` | `#platformTopbar` (S14–S18, S22) | `icon_row` (28–32px square toggles with badges: project trays, launcher row, assistant header) | phone: one More button and a grouped sheet |
| `left_column` | left column and pins (S5) | — | thin: icons with tooltips; never More |
| `tab_strip` | `AppChrome.tabStrip`, project and contact window tabs, settings, People, Billing, CRM settings sub-tabs, studios' folder rows | `segmented`, `pill_track`, `pills`, `underline`, `rail` | full labels, short labels, icons, scroll; phone: equal stacked columns |
| `menu` | New menu, ⋯ menus, the top bar More sheet | — | scroll; bottom sheet on phone |
| `selection_dock` | CRM bulk actions, Feed selection bar, gallery dock (P31, C14, C23) | — | bottom dock, icon over label |
| `detail_actions` | invoice detail, CRM drawer, contact Call/Text/Email, document viewer rail, receipts, partners | `column` (document viewer rail, settings category nav) | 2–3 per row, sticky in sheets |
| `footer_bar` | phone bottom bars of project and contact trays (P17, C6, C8) | — | equal columns; optional centre primary circle |
| `cta` | the New button, floating "Take photos", "+ New Project", Scheduling phone "+" | — | `max_items: 1`; full width on phone |

**Locked styles** (drawn by the library, `overlay: "none"` for built-in items; organizations may
only add items where the style says so): `editor_toolbar` (document, visual, presentation, web,
flow, form and app editors; added items allowed in its overflow menu), `window_header` (title
left, icon buttons right, close always last), `dialog_footer` (decisions: right aligned, primary
last, danger left; converge every dialog footer on the PlatformUI look).

**Item kinds** the inventories add: `segmented` (view switches and segmented tabs: a kind with a
style-level look, not a style), `popover` (an app-provided panel behind a button; "Manage view",
contacts details, Feed "Shown", CRM "Display" become this one kind), `filter` (chips with
counts), `select`, `date_range`, `toggle`, `status` (text or badge), and `control` for
registered renderers (department picker, month title with arrows, dial controls, presence).
Item fields add `short_label`, `pinned: first|last`, `overflow_priority`, per-width presentation
(`label|icon|overflow|hidden`), `badge`, `busy`, `locked` and `autosave_exempt`.

**Not slots:** window mechanics, form fields, viewers and media overlays (except their host
action arrays), banners, status lines, tile launchers, the dev tray, call and payment controls.

**What the inventories found that every migration must handle:**
- Behaviour keyed on presentation (Settings autosave hides buttons by label text, channels' phone
  kebab clones buttons by title, the document editor menubar clicks toolbar buttons by title,
  scheduling swipe code excludes rows by class). Give those items explicit ids and flags first.
- Listeners bound by id or class after `innerHTML`. The slot owns the click and calls the
  registered handler; tests and guided tours keep their ids, classes and `data-*` hooks (`legacy`).
- The top bar is coupled by DOM id and sibling order across five libraries, and its phone More
  sheet mirrors it by proxy clicks: it moves in one change.
- About 135 controls hide or disable by permission today. Decision 13: they keep that as handler
  state, listed as exceptions; a built-in or added item's permission comes from its action.
- The Closeout button is in the project window's Operations tab header (`apps/materials/project.js`),
  not in My Projects: its slot is `project.operations.header.end`.

### Item (data)

```ts
SlotItem = {
  id: string,                     // [a-z0-9_.:-]+, unique in the slot; built-in ids are stable forever
  kind: "button" | "segmented" | "menu" | "search" | "popover" | "filter" | "select" | "date_range" | "toggle" | "status" | "control",
  label: LanguageRef | string,    // defaults use a language key; an organization types plain text
  short?: LanguageRef | string,   // the tab strip's short label
  icon?: string,                  // a Font Awesome name, `fa-[a-z0-9-]+` only
  tooltip?: LanguageRef | string,
  group?: string,                 // default: the style's first group that allows it; injected items: `actions`
  emphasis?: "default" | "primary" | "quiet" | "danger",
  priority?: number,              // 0..999; see Order
  when?: Conditions,              // the one condition contract (work/conditions.ts)
  devices?: DeviceTypeId[],       // app-experience device types; default: every device the slot's app exists on
  action?: SlotAction,            // button and menu-item kinds
  options?: SegmentOption[],      // segmented
  items?: SlotItem[],             // menu: its entries (one level of submenu at most)
  control?: string,               // control: a registered control id
  handler_state?: string,         // optional handler that supplies live state (pressed, disabled, badge, value), the page hooks (kept ids, content) for an item whose action is not a handler, and `openFlow(action, context, item, source)` to open a flow item with page context (return null to use the generic open)
  subview?: string                // "<app id>:<subview id>": the item can be dragged to the left column as a pin
}
SegmentOption = { id, label, short?, icon?, when?, subview? }   // the selected one comes from handler_state
LanguageRef = { key: "<catalog>.<key>", fallback: string }
```

An item carries no HTML, no CSS, no colour and no script. What an organization may
change about how an item looks is its label, short label, icon, tooltip and
**emphasis**; everything else (size, radius, border, spacing, icon-only or labelled)
comes from the slot style. "Restyle" means emphasis and icon, nothing more, so that
every slot stays coherent with the platform's look and with the organization's
colours (`--primary`, `--primary-readable`).

### Action (data)

```ts
SlotAction =
  | { type: "flow",    flow_id: string, surface?: "modal" | "panel", input?: Template }   // flows.md
  | { type: "action",  action_id: string, input?: Template, confirm?: LanguageRef | string } // a published action
  | { type: "route",   route: { tab: string, params?: Record<string, string> } | { url: string } }
  | { type: "handler", id: string, input?: Record<string, unknown> }
  | { type: "menu" }                                    // opens the item's `items`
```

- **flow** starts a run with `FirstMateFlows` in the named surface. The slot's context
  goes in as the run's source (`source.kind: "slot"`, `slot`, `item`, and the
  `project_id` / `contact_id` the context has), so a flow started from a project's
  toolbar is about that project. Starting is checked by `/v1/flows` as for any run.
  A `flow` button on a visit (an `event` in the context with a project) files its run under that visit
  (`source.event_id`). A "View dispo" button is the injectable handler `flows.run_view` (`input: { flow_id }` or
  `{ run_id }`): it shows a finished run read-only, flows.md "Reading a run back".
- **action** invokes a published action (`POST /v1/publication/organizations/:orgId/actions/invoke`)
  as the person, with an idempotency key made per click. `input` is templated from
  the context (`{{project.id}}`). `confirm` shows the platform confirm dialog first.
  Mutating actions always confirm unless the default entry says otherwise.
- **route** opens a portal tab with params (the same route shape as manifest
  `subviews`) or a URL. URLs must be `https:` or same-origin paths; anything else is
  refused at save. External URLs open in a new tab with `noopener`.
- **handler** calls code the app registered (below). Today's built-in buttons become
  items naming their handler; an organization may add an item naming a handler only
  if the handler is declared `injectable: true` (a handler written for one button
  usually assumes its place).
- What an action does is checked on the server as always. A slot never grants
  anything; an item whose flow or action the person may not use is shown (visibility
  is not a permission) and the server refuses with its usual message, unless the
  item's `when` says otherwise. See Visibility.

### Overlay (organization data)

```ts
SlotOverlay = {
  slot: string,
  revision: number,                         // rises by one per save; writes pass expected_revision
  added: SlotItem[],                        // ids must not collide with defaults; prefixed `org:` on save
  changes: Record<ItemId, {                 // changes to default (or added) items, by id
    hidden?: boolean,
    priority?: number, group?: string,
    label?: string, short?: string, icon?: string, tooltip?: string,
    emphasis?: "default" | "primary" | "quiet" | "danger",
    when?: Conditions,                      // replaces the default's condition
    presentation?: { below, show }[]        // per width, as on the item: [{ below: 4000, show: "overflow" }] is
                                            // always in the slot's More (⋯) menu, [] keeps it in the row (GP-376)
  }>,
  updated_by, updated_at
}
```

An overlay is a **patch**, not a copy. This is deliberate and differs from the config
library's organization copies: a built-in button we add next month must reach every
organization, including those that moved or hid other buttons in the same slot. A
change that names an item the defaults no longer have is kept and ignored (the edit
mode shows it as stale and offers to remove it). Resetting a slot is deleting its
overlay.

### Resolution

`resolveSlot(slot, defaults, sourceItems, overlay, context)`, one pure function in
`public/v1/platform/slots/resolve.ts`, also shipped to the browser (below):

1. Start from the defaults entry's items, then each source's items, in the order the
   declaration lists the sources.
2. Apply the overlay: add `added`, apply `changes` by id, drop `hidden` items.
3. Drop items whose `devices` exclude this device and items whose `when` is false.
4. Order: by the style's group order, then by `priority` ascending, then by the order
   the items arrived in step 1 and 2 (stable).
5. Hand each item to the style to draw.

The browser runs resolution, because `when` reads live context (a project's state
changes while its toolbar is open). The server runs the same function for the edit
mode's preview, for agents (`slots` provider) and for tests.

## Order

- `priority` is a position: lower draws first (left, or top). Built-in defaults use
  steps of 100 so that items fit between them.
- The `settings` group is always last in a slot and accepts no added item. The
  Settings item (the gear) is in it with `priority: 1000`, the one reserved value; a
  save refuses any other item at 1000 or in `settings`. So nothing is ever to the
  right of Settings, whatever an overlay does.
- An added item defaults to group `actions` and `priority: 900`: the end of the slot,
  before Settings.
- Moving an item in the edit mode writes its `priority` (the midpoint between its new
  neighbours, renumbering the overlay when there is no integer room left) and, across
  a group boundary, its `group`, if the target group allows it.

## Visibility

Who sees an item follows the [app experience](app-experience.md) rules: roles, groups,
departments, device, the organization's switches. Never a permission.

- An item is in a slot only while the person has the slot's app on this device (the
  slot does not draw at all otherwise).
- `devices` narrows the item to device types.
- `when` decides the rest. The context it reads always has:
  - `person.role_ids`, `person.group_ids`, `person.department_ids`, `person.branch_ids`, `person.id`;
  - `device` (the app-experience device type id);
  - `organization.capabilities.<key>` (the switch is on) and `app.options.<key>` (the
    app's resolved options);
  - the slot's declared `context_fields` (`project.status`, `project.labor_line_count`...).
- `when` may not read a permission. A save refuses a condition whose field starts
  with `person.permissions`, `permissions` or `access` (`slot_condition_reads_permission`),
  in line with "do not hide an app because of a permission". When an item should not
  be offered to someone who cannot use it, put that in the role: give the role, or not.
  A handler's `state` may still disable a built-in button that the app knows cannot
  be used now (the existing "cannot order reports" case); this is behaviour of that
  button, not visibility, and it says why in its tooltip.

The New menu's "someone who works only with assigned projects does not start new
ones" stays a rule of the New menu's handler for now and is listed in the migration
notes of that slot, since it reads permissions today; the open question at the end
asks whether it becomes a role-based `when`.

## The browser library

**Decision: a new library, `AppSlots`, beside `AppChrome`; `AppChrome.header` and
`AppChrome.tabStrip` become thin wrappers over it, and `AppChrome` keeps app groups
and sub-tabs.**

Why not extend `AppChrome` in place: `AppChrome` returns HTML strings that apps
concatenate into their own templates and wire with their own click delegation. Slots
need a live element that owns its items (re-resolving when the context, the overlay
or the device changes), owns event dispatch to handlers, measures its own width, and
can be addressed by the edit mode. Bolting that onto string builders would leave two
ways to draw a header. App groups and sub-tabs are about which apps exist, not about
buttons, and stay where they are (a group's member strip becomes a `tab_strip` slot
whose items come from the group's source).

File: `public/libraries/app-runtime/app-slots.js`, loaded by the app manifest before
app bundles (like `app-chrome.js`), together with `public/libraries/app-runtime/slot-resolve.js`
and the browser copy of the condition contract (`public/libraries/conditions/conditions.js`).

```js
// Handlers: an app registers each, once, when its bundle loads.
AppSlots.handler('materials.closeout', {
  run(ctx, item, event) {},                // the click (ctx: the slot context; item: the resolved item)
  state(ctx, item) { return { disabled, pressed, busy, badge, value, label, tooltip }; },  // optional, live
  attributes(ctx, item) { return { 'data-mt-closeout': '' }; },   // optional: keeps today's hooks and tests
  injectable: false                         // may an organization's added item name it?
});

// Controls: a code-drawn item.
AppSlots.control('materials.units_toggle', { render(ctx, item) { return element; }, update(element, ctx, item) {} });

// Sources: items computed from other data.
AppSlots.source('materials.work_order_actions', (ctx) => [ /* SlotItem */ ]);

// Mounting: an app puts a slot where its header or toolbar goes.
const slot = AppSlots.mount(element, 'operations.toolbar.end', { context: { project } });
slot.update({ project });                  // context changed: re-resolve, redraw only what changed
slot.destroy();

// A whole app header: identity on the start side, a slot on the end side (and a strip slot if any).
AppSlots.header(element, { app: 'portal.viewer', title, icon, subtitle, end: 'projects.header.end', strip: 'projects.header.views', context });

// The resolved items, for menus drawn elsewhere, agents and tests.
AppSlots.items('portal.new_menu', context);   // → resolved SlotItem[]
AppSlots.ready;                                // a promise: the registry, defaults and overlays are loaded
```

- `<app-slot>` is the element `mount` fills (a custom element, like `app-tab-strip`),
  with `data-slot="<id>"`, and each item has `data-slot-item="<id>"`. The edit mode
  finds slots and items by these attributes only.
- One click listener on the document dispatches every slot item: `data-slot-item`
  inside `app-slot` → its action. Apps no longer add click handlers for their header
  buttons.
- Redraw is by item id: an item whose resolved data and handler state are unchanged
  keeps its element (so focus, hover and an open menu survive a context update).
- The defaults and the organization's overlays arrive once per page with the session
  (`GET .../slots`, below) and stay current through the platform event stream
  (`platform.slots.updated`, published with `publishRealtimeEvent`): an open page
  redraws the slot in place. Never a reload, and no new stream.
- Unknown handler, control or source id: the item is not drawn, and the dev console
  shows a warning (development only). An added item never breaks a slot.

### Writing a new app

A new app's header is one call, with its buttons as defaults data and its behaviour as
handlers:

```js
AppSlots.handler('inspections.new', { run: (ctx) => openNewInspection(ctx) });
AppSlots.header(root.querySelector('header'), { app: 'portal.inspections', title: t('title', 'Inspections'), icon: 'fa-clipboard-check', end: 'inspections.header.end' });
```

```json
// config library: slot_defaults / inspections.header.end
{ "slot": "inspections.header.end", "items": [
  { "id": "new", "kind": "button", "label": { "key": "inspections.new_button", "fallback": "New inspection" }, "icon": "fa-plus", "emphasis": "primary", "priority": 100, "action": { "type": "handler", "id": "inspections.new" } },
  { "id": "settings", "kind": "button", "group": "settings", "priority": 1000, "label": { "key": "inspections.settings", "fallback": "Inspection settings" }, "icon": "fa-gear", "action": { "type": "handler", "id": "inspections.settings" } }
] }
```

and one line in the slot registry. That is everything a model needs: the registry
entry, the defaults entry and the handlers. `docs/architecture/slots.md` (this file)
and the registry's JSON Schema are what a model reads.

App Studio apps (sandboxed frames, the kit) do not load `AppSlots`; see the open
questions.

## Server

### Storage

- **Declarations and styles:** code, `public/v1/platform/slots/registry.ts` and
  `styles.ts`.
- **Defaults:** the config library kind `slot_defaults` (below).
- **Overlays:** the SQL store `platform_slot_overlays`
  (`organization_id, slot_id, revision, overlay_json, updated_by, updated_at`,
  primary key `organization_id, slot_id`) with an append-only
  `platform_slot_overlay_revisions` (every saved overlay, so a change can be seen and
  reverted). Bump the store's `schemaVersion` when adding columns. Overlays are
  organization data and count toward storage like any other.

### Routes

Under `/v1/platform`. `/v1/platform` is not yet a covered prefix of
[request security](request-security.md), but every new route declares its access in
its route options now (`config: { access }`), so nothing changes when it becomes one.
Identity comes only from the session; the organization is the route's `:orgId`,
checked against the session's membership by `requirePlatformAuth`.

| Route | Access (`config.access`) | Also checks | What |
|---|---|---|---|
| `GET /v1/platform/slots/registry` | `"customer_or_staff"` | signed in | declarations, styles, the item and overlay JSON Schemas, declared handler/control/source ids |
| `GET /v1/platform/organizations/:orgId/slots` | `"customer_or_staff"` | `requirePlatformAuth`, member of `:orgId` | every slot's defaults (`slot_defaults` entries) and this organization's overlays, with one `version`; the browser resolves |
| `GET /v1/platform/organizations/:orgId/slots/:slotId/overlay` | `"customer_or_staff"` | member; `manage_company_settings` | the overlay with its revision and stale changes |
| `PUT /v1/platform/organizations/:orgId/slots/:slotId/overlay` | `"customer_or_staff"` | CSRF; `manage_company_settings`; slot declared with `overlay: "organization"`; body validated (below) | save `{ overlay, expected_revision }`; 409 on a lost update |
| `DELETE /v1/platform/organizations/:orgId/slots/:slotId/overlay?expected_revision=` | `"customer_or_staff"` | CSRF; `manage_company_settings` | reset the slot to defaults (a revision too) |
| `GET /v1/platform/organizations/:orgId/slots/:slotId/overlay/revisions` | `"customer_or_staff"` | `manage_company_settings` | history |

`manage_company_settings` is the right check because changing the organization's
screens is a company setting, exactly as the app-group layout PUT. It is the
permission to **change** a slot; it never decides who **sees** an item.

An overlay save validates, in milliseconds, against the running code:

- the shape (zod), lengths (labels 60, tooltips 200), icon pattern;
- every `group` allowed for added items in that slot, nothing in `settings`, no
  priority 1000;
- every `handler` declared and `injectable`, every `control` declared;
- every flow exists in the organization (`flow` actions) and every published action
  is registered (`action` actions);
- every `when` parses with the condition contract and reads only the common context
  fields or the slot's `context_fields`, never a permission;
- `route` URLs `https:` or same-origin; `route.tab` a registry app id.

### Published data and action

So agents (the shared assistant, setups) can read and change slots like anything
else ([publication](publication-architecture.md)): the provider `slots` (`slot`:
resolved items for a person, `overlay`) and the action `slots.saveOverlay`
(`manage_company_settings`, idempotent, same checks as the route). Reads never write.
Register both in shared bootstrap and add the app to `publication/coverage.ts`.

## The config library kind

`config-library/kinds/slot_defaults.ts`, one entry per slot, id = slot id:

```ts
{ slot: "operations.toolbar.end", items: SlotItem[] }
```

- `browser: false`: pages get defaults through the organization route, already merged
  with the overlays' version.
- `validate`: the slot is declared, the same item checks as an overlay save, plus:
  every handler named exists in the slot registry's declared handler ids, ids are
  unique, the `settings` item (when the style has a settings group) is at 1000.
- No `orgCopies`: organizations hold overlays, not copies.
- Not append-only, but an item id once shipped is never reused for something else (an
  overlay may name it). `tests/slots-defaults.test.ts` keeps a list of shipped ids.
- Edited on dev with the CLI like any default:
  `node tools/config-library/cli.mjs put slot_defaults operations.toolbar.end entry.json`.

Production reads the snapshot; export it before a production release that adds slots.

## Handlers

- Declared on the server, registered in the browser. `public/v1/platform/slots/handlers.ts`
  lists every handler, control and source id with its app, a one-line description and
  `injectable`. The browser registers the implementation with `AppSlots.handler`,
  `.control`, `.source`. A browser test (`tests/slots-browser.test.mjs`) loads every
  app bundle that registers handlers and fails on a declared id nobody registers or a
  registered id nobody declared.
- Ids are `<app>.<verb>`: `projects.set_view`, `projects.manage_view`,
  `materials.closeout`, `materials.settings`, `portal.new`.
- A handler receives the slot context and the resolved item, never the DOM to rebuild:
  it does its work (open a panel, change a view) and returns. If it changes state the
  slot shows, it calls `slot.update()` or the app updates the context.
- `state()` is called on each resolve and must be cheap and synchronous (read the
  app's state; never fetch).
- An injectable handler takes its parameters from the item's `action.input` and
  validates them; an organization item is untrusted input.

## Responsive behaviour

Layouts follow the slot's own width, never the screen (the rule the project calls "layout by available
space"). A slot that fills its row (left column, tab strip: the style's `fills_row`) is
`container-type: inline-size`. A content-sized slot (the end of a header or toolbar) cannot be a size
container, because inline-size containment makes its width stop depending on its items and it collapses;
it measures itself instead (its width against its parent's room, with a ResizeObserver on both).

- **Compacting is the style's job,** measured the way `fitStrip` does today: full
  labels; then icon-only for items whose style says `label: "both"` (each keeps its
  `aria-label` and gains the platform tooltip `data-fm-tooltip`); then, for styles with
  `overflow: "more_menu"`, items move into a trailing More (⋯) menu, starting with the
  item nearest the end of the `actions` group and never Settings, a `primary` item or
  a `segmented` group. A ResizeObserver per slot schedules the fit in one animation
  frame (the existing pattern in `app-chrome.js`).
- **A fit measures once** (GP-439). A fit whose inputs are what the last fit left (the
  same room, the same elements in the same order, the same widths) reads the layout once
  and writes nothing, so a redraw that kept every element, or the slot's own resize after
  a fit, costs one read. Any other fit reads the row in a few passes, not one per item:
  the widths of one layout say how many items go into More, and the page confirms that
  count (it fits, one fewer does not). Only attributes whose value changes are written.
  A redraw steps over the More menu rather than moving items around it. The tab strip
  keeps its result while its room and tabs are unchanged. `tests/slots-browser.test.mjs`
  guards the number of layouts a fit forces.
- A segmented group in an `app_header` becomes the full-width row under the title in a
  narrow header (today's GP-63 behaviour, keyed to the header's width, not
  `max-width:800px`).
- `tab_strip` keeps FM-550's order: full labels, short labels, icons; equal stacked
  columns under 600 px of its own width.
- `top_bar` on a phone folds into the More sheet; the sheet is the same items in a
  `menu` style, so "each entry is shown exactly when its desktop control is" is true by
  construction.
- `devices` is for items that do not exist on a device, not for fitting: fitting is
  width.

## Accessibility

- Every item is a real `<button type="button">` (or a link for `route` with a URL),
  with a visible label or, icon-only, an `aria-label` and the platform tooltip. Icons
  are `aria-hidden`.
- A slot is `role="group"` with `aria-label` from its declaration (a toolbar keeps the
  Tab order people use today; arrow-key `role="toolbar"` navigation is a later,
  deliberate change for all slots at once).
- A segmented group is `role="group"` with `aria-pressed` on its options; a tab strip
  is `role="navigation"` with `aria-current="page"` (today's semantics, kept).
- A menu is a `menu` with `menuitem`s, opened with Enter, Space or ArrowDown, moved
  through with arrows, Home, End and type-ahead, closed with Escape (focus returns to
  its button), `aria-haspopup` and `aria-expanded` on the button. The More (⋯)
  overflow menu is one of these.
- Focus survives redraws (items keep their element by id). An item that moves into
  More while focused moves focus to More.
- Disabled items stay focusable with `aria-disabled="true"` and say why in the
  tooltip; they are not removed.
- Targets are at least 34 px, 44 px on a touch device; focus is visible
  (`:focus-visible`, the primary outline); motion respects `prefers-reduced-motion`.
- Labels are language keys; an organization's typed label is its own text. Changed
  default copy gets a new key.
- Slots are not recorded by session replay differently from any button; nothing in an
  item is a field value.

## Keeping today's exact look when migrating

A migration must be invisible: same pixels, same behaviour, same selectors for tests.

1. **The style draws the slot's standard markup**, and the declaration's `legacy`
   names the classes the app's CSS and tests already use: `container_class:
   "mt-workspace-actions"`, `item_classes: { closeout: "mt-closeout", settings:
   "mt-settings-btn" }`. The handler's `attributes()` restores data attributes
   (`data-mt-closeout`, `data-app-subview`, `id="vManageView"`). With both, the app's
   existing CSS applies unchanged.
2. **The slot style's own CSS is zero-specificity (`:where(...)`)** so legacy classes win
   while they exist.
3. Compacting: if the app has its own compact rules (`.mt-workspace-header.is-compact`),
   the slot declares `overflow: "none"` until the app's rules are replaced by the style's,
   in a second, visible change.
4. Defaults reproduce today's items, order and conditions exactly; a condition the app
   computes from state not in the context becomes a `context_fields` entry, or stays in
   the handler's `state()` as `hidden` for code-only built-in items (allowed only for
   items an organization cannot add).
5. Before/after screenshots prove it (the recipe). Converging legacy classes into
   the style is a later change per slot, reviewed as a visual change, and removes
   `legacy`.
6. Until every page that runs the app loads `AppSlots` (stub test pages do not), the app keeps its own markup as
   the fallback and replaces it with the mounted slot when `AppSlots.has(slotId)`. The migration test mounts the
   app both ways and compares markup and pixels; the app's existing tests keep running the fallback unchanged.

## The closeout button

Today `closeoutButton()` in `apps/materials/project.js` draws Closeout when the project
has labor lines, before the gear, and the click opens `closeout.js`. As a slot:

```json
// slot_defaults / operations.toolbar.end (excerpt)
{ "id": "closeout", "kind": "button",
  "label": { "key": "materials.closeout_button", "fallback": "Closeout" },
  "tooltip": { "key": "materials.closeout_tooltip", "fallback": "Close out this project: check change orders, signatures, payments, requirements, receipts and expenses, then finalize every work order to be paid" },
  "icon": "fa-flag-checkered", "group": "actions", "priority": 900,
  "when": { "match": "all", "rules": [ { "field": "project.labor_line_count", "operator": "greater_than", "value": 0 } ] },
  "action": { "type": "handler", "id": "materials.closeout" } },
{ "id": "settings", "kind": "button", "group": "settings", "priority": 1000,
  "label": { "key": "materials.materials_settings_button_operations", "fallback": "Operations settings" },
  "icon": "fa-gear", "action": { "type": "handler", "id": "materials.settings" } }
```

Once closeout is a flow (it needs the `work.completion` widget and the closeout checks
as flow blocks; see open questions), the default changes to

```json
"action": { "type": "flow", "flow_id": "project_closeout", "surface": "modal" }
```

with the flow's library default a `flow_template` entry and the organization's copy made
on first use. The button is then an ordinary item: an organization can hide it, rename
it, add a "Final walkthrough" item next to it that starts its own flow, or move it, but
never past the gear, because the gear is the `settings` group at 1000. The closeout
rules themselves ([closeout](closeout.md): finalized work, `assertLaborListOpen`, only
an unfinalized work order blocks) stay on the server, whichever way it was started.

## The migration recipe (one app session)

For one app (or one slot), in its own session and checkout:

1. **Inventory.** List every button in the app's header or toolbar: id, label key, icon,
   order, the condition that shows it, what the click does, CSS classes and data
   attributes tests use. The slot inventory session's table is the start.
2. **Before screenshots.** On dev, signed in as the sandbox org with the app on: the
   slot at a wide desktop width (1440), a narrow desktop panel (the project window
   docked, about 760 px of slot width) and a phone (375); each state the conditions
   produce (Closeout absent and present). Save them in
   `output/slots/<slot id>/before-*.png`.
3. **Declare** the slot in `slots/registry.ts` with `legacy` classes, and its handler,
   control and source ids in `slots/handlers.ts`.
4. **Handlers.** Move each click branch into `AppSlots.handler(...)` with `attributes()`
   for the data attributes; move state (disabled, pressed, busy) into `state()`.
5. **Defaults.** Write the `slot_defaults` entry on dev with the CLI (never in code),
   reproducing order and conditions; add the context fields it needs.
6. **Mount.** Replace the hand-built markup with `AppSlots.mount` / `AppSlots.header`,
   passing the context; delete the app's click delegation for those buttons.
7. **Test.** The app's browser test still passes unchanged (selectors kept); add the
   app's slot to `tests/slots-migration-<app>-browser.test.mjs` (one file per slot; helpers in `tests/helpers/slots-migration.mjs`) (the slot resolves to the
   expected ids in each state; an added overlay item appears before Settings; a hidden
   item disappears).
8. **After screenshots** at the same widths and states, compared with before
   (`tools/slots/compare-screenshots.mjs`, a pixel diff with a small threshold); any
   difference is fixed or explained to Jack.
9. Ship the browser files through the live layer to look, then submit once on the
   platform lane with the registry change.

## Draft AGENTS.md section

Added to `AGENTS.md` in the same commit as this document (see there).

## Build plan (for the coordinator)

### Files

| File | What |
|---|---|
| `public/v1/platform/slots/contracts.ts` | zod contracts: declaration, style, item, action, overlay; JSON Schema export |
| `public/v1/platform/slots/registry.ts`, `styles.ts`, `handlers.ts` | declared slots, styles, handler/control/source ids |
| `public/v1/platform/slots/resolve.ts` | `resolveSlot`, pure |
| `public/v1/platform/slots/store.ts` | `platform_slot_overlays` and revisions (SQLite and Postgres, `schemaVersion`) |
| `public/v1/platform/slots/api.ts` | the routes above with `config.access` |
| `public/v1/platform/slots/publication.ts` | provider `slots`, action `slots.saveOverlay` |
| `public/v1/config-library/kinds/slot_defaults.ts` | the kind, registered in `kinds/index.ts` |
| `public/libraries/conditions/conditions.js` | the condition contract for browsers, generated from `work/conditions.ts` by `scripts/build-browser-conditions.ts` (a test fails when it drifts) |
| `public/libraries/app-runtime/slot-resolve.js` | `resolveSlot` for browsers, generated the same way |
| `public/libraries/app-runtime/app-slots.js` | `AppSlots`, `<app-slot>`, styles' CSS, fitting, menus, dispatch, realtime redraw |
| `public/libraries/app-runtime/app-chrome.js` | `header` and `tabStrip` drawn through `AppSlots` (same output) |
| `public/libraries/apps/firstmate-apps-manifest.js` | load `app-slots.js` before bundles |
| `tools/slots/compare-screenshots.mjs` | before/after diff for the recipe |
| `docs/architecture/slots.md`, `app-groups-and-headers.md` | this design; point the header doc here |

### Tests

- `tests/slots-contracts.test.ts`: shapes, the settings rule, permission fields refused,
  URL rules, injectable handlers only, stale overlay changes ignored.
- `tests/slots-resolve.test.ts`: order (groups, priority, stability), overlay patching,
  devices, `when` against person and context fields; server and browser copies agree on
  a shared fixture set.
- `tests/slots-api.test.ts`: access per route, CSRF, `manage_company_settings`, tenant
  isolation, `expected_revision` conflicts, history, reset.
- `tests/slots-defaults.test.ts`: every declared slot has a defaults entry in the
  snapshot; shipped ids are never reused.
- `tests/slots-browser.test.mjs`: mount, dispatch, handler state, redraw keeps focus,
  fitting (labels, icons, More), menus by keyboard, realtime update without reload,
  declared vs registered handlers.
- `tests/slots-migration-<app>-browser.test.mjs` (one file per slot; helpers in `tests/helpers/slots-migration.mjs`): one block per migrated slot.
- Add the routes to `tests/access-gates.snapshot.json` and `tests/route-access.test.ts`.

### First three migrations, and why

1. **Operations toolbar (`operations.toolbar.end`, `apps/materials/project.js`).** It is
   the motivating case (Closeout before the gear), it is a section toolbar with icon
   compaction, conditions, a code control (units toggle) and a source (work order
   actions), so it exercises every hard part of the library at once. If it migrates
   cleanly, the rest are easier.
2. **My Projects header (`projects.header.end` and its views).** The model for the app
   header style: the segmented Map / Stages / Tiles / List group with per-option
   conditions and left-column subview dragging (`data-app-subview`), and the separate
   Manage view button with its panel. Every app header that follows copies it.
3. **The New menu (`portal.new_menu`).** Already data (`platform.new_button_items`,
   `flow:<id>`, `form:<id>`), so it proves the `menu` style and sources (flows with a
   New menu entry, staff forms, document types) with little visual risk, and moves an
   existing setting into an overlay (a one-time copy of the flag into the
   organization's overlay, then the flag is retired; no customers depend on it).

Then the shell (top bar, left column, project tabs) once the inventory session's list is
final, and the remaining app headers in the order the apps inventory gives.

## Decisions

The open questions were answered on 2026-11-27; see [decisions](flows-slots-decisions.md).

