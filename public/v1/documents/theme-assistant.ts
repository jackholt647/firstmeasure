// Document themes in the shared FirstMate assistant.
//
// There is no separate theme agent. The global assistant gets these tools, so "let's edit the theme for proposals",
// "change the primary color to red" or "make pricing pages landscape" work from the dock, any side chat and the
// Template Studio's theme workspace alike. A change is saved as the theme's draft (documents/theme-drafts.ts), which
// every open theme widget follows live; customers see it once the theme is published. document_theme_show puts the
// theme widgets (documents.theme_editor / _preview / _settings in platform-widgets/catalog.json) beside the
// conversation; the theme workspace (the agentic flow theme_edit, documents/theme-flow.ts) already shows them.

import { panelEnvelope } from "../agents/panels.js";
import { authorizePanelWidget } from "../agents/platform_tools.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { pushWidgetRender } from "../flows/agentic.js";
import { noteChange, noteDone, registerEditorRestore, rememberEdit, summarized, takeSummary, undoing } from "../flows/editor-assistant.js";
import { applyThemeSettings, layoutSummary, THEME_GUIDE, themeDefinitionProblems, themePagePictures } from "./agent/theme_tools.js";
import { DOCUMENT_CAPABILITIES } from "./capability_policy.js";
import { findTheme, publishThemeDraft, readThemeForEditing, saveThemeDraft, THEME_EDIT_PERMISSION } from "./theme-drafts.js";
import { listDocumentThemes } from "./storage.js";
import { readThumbnailChoice, setThumbnail } from "./thumbnails.js";
import { ensureDefaultDocumentAssets } from "./library-copies.js";

// The theme workspace's flow registers its context, opening and reopen lines with this import.
import { THEME_EDIT_FLOW_ID } from "./theme-flow.js";

/** The theme workspace's conversation: `agentic-flow:theme_edit:<theme id>` (documents/theme-flow.ts). */
export const THEME_EDIT_SUBJECT = `agentic-flow:${THEME_EDIT_FLOW_ID}:`;
const GROUPS = ["designs", "layout", "colors", "fonts", "text", "table"];
const DESIGNS = ["default", "cover", "pricing", "signature"];

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("themes_user", "A signed-in user is required to work with themes.");
  return run.ctx;
}
const subjectOf = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId);
/** In the theme workspace the widgets are already beside the conversation, about this theme. */
const workspaceTheme = (run: AgentRun) => subjectOf(run).startsWith(THEME_EDIT_SUBJECT) ? subjectOf(run).slice(THEME_EDIT_SUBJECT.length) : "";

/** The theme a tool is about: its id or name, else the workspace's theme. */
async function themeArg(run: AgentRun, args: JsonObject) {
  const wanted = cleanText(args.theme) || workspaceTheme(run);
  if (!wanted) throw new Error("Say which theme: call document_themes_list and pass its id or name as theme.");
  const theme = await findTheme(run.orgId, wanted);
  if (!theme) throw new Error(`There is no theme "${wanted}". Call document_themes_list.`);
  return cleanText(theme.id);
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name,
    description,
    parameters: { type: "object", properties: write ? summarized(properties) : properties, required, additionalProperties: false },
    permission: THEME_EDIT_PERMISSION,
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) {
      try {
        if (run.ctx && !(await can(run.ctx, DOCUMENT_CAPABILITIES.themeAuthoring).catch(() => false))) return toolError("Document themes are not available to this user.");
        return await execute(run, write ? takeSummary(run, args) : args, key);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

const themeProp = { type: "string", description: "The theme's id or name. Leave out in the theme workspace, which is about one theme." };
const thumbnailProp = {
  type: "object",
  description: "The theme's picture in the Themes list. It is drawn from the theme again by itself after every change; give this only to choose which page design it shows (design) or to draw it again now (redraw:true). Applies at once, published or not.",
  properties: { design: { type: "string", enum: DESIGNS }, redraw: { type: "boolean" } },
  additionalProperties: false
};
const summary = (editing: Awaited<ReturnType<typeof readThemeForEditing>>) => ({
  theme_id: cleanText(editing.theme.id),
  name: cleanText(editing.theme.name),
  status: cleanText(editing.theme.status),
  has_unpublished_changes: editing.has_draft,
  colors: asObject(asObject(editing.definition.tokens).colors),
  fonts: asObject(asObject(editing.definition.tokens).fonts),
  text_styles: asObject(editing.definition.type_styles),
  page_designs: layoutSummary(editing.definition)
});

/** Puts the theme widgets beside the conversation (not in the theme workspace, where they already are). */
async function present(run: AgentRun, themeId: string, title: string, view: string, groups: string[], open: string[], design: string) {
  if (workspaceTheme(run) === themeId) {
    // The workspace shows the pair already: point its widget at what was asked for (its refresh(render) reads `set`).
    pushWidgetRender(run, { widget: "theme", open: true, set: { view, ...(groups.length ? { groups: groups.join(",") } : {}), ...(open.length ? { open: open.join(",") } : {}), ...(design ? { design } : {}) } });
    return "The theme's preview and settings are already on screen.";
  }
  const id = view === "preview" ? "documents.theme_preview" : view === "settings" ? "documents.theme_settings" : "documents.theme_editor";
  const config: JsonObject = { theme_id: themeId };
  if (design) config.design = design;
  if (view !== "preview") {
    if (groups.length) config.groups = groups;
    if (open.length) config.open = open;
  }
  const key = `theme-${view}-${themeId}-${groups.join("-")}`.slice(0, 60);
  if (run.renders.some((render) => asObject(render).key === key)) return "Already shown.";
  const widget = await authorizePanelWidget(run, { id, version: "1", target: { scope: "organization", organizationId: run.orgId }, config });
  run.renders.push(panelEnvelope({ title: view === "preview" ? `${title} preview` : view === "settings" ? `${title} settings` : title, key }, [widget]));
  return "Shown beside the conversation.";
}

const UNDO_KIND = "document_theme";
/** Saves what a tool changed as the theme's draft, on the revision it read; the reply's Undo puts it back. */
async function save(run: AgentRun, editing: Awaited<ReturnType<typeof readThemeForEditing>>, definition: JsonObject, note: string) {
  const themeId = cleanText(editing.theme.id), offer = undoing(run, UNDO_KIND, themeId, editing.revision);
  const saved = await saveThemeDraft(auth(run), themeId, definition, { expected_revision: editing.revision || undefined });
  await rememberEdit(run, UNDO_KIND, themeId, editing.definition, saved.revision, offer);
  noteChange(run, note);
  return saved;
}
registerEditorRestore(UNDO_KIND, async (run, themeId, definition) => ({ revision: (await save(run, await readThemeForEditing(run.orgId, themeId), definition, "")).revision }));

const list = (value: unknown, allowed: string[]) => (Array.isArray(value) ? value : []).map((entry) => cleanText(entry)).filter((entry) => allowed.includes(entry));

export const themeTools: AgentTool[] = [
  tool("document_themes_list", "List this company's document themes (how proposals, estimates and other documents look and how their pages are laid out), with which have unpublished changes.", {}, [], false, async (run) => {
    await ensureDefaultDocumentAssets(run.orgId);
    const themes = await listDocumentThemes(run.orgId);
    return { themes: themes.map((theme) => ({ theme_id: cleanText(theme.id), name: cleanText(theme.name), status: cleanText(theme.status), has_unpublished_changes: Object.keys(asObject(asObject(theme.draft).definition)).length > 0 })) };
  }),
  tool("document_theme_get", "Read a document theme as it is being edited (its unpublished changes included): colors, fonts, text styles and each page design's layout (orientation, paper, margins after the room its artwork claims). full:true also returns the complete definition.", { theme: themeProp, full: { type: "boolean" } }, [], false, async (run, args) => {
    const editing = await readThemeForEditing(run.orgId, await themeArg(run, args));
    return { ...summary(editing), thumbnail_design: (await readThumbnailChoice(run.orgId, "theme", cleanText(editing.theme.id))).design || "default", ...(args.full === true ? { definition: editing.definition } : {}) };
  }),
  tool("document_theme_show",
    "Put a document theme's widgets beside the conversation: view \"editor\" (the default) shows sample pages where the person clicks a heading, a table, a margin or the artwork to change it, with its settings beside it, \"preview\" only the preview, \"settings\" only the settings. groups limits the settings to those groups (\"just the colors\" = [\"colors\"]); open goes straight to those settings; design opens it on that page design. Not needed to change a setting: document_theme_change works without anything open, and open widgets follow it.",
    { theme: themeProp, view: { type: "string", enum: ["editor", "preview", "settings"] }, groups: { type: "array", items: { type: "string", enum: GROUPS }, description: "designs = page designs and variants, layout = orientation and margins, colors, fonts, text = heading, paragraph and total styles, table = table headers." }, open: { type: "array", items: { type: "string", enum: GROUPS } }, design: { type: "string", enum: DESIGNS } }, [], false,
    async (run, args) => {
      const themeId = await themeArg(run, args);
      const editing = await readThemeForEditing(run.orgId, themeId);
      const view = cleanText(args.view) || "editor";
      const note = await present(run, themeId, cleanText(editing.theme.name) || "Theme", view, list(args.groups, GROUPS), list(args.open, GROUPS), DESIGNS.includes(cleanText(args.design)) ? cleanText(args.design) : "");
      return { ok: true, theme_id: themeId, name: cleanText(editing.theme.name), note };
    }),
  tool("document_theme_change",
    "Change a document theme's settings. Give only what changes. Saved as the theme's unpublished draft at once (any open theme widget shows it); documents use it after document_theme_publish. colors/fonts/spacing merge into the theme's tokens; text_styles merge per style (h1, h2, body, caption, legal, total: { family, size_pt, weight, color }); pages changes page designs: design \"default\" (every page) or a variant (\"cover\", \"pricing\", \"signature\"; changing one turns it on, made from the default design the first time; enabled:false turns it off so those pages use the default design), with orientation, margins_pt (any of top/right/bottom/left in points, 72 = 1 inch), clear_artwork (artwork along a page edge widens that margin so content stays clear), artwork_gap_pt, name, artwork (the design's complete artwork: document nodes framed in points on a portrait letter page 612x792; re-placed for landscape). Returns each design's resulting layout.",
    {
      theme: themeProp,
      colors: { type: "object", description: "Color tokens, e.g. { \"primary\": \"#c81e1e\", \"accent\": \"#9ca3af\", \"text\": \"#111827\", \"muted\": \"#667085\" }. table_header fills every table's header row and table_header_text colors its words (empty string: back to the template's own). \"brand.primary\" or \"brand.secondary\" makes a color follow the company's brand; a literal color stops it.", additionalProperties: { type: "string" } },
      fonts: { type: "object", description: "{ \"display\": CSS font-family for headings, \"body\": CSS font-family for text }.", additionalProperties: { type: "string" } },
      spacing: { type: "object", description: "Spacing tokens in points, e.g. { \"gap_pt\": 12 }.", additionalProperties: { type: "number" } },
      text_styles: { type: "object", description: "Per style: { family (var(--fm-display-font) | var(--fm-body-font) | a font), size_pt, weight (100-900), color (var(--fm-text) | var(--fm-primary) | var(--fm-accent) | var(--fm-color-muted) | a color) }.", additionalProperties: { type: "object" } },
      pages: {
        type: "array",
        items: {
          type: "object",
          properties: {
            design: { type: "string", enum: DESIGNS },
            enabled: { type: "boolean" },
            orientation: { type: "string", enum: ["portrait", "landscape"] },
            margins_pt: { type: "object", properties: { top: { type: "number" }, right: { type: "number" }, bottom: { type: "number" }, left: { type: "number" } }, additionalProperties: false },
            clear_artwork: { type: "boolean" },
            artwork_gap_pt: { type: "number" },
            name: { type: "string" },
            artwork: { type: "array", items: { type: "object" } }
          },
          required: ["design"],
          additionalProperties: false
        }
      },
      thumbnail: thumbnailProp
    }, [], true,
    async (run, args) => {
      const themeId = await themeArg(run, args);
      const editing = await readThemeForEditing(run.orgId, themeId);
      const { theme: _theme, thumbnail: picture, ...changes } = args;
      const drawThumbnail = async () => picture === undefined ? {} : { thumbnail: await setThumbnail(auth(run), "theme", themeId, { design: cleanText(asObject(picture).design) || undefined, redraw: asObject(picture).redraw === true }) };
      // Only the thumbnail: the theme itself is not touched, so it gets no unpublished change.
      if (picture !== undefined && !Object.keys(changes).length) return { ok: true, theme_id: themeId, ...(await drawThumbnail()) };
      const { definition, errors } = applyThemeSettings(editing.definition, changes);
      if (errors.length) return { ok: false, errors };
      const saved = await save(run, editing, definition, "Changed the theme.");
      return { ok: true, theme_id: themeId, published: false, note: "Saved as an unpublished change; open theme widgets show it.", page_designs: layoutSummary(saved.definition), ...(await drawThumbnail()) };
    }),
  tool("document_theme_replace", "Replace a document theme's whole definition (tokens, type_styles, page_masters, widget_skins), for changes document_theme_change cannot express. Start from document_theme_get with full:true and keep everything you were not asked to change. Saved as the unpublished draft. Returns {ok:false, errors} to fix and retry.",
    { theme: themeProp, definition: { type: "string", description: "The full theme definition as a JSON string." } }, ["definition"], true,
    async (run, args) => {
      const themeId = await themeArg(run, args);
      const definition = parseJsonArg(args.definition, "definition");
      const errors = themeDefinitionProblems(definition);
      if (errors.length) return { ok: false, errors };
      const saved = await save(run, await readThemeForEditing(run.orgId, themeId), definition, "Changed the theme.");
      return { ok: true, theme_id: themeId, published: false, page_designs: layoutSummary(saved.definition) };
    }),
  tool("document_theme_view_pages", "Look at a document theme (its unpublished changes included) on the sample proposal, drawn exactly as a PDF is: one picture per page design asked for (default = an ordinary page; cover, pricing, signature). Look after every layout or artwork change: content must sit clear of the artwork and inside the margins.",
    { theme: themeProp, designs: { type: "array", items: { type: "string", enum: DESIGNS } } }, [], false,
    async (run, args) => {
      const editing = await readThemeForEditing(run.orgId, await themeArg(run, args));
      const rendered = await themePagePictures(run.orgId, editing.definition, list(args.designs, DESIGNS));
      if (!rendered.images.length) return toolError(rendered.error || "Nothing was drawn.");
      return { shown: rendered.images.map((entry) => entry.page), model_images: rendered.images.map((entry) => entry.image) };
    }),
  tool("document_theme_publish", "Publish a document theme's unpublished changes: every document that uses the theme looks this way from then on. Only when the person asks to publish.", { theme: themeProp }, [], true, async (run, args) => {
    const themeId = await themeArg(run, args);
    const ctx = auth(run);
    if (!hasPermission(ctx, THEME_EDIT_PERMISSION)) return toolError("Company settings permission is required to publish a theme.");
    const editing = await readThemeForEditing(run.orgId, themeId);
    if (!editing.has_draft) return { ok: true, theme_id: themeId, note: "There were no unpublished changes." };
    const published = await publishThemeDraft(ctx, themeId);
    noteDone(run, `Published the theme ${cleanText(published.theme.name)}.`);
    return { ok: true, theme_id: themeId, version: Number(published.theme.current_version || 0) };
  })
];

export const themeInstructions = `## Brand
The company's brand is its logo, two colors and fonts, set at the top of Templates › Brand: read it with brand_get, change it with brand_change. It applies at once to websites, forms and the portal, and document themes take their colors from it unless a theme color was set apart. "Our color is navy" is the brand; "make table headers navy" is a theme.
## Document themes
A document theme decides how the company's documents (proposals, estimates, invoices, contracts) look and how their pages are laid out: colors, fonts, heading and paragraph styles, and page designs: the default page plus optional cover, pricing and signature designs, each with its own orientation, margins and artwork. Find a theme with document_themes_list and read it with document_theme_get. Change it with document_theme_change (document_theme_replace only for what that cannot express): no widget needs to be open, the change is saved at once as an unpublished draft, and any theme widget already open shows it. When someone wants to edit or look at a theme, call document_theme_show (view editor to change it by clicking on sample pages; settings with groups for one part, e.g. just the colors; preview alone to look). After a layout or artwork change, check it with document_theme_view_pages. "Make it look like this photo" (or a logo, a brochure, a website): look at the picture they attached, take its real colors as hex (the strongest one is primary, a second one accent, its darkest readable one text) and the closest fonts, change the theme with those in one go, look at the pages and say which colors you took; keep words readable on their background. Each theme's picture in the Themes list is drawn from the theme again by itself after a change; document_theme_change's thumbnail option chooses which page design it shows ("use the cover page for the thumbnail") or draws it again. Documents use the changes only after document_theme_publish, which you call only when the person asks to publish; say that the changes are unpublished until then. Describe changes in plain language, never as JSON or field names.
${THEME_GUIDE.replace(/^## Themes\n/, "")}`;
