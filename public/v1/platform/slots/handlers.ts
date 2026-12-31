/**
 * Every handler, control and source id a slot item may name (docs/architecture/slots.md, "Handlers"). The browser
 * registers each implementation with `AppSlots.handler` / `.control` / `.source`; `tests/slots-browser.test.mjs`
 * fails on a declared id nobody registers or a registered id nobody declared. Ids are `<app>.<verb>` and stable.
 *
 * `injectable`: may an organization's added item name it? A handler written for one built-in button usually assumes
 * its place, so the default is no; an injectable handler validates its `action.input` as untrusted.
 */
export type SlotCodeDeclaration = { id: string; app: string; description: string; injectable?: boolean; bundle: string };

export const SLOT_HANDLERS: readonly SlotCodeDeclaration[] = Object.freeze([
  { id: "projects.set_view", app: "portal.viewer", description: "Show My Projects in the chosen view (the segmented Map / Stages / Tiles / List); its state is the view shown and the options' order.", bundle: "libraries/apps/projects/viewer.js" },
  { id: "projects.manage_view", app: "portal.viewer", description: "Open or close My Projects' Manage view panel (columns, order, stage filter, sharing).", bundle: "libraries/apps/projects/viewer.js" },
  // project.operations.header.end (libraries/apps/materials/project.js): each draws today's button and does what its click did.
  { id: "materials.new_category", app: "project.materials", description: "Add a resource category column to Operations.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.work_order", app: "project.materials", description: "The project's work order document: generate, open, download or update it (which one is the item, from materials.work_order_actions).", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.regenerate", app: "project.materials", description: "Regenerate the lists and their work order from the measurements and the project scope.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.reserve_equipment", app: "project.materials", description: "Reserve the project's equipment.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.order_materials", app: "project.materials", description: "Send: the materials list to its suppliers, or the work order to the people doing it (GP-399; on a phone the list on screen; asks which when both).", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.download", app: "project.materials", description: "Download the materials list or the work order as a PDF (on a phone the list on screen; asks which when both).", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.edit_formulas", app: "project.materials", description: "Open Ops configuration to edit every list's formulas (what each new work order gets from its measurements).", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.new_sublist", app: "project.materials", description: "Add a sublist to the list on a phone's screen (the column's own button on a desktop).", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.schedule_job", app: "project.materials", description: "Schedule the job: place its work, equipment and deliveries on the calendar; done once everything is placed.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.closeout", app: "project.materials", description: "Open the project closeout (checks, then finalize every work order to be paid). Replaced by the closeout flow once it exists.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.settings", app: "project.materials", description: "Open Operations settings (shown when the person may open at least one of its sections).", bundle: "libraries/apps/materials/project.js" },
  // financials.header.end and project.financials.header.end (libraries/apps/finance/app.js): the same four in both.
  { id: "financials.attention", app: "portal.financials", description: "Open the list of what needs a person: overdue invoices, bills due, receipts to review; its badge is how many there are.", bundle: "libraries/apps/finance/app.js" },
  { id: "financials.new", app: "portal.financials", description: "Open the New menu: payment, invoice, statement, bill, expense, receipt (those the person may add).", bundle: "libraries/apps/finance/app.js" },
  { id: "financials.export", app: "portal.financials", description: "Export the list on screen or open a financial report.", bundle: "libraries/apps/finance/app.js" },
  { id: "financials.settings", app: "portal.financials", description: "Open the Financials settings.", bundle: "libraries/apps/finance/app.js" },
  // communications.header.end and comms.conversation.header.end (libraries/apps/comms/kit.js, GP-745).
  { id: "comms.new_message", app: "portal.chat", description: "Start a new message or call: input { channel: email | sms | call }. Shown for the channels this person has.", bundle: "libraries/apps/comms/kit.js" },
  { id: "comms.app_settings", app: "portal.chat", description: "Open Communications' settings (my phone, numbers, texts, templates, call lists, layout).", bundle: "libraries/apps/chat/app.js" },
  { id: "comms.call_back", app: "portal.chat", description: "Call the person this conversation is with.", bundle: "libraries/apps/comms/kit.js" },
  { id: "comms.workflow", app: "portal.chat", description: "Change the open conversation: input { action: assign | unassign | resolve | reopen | snooze | unsnooze }.", bundle: "libraries/apps/comms/kit.js" },
  { id: "comms.open_project", app: "portal.chat", description: "Open the project this conversation is about.", bundle: "libraries/apps/comms/kit.js" },
  { id: "comms.settings", app: "project.comms", description: "Open the project's communication settings.", bundle: "libraries/apps/comms/project.js" },
  { id: "checklists.settings", app: "project.checklists", description: "Open checklist settings (shown to those who manage checklist defaults).", bundle: "libraries/apps/checklists/app.js" },
  { id: "checklists.new", app: "project.checklists", description: "Start a new, blank checklist on this project.", bundle: "libraries/apps/checklists/app.js" },
  { id: "checklists.new_audio", app: "project.checklists", description: "Start a new checklist by dictating it.", bundle: "libraries/apps/checklists/app.js" },
  { id: "checklists.send", app: "project.checklists", description: "Send the checklist on a phone's screen: a menu of the crew app (when there is someone to send it to), email and the phone's share sheet (GP-459).", bundle: "libraries/apps/checklists/app.js" },
  { id: "checklists.download", app: "project.checklists", description: "Download the checklist on a phone's screen as a PDF (its document, GP-459).", bundle: "libraries/apps/checklists/app.js" },
  { id: "contacts.import", app: "portal.contacts", description: "Open the contacts import.", bundle: "libraries/apps/contacts/app.js" },
  { id: "contacts.new", app: "portal.contacts", description: "Open a blank contact; it is created on its first save.", bundle: "libraries/apps/contacts/app.js" },
  // crm.view.header (libraries/apps/crm/app.js, GP-718).
  { id: "crm.new_contact", app: "portal.crm", description: "Open a blank contact (the contact window, as My Contacts' New contact); it is created on its first save and a view of contacts shows it.", bundle: "libraries/apps/crm/app.js" },
  // comms.lists.toolbar (libraries/apps/comms/workspace.js, GP-749): they act on the call list on screen.
  { id: "comms.list_start", app: "portal.chat", description: "Start calling the people in the call list on screen, in the chosen dialing mode (Next once one has been called, Pause while it dials by itself).", bundle: "libraries/apps/comms/workspace.js" },
  { id: "comms.list_mode", app: "portal.chat", description: "Choose how a call list is dialed: one by one, automatically or several at once (shown when FirstMate calling is on and set up).", bundle: "libraries/apps/comms/workspace.js" },
  { id: "comms.list_add_person", app: "portal.chat", description: "Add a person to the call list on screen.", bundle: "libraries/apps/comms/workspace.js" },
  { id: "comms.list_edit", app: "portal.chat", description: "Change the call list's name, departments, people and rules, or delete it (shown to people who manage call lists).", bundle: "libraries/apps/comms/workspace.js" },
  // payroll.header.end (libraries/apps/payroll/app.js, GP-743).
  { id: "payroll.attention", app: "portal.payroll", description: "Open the list of what needs a person before people are paid; its badge is how many there are.", bundle: "libraries/apps/payroll/app.js" },
  { id: "payroll.export", app: "portal.payroll", description: "Export what Payroll shows: Gusto, QuickBooks, CSV, PDF and the organization's own reports.", bundle: "libraries/apps/payroll/app.js" },
  { id: "payroll.settings", app: "portal.payroll", description: "Open Payroll settings (pay schedules, pay plans and pay rules) in their window.", bundle: "libraries/apps/payroll/app.js" },
  // The photo gallery (libraries/view-kinds/photo-gallery.js) and the Photos view's selection bar (photos.js).
  { id: "photos.gallery_upload", app: "project.photos", description: "Upload to the gallery (shown when its host offers an upload).", bundle: "libraries/view-kinds/photo-gallery.js" },
  { id: "photos.gallery_toolbar_action", app: "project.photos", description: "One of the gallery host's own toolbar actions (Docs' Shown, New, Folder): the item is the host's action.", bundle: "libraries/view-kinds/photo-gallery.js" },
  { id: "photos.gallery_restore", app: "project.photos", description: "Restore the selected media from Trash.", bundle: "libraries/view-kinds/photos.js" },
  { id: "photos.gallery_delete", app: "project.photos", description: "Move the selected media to Trash (shown when the host allows deleting).", bundle: "libraries/view-kinds/photos.js" },
  { id: "photos.gallery_delete_forever", app: "project.photos", description: "Delete the selected media from Trash for good.", bundle: "libraries/view-kinds/photos.js" },
  { id: "photos.gallery_selection_action", app: "project.photos", description: "One of the gallery host's own actions on the selected media (Move, Move to trash, Pin to top, Share to Portal): the item is the host's action.", bundle: "libraries/view-kinds/photos.js" },
  // Wave 1c: the document viewer's rail (libraries/doc-viewer/firstmate-doc-viewer.js).
  // documents.studio.list (libraries/apps/documents/studio.js): they act on the list on screen.
  { id: "documents.studio_search", app: "documents.studio", description: "Filter the Templates list as you type, by name, type and tag.", bundle: "libraries/apps/documents/studio.js" },
  { id: "documents.studio_shown", app: "documents.studio", description: "Choose what the Templates list shows: types, tags, archived (its state is what is shown).", bundle: "libraries/apps/documents/studio.js" },
  { id: "documents.studio_activity", app: "documents.studio", description: "Open what presentations did when they were shown: which slides hold people, what is opened and chosen, who signs (shown on Presentations).", bundle: "libraries/apps/documents/studio.js" },
  { id: "documents.viewer_edit", app: "portal.documents", description: "Open the document in its editor (Open, for a document that can no longer change).", bundle: "libraries/doc-viewer/firstmate-doc-viewer.js" },
  { id: "documents.viewer_send", app: "portal.documents", description: "Send the document (its Send wizard).", bundle: "libraries/doc-viewer/firstmate-doc-viewer.js" },
  { id: "documents.viewer_pdf", app: "portal.documents", description: "Download the document as a PDF.", bundle: "libraries/doc-viewer/firstmate-doc-viewer.js" },
  { id: "documents.viewer_project", app: "portal.documents", description: "Open the document's project at its Docs tab.", bundle: "libraries/doc-viewer/firstmate-doc-viewer.js" },
  { id: "documents.viewer_void", app: "portal.documents", description: "Void the document.", bundle: "libraries/doc-viewer/firstmate-doc-viewer.js" },
  { id: "documents.viewer_host_action", app: "portal.documents", description: "One of the viewer host's own actions (Invoices' invoice actions): the item is the host's action.", bundle: "libraries/doc-viewer/firstmate-doc-viewer.js" },
  // Any slot (a "View dispo" button): input { flow_id } or { run_id }; the visit, project and contact come from the slot's context.
  { id: "flows.run_view", app: "platform", injectable: true, description: "Show a finished flow run read-only (who, when, the outcome and every answer): input { run_id }, or { flow_id } for the latest finished run of that flow about the slot's visit, project or contact (flows.md \"Reading a run back\").", bundle: "libraries/app-runtime/app-slots.js" }
]);

export const SLOT_CONTROLS: readonly SlotCodeDeclaration[] = Object.freeze([
  { id: "platform.adopted", app: "platform", description: "A part of a row an app's template drew that is not a button (a separator, a hidden file input, a group of toggles), drawn as it was (AppSlots.adopt).", bundle: "libraries/app-runtime/app-slots.js" },
  { id: "materials.icon_toggles", app: "project.materials", description: "Operations' units toggle (measured or order), drawn and bound by the app; with Regenerate beside it when the defaults have no regenerate item.", bundle: "libraries/apps/materials/project.js" },
  // The gallery's parts that are not plain buttons.
  { id: "photos.gallery_part", app: "project.photos", description: "A part of the shared media gallery's toolbar or selection dock that is not a plain button (the search, the size, the filter, the count, separators and menus), drawn by the gallery.", bundle: "libraries/view-kinds/photos.js" },
  { id: "projects.selection_part", app: "portal.viewer", description: "A part of My Projects' selection dock: the count with Select all and Clear, the separator, and the list actions for the checked projects (drawn by the list actions library).", bundle: "libraries/apps/projects/selection.js" },
  { id: "documents.viewer_part", app: "portal.documents", description: "A part of the document viewer's rail that is not a plain button (a group's heading, a host action that is a link), drawn as before.", bundle: "libraries/doc-viewer/firstmate-doc-viewer.js" }
]);

export const SLOT_SOURCES: readonly SlotCodeDeclaration[] = Object.freeze([
  { id: "materials.work_order_actions", app: "project.materials", description: "The project work order document's actions as items: Generate, or Open, Download and Update.", bundle: "libraries/apps/materials/project.js" },
  // Wave 1c: the gallery host's own actions, passed in the gallery's slot context as data.
  { id: "photos.gallery.toolbar_actions", app: "project.photos", description: "The gallery host's own header tools (Docs: Shown, New or Folder) as items, between Tags and Upload.", bundle: "libraries/view-kinds/photo-gallery.js" },
  { id: "photos.gallery.selection_actions", app: "project.photos", description: "The gallery host's own actions on the selected media as items of the dock's host group; the ones marked `last` are first into the bar's menu.", bundle: "libraries/view-kinds/photos.js" },
  { id: "documents.viewer.host_actions", app: "portal.documents", description: "The document viewer host's own actions (Invoices': payments, send, void...) as items of the rail's host group (above the Document group).", bundle: "libraries/doc-viewer/firstmate-doc-viewer.js" }
]);

const byId = (list: readonly SlotCodeDeclaration[]) => new Map(list.map((entry) => [entry.id, entry]));
const handlers = byId(SLOT_HANDLERS), controls = byId(SLOT_CONTROLS), sources = byId(SLOT_SOURCES);
export const slotHandler = (id: string) => handlers.get(id) || null;
export const slotControl = (id: string) => controls.get(id) || null;
export const slotSource = (id: string) => sources.get(id) || null;
