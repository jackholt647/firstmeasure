# Flow styles inventory: every step-by-step UI (2026-11-27)

This is the research input for the "one flow player, swappable styles" decision of 2026-11-27. The design itself is in `docs/architecture/flows.md`, on the flows-arch branch. That design uses a provisional style table (`setup_sheet`, `setup_agentic`, `signup_panel`, `closeout_rail`, `document_stepper`, `call_script`, `modal`/`panel`, `public_page`) and a list of style parameters (`steps`, `header`, `footer`, `sheet`, `transition`, `agent`, `preview`, `layout`, `theme`). Section 3 uses the same names.

**How the inventory was made**
- Code: a grep for step state, Next/Back/Continue buttons, steppers, rails and dots, plus reading every hit across `public/libraries` and `public/portal`. Some pages in `public/customer_portal` were included where one of these libraries is mounted there.
- Screenshots: dev.1m8.ai on 2026-11-27, headless Chromium on fm-agents-1, at 1280×800 and 375×812.
  - Org: a throwaway, `org_e0c589d1303c3ca1` ("Flow styles inventory (claude)"), made with `fm-dev-login --new-org`.
  - Data I created there: one lead project (`project_23601c82194b0f6f`), one flow (`inventory_demo`), and a merchant application that started when the payments setup opened.
- Paths are under `public/` unless they start with `tests/`. A test name without a folder is under `public/v1/tests/`.
- Screenshots are in [`flow-styles/`](flow-styles/). A missing phone or desktop file means that width could not be reached; the reason is given in the entry.

## 1. At a glance

| # | UI | Runtime | Steps from | Step marker | Size (desktop) | Phone | Progress kept | Shot |
|---|----|---------|-----------|-------------|----------------|-------|---------------|------|
| A1 | Guided setup sheet (`modal`) | `guided-experiences/guided-setup.js` | data (`guided_experience`, `setup_step`) | none, by design | `min(960px)` wide, height fits the step up to 760 | bottom sheet at ≤760 | server `guided_progress` | 01, 02 |
| A2 | Guided setup, agentic | same, with a chat column | data | none | `min(1120px)`, grid `1fr 360px` | full screen, agent folds into a handle | server, plus a thread | 03 |
| A3 | Module pages inside the sheet (comms, appointments, equipment, workforce, sales-team, documents, operations) | each `*-setup.js` | code | none; documents uses carousel arrows; operations uses the doc-workflow rail | sheet | sheet | server `place` | (in 01/02) |
| A4 | Overlay tour | `guided-experiences/guided-experiences.js` | data (`overlay`) | dots in the footer | popover `min(340px)` | bottom card at ≤640 | server | 04 |
| A5 | Announcement (one step) | `guided-announcement.js` | data | none | card `min(760)×min(560)` | full screen | server | 05 |
| A6 | Legacy tab tutorial | `apps/tutorial/app.js` | code (none ship) | "x of y" | popover 300 | same | server prefs | n/a, unreachable |
| B1 | Setup wizard (rail) | `setup-wizard/setup-wizard.js` | code (step arrays); app setups as declarative data | numbered rail with a status per step | `min(1180px)` × full height | rail becomes a horizontal strip at ≤860 | host autosave plus `workflow_step` in the URL | 06, 07 |
| B1a | Same wizard: SMS/10DLC, Money onboarding, Domains, Billing plans, App setups | callers in `apps/settings/*`, `app-setup-workflows.js` | code / data | rail | 1180 (billing 1000×760) | strip | server drafts | 06, 07 |
| B1b | Same wizard, inline (`container`) | same | code | none (host names the step) | host | host | host | n/a |
| B2 | Closeout | `apps/materials/closeout.js` | server checks (a–g) | lettered rail with status icons, plus "Step C of G" | `min(1080)×min(760)` | rail becomes a horizontal row at ≤760 | none for the step; data on server | 18 |
| B3 | Document workflow stepper | `doc-workflow/firstmate-doc-workflow.js` | data (template `workflow`) | 230 px numbered rail plus "Step x of y"; optional preview pane | fills host | strip at top, or numbers at the bottom (`phoneSteps:'bottom'`) | server `workflow/state` | n/a (see 5) |
| B3a | Same, customer portal | `customer_portal/customer_portal.js` | data | rail | full overlay / inline | same | none (outputs only) | n/a |
| B3b | Same, field signatures app | `apps/signatures/project.js` | data | rail, no title | phone page | same | server (crew API) | n/a |
| B3c | Workflow editor preview | `doc-workflow/firstmate-workflow-editor.js` | the draft | "x of y" in the bottom bar | editor pane | n/a | none | n/a |
| C1 | Onboarding wizard | `apps/onboarding/wizard.js` | code (branding, users, account_load, email) | dots at the top centre plus "Step x of y" kicker | full viewport, column `min(680px)` | 100vw × 100dvh | sessionStorage `ob_wizard_state` plus tracking events | 09 |
| C2 | Training lesson player | `apps/training/app.js` | data (lessons) | segmented progress bar; "Page x of y" in the rail | full screen, content `min(660px)`, 330 px rail at ≥980 | full screen, no rail | server, at the end only | n/a (Training off in the org) |
| C3 | Sign-up sandbox stage runner | `portal/signup-sandbox/devbar.js` + `pages/spg_*` | data (sandbox workflow + pages) | none in the runner; pages draw their own (kicker, or a rail in `spg_roofing_profile`) | card `min(720px)` on grey | per page | server | n/a (needs a running sandbox journey) |
| C4 | Report order, phone pages | `apps/project-request/app.js` | code | none | n/a (desktop is one page) | full window, pager at the bottom | localStorage `fm_pending_order_v1` plus server project | n/a |
| C5 | Full Exterior ordering | `apps/firstmeasure/order/exteriors.js` | code | top tabs "1. Order / 2. Capture / 3. Review"; capture has "n of 8" plus a bar | `.ext-desk` panel | host pager | server project draft | n/a (flagged) |
| D1 | Flow player, modal | `flows/flow-player.js` | data (`flows`) | none | `min(620px)` | bottom sheet at ≤560 | server run | 12 |
| D2 | Flow player, call surface | `apps/comms/calling-runtime.js` | data (`kind:'call'`) | none; `say` lines with a left rule | call panel `min(650px)` bottom right | tray modes | server run plus the call | n/a (needs a call) |
| D3 | Flow player, CRM panel | `apps/crm/app.js` | data | none (the worklist has n of m) | fills the worklist | same | server run | (14 shows the worklist) |
| D4 | Flow player, preview (editor Play, setups, hub, Comms) | `flow-player.js` + `flow-editor.js` | the draft | none, plus a "Preview" tag | `min(560px)` | none of its own | none | n/a |
| D5 | Flow script editor, View mode | `flows/flow-script-editor.js` | data | numbered cards on a scrolling path, plus a tree | full window | tree hidden, bottom sheet | n/a (editor) | 13 |
| E1 | Forms embed, public | `forms-embed/firstmate-forms-embed.js`, `form.html` | data (form definition) | `presentation.progress`: bar, dots or none; `layout:'page'` shows all steps on one page | `max-width:720` (wide 920) | container query ≤560 | none (idempotent submit) | 15 |
| E2 | Form editor preview | `apps/settings/forms.js` + `platform-widgets/forms-widgets.js` | the draft | as E1 | preview pane, Desktop/Phone switch | n/a | none | n/a |
| E3 | Staff form modal | `forms-staff/forms-staff.js` | data | as E1 | `min(720px)` | full screen at ≤600 | none | n/a |
| F1 | Appointment booking | `appointment-booking/booking.js` | code (type, project, time, done) | labelled 4 px segments (Type / Project / Time) | stepped `min(560)×min(780)`; desktop default is a one-page form `min(920)` | stepped, full screen at ≤720 | none | 16, 17 |
| F2 | App Studio "New app" | `apps/app-studio/studio.js` | code (2 steps) | mini bars in the footer (22×4) | `min(760px)` | (the tab is not on phone) | none | 20 |
| F3 | Doc Studio "New" item | `apps/documents/studio.js` | code (chooser, then name) | none | `min(820px)` | n/a | none | n/a |
| F4 | Payment intake | `payment-intake/payment-intake.js` | code (loading, checkout, processing, success) | none | `min(900px)`, 2 columns | 1 column at ≤760 | none | 19 |
| F5 | Payments onboarding (Forward hosted) | `payments-setup/payments-setup.js` | third party (iframe) | Forward's own | `min(1640)×min(1116)` | bottom tray at ≤640 | at Forward | 08 |
| F6 | Partners invite / share | `apps/partners/app.js`, `share-dialog.js` | code | none | in-pane / `min(540px)` dialog | same | none | n/a |
| G1 | CRM "Work this list" | `apps/crm/app.js` | data (rows of a view) | bar `max 360` plus "n of m" | fills the CRM pane | 1 column at ≤820 | none | 14 |
| G2 | Field visit | `field-visit/field-visit.js` | data (scope `visit_workflow`) | chips with numbers, a track and "x/y complete" | `min(720px)` panel | ≤720 tighter | server `visit_state` | n/a (needs a visit today) |
| G3 | Follow-up / call disposition | `platform-action-items/platform-action-items.js` | code (2 stages) | none | inline under the row | same | server | n/a |
| G4 | Camera "what next" panel / scan review | `camera-capture/camera-capture.js`, `document-scanner/document-scanner.js` | code | none | fills the camera | phone only | memory | n/a |
| H1 | Presentation player | `doc-present/firstmate-doc-present.js` | data (pages + builds) | bottom scrubber segments plus "x / y" | full bleed, 16:9 scaled | same, controls always shown | host position; inputs on server | n/a (needs a document) |
| H2 | In-person signing | `doc-present/firstmate-present-signing.js` | code | none | 2 columns | stacked | server | n/a |
| I1 | Login / register card | `portal/login.php` | code | top tabs (Login / Create Account) | card 400; with billboard `min(1180)` grid | one column at ≤760 | none | 10 |
| I2 | Landing sign-up widget | `portal/landing/shared/signup-widget.js` | code | same tabs, Shadow DOM | widget | same | none | n/a |
| I3 | Report walkthrough (`meta-619a`) | `portal/landing/variants/meta-619a/index.php` | code | thumbnail rail plus prev/next | landing section | stacked | none | n/a |
| I4 | Signup Suite (dev tool) | `portal/signup-suite/suite.js` | n/a (launcher) | left cards: Signup, Org, Configured | page | list/detail alternate | server | 11 |
| X | Proposal builder (deprecated, tab hidden) | `apps/proposals/project.js` | code + template data | 8 px segments; phone "Step x of y" | in tab | absolute footer | memory | n/a |

There are also hand-made multi-screen UIs that only page through content. They are not step flows: rail media, markup pager, receipt review, offline tray drill-in, Automations board picker, and the dev console's Setup test frame (a device-frame wrapper around A1).

## 2. Each UI in detail

Where an entry says "as above", it shares the runtime of the entry before it. "Primary right" means the forward button is the rightmost button in the footer.

### A. The guided runtime (setups, tours, announcements)

**A1. Guided setup sheet, `modal` kind**. Screenshots: [01 desktop](flow-styles/01-guided-setup-sheet-desktop.png), [01 phone](flow-styles/01-guided-setup-sheet-phone.png), [02 desktop](flow-styles/02-guided-setup-sheet-leads-desktop.png), [02 phone](flow-styles/02-guided-setup-sheet-leads-phone.png).
- **Entry:** triggers `tab_opened`, `before_action`, `after_experience` or `manual`, and `FirstMateGuides.play/require/preview(id)`. For example, `?tab=crm` plays `leads.setup` and `?tab=scheduling` plays `appointments.setup`. The dev console Setup section re-runs any setup.
- **Files:** `libraries/guided-experiences/guided-setup.js`:
  - CSS at L66–242
  - markup at L317–335
  - footer at L552–560
  - transition at L627 and L686–691
  - "Skip setup?" at L910–935
  - `FLOW_MODULES` at L1210–1234
- **Steps from:** the config library: `guided_experience` (kind `modal`), `setup_step` and `guided_copy`. Branching (`next`/`branches`/`$finish`) is decided on the server.
- **Step marker:** none. This is deliberate ("no step count or progress bar", per `guided-experiences.md`).
- **Header:**
  - A pill badge (wand icon plus the experience title).
  - An `h2` step title, `clamp(18px,2vw,22px)`/780, with an optional (i) tip.
  - A subtitle (`max-width:60ch`).
  - An X at 36×36, top right, which asks "Skip setup for now?".
  - No divider.
- **Footer:**
  - `border-top:1px solid #f2f4f7`.
  - Status text on the left.
  - Back (ghost), "Skip step" (only when not required) and the primary on the right. The last step's primary says Finish setup, Done or Build my price book.
  - Buttons are 40 px tall with radius 11.
  - The footer is hidden when a module draws its own navigation (`handlesNavigation`).
- **Size:**
  - `min(960px, 100vw-32px)` wide.
  - Height `min(fit, 760, vh-32)`: it grows to fit the step, which is measured, and then scrolls with a 48 px fade.
  - `data-fill` steps take the full height. The price-book view widens to 1480×880.
  - Radius 20. The scrim is `rgba(16,24,40,.55)` with a 3 px blur.
- **Phone:** at ≤760 it is a bottom sheet, `100vw` wide, at least 2/3 of the height, radius 18/18/0/0. The title moves into the top bar.
- **Transitions:**
  - The sheet rises in (`gxsRise` .5 s).
  - Steps move vertically: the new one comes from +48 px and the old one leaves at −48 px (.55 s).
  - Size changes ease over .45 s.
  - All of this is off under reduced motion.
- **Back/forward:**
  - Back follows the path actually taken.
  - The phone back gesture walks the steps through `Portal.navigation.steps()`, plus `backDepth()` from modules.
  - Back on the first step asks to skip. Escape asks to close.
  - An optional welcome page comes first for `tab_opened`.
- **Progress:** server `guided_progress` (step, selections, `place`) through `/v1/guided-experiences/.../events`, `/complete`, `/conversation`. Setup steps save through their own published action.
- **Tests:**
  - `guided-experiences-browser`, `guided-experiences-flow-browser`
  - `guided-setup-{back-gesture,fit-scrollbar,scroll,hot-edit}-browser`
  - `setup-modules-contract`, `setup-steps-browser`, `setup-choice-tick-browser`
  - `documents-setup-*-browser`, `operations-setup-browser`, `workforce-setup-browser`, `equipment-setup-browser`, `appointment-setup-browser`, `comms-setup-browser`, `supplier-settings-browser`
  - `guided-experiences.test.ts`, `guided-experiences-dev.test.ts`, `config-library-guided-kinds.test.ts`

**A2. Guided setup, `agentic` kind**. Screenshot: [03 phone](flow-styles/03-guided-setup-agentic-phone.png). The desktop preview did not open in the headless run.
- Same player and header/footer as A1.
- **Layout:** a grid `minmax(0,1fr) 360px`; the right column is `PlatformAssistant.mountProject`.
- **Size:** `min(1120px)`, height at least `min(600px)`.
- **Phone (≤760):** full screen, radius 0. The agent folds into a 48 px "Agent" handle that opens to 58 % of the height.
- **Finish:** `flyToTray` (520 ms) moves the agent card into the project tray. The finish screen has its buttons on the right.
- **Live example:** `materials.pricebook_setup.roofing` only. It falls back to `modal` when there is no project or assistant.
- **Tests:** `guided-experiences-browser`, `pricebook-roofing-setup.test.ts`.

**A3. Module pages inside the sheet.** These are the reason the sheet looks different from setup to setup. Seven modules (comms, appointments, equipment, workforce, sales-team, documents, operations) set `handlesNavigation` and draw their own buttons:
- **comms, appointments, equipment, sales-team, workforce:** an inline action row at the bottom of the step: Back left, spacer, primary right (`.gxc-/.gxa-/.gxe-/.gxp-/.gxw-actions`).
  - Workforce's row is sticky with a 1 px top shadow and also has a horizontal card track with arrows.
  - At ≤560–640 the buttons fill the row and the primary grows ×2.
- **documents:** carousel pages with arrows and copy-nav pills.
- **operations:** embeds the document workflow stepper (B3) with its numbered rail, `phoneSteps:'bottom'` and the title moved into the sheet bar.
- **texting** (inside comms and appointments): mounts the setup wizard inline (B1b).
- **`leads.script`:** mounts the flow script editor (D5).

**A4. Overlay tour (`FirstMateGuides.overlay`)**. Screenshots: [04 desktop](flow-styles/04-overlay-tour-desktop.png), [04 phone](flow-styles/04-overlay-tour-phone.png).
- **Entry:** `tab_opened` the first time on a tab (contacts, stats, channels, project photos/docs/money/customer portal), plus `surface_opened`, `panel_opened`, `workflow_opened`, `after_experience`, `manual`, and "Show me the tutorial again".
- **Files:** `guided-experiences.js` (CSS L986–1014, popover L1337–1342).
- **Steps from:** data, `guided_experience` kind `overlay` (targets, `placement`, `advance`, `cases`, `action`).
- **Step marker:** dots on the left of the footer, 6×6; the active dot is 18 px wide in `--primary`.
- **Header:** an `h3` at 16/750, the body text, and an X (28×28, "Skip tutorial").
- **Footer:** dots on the left, then Back (link, from step 2), "Skip step" or the step's action, then Next/Done as primary on the right. Buttons are 32 px.
- **Size:** the popover is `min(340px)`, or 400 with an action; radius 16. An SVG mask dims the page with a pulsing ring around the target.
- **Phone (≤640):** a targeted step becomes a bottom card (12 px insets, no arrow).
- **Transitions:** the hole and the popover slide (.45 s); `gxPopIn` .35 s.
- **Back/forward:** Back, Next, Skip step, the X, Escape and the arrow keys. A missing target is skipped.
- **Progress:** server, scope person.
- **Tests:** `guided-tab-tours-browser.test.ts`, `guided-tab-tours.test.ts`, `{contacts,stats,channels}-tab-tour`, `guided-experiences-browser`, `guided-experiences-flow-browser`.

**A5. Announcement (`announcement` kind, one step)**. Screenshots: [05 desktop](flow-styles/05-announcement-desktop.png), [05 phone](flow-styles/05-announcement-phone.png).
- **Files:** `guided-announcement.js`.
- **Layout:** a card `min(760)×min(560)`, zoomed up to 1.35× when there is room, holding a sandboxed billboard iframe. A round X sits top right; an optional "Try It Now" sits on the right.
- **Phone (≤640):** full screen.
- **Transitions:** fade .22 s, rise .28 s.
- **Progress:** server.
- **Tests:** `setup-modules-contract`.

**A6. Legacy tab tutorial (`Portal.modules.tutorial`)**
- **Files:** `apps/tutorial/app.js`, loaded by `tab-guides.js`.
- **Layout:** a popover `min(300px)` with a red title and an X, and a nav row with "x of y" on the left and Back/Next on the right.
- **Progress:** server preferences (`seen_tutorials`).
- **Status:** never runs when `FirstMateGuides` is loaded, and no tutorials ship.
- **Tests:** `tab-guides-browser.test.mjs`.

### B. Rail steppers (wizard, closeout, documents)

**B1. `FirstMateSetupWizard`, the only shared stepper**. Screenshots: [06 desktop](flow-styles/06-setup-wizard-domains-desktop.png), [06 phone](flow-styles/06-setup-wizard-domains-phone.png), [07 desktop](flow-styles/07-setup-wizard-app-setup-desktop.png), [07 phone](flow-styles/07-setup-wizard-app-setup-phone.png).
- **Entry:** routes `?workflow=<id>&workflow_step=<step>`:
  - `domain_onboarding`
  - `10dlc` (under `?tab=company_settings&sub=sms`)
  - `money_onboarding`
  - `app_setup:<key>`
  - billing plans
- **Files:** `setup-wizard/setup-wizard.js` (CSS L70–124, rail L427–443, default footer L445–452, render L454–506, routing L556–575).
- **Steps from:** code. `steps:[{id,label,render,renderFooter,validate,status,nextLabel}]`.
  - App setups are generated from a declarative `inventory` (`app-setup-workflows.js` L35–245, about 20 workflows).
- **Step marker:** a left rail, 250 px wide on `#f8fafc` (SMS narrows it to 218).
  - Each step has a 20 px number circle, a label and a status line: Current step, Complete, Needs attention, Not started, In progress.
  - Steps are clickable when `stepNavigable` allows.
  - An optional `railNote` sits at the bottom (security, test mode, "Optional setup").
- **Header:** min-height 58: a step pill at top left (the current step's label) and an X at top right. There is no title line, enforced by `tests/setup-flow-heads.test.mjs` (GP-223).
  - SMS adds an eyebrow "STEP n OF m" and an h2 (26/700) inside the pane.
  - App setups add a pane head (`.fm-app-setup-head`).
- **Footer:**
  - min-height 62, top border.
  - Status note on the left at 11 px (for example "Changes autosave for this branch").
  - Back and "Continue →" (or `submitLabel`) on the right. Buttons are 40 px with radius 9.
  - `renderFooter` lets a step replace it: domains has verify/pay buttons, SMS has refresh/appeal.
  - Validation failures show as a red "Finish this step:" box at the top of the pane.
- **Size:** `min(1180px,100%)` × full height less 28; radius 18; backdrop `rgba(15,23,42,.46)` with a 5 px blur. Billing overrides this to 1000×760.
- **Phone (≤860):** full bleed with radius 0. The rail becomes a horizontal scroller (each step at least 150 px, status hidden) and the safe-area inset is added at the top.
- **Transitions:** none; each step re-renders. During an autosave flush the target step shows a spinner.
- **Back/forward:**
  - Back and rail clicks.
  - Each step change pushes the route, so browser Back walks the steps and deep links work.
  - Escape and the backdrop close through `Portal.modals`; `canClose` can veto.
  - There is no skip.
- **Progress:** the host's `autosave{debounceMs, save, flushOnStep}` plus the URL.
  - Money and SMS keep server drafts.
  - App setups save to `PlatformAPI.branchModules` (`app_setup_workflows`) with a localStorage mirror and resume at the first incomplete step.
  - Domains keeps its workflow in memory plus the server registration.
- **Tests:**
  - `setup-wizard-navigation-browser`, `tests/setup-flow-heads`
  - `app-setup-workflows-ui-contract`
  - `sms-registration-browser`, `tests/sms-registration-{number-search,review}-browser`, `sms-setup-browser`
  - `subscription-service-ui`, `tests/email-domain-inline-browser`, `tests/phone-setup-inline-browser`, `comms-setup-browser`
  - `payments-onboarding.test.ts`, `platform-billing*.test.ts`
- **Not captured:** SMS/10DLC showed its plan page ("SMS Basic, Review & add") because the org has no SMS plan, so the wizard did not open. Money onboarding opened F5 instead because Forward's hosted signup is configured on dev.

**B1b. Setup wizard, inline (`container`, GP-138)**
- **Where:** inside guided setups (texting in comms and appointments, the email-domain path).
- **Chrome:** no head, no rail, no modal and no route. The host names each step (`onTitle`).
- **Footer:** padding `14px 0 2px`, no border; primary pushed right; buttons 42 px with radius 12. At ≤560 the buttons are 46 px and the primary grows ×2.
- **Back:** `backOut` leaves to the host from the first step.

**B2. Closeout (My Projects › Ops)**. Screenshots: [18 desktop](flow-styles/18-closeout-desktop.png), [18 phone](flow-styles/18-closeout-phone.png).
- **How the screenshot was made:** the real dialog was rendered with the closeout checks from `closeout-completion-browser.test.mjs` passed into `publication.read`, because the `project-closeout` provider answers "This feature is not available" in a fresh org.
- **Entry:** the Project/Ops tab, "Close out project" (`data-mt-closeout`, `apps/materials/project.js` L8341). It appears once a labor work order has lines.
- **Files:** `apps/materials/closeout.js` (CSS L42–87, `dialog()` L120–132, `openCloseout` L236–353). It uses the shared `.mt-modal` shell from `apps/materials/project.js` L1073.
- **Steps from:** server data: `project-closeout.checks` returns steps a–g (change orders, signatures, payments, scope, receipts, work orders, expenses) with status and rows. Code supplies only the letters and icons.
- **Step marker:** a left rail, 230 px on `#f8fafc` with a right border.
  - Each item has a 22 px letter circle coloured by status (ok green, warning amber, unavailable grey), the name, and a status icon on the right.
  - The current item is white with an inset border.
  - Above the content: an eyebrow "STEP C OF G" (10 px/850, uppercase) and an h3 beside a 36 px icon tile.
- **Header:** `.mt-modal-head` (min 62) with a 34 px icon tile, the title "Close out project", the project as subtitle, and an X. **Divider:** `border-bottom:1px solid #eaecf0`.
- **Footer:** `#f8fafc`, space-between.
  - Left: "N of M checks have something to look at", or a note input on the last step.
  - Right: Back (not on step a), "Finalize N work orders" (green, step f only), Next →.
  - On the last step: "Close out project", or "Reopen closeout…" (danger) once closed.
  - Buttons are 34 px with radius 8. At ≤620 the footer stacks `column-reverse`.
- **Size:** `min(1080px,100vw-28)` × `min(760px,100vh-28)`. Variants: `is-small` (460) and `is-fit`.
- **Phone (≤760):** the rail becomes a row of letter circles above the content (status icons hidden).
- **Transitions:** none.
- **Back/forward:** Back, Next and free rail clicks. The checks never block, so skipping ahead is allowed. "Go to step F" jumps back. Escape closes. There is no history.
- **Progress:** the step is not kept. A closed project reopens on the last step.
- **Tests:** `closeout-completion-browser.test.mjs`.

**B3. Document workflow stepper (`FMDocWorkflow`)**. Not captured: the project window's Docs tab did not open from the headless script, and opening one creates a document. The description is from code.
- **Entry:** project › Docs › New › template.
  - The create picker is `min(1080)×min(88dvh,860)` and a tray on phone.
  - Also mounted by operations setup (A3), `documents-setup.js`, `apps/documents/program-panel.js`, and the Money invoice flow (`apps/money/project.js` L1350, which hides the step head).
- **Files:** `doc-workflow/firstmate-doc-workflow.js` (markup L4508–4547, rail L4563–4584, nav L4761–4805, CSS L5197–5975). Host: `apps/documents/project.js` (L2757–2797, persistence L2247, history L1390).
- **Steps from:** data: the document template's `workflow{steps:[{id,title,when,audience,items:[{kind,writes}]}]}`. Item kinds are validated on the server (`v1/documents/workflows/kinds.ts`) and drawn by a browser registry (`registerKind`).
- **Step marker:** a rail, 230 px white with a right border.
  - Its head has the workflow name and "Step x of y" (10.5 px).
  - Each step is a 24 px numbered dot: current filled, done green with a check, locked with a lock.
  - The rail is hidden when there is one step.
- **Header:** `.fmdw-step-head` with an `h2` (18/1000), an optional info tip, and step actions on the right. The document chrome above it has Data, Agent, Theme, History, Preview, PDF, More, Present and Send.
- **Footer:**
  - `.fmdw-foot`, padding 12/22, border-top.
  - Previous on the left; then error, Preview toggle, deliverables; then Continue (primary) on the right.
  - The last label is `labels.finish` ("Send"). In narrow containers the buttons collapse to 38 px icons. `footer:false` lets the host draw its own.
- **Size:** fills the host. An optional live preview pane at 44 % on the right is resizable and foldable.
- **Phone (≤760):** a column layout; the rail is a strip at the top, or numbers at the bottom.
- **Transitions:** per item. `fmdw-enter-fade` 180 ms by default, or `grow`/`slide` 220 ms set by `presentation.transition`.
- **Back/forward:**
  - Previous and Continue (which validates).
  - Rail jumps to steps that are done and to the next open one.
  - `auto_skip_when_complete`.
  - The phone back gesture walks the steps through `Portal.navigation.steps`.
- **Progress:** server, `POST .../documents/:id/workflow/state` (`current_step`, `completed_steps`); answers through `onWrite`.
- **Tests:**
  - `doc-workflow-*-browser.test.mjs`
  - `documents-back-control-browser`, `documents-mobile-browser`
  - `document-workflow-content-blocks-browser`, `doc-workflow-single-step-browser`, `doc-workflow-preview-reopen-browser`
  - `operations-measurements-browser`, `tests/doc-workflow-settings-tooltips`
- **B3a, customer portal:**
  - Overlay: full screen on `#f6f8fb` with a 12/18 head bar (title and close).
  - Or inline, with `theme:'portal'` and audience `customer`, who can jump to any step.
  - The step is not kept.
  - No dedicated test.
- **B3b, field signatures app:**
  - Sticky `.fm-sig-head` (42 px back, `h2` 18, ⋯); audience `field`; no workflow title.
  - It hands over to the customer definition when the field steps are done.
  - Saved through the crew API. Tests: `navigation-contract`, `crew-api.test.ts`.
- **B3c, workflow editor preview:** a bottom bar with Previous, "x of y" and Next. The last Next shows a toast "Preview submitted. No data was saved." Tests: `workflow-builder-ui-contract`, `preview-agent-ui-contract`.

### C. Full-screen pagers (onboarding, training, sign-up, ordering)

**C1. Onboarding wizard (first login after sign-up)**. Screenshots: [09 desktop](flow-styles/09-onboarding-wizard-desktop.png), [09 phone](flow-styles/09-onboarding-wizard-phone.png).
- **Entry:** `login.php` sends a new account to `./?onboarding=1`, or the server sets `APP.showOnboarding`. It is suppressed once the org has projects. In the sandbox it is driven by `?sbx_step=`.
- **Files:** `apps/onboarding/wizard.js` (CSS L548–730, phone L1738–1890, pages L1898 and L1997–2021, `goToPage` L2688–2726, dots L2780–2797).
- **Steps from:** code. Pages: branding, users, account_load, email_verification.
  - The phone drops the users page, so the dots show 2 instead of 3.
  - Branding has logo sub-steps.
- **Step marker:** `.ob-progress` dots at the top centre, 8×8; the active one is 28 px wide in primary.
- **Header:** a kicker "STEP x OF y" (11 px uppercase), `.ob-h1` at `clamp(28px,5vw,40px)`/900, and `.ob-sub`. **No close.**
- **Footer:** `.ob-footer` at the bottom of the page (`margin-top:auto`). Back on the left from page 1; Skip (ghost pill) and Next (primary pill) on the right.
- **Size:** a full-viewport overlay on `#f5f6f8` with drifting radial gradients; content `min(680px,94vw)` × `min(92vh)`.
- **Phone (≤520):** `100vw×100dvh`, the dots move into the flow. A further breakpoint at ≤360.
- **Transitions:** horizontal slide, new page from +60 px and the old one to −60 px (.45 s); overlay fade .4 s.
- **Back/forward:** in-page Back and Skip. No history. Stripe returns are restored from state.
- **Progress:** sessionStorage `ob_wizard_state`, plus server tracking (`onboarding_track`, `onboarding_complete`).
- **Tests:** `onboarding-color-picker-browser`, `onboarding-company-name-browser`, `vat-label-credits-browser`, `logo-raster`, `company-onboarding.test.ts`.

**C2. Training lesson player.** Not captured: `?tab=training` landed on My Projects, so Training is off in this org.
- **Entry:** Training › course › lesson.
- **Files:** `apps/training/app.js` (CSS L134–162, player L675–790, quiz L396–440).
- **Steps from:** data. Org lessons with step kinds content, quiz and flashcards, from Training Studio. A quiz has its own "Question x of y".
- **Step marker:** a segmented progress bar (8 px segments; the green fill animates `scaleX` .4 s). At ≥980 the rail also shows "Page x of y".
- **Phone layout:**
  - Header: close (40 px) on the left, then the progress bar.
  - Footer: Back as an icon (52 px, hidden on page 1) and a full-width green Continue/"Finish lesson" (52 px, radius 16).
- **≥980 layout:** a 330 px left rail holds the close button, icon, title, page count, progress and the footer; the content is on the right.
- **Transitions:** the player enters `trn-player-in` .3 s; each step rises in `trn-rise` .3 s.
- **Progress:** server, only on finish (`completeLesson`).
- **Tests:** `training-ui-contract`, `training-api.test.ts`.

**C3. Sign-up sandbox stage runner (`devbar.js`).** This is the sign-up journey after the account exists. Not captured: `?sbx_stage=1` only renders while a sandbox test run is active.
- **Overlay:** fixed, on `#f6f7f9`, `z-index 2147483200`. The card is `min(720px)`, radius 14, padding `clamp(20px,4vw,30px)`.
- **Steps from:** data. Sandbox workflow stages: `builtin_wizard` (which drives C1), `bundle` (a custom `pages/spg_*/page.js`), `placeholder` and `external`.
- **Step marker:**
  - The runner has none. The stage list is in the dev console's "Test run" section, on the right.
  - Pages draw their own: a kicker ("Your company 1 of 3", "Commissions · i of n").
  - `spg_roofing_profile` has its own left rail (`.rp-flow` grid `minmax(190px,220px) 1fr`, 650 px tall). This is the likeliest meaning of "the sign-up panel in the top left". No fixed top-left panel exists in the sign-up code, and the Signup Suite's left column (I4) is a launcher.
- **Footer:** each page draws its own Back/Skip/Continue row (`ctx.back()`, `ctx.complete()`).
- **Progress:** server; `?sbx_stage` is kept with `replaceState`.
- **Tests:** `signup-sandbox-apps-browser`, `signup-sandbox-samples-browser`, `signup-sandbox-*.test.ts`, `signup-journey.test.ts`.

**C4. Report order phone pages.** Not captured.
- **Files:** `apps/project-request/app.js` (L2706–2723, L2863–2995, CSS L2457–2465, L2602–2605).
- **Pages:** location → (photos for Full Exterior) → details → (final, with add-ons). Phone only (≤760); the desktop is one page.
- **Footer:** `.r-mobile-pager` at the bottom of the map panel, with Back (secondary, 34 px) and Next/"Order Report" (min 96 px).
- **Transitions and gestures:** slide ±26 px (.24 s); horizontal swipe over 70 px; shake when blocked.
- **Progress:** localStorage `fm_pending_order_v1`.
- **Tests:** `mobile-order-sequence`, `firstmeasure-mobile-draft`, `order-capture-layout`, `exteriors-guided-camera`, `project-request-mobile-address-focus-browser`, `tests/tray-manual-measurements-browser`.

**C5. Full Exterior ordering.** Flagged; not captured.
- **Files:** `apps/firstmeasure/order/exteriors.js` (`go` L599, render L839+, CSS L659–664).
- **Step marker:** top tabs "1. Order / 2. Capture / 3. Review", with a 2 px underline and locked tabs disabled. Capture has its own sub-flow: 8 guided photos with a 5 px bar and "n of 8".
- **Footer:** sticky `.ext-nav`: Back, then "Continue to capture →", "Review order →" or "Order Full Exterior · $X".
- **Layout:** the desktop `.ext-desk` panel hides the tabs; the phone uses the C4 pager.
- **Progress:** server project draft (`payload()`/`restore()`).
- **Tests:** `exteriors-{desktop-capture,guided-camera,orbital-video,order-draft,photo-workflow}*`, `exteriors-order.test.ts`, `tests/exteriors-order-copy`.

### D. The flow player and its surfaces (today's `flows` runtime)

**D1. Flow player, modal (`FirstMateFlows.open`)**. Screenshots: [12 desktop](flow-styles/12-flow-player-modal-desktop.png), [12 phone](flow-styles/12-flow-player-modal-phone.png).
- **Entry:** the New menu `flow:<id>`.
- **Files:** `flows/flow-player.js` (CSS L27–76, modal L285–300).
- **Steps from:** org data (`flows`, versioned); library templates are `flow_template`.
- **Step marker:** none.
- **Header:** the shell's top row holds only an X (34 px). In the body: a 32 px icon tile, an `h3` step title (16/900), and on the right "who" (contact · project).
- **Footer:** right-aligned with gap 8: an error message (flex), Back (secondary, with arrow), then Continue (primary). Buttons are 38 px with radius 10.
  - The end step's buttons come from the `buttons` block.
  - After finishing: "Open contact"/"Open project" and Close.
- **Size:** `min(620px)`, radius 18; scrim `rgba(16,24,40,.45)`.
- **Phone (≤560):** bottom sheet, radius 18/18/0/0, `max-height:92dvh`.
- **Transitions:** none.
- **Back/forward:**
  - Back calls the server (`runs/:id/back`).
  - A lone routing `choice` advances itself; Enter advances.
  - Escape closes. A run closed early stays resumable.
- **Progress:** server run (`/v1/flows/.../runs`, `/steps/:id` with revision).
- **Tests:** `flows.test.ts`, `flow-editor-browser`, `lead-setup.test.ts`. On the flows-phase0 branch: `tests/flow-player-golden-browser.test.mjs`.

**D2. Call surface (`surface:'call'`)**
- **Where:** the player inside the call panel `section.fmcp-script` (padding 14, `#f8f9fb`, 1 px border, radius 9).
- **Body:** the title grows to 19 px. `say` lines get a 3 px primary left rule and a "SAY" caps label. The panel's own footer is hidden; the player's footer is used.
- **Size:** the call panel is `min(650px)` at bottom right (`right:22px;bottom:20px`) with a dark header `#243846`. In the phone tray it follows the tray's modes.
- **Finish:** `flowFinished` fills the call wrap-up.
- **Tests:** `call-flow-script-browser`, `call-center-modes-browser`, `customer-calls.test.ts`, `phone-tray-browser`, `project-call-tray-browser`.

**D3. CRM panel surface**
- **Where:** inside the worklist (G1), when a row has a run or its list names a `flow_id`.
- **Layout:** the player's head and foot, plus a ghost "Record a result instead" below, right-aligned.
- **Tests:** covered by `call-flow-script-browser` only.

**D4. Preview surface**
- **Entry:** flow editor Play, the leads setup script step, Automations Hub "Try it", Comms › Scripts.
- **Shell:** `.fme-play-shell` `min(560px)`, padding 14/20/20, radius 16, with a top row of flow name and close.
- **Marker:** an amber "Preview: nothing is saved" tag; no step marker.
- **Footer:** Back, Next. At the end, the outcome pill and "Start over".
- **Back:** a client-side path stack.
- **Progress:** none.
- **Tests:** `flow-editor-browser`, `automations-hub-model`, `setup-steps-browser`.

**D5. Flow script editor, View mode**. Screenshots: [13 desktop](flow-styles/13-flow-script-editor-desktop.png), [13 phone](flow-styles/13-flow-script-editor-phone.png). This is the editor, but View mode walks the path like a player.
- **Step marker:**
  - A left step tree.
  - Numbered circles (28 px) beside each card.
  - The previous card at .6 opacity and the next card peeking under a gradient mask.
- **Footer:** none. You move with the wheel, the arrow keys or a click on the peeking card.
- **Size:** cards `min(760px)`, radius 16; the shell is full window.
- **Container queries:** ≤1100 hides the chat; ≤760 hides the tree and the floating box becomes a bottom sheet.
- **Transitions:** track transform .42 s; card opacity .35 s.

### E. Forms (public and staff)

**E1. Forms embed, public**. Screenshots: [15 desktop](flow-styles/15-forms-embed-public-desktop.png), [15 phone](flow-styles/15-forms-embed-public-phone.png). The capture is "Instant roof estimate", 5 steps, `form.html?k=…`.
- **Entry:** a website `<script data-form=KEY>`, `forms-embed/form.html?k=KEY`, the editor preview (E2), or staff entry (E3).
- **Files:** `forms-embed/firstmate-forms-embed.js` (CSS L140–253, `paint` L476–510, `bind` L524–583, `go` L592). It runs in a shadow root.
- **Steps from:** org data, the form definition `{presentation, steps, calculation, settings}`, compiled to a workflow document module on publish. Templates are `form_template`.
- **Step marker:** `presentation.progress`:
  - `bar` (default): 4 px at the top, `role=progressbar`.
  - `dots`: 8 px, the current one 22 px wide.
  - `none`.
  - `presentation.layout:'page'` puts every step on one page.
- **Header:** step 1 only: optional logo (max 52 px), `h2` (26/800) and a subheadline. Header styles are `default`, `band` (primary fill) and `centered`. Each step has an `h3` (20) and a description.
- **Footer:** space-between, padding 20/28/24. Ghost Back on the left; the primary on the right (`start_label`, `next_label`, `submit_label`); fine print on the last step.
- **Size:** `max-width:720` (920 when wide). Corners: default 12, square 0, round 20.
- **Phone:** a container query at ≤560: padding 18, `h2` 22, one-column grids.
- **Transitions:** each step enters `ff-in .22s` (fade, rising 6 px); the bar width animates .25 s.
- **Back/forward:**
  - Back does not validate; Next validates.
  - A lone single-choice question advances after 160 ms.
  - `visible_when` skips steps.
  - Dots are clickable in preview only.
- **Progress:** none (answers in memory, idempotent `submissionId`). Anonymous activity is counted.
- **Tests:** `forms-browser.test.ts`, `forms-api.test.ts`.

**E2. Form editor preview**
- **Where:** Settings › Forms and Leads › a form.
- **Layout:** a two-column editor with the preview pane on the right and a Desktop/Phone switch (phone is 390 max, animated). Clicking a step card in the editor calls `goToStep`.
- **Tests:** `forms-browser.test.ts`.

**E3. Staff form modal**
- **Entry:** New menu `form:<id>`.
- **Files:** `forms-staff/forms-staff.js`.
- **Header:** an `h2` (17) and an X, with a bottom border.
- **Footer:** hidden until the form is submitted; then "Enter another" and "Open the lead" on the right.
- **Size:** `min(720px)`; full screen at ≤600.
- **Tests:** `forms-browser.test.ts`.

### F. Stepped dialogs built by hand

**F1. Appointment booking**. Screenshots: [16 desktop](flow-styles/16-booking-stepped-desktop.png), [16 phone](flow-styles/16-booking-stepped-phone.png), [17 desktop, one-page form](flow-styles/17-booking-one-page-desktop.png).
- **Entry:** `FirstMateBooking.open(...)` from Scheduling, CRM ("Book"), the project schedule and the assistant.
- **Files:** `appointment-booking/booking.js` (`openSteps` L273–400), `booking.css`.
- **Steps from:** code: type → project (→ new) → when → done. `lockProject` drops the project step.
- **Step marker:** labelled 4 px segment bars (Type / Project / Time); the fill animates .4 s. Steps already done are clickable.
- **Header:** `h2` "New appointment" (17/600), an "Advanced" button (opens a bottom sheet) and an X. Each step has an `h3` question.
- **Footer:** space-between with a top border and safe-area padding. Previous (min 112) on the left; Next/Create event/Done (min 140, primary) on the right.
- **Size:** stepped `min(560)×min(780)`. The one-page form is `min(920)`.
- **Phone:** the stepped layout is chosen when the dialog opens at ≤720, or with `steps:true`. It is full screen there.
- **Transitions:** horizontal slide, in ±36 px (.3 s) and out ±28 px (.22 s).
- **Back/forward:** Previous/Next; choosing a type advances after 200 ms. The phone back gesture walks the steps through `Portal.navigation.steps`.
- **Progress:** none.
- **Tests:** `appointment-booking-browser`, `appointment-booking.test.ts`, `appointment-advanced-animation-browser`, `appointment-booking-primary-color`, `appointment-booking-slot-rows`, `appointment-range-picker-browser`, `scheduling-ui-contract`.

**F2. App Studio "New app"**. Screenshot: [20 desktop](flow-styles/20-app-studio-new-app-desktop.png). App Studio has no tab on phone.
- **Steps:** two: "New app" (name, description, icon, colour), then "Where should it appear?".
- **Step marker:** 22×4 bars at the bottom left of the footer.
- **Header:** an `h2` (17/700) that changes per step, and an X; border-bottom.
- **Footer:** `#fbfcfe`, space-between: bars on the left; Back (ghost) and Next/"Create and start building" on the right.
- **Size:** `min(760px)`, radius 18.
- **Transitions:** the dialog fades and rises; steps change instantly.
- **Tests:** `app-studio-browser`, `app-studio.test.ts`, `app-studio-stress`.

**F3. Doc Studio "New" item**
- **Steps:** a chooser with four cards, then name and "Create & design".
- **Header and footer:** an `h2` with an icon and an absolute X; footer right-aligned with Back and primary.
- **Size:** `.fmdx-modal min(820px)`, radius 20.
- **Tests:** `documents-studio-ui-contract` only.

**F4. Payment intake**. Screenshots: [19 desktop](flow-styles/19-payment-intake-desktop.png), [19 phone](flow-styles/19-payment-intake-phone.png). The capture shows the "not set up" state.
- **States:** loading → checkout → processing → success. There is no step marker.
- **Header:** a 20 px title and description, with a dark close button (36 px) on the right.
- **Body:** two columns: amount and methods on the left, the card/bank form on the right.
- **Size:** `min(900px)`; one column at ≤760.
- **Transitions:** `fmpiFade .22s`.
- **Tests:** `tests/payment-intake-not-ready-browser`, `payments-forward-checkout.test.ts`, `payments-mock.test.ts`, `setup-flow-heads`.

**F5. Payments onboarding (Forward hosted)**. Screenshots: [08 desktop](flow-styles/08-payments-forward-hosted-desktop.png), [08 phone](flow-styles/08-payments-forward-hosted-phone.png).
- **What it is:** an iframe to Forward's application with a floating badge ("Set up payments", in the guided-setup style) and a close button.
- **Size:** `min(1640)×min(1116)`; at ≤640 a bottom tray (`fmpTray`).
- **Progress:** at Forward; the return comes as `postMessage`.
- **Can it become a style:** no. Only its frame can.
- **Tests:** `payments-setup.test.ts`, `payment-browser`, `payments-forward-redirect.test.ts`.

**F6. Partners invite / share**
- **Layout:** screens replace the pane content, with no marker and no Back between screens. The confirm row is inline at the end of the form.
- **Share dialog:** `min(540px)`.
- **Tests:** `collaboration-browser`, `collaboration-sharing-dialog`, `partner-invitations-browser`.

### G. In-pane runners

**G1. CRM "Work this list"**. Screenshot: [14 desktop](flow-styles/14-crm-worklist-desktop.png). At phone width the headless run stayed on the empty New leads view.
- **Steps from:** data, the rows of the current view.
- **Step marker:** a 6 px bar (max 360) and "n of m".
- **Header:** X, list name (15/800), bar, count; border-bottom.
- **Footer:** keyboard hints on the left ("S Skip", "Esc Close"); Back and "Skip →" on the right. "Save and next" sits in the result card.
- **Size:** fills the CRM pane (`absolute; inset:0`); the body is a 2-column grid up to 1200.
- **Phone (≤820):** one column; buttons 44 px and equal width.
- **Progress:** none.
- **Tests:** `crm-app-browser` (screenshot `05-worklist`).

**G2. Field visit (`project.field_customer`)**
- **Steps from:** data: the scope template's `visit_workflow`, or the server defaults.
- **Step marker:** a top block with the title and "x/y complete", a 5 px track, and horizontal number chips (min 74, 24 px badge).
- **Footer:** a 3-column grid of Back, "x of y" and Next. Each step also has its own action button.
- **Size:** `min(720px)`.
- **Progress:** server `visit_state`.
- **Tests:** `scope-artifacts.test.ts`, `crew-api.test.ts`.

**G3. Follow-up / call disposition**
- **Layout:** inline under a to-do row: "Call result", then "Schedule next …". It opens with max-height/opacity transitions (.3 s).
- **Progress:** server.
- **Tests:** `follow-up-ui-contract`.

**G4. Camera "what next" panel and scan review**
- **Layout:** phone only; a panel over the stopped camera.
  - Head: a round back chevron and a 16 px title.
  - Foot: filter chips, name, Discard and "Save N pages".
- **Transitions:** `fmcStepIn .28s` (rising 16 px).
- **Progress:** memory.
- **Tests:** `tests/camera-capture-browser`, `document-scanner-browser`, `feed-camera-browser`, `tests/project-window-quick-camera-browser`, `tests/project-trays-camera-browser`.

### H. Presentation

**H1. Presentation player (`FMDocPresent`)**. Not captured; it needs a presentation document.
- **Steps from:** data: the pages of a paged DocModel, with `page.transition` and `page.steps` (builds).
- **Step marker:** a bottom segmented scrubber (4 px, 7 px on hover, with tooltips) and "x / y" in a dark top pill that slides down on hover or at the top edge.
- **Size:** full bleed on `#0b0d12`; the 16:9 stage is scaled to fit.
- **Transitions:** none, fade, slide, push, zoom and morph, plus per-node effects.
- **Back/forward:** arrows, PageUp/Down, Space/Enter/Backspace, swipe, and on-slide action buttons (next, back, sign, send).
- **Progress:** inputs on the server; the position is reported to the host.
- **Tests:** `doc-present-browser`, `customer-presentation-browser`, `presentation-editor-browser`, `roofing-presentation-browser`, `document-presented-signing.test.ts`.

**H2. In-person signing**
- **Layout:** the PDF on the left and the consent/sign panel on the right (`minmax(340px,400px)`); stacked at ≤820.
- **Back:** `onBack` returns to the presentation.

### I. Sign-up entry pages

**I1. Login / register card (`portal/login.php`)**. Screenshots: [10 desktop](flow-styles/10-login-register-desktop.png), [10 phone](flow-styles/10-login-register-phone.png).
- **Screens:** Login and Create Account as top tabs (2 px red underline). Forgot → OTP → Reset hide the tabs.
- **Size:** card 400; with the billboard, a grid `minmax(0,1fr) 400px` up to 1180. At ≤760 it stacks with the billboard at 4:1.
- **Transitions:** height eases (280 ms); forms fade and rise 8 px (220 ms).
- **Navigation:** links only; no close.
- **Tests:** `account-access-browser`, `login-billboard-browser`, `signup-language-browser`, `portal-auth-errors`, `signup-region.test.ts`, `phone-input-browser`.

**I2. Landing sign-up widget.** The same forms in Shadow DOM. Tests: `signup-embed-browser`, `signup-widget-auth.test.ts`.

**I3. `meta-619a` report walkthrough.** A marketing stepper with prev/next and a thumbnail rail; 660 ms lock between moves. Variants `email`, `instantly-signup`, `landing_template` and `meta-619b/c` exist on disk but are not routed by `landing/index.php`.

**I4. Signup Suite**. Screenshots: [11 desktop](flow-styles/11-signup-suite-desktop.png), [11 phone](flow-styles/11-signup-suite-phone.png).
- **What it is:** a dev launcher, not a player. The left column has the layer cards Signup → Org → Configured, and the main area is the launch form.
- **Tests:** `signup-suite.test.ts`.

## 3. Style clusters

### 3.1 Parameters

These are the parameters needed to describe every UI above without a visible change. Names follow flows-arch where it has one; new parameters or values are marked *new*.

| Parameter | Values seen |
|-----------|-------------|
| `steps` (marker) | `none` · `dots` · `bar` (thin progress) · `segments` (equal bars, optionally `labelled`) · `rail` (`numbered` or `lettered`, with or without a per-step status line or icon) · `top` (tabs) · `chips` · `count` (text "x of y", combinable with any of these) · `path` (*new*: D5 peeking cards) · `scrubber` (*new*: H1) |
| `steps_phone` *new* | `strip` (rail becomes a horizontal row) · `bottom` (numbers along the bottom) · `hidden` · `same` |
| `header` | `badge+title` (A1) · `pill` (B1: current step label only, no title) · `icon+title+subtitle+divider` (B2) · `title+divider` (E3, F1, F2, G1) · `kicker+h1` (C1) · `close-only` (D1: title moves into the body) · `none` (inline) |
| `eyebrow` *new* | `none` · `step x of y` (B2, SMS in B1, C1 kicker) |
| `footer` | `right` (status or error left, then Back, Skip, Primary, all right-aligned: A1, B1, D1, B2) · `split` (Back far left, Primary far right: C1, E1, F1, B3) · `grid3` (Back, count, Next: G2) · `inline` (row at the end of the content: A3, B1b, F6) · `rail` (the footer lives in the side rail: C2 ≥980) · `none` (D5, H1) |
| `footer_rule` *new* | `border` · `tint` (B2 `#f8fafc`, F2 `#fbfcfe`) · `none` |
| `skip` *new* | `none` · `step` (A1, A4 "Skip step") · `page` (C1 Skip) · `row` (G1 Skip) |
| `sheet` | `popover-340` · `dialog-560` (F1, D4) · `dialog-620` (D1) · `dialog-720/760/820/900` (E3, F2, F3, F4) · `fit-960` (A1, grows to the step) · `wide-1080` (B2) · `wide-1180` (B1) · `full` (C1, C2, H1, F5) · `host` (B3, D2, D3, G1, G2) |
| `phone` | `bottom-sheet` (A1, D1, A4 targeted) · `full` (A2, B1, C1, F1, E3) · `host` |
| `transition` | `none` (B1, B2, D1, F2) · `vertical` (A1: ±48 px) · `slide-x` (C1 ±60, F1 ±36, C4 ±26) · `fade-up` (E1 6 px, C2) · `per-item` (B3) · `slide-set` (H1: fade, push, zoom, morph) |
| `agent` | `none` · `column-360` (A2; on phone it folds to a handle) |
| `preview` | `none` · `side-44%` (B3, resizable and foldable) · `device-switch` (E2) |
| `layout` | `steps` · `page` (E1, all steps on one page) |
| `theme` | `platform` · `portal` (B3a) · `form` (E1 corners and header band) · `dark` (H1) · `call` (D2 `say` rule) |
| `back` *new* | `in-flow` · `history` (B1 pushes the route) · `gesture` (A1, B3, F1 `Portal.navigation.steps`) · `server` (D1 run back) |
| `close` *new* | `x` · `x-confirm` (A1 "Skip setup?") · `none` (C1, I1) |

### 3.2 The styles

Each style lists its defining parameter values and the existing UIs that map onto it **with no visible change**. "Near" lists UIs that would need a small, noted change.

**1. `setup_sheet`: centred sheet, fits the step, no step marker**
- **Parameters:** `steps:none`, `header:badge+title`, `close:x-confirm`, `footer:right`, `footer_rule:border`, `skip:step`, `sheet:fit-960`, `phone:bottom-sheet`, `transition:vertical`, `back:gesture`.
- **Maps exactly:** A1. A5 maps as a one-step sheet with an iframe body and `footer:none`.
- **Near:**
  - A3 modules: lift their own Back/Continue rows into the sheet footer. That is a visible change to the button rows (today: Back far left, primary far right, inline).
  - F5: the Forward frame uses the same badge and close. Only the frame becomes a style; the content stays third party.

**2. `setup_agentic`: `setup_sheet` with an assistant column**
- **Parameters:** as `setup_sheet` plus `agent:column-360`, `sheet:fit-1120`, and `phone:full` with an agent handle.
- **Maps exactly:** A2.

**3. `modal`: compact flow dialog**
- **Parameters:** `steps:none`, `header:close-only` (title, icon and who in the body), `footer:right`, `sheet:dialog-620`, `phone:bottom-sheet`, `transition:none`, `back:server`.
- **Maps exactly:** D1. D4 maps as `modal` with `sheet:dialog-560`, a "preview" tag and an outcome end.
- **Near:**
  - E3: it needs `header:title+divider` and `sheet:dialog-720` with `phone:full`. That is a parameter change, not a new style.
  - F4: a single checkout step plus states; it has no step navigation.

**4. `stepped_dialog` (*new name*): dialog with a header divider and a segment marker**
- **Parameters:** `header:title+divider`, `steps:segments` (F1 `labelled`; F2 mini bars in the footer), `footer:split`, `sheet:dialog-560…760`, `phone:full`, `transition:slide-x` (F1) or `none` (F2), `back:gesture` (F1).
- **Maps exactly:** F1 stepped, F2, F3 (with `steps:none`).
- **Note:** F1 on desktop is a different one-page form (17), not a step flow. As a flow it would be `layout:page`.

**5. `rail_wizard`: large sheet with a numbered side rail and a status per step**
- **Parameters:** `steps:rail` (numbered, status line), `steps_phone:strip`, `header:pill`, `footer:right` with a status note on the left, `sheet:wide-1180`, `phone:full`, `transition:none`, `back:history`, `close:x`, plus a rail note.
- **Maps exactly:** B1 and all its callers (domains, app setups, money, SMS, billing plans).
  - SMS adds an `eyebrow` and a narrower rail (218). Billing uses `sheet:1000×760`.

**6. `closeout_rail`: `rail_wizard` with a lettered rail, a status icon per step and a titled header**
- **Parameters:** `steps:rail` (lettered, status colour plus icon), `steps_phone:strip`, `header:icon+title+subtitle+divider`, `eyebrow:step x of y`, `footer:right`, `footer_rule:tint`, `sheet:wide-1080`, `phone:full`, `transition:none`, `back:in-flow`, free navigation (checks never block).
- **Maps exactly:** B2.
- **Could merge with `rail_wizard`:** B1 and B2 differ only in parameters (`rail` markers numbered vs lettered, `header` pill vs title+divider, eyebrow, sheet width). That makes one style with two presets.

**7. `document_stepper`: rail stepper that fills its host, with optional live preview**
- **Parameters:** `steps:rail` (numbered dots, "Step x of y" in the rail head; hidden when there is one step), `steps_phone:strip|bottom`, `header:title` (actions on the right, no divider), `footer:split`, `sheet:host`, `preview:side-44%`, `transition:per-item`, `back:gesture`, `theme:platform|portal`.
- **Maps exactly:** B3, B3a, B3b, the operations module inside A3, and the Money invoice flow.
- **Near:** B3c (editor preview) uses `steps:count` in a bottom bar, `footer:split`.

**8. `full_screen` (*new name*; covers flows-arch `signup_panel`): full-viewport pager**
- **Parameters:** `sheet:full`, content column `min(660–680px)`, `steps:dots|segments` at the top plus `count`, `header:kicker+h1`, `close:none`, `footer:split` with `skip:page`, `transition:slide-x`, `phone:full`.
- **Maps exactly:**
  - C1 (`dots`).
  - C2 (`segments`, green primary, close on the left; at ≥980 `footer:rail` with a 330 px rail).
  - C3 placeholder card (`steps:none`, card 720).
- **Near:**
  - C3 bundle pages each draw their own buttons and kicker. `spg_roofing_profile` adds a 220 px rail, which is `rail_wizard` inside the card.
  - C4/C5 report ordering: phone-only paging in a host (`sheet:host`, `steps:none` on phone, `top` tabs in C5), `transition:slide-x` and swipe.

**9. `call_script`: flow inside the call panel**
- **Parameters:** `steps:none`, `header:title-19`, `theme:call` (`say` rule and label), `footer:right`, `sheet:host` (`min(650px)` panel at bottom right or the phone tray).
- **Maps exactly:** D2.

**10. `panel`: flow in a host pane**
- **Parameters:** `steps:none`, `sheet:host`, `footer:right`, plus a host extra action ("Record a result instead").
- **Maps exactly:** D3. Inside it, G1 has its own runner chrome (`steps:bar+count`, `header:title+divider`, `footer:split` with `skip:row`), and the flow player is mounted per row.
- **Near:**
  - G2 field visit: `steps:chips+count`, `footer:grid3`, `sheet:host-720`.
  - B1b inline wizard: `steps:none`, `footer:inline`.
  - G3 disposition: inline stages, `transition:expand`.

**11. `public_page`: embeddable form on a customer's site**
- **Parameters:** `steps:bar|dots|none`, `layout:steps|page`, `header:` (logo + `h2` on step 1; `default|band|centered`), `footer:split`, `sheet:720|920` with a container query at 560, `transition:fade-up`, `theme:form` (corner radius 0/12/20, primary), `back:in-flow`, `close:none`.
- **Maps exactly:** E1, E2 (inside a `preview:device-switch` frame), and the E3 body.

**12. `coach_marks`: anchored popover tour**
- **Parameters:** `sheet:popover-340`, `steps:dots`, `footer:right` with dots on the left, `skip:step`, `phone:bottom-card`, `transition:slide` (hole + popover), plus a target and a placement per step.
- **Maps exactly:** A4. A6 is `steps:count` and is dead code.

**13. `presentation`: slides**
- **Parameters:** `sheet:full`, `theme:dark`, `steps:scrubber+count`, `header:auto-hide pill`, `footer:none` (buttons on the slides), `transition:slide-set`, `back:keys+swipe`.
- **Maps exactly:** H1. H2 is a separate signing step.

**Outside the player (not styles):**
- I1/I2 login and register: tabbed auth card; its steps are authentication.
- I3: marketing walkthrough.
- I4: Signup Suite launcher.
- D5: the flow editor. Its View mode is a candidate `path` style if wanted.
- G4: camera panel, device capture.
- F5: Forward's iframe content.
- F6: partners screens (single forms, could be `modal` flows).
- X: deprecated proposal builder.

### 3.3 Mapping table (flows-arch provisional name → inventory)

| flows-arch provisional | This inventory | UIs |
|------------------------|----------------|-----|
| `setup_sheet` | 1 | A1, A5 (A3 after lifting the module buttons) |
| `setup_agentic` | 2 | A2 |
| `signup_panel` | 8 `full_screen` | C1, C3, C2 (C4/C5 near) |
| `closeout_rail` | 6 (could merge with 5 `rail_wizard`) | B2; B1 and its callers |
| `document_stepper` | 7 | B3, B3a, B3b, operations module |
| `call_script` | 9 | D2 |
| `modal` / `panel` | 3, 10 | D1, D4 (preview), D3, G1 runner, G2, B1b |
| `public_page` | 11 | E1, E2, E3 body |
| (missing) | 4 `stepped_dialog` | F1, F2, F3 |
| (missing) | 5 `rail_wizard` | B1: domains, app setups, money, SMS, billing plans |
| (missing) | 12 `coach_marks` | A4 |
| (missing) | 13 `presentation` | H1 |

## 4. What a single player has to carry (cross-cutting findings)

- **Four places keep progress:**
  - server run or progress: A, D, B3, G2
  - host autosave plus the URL: B1
  - sessionStorage: C1
  - localStorage: C4 and the app setup mirror
  - none at all: E, F, G1, B2's step
- **Three back mechanisms:**
  - route history (B1 pushes `workflow_step`)
  - `Portal.navigation.steps` for the phone gesture (A1, B3, F1)
  - in-flow only (everything else)
- **Animation differs per family:** vertical in setups, horizontal in onboarding and booking, fade-up in forms, per-item in documents, none in rails and in the flow player. A style has to own its transition.
- **The rule for step markers splits the families.** Setups and flows deliberately show none, because the number of steps is unknown and branching. Rails and dots show a fixed list. For rail and dot styles, a branching flow needs a "known steps so far" or a "path" projection.
- **Button order splits two ways:**
  - "right": Back, Skip and Primary grouped on the right (setups, wizard, closeout, flow player, tours).
  - "split": Back far left, Primary far right (onboarding, forms, booking, documents, report order).
  - The A3 module rows use "split" inside a "right" sheet, which is why setups look inconsistent today.
- **Headers:** B1 is forbidden a title line (GP-223, `tests/setup-flow-heads.test.mjs`). B2 has one with a divider. A1 has a badge, title and no divider. Any merge of B1 and B2 must keep that test's rule per preset.
- **Phone breakpoints are all different:** 520, 560, 600, 640, 720, 760, 820, 860, and container queries in E1 and D5. The layout-by-available-space rule (container queries) is used only in E1 and D5.
- **Close and abandon:** A1 asks before closing; C1 and I1 have no close; B1 can veto (`canClose`); D1 leaves the run resumable.
- **Test coverage is uneven:** the setup sheet, documents, booking and forms have many browser tests. The customer portal stepper (B3a), the CRM panel surface (D3), the Doc Studio "New" item (F3) and `devbar.js` have none of their own.

## 5. What was not captured, and how to get it

| UI | Why | How |
|----|-----|-----|
| B3 document stepper (and B3a/b/c) | The Docs tab in the headless project window could not be clicked, and opening a template creates a document | Open a project in Chrome › Docs › New › Estimate; customer side via the portal link |
| H1 presentation | Needs a presentation document | Docs › a presentation › Present |
| C2 training | Training is off in a new sandbox org | An org with Training on › a lesson |
| C3 sandbox stage runner | Only renders during an active sandbox test run | Dev console › Test run on a sandbox org, then `?sbx_stage=n` |
| C4/C5 report order | Needs the order flow at phone width (C5 is flagged) | Phone viewport › project › Order report |
| D2 call script, D3 CRM panel, D4 preview | Need a call, a lead with a run, or the editor's Play (the headless click opened the editor's View mode instead) | Phone tray › Call script; CRM › Pipeline › Worklist on a flow list; CRM settings › Flows › Edit › Play |
| A2 desktop | The agentic preview did not open at 1280 headless (the phone did) | `FirstMateGuides.preview('materials.pricebook_setup.roofing')` in an open project |
| B1 SMS/10DLC | Needs an SMS plan first | Settings › Phone › SMS registration after adding SMS Basic |
| G1 phone, F2 phone | G1 stayed on an empty view; App Studio has no phone tab | n/a |
| G2 field visit, G3 disposition, G4 camera | Need a scheduled visit, a sales to-do, or a camera | See the entries |
