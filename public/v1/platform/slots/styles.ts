import type { SlotStyle, SlotStyleId, SlotGroup } from "./contracts.js";

/**
 * Slot styles: how each kind of slot looks and gives way (docs/architecture/slots.md, "Slot style"). An item never
 * carries size, shape or colour; the style does.
 *
 * TODO(slot-inventory): this is the design's starting list. The two inventory sessions (shell and apps) finalize
 * the styles, their groups and how each gives way; only `app_header` is drawn with its own look so far (the browser
 * draws the others with the generic row until their first migration).
 */
const group = (id: string, overlay_add = true): SlotGroup => ({ id, overlay_add });
const SETTINGS = { id: "settings", overlay_add: false } satisfies SlotGroup;

export const SLOT_STYLES: Readonly<Record<SlotStyleId, SlotStyle>> = Object.freeze({
  app_header: {
    id: "app_header",
    groups: [group("identity", false), group("views"), group("actions"), SETTINGS],
    side_groups: { start: [group("identity", false)], end: [group("views"), group("actions"), SETTINGS] },
    accepts: ["button", "segmented", "menu", "search", "control"],
    item_defaults: { button: { size: "m", shape: "pill", label: "both" }, segmented: { size: "m", shape: "pill", label: "both" }, menu: { size: "m", shape: "pill", label: "both" } },
    overflow: "more_menu"
  },
  section_toolbar: {
    id: "section_toolbar",
    groups: [group("filters"), group("actions"), SETTINGS],
    side_groups: { start: [group("filters"), group("actions")], end: [group("actions"), SETTINGS] },
    accepts: ["button", "segmented", "menu", "search", "control"],
    item_defaults: { button: { size: "s", shape: "pill", label: "both" }, menu: { size: "s", shape: "pill", label: "both" } },
    overflow: "more_menu"
  },
  top_bar: {
    id: "top_bar",
    groups: [group("search"), group("work"), group("inbox"), group("tools"), group("account", false)],
    accepts: ["button", "menu", "search", "control"],
    item_defaults: { button: { size: "m", shape: "square", label: "icon" } },
    overflow: "more_menu"
  },
  left_column: {
    id: "left_column",
    groups: [group("home", false), group("apps"), group("todo"), group("channels"), group("ai", false)],
    accepts: ["button", "control"],
    item_defaults: { button: { size: "m", shape: "row", label: "both" } },
    overflow: "none",
    fills_row: true
  },
  tab_strip: {
    id: "tab_strip",
    groups: [group("tabs"), SETTINGS],
    accepts: ["button"],
    item_defaults: { button: { size: "m", shape: "tab", label: "both" } },
    overflow: "compact",
    fills_row: true
  },
  menu: {
    id: "menu",
    groups: [group("primary"), group("items"), group("danger")],
    accepts: ["button", "menu"],
    item_defaults: { button: { size: "m", shape: "row", label: "full" }, menu: { size: "m", shape: "row", label: "full" } },
    overflow: "scroll"
  }
});

export function slotStyle(id: SlotStyleId): SlotStyle {
  return SLOT_STYLES[id];
}
