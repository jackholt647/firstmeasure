import { libraryEntries, libraryData, libraryVersion } from "../../config-library/library.js";
import { describeAction } from "../publication/actions.js";
import { initializePublication } from "../publication/bootstrap.js";
import { appDefinition } from "../app-experience/registry.js";
import { listHeads } from "../../flows/storage.js";
import { publishRealtimeEvent } from "../realtime.js";
import { badRequest, conflict, notFound } from "../errors.js";
import type { SlotDefaults, SlotLibraryOverlay, StoredSlotOverlay } from "./contracts.js";
import { declarationsForClient, slotDeclaration } from "./registry.js";
import { readSlotOverlay, readSlotOverlays, SlotOverlayConflict, writeSlotOverlay } from "./store.js";
import { validateSlotOverlay, type SlotChecks } from "./validate.js";

export const SLOT_DEFAULTS_KIND = "slot_defaults";
export const SLOT_OVERLAY_KIND = "slot_overlay";
/** The platform event an open page redraws its slots on (docs/architecture/realtime.md: no stream of its own). */
export const SLOTS_UPDATED_TOPIC = "platform.slots.updated";

/** Checks against the running code, for library saves (no organization: a flow is a flow template). */
export function librarySlotChecks(entry: (kind: string, id: string) => unknown, action: (id: string) => boolean): SlotChecks {
  return { action, app: (id) => !!appDefinition(id), flow: (id) => !!entry("flow_template", id) };
}

/** Checks for an organization's overlay: its flows are read once, up front, so the checks stay synchronous. */
export async function organizationSlotChecks(orgId: string, slotId?: string): Promise<SlotChecks> {
  initializePublication();
  const flows = new Set((await listHeads(orgId).catch(() => [])).map((head: { id?: unknown }) => String(head.id || "")));
  const locked = new Set(slotId ? (libraryData<SlotDefaults>(SLOT_DEFAULTS_KIND, slotId)?.items || []).filter((item) => item.locked).map((item) => item.id) : []);
  return {
    action: (id) => !!describeAction(id),
    app: (id) => !!appDefinition(id),
    flow: (id) => flows.has(id) || !!libraryData("flow_template", id),
    locked: (id) => locked.has(id)
  };
}

/** Everything a page needs to draw every slot, resolved in the browser: declarations, defaults, library and organization overlays. */
export async function slotsForOrganization(orgId: string) {
  const defaults = Object.fromEntries(libraryEntries<SlotDefaults>(SLOT_DEFAULTS_KIND).map((entry) => [entry.id, entry.data.items]));
  const library = Object.fromEntries(libraryEntries<SlotLibraryOverlay>(SLOT_OVERLAY_KIND).map((entry) => [entry.id, { added: entry.data.added, changes: entry.data.changes }]));
  // Rows that start `list_actions:` are list action menus kept in this store (docs/architecture/list-actions.md); they are not slots.
  const overlays = Object.fromEntries(Object.entries(await readSlotOverlays(orgId)).filter(([id]) => !id.startsWith("list_actions:")));
  const revisions = Object.values(overlays).map((overlay) => `${overlay.slot}:${overlay.revision}`).join(",");
  return { version: `${libraryVersion()}:${revisions}`, declarations: declarationsForClient(), defaults, library, overlays };
}

export function requireOverlaySlot(slotId: string) {
  const slot = slotDeclaration(slotId);
  if (!slot) throw notFound("slot_not_found", `${slotId} is not a declared slot.`);
  if (slot.overlay === "none") throw badRequest("slot_locked", `${slotId} is owned by code and takes no overlay.`);
  return slot;
}

/** The overlay with the ids its changes name that no item has any more (the edit mode offers to remove them). */
export async function slotOverlayWithStale(orgId: string, slotId: string) {
  requireOverlaySlot(slotId);
  const overlay = await readSlotOverlay(orgId, slotId);
  const known = new Set([
    ...(libraryData<SlotDefaults>(SLOT_DEFAULTS_KIND, slotId)?.items || []).map((item) => item.id),
    ...(libraryData<SlotLibraryOverlay>(SLOT_OVERLAY_KIND, slotId)?.added || []).map((item) => item.id),
    ...(overlay?.added || []).map((item) => item.id)
  ]);
  return { overlay: overlay || { slot: slotId, revision: 0, added: [], changes: {}, updated_by: "", updated_at: "" }, stale: Object.keys(overlay?.changes || {}).filter((id) => !known.has(id)) };
}

/**
 * The one writer of an organization's slot overlay: validated against the running code, written when
 * `expectedRevision` still holds (409 otherwise), and announced so open pages redraw in place. The edit mode's
 * publish calls this for `slot:` targets. `overlay: null` resets the slot to its defaults.
 */
export async function saveSlotOverlay(input: { orgId: string; slotId: string; overlay: unknown | null; expectedRevision: number; userId: string }): Promise<StoredSlotOverlay> {
  requireOverlaySlot(input.slotId);
  let overlay = null;
  if (input.overlay !== null) {
    const checked = validateSlotOverlay(input.slotId, input.overlay, await organizationSlotChecks(input.orgId, input.slotId));
    if (!checked.ok) throw badRequest("slot_overlay_invalid", checked.problems.join(" "), { problems: checked.problems });
    overlay = checked.overlay;
  }
  let saved: StoredSlotOverlay;
  try {
    saved = await writeSlotOverlay({ orgId: input.orgId, slotId: input.slotId, overlay, expectedRevision: input.expectedRevision, userId: input.userId });
  } catch (error) {
    if (error instanceof SlotOverlayConflict) throw conflict("slot_overlay_conflict", error.message, { current_revision: error.current?.revision || 0 });
    throw error;
  }
  await publishRealtimeEvent({ organization_id: input.orgId, topic: SLOTS_UPDATED_TOPIC, payload: { slot: input.slotId, revision: saved.revision } }).catch(() => null);
  return saved;
}
