# Slots inventory: apps (2026-11-27)

Input for the slot contract (`slots-arch`) and the merged migration list. Scope: every app's own headers, toolbars,
section button rows and its own modals. Not covered: portal shell and project window (sibling `slots-inv-shell`).
Read from source at `443657199` (branch `claude/slots-inv-apps-e9b068`). No app code changed, nothing put on the live
layer, no rollout, no setting changed on dev.

Parts: 1 findings that change the design · 2 slot styles · 3 item model · 4 migration order · 5 flow candidates ·
6 permission-based hiding · 7 screenshots and coverage · Appendices A–E (the per-row records).

Record counts (many records group related rows): A projects/contacts/feed/CRM/partners/receipts/new project 78;
B scheduling/field/stats/invoices/equipment/billing/orders ~64; C documents/studios/editors/flows/forms ~66;
D communications/financials/payroll ~66; E settings/people ~73.

## 1. Findings that change the design

1. **`AppChrome` is barely used.** Only Partners, Financials, Payroll, the Communications group and channels' wrapper
   call it (App Studio hand-writes `data-app-header="shared"`). My Projects, My Contacts, Feed, Doc Studio, Web
   Editor, Equipment, Invoices, Training carry a bare `data-app-header` with their own CSS; CRM, Scheduling, Stats,
   Settings and People use neither. The My Projects / Contacts / Feed "shared style" is three separate CSS copies.
2. **There is no My Projects "Ops" view.** Its views are Stages, List, Tiles, Map. The Closeout button is in the
   project window's Operations tab (`materials/project.js:8342`), so that migration belongs to the project-window
   inventory. It is still a flow candidate.
3. **Declarative toolbars already exist and should be adopted, not replaced:** People `listPage` / `entityModal` /
   `pageKit` (actions as data with `needs`), Payroll `ACTIONS` + `button(id)`, photo gallery `toolbarActions` /
   `selectionActions` (used by six apps), document viewer `actions[]`, flow player footer, `FirstMateSettingsPages`.
4. **At least six segmented-control implementations in the scheduling/field apps alone** (`.dash-segmented`,
   `.prs-view-switch`, `.eq-views`, `.inv-switch`, `.fb-seg`, `.mts-tabs`), plus `.v-view-switch`, `.ct-segment`,
   `.pf-density`, `.crm-seg`, `.app-tabs`, `app-tab-strip`, settings sub-tabs, window-manager tray tabs. Button CSS
   has 25+ per-app namespaces.
5. **Behaviour is keyed on presentation.** Settings autosave hides buttons by their label text
   (`installAutosave`); channels' phone kebab clones header buttons by title; the document editor menubar clicks
   toolbar buttons by title; scheduling swipe code excludes rows by class. Slots that rename, reorder or restyle
   break these unless they get explicit item ids and flags first.
6. **Listeners are bound to ids or classes after `innerHTML`** in nearly every app. A slot library that renders the
   buttons must own the click and call a registered handler id; that is the main migration cost.
7. **Responsive rules mix viewport media queries (800/760 px) and container queries** (`v-app` 820 px). The slot
   library should size by its own container.
8. **Buttons that must not be free items:** autosaving Save/Discard footers, wizard footers (the flow player's),
   editor undo/format toolbars, call controls, consent/payment buttons. Declare these `locked` (restyle only).

## 2. Slot styles (clusters)

| style | where | default look (parameters) | phone |
|---|---|---|---|
| `app-header` | Projects, Contacts, Feed, Partners, Financials, Payroll, Comms, Doc Studio, Web Editor, Training, App Studio, Equipment, Invoices, Documents, Scheduling toolbar, People list headers | icon tile 36px radius 10 primary; title 24px/650 + subtitle 12px; padding 18/22, min-height 80, transparent on page bg, no border; tools right, gap 8; buttons min-h 34–40, radius 8–10, 12px/600, bordered white; one filled primary | title moves to shell top bar (<=820); tools one row, labels collapse to icons with tooltips; primary becomes square "+" |
| `view-switcher` (inside a header or toolbar) | Map/Stages/Tiles/List, Tiles/List, Feed density, Day/4 Day/Week/Month, Equipment views, Invoices switch | joined segments, 1px #d0d5dd, end radius 10, min-h 38, 12px/900, selected = 10% primary tint + primary text; icon+label or icon-only | icons only; Scheduling uses a menu instead |
| `tab-strip` (section navigation) | AppChrome strip, settings/People/Billing/Contacts sub-tabs, Phone settings nav, contact window tabs, CRM settings, studios' folder rows | variants: `segmented` (desktop AppChrome), `pill-track` (settings: grey track, white selected), `pills` (.app-tabs: 7px radius, 9% tint), `underline` (contact window, 3px primary), `rail` (CRM, Settings left list) | full-width row, 46px; <600px stacked icon over label, then short labels; horizontal scroll for pill-track |
| `section-toolbar` | settings pane heads, card heads (Billing, Payroll, Financials, Call Center), CRM view header, empty-state action rows | title 16–20px left (+count, info), actions right, secondary buttons with one primary, no background | wraps under title; secondary labels may become icons |
| `filter-bar` | Users/pay-sheet lists, CRM, Inbox chips and statuses, History/Earnings/Timesheets, Financials, pricebook search | search (grows), filter chips with counts, selects, date range, trailing "Filter"/"Display" popover; active-filter chip row below | chips scroll; filters move into a sheet |
| `bulk-bar` | CRM bulk actions, Feed `.pf-selectionbar`, gallery `.pf-seldock` | count + clear left, actions, danger last; docked bottom or replacing the toolbar | bottom dock, icon over label |
| `detail-actions` | invoice detail, CRM drawer, contact Call/Text/Email, document viewer rail, phone/call detail, partner and receipt detail | equal-width or stacked buttons; one primary; row (drawer) or column (viewer rail) | 2–3 per row, sticky bottom in sheets |
| `editor-toolbar` | Doc/Visual/Presentation editors, Doc Studio, Web Editor, flow editors, Forms, App Studio workspace, pay sheet editor, report order | height ~48–56, back + editable title + status left, mode switcher centre, history/preview/publish right (primary far right), overflow menu | overflow list; some hide whole groups |
| `window-header` | contact window, entity modals, drawers, dialogs | title left, icon buttons right (close always last, fixed) | full screen, back replaces close |
| `action-footer` | dialog/drawer footers, settings save rows | right aligned: cancel/secondary then primary; destructive or status left; sticky | full-width stacked or two columns |
| `floating-action` | Feed "Take photos", contact "+ New Project", Scheduling phone "+" | one primary pill, bottom right or full-width bottom | full width |

Suggested contract: **11 styles**, of which the first six are "open" (organizations add, hide, reorder, restyle) and
`detail-actions` and `floating-action` open for add/hide; `editor-toolbar`, `window-header` and `action-footer` open
only for added items, with built-in items locked.

## 3. Item model the inventory needs

- **Kinds:** button, link, segmented/view group, tab, menu (with items), popover (custom panel such as Manage view),
  search, filter chips, select, date range, toggle, status text/badge, custom (registered renderer: department
  picker, month title with arrows, dial controls, avatar/presence).
- **Fields:** stable id, label (language key), short label, icon, tooltip, emphasis `primary|secondary|quiet|icon|danger`,
  group `start|center|end`, order, `pinned: first|last` (close, primary far right, Settings far right), overflow
  priority, per-size presentation (`label|icon|overflow|hidden`), badge/count, active and busy state, `locked`,
  `autosave_exempt`, action (`route|handler|modal|menu|flow:<id>` with context), visibility (app, feature flag,
  capability, state condition, device).
- **Ordering seen today:** title · view switcher · filters · secondary (Import) · Manage view/Settings · primary far
  right. Outliers: Scheduling puts primary far left; Contacts puts primary after Manage view; Settings is a last tab
  in Financials/Payroll and a gear in Scheduling.
- **"Manage view" is built four ways** (projects panel/sheet, contacts `details` menu, Feed "Shown" popover, CRM
  "Display"): make it one popover item whose body is app-provided.
- Slots need **runtime item sources** (Doc Studio folders, CRM saved views, settings tabs injected by
  `settings/company.js` into Pricebook, channel header actions, scheduling department toggles).

## 4. Migration order and difficulty

| wave | app (rows) | size | why |
|---|---|---|---|
| 0 | slot library + `AppChrome.header`/`tabStrip` as its first renderer | M | changes six apps at once |
| 1 pilot | Partners | S | one header call, one button helper, delegated handler (hard-coded English to key first) |
| 1 pilot | Document viewer rail, photo gallery `toolbarActions`/`selectionActions`, Documents tab | S (gallery M: six consumers) | already data |
| 1 pilot | Payroll header + `ACTIONS` rows | M | data and permission aware |
| 1 pilot | People list pages and entity modals (`listPage`, `entityModal`) | M | translate arrays; tests pin `pp-*` |
| 2 | Financials, Invoices, Receipts, Project map, Sales, Crew, Billing/promo/referrals/help rows | S–M | few rows |
| 2 | My Contacts list | M | header re-rendered wholesale; first of the Projects/Contacts/Feed style |
| 3 | My Projects (map view M) | XL | static ids, order mutated in JS, three layouts on same classes, pinned tests |
| 3 | Feed | L | re-rendered per interaction, device view list, many tests |
| 3 | CRM, Stats, Feedback, Equipment | M, M, M, L | popovers; phone CSS keyed on classes |
| 3 | Settings sub-tab strips (`FirstMateSettingsPages`) | M | one adapter covers most panes |
| 4 | Training (+Studio), App Studio, Web Editor headers, Automations Hub, Checklists settings, Onboarding, Materials settings | S–M | per-view headers |
| 4 | Communications workspace, Inbox | L, M | string templates, permission hiding after render |
| 4 | Doc Studio, Pricebook, Flow editors, Forms | L, L, M, M | five headers; global ids |
| 5 | Scheduling + `platform-schedule-view` | XL + L | two toolbar systems, swipe code, data-attribute tests |
| 5 | Settings shell and per-library pane headers | XL | 13k-line closure, label-based autosave, click-by-index sub-tab clones |
| 5 | Channels, Phone (modal/tray/call panel), Document/visual editor, Assistant, Guided experience rows, Project request and exterior order | XL/L | imperative DOM, state machines; migrate only added items |
| skip | Proposals global (hidden), `apps/calls` stub, legacy report modal in My Projects (unreachable), dead Settings panes | — | delete instead |

Small settings libraries (feed, channels, scope events, live chat) are S; comms, CRM, contacts, feedback, forms,
suppliers M; domains, platform billing, phone, payroll L; SMS registration and the Money iframe overlay XL.

## 5. Flow candidates (buttons that launch a multi-step thing)

Best first conversions (self-contained, entry button in a slot today): Contacts **Import**; Partners **Add partner**
and **Share an item**; Feed **Post** / **Take photos → Add to project**; CRM **Work this list**, **Record a result**,
**Set it up**; People **Invite user**; Equipment **Add unit**; project-window **Closeout**.

| area | button (row) → steps |
|---|---|
| Projects / project request | New project (search miss, map empty, contact window) → pin, type, details; Order Measurements/Report/Full Exterior/Reorder → location, photos, delivery, review, duplicate check, charge; capture (Start recording); document "Start a new project" picker; signing "Finish and Send"; drag New lead → stage (starts scope) |
| Contacts / CRM | Import → file, mapping, preview, commit, undo; New view → collection, filters, save; Record a result; Customer cancelled; Work this list → per-contact call/result loop; Merge; CRM preset; New flow |
| Feed / receipts / partners | Take photos; Add to project; Post composer; Approve reimbursement; Review & apply; Add partner; Share item/channel; Assignments; Offer work/Schedule; Pay invoice; Review and sign |
| Scheduling / field | + Appointment (booking; setup guide first); Set up salespeople/teams; recurring-save scope choice; Auto-route; Clock out summary; receipt upload; follow-up outcome; canvassing Create Lead |
| Money | Invoices: Set up payments, New invoice, Quick send, Send/Reminder/Record payment/Void/Hold (single-step); Payroll: Draft pay run → approve → copy out → paid, Make your own file/report, Record payment, new plan/rule/split rule; disputes Submit response |
| Communications | Set up texts and calls; SMS registration; Start list / Auto dial / Call Next; New script; Take over; Transfer; Add person; Record with consent; Run check; New text; huddle; screen clip; schedule message |
| Documents / studios | Send document; New template/workflow/theme/folder; Document modules; New website/page, Publish page, Domains purchase; Training Assignments/Preview/Bulk import; New app, Import app, Publish app; New form; staff "New lead" and `flow:<id>` New-menu items; Pricebook Generate from proposals; Automations "Run the setup"; onboarding steps; guided setup finish |
| Settings | Payments merchant wizard / continue application; Add bank account; Add domain; Add credit / subscription / auto top-up; New connection; Add Project Scope; Add notification; calculations editor; app setup "Set up"; Apply/New preset; Price sheet upload; Invite to link; phone campaign/pool/port/reputation |

A slot item should be able to name `flow:<id>` today; most of these remain modals until their flow exists. Many have a
setup guard ("Setup" badge → guide first), so the item action needs a guard/variant, not two buttons.

## 6. Hidden or disabled by permission (flagged)

Per-row conditions are marked `PERM` in the appendices (about 135 marks). Patterns:
- **Omitted at render:** Payroll `ACTIONS`, People `needs` (an action without `needs` is silently dropped), Feed Post /
  Add to project, CRM share/edit/flows, Studio and settings `canX` constants, order buttons (`order_reports`), column
  drag (`manage_projects`).
- **Rendered then `hidden`:** Communications lists (`workspace.js:242`, `:493-498`). **Disabled with title:** several
  comms and settings buttons.
- **No client check (server only):** Contacts Import/New contact, contact window New Project (while search "New
  project" needs `order_reports`), CRM bulk actions, gallery Delete, Empty Trash, reimbursement approve/reject,
  new-lead Start/Not a lead, Equipment header, invoice detail actions, studios' authoring buttons, Communications
  "App layout" tab, Financials settings gear.
The contract needs one rule: an item's permission comes from its action (publication/route), evaluated the same way for
built-in and organization-added items; organization "hide" is separate from permission.

## 7. Screenshots and coverage

`slots-apps/`. **Dev** shots: sandbox test organization on dev.1m8.ai (already signed in in Chrome), own tab, portal
loaded in a 1280x820 or 375x812 same-origin frame (media queries follow the frame), guided-tour popups hidden in the
page only. Some are saved at reduced pixel size. **Fixture** shots (`fx-*`): the repo's headless browser tests with
made-up data, for apps the test organization has not started; they show real renderers outside the portal shell.

| group | screenshots |
|---|---|
| contact | [contact-window-1280](slots-apps/contact-window-1280.png) |
| contacts | [contacts-list-1280](slots-apps/contacts-list-1280.png) · [contacts-list-375](slots-apps/contacts-list-375.png) |
| feed | [feed-1280](slots-apps/feed-1280.png) · [feed-375](slots-apps/feed-375.png) |
| fx-appstudio | [fx-appstudio-home](slots-apps/fx-appstudio-home.png) · [fx-appstudio-publish](slots-apps/fx-appstudio-publish.png) · [fx-appstudio-workspace-1280](slots-apps/fx-appstudio-workspace-1280.png) · [fx-appstudio-workspace-560](slots-apps/fx-appstudio-workspace-560.png) |
| fx-channels | [fx-channels-header](slots-apps/fx-channels-header.png) |
| fx-crm | [fx-crm-new-leads](slots-apps/fx-crm-new-leads.png) · [fx-crm-phone-assistant-bar](slots-apps/fx-crm-phone-assistant-bar.png) |
| fx-docs | [fx-docs-covers-desktop](slots-apps/fx-docs-covers-desktop.png) · [fx-docs-covers-phone](slots-apps/fx-docs-covers-phone.png) |
| fx-flows | [fx-flows-editor-narrow](slots-apps/fx-flows-editor-narrow.png) · [fx-flows-editor](slots-apps/fx-flows-editor.png) · [fx-flows-list](slots-apps/fx-flows-list.png) |
| fx-forms | [fx-forms-staff-editor](slots-apps/fx-forms-staff-editor.png) |
| fx-materials | [fx-materials-calculations-1280](slots-apps/fx-materials-calculations-1280.png) · [fx-materials-modal-pricebook](slots-apps/fx-materials-modal-pricebook.png) |
| fx-payroll | [fx-payroll-approvals-desktop](slots-apps/fx-payroll-approvals-desktop.png) · [fx-payroll-approvals-phone](slots-apps/fx-payroll-approvals-phone.png) · [fx-payroll-earnings-desktop](slots-apps/fx-payroll-earnings-desktop.png) · [fx-payroll-earnings-phone](slots-apps/fx-payroll-earnings-phone.png) · [fx-payroll-history-desktop](slots-apps/fx-payroll-history-desktop.png) · [fx-payroll-history-phone](slots-apps/fx-payroll-history-phone.png) · [fx-payroll-my-pay-desktop](slots-apps/fx-payroll-my-pay-desktop.png) · [fx-payroll-my-pay-phone](slots-apps/fx-payroll-my-pay-phone.png) · [fx-payroll-pay-run-preview-desktop](slots-apps/fx-payroll-pay-run-preview-desktop.png) · [fx-payroll-pay-run-preview-phone](slots-apps/fx-payroll-pay-run-preview-phone.png) · [fx-payroll-pay-runs-desktop](slots-apps/fx-payroll-pay-runs-desktop.png) · [fx-payroll-pay-runs-phone](slots-apps/fx-payroll-pay-runs-phone.png) · [fx-payroll-reports-desktop](slots-apps/fx-payroll-reports-desktop.png) · [fx-payroll-reports-phone](slots-apps/fx-payroll-reports-phone.png) |
| fx-payrollsettings | [fx-payrollsettings-pay-lists](slots-apps/fx-payrollsettings-pay-lists.png) · [fx-payrollsettings-plan-editor](slots-apps/fx-payrollsettings-plan-editor.png) |
| fx-payrules | [fx-payrules-review](slots-apps/fx-payrules-review.png) |
| fx-paysheets | [fx-paysheets-editor-desktop](slots-apps/fx-paysheets-editor-desktop.png) · [fx-paysheets-editor-phone](slots-apps/fx-paysheets-editor-phone.png) · [fx-paysheets-list-desktop](slots-apps/fx-paysheets-list-desktop.png) · [fx-paysheets-list-phone](slots-apps/fx-paysheets-list-phone.png) · [fx-paysheets-try-desktop](slots-apps/fx-paysheets-try-desktop.png) · [fx-paysheets-try-phone](slots-apps/fx-paysheets-try-phone.png) |
| fx-phone | [fx-phone-docked](slots-apps/fx-phone-docked.png) · [fx-phone-floating](slots-apps/fx-phone-floating.png) · [fx-phone-voicemail](slots-apps/fx-phone-voicemail.png) |
| projects | [projects-list-1280](slots-apps/projects-list-1280.png) · [projects-list-375](slots-apps/projects-list-375.png) · [projects-list-manage-view-1280](slots-apps/projects-list-manage-view-1280.png) · [projects-map-1280](slots-apps/projects-map-1280.png) · [projects-stages-1280](slots-apps/projects-stages-1280.png) · [projects-stages-375](slots-apps/projects-stages-375.png) · [projects-tiles-1280](slots-apps/projects-tiles-1280.png) |
| scheduling | [scheduling-1280](slots-apps/scheduling-1280.png) · [scheduling-375](slots-apps/scheduling-375.png) |
| settings | [settings-375](slots-apps/settings-375.png) · [settings-billing-1280](slots-apps/settings-billing-1280.png) · [settings-company-1280](slots-apps/settings-company-1280.png) · [settings-contacts-1280](slots-apps/settings-contacts-1280.png) · [settings-notifications-1280](slots-apps/settings-notifications-1280.png) · [settings-people-375](slots-apps/settings-people-375.png) · [settings-people-overview-1280](slots-apps/settings-people-overview-1280.png) · [settings-people-users-1280](slots-apps/settings-people-users-1280.png) · [settings-pricebook-1280](slots-apps/settings-pricebook-1280.png) · [settings-reports-1280](slots-apps/settings-reports-1280.png) · [settings-scheduling-1280](slots-apps/settings-scheduling-1280.png) · [settings-scopes-1280](slots-apps/settings-scopes-1280.png) |
| welcome | [welcome-channels-1280](slots-apps/welcome-channels-1280.png) · [welcome-communications-1280](slots-apps/welcome-communications-1280.png) · [welcome-communications-375](slots-apps/welcome-communications-375.png) · [welcome-crm-1280](slots-apps/welcome-crm-1280.png) |

**Missing screenshots.** The test organization has Communications, Call center, Channels, Financials, Stats and CRM
behind "Get Started" (not pressed: it changes the organization), and several apps are not on at all. No usable
screenshot exists for: Communications workspace, Inbox, Call Center, Financials, Stats, Partners, Receipts, Invoices,
Equipment, Feedback, Crew/Sales pages, Training, Doc Studio, Web Editor, Automations Hub, Checklists, the New
project window, the appointment popup and most modals. Both widths exist only for the main Projects, Contacts, Feed,
Scheduling, Settings, People and Payroll views. `fx-crm-*` show the header and rail with a "could not be loaded" body.

**Tests seen failing in this checkout** while rendering (not investigated; may be local setup):
`app-groups-browser` (both browser cases), `crm-app-browser` (both), `documents-mobile-browser` (1),
`forms-browser` (3), `people-settings-browser` (1), `phone-tray-browser` (1), `materials-settings-browser` (2).

Not verified: records come from reading source (tests were matched by search, not read); several very long or
minified files were read by targeted search, so small popover or per-row buttons may be missing. Each appendix lists its
own gaps under its notes.


---

# Appendix A: Projects, contacts, feed, CRM, partners, receipts, new project

## Inventory A: projects, contacts, photos feed, crm, partners, receipts, project-map, project-request

Paths are under `public/libraries/apps/` unless they start with `public/`. Tests are under `public/v1/tests/` unless prefixed `tests/` (repo root). Test lists come from grepping ids/classes; they show which files mention the row, not that they assert on it.
"PERM" = hidden or disabled by user permission or role.

## projects

Not found: there is no "Ops" view in My Projects. `VIEW_MODES` = tiles, list, stages, map (`projects/viewer.js:21`). The only Closeout button is in the project tab `materials/project.js:8342` (recorded at the end of this section).
None of these rows use AppChrome. `.v-head` carries the bare `data-app-header` attribute.

#### My Projects — all views — page header
- ID: projects.list.header
- Code: `projects/viewer.js:8317-8328` (markup in `mount`), handlers 8416-8467, `updateViewControls` 6312, `orderViewButtons` 6209, `syncCompactTooltips` 6353; CSS 391-408, map overlay 1286-1325, narrow 759-800, 1153-1210
- Chrome: data-app-header only
- Cluster: app-header (with view-switcher)
- Items:

| # | item | kind | label / icon | emphasis | group/side | does | visibility rule |
|---|---|---|---|---|---|---|---|
| 1 | title | custom | "My Projects" / fa-folder-open | - | left | none | hidden at app width <=820 (1197) |
| 2 | vViewStages | view-switcher | Stages / fa-table-columns | segment | right | setView('stages', remember) 8418 | `stagesViewEnabled()` (flag, 57) |
| 3 | vViewList | view-switcher | List / fa-list | segment | right | setView('list') | always |
| 4 | vViewTiles | view-switcher | Tiles / fa-grip | segment | right | setView('tiles') | always |
| 5 | vViewMap | view-switcher | Map / fa-map-location-dot | segment | right | setView('map') | `mapViewEnabled()` (flag, 63) |
| 6 | vManageView | menu | Manage view / fa-sliders | secondary | far right | toggles panel (see projects.manage-view) | wrap hidden unless `projectBoardsEnabled()` 6325 |

- Order/priority: Stages, List, Tiles, Map; app option `map_first` reorders to Map, Stages, Tiles, List (6207-6216). Manage view always last. Buttons carry `data-app-subview="portal.viewer:<mode>"` (left-column pins).
- Responsive: `@container v-app (max-width:820px)` icons only, title hidden (1195-1207); <=480 (1153), <=380 (1183). Map view: header floats over map; 821-1120 hides title, 821-980 icons only (1313-1323). Icon-only state adds tooltips by computed style.
- Tests: left-column-pins-browser, projects-app-width-browser, projects-map-view, projects-mobile-browser

#### My Projects — all views — search row
- ID: projects.list.search
- Code: `projects/viewer.js:8329` markup, 8404-8415 handlers, `renderSearchCreate` 6822, `canStartProject` 6812, `startNewProject` 6817; CSS 385-390
- Chrome: hand-built
- Cluster: filter-bar
- Items:

| # | item | kind | label / icon | emphasis | group/side | does | visibility rule |
|---|---|---|---|---|---|---|---|
| 1 | vReportSearch | search | "Search address, contact..." | - | - | refetch page 1, 250 ms debounce | whole row rendered only when flag `platform.expanded_access` is not true |
| 2 | vSearchCreate | button | "Create a new project for {address}" / fa-plus | dropdown row | under search | `Portal.modules.request.open(null,{workflow:'project',address})` WIZARD | **PERM** `hasPerm('order_reports')`, no `data-fm-assigned-only`, search settled with 0 results |

- Order/priority: map view puts it in header column 3 (1293); narrow map: second row (1304)
- Responsive: 759-767, 1304
- Tests: projects-map-view

#### My Projects — Stages/List/Map — board and department picker
- ID: projects.list.board-picker
- Code: `projects/viewer.js:8330-8334` (`.v-bar #vWorkBoardSummary`), `renderWorkBoardSummary` 5836-5900, `workBoardOptionHtml` 5434, `workBoardMenuHtml` 5439, `selectWorkBoard` 5475; CSS 409, 512-516, 866
- Chrome: hand-built
- Cluster: view-switcher (board)
- Items:

| # | item | kind | label / icon | emphasis | group/side | does | visibility rule |
|---|---|---|---|---|---|---|---|
| 1 | department select | filter (native select) | "All available departments" + departments | - | first (prepended) | refetch boards | `show_selector` and >1 department (5342) |
| 2 | vWorkBoardTrigger | menu | board name / chevron | - | - | opens listbox | >1 real board (5338) |
| 2a | All boards option | menu item | All boards + count | - | top | selectWorkBoard('all') | List and Map only (5444) |
| 2b | board options | menu item | dot, name, count, check | - | by project count (5348) | selectWorkBoard | - |
| 2c | Unused toggle | menu item | "Unused" + count | - | bottom | expands boards with no projects | any empty board |

- Order/priority: picker absent when nothing to choose; synthetic "No board" board added when several boards
- Responsive: 866, map glass style 1299-1305
- Tests: tests/projects-board-picker-style.test.mjs, project-board-controls, projects-app-width-browser, work-departments-browser

#### My Projects — Manage view panel / phone sheet
- ID: projects.list.manage-view
- Code: `projects/viewer.js` `renderManageViewPanelContent` 6290-6311, `enhanceManageViewSheet` 6235, handlers 8420-8496; sharing fields `partners/shared-list.js:29-34`; CSS 413-428, 1238-1259
- Chrome: hand-built
- Cluster: filter-bar (popover / bottom sheet)
- Items by view:

| view | items (top to bottom) |
|---|---|
| list | title "List columns"; column checkboxes (min 1 kept, stored in localStorage); note; sharing fields |
| map | title "Map view" + info tooltip; "List order" select; Ascending/Descending button; sharing fields |
| stages | title; "Order by" select; direction button; sharing fields; note about received projects |
| tiles | title; "Stage" select; "Order by" select; direction button; sharing fields |

  Sharing fields: "Our projects" and "shared with us" checkboxes plus "Shared by" organizations, only when incoming shares exist.
  Phone only: close X (header), selects replaced by custom dropdowns, drag grip.
- Visibility: button only with project boards enabled
- Responsive: `popover` bottom sheet at viewport <=820 (`isPhoneViewport` 5164, CSS 1238)
- Tests: projects-app-width-browser, projects-mobile-browser

#### My Projects — Stages — phone stage switcher
- ID: projects.stages.mobile-switcher
- Code: `renderStagesShell` 5290-5300, `reconcileMobileStageSwitcher` 5590-5809; CSS 511, 875+
- Chrome: hand-built. Cluster: view-switcher/tab-strip
- Items: previous arrow (button, disabled at start); one tab per stage (name + count, `role=tab`, data from board columns); next arrow (disabled at end). Swipe gesture bound to the board.
- Responsive: shown only in phone layout (container <=820)
- Tests: projects-mobile-browser

#### My Projects — Stages — column header
- ID: projects.stages.column-head
- Code: `reconcileStageColumns` 5810-5835
- Items: icon, stage title, count. No buttons. Columns are drop targets (`bindStageColumnDrop` 5412; **PERM** `permissions.manage_projects` or `*`, 73-76; manual movement flag; New lead drop starts a scope, 5359).
- Tests: projects-app-width-browser, projects-mobile-browser

#### My Projects — List — column header row and group headers
- ID: projects.list.table-head
- Code: `renderListShell` 6464, `wireListHeaderSort` 6471, `appendListGroup` 6640, `foldEmptyListGroups` 6669
- Items: one sortable header cell per visible column (click toggles sort); group header (collapse toggle, name, count) per stage/board; phone "Empty stages/boards" fold toggle.
- Tests: projects-app-width-browser, projects-mobile-browser
- Per-row actions (mentioned once): camera button on tiles, list rows, stage cards (`cameraButtonHtml` 5135, only if `FirstMateCamera.open`); "View"/"Open" text; shared-project rows open the Partners tab.

#### My Projects — Tiles — pagination
- ID: projects.tiles.pagination
- Code: `renderPagination` 6124-6164 (`#vPagination`, divs not buttons); CSS 748, 1135
- Items: prev chevron, page numbers (max 7 with ellipses), next chevron
- Visibility: hidden on map; hidden when boards on and view is stages/list or a tile stage filter; hidden at 1 page; hidden `.v-wrap.is-map`
- Tests: none found

#### My Projects — all views — empty states
- ID: projects.list.empty
- Code: `renderResults` 6840-6861, `mountStageItems` 5529
- Items: text only (loading, error, "No visible projects", "No projects yet" naming "New Project", "No matches", stage "No projects here"). The only button is in the map tray (below).

#### My Projects — Map — controls
- ID: projects.map.controls
- Code: `projects/map-view.js:520-529` markup, 546-552 handlers; CSS 159-195
- Chrome: hand-built. Cluster: editor-toolbar (map controls)
- Items: Show all projects (icon fa-expand, `fitAll`); Satellite view (toggle, fa-satellite, stored in localStorage). Always visible.
- Responsive: container `pm` <=700 (164), media <=820 (188), 176-177 reposition
- Tests: projects-map-view, projects-map-empty-browser, projects-map-stage-headers-browser, projects-mobile-browser

#### My Projects — Map — tray header, reopen pill, group headers, empty state
- ID: projects.map.tray
- Code: `projects/map-view.js:523` (reopen), 531-535 (head), 539-566 (handlers), 689 (create), `renderList` 677-725
- Chrome: hand-built. Cluster: section-toolbar
- Items: "Projects (n)" reopen pill (when tray closed; hidden in sheet mode); grip; title + subtitle; collapse chevron (icon-only); per-stage collapsible group header; empty state "New project" button (`state.model.create`, **PERM** only when `canStartProject()` and no projects at all, viewer.js 6838) WIZARD.
- Responsive: width <=700 becomes a draggable bottom sheet (`isSheet` 579, `bindSheetDrag`)
- Tests: as above

#### My Projects — Map — pin preview card footer
- ID: projects.map.preview
- Code: `projects/map-view.js:915-922`
- Items: close X; stage pill; camera (only if camera available); Open (primary, `openItem`).
- Tests: projects-map-view, projects-mobile-browser

#### My Projects — report viewer modal — side column footer actions
- ID: projects.report.side-actions
- Code: `viewer.js:8341-8365`, `renderSidebarActions` 1627, `renderInstantSidebar` 7663, rejected panel 8098-8108, `rejectedReorderButtonHtml` 163, `showDlButton` 7400; contact save 7491
- Chrome: hand-built. Cluster: modal-footer
- Opens only when `_forceLegacyViewer` is set or `Portal.modules.request.openProject` is missing (7416); `_forceLegacyViewer` is set nowhere in the repo.
- Items:

| # | item | kind | label | emphasis | does | visibility rule |
|---|---|---|---|---|---|---|
| 0 | vmX | button | close | icon | closeModal | always (top right of modal) |
| 1 | vmCustomerSave | button | Save (contact fields) | secondary | saveProjectCustomerInfo | always |
| 2 | vmOrderFull | button | Order Full Report - {credit} | primary | upgrade dialog WIZARD | report mode instant and no linked full project; no permission check |
| 3 | processing chip / rework and corrected notices | status | - | - | - | state |
| 4 | vmDlReport | link | Download (Corrected) Report PDF | primary | file | file exists |
| 5 | vmDlSummary | link | Download Customer PDF | secondary | file | file exists |
| 6 | vmDlXml | link | Download XML Model | secondary | forced download | XML exists |
| - | vmRejectedReorder | button (in main pane) | Reorder as Commercial/Multi-family | primary | `openRejectedReorder` WIZARD | rejected, correct type commercial/multifamily, not full exterior |
| - | vmRejectedOrderFull | button (in main pane) | Order Full Report - $n | primary | upgrade dialog | instant miss `no_structure_at_pin` |

- Tests: none found

#### My Projects — report viewer modal — main and measurement tab strips
- ID: projects.report.tabs
- Code: `renderModalTabs` 3933, `renderMeasurementTabs` 3970 (both use `Portal.ProjectViewer.renderTabs`, `public/portal/scripts/project_viewer.js:94`), wiring 7717-7760 and again 8058-8095; CSS 633-645
- Chrome: hand-built. Cluster: view-switcher/tab-strip
- Items main: Info, Map, Measurements. Sub: Instant, Standard/Corrected, Customer, XML, Changes Pending (disabled/spinner while pending; each by report state).
- Footer `renderModalFooter` 3995 / `#vmFrameFooter`: every caller passes `show:false` (dead).
- Tests: none found

#### My Projects — instant report — 3D controls and download stack
- ID: projects.instant.controls
- Code: `viewer.js:8373-8386` and duplicate `instantReportMarkup` 8188-8205; `buildInstantStatsMarkup` 2047-2152, `bindInstantStatsUi` 2154; CSS 759+ mobile
- Chrome: hand-built. Cluster: editor-toolbar. Also mounted inside the project window Measurements tab (`measurements/project.js:3914`).
- Items: Auto Spin (toggle); Reset; zoom range; Pitches On (toggle, only `INSTANT_PITCH_UI_ENABLED`); structure scope tabs (Total, Structure A..); Download Standard Report (primary); Download Customer Report (secondary; saves contact info first). Both disabled until PDF ready.
- Tests: none found

#### My Projects — Order Standard Report dialog — footer
- ID: projects.upgrade.footer
- Code: `showFullReportUpgradeDialog` 4466-4573
- Chrome: hand-built. Cluster: modal-footer
- Items: scope toggle Roof Only / Roof & Gutters (only `canOfferGutterUpgrade`); Add CC; price; Cancel; submit (primary, `submitFullReportUpgrade`). Backdrop click closes (8503).
- Tests: none found

#### Materials (project tab, outside this area) — Closeout button
- ID: materials.project.closeout
- Code: `materials/project.js:8342` (markup), 8375-8386 (listener), module opened by `openCloseout` `materials/closeout.js:236`
- Items: "Closeout" / fa-flag-checkered; shown when any labor list has items; no permission condition in the markup.
- Tests: closeout-completion-browser (per AGENTS.md; not grepped)

## contacts

#### My Contacts — list — page header
- ID: contacts.list.header
- Code: `contacts/app.js:557-579` `render`, `bindChrome` 653-681; CSS 892-906, narrow 972-1000
- Chrome: data-app-header only
- Cluster: app-header
- Items:

| # | item | kind | label / icon | emphasis | group/side | does | visibility rule |
|---|---|---|---|---|---|---|---|
| 1 | title | custom | My Contacts + "n contacts from m projects" / fa-address-book | - | left | - | hidden <=820 |
| 2 | mobile count | custom | n contacts | - | left (phone) | - | phone only |
| 3 | ctViewTiles / ctViewList | segmented view-switcher | Tiles, List | segment | right | setView | always |
| 4 | type filter | filter/menu | fa-filter + selection | secondary | right | `ContactTypes().open` | ContactTypes library loaded |
| 5 | data-ct-open-import | button | Import / fa-file-import | secondary | right | setWorkspace('import') -> route `contactsWorkspace` WIZARD | always (no permission) |
| 6 | data-ct-manage | menu (`details`) | Manage view / fa-sliders | secondary | right | Order by select (Name, Recent, Project count); sharing fields; Done (phone) | always |
| 7 | data-ct-new-contact | button | New contact / fa-plus | primary | far right | `modules.contacts.open` blank contact | always (no permission) |

- Order/priority: New contact last. Whole tab registered only with flag `platform.contacts` (1129).
- Responsive: <=360, <=760 grid (972-973), <=960 column (974), <=820 title hidden, icon-only, 40px, Manage view bottom sheet with custom select (991-1000; JS 742-766, `SelectMenu` 22-130)
- Tests: contacts-feed-mobile-browser, navigation-contract, contacts-import-sheet-browser, collaboration-native-ui, contact-types.test, contacts-tab-tour, tab tour (`fm:guides:step` opens the type menu, 1077)

#### My Contacts — contact type filter menu
- ID: contacts.list.type-filter
- Code: `contacts/contact-types.js` `buttonHtml` 134-145, `open` 202-290
- Items: head (title, Show all/Hide all); checkbox row per type with count; "More types (n)" fold. Phone <=760 bottom sheet. Shared component (class option lets hosts restyle).
- Tests: contact-types.test, contacts-feed-mobile-browser, contacts-tab-tour

#### My Contacts — list/tiles row actions and table head
- ID: contacts.list.rows
- Code: `app.js` `renderTile` 444, `renderListRow` 475, table head 524
- Items: static column head (no sort). Per row once: open contact, call/email links, project chips, phone quick actions (`mobileQuickActions` 426). Empty states are text only (505-520).

#### My Contacts — Import / Contact settings workspace header
- ID: contacts.workspace.header
- Code: `app.js:540-552`; phone sheet `openSheet` 608-643 (FirstMateWindows fullscreen sheet); CSS 966-971, 1052-1056
- Chrome: hand-built (no data-app-header). Cluster: modal-header / section header
- Items: Back to contacts (button, closeWorkspace); title + subtitle. Sheet: title + window Close; bottom tabs host `.ct-import-sheet-tabs` filled by `FirstMateContactsSettings` (settings app, not in this area).
- Responsive: usesSheet <=760
- Tests: contacts-import-sheet-browser

#### Contact window — title bar
- ID: contacts.window.header
- Code: `contacts/modal.js:607-610`, `ensureContactWindow` 513-541, `ensureContactShell` 542-566, handlers 662+
- Chrome: hand-built on FirstMateWindows + FirstMateWindowShell. Cluster: modal-header
- Items: identity (icon + name; toggles details column via shell `sidebarToggle`); close X; `.r-window-bar-actions` (window mode controls injected by FirstMateWindows).
- Tests: window-shell-browser, contacts-feed-mobile-browser

#### Contact window — tab strip
- ID: contacts.window.tabs
- Code: `modal.js:611`, 568-597, `attachExtraView`..`showContactTab` ~1150-1180, `registerView` ~1483
- Chrome: hand-built. Cluster: view-switcher/tab-strip
- Items: Details (phone only), Projects, Photos & Media, Docs, then App Studio extra views. Visibility: `appVisibleHere('contact.<tab>')` or the view's `available()` (1149).
- Responsive: <=760 (`PHONE_QUERY` 38; CSS 477-482) Details becomes a tab
- Tests: contacts-feed-mobile-browser, window-shell-browser, custom-fields-ui-contract

#### Contact window — details action bar
- ID: contacts.window.actions
- Code: `modal.js:637-641`, handlers ~670-676; CSS ~436-494
- Chrome: hand-built. Cluster: modal-footer
- Items: Call (`Portal.CustomerPhone.call` else tel:); Text (sms:); Email (mailto:). Always shown; do nothing without a number/address.
- Responsive: stays along the bottom on every tab on phones
- Tests: contacts-feed-mobile-browser

#### Contact window — details section buttons
- ID: contacts.window.details
- Code: `modal.js:618-630`, 900-965
- Items: Add phone; Set as primary / Remove (secondary phone); back-to-contact button (when opened from a relationship); + Add employer; + Add spouse; chooser row Search existing / Add new / Cancel; create form button; per match Open profile/remove. Profile photo tile and Remove (`renderProfile` ~1105). Tag chips with remove.
- Cluster: section-toolbar

#### Contact window — profile photo dialog footer
- ID: contacts.photo-editor.footer
- Code: `modal.js:1087` (inline-styled `<dialog>`)
- Items: zoom range; Replace; Cancel; Apply (primary). Cluster: modal-footer. Tests: none found

#### Contact window — Projects pane footer
- ID: contacts.window.new-project
- Code: `modal.js:645`, `createProjectForContact` ~1345; rows `renderProjects` ~1040
- Items: New Project (primary, saves contact, creates project, links contact, opens project window) multi-step action. No permission on the button; the project list uses **PERM** `view_projects` (967).
- Tests: contacts-feed-mobile-browser

#### Contact window — Docs and Photos panes
- ID: contacts.window.docs / contacts.window.media
- Code: `modal.js` `mountContactDocs` ~1188-1212, `mountContactCamera` 1216, `mountContactGallery` ~1233
- Items: Docs = shared `ProjectDocsTab.mountFileGallery` (its toolbar, project docs app), fallback head "Contact docs" + "Add doc"; Photos = `PhotoFeed.mountProjectGallery` (row photos.gallery.toolbar with uploadLabel "Upload", no delete) plus phone "Take photos" camera bar.

## photos (feed.js)

#### Feed — page toolbar
- ID: photos.feed.toolbar
- Code: `photos/feed.js:4511-4534` `render`, `bind` 4542-4720; `feedDeviceViews` 33; CSS 2054, 2084-2150, phone 2210-2287
- Chrome: data-app-header only (`.pf-toolbar`)
- Cluster: app-header
- Items:

| # | item | kind | label / icon | emphasis | group/side | does | visibility rule |
|---|---|---|---|---|---|---|---|
| 1 | title | custom | state title + "n items shown" | - | left | - | hidden <=820 |
| 2 | Post | button | fa-pen-to-square | primary | right | opens composer | **PERM** `density==='posts' && catalog.can_post` |
| 3 | Write a post field | button | avatar + "Write a post..." | field | first on phone | composer | **PERM** phone, not posts view, can_post, org views include posts, not trash |
| 4 | Sort by Time/Project | segmented | - | - | right | listOrganize | List view, desktop (phone: inside Shown sheet) |
| 5 | view switcher | segmented icon | List, Small tiles, Large tiles, Mosaic, Posts | icon-only | right | density | `catalog.views` filtered by device: phone List + "Tiles" |
| 6 | Shown | menu/filter | fa-sliders | secondary | right | popover (photos.feed.shown) | active style when narrowed |
| 7 | upload | button | `state.uploadLabel` | primary | far right | state.onUpload | only if uploadLabel (Feed page sets '' so absent) |

- Order/priority: as rendered. No search input on the Feed page although `bind` wires `.pf-search` (4668).
- Responsive: <=760 wraps (2085, 2150); <=820 title hidden, single row (2210+)
- Tests: contacts-feed-mobile-browser, feed-browser, feed-flexibility, guided-tab-tours-browser, photos-feed-header-layout, navigation-contract, doc-viewer-browser, documents-mobile-browser

#### Feed — Shown popover / sheet
- ID: photos.feed.shown
- Code: `shownMenuHtml` 3792, `shownGroupHtml` 3778, `feedAudienceHtml` 3808-3828, handlers 4561-4569, 4682-4720
- Items: head (title, close); phone: Time/Project segment; activity-type checkbox buttons; "Activity from" (Only my departments, Show all/Hide all, search when many, one box per department) when departments exist; phone footer Reset / Done (primary).
- Cluster: filter-bar. Phone <=820 bottom sheet.
- Tests: feed-browser, feed-flexibility, photos-feed-header-layout

#### Feed — selection bar
- ID: photos.feed.selection-bar
- Code: `dynamicHtml` 3543-3572, handlers `bindDynamic` 4774-4810
- Chrome: hand-built. Cluster: bulk-action-bar
- Items:

| # | item | kind | label | emphasis | does | visibility rule |
|---|---|---|---|---|---|---|
| 1 | count | text | n selected | - | - | selectionMode |
| 2 | Cancel | button | - | secondary | clear | always |
| 3 | Add to project | button | + "Add n to a project" | primary | `openAssignSheet` | **PERM** can_assign_media and unassigned selected |
| 4 | Delete | button | fa-trash | danger | trashItems | not all selected are unassigned; no permission check |
| 5 | Download | menu | Without markup / With markup | primary | downloadSelected | always |
| trash | Restore; Delete Forever | buttons | - | -, danger | restore/hardDelete | trashMode |

- Responsive: 4437-4439
- Tests: feed-camera-browser, navigation-contract

#### Feed — Unassigned group
- ID: photos.feed.unassigned
- Code: `unassignedGroupHtml` 3905-3932; handlers 4792-4800
- Items: batch head flag/"Add to project" (**PERM** can_assign_media, else static flag); "Show all n uploads"/"Show fewer". Cluster: section-toolbar. Tests: feed-camera-browser

#### Feed — Add to a project sheet
- ID: photos.assign.modal
- Code: `openAssignSheet` 4223-4250, `mountAssignPicker` 4044-4222 (also used as the camera's next step)
- Items: header close; summary; search; location button (`data-assign-locate`); project rows; footer "Leave unassigned"/"Keep unassigned".
- Cluster: modal-header + modal-footer. Tests: feed-camera-browser

#### Feed — camera bar
- ID: photos.feed.camera-bar
- Code: `ensureFeedCamera` 4368-4390 (shared `FirstMateCamera.mount`)
- Items: "Take photos" (full-screen camera; next step asks for a project) WIZARD. Phone (library decides); next-step only with **PERM** can_assign_media.
- Tests: feed-camera-browser

#### Feed — post composer dialog
- ID: photos.composer.modal
- Code: `feedComposerHtml` 3832-3858, `feedComposerToolsHtml` 3274, wiring 4570-4667
- Items: header "Create a post" + close; audience select; format bar (channels composerWidgets); tools (emoji, attach, GIF, audio/dictate, mention, polish, more); Post (primary submit); attachment preview remove; image preview close.
- Visibility: opened only with can_post. Cluster: modal-header + editor-toolbar + modal-footer
- Tests: feed-browser, feed-gif-drafts-browser, contacts-feed-mobile-browser, photos-feed-header-layout

#### Feed — post card action row, comments, image viewer
- ID: photos.feed.post-actions
- Code: `feedPostHtml` 3339-3357, `bindFeedPosts` 3394-3540, `openPostImageViewer` 3376
- Items: stats (reactions, comments toggle); Like and React (**PERM** can_react); Comments; comment form tools (**PERM** can_comment); per comment Reply / Restore / Edit / Delete (**PERM** server flags can_edit/can_delete/can_restore, can_manage_feed). Image viewer: title, close, previous, next.
- Tests: feed-browser

#### Media gallery (shared) — toolbar
- ID: photos.gallery.toolbar
- Code: `renderLocal` 6087-6127, handlers 6128-6200; used by Trash, user profile, contact window, receipts, docs, documents, project photos
- Chrome: data-app-header only
- Cluster: app-header / section-toolbar
- Items: title + count (icon from options); search; density Loose/Comfortable/Compact + `extraDensityModes`; Tags (or "Filter" with `typeFilters`) popover (`localTagMenuHtml` 5481: close, file types, tags, show/hide all); host `toolbarActions` (id, label, icon, active, tooltip); upload button when `uploadLabel`. Optional `layoutTabsHtml` / `layoutAsideHtml`.
- Order: host actions between Tags and Upload.
- Responsive: <=760 (2054, 2188-2205); `data-mobile-grid=dense` tag menu is a sheet
- Tests: documents-mobile-browser, document-folders-browser, doc-viewer-browser, photos-selection-dock-browser, guided-tab-tours-browser, photos-pinned-notch-browser

#### Media gallery — selection dock
- ID: photos.gallery.dock
- Code: `dockHtml` 5552-5587, `bindDock` 5591-5645, `syncDock` 5648; CSS 2015
- Chrome: hand-built. Cluster: bulk-action-bar (floating bottom)
- Items in order: Clear (icon); "n selected"; Select all n; host `selectionActions` (icon buttons, `showLabel` primary, text link, `menu:'more'` into overflow); More; Download menu (without/with markup; hidden if `downloadEnabled:false`); Delete (danger; hidden if `deleteEnabled:false`). Trash mode: Restore + Delete forever. `selectionEnabled:false` disables.
- Overflow: only explicit `menu:'more'`. No permission checks here.
- Tests: photos-selection-dock-browser, photos-dock-more-menu, photos-pin-top-browser, photos-mobile-browser, documents-mobile-browser

#### Media picker — head and foot
- ID: photos.picker.modal
- Code: `mountProjectMediaPicker` 2683-2908, markup 2742-2770, `openProjectMediaPicker` 2910
- Items: head title/subtitle + close (not inline); foot Upload (inline only with onUpload), spacer, Clear, Confirm (primary, disabled with nothing selected).
- Cluster: modal-header + modal-footer. Tests: document-workflow-content-blocks-browser, platform-widget-pickers-browser

#### Photo Trash modal — header
- ID: photos.trash.header
- Code: `openTrash` 5168-5232; opened only from `settings/company.js:8042`
- Items: title + count/size; Empty Trash (danger, no confirm in this handler); close. Body = gallery in trash mode. **PERM** none here. Tests: none found

#### Uploader profile modal — header and tabs
- ID: photos.user.modal
- Code: `openUserModal` 5260-5364; callers 4926, 6025, route 6314
- Items: "Profile"; tabs Photos | Activity (Activity only `userActivityEnabled()`); close. Whole modal only `userModalsEnabled()`. Activity rows: "Open media" / "Open project" links (946-949).
- Cluster: modal-header + tab-strip. Tests: none found

Photo viewer opened from the Feed (`openFeedViewerAt` 3659) is the viewer in photos/project.js, not recorded here.

## crm

No AppChrome. All markup `crm/app.js`, CSS `crm/crm.css` (phone block 284+, `@media (max-width:820px)`; container <=640 at 525). Delegated clicks `onClick` 553-583. Tests: crm-app-browser, flow-editor-browser (also app-groups-browser, platform-widgets-browser, settings-layout-contract mention crm classes). App access: capability `apps.crm`.

#### CRM — rail (views and panels)
- ID: crm.shell.rail
- Code: `renderRail` 219-239; CSS 11-12, 294
- Cluster: view-switcher
- Items: head "CRM" + close (phone); pinned views (icon, name, AI tag, count); New view; other views; Insights: Funnel (feature `funnel`), Duplicates, Sources (feature `sources`), CRM settings (**PERM** `meta.can_share_views`).
- Responsive: <=820 slide-over sheet opened from the title

#### CRM — view header
- ID: crm.view.header
- Code: `renderHeader` 241-263, `titleHtml` 265-270; CSS 28-41, 302-315
- Chrome: hand-built (no data-app-header). Cluster: app-header
- Items:

| # | item | kind | label / icon | emphasis | does | visibility rule |
|---|---|---|---|---|---|---|
| 1 | view picker title | button | icon, name, count, caret | - | toggles rail | caret meaningful on phone |
| 2 | layout | segmented | List, Board (+ Agenda for appointments) | - | changeDraft layout | view panel |
| 3 | Display | menu | fa-sliders | secondary | `openDisplay` 694 | hidden <=820 (moves into overflow) |
| 4 | Work this list | button | fa-play, term `crm.worklist` | primary | `openWorklist` WIZARD | feature `worklists`; disabled at 0 rows |
| 5 | more | menu | fa-ellipsis | icon-only | `openViewMenu` 722 | always |

  View menu: Display (phone only); Pin/Unpin (saved view); Rename (**PERM** view.editable); Save a copy; Who sees this view (**PERM** can_share_views); Hide this view (not editable); Delete view (**PERM** editable; danger).
  On panels the header is title only (243-247).
- Responsive: 44px icon buttons <=820
- Tests: crm-app-browser

#### CRM — filter bar
- ID: crm.view.filters
- Code: `renderFilters` 291-304; CSS 57, 320-330
- Cluster: filter-bar
- Items: All of/Any of toggle (>1 rule); filter chips (edit, remove); AI toggle (`agentAvailable()` 1822: assistant meta + libraries); Add filter; search "Search {view}". Keys `/`, `f`, j/k, Ctrl+K command palette (`openCommand` 850), Esc (529-540).
- Responsive: phone grid, icon AI/filter buttons

#### CRM — unsaved view bar
- ID: crm.view.savebar
- Code: `renderSavebar` 306-316; CSS 82-83, 337-339
- Items: message; Discard (saved view); Save as new view; Save / Save for everyone (primary, **PERM** view.editable). Cluster: section-toolbar

#### CRM — bulk action bar
- ID: crm.view.bulkbar
- Code: `renderBulkbar` 865-875, `bulkAction` 886-936; CSS 145-148, 374-377
- Cluster: bulk-action-bar
- Items: "n selected"; Work these (feature worklists) WIZARD; leads: Assign (popover), Start a scope (popover), Follow up (popover), Mark lost (prompt), Merge (exactly 2); contacts: Tag (prompt), Merge (2); follow-ups/appointments: none; Clear (icon).
- Visibility: no client permission checks. Responsive: icons only, horizontal scroll <=820

#### CRM — list/board/agenda inline controls
- ID: crm.view.content
- Code: `listHtml` 382-400, `boardHtml` 414-429, `renderView` 324-343, `boot` error 125
- Items: select-all checkbox, sortable column buttons, "Show more (n left)", board column heads (dot, name, count, value; no buttons), error state "Try again", empty states text only.

#### CRM — popover footers
- ID: crm.popovers.footer
- Code: filter editor 663-667 (All/Any select; Add condition; Add group; Cancel; Apply); Display popover 700-709 (group, sort, direction, column checkboxes with move up); New view dialog 781-790 (Cancel, Create view) WIZARD; Who sees 828-832 (Cancel, Save); bulk popovers 892-925 (Assign / Schedule / Keep which one); source editor 1369 (Delete left, Cancel, Save); add spend 1400 (Save)
- Cluster: modal-footer

#### CRM — lead drawer header and action row
- ID: crm.drawer.actions
- Code: `openDrawer` 952, `renderDrawer` 999-1019, `drawerAction` 1046-1079; CSS 186-192, 420-426
- Chrome: hand-built. Cluster: section-toolbar (modal-header + quick actions)
- Items: header avatar, name, state pill, close. Row: Call (has phone); Text (project; opens project comms tab); Email (mailto); Set appointment (project, feature `appointment_slots`, `FirstMateBooking`) WIZARD; Result (project; inline form) ; Open project, or Open contact; More (Start a scope, Mark lost). Body: "Customer cancelled" in cancellation callout (feature `rescission`); "Start a scope" on a new lead.
- Responsive: equal columns; <=820 scrolling round icons

#### CRM — result form footer
- ID: crm.result.form
- Code: `mountResultForm` 1101-1138
- Items: disposition segmented (Talked, Voicemail, No answer, Texted, Met); outcome buttons; quick dates; Cancel; Save result / Save and next (primary, disabled without outcome).

#### CRM — worklist header, contact actions, footer
- ID: crm.worklist.header / crm.worklist.footer
- Code: `renderWorklist` 1186-1236, `mountWorklistFlow` 1160; CSS 214-233, 435-447
- Chrome: hand-built full overlay. Cluster: modal-header, section-toolbar, modal-footer
- Items: head close, view name, progress, "n of m". Contact row: one Call button per phone (first primary), Text, Email, Set appointment (feature), Open project. Flow case: "Record a result instead". Footer: key hints; Back; Skip. End state: Close, Back to the view.

#### CRM — funnel report toolbar
- ID: crm.reports.toolbar
- Code: `renderReports` 1265-1296
- Items: period select (+ custom from/to); date text; spacer; Grouped by select. Table cells are buttons opening leads. Cluster: filter-bar

#### CRM — duplicates rows
- ID: crm.duplicates.rows
- Code: `renderDuplicates` 1308-1333: per pair Keep left, Keep right, Not the same.

#### CRM — sources and spend toolbars
- ID: crm.sources.toolbar
- Code: `renderSources` 1337-1406
- Items: Add a source (**PERM** can_share_views); per source Add under, Edit; Add spend (feature `source_spend` + PERM; disabled with no sources); per spend delete.

#### CRM — settings subtabs
- ID: crm.settings.tabs
- Code: `renderSettings` 1442-1454; CSS 504-507
- Items: General, Flows. Cluster: view-switcher/tab-strip (own `.crm-subtabs`, route `crmSettings`)

#### CRM — settings General section action rows
- ID: crm.settings.general.footers
- Code: setup 1415-1438 (Set it up) WIZARD; routing 1627-1653 (Add rule, Conditions, Use standard code, Save); contact rules 1717-1764 (Add action, Add a contact automation, Save); funnel 1553 (Add a step, Save); cancellation windows 1557 (Add a rule, Save)
- Cluster: section-toolbar/footer. **PERM** first three sections only with can_share_views; funnel/rescission by feature.

#### CRM — settings Flows toolbar
- ID: crm.flows.toolbar
- Code: `renderFlows` 1471-1530
- Items: heading + info; Show archived (toggle); New flow (primary, **PERM** `data.can_edit`) reveals picker: Blank call script, Blank workflow, templates; per row Edit/Open, Archive/Restore. Opens flow script editor / map editor WIZARD.
- Tests: crm-app-browser, flow-editor-browser

#### CRM — assistant bar
- ID: crm.view.agent
- Code: 1822-1888, `FirstMateAgentBar` + `PlatformAssistant.mountSurface`. Shared component; opened by the AI chip.

## partners

#### Partners — header
- ID: partners.main.header
- Code: `partners/app.js:67-75` `shell` (file lines are very long; styles line 7 region 52-54), `handle` 219
- Chrome: AppChrome.header (fallback hand-built string if AppChrome absent)
- Cluster: app-header
- Items:

| # | item | kind | label | emphasis | does | visibility |
|---|---|---|---|---|---|---|
| 1 | title + subtitle "Your connected organizations" | custom | fa-handshake, terminology | - | - | always |
| 2 | tabs Partners, Invitations, Sharing, Work, Documents, Payments | view-switcher (`.app-tabs`, not tabStrip) | - | - | state.view | always; no route |
| 3 | Add partner | button | - | primary (class added after render) | `invite` form WIZARD | always |
| 4 | More | menu (`details`) | fa-ellipsis | icon | Share an item (WIZARD), Privacy settings | always |

- Responsive: <=800 content padding; `.app-header-tools` wraps
- Tests: collaboration-browser, partner-invitations-browser, partner-assignments-browser

#### Partners — sub-navigation
- ID: partners.main.subnav
- Code: `app.js:72-73`
- Items: Sharing: Shared with us / Shared by us. Payments: FirstMate payments / Recorded payments. Cluster: view-switcher

#### Partners — inline form footer
- ID: partners.form.footer
- Code: `form` 77-81; used by all invite/share/edit flows
- Items: Confirm (submit; some relabelled "Create invitation", "Save assignments"), Cancel. Cluster: modal-footer (in page)

#### Partners — list row actions, load more, empty
- ID: partners.main.rows
- Code: `rows` 120-134
- Items per row: partners: Manage, Assignments, Add document, Offer work (partners only), More; shared: Open, Manage local audience; shares: Revoke; engagements: Accept/Decline, Schedule, Complete; payments: Receipt evidence; documents: Download; invitations: View invitation, Review request, Revoke. "Load more". Visibility by ownership/status, no permission checks.

#### Partners — invitation card and shared resource actions
- ID: partners.detail.actions
- Code: `invitationReady` 136-142, `openResource` 180-183, welcome 82-88
- Items: Copy link, Send invitation (primary), Back; shared resource buttons by granted operations: Edit details, Photos, Upload photo, Notes, Messages, Work, Schedule, Document, Pay invoice, Record payment; welcome "Yes, choose assignment types" / "Not now".

#### Share channel dialog — header and actions
- ID: partners.share-dialog.header / footer
- Code: `partners/share-dialog.js:11-48`
- Items: header title + close; Create invitation link / Share channel (primary); result: Copy link, Show QR, Done, Send email; per organization Remove (two-click confirm). Cluster: modal-header + modal-footer. WIZARD
- Tests: collaboration-browser (not grep-confirmed for this dialog)

## receipts

#### Receipts — global browser header
- ID: receipts.global.toolbar
- Code: `receipts/app.js:338-363` `mountBrowser` -> photos.gallery.toolbar
- Chrome: data-app-header via PhotoFeed gallery
- Items: title (terminology) + count; search; density (3); Tags; no upload, no toolbarActions, selection disabled.
- Visibility: flag `platform.money` (373)
- Tests: navigation-contract (route only)

#### Receipts — phone section tabs
- ID: receipts.global.mobile-tabs
- Code: `app.js:427` (`layoutTabsHtml`), handler 444-449; CSS 290
- Items: Receipts | Reimbursements. Visible <=760. Cluster: view-switcher

#### Receipts — reimbursement queue header and card actions
- ID: receipts.reimbursements.header
- Code: `reimbursementQueueHtml` 379-391, handlers 436-473
- Items: heading, count, collapse (expand rail when collapsed); per card View receipt, Approve for payroll (primary), Approve off-cycle, Needs info, Reject, or Mark paid. By request status only; no client permission check. Search also filters this list (430).

#### Receipt viewer — header
- ID: receipts.viewer.header
- Code: `openViewer` 191-285, markup 263
- Items: title/project; previous, "n / m", next (>1); close. Cluster: modal-header

#### Receipt viewer — side actions
- ID: receipts.viewer.footer
- Code: `app.js:271`
- Items: Review & apply (primary, only if host passes `onReview`) WIZARD; Download. Cluster: modal-footer

## project-map

Registered only as `project.map` (project window Overview, kind project_modal_app); no portal page of its own. Recorded briefly since listed.

#### Overview — map section head
- ID: project-map.overview.map-head
- Code: `project-map/app.js:410-418` `panelHtml`, handler 806; CSS 340-393
- Items: kicker/title/address; Expand map (toggle, hidden in `.is-map-only` except order-focused 389-390).
- Responsive: container overview <=780/<=390, media <=980
- Tests: overview-order-layout-browser

#### Overview — new lead card actions
- ID: project-map.overview.new-lead
- Code: `renderLeadCard` 858-918
- Items: scope select; Start scope (`scopes.startOnProject`); Not a lead (window.prompt, markProjectLost). Visible when `lifecycle.new_lead`. No permission check. Summary cards (`summaryCard` 706) are buttons that switch project tabs.

## project-request (New project / report order; shares its shell with the project window)

#### New project/order — window bar
- ID: project-request.window.header
- Code: `project-request/app.js:10950-10959`, `bindProjectModalCloseControls` ~10893, `setProjectModalHeaderAction` 8101-8127; CSS 2293, 2615-2616, 3259, 3284
- Chrome: hand-built. Cluster: modal-header
- Items: identity button (edit contact/address); tab bar `#rProjectViewerTabs` (project window's); dynamic header action `#rProjectHeaderAction` (set by the active tab); Fullscreen (hidden if window-managed or `entitlement-hide-fullscreen`); Close; window mode controls. Phone twin: `.r-mobile-project-title` with `#rMobileProjectHeaderAction`, plus `#rMobileClose`.

#### New project/order — phone pager footer
- ID: project-request.order.mobile-pager
- Code: markup 10980-10984, `syncMobileOrderPagination` 2974-3040, `mobileOrderGoBack/GoNext` 2919-2970, bind 11054-11063
- Cluster: modal-footer
- Items: Back (not on location page); Next (photos page, or details when a final page exists); Order Report (primary, last page; label mirrors the active submit; forwards to submit). Also `#rMobilePinNext` full-width button on the location page (`firstmeasure/order/app.js:116`, bound 11056).
- Visibility: only mobile order mode; disabled while submitting; steps location -> (photos for Full Exterior) -> details -> final. Swipe also moves.
- Tests: mobile-order-sequence, order-capture-layout, overview-order-layout-browser

#### Order form — submit buttons (outside this folder)
- ID: project-request.order.submit
- Code: `firstmeasure/order/app.js:142,148` (`#rSubmit` Order Roof Report, `#rExpediteSubmit`), `#rOrderMeasurements` 97 (**PERM** `hasPerm('order_reports')`, address and type chosen, no report ordered, workflow project; project-request/app.js:276-278), dev instant-report toggle 121
- Cluster: modal-footer

#### Duplicate report dialog — footer
- ID: project-request.duplicate.footer
- Code: `showDuplicateConfirm` 11775-11800
- Items: Cancel; Proceed (primary). Tests: none found

#### Document workflow — project picker footer
- ID: project-request.doc-picker.footer
- Code: ~10270-10350
- Items: head "New {type}"; search; rows; Start a new project; Create without a project (mode full). Cluster: modal-footer. WIZARD. Also inline search picker `.r-workflow-project-picker` 10653.

#### Signing overlay — top bar
- ID: project-request.signing.top
- Code: markup 10986-10990, `app.js:7648-7710`
- Items: Back; Next Signature, or Finish and Send (primary). Cluster: editor-toolbar. WIZARD

#### Entry points
- ID: project-request.entry
- Code: portal `#btnNewReq` (shell, out of scope; **PERM** order_reports, 12762-12766); event `fm:new-project-workflow` 12775-12787 (workflow report without order_reports shows a toast; contact opens contact window); `open` 12531 (**PERM** order_reports when no base project, 12534)

Other rows in this file (proposal Preview/Edit `#rProposalTopMode`, project notes launcher/head, contact context bar, contact card menus, stage/type pickers, expedite options, addon popout) belong to the project window; left to that session.

### Flow candidates
| button | row ID | code | steps |
|---|---|---|---|
| Create a new project for {address} | projects.list.search | viewer.js:8415, 6817 | New project window: address/pin, type, details (order if chosen) |
| New project (map empty) | projects.map.tray | map-view.js:689, 555 | same |
| New Project (contact) | contacts.window.new-project | modal.js ~1345 | save contact, create, link, open window |
| Drag card from New lead to stage | projects.stages.column-head | viewer.js:5359 | start scope, set stage |
| Order Full Report | projects.report.side-actions | viewer.js:7680, 4466 | scope, CC, notes, contact, submit |
| Reorder as {type} | projects.report.side-actions | viewer.js:175 | prefilled order window |
| Order Measurements / Order Report | project-request.order.* | 2928, 11059, 11825 | location+pins, photos (exterior), details, final, duplicate confirm, charge |
| Start a new project / Create without a project | project-request.doc-picker.footer | ~10330 | choose project, document create wizard |
| Finish and Send / Next Signature | project-request.signing.top | 7697-7705 | sign each field, send |
| Import | contacts.list.header | app.js:679, 692 | settings importer: file, mapping/preview, import, history |
| Call/Set appointment | crm.drawer.actions, crm.worklist | crm/app.js:1059, 1226 | booking flow |
| Work this list / Work these | crm.view.header, bulkbar | crm/app.js:1167 | per lead: contact, play flow or result, next/skip, summary |
| New view | crm.shell.rail | crm/app.js:774-820 | name+collection, filter editor, save |
| Record a result | crm.drawer.actions | crm/app.js:1101 | disposition, outcome, date, note |
| Customer cancelled | crm.drawer | crm/app.js:1062 | reason prompt, cancel sale |
| Set it up (CRM preset) | crm.settings.general | crm/app.js:1410 | industry, size, apply |
| New flow / template | crm.flows.toolbar | crm/app.js:1517-1530 | pick kind, flow editor |
| Merge | crm bulkbar / duplicates | crm/app.js:922, 1319 | pick survivor, confirm |
| Add partner | partners.main.header | partners/app.js:143 | name/email, invitation card, send |
| Share an item | partners.main.header | app.js:151-175 | type, resource, permissions, link/QR |
| Assignments | partners.main.rows | app.js:89 | assignment types, exposure |
| Offer work / Schedule | partners.main.rows | app.js:276-285 | form; schedule may detour to assignments |
| Pay invoice | partners.detail.actions | app.js:259 | checkout, payment form |
| Review and sign | partners.detail.actions | app.js:254 | prepare, disclosure, sign |
| Share channel | partners.share-dialog | share-dialog.js:11 | recipient/access, link, email |
| Approve reimbursement | receipts.reimbursements | receipts/app.js:456 | (prompt for reason), action |
| Review & apply | receipts.viewer.footer | receipts/app.js:277 | host review (project Money) |
| Take photos | photos.feed.camera-bar | feed.js:4368 | capture, tag/markup, assign project |
| Add to project | photos.assign.modal | feed.js:4223 | search/nearby, assign |
| Post | photos.feed.toolbar | feed.js:4647 | compose, upload attachments |
| Closeout | materials.project.closeout | materials/project.js:8342 | closeout checks, finalize |

### App notes
- projects: XL. 8.6k-line file; header markup is static with listeners bound to ids (`vViewStages`...), order mutated in JS, three layouts (desktop, narrow, floating map) style the same ids/classes, permission and flag logic inline, several tests pin classes.
- projects map-view: M. Self-contained markup with delegated listeners; sheet/container behaviour tied to class names.
- contacts list: M. Header re-rendered wholesale each `render`, listeners rebound; Manage view sheet and select menu custom.
- contacts window: L. Built once with ids, coupled to WindowShell panes, extra-view registry already data-like.
- photos feed: L. Whole page re-rendered per interaction, device-dependent view list, phone sheet CSS keyed on `data-pf-page`, many tests.
- photos gallery/dock/picker: L. Already half data-driven (`toolbarActions`, `selectionActions`) but consumed by six apps.
- crm: M. Regular `data-*` delegated clicks and per-row render functions; many context popovers with their own footers; crm-app-browser pins selectors.
- partners: S. One AppChrome.header, one `button(action,label)` helper, single delegated handler.
- receipts: S. Header is the shared gallery; only tabs, queue and viewer are local.
- project-map: S. Two small rows.
- project-request: XL. 13k lines, header/footer state machine (mobile pager forwards to hidden submit), shared with project window and firstmeasure/order.

### Surprises
- No "Ops" view exists in My Projects at this commit (HEAD 443657199).
- Report viewer modal (`#vOverlay`) with its tabs, footer actions and upgrade dialog is normally unreachable: `openModal` delegates to the project window and `_forceLegacyViewer` is never set. `renderModalFooter` is only ever called with `show:false`.
- Instant-report control markup exists twice with the same ids (`viewer.js:8188` and 8373).
- Report tab wiring is duplicated for linked-instant and standalone cases (7717 and 8058).
- Header systems differ: only Partners uses AppChrome.header; My Projects, Contacts, Feed carry bare `data-app-header` with own CSS; CRM and Receipts-viewer have none. Three view-switcher styles in my area (`.v-view-switch`, `.ct-segment`, `.pf-density`) plus `.crm-seg`, `.app-tabs`, `.crm-subtabs`.
- Manage view is built three ways: projects panel/popover, contacts `details` menu, feed "Shown" popover; CRM calls it "Display".
- Two selection bars in feed.js: `.pf-selectionbar` (Feed) and `.pf-seldock` (galleries), with different items.
- Desktop My Projects has no New project button in its header; creating is the shell button, search-miss row, or map empty state. `#vCount` is queried by `updateCount` but not in the markup.
- Feed `bind` wires a `.pf-search` input the Feed toolbar does not render.
- New project from search needs **PERM** `order_reports`; contact window "New Project" has no permission check.
- No client permission checks on: contacts Import/New contact, CRM bulk actions, gallery Delete, Empty Trash, reimbursement approve/reject, new-lead Start/Not a lead.
- Hard-coded "Crew member" copy in `receipts/app.js:386`.
- Partners and share dialog use hard-coded English; `window.prompt` used in receipts and project-map.
- `injectSidebarLogout` in projects viewer edits the portal sidebar.
- Partners "primary" emphasis is added by `classList.add` after render.


---

# Appendix B: Scheduling, field apps, stats, invoices, equipment, billing, orders

## Inventory B: scheduling, field apps, money-side portal apps

Paths: `L/` = public/libraries/, `A/` = public/libraries/apps/. Tests: `T/` = public/v1/tests/, `R/` = tests/.
Almost nothing here uses AppChrome: only `data-app-header` (attribute only, not `="shared"`, so no shared CSS applies) on Equipment and Invoices. No file in this area calls AppChrome.header/tabStrip/registerGroup/registerSubtabs.
Line numbers are from the worktree source. "none" in visibility = always shown.

### Portal apps in app-experience/registry.ts and where their UI is

| registry id | registered in | UI actually drawn by |
|---|---|---|
| portal.crew_overview (Today) | A/crew/app.js:676 | crew/app.js mountCrewOverview:304 |
| portal.crew_receipts | A/crew/app.js:677 | crew/app.js mountCrewReceipts:444 |
| portal.crew_payouts (Earnings) | A/crew/app.js:678 | A/payroll/my-pay.js (FirstMateMyPay) |
| portal.crew_schedule (Schedule) | A/crew/app.js:679 | L/platform-schedule-view renderProjectRangeScheduler |
| portal.sales_overview (Today) | A/sales/app.js:525 | sales/app.js mountSalesOverview:230 |
| portal.sales_schedule | A/sales/app.js:526 | platform-schedule-view |
| portal.sales_earnings | A/sales/app.js:527 | payroll/my-pay.js (presentation:'commissions') |
| portal.feedback | A/feedback/app.js (host only) | A/settings/feedback.js FirstMateFeedbackSettings |
| portal.canvassing | A/canvassing/app.js via Portal.apps.registerPortalApp | own; second UI L/canvassing-app (standalone /apps/canvassing/) |
| portal.scheduling | A/scheduling/app.js:12263 | own + platform-schedule-view |
| portal.proposals | A/proposals/global.js:876 `visible:false` (deprecated) | hidden though registry still offers it |
| portal.assistant | no registerApp anywhere in apps/ | L/platform-assistant (header button); not covered here |
| portal.viewer, company_settings, others | have bundles (projects/viewer.js, settings/company.js, ...) | other areas |

Not portal tabs (no registry entry): billing (buy-credit modal), help (popup), referrals, promo-inject, tab-promos (project window), tutorial (script tag commented out, portal/index.php:2571).

---

### Records

#### Scheduling — main — desktop toolbar
- ID: scheduling.main.toolbar
- Code: `A/scheduling/app.js:10909-11005` toolbarHtml(); handlers bind():11173, 11468-11535; CSS 187-270, 642-662, 801. Whole shell re-rendered by render():11725-11778.
- Chrome: hand-built (`.dash-toolbar`)
- Cluster: app-header + view-switcher

| # | item | kind | label / icon | emphasis | group/side | does | visibility rule |
|---|---|---|---|---|---|---|---|
|1|New appointment|button (+ "Setup" tag)|"+ Appointment"|primary|far left (desktop)|startNewAppointment:970 -> WIZARD guide appointments.setup if pending, then openBookingWidget:10 (FirstMateBooking)|**PERM** canEditSchedule (manage_schedule) and flag scheduling.appointment_slots !== false; tag if setup pending and manage_company_settings|
|2|Title (date range)|text|visibleTitle()|-|left|-|none|
|3|View only|button|eye "View only"|note|under title|toast reason:11530|**PERM** !manage_schedule|
|4|Filter indicator + clear|chip+icon button|"<type>: <value>" x|-|under title|clears breakdown filter|only when URL carries scheduleGroup/scheduleResource|
|5|Refreshing|status|spinner|-|under title|-|loading && dataLoaded|
|6|Prev / Today / Next|segmented|chevrons, "Today"|secondary|controls|nav():2049, goToToday:2066|none|
|7|Calendar views|segmented|Day, 4 Day, Week, Month (terminology)|active tinted|controls|data-dash-view:11469|none|
|8|Routing, Timeline|segmented (icon+label)|fa-route, fa-chart-gantt|-|controls|data-dash-view|flags scheduling.routing, scheduling.gantt|
|9|Settings|icon button|fa-gear|icon-only|after views|openSchedulingSettings:4641 -> embedded settings modal|**PERM** manage_company_settings + embeddable runtime|
|10|Department chips|multi-toggle|each department, "No department", then group buttons (.dash-btn)|chips|far right|data-appointment-department / data-department-group (bind:11176-11185)|departments configured (default Sales, Production)|
|11|Summary/Events switch|segmented|-|-|right|data-calendar-display|DEAD: ENABLE_CALENDAR_DISPLAY_SWITCH=false (line 32)|
- Order: appointment button deliberately first on desktop; display switch last. Wraps (flex-wrap).
- Responsive: <=1320px view labels hidden for icon buttons, chip padding (261-267); <=1100 filter state compresses view-only note (207), body stacks (642); <=720 toolbar display:none, replaced by mobile toolbar (663-671).
- Tests: T/scheduling-ui-contract, T/guided-scheduling-first-view-browser (data-new-appointment), T/appointment-setup, T/guided-experiences, R/scheduling-appointment-button-color.

#### Scheduling — main — phone toolbar
- ID: scheduling.main.mobile-toolbar
- Code: `A/scheduling/app.js:10938-10963` (extras); `L/platform-schedule-view/platform-schedule-view.js:8135-8162` mobileCalendarToolbarHtml; handlers app.js:11186-11305; CSS app.js 224, 672-682, 801
- Chrome: hand-built (shared toolbar function)
- Cluster: app-header / view-switcher

| # | item | kind | label / icon | emphasis | group | does | visibility |
|---|---|---|---|---|---|---|---|
|1|View menu|menu|active view icon + chevron: Routing, Timeline, Day, 3 Day, Week, Month|icon|left|data-dash-view|Routing/Timeline by flags|
|2|Month picker|menu (month+year columns)|"Month YYYY"|-|left|sets anchor|none|
|3|Today|icon button|date number|-| |goToToday|none|
|4-5|Prev/Next|icon|chevrons|-| |nav|none|
|6|Settings|icon|gear|-|trailing|openSchedulingSettings|**PERM** manage_company_settings|
|7|View only|button|eye "View"|-|trailing|toast|**PERM** !manage_schedule|
|8|Schedules menu|menu|fa-sliders|-|trailing|bind() replaces popover content with departmentFiltersHtml (11174-11175)|departments exist|
|9|Projects to schedule|icon|fa-inbox|-|trailing|opens mobile tray:11274|none|
|10|New appointment|icon (+setup tag)|plus|primary|far right|startNewAppointment|**PERM** manage_schedule + appointment_slots|
- Only at isMobileScheduleLayout (<=720); placeholder until shared CSS loaded.
- Tests: T/scheduling-ui-contract.

#### Scheduling — side rail — "Waiting to be scheduled" + mobile tray
- ID: scheduling.rail.waiting
- Code: renderSchedulingRail:3319-3336, railGroupHeadHtml:2527, renderScheduleGroups:2566, renderProductionScheduleGroups:2592; renderVehicleBank:3353-3367; mobile tray markup 11759; CSS 274-277, 386, 459
- Chrome: hand-built. Cluster: other (queue rail) + modal-header (tray)
- Items: title; view-only note (**PERM** !manage_schedule); collapsible group head buttons (label, count, chevron; collapse persisted 2512-2521); unscheduled tiles (select for placement; per-tile buttons); vehicle bank unit toggle buttons (equipment scheduling on, Routing with vehicles shown; flag Down/Booked); "Set up" buttons for sales team / teams (4966-4967 in assignee UI; guide sales.team.setup GP-144, workforce setup). Phone tray header: "Projects to Schedule" + close (data-mobile-tray-close).
- Gantt view hides the rail (CSS .gantt-mode .dash-right).
- Tests: T/scheduling-ui-contract; others none found for tray.

#### Scheduling — calendar — placement banner
- ID: scheduling.calendar.placement-banner
- Code: placementBannerHtml:2941-2979, bindPlacementBanner:2980; CSS 463
- Cluster: section-toolbar (mode bar). Items: text, assignee roster slot (placementRosterSlotHtml:2934), past-date warning, Cancel (disabled while saving) -> requestCancelPlacement:3040 (confirm discard). Shown only while placing.
- Tests: T/schedule-instant-placement-browser (placement), T/scheduling-ui-contract.

#### Scheduling — main — load error / refresh notice
- ID: scheduling.main.load-notice
- Code: scheduleLoadNoticeHtml:11823-11830. Cluster: empty-state-actions. Single "Retry" (disabled while loading). Also "Every schedule is hidden" hint (no button). Tests: none found.

#### Scheduling — Routing — pane title bar
- ID: scheduling.routing.pane-header
- Code: routingPane:9022-9053, routingScaleButtons:8995; handlers 11306-11420
- Chrome: hand-built (`.dash-schedule-pane-title`). Cluster: section-toolbar (one per Sales and Production pane)

| # | item | kind | label | does | visibility |
|---|---|---|---|---|---|
|1|Scope name + date|text| | |date only in hourly scale|
|2|Flags double-booked / conflicts / Overbooked|badges| |-|hourly, counts>0|
|3|Auto-route|button|wand "Auto-route"|optimizes day (data-routing-optimize); sales asks confirm first|**PERM** manage_schedule; hourly|
|4|Travel|toggle|route "Travel"|saves user pref|hourly + flag scheduling.travel_time|
|5|Vehicles|toggle|truck "Vehicles"|shows vehicle lanes + bank|production pane + equipmentSchedulingOn|
|6|Daily / Hourly|segmented| |data-routing-scale|none|
- Extra department panes (renderDepartmentRouting:9080) are only an h3, no buttons.
- Phone: tab strip Sales|Production (9113, data-mobile-routing-pane) above the pane, and a bottom "Projects to place" dock of tiles (9055-9078).
- Tests: T/scheduling-ui-contract (data-routing-scale-scope, data-routing-vehicles).

#### Scheduling — Timeline — gantt toolbar
- ID: scheduling.gantt.toolbar
- Code: renderGanttScheduleView:10017-10100 (leading controls, delegated listener 10118); shared L/platform-schedule-view:7486-7497 (zoom); presets 6907
- Cluster: editor-toolbar. Items: "Group by" segmented Project|Resource; "All production / n of 3 production" menu (Labor, Equipment, Deliveries checkboxes + close; only if production type active); zoom buttons Hour, Day, Week, Month, Fit; zoom slider. Today button suppressed (showTodayButton:false; the .dash-toolbar Today is used). In-grid: row caret, "Add work item", "Add section" (platform-schedule-view:7398; **PERM** ganttCanEdit).
- Responsive: <=720 label column narrows, slider 90px (platform-schedule-view:1199).
- Tests: T/scheduling-ui-contract (data-gantt-kind/shown), T/schedule-roster-browser.

#### Scheduling — event editor popover/tray — header, type row, section rows
- ID: scheduling.event-editor.head
- Code: renderEventDraftPopover:7322-7515 (head 7456-7475, type row 7355-7367)
- Chrome: hand-built. Cluster: modal-header + section-toolbar
- Items: title input; close X (label changes to "Close without saving"); skip-occurrence button inside recurrence block (7453; **PERM** manage_schedule, recurring series); All day and Recurring toggles. Type row (floating events): appointment-type preset buttons or Sales/Project work/Delivery + Custom (segmented, data-event-appointment-type / data-event-type).
- Section button rows inside: assignee chips + round add (7285-7320, menu openAssignmentMenu:4875 "Pick to add or remove"); equipment section remove / "Add for part of this item" / add options / requirement add-remove / Cancel|Assign anyway warning (5220-5311; equipment flag); confirmation actions Mark unconfirmed | Mark confirmed (primary) | Mark declined | Send/Resend request (5953-5965); reschedule review Decline | Approve change (6100-6102); customer share toggle + details chevron (7489-7495; customerPortalOn); project search + "create project" + (7506; floating, not read-only).

#### Scheduling — event editor — footer
- ID: scheduling.event-editor.footer
- Code: app.js:7513-7515; handlers eventEditor (saveEventEditor:6843, deleteEventEditor:7161); CSS .dash-event-pop-actions

| # | item | kind | emphasis | side | does | visibility |
|---|---|---|---|---|---|---|
|1|Advanced fields (sliders)|toggle|icon-only|left|shows extra fields|eventHasAdvancedFields:7279|
|2|Delete|button|danger|left|confirm|canDelete (7406) && !readOnly|
|3|View Project|button|secondary|left|openProjectFromEvent|project.id|
|4|Lock/Unlock|toggle|secondary|left|toggleScheduleEventLock|canToggleLock (7411) && **PERM** !readOnly|
|5|Save|button|primary|right|saveEventEditor (may open recurrence scope choice / related-reschedule choose)|**PERM** !readOnly; disabled without date|
- readOnly = !manage_schedule or cancelled (7340). Phone: same popover as bottom tray.
- Recurrence scope choice (showRecurrenceScopeChoice:6744-6766): Back + This / Following / All buttons replace footer.
- Tests: R/scheduling-event-tray-footer, R/scheduling-event-save-toast, T/scheduling-equipment-picker-browser, T/schedule-roster-browser.

#### Scheduling — day modal — header
- ID: scheduling.day-modal.header
- Code: openDayModal:11007-11137. Title + close X; body is a list of event buttons; no footer.

#### Scheduling — resource settings modal — header/footer
- ID: scheduling.resource-modal.footer
- Code: openScheduleSettingsModal:4548-4597 (used by openScheduleUserSettings:4599, openScheduleWorkResourceSettings:4617)
- modal-header: title, close. modal-footer: "Full Settings" (left, external icon) | status, Cancel, Save (right, .dash-btn.active).
- Opened from per-row resource gear/availability icons in routing grids (platform-schedule-view:1330, 6474; listed once). Tests: none found.

#### Scheduling — embedded settings modal
- ID: scheduling.settings-modal.header
- Code: openEmbeddedSettingsModal:4656-4712. Header title + close only; body mounts the settings app (its own headers, other area).

#### Scheduling — Timeline section dialog
- ID: scheduling.section-dialog.footer
- Code: openGanttSectionDialog:10342-10436. Header "Edit section" + X. Footer: Delete section (danger, left) | Cancel, Save. **PERM** reached only when ganttCanEdit.

Scheduling also uses PlatformUI.confirm/choose dialogs (past date, discard, dependency reschedule 4056, delete section, skip occurrence). Dead: renderGroups() returns renderSchedulingRail() at 10882, so the old rail code after it (head buttons .dash-group-head:10901) never runs; typeChip (10916) is never called.

#### Platform schedule view — project range toolbar (Crew Schedule, Sales Schedule)
- ID: scheduleview.range.toolbar
- Code: L/platform-schedule-view/platform-schedule-view.js:2752-2757 (markup), CSS 781, 1060-1061; callers A/crew/app.js:578-628, A/sales/app.js:346-440
- Chrome: hand-built (`.prs-toolbar`). Cluster: app-header + view-switcher. These two tabs have no title/header besides it.

| # | item | kind | label | does | visibility |
|---|---|---|---|---|---|
|1-3|Prev, Today, Next|buttons|chevrons / Today|onNavigate|not list mode|
|4|Range label|text| | |list mode label hidden (showListLabel:false)|
|5|View switch|segmented|List, Day, 4 Day (3 Day phone), Week, Month|onModeChange, route crewScheduleView/salesScheduleView|modes>1|
- readOnly, no create/edit. Phone (<=720, mobileLayout): grid, switch scrolls horizontally.
- Sales schedule error state: "Try again" (sales/app.js:409).
- Tests: T/scheduling-ui-contract, T/schedule-swipe-browser.

#### Platform schedule view — other toolbars
- ID: scheduleview.team.toolbar / resource-day / resource-time
- Code: renderDailyTeam 1773-1786 (prev/next, date | Lock appointment time, Smart scroll, Live travel time toggles, mode pill); resource day 5705-5714 (prev/Today/next, pill); resource time 6436-6449 (nav | Smart scroll, Live travel, pill). Each toggle only when the host passes its callback.
- In the Scheduling app all calls pass showToolbar:false (9263, 9332, 9446, 9650), so these show only in other hosts (booking/project schedule). 

#### Crew — Today — header
- ID: crew.today.header
- Code: A/crew/app.js:311. `.crew-head`: eyebrow ("Crew overview"/"Supervisor overview" by params.variant), "Today", date. No buttons. Tests: T/navigation-contract (crew classes).

#### Crew — Today — time clock bar
- ID: crew.today.clock
- Code: crew/app.js:330-365 (markup 340, project select 339). Cluster: section-toolbar (rendered at bottom of page).
- Items: status; elapsed time; project select (not active, >1 project); when active: Break/Resume, Clock out (danger) -> shiftSummaryModal; else Clock in (primary). data-clock-action.
- Visibility: params.time_clock_enabled (App experience option, not permission).
- Tests: none found.

#### Crew — Today — card rows
- ID: crew.today.sections
- Code: dashboard 400-408 (card titles + counts, project tiles open project window tab crew_overview:196); to-dos 317-319 (per-row complete); equipment today 383-390 (per-row "Log hours" -> window.prompt; fieldMeterEntryOn). No section-level buttons.

#### Crew — shift summary modal
- ID: crew.shift-modal
- Code: modal():209-215, shiftSummaryModal:252-260. Close X only, backdrop close; full screen <=720.

#### Crew — Receipts — header and upload actions
- ID: crew.receipts.upload
- Code: crew/app.js:450 (markup), 505-510 handlers. Header: eyebrow "Expense evidence", title, subtitle, no buttons. Upload card: funding select, project select, note (**PERM** params.can_request_reimbursement), buttons "Take photo" (primary) | "Choose files" (**PERM** params.can_upload). Batch rows "Review" (143) when review enabled.
- CSS crew/app.js:~100-125 (.crew-form-actions; <=720 only-child spans). Tests: none found.

(crew/app.js project views Visit/Materials/Earnings/Payments/Change orders/Checklists, 687-1416, are project window tabs: out of scope.)

#### Sales — Today — header
- ID: sales.today.header
- Code: A/sales/app.js:235. Eyebrow, "Today", date; pulse chips (params.show_pipeline_pulse, no actions) 243-250. No buttons.

#### Sales — Today — follow-ups section head and inline form
- ID: sales.today.followups
- Code: sales/app.js:257-258, handlers 264-285. Card head "Your follow-ups" + "New" (**PERM** params.can_manage_followups, else count). Inline form footer: Cancel | Add follow-up (primary). Per row: Done, or Claim (unclaimed list; **PERM** can_manage_followups). Appointment cards carry link row Call, Text, Directions (123-129). Error state: "Try again" (293). Appointment sections have count only. Tests: none found.

#### Sales — follow-up outcome modal
- ID: sales.outcome-modal.footer
- Code: outcomeModal:183-210. Close X; date input; stacked Reschedule | Appointment booked (primary) | Mark lost (danger).

#### Earnings (crew + sales) — My pay page
- ID: mypay.page
- Code: A/payroll/my-pay.js: render ~143-207; CSS 60-137 (@container <=640)
- Optional h1 `.mp-title` (sales passes a title, sales/app.js:443; crew none), stat tiles, cards with title + count. No buttons or filters. Tests: T/payouts-projected-browser.

#### Stats — tab — top bar
- ID: stats.main.header
- Code: A/stats/app.js:618-648 renderShell; view picker 662-716; CSS 70-230 (injectCss)
- Chrome: hand-built (`.st-top`), no title. Cluster: app-header + view-switcher

| # | item | kind | label | emphasis | does | visibility |
|---|---|---|---|---|---|---|
|1|View picker|menu|view swatch + name; menu: Views list, "Add a view" presets, "New view…", "Show me around Stats"|-|selectView / createView / openViewModal(null) / guide tour|tour if FirstMateGuides|
|2|Time period|select|TIME_RANGES|-|reload widgets|none|
|3|View settings|icon|pen|icon-only|openViewModal(active)|none (no permission checks)|
|4|Assistant|toggle|wand|primary when closed|chat drawer|none|
- Responsive: <=900 chat stacks (211); <=640 (214); <=380 picker icon hidden (227).
- Tests: T/stats-tab-tour (data-st ids), R/stats-view-dialog.

#### Stats — assistant drawer header and composer
- ID: stats.chat.header
- Code: renderChat:1161-1215. Left: history/back; logo + title; right: more menu (Copy share link, Export as Markdown; disabled without conversation), New conversation, Close. History mode hides menu/new. Composer: Send. Uses fma-* assistant classes.

#### Stats — view settings dialog
- ID: stats.view-modal.footer
- Code: openSheet:821-843 (phone, FirstMateWindows sheet <=760), openViewModal:845-940. Fields Title, Description, Icon, Color, Start from. Footer: Delete view (danger, existing) | Cancel | Save (existing only); new view: preset click creates (no Save). Delete uses window.confirm.

#### Invoices — header
- ID: invoices.list.header
- Code: A/invoices/app.js:875-884 render(); handlers ~890-910; CSS injectStyles:67-235
- Chrome: data-app-header only (`.inv-top`)

| # | item | kind | label | emphasis | does | visibility |
|---|---|---|---|---|---|---|
|1|Title|heading|fa-file-invoice-dollar + terminology|-|-|none|
|2|Mobile title|text|view · count|-|-|phone|
|3|Views|segmented tabs|Outstanding, Needs invoicing (count), History|active|route invoicesView|none|
|4|New invoice|button|plus|primary, far right|openNewInvoice:386|**PERM** manage_projects|
- Responsive: <=820 (170).
- Tests: R/invoices-tab-browser (data-inv-view, data-inv-new, inv-top, inv-heading).

#### Invoices — payments setup banner
- ID: invoices.list.setup-banner
- Code: 353-355. "Set up payments" (primary) -> startPaymentsSetup:339. Visibility: readiness pending (322) and **PERM** manage_company_settings. Also repeated in New invoice modal. Tests: R/invoices-tab-browser.

#### Invoices — aging filter bar
- ID: invoices.list.filters
- Code: agingChipsHtml:439-451, placed 887. filter-bar: All, Current, 1-30, 31-60, 61-90, 90+ (amounts in labels). Outstanding view only. Summary cards above (426-437) are not clickable.

#### Invoices — needs-invoicing group head; states
- ID: invoices.needs.group-head
- Code: needsInvoicingHtml:500-530. Per project group: Ready to bill / Uninvoiced figures + "Quick send" (primary, disabled without obligations), obligation checkboxes. Quick send button itself not permission gated in markup. Load error: "Try again" (861). Empty states without buttons.

#### Invoices — modals
- ID: invoices.modals.footer
- Code: openModal:536-548 (header title + close; optional .inv-modal-foot)

| modal | line | footer (left to right) |
|---|---|---|
|New invoice (project picker)|386|none (rows)|
|Quick send|564-585|Create draft, Send invoice (primary)|
|Send / reminder|601-607|Send invoice or Send reminder|
|Record payment|619-625|Record payment|
|Void|660-664|Void invoice (primary style, not danger)|
|Production hold|672-680|Hold production / Clear hold|

#### Invoices — invoice detail actions (two renderings)
- ID: invoices.detail.actions
- Code: invoiceActions:710-727 (FMDocViewer action list); fallback openDetailDialog:791-826 (`.inv-detail-actions`)
- Order: Send/Resend (primary), Reminder, Record payment, PDF (link), Hold production/Clear hold, Void (danger in viewer), Open project. Visibility: canSend = status not paid/void (Send, Reminder if delivered, Payment, Void); hold if not void; PDF if url. **No permission check** on these.
- Tests: R/invoices-tab-browser.

#### Equipment — header
- ID: equipment.main.header
- Code: A/equipment/app.js:1868-1881 render():1839; views:558-565; handlers bindEvents:1921; CSS 112-119, phone 221-229
- Chrome: data-app-header only (`.eq-top`)

| # | item | kind | label | emphasis | does | visibility |
|---|---|---|---|---|---|---|
|1|Title|heading|truck + terminology|-|-|hidden <=820|
|2|Views|segmented|Fleet, Timeline, Maintenance, Utilization|on|state.view + route|Timeline: TIMELINE_ENABLED=false (never); Maintenance: flag equipment.maintenance; Utilization: equipment.costing|
|3|Types|button|layer-group|secondary|types drawer|view=fleet|
|4|Facilities|button|warehouse|secondary|yards drawer|view=fleet|
|5|Add unit|button|plus|primary|unit drawer (create)|view=fleet|
- No client permission checks on 3-5.
- Responsive <=820: nowrap, labels hidden on buttons (42px squares), inactive views icon-only when >2.
- Tests: T/equipment-phone-browser (eq-top), T/equipment-ui-browser (data-eq-view, types-open).

#### Equipment — fleet filter bar
- ID: equipment.fleet.filters
- Code: fleetHtml:1534-1567. Search; phone "filters" toggle with active count; Department select (departmentContext.show_selector); Category, Type, Status selects; unit count + "Clear filters". Empty states: "Clear search and filters"; "Add your first unit" (primary). Per-card status select. Tests: T/equipment-phone-browser.

#### Equipment — Maintenance section heads
- ID: equipment.maintenance.sections
- Code: maintenanceHtml:681-778. "Work Orders" head + "New" (745-747). "Service Programs" head + New (756-758) DEAD (SERVICE_PROGRAMS_ENABLED=false). Per order: Schedule, Complete, cancel icon; inline schedule row Save|Cancel (719-722). Per due row: create work order (739). Tests: T/equipment-ui-browser, T/equipment-phone-browser.

#### Equipment — unit drawer header/footer
- ID: equipment.unit-drawer.footer
- Code: drawerHtml:1570-1680. Header: photo/icon, title, close. Body section buttons: crop photo, "Add condition note", "Add pictures or videos" (1622-1647). Footer: Retire unit (danger, left; existing) ; create: Cancel | Add unit (primary); edit: Check out/Check in (flag equipment.custody, by custody.user_id) + autosave status (autosaveFooter:409 with retry).

#### Equipment — types drawer
- ID: equipment.types-drawer.footer
- Code: typesManagerHtml:1682-1718. Header title + close. Footer: New type (primary) | spacer | Archive; archived view: "Active types" back. Row edit/archive/restore icons.

#### Equipment — facilities drawer
- ID: equipment.yards-drawer.footer
- Code: yardsManagerHtml:1720-1728. Same pattern: New facility | Archive; "Active facilities". Row icons.

#### Equipment — catalog editor, archive confirm, work-order editor, crop
- ID: equipment.modals
- Code: catalogEditorHtml:1730-1759 (footer: type edit Done + autosave; else Cancel + Save primary; kind choice tiles, functions help); archiveConfirmHtml:1761-1766 (Cancel | Archive danger); workOrderEditorHtml:780-791 (Cancel | Create primary); cropHtml:1414-1422 (zoom slider; Cancel | Use photo).
- Tests: T/equipment-unit-ui-contract, T/equipment-ui-browser, T/equipment-phone-browser.
- Timeline mount (960-995) uses the shared gantt toolbar but is unreachable.

#### Feedback — header and sub-tabs (portal tab and Settings > Feedback)
- ID: feedback.main.subtabs
- Code: A/settings/feedback.js chrome():449-464, bindShell; CSS ~100-230; host A/feedback/app.js:7-49 (route feedbackView)
- Chrome: hand-built (`.fb-head` + `.fb-subtabs`). app-header + tab-strip. Title "Feedback System" with info hint; tabs Delivery, Workflow, Responses (count). No permission rule.
- Responsive: <=820 .fb-head hidden, tabs full width (213-230); <=640.
- Tests: T/feedback-phone-layout-browser, R/feedback-tab-full-bleed.

#### Feedback — save bar
- ID: feedback.setup.savebar
- Code: 429-435. "Unsaved changes" Discard | Save changes (primary); Delivery/Workflow only, shown when dirty. Footer-type.

#### Feedback — Responses toolbar
- ID: feedback.responses.filters
- Code: ~650-664. Stat tiles; search; chips All, Needs attention, star ratings, Awaiting reply.

#### Feedback — in-card button rows
- ID: feedback.cards.rows
- Code: trigger choices 495; channel toggles 504; message tabs Text/Email/Portal 524-527; merge-tag buttons 521; review invitation segmented At a rating/Everyone/Off 584-587; destination add presets 614, remove 579; preview tabs Text/Email/Portal 774-778; preview reset 747.

#### Canvassing (portal) — side header
- ID: canvassing.side.header
- Code: A/canvassing/app.js:345-356, bind 365; CSS 38-40, 69-70
- Chrome: hand-built. app-header: title + description; Refresh (primary, red) ; "App" link (opens /apps/canvassing/ new tab). <=820 title/description hidden when the mobile topbar shows the tab title.
- Visibility of tab: flag canvassing.app and settings.enabled (syncCanvassingTab). Tests: none found for UI (T/canvassing.test.ts is API).

#### Canvassing — status filter chips
- ID: canvassing.side.filters
- Code: renderFilters:140-153. All + each status (colored dot); route canvassingStatus. Stats tiles above (non-clickable).

#### Canvassing — pin panel footer
- ID: canvassing.pin-panel.footer
- Code: openPinPanel ~225-248. Row 1: Close | Save (primary). Row 2 (existing pin): Create Lead (primary, WIZARD no: single promote) | delete button.

#### Canvassing standalone app — top bar
- ID: canvassing-app.top
- Code: L/canvassing-app/canvassing-app.js:177-199; CSS 40-80
- app-header + tab-strip: brand mark + title; Department select (departmentContext.show_selector); Map; Manager (**PERM** canManageFromSession:~100: '*', manage_company_users, or role owner/admin/super_admin/canvassing_manager/admin, hard-coded roles); Logout icon.
- <=680 tab labels hidden. Tests: none found.

#### Canvassing standalone — pin sheet and manager
- ID: canvassing-app.sheet.footer / manager.add-user
- Code: openSheet:255-281: Close | Save; Create Lead. Manager 322-350: panel headings; "Add User" full-width submit. Login/Sign Up toggle in public/apps/canvassing/app.js:83-119 (outside libraries).

#### Materials — Operations settings shell (modal and Settings > Material calculations)
- ID: materials.settings.header
- Code: A/materials/settings.js createShell:587-612, sections 49-122, open:694; mountInline:751; opened from materials/project.js:8353 and settings/company.js:10860
- Chrome: hand-built (`.mts-head`). modal-header + tab-strip

| # | item | kind | visibility |
|---|---|---|---|
|1|mark + "Operations settings" title|text|modal only|
|2|Price book|tab|**PERM** manage_company_settings + platform.pricebook (modal only)|
|3|Suppliers|tab|same (modal only)|
|4|Calculations|tab|**PERM** manage_report_settings + manage_company_settings + apps.firstmeasure|
|5|Resource categories|tab|**PERM** manage_projects + platform.materials + materials.resource_categories|
|6|Equipment|tab|apps.equipment + **PERM** any of equipment.view/manage/service, manage_company_settings (modal only)|
|7|Crews and Subcontractors|tab|**PERM** manage_company_settings + platform.materials + crew/project (modal only)|
|8|Agent|toggle|agentAvailable|
|9|Close|icon|modal only|
- All tabs need platform.materials. In Settings (surface 'settings') only settings:true sections (Calculations, Categories).
- Responsive: <=1100, container mts <=820, <=760 full screen.
- Tests: T/materials-settings-browser.

#### Materials settings — panes' button rows
- ID: materials.settings.panes
- Code: setup gate empty state "Start setup" 392-399 (guide per section); workforce footer "Set up who does the work"/"Change in the setup" 311; categories row (icon picker, source chips, remove) + add form "name + Add" 509-530. Price book/Equipment/Defaults panes mount other apps.

#### Materials — Calculations editor ("Ops configuration", full screen)
- ID: materials.calc-editor.header
- Code: A/materials/calculations-editor.js:182-196, tabs 204-224, handlers 436-480; CSS 65-151; opened from settings/measurement-defaults.js:280/437 and materials/project.js:6467
- editor-toolbar: mark + title; list chips Materials/Labor/Equipment (toggle, Lists tab); Collapse all (Lists tab); Agent (<=900 only); Close. Second row tabs Lists | Workflow (Workflow depends on launch.lists; row hidden if one). Footer is the agent composer.
- Sections: list head with "on new work orders" switch (292); category head collapse (286); entry include switch (274); "Change this with the agent" (282).
- Responsive 149-151 (<=1300, <=900).
- Tests: T/calculations-workflow-browser.

#### Materials — Calculations workflow tab
- ID: materials.calc-workflow.rows
- Code: calculations-workflow.js:108-155. "Add a question", "Add an answer" link buttons; remove icons; answer chips per category. Tests: T/calculations-workflow-browser.

(calculus-workspace.js header Refresh|New material list|Order materials|Group delivery, line 56, is the project Materials view; closeout, manual-measurements, rail-media, scope-of-work, money/, signatures/, proposals/project.js are project window only: out of scope. money and signatures have no portal tab or settings page.)

#### Proposals (global, hidden) — header, preview, project cards
- ID: proposals.global.header / preview / project-head
- Code: A/proposals/global.js: skeleton 236-250 (title, subtitle, Refresh icon); preview head 626-632 ("Edit" primary; none on <=760); project card head 674-678 (Add proposal primary icon, Open proposals icon); day heads; "Load more" 696; row actions Edit, Send, More menu (Download, Print, Duplicate, Delete with confirm) 214-225; handlers onClick:741; CSS 256-351
- visible:false (deprecated), enabled by proposalsFeatureEnabled. Tests: none found.

#### FirstMeasure order — Roof/Full Exterior choice and mobile step bar
- ID: firstmeasure.order.choice / steps / nav
- Code: A/firstmeasure/order/exteriors.js render:839-877 (choices 877, progress 863, nav 874); CSS 640-766; lives inside project window Overview rail (`#rStepType`), exposed as Portal.ExteriorOrder (1684)
- view-switcher: Roof | Full Exterior tiles each with info button (type offers choice). Stepper: 1 Order, 2 Capture, 3 Review (disabled by canVisit; hidden <=720). Footer nav: Back (page>0) | Next primary: "Continue to capture", "Review order", "Order Full Exterior · price" (disabled by busy, quote, pins confirmed, photos reviewable, blocker). Page 0: "Place pins on map", "What's included", quote Retry. Error line "Dismiss".
- Visibility: type allowed and not ordered (845); flag firstmeasure.exteriors via host.
- Tests: T/exteriors-desktop-capture-browser (ext-nav, data-scope), T/exteriors-order-draft, T/mobile-order-sequence.

#### FirstMeasure order — phone capture (guided camera / video)
- ID: firstmeasure.capture.header-footer
- Code: guided 272; recorder 481; intros 519-528; summaries 536-545; photo grid toolbar 804-812
- editor-toolbar: heading + step + "Example"; camera zoom/switch (69, 95); footer Back | Shutter | Forward; Upload tile; Retry camera. Recorder: Upload videos tile; Back | Record | Forward; "Skip video upload". Intro: Start recording / Upload a video / Review n videos / Skip; Add photos / Skip photo upload; sample button. Grid toolbar: structure pills; selection row Keep as extra, Deselect, Retry upload. Summary: per-structure Upload / "Record additional videos".
- Tests: T/exteriors-guided-camera, T/exteriors-orbital-video, T/exteriors-photo-workflow.

#### FirstMeasure order — desktop capture desk
- ID: firstmeasure.desk.head / side / foot
- Code: buildDesk:1379-1381; deskHeadUI:1205; back 1211-1214; drop 1233-1240; deskSideUI:1262-1272; deskFootUI:1274-1276; deskClick:1303
- Head: title + "View sample". Back slot: "Back to Map" or "Back" to video. Drop row: Choose files (primary), Record (ghost). Structure pills. Side panel: Full Exterior summary + info, delivery options, "Order" primary (disabled busy/blocker/error), Retry, Dismiss. Foot: Continue (primary).
- Tests: T/exteriors-desktop-capture-browser (data-desk-*, ext-desk-foot/head).

#### FirstMeasure order — photo viewer
- ID: firstmeasure.viewer
- Code: 1046-1048: header title/count + close; prev/next; footer "Use as" role dropdown.

(firstmeasure/order/app.js is the project Overview details panel/report form, lines 33-214: project window, other session. It holds Order Report submit rows.)

#### Billing — buy credit modal
- ID: billing.credit-modal.header / footer
- Code: A/billing/app.js ensureUI:596-693, handlers 697-727, open():1741
- modal-header: title (changes by context), subtitle, close. Pending order card row: Edit order, Discard (only with pending order). Amount stepper -/input/+. Auto top-up toggle + steppers. modal-footer: Cancel | Go to Checkout (primary -> Stripe checkout, then auto-submits pending order).
- **PERM** manage_billing: open() refuses; #btnBuyCredits/[data-buy-credits] hidden (updateButtonVisibility:1804).
- Responsive 437-480.
- Tests: T/report-order-topup-return-browser, T/vat-label-credits-browser, T/billing-pending-order, T/billing-resume-project.
- Settings > Billing page is A/settings/platform-billing.js (not covered).

#### Promo — bonus credit modal
- ID: promo.modal.footer
- Code: A/promo-inject/app.js:363-393; tiers 440-466. Header + close; tier cards (single select); footer Not now | Continue to Checkout (primary). Entry is a PlatformBanners topbar item (shell). Gated by app flag, manage_billing, server show_banner. Tests: none found.

#### Referrals — entry cards and modal
- ID: referrals.modal.actions
- Code: A/referrals/app.js: sidebar card 310-320 and mobile bar 325-334 (arrow button; both in shell); modal 338-367: header + close; actions Copy Link (primary), Share. <=820 stacked. Tests: none found.

#### Help — popup
- ID: help.popup.header
- Code: A/help/app.js:126-141. Header title + close; mailto link. Opened by sidebar launcher. Tests: T/support-entry-browser.

#### Tutorial — tooltip nav
- ID: tutorial.tooltip.nav
- Code: A/tutorial/app.js:141-155: close, count, Back, Next/Done. Script not loaded in portal/index.php (commented out).

#### Tab promos
- No button rows (article with links) A/tab-promos/project.js:75-90; project window tab. Tests: T/project-tab-promos.

### Flow candidates

| button | row ID | line | steps |
|---|---|---|---|
|+ Appointment (setup pending)|scheduling.main.toolbar / mobile|sched 10935, 970|guide appointments.setup, then booking widget|
|+ Appointment|same|sched 10, L/appointment-booking|FirstMateBooking multi-step booking|
|Set up (salespeople)|scheduling event editor/assignee|sched 900, 4966|guide sales.team.setup|
|Set up (teams)|same|sched 1490, 4967|teams/workforce guide|
|Save on recurring / dependent event|scheduling.event-editor.footer|sched 6744, 4056|scope choice or related-reschedule choose, then save|
|Auto-route|scheduling.routing.pane-header|sched ~11330|confirm (sales), optimize, apply|
|Full Settings / gear|resource modal / toolbar|sched 4562, 4641|opens settings surfaces|
|Show me around Stats|stats view menu|stats 703-714|guided tour|
|New view / preset|stats view menu|stats 706, 845|dialog: details, preset, create, assistant builds blank|
|Set up payments|invoices.list.setup-banner|inv 339|payments setup/merchant application|
|New invoice|invoices.list.header|inv 386|pick project, open invoice creation in project|
|Quick send|invoices.needs.group-head|inv 564|select obligations, recipient, draft or send|
|Send / Reminder / Record payment / Void / Hold|invoices.detail.actions|inv 601-680|one-step modals|
|Add unit / Add your first unit|equipment.main.header|eq 1879, 1565|create drawer, photo pick, crop, save|
|Add photo / crop|equipment.unit-drawer|eq 1355-1424|pick, crop, upload|
|Clock out|crew.today.clock|crew 340-358|clock out, shift summary with reminders|
|Take photo / Choose files|crew.receipts.upload|crew 475-502|upload batch, extraction, reimbursement|
|Done (follow-up)|sales.today.followups|sales 224|outcome modal: reschedule / booked / lost|
|Create Lead|canvassing.pin-panel|canvassing 247|promote pin to project/lead|
|Start setup / Set up who does the work|materials.settings.panes|mts 392, 311|guides pricebook_setup, suppliers, equipment, workforce|
|Ops configuration open|settings md / materials|calc-editor 165|full-screen editor + agent|
|Continue / Order Full Exterior|firstmeasure.order.nav, desk|ext 874, 1271|pins, delivery, capture, review, order, credit gate|
|Start recording / Add photos|firstmeasure.capture|ext 522-525|guided video/photo capture per structure|
|Go to Checkout|billing.credit-modal.footer|billing 690|Stripe checkout, reconcile, auto-submit order|
|Continue to Checkout|promo.modal.footer|promo 381|Stripe checkout|

### App notes

- scheduling: XL. One 12k-line file, shell re-rendered wholesale with focus restore keyed on data attributes; separate desktop and phone toolbars; permission/flag logic inline; second toolbar system in platform-schedule-view; tests pin data attributes.
- platform-schedule-view: L. Five hand-built toolbars shared by scheduling, crew, sales, equipment, project schedule; swipe code excludes `.prs-toolbar` by class (3994, 4641, 5115).
- equipment: L. Header re-rendered in template with data-eq-* listeners; drawers/footers with autosave; phone CSS keyed to .eq-top; five browser tests.
- crew: S/M. Few static rows; buttons inside innerHTML templates; params-based permissions.
- sales: S. Few rows, same pattern.
- my-pay: S. No buttons.
- stats: M. One small header; picker/menu stateful; chat header mimics assistant; tests pin data-st.
- feedback: M. Lives in settings/, serves two surfaces; header hidden on phone; save bar dirty state.
- invoices: S/M. Compact header, but two renderings of detail actions; tests pin inv-top/data-inv-*.
- canvassing: S (portal), S (standalone library; separate styling and role logic).
- materials settings + calc editor: M. Tab strip with animated ink and ids; two surfaces; section allow-lists inline.
- proposals global: skip (deprecated, hidden).
- firstmeasure exteriors: XL. Minified-style dense lines, shared DOM moved in/out of project window (mountShared), phone and desk UIs, many tests.
- billing: M. Listeners bound to ids (bGo, bCancel...), shared window with order auto-submit.
- promo, referrals, help, tutorial: S. Static markup, id listeners.

### Surprises

- No app here uses AppChrome; `data-app-header` without "shared" on invoices/equipment gets no AppChrome CSS (only invoices/equipment own CSS).
- At least six segmented-control styles: .dash-segmented, .prs-view-switch, .eq-views, .inv-switch, .fb-subtabs/.fb-seg, .mts-tabs, .fmc-tabs, .mce-tabs.
- Two schedule toolbars in Scheduling (own .dash-toolbar; prs toolbars suppressed) while crew/sales Schedule use .prs-toolbar; two phone designs.
- Scheduling dead code: Summary/Events switch; renderGroups after line 10882; typeChip; static Sales/Production/Other mobile menu items (overwritten by bind(), so data-schedule-type-toggle handler 11485 appears unreachable while departments exist).
- Equipment dead: Timeline view and Service Programs hard-coded off; render() still handles a 'settings' view that availableViews never offers.
- Equipment header buttons, stats view edit/delete and invoice detail actions have no client permission gating (invoices gate only New invoice and payments setup).
- Canvassing exists twice (portal tab and standalone library) with different buttons; portal registers outside FirstMateEmbeddableApps; registerPortalApp order 55 vs registry 70; standalone has hard-coded role names.
- Feedback portal tab UI is the Settings file; its title "Feedback System" disappears on phones.
- portal.proposals is in App experience registry but its tab is visible:false.
- Duplicate scaffolding crew/sales (modal, schedule mount, retry states) with parallel CSS prefixes.
- Invoices "Void invoice" modal button is primary, not danger.


---

# Appendix C: Documents, studios, editors, flows, forms, assistant, guides

## Inventory C: documents, studios, editors, builders, setups, assistant

Paths are relative to `public/libraries/` unless they start with `portal/`, `v1/`, `tests/`. Tests: `T:` = public/v1/tests, `R:` = repo tests/.
Visibility "always" = drawn whenever the view is. App-level gates come from `apps/firstmate-apps-manifest.js:1076-1125`.
Only AppChrome user in this area: App Studio home (hand-writes `data-app-header="shared"`, does not call `AppChrome.header`). Nothing here calls AppChrome.tabStrip.

### Documents (portal.documents; gate platform.documents)

#### Documents — company gallery — toolbar
- ID: documents.company.toolbar
- Code: `apps/documents/company.js:146-181` render -> `apps/docs/project.js:1857-1969` mountDocumentGallery -> `apps/photos/feed.js:5410` mountProjectGallery, markup feed.js:6093-6125; CSS feed.js:2006-2105, docs/project.js:1129-1145, 1184-1194
- Chrome: data-app-header only (`.pf-toolbar`)
- Cluster: app-header + filter-bar
| # | item | kind | label/icon | emphasis | group | does | visibility |
|1|title + count|custom|"Documents" fa-file-signature|-|left|-|always|
|2|search|search|"Search documents, projects, or dates"|-|right|renderBody filter|always|
|3|density|segmented (icon)|Loose/Comfortable/Compact/List|icon-only|right|setDensity, saved in localStorage|always; hidden on phone (docs/project.js:1189)|
|4|Tags|menu|fa-tags|secondary|right|localTagMenuHtml|always|
|5|Shown|menu (custom `toolbarActions`)|"Shown" fa-sliders|secondary, active when filtered|right|opens category menu (Show all/Hide all, per category toggles, close; docs/project.js:2047)|always|
- No upload here (uploadLabel ''), no selection bar. Order: host `toolbarActions` always after Tags, before Upload.
- Responsive: container fm-docs <=1060px action labels become icons; <=640px wraps, search first; phone rules 1184-1194.
- Tests: R:doc-viewer-browser; T:documents-mobile-browser, document-folders-browser (project use of same gallery), contacts-feed-mobile-browser.
- Note: the same function pair also draws the project Docs tab (adds Upload, New, selection Move/Trash; docs/project.js:2080-2165; out of scope).

#### Documents — company — error state
- ID: documents.company.error ; `company.js:150,156`; hand-built; empty-state-actions; one item "Try again" -> load(); only when load failed and no docs.

#### Documents — document viewer modal — header
- ID: documents.viewer.header
- Code: `doc-viewer/firstmate-doc-viewer.js:186-191, 209-220, 417`; CSS 104-114, 146
- Chrome: hand-built; modal-header. Items: type icon, title+subtitle, status pill, Close (icon-only). Shared with Invoices. Responsive <=820px full screen.
- Tests: R:doc-viewer-browser.

#### Documents — document viewer modal — action rail
- ID: documents.viewer.rail
- Code: same file `documentActionList` 222-232, `renderRail` 240-256, CSS 125-139, 147-149
- Chrome: hand-built; other (vertical action column; below the page on <=820px)
- Already data-driven: host passes `actions[]` {id,label,icon,primary,danger,href,hidden,run}, `actionsTitle`, `documentActions` {edit,send,pdf,project,void} switches. Order: notice, facts, host actions, "Document/Actions" group.
| # | item | label/icon | emphasis | does | visibility |
|1|doc-edit|Edit (Open if read-only) fa-pen-to-square|primary unless a host action is|openEditor (engine = project.documents mounted in overlay)|has.edit; disabled until engine ready|
|2|doc-send|Send fa-paper-plane|secondary|WIZARD engine.openSendModal (apps/documents/project.js:6137)|not read-only status|
|3|doc-pdf|PDF fa-download|secondary|downloadPdf|has.pdf|
|4|doc-project|Open project fa-folder-open|secondary|navigate project docs tab|document has project_id|
|5|doc-void|Void fa-ban|danger|engine.archiveDoc|not read-only; runtime present|
- Company Documents passes no host actions, only facts (company.js:228-238). Engine denial (app permission, **PERM** via runtime.mount denied) shows "unavailable" (viewer:317-333).
- Tests: R:doc-viewer-browser (`data-fmdv-action`).

### Doc Studio (documents.studio; gate documents.templates_studio) — `apps/documents/studio.js`, CSS `apps/documents/documents.css`

#### Doc Studio — lists — header
- ID: docstudio.list.header
- Code: studio.js:897-913 renderLists; handlers 945-954; CSS documents.css:25-46
- Chrome: data-app-header only (`.fmdx-top`); app-header
| # | item | label | emphasis | does | visibility |
|1|title|fa-pen-ruler Doc Studio|-|-|always|
|2|Document modules|text|secondary|openModuleEditor (module-editor.js)|capability documents.advanced_definition_editing|
|3a|New|fa-plus|primary|openNewFolderItemModal WIZARD|folder tab|
|3b|New template|fa-plus|primary|openNewTemplateModal studio.js:2012 WIZARD|templates tab|
|3c|New workflow|fa-plus|primary|openNewWorkflowModal :2883|workflows tab + documents.workflow_authoring|
|3d|New theme|fa-plus|primary|openNewThemeModal :3196|themes tab + documents.theme_authoring|
- Brand Kit tab: no primary.
- Tests: T:documents-studio-ui-contract, forms-browser (data-new-workflow).

#### Doc Studio — lists — subtab row
- ID: docstudio.list.tabs
- Code: studio.js:914-925, handlers 928-950; folder kebab menu 1245-1250; CSS documents.css:481-489, 507
- Chrome: hand-built inside `data-app-tab-row`; view-switcher/tab-strip
| # | item | kind | does | visibility |
|1|Templates|tab|state.tab + route|always|
|2|Workflows|tab|same|documents.workflow_authoring|
|3|Themes|tab|same|documents.theme_authoring|
|4|org folders (n)|tab, each non-system with kebab menu: Rename, Delete(danger)|openFolderActionsMenu|system folders always; custom need documents.custom_folders|
|5|Tags (margin-left:auto)|button styled as tab, not a view|editTags -> tag-manager|always|
|6|Brand Kit|tab|renderBrandKit|always|
|7|+ New folder|icon button|openNewFolderModal :1277|documents.custom_folders|
- Responsive <=700px: horizontal scroll, brand tab margin 0.
- AppChrome sub-tabs not registered; route keys studioSection/studioFolder.
- Tests: T:documents-studio-ui-contract (`.fmdx-subtab`).

#### Doc Studio — lists — content rows
- docstudio.templates.filter: type filter chips "All types" + one per type present (studio.js:994-1001, 1030; documents.css:474-477). filter-bar. Hidden when no templates.
- Card actions (per-card icons, once): templates Edit / Set default / Duplicate / Archive (1020-1025); themes kebab Edit/Duplicate/Archive (1115, 1196-1202); workflows Edit/Duplicate/Archive (2820-2822); folder items kebab (1357, 1378).
- Empty/error states (empty-state-actions): New template 979; New theme 1103; folder New 1346; workflows none; Retry/Try again 824, 966, 3567 (Back).
- docstudio.brandkit.header: "Brand Kit" + help icon (828); autosaves, no buttons (controls come from PlatformBrandKit).

#### Doc Studio — template editor — header
- ID: docstudio.template.header
- Code: studio.js:2460-2474, handlers 2482-2498; CSS documents.css:290-326
- Chrome: hand-built `.fmdx-editor-top`; editor-toolbar
| # | item | kind | emphasis | does | visibility |
|1|Back (icon) or "{backLabel}" text button|button|icon-only/secondary|closeTemplateEditor / leaveEmbedded (publishes first) :2385|embedded (a setup hosts it) shows text|
|2|name input|custom|-|templates.patch|always|
|3|Tags|button|secondary|editTags|always|
|4|status chip, vN chip, save state|status|-|-|always|
|5|Setup|button|secondary|openSidePanel('setup')|always|
|6|Agent|button|secondary|openSidePanel('agent')|documents.agent|
|7|Save draft|button|secondary|saveTemplateDraft|always|
|8|Publish|button|primary|publishTemplate|always|
- Priority: right group margin-left:auto, Publish far right. Container fmdx-screen <=1240px non-primary buttons icon-only; <=760px primary icon-only (documents.css:299-313; phone rules 849-871 target the project editor screen).
- Tests: T:documents-studio-ui-contract, documents-mobile-browser, payroll-bills-templates-browser, payroll-report-templates-browser, work-departments-browser.

#### Doc Studio — workflow editor — header
- ID: docstudio.workflow.header ; studio.js:3155-3188; hand-built; editor-toolbar
- Items: Back(icon) | name | Tags | status | vN | save state || Definition (documents.advanced_definition_editing -> side panel) | Agent (documents.agent) | Publish primary (publishWorkflow). No Save draft.
- Tests: T:documents-studio-ui-contract, workflow-builder-ui-contract.

#### Doc Studio — theme editor — header + preview role chips
- ID: docstudio.theme.header ; studio.js:3289-3299, 3326-3327. Back | name | status | vN | save state || Save draft | Publish primary. No tags.
- ID: docstudio.theme.preview-roles ; 3306-3309; segmented chips Cover/Body/Pricing/Signature master; view-switcher.

#### Doc Studio — folder item editor — header
- ID: docstudio.folderitem.header ; studio.js:1728-1733, 1741-1802. Back(icon) | name input | Tags | type chip | "Saves automatically".
- syncFolderItemHeaderHost moves this header into the portal topbar (`Portal.topbar.mountLeft`) when visible (documents.css:325). Everything else lives in the document editor's menubar via folderItemDocumentActions (1804-1858: new, open, copy, share, email, download, rename, move, versions, trash, agent).

#### Doc Studio — template editor — Setup side panel rows
- ID: docstudio.template.setup ; renderSchemaPanel studio.js:2606-2655, schema tables 2585-2603, milestones 2235-2242.
- Section buttons: Add param/output (2603), Add milestone, "30% deposit / 70% completion", sample "Regenerate from schema"/"Apply to preview"; footer `.fmdx-data-foot` "Apply to draft" primary. section-toolbar/modal-footer.

#### Doc Studio — modals (footers)
- openModal studio.js:307 (X close; no standard header actions). `.fmdx-modal-foot` documents.css:173-174.
- docstudio.modal.name (new/rename folder): primary Create/Save (1252-1275).
- docstudio.modal.newitem: step 1 four pick cards (Media upload, Document upload, Document, Visual document) 1563-1583; step 2 Back + "Create & design" 1598-1600. WIZARD.
- docstudio.modal.newtemplate: type pick cards + paper-upload checkbox, "Create & design" (disabled until type) 2026-2041.
- docstudio.modal.newworkflow: source chips + "Create workflow" 2891-2897. newtheme: source theme cards + "Create theme" 3205-3226.
- docstudio.modal.move: Cancel/Move (1827; uses `.fmdx-modal-actions`, not `-foot`). versions: per-row "Restore draft" (2420); folder-item history read only (1838).
- docstudio.modal.workflowdefinition panel: "Apply definition" (3008).

### Document editor library (used by Doc Studio, "Edit manually", websites, presentation editor)

#### Doc editor — menubar
- ID: doceditor.menubar ; `doc-editor/firstmate-doc-editor.js:1981-2041, 12726-12849` buildDocumentMenubar; doc mode only
- Chrome: hand-built; editor-toolbar. Items (menus defined as data arrays): Menus(search) | File | Edit | View | Insert | Format | Tools | Help.
- File entries call host `opts.documentActions` (invokeDocumentAction 9616); unprovided ones toast "<x> is unavailable here". Agent entries hidden when opts.agentEnabled===false; Accessibility only if host provides.
- Responsive <=760px search icon only (:1530).

#### Doc editor — toolbar
- ID: doceditor.toolbar ; same file `buildToolbar` 10743-11016, `buildDocToolbar` 11037-11330, `buildVisualTextToolbar` 10706, host buttons 11019-11033, `fitDocToolbar` 9598-9610; CSS doc-editor/doc-editor.css:37-60, 819, 1087-1093 (duplicated in injected string at js:1475-1481)
- Chrome: hand-built role=toolbar; editor-toolbar
- Common: Mode segmented Visual/Doc/Preview (only if >1 allowed). Spacer splits left/right.
- Doc mode L->R: undo/redo | print, spellcheck, paint format | zoom (-, % menu, +, fit) | style menu | background color, border color, line width, corners | font menu | size -/value/+ | B I U, text color, highlight | link, comment, suggest, insert-media menu | align menu, spacing | checklist, bullet, number, outdent, indent, clear | More | Dictate (opts.onDictate) || History (opts.versionsApi or documentActions.versions) | Unlock design / Back to {profile} (policy `can('unlock')`, max_profile).
- Visual mode: undo/redo | zoom | element tools (shown on selection: fill, border, stroke, corners, font, size, BIU, color) || host page actions: Web page settings (documentActions.pageSettings), device seg mobile/desktop (.device), header/footer preview select+eye (.siteChromePreview), Publish (.publish, disabled via canPublish) | History | Unlock | host buttons `opts.toolbarActions[{id,label,icon,title,primary,onClick}]`.
- Preview mode: zoom || Agent (side panel 'agent' exists) | host page actions | History | Unlock.
- Host actions are NOT drawn in doc mode (page actions) and toolbarActions only in visual mode.
- Overflow: priority list list>para>insert>utility>style>format>zoom>history>dictation>profile>font>size gets `.fmde-overflowed` and moves into More; plus container queries 1120/980/880/760/610/520/390px. More also always has Margins, Page numbers.
- Visibility: policy features/profile (fill/inline hide rail), not user permission; host decides unlock (onRequestUnlock).
- Tests: T:documents-studio-ui-contract (.fmde-toolbar, .fmde-tb-host-actions), doc-editor-touch-browser, preview-agent-ui-contract, doc-workflow-* browser, presentation-editor-browser, documents-back-control-browser.

#### Doc editor — side rails and dialogs
- doceditor.rail.tabs: Pages / Layers / Insert (flag can(widget_insert|shapes|images)) + collapse (renderRail 13180-13204). "Add page" button under page list; per-page duplicate/delete icons.
- doceditor.inspector.tabs: Inspect + host `sidePanels[]` + Table when in a table (renderInspectorChrome 14004-14040); collapse/expand strips 2014-2019. Doc Studio template passes Setup, Data & behavior, Agent (studio.js:2548-2560); workflow: Flow (added by wrapper), Definition (flag), Data & behavior, Agent (3110-3121); web editor: Agent.
- Dialogs: showEditorDialog 9635 with `.fmde-dialog-actions` footers (page setup, find/replace, download, spacing, link, versions ~9732-12640).

#### Visual editor chrome — left rail and bottom bar
- ID: visualeditor.rail / visualeditor.bottombar ; `visual-editor/firstmate-visual-editor.js:156-163` CHROME_TABS, markup 2440-2480, wireChrome 4943; responsive @media 760px :2002
- Rail (view-switcher): Templates, Elements, Widgets, Media, Text, Brand, Markup + host `customTabs`; host filters with `chrome.tabs`; panel collapse button.
- Under canvas: "Add section" (view documents, not 'document' kind), pages strip.
- Bottom (editor-toolbar): Notes (chrome.notes) || fit width, zoom slider, readout | Pages/Sections toggle (pages api), grid view (pages.grid), Fullscreen.
- Mobile device preview column: rotate, preset select, zoom -/+, fit, calibrate (5261-5272).
- Floating section actions (once): copy/lock/delete; mobile-variant buttons; pill Ask/Position/Section width (4225-4275).
- Tests: T:documents-studio-ui-contract, workflow-builder-ui-contract, presentation-editor-browser.

#### Workflow editor wrapper — flow panel + preview nav
- ID: docworkflow.preview.nav ; `doc-workflow/firstmate-workflow-editor.js` ~715-730: Previous | "Page x of y" | Next/Submit. modal-footer-like. Flow side panel head ~639, Fields rail head ~476. Tests T:workflow-builder-ui-contract.

#### Presentation editor
- ID: presentation.editor.toolbar ; `doc-present/firstmate-presentation-editor.js:1150-1180`: toolbarActions Close (onClose), Save (onSave, fa-cloud-arrow-up), Present primary; inserted at right of visual toolbar. Rail tabs elements, interactive, widgets, media, text, brand, layers; side panel Animate; step-preview banner.
- ID: presentation.editor.close-dialog ; `apps/documents/presentation-editor.js:90-108`: Discard(danger) | Keep editing | Save and close(primary). Overlay `.fmpeh` has no own header. Loading error has Close (126).
- Entry only from project document More menu (apps/documents/project.js:4372, 5867). Publish permission manage_company_settings **PERM** is server-side. Tests T:presentation-editor-browser.

#### Document modules / Data & behavior / Scope programs / Instances / Tags (dialogs)
- docs.modules.dialog: `apps/documents/module-editor.js:2-45`: floated Close; Tags button inside form grid; "Publish version" mid-form; instance row Create/Save inputs/Evaluate/Run command/Freeze/Document; Generate. Unstyled `<dialog>`, hand-built; modal-footer/section-toolbar. Opened from docstudio.list.header. Tests: none found.
- docs.program.panel: `program-panel.js:44-85`: "Material example", "Apply" (data-apply); binding catalog "Add binding" 88-110.
- docs.program.instances: openModuleInstances 120-180: Close; create, save, refresh, command, freeze, reconcile, document buttons; state-based disabling (frozen, uncertainExecution, canEdit). Opened from project (documents/project.js:1667).
- docs.program.scope: openScopePrograms 184-231: Close, New, Save. Opened from settings/automations.js:720.
- docs.tags.dialog: `tag-manager.js`: Close; per-tag Rename/Archive; Add tag; "Save tags" (picker mode).
- Initial inputs dialog program-panel.js:~38: Create / Cancel.

### Web Editor (portal.web_editor; gate apps.web_editor) — `apps/web-editor/app.js`, `web-editor.css`

#### Web Editor — site list — header
- ID: webeditor.sites.header ; app.js:754-766; CSS web-editor.css:36-117, 1101; data-app-header only; app-header
- Items: title+subtitle || "Domains & Hosting" (gotoDomains) | "New website" primary (openNewSiteModal :867 WIZARD). Always.
- Empty state: "New website" (786-793); error Try again; card icon copy link.

#### Web Editor — domains — header
- ID: webeditor.domains.header ; 814-820: plain back | title+subtitle. No actions. Body is settings/domains.js `mount({embedded:true})` (its buttons not inventoried).

#### Web Editor — site — header
- ID: webeditor.site.header ; 903-936; data-app-header only; app-header
| 1 back chevron (gotoSites) | 2 name + kind chip + URL | 3 grid/list segmented (localStorage + route) | 4 Site settings gear icon (openSiteSettings :1236) | 5 New page primary (openNewPageModal :1335 WIZARD) |
- Always. Content: section labels with counts, empty-state "New page" (1063,1123), list view toggle switches per row.

#### Web Editor — page editor — header + toolbar
- ID: webeditor.page.header ; 1545-1550: back (unsaved guard) | title input (disabled for Summary) | status chips | save chip (conflict -> reload link). Moved into portal topbar (360-366). CSS web-editor.css:815-875.
- webeditor.page.toolbar = doceditor.toolbar visual mode with documentActions pageSettings, device, siteChromePreview (not portal/chrome pages), publish, versions (1807-1832) + visual chrome (device:true, notes, templates, addSection:false).
- Publish confirm dialog; confirmDialog Cancel/Confirm (147-160).

#### Web Editor — modals/drawers footers
- New website: "Create website" (872). New page: template pick grid + "Create & design" (1356-1372). Page settings: "Save settings" (2337; none for header/footer pages). Site settings drawer: head close; foot Cancel | Save settings (1247-1282); copy/open link icons. Version history drawer: close; per-row view/restore (2380-2421).
- Tests (whole app): T:documents-studio-ui-contract (shared editor); no test of web editor header classes found.

### Training (portal.training gate apps.training; portal.training_studio gate training.studio)

#### Training — learner — bottom tab bar
- ID: training.learn.tabs ; `apps/training/app.js:805-809`, handler in mountTraining; CSS :76; hand-built; tab-strip (bottom)
- Learn | Flashcards | Quizzes. Always. No header: pages draw own h1 (825).
#### Training — learner — path head / sheets / player
- training.course.head: back icon | title+progress | ring (947-951).
- training.lesson.sheet footer: Locked(disabled) | "Review lesson" | "Start lesson/Jump in" by state (884-897). deck sheet "Play" (1046); quiz sheet "Take the quiz" primary + "Practice run" (1078-1080). `.trn-sheet-actions` CSS :132.
- training.player: top close X + progress (683-692); footer Back | Continue (693-696; >=980px left rail layout :150+). Flashcard footer Again | Got it (520); quiz Continue/See results (437); results/celebrate "Keep going" (787); quiz player top 1022.
#### Training Studio — top bar
- ID: trainingstudio.top ; `apps/training/studio.js:249-296` renderTop, root 202; CSS :31-35; data-app-header only; editor-toolbar
- Library view: title + hint only (no buttons; "New course" is a grid card 383).
- Course view: breadcrumb Courses < (item) | dirty dot || Assignments (openAssignments :1045) | Progress (openProgress :1118) | Preview lesson (uses learner player) | Save/Saved primary (saveCurrent :316). Always for anyone with the app.
#### Training Studio — course subtabs
- ID: trainingstudio.course.tabs ; 271-281; CSS :37-42; Lessons(n) | Flashcard decks(n) | Practice quizzes(n) | Course settings. tab-strip; state only, no route.
#### Training Studio — panel heads
- Lessons list head "+" (670), page add row `.sty-add-row` Content page/Quiz/Flashcards from STEP_LIBRARY (707); decks/quizzes list head New (860); deck editor head "All decks" back (932), "Bulk import cards" (942), cards head "+" (947); quiz editor same (1004-1019); Add block 626, Add question 633. Move/delete icons per row.
- Modals: assignments "Assign course" (1076); import "Import" (967).
- Tests: T:training-ui-contract (no header class pins found), access-gates.snapshot, capabilities.

### App Studio (portal.app_studio; gate apps.studio; building needs permission **PERM** `app_build_denied`)

#### App Studio — home — header
- ID: appstudio.home.header ; `apps/app-studio/studio.js:212-217` renderHome; styled by AppChrome CSS + styles.js
- Chrome: data-app-header only (`="shared"`, hand-written); app-header
- Show/Hide archived (ghost) | Import (file input WIZARD: terms -> import -> workspace) | New app primary (only when apps exist; newAppWizard).
- Empty: "New app" primary (221); grid "New app" card; error "Try again"; **PERM** denied state instead of header.
- Tests: T:app-studio-browser, app-studio-stress.
#### App Studio — workspace — top bar
- ID: appstudio.workspace.top ; studio.js drawTop in workspace (245+; markup `fill(top,...)`); CSS styles.js:117-142; editor-toolbar
- back "All apps" | app icon | name | status pill | "Unpublished changes" pill || Assistant/App pane switch (only data-mode=stack) | Publish primary (opens publish tab). Mode by panel width: three >=1040, two >=700, else stack; stack hides pills, Publish icon-only.
#### App Studio — conversations head / chat head / composer
- appstudio.threads.head: New conversation, hide/pin toggle. appstudio.chat.head (two/stack only): Conversations drawer | New. Thread menu Rename/Delete (PlatformUI.choose). Composer: model select | send/stop. Change chips + "Undo these changes". Styles :123-145.
#### App Studio — right panel tabs
- ID: appstudio.panel.tabs ; `panels.js:14-22` TABS data, drawTabs 57; styles.js:209-215 (<=660px icons only)
- Preview | Files | History | Console(error badge) | Publish | Access | Settings. tab-strip.
#### App Studio — panel toolbars
- preview bar (panels.js:85-98): place segmented (>1 places) | device Desktop/Phone | project selector / contact id input || Reload | Open in FirstMate.
- file bar (143-186): filename, lines || Ask to change | Edit | Delete (disabled for app.json); editing: Cancel | Save; image: Delete. File tree tools: New file, Add picture (132).
- history (247-263): All history, Show every file; per version See changes/Restore. console (281-287): Ask the assistant to fix | Clear.
- publish section (305-327): Publish (disabled: blocking/up to date/not built; **PERM** blocking = publisher lacks permission) | Take it down(danger); versions "Go back to this".
- access (341-370): who segmented Everyone/Only chosen; Remove; Give (**PERM** disabled if you do not hold it).
- settings (395-420): Save, Ask to add place, Download package, Archive(danger)/Restore; keys Copy/Revoke/Create (434-450).
#### App Studio — dialogs
- dialog() studio.js:59; terms footer "Not now" | "Accept and continue" (93-112); New app footer step dots | Back | Next / "Create and start building" (115-180).

### Automations Hub (portal.automations_hub; gate apps.projects) — `apps/automations-hub/app.js`

#### Automations Hub — header
- ID: automationshub.header ; 588-590, handler 1333; CSS 394-396; hand-built `.fmah-top`; app-header
- title | status text || "Setup" (toggles side panel). Always.
#### Automations Hub — setup panel head / rest
- 593-595 title + collapse (1338). rest(): "Run the setup" primary **PERM** manage_company_settings (1314; canEdit 582). runSetup plays guide in panel (WIZARD).
#### Automations Hub — canvas controls
- "Add a lane" (740) **PERM** canEdit; lane remove icon (737, not builtin); board collapse chevron; connect ports canEdit.
#### Automations Hub — popovers (footers)
- lead rule: Add condition; check earlier/later, Turn on/off, Delete, Save primary (1015-1029). split chooser 4 options (1069-1072) + Split. link: Remove this connection | Done (1104). add lane: Add (1132).
#### Automations Hub — flow modal header
- ID: automationshub.flowmodal.header ; openFlow 893, markup 917-921; CSS 524-526: icon+name | tabs "The whole flow"/"Try it" (needs FirstMateFlows.preview) | close. View only (no Edit button).
- Tests: T:automations-hub-model, automations-setup, access-gates.snapshot; R:checklist-settings-browser (navigation).

### Checklists (only registered as project.checklists; no portal-level app; `apps/checklists/app.js:1825`)
- Main project head (line 1137: Settings gear **PERM** canManageDefaults | department select | New | New from audio) and list tabs (1138: All | per list | deleted) and card action rows (821-830) are inside the project window: out of scope; noted only. CSS 131, 241, 299-302. Tests R:checklists-head-actions.

#### Checklists — settings (defaults) — header
- ID: checklists.settings.header ; 993; hidden unless **PERM** canManageDefaults (data.management / permissions.manage, 866); CSS 131 + 257-298
- back | title+subtitle || "See Advanced Controls" (only if Automations Hub reachable 935; opens it). 
#### Checklists — settings — side list head / editor
- 1011: "Default checklists" + New primary. Adopt rows "Make default". Shopping switch (988). Editor head 974: back (phone) | title; options row Sign-off switch, Customer-can segmented (975-977); add-item row with Task/Rating segmented (980). Retry on error (996). Responsive <=760px list/editor swap (CSS 293).
- Tests: R:checklist-settings-browser, checklists-sign-off-browser; T:checklists-setup, people-settings-browser, work-departments-browser.

### Pricebook (portal.pricebook gate platform.pricebook) — `pricebook/firstmate-pricebook.js`

#### Pricebook — overlay header
- ID: pricebook.overlay.header ; shellMarkup 1561-1575, bind 1626-1627; CSS 163-165; Back | title+subtitle || close X. Overlay (`open()`) only. `.pb-embed>.pb-win>.pb-top{display:none}` (162): the portal page and settings pane show NO header.
#### Pricebook — sidebar search and category rows
- pricebook.side: search (1579); category toggle (count, used star), per-category filter chips (2439-2444), "New Item" per category (2457). filter-bar. <=960px sidebar stacks on top (275-283).
#### Pricebook — item editor header
- ID: pricebook.item.header ; 2499-2501, handler 2506; tabs Summary | Variants; right "Add" dimension (variants tab). tab-strip + section-toolbar. Test T:pricebook-ui-contract pins pb-editor-header(-actions).
#### Pricebook — variants matrix toolbar and bulk bar
- 1918-1925: Columns select | Rows select | other filters || "Select multiple/Done selecting". bulk bar 1936: count | operation select | value | Apply. bulk-action-bar.
- Dimension actions row: Add value, "Use as organization default" (1896-1898). Formula add row Measurement/Custom field(disabled if none)/Symbol/Number/( ) (2350-2355). Select-with-add buttons (2380-2389).
#### Pricebook — footers
- Summary "Delete item" (2404, disabled when 1 item). Crop dialog Cancel | Apply crop (1764).
#### Pricebook — Settings pane tab row (outside the library)
- ID: pricebook.settings.tabs ; `apps/settings/company.js:4150-4196`, injected with insertAdjacentHTML above the library
- Organization Price Book | Generate from proposals | Suppliers | (margin-left:auto) Reset to global (danger action styled as tab, confirm). view-switcher.
- Tests: R:supplier-settings-browser, documents-pricebook-picker-spacing; T:settings-pane-visibility-browser, materials-settings-browser, apps-overlay.
- Page `apps/pricebook/app.js` adds nothing; `bridge.js` is a loader shim.

### Flows (`flows/`; see docs/architecture/flows.md: steps+blocks+outcomes, surfaces modal/call/panel/preview)

#### Flows — CRM settings subtabs + list toolbar (hub of flows)
- ID: crm.settings.subtabs ; `apps/crm/app.js:1442-1456`: General | Flows (route crmSettings). tab-strip.
- ID: crm.flows.toolbar ; 1481-1486, handlers 1515-1545: "Flows"+tip || Show archived checkbox | New flow primary (**PERM** data.can_edit; opens picker: Blank call script, Blank workflow, library templates 1487-1491).
- Rows: Edit/Open | Archive/Restore (1499-1500). Empty states without buttons. Edit opens script editor first, Map via switch (1506-1514).
- Tests: T:flow-editor-browser.
- Other hubs: Comms Scripts opens FirstMateFlowEditor.open or preview dialog "Close" (apps/comms/workspace.js:436-447; comms area); Automations Hub boxes (above); CRM worklist panel player + "Record a result instead" (crm/app.js:1161); calls (comms/calling-runtime.js:198).

#### Flows — map editor top bar
- ID: flows.editor.top ; `flows/flow-editor.js:307-317`, onClick 729-747; CSS 53-57, container 141-146, 147
- icon | name input | kind segmented Call script/Workflow | Settings (toggle panel) | Play (overlay preview) | status + Save primary (hidden readOnly) | close (only options.onClose). editor-toolbar. No switch back to script editor here.
- <=760px: status wraps; cols stack. Embedded in leads setup (setup-steps/leads-setup.js:262).
- Card heads: step move up/down, delete, collapse (425); add-block row from BLOCK_KINDS (429); "Start the flow here" (431); outcome column "Add an outcome" (327); Play overlay head close (824); conflict banner Reload.
- Tests: T:flow-editor-browser (.fme-top, .fme-seg, data-play/save).

#### Flows — script editor top bar
- ID: flows.script.top ; `flows/flow-script-editor.js:321-337` drawTop, onTop 713-721; CSS 71-81, 140, 203-214
- name (omitted with toolbarHost) | save state | kind seg | Edit/View seg (Edit disabled readOnly) || spacer | Map view (onSwitchToMap) | assistant toggle (saved flow + PlatformAssistant) | Save primary (not embedded) | close (onClose).
- toolbarHost: leads setup mounts this row into guided setup `.gxs-title-actions` (leads-setup.js:245-246).
- <=1100px chat hidden; <=760px tree hidden, wraps.
- In-card rows: +Line/+Note/+Input/+action (418); step buttons row (395-410); floating box buttons (475-497); insert "+" between steps (430).
- Tests: T:flow-editor-browser; call-flow-script-browser.

#### Flows — player header/footer and modal
- ID: flows.player.footer ; `flows/flow-player.js:172-188`; CSS 29-36, 62, 75; modal-footer
- head: icon | step title | contact·project. footer: error | Back (canBack) | end buttons from the flow's `buttons` block (data; first primary) or Next/Continue primary. Done state: Open contact | Open project | Close. Preview end "Start over" (241). Modal top close (285-299).
- Tests: T:call-flow-script-browser, call-center-modes-browser, flow-editor-browser.

### Forms (editor hosted in Settings > Forms and Leads) — `apps/settings/forms.js`, mounted by settings/company.js:10932-10990

#### Forms — host subtabs
- ID: forms.settings.panes ; company.js:10950-10953: Forms | Lead Import; only when both flags (forms; platform.lead_import + EmailAPI). tab-strip.
#### Forms — library head
- ID: forms.library.header ; forms.js:213-214: "Forms"+intro || New form primary (only when forms exist; openTemplateDialog 218). Empty: template gallery cards (175-190, "disabled: Not enabled for this organization"). Row icons Duplicate/Delete. CSS :30.
#### Forms — editor bar
- ID: forms.editor.bar ; 314-320; publish 691; CSS :55: "← Forms" | name input | save state | status pill(s) || Publish primary. editor-toolbar.
#### Forms — editor tabs
- ID: forms.editor.tabs ; renderTabs 339-343; uses `.fm-settings-subtab` classes by hand (not FirstMateSettingsPages.subTabs): AI (assistantAvailable) | Build | Style | Pricing (capabilities.instant_estimate or has calculation) | Settings | Submissions(n).
#### Forms — in-tab rows
- Build: step head move/delete (546-548), Add block palette (510-567), Add step. Pricing: Add estimate / price table / Remove (592-626). Style: revert colors (638). Settings: danger zone Duplicate/Delete (671), share Copy/open, Pause/Resume, Reset embed code (681-688). Template dialog head close.
- Responsive <=1200px preview stacks; <=640px (111-112).
- Tests: T:forms-browser.
#### Forms — staff entry modal
- ID: forms.staff.modal ; `forms-staff/forms-staff.js:~95-115`: head title | close; footer (after submit with project) "Enter another" | "Open the lead" primary. **PERM** list() empty for people who may not create projects (server). <=600px full screen. Tests: T:forms-browser.

### Onboarding wizard — `apps/onboarding/wizard.js`
- No header toolbar; progress dots injected (renderProgress 2775; CSS .ob-progress 620, .ob-footer 697, 1764). Pages [0,1,2,(verify)]; phone skips page 1 (1997-2000).
- onboarding.brand.footer (3085-3090): Skip | Next primary. Inline "go" website button 3038, logo actions.
- onboarding.invite.footer (3765-3771): Back || Skip | Next primary (label computed).
- onboarding.credits.footer (4038-4043): Back || Skip | Checkout primary (disabled until amount). Stepper -/+ rows.
- onboarding.verify.footer (4382-4386): Back || "Verify & enter portal"; inline Send code (4373).
- Preview modal close only (~2960). Tracking binds to ids obSkip*/obNext*.
- Tests: T:onboarding-color-picker-browser, onboarding-company-name-browser, signup-region, vat-label-credits-browser, signup-language-catalog.

### Assistant (portal.assistant; gate apps.assistant) — `platform-assistant/platform-assistant.js`
- The tab has no page of its own: manifest:991-1000 mounts empty panel and calls `openFull()` on show, `dockIfFull()` on hide.
#### Assistant — drawer head
- ID: assistant.head ; build 682-701; window controls added by `window-manager/window-manager.js:570-581`; CSS injectCss 366-680 (675 <=640px)
- conversations toggle (hidden full desktop) | tray identity (minimized) | voice indicator | panel view toggle (has panels) | move panels side (board open) | Pin (embedded+onPin) | Close (embedded+onClose) | window controls: Dock, Minimize, Maximize/Float, Close (global drawer; phone shows only close). editor-toolbar/modal-header.
#### Assistant — sidebar head, thread bar, composer
- sidebar: name | New side chat | Settings gear (704-708); sections list; search bottom. External sidebar mountSidebar 1451 (portal agents mode).
- thread bar: title/sub only. composer: attach menu (Upload files, Take photo <=640 only) | text | recording | mic | voice | mute | stop | send (727-737).
- message chips: actions/replies/choices (1091-1148) data-driven.
#### Assistant — settings tabs
- ID: assistant.settings.tabs ; 1508-1535: "Back to conversation" button, h2, tabs Personalization | Agents | Memory || **PERM** manage_company_settings (1488): Capabilities | Company agents | Advanced. Per card save buttons.
#### Assistant — agent view actions
- 1200-1205: Run now primary | Pause/Resume (not done) | See results | Delete danger.
- Embedded surfaces (mountSurface 2801): forms AI tab, flow script editor, setups. Tests: T:assistant-*-browser, channel-assistant-browser, mobile-topbar-trays-browser, tray-shell-browser.

### Guided experiences
#### Guided setup sheet — header and footer
- ID: guided.setup.footer ; `guided-experiences/guided-setup.js:318-336` markup, footer() ~548-575, CSS 106-146, 132, 225
- Header: close X (asks "Keep going | Skip setup", 915-918) | hot-edit spinner | badge + head title. Step titlebar with `.gxs-title-actions` slot that widgets fill via `ctx.actions` (documents-setup.js:1442 "Advanced"; leads-setup script toolbar).
- Footer: status || Back (visited/continues) | Skip step (step not required) | Continue / Done / Finish setup / "Build my price book" (disabled+hint until widget valid()). Footer hidden when widget `handlesNavigation`.
- Done screen replaces footer (832-839): Back (from book) || "View the price book" | "Start generating materials". Price book pane titlebar shows count (888).
- Agent chat handle on phone (332). Responsive <=760px bottom sheet (~202-235), <=640 (54).
- Tests: T:guided-experiences(-flow)-browser, guided-setup-*-browser, documents-setup-*-browser, setup-steps-browser; R:setup-choice-tick, setup-modules-contract.
#### Setup modules — own action rows inside the step (second footer system)
- modal-footer; each own prefix: appointments `.gxa-actions` (178,258,299); automations `.gxa-foot` Back|Next (140); comms `.gxc-actions` (196-418); documents `.gxd-editor-actions/uploads-foot` (729-785); equipment `.gxe-actions` (177-351); sales-team `.gxp-actions` (188-301); texting `.gxt-actions` (102); workforce `.gxw-actions` Back|Next/Save (539-1034); checklists, pricebook, supplier, operations buttons inline.
#### Guided tour popover footer
- ID: guided.tour.footer ; `guided-experiences.js:1258-1261, 1337-1342`: X skip tutorial; dots | Back (position>1) | action link or Skip step | action/Next/Done primary (none if waits for click). <=640px sheet (1013). Buttons come from step data (step.action). Tests T:guided-tab-tours-browser, guided-experiences-browser.
- Announcement card: close X + "Try It Now" (guided-announcement.js:56-62). Assistant FAQ strip with More (1528-1529).

### settings-pages / portal-widgets
- `settings-pages/firstmate-settings-pages.js:77-131` subTabs()/bindSubTabs(): canonical pill sub-nav `{id,label,icon,badge}`; the settings shell hoists it top right (comment apps/people/people-settings.js:10). Already data-shaped; no action buttons. Tests T:settings-layout-contract, people-settings-browser.
- `portal-widgets/firstmate-portal-widgets.js`: customer portal doc widgets, no button rows; only "See the full schedule" 784, "View all photos" 826 links.

### Flow candidates
| button | row | code | steps |
|Send|documents.viewer.rail|doc-viewer:227 -> documents/project.js:6137|send modal: recipients/message -> send -> success|
|Edit/Open|documents.viewer.rail|doc-viewer:337|full document engine|
|New (folder)|docstudio.list.header|studio.js:1556|kind -> name -> create & design / upload|
|New template|docstudio.list.header|studio.js:2012|type (+paper upload) -> create -> editor|
|New workflow / New theme|same|2883 / 3196|source -> name -> create -> editor|
|Publish (template/workflow/theme)|editor headers|studio.js:2498,3188,3327|validate/publish (single step + toast)|
|Document modules|docstudio.list.header|module-editor.js:2|define -> publish -> instance -> evaluate/command -> document|
|New website|webeditor.sites.header|web-editor:867|form -> create -> site|
|New page|webeditor.site.header|:1335|name/slug/template -> create & design|
|Publish page|doceditor.toolbar|web-editor ~2260|confirm -> publish|
|Domains & Hosting|webeditor.sites.header|settings/domains.js|domain purchase/routing screens|
|Assignments / Preview lesson|trainingstudio.top|studio.js:1045 / learner player|assign dialog / multi-page player|
|Bulk import cards|trainingstudio deck|studio.js:942-968|paste -> import|
|Start lesson / Take the quiz / Play|training sheets|app.js:895,1046,1079|player steps -> results -> celebrate|
|New app|appstudio.home.header|studio.js:115|(terms) -> what -> where -> create -> assistant builds|
|Import|appstudio.home.header|studio.js:~195|file -> terms -> import|
|Publish|appstudio.workspace.top|panels.js:293-312|review permissions -> confirm -> publish|
|Run the setup|automationshub panel|app.js:1317|guided setup (SETUP_ID) in side panel|
|New flow|crm.flows.toolbar|crm/app.js:1518|picker -> editor -> save|
|Play|flows.editor.top|flow-editor.js:820|flow preview|
|New form|forms.library.header|forms.js:218|template -> editor (AI/Build) -> Publish|
|New lead (staff form)|portal New menu|forms-staff.js open|form steps -> saved -> open lead|
|flow:<id> New menu|portal New menu|flow-player.js:285|flow run|
|Generate from proposals|pricebook.settings.tabs|settings/company.js:4200+|upload files -> generate -> review items|
|Start generating materials|guided.setup done|guided-setup.js:837|closes, runs generation|
|Get started pages (Next/Checkout/Verify)|onboarding footers|wizard.js:3085-4386|brand -> invite -> credits (Stripe) -> verify|
|Tutorial action button|guided.tour.footer|guided-experiences.js:1341|step.action event|
Present (presentation.editor.toolbar:1158) opens the player.

### App notes
- Documents company: S. Toolbar comes from the photo feed; only `toolbarActions` is data; changing it means changing mountProjectGallery (shared with Photos and project Docs).
- Document viewer: S. Rail already data (`actions[]`); good slot pilot.
- Doc Studio: L. Whole root re-rendered per view, 5 headers, listeners bound to data- attributes, capability conditions inline in template strings, header teleported to portal topbar, tests pin classes, phone CSS positions children by grid column.
- Document editor / visual editor: XL. Imperative toolbar with dom.* references updated by updateToolbarState, menubar clicks toolbar buttons by their title text, overflow list by class, host-action API partial.
- Presentation editor: S (already uses toolbarActions) but inherits editor.
- Module/program/tag dialogs: M. Unstyled inline dialogs, no row structure.
- Web editor: M (3 headers re-rendered wholesale, simple) plus editor XL.
- Training: M. Two apps, own CSS, listeners rebound every renderTop; learner buttons are player UI.
- App Studio: M. h() builder with closures; TABS already data; width modes driven by JS.
- Automations Hub: S for header (2 items); popovers M (imperative).
- Checklists settings: M. Giant one-line templates, ids/classes pinned by tests.
- Pricebook: L. Global ids (#pbBack...), header hidden when embedded, tabs injected from settings/company.js.
- Flows editors: M. Two parallel editors with different bars; player footer partly data.
- Forms: M. data-act dispatcher helps; tabs hand-copy settings classes.
- Onboarding: M. Per-page footers bound by id, tracked by id.
- Assistant: L. Head shared with window manager/tray shell, many tests, state-driven hidden flags.
- Guided experiences: L. One shell footer (S) but ~12 modules draw their own action rows; many browser tests.

### Surprises
- Button styles duplicated per app: fmdx-btn, fmde-btn, fmwe-btn, trn-btn, sty-btn, aps-btn, fmah-btn, fmcl-btn, pb-*-button, fme-btn, fse-tb, fmf-btn, fms-btn, fmdv-btn, ob-btn, fma-btn, gxs-btn/gxa/gxc/gxd/gxe/gxp/gxt/gxw/gx-b, crm-btn. AppChrome `.header` is used by none of them.
- Two flow editors (map and script) with duplicated kind switch/Save; each switches only one way (map has no "Script view").
- Template editor passes only `documentActions.versions` (studio.js:2546), so File menu New/Open/Make a copy/Share/Email/Download/Rename/Move/Trash are dead ("unavailable here").
- `hasDocumentAction` is declared twice in the doc editor (9612 and 9631; the second wins).
- Doc editor responsive hiding exists twice (doc-editor.css and injected string) and once more in JS overflow.
- Menubar items trigger toolbar buttons by matching title text (`clickTool`, 12730); translated titles would break the match.
- Doc Studio "Tags" and Pricebook settings "Reset to global" are actions styled as tabs in tab rows.
- Training Studio, Doc Studio templates, web editor show all authoring buttons with no per-button permission check (app/capability gate only; server enforces).
- Guided setup default finish label is "Build my price book" (gx_ui_finish) for any non-nested setup with a completion screen.
- Guided setup footer, automations setup and appointments setup both use `gxa-` prefixes, as does the announcement card.
- Pricebook portal page passes a title that CSS then hides; `updateShellTitle` writes into an invisible header when embedded.
- App Studio, flows, forms, staff forms use hard-coded English (App Studio, forms) without language keys.
- Lessons: no AppChrome sub-tab registration for Doc Studio, Training Studio, CRM settings or training tabs, so they cannot be pinned to the left column.
- Checklists has no company-level surface: "settings" is reachable only from a project's Checklists tab.


---

# Appendix D: AppChrome, communications, financials, payroll

## Inventory D: Communications + Call Center, Financials, Payroll, app-chrome.js

Paths are relative to `public/libraries/` unless stated. Test paths: `tests/` = repo root, `v1/` = `public/v1/tests/`.
WIZARD = launches a multi-step thing. Line numbers are of the worktree at 443657199.

## Part 0: app-chrome.js (`app-runtime/app-chrome.js`, 219 lines)

Loaded by `public/portal/index.php:2434` and prepended to bundles by `apps/firstmate-apps-manifest.js:1135` (`?v=20261120-gp113`). Global `window.AppChrome` (:216). All CSS is one injected `<style>` (:15-78).

### API and every parameter
| fn (line) | parameters (default) | output / behaviour |
|---|---|---|
| header (:80) | title; icon='fa-layer-group'; subtitle=''; tabs='' (HTML); actions='' (HTML); row='' (HTML); strip='' (HTML) | `<header data-app-header="shared">` > `.app-heading`(i, div>h1 + p.app-subtitle) + `.app-header-strip`(only if strip) + `.app-header-tools`(tabs then actions). `row` renders after the header in `<div data-app-tab-row>`. title/icon/subtitle escaped, slots raw |
| tabStrip (:86) | label=''; attribute='data-tab'; selected=''; items=[] of {id, title, short?, icon? (fa- optional), attribute?} | `<app-tab-strip class="app-tabstrip" role="navigation">` of buttons; `[attribute]=id`, `aria-current=page|false`, aria-label=title, long + short label spans |
| fitStrip (:96) | strip element | sets data-fit=full/short/icons; phone (<=800px) and strip <600px sets data-stacked (equal columns, icon over label); icons mode adds data-fm-tooltip. Custom element + ResizeObserver + fonts.ready + media change refit |
| placement (:124) | group, id | org layout, else member.defaultPlacement, else 'group' (values group/standalone/both/hidden) |
| members (:125) | group, context | members placed group/both, `available(context)`, parent AND member runtime access (surface portal_tab) |
| resolve (:132) | group, requested, context | requested, else org default, else declared default, else first available, else '' |
| tabs (:138) | group, selected, attribute, context={}, options={strip, extra[]} | strip: tabStrip of members (id,title,short,icon) + extra; else `<nav class="app-tabs">` text-only pills (no icons) |
| settingsTabs (:143) | group, selected, attribute, back | `nav.app-tabs`: "Back" button (carries `back` id) + group.settings tabs |
| registerSubtabs (:146) | appId, {param, items (array or fn(context)), icon=''} | for Apps menu / left-column pins |
| subtabs (:152) | appId, context | [{id,label,icon,route:{[param]:id}}] filtered by item.available |
| registerGroup (:159) | {id, parent, routeParam, title, icon, default, members:[{id,title,short?,icon?,description?,appId?,available?,defaultPlacement?}], settings?:[{id,title}], mount(memberId,context)} | registers subtabs (if routeParam), hides parent if no grouped member, registers each member as portal_tab runtime app (order parent+index/100, fullBleed, surfaces portal_tab/app_group) |
| load (:182) | - | GET `/organizations/:org/app-groups`; fires `fm:app-placements:updated`; runs on `fm:platform-session:updated` |
| settings (:192) | groupId | `<form class="app-layout" data-app-layout>`: h2 "App layout", p, one select per member (In group/Standalone/Both/Hidden), Default tab select (+"No group"), button "Save layout", status p |
| openSettings (:196) | groupId | `<dialog class="app-layout-dialog">`: floated "Close" button + settings(); showModal; removed on close. Opened by any `[data-app-layout-open=<group>]` click (:204). Submit handler (:205-215) validates default, PUT, status "Layout saved. Reopen the app..." (server needs manage_company_settings; client shows the form to anyone) |

### CSS look values (slot style seeds)
- Header: flex, center, space-between, gap 16px, wrap, flex:none, padding 18px 22px, bg var(--bg,#f0f2f5), no border, min-height 80px.
- Heading: gap 12px; icon tile 36x36, radius var(--radius-md,10px), bg var(--primary,#d93025), fg var(--on-primary,#fff), glyph 18px; title 24px/650/lh1.2, var(--text,#202124); subtitle 12px #667085, margin-top 4px.
- Header buttons (`:where`, low specificity): min-height 34px, radius 8px, padding 8px 11px, 12px/600.
- `.app-header-tools`: flex gap 8px, margin-left auto, wrap. Direct buttons: inline-flex, min-width 36px, 1px var(--border,#dadce0), bg var(--panel,#fff), color var(--muted,#5f6368); hover primary colour + primary border.
- Pills `.app-tabs`: gap 4px, overflow-x auto; inside tools: padding 3px, 1px border, radius 10px, panel bg, gap 2px. Button: no border, padding 8px 10px, radius 7px, 12px/600/1.3, muted. Selected: primary-readable text, 9% primary tint. Focus 2px primary outline.
- Strip (phone base): full width, panel bg, 1px #e4e7ec top+bottom, scroll hidden. Button min-height 46px, padding 10px 16px, gap 7px, right divider rgba(15,23,42,.10), radius 0, #475467, 12px/650; hover #f8fafc/#101828; selected inset 0 -3px 0 primary. Icon 13px. icons fit: min-width 44, padding 0 13, icon 15px. stacked: flex 1 1 0, column, gap 4, min-height 52, padding 7 4 6, 11px.
- Strip desktop (>=801px, segmented): transparent, no border; button min-height 38px, padding 0 12px, gap 8px, 1px #d0d5dd (inner left #eaecf0), white, #667085, 12px/900, end radius 10px; selected white + 10% primary tint, primary text. icons fit min-width 40, icon 14px. In header strip first button margin-left:auto (right aligned).
- `.app-header-strip`: flex 1 1 0; hidden if it holds no app-tab-strip. <=800px: order 1, flex-basis calc(100% + 28px), margin 2px -14px -14px.
- `[data-app-tab-row]`: padding 10px 22px, bottom 1px #e7eaf0, white.
- `.app-layout`: padding 24, max-width 800, radius 12, margin 16 auto; h2 20/600; p 13/1.6; label row padding 12 0, gap 24, bottom #eaecf0; select 12px, padding 9 12, radius 8, max 60%; button padding 9 14, radius 8, primary, 12px.
- `.app-layout-dialog`: width min(680px,100vw-40px), max-height 85vh, radius 14, 1px #e4e7ec, padding 16, 14px/1.5; backdrop rgba(16,24,40,.4); close btn float right, bg #f2f4f7, radius 8, padding 8 12.
- <=800px: header padding 14, gap 12; tools width 100% nowrap; tabs flex 1; tools without tabs auto width right; title 20px.
- Breakpoints: 801/800 px (viewport), 600px (strip's own width, stacking).
- Tests: tests/app-tab-strip-browser.test.mjs, tests/app-chrome-subtabs.test.mjs, v1/app-groups-browser.test.mjs, v1/app-header-isolation-browser.test.mjs, v1/app-groups-api.test.ts.

## Part 1: Communications and Call Center (`apps/comms/workspace.js` unless stated)

CSS: `apps/comms/communications.css` (loaded by communications-ui.js:29-43). Click dispatch `onClick` :71-136 (`data-view`, `data-center-mode`, `data-action`); input/change :69-70. Group registration `apps/chat/app.js:1439-1442`: members inbox, lists(short Lists), followups(Follow), history, center(Center, defaultPlacement standalone), scripts(Scripts); settings [Phone setup, App layout].

#### Communications — grouped app header
- ID: comms.group.header
- Code: workspace.js:42-48 `header()`, re-inserted on layout change :516; nav :53-67; CSS communications.css:203-219
- Chrome: AppChrome.header + AppChrome.tabs(strip)
- Cluster: app-header + view-switcher
| # | item | kind | label/icon | emphasis | group | does | visibility |
|-|-|-|-|-|-|-|-|
|1|Inbox|view-switcher|inbox|selected state|strip|nav('inbox')|member placement + AppChrome.members access **PERM** (runtime access of parent and member)|
|2|Call lists|tab|list-check / "Lists"||strip|nav('lists')|same|
|3|Follow-ups|tab|calendar-check / "Follow"||strip|nav('followups')|same|
|4|History|tab|clock-rotate-left||strip|nav('history')|same|
|5|Call center|tab|headset / "Center"||strip|nav('center')|default standalone, so only if org places it group/both|
|6|Call scripts|tab|file-lines / "Scripts"||strip|nav('scripts')|same|
|7|Settings|tab|gear|always last|strip extra|nav('setup')|not in project; no permission check|
- Order: strip order = declaration; Settings last. Whole header omitted with options.projectId.
- Responsive: <=820 app title hidden, header hidden if no tools/strip (css:206-208); <=800 strip full width (css:219).
- Tests: v1/app-groups-browser, tests/comms-unconfigured..(v1/comms-unconfigured-tabs-browser), v1/department-communications-browser, tests/comms-loading-state-browser

#### Communications — standalone member header (each member as own app)
- ID: comms.member.header
- Code: workspace.js:42-47
- Chrome: AppChrome.header
- Cluster: app-header
| # | item | kind | label/icon | emphasis | group | does | visibility |
|-|-|-|-|-|-|-|-|
|1|Settings|button|gear, aria "Communications settings"|icon-only|actions right|nav('setup')|standalone && standalone!=='center'|
- Title = view name (scripts falls back "Call scripts"). No tests specific; v1/app-groups-browser.

#### Call Center — view strip
- ID: comms.center.tabs
- Code: workspace.js:41 host `.fmcm-subtabs`, `centerTabs()` :282-289, render :320-322, click :73; route centerMode :21,:525-527; Apps-menu subtabs :25-27; CSS css:203-204
- Chrome: AppChrome.tabStrip (inside header `strip` slot when standalone center; own row under the group header otherwise)
- Cluster: view-switcher
| # | item | kind | label/icon | emphasis | group | does | visibility |
|-|-|-|-|-|-|-|-|
|1|Personal|tab|user||strip|centerMode=personal (sessionStorage; pushes route if standalone)|always|
|2|Call center|tab|headset / "Calls"||strip|centerMode=call|always (default)|
|3|Manager view|tab|user-tie / "Manager"||strip|centerMode=manager|**PERM** status.permissions manage/monitor/whisper/barge/takeover (:283; falls back :166,:186,:203)|
|4|Settings|tab|gear|last|strip|nav('setup')|only standalone==='center'|
- Tests: v1/call-center-modes-browser, tests/comms-call-center-phone, tests/comms-call-center-cache-browser

#### Call Center — department picker row
- ID: comms.center.department
- Code: workspace.js:277-280; change :70
- Chrome: hand-built `.fmcc-top`; Cluster: filter-bar
|1|Department|filter select|org department label, "All available …"||left|reload|departmentContext.show_selector (server)|
- Responsive: <=600 column; <=820 label visually hidden, select full width 44px (css:146,210-211).

#### Call Center Personal — filter bar
- ID: comms.center.personal.filters
- Code: workspace.js:292; handlers :69-70; css:145,213
- Chrome: hand-built `.fmcc-filters`; Cluster: filter-bar
| # | item | kind | label | does |
|-|-|-|-|-|
|1|Search calls|search (260 ms)|"Name, number or notes"|centerQuery, reload|
|2|When|select|7/30/90 days, All time|reload|
|3|Direction|select|All/Outgoing/Incoming|reload|
|4|Status|select|All outcomes/Needs outcome|reload|
- No visibility rules. Footer "Load more calls" (`center-more`, cursor). Per row: Details, "Recording & transcript" (**PERM** permissions.recordings, browser calls).
- Responsive: <=820 3-col grid, search spans row.

#### Call Center caller — dial controls bar
- ID: comms.center.call.dial
- Code: workspace.js:304; handlers :85-87,:82; css:145-146,213
- Chrome: hand-built `.fmcc-dial-controls`; Cluster: section-toolbar
| # | item | kind | label | emphasis | does | visibility |
|-|-|-|-|-|-|-|
|1|Lead list|select|All call lists + lists||centerList (re-render)||
|2|Dialing|select|Manual · Call Next / Power dial||centerDialMode||
|3a|Call Next|button||primary|callCenterNext :141 opens phone|manual; disabled if no unseen ready lead or current call not wrapped (require_disposition)|
|3b|Start power dialing|button WIZARD||primary|phone.startDialer({power:true})|power && !dialer.active; disabled w/o lists|
|3c|Pause dialing|button|||pauseDialer|power && active|
|4|New call|button|phone icon|far right (margin-left:auto)|dial/phone.open|always|
- Above it: notice "Browser calling is off" with "Set up texts and calls" (WIZARD guide comms.call_center_setup, :93-101) when !settings.enabled; button **PERM** permissions.manage && FirstMateGuides.
- Responsive: <=600 stacked full width; <=820 2-col grid, 44px buttons.
- Tests: v1/call-center-modes-browser, tests/comms-call-center-phone

#### Call Center caller — card headers
- ID: comms.center.call.cards
- Code: workspace.js:307
- Headers "Next leads" (count), "Current call" (state; body button "Open phone and notes"), "Call scripts" (count). No header buttons. Per row: lead arrow (open-entry), script "Open script"/"Preview" (**PERM** canEditScripts label).

#### Call Center manager — card header toolbars
- ID: comms.center.manager.callers / comms.center.manager.lists
- Code: workspace.js:309-316; supervise :147-153
- Chrome: hand-built `.fmcc-card>header`; Cluster: section-toolbar. Above: 4 stat tiles (not clickable).
|row|item|kind|label|does|visibility|
|-|-|-|-|-|-|
|Callers|Refresh|button rotate-right|"Refresh"|reload|view itself **PERM**|
|Leads and call lists|New list|button plus|"New list"|newList() dialog :425|hidden by updatePhone :242 unless **PERM** permissions.manage or canManageDepartments|
- Per agent row: Listen/Whisper/Barge in/Take over (**PERM** call.supervision.permissions[mode]; take over confirms), Call details. Per list row: View/Hide leads, Add lead, Manage list (**PERM** same hide as New list); per lead: Remove (confirm).

#### Call lists — view toolbar
- ID: comms.lists.toolbar
- Code: workspace.js:256 `toolbar()`, call :332; css:29-37,96; callActions :261
- Chrome: hand-built `.fmcm-toolbar` (h3 + controls); Cluster: section-toolbar
| # | item | kind | label/icon | emphasis | does | visibility |
|-|-|-|-|-|-|-|
|0|title "Call lists"|heading|||||
|1|Department|filter select|||reload|show_selector|
|2|Search contacts|search (240 ms, client filter)|||render|not in project|
|3|New list|button|plus|secondary|newList()|rendered always; hidden **PERM** manage/canManageDepartments (:242)|
|4|Phone status|menu button|headset + dot "Taking calls"/"Not taking calls"|status chip|phoneMenu() :457|not in project|
|5|New call|button|phone|primary|dial|always (project: only when calls ready, icon-only)|
- Phone menu dialog (:457-460) buttons: Open phone; Take/Stop taking incoming calls; Audio devices; Phone setup (nav setup); footer Cancel only.
- Responsive: wraps; css:96 sticks in lists view; <=760 css:33.
- Tests: v1/header-phone-placement-browser, v1/call-center-modes-browser

#### Call lists — list column header and footer
- ID: comms.lists.column.head / .foot
- Code: workspace.js:335-337; css:67-68,100-103,141
|#|item|kind|emphasis|does|visibility|
|-|-|-|-|-|-|
|1|List settings|icon ellipsis|icon-only|editList :426 dialog|**PERM** hidden by :242|
|2|Start list|button WIZARD|primary|openEntry first ready; later "Next contact" chain :512|disabled if none ready|
|3|Auto dial|button WIZARD|secondary|phone.startDialer(list)|disabled if none ready|
|foot|Add contact|button plus||addEntry dialog :432|always|
- Per entry: open/correct-phone, open project. Empty state: "Create a call list" primary (new-list).

#### Follow-ups — view toolbar
- ID: comms.followups.toolbar
- Code: workspace.js:340; filter select :256
| # | item | kind | does | visibility |
|-|-|-|-|-|
|1|Department|select|reload|show_selector|
|2|Search follow-ups|search|client filter|not project|
|3|Everyone / Assigned to me|filter select|route communicationsFilter|always|
|4|Follow-up (plus)|button|newFollowUp dialog :433 (footer Cancel / "Create follow-up")|always|
- No call actions on this view. Per row: Call or Open project, Reschedule (dialog), Complete.

#### History — view toolbar (Communications call history)
- ID: comms.history.toolbar
- Code: workspace.js:346; table :422
| # | item | kind | does | visibility |
|-|-|-|-|-|
|1|Department|select||show_selector|
|2|Search calls|search (server)||not project|
|3|Everyone/Assigned to me/Needs wrap-up|filter select||always|
|4|Phone status|menu chip|phoneMenu|not project|
|5|New call|primary|dial|always|
- Toolbar omitted when "calls not set up" stands alone (project). Footer "Load more calls". Empty `state.error`: "Try again" (:227). Per row: open-call arrow.
- Responsive: table to cards <=600 (css:53).

#### Calls not set up — setup panel (empty-state-actions)
- ID: comms.history.setup
- Code: workspace.js:266-273; communications-ui.js:75
- "Continue setup" (WIZARD guide comms.setup, or comms.call_center_setup in center; :93-101); hidden when status pending or no FirstMateGuides. Tests: tests/comms-project-calls-browser.

#### Project Calls (mention; project tab hosting it is out of scope)
- ID: comms.project.calls
- Code: workspace.js:360-408 (`projectCalls`, `callPane`)
- List column: New call (primary, calls ready), Department select, Everyone/Mine/Needs wrap-up select, contact-type filter button (options.contactTypes, :75). Detail head: Call back (primary), Open in the phone (icon), Close (icon); banner "Add outcome"; Load more calls. `project-call-tray.js`: project Call tray hosting the phone panel ("Show it here" :74).

#### Call scripts — view toolbar
- ID: comms.scripts.toolbar
- Code: workspace.js:349-351; newScript :450, openScript :442
|1|Department|select||show_selector|
|2|New script|button plus, primary|creates draft flow, opens flow editor (WIZARD / editor)|**PERM** canEditScripts (server flows can_edit)|
- Help paragraph below. Card button Edit script/Preview. Empty: "Create a script". Note: no phone-status/New call here. Test: v1/call-flow-script-browser.

#### Communications Settings — tab pills
- ID: comms.settings.tabs
- Code: workspace.js:247,:251,:158; app-chrome.js:143; group settings chat/app.js:1440
- Chrome: AppChrome.settingsTabs (`nav.app-tabs`), inside content (not header)
|1|Back|button|nav(standalone or default)|
|2|Phone setup|tab|nav('setup') -> embedded Settings › Phone Settings (`FirstMateSmsRegistration.mountPhoneSettings`, apps/settings/sms-registration.js:2558)||
|3|App layout|tab|nav('layout') -> AppChrome.settings('communications') form, "Save layout" **PERM** server only||
- Tests: tests/comms-embedded-phone-settings-browser, v1/app-groups-browser

#### Communications Settings — Phone Settings embedded actions
- ID: comms.settings.phone (owned by Settings app)
- Code: sms-registration.js entry :1567-1580 ("Start registration"/"View full application", WIZARD), footer :2380-2402
- Wizard footer: Back / Next / Submit Registration; status step: Refresh Status, Appeal Current Campaign, Create Paid Replacement, Retry submission, Submit campaign; step "Texting program" dialog footer Use standard wording / Done (:2269-2271). Cluster modal-footer.

#### Communications dialog (shared modal frame)
- ID: comms.dialog
- Code: communications-ui.js:53-67; css:46
- Header: title + X. Footer: Cancel, primary submit (label `options.submit`||Save, omitted when no onSubmit). Used by: Create a call list; Call list settings (+ body button "Role access and follow-up rules" -> Settings › Calls); Add contact; Create follow-up; Reschedule; Remove lead; Take over; Your phone; chat Snooze; call dialogs below.

#### Dead rows in workspace.js
- `renderSetup()` :462-499 (old Phone setup page: toolbar "Phone setup" with phone chip/New call, Prepare Telnyx voice, Connect a number, Assign/Disconnect, arrows, sticky savebar "Enable FirstMate phone + Save phone settings", Audio devices, Run call readiness check) is never called; its actions :122-133, bindNumber/assignNumber/disconnectNumber :509-511, saveSettings :500 are unreachable. `.fmcm-head/.fmcm-nav` CSS (css:19-23,62-63,86-89) has no markup.

### Inbox and live chat (`apps/chat/app.js`)

#### Inbox — list tools header
- ID: comms.inbox.listhead
- Code: chat/app.js:1228-1237 `renderShell`, toggle :1260,:1275; css:261-263, communications.css:78-80
- Chrome: hand-built `.fmchat-list-tools`; Cluster: section-toolbar
|1|"Inbox"|title||
|2|Ask AI|toggle button wand; opens Comms AI right column|can('comms.agent') && commsChannelsEnabled()|
|3|live indicator|status|always|

#### Inbox — channel chips
- ID: comms.inbox.channels
- Code: :1219-1226 channelTabs, :1238, click :1254-1259; css:254-255, communications.css:25,81
- Cluster: filter-bar (segmented)
|item|icon|visibility|
|-|-|-|
|All|inbox|always|
|Chats|message|chatChannelEnabled()|
|Email|envelope|comms channels && **PERM** can('comms.email')|
|Texts|comment-sms|channels && **PERM** can('comms.sms')|
|Calls|phone|commsChannelsEnabled()|
- Row only when more than 2 tabs. Route chatChannel; client-side filter.

#### Inbox — status filters
- ID: comms.inbox.filters
- Code: :1239-1241, click :1248-1253; css:149-150, communications.css:25-28,81
- Segmented: Open, Mine, Unclaimed, Snoozed, Closed (labels = capitalised ids, untranslated). Route chatFilter, reload. No rules.
- Responsive: communications.css:28 3-col grid; 600-820 5-col (but :81 later switches to flex wrap).

#### Inbox — email/text thread header
- ID: comms.inbox.thread.comms
- Code: :593-605 `renderCommsThread`, handlers :621-640; css:177-181, communications.css:7
- Chrome: hand-built `.fmchat-thread-head/-actions`; Cluster: section-toolbar
|#|item|does|visibility|
|-|-|-|-|
|1|Assign to me / Unassign|conversation-workflow assign|always|
|2|Resolve / Reopen|workflow|status|
|3|Snooze (clock icon only) / Return to inbox|snooze dialog (datetime) / unsnooze|state|
|4|Call|CustomerPhone.open|projectId|
|5|Open project|open project window|projectId|
- Composer row: voice (voiceMode!=off), Send (:613-614). <=820: "← All conversations" back button (:571-575), head wraps.

#### Inbox — live chat thread header, banner and composer toolbar
- ID: comms.inbox.thread.chat / .banner / .composer
- Code: :785-830 (`renderThreadShell` :761), handlers `wireThread` :836-895
|row|item|does|visibility|
|-|-|-|-|
|head|Claim (hand)|POST claim|open && claiming_mode='claim' && unclaimed|
|head|Release|release|claimed by me|
|head|End chat|close|open|
|banner|Take over (AI)|ai active:false|aiActive|
|banner|Take over (claimed)|claim|claimed by other|
|suggestion|Insert & edit (primary), dismiss X|insert draft|suggestion present|
|composer toolbar|Suggest reply|requestSuggestion|features.suggestions|
|composer toolbar|Polish draft|polishDraft|features.suggestions|
|composer toolbar|Internal note|toggle note mode|always when open|
|composer|voice, Send|startVoice / sendMessage|voice mode|

#### Inbox — Comms AI panel head and context column
- ID: comms.inbox.agent.head ; comms.inbox.context
- Code: :1289-1320 `renderAgentPanel` (head "Comms AI" + close X; composer send); `renderContext` :1150-1180 single "Open project" button.
- Responsive Inbox: <=1180 context column hidden/overlay; <=820 list and thread alternate (css:278-279; communications.css:87-93).
- Tests: tests/composer-simplified-browser, tests/comms-compose-email-browser use fmchat; none found asserting the head/filter rows specifically (v1/app-groups-browser mounts Inbox).
- Unused: `.fmchat-head` CSS (:142-143) with no markup.

### Channels (`apps/channels/app.js`, `channels-ui/channels-ui.js`)

#### Channels — conversation header
- ID: channels.conversation.header
- Code: channels-ui.js:2310-2494 `renderHeader`; kebab :2468-2490; CSS :903-907,972,1195,1213
- Chrome: hand-built `.fm-ch-header` (actions can be re-hosted into `options.headerActionsTarget`)
- Cluster: app-header / section-toolbar. Left: [mobile back (<=760 full mode)], title, topic (hidden compactHeader). Actions (all icon-only .fm-ch-icon-btn 30px):
|#|item/icon|does|visibility|
|-|-|-|-|
|1|More (ellipsis) > Open project; mobile: direct "Open project"|openChannelProject|project channel|
|2|Translate All / Show Originals (language, toggle)|per channel|api.messages.translate|
|3|Conversation notifications (bell)|modal :2514|features.attention|
|4|Search messages (magnifier)|openSearchPrompt|features.search && mode full|
|5|Ask FirstMate for a recap (wand)|assistant|features.ai|
|6|Star (toggle)|sidebar section 'starred'|api.sidebarSections.save|
|7|Pinned messages (thumbtack)|openPinsPanel :5113|features.pins|
|8|Join channel / Leave channel|add/remove member|full, public/private; leave not in #general|
|9|People in channel (n)|members modal :6073|type != project|
|10|Channel settings (gear)|modal :6170|features.channelSettings && **PERM** channel.can_manage, not dm/group/project|
|11|Start or join huddle (headphones) WIZARD|:2727 modal -> call|features.huddles|
- Overflow: mobile full with >1 actions collapses into kebab menu "Conversation actions" with labels. Order fixed in code.
- Tests: v1/project-trays-browser (fm-ch-header); v1/channels-*-browser mount the UI.

#### Channels — view headers (Unreads, Activity, Threads, Later, Search)
- ID: channels.views.header
- Code: renderHeader :2310-2365
- Unreads and Activity: title + "Mark all read" (unreads with undo). Threads, Later, Search: title only.

#### Channels — channel content tabs
- ID: channels.conversation.tabs
- Code: renderTabs :2572-2599; css :908 (moved to `options.tabsTarget` in overlay)
- Cluster: view-switcher. Items from server `state.tabs`, default Messages, Files, To Dos, Pins; Notes inserted 2nd if separate_notes; documents merged into Files. Visibility: features.resources or separate_notes, view channel, not embedded. Hand-built `.fm-ch-tab`.

#### Channels — view toolbars (filters)
- ID: channels.activity.filters / channels.threads.filters / channels.unreads.summary
- Code: activity :5385-5468; threads :5470-5520; unreads :5328-5380; css :1183
|row|items|
|-|-|
|Activity `.fm-ch-view-toolbar` sticky|All, Mentions, Threads, Reactions, Huddles (segmented .fm-ch-filter); Unread toggle; summary text|
|Threads|All threads, Unread; summary|
|Unreads|"n unread messages" summary only; per group header: collapse, title, count, "Mark conversation read"; after mark all: "Undo mark all read" button in list|
- Per thread card "Mark read"; per activity row check icon.

#### Channels — sidebar quick list and section headers
- ID: channels.sidebar.quick / .section
- Code: renderSidebar :2196-2309; sideItem :2122-2195
- Quick: Browse channels (directory modal), Later (features.saved), Edit sections (full && attention; modal :5665), Hidden conversations (n) (if any). Section heads: collapse chevron, title, "+" (Channels: features.channelCreate -> create modal :5721; Direct messages: features.dms -> :5993; custom/starred/projects none). Per row: more menu (Share **PERM** can_manage, Open project, Mute, Open in split view, Mark as read), Hide.
- Tests: v1/channels-sidebar-unread-browser; guided tour hooks data-ch-section.

#### Channels — thread / pins panel head
- ID: channels.panel.head
- Code: renderPanel :5128-5172; css :1106. "Thread" or "Pinned" + close X.

#### Channels — composer action row (mention)
- ID: channels.composer
- Code: renderComposer :4673-4800, format bar ~:714-790, simplifyComposer :1339
- Format bar (richMessages: bold, italic, strike, lists etc.); row: audience chips (Office/Crew/Sales), tag chips, mention, emoji, GIF, attach, audio note, dictate, video clip, screen clip (extra recording ones behind "more"), then Send (primary) + Schedule (richMessages). Phone: collapsed into simplified menu. Thread composer :5185 similar subset. Tests: tests/composer-simplified-browser, v1/channels-enter-send-browser.
- Per message hover toolbar :4263-4340: react, reply in thread, mute thread, save, remind, forward, copy link, copy text, To Do, unread, pin, edit (can_edit), delete (can_delete); overflow "more" + context menu.

#### Channels — huddle (call) controls
- ID: channels.huddle.actions
- Code: renderHuddle :3630; actions :3714-3800; call window CSS :1208-1260
- Cluster: editor-toolbar (call bar). Order: Mic, Camera, Share screen, React, Invite, Participants, Settings, Stop/Resume recording (features.recording && **PERM** isHuddleAdmin && recording_mode!=off), Leave/End (danger; label End if admin). Each has small caption. Settings modal :3413 has tab strip `.fm-ch-call-settings-tabs` (Audio etc.). Responsive: container 560px/340px hide captions.

#### Channels — modal frame
- ID: channels.modal
- Code: showModal :1451-1500; css :1158-1159. Header title + X; footer buttons array (primary flag); empty footer hidden. Footers: Notifications Save; Huddle Cancel/Start or join; Invite Cancel/Send invitations; Record Cancel/Share screen; Schedule send; Sidebar sections Delete section/Save section; Create channel Create; Reminder Save reminder; Forward Cancel/Forward; To Do Create To Do; New DM Start conversation; Members Done; Table Download TSV/Save table; Link Cancel; Search Search. Also Browse channels, Quick switcher, Share a resource, Channel settings (#6170).

#### Channels app — settings page header
- ID: channels.settings.header
- Code: apps/channels/app.js:82-124 `openSettings` (inline style)
- Chrome: hand-built; Cluster: app-header. "Back to Channels" button + h2 "Channels settings"; body mounts portal.company_settings tab 'channels'. **PERM** manage_company_settings || manage_channels (:78-80).

#### Channels app — conversation overlay window head
- ID: channels.overlay.header
- Code: channels/app.js:271-340 ensureOverlayDom; css :241-255
- Window-manager window: title (icon + channel), tabs slot, floating subhead carrying the re-hosted header actions (pill buttons). Window controls from window-manager. Shared-channel reader has back arrow header (channels-ui.js ~:1700).

`apps/calls/app.js` is a 4-line retired stub (no UI). `calls-runtime/` is LiveKit only. `communications-templates/` is token rendering only (no UI); no email-template editor UI exists in the paths assigned. `phone-features/` draws no button rows.

### Phone (calling runtime, workspace, tray)

#### Phone workspace — header and tabs
- ID: comms.phoneModal.header
- Code: comms/phone-modal.js:9 tabs, :27-61 `ensure`, selectTab :80; css :35-49
- Chrome: hand-built + FirstMateWindowShell.trayWindow tabs; window controls from window-manager; Cluster: modal-header + view-switcher
- Header "Phone" identity. Tabs: Text, Call, Script, Voicemail, History (icons; unread badges on call/text/voicemail :69-71). No visibility rules (unlike tray). <=760 icons hidden, tabs equal width. Tests: v1/phone-modal-browser, tests/comms-phone-modal-loading.

#### Phone workspace — list pane headers/filters
- ID: comms.phoneModal.list.{text,recent,history,voicemail,newtext}
- Code: :115 text, :146-150 new text, :158 recent, :175 history, :222 voicemail
|tab|row|
|-|-|
|Text|"Messages" + New text button; search; foot "Load more conversations"; Script-tab list rows open script read-only (:103)|
|New text|"New text" + back; recipient picker (footer count + Continue; communications-ui.js:149-166)|
|Call|"Recent calls"; search; foot "View all call history" (-> History)|
|History|"Call history" + Refresh icon; search; selects Direction/State/Outcome; "Assigned to me" checkbox; From/Through dates; foot "n of m calls" + Load more|
|Voicemail|"Voicemail" + Refresh; folder select Inbox/Unread/Archived|

#### Phone workspace — detail head and action rows
- ID: comms.phoneModal.detail.{thread,call,voicemail}
- Code: renderConversation :140, renderNewText :153, renderHistoryDetail :206-221, renderVoicemailDetail :240-252
|row|items (order)|visibility|
|-|-|-|
|thread|Call (icon), Refresh, sender line select "Text using" or group line label|Call disabled for group/bulk|
|new text|Edit recipients, sender select||
|call head|Dialer toggle, Call (primary), Text, Open in dialer (icon)|disabled w/o number; text needs project|
|call body row|Copy number, Contact, Project; later Copy transcript, AI notes; per recording Delete|contact_id/project_id; AI notes **PERM** permissions.analysis_read; Delete **PERM** status.permissions.manage|
|voicemail head|Call back, Text (icons)|text needs project|
|voicemail actions|Copy transcript, Mark unread, Archive/Restore, Call record, Contact|state|
- Call pane: close dialer X; compact mini bar Mute / Hold/Resume / End (:64-66).

#### Active call panel (shared by workspace, tray, project tray)
- ID: comms.callPanel.{header,controls,footer}
- Code: comms/calling-runtime.js:217-278 `render` (clicks `data-phone`, action fn from :342, dialog branches :460-500); css communications.css (.fmcp)
- Cluster: modal-header / editor-toolbar / modal-footer
|row|items|visibility|
|-|-|-|
|header|avatar, name/number/state; Minimize/Expand; Close|tray hides header (tray css :24); project tray hides minimize, and close while live|
|top|New call|ended/external and saved or disposition not required|
|dialer strip :54|Pause / Resume automatic dialing|dialer.listId|
|supervision :98-103|Live listen, Whisper, Barge, Take over (confirm), Leave supervision|**PERM** supervision.permissions[mode]; not own call|
|controls (in order)|Answer(primary)/Decline; guest: Mute, Leave call; consultation: Leave consultation; active: Mute, Hold/Resume, Keypad (dialog), Add person (WIZARD dialog), Transfer (WIZARD), Leave call(conference), End call/End for everyone (danger); then Project, Schedule, Message (project) or Link project; Record with consent/Pause/Resume, Stop recording|call state; observer/guest disabled :264; record **PERM** callPermission('record') hidden :265|
|pre-call|Run checks (primary), Start call / Start call notes (primary)|deviceCheck; mode|
|script picker :188|Start script|flows exist|
|analysis :110-115|Generate notes, View saved notes|**PERM** analyze / analysis_read|
|footer|Skip for now; Save outcome (primary); Next contact (primary); Recording & transcript|entry; require_disposition; saved; artifacts **PERM** recordings :266|
- Dialogs: Link project :384; Transfer / Transfer in progress (Return to customer / Complete transfer) :391-403; Add person (Call and add) :410; Keypad :438; Recording permission ("Caller agreed — start recording") :446; Take over :478; Call readiness check :588 (footer Hide check/Close); Audio devices :652.
- Tests: v1/customer-call-workspace-browser, v1/call-assistance-browser, v1/call-flow-script-browser, v1/phone-connection-browser, v1/phone-idle-disconnect-browser, v1/customer-call-default-browser

#### Phone tray — header
- ID: comms.phoneTray.header
- Code: comms/phone-tray.js:62-80 attach; compact controls in `update` :221-232; css :23-52
|#|item|visibility|
|1|title identity (click restores)||
|2|compact: audio level canvas, Mute, Hold/Resume, End|active own call, shown when minimized|
|3|Move freely (floating)|hidden on mobile|
|4|window controls (place/minimize/close)|window manager|
|5|Open phone workspace (window-maximize)|hidden on mobile|

#### Phone tray — tabs and tab toolbars
- ID: comms.phoneTray.tabs ; .text ; .contacts ; .voicemail ; .dialer
- Code: :73 tabs, visibility :82-91 `syncTabs`, selectTab :122-135, voicemail :166-191, audioTools :210
- Tabs: Call, Text, Voicemail, Contacts. Visibility: calls = settings.enabled, texts = Portal.can('comms.sms') **PERM**; unset tab hidden unless **PERM** canSetUp (permissions.manage), then selecting it launches WIZARD comms.call_center_setup.
- Text: line picker "Text using"; "Messages" + New text; thread head back + Refresh / Edit recipients; composer (attach, emoji, send).
- Contacts: search + Tag select. Voicemail: head + folder select; detail Back, Call, Text, Mark unread, Archive.
- Call: line picker; "Test audio" headphones menu (Record, Tone); "Call from this device"; readiness card Run check / Not now (:262-268); recent calls list; compact mini bar Mute/Hold/End.
- Tests: v1/phone-tray-browser, v1/phone-group-text-browser, v1/project-call-tray-browser

## Part 2: Financials (`apps/financials/app.js`; CSS injected :146-300)

Group :1529-1534: Profitability(projects, short Profit), Cash flow, Payouts, Receipts (available: platform money flag), Disputes (available: **PERM/cap** money.merchant_processing). Listeners rebound on every render in `bind()` :1252-1330 (data-fn-*); view switch :1048.

#### Financials — desktop header
- ID: financials.main.header
- Code: headerHtml :800-808; dateControlsHtml :725-732; filterButtonHtml :757-761; css :185-194,219
- Chrome: AppChrome.header (tabs = date controls + text pill tabs; actions); filter panel spliced in by string replace of `</header>` :807
- Cluster: app-header + view-switcher + section-toolbar
|#|item|kind|emphasis|does|visibility|
|-|-|-|-|-|-|
|1|Previous / Today / Next|segmented `.fn-seg`|icon-only arrows|shift anchor, route financialDate|DATED_VIEWS (profitability, cash flow)|
|2|Day/Week/Month|segmented|active tinted|setGrain|dated|
|3|views|tabs (AppChrome.tabs, no strip)||switchView|not standalone; member rules|
|4|Filters (funnel + count)|toggle button|highlighted when on|open panel|view has VIEW_FILTERS (projects, cashflow, receipts)|
|5|Settings gear|button|icon-only, far right|openSettings(true) :1245|always (no permission check)|
- Title "Financials" or view title; subtitle = date range.
- Responsive: <=800 whole header swapped for phone variant (matchMedia :142); css :219-222 (900/720 content).
- Tests: tests/financials-navigation, v1/financial-ui-contract, v1/app-groups-browser

#### Financials — phone header and period bar
- ID: financials.main.phoneheader / .phonebar
- Code: phoneHeaderHtml :780-798; css :225-245
- Chrome: AppChrome.header(strip) + hand-built `.fn-pbar`
- Strip: views + Settings (gear, extra tab; data-fn-settings). Bar: Previous, label, Today (only off current period), Next, grain select; receipts: search pill (opens filters); else Filters icon; standalone: settings icon. Header hidden if no strip.
- Tests: tests/financials-phone

#### Financials — filter panel and active-filter chips
- ID: financials.main.filterpanel / .chips
- Code: :763-778, FILTER_FIELDS :62-76; handlers :1254-1285
|view|fields|
|-|-|
|projects|Search, Projects status, Schedule, Projected profit|
|cashflow|Search, Projects status, Schedule, Payroll include/exclude|
|receipts|Search, Review, Uploaded by|
- Footer: Clear filters, Done (primary). Chips row "Filtered by": removable chips + Clear all. Persisted in localStorage.

#### Financials — metric tiles (profitability, cash flow, receipts)
- ID: financials.*.metrics
- Code: metricHtml :715-723; profitability :836-841; cashflow :1104-1110; receipts :968-972
- Display only, except Receipts' 4 tiles which are filter buttons (Needs review, Reviewed, No project, All).

#### Financials — section card headers and footers
- ID: financials.views.cards
- Code: profitability :843-876, cashflow :1094-1117, payouts :925-933, receipts :973-996
- Heads carry title, info tooltip, count only (no buttons): Active project profitability; Revenue by cycle; Transactions; Forecast cash position (legend in head, not clickable); Payments to confirm; Recently confirmed; Receipts.
- Footers: "Load more projects" (hasMore), cash flow "Load more". Per row: open project, Mark cleared/Unclear (payouts), Review/Open receipt.
- State screen: "Try again" (:701). Empty-group screen (:1120): header with "App layout" button -> AppChrome dialog (only data-app-layout-open in these apps).

#### Financials — settings modal
- ID: financials.settings.modal
- Code: :1013-1025; handlers :1286-1310; css :213-216,297
- Header title + X. Body: two inputs; "Open" button to Settings › Money. Footer: Cancel, Save (primary). Values saved to localStorage per browser. Tests: tests/financials-navigation, v1/financial-ui-contract.

#### Financials Payouts — widget card header (`payments-widgets/payments-widgets.js`)
- ID: financials.payouts.filters
- Code: :283-300; clicks :370; css :99-100,191
- Title + info; status chips (All + statuses present, with counts). Widget shown only with merchant processing (:929). Payout detail modal head: badge + close; retry on error. Per row: project, invoice links.

#### Financials Disputes — list header, sync bar, detail
- ID: financials.disputes.{filters,sync,detail,response,staff}
- Code: :603-619 list; :796 detail; :755-784 actions; handlers :955-1000
|row|items|visibility|
|-|-|-|
|chips|Needs response, Open, Closed, All, FirstMate filing|queue **PERM** state.staff|
|sync bar|sync note, Refresh|always|
|detail top|All disputes (back), amount, badge||
|response footer|status text, Save draft, Submit response / Send to FirstMate (primary) WIZARD-like; Change response; Attach files|**PERM** can_respond (note otherwise)|
|staff|Copy response, Mark filed (primary), Send back|staffView|
- Tests: tests/payments-widgets-browser

## Part 3: Payroll (`apps/payroll/app.js`, `my-pay.js`, `apps/settings/payroll.js`)

Permissions: every button goes through `button(id,context,...)` :326 and `allows()` :151 against the ACTIONS table :115-150 (**PERM**, button omitted when not allowed). UI kit classes `pp-*` (People payroll kit: select, menu, form, confirm, summary) and entity modal `FirstMatePeople.entityModal`. Delegated click `onClick` :1433-1640.
Tests: v1/payroll-app-browser, payroll-bills-templates-browser, payroll-report-templates-browser, payroll-pay-rules-browser, payroll-split-rules-browser, payroll-settings-browser, payroll-widgets-browser, app-groups-browser, tests/app-chrome-subtabs.

#### Payroll — app header
- ID: payroll.tab.header
- Code: :1645-1668 `createTab`; VIEWS :160-170; group :1711
- Chrome: AppChrome.header with `tabs` (text pills, no strip, no icons, no actions)
- Cluster: app-header + view-switcher
|#|tab|needs (**PERM**)|
|1|Pay runs|view.runs (payroll_app+manage_payroll)|
|2|Review|view.review|
|3|Timesheets|view.timesheets (manage_payroll or time_clock)|
|4|Earnings|view.payees|
|5|History|view.history|
|6|Reports (id exports)|view.reports|
|7|Approvals|view.approvals (manage or named approver; fetched async :1680)|
|8|My pay|view.mine (self_service)|
|9|Settings|view.settings; last|
- Standalone member: no header at all. Responsive: only app-chrome (pills scroll <=800). No app-layout control anywhere in Payroll.

#### Payroll Pay runs — stat tiles and card toolbars
- ID: payroll.upcoming.stats / .runs.actions / .bills.actions
- Code: upcomingView :508-558, billsCard :559-582, card() :313
- Chrome: hand-built `.fmp-card>header .fmp-card-actions`; Cluster: section-toolbar
|row|item|emphasis|does|visibility **PERM**|
|-|-|-|-|-|
|stats|"Needs review" tile is a button (data-go review); others static|warn tone|navigate|view.review|
|Upcoming pay runs|Refresh earnings|secondary|pay.refreshEarnings|earnings.refresh|
|Upcoming pay runs|Record a payment|secondary|recordOffCycle :1404 form|offcycle.record|
|Bills waiting|Show payments in pay runs|secondary|bills.reconcile|bills.reconcile + stuck bills; card needs bills.view|
- Table rows open the pay-run modal (WIZARD).
- Responsive (container, .fmp): @container 640px :272-292: card actions full width; tables stack.

#### Payroll Review — card actions
- ID: payroll.review.cards
- Code: reviewView :1002-1033
|card|header action|row actions|
|Could not be worked out|Refresh earnings (earnings.refresh)|why link|
|Corrections held|none|Accept, Decline (note form)|
|Back pay off-cycle|none|Record as paid|
|Paid outside a pay run|Record a payment (offcycle.record)|Remove|
|Work orders finalized; Reimbursements waiting|none|none|

#### Payroll Timesheets — filter bar and card action
- ID: payroll.timesheets.filterbar / .card
- Code: timesheetsView :1035-1071 (`.fmp-bar` :1060); css :183-188,285-288
|#|item|kind|visibility|
|1|Needs approval / Approved / Rejected / On the clock / All (counts)|segmented pp-seg|always|
|2|From|date|reload|
|3|To|date|reload|
|4|Search people or projects|search|**PERM** timesheets.all|
|5|Branch|select|multiple branches && timesheets.all|
|card|Approve all n shown|button check-double (bulk action)|**PERM** timesheets.approve && status=pending && closed shifts|
- Per row: Approve, Fix (form), Reject (note form).

#### Payroll Earnings — filter bar
- ID: payroll.payees.filterbar
- Code: payeesView :1073-1107 (:1099)
- Search people; Branch select (multi-branch); spacer; Show projected (right; **PERM** earnings.projected, until loaded). Rows open Why modal.

#### Payroll History — filter bar
- ID: payroll.history.filterbar
- Code: historyView :1109-1117. Branch select only. Rows open pay-run modal.

#### Payroll Reports — date bar and card actions
- ID: payroll.reports.datebar / .own
- Code: reportsView :1330-1347
- Bar: From, To. "Your reports" card: Make your own report (menu of built-ins -> editor modal WIZARD; **PERM** templates.edit). Per row: format download buttons (reports.generate), ellipsis menu (Duplicate, Change, Remove). Prepared files: Download links. Note the Your reports button checks `editable`, row menu uses kit menu.

#### Payroll Approvals — card actions
- ID: payroll.approvals.card
- Code: approvalsView :1349-1362. Per run card header: Reject, Approve (primary) or "You approved/rejected" pill; **PERM** runs.decide.

#### Payroll — pay run modal: summary, tabs, steps action bar
- ID: payroll.run.modal.tabs / .steps
- Code: openRun :584-630; stepsHtml :670-709; runAction ~:784
- Chrome: FirstMatePeople.entityModal (footer:false, actions: none); Cluster: modal-header, view-switcher, section-toolbar
- Tabs: People; Copy out (**PERM** runs.export); Approval.
- Steps bar `.fmp-steps-actions` (top of People) by status (**PERM** per ACTIONS):
|status|buttons (primary first listed *)|
|none|Draft pay run* (runs.draft)|
|draft, approval off|Mark entered, Mark all paid*, Ask someone to approve(quiet), Void(quiet)|
|draft|Approve*, Ask someone to approve, Void(quiet)|
|pending|Approve*, Reject (only if named; runs.decide), Reopen(quiet)|
|rejected|Reopen to fix*, Void|
|approved|Mark entered, Mark all paid*|
|run|Mark payroll paid / Mark all paid*|
|partial|Mark the rest paid*|
|bills, paid, void|none|
- Per person: Mark paid (runs.done), why link.

#### Payroll — Copy out files and template editor toolbar
- ID: payroll.run.copyout ; payroll.template.editor.top
- Code: drawExport :716-733; templateEditor :1127; drawEditor :1158-1195; menus :1284-1308; openReportEditor :1309-1328
- Copy out: per file format download buttons + ellipsis menu (templates.edit); footer "Make your own file" (quiet).
- Editor top `.fmp-tpl-top` (editor-toolbar): back (Files/Reports, quiet), title, spacer, Save (primary). Body: choice toggles (who's in file, kinds), selects; columns up/down/remove icons, "Add a column".

#### Payroll — Why modal
- ID: payroll.why.modal.tabs
- Code: openWhy :849-1000
- Tabs: Paid by, Worked out, Divided (group or user), Ledger, Projected (**PERM** earnings.projected), Payments. Summary facts; no header actions. Opened only with earnings.why. Route payrollWhy.

#### My pay
- ID: payroll.mine.view
- Code: my-pay.js `mount`/render; used by Payroll My pay, portal.crew_payouts, project.crew_payouts, portal.sales_earnings
- No toolbar, no buttons at all (optional h1 title, stat tiles, cards with title+count). Container 640px stack.

#### Payroll Settings — section nav
- ID: payroll.settings.nav
- Code: settings/payroll.js sectionNavMarkup :1496; mounted by app.js:1364 `mountSettings` (embedded:true) and by Settings app; css :126-134
- Chrome: hand-built `.pycfg-nav`; view-switcher: "Pay schedules" | "Pay plans and rules". Route-synced.

#### Payroll Settings — page header (standalone only)
- ID: payroll.settings.header
- Code: headerMarkup :1466. "Back to payroll" (if onBack), Refresh. Returns '' when embedded, so never shown inside Payroll.

#### Payroll Settings — schedules bar, approval toggle, editor footers
- ID: payroll.settings.schedules.bar / .approval / .schedule.footer / .when.footer
- Code: scheduleBarMarkup :1412; approvalMarkup :1406; scheduleEditorMarkup :489-512; whenPanelMarkup :1426-1456; bind :1832
|row|items|
|bar|"Pay schedules" + New schedule (primary); horizontal schedule choice buttons|
|toggle|"Pay runs need approval" checkbox|
|schedule footer|status; Cancel (new) or Archive (danger); Create schedule / Save changes (primary)|
|When people are paid footer|Save (primary)|
|empty/error|Create pay schedule; Try again|
- Cadence chip pickers (:356-373): Frequency/weekday/day/month chips, Add buttons.
- No client permission checks in this file's rows (server decides).

#### Payroll Settings — pay plans/rules/splits toolbars, card actions, editors
- ID: payroll.settings.pay.{plans,rules,splits}.toolbar ; .card ; .editor.head ; .editor.footer
- Code: paySectionMarkup :1508-1522; bindPay :1629; payCardActions :924-927; planEditorMarkup :966-1002; split :1189-1200; rule :1246-1263; previewBoxMarkup :607
|row|items|
|section toolbar `.pycfg-toolbar`|New plan / New rule / New split rule (primary, one each)|
|card actions|Archive (danger), Duplicate (rules/splits), Edit / Edit and restore (primary)|
|editor head|back "Plans and rules"|
|editor block heads|Add input, Add parameter (rule and split)|
|preview box|Preview what this changes|
|editor footer|status, Cancel, Create plan/rule/split rule or Save as a version (primary)|
- Responsive: viewport media 980px, 660px (:132-134).

## Flow candidates
|button|row|line|steps|
|Set up texts and calls / Continue setup|comms.center.call.dial, comms.history.setup, phone tray unset tab, first new call|workspace.js:93-101; phone-tray.js:92-95|guided setup comms.setup / comms.call_center_setup|
|Start registration / View full application|comms.settings.phone|sms-registration.js:1576|SMS 10DLC multi-step wizard, submit|
|Start list|comms.lists.column.head|workspace.js:335,:107,:512|open entry, call, outcome, Next contact loop|
|Auto dial / Start power dialing|column head / dial bar|workspace.js:106,:86; calling-runtime startDialer|queue lock, dial, wrap up, countdown, next|
|Call Next / New call|dial bar, toolbars|:85,:82|readiness check, start, script, outcome|
|New script|comms.scripts.toolbar|:450|create draft flow, flow editor, publish|
|Take over|manager row/call panel|:147; calling-runtime:478|confirm, join, handoff|
|Transfer|call panel|calling-runtime:391|pick teammate and mode, consult, complete/return|
|Add person|call panel|:410|teammate or phone, Call and add|
|Record with consent|call panel|:446|disclosure, confirm, record|
|Run check|dialer/pre-call|:588|5-step readiness check|
|New text|inbox of phone modal/tray|phone-modal.js:146|pick recipients, compose, send|
|Start or join huddle|channels header|channels-ui.js:2727|options modal, join call|
|Screen clip / Record|composer|channels-ui.js:3818|share, record, review, attach|
|Schedule message|composer|channels-ui.js:5012|pick time, send|
|Submit response|disputes response|payments-widgets.js:759|decision, summary, files, save, submit to FirstMate, staff file|
|Draft pay run (+ steps)|payroll.run.modal.steps|payroll/app.js:690-707, :784|draft, approve/ask, copy out, entered, paid|
|Make your own file / report|copy out, reports|:732, :1343, :1309|pick base, edit columns, preview, save|
|Record a payment|upcoming/review|:1404|form|
|New plan/rule/split rule|payroll settings|settings/payroll.js:1517|editor, preview, save version|

## App notes
- Communications workspace: L. Header and strips rebuilt as strings; one delegated click handler keyed by data-action/data-view; permission hiding applied after render (:242, :493-498); two strips (group + center) tied to tests by classes and data attributes.
- Inbox/live chat: M. Shell rendered once, listeners bound per element after innerHTML; thread heads re-rendered wholesale; CSS split between app.js and communications.css overrides.
- Channels: XL. All imperative DOM in a 6455-line library used full, overlay, embedded, list modes; header actions built by `addAction`, mobile kebab clones them by title; external target re-hosting; huddle controls rebuilt each render.
- Phone (modal/tray/call panel): XL. Minified one-line markup, window-manager tabs, buttons disabled/hidden by post-render selector passes, shared panel moved between three hosts, ~12 browser tests.
- Financials: S/M. One header function (two variants), data-fn-* rebound each render; filter panel spliced into header string; tests pin classes (fn-seg, fn-pbar).
- Payments widgets: S. Two chip rows and detail actions, delegated.
- Payroll: M. `button(id)` + ACTIONS table already declarative and permission-aware (best seed for slots); header is plain AppChrome; run steps bar is a status->buttons table.
- Payroll settings: M. Long string templates, bind() per render, own pycfg button styles, mounted in two hosts.

## Surprises
- Four tab systems here: AppChrome strip (Comms, Financials phone), AppChrome text pills (Financials desktop, Payroll, settingsTabs), hand-built (fm-ch-tab, fmchat chips, pycfg-nav, pp-seg), window-manager tray tabs (phone), plus entityModal tabs.
- Same Financials group renders pills on desktop and icon strip on phone; Payroll group has no icons/shorts, so it can't use the strip as declared.
- docs/architecture/app-groups-and-headers.md says standalone Payroll/Payroll Settings offer a layout control and New Call/Off-cycle run sit in headers; code has no Payroll layout control, no Off-cycle button, and New call is in view toolbars. App layout is reachable only from Communications Settings and the Financials empty state.
- Communications settingsTabs offers App layout to everyone; only the server enforces manage_company_settings. Financials Settings gear likewise ungated (values are localStorage only).
- Dead code: workspace.js renderSetup and its actions; .fmcm-head/.fmcm-nav and .fmchat-head CSS.
- "Settings" strip tab uses different attribute per app (data-view; data-fn-settings opens a modal, not a view).
- Phone features exist twice: phone-modal.js and phone-tray.js each implement text threads, voicemail (different action sets: tray lacks Copy transcript/Call record/Contact) and contact picking; workspace.js has a third call-detail pane for projects.
- Permission hiding is mixed: omitted at render (payroll), `hidden` set afterwards (comms lists), disabled with title, or server-only.
- Buttons styled by at least seven systems: app-chrome, .fmcm, .fmchat-btn, .fm-ch-btn/icon-btn, .fn-btn, .pmw-btn, .pp-btn, .pycfg-btn, .cs-btn (embedded phone settings).
- Untranslated hard-coded labels throughout (inbox filters, Call Center, Channels view filters, phone modal).


---

# Appendix E: Settings and People

## Inventory E: Settings app (portal.company_settings), apps/settings/*, apps/people/*

Paths are under `public/libraries/`. `co` = `apps/settings/company.js`, `set/` = `apps/settings/`, `pp/` = `apps/people/`. Line numbers are approximate to the markup line.
No file in `apps/settings` or `apps/people` calls AppChrome or uses `data-app-header` / `data-app-tab-row`. Every row below is hand-built, or built by one of the local systems in part 1.

### 0. Settings subpages (declared once: `co:1398-1431` settingsSections; all gates `co:1339-1392`)

Route: `?tab=company_settings&sub=<id>&settingsView=&settingsEntity=` (+ `workflow`, `workflow_step`, `scopeTemplateView`, `terminology*`). **PERM**: canCompany = `manage_company_settings`.

| sub id | title | gate | settingsView values | renderer |
|---|---|---|---|---|
| my_settings | My Settings | (platform.my_settings && firstmeasure.report_localization) or platform.left_column_settings or apps.channels | - | co:10260 renderMySettings |
| notifications | Notifications | apps.notifications | internal tabs, not routed | co:9925 |
| company | Company | **PERM** canCompany | - | co:11073 markup, 11509 renderCompany |
| money | Money | **PERM** canCompany && platform.money | payments, payouts, disputes, accounts, manage (payouts/disputes only if moneyWidgetsAvailable) | co:5390 |
| calls | Call Lists | **PERM** canCompany && calls.app | entity call-list:<key> | set/crm.js fixedView calls (co:10383) |
| contacts | Contacts | **PERM** canCompany && platform.contacts && app placement=settings | import, history, tags, preferences | set/contacts.js |
| connections | Connections | **PERM** canCompany && platform.connections | - | set/connections.js (co:9854) |
| feedback | Feedback | **PERM** canCompany && apps.feedback | tabs delivery/workflow/responses | set/feedback.js |
| equipment | Equipment | hard-coded false (co:1355) | - | set/equipment.js (reached only from Equipment app) |
| live_chat | Live Chat | **PERM** canCompany && apps.live_chat | widget/hours/routing/team/ai | set/live_chat.js |
| comms | Communications | **PERM** canCompany && apps.comms | general/templates | set/comms.js |
| assistant | AI Agents | **PERM** apps.assistant && (canCompany/use_assistant/view_projects/manage_projects) | - | co:10612 |
| channels | Channels | **PERM** (canCompany or manage_channels) && apps.channels && placement | - | set/channels.js |
| feed | Feed | **PERM** manage_feed && platform.photos_feed | - | set/feed.js |
| people | People | **PERM** canCompany or manage_company_users or manage_company_user_permissions | home, users, groups, departments, subcontractors | pp/people-settings.js |
| payroll | Payroll | **PERM** (canCompany or manage_payroll) && apps.payroll && placement | - | co:10923 (link only) |
| reports | Reports | **PERM** manage_report_settings && apps.firstmeasure | internal report/defaults (defaults needs platform.materials) | co:11122, 11570 |
| documents | Documents | **PERM** canCompany && platform.project_docs && placement | - | co:6823 |
| configuration | Configuration | **PERM** canCompany && platform.configuration | custom_fields, terminology, projects, celebrations, insights, apps | co:10428 |
| scheduling | Scheduling | **PERM** canCompany && platform.scheduling && placement | - | co:7191 |
| project_scopes (nested under configuration) | Project Scopes | **PERM** canCompany && platform.expanded_access && apps.projects | advanced, add, create, editor + scopeTemplateView | co:8058 |
| storage | Storage | allowed:false; redirects to billing/storage (co:1440,1449) | - | co:7972 |
| sms | Phone Settings | apps.comms or **PERM** canCompany && (platform.sms_settings or billing configured) | phone tabs; workflow 10dlc | set/sms-registration.js, set/phone.js |
| domains | Domains & Hosting | **PERM** canCompany && apps.web_editor && web_editor.custom_domains | - | set/domains.js |
| app_flags | Developer Settings | **PERM** canCompany && appFlags test_admin | features, manage_apps, app_locations, presets, permissions | co:9166 |
| pricebook | Pricebook | **PERM** canCompany && platform.pricebook | editor, generate, suppliers | co:4149 |
| materials | Material calculations | FirstMateMaterialsSettings.sections({surface:'settings'}) non-empty | sub-tabs | materials/settings.js mountInline (other agent) |
| forms | Forms and Leads | **PERM** canCompany && (lead form flags or inbound email) | forms/email | co:10934, set/forms.js |
| billing | Billing | **PERM** manage_billing && apps.billing, or platform billing && view/manage_platform_billing | overview, storage | co:3808, 12291, set/platform-billing.js |
| app_download | App download | mobile.app_download | - | phone-features/app-download.js |
| offline | Offline | PlatformOfflineUI.mountSettings exists | - | platform-offline/offline-ui.js:1372 |

Legacy aliases rewritten: lead_import, platform_billing, storage, crm, custom_fields, terminology, automations, scope_templates, scope_flags, call_workflows, users, crews, proposals, payments (co:1438-1519).
Embedded mode (`params.embedded && settingsTab`, co:1312-1324, CSS 1873): hides title + sidebar, never writes the page route (used in windows over Scheduling / Crew settings). Materials settings, Contacts settings, Equipment settings, CRM settings, Domains also mount inside other apps (contacts/app.js, equipment/app.js, web-editor/app.js).

### 1. Shared patterns and existing declarative systems

#### P1. Settings shell: title + sidebar + search
- ID: settings.shell.nav
- Code: `co:3743-3767` markup; setSubTab `co:~9862-9917`; search `co:3905-4001`; CSS `co:1591-1618, 1871-1905`
- Chrome: hand-built. Cluster: app-header + view-switcher (vertical tabs)
- Items:

| # | item | kind | label/icon | emphasis | group | does | visibility |
|---|---|---|---|---|---|---|---|
| 1 | section title | text | active section title (terminology key) | - | top left | follows active section/parent | hidden when embedded |
| 2 | settings search | search + listbox popover | "Search settings" | - | sidebar top | FirstMateSettingsSearch (set/search.js), ids/limit 40, arrows/Enter | hidden when embedded |
| 3 | clear | button | fa-xmark | icon-only | in search | clears | .has-value |
| 4 | category tabs | view-switcher | one per allowed non-child section (icon+title), ids `csTab*` | active state | sidebar | setSubTab(id) | table above |
- Order: array order in settingsSections; child sections (parent) get no sidebar button.
- Responsive: >=1101 fixed-height shell (1874-1885); <=1100 tabs become a horizontal scroller, red underline (1893-1905); <=380 smaller tabs (3724).
- Tests: settings-layout-contract, settings-search-contract / -dropdown-browser / -engine-browser / -ranking / -grouping-browser, settings-launcher-access-browser, settings-pane-visibility-browser, tests/settings-embedded-tabs.

#### P2. Sub-tab hoisting (subtabs slot)
- ID: settings.shell.subtabs
- Code: `co:4002-4053` syncSettingsSubtabs; slot `co:3763`; one pill style for all `co:1886-1889`
- Selector list: `.fm-settings-subtabs,.crm-subtabs,.cti-subtabs,.fb-subtabs,.lc-subtabs,.fmcos-tabs,.cu-subnav,.wf-subtabs,.cs-pb-tabs,.li-subtabs,.cap-views`. A MutationObserver clones the first matching row (>1 button) of the active pane into the top-right slot, hides the source (`data-settings-subtabs-source`), proxy clicks call the source button by index. Child sections borrow Configuration's row.
- Not in the list, so stay inside the pane: `.rp-subtabs`, `.scope-editor-nav`, `.nc-tabs`, `.ph-nav`, `.ic-tabs`, `.il-mobile-nav`, `.dm-*`, `.pycfg-nav`, `.sup-tabs`, `.au-board-tabs`.
- Consequence: everything in a matched row moves, e.g. pricebook "Reset to global".
- Tests: settings-layout-contract, people-settings-browser, forms-browser.

#### P3. FirstMateSettingsPages (settings-pages/firstmate-settings-pages.js)
- `registerPage({id,title,subtitle,icon,wide,render})`, `mount(root,id,{orgId,branchId,embedded,chrome})` (:55,:152). registerPage has no real caller (only a smoke stub).
- `subTabs({id,active,ariaLabel,items:[{id,label,icon,badge}]})` + `bindSubTabs(root,id,fn)` (:97-130). Users: Money (co:5502), People (pp/people-settings.js:88). Billing, Configuration, Forms editor reuse only the CSS classes.
- `installAutosave(root)` (:183-380), installed on the whole shell (co:3768): hides (display:none) any button whose label starts with "Save"/"Apply" and clicks it itself on field change; hides a whole `[data-fb-savebar]/.fb-savebar/[data-settings-savebar]`. Exempt: inside `data-settings-autosave="off"`, labels matching "and add card|new version|^add card|^create". Shows "Saving.../Saved" in the subtabs grid area.
- Save buttons it hides inside Settings (declared but never seen): My Settings, Company (csSave), Reports (rpSave), legacy Billing (blSave), Documents (docReqSave), Scheduling x2, Payment settings, AI assistant x3, Scope advanced "Save Settings", CRM Calls/Projects/Celebrations, Contacts tags/preferences, Comms general + "Save template", Live chat x2, Feedback savebar, Domains "Save nameservers", Phone "Save changes"/other "Save ..." submit buttons (phone.js has no opt-out).
- Tests: settings-autosave-optout, company-settings-autosave-typing-browser.

#### P4. Section page header ("heading + subtitle left, actions right"), a per-file copy each time
| class | pages (line) | buttons |
|---|---|---|
| .company-settings-head | Company co:11075 | Save |
| .rp-head | Reports co:11130 | Reset, Save |
| .scope-templates-head | Project Scopes list co:8207 | Advanced, Refresh, Add Project Scope |
| .scope-editor-head | Scope advanced 8234, add 8310, create 8325, editor 8501 | back + one action |
| .sto-head | Billing/Storage co:8009 | Get more storage |
| .cs-feed-heading | Feed set/feed.js:95 | none |
| .chs-head | Channels set/channels.js:112 | Open Channels, New channel |
| .ic-header / .il-heading | Connections set/connections.js:165,192,262; lead import :519 | below |
| .crm-head / .crm-call-top | CRM set/crm.js:229,313,358,395 | below |
| .cti-head | Contacts set/contacts.js:598,622,633 | none |
| .fb-head | Feedback set/feedback.js:453 | none |
| .lc-head + .lc-toolbar | Live chat set/live_chat.js:318,325 | toggle; tabs+Save |
| .dm-hero / .dm-card-head | Domains set/domains.js:996,1065,1066,1112 | Add domain etc |
| .fms-head / .fms-bar | Forms set/forms.js:213,314 | New form; editor bar |
| .md-bar | Report defaults set/measurement-defaults.js:276 | 2 |
| .pycfg-head | Payroll setup set/payroll.js:1468 | Back, Refresh |
| .ph-head | Phone set/phone.js:33 | none |
| .tm-toolbar | Terminology platform-terminology/editor.js:31 | search/filters/save |
| .cf-settings-head | Custom fields custom-fields/firstmate-custom-fields.js:1226 | Add field |
| .pp-list-head | People (list-page.js) | declarative |
- Shell CSS `co:1890-1892` hides the heading half (`first-child`) of .fb-head, .lc-head, .chs-head, .eqs-head, .crm-head, .crm-call-top, .cti-head, .au-picker-head, .pycfg-head, .dm-hero, .cap-wrap, .my-settings-hero. Not hidden (duplicate title with the shell title): .ic-header, .fms-head, .ph-head, .cf-settings-head, .sto-head, .scope-templates-head, .company-settings-head ("Company information").

#### P5. People declarative system (the existing "buttons as data" toolbar)
- `FirstMatePeople.listPage.mount(el,{icon,title,subtitle,search:{placeholder,value,onInput},filters:{label,items:[{id,label,count,tooltip}],value,onChange},actions:[{id,needs,label,icon,primary,menu,tooltip,onClick(button)}],empty:{icon,title,action},embedded,columns,sorts:[{id,label,compare,first}],sort,sortStore,section(),row()=>({...,actions:[{id,needs,icon,label,tone,disabled}]}),onOpen,onAction,onPhoto})` (pp/list-page.js:6-39 doc, 155-180 markup). Handle: setItems/setSubtitle/setFilters/setLoading/setError/refreshRow/destroy; `list.controlHost` = free slot between search and actions.
  - Header order (fixed): icon+title+count | filter chips | search | control slot (branch filter) | actions. Row quick actions inline on hover/focus; kebab on touch.
  - Responsive: container <=640: tools wrap, filters own line, non-primary buttons icon-only (136-145); hover:none kebab (146-149); two columns >=888 / >=628 embedded (103-104). Sticky header with fade (59-72, 184-200).
- Gating: `data.gate(list,where)` (pp/people-data.js:193) drops items whose `needs` is not allowed by the ACTIONS table (126-190; capability + permission keys + server route per id). Items without `needs` are dropped and logged. Applied to list actions, row actions, modal tabs, modal actions, list-modal rows, branch rows.
- `entityModal.open({label,opener,summary(),actions()=>[{id,needs,icon,label,tone,disabled,onClick}],tabs:[{id,needs,label,icon,tooltip,mount}],tab,onSave,footer,onClose})` (pp/entity-modal.js doc at top; markup 120-129). Header: tab strip left, icon actions right; footer: status, Discard (hidden until dirty), Save. <=760 full screen (79-99).
- `kit.menu` (people-kit.js:224), `kit.confirm` (:286), `kit.form` popover (:322), `kit.layer`; `.pp-seg`, `.pp-tab-bar`, `.pp-btn`.
- `lists.listModal({title,icon,words,legend,newLabel,onNew,rows(),onOpen,onAction})` (pp/people-lists.js:55-87).
- `pageKit.{identity,checkMenu,scopedRolesMenu,peopleList,typesModal,userRow}` (pp/page-kit.js:63-192); `peopleList` is listPage embedded with search + optional actions + "Add people" menu (145-178).
- `slots.tab(slotId,entity)` / `slots.register` for compensation, fields, pay_sheets tabs (pp/slots.js).
- Also used outside this area: payroll app bundles list-page.js and entity-modal.js.
- Tests: people-settings-browser, people-portal-scripts, pay-sheets-editor-browser, payroll-*-browser.

### 2. Settings rows (company.js)

Items notation per row: label | kind | emphasis | does | visibility.

#### Settings — My Settings — footer save
- ID: settings.my.save. Code: `co:10316`, handler 10333. Chrome: hand-built. Cluster: section-toolbar.
- Items: "Save my settings" | button | primary | save preferences | hidden by autosave. Tests: firstmeasure-settings-browser.

#### Settings — Notifications — toolbar
- ID: settings.notifications.toolbar. Code: markup `co:10085`, handlers 10095-10201, CSS 9986-10030. Chrome: hand-built. Cluster: filter-bar.

| # | item | kind | emphasis | does | visibility |
|---|---|---|---|---|---|
| 1 | All/General/Messaging/Workflows/Documents/Custom | segmented | pressed | filter list (not routed) | always |
| 2 | Search notifications | search | - | filter | hidden in settings view (10101) |
| 3 | sort: Default/Name/Enabled first | select | - | sort | same |
| 4 | "+ Add notification" | button | primary (green via CSS) | notificationRegistration open (set/notification-registration.js) | same |
| 5 | settings cog | toggle | icon-only, far right | Quiet hours + org defaults panel | always |
- Responsive: container 740 (body stacks), 500 settings cards. Tests: notification-settings-ui, notification-browser.
- Sub-rows: assistant side panel header (logo, title, "+" new conversation, co:10086) + composer send; push buttons "Enable push on this phone"/"Disable on this phone" (10088); quiet hours Retry (10095); per-group collapse, per-row mode icons, help, advanced (10135).
#### Settings — Notifications — organization defaults
- ID: settings.notifications.org-defaults. Code: set/notification-registration.js:34. Cluster: section-toolbar.
- "Use my configuration as defaults", "Reset to system defaults" (buttons); per lock "Unlock". **PERM** org notification admin state only.
- Add-notification modal (:62): close x (header), info icons, footer Cancel + "+ Add notification" (primary). Tests: notification-settings-ui.

#### Settings — Company — header
- ID: settings.company.header. Code: `co:11075-11083`, handler 13158; CSS 2048, 2167. Cluster: section-toolbar.
- "Save" | primary | save company | hidden by autosave; status line. Responsive <=620 stacks (2167). In-card buttons: logo upload/remove, brand palette controls (renderBrandPalette 11420). Tests: company-settings-autosave-typing-browser, company-settings-organization-name, language-settings-browser.

#### Settings — Money — sub-tabs
- ID: settings.money.tabs. Code: `co:5502-5536`; setMoneySettingsView 5349. Cluster: view-switcher.
- Payments | Payouts, Disputes (moneyWidgetsAvailable()) | Accounts | Manage; route settingsView. Tests: navigation-contract, settings-layout-contract.
#### Settings — Money/Payments — section footer
- ID: settings.money.payments.save. `co:5645`. "Save payment settings" primary (autosave-managed, hidden); status. (i) tips per heading (5620).
#### Settings — Money/Payments — merchant processing card
- ID: settings.money.merchant. Code: `co:5851-6145`; container autosave off. Cluster: section-toolbar / empty-state-actions. All depend on merchant status; appFlag money.merchant_processing.

| item | kind | emphasis | does | visibility |
|---|---|---|---|---|
| kebab "Development options" (top right) | menu: Open Forward merchant portal; Open in new tab; Open/Reopen Forward application (5887-5891) | icon-only | portal modal / runHostedSignup | **PERM** devToolsShown() (dev console audience, 5760); third item sandbox/mock |
| "Set up payments"/"Continue application" (6142) + tip | button | primary | data-mp-setup: openMoneyWizard; data-mp-open-forward: Forward link | no submitted application |
| "Send response and continue" (6126) | button | primary | reopen application | NEED_INFORMATION |
| sandbox: Simulate hosted submission; Advance to Approved / Need info / Declined; Settle payout batch; Create test dispute (5861-5869) | buttons | secondary | mock API | provider=mock; settle/dispute only approved |
| rails toggles card/bank/wallets/terminals (6070-6103) | toggles | - | save rails | approved |
- Tests: settings-layout-contract, payments-onboarding/-setup.
#### Settings — Money/Payments — portal modal
- ID: settings.money.portal-modal. `co:6548-6580`. Full-screen iframe overlay with no buttons (Escape / backdrop via registration).
#### Settings — Money/Accounts — hosted bank overlay controls
- ID: settings.money.accounts.overlay. `co:5202-5284`. Cluster: view-switcher + modal-header/footer drawn over a cross-origin iframe.
- Tabs Overview | Bank Accounts; list header refresh icon; "Add Bank Account" (a div over the iframe target); workflow: close x, Cancel, Instant/Manual selector (radio), Continue; manual page: close, Back, Continue. Positions are calibrated CSS variables (5414-5483); money-overlay-enforcer.js guards them. Error state "Try again" (5343). Tests: settings-layout-contract.

#### Settings — Call Lists (CRM calls view) — header
- ID: settings.calls.header. set/crm.js:229. Mounted by co:10389 fixedView calls. Cluster: section-toolbar.
- Refresh | "Open Calls" (route to calls) | "New call list" (primary). Heading hidden by shell. Rail: search "Find a list". Responsive <=980 (crm.js:48). Tests: flow-editor-browser, settings-layout-contract.
- Editor header (crm.js:193-207): Active switch; icon/tone pickers; Everyone/Assigned segmented; copy key. Footer (:209): Discard changes, Save list/Create list (primary). Follow-ups (:214-218): Add attempt, Add option, Save follow-ups, per-row move/remove.

#### Settings — Contacts — sub-tabs
- ID: settings.contacts.tabs. set/contacts.js:203-210. Cluster: view-switcher (hoisted).
- Import contacts | Import history | Contact tags, Preferences (**PERM** canManageTags). Routes differ when mounted in Contacts app (:195). Tests: settings-layout-contract, contacts-preferences-browser.
#### Settings — Contacts/Import — wizard footers
- ID: settings.contacts.import. Preview: "Re-run preview" (:366), "Start over" (:390), duplicate-action options (:407), tag chips; sticky footer status + "Import N contacts" primary (:443-449). Done: Import another file | View import history | Open My Contacts (primary) (:474-478). History rows: Undo (danger, :508). Refresh button is rendered then removed (:635). Tags (:601): Add tag, Save tags (primary). Preferences (:622): Save preferences. Tests: tests/contacts-import-sheet-browser.

#### Settings — Connections — home header
- ID: settings.connections.home. set/connections.js:165-188. "+ New connection" primary (top right); search under it; cards; empty "Set up a connection". Autosave off. Responsive <=900 (:57).
#### Settings — Connections — setup header
- ID: settings.connections.setup. :192. "<- Connections" back; assistant side panel; library cards (:206).
#### Settings — Connections — detail header + tabs
- ID: settings.connections.detail. :262. Back "All connections" (own line) | brand+status badge | "Ask assistant", "Refresh". Tabs overview/data/automations/access/activity/setup. Tab rows: Explain or add a workflow (:320); Sync now (disabled !enabled, :334); Add/Edit automation with assistant (:362); Activate draft/Save access & enable + Manage individual access (:380); Setup row (:400): Enter or replace credentials, Authorize account (oauth2), Test a read operation, Pause connection, Disconnect (danger intent, unstyled), Save appearance, Save draft. Tests: none found for these classes.
#### Settings — Forms and Leads/Lead import — workspace header
- ID: settings.forms.leadimport. :517-579 mountLeadSources. Mobile nav "Sources & deliveries | Assistant" (<=900, :74); "+ Connect source" (primary, only platform.connections flag); deliveries header Refresh; "<- Lead import" back in assistant view; row Open project/Review; Load more; review form Save review/Cancel. Inbox block (co:11022-11032): copy email icon, Refresh, Regenerate. Tests: lead-import-browser.

#### Settings — Feedback — tabs, savebar
- ID: settings.feedback.tabs / .savebar. set/feedback.js:458-462 (Delivery | Workflow | Responses with count; hoisted); savebar :429-434 Discard (ghost), Save changes (primary) — whole bar hidden by autosave. Responses filter chips (:644). Preview tabs Text/Email/Portal (:775), reset/send (:728-747); message tabs (:525). Review mode segmented (:585). Responsive 1080/760/640. Tests: feedback-phone-layout-browser.

#### Settings — Equipment (reached from Equipment app only)
- ID: settings.equipment.footer. set/equipment.js:270 tier segmented, :336-339 "Save changes" (disabled unless dirty) + dirty note. Tests: equipment-settings-ui-contract.

#### Settings — Live chat — header + toolbar + footer
- ID: settings.livechat.toolbar. set/live_chat.js:318-333.
- Head: master "Live chat" on/off toggle (right). Toolbar: Widget | Availability | Routing | Team | AI Agent (hoisted) + "Save live chat settings" (primary, right) and the same button as bottom footer; both hidden by autosave. Widget tab: Copy snippet, "Rotate widget key". Responsive <=900. Tests: settings-layout-contract.

#### Settings — Communications — tabs
- ID: settings.comms.tabs. set/comms.js:66-68 General | Message templates (hoisted). General footer "Save communications settings" (:172).
#### Settings — Communications/Templates — header + editor footer
- ID: settings.comms.templates. :207-209 "New template" (head right), channel filter select over list; editor :247 variable chips; :250 footer Delete (danger, left, existing only) | Save/Create template (right). Responsive 1180/820 (:56). Tests: settings-layout-contract, payroll-bills-templates-browser (shared class names).

#### Settings — AI Agents — card footers
- ID: settings.assistant.save. co:10676 "Save Assistant Settings" (**PERM** canCompany); 10731 "Save platform instructions" (platform admin); 10754 "Save my preferences", memory rows Save/Delete, Add, Clear all; 10813 per other-agent save icon (empty label, icon only). Non-company users see only personalization (10630). No header/tabs. Tests: none found.

#### Settings — Channels — header
- ID: settings.channels.header. set/channels.js:117-120 "Open Channels" (route), "New channel" (primary; inline create row Create/Cancel :242). Row Archive/Restore. Link "Features & Apps" (:135). Responsive <=900. Tests: none found.

#### Settings — Feed — filter bar + footer
- ID: settings.feed.filters. set/feed.js:97 Audience select | search | Use defaults | Enable all | Disable all; category rail :98; "Clear search" empty; error Retry :96; footer count text :99. Autosave off. Tests: feed-settings-browser.

#### Settings — Payroll — link pane
- ID: settings.payroll.link. co:10923-10931 single "Open payroll settings" (route tab payroll, payrollView settings).

#### Payroll setup (set/payroll.js, mounted by Payroll app with embedded:true)
- payroll.settings.header :1468 "Back to payroll" (if onBack), Refresh; returns '' when embedded.
- payroll.settings.nav :1496 Pay schedules | Pay plans and rules (view-switcher).
- payroll.settings.schedulebar :1414 "New schedule" + schedule choice chips (horizontal).
- payroll.settings.lists :1517-1521 section toolbars: New plan / New rule / New split rule (primary, each); card actions Archive, Duplicate (not plans), Edit (:924).
- editor header/footer :996/:1001, :1192/:1200, :1251/:1263: "<- Plans and rules"; footer Cancel + Create/Save as a version. Schedule editor footer :511 Cancel, Archive (danger), Create/Save changes. Preview button :608; When panel Save :1455.
- Responsive 660/980. **PERM** by host app. Tests: payroll-settings-browser, payroll-split-rules-browser, payroll-app-browser.

#### Settings — Reports — sub-tabs
- ID: settings.reports.tabs. co:11122-11162 "Report settings | Default materials and labor", styled as two cs-btn (inline style), not hoisted. Only if canReportDefaults. Tests: materials-settings-browser.
#### Settings — Reports — header
- ID: settings.reports.header. co:11130-11136, handlers 13230/13239: help "?" | Reset (ghost) | Save (primary, hidden by autosave). Below: per-option segmented choices (co:11676). CSS 2180-2214, container 760. Tests: report-preview-browser, materials-settings-browser.
#### Settings — Reports preview — viewer toolbar
- ID: settings.reports.preview-bar. set/report-preview.js:762-771: Customer PDF | Internal PDF; Roof only | Full Exterior (hidden unless both samples); page up/count/down; thumbnail strip. Tests: report-preview-browser.
#### Settings — Reports defaults — bar
- ID: settings.reports.defaults-bar. set/measurement-defaults.js:276-281: title, (i), save status, "Open calculations editor" (only if editor available), "Reset to defaults" (ghost). Section heads: waste pill, on/off switch (:284-309); footer "Add a material" (:301). Autosave off. Responsive container 760, media 860. Tests: materials-settings-browser.

#### Settings — Documents — actions
- ID: settings.documents.actions. co:6872-6885: "Add Required Document" (above list); footer "Save Document Settings" (primary, hidden by autosave). Tests: document-settings-browser.

#### Settings — Configuration — sub-tabs
- ID: settings.configuration.tabs. co:10430-10466: Custom Fields (canCustomFields: platform.custom_fields), Terminology (platform.terminology_settings), Projects, Celebrations, Insights, Apps + nested "Project Scopes". Hoisted. Tests: settings-layout-contract.
- configuration.projects / celebrations: set/crm.js:313,358 header: status + "Save changes" (hidden by autosave); Celebrations also Test small / Test large.
- configuration.apps: co:10423 header + app search; app cards open the app/setup.
- configuration.custom-fields: custom-fields lib :1226-1227 "+ Add field" (primary) ; scope tabs Projects/Contacts/Users/Organization with counts; editor footer Save changes + Delete field (:1264). Tests: custom-fields-browser/-ui-contract.
- configuration.terminology: platform-terminology/editor.js:31 search | language select | sort | (discard, hidden until dirty) | "Save changes (n)"; assistant panel "+". Tests: terminology-editor-browser, terminology-ui-contract.
- configuration.insights: insights/firstmate-insights.js:456 settings hero (toggles, preview); no toolbar.

#### Settings — Scheduling — card footers
- ID: settings.scheduling.save. co:7125 appointment confirmations "Save Settings"; 7482 "Save Settings" (liSaveScheduling); day buttons 7467. Both hidden by autosave. Appointment presets host (autosave off, 7551): appointment-booking/settings.js:9-37 "+ New preset", preset list, Save preset, Delete preset, Manage departments. Tests: scheduling-ui-contract.

#### Settings — Project Scopes — list header
- ID: settings.scopes.list.header. co:8207, handlers 8218-8223; CSS 8068. "Advanced" (ghost) | "Refresh" (ghost) | "Add Project Scope" (primary). Tests: settings-layout-contract.
#### Settings — Scope advanced — editor head
- ID: settings.scopes.advanced.header. co:8234: back arrow, title, "Save Settings" (primary, autosave-hidden), status. Cards: Add category, Add routing rule, Add condition, routing mode choice (8236-8242).
#### Settings — Scope add / create — heads
- ID: settings.scopes.add.header co:8310-8311 back, "Create from scratch" (primary), library tiles. settings.scopes.create.header co:8325 back, "Create Project Scope".
#### Settings — Scope editor — header + tabs
- ID: settings.scopes.editor.header / .nav. co:8501-8506; handlers 8577-8618, 8695; CSS 8075-8090.
- Header: back | name + id/version | save status | "Disable scope" (ghost).
- Tabs (not hoisted): Details, Boards, Customer Scheduling, Automations, one per FirstMateScopeArtifacts.TYPES (to-dos, checklists, documents, materials, events, notifications, communications, calls, resources...; count badges), Developer, Assistant (**PERM** canAutomations). <=620 no wrap, scroll.
- Panel rows: boards links "All work items" / "Stage transition rules" / "Board configuration" (8445); scheduling "Review configuration" (8526); checklist switches (8396-8404). Tests: settings-layout-contract, scope-autosave.
#### Settings — Scope artifacts — toolbar
- ID: settings.scopes.artifacts.toolbar. set/scope-artifacts.js:206: count | search | filter select (All/Conditional/Inactive) | "Add <type>" (primary; only types with defaults; disabled while scope dirty). Detail: Edit (:102), Open page settings, View automation; editor head Back + Add (:137). Tests: scope-artifacts (server only).
#### Settings — Scope events (automations map) — summary + toolbar
- ID: settings.scopes.events.toolbar. set/scope-events.js:93: counts + version; search | filter chips (state.filter) | artifact filter select. Tests: none found (UI).
#### Settings — Scope automations workspace
- ID: settings.scopes.automations.head. set/automations.js:683-701 embedded (no back): board icon button | title (click rename) | color | kebab Manage board; "Automations" list toggle (responsive); chat head "Data & behavior", "New conversation"; composer send. Responsive 1200/900/620.
- Picker (unreachable, see Surprises): :325-333 "New board" + Boards/Trash tabs; card kebab restore/enable-disable/trash; creator footer Cancel / Create (:477).
- Tests: automation-contracts (server); none for UI.

#### Settings — Billing — view tabs
- ID: settings.billing.tabs. co:3814-3838: Overview | Storage (route settingsView). Tests: none found.
#### Settings — Billing/Overview — platform billing workspace
- ID: billing.workspace. set/platform-billing.js:564-576, mounted co:3847. Autosave off. Used when canPlatformBilling.

| item | kind | visibility | does |
|---|---|---|---|
| "Billing administration" (top) | link | **PERM** data.operator | admin view |
| "Add credit" in credits metric | button | **PERM** credits only if canBilling | data-buy-credits (portal checkout) |
| "Add subscription" | button | **PERM** data.can_manage | choosePlan dialog |
| per subscription Change plan / Cancel renewal / Resume renewal | links | can_manage, state | |
| pending Resume checkout / Cancel | buttons | pending purchase | |
| "Manage" auto top-up | link | credit | opens co:3857 dialog (head "Credit auto top-up" + Done) |
| "Manage payment details" | button | | |
| statement: prev | month input | next | Export CSV | filter bar | export disabled on errors | |
- Responsive 1050, container 650. Tests: billing-workspace, unified-billing, subscription-service-ui.
#### Billing administration view
- ID: billing.admin. platform-billing.js:365-378: header + Refresh usage & payments; nav Overview/Subscriptions/Invoices + Pricing catalog, Account controls (**PERM** data.operator); catalog "Install standard offers", "Publish price", Add usage price, Save draft; account "Enable/Disable access checks", "Start usage monitoring", Create invoice, regional billing buttons. Modal/sheet (:148,:162-238) close; footer Back + accept; wizard footer Back + "Review plan" primary; checkout pending Cancel/Resume (:136). Invoice dialog View invoice/receipt (:558).
#### Settings — Billing/Overview — legacy panels
- ID: settings.billing.legacy. co:11168-11283; CSS 2332, 2461; handlers 11899-12330, 12644. Rendered hidden inside `[data-billing-legacy]` when platform billing is on; visible otherwise.
- Credits card "Add Credit"; auto top-up card: switch, -/+ steppers, "Add card", Save (hidden by autosave unless card flow) + Reload; Billing history Reload; Monthly statement prev/next, View Details, Export CSV; credit-fit variant adds "Manage" row opening a dialog with Done (11364-11375).
- Statement modal (msOpenDetailModal, defined twice co:11981 and 12135; markup 12061/12180): header title + x; footer total | Export CSV, Close. Responsive 820/380 (3282-3361).
- Tests: tests/phone-setup-inline-browser (blSave ids), firstmeasure-settings none.
#### Settings — Billing/Storage — header, trash actions, strip
- ID: settings.billing.storage. co:7924 overview strip "View storage"; 8009-8011 header "Get more storage" (purchasable) -> billing.choose; 8033-8035 "Go to Trash", "Empty Trash" (danger, disabled until count); error Retry. Container 640. Tests: platform-billing(-api) server only.

#### Settings — Phone Settings — header + nav
- ID: settings.phone.nav. set/phone.js:33. Side nav: My Phone, Numbers & Users, Departments & Groups, Voicemail; **PERM** data.can_manage: Messaging & Automations, Tracking Numbers, Website Tracking, SMS Broadcasts, Number Reputation, Number Porting, SMS registration, Phone Service; **PERM** data.can_bill: Billing & Usage. Not hoisted. Used when apps.comms; otherwise the registration home alone (sms-registration.js:1645-1653).
- Per tab rows (unstyled card actions): editor "Back to numbers"/"Back to groups"; numbers: Add or invite users, Port an existing number, Find available numbers; "Create ring group"; tracking: Update report, Export calls CSV, Configure tracking number; reputation: Sync/Register/Download/Clear/Submit/Monitor (:72-84); ports (:108-109); billing "Open Billing"; service "Set up voice provider"; form footers "Save changes" (:11).
- phone-marketing (set/phone-marketing.js:17-42): Create lead source, Create website pool, Edit pool, Website setup, Create campaign, Open, Start/Pause/Resume/Cancel, Preview eligibility, Refresh status, Load more.
- Tests: phone-settings-browser, phone-marketing-browser, sms-setup-browser, tests/comms-embedded-phone-settings-browser.
#### SMS registration — entry page
- ID: settings.sms.entry. sms-registration.js:1570-1581: "Start registration"/"View full application" (primary); "Other registrations" disclosure with "View registration"; Retry (:1702).
#### SMS registration — wizard footer and program modal
- ID: settings.sms.wizard.footer :2378-2402 (Back | Next/"Continue to X"/Reserve number | Submit; status variants Refresh Status, Appeal, Create Paid Replacement, Retry submission, Submit campaign; dev Back/Continue). settings.sms.advanced :2268-2271 modal head x; footer "Use standard wording" (ghost, unlocked) + Done. Tests: tests/sms-registration-review-browser, -number-search-browser.

#### Settings — Domains — list header
- ID: settings.domains.header. set/domains.js:1064-1070: hero "Add domain" (primary; hero hidden-heading) or, embedded (web editor), card head "Add domain"; domain card "Manage"; empty list.
#### Settings — Domains — detail header
- ID: settings.domains.detail. :1112: back arrow | domain + type/status | "Open <website>" (if website_id). Cards: toggles (:1123-1124, disabled external/busy), Save nameservers, Check records, Transfer out, Disconnect (danger).
- domains.wizard.footer :625-644 footerActionsHtml (Back/Continue/Pay/Check payment/Open payment page/Check status/Done/Open Web Editor). Search submit :477. Responsive 860/560. Tests: domains-api; email-domain-inline-browser.

#### Settings — Developer Settings — toolbar
- ID: settings.appflags.toolbar. co:9188-9197; handlers 9202-9225; CSS 8852, 8935.
- views Developer Settings | Manage My Apps | App Locations | Presets | Permission Sets (`.cap-views`, hoisted) | search (features only) | Reload (ghost; stays in pane).
- savebar co:9333-9336: n unsaved | Discard | Save Changes (dirty only; autosave off). Presets rows (9520-9534): Apply (disabled if no change), Load into editor, Use at signup, Update from current, Delete; "New Preset from Current". Permission sets (9663-9756): Switch, View/Edit, Duplicate, Archive; "New Permission Set". capModal (co:8954): head x; footer Cancel + Confirm & Apply / Save Preset / Create-Save Set / Close.
- Manage My Apps cards: Add/Remove/Set up (9074); App Locations segmented per app (9123). Tests: app-placement-ui-contract.

#### Settings — Pricebook — tabs
- ID: settings.pricebook.tabs. co:4159-4196, 4259-4271; CSS 1573-1575, 1886: Organization Price Book | Generate from proposals | Suppliers | "Reset to global" (margin-left:auto, confirm). Hoisted. Pricebook window below is FirstMatePricebook. Generate pane: Generate draft; Merge selected / Replace pricebook (4208-4221). Tests: pricebook-ui-contract.
#### Suppliers (set/suppliers.js)
- ID: settings.suppliers.list: "Add supplier" (primary, :329/:332), inline Add/Cancel. .detail :448-451: back "Suppliers" | logo upload/name/status (setup mode: pill switcher); tabs Products/Ordering/Details with count + location scope select. Products bar :408-415 carried|Whole price book, Add product, Price sheet, "set lowest"; review footer :385-397; locations :433-435; Delete supplier :442. Container/760. Tests: tests/supplier-settings-browser.

#### Materials settings — mention only
- materials/settings.js mountInline (co:10856-10861, `.cs-wrap.materials-wide`); another agent's area.

#### Settings — Forms — view tabs
- ID: settings.forms.tabs. co:10951-10972 Forms | Lead Import (`.li-subtabs`, only if both; hoisted).
#### Forms library — header
- ID: settings.forms.library. set/forms.js:213-215 "New form" (primary, when forms exist) -> template dialog (:220 head x); empty state template gallery; row open/duplicate/delete. Tests: forms-browser.
#### Forms editor — bar + tabs
- ID: settings.forms.editor. :314-321 "<- Forms" | name input | save status | issues status | "Publish" (primary). Tabs :339-344 AI (assistantAvailable), Build, Style, Pricing (capabilities.instant_estimate or calculation), Settings, Submissions(n). These use .fm-settings-subtabs, so the shell hoists them. Settings tab: Duplicate, Delete, Pause, Reset embed code, Copy (:671-686). Responsive 1200/640. Tests: forms-browser, forms-api.

#### Settings — App download / Offline
- Drawn by phone-features/app-download.js (retry only) and platform-offline/offline-ui.js mountSettings (:1372, own buttons); offline-ui-browser tests.

#### Dead company.js rows (no pane or no caller)
- co:7808-7829 "Call workflows" (.cw-top: Refresh, Open Calls, New call list; editor footer) paneCallWorkflows = null. co:8793-8795 Scope flags (Enable all, Save) no caller. co:6965-6992 legacy Configuration no caller. co:10514 automations pane never declared. CSS .storage-checkout-modal (1642-1647) unused. set/domains.js:982 legacyMount no caller.

### 3. People

#### People — sub-tabs
- ID: people.tabs. pp/people-settings.js:39-46, 88, 125. FirstMateSettingsPages.subTabs: Overview(home.view), Users(users.view), Groups(groups.view), Departments(departments.view), Subcontractors(companies.view); **PERM** each needs; hidden if only one; labels from terminology. Hoisted. "Coming next" state with legacy button (:96). Tests: people-settings-browser.

#### People — Overview — header and cards
- ID: people.home.header. pp/people-home.js:76-78: title+counts; buttons Wording (if wordingRows, **PERM** home.wording) and Branches (**PERM** branches.view) in head right; cards (navigate) and "Needs attention" rows. Responsive container 860/420. Wording popover (people-lists.js:219-229): "All wording" (route Terminology), Cancel, Save.

#### People list headers (listPage; order filters, search, branch filter, actions)
| ID | Code | filters | search | branch filter | actions (needs) | row actions |
|---|---|---|---|---|---|---|
| people.users.header | users-page.js:150-233 | All, Active, Never signed in, Suspended, Archived, (No role / No department when routed) | Search users | yes + bulk | "Roles" (roles.view) -> roles modal; "Invite user" primary (**PERM** manage_company_users, users.invite) -> kit.form | edit(users.open), resend invite, suspend/reinstate, archive(danger); disabled for protected user. Sorts Name/Role/Last active |
| people.groups.header | groups-page.js:181-241 | All, No members | Search | yes + bulk | Types(groups.view); Pay sheets(pay_sheets, if People.paySheets); Tags(groups.edit); New <group> primary (**PERM** manage_company_settings, groups.edit) | edit, archive. Sorts Name/Members/Department |
| people.departments.header | departments-page.js:103-151 | none | Search | yes | New <department> primary (**PERM** canManage, departments.edit) | edit, archive; sectioned by branch |
| people.companies.header | companies-page.js:73-114 | All, Linked, Not linked | Search | yes + bulk | Types(companies.view); Pay sheets(pay_sheets); New <company> primary (**PERM** settings, companies.edit) | edit, archive |
- Tests: people-settings-browser.

#### People — branch filter control
- ID: people.branch-filter. pp/branches.js:369-409: button "<branches shown>" in list.controlHost (only when active(): multiple branches); panel quick choices, tree, footer "Set branches of those shown" (**PERM** branches.membership*), Select all, None.

#### People entity modals (header = tabs left, icon actions right; footer Discard/Save unless footer:false)
| ID | Code | header actions (needs) | tabs (needs) |
|---|---|---|---|
| people.user.modal | users-page.js:554-595 | resend invite(users.resend_invite, never signed in), suspend(users.suspend), archive(users.archive, danger) | Permissions(users.permissions or users.legacy_permissions), App experience(users.apps), Compensation, Pay sheets, Fields (slots), Activity(users.activity) |
| people.role.modal | users-page.js:759-776 | archive(roles.edit) | Permissions, Members, App experience (roles.view) |
| people.group.modal | groups-page.js:299-368 | archive(groups.edit, can.settings) | Members, Staffing requirements, App experience (trait has_members), Compensation, Pay sheets |
| people.department.modal | departments-page.js:276-287 | archive(departments.edit) | Members, App experience, Roles in <place> |
| people.company.modal | companies-page.js:197-240 | archive(companies.edit) | Overview, Link(trait external_link), Payment terms(payroll), Permissions(companies.permissions), Compensation, Pay sheets, Fields |
| people.type.modal | people-lists.js:144-160 | archive (disabled when in use) | Used-by list (+ more type tabs :160-205) |
Summary column: pencil identity edit, per-section change buttons opening checkMenu (roles, departments, tags, types, scopes, branches), camera photo button.

#### People list modals (footer:false)
- people.roles.list users-page.js:659-694: tab bar "n roles" + info + "New role" primary(roles.edit); rows open/duplicate/archive.
- people.types.list people-lists.js:96-113 "New type"; people.tags.list :199 (New tag). Tab bar: people-lists.js:60.
- people.branches.modal branches.js:260-271: "n branches, n regions" + info + New region(regions.edit) + New branch primary(branches.add); row/region rename, archive/restore icons.
- people.paysheets.modal pay-sheets-list.js:58-62; footer shown only while a sheet is open (:65).

#### Modal-tab toolbars
- people.members (peopleList; page-kit.js:145-178): count, search, extra actions, "Add people" menu. Group adds "Invite"(groups.invite, :309); role members list users-page.js:828-836 search + Add people(users.roles); department sub-lists departments-page.js:211-255 "Add" menu, "Give a role in <place>".
- people.permissions.bar permissions-panel.js:136-139: search | All/Overridden segmented (inheritable) | tally; left group tabs.
- people.apps.bar app-grid.js:137-140: section segmented (>1) | search | device legend.
- people.legacy-perm.bar users-page.js:577: Admin level select.
- people.company.roles companies-page.js:192-194: "Roles" chips + change menu.
- people.compensation.bar compensation-panel.js:333-345: "Paid by" | covered pill | Why / divided links | From date | Add rule | Add plan; plan chips row; "Paid on" row; footer Preview (disabled unless dirty) + apply; hidden when readOnly. Tests: people-compensation-panel-browser.
- people.staffing.bar groups-page.js:92-103: count + new requirement.
- people.onboarding.bar onboarding.js:153-155: count, "Add the usual" (editable, empty), "Add a requirement" primary; progress variant :206; invite tools :290-292 Send again/Withdraw, Invite them to link primary.
- people.fields.place fields-panel.js:175-177: field select, home select, Place.

#### Pay sheets — list
- ID: people.paysheets.list. pay-sheets-list.js:129-135 listPage: kind filter chips with counts, search. Tests: pay-sheets-editor-browser.
- people.paysheets.assignee pay-sheets-editor.js:1110-1115: embedded list, "Add pay sheet for a kind of work" primary menu (pay_sheets.edit, canEdit), empty action, row open.
#### Pay sheet editor — toolbar
- ID: people.paysheets.editor. pay-sheets-editor.js:285-306: "<- Pay sheets" back (onBack) | icon, name input, status pill | "Try it" (options.canTry) | "Advanced" toggle | kebab (:925 Duplicate, Archive; disabled when readOnly/unsaved). Meta row kind select + assignee; summary; strip; banner with "Load their version". Save/Discard = modal footer. Section heads Pay/Equipment/Inputs with add buttons (:373-485); Try panel :564. Responsive container 560/640. **PERM** pay_sheets(.edit/.try). Tests: pay-sheets-editor-browser.

### Flow candidates

| button | row | code | steps |
|---|---|---|---|
| Set up payments | settings.money.merchant | co:6142, openMoneyWizard 6442 | FirstMateSetupWizard: business, owners, volumes, bank, review/plan -> Forward hosted application; routed workflow=money_onboarding |
| Continue application / Reopen Forward application / Send response and continue | same | co:5891-5915, 6529 | hosted signup link / iframe, status polling |
| Add Bank Account | settings.money.accounts.overlay | co:5223-5284 | choose Instant/Manual -> Plaid or manual form |
| Start registration / View full application | settings.sms.entry | sms:1677, openSmsWizard, FirstMateSetupWizard 2451 | visible steps (smsVisibleSteps): business, number, consent, messages, review/summary -> submit; routed workflow=10dlc; also inline in setups |
| Add domain | settings.domains.header | domains.js:1000, openWizard | choose register/transfer/existing, domain search, cart, details/website, review, checkout, verify, done |
| Add credit | billing.workspace / legacy | pb:568, co:11178 | portal credit checkout |
| Add subscription / Change plan / Review & add / Get more storage | billing.workspace, storage | pb:569,207-238; co:7890 | choose plan -> review quote -> accept -> Stripe |
| Manage (auto top-up) | billing | co:3857, 11368 | dialog |
| Import contacts | settings.contacts.import | contacts.js:360-478 | file -> mapping -> preview (duplicates, tags, photos) -> commit -> done/undo |
| New connection / Set up a connection / Connect source / Add automation with assistant | connections | connections.js:165,189,362,519 | assistant-led setup -> secure credentials -> test -> grants -> activate |
| New form | forms.library | forms.js:214-226 | template gallery -> editor -> Publish |
| Add Project Scope | scopes.list | co:8223,8309-8331 | library/scratch -> create -> editor |
| New board | automations picker (unreachable) | automations.js:343-530 | creator: kind, icon, stages -> create |
| Add notification | notifications.toolbar | co:10201; notification-registration.js:62 | event modal |
| Open calculations editor | reports.defaults-bar | measurement-defaults.js:404 | full-screen agent editor |
| Manage My Apps "Set up" | appflags / configuration apps | co:9087, 10418 | Portal.appSetup.run guided setup |
| Apply preset / New preset | appflags | co:9447-9480 | diff modal -> confirm |
| Generate draft | pricebook | co:4208-4256 | upload samples -> review -> merge/replace |
| Price sheet | suppliers | suppliers.js:385-411 | upload -> review -> apply |
| Invite user | people.users.header | users-page.js:291 | popover form (name, email, photo, roles) -> invite/link |
| Invite them to link | company Link tab | onboarding.js:285-292 | partner invitation |
| New campaign / pool / port request / reputation registration | phone | phone-marketing.js:29-35; phone.js:73-84,108-109 | multi-form sequences |
| Add pay sheet; New plan/rule/split rule | pay sheets, payroll | editor:1101; payroll.js:1517-1521 | editors |
| Open payroll settings, Branches, Wording | links/popovers, not flows | | |

### App notes

- Settings shell (company.js): XL. 13k lines, one closure; panes re-rendered with innerHTML; listeners bound to ids/data attrs; subtabs cloned by a class-name list with click-by-index; autosave finds buttons by label text; gates inline as canX constants; many CSS-based layout overrides per subpage.
- set/* libraries: L overall. Each has own header/button CSS namespace (chs, fmcos, ic, cti, crm, fb, lc, dm, fms, md, rpv, sa, se, au, sup, ph, pycfg, pbs/pb/bw, sms, nc); S each for feed, channels, scope-events, live chat; M comms, crm, contacts, feedback, forms, suppliers; L domains, platform-billing, phone, payroll; XL sms-registration and the Money iframe overlay (geometry-calibrated).
- People: M. Already declarative (actions/tabs as data with `needs`); mapping to slots is mostly translating the arrays; custom bars (compensation, permissions, apps, pay sheet editor, branches, people-home head) are hand-built; tests pin pp-* classes and data attrs.

### Surprises

- installAutosave silently hides most Save buttons in Settings by label regex; renaming or relabeling a button changes behaviour. It includes buttons with no obvious autosave intent (Domains "Save nameservers", Phone "Save ..." forms, "Save template"); both Live chat save buttons are hidden.
- Button visibility by label text means slot-defined/renamed buttons would need an explicit autosave flag.
- Dead UI: company.js Call workflows (duplicate of set/crm.js calls view), Scope flags, legacy Configuration, automations pane, storage checkout CSS, domains legacyMount, Equipment settings gate hard-coded false, storage section allowed:false; automations board picker unreachable from Settings (only scope-embedded workspace mounts).
- msOpenDetailModal defined twice (co:11981, 12135); legacy billing UI still rendered hidden under platform billing, with its auto top-up card moved into a dialog.
- Four sub-tab systems: FirstMateSettingsPages.subTabs, hand-written .fm-settings-subtab(s), per-library tab classes unified by CSS + hoisting, and non-hoisted ones (Reports uses two cs-btn buttons; Phone side nav; scope editor nav).
- Duplicated headers: shell hides library headings by CSS selector list; several are missed so titles repeat. Celebrations/Projects exist both in co (dead) and crm.js.
- Phone settings and Connections detail buttons are largely unstyled/no emphasis; danger actions not marked (Disconnect).
- Permission logic is inline per file (devToolsShown, data.operator, data.can_manage, canManageTags) except People's ACTIONS table, which also names server routes.
- A People action declared without `needs` is dropped at runtime and only logged in People.undeclared.
- Test coverage gaps: no test found for billing view tabs, scheduling save rows, assistant, channels settings, connections headers, scope events/artifacts UI, pricebook settings tabs.
- Tests column = grep of ids/classes in public/v1/tests and tests/; tests were not read or run.
