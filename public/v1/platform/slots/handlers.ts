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
  { id: "projects.manage_view", app: "portal.viewer", description: "Open or close My Projects' Manage view panel (columns, order, stage filter, sharing).", bundle: "libraries/apps/projects/viewer.js" }
]);

export const SLOT_CONTROLS: readonly SlotCodeDeclaration[] = Object.freeze([]);

export const SLOT_SOURCES: readonly SlotCodeDeclaration[] = Object.freeze([]);

const byId = (list: readonly SlotCodeDeclaration[]) => new Map(list.map((entry) => [entry.id, entry]));
const handlers = byId(SLOT_HANDLERS), controls = byId(SLOT_CONTROLS), sources = byId(SLOT_SOURCES);
export const slotHandler = (id: string) => handlers.get(id) || null;
export const slotControl = (id: string) => controls.get(id) || null;
export const slotSource = (id: string) => sources.get(id) || null;
