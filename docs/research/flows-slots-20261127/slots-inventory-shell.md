# Slot inventory: portal shell, project window, contact views and shared chrome

2026-11-27. Source: commit 443657199. Every button and tab injection point outside individual full-tab apps
(those are in the sibling apps inventory). Companion to `docs/architecture/slots.md` (draft, branch
`claude/slots-arch-16f779`).

How this was made, and how far to trust it:

- The point-by-point records (appendices A to C: files, lines, declaration, kinds, order, emphasis, visibility,
  responsive behaviour, tests, difficulty) come from a **code reading**. A few claims were spot-checked against
  the source; line numbers are approximate; **no tests were run**.
- Screenshots in [`slots-shell/`](slots-shell/) were taken on dev.1m8.ai at 1280×800 and 375×812 with headless
  Chrome, signed in to two throwaway test orgs (the MVP platform sandbox review org, and the offline pilot org
  for To Do, Money, Schedule and Checklists). Phone shots of Comms show its setup dialog, and a few shots include
  a guided tour card. Not every point is visible in those orgs; a point with no shot
  was **not seen on screen**. The dev console strip is part of some shots and is not product UI.
- The "Measured on dev" table under "Slot styles" was read from the live page; other sizes are from CSS.
- 62 of the 122 points link a screenshot in the migration list.

## Summary

| Migrate | trivial | moderate | hard | total |
|---|---|---|---|---|
| slot | 7 | 23 | 7 | 37 |
| locked | 6 | 23 | 9 | 38 |
| out | 18 | 16 | 13 | 47 |
| all | 31 | 62 | 29 | 122 |

"Migrate": **slot** = an organization-editable slot; **locked** = drawn by the slot library but with
`overlay: "none"` (restyle only: decisions, state-bound controls); **out** = leave it (window mechanics, form
fields, viewers, system or payment controls). Duplicates are listed once per inventory and are the same code:
S28 = P47 = C24 (dialogs), S32 = P1 = C1 (window controls), S34 = C25 (assistant), S39 = P46 (welcome),
P17 = C6 (tray buttons), P30 = P34 = C13 = C15 (gallery toolbar), P31 = C14 (selection dock). That leaves about
111 distinct points.

Main findings:

1. **No shared button component exists.** `platform-ui` only draws buttons inside its own dialog. There are at
   least 20 button families, heights 20 to 62px, radii 0 to 999px, and about 90 dialog footer implementations
   (estimate from CSS class names), one of them shared.
2. **Some buttons are already data**, and are the contracts to absorb: gallery `toolbarActions` /
   `selectionActions` / viewer `actions`, the project tray registry, contact view and tray registration, the
   project tab registry plus organization order, `AppChrome.tabStrip` items, `setHeaderAction`, PlatformUI
   `choices`, the document viewer's action array, Operations list header actions.
3. **Five overflow behaviours** need to become one per style: label shortening then icons (tab strips), measure
   into ⋮ (Operations list head), compact to icons (Operations header, rail tabs), container query plus a phone
   "+" menu (Money), re-parent to a phone footer (trays); the document editor's phone menu clicks hidden buttons.
4. **The top bar is coupled by DOM id and sibling order** across five libraries, and the phone More sheet mirrors
   it by proxy clicks. It has to move in one change.
5. **Stylesheets stack on the project window header** (project-request CSS, project-layout, window-shell with
   `!important`); a slot migration there replaces all three. The loading header and the boot pre-cover paint a
   copy of the tabs before the app loads.
6. **Tests and guided tours target ids, classes and `data-*` hooks.** The slot renderer has to keep them
   (slots.md `legacy`).
7. Many breakpoints are screen-width queries (820, 800, 760px), against the "layout by available space" rule.

## Hidden by permission (the rules forbid this for apps; slots.md forbids it in `when`)

No project or contact tab was found to be hidden by permission. These buttons or sections are:

| Where | Permission |
|---|---|
| New button, New menu, phone New (S1, S2, S22) | assigned-only users (no `view_projects`/`manage_projects`); report items need `order_reports` |
| Left column modes (S3, S4) | To Do: `view_projects`; AI: assistant or project permissions |
| Settings launcher and sections (S6, S36, S37) | many `manage_*` permissions |
| Search "create" offers (S19) | `order_reports`, `manage_projects` |
| Promo banner (S25) | `manage_billing` |
| Assistant settings tabs (S34, C25), contact settings sub-tabs (C20) | `manage_company_settings` |
| Project stage chip (P6) | `manage_projects` (shown as text without it) |
| Money header and ledger actions (P37, P38) | `canManageMoney()` |
| Schedule Appointment / Add section (P39, P40) | `manage_schedule` |
| Operations settings sections (P25, P48) | per-section permissions |
| Checklists settings and send (P44) | defaults management, `crew_send` |
| Crew, signature, sales actions (P15, P45) | permission-derived `can_*` parameters |
| Contact to-dos section (C11) | `view_projects` |
| People entity modal tabs and actions (C28) | `needs` gate |

None of these hides a declared app, so whether each breaks the rule is a product call. Migrating them needs a
decision: a role-based `when`, or a handler state that disables with a reason.

## Slot styles (clusters)

Common tokens today: primary `--primary` / `--on-primary`; selected tint `rgba(var(--primary-rgb),.07–.10)` with
`--primary-readable`; neutral border `#d0d5dd` or `rgba(15,23,42,.12)`; muted text `#667085`; danger `#b42318`.

### Styles slots.md already lists

| Style | Height / radius | Type | Emphasis | Groups and order | Gives way | Phone |
|---|---|---|---|---|---|---|
| `app_header` | 36–38 / r10 (AppChrome actions 34 / r8; Money small 32 / r9) | 12px, 800–900 (AppChrome 600) | primary filled; outlined white default; active tinted; dashed Upload; icon 36–38 square | title start; search, view segmented, menus, host actions, primary, settings last | labels to icons at the panel's width, then a "+" or ⋮ menu | 38–44px icon buttons, r12; search collapses to an icon |
| `section_toolbar` | 26–32 / r8 (Operations); Comms r8; Portal 36 / r8 | 11–12px, 800 | filled icon primary; quiet icon toggle 30×26; done state green `#079455` | display total, restore pills, add, icon toggles, contextual actions, settings last | measured compact to icons; phone scrolls sideways | 36px minimum, horizontal scroll |
| `top_bar` | 34×34 circle, 1px `rgba(0,0,0,.10)`; gap 12; bar 46 | 17px primary count badge | quiet icon only; hover `--primary-readable` | search; custom trays, To Do, assistant, phone, messages, notifications | none on desktop | one More button (40×40); sheet rows 44px with 28px primary icon square, grouped work / inbox / tools |
| `left_column` | row 32 / r10 (pins 28 / r8, reorder 22) | 13px, 950 | quiet; active primary text; home marker, New/Setup pill | placement, organization order, in use < setup < new, sub-view under parent, personal pins | thin: icons with tooltips; scroll arrows | drawer |
| `tab_strip` | underline: 32 (window shell), inset 3px `--primary`; phone 42 icon over 10px label, equal columns | 11px, 800 (rail 36, 10px) | selected `--primary-readable`; badge pills New / Setup / Coming soon; pending dashed amber | organization order, then in use first, registry order | full labels, short labels, icons, scroll; no More | equal columns, stacked |
| `menu` | panel r10–14 (New 188px, blur); item 38 / r8–10 (More 44; dock grid 34×32) | 12px, 950 (window menu 13px) | hover primary 7%; danger red after a separator | data order; dynamic sources; danger last | scroll | bottom sheet or anchored panel |

### Styles the inventory says are missing

| Proposed style | Look | Why it is not one of the six |
|---|---|---|
| `icon_row` | square icon buttons 28–32px, r5–9, no border, muted `#667085`/`#6b7280`, selected `--primary-light` + `--primary`; optional 1px dividers; optional live dot or count | tray tabs, launcher row, assistant header: toggles with state and badges, no labels. Could be `top_bar` with a `density: compact` parameter |
| `footer_bar` | phone bottom bar 52–62px, equal columns, icon pill 48×26 r999 over 10.5px/600 label, muted; optional centre 54px primary circle | project trays and contact Call/Text/Email already copy each other's CSS |
| `cta` | one button: pill 46 r999 14px/950 with primary shadow (New, New Project FAB); header 34 r10 11px/1000; welcome 46 r9 | a slot that accepts exactly one primary item (`max_items: 1`) and may float |
| `segmented` as an item kind | bordered group r10–12, pad 0–3, buttons 28–38, selected tint or white raised, icon-only 38–40 wide when narrow | view switches (36px measured), AppChrome strip (38), schedule (30 in r12), settings sub-tabs (36 pill), gallery density. Keep it an **item kind** with a style-level look, not a style |
| `compact_toolbar` | 20–30px icon buttons, r4–8, priority overflow into ⋮ keeping a minimum title width (96px) | row-level actions (list heads, column heads, rail viewers). Could be `section_toolbar` with `density: compact` |
| `selection_dock` | floating bar, 34 / r9 primary and transparent icons, count, More menu, danger | appears with a selection; context is the selected ids |
| `vertical_nav` | full-width rows 38 / r10, left aligned; primary tint selected; primary / danger variants | document viewer action rail, settings category nav (12px/850) |
| `chips` | 24–25px pill, 10.5–11px, tinted when on | search filters, header tags, context bar; mostly data display, locked |
| `dialog_footer` | right aligned, gap 8, r12 12px/1000, primary filled, danger `#b42318`, optional left spacer | decisions: `overlay: "none"`; converge onto the PlatformUI look |

Not slot styles: `window_chrome`, `field_controls`, `media_overlay` (except host action arrays), `banner`,
`status`, `tile_launcher`, `custom`, `dev`.

Parameters one style definition needs, from the above: height, radius, font size and weight, border, fill per
emphasis (default, primary, quiet, danger, active, done), label mode (full, icon, both, stacked), icon size,
gap and divider, badge kind (count, dot, pill), group order with a locked last group, overflow strategy and its
threshold by slot width, phone form (same, scroll, sheet, footer, "+" menu), `max_items`.

### Measured on dev (computed styles)

| Element | Desktop 1280 | Phone 375 |
|---|---|---|
| Left column app link `.fm-link` | h32, r10, 13px/950, gap 10 | h27 |
| Left column launcher `.sidebar-launcher-icon` | 28×32, no border, `#6b7280`, 15px | same |
| New button `#btnNewReq` | 221×46 pill | same, in the drawer |
| New menu row `.new-menu-item` | h37, r10, 12px/950 | same |
| Top bar `.ptb-bell` | 34×34 | 40×40 More; sheet rows 218×44 |
| My Projects view pills `.v-btn` | h36, segmented | 40×36 icon only |
| Project tab `.r-tab` | h32, 11px/800, padding 4×12; icon only (text 0px) with eight tabs | h42, 47–54 wide, icon over label |
| Project tray button | 32×30, r5, `#667085` | footer 74×60; centre camera 54 |
| Window control | 30×32, r6 | close 36×36, r11, 1px `#e4e7ec` |
| Operations header button | h24, r6, 1px `#d0d5dd`, 11px | 35–36 square |
| Operations rail tab `.sw-tabs button` | h35, 10px, selected primary 10% | no rail |
| Schedule view group / button | h36, r12, pad 3 / h28, r10, 11px/1000 | shared phone calendar toolbar |
| Money `.mn-btn` | h38, r10, 12px/800 | 44×44, r12 |
| Checklists tab `.fmcl-tabs button` | h34, r10, 10px/950, selected near-black `#101828` | h38, r11, 13px/950 |

The Checklists tabs are the one place a selected state does not use the organization's colour.

### Which points fall in which style

| Style | Points (plain = slot, * = locked, † = leave) |
|---|---|
| `cta` | S1, S39†, P15, P16†, P46†, C12 |
| `menu` | S2, S10*, S23, P2†, P7†, P8†, P14†, C21† |
| `segmented` | S3*, S4*, S37*, C20* |
| `left_column` | S5 |
| `icon_row` | S6, S34*, P17, C4, C6, C25* |
| `tile_launcher` | S7†, S8* |
| `dialog_footer` | S9*, S28*, S29†, S33†, S35†, P22†, P47*, P48*, C7†, C10†, C24*, C26*, C27†, C28*, C29*, C33*, C35* |
| `banner` | S11†, S12†, S25†, S26† |
| `window_chrome` | S13†, S24†, S31†, S32†, P1†, P3†, P4*, P5†, P18†, C1† |
| `top_bar` | S14, S15, S16, S17, S18, S22 |
| `chips` | S19*, P6*, P10* |
| `custom` | S20†, P23†, C34† |
| `status` | S21*, S30† |
| `dev` | S27† |
| `vertical_nav` | S36*, C19 |
| `app_header` | S38, P30, P34, P37, P39, P42, P43, P44, C2, C13, C15 |
| `field_controls` | P9†, P19†, P20†, P21†, C9†, C11†, C22† |
| `tab_strip` | P11, P12*, P13*, P28*, C3, C5* |
| `footer_bar` | P17, P35†, C6, C8 |
| `section_toolbar` | P24*, P25, P29*, P32*, P33*, P38*, P41*, P45* |
| `compact_toolbar` | P26*, P27, P40* |
| `selection_dock` | P31, C14, C23 |
| `media_overlay` | P36, C16*, C17†, C18†, C30†, C31†, C32† |

## Suggested migration order

1. Draw the data-shaped ones through the library with no visible change: P27, P30/P34/C13/C15 with P31/C14,
   C19, P36, P15, C12, C4.
2. Headers: P37, P42, P44, P43, then P25 (the closeout button) and P39.
3. Registries: P17/C6 with C8 (`footer_bar`), P11 with C3 (`tab_strip`, including P4's loading copy).
4. Shell: S2, S1, then S14–S18, S22, S23 together; S5 and S6 last.
5. Locked restyles (dialog footers) whenever the look is converged; nothing in "out".

## Migration list (every point)

| ID | Point | Style | Migrate | Difficulty | Why | Hidden by permission | Shots |
|---|---|---|---|---|---|---|---|
| S1 | New button | `cta` | slot | hard | identity and behaviour come from a flag; assigned-only rule; mirrored on phone | assigned-only; order_reports | [1280](slots-shell/shell-home-1280.png) [375](slots-shell/shell-home-375.png) |
| S2 | New menu | `menu` | slot | moderate | already data (CSV flag + document/form/flow sources); needs sources and ordering | order_reports | [1280](slots-shell/shell-new-menu-1280.png) [375](slots-shell/shell-new-menu-375.png) |
| S3 | Left column mode tabs (Apps/To Do/Channels/AI) | `segmented` | locked | moderate | tab and panel pairs, personal preferences | view_projects; assistant perms | [1280](slots-shell/shell-apps-menu-1280.png) [375](slots-shell/shell-apps-menu-375.png) |
| S4 | Left column section switches | `segmented` | locked | moderate | generated from S3; toggle group | same as S3 | [1280](slots-shell/shell-apps-menu-1280.png) [375](slots-shell/shell-apps-menu-375.png) |
| S5 | Left column app links, pins, sub-views | `left_column` | slot | hard | already an organization + personal registry with two drag systems |  | [1280](slots-shell/shell-home-1280.png) [375](slots-shell/shell-home-375.png) |
| S6 | Left column launchers (Settings, Apps, Help, account) | `icon_row` | slot | moderate | two layouts; account node is moved between them | Settings launcher | [1280](slots-shell/shell-home-1280.png) [375](slots-shell/shell-home-375.png) |
| S7 | Legacy More apps popover | `tile_launcher` | out | moderate | retire candidate |  |  |
| S8 | Apps overlay (tiles, footer buttons) | `tile_launcher` | locked | hard | own gestures, pins and frozen order; only footer buttons are slot material |  | [1280](slots-shell/shell-apps-menu-1280.png) [375](slots-shell/shell-apps-menu-375.png) |
| S9 | App catalog modal footer | `dialog_footer` | locked | moderate | busy states; footer derived from setup state |  |  |
| S10 | Account switcher menu | `menu` | locked | moderate | identity and sign-out; own blue palette |  | [1280](slots-shell/shell-profile-menu-1280.png) [375](slots-shell/shell-profile-menu-375.png) |
| S11 | Sidebar attention card | `banner` | out | trivial | already data; one action |  |  |
| S12 | Referral card and phone bar | `banner` | out | moderate | injects layout |  |  |
| S13 | Column compact toggle and resize edge | `window_chrome` | out | trivial | window mechanics; toggle disabled by constant |  |  |
| S14 | Top bar icon row (Assistant, Phone) | `top_bar` | slot | hard | five libraries insert by DOM id; phone More mirrors it |  | [1280](slots-shell/shell-home-1280.png) [375](slots-shell/shell-home-375.png) |
| S15 | To Do tray button | `top_bar` | slot | moderate | injected relative to siblings |  | [1280](slots-shell/shell-todo-1280.png) [375](slots-shell/shell-todo-375.png) |
| S16 | App Studio tray buttons | `top_bar` | slot | moderate | registry already; closest to the target |  |  |
| S17 | Messages button and dropdown | `top_bar` | slot | moderate | trigger trivial; rows are content |  | [1280](slots-shell/shell-messages-1280.png) [375](slots-shell/shell-messages-375.png) |
| S18 | Notifications bell and rows | `top_bar` | slot | moderate | trigger trivial; rows are content |  | [1280](slots-shell/shell-notifications-1280.png) [375](slots-shell/shell-notifications-375.png) |
| S19 | Search filter chips and offers | `chips` | locked | moderate | chips follow data sources; offers hard-coded | order_reports; manage_projects | [1280](slots-shell/shell-search-1280.png) [375](slots-shell/shell-search-375.png) |
| S20 | Top bar app-owned left slot | `custom` | out | hard | accepts any DOM node |  |  |
| S21 | Offline status pill | `status` | locked | hard | places itself among six hosts |  |  |
| S22 | Phone top bar (menu, app actions, New, search) | `top_bar` | slot | hard | apps pass a DOM node for actions; New hidden by CSS with top bar on | assigned-only | [1280](slots-shell/shell-home-1280.png) [375](slots-shell/shell-home-375.png) |
| S23 | Phone More sheet | `menu` | slot | hard | must become the overflow form of S14; re-files by DOM id |  | [375](slots-shell/shell-more-sheet-375.png) |
| S24 | Phone sheet chrome and drawer | `window_chrome` | out | trivial | close controls only |  | [375](slots-shell/shell-drawer-375.png) |
| S25 | Attention top banner | `banner` | out | moderate | single CTA from server entries | manage_billing (promo) |  |
| S26 | Support-mode banner | `banner` | out | trivial | must never be hideable |  |  |
| S27 | Dev console launchers | `dev` | out | trivial | own registry; dev only |  |  |
| S28 | PlatformUI dialogs and toast | `dialog_footer` | locked | moderate | easy renderer, but answers must not be hidden |  |  |
| S29 | Help card | `dialog_footer` | out | trivial | one link and close |  | [1280](slots-shell/shell-help-menu-1280.png) [375](slots-shell/shell-help-menu-375.png) |
| S30 | Refresh pill | `status` | out | trivial | system control |  |  |
| S31 | Boot retry and project route pre-cover | `window_chrome` | out | trivial | runs before bundles; pre-cover hard-codes tabs |  |  |
| S32 | Window chrome and tray tabs | `window_chrome` | out | hard | same as C1/C5/P1 |  |  |
| S33 | New payment modal | `dialog_footer` | out | moderate | payment form; payments rules |  |  |
| S34 | Assistant header, composer, settings tabs | `icon_row` | locked | hard | stateful, contextual buttons | manage_company_settings tabs | [1280](slots-shell/shell-assistant-1280.png) [375](slots-shell/shell-assistant-375.png) |
| S35 | Guided experience buttons and chips | `dialog_footer` | out | moderate | tour and setup navigation |  | [1280](slots-shell/shell-contacts-1280.png) [375](slots-shell/shell-contacts-375.png) |
| S36 | Settings category nav | `vertical_nav` | locked | hard | 13k-line file; permission and flag gates; deep links | many manage_* permissions | [1280](slots-shell/shell-settings-1280.png) [375](slots-shell/shell-settings-375.png) |
| S37 | Settings sub-tabs | `segmented` | locked | moderate | helper is data; legacy copies hand-written | as S36 |  |
| S38 | AppChrome headers, strips, pill tabs | `app_header` | slot | moderate | strip is data (natural renderer base); header actions are free HTML (hard) |  |  |
| S39 | App welcome Get Started | `cta` | out | trivial | single fixed call to action |  |  |
| P1 | Window controls | `window_chrome` | out | hard | shared window manager; Close must stay |  | [1280](slots-shell/project-docked-1280.png) |
| P2 | Dock placement menu | `menu` | out | moderate | geometry icon grid |  |  |
| P3 | Minimized project bar | `window_chrome` | out | trivial | restore and close |  |  |
| P4 | Loading shell header | `window_chrome` | locked | moderate | must paint from the same slot data before the frame loads |  |  |
| P5 | Title / details tray toggle | `window_chrome` | out | moderate | it is the title |  | [1280](slots-shell/project-details-tray-1280.png) [375](slots-shell/project-details-tray-375.png) |
| P6 | Header tags and stage chips | `chips` | locked | moderate | data-driven display mixed with two actions | stage chip: manage_projects | [1280](slots-shell/project-open-1280.png) [375](slots-shell/project-open-375.png) |
| P7 | Stage picker popover | `menu` | out | trivial | value picker |  | [1280](slots-shell/project-stage-picker-1280.png) |
| P8 | Property type menu | `menu` | out | trivial | value picker |  |  |
| P9 | Contact and address controls | `field_controls` | out | moderate | bound to form fields; DOM cloned between popover and form |  | [1280](slots-shell/project-contact-menu-1280.png) |
| P10 | Contact context bar | `chips` | locked | trivial | data pills |  |  |
| P11 | Project tab strip | `tab_strip` | slot | moderate | registry + organization order already; label fitting and split panes move into the library |  | [1280](slots-shell/project-open-1280.png) [375](slots-shell/project-open-375.png) |
| P12 | Report-order tab and cancel | `tab_strip` | locked | moderate | tab with attached action |  |  |
| P13 | Report view sub-tabs | `tab_strip` | locked | hard | two owners, strip moved between parents |  | [1280](slots-shell/project-tab-measurements-1280.png) [375](slots-shell/project-tab-measurements-375.png) |
| P14 | Tab split menu and dividers | `menu` | out | moderate | right-click docking |  | [1280](slots-shell/project-tab-menu-1280.png) [375](slots-shell/project-tab-menu-375.png) |
| P15 | Header primary action | `cta` | slot | trivial | already a one-item slot (setHeaderAction) | from permission-derived params |  |
| P16 | Tab help button | `cta` | out | trivial | floating help |  |  |
| P17 | Tray buttons / phone footer bar | `icon_row + footer_bar` | slot | moderate | registry exists; footer reparenting, camera and loading-shell copy |  | [1280](slots-shell/project-tray-notes-1280.png) [375](slots-shell/project-tray-notes-375.png) |
| P18 | Tray header, grip, agent close menu | `window_chrome` | out | moderate | no per-tray action slot today |  | [1280](slots-shell/project-tray-agent-1280.png) [375](slots-shell/project-tray-agent-375.png) |
| P19 | Notes tray controls | `field_controls` | out | moderate | composer and card menus, server can_* flags | server can_edit | [1280](slots-shell/project-tray-notes-1280.png) [375](slots-shell/project-tray-notes-375.png) |
| P20 | Activity / To Do / Messages / Call / Agent bodies | `field_controls` | out | moderate | shared widgets |  | [1280](slots-shell/project-tray-activity-1280.png) [375](slots-shell/project-tray-activity-375.png) |
| P21 | Details tray and measurement widget | `field_controls` | out | hard | order flow and form; guided tour hooks |  | [1280](slots-shell/project-details-tray-1280.png) [375](slots-shell/project-details-tray-375.png) |
| P22 | Phone order pager | `dialog_footer` | out | moderate | wizard footer; legacy parts removable |  |  |
| P23 | Legacy proposal chrome | `custom` | out | hard | deprecated: delete, do not migrate |  |  |
| P24 | Overview map head, cards, new-lead block | `section_toolbar` | locked | moderate | cards are tiles; lead actions trivial |  | [1280](slots-shell/project-tab-map-1280.png) [375](slots-shell/project-tab-map-375.png) |
| P25 | Operations action header | `section_toolbar` | slot | hard | animated and done states, own compact measuring, tour hooks | settings gear sections | [1280](slots-shell/project-tab-materials-1280.png) [375](slots-shell/project-tab-materials-375.png) |
| P26 | Operations column heading / footer | `compact_toolbar` | locked | moderate | per resource type conditions |  | [1280](slots-shell/project-tab-materials-1280.png) [375](slots-shell/project-tab-materials-375.png) |
| P27 | Operations list header actions with overflow | `compact_toolbar` | slot | moderate | JS array and measured overflow: best prototype |  | [1280](slots-shell/project-tab-materials-1280.png) [375](slots-shell/project-tab-materials-375.png) |
| P28 | Operations rail tabs and viewer toolbars | `tab_strip` | locked | moderate | tabs trivial (array); viewer toolbars moderate |  | [1280](slots-shell/project-tab-materials-1280.png) [375](slots-shell/project-tab-materials-375.png) |
| P29 | Requirements tray, quick start, phone pills | `section_toolbar` | locked | moderate | contextual, data pills |  | [1280](slots-shell/project-tab-materials-1280.png) [375](slots-shell/project-tab-materials-375.png) |
| P30 | Docs gallery toolbar | `app_header` | slot | moderate | toolbarActions already data; gallery shared with Photos and contacts |  | [1280](slots-shell/project-tab-docs-1280.png) [375](slots-shell/project-tab-docs-375.png) |
| P31 | Gallery selection dock | `selection_dock` | slot | moderate | built-ins plus host array |  |  |
| P32 | Documents engine list header | `section_toolbar` | locked | trivial | mostly reached by a hidden tab |  |  |
| P33 | Document editor bar and More menu | `section_toolbar` | locked | hard | state-driven hiding; phone menu clicks hidden buttons |  |  |
| P34 | Photos toolbar | `app_header` | slot | moderate | rides on P30 |  | [1280](slots-shell/project-tab-photos-1280.png) [375](slots-shell/project-tab-photos-375.png) |
| P35 | Take photos bar and camera shell | `footer_bar` | out | hard | bar trivial; camera is a full widget |  | [1280](slots-shell/project-open-1280.png) [375](slots-shell/project-open-375.png) |
| P36 | Photo / document viewer actions | `media_overlay` | slot | trivial | host action arrays already |  |  |
| P37 | Money header | `app_header` | slot | moderate | hard-coded twice (header and phone + menu) | canManageMoney | [1280](slots-shell/project-tab-money-1280.png) [375](slots-shell/project-tab-money-375.png) |
| P38 | Money metrics, schedule and ledger bar | `section_toolbar` | locked | moderate | filters and form controls; Add buttons trivial | canManageMoney | [1280](slots-shell/project-tab-money-1280.png) [375](slots-shell/project-tab-money-375.png) |
| P39 | Schedule header | `app_header` | slot | hard | segmented groups; tab, rail widget and phone forms; fixed order contract | manage_schedule | [1280](slots-shell/project-tab-schedule-1280.png) [375](slots-shell/project-tab-schedule-375.png) |
| P40 | Schedule secondary rows and popovers | `compact_toolbar` | locked | moderate | contextual | canEdit |  |
| P41 | Reports tab actions | `section_toolbar` | locked | moderate | driven by report status |  | [1280](slots-shell/project-tab-measurements-1280.png) [375](slots-shell/project-tab-measurements-375.png) |
| P42 | Comms header | `app_header` | slot | moderate | channel tabs array + Send menu |  | [1280](slots-shell/project-tab-comms-1280.png) [375](slots-shell/project-tab-comms-375.png) |
| P43 | Customer Portal head and share bar | `app_header` | slot | moderate | head trivial; share bar contextual |  | [1280](slots-shell/project-tab-customer-portal-1280.png) [375](slots-shell/project-tab-customer-portal-375.png) |
| P44 | Checklists head and tabs | `app_header` | slot | moderate | data tabs + head actions | canManageDefaults; crew_send | [1280](slots-shell/project-tab-checklists-1280.png) [375](slots-shell/project-tab-checklists-375.png) |
| P45 | Crew / sales / visit / signature tabs | `section_toolbar` | locked | moderate | hand-rolled; permission-derived params | can_take_payment, can_add_work, can_manage_followups |  |
| P46 | Tab promos / welcome | `cta` | out | trivial | same as S39 |  |  |
| P47 | Shared dialog helper | `dialog_footer` | locked | trivial | already data (same as S28/C24) |  |  |
| P48 | Hand-rolled project dialog footers | `dialog_footer` | locked | moderate | about ten families | settings tabs |  |
| C1 | Window manager controls | `window_chrome` | out | hard | gestures and modes; Close must stay |  | [1280](slots-shell/contact-window-1280.png) [375](slots-shell/contact-window-375.png) |
| C2 | Contact window header | `app_header` | slot | trivial | no action slot today; adding one is easy |  | [1280](slots-shell/contact-window-1280.png) [375](slots-shell/contact-window-375.png) |
| C3 | Contact view tabs | `tab_strip` | slot | moderate | near registry; ids wired to panes; order and labels not read from registry |  | [1280](slots-shell/contact-view-projects-1280.png) [375](slots-shell/contact-view-projects-375.png) |
| C4 | Contact trays | `icon_row` | slot | trivial | registry, nothing registered |  |  |
| C5 | Tray window tabs | `tab_strip` | locked | trivial | array |  | [1280](slots-shell/shell-todo-1280.png) [375](slots-shell/shell-todo-375.png) |
| C6 | Project tray buttons module | `icon_row + footer_bar` | slot | moderate | same as P17 |  | [1280](slots-shell/project-tray-notes-1280.png) [375](slots-shell/project-tray-notes-375.png) |
| C7 | Opening retry / close | `dialog_footer` | out | trivial | system |  |  |
| C8 | Contact Call / Text / Email bar | `footer_bar` | slot | moderate | 3 hard-coded buttons with enable rules |  | [1280](slots-shell/contact-window-1280.png) [375](slots-shell/contact-window-375.png) |
| C9 | Contact details inline buttons | `field_controls` | out | hard | bound to fields |  | [1280](slots-shell/contact-window-1280.png) [375](slots-shell/contact-window-375.png) |
| C10 | Profile photo dialog | `dialog_footer` | out | trivial | task buttons |  |  |
| C11 | Contact to-dos widget | `field_controls` | out | moderate | row controls in shared library | view_projects hides section |  |
| C12 | Contact Projects pane and New Project | `cta` | slot | trivial | only action slot of the pane |  | [1280](slots-shell/contact-view-projects-1280.png) [375](slots-shell/contact-view-projects-375.png) |
| C13 | Gallery toolbar (contact, project) | `app_header` | slot | moderate | same component as P30/P34 |  | [1280](slots-shell/contact-view-photos-1280.png) [375](slots-shell/contact-view-photos-375.png) |
| C14 | Gallery selection dock | `selection_dock` | slot | moderate | same as P31 |  |  |
| C15 | Contact Docs pane | `app_header` | slot | moderate | rides on C13 |  | [1280](slots-shell/contact-view-docs-1280.png) [375](slots-shell/contact-view-docs-375.png) |
| C16 | Media viewer bar and More menu | `media_overlay` | locked | hard | 4900-line file, three layouts; host actions slot only |  |  |
| C17 | PDF viewer toolbar | `media_overlay` | out | moderate | no host slot; tools built in |  |  |
| C18 | Image viewer tools | `media_overlay` | out | trivial | zoom buttons |  |  |
| C19 | Document viewer action rail | `vertical_nav` | slot | trivial | host actions array: good first slot |  |  |
| C20 | Contact import / settings sheet | `segmented` | locked | moderate | sub-tabs array + footer | manage_company_settings | [1280](slots-shell/shell-contacts-1280.png) [375](slots-shell/shell-contacts-375.png) |
| C21 | Contact type filter popover | `menu` | out | trivial | content is data |  | [1280](slots-shell/shell-contacts-1280.png) [375](slots-shell/shell-contacts-375.png) |
| C22 | Pickers (contacts, project selector, select list) | `field_controls` | out | moderate | comboboxes, not button rows |  |  |
| C23 | CRM merge bulk bar and popover | `selection_dock` | slot | trivial | bar is data per collection (apps inventory owns CRM) |  |  |
| C24 | PlatformUI dialogs | `dialog_footer` | locked | trivial | same as S28 |  |  |
| C25 | Assistant panel | `icon_row` | locked | hard | same as S34 | manage_company_settings tabs | [1280](slots-shell/shell-assistant-1280.png) [375](slots-shell/shell-assistant-375.png) |
| C26 | Appointment booking dialog | `dialog_footer` | locked | hard | wizard navigation |  |  |
| C27 | Payment intake | `dialog_footer` | out | hard | payment safety: keep fixed |  |  |
| C28 | People entity modal | `dialog_footer` | locked | moderate | declarative tabs/actions | needs -> permission gate |  |
| C29 | Partner sharing dialog | `dialog_footer` | locked | trivial | simple |  |  |
| C30 | Camera capture | `media_overlay` | out | hard | full widget |  |  |
| C31 | Video editor | `media_overlay` | out | hard | full widget |  |  |
| C32 | Document scanner | `media_overlay` | out | hard | full widget |  |  |
| C33 | Staff form and field visit footers | `dialog_footer` | locked | moderate | staff form trivial; visit moderate |  |  |
| C34 | Phone call-center modal | `custom` | out | hard | about 36 buttons |  |  |
| C35 | Other shared footers and popovers | `dialog_footer` | locked | moderate | restyle through a shared footer |  |  |

Other screenshots: [project-tray-todo-1280](slots-shell/project-tray-todo-1280.png), [project-tray-todo-375](slots-shell/project-tray-todo-375.png), [shell-viewer-newreport-org-1280](slots-shell/shell-viewer-newreport-org-1280.png), [shell-viewer-newreport-org-375](slots-shell/shell-viewer-newreport-org-375.png)

## Appendix A: portal shell, point by point

Source: worktree `slots-inv-shell-8b7d66` (HEAD 443657199). Read from code only; nothing run, nothing checked in a browser, tests not executed.
Paths: `idx` = public/portal/index.php; `core` = public/portal/scripts/core.js; `tb` = public/portal/scripts/topbar.js; `lib/` = public/libraries/. Tests: `T/` = public/v1/tests, `rt/` = tests/.
PERM = hidden by a permission (flag against AGENTS.md "App experience").

### Cross-cutting facts
- No shared button registry in the shell. Only data-driven sets: app registry (manifest + `FirstMateEmbeddableApps` + AppChrome subtabs), New menu (2 flags + doc types/forms/flows), attention banners (PlatformBanners sources), settings `settingsSections` array, guided experience definitions, dialog `choices`.
- Third parties inject by DOM id and order: topbar slots are inserted `.before()` a sibling (todo-tray.js 66-72, app-host.js 530-548); More-sheet items are `prepend`ed and re-filed by `data-more-group` (tb 173-192). A slot library has to own both.
- Phone breakpoint is a viewport query: 820px (shell), 800px (app-chrome), 760px (project pre-cover, shell sidebar), 1100px/820px (settings). Memory rule "layout by available space" is not followed here.
- Colour vars: `--primary`, `--primary-readable`, `--primary-dark`, `--on-primary`, `--primary-rgb`, `--sidebar`, `--sidebar-compact`, `--panel`, `--border`.
- Runtime `evaluateAccess` supports `permissionsAny/All` (lib/app-runtime/firstmate-embeddable-apps.js 681-685); no manifest or app.js under lib/apps declares them (grep). `launcherAppInExperience` (core 3483) filters only device/entitlement/organization_app_off.

### A. Left column

#### S1. New button (sidebar)
- Where: top of left column; `#btnNewReq` in `#newMenuWrap`.
- Code: HTML idx 2253-2258; `initNewMenu` idx 2678-3202 (`setButtonMode` 2857, `syncCreateAccess` 2840, click 3162).
- Declared: hard-coded button; label/behaviour from flag `platform.new_button_mode` (options also hard-coded in lib/apps/settings/company.js 1040-1066, mirror of v1/platform/capability_defs.ts). In-code `modes` map idx 2683-2692. Client default `'report'`.
- Kind: button, opens menu (mode `selector`) or runs one action directly; `off` hides.
- Style: `.btn-primary` idx 611-629: primary fill, `--on-primary`, radius 999px, padding 14px, 14px/950, primary-tinted shadow. 46px wrap on desktop (idx 726); compact sidebar morphs to icon (277-330).
- Visibility: flag mode; **PERM**: assigned-only users (access profile without view_projects/manage_projects) lose it (idx 2838-2851, also CSS 1112-1113); **PERM** `report` mode hidden without `order_reports` (2803-2809).
- Responsive: in phone drawer; thin column shows plus only.
- Tests: rt/portal-new-menu-drawer; T/account-access-browser; flag tests T/capabilities, signup-sandbox-*.
- Difficulty: hard. Single button whose identity is configuration, six re-render events, permission logic, mirrored by S10, labels depend on async catalogs.

#### S2. New menu popout
- Where: flyout right of S1 (`#newMenuPopout`), inside drawer on phones.
- Code: fallback HTML idx 2259-2268; `configuredMenuItems` 2814-2826, `renderMenuItems` 2827-2836, `itemAvailable` 2807, `runMode` 3140-3161; loaders 2724-2783.
- Declared: flag `platform.new_button_items` (CSV, order = list order); default `['project','contact','report']` (2801); plus dynamic `doc:<type>` (DocumentsAPI catalog), `form:<id>` (FirstMateStaffForms), `flow:<id>` (FirstMateFlows new_menu). Unlisted flows lead; unlisted forms follow `project`.
- Kind: menu (role=menu/menuitem), icon + label ("New " prefix stripped). No groups/separators.
- Style: `.new-menu-popout` 188px, radius 14px, blur; `.new-menu-item` min-h 38px, radius 10px, 12px/950, hover primary 7% (idx 637-683).
- Visibility: documents capability for doc items; **PERM** report needs order_reports; forms/flows not loaded for assigned-only.
- Behaviour: dispatches `fm:new-project-workflow` event; payment opens S33.
- Responsive: fixed position from button rect; max-height in drawer (2888-2898).
- Tests: rt/portal-new-menu-drawer; T/flows, forms-browser, lead-setup, platform-workflows (data).
- Difficulty: moderate. Already data-driven; need to model dynamic providers and ordering.

#### S3. Left column mode tabs (Apps / To Do / Channels / AI)
- Where: under New; `.sidebar-mode-tabs`.
- Code: HTML idx 2271-2276; core 2659-2692, 2861-2887, 2986-3027.
- Declared: hard-coded four; visibility classes on sidebar; defaults from personal prefs `left_column_apps/_todo_list/_channels/_agents`, `left_column_default_mode`.
- Kind: segmented tablist; fixed order.
- Style: idx 471-516: grid equal columns, full bleed (-14px), #f7f8fa, min-h 28px, 12px/950; active white + 2px inset primary underline; radius 0.
- Visibility: shown only if >1 mode; **PERM** To Do needs `view_projects` (core 2708); **PERM** AI needs any of use_assistant/view_projects/manage_projects/manage_company_settings (2715); Channels/AI also capability and not phone.
- Responsive: Channels and AI never on <=820; hidden in thin column and replaced by S4 while More apps open.
- Tests: T/sidebar-mode-contract, sidebar-behavior-browser, channels-sidebar-unread-browser.
- Difficulty: moderate (tab+panel pairing, personal prefs).

#### S4. Left column section switches
- Where: replaces S3 while the Apps overlay is open (`#sidebarSections`).
- Code: core 2889-2969.
- Declared: generated from the S3 four. Kind: toggle group (aria-pressed), last on one disabled; saves prefs.
- Style: `.fm-sidebar-section` min-h 28px, 12px/950, off = grey + strikethrough (core 4674-4688).
- Visibility: advanced_app_menu and >=2 offered sections; same **PERM** gates as S3.
- Responsive: none in thin/phone.
- Tests: T/advanced-app-menu-pins.
- Difficulty: moderate.

#### S5. App links, pins, subview links, reorder controls
- Where: `#sidebarMainLinks` in `#sidebarAppsPanel`; scroll arrows `#sidebarAppsScrollUp/Down`.
- Code: core `renderTabs` 4571-4887, `sortPortalTabs` 4407-4438, drag 4447-4543, `insertSidebarSubviewLinks` 4547-4569, `initSidebarAppScrolling` 4027-4074, `updateAdvancedAppPin` 3441, `portalAppPlacement` 2530; lib/left-column-pins/left-column-pins.js (subviews 65-84, `sidebarLink` 207-242, drag-to-pin 377-630).
- Declared: **registry** (app manifest, `portalTabId`, `placement` sidebar|more|settings|hidden, `order`); org data `app_placements`, `app_order`; personal pins preference (limit PIN_LIMIT); subviews from manifest `subviews` and `AppChrome.registerSubtabs`.
- Kind: nav links (`div.fm-link`, not buttons), per-row unpin button, up/down buttons, home marker, New/Setup pill, scroll buttons.
- Order: placement, `app_order`, in-use < setup < new, then `order`; subview follows its parent.
- Style: `.fm-link` 13px/950, padding 6px 2px, radius 10px, min-h 32px desktop, hover/active primary text only (core 4744-4771; quiet). Pin 28px r8; move buttons 22px; scroll control h22 gradient (idx 536-570).
- Visibility: App experience (device, roles), org switches, entitlement; pin controls need `platform.advanced_app_menu`.
- Responsive: thin column icon-only with instant tooltips (idx 299-383); drawer on phones; touch reorders in overlay, not column.
- Tests: rt/portal-sidebar-order, rt/sidebar-tooltip-pills-browser, T/left-column-pins-browser, sidebar-overflow-ui-contract, app-placement-ui-contract, sidebar-behavior-browser; T/app-experience*.
- Difficulty: hard (already a de facto slot with org and personal layers, two drag systems, panel lifecycle tied to rendering).

#### S6. Left column bottom launchers (Settings, Apps, Help, account)
- Where: `#sidebarBottomLinks`.
- Code: core `renderSidebarLaunchers` 4092-4405; `settingsAvailable` 4076-4090.
- Declared: hard-coded construction; layout from flag `platform.sidebar_footer_layout` (stacked|inline).
- Kind: icon buttons with 1px dividers (iconRow), or full-width `div[role=button].fm-link.bottom` rows.
- Order: Settings | Apps | Help (| account when inline). Apps label "Apps"/"More apps"; New pill.
- Style: `.sidebar-launcher-icon` 28x32, no border/bg, #6b7280, 15px (core 4632, quiet icon-only); divider 22px.
- Visibility: Apps needs capability `platform.more_apps`; **PERM** Settings hidden unless a permission in `SETTINGS_PERMISSIONS` or a personal page (core 4079-4090, 4112); Help always.
- Responsive: vertical stack in thin column (core 4732-4736).
- Tests: T/sidebar-footer-layout-browser, settings-launcher-access-browser, support-entry-browser.
- Difficulty: moderate-hard (two layouts, preserved account node moved between containers).

#### S7. More apps popover (legacy, advanced menu off)
- Where: popover above Apps launcher, `.fm-more-apps-popover`.
- Code: core 4176-4309.
- Declared: capability catalog (`appCatalogEntries` 3200-3235, `kind:"app"`, discoverable, off) + hard-coded Assistant tile with pin + footer "Manage my apps".
- Kind: menu grid tiles; close button.
- Style: `.fm-more-app` transparent, r10, 11px/850, 52px icon r13 (core 4715-4742).
- Responsive: >=821 anchored fixed popover with computed columns.
- Tests: T/app-placement-ui-contract, support-entry-browser.
- Difficulty: moderate (retire candidate).

#### S8. Apps overlay (advanced app menu)
- Where: full overlay right of column, `.fm-advanced-apps-overlay`.
- Code: core 3482-4025 (`appLauncherEntries` 3498, `renderAdvancedAppMenu` 3556, footer 3631-3639, width switch 3634); left-column-pins `overlayTileExtras` 246-273, `bindOverlay` 291.
- Declared: TabRegistry + `launcher_app_ids` from app experience; subviews from S5.
- Kind: tiles (open), pin toggle, status pills, subview chevron + subview rows (open/pin), Thin|Wide segmented, close, footer "Edit pins"/"Done" toggle and "Manage apps and features".
- Order: pinned (app_order) then A-Z; frozen while open.
- Style: dark scrim rgba(3,8,18,.86); tiles #f2f4f7 r16 JS-sized; footer buttons quiet translucent r10 10px/900; width segmented 32px (core 4667-4711).
- Visibility: `platform.advanced_app_menu`; manage button not gated here.
- Responsive: <=820 or `.is-compact` 3-6 columns, width switch hidden, footer buttons 44px; long press edits.
- Tests: T/advanced-app-menu-pins, more-apps-touch-reorder-browser, left-column-pins-browser; rt/more-apps-phone-density.
- Difficulty: hard.

#### S9. App catalog modal
- Code: core 3281-3421. Declared: hard-coded footer from entry state: Cancel (ghost), Set Up (primary), Turn Off (danger) or Add (primary); X.
- Style: `.fm-app-catalog-btn` ghost/primary/danger (CSS in `ensureAppCatalogModalStyles` from 3282). Opened from S7/settings.
- Visibility: capability + setup state. No permission check in the modal itself (server decides). Responsive: modal width min(1120px).
- Tests: none specific found. Difficulty: moderate (async busy states).

#### S10. Account switcher: trigger, menu, login modal, changed-account notice
- Where: `#accountSwitcherButton` (footer or inline in S6); menu `.fm-account-switcher-menu`. There is no separate profile menu or organization switcher: this is both.
- Code: trigger idx 2303-2310; lib/account-switcher/account-switcher.js renderList ~220-260, error 214, login modal ~291, CSS 392-398, changed notice ~440-470.
- Declared: HTML-string menu; accounts from server; actions hard-coded: Add another account, Sign out of all, per-row kebab → Sign out/Remove; header close.
- Kind: button → popover dialog + nested menu; alertdialog "Back to X" / "Continue as Y" (primary).
- Style: trigger full width r12, hover #f1f3f4, 30px avatar; menu r14, **hard-coded Google-blue palette** (#1a73e8, #e8f0fe), not brand vars.
- Visibility: always. Responsive: <=720 menu full width bottom.
- Tests: T/account-switcher-ui-contract, account-access-browser, account-org-browser, account-signout-browser.
- Difficulty: moderate.

#### S11. Sidebar attention card
- Where: `#sidebarAttentionSlot`.
- Code: lib/platform-banners/platform-banners.js `renderSidebar` 438-472; CSS idx 1005-1021 + library 318-327.
- Declared: **registry/data**: PlatformBanners server entries + `registerClientSource`; one top entry per surface.
- Kind: card button + dismiss X. Tone classes orange/primary/danger/neutral (3px left border).
- Visibility: entry `visible_surfaces`, dismiss state. Hidden in thin column.
- Tests: rt/platform-banners-session; T/sidebar-overflow-ui-contract, onboarding-company-name-browser.
- Difficulty: trivial-moderate (already data; card is one action).

#### S12. Referral card and mobile referral bar
- Where: inserted before `.sidebar-footer` (`#referralSideCard`); fixed bottom bar on phones (`#referralMobileBar`).
- Code: lib/apps/referrals/app.js ensureUI 305-372, setVisible 373, start ~495; modal 340-360 (Copy primary, Share, X).
- Declared: DOM injection; copy by flag variant `firstmeasure.referral_offer`.
- Kind: icon button. Visibility: flag `firstmeasure.referral_program_banner`. Responsive: bar <=820.
- Tests: none found. Difficulty: moderate (shifts layout, `--referral-mobile-inset`).

#### S13. Column chrome: compact toggle and resize edge
- `#sidebarCompactToggle` idx 2314; core `SIDEBAR_EXPAND_CONTROL=false` (81) **removes the toggle** (266). `#sidebarResizeEdge` (separator) 2313; handlers core 267-345.
- Style: 22x38 tab (idx 229-253). Desktop only.
- Tests: rt/sidebar-expand-control, T/sidebar-behavior-browser.
- Difficulty: n/a; window chrome, recommend excluding from slots.

### B. Desktop top bar (`#platformTopbar`, shown by flag `platform.top_bar`, tb 804-812)
DOM order: app-left slot, search, [custom tray slots], [To Do], assistant, phone, messages, notifications. Offline pill is inserted before search. Hard-coded order; extras anchor relative to To Do/phone/assistant.

#### S14. Icon button row (container) incl. Assistant and Phone
- Code: idx 2318-2351; visibility tb 544-552, 787-802; clicks tb 1764-1900; phone lib/apps/comms/phone-tray.js 292-295.
- Declared: hard-coded HTML slots.
- Style: `.ptb-bell` 34x34 circle, 1px rgba(0,0,0,.10), white, #344054, hover primary-readable (idx 867-880); bar 46px, gap 12px (752); `.ptb-count` 17px primary badge (881-899). Tooltips `data-fm-tooltip`.
- Visibility: assistant capability `apps.assistant`; phone `apps.comms` flag + calls settings enabled.
- Responsive: hidden <=820; mirrored into More sheet (S22).
- Tests: T/mobile-topbar-trays-browser, header-phone-placement-browser, phone-tray-browser, guided-experiences-flow-browser.
- Difficulty: hard (DOM-id coupling across five libraries and phone mirroring).

#### S15. To Do button (injected)
- lib/platform-action-items/todo-tray.js `install` 66-85. `#platformTodoSlot/#platformTodoBtn`, plus `#mobilePlatformMoreTodos`. Tray tabs: one ("Today") via `trayWindow` (50), tab bar hidden when <2.
- Visibility: capability `topbar.todos` and top bar on.
- Tests: T/todo-tray-browser, project-todo-tray. Difficulty: moderate.

#### S16. Custom app tray buttons (App Studio)
- lib/app-host/app-host.js `registerTray` 487-575; `.fm-custom-tray-slot`, `#fmCustomTrayMore_<id>`.
- Declared: **registry** (app manifest surface: title, icon, width); badge from app.
- Visibility: `visibleHere(surface)` + top bar. Tests: T/app-studio-browser, app-host-browser. Difficulty: moderate (closest to target model).

#### S17. Messages button and dropdown
- idx 2331-2340; tb 598-786. Items: `.ptb-msg-row` (div role=button), generated from channels inbox.
- Visibility: `apps.channels` and `topbar.messages` capability + ChannelsAPI.
- Style: menu 400px (idx 901-919). Phone: bottom panel sheet via `sheetify`.
- Tests: T/channels-messages-only-browser, mobile-topbar-trays-browser. Difficulty: moderate (trigger trivial; rows are content).

#### S18. Notifications bell and list buttons
- idx 2341-2350; tb 1567-1760. Per-row icon dismiss `.ptb-note-dismiss` (26x26 r6, green hover, idx 958-966), restore `.ptb-note-restore` (min-h 27px, 980-983), dismissed `<details>`, pinned attention rows (1593-1612).
- Data: PlatformNotifications + banners; `manual_dismissible`.
- Visibility: always with top bar. Tests: T/notification-browser, mobile-topbar-trays-browser. Difficulty: trivial trigger / moderate rows.

#### S19. Global search: filter chips, results, "no match" offers
- Inputs idx 2320-2324 and 2181-2185; tb 1178-1207 (filters), 1236-1256 + 1396 (offers), 1440-1500 (results).
- Declared: filters from `FirstMateArtifactSearch.available()` (scripts/topbar-artifacts.js); offers hard-coded three (report, project, contact).
- Kind: toggle chips (24px pill, active primary tint, idx 822-825); row buttons.
- Visibility: **PERM** offers need `order_reports` (project, report) / `manage_projects` (contact) (tb 1222-1238); flags report_orders, contacts; assigned-only.
- Tests: T/topbar-search-offers-browser, global-search-types. Difficulty: moderate (chips/offers); results rows not slot material.

#### S20. App-owned left slot `#platformTopbarAppLeft`
- tb 563-581 `Portal.topbar.mountLeft/releaseLeft` (single owner). Users: lib/apps/documents/studio.js ~1795, lib/apps/web-editor/app.js ~360.
- Kind: arbitrary DOM node (their headers with buttons). Falls back into app when top bar hidden.
- Tests: none specific found. Difficulty: hard (custom).

#### S21. Offline status pill
- lib/platform-offline/offline-ui.js `chromeHost` ~630-655, `placeIndicator` 657, `renderIndicator` 667; CSS 299-335.
- Hosts in priority: project window, mobile logo, topbar (before search), sidebar (before footer), shell header, float bottom-left.
- Kind: `.fmo-pill` status button (min-h 30px pill; tones offline/attention/signin/good) opens tray; container queries.
- Visibility: connection/queue state. Tests: rt/offline-ui-browser. Difficulty: hard to slot (self-placing); recommend a slot that accepts a status item.

### C. Phone chrome (<=820)

#### S22. Mobile top bar and header actions
- idx 2165-2239; `Portal.mobileHeader` core 3031-3121; search toggle tb 102-163.
- Items: hamburger `#mobMenuBtn` (drawer), app-owned actions `#mobTabActions` (apps pass a DOM node; styled 36px r10 transparent, idx 1107), New `#mobNewReqBtn` (40x40 primary r12, idx 1114-1129; mirrors S1, idx 2668-2676), search toggle (40px; only when app declares `presentation.phoneSearch:"icon"`).
- **Fact:** `.mobile-topbar.topbar-enabled .mob-new-req{display:none}` (idx 1140): with top bar on, New is only in the drawer. Hidden also for assigned-only (**PERM**).
- Layout: grid 40px/1fr/40px, 56px; 104px with search row.
- No bottom tab bar exists in the portal shell; "bottom" UI is the sheets and referral bar.
- Tests: T/mobile-shell-browser, mobile-topbar-trays-browser, header-phone-placement-browser. Difficulty: moderate (hamburger/New/search), hard (`mobTabActions` node API).

#### S23. More (kebab) sheet
- idx 2216-2238; tb 165-278, 516-542, 1764-1830; CSS idx 1145-1215 overridden by injected `#ptb-more-style` (tb 246-266).
- Items: AI Assistant, Messages, Notifications, Phone (static HTML) + injected To Do (S15), custom trays (S16), Dev tray/Dev console (S27). Items proxy by clicking the desktop button.
- Order/groups: `data-more-group` work/inbox/tools plus per-item messages/notifications cards; `MORE_ORDER` array (tb 173-174). `MORE_GROUPS` maps Phone to `inbox`.
- Dead mapping: `#mobilePlatformMoreGuides` "Setups" referenced (tb 180-182), nothing creates it.
- Style: top dropdown width min(228px), item min-h 44px, 28px primary icon square, count badge; button morphs to X.
- Visibility mirrors desktop slot `hidden` (MutationObserver).
- Tests: T/mobile-topbar-trays-browser, mobile-shell-browser, dev-tray-browser, todo-tray-browser. Difficulty: hard (should become the overflow rendering of S14).

#### S24. Phone sheet chrome and drawer
- tb 281-427 (`sheetify` adds grip + head + `.ptb-sheet-close` 34px r10; public `Portal.topbar.phoneSheet`); drawer idx 2646-2677 and 3204-3217 (open/close, backdrop `#sidebarBackdrop`); phone agent bar tb 429-514.
- Difficulty: trivial (close only); dialog chrome, likely not a slot.

### D. Banners, dialogs, overlays

#### S25. Attention top banner
- platform-banners.js `renderTopbar` 387-436, `applyEntryAction` 223-244, CSS 256-336. `#fmAttentionTopbar`.
- Buttons: CTA (34px white pill, `.fm-attention-topbar-cta`; 30px phone) + dismiss (30px r10 outlined). One entry shown.
- Data: server entries/client sources (lib/apps/promo-inject/app.js 399-429: **PERM** `manage_billing` gate ~606-609, flag `firstmeasure.bonus_upfront_match`). Actions: `open_payment_setup`, `onCta`, route.
- Tests: rt/platform-banners-session. Difficulty: moderate (single CTA model; would extend to a button list).

#### S26. Support-mode (impersonation) banner
- idx 2093-2161: inline-styled "End Session" button (white, r6). Server-rendered when impersonating; offsets layout 44px.
- Tests: T/customer-impersonation (server only). Difficulty: trivial (should likely stay fixed/non-hideable).

#### S27. Dev console launchers
- lib/dev-console/dev-console.js `build` 130-155 (`.fm-dc-strip` right edge, 20px; <=640 a 120px tab, dev-console.css ~220-224), rail buttons from `SECTIONS` + `register()` registry (156-172), `phoneEntry` 262-276; quick-tray.js 40-50, 284-354; loaded by portal/signup-sandbox/devbar.js 448.
- Visibility: development + tools audience (server `state.access`). Phone: shake or More items.
- Tests: T/dev-console-dock-browser, dev-tray-browser, dev-console. Difficulty: out of scope recommended (dev-only, own registry, must not be org-editable).

#### S28. PlatformUI dialogs (alert/confirm/choose/prompt) and toast
- lib/platform-ui/platform-ui.js `dialog` 511-595, CSS 88-100, API 597-641 (also overrides window.alert/confirm/prompt). Toast X `#fmToastX` 123 (and core 2375).
- Declared: **JS array** `choices` {label,value,primary,danger,default} or OK/Cancel.
- Style: `.fm-dialog-btn` outlined white r12 12px/1000, `.primary` primary-readable fill, `.danger` #b42318; right aligned, wrap. Focus rules `defaultFocusTarget` 469-495.
- Tests: rt/platform-dialog-front-browser; T/modal-backdrops-browser. Difficulty: moderate: easy renderer, but semantic buttons that organizations should not hide.

#### S29. Help card
- lib/apps/help/app.js: close X, mailto link; `FirstMateHelp.toggle` from S6. `#fmHelpPopup`. <=820 bottom-left. Test T/support-entry-browser. Trivial.

#### S30. Refresh (update) pill
- lib/live-assets/live-assets.js `drawRefresh` ~185-220: `#fm-live-assets-refresh`, Refresh (24px) + Not now (18px), dark capsule bottom-left, icon-only, inline styles; used for live files and releases. No install/PWA prompt exists (no `beforeinstallprompt`).
- Tests: rt/live-layer. Trivial; recommend excluded (system control).

#### S31. Boot cover retry and project route pre-cover
- idx 1925-1985 `.fm-boot-retry` (40px primary r10, only slow state); idx 2000-2091 pre-cover fake tabs (spans, server PHP array `$projectRouteTabs`) + close `×`.
- Tests: T/portal-boot-cover; rt/portal-boot-recovery. Trivial; exclude (pre-bundle). Note pre-cover hard-codes the project tab list.

#### S32. Shared window chrome
- lib/window-manager/window-manager.js 568-582 (place, minimize, maximize, close, modal/floating/fullscreen), dock context menu ~700-716; window-shell.js `trayWindow` tabs 143-159, `.fm-shell-sidebar-toggle` 202, shell tray buttons 286-296 (definitions registry). Used by shell trays (To Do, phone, custom, assistant).
- Declared: JS arrays/registries. Difficulty: hard; window chrome, probably exclude; tray tabs are a real tab row.

#### S33. New payment modal (defined in idx)
- idx 2938-3139: close "x" (36px dark), search result buttons, Clear, method buttons (Card/ACH/saved, `.fm-payment-method.active` green), intake `successActions` [Print receipt, Close(primary)], submit "Run Payment". Inline CSS 2946-2951; <=820 one column.
- Visibility: reachable only via New menu; rails from server.
- Tests: none found in idx. Difficulty: exclude or moderate (form controls; payments rules).

#### S34. Assistant surface header, composer, settings tabs
- lib/platform-assistant/platform-assistant.js header 694-707 (history, visuals, board side, pin, close, new side chat, settings), composer 727-737 (attach + menu, mic, voice, mute, end, send), message actions 1091-1145, agent actions 1201-1204, nav 1394-1399, settings tabs 1507-1535 (JS array: Personalization, Agents, Memory; **PERM-like** `canManage` adds Capabilities, Company agents, Advanced).
- Style: `.fma-icon-btn`, `.fma-btn(.primary/.danger)`, `.fma-compose-icon`, `.fma-action`.
- Launchers: S14/S23; sidebar AI tab S3.
- Difficulty: hard (stateful, many contextual buttons).

#### S35. Guided experience buttons and launchers
- guided-experiences.js tour popover 1258-1345 (X, Back link, action, Next primary; `.gx-b` 32px r9 CSS 1003-1007); suggested-question chips injected above assistant composer 1505-1535 (`.gx-faq`, More; data from server FAQs); guided-setup.js footer 322-332 (`.gxs-btn` 40px r11, primary/ghost); guided-announcement.js "Try It Now" `.gxa-try` + X. tab-guides.js `syncHelp` 255-278 `.fm-tab-help` is removed when FirstMateGuides exists (290), effectively unused.
- There is no persistent shell launcher; setups start from app welcome, app catalog, phone tray, scheduling, assistant chips.
- Declared: definitions (data). Tests: T/guided-experiences-flow-browser, guided-experiences-browser. Difficulty: chips moderate; tour/setup footers exclude.

### E. Settings navigation and shared headers

#### S36. Settings category nav
- lib/apps/settings/company.js `settingsSections` array ~1406-1440 (id, allowed, icon, title, term, parent), gates 1340-1400, `sectionTabHtml` ~3744, markup ~3750-3770 (`nav.cs-tabs`, search, search clear). Second gate list ~13327 duplicates flags/permissions.
- Declared: **JS array** in one app file; order = array order; `parent` nests.
- Kind: vertical tablist >=1101; horizontal scroll strip <=1100 (CSS ~1893-1903) and <=820 square tabs with 3px underline (~2982-3035).
- Style: `.cs-tab` ~1850-1868: r10, 12px/850, active primary 9% tint.
- Visibility: **PERM** extensively (manage_company_settings, manage_feed, manage_channels, manage_company_users, manage_payroll, manage_report_settings, manage_billing, use_assistant/view_projects, billing perms) plus flags and `appBelongsInSettings` placement. These are pages, not apps, but they are permission-hidden.
- Tests: T/settings-layout-contract, settings-search-contract, settings-search-dropdown-browser, settings-launcher-access-browser; T/company-settings-*, settings-search-{engine,grouping,ranking}.
- Difficulty: hard (13k-line file, permission/flag logic, deep-link aliases, embedded mode).

#### S37. Settings sub-tabs
- lib/settings-pages/firstmate-settings-pages.js `ensureSubTabStyles` 77-86, `subTabs` 97-117, `bindSubTabs` 119: `nav.fm-settings-subtabs` pill segmented (36px, active white shadow). Declared: JS items {id,label,icon,badge}.
- company.js also restyles legacy variants to match (`.crm-subtabs,.cti-subtabs,.fb-subtabs,.lc-subtabs,.fmcos-tabs,.cu-subnav,.wf-subtabs,.cs-pb-tabs,.li-subtabs,.cap-views`, ~1883-1886) and hand-writes some (Money 5515-5520, Reports 11123 uses `.cs-btn`, Price book 4159-4163, billing 3814).
- Slot `.cs-subtabs-slot`. Tests: as S36, T/people-settings-browser. Difficulty: helper trivial; legacy hand-written moderate.

#### S38. AppChrome headers, tab strips, pill tabs (shared mechanism)
- lib/app-runtime/app-chrome.js: CSS 15-76, `header` 80-82 (`tabs`,`actions`,`strip`,`row` are raw HTML strings), `tabStrip` 86-91 (items {id,title,short,icon,attribute}), `fitStrip` 96-114, `tabs` 138-142, `settingsTabs` 143-145, `registerSubtabs/subtabs` 146-158, `registerGroup` 159-181, layout form/dialog 192-215 (`[data-app-layout-open]`, Save layout).
- Declared: **registry** (groups, subtabs) + org placements (`/app-groups`: group|standalone|both|hidden, default). Members filtered by app access.
- Kind: segmented strip >=801 (38px, r10 ends, active primary 10%); phone full-width 46px / stacked 52px under 600px; header action buttons 34px r8 600 outlined; `.app-tabs` quiet pill.
- Overflow: full -> short -> icons (+tooltips) -> horizontal scroll.
- Users: AppChrome calls in financials, payroll, chat, comms/workspace (each app inventory covers content).
- Tests: rt/app-chrome-subtabs, rt/app-tab-strip-browser; T/app-header-isolation-browser, app-groups-browser.
- Difficulty: moderate for strip (already data, natural slot renderer base); hard for header `actions` (free HTML + app-owned handlers).

#### S39. App welcome "Get Started"
- lib/app-runtime/app-welcome.js `renderWelcome` 81-88, `mountWelcome` 179-216. One `.faw-start` (46px r9 primary, Montserrat; full width <=370 container). Data from offers (config library `app_welcome`); shown by entitlement. Test T/app-welcome-browser. Trivial (single CTA; keep fixed).

### Excluded/minor
Promo bonus modal buttons (promo-inject 372-443), onboarding wizard (full screen), signup-sandbox devbar, app-download retry (phone-features/app-download.js 22), window-manager retry (238), tab-loading panels, settings content toolbars.

### Permission-hiding summary (flag)
S1/S2/S22 (assigned-only, order_reports) · S3/S4 (view_projects, assistant perms) · S6 Settings launcher · S19 search offers · S25 promo (manage_billing) · S34 canManage tabs · S36 settings sections.

### Screenshot selectors on dev.1m8.ai/portal/
Desktop: `#mainSidebar`, `#btnNewReq` then `#newMenuPopout`, `.sidebar-mode-tabs`, `#sidebarSections` (open Apps), `#sidebarMainLinks`, `#sidebarBottomLinks`, `[data-launcher="more"]` -> `.fm-advanced-apps-overlay` or `.fm-more-apps-popover`, `[data-catalog-app]` -> `.fm-app-catalog-modal`, `#accountSwitcherButton` -> `.fm-account-switcher-menu`, `#sidebarAttentionSlot`, `#referralSideCard`, `#platformTopbar`, `#platformTodoBtn`, `#platformAssistantBtn`, `#platformPhoneBtn`, `#platformMessagesBtn`/`#platformMessagesMenu`, `#platformBell`/`#platformNotificationMenu`, `#platformGlobalSearch` -> `#platformSearchResults` (`.ptb-search-filter`, `.ptb-search-offer`), `#platformTopbarAppLeft` (Doc Studio / web editor), `.fmo-pill` (go offline), `#fmAttentionTopbar`, `[data-launcher="help"]` -> `#fmHelpPopup`, `.fm-dc-strip`, `.fm-dialog`, `.fm-payment-modal` (New > Payment), `#tab_company_settings .cs-tabs`, `.fm-settings-subtabs`, `app-tab-strip`, `[data-app-header="shared"]`, `.fm-app-welcome .faw-start`, `#fm-live-assets-refresh`.
Phone (<=820): `.mobile-topbar`, `#mobMenuBtn` -> `#mainSidebar.mob-open`, `#mobNewReqBtn` (top bar off only), `#mobileSearchToggle`, `#mobilePlatformMoreBtn` -> `#mobilePlatformMoreMenu`, `#mobilePlatformMessagesMenu`, `#mobilePlatformNotificationMenu`, `#mobilePlatformTodoSheet`, `#referralMobileBar`.

## Appendix B: project window, point by point

Source: worktree slots-inv-shell-8b7d66. Static read only; nothing run, no browser. Paths relative to `public/` unless noted. `app.js` = `libraries/apps/project-request/app.js`. Line numbers are approximate to the function/markup start. Items marked "(unverified)" were not traced to the end.

### 0. Cross-cutting facts

- **Frame / selectors.** On dev the window is `.fm-project-window-layer iframe` (frame `name="fm-project-window:<token>"`, created `libraries/window-manager/project-windows.js:224,313`). Inside the frame the root is `#rOverlay`. Docked split panes are further iframes `fm-project-pane:<token>` inside `#rOverlay .r-project-docked-pane iframe` (their own header hidden: `html.project-content-pane .r-window-bar{display:none}`). All selectors below are inside the window frame unless marked [portal].
- **No shared button component.** Each surface has its own family: `.r-tab`, `.modal-shell-*`, `.fm-window-controls`, `.fm-project-tray-tabs`, `.mn-btn`, `.fmdx-btn`, `.pf-toolbar-action/.pf-upload`, `.mt-*`, `.r-schedule-*`, `.fmco-*`, `.cpo-btn`, `.fmcl-*`, `.crew-btn`, `.sales-btn`, `.r-pending-*`, `.fm-dialog-btn`. Typical heights 26/30/32/34/36/38/44px; radii 4 to 14px. Primary is almost everywhere `background:var(--primary,#d93025);color:var(--on-primary,#fff)`; selected/tinted `rgba(var(--primary-rgb),.1)` + `var(--primary-readable)`; neutral border `#d0d5dd` or `rgba(15,23,42,.12)`; danger `#b42318`.
- **Visibility of tabs** is App experience (registry `v1/platform/app-experience/registry.ts` ~175-215 project views) + organization capabilities. `show_as_tab` option (map, measurements). Buttons inside apps are gated variously; permission-based hiding is listed in section "Permission hiding".
- **Header stylesheets stack.** The window bar is styled by three layers that override each other: `app.js` CSS (~l.450-1129, 3258-3300), `window-manager/project-layout.js` styles() (`.project-layout-prototype`), and `window-manager/window-shell.js` styles() (`.fm-shell-*`, many `!important`). Effective desktop: `grid-template-columns:minmax(0,1fr) auto auto auto; rows 36px + 32px`. A slot renderer must replace all three.

### Window chrome

#### P1 Window controls (place / modal / floating / maximize / minimize / close)
- Where: header row 1 top right, `.r-window-bar-actions .fm-window-controls`.
- Files: `window-manager/window-manager.js` attach() 521; button creation ~573-581; chrome() 583 (labels, order, hidden, aria-pressed). Configured by `app.js` ensureProjectWindow() 3231 (`customChrome`, `presentationModes:true`, `allowFullscreen:false`, `titleMenu:false`, `controlsHost`).
- Declared: hard-coded JS array `[['place','table-columns'],['minimize','minus'],['maximize','expand'],['close','xmark']]` + presentation modes array (modal, floating, fullscreen; fullscreen omitted). `data-window-action`.
- Kinds: icon buttons; modes act as a segmented group via aria-pressed.
- Order: CSS `style.order` (modal 0, floating 1, place 2, maximize 3, fullscreen 4, minimize 5, close 7).
- Style: icon-only 30x32, radius 6 (shell) / 0; pressed `#e4e7ec`; close hover `#d92d20` white. (A 4x2 grid rule in app.js ~3270 is overridden by project-layout's flex.) Mobile: only close, 36x36 radius 11 (window-shell l.72).
- Legacy `#rFullscreenToggle` and `#rMapCloseX` (`.modal-shell-btn` 42x47) and `#rMobileClose` exist but are `display:none` under `.window-managed`; used only when no window manager.
- Visibility: window mode/mobile only. Responsive: `data-window-mobile` (top viewport <=760px).
- Tests: tests `window-manager-*-browser`, v1 `window-manager-browser`, `window-shell-browser`, `project-chrome-browser`.
- Selectors: `.fm-window-controls button[data-window-action="close"]`.
- Difficulty: hard (shared manager for all windows; gestures, mode logic, ordering inline).

#### P2 Dock placement menu / window title menu
- Where: popup from right-click on the place button (title menu disabled for projects).
- Files: window-manager.js showMenu() 703-727. Items hard-coded: 6+ placement icon buttons (`.fm-window-dock-options`, SVG, 34x32, `hr` separator); text items (Float, Close, Modal, Fill workspace) only when not dockOnly.
- Style `.fm-window-menu` radius 10, 13px. Visibility: not on mobile. Tests `window-manager-title-menu-browser`.
- Difficulty: moderate (geometry-specific icon grid; custom item kind).

#### P3 Minimized project bar [portal document]
- Files: project-windows.js ~495-505 (`.fm-project-minimized-bar`): title button (restore), restore icon, close icon. Hard-coded. Second variant: window-shell/project-layout minimized header (identity + restore + close). Agent live state swaps title icon (~l.463).
- Tests `window-shell-minimized-identity-browser`, `window-manager-minimized-docks-browser`.
- Selectors [portal]: `.fm-project-minimized-bar button`. Difficulty: trivial.

#### P4 Loading shell header (placeholder tabs/trays/controls) [portal]
- Files: project-windows.js ~311-331, CSS ~36-60 and window-shell l.91-97. Duplicates identity trigger, one hard-coded "Overview" tab, tray buttons from `FirstMateProjectTrays.definitions()` (disabled), controls from the manager. Also `portal/index.php` route precover paints same geometry (comment in window-shell l.78).
- Difficulty: moderate: must render from the same slot data before the frame loads or it will jump.
- Selectors [portal]: `.fm-project-loading-header`.

#### P5 Header title / identity trigger (details tray toggle)
- Where: header row 1 left. `#rProjectIdentityTrigger` with `#rWindowProjectTitle`.
- Files: app.js markup ~10951; bindProjectIdentityHeader() ~4965; projectHeaderIdentityHtml() 4779. `openProjectIdentityPopover()` 4805 still exists but the title now toggles the tray (popover reachable only if still called elsewhere, unverified).
- Kind: toggle button with chevrons (angles right/left via CSS). CSS app.js ~879 (no border, inherits 16px/800). Shell identity has folder icon.
- Visibility: always; New Report header variant (`.overview-focused-report`) hides tabs/stage bar.
- Mobile: 48px row, 16px title, tags hidden; sheet instead of pushing tray.
- Tests `project-header-identity-browser` (tests/), `project-details-tray-browser`. Difficulty: moderate (is the title, not a list button).

#### P6 Header tags / stage chips (priority fields)
- Where: inside identity, `#rProjectStageBar .r-project-tags`.
- Files: app.js projectHeaderPillHtml() 5402, priorityProjectPillHtml() ~5535, projectHeaderPillsHtml() 5547, renderProjectStageBar() ~5571, renderWorkPlanStageBar() 5489 (legacy phase track).
- Declared: data. Priority fields (`FirstMatePriorityFields.resolve`) is the normal list; fallback branch config `project_header_pills` (default scope_type, stage, dollar_value) + custom fields flagged `project_tag`; `project_type` always appended.
- Kinds: static chips; two interactive: stage-editable (button opens P7), property type (button opens P8).
- Style: `.r-project-tag` min-h 25, radius 999, 10.5px/1000, `#f2f4f7`; `.scope` color-mix `--tag-color`; `.total` green; `.stage-editable` blue.
- Visibility: expanded platform; money capability for dollar_value; **permission: stage chip is a button only with `manage_projects`/`*`** (canManageProjectStages 3402) else plain text.
- Responsive: single row horizontal scroll (bindProjectStageBarWheel); hidden on phone.
- Tests `priority-fields-browser`, `qa-project-priority-tag`, `project-report-kind-tag`.
- Difficulty: moderate (already data-driven; mixed display and action).

#### P7 Manual stage picker popover
- app.js openManualStagePicker() 5338. Option list from work board columns (data), board `<select>`, options `.r-manual-stage-option`. Anchored popover `.r-header-stage-popover` (340px). Capability `platform.manual_project_stage_movement` + permission above. Difficulty: trivial to leave as widget (not a button row).

#### P8 Property type menu
- app.js openHeaderPropertyTypeMenu() 5614. Items from `TYPE_META` const; `.r-property-type-option` (min-h 48, radius 11). Listbox keyboard. Difficulty: trivial/leave (value picker).

#### P9 Contact and address controls (identity popover, tray form, contact cards)
- app.js: createContactCard() ~4002-4040 (star `.r-contact-primary`, ellipsis `.r-contact-menu-btn`, 26x26 r8); decorateProjectContactActions() 4906 adds `data-contact-shortcut` call / sms (phone field), email; ensureContactActionMenu() 3918 + innerHTML ~3964 (Make primary, View contact, New contact, Remove[danger]); openContactPicker() 4241 (search list + "Create new contact" dashed); `#rAddContact`; identity popover sheet close ~4890.
- Declared: hard-coded HTML/arrays. Visibility: contacts capability; shortcuts depend on comms/phone (prepareProjectContactCall).
- Tests `project-contact-shortcuts`, `project-contact-phone-browser`.
- Selectors `[data-contact-shortcut]`, `#rContactActionMenu`, `.r-contact-menu-btn` (in `#rDetailsTray`). Difficulty: moderate (cloned DOM mirroring between popover and form).

#### P10 Contact context bar (window opened from a contact)
- app.js renderContactContextBar() 4365; `#rContactContextBar`: back-to-contact button (r12, 34px) + one pill per sibling project (`.r-contact-context-tab`, r999, active = primary fill). Data: context.projects. Horizontal scroll. Hidden in panes. Difficulty: trivial.

#### P11 Tab strip (project app tabs)
- Where: header row 2 left, `#rProjectViewerTabs`; phone: full-width equal columns, icon over 10px label, 42px.
- Files: app.js projectViewerTabs() 8596, projectModalApps() ~8252, syncProjectViewerTabs() 8679, ProjectViewer construction ~11004 (`tabClass:'r-tab'`), shell mount ~3335; renderer `portal/scripts/project_viewer.js` ProjectViewer.renderTabs() (~l.100); ordering `libraries/tab-guides/tab-guides.js` order() ~175, pill() ~153.
- Declared: registry-driven. `FirstMateEmbeddableApps.listApps` (manifest `libraries/apps/firstmate-apps-manifest.js`: photos, proposal(hidden), docs, documents(hidden), materials, money, map, customer_portal, schedule, comms, measurements, checklists, sales_overview, crew_*; signatures registers `project.crew_signatures`; promos from config library `tab_promo` via tab-promos/project.js; App Studio custom apps register too). Entitlements filter; guide reveal filter `FirstMateGuides.filterProjectTabs`.
- Item kinds: tab (icon+label), badge pill New/Setup/Coming soon, pending (dashed amber, spinning icon), disabled, report-order tab (P12).
- Order: organization `project_tabs.order` (app-flag data), then in-use < Setup < New < Coming soon (useRank); registry `order` numbers as default; default tab = map, else defaultHome, else first.
- Style: underline `inset 0 -3px var(--primary)`, `--primary-readable`; effective 32px, 11px/800 (shell `!important`); app.js `.r-tab` 47px/1000 overridden. Pills style option exists (`data-tab-style=pills`).
- Overflow: no "more" menu. observeProjectHeaderFit() 3180: full labels -> short labels (`shortLabel` terminology) -> `.r-header-icons` icon-only (min-w 36). Entitlement presentation `mobileTabs: icons`. `.single-tab` hidden. Scroll otherwise.
- Tests: `project-tab-short-labels-browser`, `project-tab-order`(tests/), `tab-guides-browser`, `project-chrome-browser`, `project-window-phone-browser`, `window-shell-browser`, `tabless-header-browser`, `app-experience-registry`.
- Selectors `#rProjectViewerTabs [data-tab="materials"]`.
- Difficulty: moderate (already declarative; fit logic, split-pane `data-pane-open`, report merge must move into library).

#### P12 Report-order tab + cancel
- app.js projectViewerTabs (order tab first), syncReportOrderCancel() ~10614: `.r-report-order-tab` (tinted, dot) + `.r-report-order-cancel` X inserted after it. Visibility: open order workflow. Difficulty: moderate (tab with attached action).

#### P13 Report view tabs merged into header
- app.js renderOpeningReportTabs() ~8659 (`#rOpeningReportTabs`); `measurements/project.js` renderReportNavigation() 4389 (`#rMeasureTabs`); ProjectViewer.reportHeaderTabs() (project_viewer.js).
- Items: fixed whitelist: Map, 3D model, Summary, Standard, Customer (user badge icon), XML, Photos; non-flat mode renders them as pill sub-tabs inside the panel (`.r-measure-tab` r999, 11px/950).
- Visibility: only when project tabs are subset of map/measurements/photos (flat), `firstmeasure.measurement_report_summary`; icon-only in flat header.
- Tests `report-header-browser`, `report-model-tab-browser`, `report-tabs-real-clicks-browser`. Selectors `#rMeasureTabs [data-tab]`.
- Difficulty: hard (two owners, strip moved between DOM parents, mixes two tab namespaces).

#### P14 Tab context menu (split / dock panes) and pane dividers
- `window-manager/project-layout.js` onContext() ~114: right-click tab -> `.r-project-tab-menu` Dock left, Dock right, Close pane (icon-only SVG 36x32). dock() 102, apply(). Pane status "Close pane" button; dividers (drag, dblclick swap, Enter swap).
- Hard-coded array. Not in panes; no touch path found. Tests `window-shell-browser`, `window-manager-*`. Difficulty: moderate.

#### P15 Header primary action slot (desktop + phone)
- `#rProjectHeaderAction` (`.modal-shell-action`, row 2 col 3, min-h 34, r10, primary, 11px/1000) and `#rMobileProjectHeaderAction` (`.r-mobile-project-header-action`; the project-layout style hides `.r-mobile-project-title` under `.project-layout-prototype`, so phone visibility unverified).
- app.js setProjectModalHeaderAction() 8101, passed as context `setHeaderAction`; cleared on tab switch ~8549. Users: signatures/project.js 199/429 "Add Work" (`can_add_work` from server), crew/app.js 966 "Record Payment" (`can_take_payment` param).
- Single action only: this is already a one-item slot. Difficulty: trivial.

#### P16 Tab help button
- tab-guides.js ~258-275: floating `.fm-tab-help` 30px circle bottom-left of tab panel, when a tutorial is registered (none ship by default per file header). Trivial.

#### P17 Right tray buttons (header row 2 right / phone footer bar)
- Where: `.fm-project-tray-tabs` (`nav role=tablist`); phone (`data-window-mobile` or top <=760px) moved below content as footer (`data-placement=footer`).
- Files: project-trays.js registry ~22-27 (notes, todo, messages, activity, agent), definitions() 28, register() 29, renderTabs() 386, syncPlacement() 404; mounted by app.js ~9625. Call tray registered `apps/comms/project-call-tray.js:43` (only one `register` caller found).
- Declared: JS registry; capability `channels.project_notes`, `channels.project_messages_tray`, `apps.assistant`, or `enabled()`; `title(project)`/`state(project)` for live dot/badge. Branch setting `project_configuration.default_project_tray`.
- Order: Map insertion order (registered appended).
- Items: icon toggles; footer adds labels and a centre camera button (round 54px primary, footer only; `options.camera.available()` = photos enabled + photos tab shown; GP-259/292).
- Style: desktop 32x30 r5 `#667085`, selected `--primary-light`/`--primary`; footer 60px tall, icon pill 48x26 r999, 10.5px/600; agent compact glow gradient.
- Gating: `Portal.can` = capabilities (not permission). Messages needs saved project (message, not hidden).
- Tests `project-trays-browser`, `-footer-browser`, `-draft-browser`, `project-call-tray-browser`, `project-trays-camera-browser` (tests/), `project-default-tray-phone`.
- Selectors `.fm-project-tray-tabs [data-tray="notes"]`, `[data-tray-camera]`.
- Difficulty: moderate (registry exists; footer reparenting, sheet/agent behaviour, loading-shell duplicate).

#### P18 Tray header, sheet grip, agent pin, agent close menu
- project-trays.js ~356 header (title + `.fm-project-tray-close`; phone 34x34 r10 `#f2f4f7`), grip button (sheet height toggle), agent bar "Conversation" toggle (~325), pinned agent compact controls, close-with-agent menu ~600 (End / Transfer / Cancel, hand-rolled). Retry button on mount failure (unstyled). The tray header has no per-tray action slot; each tray draws its own. Difficulty: trivial (header), moderate (close menu = dialog).

#### P19 Notes tray internal controls
- `libraries/project-notes/project-notes.js`: tools row ~870 (search, author filter menu ~1045, archived), composer (attach/audio/send, pin-send), visibility ~923 + apply row ~958, note card menu ~1020 (pin, edit, history, copy, archive; server `can_*`), replies. app.js also has legacy note visibility menu ~9402 and pin button ~9494.
- Hard-coded; gated by server can_edit/can_restore. Tests `project-notes-composer-browser`, `project-notes-audience-browser`. Selectors `.pn-workspace .pn-tools`. Difficulty: moderate.

#### P20 Activity / To Do / Messages / Call / Agent tray bodies
- Activity: project-trays.js mountActivity() 106: search + `.fm-activity-filter-toggle` (h32 r5 `#f5f6f8`) + checkbox filter rows with "only" button ~170; actor buttons. To Do: `PlatformActionItems.renderTodayList` (shared). Messages: `FirstMateChannels` shared. Agent: `PlatformAssistant`. Call: project-call-tray.js ~64-78 (header buttons 30x30, "away" primary). Shared components likely inventoried elsewhere. Difficulty: moderate.

#### P21 Details tray header + body actions
- app.js ensureDetailsTray() 4994: `.r-details-tray-head` (folder icon, title, `.r-details-tray-close` 28x28 r8, angles-left), scrim button. CSS ~930. Open/close rules detailsTray* 4980-5200.
- Measurements widget `materials/scope-of-work.js` mountMeasurementStart() 252: `.smm-btn.primary` Order report (`data-scope-order`), `.smm-btn` Add manually; app.js syncTrayMeasurements() 5207 order-status card with `.r-measure-order-manual` link and `.r-pending-*` actions; `.smm-flip` "Your entries"; manual-measurements.js (info, more, clear, back). Declared hard-coded with canOrder/canEnter flags (`data-measurement-options`; guided tour depends on it).
- Form body: `.r-type-btn` property type tiles (r18, buildTypeButtons 6553), expedite cards `.r-expedite-btn` 7200, submit `.r-btn.primary` `#rSubmit/#rExpediteSubmit` (renderActionRow 7608, r16), Customer Portal card actions ~5786 (Create Link/Manage, Copy, 26px r8), development address picker `#rDevelopmentAddress` (dev only).
- "Overview initial actions": `.r-overview-initial-actions` is now emptied (syncOverviewWorkflow ~10700: `actions.replaceChildren()`); legacy slot with no items.
- Report project picker: search + "New project" button (~10655), result options.
- Tests `project-details-tray-browser`, `manual-measurements-browser`, `project-overview-workflow-browser`, `overview-order-layout-browser`. Selectors `#rDetailsTray [data-details-tray-close]`, `[data-measurement-start] button`.
- Difficulty: hard (form + order flow, mostly not slot material; header trivial).

#### P22 Phone order pager and legacy mobile chrome
- app.js markup ~10962-10985: `#rMobilePager` (Back, Next primary, Order primary; 34px r11), `#rMobileClose`, `#rMobileProjectNotesLauncher/Scrim/Workspace close` (legacy, hidden with shared trays), `#rMobileProjectHeaderAction`; mobile Info tab disabled (`mobileProjectInfoTabEnabled` returns false, 2764). lockOrderSubmission disables these.
- Hard-coded. Tests `project-request-mobile-address-focus-browser`. Difficulty: moderate (wizard footer; legacy removable).

#### P23 Legacy proposal chrome
- `#rProposalTopMode` Preview/Edit segmented, `#rSigningOverlay` top (Back, Next, Finish and Send; renderSigningOverlay ~7625), markup dock (`proposalMarkupDockHtml`), `proposals/project.js` (163 `<button>`s: workspace heads, list actions, builder). Tab `project.proposal` and `project.documents` registered `visible:false` (proposals/project.js:12999; documents/project.js:6586). Deprecated: recommend delete rather than migrate. Difficulty: hard if migrated.

### Tabs

#### P24 Overview (map)
- `project-map/app.js` panelHtml() 404: map head `.r-overview-map-toggle` Expand/Collapse; summary cards as buttons `.r-overview-card[data-overview-tab]` (summaryCard 706; items from overviewCardData capability checks); New lead block renderLeadCard() 858 (scope select, Start scope primary, Not a lead; 34px r6); no tab toolbar. Custom fields slot (not buttons).
- Capability gated. Tests `project-overview-workflow-browser`, `new-leads`. Selectors `[data-panel="map"] [data-overview-map-toggle]`. Difficulty: lead actions trivial; cards moderate (tiles, not buttons).

#### P25 Operations: action header
- `[data-panel="materials"] .mt-workspace-header` (`materials/project.js` renderResourceHeader() 4878-4890; styles ~886, 1083, 1142-1203, 1263-1269).
- Items in fixed order (one template string): projected total (display) | restore pills for minimized columns (`data-mt-restore-type`) + setup tabs (renderSetupTabs ~4983, switched off `SETUP_TABS=false`) + collapsed-list pills | "+ Category" | icon toggle group: units (measured/order), Regenerate | work-order actions (workOrderActions() 7456: Generate / Open / Download / Update) | Reserve Equipment | Order Materials | Schedule job (4791, text) | Closeout (closeoutButton 8342, text) | Settings gear (8352).
- Declared: hard-coded JS; per-action functions. Dynamic: header actions slide in/out when items exist, turn green check when done (`.is-done #079455`).
- Style: base ~26-30px tall; `.mt-header-action` primary filled 32px wide icon-only; icon toggles 30x26.
- Gating: schedulingOn, equipmentOn, equipmentAssignmentOn, orderingOn, workOrdersAvailable, pricesOn; settings gear -> `FirstMateMaterialsSettings.sections()` filtered by **permissions** (settings.js ~63-117).
- Responsive: fitWorkspaceHeader() 7519 measures and toggles `.is-compact` (icons, no labels); phone nowrap horizontal scroll, restore pills hidden.
- Tests `project-scope-work-browser`, `materials-phone-operations-browser`, `closeout-completion-browser`, `project-tab-labor-scheduling-off-browser`, `materials-setup-tags`.
- Difficulty: hard (animation states, done states, compact measuring, DOM replaced wholesale, tours target data-attrs).

#### P26 Operations: resource column heading and column footer
- project.js ~5042 (`h3.mt-resource-heading`): icon picker, name input, `.mt-category-tools`: generate (material), calculations, line item sources, add list (+ equipment list), minimize, delete type (custom). Also `.mt-resource-add` "+ Add x", delivery toggle row, `.mt-column-divider`. Footer total.
- Hard-coded per resource type conditionals. Style small icon-only (phone min 36x36). Capability gated. Selectors `.mt-resource-heading button`. Difficulty: moderate.

#### P27 Operations: list header actions with overflow
- `.mt-list-head[data-mt-actions-head]`: collapse, name input, total, assignee control (renderLaborListControls 8390: `.mt-labor-assign` pill/dashed empty, more menu), then renderListHeaderActions() 7478.
- Declared: JS array per list type, priority = array order: labor [schedule, generate, payout, work order..., delete]; material [order, schedule, pricebook(toggle aria-pressed), delete]; equipment [schedule, delete]. `data-mt-action` + `data-mt-action-label`.
- Overflow: fitListActions() 7496 (ResizeObserver, keeps 96px for name) -> `.mt-list-more` ⋮ menu openListMore() ~7549 (`[data-mt-list-more-menu]`). Best existing prototype of a priority-overflow slot.
- Style 20x20 r4 icon-only, hover `#e4e7ec`, done green, phone 36x36.
- Capability gating (ordering, scheduling, assignment, finalized state disables delete).
- Tests as P25. Difficulty: moderate.

#### P28 Operations: rail bottom tabs and rail viewers
- `scope-of-work.js` mountSidebar() 128; markup ~138 `.sw-tabs` [data-scope-view] roof/documents/aerial/schedule from `state.views` array (36px, 10px, selected inset underline + tint); icon-only when labels clip (`.sw-tabs-icons`). Schedule omitted when scheduling off. Rail divider installDivider() 336. Rail toolbars `rail-media.js` ~229-239 `.fm-rail-btn` from `toolbar` arrays (Take photos / upload etc; ~501-510, mountRailPhotos 492, mountRailDocuments 834); document strip `.sw-doc-thumb`.
- Not on phone (no rail). Tests `rail-media-browser`, `operations-measurements-browser`. Selectors `[data-panel="materials"] .sw-tabs button`. Difficulty: trivial for tabs (already array), moderate for viewer toolbars.

#### P29 Operations: requirements tray, quick start, phone pills
- renderRequirementsTray() 7915 (`.mt-req-bar`, `.mt-req-fix` Fix all, group headers); quick start buttons (3324-3360, `data-mt-quick-start`, primary); phone carousel pills `.mt-phone-pill` (syncPhoneLists 7964, data-driven); labor popover options/segmented ~8390+. Difficulty: moderate.

#### P30 Docs tab gallery toolbar
- `[data-panel="docs"] .pf-toolbar`: shared gallery `photos/feed.js` mountProjectGallery() 5410, renderLocal() 6087; Docs config `docs/project.js` renderGrid() 2049 (~2070-2190).
- Items: title/icon, search, density segmented (loose/comfortable/compact + list), Tags/Filter menu, custom `toolbarActions` [Shown (menu, active state), New (creates; or Folder)], Upload (`.pf-upload` dashed). Order fixed by gallery template.
- Declared: JS array `toolbarActions:{id,label,icon,tooltip,showLabel,active,onClick}` + options `uploadLabel`, `selectionActions`. Already the closest thing to buttons-as-data.
- Style: `.pf-toolbar-action` h38 r10 border `#d0d5dd` 12px/900, active tinted; density 38x36.
- Gating: canCreateDocuments() (capability `platform.documents`), folders flag.
- Responsive: <=760px compact; `data-mobile-grid=dense` / `.pf-gallery-host` search collapses to icon and expands, Upload becomes icon.
- Folder UI: breadcrumbs/back/⋯ (foldersIntroHtml ~440-480), folder menu folderMenu() (array: Open, Rename, Move, Delete danger; `.fm-doc-menu-item` h38 r8, openMenu ~413). Category filter popover categoryMenuHtml ~2047. Legacy CSS `.fm-docs-controls`/`.fm-doc-row-action` appear unused (unverified).
- Tests `documents-mobile-browser`, `project-document-folders`, `navigation-contract`. Selectors `[data-panel="docs"] [data-gallery-toolbar-action="new_document"]`. Difficulty: moderate (shared with Photos/contact/rail).

#### P31 Gallery selection dock (Docs and Photos)
- feed.js syncDock() 5648: `.pf-seldock` floating: clear, count, select all, Download (menu), host `selectionActions` (icon / `showLabel` primary / `menu:'more'` ⋯), delete/restore/hard delete danger.
- Declared: built-ins + data array (Docs: Move, Move to trash; Photos portalSelectionActions() 522: Share/Remove from Portal in More). Tests `photos-selection-dock-browser`. Selectors `.pf-seldock`. Difficulty: moderate.

#### P32 Documents engine: list header (inside Docs / hidden Documents tab)
- `documents/project.js` renderList() 1631: `.fmdx-top` department select, Upload label-button (capability `documents.ingestion`), New document primary; row actions; empty/retry state buttons. `documents.css` ~25-43 (`.fmdx-btn` h36 r11, primary, ghost, danger, icon 36). When embedded in Docs, list view is replaced by the Docs gallery (engineHost hidden), so mainly reachable through the hidden tab (unverified). Difficulty: trivial.

#### P33 Documents engine: document editor top bar + More menu + create dialog
- documents/project.js openDocScreen() 3566, header markup ~3880-3905 (also opening skeleton ~2872): back, title input, locked/progress chips, total, save state, Back to steps, `.fmdx-doc-actions`: Data, Agent, Theme, History, Preview, Download PDF, More, Present, Send primary / Amend. Menus openMoreMenu() 4347 (`.fmdx-menu-item`, phone moves bar buttons in by selector list ~4358), openHistoryMenu() 4498. Create screen buttons ~3175-3445 (Scan phone-only). Visibility: read-only status, capability `documents.agent`, `state.canPresent`; hidden per step (~5857). Shared editor (also Doc Studio).
- Tests `documents-mobile-browser`, `documents-back-control-browser`, `document-as-sent-editing`. Selectors `.fmdx-editor-top .fmdx-doc-actions`. Difficulty: hard (state-driven hiding, phone menu clicks hidden bar buttons).

#### P34 Photos tab gallery toolbar
- `[data-panel="photos"]`: photos/project.js renderPhotoGallery() 1505, mount ~1532: `title:''`, `uploadLabel:'Upload'`, `mobileGrid:'dense'`, search, density, Tags, Upload; selection dock P31; pinned tiles controls. No custom toolbarActions.
- Fallback (no PhotoFeed) hand-rolled `.r-photo-gallery-head` Upload, empty upload tile, viewer head/prev/next ~1590-1660.
- Phone: bottom sheet tags; icon Upload filled primary (feed.js ~2157).
- Tests `photos-mobile-browser`, `photos-pin-top-browser`, `project-cover-browser`. Selectors `[data-panel="photos"] [data-photo-feed-upload]`, `[data-local-tags]`. Difficulty: moderate.

#### P35 Take photos bar and camera shell
- `camera-capture/camera-capture.js`: `.fmc-bar` (phone media query only; h44 r14 primary, absolute bottom; ~131-139, created ~1520); mounted by photos/project.js mountProjectCamera() 1299 (headless). Hidden in the project window when footer camera exists (`.r-overlay:has([data-tray-camera]) .fmc-host>.fmc-bar{display:none}` photos/project.js:1415) and when selection dock/tag menu open. Camera shell controls ~524-556 (settings, flash, tags, shutter, switch, roll, done, mode radiogroup from `modes` array).
- Tests `project-window-quick-camera-browser` (tests/). Difficulty: bar trivial; shell hard (leave as widget).

#### P36 Photo / document viewer actions
- `FirstMateMarkup.openPhotoViewer({actions, indicators})`: photos/project.js portalViewerActions() 1460 (open note conversation, share/remove portal), docs Open Original; viewer chrome owned by `libraries/markup`. Declared: action arrays `{id,label,icon,visible(),onClick}`. Already data shaped. Difficulty: trivial for host actions.

#### P37 Money/Financials header
- `[data-panel="money"] .mn-toolbar`: money/project.js toolbarHtml() 855-875.
- Items: title; Take a payment (primary, setup pill), Upload receipts, Generate invoice (`.collapse`), separator, Reports icon, phone-only "+" add menu, Settings icon.
- Hard-coded; addMenuModalHtml() 1285 duplicates actions for phone (`.mn-add-item`).
- **Permission: canManageMoney() (l.177) hides Take payment, Upload, Invoice, Settings, autopay, ledger add.**
- Style `.mn-btn` h38 r10 12px/800; icon 38; small 32 r9; primary; danger.
- Responsive: `@container money` 1100px collapses `.collapse` labels; 640px `.mn-desk-only` hidden, + menu, 44px r12.
- Tests `financial-ui-contract`, `navigation-contract`. Selectors `[data-money-take-payment]`, `[data-money-open-modal="settings"]`. Difficulty: moderate (best container-query example; setup badge).

#### P38 Money metrics, payment schedule, ledger bar
- metricsHtml ~878 (Cost forecast tile is a button); scheduleHtml/autopayCardHtml ~910-960; ledgerHtml() ~983-998: search, filter select (options computed), list/tiles segmented `.mn-density`, Add payment / Add expense (`.mn-btn.small`, icon-only <=640px; permission); sort header buttons; tiles/thumbs.
- Selectors `.mn-ledger-bar`. Difficulty: trivial/moderate.

#### P39 Schedule tab header
- `[data-panel="schedule"] .r-schedule-head-actions .r-schedule-view-switch`: project-schedule/panel.js scheduleViewSwitchHtml() 3505-3533; header markup ~6207, ~6395.
- Items in fixed order (documented contract): "+ Appointment" (primary h38 r12) | Production/Sales target segmented (routing) | calendar mode segmented D/4D/W/M (or Daily/Hourly) or "Add section" (gantt) | surface segmented icons calendar/routing/timeline | Today + arrows far right.
- Declared: JS arrays (`calendarModes`, `surfaces`) with terminology keys. Capabilities `scheduling.routing`, `scheduling.gantt`; switcher omitted when single.
- **Permission: canEditSchedule() (l.402, `manage_schedule`) hides Appointment and Add section.**
- Style `.r-schedule-view-group` bordered r12 pad 3, buttons 30px; widget variant 26px, no title/Appointment/Routing.
- Responsive: <=720px head hidden, replaced by shared `PlatformScheduleView.mobileCalendarToolbarHtml` (projectMobileToolbarHtml 3414: view menu, month menu, today, nav); `@container 980px`.
- Tests `schedule-swipe-browser`, `schedule-instant-placement-browser`. Selectors `[data-schedule-surface]`, `[data-project-new-appointment]`. Difficulty: hard (segmented groups, 3 forms: tab, rail widget, phone).

#### P40 Schedule secondary rows and popovers
- Waiting strip (1489, data items), placement banner confirm/cancel (1958), routing `.r-schedule-toolbar` toggles ~6758 (Lock time, Smart scroll, Live travel; `.r-travel-toggle`), event popover actions array ~2551-2640 (`.r-schedule-event-popover-action` h30 r8, canEdit gated), section popover ~5267, Gantt group dialog ~5486 (uses fm-dialog head). Difficulty: moderate.

#### P41 Reports tab
- Sub-tabs P13. Panel actions `measurements/project.js`: pending/rejected/upgrade cards ~1200-1550 (`.r-pending-action/-cancel/-reorder/-expedite-confirm`, r13 tinted primary), summary downloads `.r-report-summary-download` ~2759-2782 (CSV, Import), XML ~2844, weather ~2944-2991, changes support ~3206, floating Support FAB renderReportFollowupButton() 3311 (`.r-report-followup-open` r16 min-h44 bottom right, capability reportFollowup), request modal footer ~3586-3647. Roof viewer / holiday lights have own controls (not traced).
- Hard-coded by report status. Tests `report-summary-measurements-browser`, `measurements-roof-viewer-*`. Selectors `[data-panel="measurements"] .r-pending-actions`. Difficulty: moderate.

#### P42 Comms tab header
- `[data-panel="comms"] .fmco-head`: comms/project.js panelHtml ~556, renderTabs() 580: icon, channel tabs (`CHANNEL_TABS` array filtered by `can()` capability), spacer, Send (primary menu; sendOptions() array), search, Settings gear.
- `.fmco-tab` r8, active filled primary; `.fmco-btn` r8 12px/800; phone pills r999, Send icon-only 36.
- Inner: per-view compose buttons, thread heads, composer icon buttons, setup cards, draft actions.
- Tests `comms-project-tab-styling`, `comms-draft-project-browser`, `comms-unconfigured-tabs-browser`. Selectors `.fmco-head`, `[data-co-send-toggle]`. Difficulty: head trivial/moderate; inner moderate.

#### P43 Customer Portal tab
- customer-portal/project.js shell ~1299: `.cpo-head-tools` sync status + Preview (`a.cpo-btn.primary` h36 r10); link card Generate/Copy/QR ~985-1000; guests ~1014-1053; media/docs filter segmented (arrays), select all, fold, selection bar Share/Unshare/Clear ~1065-1182; history refresh. Hard-coded, filter arrays. Server link state gating.
- Tests `customer-portal-tab-browser`. Selectors `.cpo-head-tools`. Difficulty: moderate.

#### P44 Checklists tab
- checklists/app.js render ~1137: `.fmcl-head-actions` settings gear, department select, new checklist; `.fmcl-tabs` nav (All + one per checklist + Deleted; data); per-card tools ~818-835 (Assign, Customer sharing, signature, delete), phone more menu ~755, item actions ~545, defaults settings page ~971-1011.
- **Permission/management: canManageDefaults() (l.866) hides settings gear**; `permissions.crew_send` gates a menu item.
- Tests `checklists-instant-feedback-browser`, `checklists-phone-dropdowns-ui-contract`. Selectors `.fmcl-head-actions`, `.fmcl-tabs`. Difficulty: moderate.

#### P45 Field / role tabs (crew, sales, visit, signatures)
- crew/app.js: `.crew-head` per view, `.crew-btn` (min-h40 r12), row actions, header action P15. sales/app.js `.sales-head`, appointment/follow-up actions (`can_manage_followups` param = permission-derived), `.sales-btn`. field-visit/field-visit.js workflow step buttons/outcomes (data from workflow). signatures/project.js `.fm-sig-head` back buttons ~234-391, library/cancel dialog ~60-117.
- `can_take_payment`, `can_add_work`, `can_manage_followups` hide actions by permission-derived params.
- Difficulty: moderate (visit outcomes already data; rest hand-rolled).

#### P46 Tab promos / welcome (offered apps)
- tab-promos/project.js: no buttons (links only). Offered app "Get Started" is `app-runtime/app-welcome.js` (shared, likely other inventory). Trivial.

### Dialogs

#### P47 Shared dialog helper
- `platform-ui/platform-ui.js` dialog() 511 (alert/confirm/prompt, `choices:[{label,value,primary,danger}]`): `.fm-dialog-actions` flex-end gap 8; `.fm-dialog-btn` r12 12px/1000, primary, danger `#b42318`. Already data-shaped. Used (call-site files) by checklists, customer portal, docs, documents, rail-media, manual-measurements, project-request, schedule, phone modal; materials confirmAction() 351. Trivial.

#### P48 Hand-rolled dialog footers
- Money modalFrame() 1219 `.mn-modal-foot` (`.mn-spacer` for left danger) and `.mn-form-actions` (many foot strings 1321-2165).
- Documents `.fmdx-modal-foot` (6 in project.js; css 173; phone sticky).
- Operations: closeout dialog() materials/closeout.js:120 (`foot` HTML, `.fmco-btn`; class prefix collides with Comms `.fmco-`), askReason 138; order dialog `.mt-order-head`, method tabs `ORDER_TABS` 5927, `.mt-order-send`, supplier tabs ~6519; calculus-workspace dialog 46; settings.js modal tabs ~603 (sections registry with `allowed()` by **permission**).
- Schedule popovers (P40). Reports followup modal (P41). Project request: duplicate report `.r-dup-dialog` 11775, document project picker footer ~10284 (`.r-doc-picker-new/-skip`), add-on info modal ~7408 (`.r-addon-info-*`), stage picker, agent close menu (P18). Comms communications-ui dialog() 53. Signatures cancel actions ~117. Checklist drawers.
- Difficulty: moderate overall (about ten footer families; each trivial).

### Permission hiding (flag)
Project rule ("never hide an app because of a permission") targets apps; no tab visibility by permission was found in the tab strip. Buttons/actions hidden by permission today:
1. Stage chip editability: app.js:3402 canManageProjectStages (`manage_projects`).
2. Money actions: money/project.js:177 canManageMoney.
3. Schedule Appointment / Add section / event edit: panel.js:402 canEditSchedule (`manage_schedule`).
4. Operations settings gear and its tabs: materials/settings.js ~63-117 `perm()`; setupPermitted project.js:4943 (inactive, SETUP_TABS false); canManageSuppliers 6471 (replaces control with note).
5. Checklists settings gear: checklists/app.js:866; crew send menu item (`permissions.crew_send`).
6. Role tab actions: crew `can_take_payment`, signatures `can_add_work` (server), sales `can_manage_followups`.
7. Notes card actions: server `can_edit`/`can_restore`.
8. Payout reopen: project.js labels disabled by state (`reopen_finalized_work` checked server side; client hiding not verified).
Capability-only (not permission): Portal.can (trays, comms tabs), canCreateDocuments.

### Observations for the slot library
- Existing data-shaped contracts to build on: gallery `toolbarActions`/`selectionActions`/viewer `actions`, tray registry, tab registry + org order, PlatformUI `choices`, sw-tabs views, setHeaderAction.
- Overflow strategies to unify: label shortening (tab strip), measure-to-⋮ (list head), compact-icons (workspace header, sw-tabs), container-query collapse + phone "+" menu (Money), bar reparent to footer (trays), phone menu proxying hidden buttons (document editor).
- Stable `data-*` hooks are used by guided tours and tests; the slot renderer must keep or alias them.
- New visible words need new language keys; many Money/Operations labels are inline English (untranslated).

## Appendix C: contact views and shared window chrome, point by point

Source: worktree `slots-inv-shell-8b7d66`, read-only code reading. Nothing was run and nothing was checked in a browser, so the dev opening steps come from code. Paths are under `public/libraries/` unless stated; tests are under `public/v1/tests/` (T:) or repo `tests/` (R:). Line numbers are approximate to a few lines for ranges. Excluded: portal top bar and left column, the project window's own header and tabs, full-tab app toolbars.

### Answers first

**Does platform-ui offer a shared button, header or menu component? No.** `platform-ui/platform-ui.js` (643 lines) exports only: toast, tooltip, `alert/confirm/choose/prompt` (`dialog()` L511-595), native dialog overrides and `escapeHtml` (API L623-637). The only shared buttons are inside its dialog: `.fm-dialog-actions` (L96: flex, end, gap 8, padding 14/18/18) and `.fm-dialog-btn` (L97-100: radius 12, padding 10x13, 12px/1000; `.primary` `--primary-readable`, `.danger` #b42318). It injects them privately; no helper builds a button, header, menu or footer for other callers. `dialog()` accepts a `choices[]` array `{label,value,primary,danger,default}` (L514, 529-532), the nearest thing to a declarative button row.

Shared pieces that are partly declarative (all outside platform-ui): `FirstMateWindows.attach` (window controls), `FirstMateWindowShell.localPanes/trayHost/trayWindow`, contacts `registerView/registerTray`, `FirstMateProjectTrays.register`, `PhotoFeed.mountProjectGallery` (`toolbarActions`, `selectionActions`, `extraDensityModes`, `viewerActions`), media viewer `actions[]`, doc viewer `actions[]`, `FirstMatePeople` entity modal (`tabs/actions`), payment intake `notReadyActions/successActions`.

**How many dialog-footer implementations?** About 90, one of them shared (`.fm-dialog-actions`). Method: a script over CSS in `public/libraries` (js/css) found 336 distinct flex/grid classes ending `foot|footer|actions`; 85 end in `foot|footer`; by name, about 18 of those are card, tile, page or sidebar footers, leaving about 67 dialog/sheet/drawer/popover footers, plus about 23 dialog rows named `*-actions`. The split is a judgement from class names, not a rule-by-rule check. Footers with inline styles or no such class (contact photo dialog, project agent close menu, opening dialog) are not counted. No two footers share a button class apart from within one app kit (`pp-btn`, `crm-btn`, `gx*`).

Footer classes seen (representative): fm-dialog-actions, fm-booking-footer, fm-booking-type-foot, fm-range-footer, pp-modal-foot, pp-form-foot, pp-confirm-actions, fm-video-editor-foot, fmds-foot, fm-staff-form-foot, fm-visit-foot, fm-wizard-foot, gxs-foot, gxa-foot, gxd-uploads-foot, fmo-foot, fmc-foot (completion), fpw-foot, ftw-foot, fm-icon-picker-foot, fm-cfx-foot, fmde-dialog-actions, fmdoc-modal-actions, fmdw-foot, fm-ch-modal-foot, pb-foot, pb-crop-foot, pf-picker-foot, pf-shown-foot, pn-filter-footer, fm-activity-filter-footer, fmf-foot, ff-foot, share-actions, fmpi-actions, pmw-actions, and per-app `*-modal-foot` (fmdx, fn, inv, mn, mt, cap, fmwe), `eq-drawer-foot`, `st-modal-actions`, `dash-modal-actions`, `trn-sheet-actions`, `ob-footer`, `r-doc-picker-foot`.

---

### A. Shared window chrome

#### C1. Window manager controls (every managed window)
- Where: top right of contact, project, tray and sheet windows; right-click/title menu.
- Files: `window-manager/window-manager.js` `attach` L521; buttons L570-581; `chrome()` L583-633 (labels, order, hidden); `showMenu` L703-726 (dock placement group, Modal/Fill/Float/Close); CSS `styles()` L330-383; overrides in `window-shell.js` L14-15, 52-54, 61-72.
- Declared: JS arrays in code: `[['place','table-columns'],['minimize','minus'],['maximize','expand'],['close','xmark']]` plus `modal/floating/fullscreen` when `presentationModes`. Order by CSS `order`.
- Kinds: icon buttons, segmented-like mode set (`aria-pressed`), popup menu, resize grips.
- Style: `.fm-window-controls button` 30x30, radius 6, transparent, close hover #d92d20; inside entity header 30x32; contact overrides to 34 wide, full header height, radius 0, left border #e4e7ec (modal.js L427-429); mobile close 44x44 r14 (36x36 r11 in entity windows).
- Visibility: options (`compactCall`, `allowFullscreen`, `titleMenu`, `presentationModes`), mode, mobile (only Close). No permissions.
- Responsive: <=760px all windows fullscreen, Close only; minimized shows restore+close (+`data-minimized-visible`).
- Tests: T:window-manager-browser, modal-backdrops-browser, opening-lifecycle-browser; R:window-shell-minimized-identity-browser.
- Migration: hard. Behaviour (dock, gesture, minimized, mobile) is bound to each button; treat as a fixed system slot or exclude from organization editing (Close must not be hideable).
- Open: any contact or project window.

#### C2. Contact window header (identity/title toggle, fallback close)
- Where: row 1 of contact window.
- Files: `apps/contacts/modal.js` markup L607-611; `ensureContactShell` L542-566; `window-shell.js` `collapsibleSidebar` L198-226, header CSS L38-42, mobile L64-75.
- Declared: hard-coded HTML; title wrapped into a button by the shell (`sidebarToggle`). `#fmContactClose` is hidden once window-managed (L426).
- Kinds: title toggle button (chevrons `\f101/\f100`), icon close, empty `.r-window-bar-actions` host for C1.
- Style: identity 16px/800; close 34x34 r10 border (L376). No other header action slot exists.
- Visibility: always; toggle disabled on mobile/minimized.
- Tests: T:window-shell-browser, contacts-feed-mobile-browser; R:contact-profile-layout.
- Migration: trivial for adding a header-action slot (none today); title toggle should stay built in.
- Open: `https://dev.1m8.ai/portal/` then `Portal.modules.contacts.open({id:'<id>'})` or My Contacts tab and click `[data-ct-open-contact]`.

#### C3. Contact view tabs (Details, Projects, Photos & Media, Docs, custom)
- Where: header row 2 `.fm-contact-tabs`.
- Files: modal.js markup L611; handlers L659-664; `syncContactTabs` L568-577; `attachExtraView` L1150-1159; `syncContactViews` L1169-1171; `showContactTab` L1172-1178; `registerView/unregisterView` L1484-1491. Registry `public/v1/platform/app-experience/registry.ts` L222-224 (`contact.projects` 10, `contact.media` 20, `contact.docs` 30; capability `platform.contacts`). Custom apps `app-host/app-host.js` `registerContactView` L475-482 (`Portal.contactViewQueue`). Shell tab CSS `window-shell.js` L16-22, 73-86; split panes `localPanes` L257-282.
- Declared: mixed. Three built-ins are hard-coded HTML plus `BUILT_IN_CONTACT_VIEWS` (L1143); extras are a runtime registry (Map); visibility from App experience. **Order, label and icon in the DOM do not come from the registry**; custom views append after Docs (registry `order:900` on project views, none used for contact). Labels "Projects", "Photos & Media", "Docs" are literals without language keys.
- Kinds: tabs (single select; multiple panes when a layout asks, with draggable dividers), phone-only Details tab.
- Style: underline default (`.fm-shell-tabs>button` 32px, 4x12, radius 0, 11px/800, #667085; selected `--primary-readable` + inset 3px `--primary`); `pills` option (r6, `--primary-light`). Leftover `.fm-contact-btn.primary` tab rules (L368). Phone: equal-width grid, 42px, icon over 10px label.
- Visibility: `FirstMateEmbeddableApps.appVisibleHere('contact.<id>')`; extras use `available()`. App experience, correct per rules. Single tab hidden only with `.single-tab`/empty.
- Tests: T:window-shell-browser, contact-window-handoff-browser, contacts-feed-mobile-browser, app-host-browser, app-studio-browser.
- Migration: moderate. Already close to a registry; ids are wired to DOM ids, `state.mediaTab/docsTab` and the pane `<section>`s.
- Open: contact window.

#### C4. Contact window trays (header tray buttons and tray pane)
- Where: right of tab row; aside at right of content.
- Files: `window-shell.js` `trayHost` L285-306; contacts `ensureContactShell` L562, `registerTray` L1482. Docs: `docs/architecture/window-shell.md` "Optional Contact trays".
- Declared: runtime registry `{id,label,icon,available,mount}`. **No trays registered today** (only a test).
- Kinds: icon toggle buttons (`aria-pressed`), tray close "×" text button.
- Style: `.fm-shell-tray-tabs button` 32x30, no border/background; no selected style in CSS. Tray `flex 0 0 min(380px,45%)`.
- Visibility: `available(context)`, re-run on `fm:capabilities:updated`.
- Responsive: <=760 tray overlays content from top 36px. Does not use the project footer bar.
- Tests: T:window-shell-browser.
- Migration: trivial (registry, empty).
- Open: `await Portal.modules.contacts.registerTray({...})` in console.

#### C5. Tray window shell tabs (`trayWindow`)
- Where: header tab strip of floating trays (top bar trays, used by shared tray windows).
- Files: `window-shell.js` L125-158.
- Declared: JS array `tabs[{id,label,element}]` plus `register/unregister/hide`.
- Kinds: pill tabs (30px, r6, 11px/600; selected 9% primary tint). Hidden when fewer than 2. Header controls come from C1 (28x28).
- Visibility: owner calls `hide`. Tests: T:tray-shell-browser, mobile-topbar-trays-browser. Migration: trivial. Open: any top bar tray (phone).

#### C6. Project-style tray buttons (`project-trays`) - shared module, not used by contacts
- Where: project header right / phone footer bar with centre camera button; agent close menu; activity filter footer.
- Files: `project-trays/project-trays.js` registry L22-28 (notes, todo, messages, activity, agent), `register` L29, `mount` ~L340, `renderTabs` L386-398, footer placement L402-409, close menu ~L590-615, CSS ~L346-348, 461-496.
- Declared: JS Map registry; each `{id,label,icon,capability,enabled?,title(),state()}`.
- Kinds: icon toggles, custom camera FAB, tray close icon, 3-button close menu.
- Style: header 32x30 r5, selected `--primary-light`; footer 60px, icon pill 48x26, camera 54px circle `--primary`.
- Visibility: `Portal.can(capability)` (org capability) and `enabled()`. No permission hiding found.
- Note: the contact phone action bar (C8) copies this footer look in its own CSS.
- Tests: T:project-trays-browser, project-trays-footer-browser, project-trays-draft-browser, project-call-tray-browser; R:project-trays-camera-browser.
- Migration: moderate. Coordinate with the project-window inventory so it is counted once.
- Open: any project window.

#### C7. Opening lifecycle (`FirstMateWindows.opening`)
- Files: window-manager.js `fail` Retry L238; `openModal` L271-286 (header title + text "Close" button, `<dialog class=fm-opening-dialog>`, r14, width min(680px)).
- Declared: DOM in code. Two buttons. Tests: T:opening-lifecycle-browser. Migration: trivial (probably leave system-owned).

---

### B. Contact window body

#### C8. Contact action bar: Call / Text / Email
- Where: bottom of details column; on phones a fixed footer on every contact tab.
- Files: modal.js markup L637-641; handlers L669-675; disabled state `renderHeader` L826-829; CSS L393-397, 464-471, 487.
- Declared: hard-coded HTML.
- Kinds: 3 equal buttons (icon + label).
- Style: `.fm-contact-btn` min-h 36, r10 (r9 in tabs), border rgba .12, 11px/1000; `.primary` fill `--primary`/`--on-primary`. None of the three is primary. Phone: 52px, icon 48x26 pill, 10.5px label, #667085, disabled #c4cad4.
- Visibility: always shown, disabled without phone/email. Call uses `Portal.CustomerPhone` else `tel:`. No App experience or capability check.
- Tests: T:contacts-feed-mobile-browser, custom-fields-ui-contract; `public/v1/scripts/contact-window-e2e.mjs` (script).
- Migration: moderate. Simple data, but the phone "More"/footer CSS is bespoke and each action needs a typed handler and enablement rule.
- Open: contact window; narrow the viewport <=760 for the footer.
- Note: a comment (L444) mentions secondary actions in "More"; no More button exists in this markup.

#### C9. Contact details inline buttons
- Where: details column.
- Files: modal.js: profile photo tile/remove L1102-1111; "Add phone" L618; "Set as primary"/"Remove" L619; tag chips remove + "Add tag" select L857-865; "Back to <contact>" `#fmContactBackContact` L629, 836; "+ Add employer / + Add spouse" L630; relationship chooser (Search existing / New / Cancel) L921-927; search results as buttons L938; "Create and link contact" (primary) L942; relationship card "Open profile"/"Remove" L906.
- Declared: hard-coded HTML strings. Relationship types are the literal `['employer','spouse']`.
- Kinds: icon buttons, text links, `.fm-contact-btn`, chip, select-as-add (phone dropdown `FirstMateSelectMenu`, L44-126, duplicated in contacts/app.js).
- Visibility: state only (secondary phone, time zone setting, tags catalog `enabled`). No permissions.
- Responsive: <=760 larger targets (42-46px), select menus.
- Tests: T:contacts-feed-mobile-browser, contact-types, contacts-store (server); R:contact-profile-layout.
- Migration: hard for most (field-bound controls; better left as field UI); the relationship add row is moderate.
- Open: contact window, details column.

#### C10. Profile photo edit dialog
- Files: modal.js `editProfilePhoto` L1082-1094.
- Declared: inline-styled native `<dialog>`; footer Replace / Cancel / Apply(primary) using `.fm-contact-btn`; flex end gap 8. Zoom range.
- Visibility: only when a photo exists. Tests: none found. Migration: trivial (but arguably task buttons, not organization-editable). Open: click the existing photo.

#### C11. Contact to-dos widget
- Files: modal.js `contactTodosEnabled` L964-971, `mountContactTodos` L976-1006; buttons in `platform-action-items/platform-action-items.js` ~L845-1017, 1225+ (outcome, check, snooze, assign toggle, schedule toggle, add, priority/role chips).
- Declared: HTML strings in the shared library, configured by option flags.
- Kinds: icon buttons, chips, popovers.
- Visibility: **FLAG: the whole section is hidden by permission, `Portal.util.hasPerm('view_projects')` (modal.js L967)**, plus capability `platform.left_column_todo_list`.
- Tests: T:project-todo-tray, todo-tray-browser (project side); none specific to contact found.
- Migration: moderate (shared library; mostly row controls). Open: contact window with the flag on.

#### C12. Projects pane: project cards and "New Project" floating button
- Files: modal.js markup L644-645, `renderProjects` L1024-1049, handler L676, `createProjectForContact` L1349-1391, CSS L406-414, 472-475.
- Declared: hard-coded HTML; cards from data.
- Kinds: card buttons; one FAB.
- Style: `.fm-contact-new-project` absolute bottom-right, pill r999, 46px, `--primary`, shadow.
- Visibility: shown whenever the Projects pane is applied (L554). No capability or permission check.
- **There is no separate new-project dialog**: this creates the project and opens it. There is no separate new-contact dialog either: `contacts/app.js` `newContact` L684 and the global New menu open the contact window empty.
- Tests: T:window-shell-browser, contacts-feed-mobile-browser. Migration: trivial (the pane has no toolbar; this is its only action slot). Open: contact window, Projects.

#### C13. Gallery toolbar (contact Photos & Media; also project photos and document galleries)
- Files: `apps/photos/feed.js` `mountProjectGallery` L5410, `renderLocal` ~L6085-6135; contact options modal.js `mountContactGallery` L1235-1249; phone camera bar `mountContactCamera` L1216-1232.
- Declared: HTML string + options: search, density segmented (built-in 3 + `extraDensityModes[]`), Tags/Filter menu, `toolbarActions[] {id,label,icon,tooltip,showLabel,active,onClick}`, `uploadLabel/onUpload`.
- Kinds: search, segmented, menu, custom toggle, primary upload, camera bar (custom).
- Order: fixed: search, density, tags, host actions, upload.
- Style: `.pf-toolbar-action` 38px r10 border #d0d5dd 12px/900; `.active` primary tint; `.pf-upload` primary.
- Visibility: options only on contact (`deleteEnabled:false`, links off). No permission in the contact path.
- Responsive: `mobileGrid:'dense'`, phone header rules in feed.js, camera bar bottom.
- Tests: T:contacts-feed-mobile-browser, photos-mobile-browser, project-cover-browser; R:photos-feed-header-layout, photos-feed-camera-safe-area.
- Migration: moderate (already array-fed; built-ins are inline; many hosts).
- Open: contact, Photos & Media.

#### C14. Gallery selection dock
- Files: feed.js `dockHtml` ~L5555-5595; CSS `.pf-seldock*`.
- Declared: HTML plus `selectionActions[] {id,label(items),icon,className:'danger',showLabel,menu:'more',onClick}`. Built-ins: clear, select all, download menu, restore, delete, delete forever.
- Kinds: floating bar, primary 34px r9 `--primary`, icon 34x34 transparent, link, More menu, separators/groups.
- Visibility: `trashMode`, `deleteEnabled`, `downloadEnabled`. Compact mode by panel width.
- Tests: T:photos-selection-dock-browser. Migration: moderate. Open: select tiles in the contact gallery.

#### C15. Docs pane (shared document gallery) and fallback
- Files: modal.js `mountContactDocs` L1189-1206 (fallback "Add doc" button L1203, handler L666); `apps/docs/project.js` `mountFileGallery` L1779-1860, `mountDocumentGallery` ~L1869+ (`toolbarActions` "Shown" with category menu), per-row/folder buttons L413-477, 2021-2047.
- Declared: passes options to C13 (`extraDensityModes` List, `uploadLabel:'Upload'`, `toolbarActions`), `selectionEnabled:false`.
- Visibility: upload when `onUpload` given. Tests: T:contacts-feed-mobile-browser; R:docs-document-categories. Migration: moderate (rides on C13). Open: contact, Docs.

---

### C. Viewers

#### C16. Media viewer top bar and More menu
- Files: `markup/firstmate-markup.js` template ~L3695-3740; `actions[]` L2554, `refreshActions` ~L4180-4213; open `openMediaViewer` L4437; CSS L600-700, 828-935.
- Declared: HTML template plus JS arrays: `actions[]` (into More menu, `{id,label,icon,className,visible(),onClick,pendingLabel}`), `indicators[]`, `[data-media-toolbar]` host-filled toolbar.
- Kinds: toolbar buttons `.fmv-toolbtn` (32px r9 border; `.primary` accent), pager, icon toggles `.fm-photo-iconbtn` 36x36 r10, More menu (custom first, divider, Rename, Download x2, Delete danger), Tags popover, mobile bar "Details", edit-video, zoom group, markup dock `.r-proposal-markup-btn` 42x42 r14.
- Visibility: `visible()`, `canDelete()`, media type, inline mode. Callers decide permission-like gates through these callbacks.
- Responsive: container query `fmv-main` <=760 icon-only; phone sheet menu.
- Tests: T:media-viewer-chrome-browser, photo-comments-browser, markup-text-box-browser; R:markup-phone-tools-browser, markup-text-controls-browser, doc-viewer-browser.
- Migration: hard (4900-line file; three layouts; menu and toolbar behaviours).
- Open: click a contact photo.

#### C17. PDF viewer floating toolbar
- Files: `pdf-viewer/firstmate-pdf-viewer.js` helper `button()` L323, template L400-440, thumbs/retry L600-630.
- Declared: hard-coded template, `data-act` ids; markup tools column.
- Kinds: icon buttons 38x38 round on glass pill (bottom centre), zoom menu, pager, markup toggle 46px, tool column (pen/arrow/text/size/colour/eraser/undo/redo/clear).
- Visibility: options/phone class (zoom and pager hidden on phone). Tests: T:pdf-viewer-browser. Migration: moderate for adding host actions (no host slot found), tools stay built in. Open: a PDF in a project Docs gallery.

#### C18. Image viewer tools
- Files: `image-viewer/image-viewer.js` (32 lines): zoom out / in / fit + output, top right, `.fm-image-tools button` r4 transparent. Hard-coded; no host slot; no tests found. Migration: trivial; likely not worth a slot. (`photo-gallery.js` has no buttons.) Open: Operations rail / assistant image panel.

#### C19. Document viewer action rail
- Files: `doc-viewer/firstmate-doc-viewer.js` template ~L185-200, `documentActionList` L223-232, `renderRail` L240-250; options L20-24.
- Declared: JS arrays: host `actions[] {id,label,icon,primary,danger,href,hidden,disabled,run}` + built-ins toggled by `documentActions {edit,send,pdf,project,void}`.
- Grouping: host group (`actionsTitle`) first, then "Document". Close icon 34x34 r9 in header.
- Style: `.fmdv-btn` full width, 38px, r10, left aligned; `.primary` `--primary`; `.danger`.
- Visibility: document status (read-only), engine ready (disabled); void needs `FirstMateEmbeddableApps`. No permission check in this file.
- Tests: R:doc-viewer-browser. Migration: trivial to moderate (best existing model for a slot). Open: Invoices tab, open an invoice.

---

### D. Contact lists, pickers, merge

#### C20. Contact import / settings sheet (phone) and import workspace
- Files: `apps/contacts/app.js` workspace header L542-549, `openSheet` L608-643; `apps/settings/contacts.js` subtabs L206 (CSS L34, 94-102), `.cti-footer` L76.
- Declared: HTML strings; subtab JS array `[import, history, (tags, preferences)]`; sheet is a managed window (C1).
- Kinds: Back button, tabs (underline; bottom bar on phone), footer buttons `.cti-btn`.
- Visibility: **FLAG: Tags and Preferences subtabs shown only with `hasPerm('manage_company_settings')`** (contacts.js L162, 206). They are sub-pages, not apps, but this is permission-driven hiding.
- Tests: R:contacts-import-sheet-browser, contacts-preferences-browser. Migration: moderate. Open: `?tab=contacts&contactsWorkspace=import`.

#### C21. Contact type filter popover
- Files: `apps/contacts/contact-types.js` `buttonHtml` L134-145, `open` L202-230. Used by contacts list (app.js L570) and others.
- Declared: generated from the type catalog (data from contact tag settings). Trigger `.fm-ctf-button` 30px r9; header "Show all/Hide all" text button; menuitemcheckbox rows; "More types".
- Tests: T:contact-types, contacts-tab-tour. Migration: trivial (content is data; only the trigger is a slot item).

#### C22. Pickers inside the project window and fields
- (a) `apps/project-request/app.js` `ensureContactPicker` L4156 (search, list, dashed "Create new contact" `.r-contact-picker-new` 38px r11, L642); contact card icons "Primary" and "Contact actions" ~L4033; `openContactActionMenu` L3950 (Make primary, View contact, New contact, Remove danger); `#rAddContact` L11416. Gate `contactsEnabled()` (capability). Hard-coded HTML. Moderate. May overlap the project-window inventory.
- (b) `custom-fields/firstmate-custom-fields.js` `wireContactPickers` L1049: inline-styled chips and result buttons. Not a button row; leave.
- (c) `project-selector/project-selector.js`: combobox; rows "No project", recent, `extraRows()[{title,subtitle,onSelect}]`. Tests: T:appointment-booking-browser. Trivial.
- (d) `select-list/select-list.js` `attach` L71: items from the select/`items[]`; no buttons rows. Tests: T:select-list-search-browser. Not a slot.

#### C23. Merge dialogs (contacts and projects)
- Files: `apps/crm/app.js` bulk bar `renderBulkbar` L865-875, merge popover L922-935, duplicates page `renderDuplicates` ~L1305-1332 (per pair keep A / keep B / dismiss, then confirm via `confirmDialog`). **No merge dialog exists in the contact window or contacts app.**
- Declared: JS array per collection (`[id, icon, label]`), `merge_*` only when exactly 2 selected; `work` gated by `feature('worklists')`.
- Style: `.crm-btn.small` (34px base, r8; `.primary`, `.ghost`), `.crm-pop-item`, `.crm-pop-foot`.
- Tests: T:crm-app-browser, crm-views; server contact-merge. No browser test of merge UI found. Migration: bulk bar trivial; popover not a slot. Part of a full-tab app, so de-duplicate with that inventory. Open: CRM tab, contacts view, select 2 rows.

---

### E. Shared dialogs, panels, overlays

#### C24. PlatformUI alert/confirm/choose/prompt
- platform-ui.js L511-595; footer as above; focus rules L469-495. Data: `choices[]` or ok/cancel. Tests: R:platform-dialog-front-browser; T:app-host-browser. Migration: trivial restyle through the library; buttons are decision answers and should not be organization-editable. Open: `PlatformUI.confirm('x')`.

#### C25. Assistant panel (header, sidebar head, composer, message actions)
- Files: `platform-assistant/platform-assistant.js` template L690-737; attach menu L737; message actions L1091-1145; agent actions L1200-1204; settings tabs L1534-1539.
- Declared: HTML template; message action/reply/choice chips from message data.
- Header order: history toggle, identity, voice indicator, panel toggle, move panels, pin (`surface.onPin`), close (`surface.onClose`), then window controls (C1). Sidebar head: new chat, settings. Composer: attach, record, mic, voice, mute, end, send.
- Style: `.fma-icon-btn` 32x32 r9 (ghost 30x30; header toggles 34x34 with shadow), `.fma-compose-icon` 40 round, `.fma-send` primary circle, `.fma-action` pill, `.fma-btn(.primary/.danger)` r9.
- Visibility: capability `apps.assistant`; **FLAG: settings tabs Capabilities / Company agents / Advanced hidden by `hasPerm('manage_company_settings')`** (L1488, 1510, 1539).
- Responsive: `.fma-solo`/embedded hides head. Tests: T:assistant-voice-browser, assistant-widget-chrome-browser, project-agent-mobile-browser, tray-shell-browser. Migration: header moderate; composer hard (state machine). Open: top bar Assistant button.

#### C26. Appointment booking dialog
- Files: `appointment-booking/booking.js` `openForm` L206-207 (wide), `openSteps` L272-300 (head, progress buttons, choices, footer, two sheets); `booking.css` L147-187; staffing "Set up" L192.
- Declared: HTML template; step order array `['type','project','when']` (locked project drops one).
- Footer order: Previous, New project, Next(primary), Create event(primary submit), Done(primary); shown/hidden by step. Head: Advanced pill (34px r999), Close "×". Sheets: Done / Cancel; type sheet footer "Save type".
- Style: `.fm-booking-nav` 46px, min-w 112, r12, 15px/600; primary `--fm-bk-accent`; disabled #f2f4f7.
- Visibility: step and lockProject; setup button when `setup`. Compact footer when New project shows (CSS `:has`). The wide one-form variant has a different body (its submit was not inventoried).
- Tests: T:appointment-booking-browser, scheduling-ui-contract; R:appointment-booking-primary-color, appointment-booking-slot-rows, appointment-advanced-animation-browser, appointment-range-picker-browser.
- Migration: hard (wizard navigation); only Advanced/head is a plausible slot. Open: Scheduling > new appointment, narrow viewport for steps.

#### C27. Payment intake
- Files: `payment-intake/payment-intake.js` head/close `render` ~L630-640, `notReadyHtml` L600, `formHtml` L603-620, success L652, method buttons L587, saved methods L592; `open` L959; CSS L446-452.
- Declared: HTML; `notReadyActions[]` and `successActions[]` `{label,primary,...}`.
- Style: `.fmpi-close` 36x36 filled `--fmpi-secondary`; `.fmpi-primary/.fmpi-secondary` r8, 13px/900, primary uses **secondary** colour; footer `.fmpi-actions` end-aligned.
- Visibility: tokenization/readiness, `inline` (no close), locked state. Tests: T:payment-browser, payments-forward-checkout, payments-mock. Migration: hard / should stay fixed (payment safety); success and not-ready arrays trivial. Open: a project money "Take payment" (pilot account).

#### C28. People entity modal (users, groups, companies; payroll)
- Files: `apps/people/entity-modal.js` open ~L100-135 (header, tabs, footer), `refreshActions` L161-163; buttons CSS `apps/people/people-kit.js` L487+; `people-data.js` `gate` L193-198.
- Declared: options `tabs[]`, `actions[] {id,icon,label,tone,disabled,needs}`; footer fixed (status, Discard quiet, Save primary; `footer:false` hides).
- Style: `.pp-btn` 34px r9 (`.primary/.danger/.quiet`), `.pp-icon-btn` 28/32px r8, `.pp-tab`.
- Visibility: **FLAG: tabs and actions are hidden by permission through `needs` -> `allows()` (`gate`)**; undeclared `needs` is dropped.
- Responsive: header collapses summary; <=760 smaller foot padding. Tests: T:people-settings-browser, pay-sheets-editor-browser, payroll-*-browser. Migration: moderate (already declarative; permission gating must move to disabled state or server). Open: Settings > People > a user.

#### C29. Partner sharing dialog
- `apps/partners/share-dialog.js` L9-39: Close, Create invitation (primary submit), Remove, Copy link / Done / Send email. Hard-coded; `.share-actions` end flex. Opened from shared lists, channels, CRM. Tests: T:collaboration-sharing-dialog. Migration: trivial, low value.

#### C30. Camera capture overlay
- `camera-capture/camera-capture.js`: top rounds (back, pick, settings, flash, tags, done), bottom (library, shutter 76px, switch, end), mode segmented from `modes[]`, zoom chips, ask footer, tag sheet, markup bar. Hard-coded, dark theme. Visibility: device capability. Tests: R:camera-capture-browser, project-window-quick-camera-browser; T:feed-camera-browser. Migration: hard; recommend system-fixed.

#### C31. Video editor
- `video-editor/firstmate-video-editor.js` ~L340-390, 917-1181, 1339: head (Cancel/Save phone, reset), tool row (crop, rotate, flip, speed, volume, text, draw), chips, footer Cancel/Save(primary) `.fm-video-editor-btn` 38px r10. Hard-coded. No tests found. Hard; system-fixed. Open: media viewer on a video, Edit video.

#### C32. Document scanner
- `document-scanner/document-scanner.js` ~L619-724: chips filter segmented, page tools row, footers Discard/Save, Done; `.fmds-btn` 44px r12, `.primary` flex 1. Tests: T:document-scanner-browser. Hard; system-fixed.

#### C33. Staff form dialog and field visit
- `forms-staff/forms-staff.js` L96-98: close; footer "Enter another"/"Open the lead"(primary), `.fm-staff-form-btn` 36px r8. Trivial. Test: T:forms-browser.
- `field-visit/field-visit.js` L21-22: `.fm-visit-actions`, bordered `.fm-visit-foot` (14 buttons, not itemised). Moderate; no test identified.

#### C34. Phone call-center modal (shared; opened from comms, links contacts)
- `apps/comms/phone-modal.js` (about 36 buttons): `.fmpm-header`, `.fmpm-list-head/foot`, `.fmpm-detail-head/actions` (open contact L217, 247). HTML strings. Not itemised. Tests: T:phone-modal-browser. Hard. Phone tray belongs to the top bar inventory.

#### C35. Other shared footers/popovers (listed, not itemised)
| Component | File (CSS line) | Notes |
|---|---|---|
| Date/time picker footer | date-time-picker/date-time-picker.js `.footer` | picker task buttons |
| Colour picker actions | color-picker/firstmate-color-picker.js:55 | task buttons |
| Setup wizard foot | setup-wizard/setup-wizard.js:99-101 | wizard nav |
| Guided setup foot | guided-experiences/guided-setup.js:132 | wizard nav |
| Widget footers | platform-widgets completion:32, picker:14, todo:19, extended:35, grouped:14 | per widget |
| Payment widgets modal | payments-widgets/payments-widgets.js:180 | `.pmw-actions` |
| Offline tray | platform-offline/offline-ui.js:410 | `.fmo-foot` |
| Flow player | flows/flow-player.js:62 | `.fmf-foot` |
| Account switcher | account-switcher/account-switcher.js:397 | account-changed dialog |
All are hard-coded; recommend a shared footer component (restyle) rather than organization-editable slots.

---

### Permission-driven visibility (rule check)
| Where | Code | Note |
|---|---|---|
| C11 contact to-dos section | contacts/modal.js L967 `hasPerm('view_projects')` | hides a section of the contact window |
| C20 Tags/Preferences subtabs | settings/contacts.js L162, L206 `manage_company_settings` | |
| C25 assistant settings tabs | platform-assistant.js L1488-1539 `manage_company_settings` | |
| C28 entity modal tabs/actions | people/people-data.js L193-198 via entity-modal.js L111, L162 | systematic `needs` gate |

AGENTS.md says never hide an **app** because of a permission; none of these is a declared app, so whether they violate it is a product call. Contact view tabs (C3) correctly use App experience. Also seen, not a button row finding: photos feed post Restore/Delete use `canManageFeed` (feed.js L3462-3464).

### Cross-cutting gaps for slots
- No common item schema: option shapes differ (`run` vs `onClick` vs `action`; `danger` flag vs `tone` vs `className`).
- No contact header action slot or per-pane toolbar registry; only views (C3) and trays (C4) are registrable.
- Contact view order/label/icon are not read from the app-experience registry.
- At least these button families: fm-contact-btn, fm-dialog-btn, pp-btn, crm-btn, pf-toolbar-action, pf-seldock-*, fmv-toolbtn, fm-pdf-btn, fmdv-btn, fma-*, fm-booking-nav, fmpi-primary, fmds-btn, fm-video-editor-btn, fm-staff-form-btn. Heights 30-46px, radii 4-999.
