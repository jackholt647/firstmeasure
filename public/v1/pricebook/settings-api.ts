/**
 * GET/PUT /v1/pricebook/settings (docs/architecture/pricebook-settings.md). The caller's organization comes from the
 * session. Anyone signed in to it reads the settings (Operations lists need them); whoever may edit the price book
 * (manage_company_settings, the permission its branch module saves with) changes them.
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { requirePlatformAuth } from "../platform/auth.js";
import { globalCatalogComingSoon, PRICEBOOK_SETTINGS_WRITE_PERMISSION, readPricebookSettings, savePricebookSettings } from "./settings.js";

const settingsPatchSchema = z.object({
  list_money: z.object({
    material_prices: z.boolean(),
    material_costs: z.boolean(),
    labor_prices: z.boolean(),
    labor_costs: z.boolean()
  }).partial().strict().optional(),
  skus: z.boolean().optional(),
  color_variants: z.boolean().optional(),
  price_variants: z.boolean().optional(),
  custom_variants: z.boolean().optional(),
  global_catalog: z.boolean().optional()
}).strict();

export const registerPricebookSettingsApi: FastifyPluginAsync = async (app) => {
  app.get("/settings", async (request) => {
    const ctx = await requirePlatformAuth(request);
    return { ok: true, settings: await readPricebookSettings(ctx.orgId) };
  });

  app.put("/settings", async (request, reply) => {
    const ctx = await requirePlatformAuth(request, { csrf: true, permission: PRICEBOOK_SETTINGS_WRITE_PERMISSION });
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (body && typeof body === "object" && body.global_catalog === true) {
      const error = globalCatalogComingSoon();
      reply.code(400);
      return { ok: false, error: error.code, message: error.message };
    }
    const parsed = settingsPatchSchema.safeParse(body);
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, error: "validation_error", issues: parsed.error.issues };
    }
    return { ok: true, settings: await savePricebookSettings(ctx.orgId, parsed.data) };
  });
};
