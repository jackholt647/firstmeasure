import { z } from "zod";
import type { LibraryKind } from "../contracts.js";
import { slotDefaultsSchema, type SlotDefaults } from "../../platform/slots/contracts.js";
import { validateSlotDefaults } from "../../platform/slots/validate.js";
import { librarySlotChecks, SLOT_DEFAULTS_KIND } from "../../platform/slots/service.js";

/**
 * The items a slot has before any organization changes it (docs/architecture/slots.md, "The config library kind"):
 * one entry per declared slot, id = the slot id. Pages get them through the organization's slots route, already
 * merged with overlays' version, so `browser: false`. No organization copies: organizations hold overlays (patches),
 * never copies. An item id once shipped is never reused for something else, because an overlay may name it.
 */
export const slotDefaultsKind: LibraryKind<SlotDefaults> = {
  kind: SLOT_DEFAULTS_KIND,
  title: "Slot defaults",
  description: "The built-in buttons of each header, toolbar, menu and tab row (a slot), in order, with their conditions and actions.",
  idPattern: /^[a-z0-9_]+(\.[a-z0-9_]+)+$/,
  schema: slotDefaultsSchema as unknown as z.ZodType<SlotDefaults>,
  titleOf: (_data, id) => id,
  validate(data, ctx) {
    const problems: string[] = [];
    if (data.slot !== ctx.id) problems.push(`slot is ${data.slot}, but the entry is ${ctx.id}.`);
    problems.push(...validateSlotDefaults(ctx.id, data.items, librarySlotChecks(ctx.registries.entry, (id) => ctx.registries.action(id))));
    // Ids that shipped stay: an organization's overlay may name them.
    const before = new Map(((ctx.previous?.data as unknown as SlotDefaults | undefined)?.items || []).map((item) => [item.id, item.kind]));
    for (const item of data.items) {
      const kind = before.get(item.id);
      if (kind && kind !== item.kind) problems.push(`${item.id} was a ${kind}; an item id is never reused for something else.`);
    }
    return problems;
  }
};
