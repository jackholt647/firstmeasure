import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePlatformAuth } from "../auth.js";
import { badRequest } from "../errors.js";
import { slotJsonSchemas } from "./contracts.js";
import { declarationsForClient } from "./registry.js";
import { SLOT_STYLES } from "./styles.js";
import { SLOT_CONTROLS, SLOT_HANDLERS, SLOT_SOURCES } from "./handlers.js";
import { slotOverlayRevisions } from "./store.js";
import { requireOverlaySlot, saveSlotOverlay, slotOverlayWithStale, slotsForOrganization } from "./service.js";

/**
 * Slot routes (docs/architecture/slots.md, "Routes"), registered under /v1/platform. Every route declares its access
 * in its options now, so nothing changes when /v1/platform becomes a covered prefix of request security. Identity
 * comes only from the session; the organization is `:orgId`, checked against the session by `requirePlatformAuth`.
 * Changing a slot is a company setting (`manage_company_settings`); it never decides who sees an item.
 */
const access = { config: { access: "customer_or_staff" as const } };
const param = (params: unknown, key: string) => String((params as Record<string, unknown> | undefined)?.[key] ?? "").trim();
const slotIdOf = (params: unknown) => {
  const id = param(params, "slotId");
  if (!/^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(id)) throw badRequest("slot_id_invalid", "Not a slot id.");
  return id;
};
const saveBody = z.object({ overlay: z.unknown(), expected_revision: z.number().int().min(0) }).strict();

export async function registerSlotsApi(app: FastifyInstance) {
  app.get("/slots/registry", access, async (request) => {
    await requirePlatformAuth(request);
    return {
      ok: true,
      declarations: declarationsForClient(),
      styles: SLOT_STYLES,
      handlers: SLOT_HANDLERS,
      controls: SLOT_CONTROLS,
      sources: SLOT_SOURCES,
      schemas: slotJsonSchemas()
    };
  });

  app.get("/organizations/:orgId/slots", access, async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId });
    // The caller's own test draft (edit-mode.md, "Test mode"): their unpublished buttons, drawn with a Test pill for them only.
    const test = await (await import("../../edit-mode/test-mode.js")).testView(ctx).catch(() => null);
    return { ok: true, ...(await slotsForOrganization(orgId)), ...(test ? { test } : {}) };
  });

  app.get("/organizations/:orgId/slots/:slotId/overlay", access, async (request) => {
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings" });
    return { ok: true, ...(await slotOverlayWithStale(orgId, slotIdOf(request.params))) };
  });

  app.put("/organizations/:orgId/slots/:slotId/overlay", access, async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings" });
    const slotId = slotIdOf(request.params);
    const body = saveBody.safeParse(request.body ?? {});
    if (!body.success) throw badRequest("slot_overlay_invalid", "Send { overlay, expected_revision }.");
    const overlay = await saveSlotOverlay({ orgId, slotId, overlay: body.data.overlay ?? {}, expectedRevision: body.data.expected_revision, userId: ctx.userId });
    return { ok: true, overlay };
  });

  app.delete("/organizations/:orgId/slots/:slotId/overlay", access, async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings" });
    const slotId = slotIdOf(request.params);
    const expected = Number((request.query as Record<string, unknown> | undefined)?.expected_revision);
    if (!Number.isInteger(expected) || expected < 0) throw badRequest("expected_revision_required", "Pass expected_revision.");
    const overlay = await saveSlotOverlay({ orgId, slotId, overlay: null, expectedRevision: expected, userId: ctx.userId });
    return { ok: true, overlay };
  });

  app.get("/organizations/:orgId/slots/:slotId/overlay/revisions", access, async (request) => {
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings" });
    const slotId = slotIdOf(request.params);
    requireOverlaySlot(slotId);
    return { ok: true, revisions: await slotOverlayRevisions(orgId, slotId) };
  });
}
