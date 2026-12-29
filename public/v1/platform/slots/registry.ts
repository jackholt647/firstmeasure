import type { SlotDeclaration, SlotGroup, ItemKind } from "./contracts.js";
import { groupWrapperProblems } from "./contracts.js";
import { SLOT_STYLES, slotLook } from "./styles.js";
import { slotSource } from "./handlers.js";

/**
 * Every slot, declared once (docs/architecture/slots.md). Ids are stable forever: an organization's overlay names
 * them. Its items are data in the config library (`slot_defaults/<id>`); a slot never draws without a declaration.
 * Keep this file additive: one entry per slot, in the order apps migrate.
 */
export const SLOT_DECLARATIONS: readonly SlotDeclaration[] = Object.freeze(<SlotDeclaration[]>[
  {
    // My Projects' header, right side: the Map / Stages / Tiles / List view switch and the separate Manage view
    // button with its panel. Migrated 2026-11-27 with today's markup kept exactly (`legacy`); the viewer's own compact
    // rules stay (`overflow: "none"`) until they are replaced by the style's, as a separate visible change.
    id: "projects.header.end",
    style: "app_header",
    side: "end",
    app: "portal.viewer",
    label: { key: "projects.slot_header_end", fallback: "My Projects views and actions" },
    context: ["app"],
    context_fields: {
      "projects.stages_view": { type: "boolean", label: { key: "projects.slot_ctx_stages_view", fallback: "Stages view is on" } },
      "projects.map_view": { type: "boolean", label: { key: "projects.slot_ctx_map_view", fallback: "Map view is on" } },
      "projects.boards": { type: "boolean", label: { key: "projects.slot_ctx_boards", fallback: "Project boards are on" } },
      "projects.view": { type: "string", label: { key: "projects.slot_ctx_view", fallback: "The view shown" } }
    },
    overlay: "organization",
    overflow: "none",
    legacy: {
      container_class: "v-actions",
      item_classes: { views: "v-view-switch", manage_view: "v-btn v-pill" },
      option_classes: { views: "v-btn v-pill" },
      selected_class: "active",
      item_wrappers: { manage_view: { class: "v-manage-wrap", id: "vManageViewWrap" } },
      label_class: "btn-label",
      keep_hidden_options: true
    }
  },
  {
    // My Projects' selection dock, floating over Tiles and List while any project is checked (list-actions.md): the
    // count with Select all and Clear, then the list actions for the checked projects, which the list actions library
    // draws (its menu is the surface `projects.selection`, not items of this slot). Never on the Map or in Stages.
    id: "projects.selection.dock",
    style: "selection_dock",
    app: "portal.viewer",
    label: { key: "projects.slot_selection_dock", fallback: "My Projects selection actions" },
    context: ["app"],
    groups: [{ id: "status", overlay_add: false }, { id: "actions", overlay_add: false }],
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "v-seldock" }
  },
  {
    // The project window's Operations header, its actions row (point P25 of the shell inventory): Category, the units
    // and Regenerate toggles (one control), the work order document's actions (a source), Reserve Equipment, Order
    // Materials, Schedule, Closeout and the gear. Each built-in item's handler draws today's markup, so the header's own
    // compact rules (fitWorkspaceHeader) stay (`overflow: "none"`). Closeout shows with work order lines; the closeout
    // flow replaces its handler action once it exists (slots.md, "The closeout button").
    id: "project.operations.header.end",
    style: "section_toolbar",
    side: "end",
    app: "project.materials",
    label: { key: "materials.slot_operations_header", fallback: "Operations actions" },
    context: ["project"],
    context_fields: {
      "project.id": { type: "string", label: { key: "materials.slot_ctx_project", fallback: "The project" } },
      "project.labor_line_count": { type: "number", label: { key: "materials.slot_ctx_labor_lines", fallback: "Work order lines" } }
    },
    sources: ["materials.work_order_actions"],
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "mt-workspace-actions" }
  },
  {
    // Financials (docs/architecture/financials-app.md), the company's app: Needs attention with its count, New, Export
    // and the gear. The app draws the same buttons until this data arrives (`legacy`); app-screens.css drops the words
    // when the app is narrow, and `presentation` sends what a phone has no room for into More.
    id: "financials.header.end",
    style: "app_header",
    side: "end",
    app: "portal.financials",
    label: { key: "finance.slot_header_end", fallback: "Financials actions" },
    context: ["app"],
    context_fields: { "finance.attention": { type: "number", label: { key: "finance.slot_ctx_attention", fallback: "How many things need attention" } } },
    overlay: "organization",
    overflow: "none",
    legacy: {
      item_classes: { attention: "fms-btn warn collapse", new: "fms-btn primary collapse", export: "fms-icon-btn", settings: "fms-icon-btn" }
    }
  },
  {
    // The same buttons in a project's Financials tab, at the end of its list's tools.
    id: "project.financials.header.end",
    style: "app_header",
    side: "end",
    app: "project.money",
    label: { key: "finance.slot_project_header_end", fallback: "Project financials actions" },
    context: ["project"],
    context_fields: {
      "project.id": { type: "string", label: { key: "money.slot_ctx_project", fallback: "The project" } },
      "finance.attention": { type: "number", label: { key: "finance.slot_ctx_attention", fallback: "How many things need attention" } }
    },
    overlay: "organization",
    overflow: "none",
    legacy: {
      item_classes: { attention: "fms-btn warn collapse", new: "fms-btn primary collapse", export: "fms-icon-btn", settings: "fms-icon-btn" }
    }
  },
  {
    // The project window's Comms head row (P42), the whole row because its styles address its children directly: the
    // icon, the channel tabs, the spacer, the Send menu, the search (the app's, adopted) and the gear.
    id: "project.comms.header",
    style: "app_header",
    variant: "tab_header",
    app: "project.comms",
    label: { key: "comms.slot_header", fallback: "Comms header" },
    context: ["project"],
    context_fields: { "project.id": { type: "string", label: { key: "comms.slot_ctx_project", fallback: "The project" } } },
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "fmco-head" }
  },
  {
    // The project window's Customer Portal head tools (P43): the sync status and the Preview link (the app's, adopted).
    id: "project.customer_portal.header.end",
    style: "app_header",
    variant: "tab_header",
    side: "end",
    app: "project.customer_portal",
    label: { key: "customer-portal.slot_header_end", fallback: "Customer Portal actions" },
    context: ["project"],
    context_fields: { "project.id": { type: "string", label: { key: "customer-portal.slot_ctx_project", fallback: "The project" } } },
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "cpo-head-tools" }
  },
  {
    // The project window's Checklists head actions (P44): the gear (first today, so `pinned: first`), the department
    // picker (the app's, adopted), New checklist and New from Audio.
    id: "project.checklists.header.end",
    style: "app_header",
    variant: "tab_header",
    side: "end",
    app: "project.checklists",
    label: { key: "checklists.slot_header_end", fallback: "Checklists actions" },
    context: ["project"],
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "fmcl-head-actions" }
  },
  {
    // My Contacts' list header tools (apps inventory contacts.list.header): the phone's count, Tiles / List, the
    // contact type filter, Import, Manage view and New contact. The first of the Projects / Contacts / Feed family
    // after My Projects.
    id: "contacts.header.end",
    style: "app_header",
    side: "end",
    app: "portal.contacts",
    label: { key: "contacts.slot_header_end", fallback: "My Contacts views and actions" },
    context: ["app"],
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "ct-tools" }
  },
  // ---- Wave 1c (2026-11-29): the shared media gallery (photos/feed.js mountProjectGallery) -----------------------
  {
    // The shared media gallery's toolbar tools (P30 Docs, P34 Photos, C13 contact media, C15 contact docs; also Trash,
    // a person's uploaded media, receipts, company Documents and a channel's Files): the search, the density switch,
    // Tags (or Filter) with its menu (the gallery's, adopted), the host's toolbarActions (a source) and Upload. Its app
    // is the project's Photos, the first of the apps that draw it. The gallery's own phone and narrow rules stay
    // (`overflow: "none"`).
    id: "photos.gallery.toolbar",
    style: "app_header",
    side: "end",
    app: "project.photos",
    label: { key: "photos.slot_gallery_toolbar", fallback: "Media gallery tools" },
    context: ["app"],
    sources: ["photos.gallery.toolbar_actions"],
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "pf-tools" }
  },
  {
    // The shared gallery's selection dock (P31, C14), floating over the gallery while media is ticked: the count with
    // Clear and Select all; the host's selectionActions (a source: Docs' Move and Move to trash, Photos' Pin to top and
    // the portal's Share / Remove) with More, in their own group element as today; Download with its menu (or Restore
    // in Trash); Delete (or Delete forever). An action the host puts in More (`menu: 'more'`) is `overflow_priority: 0`
    // and listed in that menu. Hidden by the host's options today (deleteEnabled, downloadEnabled, trashMode), which the
    // template still decides. The dock's own compact rule (under 560 px of gallery) stays (`overflow: "none"`).
    id: "photos.gallery.dock",
    style: "selection_dock",
    app: "project.photos",
    label: { key: "photos.slot_gallery_dock", fallback: "Selected media actions" },
    context: ["app"],
    groups: [{ id: "status", overlay_add: false }, { id: "host" }, { id: "primary" }, { id: "danger" }],
    sources: ["photos.gallery.selection_actions"],
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "pf-seldock", group_wrappers: { host: { tag: "div", class: "pf-seldock-group", role: "group" } } }
  },
  // ---- Wave 1c: the document viewer's rail (libraries/doc-viewer/firstmate-doc-viewer.js; C19) --------------------
  {
    // The rail's buttons: the host's own actions (a source: Invoices' record a payment, send, void...) under the host's
    // actionsTitle, then the Document group under its heading: Edit (Open when the document is signed or closed), Send,
    // PDF, Open project and Void. Each group is drawn in its section as before (group wrappers); the slot itself is a
    // column with the rail's own gap. Which document actions show (the host's documentActions, the document's
    // status, the engine being ready to enable them) is the viewer's decision, as today.
    id: "documents.viewer.rail",
    style: "detail_actions",
    variant: "column",
    app: "portal.documents",
    label: { key: "doc-viewer.slot_rail_document", fallback: "Document actions" },
    context: ["app"],
    groups: [{ id: "host" }, { id: "document" }],
    // The style's kinds plus `control`: the groups' headings (and a host's link) are the viewer's parts, adopted.
    accepts: ["button", "menu", "popover", "status", "control"],
    sources: ["documents.viewer.host_actions"],
    overlay: "organization",
    overflow: "none",
    legacy: { container_class: "fmdv-rail-actions", group_wrappers: { host: { tag: "section", class: "fmdv-group" }, document: { tag: "section", class: "fmdv-group", attributes: { "data-fmdv-document-actions": "" } } } }
  },
  {
    // The list tools over Template Studio's Templates and Workflows (libraries/apps/documents/studio.js): the search and
    // the Shown menu (types, tags, archived). Both act on the list on screen; its popover is AppSlots.shown.
    id: "documents.studio.list",
    style: "filter_bar",
    app: "documents.studio",
    label: { key: "documents.slot_templates_list", fallback: "Templates list tools" },
    context: ["app"],
    context_fields: {
      "studio.section": { type: "string", label: { key: "documents.slot_ctx_studio_section", fallback: "The list shown (templates, presentations or workflows)" } }
    },
    accepts: ["button", "menu", "search", "popover"],
    overlay: "organization",
    overflow: "none"
  },
  // ---- Communications (docs/architecture/communications-app.md) ------------------------------------------------------
  {
    // The Communications tab's header, after its tabs (libraries/apps/chat/app.js): Send (a new email, text or call) and
    // the gear. The project's Comms tab has the same two in `project.comms.header`.
    id: "communications.header.end",
    style: "app_header",
    side: "end",
    app: "portal.chat",
    label: { key: "comms.slot_communications_header", fallback: "Communications actions" },
    context: ["app"],
    context_fields: { "comms.view": { type: "string", label: { key: "comms.slot_ctx_tab", fallback: "The tab shown (inbox, lists, manager)" } } },
    overlay: "organization"
  },
  {
    // An open conversation's own buttons (libraries/apps/comms/kit.js), the same in both tabs, a widget and a phone:
    // Call and Resolve in the row, the rest in its More menu (each item's `presentation` says so).
    id: "comms.conversation.header.end",
    style: "section_toolbar",
    side: "end",
    app: "portal.chat",
    label: { key: "comms.slot_conversation_header", fallback: "Conversation actions" },
    context: ["app"],
    context_fields: {
      "comms.channel": { type: "string", label: { key: "comms.slot_ctx_channel", fallback: "How they wrote (email, sms, webchat, call)" } },
      "comms.status": { type: "string", label: { key: "comms.slot_ctx_status", fallback: "Open or closed" } },
      "comms.owner": { type: "string", label: { key: "comms.slot_ctx_owner", fallback: "Whose it is (me, other, none)" } },
      "comms.snoozed": { type: "boolean", label: { key: "comms.slot_ctx_snoozed", fallback: "Snoozed" } },
      "comms.phone": { type: "boolean", label: { key: "comms.slot_ctx_phone", fallback: "There is a number to call" } },
      "comms.project": { type: "string", label: { key: "comms.slot_ctx_conversation_project", fallback: "The conversation's project" } },
      "comms.surface": { type: "string", label: { key: "comms.slot_ctx_surface", fallback: "Where it is shown (portal, project, widget)" } }
    },
    overlay: "organization"
  },
  // ---- The CRM (docs/architecture/crm.md) -------------------------------------------------------------------------
  {
    // A CRM view's own buttons in its header, between Actions (the list actions button) and the view menu (GP-718;
    // libraries/apps/crm/app.js mountHeadSlot). Built in: New contact, on a view of contacts. An organization adds its
    // own (start a flow, run a published action); `crm.collection` and `crm.view` say which views show one. The
    // header's own container rules fit it (icons under 1100 px), so `overflow: "none"`.
    id: "crm.view.header",
    style: "section_toolbar",
    side: "end",
    app: "portal.crm",
    label: { key: "crm.slot_view_header", fallback: "View buttons" },
    context: ["app"],
    context_fields: {
      "crm.collection": { type: "string", label: { key: "crm.slot_ctx_collection", fallback: "What the view lists (contacts, opportunities, projects...)" } },
      "crm.view": { type: "string", label: { key: "crm.slot_ctx_view", fallback: "The view" } }
    },
    overlay: "organization",
    overflow: "none",
  },
  {
    // The Payroll tab's header (GP-743), after the app's tabs (libraries/apps/payroll/app.js mountHeaderSlot): what needs
    // a person with its count, Export and the gear. The app's own buttons are there until this data arrives and look the
    // same (`legacy`); payroll.css drops the words when the app is narrow, so `overflow: "none"`.
    id: "payroll.header.end",
    style: "app_header",
    side: "end",
    app: "portal.payroll",
    label: { key: "payroll.slot_header_end", fallback: "Payroll actions" },
    context: ["app"],
    context_fields: {
      "payroll.view": { type: "string", label: { key: "payroll.slot_ctx_view", fallback: "The tab shown (upcoming, payees, timesheets, mine)" } },
      "payroll.attention": { type: "number", label: { key: "payroll.slot_ctx_attention", fallback: "How many things need attention" } }
    },
    overlay: "organization",
    overflow: "none",
    legacy: {
      container_class: "fmp-header-actions",
      item_classes: { attention: "fmp-btn warn collapse", export: "fmp-btn collapse", settings: "fmp-icon-btn" }
    }
  },
  // ---- Communications (docs/architecture/communications-calls.md) ---------------------------------------------------
  {
    // Call lists' toolbar (libraries/apps/comms/workspace.js mountLists), after the list picker: Start calling (Next,
    // Pause), how it dials, Add person and Edit list. It has the width the toolbar has left: on a phone the dialing mode is
    // an icon and the rest is in More.
    id: "comms.lists.toolbar",
    style: "section_toolbar",
    side: "start",
    app: "portal.chat",
    label: { key: "comms.slot_lists_toolbar", fallback: "Call list buttons" },
    context: ["app"],
    context_fields: {
      "comms.ready": { type: "number", label: { key: "comms.slot_ctx_ready", fallback: "How many people are ready to call" } },
      "comms.calling": { type: "boolean", label: { key: "comms.slot_ctx_calling", fallback: "FirstMate calling is on and set up" } }
    },
    overlay: "organization",
    overflow: "more_menu"
  },
  // ---- The job view and the Overview (docs/architecture/project-overview.md "Buttons") ------------------------------
  {
    // The field app's job view (apps/crew/job-layout.js): drawn where the layout's `buttons` tile is. No buttons until an
    // organization adds them (edit mode, slots.saveOverlay, the assistant's slot tools): start a flow, run a published
    // action, or show a finished flow (handler flows.run_view). Who sees one is its `when` (role, group, department).
    id: "crew_job.actions",
    style: "detail_actions",
    app: "project.crew_overview",
    label: { key: "crew.slot_job_actions", fallback: "Job view buttons" },
    context: ["project"],
    context_fields: { "project.id": { type: "string", label: { key: "crew.slot_ctx_project", fallback: "The job's project" } }, "event.id": { type: "string", label: { key: "crew.slot_ctx_event", fallback: "The visit" } } },
    overlay: "organization"
  },
  {
    // The project window's Overview (apps/project-overview/app.js): drawn where its layout's `buttons` tile is.
    id: "project.overview.actions",
    style: "detail_actions",
    app: "project.overview",
    label: { key: "project-overview.slot_actions", fallback: "Overview buttons" },
    context: ["project"],
    context_fields: { "project.id": { type: "string", label: { key: "project-overview.slot_ctx_project", fallback: "The project" } } },
    overlay: "organization"
  }
]);

const byId = new Map(SLOT_DECLARATIONS.map((slot) => [slot.id, slot]));
export function slotDeclaration(id: string): SlotDeclaration | null {
  return byId.get(id) || null;
}
export function slotDeclarations() {
  return SLOT_DECLARATIONS;
}

/** The slot's groups in order: its own, else its style's for its side, else its style's. */
export function slotGroups(slot: SlotDeclaration): SlotGroup[] {
  const style = SLOT_STYLES[slot.style];
  return slot.groups || (slot.side && style.side_groups?.[slot.side]) || style.groups;
}
export function slotAccepts(slot: SlotDeclaration): ItemKind[] {
  return slot.accepts || SLOT_STYLES[slot.style].accepts;
}
/** A locked style's built-in items are restyle-only (slots.md, "Locked styles"). */
export function slotLocked(slot: SlotDeclaration) {
  return !!SLOT_STYLES[slot.style].locked;
}
export function slotOverflow(slot: SlotDeclaration) {
  return slot.overflow || SLOT_STYLES[slot.style].overflow;
}

/** Problems in the declarations themselves; run by tests and at startup of the slot routes. */
export function declarationProblems(): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const slot of SLOT_DECLARATIONS) {
    if (seen.has(slot.id)) problems.push(`${slot.id}: declared twice.`);
    seen.add(slot.id);
    if (!/^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(slot.id)) problems.push(`${slot.id}: not a slot id.`);
    if (!SLOT_STYLES[slot.style]) { problems.push(`${slot.id}: unknown style ${slot.style}.`); continue; }
    if (slot.variant && !SLOT_STYLES[slot.style].variants?.[slot.variant]) problems.push(`${slot.id}: ${slot.style} has no variant ${slot.variant}.`);
    for (const source of slot.sources || []) if (!slotSource(source)) problems.push(`${slot.id}: source ${source} is not declared in slots/handlers.ts.`);
    const groups = slotGroups(slot);
    const settings = groups.findIndex((entry) => entry.id === "settings");
    if (settings >= 0 && settings !== groups.length - 1) problems.push(`${slot.id}: the settings group must be last.`);
    problems.push(...groupWrapperProblems(slot.id, slot.legacy?.group_wrappers, groups.map((entry) => entry.id)));
    for (const field of Object.keys(slot.context_fields || {})) {
      if (/^(person\.permissions|permissions|access)(\.|$)/.test(field)) problems.push(`${slot.id}: context field ${field} reads a permission.`);
    }
  }
  return problems;
}

/** What the browser needs to draw a slot: the declaration with its resolved groups, accepted kinds and overflow. */
export function declarationsForClient() {
  return SLOT_DECLARATIONS.map((slot) => ({
    ...slot,
    groups: slotGroups(slot),
    accepts: slotAccepts(slot),
    overflow: slotOverflow(slot),
    fills_row: !!SLOT_STYLES[slot.style].fills_row,
    locked: !!SLOT_STYLES[slot.style].locked,
    max_items: SLOT_STYLES[slot.style].max_items,
    look: slotLook(slot.style, slot.variant)
  }));
}
