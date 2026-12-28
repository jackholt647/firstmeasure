// The theme workspace (config `flow_template/theme_edit`): a document theme opened in Template Studio › Themes is an
// agentic workspace about that theme (subject `theme`, one conversation per theme): the conversation on the left, and
// beside it the theme widgets (libraries/platform-widgets/theme-widgets.js): the page preview and the settings, the same
// widgets the assistant opens anywhere with document_theme_show. The agent changes the theme with the shared
// assistant's document_theme_* tools (documents/theme-assistant.ts); every change is saved as the theme's draft and the
// widgets follow it live. Here: what the agent is told about the theme on every turn, its opening line and the answers
// offered to tap.

import { asObject, cleanText } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../flows/agentic.js";
import { layoutSummary } from "./agent/theme_tools.js";
import { readThemeForEditing } from "./theme-drafts.js";

export const THEME_EDIT_FLOW_ID = "theme_edit";

const read = (ctx: PlatformAuthContext, themeId: string) => themeId ? readThemeForEditing(ctx.orgId, themeId).catch(() => null) : Promise.resolve(null);
const REPLIES = ["Use my brand colors", "Make pricing pages landscape", "Add a cover page design"];

function opening(name: string) {
  return { content: `This is ${name}. Tell me how your documents should look (colors, fonts, margins, a cover or pricing page of their own) and I'll change it here, or change anything yourself on the right.`,
    suggested_replies: REPLIES, composer_placeholder: "Say what to change..." };
}

export async function themeContext(ctx: PlatformAuthContext, themeId: string) {
  const editing = await read(ctx, themeId);
  if (!editing) return "";
  const tokens = asObject(editing.definition.tokens);
  const designs = layoutSummary(editing.definition).map((design) => `${design.role === "*" ? "default" : design.role}${design.enabled ? "" : " (off)"}: ${design.orientation}, margins ${["top", "right", "bottom", "left"].map((side) => Math.round(Number(asObject(design.margins_pt)[side]) || 0)).join("/")} pt`).join("; ");
  return `The open theme: "${cleanText(editing.theme.name)}" (theme_id ${cleanText(editing.theme.id)}), ${cleanText(editing.theme.status) || "draft"}${editing.has_draft ? ", with changes not published yet" : ""}.
Colors: ${JSON.stringify(asObject(tokens.colors))}. Fonts: ${JSON.stringify(asObject(tokens.fonts))}. Page designs: ${designs}.

You are beside this theme in Templates. Its widget is on the right: a sample page (a strip under it switches between a proposal's cover, page, pricing and signature, an invoice and a website) where the person clicks a heading, a table, the total, a margin or the artwork and its setting opens beside the page; margins can be dragged. What you change shows there at once and glows. Change the theme with document_theme_change (document_theme_replace only for what it cannot express): every change is saved as an unpublished draft and shows in the preview at once, so say in one line what you changed. To point the widget at something (settings: layout, colors, fonts, text, table; or a page design) call document_theme_show with groups or design. The website page shows the company's brand colors, which websites follow: brand_change sets those. After a layout or artwork change, look with document_theme_view_pages. Publish (document_theme_publish) only when they ask; until then documents keep the published theme, and documents already sent never change. Keep replies to one to three short sentences in plain words: never ids, field names or JSON, and never say AI.`;
}

registerAgenticOpening(THEME_EDIT_FLOW_ID, async (ctx, subject, lines) => {
  const editing = await read(ctx, cleanText((subject as { theme_id?: string }).theme_id));
  return editing ? [opening(cleanText(editing.theme.name) || "your theme")] : lines;
});
registerAgenticContext(THEME_EDIT_FLOW_ID, (ctx, about) => themeContext(ctx, cleanText(about.theme_id)));
registerAgenticReopen(THEME_EDIT_FLOW_ID, async (ctx, { record }) => {
  const editing = await read(ctx, record);
  return editing ? { content: `What would you like to change on ${cleanText(editing.theme.name) || "this theme"}?`, suggested_replies: REPLIES, composer_placeholder: "Say what to change..." } : null;
});
registerAgenticDone(THEME_EDIT_FLOW_ID, () => true);
