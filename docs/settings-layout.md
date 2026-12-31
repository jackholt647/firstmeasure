# Settings layout contract

The design, the shell and the kit every page is made of are in [settings](architecture/settings.md). This is the inventory of
categories and the contract for panes that are not on the kit yet.

Do not add category markup, headings, click handlers or permission checks to the shell. Add one entry to `settingsSections` in
`public/libraries/apps/settings/company.js` with a stable route `id`, its `group`, `allowed`, `icon`, `title`, `subtitle`
(metadata, not drawn), `tabId` and `paneId`; `many:true` when it has several pages, and `term` when the title is terminology.

A pane that is not on the kit declares its pages with `FirstMateSettingsPages.subTabs()` and `bindSubTabs()`
(`public/libraries/settings-pages/firstmate-settings-pages.js`). The shell hides that row and lists the pages on the left,
under the category; the pane keeps its own state and address.

## Migration inventory

All currently reachable broad categories use the shared title/subtitle, sidebar entry, content pane, active state, and route behavior:

- [x] My Settings
- [x] Notifications — per-app in-app and phone push preferences, including Measurements report events
- [x] Company
- [x] Financials — Online payments (with Payment account), Invoices, Payment reminders, Costs, Accounting ([Financials](architecture/financials-app.md)); drawn by `apps/finance/settings.js`, the same pages as the gear in Financials
- [x] Views — Who gets leads, Lead sources, Forms, Cancellations ([CRM](architecture/crm.md)); drawn by `apps/crm/settings.js`, the same pages as the gear in Views
- [x] Follow-ups (`calls`) — when nobody answers, call back choices and outcomes, for an organization without Communications: Communications' own Call lists page, alone
- [x] Contacts — Import contacts, Import history
- [x] Equipment
- [x] Communications — My phone, Numbers, Calls, Inbox, Texts, Website chat, Templates, Call scripts, Call lists, Layout ([Communications](architecture/communications-app.md#settings)); drawn by `apps/comms/settings.js`, the same pages as the gear in Communications
- [x] AI Agents
- [x] API & agents — the person's own API keys (make one, shown once with a ready setup for the chosen agent; revoke) and, for administrators, Everyone's connections. Drawn by `public/libraries/apps/settings/api-agents.js` with the setup text from `public/libraries/api-access/agent-setup.js`; shown while the organization has `platform.api_access` on, and the page says who to ask when the person may not connect ([API access](architecture/api-access.md))
- [x] Channels
- [x] People — Overview, Users, Groups (named by terminology), Departments, Subcontractors. The category fills its own pane from `public/libraries/apps/people/people-settings.js`; each sub-page registers with `FirstMatePeople.views.register`. It replaced the Users, Departments and Crews and Subcontractors settings: `sub=users` and `sub=crews` links are redirected to the matching People page in `normalizeSettingsLocation`
- [x] Payroll — Pay days, Pay plans, Splits; drawn by `apps/settings/payroll.js`, the same as behind Payroll's gear
- [x] Reports
- [x] Documents
- [x] Configuration — Custom fields, Terminology, Projects, Celebrations and insights ([settings](architecture/settings.md), `apps/settings/configuration.js`)
- [x] Scheduling
- [x] Project Scopes — a kit app ([settings](architecture/settings.md), `apps/settings/scopes.js`): scopes as rows by category with a switch, one scope as rows that open its parts (stages, to-dos, documents, events, automations and the rest), and New projects: the categories and, for a company without Views, where leads start, missed calls and the limit on open sales (with Views those are Views › Who gets leads) (pay comes from [pay rules](architecture/pay-rules.md))
- [x] Storage
- [x] Texts (`sms`) — carrier registration, for an organization without Communications: Communications' own Texts page, alone
- [x] Domains & Hosting
- [x] Features & Apps — Features & Apps, Manage My Apps, App Locations, Presets, Permission Sets
- [x] Pricebook — Pricebook, Generate from proposals
- [x] Lead Import — the sources, connected ones first, and recent deliveries; the assistant is the top bar's
- [x] Automations
- [x] Connections
- [x] Team posts
- [x] Checklists — default checklists, what each stage adds
- [x] Canvassing — outcomes, appointments
- [x] Material calculations — Calculations, Resource categories
- [x] Billing
- [x] App download — store links and organization-gated development builds
- [x] Offline — this device's saved data, limits and waiting changes (drawn by `platform-offline/offline-ui.js`; shown where the offline worker is in use)

The layout contract test is `public/v1/tests/settings-layout-contract.test.mjs`. Update the inventory and contract deliberately when a category or nested view is added.
