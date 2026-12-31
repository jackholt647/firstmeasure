import { registerCapabilities, validateCapabilityRegistry, type CapabilityDefinition } from "./capabilities.js";
import { listDocumentTypes } from "../documents/types/registry.js";

/**
 * New-button vocabulary — data-driven from the document type registry: every
 * registered document type contributes a `doc:<type_id>` action ("start a new
 * document of that type"), alongside the built-in workflow actions. Used by
 * platform.new_button_mode (default action) and platform.new_button_items
 * (which actions the selector menu lists).
 */
const NEW_BUTTON_WORKFLOW_ITEMS: Array<[string, string]> = [
  ["project", "New Project"],
  ["contact", "New Contact"],
  ["report", "New Report"],
  ["document", "New Document"],
  ["payment", "New Payment"],
  ["appointment", "New event"]
];
const NEW_BUTTON_DOC_TYPE_ITEMS: Array<[string, string]> = listDocumentTypes()
  .filter((type) => type.id !== "generic")
  .map((type) => [`doc:${type.id}`, `New ${type.label}`]);
const DOCUMENT_TYPE_OPTIONS: Array<[string, string]> = listDocumentTypes()
  .map((type) => [type.id, type.label]);
const NEW_BUTTON_ITEM_OPTIONS: Array<[string, string]> = [
  ...NEW_BUTTON_WORKFLOW_ITEMS,
  ...NEW_BUTTON_DOC_TYPE_ITEMS
];

/**
 * Built-in capability declarations.
 *
 * Every node the platform ships is declared here. Modules that add new
 * capabilities later can call registerCapabilities() from their own
 * `capabilities.ts` (imported for side effect before the API boots); the
 * settings UI, presets, and solver pick new nodes up automatically.
 *
 * Default values are not declared here: they are the config library entry
 * capability_defaults/platform (docs/architecture/config-library.md), edited on
 * dev. A new value capability is off (its minimum, its first option) until that
 * entry names it.
 *
 * Value-bearing nodes use two-segment `group.flag` keys because org overrides
 * are stored in the legacy `data.app_flags[group][flag]` document shape.
 * Keys of pre-existing flags MUST NOT change: they are referenced by 26+
 * frontend call sites and stored org documents.
 */

const definitions: CapabilityDefinition[] = [
  {key:"platform.collaboration",kind:"app",label:"Partners",icon:"fa-handshake",category:"Sales & Customers",runtime_app_id:"partners",description:"Authenticated resource sharing and partner relationships."},
  ...([
    ["view_partners","View partners","read","partners","See partner companies, engagements and the documents they send."],
    ["use_external_shares","Use shared work","read","sharing","Open and work on projects and items shared between partners."],
    ["manage_external_connections","Manage partner connections","write","partners","Connect to partner companies and change how work is assigned to them."],
    ["manage_external_sharing","Manage sharing","write","sharing","Share work with partners and revoke shares."],
    ["manage_external_privacy","Manage partner privacy","write","sharing","Choose what partners can see about this company."],
    ["manage_partner_payments","Pay partners","write","partner_payments","Pay partner invoices and record payments made outside the platform."],
    ["view_channels","View shared channels","read","shared_channels","Read channels shared with partners."],
    ["send_channel_messages","Post in shared channels","write","shared_channels","Post messages in channels shared with partners."]
  ] as const).map(([key,label,access,permission_group,description])=>({key:`permission.${key}`,kind:"permission" as const,parent:"platform.collaboration",permission_key:key,access,permission_group,label,description})),
  { key: "platform.platform_billing", kind: "feature", label: "Platform Billing", description: "Platform subscriptions, usage, storage charges and invoices." },
  { key: "permission.view_platform_billing", kind: "permission", parent: "platform.platform_billing", permission_key: "view_platform_billing", access: "read", permission_group: "billing", label: "View platform billing", description: "See platform subscriptions, usage and invoices." },
  { key: "permission.manage_platform_billing", kind: "permission", parent: "platform.platform_billing", permission_key: "manage_platform_billing", access: "write", permission_group: "billing", label: "Manage platform billing", description: "Accept platform pricing, cancel subscriptions and pay platform invoices." },
  { key: "mobile.app_download", kind: "feature", label: "App Download", description: "Show mobile app download links in Settings." },
  { key: "mobile.developer_downloads", kind: "feature", label: "Mobile Test Downloads", description: "Allow private test builds on development deployments only.", requires: ["mobile.app_download"] },
  {
    key: "firstmeasure.new_report_project",
    kind: "setting",
    type: "select",
    label: "New Reports Start New Projects",
    description: "Automatically skip project selection when New Report is the primary button. Override to always start a new project or always show the project picker.",
    options: [["auto", "Automatic (follow New button)"], ["on", "On (start a new project)"], ["off", "Off (choose a project)"]]
  },
  { key: "firstmeasure.metric_measurements", kind: "feature", label: "Metric Measurements", description: "Default new reports to metric measurements." },
  { key: "firstmeasure.report_localization", kind: "feature", label: "Platform Language and Units", description: "Allow Company settings to customize platform language, report language and measurement units, with optional personal interface language." },
  { key: "firstmeasure.exteriors", kind: "feature", label: "Full House Reports", description: "Allow customers to order full-house exterior measurements with mandatory reference photos." },
  { key: "firstmeasure.exteriors_photo_review_test", kind: "feature", label: "Full House Photo Review Test", description: "Non-production only: preview review without photos. Does not bypass order validation.", requires: ["firstmeasure.exteriors"] },
  { key: "firstmeasure.exteriors_commercial", kind: "feature", label: "Commercial Full House Reports", description: "Allow full-house ordering for commercial properties.", requires: ["firstmeasure.exteriors"] },
  { key: "firstmeasure.exteriors_multifamily", kind: "feature", label: "Multifamily Full House Reports", description: "Allow full-house ordering for multifamily properties.", requires: ["firstmeasure.exteriors"] },
  // GP-297: dev only until released on purpose; off by default, so an editor release that carries the page changes nothing.
  { key: "firstmeasure.report_org_materials", kind: "feature", label: "Report Materials From Company Formula", description: "The roof report's materials page draws the company's own material formula (the Operations measurement defaults) instead of the report's standard estimate. Only for companies that saved their own formula." },
  { key: "firstmeasure.materials_promo", kind: "feature", label: "Materials Coming Soon Promo", description: "Pilot a Materials advertising tab in projects. Hidden when the real Materials app is enabled; does not grant platform access." },
  { key: "platform.expanded_access", kind: "feature", label: "Expanded Platform Access", description: "Operator-controlled access to platform apps beyond FirstMeasure." },
  { key: "platform.more_apps", kind: "feature", label: "More Apps", description: "Shows the app catalog and discovery controls.", requires: ["platform.expanded_access"] },
  { key: "platform.my_settings", kind: "feature", label: "My Settings", description: "Personal language and appearance preferences in Settings.", requires: ["platform.expanded_access"] },
  { key: "platform.left_column_settings", kind: "feature", label: "Personal Left Column Settings", category: "Platform & Appearance", description: "Show personal left-column width, tabs, resizing and layout controls in My Settings." },
  // docs/architecture/api-access.md. Turning it off stops every outside agent and program of the organization at its next call.
  { key: "platform.api_access", kind: "feature", label: "API & agent connections", category: "Platform & Appearance", description: "People can connect their own AI agents (Claude, Codex, Cursor and others) and programs to FirstMate through the FirstMate API, limited to what they may do themselves." },
  { key: "platform.connections", kind: "feature", label: "Connections", category: "Platform & Appearance", description: "External connections, credentials, published data, webhooks and connection automations." },
  // docs/architecture/google-calendar-sync.md. On by default; it shows only in Settings › Connections, so Connections must be on too.
  // docs/architecture/quickbooks.md. On by default like Google Calendar: it shows only in Settings › Connections, and sends nothing until an admin connects a company and turns sending on.
  { key: "platform.quickbooks", kind: "feature", parent: "platform.connections", label: "QuickBooks Online", category: "Platform & Appearance", description: "Connect a QuickBooks Online company in Settings › Connections and send customers, projects, invoices, payments, refunds and processor deposits to it; invoice balances and payments entered in QuickBooks come back." },
  { key: "platform.google_calendar", kind: "feature", parent: "platform.connections", label: "Google Calendar Sync", category: "Platform & Appearance", description: "Each person can connect their Google account in Settings › Connections and keep their schedule and a Google calendar in step both ways." },
  // docs/architecture/calendar-sync.md: the same sync with Outlook and Apple (iCloud) calendars, each its own switch.
  { key: "platform.outlook_calendar", kind: "feature", parent: "platform.connections", label: "Outlook Calendar Sync", category: "Platform & Appearance", description: "Each person can connect their Microsoft account (Outlook, Microsoft 365) in Settings › Connections and keep their schedule and Outlook calendars in step both ways." },
  { key: "platform.apple_calendar", kind: "feature", parent: "platform.connections", label: "Apple Calendar Sync", category: "Platform & Appearance", description: "Each person can connect their iCloud account in Settings › Connections and keep their schedule and Apple calendars in step both ways." },
  { key: "platform.company_extended_palette", kind: "feature", label: "Extended Company Palette", description: "Supporting brand colors and palette generation.", requires: ["platform.expanded_access"] },
  { key: "platform.company_business_address", kind: "feature", label: "Company Business Address", description: "Business address fields in company settings.", requires: ["platform.expanded_access"] },
  { key: "platform.company_advanced_logos", kind: "feature", label: "Advanced Company Logos", description: "Alternate logos and advanced logo appearance controls.", requires: ["platform.expanded_access"] },
  { key: "platform.people_access", kind: "feature", label: "Platform People & Access", description: "Use the platform people, workforce and access management UI instead of the familiar FirstMeasure Users screen.", requires: ["platform.expanded_access"] },
  // Branches and regions (docs/architecture/branches.md). Off: the organization has one implicit branch and nothing about branches shows.
  { key: "platform.multiple_branches", kind: "feature", category: "Platform & Appearance", label: "Multiple Branches", description: "Run more than one branch, group branches into regions, and limit what people see and manage to their own branches.", requires: ["platform.expanded_access"] },
  // Offline (docs/architecture/offline.md). Read by the asset manifest: where it is off, a device removes its saved code and stops queueing.
  { key: "platform.offline", kind: "feature", category: "Platform & Appearance", label: "Offline", description: "Keep the app, the data people have seen and the changes they make on the device, so the portal works without a connection." },
  // --- Apps: top-level product surfaces -----------------------------------
  {
    key: "apps.notifications",
    kind: "feature",
    icon: "fa-bell",
    category: "Platform & Appearance",
    label: "Notifications",
    description: "Personal notification preferences and delivery across the portal and phone apps."
  },
  {
    key: "apps.projects",
    kind: "app",
    icon: "fa-folder-open",
    category: "Project Delivery",
    label: "Projects",
    description: "Core project management: project records, viewer, and workflows. Most other apps build on it.",
    catalog_stub: "Projects, workflows, and job records.",
    runtime_app_id: "projects"
  },
  {
    // GP-618: the Automations Hub (GP-72, GP-110) was an experiment. Off unless an organization turns it on; no signup
    // configuration has it. Its default is library data (capability_defaults/platform).
    key: "apps.automations_hub",
    kind: "app",
    icon: "fa-diagram-project",
    category: "Project Delivery",
    label: "Automations Hub",
    description: "A flowchart of every automation by pipeline and stage, in More apps.",
    catalog_stub: "Automations by pipeline and stage.",
    requires: ["apps.projects"],
    runtime_app_id: "automations_hub"
  },
  {
    key: "platform.project_boards",
    kind: "feature",
    parent: "apps.projects",
    label: "Project Boards",
    description: "Show project boards, stage grouping, board fields and Manage View controls in My Projects."
  },
  {
    key: "platform.project_stages_view",
    kind: "feature",
    parent: "apps.projects",
    label: "Project Stages View",
    description: "Enables the Stages view mode in the Projects tab."
  },
  {
    key: "platform.project_assignments",
    kind: "feature",
    parent: "apps.projects",
    label: "Project Assignments",
    description: "Shows scope-provided assignment fields, such as estimator and project manager, on projects."
  },
  {
    key: "apps.project_map",
    kind: "feature",
    parent: "apps.projects",
    label: "Project Map",
    description: "Map view of projects and territories.",
    runtime_app_id: "project-map"
  },
  {
    key: "apps.stats",
    kind: "app",
    icon: "fa-chart-column",
    category: "Project Delivery",
    label: "Stats",
    description: "The Stats tab: configurable metric dashboards backed by the cached stats warehouse, plus the conversational stats agent.",
    catalog_stub: "Dashboards, metrics, and insights.",
    runtime_app_id: "stats"
  },
  {
    // docs/architecture/app-studio.md. Off unless an organization turns it on: an organization's own apps run its own code.
    key: "apps.studio",
    kind: "app",
    icon: "fa-cubes",
    category: "Platform & Appearance",
    label: "App Studio",
    description: "Build your organization's own apps with an AI coding assistant. Apps you publish appear beside FirstMate's own and only ever act with the permissions of the person using them.",
    catalog_stub: "Build your own apps.",
    requires: ["platform.expanded_access"],
    runtime_app_id: "app_studio"
  },
  {
    key: "platform.stats_agent",
    kind: "feature",
    parent: "apps.stats",
    label: "Stats Agent",
    description: "The conversational stats analyst that answers questions, renders charts inline, and edits stats dashboards."
  },
  {
    // DEPRECATED (2026-08): the legacy proposals app is superseded by the
    // document engine (platform.documents) on the unified Docs tab. The key
    // stays for historical records + the scope-generation bridge; its tabs
    // are hidden regardless of this flag.
    key: "platform.proposals",
    kind: "app",
    category: "Sales & Customers",
    label: "Proposals (Legacy)",
    description: "Deprecated legacy proposal builder. Superseded by Documents — kept only so historical signed proposals stay readable.",
    discoverable: false,
    runtime_app_id: "proposals"
  },
  {
    // DEPRECATED with platform.proposals (see above).
    key: "platform.proposal_agent",
    kind: "feature",
    parent: "platform.proposals",
    label: "Proposal Agent (Legacy)",
    description: "Shows the AI prompt panel inside the legacy proposal builder."
  },
  {
    key: "platform.lead_import",
    kind: "app",
    icon: "fa-file-import",
    category: "Sales & Customers",
    label: "Lead Import",
    description: "Lead intake settings and lead import surfaces.",
    catalog_stub: "Import and organize incoming leads."
  },
  {
    key: "platform.website_embed_import",
    kind: "feature",
    parent: "platform.lead_import",
    label: "Website Forms",
    description: "The Forms settings tab and website lead intake APIs."
  },
  {
    key: "lead_forms.contact_form",
    kind: "feature",
    parent: "platform.website_embed_import",
    label: "Lead Forms",
    description: "Website forms built from question blocks that create leads."
  },
  {
    key: "lead_forms.appointment_form",
    kind: "feature",
    parent: "platform.website_embed_import",
    requires: ["platform.scheduling"],
    label: "Appointment Booking in Forms",
    description: "The appointment picker block: visitors book an appointment type against live scheduling."
  },
  {
    key: "lead_forms.instant_estimate",
    kind: "feature",
    parent: "platform.website_embed_import",
    label: "Instant Estimates in Forms",
    description: "Pricing and property-measurement blocks: forms show a calculated price range on submission."
  },
  {
    key: "email.inbound_lead_import",
    kind: "feature",
    parent: "platform.lead_import",
    label: "Email Inbox Leads",
    description: "Inbound email lead capture."
  },
  {
    key: "platform.scheduling",
    kind: "app",
    icon: "fa-calendar-days",
    category: "Sales & Customers",
    label: "Scheduling",
    description: "The Scheduling tab, scheduling settings, and appointment-slot features.",
    catalog_stub: "Appointments, calendars, and availability.",
    runtime_app_id: "scheduling"
  },
  {
    key: "platform.contacts",
    kind: "app",
    icon: "fa-address-book",
    category: "Sales & Customers",
    label: "My Contacts",
    description: "The My Contacts tab for contact and project lookup.",
    catalog_stub: "Customer and project contact lookup.",
    runtime_app_id: "contacts"
  },
  {
    key: "apps.crm",
    kind: "app",
    icon: "fa-gauge-high",
    category: "Sales & Customers",
    label: "CRM",
    description: "Leads, contacts, follow-ups and appointments as views and worklists, with sources, the funnel and their settings.",
    catalog_stub: "Work every lead and customer from saved lists.",
    runtime_app_id: "crm"
  },
  {
    key: "platform.project_photos",
    kind: "app",
    icon: "fa-images",
    category: "Project Delivery",
    label: "Project Photos",
    description: "Project photo galleries and uploads in New Project and project viewer workflows.",
    catalog_stub: "Project photos, galleries, and uploads.",
    runtime_app_id: "photos"
  },
  {
    key: "platform.photos_feed",
    kind: "app",
    icon: "fa-images",
    category: "Project Delivery",
    label: "Photos",
    description: "Every photo and video of the company's projects, what happened on them (Activity) and what the team writes to each other (Team).",
    catalog_stub: "Photos, activity and team posts.",
    runtime_app_id: "photos_feed"
  },
  {
    key: "platform.project_docs",
    kind: "app",
    icon: "fa-file-lines",
    category: "Project Delivery",
    label: "Project Docs",
    description: "Project document storage, required documents, and document markup workflows.",
    catalog_stub: "Project files, storage, and markup.",
    runtime_app_id: "docs"
  },
  {
    key: "platform.documents",
    kind: "app",
    icon: "fa-file-signature",
    category: "Project Delivery",
    label: "Documents",
    description: "The document engine: templated proposals, invoices, change orders, contracts, and other data-driven documents with print, PDF, and portal delivery.",
    catalog_stub: "Proposals, contracts, and invoices.",
    runtime_app_id: "documents"
  },
  {
    key: "documents.templates_studio",
    kind: "feature",
    parent: "platform.documents",
    label: "Templates",
    description: "The Templates app: design and publish the templates the organization works from. Documents and Marketing are always in it; the Templates features below add Workflows, Themes, Websites and Portal, custom folders and advanced editing."
  },
  // Flows phase 4 (docs/architecture/flows.md, "What phase 4 built"; decisions 18 and 19): off by default everywhere.
  {
    key: "platform.flows_documents",
    kind: "feature",
    parent: "platform.documents",
    label: "Document Workflows On Flows",
    description: "Document workflows play as flows: the stepper plays each stored workflow decoded as a flow, and each document keeps a flow run beside its workflow state. What people see does not change."
  },
  // Flows phase 3 (docs/architecture/flows.md, "Forms are public flows"; flows-build-plan.md, phase 3): off by default.
  {
    key: "platform.flows_forms",
    kind: "feature",
    parent: "platform.website_embed_import",
    label: "Website Forms On Flows",
    description: "Published website forms play as public flows: the public page plays each form decoded as a flow, and a submission replays the way the visitor went before it is saved. What visitors see does not change."
  },
  {
    key: "platform.manual_project_stage_movement",
    kind: "feature",
    parent: "apps.projects",
    label: "Manual Project Stage Movement",
    description: "Allows project managers to drag projects between board stages or choose a stage from inside a project."
  },
  {
    key: "documents.workflow_authoring",
    kind: "feature",
    parent: "documents.templates_studio",
    label: "Workflows",
    description: "Adds Workflows to Templates: create, edit, and publish the guided workflows that collect document params and outputs. Published workflows can still run when authoring is off."
  },
  {
    key: "documents.theme_authoring",
    kind: "feature",
    parent: "documents.templates_studio",
    label: "Themes",
    description: "Adds Themes to Templates: create, edit, and publish document themes. Approved published themes remain available when authoring is off."
  },
  {
    key: "documents.advanced_definition_editing",
    kind: "feature",
    parent: "documents.templates_studio",
    label: "Advanced Editing",
    description: "Adds advanced editing to Templates: raw workflow JSON, advanced conditions, bindings, sources, components, repeaters, and other definition-level controls."
  },
  {
    key: "documents.custom_folders",
    kind: "feature",
    parent: "documents.templates_studio",
    label: "Custom Folders",
    description: "Adds your own folders to Templates, beside the built-in Marketing folder."
  },
  {
    key: "documents.marketing_suite",
    kind: "feature",
    parent: "documents.templates_studio",
    label: "Marketing Suite",
    description: "Ready-made roofing marketing in the Templates app's Marketing tab: postcards, flyers, door hangers, business cards and signs with the company's logo, colors, people and job photos, made and printed from there."
  },
  {
    key: "documents.project_folders",
    kind: "feature",
    label: "Project Document Folders",
    description: "Folders in a project's Docs tab: New › Folder, rename, delete, open a folder and move documents into it by dragging or with Move. A folder only organizes the tab; a document in one shows everywhere else as before."
  },
  {
    key: "documents.designer_profile",
    kind: "feature",
    parent: "platform.documents",
    label: "Templates: Designer Editor",
    description: "The full free-canvas editor (free transform, rotation, shapes, filters, page masters) for the Templates app's documents and marketing, and for editing a project's documents."
  },
  {
    key: "documents.esign",
    kind: "feature",
    parent: "platform.documents",
    label: "Document E-Signatures",
    description: "Signature capture on documents delivered through the customer portal."
  },
  {
    key: "documents.payments",
    kind: "feature",
    parent: "platform.documents",
    requires: ["money.take_payment"],
    label: "Document Payments",
    description: "Payment collection widgets and payment schedule wiring on documents."
  },
  {
    key: "documents.agent",
    kind: "feature",
    parent: "platform.documents",
    label: "Document Designer Agent",
    description: "The AI copilot inside the document editors: builds and edits workflows, templates, and documents conversationally."
  },
  {
    key: "documents.ingestion",
    kind: "feature",
    parent: "platform.documents",
    label: "Document Ingestion",
    description: "Upload external files (PDF, images) and extract typed document data from them."
  },
  {
    key: "documents.scanner",
    kind: "feature",
    parent: "platform.documents",
    label: "Document Scanner",
    description: "Scan paper with a phone's camera from New document: each page is found, straightened and cleaned up, and the scan is saved as one PDF, into Document Ingestion's review when that is on, otherwise into Project Docs. With neither, New document is unchanged."
  },
  {
    key: "documents.enabled_types",
    kind: "setting",
    parent: "platform.documents",
    type: "multi_select",
    label: "Enabled Document Types",
    description: "Which document types can be created and configured. Leave empty to allow every registered type.",
    options: DOCUMENT_TYPE_OPTIONS
  },
  {
    key: "platform.money",
    kind: "app",
    icon: "fa-dollar-sign",
    category: "Project Delivery",
    label: "Money",
    description: "Project payment schedules, customer payment tracking, profitability, payables, and disbursements.",
    catalog_stub: "Payments, profitability, and payables.",
    runtime_app_id: "money"
  },
  {
    key: "platform.pricebook",
    kind: "app",
    icon: "fa-book",
    category: "Project Delivery",
    label: "Pricebook",
    description: "The Pricebook settings tab and editor.",
    catalog_stub: "Products, services, and pricing.",
    runtime_app_id: "pricebook"
  },
  // Price book Settings page (pricebook/settings.ts). Defaults are capability_defaults/platform: color variants on.
  { key: "pricebook.color_variants", kind: "feature", parent: "platform.pricebook", label: "Color Variants", description: "Price book items can offer colors." },
  { key: "pricebook.price_variants", kind: "feature", parent: "platform.pricebook", label: "Price Variants", description: "Price book items can have options that change their price or cost." },
  { key: "pricebook.custom_variants", kind: "feature", parent: "platform.pricebook", label: "Custom Variants", description: "Price book items can have variant dimensions the organization defines itself." },
  // No pricebook.global_catalog capability on purpose: the FirstMate global catalog is "Coming soon" and nothing may turn
  // it on (pricebook/settings.ts reads it as false and refuses true).
  {
    key: "platform.materials",
    kind: "app",
    icon: "fa-clipboard-list",
    category: "Project Delivery",
    requires: ["platform.pricebook"],
    label: "Materials",
    description: "Project material lists, ordering, delivery tracking, and material amendments.",
    catalog_stub: "Material lists, orders, and deliveries.",
    runtime_app_id: "materials"
  },
  {
    key: "platform.customer_portal",
    kind: "app",
    icon: "fa-door-open",
    category: "Sales & Customers",
    label: "Customer Portal",
    description: "Secure per-project customer portal links and portal sharing controls.",
    catalog_stub: "Secure project access for customers.",
    runtime_app_id: "customer-portal"
  },
  {
    key: "platform.customer_portal_media",
    kind: "feature",
    parent: "platform.customer_portal",
    requires: ["platform.project_photos"],
    label: "Customer Portal Media",
    description: "Allows project photos and videos to be shared with customer portal visitors."
  },
  {
    key: "canvassing.app",
    kind: "app",
    icon: "fa-map-location-dot",
    category: "Sales & Customers",
    label: "Canvassing",
    description: "Canvassing settings, canvassing APIs, and the Canvassing tab.",
    catalog_stub: "Territories, field leads, and canvassing.",
    runtime_app_id: "canvassing"
  },
  {
    key: "weather.storms",
    kind: "feature",
    parent: "canvassing.app",
    label: "Storms",
    description: "Hail on the canvassing map: which houses each storm hit, storm history at a door, and storm alerts."
  },
  {
    key: "calls.app",
    kind: "app",
    icon: "fa-phone",
    category: "Sales & Customers",
    label: "Calls",
    description: "The Calls tab and call workflow settings.",
    catalog_stub: "Call workflows and phone settings.",
    runtime_app_id: "calls"
  },
  {
    key: "apps.messaging",
    kind: "app",
    icon: "fa-message",
    category: "Communications",
    label: "Messaging",
    description: "SMS and messaging workflows, conversations, and communications APIs.",
    catalog_stub: "Customer texts and conversations."
  },
  {
    key: "platform.sms_settings",
    kind: "feature",
    parent: "apps.messaging",
    label: "SMS Settings / 10DLC Registration",
    description: "Shows SMS settings and the 10DLC registration workflow."
  },
  {
    key: "apps.channels",
    kind: "app",
    icon: "fa-comments",
    category: "Communications",
    label: "Channels",
    description: "Internal team messaging: channels, threads, direct messages, and project messages.",
    catalog_stub: "Team channels, DMs, and project chat.",
    runtime_app_id: "channels"
  },
  {
    key: "channels.threads",
    kind: "feature",
    parent: "apps.channels",
    label: "Threads",
    description: "Reply to messages in Slack-style threads."
  },
  {
    key: "channels.reactions",
    kind: "feature",
    parent: "apps.channels",
    label: "Emoji Reactions",
    description: "React to messages with emoji."
  },
  {
    key: "channels.dms",
    kind: "feature",
    parent: "apps.channels",
    label: "Direct Messages",
    description: "One-on-one and small-group direct messages between teammates."
  },
  {
    key: "channels.attachments",
    kind: "feature",
    parent: "apps.channels",
    label: "Attachments",
    description: "Attach files and images to channel messages."
  },
  {
    key: "channels.pins",
    kind: "feature",
    parent: "apps.channels",
    label: "Pins & Saved Messages",
    description: "Pin messages to channels and save messages for yourself."
  },
  {
    key: "channels.search",
    kind: "feature",
    parent: "apps.channels",
    label: "Message Search",
    description: "Full-text search across channel messages."
  },
  // Project notes are stored as each project's thread in Channels but are not part of the Channels app (FM-482):
  // they stay in the project window whether Channels is on, off, or offered and not yet started. Only the
  // channel views of them (the Messages tray) wait for Channels.
  {
    key: "channels.project_notes",
    kind: "feature",
    parent: "apps.projects",
    label: "Project Notes",
    description: "The project Notes tray: per-project notes with replies and history, stored in the project's thread. Works with Channels on or off."
  },

  {
    key: "channels.separate_project_notes",
    kind: "feature",
    parent: "channels.project_notes",
    label: "Separate project notes and messages",
    description: "Keep project notes in a Notes tab until explicitly shared to the channel. Turning this off shows the same records as messages."
  },
  {
    key: "channels.project_messages_tray",
    kind: "feature",
    parent: "channels.project_notes",
    requires: ["apps.channels"],
    label: "Project Messages Tray",
    description: "Show the project's message channel as a Messages tray in the project window. Off: the Notes tray stays."
  },
  {
    key: "apps.billing",
    kind: "app",
    category: "Billing & Credits",
    label: "Billing",
    description: "Organization billing, credits, and payment methods.",
    // System surface, not an optional product — never advertised in the
    // add-apps catalog.
    discoverable: false,
    runtime_app_id: "billing"
  },
  {
    key: "apps.payroll",
    kind: "app",
    icon: "fa-money-check-dollar",
    category: "Field & Workforce",
    label: "Payroll",
    description: "Payroll settings, pay runs, and compensation workflows.",
    catalog_stub: "Pay runs, compensation, and payroll.",
    runtime_app_id: "payroll"
  },
  {
    // docs/architecture/timesheets.md: the time clock's shifts, their approval and, with Pay for hours, what approved
    // hours are worth. Inside Payroll its Timesheets view is the same screen; with this on too, Timesheets is its own app.
    key: "apps.timesheets",
    kind: "app",
    icon: "fa-business-time",
    category: "Field & Workforce",
    label: "Timesheets",
    description: "Hours clocked from Today: see them, fix them and approve them.",
    catalog_stub: "Approve clocked hours.",
    requires: ["crew.time_clock"],
    runtime_app_id: "timesheets"
  },
  {
    key: "timesheets.hours_pay",
    kind: "feature",
    parent: "apps.timesheets",
    label: "Pay for Hours",
    description: "What each person's approved hours are worth from their pay rules, and marking it paid. Payroll's pay runs pay it instead when Payroll is on."
  },
  {
    key: "apps.crew",
    kind: "app",
    icon: "fa-helmet-safety",
    category: "Field & Workforce",
    label: "Crew",
    description: "Apps for people doing the work: today's jobs, assigned projects, receipts, and on-site workflows.",
    catalog_stub: "Field projects, receipts, and workflows.",
    runtime_app_id: "crew"
  },
  {
    key: "apps.sales",
    kind: "app",
    icon: "fa-handshake",
    category: "Field & Workforce",
    label: "Sales",
    description: "Apps for salespeople: appointments, follow-ups, commissions, and proposal status.",
    catalog_stub: "Appointments, follow-ups, and commissions.",
    runtime_app_id: "sales"
  },
  {
    key: "apps.checklists",
    kind: "app",
    icon: "fa-list-check",
    category: "Field & Workforce",
    label: "Checklists",
    description: "Project and crew checklists, completion tracking, and supervision.",
    catalog_stub: "Project and crew task checklists.",
    runtime_app_id: "checklists"
  },
  {
    key: "apps.training",
    kind: "app",
    icon: "fa-graduation-cap",
    category: "Field & Workforce",
    label: "Training",
    description: "Training courses, the training studio, and role-based assignments.",
    catalog_stub: "Courses, assignments, and training tools.",
    runtime_app_id: "training"
  },
  {
    key: "apps.equipment",
    kind: "app",
    icon: "fa-truck-pickup",
    category: "Field & Workforce",
    label: "Equipment",
    description: "Equipment and fleet management: the equipment registry, unit records, and (with its features) scheduling, maintenance, and costing.",
    catalog_stub: "Fleet, equipment, and maintenance.",
    runtime_app_id: "equipment"
  },
  {
    key: "equipment.scheduling",
    kind: "feature",
    parent: "apps.equipment",
    label: "Equipment Scheduling",
    description: "Assign equipment to schedule events, generate scope equipment events, and surface availability conflicts."
  },
  {
    key: "equipment.requirements",
    kind: "feature",
    parent: "apps.equipment",
    requires: ["equipment.scheduling"],
    label: "Equipment Requirements",
    description: "Scope-driven equipment requirements with unit fulfillment on schedule events."
  },
  {
    key: "equipment.maintenance",
    kind: "feature",
    parent: "apps.equipment",
    label: "Equipment Maintenance",
    description: "Service programs, work orders, inspections, and downtime blocks for equipment units."
  },
  {
    key: "equipment.meters",
    kind: "feature",
    parent: "equipment.maintenance",
    label: "Equipment Meters",
    description: "Hour and mileage meter readings, fuel entries, and meter-based service intervals."
  },
  {
    key: "equipment.operators",
    kind: "feature",
    parent: "apps.equipment",
    label: "Operator Requirements",
    description: "Operator certification checks (CDL, certified operator) when equipment is assigned."
  },
  {
    key: "equipment.costing",
    kind: "feature",
    parent: "apps.equipment",
    label: "Equipment Costing",
    description: "Equipment rates, projected and actual equipment costs on projects, and utilization reporting."
  },
  {
    key: "equipment.custody",
    kind: "feature",
    parent: "apps.equipment",
    label: "Custody Tracking",
    description: "Check-out / check-in custody tracking and printable unit QR labels."
  },
  {
    key: "apps.feedback",
    kind: "app",
    icon: "fa-star",
    category: "Sales & Customers",
    label: "Feedback",
    description: "Customer feedback and review requests: branded rating pages, SMS/email invitations, review destinations, and rating capture for stats and automations.",
    catalog_stub: "Customer ratings and review requests."
  },
  {
    key: "feedback.review_requests",
    kind: "feature",
    parent: "apps.feedback",
    label: "Review Requests",
    description: "Sending feedback / review invitations by SMS and email."
  },
  {
    key: "feedback.portal_card",
    kind: "feature",
    parent: "apps.feedback",
    requires: ["platform.customer_portal"],
    label: "Customer Portal Feedback",
    description: "Shows the feedback card inside the customer portal."
  },
  {
    key: "feedback.portal_reviews",
    kind: "feature",
    parent: "apps.feedback",
    requires: ["platform.customer_portal", "web_editor.portal_pages"],
    label: "Customer Portal Reviews",
    description: "Shows collected customer ratings and review excerpts on designed customer portal pages."
  },
  {
    key: "apps.referrals",
    kind: "app",
    icon: "fa-gift",
    category: "Sales & Customers",
    label: "Referrals",
    description: "The referral program app and referral tracking.",
    catalog_stub: "Referral programs and tracking.",
    runtime_app_id: "referrals"
  },
  {
    key: "apps.firstmeasure",
    kind: "app",
    icon: "fa-ruler-combined",
    category: "Measurements & Reports",
    label: "FirstMeasure",
    description: "FirstMeasure roof measurement reports and related workflows.",
    catalog_stub: "Roof measurements and report workflows.",
    runtime_app_id: "measurements"
  },

  // --- FirstMeasure features ----------------------------------------------
  {
    key: "firstmeasure.report_orders",
    kind: "feature",
    parent: "apps.firstmeasure",
    label: "Report Orders",
    description: "Ordering FirstMeasure roof measurement reports."
  },
  {
    key: "firstmeasure.gutter_reports",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Gutter Reports",
    description: "Roof and gutter measurement report options."
  },
  {
    key: "firstmeasure.weather_reports",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Historical Weather Reports",
    description: "Historical severe-weather report ordering and project report tabs."
  },
  {
    key: "firstmeasure.measurement_report_summary",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Measurement Report Summary",
    description: "The gated roof report summary sub-tab in project reports."
  },
  {
    key: "firstmeasure.roof_model_viewer",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Roof Model Viewer",
    description: "The 3D Model & photos tab for roof-only reports. Full House reports always show it."
  },
  {
    key: "firstmeasure.holiday_lights",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Holiday Lights",
    description: "Free Holiday Lights tab on finished reports: the roof at night with lights along its eaves and rakes, and the feet of lights, bulbs and clips needed."
  },
  {
    key: "firstmeasure.report_expedite_options",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Report Expedite Options",
    description: "Customer-facing turnaround choices for report orders."
  },
  {
    key: "firstmeasure.report_cancellations",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Report Cancellations",
    description: "Customer cancellation of report orders during the grace period."
  },
  {
    key: "firstmeasure.report_followup",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Report Follow-up",
    description: "Customer issue reports, correction requests, additional structure requests, and the Changes Pending tab."
  },
  {
    key: "firstmeasure.instant_reports",
    kind: "feature",
    parent: "firstmeasure.report_orders",
    label: "Instant Reports",
    description: "FirstMeasure instant report options."
  },
  {
    key: "firstmeasure.bonus_upfront_match",
    kind: "feature",
    parent: "apps.firstmeasure",
    label: "Bonus Upfront Match",
    description: "The upfront credit match offer."
  },
  {
    key: "firstmeasure.referral_program_banner",
    kind: "feature",
    parent: "apps.firstmeasure",
    label: "Referral Program Banner",
    description: "The customer referral banner."
  },

  // --- Sub-features of live apps (default on; presets can strip them) -------
  {
    key: "training.studio",
    kind: "feature",
    parent: "apps.training",
    label: "Training Studio",
    description: "Authoring: build and edit training courses. Viewing assigned training stays available without it."
  },
  {
    key: "training.assignments",
    kind: "feature",
    parent: "apps.training",
    label: "Training Assignments",
    description: "Assign courses to roles and track completion."
  },
  {
    key: "training.quizzes",
    kind: "feature",
    parent: "apps.training",
    label: "Training Quizzes",
    description: "Quizzes and scoring inside training courses."
  },
  {
    key: "payroll.pay_runs",
    kind: "feature",
    parent: "apps.payroll",
    label: "Pay Runs",
    description: "Payroll batches and pay-run history."
  },
  {
    key: "payroll.self_service_earnings",
    kind: "feature",
    parent: "apps.payroll",
    label: "Self-Service Earnings",
    description: "Crew members can view their own payout history.",
  },
  {
    key: "payroll.commissions",
    kind: "feature",
    parent: "apps.payroll",
    label: "Commission Pay",
    description: "Commission is a kind of pay Payroll offers: in pay rules, schedules, exports and payments made outside a pay run. Off hides the choice; rules already paying commission keep paying."
  },
  {
    key: "payroll.piece_rate",
    kind: "feature",
    parent: "apps.payroll",
    label: "Piece-rate Pay",
    description: "Piece rate is a kind of pay Payroll offers: in pay rules, schedules, exports and payments made outside a pay run. Off hides the choice; rules already paying piece rate keep paying."
  },
  {
    key: "crew.time_clock",
    kind: "feature",
    parent: "apps.crew",
    label: "Time Clock",
    description: "Field clock in/out, for everyone given the time clock permission.",
  },
  {
    key: "crew.clock_reminder_hours",
    kind: "setting",
    parent: "crew.time_clock",
    type: "number",
    label: "Clock-Out Reminder Hours",
    description: "Hours on the clock after which a person still clocked in is asked whether they forgot to clock out; 0 turns it off.",
    min: 0,
    step: 0.5
  },
  {
    key: "crew.clock_reminder_after_schedule_minutes",
    kind: "setting",
    parent: "crew.time_clock",
    type: "number",
    label: "Ask After Scheduled End (Minutes)",
    description: "Minutes after the end of a person's last scheduled visit of the day after which, still clocked in, they are asked whether they forgot to clock out; 0 turns it off.",
    min: 0,
    step: 5
  },
  {
    key: "crew.auto_clock_out_hours",
    kind: "setting",
    parent: "crew.time_clock",
    type: "number",
    label: "Automatic Clock-Out Hours",
    description: "Hours after clock-in at which a shift still open is closed by the clock and flagged for review, so the person can say when they stopped and an approver decides; 0 never closes a shift.",
    min: 0,
    step: 0.5
  },
  {
    key: "crew.clock_out_claim_auto_accept",
    kind: "setting",
    parent: "crew.time_clock",
    type: "select",
    label: "Accept Claimed Stop Times",
    description: "When someone says they stopped earlier than they clocked out: accept it without an approver when the location tracker shows them leaving the job at about that time, or always send it to an approver.",
    // Unset is the first choice, the cautious one; the config library's default is "location".
    options: [["never", "Always ask an approver"], ["location", "When location confirms it"]]
  },
  {
    key: "crew.clock_out_claim_tolerance_minutes",
    kind: "setting",
    parent: "crew.time_clock",
    type: "number",
    label: "Location Match Window (Minutes)",
    description: "How close to the claimed stop time the location tracker must show the person leaving the job for the claim to be accepted on its own.",
    min: 1,
    step: 1
  },
  {
    key: "crew.far_from_job_meters",
    kind: "setting",
    parent: "crew.time_clock",
    type: "number",
    label: "Far From the Job (Meters)",
    description: "A clock-in or clock-out recorded farther than this from the shift's project is marked on the timesheet. It never stops anyone clocking; 0 marks nothing.",
    min: 0,
    step: 50
  },
  {
    key: "crew.location_tracking",
    kind: "feature",
    parent: "apps.crew",
    requires: ["crew.time_clock"],
    label: "Location Tracking",
    description: "While someone is clocked in, the FirstMate phone app records where they go; Timesheets shows each day as a journey on a map.",
  },
  {
    key: "crew.receipts",
    kind: "feature",
    parent: "apps.crew",
    label: "Field Receipts",
    description: "Receipt capture from the field and the management receipts review tab."
  },
  {
    key: "crew.change_orders",
    kind: "feature",
    parent: "apps.crew",
    label: "Field Change Orders",
    description: "Crews can view and manage change orders on assigned projects.",
  },
  {
    key: "crew.field_payments",
    kind: "feature",
    parent: "apps.crew",
    requires: ["platform.money"],
    label: "Field Payments",
    description: "Crews can view and collect customer payments in the field.",
  },
  {
    key: "checklists.templates",
    kind: "feature",
    parent: "apps.checklists",
    label: "Checklist Authoring",
    description: "Create and edit checklist templates. Completing assigned checklists stays available without it."
  },
  {
    key: "checklists.crew_send",
    kind: "feature",
    parent: "apps.checklists",
    label: "Send Checklists to the Crew App",
    description: "Send a project checklist to a person or group: it is assigned to them and its project shows in their crew app."
  },
  {
    key: "checklists.supervision",
    kind: "feature",
    parent: "apps.checklists",
    label: "Checklist Supervision",
    description: "Supervisor review and sign-off on completed checklists."
  },
  {
    key: "money.profitability",
    kind: "feature",
    parent: "platform.money",
    label: "Profitability & Financials",
    description: "The Financials tab, profitability overview, and ledger views."
  },
  {
    key: "money.payment_schedules",
    kind: "feature",
    parent: "platform.money",
    label: "Payment Schedules",
    description: "Recurring payment schedules and invoicing."
  },
  {
    key: "money.invoices",
    kind: "feature",
    parent: "platform.money",
    label: "Invoices Tab",
    description: "The global Invoices tab: outstanding invoices, aging, projects that still need billing, and quick send."
  },
  {
    key: "money.take_payment",
    kind: "feature",
    parent: "platform.money",
    label: "Take Payments",
    description: "Collecting customer payments from the Money app."
  },
  {
    key: "money.merchant_processing",
    kind: "feature",
    parent: "platform.money",
    label: "Merchant Processing",
    description: "Real card and bank payment processing through the boarded merchant account (Forward). Off until the organization completes merchant onboarding."
  },
  {
    key: "money.expenses",
    kind: "feature",
    parent: "platform.money",
    label: "Expenses & Payables",
    description: "Expense tracking, payables, and disbursements."
  },
  {
    key: "crm.pipeline",
    kind: "feature",
    parent: "apps.crm",
    label: "Sales Pipeline",
    description: "The CRM pipeline board and lead workflows."
  },
  {
    key: "crm.automations",
    kind: "feature",
    parent: "apps.crm",
    label: "Automations",
    description: "The Automations settings tab and event-driven automation rules."
  },
  {
    key: "crm.views",
    kind: "feature",
    parent: "apps.crm",
    label: "CRM Views",
    description: "The CRM tab: saved views of leads, contacts, follow-ups and appointments as lists and boards, the lead drawer and bulk actions."
  },
  {
    key: "crm.worklists",
    kind: "feature",
    parent: "apps.crm",
    requires: ["crm.views"],
    label: "Worklists",
    description: "Work any CRM view one record at a time: call, text, record a result and schedule the next touch."
  },
  {
    key: "crm.sources",
    kind: "feature",
    parent: "apps.crm",
    label: "Lead Sources",
    description: "A catalog of lead sources, sub-sources and campaigns that intake stamps on each lead."
  },
  {
    key: "crm.source_spend",
    kind: "feature",
    parent: "apps.crm",
    requires: ["crm.sources"],
    label: "Source Spend",
    description: "What each lead source cost, so reports show cost per lead, appointment and sale."
  },
  {
    key: "crm.funnel",
    kind: "feature",
    parent: "apps.crm",
    label: "Funnel Reports",
    description: "Funnel milestones read from history and reports by source, rep, setter, scope and period."
  },
  {
    key: "crm.rescission",
    kind: "feature",
    parent: "apps.crm",
    label: "Rescission Rules",
    description: "Cancellation windows for sales, by state, age or kind of sale, used by scopes with a rescission step."
  },
  {
    key: "crm.direct_mail",
    kind: "feature",
    parent: "apps.crm",
    label: "Direct Mail",
    description: "Direct mail in the list action menus (a letter or postcard to everyone on a list). Off until direct mail is built; when off the menus leave it out."
  },
  {
    key: "crm.call_lists",
    kind: "feature",
    parent: "apps.crm",
    label: "Call Lists",
    description: "CRM call lists and dialing workflows."
  },
  {
    key: "scheduling.appointment_slots",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Appointment Slots",
    description: "Bookable appointment slots and the appointment schedule view."
  },
  {
    key: "scheduling.appointment_confirmations",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Appointment Confirmations",
    // The real off switch is the branch module's `enabled` flag, which starts
    // false — this node exists so the whole surface can be hidden per plan.
    description: "Ask customers to confirm appointments by email or text, and flag unconfirmed appointments on the schedule."
  },
  {
    key: "scheduling.crew_dispatch",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Crew Dispatch",
    description: "The crew schedule and resource dispatch grid."
  },
  {
    key: "weather.forecast",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Weather Forecast",
    description: "The forecast at each job in Scheduling, and the days when weather is likely to stop the work."
  },
  {
    key: "scheduling.routing",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Routing View",
    description: "The resource routing and dispatch view in Scheduling and project schedules."
  },
  {
    key: "scheduling.gantt",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Gantt Project View",
    description: "The advanced Gantt timeline with grouped work items, dependencies, and zoomable hour-to-month scales."
  },
  {
    key: "scheduling.travel_time",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Smart Travel Time",
    description: "Live travel-time indicators between routed stops on the sales and production schedules."
  },
  {
    key: "photos.markup",
    kind: "feature",
    parent: "platform.project_photos",
    label: "Photo Markup",
    description: "Drawing and markup review on project photos."
  },
  {
    key: "docs.markup",
    kind: "feature",
    parent: "platform.project_docs",
    label: "Document Markup",
    description: "Markup and annotation on project documents."
  },
  {
    key: "proposals.signing",
    kind: "feature",
    parent: "platform.proposals",
    label: "Customer Signing",
    description: "Sending proposals for customer signature."
  },
  {
    key: "materials.ordering",
    kind: "feature",
    parent: "platform.materials",
    label: "Material Ordering",
    description: "Ordering and delivery tracking, beyond plain material lists."
  },
  {
    key: "materials.resource_categories",
    kind: "feature",
    parent: "platform.materials",
    label: "Resource Categories",
    description: "Edit the columns on every project's Materials tab (names, icons, colors and line item sources) from Materials settings."
  },
  // GP-294: Operations lists are plain lists (what, how much) until these are turned on; all off by default.
  // The price book's Settings page (GET/PUT /v1/pricebook/settings, pricebook/settings.ts) writes these four and the
  // pricebook.* switches below for whoever may edit the price book; nothing else lets a customer write a capability.
  {
    key: "materials.prices",
    kind: "feature",
    parent: "platform.materials",
    label: "List Prices",
    description: "Prices and totals on material and equipment lists and the projected total, from the price book. Labor lists follow it unless Labor List Prices says otherwise."
  },
  {
    key: "materials.labor_prices",
    kind: "setting",
    parent: "platform.materials",
    type: "select",
    label: "Labor List Prices",
    // Unset follows materials.prices, so organizations that had list prices on before the split keep labor prices.
    description: "Prices and totals on labor lists and work order rates. \"Same as material lists\" follows List Prices.",
    options: [["auto", "Same as material lists"], ["on", "Shown"], ["off", "Hidden"]]
  },
  {
    key: "materials.material_costs",
    kind: "feature",
    parent: "platform.materials",
    label: "Material List Costs",
    description: "The internal cost (the price book item's cost) and cost totals on material and equipment lists."
  },
  {
    key: "materials.labor_costs",
    kind: "feature",
    parent: "platform.materials",
    label: "Labor List Costs",
    description: "The internal cost (the price book item's cost) and cost totals on labor lists."
  },
  // GP-399: off by default; most organizations do not order by SKU.
  {
    key: "materials.skus",
    kind: "feature",
    parent: "platform.materials",
    label: "SKUs",
    description: "The organization orders by supplier SKU: shows the \"Only items with a SKU\" option in Ops and a SKU on material list PDFs."
  },
  {
    key: "materials.labor_assignment",
    kind: "feature",
    parent: "platform.materials",
    label: "Labor Assignment",
    description: "Assign a project's labor items to the people, groups or companies who do them (and price them on their pay sheets)."
  },
  {
    key: "materials.equipment_assignment",
    kind: "feature",
    parent: "platform.materials",
    label: "Equipment Assignment",
    description: "Assign a project's equipment requirements to actual pieces of equipment, instead of only showing what is needed."
  },
  {
    key: "customer_portal.payments",
    kind: "feature",
    parent: "platform.customer_portal",
    requires: ["platform.money"],
    label: "Portal Payments",
    description: "Customers can pay through the customer portal."
  },
  // Customer financing (docs/architecture/financing.md): placements that lead homeowners to the FirstMate financing
  // page, which lists the config library's financing offers (Upstart's personal loan and HELOC to start).
  {
    key: "financing.offers",
    kind: "feature",
    icon: "fa-hand-holding-dollar",
    category: "Sales & Customers",
    label: "Customer Financing",
    description: "Homeowners can see financing options (FirstMate's financing page with its lending partners) from the places turned on below."
  },
  {
    key: "financing.portal",
    kind: "feature",
    parent: "financing.offers",
    requires: ["platform.customer_portal"],
    label: "Financing in the Customer Portal",
    description: "A financing card with its disclosures on the customer portal's overview."
  },
  {
    key: "financing.documents",
    kind: "feature",
    parent: "financing.offers",
    requires: ["platform.documents"],
    label: "Financing on Documents",
    description: "The Financing block for documents: a QR code when printed, a button when viewed online, with its disclosures."
  },
  {
    key: "financing.email",
    kind: "feature",
    parent: "financing.offers",
    requires: ["platform.documents"],
    label: "Financing in Document Emails",
    description: "Document emails end with a line linking to the financing options, with its disclosures."
  },
  {
    key: "customer_portal.guest_links",
    kind: "feature",
    parent: "platform.customer_portal",
    label: "Customer Guest Links",
    description: "Customers can make read-only links from their portal to share with someone else."
  },
  {
    key: "topbar.global_search",
    kind: "setting",
    parent: "platform.top_bar",
    label: "Global Search",
    description: "The global search box in the platform header."
  },
  {
    key: "topbar.todos",
    kind: "feature",
    parent: "platform.top_bar",
    label: "To Do Menu",
    description: "Show the global to-do list in a dockable header tray, independently of the left column."
  },
  {
    key: "topbar.messages",
    kind: "setting",
    parent: "platform.top_bar",
    requires: ["apps.channels"],
    label: "Messages Notifications",
    description: "Show a separate Messages inbox in the header. When off, mentions and message notifications appear in the notification bell instead."
  },
  {
    key: "topbar.notifications",
    kind: "setting",
    parent: "platform.top_bar",
    requires: ["apps.notifications"],
    label: "Notifications Bell",
    description: "The notifications bell and menu in the platform header."
  },
  {
    key: "topbar.phone_menu",
    kind: "setting",
    parent: "platform.top_bar",
    type: "select",
    label: "Phone More Menu",
    description: "On phones, whether the top bar's More menu opens as a sheet from the bottom or as a dropdown at the top right. What it opens slides up from the bottom either way.",
    options: [["bottom", "Bottom sheet"], ["top", "Dropdown at the top right"]]
  },

  // --- Websites (the website builder) --------------------------------------
  // A part of Templates (apps/documents/studio.js: the Websites and Portal sections), still its own switch. The key
  // keeps its old name: organizations' stored values and the websites routes read it.
  {
    key: "apps.web_editor",
    kind: "feature",
    parent: "documents.templates_studio",
    label: "Websites",
    description: "Adds Websites and Portal to Templates: build and host public websites and design the customer portal's own pages."
  },
  {
    key: "web_editor.public_sites",
    kind: "feature",
    parent: "apps.web_editor",
    label: "Public websites",
    description: "Build and host public marketing websites."
  },
  {
    key: "web_editor.portal_pages",
    kind: "feature",
    parent: "apps.web_editor",
    label: "Customer portal pages",
    description: "Inject custom published pages into the customer portal as tabs."
  },
  {
    key: "web_editor.custom_domains",
    kind: "feature",
    parent: "apps.web_editor",
    label: "Custom domains",
    description: "Attach custom domains or platform subdomains to hosted sites."
  },

  // --- Platform UX settings ------------------------------------------------
  {
    key: "platform.top_bar",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Platform Top Bar",
    description: "The global search box and notifications bell in the platform header."
  },
  {
    key: "channels.attention_v2",
    kind: "feature",
    parent: "apps.channels",
    label: "Unreads, Activity & Threads",
    description: "Viewport-aware read state, All Unreads, durable Activity, followed threads, and notification preferences."
  },
  {
    key: "channels.rich_messages",
    kind: "feature",
    parent: "apps.channels",
    label: "Rich Messages & Drafts",
    description: "Formatting, synced drafts, scheduling, reminders, forwarding, and advanced message actions."
  },
  {
    key: "channels.resources",
    kind: "feature",
    parent: "apps.channels",
    label: "Channel Resources",
    description: "Project-aware Media, Documents, To Dos, tabs, folders, and resource cards."
  },
  {
    key: "channels.clips",
    kind: "feature",
    parent: "apps.channels",
    label: "Audio, Video & Screen Clips",
    description: "Record and upload asynchronous audio, camera, and screen clips."
  },
  {
    key: "channels.workflows",
    kind: "feature",
    parent: "apps.channels",
    label: "Channel Workflows",
    description: "Message actions, workflow shortcuts, bots, and signed webhook extension points."
  },
  {
    key: "channels.ai",
    kind: "feature",
    parent: "apps.channels",
    label: "Channels AI",
    description: "FirstMate Assistant conversations, summaries, recaps, and confirmed actions."
  },
  {
    key: "calls.rooms",
    kind: "feature",
    label: "Calls",
    description: "Reusable organization audio/video rooms for Channels, projects, appointments, and customer experiences."
  },
  {
    key: "crew.reimbursements",
    kind: "feature",
    parent: "apps.crew",
    requires: ["platform.money", "crew.receipts"],
    label: "Employee Reimbursements",
    description: "Crew members can identify personal purchases, request repayment, and track office or payroll settlement."
  },
  {
    key: "scheduling.customer_rescheduling",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Customer Self-Scheduling",
    description: "Let eligible customers choose or change appointment times from the customer portal."
  },
  {
    key: "scheduling.automated_rescheduling",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Guided SMS & Email Rescheduling",
    description: "Offer numbered appointment choices and process customer replies without requiring an AI agent."
  },
  {
    key: "scheduling.resource_availability",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Resource Availability Rules",
    description: "Apply working hours, capacity, exceptions, buffers, and crew or group rules when calculating slots."
  },
  {
    key: "scheduling.agent_availability",
    kind: "feature",
    parent: "platform.scheduling",
    label: "Agent Scheduling Tools",
    description: "Allow enabled agents to read authoritative availability and hold or reschedule eligible appointments."
  },
  {
    key: "scheduling.confirmation_release",
    kind: "feature",
    parent: "scheduling.appointment_confirmations",
    label: "Release Unconfirmed Capacity",
    description: "Allow explicitly configured appointment policies to release a reservation after its confirmation deadline."
  },
  {
    key: "calls.recording",
    kind: "feature",
    parent: "calls.rooms",
    label: "Call Recording",
    description: "Allow visibly indicated call recordings and retained call artifacts."
  },
  {
    key: "calls.record_video",
    kind: "feature",
    parent: "calls.recording",
    label: "Call Video Recording",
    description: "Include cameras and shared screens in retained call recordings when present."
  },
  {
    key: "channels.huddles",
    kind: "feature",
    parent: "apps.channels",
    requires: ["calls.rooms"],
    label: "Huddles & Screen Sharing",
    description: "Lightweight audio/video huddles with live screen sharing and a durable channel thread."
  },
  {
    key: "channels.recording",
    kind: "feature",
    parent: "channels.huddles",
    label: "Huddle Recording",
    description: "Allow visibly indicated huddle recordings, transcripts, notes, and follow-up To Dos."
  },
  {
    key: "channels.record_video",
    kind: "feature",
    parent: "channels.recording",
    label: "Huddle Video Recording",
    description: "Include cameras and shared screens in retained huddle recordings when present."
  },
  {
    key: "channels.external",
    kind: "feature",
    parent: "apps.channels",
    label: "External Collaboration",
    description: "Federated external direct messages and shared channels with restricted resource sharing."
  },

  {
    // Replaces platform.separate_user_section (true was "stacked", false "inline"); stacked is now everyone's default.
    key: "platform.sidebar_footer_layout",
    kind: "setting",
    category: "Platform & Appearance",
    type: "select",
    label: "Sidebar Footer Layout",
    description: "Stacked keeps the account on its own row at the bottom of the left column, with Settings, Apps and Help & support as icons above it. Inline shows all four as icons in one row.",
    options: [["stacked", "Stacked (account on its own row)"], ["inline", "Inline (one row of icons)"]]
  },
  {
    // GP-338: "tray" (first, so everyone's default) is the classic assistant window at the top right. "left" and
    // "right" dock the assistant beside the page under the app's header, with the top bar's button on that side.
    // The assistant moves itself between left and right (assistant/placement.ts).
    key: "platform.assistant_side",
    kind: "setting",
    category: "Platform & Appearance",
    type: "select",
    label: "Assistant Placement",
    description: "Tray is the classic assistant window at the top right. Left or Right docks the assistant beside the page, under the app's header, and puts its top bar button on that side (left: beside the app title). The assistant can move itself between left and right when asked.",
    options: [["tray", "Tray (classic, top right)"], ["left", "Docked left"], ["right", "Docked right"]]
  },
  {
    // GP-338: with the assistant docked (platform.assistant_side left or right), a project or contact window's agent
    // opens inside the open tab, on the right. On keeps the old tray beside the window instead.
    key: "platform.assistant_window_tray",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Assistant Tray in Windows",
    description: "With the assistant docked, the agent in a project or contact window opens inside the open tab, on the right, moving the tab's content over. On keeps the older tray beside the window instead."
  },
  {
    key: "platform.advanced_app_menu",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Advanced App Menu",
    description: "Replace the More Apps pop-up with the full-screen app launcher and sidebar pinning experience."
  },




  {
    key: "platform.resizable_left_column",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Drag to Resize Left Column",
    description: "Drag the right edge of the left column to set its width. Dragging also locks a compact column open."
  },
  {
    key: "platform.cobrand_sidebar_logo",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Co-Branded Sidebar Logo",
    description: "Shows the FirstMate logo in the org primary color before the company logo in the portal sidebar."
  },
  {
    key: "platform.custom_fields",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Custom Fields Settings",
    description: "Shows the Custom Fields tab in Company Settings."
  },
  {
    key: "platform.terminology_settings",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Terminology Settings",
    description: "Shows the Terminology tab in Company Settings."
  },
  {
    key: "platform.new_button_mode",
    kind: "setting",
    category: "Platform & Appearance",
    type: "select",
    label: "New Button Mode",
    description: "Whether the sidebar New button is hidden, opens the selector, or directly starts one workflow. doc:<type> actions start a new document of that type.",
    options: [
      ["off", "Off"],
      ["selector", "Selector menu"],
      ...NEW_BUTTON_ITEM_OPTIONS
    ]
  },
  {
    key: "platform.new_button_items",
    kind: "setting",
    category: "Platform & Appearance",
    type: "multi_select",
    label: "New Button Menu Items",
    description: "Which actions the New button's selector menu offers, in order. Document actions come from the document type registry; flow:<id> is a flow (docs/architecture/flows.md) and form:<id> a staff form. Leave empty for the default menu (Project, Contact, Report, and Appointment where Scheduling is on).",
    options: NEW_BUTTON_ITEM_OPTIONS,
    option_pattern: "^(flow|form):[a-z0-9_.-]{1,80}$"
  },
  {
    key: "platform.configuration",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Configuration",
    description: "Shows the Configuration settings tab."
  },
  {
    key: "platform.terminology_agent",
    kind: "setting",
    category: "Platform & Appearance",
    label: "Terminology Assistant",
    description: "The AI navigation and draft-editing assistant in Company Settings terminology."
  },
  {
    key: "platform.user_modals",
    kind: "setting",
    category: "Platform & Appearance",
    label: "User Modals",
    description: "Clickable user profile modals with uploaded-photo views."
  },
  {
    key: "platform.user_activity",
    kind: "setting",
    parent: "platform.user_modals",
    label: "User Activity",
    description: "Activity streams in user profile modals."
  },

  { key: "platform.advanced_ai", kind: "feature", label: "Advanced AI", description: "Optional Advanced AI subscription; Basic AI remains included.", requires: ["platform.expanded_access"] },

  // --- Storage --------------------------------------------------------------
  {
    key: "platform.storage_limits",
    kind: "setting",
    category: "Storage",
    label: "Storage Limits",
    description: "Storage usage and the free storage allowance; on for every organization by default."
  },
  {
    key: "platform.free_storage_gb",
    kind: "setting",
    parent: "platform.storage_limits",
    type: "number",
    label: "Free Storage GB",
    description: "Free storage in gigabytes before paid storage applies. Photos, videos, documents and data all count.",
    min: 0,
    step: 0.25
  },
  {
    key: "platform.storage_grace_mb",
    kind: "setting",
    parent: "platform.storage_limits",
    type: "number",
    label: "Extra Storage MB",
    description: "Extra storage, in megabytes, an organization may use past its allowance before uploads stop; the first time it goes over, it is told it was given (GP-526).",
    min: 0,
    step: 1
  },
  {
    key: "platform.purchasable_storage",
    kind: "setting",
    parent: "platform.storage_limits",
    label: "Purchasable Storage",
    description: "Shows storage checkout entry points."
  },

  // --- Permissions -------------------------------------------------------------
  // Every permission names the subcategory it is granted under
  // (permission_group, see permission_categories.ts). Labels are short titles;
  // the description is one line. Changing either changes no key or meaning.
  {
    key: "permission.view_projects",
    kind: "permission",
    parent: "apps.projects",
    permission_key: "view_projects",
    access: "read",
    permission_group: "projects",
    label: "View projects",
    description: "See projects, project data, payments, materials and proposals."
  },
  {
    key: "permission.manage_projects",
    kind: "permission",
    parent: "apps.projects",
    permission_key: "manage_projects",
    access: "write",
    permission_group: "projects",
    label: "Manage projects",
    description: "Create and edit projects, proposals, payments and materials."
  },
  {
    key: "permission.reopen_finalized_work",
    kind: "permission",
    parent: "apps.projects",
    permission_key: "reopen_finalized_work",
    access: "write",
    permission_group: "financials",
    label: "Reopen finalized work",
    description: "Take back a work order that was finalized to be paid, or reopen a closed-out project's finances. Each reopening is recorded."
  },
  {
    key: "permission.merge_committed_projects",
    kind: "permission",
    parent: "apps.projects",
    permission_key: "merge_committed_projects",
    access: "write",
    permission_group: "projects",
    label: "Merge sold projects",
    description: "Merge a duplicate project into another after it has a won sale, a payment or finalized work. Every merge is recorded."
  },
  {
    key: "permission.view_reports",
    kind: "permission",
    parent: "apps.firstmeasure",
    permission_key: "view_reports",
    access: "read",
    permission_group: "measurement_reports",
    label: "View reports",
    description: "See ordered measurement reports."
  },
  {
    key: "permission.order_reports",
    kind: "permission",
    parent: "apps.firstmeasure",
    permission_key: "order_reports",
    access: "write",
    permission_group: "measurement_reports",
    label: "Order reports",
    description: "Order measurement reports and spend report credits."
  },
  {
    key: "permission.manage_report_settings",
    kind: "permission",
    parent: "apps.firstmeasure",
    permission_key: "manage_report_settings",
    access: "write",
    permission_group: "measurement_reports",
    label: "Manage report settings",
    description: "Change measurement report defaults and settings."
  },
  {
    key: "permission.manage_schedule",
    kind: "permission",
    parent: "platform.scheduling",
    permission_key: "manage_schedule",
    access: "write",
    permission_group: "calendar",
    label: "Manage the schedule",
    description: "Create and edit appointments and booking slots."
  },
  {
    key: "permission.view_appointment_confirmation",
    kind: "permission",
    parent: "scheduling.appointment_confirmations",
    permission_key: "view_appointment_confirmation",
    access: "read",
    permission_group: "confirmations",
    label: "See confirmation status",
    description: "See whether a customer has confirmed an appointment; withhold it to hide unconfirmed appointments from sales."
  },
  {
    key: "permission.send_communications",
    kind: "permission",
    parent: "apps.messaging",
    permission_key: "send_communications",
    access: "write",
    permission_group: "messages",
    label: "Send texts and messages",
    description: "Send text messages and messaging conversations to customers."
  },
  {key:'permission.make_calls',kind:'permission',parent:'apps.messaging',permission_key:'make_calls',access:'write',permission_group:'calls',label:'Make calls',description:'Use call lists, log outcomes and place customer calls through the enabled voice service.'},
  {key:'permission.manage_communications',kind:'permission',parent:'apps.messaging',permission_key:'manage_communications',access:'write',permission_group:'call_center',label:'Manage the call center',description:'Manage shared call lists, scripts, assignments, voice routing and call recovery.'},
  {key:'permission.record_calls',kind:'permission',parent:'apps.messaging',permission_key:'record_calls',access:'write',permission_group:'calls',label:'Record calls',description:'Start consent-controlled recording on connected customer calls.'},
  {key:'permission.listen_calls',kind:'permission',parent:'apps.messaging',permission_key:'listen_calls',access:'read',permission_group:'call_coaching',label:'Listen in on calls',description:'Listen to permitted live customer calls without being heard.'},
  {key:'permission.whisper_calls',kind:'permission',parent:'apps.messaging',permission_key:'whisper_calls',access:'write',permission_group:'call_coaching',label:'Whisper to the caller',description:'Privately coach the agent on a permitted live customer call.'},
  {key:'permission.barge_calls',kind:'permission',parent:'apps.messaging',permission_key:'barge_calls',access:'write',permission_group:'call_coaching',label:'Join calls',description:'Join permitted live customer calls so everyone on the call can hear you.'},
  {key:'permission.takeover_calls',kind:'permission',parent:'apps.messaging',permission_key:'takeover_calls',access:'write',permission_group:'call_coaching',label:'Take over calls',description:'Take ownership of a permitted live call and release the original agent.'},
  {key:'permission.analyze_call_recordings',kind:'permission',parent:'apps.messaging',permission_key:'analyze_call_recordings',access:'write',permission_group:'calls',label:'Analyze call recordings',description:'Generate AI notes and ask questions about permitted call transcripts.'},
  {key:'permission.view_call_recordings',kind:'permission',parent:'apps.messaging',permission_key:'view_call_recordings',access:'read',permission_group:'calls',label:'View call recordings',description:'Hear permitted customer call recordings and read their transcripts.'},
  {
    key: "permission.create_channels",
    kind: "permission",
    parent: "apps.channels",
    permission_key: "create_channels",
    access: "write",
    permission_group: "team_channels",
    label: "Create channels",
    description: "Create public and private team channels."
  },
  {
    key: "permission.manage_channels",
    kind: "permission",
    parent: "apps.channels",
    permission_key: "manage_channels",
    access: "write",
    permission_group: "team_channels",
    label: "Manage all channels",
    description: "Edit or archive any channel, manage members, and remove or restore any message."
  },
  {
    key: "permission.manage_sales",
    kind: "permission",
    parent: "apps.crm",
    permission_key: "manage_sales",
    access: "write",
    permission_group: "pipeline",
    label: "Work the sales pipeline",
    description: "Work pipeline records and sales workflows."
  },
  {
    key: "permission.manage_billing",
    kind: "permission",
    parent: "apps.billing",
    permission_key: "manage_billing",
    access: "write",
    permission_group: "billing",
    label: "Manage billing and credits",
    description: "Change billing settings, payment methods and report credits."
  },
  {
    key: "permission.manage_payroll",
    kind: "permission",
    parent: "apps.payroll",
    permission_key: "manage_payroll",
    access: "write",
    permission_group: "payroll",
    label: "Manage payroll",
    description: "Run payroll and edit pay settings."
  },
  {
    key: "permission.payroll_view_own_projected_earnings",
    kind: "permission",
    parent: "payroll.self_service_earnings",
    permission_key: "payroll.view_own_projected_earnings",
    access: "read",
    permission_group: "payroll",
    label: "See own projected earnings",
    description: "See what their pay rules say they can expect to earn from work not done yet."
  },
  {
    key: "permission.equipment_view",
    kind: "permission",
    parent: "apps.equipment",
    permission_key: "equipment.view",
    access: "read",
    permission_group: "equipment",
    label: "View equipment",
    description: "See the equipment registry, units and availability."
  },
  {
    key: "permission.equipment_manage",
    kind: "permission",
    parent: "apps.equipment",
    permission_key: "equipment.manage",
    access: "write",
    permission_group: "equipment",
    label: "Manage equipment",
    description: "Create and edit equipment types, units and equipment settings."
  },
  {
    key: "permission.equipment_service",
    kind: "permission",
    parent: "apps.equipment",
    permission_key: "equipment.service",
    access: "write",
    permission_group: "equipment",
    label: "Service equipment",
    description: "Log meter readings and work through service and maintenance."
  },
  {
    key: "permission.manage_own_notifications", kind: "permission", permission_key: "manage_own_notifications",
    access: "write", permission_group: "notifications", label: "Manage my notifications", description: "Change your own notification registrations, delivery preferences and quiet hours."
  },
  {
    key: "permission.manage_notification_defaults", kind: "permission", permission_key: "manage_notification_defaults",
    access: "write", permission_group: "notifications", label: "Set notification defaults", description: "Manage company notification defaults and lock them for everyone."
  },
  {
    key: "permission.manage_company_settings",
    kind: "permission",
    permission_key: "manage_company_settings",
    access: "write",
    permission_group: "company_settings",
    label: "Manage company settings",
    description: "Edit company-wide settings, templates and configuration."
  },
  {
    key: "permission.manage_company_users",
    kind: "permission",
    permission_key: "manage_company_users",
    access: "write",
    permission_group: "users",
    label: "Manage users",
    description: "Invite, edit and suspend company users."
  },
  // Branch reach (docs/architecture/branches.md). Without these a person sees and manages only their own branches.
  {
    key: "permission.view_region_branches", kind: "permission", parent: "platform.multiple_branches", permission_key: "view_region_branches",
    access: "read", permission_group: "branches", label: "See other branches in my region", description: "See the people, groups, departments and companies of the other branches in their region."
  },
  {
    key: "permission.manage_region_branches", kind: "permission", parent: "platform.multiple_branches", permission_key: "manage_region_branches",
    access: "write", permission_group: "branches", label: "Manage other branches in my region", description: "Manage people, groups, departments and companies in the other branches of their region."
  },
  {
    key: "permission.view_all_branches", kind: "permission", parent: "platform.multiple_branches", permission_key: "view_all_branches",
    access: "read", permission_group: "branches", label: "See every branch", description: "See the people, groups, departments and companies of every branch."
  },
  {
    key: "permission.manage_all_branches", kind: "permission", parent: "platform.multiple_branches", permission_key: "manage_all_branches",
    access: "write", permission_group: "branches", label: "Manage every branch", description: "Manage every branch, add and archive branches, and organize regions."
  },
  {
    key: "permission.manage_company_user_permissions",
    kind: "permission",
    permission_key: "manage_company_user_permissions",
    access: "write",
    permission_group: "roles",
    label: "Manage roles and permissions",
    description: "Change other users' roles and permissions."
  },
  // Older names that some checks still accept beside the current permission.
  // They are listed so a grant of one is visible; new code uses the current key.
  {
    key: "permission.admin",
    kind: "permission",
    permission_key: "admin",
    access: "write",
    permission_group: "older_names",
    label: "Administrator (older name)",
    description: "Accepted beside Manage company settings for sending platform email; use Manage company settings."
  },
  {
    key: "permission.manage_organization",
    kind: "permission",
    permission_key: "manage_organization",
    access: "write",
    permission_group: "older_names",
    label: "Manage organization (older name)",
    description: "Accepted beside Manage company settings for sending platform email; use Manage company settings."
  },
  {
    key: "permission.manage_users",
    kind: "permission",
    permission_key: "manage_users",
    access: "write",
    permission_group: "older_names",
    label: "Manage users (older name)",
    description: "Accepted beside Manage users for inviting and editing users; use Manage users."
  },
  {
    key: "permission.manage_sales_users",
    kind: "permission",
    permission_key: "manage_sales_users",
    access: "write",
    permission_group: "older_names",
    label: "Manage sales users (older name)",
    description: "Accepted beside Manage users for inviting and editing users; use Manage users."
  },

  // --- Field app permissions ---------------------------------------------------
  {
    key: "permission.crew_dashboard_view",
    kind: "permission",
    parent: "apps.crew",
    permission_key: "crew.dashboard.view",
    access: "read",
    permission_group: "field_app",
    label: "Field dashboard",
    description: "See the home dashboard in the field app."
  },
  {
    key: "permission.crew_projects_view",
    kind: "permission",
    parent: "apps.crew",
    permission_key: "crew.projects.view",
    access: "read",
    permission_group: "field_app",
    label: "View assigned projects",
    description: "See projects assigned to them or to a group they belong to."
  },
  {
    key: "permission.crew_projects_view_all_production",
    kind: "permission",
    parent: "apps.crew",
    permission_key: "crew.projects.view_all_production",
    access: "read",
    permission_group: "field_app",
    label: "View all production projects",
    description: "Supervisor scope: see every production project, not just assigned ones."
  },
  {
    key: "permission.crew_schedule_view",
    kind: "permission",
    parent: "apps.crew",
    requires: ["platform.scheduling"],
    permission_key: "crew.schedule.view",
    access: "read",
    permission_group: "field_app",
    label: "View field schedule",
    description: "See their schedule in the field app."
  },
  {
    key: "permission.crew_workflows_add",
    kind: "permission",
    parent: "apps.crew",
    permission_key: "crew.workflows.add",
    access: "write",
    permission_group: "field_app",
    label: "Add work to projects",
    description: "Add work from the library to assigned projects in the field app."
  },
  {
    key: "permission.crew_receipts_upload",
    kind: "permission",
    parent: "apps.crew",
    permission_key: "crew.receipts.upload",
    access: "write",
    permission_group: "time_expenses",
    label: "Upload receipts",
    description: "Upload purchase receipts from the field."
  },
  {
    key: "permission.crew_reimbursements_request",
    kind: "permission",
    parent: "apps.crew",
    requires: ["crew.reimbursements"],
    permission_key: "crew.reimbursements.request",
    access: "write",
    permission_group: "time_expenses",
    label: "Request reimbursements",
    description: "Mark personal purchases and submit receipt-backed reimbursement requests."
  },
  {
    key: "permission.crew_materials_view",
    kind: "permission",
    parent: "apps.crew",
    requires: ["platform.materials"],
    permission_key: "crew.materials.view",
    access: "read",
    permission_group: "field_materials",
    label: "View materials",
    description: "See material lists on assigned projects."
  },
  {
    key: "permission.crew_materials_append",
    kind: "permission",
    parent: "apps.crew",
    requires: ["platform.materials"],
    permission_key: "crew.materials.append",
    access: "write",
    permission_group: "field_materials",
    label: "Add material changes",
    description: "Add material amendments from the field."
  },
  {
    key: "permission.crew_payouts_view",
    kind: "permission",
    parent: "apps.crew",
    requires: ["apps.payroll"],
    permission_key: "crew.payouts.view",
    access: "read",
    permission_group: "time_expenses",
    label: "View own payouts",
    description: "See their own payout history."
  },
  {
    key: "permission.crew_checklists_view",
    kind: "permission",
    parent: "apps.crew",
    requires: ["apps.checklists"],
    permission_key: "crew.checklists.view",
    access: "read",
    permission_group: "checklists",
    label: "View checklists",
    description: "See checklists on assigned work."
  },
  {
    key: "permission.crew_checklists_complete",
    kind: "permission",
    parent: "apps.crew",
    requires: ["apps.checklists"],
    permission_key: "crew.checklists.complete",
    access: "write",
    permission_group: "checklists",
    label: "Complete checklists",
    description: "Complete checklist items in the field."
  },
  {
    key: "permission.crew_checklists_manage",
    kind: "permission",
    parent: "apps.crew",
    requires: ["apps.checklists"],
    permission_key: "crew.checklists.manage",
    access: "write",
    permission_group: "checklists",
    label: "Manage checklists",
    description: "Create and edit checklists."
  },
  {
    key: "permission.crew_checklists_supervise",
    kind: "permission",
    parent: "apps.crew",
    requires: ["apps.checklists"],
    permission_key: "crew.checklists.supervise",
    access: "write",
    permission_group: "checklists",
    label: "Supervise checklists",
    description: "Review and sign off on completed checklists."
  },
  {
    key: "permission.crew_payments_view",
    kind: "permission",
    parent: "apps.crew",
    requires: ["platform.money"],
    permission_key: "crew.payments.view",
    access: "read",
    permission_group: "field_payments",
    label: "View customer payments",
    description: "See customer payment status on assigned projects."
  },
  {
    key: "permission.crew_signatures_present",
    kind: "permission",
    parent: "apps.crew",
    requires: ["platform.documents", "documents.esign"],
    permission_key: "crew.signatures.present",
    access: "write",
    permission_group: "field_payments",
    label: "Collect customer signatures",
    description: "Present required documents and collect customer signatures in person on a mobile device."
  },
  {
    key: "permission.crew_payments_take",
    kind: "permission",
    parent: "apps.crew",
    requires: ["platform.money"],
    permission_key: "crew.payments.take",
    access: "write",
    permission_group: "field_payments",
    label: "Take customer payments",
    description: "Collect customer payments in the field."
  },
  {
    key: "permission.crew_change_orders_view",
    kind: "permission",
    parent: "apps.crew",
    permission_key: "crew.change_orders.view",
    access: "read",
    permission_group: "field_materials",
    label: "View change orders",
    description: "See change orders on assigned projects."
  },
  {
    key: "permission.crew_change_orders_manage",
    kind: "permission",
    parent: "apps.crew",
    permission_key: "crew.change_orders.manage",
    access: "write",
    permission_group: "field_materials",
    label: "Manage change orders",
    description: "Create and edit change orders in the field."
  },

  // --- Sales app permissions ---------------------------------------------------
  {
    key: "permission.sales_dashboard_view",
    kind: "permission",
    parent: "apps.sales",
    permission_key: "sales.dashboard.view",
    access: "read",
    permission_group: "sales_app",
    label: "Today dashboard",
    description: "See today's appointments, follow-ups and pipeline pulse in the sales app."
  },
  {
    key: "permission.sales_schedule_view",
    kind: "permission",
    parent: "apps.sales",
    requires: ["platform.scheduling"],
    permission_key: "sales.schedule.view",
    access: "read",
    permission_group: "sales_app",
    label: "View sales appointments",
    description: "See past and upcoming sales appointments."
  },
  {
    key: "permission.sales_followups_manage",
    kind: "permission",
    parent: "apps.sales",
    permission_key: "sales.followups.manage",
    access: "write",
    permission_group: "sales_app",
    label: "Manage own follow-ups",
    description: "Create, claim and resolve their own follow-ups."
  },
  {
    key: "permission.sales_leads_create",
    kind: "permission",
    parent: "apps.crew",
    permission_key: "sales.leads.create",
    access: "write",
    permission_group: "sales_app",
    label: "Create own leads",
    description: "Enter a new lead from the field app. It arrives through lead intake like any other lead."
  },
  {
    key: "permission.sales_earnings_view",
    kind: "permission",
    parent: "apps.sales",
    requires: ["apps.payroll"],
    permission_key: "sales.earnings.view",
    access: "read",
    permission_group: "sales_app",
    label: "View own commissions",
    description: "See their own commission and earnings history."
  },
  {
    key: "permission.sales_documents_view_status",
    kind: "permission",
    parent: "apps.sales",
    requires: ["platform.proposals"],
    permission_key: "sales.documents.view_status",
    access: "read",
    permission_group: "sales_app",
    label: "View proposal status",
    description: "See whether proposals and documents are sent, signed or paid."
  },
  {
    key: "permission.sales_money_view_status",
    kind: "permission",
    parent: "apps.sales",
    requires: ["platform.money"],
    permission_key: "sales.money.view_status",
    access: "read",
    permission_group: "sales_app",
    label: "View payment status",
    description: "See payment status on their own projects without amounts."
  },
  {
    key: "permission.sales_stats_view_own",
    kind: "permission",
    parent: "apps.sales",
    requires: ["apps.stats"],
    permission_key: "sales.stats.view_own",
    access: "read",
    permission_group: "sales_app",
    label: "View own sales stats",
    description: "See their own close rate, appointments run and revenue sold."
  },
  {
    key: "permission.sales_stats_view_team",
    kind: "permission",
    parent: "apps.sales",
    requires: ["apps.stats"],
    permission_key: "sales.stats.view_team",
    access: "read",
    permission_group: "sales_app",
    label: "View team leaderboard",
    description: "See the sales leaderboard across salespeople."
  },
  // Business permissions group published data and actions. These are separate
  // from the seven FirstMeasure permissions retained for existing accounts.
  ...([
    ["view_contacts", "apps.projects", "read", "contacts", "View contacts", "See customer and contact records."],
    ["view_schedule", "platform.scheduling", "read", "calendar", "View the schedule", "See project calendars and availability."],
    ["view_financials", "platform.money", "read", "financials", "View financials", "See project finances and the company ledger."],
    ["manage_project_billing", "platform.money", "write", "invoices", "Manage invoices and payments", "Create and update project invoices and payments."],
    ["refund_payments", "platform.money", "write", "invoices", "Refund payments", "Refund customer payments."],
    ["view_documents", "platform.documents", "read", "documents", "View documents", "See project documents and published document values."],
    ["manage_documents", "platform.documents", "write", "documents", "Manage documents", "Edit document workflows and generated documents."],
    ["issue_documents", "platform.documents", "write", "documents", "Send documents to customers", "Issue documents to customers."],
    ["sign_documents", "platform.documents", "write", "signatures", "Sign documents", "Sign documents assigned to their account."],
    ["import_document_signatures", "platform.documents", "write", "signatures", "Import paper signatures", "Attest to wet signatures on retained source documents."],
    ["view_materials", "platform.materials", "read", "materials", "View materials", "See project material lists and orders."],
    ["view_proposals", "platform.proposals", "read", "proposals", "View proposals", "See proposals made in the legacy proposal builder."],
    ["manage_proposals", "platform.proposals", "write", "proposals", "Manage proposals", "Create and edit proposals in the legacy proposal builder."],
    ["send_proposals", "platform.proposals", "write", "proposals", "Send proposals", "Send legacy proposals to customers."],
    ["view_stats", "apps.stats", "read", "stats", "View stats", "Query stats and read dashboards."],
    ["build_custom_apps", "apps.studio", "write", "app_studio", "Build custom apps", "Create and edit the organization's own apps in App Studio and run their development versions."],
    ["connect_api", "platform.api_access", "read", "api_access", "Connect agents and apps", "Connect their own AI agents and programs through the FirstMate API, which can read what this person can read."],
    ["connect_api_write", "platform.api_access", "write", "api_access", "Let connected agents make changes", "Let their connected agents and programs make the changes this person can make. Payments, payroll and sending messages stay off for connected agents."],
    ["manage_custom_apps", "apps.studio", "write", "app_studio", "Manage custom apps", "Publish custom apps, choose who has them and give people an app's permissions."],
    ["manage_stats", "apps.stats", "write", "stats", "Manage stats", "Refresh stats and edit dashboards."],
    ["view_websites", "apps.web_editor", "read", "websites", "View websites", "See company website designs."],
    ["manage_websites", "apps.web_editor", "write", "websites", "Edit website drafts", "Edit and discard website drafts."],
    ["publish_websites", "apps.web_editor", "write", "websites", "Publish websites", "Publish website pages."],
    ["view_pricebook", "platform.pricebook", "read", "pricebook", "View the price book", "See published price book items and calculations."],
    ["view_feedback", "apps.feedback", "read", "feedback", "View feedback", "See customer feedback status."],
    ["request_feedback", "apps.feedback", "write", "feedback", "Request feedback", "Send customers feedback requests."],
    ["view_canvassing", "canvassing.app", "read", "canvassing", "View canvassing", "See canvassing pins."],
    ["manage_canvassing", "canvassing.app", "write", "canvassing", "Manage canvassing", "Create and edit canvassing pins."],
    ["view_feed", "platform.photos_feed", "read", "photo_feed", "View Photos", "See the photos, activity and posts this person is allowed to see, across projects."],
    ["view_feed_posts", "platform.photos_feed", "read", "photo_feed", "View team posts", "See what people post in Team."],
    ["comment_feed", "platform.photos_feed", "write", "photo_feed", "Comment on posts", "Comment on team posts."],
    ["react_feed", "platform.photos_feed", "write", "photo_feed", "React to posts", "React to team posts and comments."],
    ["view_media", "platform.photos_feed", "read", "photos", "View media", "See details of permitted project photos and files."],
    ["manage_media", "platform.photos_feed", "write", "photos", "Manage media", "Rename permitted project photos and files."],
    ["view_customer_portals", "platform.customer_portal", "read", "customer_portals", "View customer portals", "See customer portal details."],
    ["manage_customer_portals", "platform.customer_portal", "write", "customer_portals", "Manage customer portals", "Create and set up customer portals."],
    ["view_project_data", "apps.projects", "read", "project_data", "View project data", "Read published project datasets."],
    ["manage_project_data", "apps.projects", "write", "project_data", "Manage project data", "Save and select project datasets."],
    ["manage_training", "apps.training", "write", "training", "Manage training", "Manage training assignments and course progress."],
    ["manage_feed", "platform.photos_feed", "write", "photo_feed", "Manage team posts", "Change the Team settings, pin posts and remove anyone's posts and comments."],
    ["view_feed_all_departments", "platform.photos_feed", "read", "photo_feed", "Photos: all departments", "See photos, activity and posts from all departments, subject to existing project and document access. Without this permission, department content is limited to your own departments."],
    ["view_feed_activity", "platform.photos_feed", "read", "photo_feed", "View activity", "See what happened on projects, in Activity."],
  ] as const).map(([permission_key, parent, access, permission_group, label, description]) => ({
    key: `permission.${permission_key}`,
    kind: "permission" as const,
    parent,
    permission_key,
    access,
    permission_group,
    label,
    description
  }))
];
registerCapabilities(definitions);

// Fail fast: a structurally invalid registry should stop the server (and any
// test) at import time, not resolve inconsistently at request time.
validateCapabilityRegistry();
