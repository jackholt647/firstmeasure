import { libraryData, libraryEntries, libraryVersion } from "../../config-library/library.js";
import { listHeads } from "../../flows/storage.js";
import { can, hasPermission, type PlatformAuthContext } from "../auth.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { describeAction } from "../publication/actions.js";
import { initializePublication } from "../publication/bootstrap.js";
import { publishRealtimeEvent } from "../realtime.js";
import { resolveSlot } from "../slots/resolve.js";
import { readSlotOverlay, readSlotOverlays, SlotOverlayConflict, writeSlotOverlay } from "../slots/store.js";
import {
  LIST_ACTION_KIND, LIST_ACTION_SURFACES, listActionMenuKey, listActionMenuSchema, listActionSchema,
  type CatalogAction, type ListAction, type ListActionMenu, type ListActionScope, type ListActionSurface, type StoredListActionMenu
} from "./contracts.js";

/**
 * The registry and menus of list actions (docs/architecture/list-actions.md).
 *
 * Platform actions are config library entries. What an organization adds is stored with the slots overlay store
 * (`platform/slots/store.ts`: revisions, lost-update checks, history), under ids that start `list_actions:` so no
 * second overlay mechanism exists: one row holds the organization's own actions, and one row per menu layer holds a
 * patch in the slot overlay's shape. A menu is resolved with `resolveSlot`, the layers applied least specific first:
 * platform default, the surface, the pipeline, the stage.
 */
export const LIST_ACTIONS_PREFIX = "list_actions:";
export const LIST_ACTIONS_UPDATED_TOPIC = "platform.list_actions.updated";
const ACTIONS_ROW = `${LIST_ACTIONS_PREFIX}actions`;
const menuRow = (key: string) => `${LIST_ACTIONS_PREFIX}menu:${key}`;
const MENU_GROUPS = [{ id: "menu" }, { id: "more" }];

export function platformListActions(): ListAction[] {
  return libraryEntries<ListAction>(LIST_ACTION_KIND).map((entry) => entry.data).sort((a, b) => a.id.localeCompare(b.id));
}

function organizationActions(overlay: { added?: unknown[] } | null | undefined): ListAction[] {
  return (overlay?.added || []).flatMap((value) => { const parsed = listActionSchema.safeParse(value); return parsed.success ? [parsed.data] : []; });
}

export type ListActionCatalog = {
  version: string;
  actions: CatalogAction[];
  actions_revision: number;
  menus: Record<string, StoredListActionMenu>;
  can_edit: boolean;
};

/**
 * Everything a page needs to draw every action button of an organization: the actions this person's organization has
 * (an action whose capability is off is left out, or marked "setup" when it names the setup that turns it on; one
 * needing a permission the person lacks is marked, never hidden)
 * and every menu layer, keyed by `listActionMenuKey`. The browser resolves, as with slots.
 */
export async function listActionCatalog(ctx: PlatformAuthContext): Promise<ListActionCatalog> {
  const overlays = await readSlotOverlays(ctx.orgId);
  const own = organizationActions(overlays[ACTIONS_ROW]);
  const taken = new Set(own.map((action) => action.id));
  const all: CatalogAction[] = [
    ...platformListActions().filter((action) => !taken.has(action.id)).map((action) => ({ ...action, origin: "platform" as const })),
    ...own.map((action) => ({ ...action, origin: "organization" as const }))
  ];
  const actions: CatalogAction[] = [];
  const capabilities = new Map<string, boolean>();
  for (const action of all) {
    const capability = action.requires?.capability;
    if (capability) {
      if (!capabilities.has(capability)) capabilities.set(capability, await can(ctx, capability).catch(() => false));
      // Off: left out, unless the action names the setup that turns it on (it is offered with a Set up pill).
      if (!capabilities.get(capability)) { if (action.setup?.experience) actions.push({ ...action, unavailable: "setup" }); continue; }
    }
    const permission = action.requires?.permission;
    actions.push(permission && !hasPermission(ctx, permission) ? { ...action, unavailable: "permission" } : action);
  }
  const menus: Record<string, StoredListActionMenu> = {};
  const prefix = menuRow("");
  for (const [id, overlay] of Object.entries(overlays)) {
    if (!id.startsWith(prefix)) continue;
    const parsed = listActionMenuSchema.safeParse({ added: overlay.added, changes: overlay.changes });
    if (parsed.success) menus[id.slice(prefix.length)] = { ...parsed.data, revision: overlay.revision };
  }
  const revisions = Object.entries(overlays).filter(([id]) => id.startsWith(LIST_ACTIONS_PREFIX)).map(([id, overlay]) => `${id}:${overlay.revision}`).join(",");
  return { version: `${libraryVersion()}:${revisions}`, actions, actions_revision: overlays[ACTIONS_ROW]?.revision || 0, menus, can_edit: hasPermission(ctx, "manage_company_settings") };
}

export type ResolvedListActionMenu = { main: CatalogAction[]; more: CatalogAction[]; hidden: CatalogAction[] };
/**
 * The menu of a surface for a scope, most specific layer winning: stage, pipeline, surface, platform default. The
 * browser library runs the same steps with the generated copy of `resolveSlot`.
 */
export function resolveListActionMenu(catalog: Pick<ListActionCatalog, "actions" | "menus">, surface: ListActionSurface, scope: ListActionScope = {}, options: { subjectTypes?: string[] } = {}): ResolvedListActionMenu {
  const byId = new Map(catalog.actions.map((action) => [action.id, action]));
  const defaults = catalog.actions.filter((action) => action.surfaces?.[surface]).map((action) => {
    const place = action.surfaces![surface]!;
    return { id: action.id, kind: "button", group: place.more ? "more" : "menu", priority: place.priority ?? 500 };
  });
  const template = String(scope.template_id || "").trim(), stage = String(scope.stage_id || "").trim();
  const resolved = resolveSlot({
    slot: { id: `list_actions.${surface}`, groups: MENU_GROUPS },
    defaults,
    library: catalog.menus[listActionMenuKey(surface)] || null,
    overlay: template ? catalog.menus[listActionMenuKey(surface, template)] || null : null,
    draft: template && stage ? catalog.menus[listActionMenuKey(surface, template, stage)] || null : null,
    includeHidden: true
  });
  const types = options.subjectTypes?.length ? options.subjectTypes : null;
  const items = resolved.items.flatMap((item) => {
    const action = byId.get(item.id);
    return action && (!types || action.subjects.some((subject) => types.includes(subject))) ? [{ item, action }] : [];
  });
  return {
    main: items.filter(({ item }) => item.group !== "more" && item.hidden !== true).map(({ action }) => action),
    more: items.filter(({ item }) => item.group === "more" && item.hidden !== true).map(({ action }) => action),
    hidden: items.filter(({ item }) => item.hidden === true).map(({ action }) => action)
  };
}

function surfaceOf(value: unknown): ListActionSurface {
  const surface = String(value || "");
  if (!(LIST_ACTION_SURFACES as readonly string[]).includes(surface)) throw badRequest("list_action_surface_invalid", `${surface || "(none)"} is not a list action surface.`);
  return surface as ListActionSurface;
}
async function announce(orgId: string, payload: Record<string, unknown>) {
  await publishRealtimeEvent({ organization_id: orgId, topic: LIST_ACTIONS_UPDATED_TOPIC, payload }).catch(() => null);
}
function rethrowConflict(error: unknown): never {
  if (error instanceof SlotOverlayConflict) throw conflict("list_actions_conflict", "Someone else changed this; load it again.", { current_revision: error.current?.revision || 0 });
  throw error;
}

/**
 * Saves one layer of a menu (the surface's, a pipeline's or a stage's) when `expectedRevision` still holds. Every
 * action a layer adds must exist for this organization. `menu: null` resets the layer, so the one below shows through.
 */
export async function saveListActionMenu(ctx: PlatformAuthContext, input: { surface: unknown; template_id?: unknown; stage_id?: unknown; menu: unknown | null; expectedRevision: number }) {
  const surface = surfaceOf(input.surface);
  const template = String(input.template_id || "").trim(), stage = String(input.stage_id || "").trim();
  if (stage && !template) throw badRequest("list_action_menu_invalid", "A stage's menu names its pipeline (template_id).");
  if (/[|]/.test(template + stage) || template.length > 160 || stage.length > 160) throw badRequest("list_action_menu_invalid", "Not a pipeline or stage id.");
  let menu: ListActionMenu | null = null;
  if (input.menu !== null) {
    const parsed = listActionMenuSchema.safeParse(input.menu ?? {});
    if (!parsed.success) throw badRequest("list_action_menu_invalid", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" "));
    menu = parsed.data;
    const known = new Set((await listActionCatalog(ctx)).actions.map((action) => action.id));
    const unknown = menu.added.map((item) => item.id).filter((id) => !known.has(id));
    if (unknown.length) throw badRequest("list_action_unknown", `No such action: ${unknown.join(", ")}.`, { unknown });
    if (new Set(menu.added.map((item) => item.id)).size !== menu.added.length) throw badRequest("list_action_menu_invalid", "An action is added twice.");
  }
  const key = listActionMenuKey(surface, template, stage);
  try {
    const saved = await writeSlotOverlay({ orgId: ctx.orgId, slotId: menuRow(key), overlay: menu as never, expectedRevision: input.expectedRevision, userId: ctx.userId });
    await announce(ctx.orgId, { menu: key, revision: saved.revision });
    return { key, menu: { added: saved.added, changes: saved.changes, revision: saved.revision } as unknown as StoredListActionMenu };
  } catch (error) { rethrowConflict(error); }
}

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);

/**
 * Saves an action of the organization's own. It runs a flow once per subject (id `flow:<flow id>`) or a published
 * action per subject (id `org:<name>`); browser handlers are code, so an organization cannot name one. A platform
 * action cannot be replaced.
 */
export async function saveOrganizationListAction(ctx: PlatformAuthContext, input: { action: unknown; expectedRevision: number }) {
  const raw = (input.action && typeof input.action === "object" ? { ...(input.action as Record<string, unknown>) } : {}) as Record<string, unknown>;
  const run = (raw.run && typeof raw.run === "object" ? raw.run : {}) as Record<string, unknown>;
  if (run.kind === "flow") raw.id = `flow:${String(run.flow_id || "").trim()}`;
  else if (!String(raw.id || "").startsWith("org:")) raw.id = `org:${slug(String(raw.id || (typeof raw.label === "string" ? raw.label : "") || "action")) || "action"}`;
  delete raw.surfaces;
  const parsed = listActionSchema.safeParse(raw);
  if (!parsed.success) throw badRequest("list_action_invalid", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" "));
  const action = parsed.data;
  if (typeof action.label !== "string") throw badRequest("list_action_invalid", "An organization's action has a plain text label.");
  if (action.run.kind === "flow") {
    const flowId = action.run.flow_id;
    const flows = new Set((await listHeads(ctx.orgId).catch(() => [])).map((head: { id?: unknown }) => String(head.id || "")));
    if (!flows.has(flowId) && !libraryData("flow_template", flowId)) throw badRequest("list_action_flow_unknown", "That flow does not exist.");
  } else if (action.run.kind === "published_action") {
    initializePublication();
    if (!describeAction(action.run.action)) throw badRequest("list_action_action_unknown", `${action.run.action} is not a published action.`);
  } else throw badRequest("list_action_invalid", "An organization's action runs a flow or a published action.");
  if (libraryData(LIST_ACTION_KIND, action.id)) throw badRequest("list_action_taken", `${action.id} is a platform action.`);
  const current = await readSlotOverlay(ctx.orgId, ACTIONS_ROW);
  const actions = [...organizationActions(current).filter((entry) => entry.id !== action.id), action];
  if (actions.length > 200) throw badRequest("list_action_limit", "An organization has at most 200 actions of its own.");
  try {
    const saved = await writeSlotOverlay({ orgId: ctx.orgId, slotId: ACTIONS_ROW, overlay: { added: actions, changes: {} } as never, expectedRevision: input.expectedRevision, userId: ctx.userId });
    await announce(ctx.orgId, { action: action.id, revision: saved.revision });
    return { action: { ...action, origin: "organization" as const }, actions_revision: saved.revision };
  } catch (error) { rethrowConflict(error); }
}

/** Removes one of the organization's own actions. Menus that still name it simply stop showing it. */
export async function deleteOrganizationListAction(ctx: PlatformAuthContext, input: { actionId: string; expectedRevision: number }) {
  const current = await readSlotOverlay(ctx.orgId, ACTIONS_ROW);
  const actions = organizationActions(current);
  if (!actions.some((action) => action.id === input.actionId)) throw notFound("list_action_not_found", "That is not one of this organization's actions.");
  try {
    const saved = await writeSlotOverlay({ orgId: ctx.orgId, slotId: ACTIONS_ROW, overlay: { added: actions.filter((action) => action.id !== input.actionId), changes: {} } as never, expectedRevision: input.expectedRevision, userId: ctx.userId });
    await announce(ctx.orgId, { action: input.actionId, deleted: true, revision: saved.revision });
    return { actions_revision: saved.revision };
  } catch (error) { rethrowConflict(error); }
}
