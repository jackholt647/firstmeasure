import { z } from "zod";
import type { LibraryKind } from "../contracts.js";
import { slotLibraryOverlaySchema, type SlotLibraryOverlay } from "../../platform/slots/contracts.js";
import { validateSlotOverlay } from "../../platform/slots/validate.js";
import { librarySlotChecks, SLOT_OVERLAY_KIND } from "../../platform/slots/service.js";

/**
 * The library's own overlay for a slot (docs/architecture/edit-mode.md, "Destinations": Library defaults), written by
 * platform administrators from the edit mode. Same patch shape as an organization's overlay and applied before it:
 * defaults, then this, then the organization's overlay. An organization's own change to the same property wins.
 */
export const slotOverlayKind: LibraryKind<SlotLibraryOverlay> = {
  kind: SLOT_OVERLAY_KIND,
  title: "Slot overlays (library)",
  description: "Platform-wide changes to a slot's buttons made in the edit mode: added, hidden, moved or relabelled items, applied before each organization's own.",
  idPattern: /^[a-z0-9_]+(\.[a-z0-9_]+)+$/,
  schema: slotLibraryOverlaySchema as unknown as z.ZodType<SlotLibraryOverlay>,
  titleOf: (_data, id) => id,
  validate(data, ctx) {
    const problems: string[] = [];
    if (data.slot !== ctx.id) problems.push(`slot is ${data.slot}, but the entry is ${ctx.id}.`);
    const checked = validateSlotOverlay(ctx.id, { added: data.added, changes: data.changes }, librarySlotChecks(ctx.registries.entry, (id) => ctx.registries.action(id)), "library");
    if (!checked.ok) problems.push(...checked.problems);
    return problems;
  }
};
