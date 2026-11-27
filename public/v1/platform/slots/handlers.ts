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
  { id: "materials.reserve_equipment", app: "project.materials", description: "Reserve the project's equipment.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.order_materials", app: "project.materials", description: "Order every material list, each from its own supplier.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.schedule_job", app: "project.materials", description: "Schedule the job: place its work, equipment and deliveries on the calendar; done once everything is placed.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.closeout", app: "project.materials", description: "Open the project closeout (checks, then finalize every work order to be paid). Replaced by the closeout flow once it exists.", bundle: "libraries/apps/materials/project.js" },
  { id: "materials.settings", app: "project.materials", description: "Open Operations settings (shown when the person may open at least one of its sections).", bundle: "libraries/apps/materials/project.js" },
  // project.money.header.end (libraries/apps/money/project.js): each draws today's button (adopted) and does what its click did.
  { id: "money.take_payment", app: "project.money", description: "Take a payment now (or start the payments setup from its Setup alert).", bundle: "libraries/apps/money/project.js" },
  { id: "money.upload_receipts", app: "project.money", description: "Choose receipts or bills to upload; totals are read for you.", bundle: "libraries/apps/money/project.js" },
  { id: "money.invoice", app: "project.money", description: "Generate an invoice for scheduled payments or custom items.", bundle: "libraries/apps/money/project.js" },
  { id: "money.reports", app: "project.money", description: "Open the project's financial reports.", bundle: "libraries/apps/money/project.js" },
  { id: "money.add_menu", app: "project.money", description: "Open the phone's New menu (payments, expenses, receipts, invoices).", bundle: "libraries/apps/money/project.js" },
  { id: "money.settings", app: "project.money", description: "Open the project's financial settings.", bundle: "libraries/apps/money/project.js" },
  { id: "comms.settings", app: "project.comms", description: "Open the project's communication settings.", bundle: "libraries/apps/comms/project.js" },
  { id: "checklists.settings", app: "project.checklists", description: "Open checklist settings (shown to those who manage checklist defaults).", bundle: "libraries/apps/checklists/app.js" },
  { id: "checklists.new", app: "project.checklists", description: "Start a new, blank checklist on this project.", bundle: "libraries/apps/checklists/app.js" },
  { id: "checklists.new_audio", app: "project.checklists", description: "Start a new checklist by dictating it.", bundle: "libraries/apps/checklists/app.js" },
  { id: "contacts.import", app: "portal.contacts", description: "Open the contacts import.", bundle: "libraries/apps/contacts/app.js" },
  { id: "contacts.new", app: "portal.contacts", description: "Open a blank contact; it is created on its first save.", bundle: "libraries/apps/contacts/app.js" }
]);

export const SLOT_CONTROLS: readonly SlotCodeDeclaration[] = Object.freeze([
  { id: "platform.adopted", app: "platform", description: "A part of a row an app's template drew that is not a button (a separator, a hidden file input, a group of toggles), drawn as it was (AppSlots.adopt).", bundle: "libraries/app-runtime/app-slots.js" },
  { id: "materials.icon_toggles", app: "project.materials", description: "Operations' units (measured or order) and Regenerate toggles, drawn and bound by the app.", bundle: "libraries/apps/materials/project.js" }
]);

export const SLOT_SOURCES: readonly SlotCodeDeclaration[] = Object.freeze([
  { id: "materials.work_order_actions", app: "project.materials", description: "The project work order document's actions as items: Generate, or Open, Download and Update.", bundle: "libraries/apps/materials/project.js" }
]);

const byId = (list: readonly SlotCodeDeclaration[]) => new Map(list.map((entry) => [entry.id, entry]));
const handlers = byId(SLOT_HANDLERS), controls = byId(SLOT_CONTROLS), sources = byId(SLOT_SOURCES);
export const slotHandler = (id: string) => handlers.get(id) || null;
export const slotControl = (id: string) => controls.get(id) || null;
export const slotSource = (id: string) => sources.get(id) || null;
