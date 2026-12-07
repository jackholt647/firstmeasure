import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

/**
 * Slots: every row of buttons is data (docs/architecture/slots.md). These are the shapes shared by the server
 * (routes, the config library kinds, the store), the browser (served as JSON Schema by the registry route) and the
 * edit mode. A slot is declared in code (registry.ts); its items are data (`slot_defaults`), patched by a library
 * overlay (`slot_overlay`) and one organization's overlay.
 */

export const SLOT_ID = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;
export const ITEM_ID = /^[a-z0-9_.:-]{1,80}$/;
export const ICON = /^fa-[a-z0-9-]{1,40}$/;
export const HANDLER_ID = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_.]*$/;
/** The one reserved priority: the Settings item, last in the `settings` group. */
export const SETTINGS_PRIORITY = 1000;
/** Where an item an organization adds goes when it says nothing: the end of the slot, before Settings. */
export const ADDED_ITEM_PRIORITY = 900;
export const LABEL_MAX = 60;
export const TOOLTIP_MAX = 200;

/**
 * Item kinds (slots.md, "Item kinds"): a button, a segmented group (view switches, segmented tabs), a menu, a search,
 * a popover (a button whose panel the app provides: Manage view, Shown, Display), filter chips with counts, a select,
 * a date range, a toggle, a status (text or badge, never clickable) and a control (a registered renderer).
 */
export const ITEM_KINDS = ["button", "segmented", "menu", "search", "popover", "filter", "select", "date_range", "toggle", "status", "control"] as const;
export type ItemKind = typeof ITEM_KINDS[number];
/** Kinds whose element is code an organization cannot add: a control is a registered renderer. */
export const CODE_ONLY_KINDS: readonly ItemKind[] = ["control"];
/** Kinds that need options (each a SegmentOption). */
export const OPTION_KINDS: readonly ItemKind[] = ["segmented", "filter", "select"];
export const EMPHASES = ["default", "primary", "quiet", "danger"] as const;
export type Emphasis = typeof EMPHASES[number];

/** `{ key: "<catalog>.<key>", fallback }`: defaults name a language key; an organization types plain text. */
export const languageRefSchema = z.object({
  key: z.string().regex(/^[a-z0-9_-]+\.[A-Za-z0-9_.-]+$/),
  fallback: z.string().max(400)
}).strict();
export type LanguageRef = z.infer<typeof languageRefSchema>;
const plainText = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/[<>]/.test(value), "Text has no markup.");
const label = z.union([languageRefSchema, plainText(LABEL_MAX)]);
const tooltip = z.union([languageRefSchema, plainText(TOOLTIP_MAX)]);

/** A condition in the one condition contract (work/conditions.ts); checked by `validateConditions` on save. */
const conditions = z.record(z.unknown());

const templateInput = z.record(z.union([z.string().max(400), z.number(), z.boolean()]));
const routeTarget = z.union([
  z.object({ tab: z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/), params: z.record(z.string().max(200)).optional() }).strict(),
  z.object({ url: z.string().max(2000) }).strict()
]);
export const slotActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("flow"), flow_id: z.string().regex(/^[a-z0-9_:.-]{1,120}$/), surface: z.enum(["modal", "panel"]).optional(), input: templateInput.optional() }).strict(),
  z.object({ type: z.literal("action"), action_id: z.string().regex(/^[a-z][a-z0-9_.]{1,119}$/), input: templateInput.optional(), confirm: tooltip.optional() }).strict(),
  z.object({ type: z.literal("route"), route: routeTarget }).strict(),
  z.object({ type: z.literal("handler"), id: z.string().regex(HANDLER_ID), input: z.record(z.unknown()).optional() }).strict(),
  z.object({ type: z.literal("menu") }).strict(),
  // Reads back a finished run (flows.md "Reading a run back"): `run_id` (templated from the context), or the latest
  // finished run of `flow_id` about the slot's visit, project or contact. Read-only; the server decides who may read it.
  z.object({ type: z.literal("flow_run"), flow_id: z.string().regex(/^[a-z0-9_:.-]{1,120}$/), run_id: z.string().max(400).optional() }).strict()
]);
export type SlotAction = z.infer<typeof slotActionSchema>;

export const segmentOptionSchema = z.object({
  id: z.string().regex(ITEM_ID),
  label,
  short: label.optional(),
  icon: z.string().regex(ICON).optional(),
  when: conditions.optional(),
  subview: z.string().regex(/^[a-z][a-z0-9_.-]*:[a-z0-9_-]+$/).optional()
}).strict();
export type SegmentOption = z.infer<typeof segmentOptionSchema>;

/** How an item shows below a width of its slot (the slot's own width, never the screen). */
export const PRESENTATIONS = ["label", "icon", "overflow", "hidden"] as const;
const presentationRule = z.object({
  below: z.number().int().min(120).max(4000),
  show: z.enum(PRESENTATIONS)
}).strict();
export const presentationSchema = z.array(presentationRule).min(1).max(4);
export const BADGES = ["count", "dot", "pill"] as const;

type SlotItemShape = {
  id: string; kind: ItemKind; label: LanguageRef | string; short?: LanguageRef | string; icon?: string;
  tooltip?: LanguageRef | string; group?: string; emphasis?: Emphasis; priority?: number; when?: Record<string, unknown>;
  devices?: string[]; action?: SlotAction; options?: SegmentOption[]; items?: SlotItemShape[]; control?: string;
  handler_state?: string; subview?: string; pinned?: "first" | "last"; overflow_priority?: number;
  presentation?: { below: number; show: typeof PRESENTATIONS[number] }[]; badge?: typeof BADGES[number];
  busy?: boolean; locked?: boolean; autosave_exempt?: boolean;
};
const itemFields = {
  id: z.string().regex(ITEM_ID),
  kind: z.enum(ITEM_KINDS),
  label,
  short: label.optional(),
  icon: z.string().regex(ICON).optional(),
  tooltip: tooltip.optional(),
  group: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(),
  emphasis: z.enum(EMPHASES).optional(),
  priority: z.number().int().min(0).max(SETTINGS_PRIORITY).optional(),
  when: conditions.optional(),
  devices: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/)).max(10).optional(),
  action: slotActionSchema.optional(),
  options: z.array(segmentOptionSchema).min(1).max(12).optional(),
  control: z.string().regex(HANDLER_ID).optional(),
  handler_state: z.string().regex(HANDLER_ID).optional(),
  subview: z.string().regex(/^[a-z][a-z0-9_.-]*:[a-z0-9_-]+$/).optional(),
  /** Kept first or last in the slot whatever the priorities (a window's close, a primary far right); Settings stays
   *  after a `last` item. Code and defaults only: an overlay cannot pin. */
  pinned: z.enum(["first", "last"]).optional(),
  /** Which items move into More first when the slot runs out of room: lower goes first (default 500). */
  overflow_priority: z.number().int().min(0).max(999).optional(),
  /** Per width of the slot: `[{ below: 640, show: "icon" }]` shows the item icon-only while the slot is under 640 px. */
  presentation: presentationSchema.optional(),
  /** The badge's look; its value comes from the handler's state. */
  badge: z.enum(BADGES).optional(),
  /** Shows busy (`aria-busy`, spinner) while its action runs. */
  busy: z.boolean().optional(),
  /** A built-in item an overlay may only restyle (label, icon, tooltip, emphasis): never hide, move or re-condition. */
  locked: z.boolean().optional(),
  /** Settings autosave leaves this item alone (it used to hide buttons by their label). */
  autosave_exempt: z.boolean().optional()
};
/** Item changes an overlay may make to a `locked` item (and to every built-in item of a locked style). */
export const LOCKED_CHANGE_FIELDS = ["label", "short", "icon", "tooltip", "emphasis"] as const;
const menuEntrySchema = z.object(itemFields).strict();
export const slotItemSchema: z.ZodType<SlotItemShape> = z.object({
  ...itemFields,
  /** A menu's entries: one level of submenu at most. */
  items: z.array(z.object({ ...itemFields, items: z.array(menuEntrySchema).max(30).optional() }).strict()).max(30).optional()
}).strict();
export type SlotItem = z.infer<typeof slotItemSchema>;

/** The `slot_defaults` entry for one slot. */
export const slotDefaultsSchema = z.object({
  slot: z.string().regex(SLOT_ID),
  items: z.array(slotItemSchema).max(60)
}).strict();
export type SlotDefaults = z.infer<typeof slotDefaultsSchema>;

/** What an overlay may change about an item: label, icon, tooltip, emphasis, place (in the row or its More menu) and
 *  visibility. Never colours. */
export const itemChangeSchema = z.object({
  hidden: z.boolean().optional(),
  priority: z.number().int().min(0).max(SETTINGS_PRIORITY).optional(),
  group: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(),
  label: plainText(LABEL_MAX).optional(),
  short: plainText(LABEL_MAX).optional(),
  icon: z.string().regex(ICON).optional(),
  tooltip: plainText(TOOLTIP_MAX).optional(),
  emphasis: z.enum(EMPHASES).optional(),
  when: conditions.optional(),
  /** Per width, as on the item: `[{ below: 4000, show: "overflow" }]` is always in the slot's More (⋯) menu, `[]`
   *  keeps it in the row. */
  presentation: z.array(presentationRule).max(4).optional()
}).strict();
export type ItemChange = z.infer<typeof itemChangeSchema>;

/**
 * A patch, never a copy: a built-in item added later still reaches an organization that moved or hid others. A change
 * naming an item the defaults no longer have is kept and ignored (reported as stale).
 */
export const slotOverlayPatchSchema = z.object({
  added: z.array(slotItemSchema).max(30).default([]),
  changes: z.record(z.string().regex(ITEM_ID), itemChangeSchema).default({})
}).strict();
export type SlotOverlayPatch = z.infer<typeof slotOverlayPatchSchema>;

/** The `slot_overlay` config library entry: the library's own patch, applied before an organization's. */
export const slotLibraryOverlaySchema = slotOverlayPatchSchema.extend({ slot: z.string().regex(SLOT_ID) }).strict();
export type SlotLibraryOverlay = z.infer<typeof slotLibraryOverlaySchema>;

export type StoredSlotOverlay = SlotOverlayPatch & { slot: string; revision: number; updated_by: string; updated_at: string };

export type SlotGroup = { id: string; label?: LanguageRef; overlay_add?: boolean };
export type ContextField = { type: "string" | "number" | "boolean" | "list"; label: LanguageRef };

export type SlotDeclaration = {
  id: string;
  style: SlotStyleId;
  side?: "start" | "end";
  /** The app-experience registry id the slot belongs to. */
  app: string;
  label: LanguageRef;
  context: string[];
  /** Fields `when` and action inputs may read, beyond the common ones. */
  context_fields?: Record<string, ContextField>;
  groups?: SlotGroup[];
  sources?: string[];
  accepts?: ItemKind[];
  overlay?: "organization" | "none";
  /** A variant of the style (`styles.ts`): `money`, `compact`, `icon_row`, `segmented`... */
  variant?: string;
  /** How the slot gives way; overrides the style's (a migrated slot keeps the app's own compact rules: "none"). */
  overflow?: SlotStyle["overflow"];
  /** Migration only (slots.md, "Keeping today's exact look"): the app's classes and wrappers, so its CSS and tests apply. */
  legacy?: {
    container_class?: string;
    item_classes?: Record<string, string>;
    option_classes?: Record<string, string>;
    selected_class?: string;
    /** An element around an item (`{ class, id }`), for markup that wrapped a button with its panel. */
    item_wrappers?: Record<string, { class?: string; id?: string }>;
    /** The label span's class (today's `btn-label`). */
    label_class?: string;
    /** Draw segmented options whose condition is false as `hidden` buttons, as today's markup did (sibling CSS
     *  rules such as `.v-btn+.v-btn` then match exactly as before). */
    keep_hidden_options?: boolean;
    /** Groups whose items the app's markup drew inside one element (a `role="group"` div, a section): each such group
     *  is drawn in its own wrapper, only while it holds an item. Declaration data only: tag, class, role and aria /
     *  data attributes (`groupWrapperProblems`). */
    group_wrappers?: Record<string, GroupWrapper>;
  };
};
export type GroupWrapper = { tag?: "div" | "section" | "span"; class?: string; role?: string; attributes?: Record<string, string> };
/** Problems in a declaration's group wrappers: a known group, a plain tag, a class list, a role, aria / data attributes. */
export function groupWrapperProblems(slotId: string, wrappers: Record<string, GroupWrapper> | undefined, groups: string[]): string[] {
  const problems: string[] = [];
  for (const [group, wrapper] of Object.entries(wrappers || {})) {
    const at = `${slotId}: group wrapper ${group}`;
    if (!groups.includes(group)) problems.push(`${at} names no group of the slot.`);
    if (group === "settings") problems.push(`${at}: the settings group is never wrapped.`);
    const keys = Object.keys(wrapper || {}).filter((key) => !["tag", "class", "role", "attributes"].includes(key));
    if (keys.length) problems.push(`${at}: unknown ${keys.join(", ")}.`);
    if (wrapper.tag !== undefined && !["div", "section", "span"].includes(wrapper.tag)) problems.push(`${at}: tag ${wrapper.tag} is not div, section or span.`);
    if (wrapper.class !== undefined && !/^[A-Za-z0-9_ -]{1,120}$/.test(wrapper.class)) problems.push(`${at}: class is not a class list.`);
    if (wrapper.role !== undefined && !/^[a-z]{1,40}$/.test(wrapper.role)) problems.push(`${at}: role is not a role.`);
    for (const [name, value] of Object.entries(wrapper.attributes || {})) {
      if (!/^(aria-[a-z]+|data-[a-z0-9-]+)$/.test(name)) problems.push(`${at}: attribute ${name} is not an aria or data attribute.`);
      if (typeof value !== "string" || value.length > 200 || /[<>]/.test(value)) problems.push(`${at}: attribute ${name} is not plain text.`);
    }
  }
  return problems;
}

/** Open styles (organizations add, hide, reorder, restyle) then locked ones (slots.md, "Slot style"). */
export const OPEN_SLOT_STYLE_IDS = ["app_header", "section_toolbar", "filter_bar", "top_bar", "left_column", "tab_strip", "menu", "selection_dock", "detail_actions", "footer_bar", "cta"] as const;
export const LOCKED_SLOT_STYLE_IDS = ["editor_toolbar", "window_header", "dialog_footer"] as const;
export const SLOT_STYLE_IDS = [...OPEN_SLOT_STYLE_IDS, ...LOCKED_SLOT_STYLE_IDS] as const;
export type SlotStyleId = typeof SLOT_STYLE_IDS[number];

/** One emphasis's fill: background, text and border colours (platform tokens; never organization data). */
export type SlotFill = { bg: string; fg: string; border: string };
/**
 * A style's look, as parameters (slots.md, "Slot style"): what the browser draws for every item that has no legacy
 * class. Lengths are px. Colours are platform tokens with fallbacks; an organization never sets one.
 */
export type SlotLook = {
  height: number; radius: number; font_size: number; font_weight: number; padding_x: number;
  /** The item's border width (0: none). */
  border_width: number;
  fills: Record<"default" | "primary" | "quiet" | "danger" | "active" | "done", SlotFill>;
  label: "full" | "icon" | "both" | "stacked";
  icon_size: number; gap: number;
  /** A 1px line between items (tab strips, icon rows). */
  divider: boolean;
  badge: typeof BADGES[number];
  /** The slot's own width under which it gives way (labels to icons, then More), when it gives way by threshold
   *  rather than by measuring. */
  overflow_below?: number;
  /** What the slot becomes on a phone: the same row, a sideways scroll, a sheet, a bottom footer, or a "+" menu. */
  phone: "same" | "scroll" | "sheet" | "footer" | "plus_menu";
};
export type SlotStyle = {
  id: SlotStyleId;
  /** Locked: built-in items are restyle-only, and organizations add items only to groups with `overlay_add`. */
  locked?: boolean;
  look: SlotLook;
  /** Named sets of look parameters inside the style (`money`, `compact`, `segmented`, `icon_row`...). */
  variants?: Record<string, Partial<SlotLook>>;
  groups: SlotGroup[];
  /** Groups per side, for styles that have sides (app header, section toolbar). */
  side_groups?: Partial<Record<"start" | "end", SlotGroup[]>>;
  accepts: ItemKind[];
  item_defaults: Partial<Record<ItemKind, { size: "s" | "m" | "l"; shape: "pill" | "square" | "tab" | "row"; label: "full" | "icon" | "both" }>>;
  overflow: "compact" | "more_menu" | "scroll" | "stack" | "none";
  max_items?: number;
  /** The slot is as wide as its row (a size container); content-sized slots measure themselves instead. */
  fills_row?: boolean;
};

export function slotJsonSchemas() {
  return {
    item: zodToJsonSchema(slotItemSchema, "SlotItem"),
    defaults: zodToJsonSchema(slotDefaultsSchema, "SlotDefaults"),
    overlay: zodToJsonSchema(slotOverlayPatchSchema, "SlotOverlay"),
    action: zodToJsonSchema(slotActionSchema, "SlotAction")
  };
}
