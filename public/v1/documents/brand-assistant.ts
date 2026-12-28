// The company's brand (colors, fonts, how its logo is shown) in the shared FirstMate assistant: what the band at the top
// of Templates › Brand changes (libraries/brand-kit), written to the same two places, so "make our main color navy"
// works from any conversation. An open band or theme follows through the `branding` topic. The logo picture itself is an
// upload and stays with the person.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { forbidden } from "../platform/errors.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { readBranchModule, readDocument, saveBranchModule, upsertDocument } from "../platform/storage.js";
import { organizationBranding } from "./service.js";
import { scheduleOrganizationThumbnails } from "./thumbnails.js";

export const BRAND_PERMISSION = "manage_company_settings";
export const BRAND_TOPIC = "branding";
const SHAPES = ["square", "rounded_square", "circle"];

/** A color as #RRGGBB, or "" when it is not one. */
const hex = (value: unknown) => /^#?[0-9a-f]{6}$/i.test(cleanText(value)) ? `#${cleanText(value).replace("#", "").toUpperCase()}` : "";
const fontName = (value: unknown) => /^[a-z0-9][a-z0-9 ]{1,39}$/i.test(cleanText(value)) ? cleanText(value) : "";

export type BrandChange = { primary?: string; secondary?: string; font?: string; heading_font?: string; logo_shape?: string; logo_fill?: string };

/** A branding record with a change in it, or what is wrong with the change. Everything not named stays as it is. */
export function applyBrandChange(branding: JsonObject, change: BrandChange, current: JsonObject = branding): { branding: JsonObject; errors: string[] } {
  const errors: string[] = [];
  const next: JsonObject = { ...branding };
  if (change.primary !== undefined || change.secondary !== undefined) {
    const now = asObject(current.colors);
    const primary = change.primary === undefined ? hex(now.primary) || "#D93025" : hex(change.primary);
    const secondary = change.secondary === undefined ? hex(now.secondary) || "#202124" : hex(change.secondary);
    if (!primary) errors.push("primary: a color like #1D4ED8.");
    if (!secondary) errors.push("secondary: a color like #111827.");
    const rest = (Array.isArray(now.palette) ? now.palette : []).slice(2, 6);
    next.colors = { ...asObject(branding.colors), primary, secondary, accent: primary, palette: [primary, secondary, ...(rest.length ? rest : ["#E8E8E8", "#A0A0A0", "#666666", "#202124"])] };
  }
  if (change.font !== undefined || change.heading_font !== undefined) {
    const typography = { ...asObject(branding.typography) };
    if (change.font !== undefined) {
      const font = fontName(change.font);
      if (!font) errors.push("font: the name of one font.");
      typography.document_font_family = typography.body_font_family = font;
    }
    if (change.heading_font !== undefined) {
      const same = !cleanText(change.heading_font), font = fontName(change.heading_font);
      if (!same && !font) errors.push("heading_font: the name of one font, or empty for the same as the text.");
      typography.display_font_family = typography.heading_font_family = font;
    }
    next.typography = typography;
  }
  if (change.logo_shape !== undefined || change.logo_fill !== undefined) {
    const display = { ...asObject(current.logo_display), ...asObject(branding.logo_display) };
    if (change.logo_shape !== undefined) {
      if (!SHAPES.includes(change.logo_shape)) errors.push(`logo_shape: ${SHAPES.join(", ")}.`);
      display.shape = change.logo_shape === "circle" ? "circle" : "square";
      display.rounded_corners = change.logo_shape === "rounded_square";
    }
    if (change.logo_fill !== undefined) {
      const fill = hex(change.logo_fill);
      if (!fill) errors.push("logo_fill: a color like #FFFFFF.");
      display.background_color = fill;
    }
    next.logo_display = display;
  }
  return { branding: next, errors };
}

/** Writes the change where the brand band writes it: the branch's branding and its presentation style. */
export async function changeBrand(orgId: string, change: BrandChange, branchId = "default", userId = "") {
  const current = await organizationBranding(orgId, branchId);
  const branch = asObject(asObject(await readDocument(orgId, "branch", branchId).catch(() => null)).data);
  const style = asObject(asObject(await readBranchModule(orgId, branchId, "presentation_style").catch(() => null)).data);
  const onBranch = applyBrandChange(asObject(branch.branding), change, current), onStyle = applyBrandChange(asObject(style.branding), change, current);
  if (onBranch.errors.length) return { errors: onBranch.errors, branding: current };
  await upsertDocument(orgId, "branch", { id: branchId, data: { branding: onBranch.branding }, metadata: { source: "assistant" } });
  await saveBranchModule(orgId, branchId, "presentation_style", { data: { branding: onStyle.branding }, metadata: { kind: "branch_presentation_style", source: "assistant" } });
  void publishRealtimeEvent({ organization_id: orgId, topic: BRAND_TOPIC, payload: { branch_id: branchId, by_user_id: userId } }).catch(() => null);
  scheduleOrganizationThumbnails(orgId);
  return { errors: [] as string[], branding: await organizationBranding(orgId, branchId) };
}

export function brandSummary(branding: JsonObject) {
  const colors = asObject(branding.colors), typography = asObject(branding.typography), display = asObject(branding.logo_display);
  return {
    primary: hex(colors.primary) || "#D93025", secondary: hex(colors.secondary) || "#202124",
    font: cleanText(typography.document_font_family) || "Montserrat",
    heading_font: cleanText(typography.display_font_family) || "the same as the text",
    has_logo: !!(cleanText(branding.logo) || cleanText(branding.logo_url)),
    logo_shape: display.shape === "circle" ? "circle" : display.rounded_corners === false ? "square" : "rounded_square"
  };
}

const branchOf = (run: AgentRun) => cleanText(asObject(run.scratch).branchId) || "default";
function guarded(execute: (run: AgentRun, args: JsonObject) => Promise<unknown>): AgentTool["execute"] {
  return async (run, args) => {
    try {
      if (!run.ctx) throw forbidden("brand_user", "A signed-in user is required to change the brand.");
      return await execute(run, args);
    } catch (error) { return toolError(errorMessage(error)); }
  };
}

export const brandTools: AgentTool[] = [
  {
    name: "brand_get",
    description: "Read the company's brand: its main and second color, its fonts, whether it has a logo and the logo's shape.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    permission: BRAND_PERMISSION,
    publication: { effect: "read" as const },
    execute: guarded(async (run) => brandSummary(await organizationBranding(run.orgId, branchOf(run))))
  },
  {
    name: "brand_change",
    description: "Change the company's brand: primary and secondary colors (#RRGGBB), font (the text), heading_font (empty = the same as the text), logo_shape and logo_fill. Give only what changes. It applies at once everywhere the brand is used: websites, forms, the customer portal, and every document theme color that follows the brand (new documents; ones already made keep their look). For how documents alone look, change the theme instead (document_theme_change). The logo picture is uploaded by the person in Templates › Brand.",
    parameters: {
      type: "object",
      properties: {
        primary: { type: "string" }, secondary: { type: "string" }, font: { type: "string" }, heading_font: { type: "string" },
        logo_shape: { type: "string", enum: SHAPES }, logo_fill: { type: "string", description: "The color behind a see-through logo." }
      },
      required: [],
      additionalProperties: false
    },
    permission: BRAND_PERMISSION,
    gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const,
    execute: guarded(async (run, args) => {
      if (!Object.keys(args).length) return { ok: false, errors: ["Say what to change."] };
      const { errors, branding } = await changeBrand(run.orgId, args as BrandChange, branchOf(run), run.ctx?.userId || "");
      return errors.length ? { ok: false, errors } : { ok: true, brand: brandSummary(branding) };
    })
  }
];
