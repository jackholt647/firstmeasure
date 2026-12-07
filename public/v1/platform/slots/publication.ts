import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../publication/actions.js";
import { registerDataProvider } from "../publication/providers.js";
import { backendImplementationDigest } from "../publication/implementation.js";
import type { JsonSchema, PublicationContext } from "../publication/contracts.js";
import { badRequest, forbidden, notFound } from "../errors.js";
import { libraryData } from "../../config-library/library.js";
import type { SlotDefaults, SlotLibraryOverlay } from "./contracts.js";
import { slotDeclaration, declarationsForClient } from "./registry.js";
import { resolveSlot } from "./resolve.js";
import { readSlotOverlay } from "./store.js";
import { saveSlotOverlay, slotOverlayWithStale, SLOT_DEFAULTS_KIND, SLOT_OVERLAY_KIND } from "./service.js";

/**
 * Slots on the publication layer (docs/architecture/slots.md, "Published data and action"), so the shared assistant,
 * setups and modules read and change slots like anything else:
 *
 * - `slots.slot`: the items a slot resolves to for the person asking, on a device, without code-only parts (sources
 *   and handler state run in the browser; the answer lists the sources it could not run). Anyone may read it: who
 *   sees an item is App experience, never a permission. Reads never write.
 * - `slots.overlay`: the organization's overlay of a slot with its revision and stale changes (manage_company_settings).
 * - `slots.saveOverlay`: the route's save, through the same one writer `saveSlotOverlay` (same checks, 409 on a lost
 *   update, announced to open pages); idempotent per key.
 */
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
const SLOT_ID = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;
const slotArgs = z.object({
  slotId: z.string().regex(SLOT_ID),
  device: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/).optional(),
  /** Values of the slot's declared context fields (`{ "project.labor_line_count": 3 }`); nothing else is read. */
  context: z.record(z.union([z.string().max(400), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)])).optional()
}).strict();
const overlayArgs = z.object({ slotId: z.string().regex(SLOT_ID) }).strict();
const saveInput = z.object({
  slotId: z.string().regex(SLOT_ID),
  /** The whole patch `{ added, changes }`; `null` resets the slot to its defaults. */
  overlay: z.union([z.record(z.unknown()), z.null()]),
  expected_revision: z.number().int().min(0)
}).strict();
const item = z.object({ id: z.string(), kind: z.string(), group: z.string(), priority: z.number(), origin: z.string() }).passthrough();
const slotAnswer = z.object({
  slot: z.string(), style: z.string(), app: z.string(), device: z.string(),
  items: z.array(item),
  /** Declared sources whose items only the browser computes; their items are not in `items`. */
  unresolved_sources: z.array(z.string())
}).strict();
const storedOverlay = z.object({
  overlay: z.object({ slot: z.string(), revision: z.number(), added: z.array(z.record(z.unknown())), changes: z.record(z.unknown()), updated_by: z.string(), updated_at: z.string() }).strict(),
  stale: z.array(z.string())
}).strict();

const strings = (value: unknown) => Array.isArray(value) ? value.map(String).filter(Boolean) : [];

/** The common context `when` reads (slots.md, "Visibility"), from the verified session only. No permission. */
function personContext(ctx: PublicationContext, device: string, app: string) {
  const auth = ctx.auth;
  const user = (auth?.user || {}) as Record<string, unknown>;
  const entitlement = (auth?.appEntitlements || []).find((entry) => entry.id === app) as { option_values?: Record<string, unknown> } | undefined;
  const capabilities = (auth?.capabilities as { values?: Record<string, unknown> } | undefined)?.values || {};
  return {
    person: {
      id: auth?.userId || "",
      role_ids: auth?.accessProfile?.access_role_ids || strings(user.access_role_ids),
      group_ids: strings(user.group_ids),
      department_ids: strings(user.department_ids),
      branch_ids: [...new Set([...strings(user.branch_ids), ...(auth?.branchId ? [auth.branchId] : [])])]
    },
    device,
    organization: { capabilities },
    app: { options: entitlement?.option_values || {} }
  };
}

/** Whether this person has the slot's app at all: a slot draws nothing for someone without its app. */
function hasApp(ctx: PublicationContext, app: string) {
  const entitlements = ctx.auth?.appEntitlements;
  if (!Array.isArray(entitlements)) return true;
  const entry = entitlements.find((candidate) => candidate.id === app) as { enabled?: boolean; visible?: boolean } | undefined;
  return !entry || (entry.enabled !== false && entry.visible !== false);
}

/** The caller's values for the slot's declared context fields, as the nested object `when` reads. */
function declaredContext(fields: Record<string, unknown> | undefined, values: Record<string, unknown> = {}) {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(values)) {
    if (!fields?.[field]) continue;
    const parts = field.split(".");
    let at = out;
    for (const part of parts.slice(0, -1)) at = (at[part] ||= {}) as Record<string, unknown>;
    at[parts.at(-1)!] = value;
  }
  return out;
}

export async function publishedSlot(ctx: PublicationContext, slotId: string, device = "desktop", values: Record<string, unknown> = {}) {
  const slot = slotDeclaration(slotId);
  if (!slot) throw notFound("slot_not_found", `${slotId} is not a declared slot.`);
  const client = declarationsForClient().find((entry) => entry.id === slotId)!;
  const defaults = libraryData<SlotDefaults>(SLOT_DEFAULTS_KIND, slotId)?.items || [];
  const library = libraryData<SlotLibraryOverlay>(SLOT_OVERLAY_KIND, slotId);
  const overlay = await readSlotOverlay(ctx.organizationId, slotId);
  const items = hasApp(ctx, slot.app) ? resolveSlot({
    slot: client, defaults, sources: [],
    library: library ? { added: library.added, changes: library.changes } : null,
    overlay: overlay ? { added: overlay.added, changes: overlay.changes } : null,
    // The person, device, switches and app options come from the session and win over anything the caller sends.
    context: { ...declaredContext(slot.context_fields, values), ...personContext(ctx, device, slot.app) }, device
  }).items : [];
  return { slot: slotId, style: slot.style, app: slot.app, device, items, unresolved_sources: [...(slot.sources || [])] };
}

let registered = false;
export function registerSlotsPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "slots", version: "1", apps: ["settings"], exports: {
    slot: {
      description: "The buttons a slot (an app header, a toolbar, a menu, a tab row; ids in the slot registry) shows for the person asking on a device (desktop by default): defaults, the library's and the organization's overlay, conditions on roles, groups, departments and device. Pass the slot's declared context fields in `context` (for example { \"project.labor_line_count\": 3 }); a field not given is unknown and its conditions are false. Items computed by browser code (sources) are listed in unresolved_sources, not resolved.",
      schema: json(slotAnswer), schemaVersion: "1", argsSchema: json(slotArgs),
      access: { scopes: ["organization"], permissions: [] },
      read: async (ctx, ref) => {
        const args = slotArgs.safeParse(ref.args || {});
        if (!args.success) throw badRequest("slot_args_invalid", "Pass { slotId, device? }.");
        return { value: await publishedSlot(ctx, args.data.slotId, args.data.device, args.data.context) };
      }
    },
    overlay: {
      description: "This organization's changes to one slot (a patch: added items and changes by item id), its revision for saving with slots.saveOverlay, and the changes that name items the defaults no longer have (stale).",
      schema: json(storedOverlay), schemaVersion: "1", argsSchema: json(overlayArgs),
      access: { scopes: ["organization"], permissions: ["manage_company_settings"] },
      read: async (ctx, ref) => {
        const args = overlayArgs.safeParse(ref.args || {});
        if (!args.success) throw badRequest("slot_args_invalid", "Pass { slotId }.");
        const value = await slotOverlayWithStale(ctx.organizationId, args.data.slotId);
        return { value, revision: String(value.overlay.revision) };
      }
    }
  } });
  registerAction({ id: "slots.saveOverlay", version: "1", domain: "organization", implementation: backendImplementationDigest(),
    description: "Save this organization's changes to one slot: added items ({ id, kind, label, icon, emphasis, group, priority, when, action } with a flow, flow_run (shows a finished run of { flow_id } read-only), published action or route action; never past Settings), and changes by item id (hidden, priority, group, label, short, icon, tooltip, emphasis, when). `when` reads roles, groups, departments, device and the slot's context fields, never a permission. Pass the revision read from slots.overlay as expected_revision; a stale revision is refused. overlay: null resets the slot.",
    inputSchema: json(saveInput) as Record<string, unknown>, outputSchema: { type: "object", additionalProperties: true },
    effect: "write", idempotency: "required", executionKinds: ["api", "agent", "module"],
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"] },
    validateInput: (value) => { saveInput.parse(value); },
    execute: async (ctx, _target, value) => {
      if (!ctx.auth) throw forbidden("slot_overlay_person", "A slot is changed by a person.");
      const input = saveInput.parse(value);
      const saved = await saveSlotOverlay({ orgId: ctx.organizationId, slotId: input.slotId, overlay: input.overlay, expectedRevision: input.expected_revision, userId: ctx.auth.userId });
      // Results are plain JSON (an added item's empty fields are dropped).
      return JSON.parse(JSON.stringify(saved));
    } });
}
