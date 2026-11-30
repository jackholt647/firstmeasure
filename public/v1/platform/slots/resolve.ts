import { evaluateConditions } from "../../work/conditions.js";

/**
 * `resolveSlot`: one pure function, the same on the server (edit mode preview, agents, tests) and in the browser
 * (`libraries/app-runtime/slot-resolve.js` is generated from this file by `scripts/build-browser-conditions.ts`; a
 * test fails when it drifts). Keep it free of imports other than the condition contract and of Node or DOM APIs.
 *
 * Order of layers (docs/architecture/slots.md, docs/architecture/edit-mode.md): defaults, then each source's items,
 * then the library overlay, the organization's overlay and, in edit mode, the draft. Then items hidden, on another
 * device, or whose `when` is false drop out; the rest are ordered by the slot's group order, then priority, then the
 * order they arrived in (stable).
 */

type Json = Record<string, unknown>;
export type ResolveGroup = { id: string; overlay_add?: boolean };
export type ResolveSlotInput = {
  /** `locked`: a locked style, whose built-in items are restyle-only. `max_items`: the style draws no more. */
  slot: { id: string; groups: ResolveGroup[]; accepts?: string[]; locked?: boolean; max_items?: number };
  defaults?: Json[] | null;
  /** Each declared source's items, in the order the declaration lists the sources. */
  sources?: Json[][];
  library?: Json | null;
  overlay?: Json | null;
  draft?: Json | null;
  context?: Json;
  /** The app-experience device type id; items whose `devices` exclude it drop out. */
  device?: string;
  /** Edit mode: keep hidden items (marked `hidden: true`) so they can be shown again. */
  includeHidden?: boolean;
  /** Keep segmented options whose `when` is false, marked `hidden: true` (a migrated slot whose markup kept them). */
  keepHiddenOptions?: boolean;
};
export type ResolvedSlotItem = Json & {
  id: string; kind: string; group: string; priority: number;
  origin: "library" | "organization" | "code"; draft?: boolean; hidden?: boolean; changed?: string[];
};
export type ResolvedSlot = { items: ResolvedSlotItem[]; stale: string[] };

export const SETTINGS_GROUP = "settings";
export const SETTINGS_PRIORITY = 1000;
const ADDED_PRIORITY = 900;
const UNSET_PRIORITY = 500;
const CHANGE_FIELDS = ["hidden", "priority", "group", "label", "short", "icon", "tooltip", "emphasis", "when", "presentation"];
/** What an overlay may change about a locked item: how it reads, never whether or where it shows. */
const LOCKED_FIELDS = ["label", "short", "icon", "tooltip", "emphasis"];
/** `pinned: first` items lead the slot, `pinned: last` items close it, and the settings group comes after both. */
const PIN_RANK: Record<string, number> = { first: 0, last: 2 };

const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const list = (value: unknown): Json[] => Array.isArray(value) ? value.filter(isObject) : [];
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function addedGroup(groups: ResolveGroup[]) {
  return (groups.find((group) => group.id === "actions" && group.overlay_add !== false)
    || groups.find((group) => group.overlay_add !== false && group.id !== SETTINGS_GROUP)
    || groups[0] || { id: "actions" }).id;
}

/** Applies one overlay layer to the items, in place; returns the ids its changes name that no item has. */
function applyLayer(items: ResolvedSlotItem[], layer: Json | null | undefined, origin: "library" | "organization", draft: boolean, groups: ResolveGroup[], slotLocked: boolean) {
  const stale: string[] = [];
  if (!isObject(layer)) return stale;
  const fallbackGroup = addedGroup(groups);
  for (const added of list(layer.added)) {
    const id = String(added.id || "");
    if (!id || items.some((item) => item.id === id)) { stale.push(id); continue; }
    const item = copy(added) as ResolvedSlotItem;
    item.origin = origin;
    if (draft) item.draft = true;
    // Only code and defaults pin or lock an item.
    delete item.pinned;
    delete item.locked;
    // An added item never joins the settings group or takes Settings' priority: nothing goes right of Settings.
    const group = groups.find((entry) => entry.id === item.group);
    if (!group || group.overlay_add === false || group.id === SETTINGS_GROUP) item.group = fallbackGroup;
    item.priority = typeof item.priority === "number" ? Math.min(item.priority, SETTINGS_PRIORITY - 1) : ADDED_PRIORITY;
    items.push(item);
  }
  const changes = isObject(layer.changes) ? layer.changes : {};
  for (const [id, change] of Object.entries(changes)) {
    const item = items.find((entry) => entry.id === id);
    if (!item || !isObject(change)) { stale.push(id); continue; }
    const isSettings = item.group === SETTINGS_GROUP;
    // A locked item, or a built-in item of a locked style seen by an organization: restyle only.
    const locked = item.locked === true || (slotLocked && origin === "organization" && item.origin !== "organization");
    const changed = new Set(item.changed || []);
    for (const field of CHANGE_FIELDS) {
      if (!(field in change)) continue;
      if (locked && !LOCKED_FIELDS.includes(field)) continue;
      // Settings stays where it is; no other item moves into its group or takes its priority.
      if (field === "group" && (isSettings || change.group === SETTINGS_GROUP || !groups.some((group) => group.id === change.group))) continue;
      if (field === "priority" && (isSettings || typeof change.priority !== "number" || change.priority >= SETTINGS_PRIORITY)) continue;
      (item as Json)[field] = copy(change[field]);
      changed.add(field);
    }
    item.changed = [...changed];
    if (draft && changed.size) item.draft = true;
  }
  return stale;
}

function visible(entry: Json, context: Json, device: string | undefined) {
  if (device && Array.isArray(entry.devices) && entry.devices.length && !entry.devices.includes(device)) return false;
  if (isObject(entry.when) && Object.keys(entry.when).length && !evaluateConditions(entry.when, context, { payloadFallback: false })) return false;
  return true;
}

export function resolveSlot(input: ResolveSlotInput): ResolvedSlot {
  const groups = input.slot.groups.length ? input.slot.groups : [{ id: "actions" }];
  const accepts = input.slot.accepts;
  const context = { ...(input.context || {}), device: input.device || (input.context || {}).device };
  const items: ResolvedSlotItem[] = [];
  for (const item of list(input.defaults)) items.push({ ...copy(item), origin: "library" } as ResolvedSlotItem);
  for (const source of input.sources || []) {
    for (const item of list(source)) if (!items.some((entry) => entry.id === item.id)) items.push({ ...copy(item), origin: "code" } as ResolvedSlotItem);
  }
  const firstGroup = groups.find((group) => group.id !== "identity") || groups[0] || { id: "actions" };
  for (const item of items) {
    if (!groups.some((group) => group.id === item.group)) item.group = firstGroup.id;
    if (typeof item.priority !== "number") item.priority = UNSET_PRIORITY;
  }
  const stale = [
    ...applyLayer(items, input.library, "library", false, groups, !!input.slot.locked),
    ...applyLayer(items, input.overlay, "organization", false, groups, !!input.slot.locked),
    ...applyLayer(items, input.draft, "organization", true, groups, !!input.slot.locked)
  ];
  const order = new Map(groups.map((group, index) => [group.id, index]));
  const arrival = new Map(items.map((item, index) => [item, index]));
  const drawn = items.filter((item) => {
    if (accepts && !accepts.includes(String(item.kind))) return false;
    if (!visible(item, context, input.device)) return false;
    if (item.hidden === true && !input.includeHidden) return false;
    return true;
  }).map((item) => {
    if (Array.isArray(item.options)) {
      item.options = input.keepHiddenOptions
        ? list(item.options).map((option) => (visible(option, context, input.device) ? option : { ...option, hidden: true }))
        : list(item.options).filter((option) => visible(option, context, input.device));
    }
    if (Array.isArray(item.items)) item.items = list(item.items).filter((entry) => visible(entry, context, input.device)).map((entry) => (
      Array.isArray(entry.items) ? { ...entry, items: list(entry.items).filter((child) => visible(child, context, input.device)) } : entry
    ));
    return item;
  }).filter((item) => item.kind !== "segmented" || (Array.isArray(item.options) && item.options.some((option) => option.hidden !== true)));
  const pin = (item: ResolvedSlotItem) => (item.group === SETTINGS_GROUP ? 3 : PIN_RANK[String(item.pinned)] ?? 1);
  drawn.sort((a, b) => (pin(a) - pin(b)) || (order.get(a.group)! - order.get(b.group)!) || (a.priority - b.priority) || (arrival.get(a)! - arrival.get(b)!));
  const max = input.slot.max_items;
  return { items: typeof max === "number" && max > 0 ? drawn.slice(0, max) : drawn, stale: [...new Set(stale.filter(Boolean))] };
}
