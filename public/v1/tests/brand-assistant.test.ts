// The assistant's brand and theme changes (documents/brand-assistant.ts, documents/agent/theme_tools.ts), without a store.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { JsonObject } from "../agents/util.js";
import { applyThemeSettings } from "../documents/agent/theme_tools.js";
import { applyBrandChange, brandSummary, brandTools } from "../documents/brand-assistant.js";

test("a brand change keeps everything it does not name", () => {
  const before = { logo: "/logo.svg", colors: { primary: "#992244", secondary: "#123456", palette: ["#992244", "#123456", "#AAAAAA", "#BBBBBB", "#CCCCCC", "#DDDDDD"], custom: "kept" }, typography: { document_font_family: "Lato", other: "kept" } };
  const { branding, errors } = applyBrandChange(before, { primary: "0f766e", heading_font: "Playfair Display", logo_shape: "rounded_square" });
  assert.deepEqual(errors, []);
  assert.deepEqual(branding, {
    logo: "/logo.svg",
    colors: { primary: "#0F766E", secondary: "#123456", accent: "#0F766E", palette: ["#0F766E", "#123456", "#AAAAAA", "#BBBBBB", "#CCCCCC", "#DDDDDD"], custom: "kept" },
    typography: { document_font_family: "Lato", other: "kept", display_font_family: "Playfair Display", heading_font_family: "Playfair Display" },
    logo_display: { shape: "square", rounded_corners: true }
  });
  assert.equal(brandSummary(branding).logo_shape, "rounded_square");
  assert.equal((applyBrandChange(branding, { heading_font: "" }).branding.typography as JsonObject).display_font_family, "");
});

test("a brand change that makes no sense is refused in words", () => {
  assert.deepEqual(applyBrandChange({}, { primary: "reddish", font: "a;b}", logo_shape: "star" }).errors.map((line) => line.split(":")[0]), ["primary", "font", "logo_shape"]);
  for (const tool of brandTools) assert.equal(tool.permission, "manage_company_settings");
});

test("the assistant sets table headers, the total and colors that follow the brand", () => {
  const theme = { tokens: { colors: { primary: "#1d4ed8", table_header: "#eeeeee" } }, type_styles: {}, page_masters: [{ id: "m", match: { role: "*" }, chrome: [], content_inset: {} }] };
  const one = applyThemeSettings(theme, { colors: { primary: "brand.primary", accent: "brand.secondary" }, text_styles: { total: { size_pt: 20 } } });
  assert.deepEqual(one.errors, []);
  assert.deepEqual((one.definition.tokens as JsonObject).colors, { primary: { from: "org.branding.colors.primary", fallback: "#1d4ed8" }, table_header: "#eeeeee", accent: { from: "org.branding.colors.secondary", fallback: "#202124" } });
  assert.deepEqual(one.definition.type_styles, { total: { size_pt: 20 } });
  assert.equal("table_header" in ((applyThemeSettings(theme, { colors: { table_header: "" } }).definition.tokens as JsonObject).colors as JsonObject), false);
});
