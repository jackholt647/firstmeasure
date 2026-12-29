// The theme workspace (config `flow_template/theme_edit`): a document theme opened in Template Studio › Themes is an
// agentic workspace about that theme (subject `theme`, one conversation per theme): the conversation on the left, and
// beside it the theme widgets (libraries/platform-widgets/theme-widgets.js): the page preview and the settings, the same
// widgets the assistant opens anywhere with document_theme_show. The agent changes the theme with the shared
// assistant's document_theme_* tools (documents/theme-assistant.ts); every change is saved as the theme's draft and the
// widgets follow it live. Here: what the agent is told about the theme on every turn and what is in it now; its opening
// line and the replies offered to tap are the entry's (flows/editor-assistant.ts).

import { asArray, asObject, cleanText } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { registerEditorFlow, type EditorRecord } from "../flows/editor-assistant.js";
import { layoutSummary } from "./agent/theme_tools.js";
import { readThemeForEditing } from "./theme-drafts.js";

export const THEME_EDIT_FLOW_ID = "theme_edit";

export async function themeRecord(ctx: PlatformAuthContext, themeId: string): Promise<EditorRecord | null> {
  const editing = themeId ? await readThemeForEditing(ctx.orgId, themeId).catch(() => null) : null;
  if (!editing) return null;
  const tokens = asObject(editing.definition.tokens), colors = asObject(tokens.colors), fonts = asObject(tokens.fonts), name = cleanText(editing.theme.name) || "this theme", version = Number(editing.theme.current_version || 0);
  const layouts = layoutSummary(editing.definition), roleOf = (role: string) => role === "*" ? "default" : role;
  const designs = layouts.map((design) => `${roleOf(design.role)}${design.enabled ? "" : " (off)"}: ${design.orientation}, margins ${["top", "right", "bottom", "left"].map((side) => Math.round(Number(asObject(design.margins_pt)[side]) || 0)).join("/")} pt`).join("; ");
  const base = layouts.find((design) => design.role === "*");
  return {
    name,
    facts: {
      designs: layouts.filter((design) => design.enabled).map((design) => roleOf(design.role)), landscape: layouts.filter((design) => design.enabled && design.orientation === "landscape").map((design) => roleOf(design.role)),
      // A literal color no longer follows the company's brand color.
      brand_color: !/^(#|rgb|hsl)/i.test(cleanText(colors.primary)), same_font: cleanText(fonts.display) === cleanText(fonts.body), artwork: asArray(editing.definition.page_masters).some((master) => asArray(asObject(master).chrome).length > 0),
      widest_margin: base ? Math.max(...Object.values(asObject(base.margins_pt)).map((value) => Number(value) || 0)) : 0, published: version > 0, has_draft: editing.has_draft
    },
    context: `The open theme: "${name}" (theme_id ${cleanText(editing.theme.id)}), ${version ? `published as version ${version}` : "never published"}${editing.has_draft ? ", with changes not published yet" : ""}.
Colors: ${JSON.stringify(colors)}. Fonts: ${JSON.stringify(fonts)}. Page designs: ${designs}.

You are beside this theme in Templates. Its widget is on the right: a sample page (a strip under it switches between a proposal's cover, page, pricing and signature, an invoice and a website) where the person clicks a heading, a table, the total, a margin or the artwork and its setting opens beside the page; margins can be dragged. Change the theme with document_theme_change (document_theme_replace only for what that cannot express): every change is saved as an unpublished draft, shows there at once and glows. To point the widget at something (settings: layout, colors, fonts, text, table; or a page design) call document_theme_show with groups or design. The website page shows the company's brand colors, which websites follow: brand_change sets those. After a layout or artwork change, look with document_theme_view_pages. Documents keep the published theme until this one is published (document_theme_publish).`
  };
}
export const themeContext = async (ctx: PlatformAuthContext, themeId: string) => (await themeRecord(ctx, themeId))?.context || "";
registerEditorFlow(THEME_EDIT_FLOW_ID, "theme_id", themeRecord);
