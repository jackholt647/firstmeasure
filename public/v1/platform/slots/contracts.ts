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

export const ITEM_KINDS = ["button", "segmented", "menu", "search", "control"] as const;
export type ItemKind = typeof ITEM_KINDS[number];
export const EMPHASES = ["default", "primary", "quiet"] as const;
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
  z.object({ type: z.literal("menu") }).strict()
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

type SlotItemShape = {
  id: string; kind: ItemKind; label: LanguageRef | string; short?: LanguageRef | string; icon?: string;
  tooltip?: LanguageRef | string; group?: string; emphasis?: Emphasis; priority?: number; when?: Record<string, unknown>;
  devices?: string[]; action?: SlotAction; options?: SegmentOption[]; items?: SlotItemShape[]; control?: string;
  handler_state?: string; subview?: string;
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
  subview: z.string().regex(/^[a-z][a-z0-9_.-]*:[a-z0-9_-]+$/).optional()
};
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

/** What an overlay may change about an item: label, icon, tooltip, emphasis, place and visibility. Never colours. */
export const itemChangeSchema = z.object({
  hidden: z.boolean().optional(),
  priority: z.number().int().min(0).max(SETTINGS_PRIORITY).optional(),
  group: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(),
  label: plainText(LABEL_MAX).optional(),
  short: plainText(LABEL_MAX).optional(),
  icon: z.string().regex(ICON).optional(),
  tooltip: plainText(TOOLTIP_MAX).optional(),
  emphasis: z.enum(EMPHASES).optional(),
  when: conditions.optional()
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
  };
};

export const SLOT_STYLE_IDS = ["app_header", "section_toolbar", "top_bar", "left_column", "tab_strip", "menu"] as const;
export type SlotStyleId = typeof SLOT_STYLE_IDS[number];
export type SlotStyle = {
  id: SlotStyleId;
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
