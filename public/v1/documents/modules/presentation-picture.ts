// What a slide of a presentation is filled with when it is nobody's yet: the company itself and "your customer". One
// answer for the editor (`GET .../editing`, `company`), the assistant's pictures (presentation-flow.ts) and the pictures
// of Templates' Presentations tab (documents/thumbnails.ts), so they look alike.

import type { JsonObject } from "../../agents/util.js";
import { documentPagesInput, drawDocumentPages } from "../editing-assistant.js";
import { publicCompany } from "../marketing/public-data.js";
import { FMDocModel } from "../schemas.js";
import { visualsOnPages } from "../../visuals/widget.js";

/** The company a slide shows: its name and logo (`org`) and its colors and fonts (`theme`, `theme_vars`). */
export async function presentationCompany(orgId: string, target: "static" | "interactive") {
  const { org, branding } = await publicCompany(orgId, target), { marketingTheme } = await import("../service.js"), { theme, theme_vars } = await marketingTheme(orgId, branding);
  return { org, customer: { name: "your customer" } as JsonObject, theme, theme_vars };
}

export async function presentationPagesInput(orgId: string, layout: JsonObject): Promise<Awaited<ReturnType<typeof documentPagesInput>>> {
  const { org, customer, theme, theme_vars } = await presentationCompany(orgId, "static");
  const scope: JsonObject = { org, params: { org }, outputs: {}, computed: {}, customer, project: {} };
  const resolved = FMDocModel.resolveBindings(FMDocModel.deepClone(layout), scope) as JsonObject;
  return {
    input: { organization_id: orgId, resolved_definition: resolved, theme, themeContext: { overrides: theme_vars } as JsonObject, widgetData: await visualsOnPages(orgId, resolved) as JsonObject, scope: { params: {}, outputs: {} } as JsonObject },
    paper: FMDocModel.paperDimensions(resolved) as Parameters<typeof drawDocumentPages>[1]
  };
}
