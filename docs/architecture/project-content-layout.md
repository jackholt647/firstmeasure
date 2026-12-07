# Project window content ownership

The project window owns the title, tabs, display controls, and split-pane lifetime. It does not provide a shared mutable left column.

The **project details tray** owns the project-details form (contacts, address, notes, the report order and the new-project picker) and the project's measurements. It is the one place project details live; Overview is just the overview (map and summary cards). The tray is a fixed part of the project window (`#rDetailsTray`, built by `project-request/app.js`), not a configurable region: no app mounts into it and there is no left-region API. The header's project title toggles it, with arrows beside the title pointing the way it will go (right to open, left to close; on a phone the open sheet's own close control is the left arrows). Opening and closing are announced to guided experiences (`panel_opened` / `panel_closed`, panel `project.details`), which hold a tab's tour while the sheet covers the page ([guided experiences](guided-experiences.md#project-window-tours-the-details-tray-then-the-window)). Open on a desktop it is `--r-details-tray-w` wide (300 to 400px), starts directly under the header's title row, which keeps its normal style and stays the tray's only title and toggle, so the tray takes that row's extra height. It joins the header into one white surface (its divider starts at the header's bottom edge) and pushes the tabs row and the content right rather than covering them. On a phone it is a full-height sheet from the left over a dimmed window, with its own title and close control. A new project, an order in progress and the New Report picker open it; otherwise the person's last choice is kept in this browser. The [window view editor](window-view-editor.md) closes it while it is open and opens it again after. On a phone while the report order's pages show, the form goes back into Overview so the mobile order flow is unchanged.

Under the address the tray shows **Measurements**: the Operations Measurements view in its measurements-only form (`mountSidebar(..., {measurementsOnly:true})` in `materials/scope-of-work.js`: the 3D report model with its key, or entries made by hand), filling the column's remaining height. With no measurements it shows the **measurement ordering widget** (`mountMeasurementStart`): No measurements, Order measurement report and Add measurements manually. This widget is how a report order is launched; Overview's initial actions no longer offer Order report. Ordering itself (`startMeasurementOrder`) is unchanged and runs in the tray's form. Measurements are hidden while an order is in progress. Project custom fields show on the right of Overview, in the Overview app's fields slot (`[data-overview-fields]`, below the summary cards, and a card over the map when the map fills the tab); the project window keeps the `#rProjectCustomFields` node and places it there through the `placeProjectCustomFields` host call, returning it to the details form whenever the slot is not mounted. Project identity and tags/stages appear in the window header. The identity dropdown is replaced by the tray.

`firstmeasure/order/app.js` supplies the Overview details component. Its definition is `overview_details`, not a general modal region app. The form stays mounted across tab changes and panel rebuilds to preserve values, handlers and drafts. A hidden storage element retains the form only while panels are being rebuilt; it is not an app mounting surface.

Scope and legacy Proposals receive a private `.r-tab-sidebar` beneath their own tab panel; Money has none (see [the Money tab](#the-money-tab)). Their main renderer receives `.r-tab-main`; their context's `sidebarRoot` is confined to that same tab. These apps cannot replace Overview's details or another tab's rail. Ordinary tab switching and docked tabs use the same content layout.

The Scope app's standard tab label is **Project**, resolved through the existing
`scope.project_tab` terminology key. Its private rail occupies one third of the
width by default; Materials, Labor and Equipment occupy the remaining two thirds.
An app-owned draggable, keyboard accessible divider remembers the proportion
locally. A narrow window (up to 850px) stacks the rail above the resource
content; a phone shows the lists alone, with no rail (see
[phone layout of the Project tab](#phone-layout-of-the-project-tab)). There is
no shared rail API.

The rail has four compact icon tabs along its bottom: Measurements, Documents,
Photos and Schedule (three when the organization has scheduling off). Schedule is the scheduling widget: the project's own
schedule panel (`project-schedule/panel.js`) borrowed through `mountWidget` and
handed back with `releaseWidget`. There is one schedule panel and one set of
schedule state per window, so the widget and the Schedule tab are the same code
and never show at once. The widget has no title and no Appointment action,
offers Calendar and Timeline but not Routing, and uses a three-day short range
that is its default. In both forms the top bar ends with Today and its arrows
on the far right, with the views to their left, then view-specific controls,
then Appointment; do not put a control that changes with the view to the right
of one that does not. Measurements is the default and is the 3D roof viewer with its key
(line types, pitches and summary); the rail has no separate list of every
published measurement, and one must not be added back.
Documents mirrors Photos with a document viewer in place of the image viewer:
delivered roof measurement PDFs, customer PDFs and XML appear alongside accepted documents. These report entries reuse the authorized project report-asset loader and do not create material publications. PDFs open in the viewer; XML offers a download. All three use the organization-primary ruler icon, with customer/code badges where appropriate. For accepted documents, the selected document is rendered by FMDocRenderer above its published
materials, and a strip beneath lists every accepted document, with the first
selected. With no accepted documents the same viewer-above-strip layout stays,
showing No document selected and No documents yet. There is no Scope of Work tab and no tile-then-Back navigation. Document membership comes from persisted
material ledger origins, including an accepted snapshot identity, and requires a
signed/completed document. Drafts, standalone presentations, document types and
unpublished module instances do not establish membership. Materialized module
documents qualify through the same accepted-publication contract. Measurement
reads use the existing typed dataset publication provider and retain units. Older
completed reports use the authorized project-widget report/measurement contracts
without importing data; incomplete reports remain excluded.

Each strip entry shows the retained contract total, document type and material
count. The viewer uses neither a modal nor a generic JSON instance viewer. Measurement edits come from the roof key. They use project-local measurement
overrides, never write to the published source, and have the existing override
lifetime.

With no completed report, a project whose scope templates name a measurement
schema shows a measurements editor in the Measurements view instead of the
report's empty state: the schemas' dictionary measurements with labels and
units, required ones first, saved as the project's manual measurement dataset.
Once a report is complete the 3D model is the view again and a "Your entries"
control shows the earlier entries beside the report's numbers until they are
cleared. See [measurements entered by hand](measurement-schemas.md#entered-by-hand).

The right side has a thin action header, described below. Ten pixels of padding match its gutter.
Its three resource panes use the remaining height, scroll independently and narrow
empty panes when another has content. With no items, all three are equal and
show Empty List. First Add creates a missing typed list through the existing
writer and immediately adds an editable row. Later additions reuse that list.
The Price Book control lives in the Materials pane heading. Each actual list
has its own header, ordering/scheduling/compensation controls and direct Add.
Line items are single-line rows at every pane width: a thin drag handle, the
name (truncated when the pane is narrow), the color swatch, a quantity that
sizes to its digits, the unit as plain text that becomes an input on focus, the
read-only line total in whole dollars, and an expander. Expanding a row shows
its variant or pay type, the unit price (shown in whole dollars with
separators, edited as the stored number) and Remove beneath it. The row's hover
summary carries the full name, quantities, price and variant. Keep the
collapsed row to one line; put further per-item fields in the expanded detail.
Dragging the handle reorders an item or moves it to another list of the same
resource type; clicking it offers the same move as a menu. Reordering writes
the list's items as one version.
A list header is one line with no icon: collapse, name, subtotal (when the pane
has several lists or the list is collapsed), icon-only Schedule and Order, and
Delete. A list named after its category shows as Default. Collapsing a list is
local view state. Minimizing applies to a resource type column and leaves a
header pill to restore it. The measured/order units switch is in the action
header and applies to every list.
A list header's icon actions are drawn most used first; when they do not fit
beside the name, the assignee and the total, the least used move into a ⋮ menu
(`fitListActions`), which shows only when it holds something. A labor list's
work order document controls (Generate, or Open, Download and Update; see
[closeout](closeout.md#work-order-documents)) are among them, after Pay out.

**Scheduling off.** With the organization's `platform.scheduling` switch off
(`schedulingOn()` in `materials/project.js`: the host's `schedulingEnabled`
first, then the organization's flags), the Project tab has no Schedule view in
its rail, no Schedule button on any list or in the header, no Reserve equipment
action, no "Not scheduled" state, and starts no schedule placing. Ordering
still works: the order dialog's delivery date and time go in the supplier's
email and onto the order's `scheduled_window`, and neither the browser nor the
server (`createMaterialOrder`) makes or locks a schedule event.

**Equipment off.** With the organization's Equipment app (`apps.equipment`) off,
`listResourceTypes` leaves the equipment column out, so the tab (`equipmentOn()`)
has no equipment column, no Add an equipment list, no Reserve Equipment, no
equipment line item source and no equipment step in Fix all; a requirement that
equipment would meet shows as the work order's. The server refuses to make an
equipment list (`requireResourceType`, error `equipment_app_disabled`), to turn
a list into one, or to save the equipment column, and a scope makes none. An
equipment list made while the app was on is kept: it shows in the work order
column read-only (`equipmentListRetired`), with a note, its lines and Delete;
renaming it is allowed, a scope run leaves it as it is and withdraws its
generated schedule event. Turning the app back on makes it editable again.

**Work orders without assignees.** A work order is assigned to a group of users
or an outside company (users alone are not offered). With the groups app
(`apps.crew`) off, groups are not offered, and when the directory has no
outside company either (`laborAssignmentOn()`), a work order is a plain list of
labor line items added by hand, like materials: no assignment block or control,
no Generate from pay sheet, no Pay out (a list already paid out still shows it
and can be reopened) and no assigning in Fix all. The lines and any stored
assignment are unchanged, so turning groups on brings assignment back.

**Starting minimized.** When the project's requirements include nothing but
material (no work items or functions) and the Work order column has no lines or
assignee, the column opens minimized to its header tab. This is decided once
per project after both the lists and the requirements have loaded; restoring
it keeps it open.

**Assigning.** The assignment block (an unassigned, empty labor list, or a
project with requirements and no work order yet) and the assignment popover
list who does some of the job's work first, ranked by pay, then offer everyone
else who can be assigned behind "Show N more". The choice is never a bare
"nobody": while the directory loads it says so; a failed directory read or
price comparison says what failed and offers a retry; an empty directory says
where assignees are added and that only the caller's branches are listed; a
job nobody is marked for lists everyone and says why. The directory and the
prices redraw only the assignment blocks when they arrive (`syncAssignBlocks`),
so a read that finishes while someone types is not lost.

A labor list's header carries one assignment control, left of Schedule and
Delete, showing the assignee or Unassigned. It opens an app-owned popover, not
native selects: assignable work resources with their kind, member count and
default pay; project pay for an assigned list, with estimated hours beside it
only when the resolved pay uses hours; and salary treatment only when the
assignee's plan includes salary. Labor writers release the saving state before
re-rendering, then rebuild the open popover.
The action header holds restore tabs for minimized resource type columns on the
left and three short, tooltipped actions on the right: Category (new resource
type), Regenerate (generate lists from the scope) and the Measured/Order units
switch. Minimizing a column animates it into its tab and restoring animates it
back out. Dividers between columns are draggable and keyboard adjustable; two
neighbours trade width, the weights are remembered per browser, and
double-click resets them. A custom resource type can be removed from its
column heading through the `materials.resource-type.archive` writer, which
refuses built-in types and any type that still has an unarchived list in any
project; the record is retired, not deleted, so its id is never reused.
Deletion uses the domain archive writer; accepted document material sets cannot
be deleted through that writer and remain available to minimize.

The roof and aerial widgets mount eagerly once per project rail and remain in
memory through view switches, document previews and background rail updates.
Bottom tabs use the company primary color. Aerial images use the reusable image
viewer with cursor-centered scroll zoom, pointer panning, keyboard controls and
Fit. The roof viewer reserves bottom space for its collapsible 15-entry editor
key, uses five/four columns as width permits, and re-centers within the remaining
canvas. The authorized report publication provides bounded saved edge
classifications to recover chimney/transition types folded by the XML exporter;
endpoints absent from the saved geometry remain classified by XML. No report or
editor record is modified.

No manual page-refresh control is exposed. Idle visible background reads update
persisted lists/artifacts without evaluating calculations or creating records.
Focused edits, dialogs and writes defer these reads. Explicit generation,
ordering and scheduling remain domain commands on the right.

Removed contracts: `project_modal_region_app`, the dynamic left-region registry/mounting pipeline, `leftRegionRoot`, `setLeftColumnOverride`, `isLeftColumnOverridden`, and `projectModal.left`/`leftMode` interpretation. The window layout helper no longer has a shared-sidebar rollback flag or visibility callback. New apps must render their layout within their tab content rather than add shell regions or revive these contracts.

Each docked tab still has its own owned document for legacy app isolation. Realtime transport is shared with its owning portal; do not introduce another independent stream per pane.

Pane weights are relative. `project-layout.js` rescales them to average 1 on every arrangement, so a layout restored with normalized weights or a dragged divider never leaves free space; when the last docked pane closes (its X, Close pane in the tab menu, a single-pane layout, the docked document closing, or `clear()`), the remaining pane drops its inline flex and ratio and fills the window. Splitting again starts even.

Projects and Contacts share the [entity window shell](window-shell.md). Its optional persistent sidebar is declared by Contacts; Projects declare none and keep the content ownership above.

## The Money tab

Money (`apps/money/project.js`, named Financials through `money.project_tab`) is one surface with no rail and no
sub-tabs. Its header is the Docs and Photos one: the icon and **Money**, then Take a payment (the processor checkout,
`FirstMatePaymentIntake` with `prepareCheckout`; see [payments](payments.md)), Upload receipts and Generate invoice,
then Reports and Settings as icon buttons. There is no refresh control and no "updated" time. Under it the six project
figures (revenue, collected, remaining, cost forecast, forecast profit, profit to date) are a row of tiles; Cost
forecast opens the project's expense lists with their projected and actual costs.

Generate invoice is the invoice document's own workflow (`wfl_invoice` over `tpl_invoice_default`, GP-104): the same
one step (what to bill, other charges, dates, sales tax and its rate, paid in full, a note) and live preview as an
invoice made in Docs, in a wide modal. Its draft is resolved by `POST /v1/payments/.../projects/:id/invoices/draft`
(`documents/invoice-draft.ts`) and never saved; Generate makes the Finances invoice from it, with sales tax on the
other charges only (`tax_base: "charges"`), as the document taxes them. Change the step's questions in the config
library entry, not in the Money app. A workflow of one step shows no step list (`FMDocWorkflow`, `single-step`).

The rest is one ledger. The payment schedule (and autopay, when the customer has a saved method) runs across its
top. Below are every payment, refund, expense, invoice and receipt, searchable, filtered by type or expense
category, sorted by any column, shown as a list (default) or tiles (remembered in this browser). Payments, refunds
and expenses carry the running balance; invoices and receipts are records with their amounts and no balance.
A receipt shows its thumbnail and opens in the shared receipt viewer, routed by `receipt`. Opening an entry shows
it in a modal with what can be done to it (refund, reallocate, mark cleared, pay, remove, email, mark due, void,
review and apply). Adding a payment or an expense is a modal from the ledger's own buttons.

An expense category is the payable `kind`. Settings renames or hides the built-in four (`labor`, `material_order`,
`reimbursement`, `other`) and adds the organization's own, saved as the `money_settings` branch module
(`manage_projects` or `manage_company_settings`). A repeating expense is one payable per date through its end date
(at most 36), linked by `metadata.recurrence_group_id`; each is paid or removed on its own, and Recurring is offered
as a filter only when something recurs. Recurring billing comes from recurrence series and shows in the schedule.

The old view names stay valid route values: `moneyView` `payments`, `expenses`, `invoices`, `receipts` and
`recurring` select that ledger filter, `overview` and `ledger` show everything, `take_payment` opens Take a payment.
Explanations are tooltips (`data-fm-tooltip`), never sentences on the page. Colours are the organization's brand
(`--primary`); a status is only coloured when it needs attention. Modals are local to the tab and keep their own
dimming (`data-fm-window-backdrop="off"`); Escape closes the topmost one only. Test:
`public/v1/tests/navigation-contract.test.mjs` ("project Money is one ledger").

## Overview entry workflows and project trays

The Operations Measurements view starts with **No measurements.** when there is
no report or entered dataset. **Order measurement report** enters the same
configured FirstMeasure order session as the project details tray, preserving the project and
asking for its address when missing; it does not submit an order. The tray's measurement ordering widget is the
same entry point. **Add measurements manually** opens the existing schema-based
editor; without measurement schemas it is not offered. The widget lists what it offers in
`data-measurement-options` (`order`, `manual`), and the project details tour's Measurements step has a case for each
combination, so its copy names only the buttons on screen.
Existing manual values open in the editor, and completed reports keep their model.

The project's main Documents gallery also lists the delivered Customer Roof
Report, Roof Measurement Report and Roof Report XML. These are file references,
not new document instances. It uses Reports' asset resolution and release-hold
handling, replacing older PDF references by identity rather than duplicating
them. The default gallery density is Loose (large tiles); an explicit choice is
remembered for the current organization and user in this browser.

Overview also owns the focused New Report project picker and the map-first New Project
form. The same mounted details form provides contacts, address, property type, custom
fields, and initial actions. `firstmeasure.new_report_project` defaults to `auto`:
new reports skip the project picker when the effective `platform.new_button_mode`
is `report`, and use the picker for the selector menu. Explicit `on`/`off` overrides
always start a new project or show the picker, respectively. Existing-project
report/reorder entry points retain their project. Skipping the picker selects the
unsaved new-project form; it does not submit an order or eagerly save a project.
The project header presents a larger New Report heading
only until a project is selected or its address is defined. Known projects always retain
their normal identity and tabs, including unfinished report drafts; report intent changes
the content workflow independently of the header. Existing project selection uses the authoritative project
open path and the existing measurement reorder prefill. Choosing a project or an action
does not submit a report.

Contact controls share the header dropdown's flat rows, communication shortcuts, and
section dividers. Actions follow the address/type fields; custom fields are in the
right-hand panel and in the header dropdown after the address. Overview project-field autosave is independent of proposal document
persistence. Loading/hydration guards still prevent provisional records being written.

Shared right trays own the visible Notes composer. The legacy form note controls remain
mounted for compatibility but are hidden in Overview when shared trays are present.
Unsaved projects can mount the Notes workspace without creating a project; explicit note
submission or attachment preparation can request a saved draft. The composer survives
tray changes and acquisition of a project ID.

`FirstMateProjectTrays.definitions()` is the shared, capability-filtered registry for
header tabs and branch settings. Modules can declare additional trays with `register()`.
`project_configuration.default_project_tray` defaults to `notes`; `off` closes all trays.
Explicit tab/layout opens retain their intent, and late configuration does not override
a user's tray interaction. Overview container queries respond to the actual remaining
content width beside the right tray, rather than only the browser viewport.


To Do is registered immediately after Notes and reuses `PlatformActionItems.renderTodayList` with a project filter, including its future and completed sections. The legacy project to-do dock is suppressed when this tray is available. The agent's compact pin occupies 100px below an open tray or floats at the bottom right when no tray is selected. Pinning moves the same renderer and preserves the conversation; session ownership and global transfer are described in [global assistant architecture](global-assistant.md#project-tray-session-lifetime).

### Project details tray

The left project details tray (`#rDetailsTray`) starts open whenever the window opens a project: new, existing, with
an order or without. Nothing is remembered in the browser. A person's close holds for that project, including when a
new project takes its id through an autosave or a placed order, until another project opens or the window closes. On
a phone the tray is a sheet over the content, so it starts closed unless the project has no record yet or its report
order or picker is in progress.

Work that needs the window's width runs as a **flow**: the tray steps aside while it runs and comes back when it ends
(GP-100). A flow starts with `holdDetailsTray(owner)` (in `project-request/app.js`; tab apps call their host's
`holdDetailsTray`) and ends with the release it returns. The tray steps aside on a desktop when the flow starts,
whatever the window is doing: no window mode (a new project, a report order in progress or placed) holds a flow back,
because the person went there (GP-293); when the last running flow ends it opens again
only if a flow closed it. Opening or closing it by hand while flows run is what stays: that cancels the giving back,
and each running flow then leaves the tray alone for the rest of its run. Anything else opening it (a measurements
request) also cancels the giving back. Another project drops every run. The automatic close is announced as not the
person's (`user: false`), and nothing of it is remembered in the browser. `holdDetailsTray(owner, { close: false })`
only says a flow runs, for one that decides later whether to close the tray. Phones are unchanged: there the tray is
a sheet that is not open over the content anyway.

There are two ways to make something a flow (GP-195):

- **A whole tab** declares it in its app's manifest entry: `presentation: { projectModal: { detailsTray: 'aside' } }`
  (an organization's entitlement presentation may set it too). Each visit to the tab is a run named `tab:<tab id>`:
  the tray steps aside when the tab shows and comes back on leaving, only if the tab closed it. Moving between two
  such tabs keeps it aside without opening in between. The declaration is the only gate: an app only offered (its
  welcome) takes the tray too, and so does a project made with New project, also once it is saved in that window
  (the window keeps its creation mode until it closes). A guided experience playing in the window when the tab
  opens (the tray's own tour, a setup, the tab's tour) keeps the tray until the last one ends; the tab then closes
  it. Nothing asks whether a setup was finished: Operations used to wait for `operations.setup` to be completed or
  skipped (FM-611, GP-163), but most organizations leave it half done or never see it, so the tray never stepped
  aside for them. GP-195 removed that, but its checks, like the two before, used a saved project opened from a link.
  The window's modes are sticky: New project's stays after the project saves and an order's stays after it is placed,
  and each counted as "the form is the work" and kept the tray for the rest of that window (GP-293, found one at a
  time). The form is the work only when nothing takes the tray's place (`detailsTrayWorkflow`).
  `tests/project-details-tray-browser.test.mjs` covers both kinds of project; run it for any change to the tray.
  Operations (`project.materials`) declares it, because it shows the measurements itself, and Financials
  (`project.money`, every split-test version; GP-607), which needs the width.
- **Part of a tab** calls the host's `holdDetailsTray('<name>')` at its start and the release at its end:
  `documents.new` is a new document from the Docs tab's New, once a kind is picked (its opening screen) until the
  person leaves the document (its back arrow, or Send's Done for a document a host started); leaving the tab ends that
  run and coming back to the document starts another. A document opened from the list is not new. A Proposal picked
  before the organization has its own proposal opens the documents setup instead, which covers the whole window.

Never close the tray directly for either.

A link or a placed order that asks for Reports' measurements in an organization with
no Reports tab still opens it, because the tray is where they show. The report order's phone pages keep the form in
Overview. Full Exterior's capture panel closes only an open right-hand tray and restores it, never this one.
Test: `public/v1/tests/project-details-tray-browser.test.mjs`.

### Phone trays

On a phone (the window manager's `data-window-mobile`, else a 760px top-window
query) the header has no tray control. The same tray buttons, from the same
`definitions()` list (so a module's `register()`ed tray is there too), move
into a footer bar along the bottom of the project window, under the app and
any bar it draws at its bottom (Take photos), with an icon and a small label
each; the open tray's button is highlighted. Every tray but the Agent opens as
a bottom sheet over the app, above the footer: about 62% of the content height,
a drag handle (also a button that toggles full height), dragged up to grow or
down to close, closed by its ×, Escape or a tap on the dimmed app, one at a
time. Closing slides the sheet away with its content in place. The Agent is the
compact input bar described in [global assistant architecture](global-assistant.md#project-tray-session-lifetime).
The content sets `--fm-safe-bottom: 0px` while the footer is shown, so bars
inside it (the Take photos bar, the agent composer) leave the device's bottom
inset to the footer. Typing in an open tray (a sheet or the agent bar) lifts only
that tray onto the keyboard: while a text field in it has focus, the top page asks
the browser to lay the keyboard over the content (`navigator.virtualKeyboard.overlaysContent`,
so nothing is resized or panned to the field) and the tray rises by the keyboard's overlap
(`data-keyboard`, `--fm-keyboard-lift`); the app and the footer behind it stay put. Leaving
the field or closing the tray hands the keyboard back to the browser; browsers without the
API keep their own behaviour. Desktop keeps the header icons and right-hand trays.
Test: `tests/project-trays-footer-browser.test.mjs`.

### Phone layout of the Project tab

On a phone (the project window at most 760px wide, the same width as the
window shell's mobile layout) the Project tab (Materials app, named Operations
or Project through terminology) is its lists and nothing else: no rail and no
set of tabs, so no Lists label. Measurements, documents, photos and the
schedule are the project window's own tabs (the details tray, Docs, Photos and
Schedule); the platform MVP turns the Schedule tab on
(`sandbox_configuration/swf_mvp_platform`). `renderLeft` in
`materials/project.js` does not mount the rail on a phone (nothing of it is
read) and the phone styles hide its column and divider; a window that widens
mounts it, and one that narrows takes it away. A list's or the job's Schedule
button, which on a wider window shows the rail's Schedule view beside the
lists, starts placing on a phone and the schedule (`focusMaterialDelivery`)
opens the project window's Schedule tab (`showScheduleBesideLists`).

The lists are a carousel (`syncPhoneLists` in `materials/project.js`): every
category column (Materials, the Work order, any custom category, minimized or
not) and the Requirements tray, opened, are each one full-width item, in that
order. The action header (projected total, + Category, units, Regenerate,
order and the other actions, scrolling sideways when they do not fit) stays
above it. A strip of thin pills beneath names each list; the current one is
centred in the organization's primary colour and the others fade toward the
edges. A mostly sideways drag over the lists follows the finger and rolls to
the neighbour when let go past a quarter of the width or flicked; vertical
drags scroll the list. Tapping a pill jumps to it. Only the list on screen is
focusable. The list shown is remembered per project for the session. Line
controls are at least 36px tall on a phone. Nothing of this applies above
760px. Test: `tests/materials-phone-operations-browser.test.mjs`.

### Switching tabs keeps each tab as it was

Every tab's panel stays mounted while another tab shows, and coming back to a
tab shows it as it was left: its scroll, what was open and what it had loaded,
on a phone and on a desktop. A tab app's `activate` must not mount itself again
or read everything again when it already has the project. Operations reads its
lists once quietly (`refreshWorkspace`) and redraws only when they changed;
Docs keeps its gallery unless the documents changed (`renderIfChanged`); Photos
keeps its gallery and redraws it, still where it was scrolled, only when the
media read finds a change; Schedule draws again on the way back (it may have
changed from another tab) and restores where it was scrolled. Test:
`tests/project-tab-keep-alive-browser.test.mjs`.

Scheduling uses its full tab width, with one + Appointment button opening the shared booking widget. It declares no content sidebar; department, delivery and recurrence configuration belongs to the booking form. See [appointment planning](appointment-planning.md).

The global header also offers an independent dockable To Do tray through
`topbar.todos`. It reuses the shared list across projects and remains available
when the left column is collapsed or disabled. See [to-dos](todos.md).

The Project Photos tab uses the reusable photo gallery over the full rail height.
It reads the authorized completed-report publication and project-scoped Media list
once, selecting the frozen report aerial first. Its image viewer fills the upper
region and centers the largest contained image; a keyboard-accessible horizontal
divider resizes the default scrolling thumbnail row into a multirow grid. Selection,
zoom and divider state survive local tab switches.

The roof key shows published linear feet (falling back to saved XML edge geometry
in feet), with decimal inputs wired to the same project-local overrides as the
Measurements section. Compact type names retain full-name tooltips. Selecting a
type highlights all matching model edges. A top-left Pitch labels control toggles
face-mounted labels; each anchor maximizes interior clearance from the outer
boundary and all openings, avoiding concave voids and penetration holes.

## Document gallery covers

The Docs gallery uses slightly smaller square tiles. Every tile has a fixed-height footer with a single-line ellipsized title, its small type icon, and a date (or type label when no date exists). Document-specific values such as roof squares, area, amounts and milestones appear as pills over the preview, not extra footer rows. Report-family badges occupy the ruler icon's upper-right space.

The preview fits the page width and crops the bottom. Images use their existing thumbnail; PDFs render page one with pdf.js, and engine documents use an existing PDF when available or the resolved first page through the static document renderer. Modules with no page retain the large icon as well as the title icon. Only visible covers load, at most two concurrently, and renderer/PDF resources are released when tiles disappear. Preview reads do not generate PDFs or save document records.
