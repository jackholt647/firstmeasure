// The assistant docked beside Materials settings (the Materials tab's gear and Settings › Materials,
// libraries/apps/materials/settings.js). It is the shared global assistant in the organization's one conversation with the
// subject `materials-settings` (GP-331: the settings are the organization's, so is their chat); the context below tells it
// where it is. It edits with the tools it has everywhere (price book, suppliers, measurement defaults), under the
// person's own permissions.
import type { FastifyInstance } from "fastify";
import { hasPermission, requireCapability, requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { getAgentsDatabase } from "../agents/storage.js";
import { createSharedThread, findSharedThread, sharedThreadLock } from "../assistant/shared-conversations.js";
import { forbidden } from "../platform/errors.js";

export const MATERIALS_SETTINGS_SUBJECT = "materials-settings";
// Any of the permissions a Materials settings sub-tab needs (price book and suppliers, calculations, categories).
const PERMISSIONS = ["manage_company_settings", "manage_report_settings", "manage_projects"];

function allowed(ctx: PlatformAuthContext) {
  return PERMISSIONS.some((permission) => hasPermission(ctx, permission));
}

export async function ensureMaterialsSettingsConversation(ctx: PlatformAuthContext) {
  if (!allowed(ctx)) throw forbidden("materials_settings_permission", "Materials settings need permission to manage company settings or projects.");
  await requireCapability(ctx, "apps.assistant");
  // The organization's settings, so the organization's conversation (GP-331, shared-conversations.ts).
  return getAgentsDatabase().transaction(async (database) =>
    (await findSharedThread(database, ctx.orgId, ctx.userId, MATERIALS_SETTINGS_SUBJECT)) || createSharedThread({ orgId: ctx.orgId, branchId: ctx.branchId, subjectId: MATERIALS_SETTINGS_SUBJECT, title: "Materials settings" }),
  sharedThreadLock(ctx.orgId, MATERIALS_SETTINGS_SUBJECT));
}

export async function materialsSettingsConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  if (subject !== MATERIALS_SETTINGS_SUBJECT) return "";
  if (!ctx) throw forbidden("materials_settings_user", "Sign in to work on materials settings.");
  if (!allowed(ctx)) throw forbidden("materials_settings_permission", "Materials settings need permission to manage company settings or projects.");
  return `## Materials settings
You are docked beside the organization's Materials settings, in the organization's conversation about them (everyone who works on these settings shares it). Its sub-tabs are the price book (material costs and optional labor prices), suppliers (who supplies what, at what cost, and delivery fees), calculations (the materials and labor a project gets from its measurement report when no document defines them) and resource categories (the columns on each project's Materials tab). The page context names the open sub-tab; requests are about it unless the user says otherwise. The settings are on screen beside you and reload after you change them, so do not show them again. Read the current values before changing anything, since the user may have edited them by hand. Supplier prices are costs, not sell prices.`;
}

export function registerMaterialsSettingsAssistantApi(app: FastifyInstance) {
  app.post("/organizations/:orgId/settings/conversation", async (request) => {
    const { orgId } = request.params as { orgId: string };
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true });
    return { ok: true, thread: await ensureMaterialsSettingsConversation(ctx) };
  });
}
