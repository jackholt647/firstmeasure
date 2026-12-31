// What a slide of a presentation is filled with when it is nobody's yet: the company itself and "your customer". One
// answer for the editor (`GET .../editing`, `company`), the assistant's pictures (presentation-flow.ts) and the pictures
// of Templates' Presentations tab (documents/thumbnails.ts), so they look alike.

import { asObject, type JsonObject } from "../../agents/util.js";
import { VISUAL_WIDGET } from "../../visuals/widget.js";
import { documentPagesInput, drawDocumentPages } from "../editing-assistant.js";
import { publicCompany } from "../marketing/public-data.js";
import { FMDocModel } from "../schemas.js";
import { documentWidgetResolver } from "../widgets/registry.js";

/** The company a slide shows: its name and logo (`org`) and its colors and fonts (`theme`, `theme_vars`). */
export async function presentationCompany(orgId: string, target: "static" | "interactive") {
  const { org, branding } = await publicCompany(orgId, target), { marketingTheme } = await import("../service.js"), { theme, theme_vars } = await marketingTheme(orgId, branding);
  return { org, customer: { name: "your customer" } as JsonObject, theme, theme_vars };
}

export async function presentationPagesInput(orgId: string, layout: JsonObject): Promise<Awaited<ReturnType<typeof documentPagesInput>>> {
  const { org, customer, theme, theme_vars } = await presentationCompany(orgId, "static");
  const scope: JsonObject = { org, params: { org }, outputs: {}, computed: {}, customer, project: {} };
  const resolved = FMDocModel.resolveBindings(FMDocModel.deepClone(layout), scope) as JsonObject;
  // A visualization shows the sample it comes with: there is no home here yet.
  const widgetData: JsonObject = {}, visual = documentWidgetResolver(VISUAL_WIDGET), context = { organizationId: orgId, document: {}, project: null, target: "static", services: {}, params: {} } as unknown as Parameters<NonNullable<typeof visual>>[0], shown: JsonObject[] = [];
  FMDocModel.walkNodes(resolved, (node: JsonObject) => { if (String(asObject(node.props).widget || "").split("@")[0] === VISUAL_WIDGET) shown.push(node); });
  await Promise.all(shown.map(async (node) => { widgetData[String(node.id)] = await visual?.(context, asObject(asObject(node.props).config)).catch(() => null) ?? null; }));
  return {
    input: { organization_id: orgId, resolved_definition: resolved, theme, themeContext: { overrides: theme_vars } as JsonObject, widgetData, scope: { params: {}, outputs: {} } as JsonObject },
    paper: FMDocModel.paperDimensions(resolved) as Parameters<typeof drawDocumentPages>[1]
  };
}
