import type { SlotStyle, SlotStyleId, SlotGroup, SlotLook, SlotFill, ItemKind } from "./contracts.js";

/**
 * Slot styles: how each kind of slot looks and gives way (docs/architecture/slots.md, "Slot style"). An item never
 * carries size, shape or colour; the style does. The list and every measurement come from the two inventories
 * (docs/research/flows-slots-20261127/slots-inventory-apps.md sections 2-3, slots-inventory-shell.md "Slot styles" and
 * "Measured on dev"). A variant is a named set of look parameters inside a style.
 *
 * The browser (`libraries/app-runtime/app-slots.js`) draws a look through CSS custom properties on the slot
 * (`--fm-slot-h`, `--fm-slot-r`...), in zero-specificity rules, so a migrated slot's legacy classes still win until
 * its look is converged into the style in a separate, visible change.
 */
const group = (id: string, overlay_add = true): SlotGroup => ({ id, overlay_add });
const SETTINGS = { id: "settings", overlay_add: false } satisfies SlotGroup;

const PRIMARY = "var(--primary,#d93025)";
const ON_PRIMARY = "var(--on-primary,#fff)";
const READABLE = "var(--primary-readable,var(--primary,#d93025))";
const TINT = "color-mix(in srgb,var(--primary,#d93025) 10%,#fff)";
const BORDER = "#d0d5dd";
const MUTED = "#667085";
const fill = (bg: string, fg: string, border: string): SlotFill => ({ bg, fg, border });
/** The platform's fills: outlined white default, filled primary, transparent quiet, red danger, tinted active, green done. */
const FILLS: SlotLook["fills"] = {
  default: fill("var(--panel,#fff)", "var(--muted,#5f6368)", "var(--border,#dadce0)"),
  primary: fill(PRIMARY, ON_PRIMARY, PRIMARY),
  quiet: fill("transparent", MUTED, "transparent"),
  danger: fill("var(--panel,#fff)", "#b42318", "#fda29b"),
  active: fill(TINT, READABLE, BORDER),
  done: fill("#ecfdf3", "#079455", "#abefc6")
};
const look = (values: Partial<SlotLook>): SlotLook => ({
  height: 34, radius: 8, font_size: 12, font_weight: 600, padding_x: 11, border_width: 1, fills: FILLS,
  label: "both", icon_size: 13, gap: 8, divider: false, badge: "count", phone: "same", ...values
});
const BUTTONS: ItemKind[] = ["button", "menu", "popover", "toggle"];
const ALL_KINDS: ItemKind[] = ["button", "segmented", "menu", "search", "popover", "filter", "select", "date_range", "toggle", "status", "control"];

export const SLOT_STYLES: Readonly<Record<SlotStyleId, SlotStyle>> = Object.freeze({
  // ---- open styles: organizations add, hide, reorder, restyle ------------------------------------------------------
  /** AppChrome headers, `data-app-header` app heads, project-window tab headers (P30, P34, P37, P39, P42-P44).
   *  Buttons 34 px, radius 8, 12px/600, outlined white, one filled primary; segmented views 36-38 px. */
  app_header: {
    id: "app_header",
    look: look({ overflow_below: 820, phone: "plus_menu" }),
    variants: {
      /** The project window's Money header (P37): `.mn-btn` 38 / r10 12px/800, small 32 / r9, 44 / r12 on a phone. */
      money: { height: 38, radius: 10, font_weight: 800, padding_x: 13, overflow_below: 1100 },
      /** The project window's tab headers (P42-P44): 36 / r10, 12px/800. */
      tab_header: { height: 36, radius: 10, font_weight: 800 }
    },
    groups: [group("identity", false), group("views"), group("filters"), group("actions"), SETTINGS],
    side_groups: { start: [group("identity", false)], end: [group("views"), group("filters"), group("actions"), SETTINGS] },
    accepts: ALL_KINDS,
    item_defaults: { button: { size: "m", shape: "pill", label: "both" }, segmented: { size: "m", shape: "pill", label: "both" }, menu: { size: "m", shape: "pill", label: "both" } },
    overflow: "more_menu"
  },
  /** Settings pane heads, card heads, the CRM view header, Operations' workspace header and list heads (P24-P29).
   *  Operations buttons are 24-30 px, radius 6-8, 11px/800; icon toggles 30x26; done green. */
  section_toolbar: {
    id: "section_toolbar",
    look: look({ height: 30, radius: 8, font_size: 11, font_weight: 800, padding_x: 9, phone: "scroll" }),
    variants: {
      /** List and column heads, rail viewers: 20-30 px icon buttons, ⋮ overflow keeping a 96 px title. */
      compact: { height: 26, radius: 6, font_size: 11, padding_x: 6, label: "icon", gap: 4 }
    },
    groups: [group("filters"), group("actions"), SETTINGS],
    side_groups: { start: [group("filters"), group("actions")], end: [group("actions"), SETTINGS] },
    accepts: ALL_KINDS,
    item_defaults: { button: { size: "s", shape: "pill", label: "both" }, menu: { size: "s", shape: "pill", label: "both" } },
    overflow: "more_menu"
  },
  /** Users and pay-sheet lists, CRM, Inbox chips, History, Earnings, Timesheets, Financials, price book search: search
   *  that grows, chips with counts (24-25 px pills, 11px), selects, a date range, a trailing Display popover. */
  filter_bar: {
    id: "filter_bar",
    look: look({ height: 34, radius: 999, font_size: 11, font_weight: 700, padding_x: 10, gap: 6, badge: "pill", phone: "sheet" }),
    groups: [group("search"), group("filters"), group("display"), group("actions")],
    accepts: ["search", "filter", "select", "date_range", "toggle", "popover", "button", "status"],
    item_defaults: { button: { size: "s", shape: "pill", label: "both" } },
    overflow: "scroll"
  },
  /** `#platformTopbar` (S14-S18, S22): 34x34 circles, 1px rgba(0,0,0,.10), gap 12, 17 px primary count badge. */
  top_bar: {
    id: "top_bar",
    look: look({ height: 34, radius: 999, font_size: 17, padding_x: 0, label: "icon", icon_size: 15, gap: 12, fills: { ...FILLS, default: fill("transparent", "#5f6368", "rgba(0,0,0,.10)") }, phone: "sheet" }),
    variants: {
      /** Project trays, the left column's launcher row, the assistant header: 28-32 px squares, radius 5-9, no
       *  border, a live dot or count; selected `--primary-light`. */
      icon_row: { height: 30, radius: 6, border_width: 0, gap: 2, divider: true, badge: "dot" }
    },
    groups: [group("search"), group("work"), group("inbox"), group("tools"), group("account", false)],
    accepts: ["button", "menu", "search", "popover", "toggle", "status", "control"],
    item_defaults: { button: { size: "m", shape: "square", label: "icon" } },
    overflow: "more_menu"
  },
  /** Left column and pins (S5): rows 32 / r10 13px/950 (pins 28 / r8), quiet, active primary text. Thin: icons with
   *  tooltips; never More. */
  left_column: {
    id: "left_column",
    look: look({ height: 32, radius: 10, font_size: 13, font_weight: 900, padding_x: 10, border_width: 0, label: "full", gap: 2, phone: "sheet" }),
    groups: [group("home", false), group("apps"), group("todo"), group("channels"), group("ai", false)],
    accepts: ["button", "control"],
    item_defaults: { button: { size: "m", shape: "row", label: "both" } },
    overflow: "none",
    fills_row: true
  },
  /** AppChrome.tabStrip (FM-550), project and contact window tabs, settings, People, Billing, CRM settings sub-tabs.
   *  The default look is the desktop segmented strip (38 px, radius 10 at the ends, 12px/900, 10% primary tint);
   *  the strip gives way full labels, short labels, icons, scroll; under 600 px of its own width it stacks. */
  tab_strip: {
    id: "tab_strip",
    look: look({ height: 38, radius: 10, font_weight: 900, padding_x: 12, divider: true, overflow_below: 600, phone: "same" }),
    variants: {
      segmented: {},
      /** Settings sub-tabs: a grey track, the selected tab white and raised (36 px pill). */
      pill_track: { height: 36, radius: 999, font_weight: 800, divider: false },
      /** `.app-tabs`: quiet 7 px pills with a 9% tint. */
      pills: { height: 30, radius: 7, border_width: 0, divider: false },
      /** The contact and project windows: 32 px, inset 3 px `--primary` underline, 11px/800. */
      underline: { height: 32, radius: 0, font_size: 11, font_weight: 800, border_width: 0 },
      /** CRM and Settings' left list: full-width rows. */
      rail: { height: 36, radius: 10, font_size: 10, label: "stacked", border_width: 0, divider: false }
    },
    groups: [group("tabs"), SETTINGS],
    accepts: ["button"],
    item_defaults: { button: { size: "m", shape: "tab", label: "both" } },
    overflow: "compact",
    fills_row: true
  },
  /** The New menu, ⋯ menus, the top bar More sheet: panel r10-14, rows 38 / r8-10 12px/950, hover primary 7%, danger
   *  red after a separator. Scrolls; a bottom sheet on a phone. */
  menu: {
    id: "menu",
    look: look({ height: 38, radius: 10, font_weight: 900, padding_x: 10, border_width: 0, label: "full", gap: 2, phone: "sheet" }),
    groups: [group("primary"), group("items"), group("danger")],
    accepts: ["button", "menu"],
    item_defaults: { button: { size: "m", shape: "row", label: "full" }, menu: { size: "m", shape: "row", label: "full" } },
    overflow: "scroll"
  },
  /** CRM bulk actions, Feed selection bar, gallery dock (P31, C14, C23): a floating bar, 34 / r9, primary and
   *  transparent icons, a count, More, danger last; a bottom dock with the icon over the label on a phone. */
  selection_dock: {
    id: "selection_dock",
    look: look({ height: 34, radius: 9, font_weight: 800, phone: "footer" }),
    groups: [group("status", false), group("actions"), group("danger")],
    accepts: ["button", "menu", "status", "control"],
    item_defaults: { button: { size: "m", shape: "pill", label: "both" } },
    overflow: "more_menu"
  },
  /** Invoice detail, CRM drawer, contact Call/Text/Email, receipts, partners: equal-width buttons, one primary,
   *  2-3 per row, sticky in sheets. */
  detail_actions: {
    id: "detail_actions",
    look: look({ height: 38, radius: 10, font_weight: 800, overflow_below: 420 }),
    variants: {
      /** The document viewer rail and Settings' category nav: full-width rows 38 / r10, left aligned. */
      column: { label: "full", font_weight: 850 }
    },
    groups: [group("primary"), group("actions"), group("danger")],
    accepts: ["button", "menu", "popover", "status"],
    item_defaults: { button: { size: "m", shape: "pill", label: "both" } },
    overflow: "stack"
  },
  /** Phone bottom bars of project and contact trays (P17, C6, C8): 52-62 px, equal columns, a 48x26 icon pill over a
   *  10.5px/600 label, an optional 54 px primary circle in the centre. */
  footer_bar: {
    id: "footer_bar",
    look: look({ height: 56, radius: 999, font_size: 10.5, padding_x: 0, border_width: 0, label: "stacked", icon_size: 16, gap: 0 }),
    groups: [group("items"), group("center", false)],
    accepts: ["button", "toggle", "popover"],
    item_defaults: { button: { size: "l", shape: "square", label: "both" } },
    overflow: "none",
    max_items: 6,
    fills_row: true
  },
  /** One primary call to action: the New button, "Take photos", "+ New Project", Scheduling's phone "+": a 46 px pill
   *  14px/950 with the primary's shadow; full width on a phone. */
  cta: {
    id: "cta",
    look: look({ height: 46, radius: 999, font_size: 14, font_weight: 900, padding_x: 18, label: "full", phone: "same" }),
    groups: [group("primary")],
    accepts: ["button", "menu"],
    item_defaults: { button: { size: "l", shape: "pill", label: "full" } },
    overflow: "none",
    max_items: 1
  },

  // ---- locked styles: built-in items are restyle-only; added items only where a group allows -----------------------
  /** Document, visual, presentation, web, flow, form and app editors: ~48-56 px, back + title + status, mode switch,
   *  history / preview / publish (primary far right); organizations add items only into its overflow menu. */
  editor_toolbar: {
    id: "editor_toolbar",
    locked: true,
    look: look({ height: 32, radius: 8, font_weight: 700 }),
    groups: [group("start", false), group("modes", false), group("actions", false), group("overflow"), group("publish", false)],
    accepts: ALL_KINDS,
    item_defaults: { button: { size: "m", shape: "pill", label: "both" } },
    overflow: "more_menu"
  },
  /** Contact window, entity modals, drawers: title left, icon buttons right, close always last (`pinned: last`). */
  window_header: {
    id: "window_header",
    locked: true,
    look: look({ height: 30, radius: 6, label: "icon", border_width: 0, gap: 4 }),
    groups: [group("title", false), group("actions", false), group("close", false)],
    accepts: ["button", "menu", "toggle", "status", "control"],
    item_defaults: { button: { size: "s", shape: "square", label: "icon" } },
    overflow: "none"
  },
  /** Every dialog's decisions, converging on the PlatformUI look: right aligned, gap 8, r12 12px/1000, primary
   *  filled last, danger `#b42318` on the left. */
  dialog_footer: {
    id: "dialog_footer",
    locked: true,
    look: look({ height: 38, radius: 12, font_weight: 900, padding_x: 14 }),
    groups: [group("danger", false), group("secondary", false), group("primary", false)],
    accepts: ["button", "status"],
    item_defaults: { button: { size: "m", shape: "pill", label: "full" } },
    overflow: "stack"
  }
});

export function slotStyle(id: SlotStyleId): SlotStyle {
  return SLOT_STYLES[id];
}

/** A style's look with a variant applied (an unknown variant is the style's own look). */
export function slotLook(id: SlotStyleId, variant?: string): SlotLook {
  const style = SLOT_STYLES[id];
  return { ...style.look, ...(variant ? style.variants?.[variant] || {} : {}) };
}
