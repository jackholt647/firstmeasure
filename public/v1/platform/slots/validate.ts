import { validateConditions, isConditionGroup } from "../../work/conditions.js";
import {
  SETTINGS_PRIORITY, ITEM_KINDS, OPTION_KINDS, CODE_ONLY_KINDS, LOCKED_CHANGE_FIELDS, slotItemSchema, slotOverlayPatchSchema,
  type SlotDeclaration, type SlotItem, type SlotOverlayPatch, type SlotAction
} from "./contracts.js";
import { slotAccepts, slotDeclaration, slotGroups, slotLocked } from "./registry.js";
import { SLOT_STYLES } from "./styles.js";
import { slotControl, slotHandler } from "./handlers.js";

/**
 * Save checks for slot items (docs/architecture/slots.md, "An overlay save validates"). In-memory lookups only, so a
 * save costs milliseconds; the one async lookup (an organization's flow) is passed in by the caller.
 */
export type SlotChecks = {
  /** A published action is registered. */
  action?(id: string): boolean;
  /** An app-experience registry id, for `route.tab`. */
  app?(id: string): boolean;
  /** A flow the organization has (overlay) or a flow template (defaults). */
  flow?(id: string): boolean;
  /** A built-in item of this slot is `locked` (from its defaults): an overlay may only restyle it. */
  locked?(itemId: string): boolean;
};

/** Context fields every slot's `when` may read. A slot adds its own with `context_fields`. */
export const COMMON_CONTEXT_FIELDS = ["person.id", "person.role_ids", "person.group_ids", "person.department_ids", "person.branch_ids", "device"];
const COMMON_PREFIXES = ["organization.capabilities.", "app.options."];
const PERMISSION_FIELD = /^(person\.permissions|permissions|access)(\.|$)/;

/** Every field a condition reads, in any of the contract's spellings. */
export function conditionFields(conditions: unknown): string[] {
  if (!conditions || typeof conditions !== "object" || Array.isArray(conditions)) return [];
  const value = conditions as Record<string, unknown>;
  if (isConditionGroup(value)) return ((Array.isArray(value.rules) ? value.rules : value.conditions) as unknown[]).flatMap(conditionFields);
  if (typeof value.field === "string" || typeof value.path === "string") return [String(value.field || value.path)];
  return Object.entries(value).flatMap(([field, expected]) => isConditionGroup(expected) ? conditionFields(expected) : [field]);
}

export function whenProblems(slot: SlotDeclaration, when: unknown, at: string): string[] {
  if (when === undefined) return [];
  const problems = validateConditions(when, at);
  for (const field of conditionFields(when)) {
    if (PERMISSION_FIELD.test(field)) problems.push(`${at}: slot_condition_reads_permission: ${field}. Who sees an item is roles, groups, departments and device, never a permission.`);
    else if (!COMMON_CONTEXT_FIELDS.includes(field) && !COMMON_PREFIXES.some((prefix) => field.startsWith(prefix)) && !(slot.context_fields || {})[field]) {
      problems.push(`${at}: ${field} is not a context field of ${slot.id}.`);
    }
  }
  return problems;
}

function actionProblems(action: SlotAction | undefined, at: string, added: boolean, checks: SlotChecks): string[] {
  if (!action) return [];
  const problems: string[] = [];
  if (action.type === "handler") {
    const handler = slotHandler(action.id);
    if (!handler) problems.push(`${at}: handler ${action.id} is not declared in slots/handlers.ts.`);
    else if (added && !handler.injectable) problems.push(`${at}: handler ${action.id} is not injectable; an added item may not name it.`);
  }
  if (action.type === "action" && checks.action && !checks.action(action.action_id)) problems.push(`${at}: ${action.action_id} is not a published action.`);
  if (action.type === "flow" && checks.flow && !checks.flow(action.flow_id)) problems.push(`${at}: there is no flow ${action.flow_id}.`);
  if (action.type === "flow_run" && checks.flow && !checks.flow(action.flow_id)) problems.push(`${at}: there is no flow ${action.flow_id}.`);
  if (action.type === "route") {
    if ("url" in action.route) {
      const url = action.route.url;
      const sameOrigin = url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\");
      let https = false;
      try { https = new URL(url).protocol === "https:"; } catch { https = false; }
      if (!sameOrigin && !https) problems.push(`${at}: a link is https: or a path on this site.`);
    } else if (checks.app && !checks.app(action.route.tab)) problems.push(`${at}: ${action.route.tab} is not an app.`);
  }
  return problems;
}

/** Problems in one item, defaults or added. */
function itemProblems(slot: SlotDeclaration, item: SlotItem, at: string, added: boolean, checks: SlotChecks): string[] {
  const problems: string[] = [];
  const groups = slotGroups(slot);
  if (!slotAccepts(slot).includes(item.kind)) problems.push(`${at}: ${slot.id} does not take a ${item.kind}.`);
  if (item.group && !groups.some((group) => group.id === item.group)) problems.push(`${at}: ${slot.id} has no group ${item.group}.`);
  if (added) {
    const group = groups.find((entry) => entry.id === item.group);
    if (item.group === "settings" || (group && group.overlay_add === false)) problems.push(`${at}: an added item cannot go in the ${item.group} group.`);
    if (item.priority === SETTINGS_PRIORITY) problems.push(`${at}: priority ${SETTINGS_PRIORITY} is Settings' alone.`);
  } else if (item.priority === SETTINGS_PRIORITY && item.group !== "settings") {
    problems.push(`${at}: priority ${SETTINGS_PRIORITY} is reserved for the Settings item in the settings group.`);
  } else if (item.group === "settings" && item.priority !== SETTINGS_PRIORITY) {
    problems.push(`${at}: the Settings item is at priority ${SETTINGS_PRIORITY}.`);
  }
  if (OPTION_KINDS.includes(item.kind) && !item.options?.length) problems.push(`${at}: a ${item.kind} item needs options.`);
  if (item.kind === "control" && (!item.control || !slotControl(item.control))) problems.push(`${at}: control ${item.control || "(none)"} is not declared in slots/handlers.ts.`);
  if (CODE_ONLY_KINDS.includes(item.kind) && added) problems.push(`${at}: an organization cannot add a ${item.kind}.`);
  // A popover's panel, a filter's, select's, date range's and toggle's value all belong to a handler.
  if (["popover", "filter", "select", "date_range", "toggle"].includes(item.kind) && item.action?.type !== "handler") problems.push(`${at}: a ${item.kind} item names a handler (its panel or value is the app's).`);
  if (item.kind === "status" && added) problems.push(`${at}: an organization cannot add a status (its text comes from the app).`);
  if (item.kind === "status" && item.action) problems.push(`${at}: a status is not clickable.`);
  if (added && (item.pinned || item.locked)) problems.push(`${at}: only built-in items are pinned or locked.`);
  if (item.kind === "menu" && !item.items?.length && item.action?.type !== "handler") problems.push(`${at}: a menu needs items.`);
  if ((item.kind === "button") && !item.action) problems.push(`${at}: a button needs an action.`);
  if (item.handler_state && !slotHandler(item.handler_state)) problems.push(`${at}: handler ${item.handler_state} is not declared in slots/handlers.ts.`);
  if (added && item.handler_state) problems.push(`${at}: an added item has no handler state.`);
  problems.push(...whenProblems(slot, item.when, `${at}.when`));
  problems.push(...actionProblems(item.action, `${at}.action`, added, checks));
  const optionIds = new Set<string>();
  for (const [index, option] of (item.options || []).entries()) {
    if (optionIds.has(option.id)) problems.push(`${at}.options[${index}]: ${option.id} twice.`);
    optionIds.add(option.id);
    problems.push(...whenProblems(slot, option.when, `${at}.options[${index}].when`));
  }
  for (const [index, entry] of (item.items || []).entries()) problems.push(...itemProblems({ ...slot, accepts: [...ITEM_KINDS] }, entry as SlotItem, `${at}.items[${index}]`, added, checks));
  return problems;
}

/** The `slot_defaults` entry for a slot: declared, well formed, ids unique, Settings at 1000. */
export function validateSlotDefaults(slotId: string, items: SlotItem[], checks: SlotChecks = {}): string[] {
  const slot = slotDeclaration(slotId);
  if (!slot) return [`${slotId} is not a declared slot (public/v1/platform/slots/registry.ts).`];
  const problems: string[] = [];
  const ids = new Set<string>();
  const max = SLOT_STYLES[slot.style].max_items;
  if (max && items.length > max) problems.push(`${slot.style} takes at most ${max} item${max === 1 ? "" : "s"}.`);
  items.forEach((item, index) => {
    if (ids.has(item.id)) problems.push(`items[${index}]: ${item.id} twice.`);
    if (item.id.startsWith("org:")) problems.push(`items[${index}]: org: ids belong to organizations.`);
    ids.add(item.id);
    problems.push(...itemProblems(slot, item, `items[${index}]`, false, checks));
  });
  return problems;
}

/**
 * An overlay patch for a slot, from an organization (`origin: "organization"`) or the library (`slot_overlay`).
 * Added items' ids are prefixed `org:` for organizations; changes may name items that no longer exist (kept, ignored).
 */
export function validateSlotOverlay(slotId: string, value: unknown, checks: SlotChecks = {}, origin: "organization" | "library" = "organization"):
  { ok: true; overlay: SlotOverlayPatch } | { ok: false; problems: string[] } {
  const slot = slotDeclaration(slotId);
  if (!slot) return { ok: false, problems: [`${slotId} is not a declared slot.`] };
  if (slot.overlay === "none") return { ok: false, problems: [`${slotId} is owned by code and takes no overlay.`] };
  const parsed = slotOverlayPatchSchema.safeParse(value);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((issue) => `${issue.path.join(".") || "overlay"}: ${issue.message}`) };
  const overlay = parsed.data;
  const problems: string[] = [];
  const ids = new Set<string>();
  overlay.added = overlay.added.map((item) => {
    const id = origin === "organization" && !item.id.startsWith("org:") ? `org:${item.id}` : item.id;
    return { ...item, id, group: item.group || undefined } as SlotItem;
  });
  overlay.added.forEach((item, index) => {
    if (ids.has(item.id)) problems.push(`added[${index}]: ${item.id} twice.`);
    ids.add(item.id);
    if (!slotItemSchema.safeParse(item).success) problems.push(`added[${index}]: ${item.id} is not a valid id.`);
    problems.push(...itemProblems(slot, item, `added[${index}]`, true, checks));
  });
  const groups = slotGroups(slot);
  for (const [id, change] of Object.entries(overlay.changes)) {
    const at = `changes.${id}`;
    if (change.priority === SETTINGS_PRIORITY) problems.push(`${at}: priority ${SETTINGS_PRIORITY} is Settings' alone.`);
    if (change.group === "settings") problems.push(`${at}: nothing moves into the settings group.`);
    if (change.group && !groups.some((group) => group.id === change.group)) problems.push(`${at}: ${slot.id} has no group ${change.group}.`);
    if (change.group && groups.find((group) => group.id === change.group)?.overlay_add === false) problems.push(`${at}: nothing moves into the ${change.group} group.`);
    problems.push(...whenProblems(slot, change.when, `${at}.when`));
    // A locked item (or a built-in item of a locked style) is restyle-only: label, icon, tooltip, emphasis.
    const builtIn = !id.startsWith("org:") && !overlay.added.some((item) => item.id === id);
    if ((builtIn && slotLocked(slot)) || checks.locked?.(id)) {
      const moved = Object.keys(change).filter((field) => !(LOCKED_CHANGE_FIELDS as readonly string[]).includes(field));
      if (moved.length) problems.push(`${at}: slot_item_locked: ${id} can only be restyled (label, icon, tooltip, emphasis), not ${moved.join(", ")}.`);
    }
  }
  return problems.length ? { ok: false, problems } : { ok: true, overlay };
}
