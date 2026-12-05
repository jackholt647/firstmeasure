import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePlatformAuth } from "../auth.js";
import { badRequest } from "../errors.js";
import { deleteOrganizationListAction, listActionCatalog, saveListActionMenu, saveOrganizationListAction } from "./service.js";

/**
 * List action routes (docs/architecture/list-actions.md, "Server"), registered under /v1/platform beside the slot
 * routes. Every route declares its access in its options. Identity comes only from the session; the organization is
 * `:orgId`, checked against the session by `requirePlatformAuth`. Changing a menu or an action is a company setting
 * (`manage_company_settings`); it never decides what an action may do, which its own writer checks.
 */
const access = { config: { access: "customer_or_staff" as const } };
const param = (params: unknown, key: string) => String((params as Record<string, unknown> | undefined)?.[key] ?? "").trim();
const menuBody = z.object({
  surface: z.string(), template_id: z.string().optional(), stage_id: z.string().optional(),
  menu: z.unknown(), expected_revision: z.number().int().min(0)
}).strict();
const actionBody = z.object({ action: z.unknown(), expected_revision: z.number().int().min(0) }).strict();

export async function registerListActionsApi(app: FastifyInstance) {
  app.get("/organizations/:orgId/list-actions", access, async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: param(request.params, "orgId") });
    return { ok: true, ...(await listActionCatalog(ctx)) };
  });

  app.put("/organizations/:orgId/list-actions/menu", access, async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: param(request.params, "orgId"), csrf: true, permission: "manage_company_settings" });
    const body = menuBody.safeParse(request.body ?? {});
    if (!body.success) throw badRequest("list_action_menu_invalid", "Send { surface, template_id?, stage_id?, menu, expected_revision }.");
    return { ok: true, ...(await saveListActionMenu(ctx, { ...body.data, menu: body.data.menu ?? null, expectedRevision: body.data.expected_revision })) };
  });

  app.put("/organizations/:orgId/list-actions/actions", access, async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: param(request.params, "orgId"), csrf: true, permission: "manage_company_settings" });
    const body = actionBody.safeParse(request.body ?? {});
    if (!body.success) throw badRequest("list_action_invalid", "Send { action, expected_revision }.");
    return { ok: true, ...(await saveOrganizationListAction(ctx, { action: body.data.action, expectedRevision: body.data.expected_revision })) };
  });

  app.delete("/organizations/:orgId/list-actions/actions/:actionId", access, async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: param(request.params, "orgId"), csrf: true, permission: "manage_company_settings" });
    const expected = Number((request.query as Record<string, unknown> | undefined)?.expected_revision);
    if (!Number.isInteger(expected) || expected < 0) throw badRequest("expected_revision_required", "Pass expected_revision.");
    return { ok: true, ...(await deleteOrganizationListAction(ctx, { actionId: param(request.params, "actionId"), expectedRevision: expected })) };
  });
}
