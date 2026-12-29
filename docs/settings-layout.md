# Settings layout contract

Settings is one page shell with three layers:

1. The active broad category supplies the wrapping title above the left category rail; Settings does not render category subtitles.
2. Broad categories are listed in the left sidebar (a horizontal rail on narrow screens).
3. A category's smaller views are hoisted into the dedicated top-right bubble-tab row, outside the white content surface. When no subtabs exist, that surface takes the row's space.

Do not add category markup, headings, click handlers, or permission checks directly to the shell. Add one entry to `settingsSections` in `public/libraries/apps/settings/company.js`. Every entry must provide a stable route `id`, `allowed`, `icon`, `title`, `subtitle`, `tabId`, and `paneId`; `subtitle` remains metadata but is not rendered in the compact shell. Use `term` when the title is terminology-aware. `My Settings` remains the first and default category.

For views inside a category, use `FirstMateSettingsPages.subTabs()` and `FirstMateSettingsPages.bindSubTabs()` from `public/libraries/settings-pages/firstmate-settings-pages.js`. The category owns its state and route updates; the helper owns tab semantics and bubble chrome. Existing settings modules retain their selectors for compatibility, but their tab systems are normalized by the shared shell styles.

## Migration inventory

All currently reachable broad categories use the shared title/subtitle, sidebar entry, content pane, active state, and route behavior:

- [x] My Settings
- [x] Notifications — per-app in-app and phone push preferences, including Measurements report events
- [x] Company
- [x] Money — Accounts, Payments, Disputes
- [x] Calls — call queues, assignments, follow-up cadence, and outcomes, for an organization without Communications
- [x] Contacts — Import contacts, Import history
- [x] Feedback — Set up, Responses
- [x] Equipment
- [x] Communications — My phone, Numbers, Calls, Inbox, Texts, Website chat, Templates, Call scripts, Call lists, Layout ([Communications](architecture/communications-app.md#settings)); drawn by `apps/comms/settings.js`, the same pages as the gear in Communications
- [x] AI Agents
- [x] API & agents — the person's own API keys (make one, shown once with a ready setup for the chosen agent; revoke) and, for administrators, Everyone's connections. Drawn by `public/libraries/apps/settings/api-agents.js` with the setup text from `public/libraries/api-access/agent-setup.js`; shown while the organization has `platform.api_access` on, and the page says who to ask when the person may not connect ([API access](architecture/api-access.md))
- [x] Channels
- [x] People — Overview, Users, Groups (named by terminology), Departments, Subcontractors. The category fills its own pane from `public/libraries/apps/people/people-settings.js`; each sub-page registers with `FirstMatePeople.views.register`. It replaced the Users, Departments and Crews and Subcontractors settings: `sub=users` and `sub=crews` links are redirected to the matching People page in `normalizeSettingsLocation`
- [x] Payroll
- [x] Reports
- [x] Documents
- [x] Configuration — Custom Fields, Terminology, Projects, Celebrations, Insights, Apps
- [x] Scheduling
- [x] Project Scopes — data-driven scope groups (Sales and Production by default), starred new-project fallback, conditional lead-field routing, a two-step catalog-to-scope creation workflow that can reuse already-installed templates, and per-scope Details and Boards & Automations views (scope commission views were removed; pay comes from [pay rules](architecture/pay-rules.md))
- [x] Storage
- [x] SMS — carrier registration, for an organization without Communications
- [x] Domains & Hosting
- [x] Features & Apps — Features & Apps, Manage My Apps, App Locations, Presets, Permission Sets
- [x] Pricebook — Pricebook, Generate from proposals
- [x] Proposals
- [x] Forms and Leads — website form kinds and Lead Import
- [x] Billing
- [x] App download — store links and organization-gated development builds
- [x] Offline — this device's saved data, limits and waiting changes (drawn by `platform-offline/offline-ui.js`; shown where the offline worker is in use)

The layout contract test is `public/v1/tests/settings-layout-contract.test.mjs`. Update the inventory and contract deliberately when a category or nested view is added.
