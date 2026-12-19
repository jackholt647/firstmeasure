// The document style tools (GP-335, for the agentic proposal, GP-317): which style (document theme) a document has, the
// styles it can have, and changing it. A style is applied the way the documents app's theme switch does
// (libraries/apps/documents/project.js openThemeMenu): the document's `theme_ref` is set, and rendering lays the pages
// out with the style (FMDocModel.applyThemeLayout). Every write is patchDocumentInstance, so history, department access and
// signing locks apply. The browser's picker (libraries/apps/documents/style-picker.js) applies a click the same way.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { pushWidgetRender } from "../flows/agentic.js";
import { libraryThemeStyles } from "./library-copies.js";
import { patchDocumentInstance, requireDocumentDepartmentAccess, typeDefinitionFor } from "./service.js";
import { listDocumentThemes, readDocumentInstance } from "./storage.js";
import { documentStyleStatus } from "./style-pins.js";

const PERMISSION = "view_projects";
/** The agentic flows whose conversations are about a document: `agentic-flow:<flow id>:<document id>`. */
const SUBJECT = /^agentic-flow:[^:]+:(.+)$/;

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("document_style_user", "A signed-in user is required to change a document's style.");
  if (!hasPermission(run.ctx, PERMISSION)) throw forbidden("document_style_permission", "Changing a document's style needs access to projects.");
  return run.ctx;
}
/** The document named, or the one the conversation is about (as proposal-assistant.ts documentIdOf). */
export function styleDocumentIdOf(run: AgentRun, args: JsonObject) {
  const named = cleanText(args.document_id);
  if (named) return named;
  return SUBJECT.exec(cleanText(run.scratch.threadSubjectId || run.subjectId))?.[1] || "";
}

/**
 * The styles an organization offers, in order: the library's (Triangles, Margin, Clean, Blank, named as its copy
 * names them), then its own themes (one it made, the Custom style), never archived ones.
 */
export async function documentStyles(orgId: string) {
  const themes = await listDocumentThemes(orgId).catch(() => [] as JsonObject[]);
  const byId = new Map(themes.map((theme) => [cleanText(theme.id), theme]));
  const library = libraryThemeStyles().map(({ id, data }) => ({ id, name: cleanText(byId.get(id)?.name) || cleanText(data.name) || id, library: true }));
  const libraryIds = new Set(library.map((entry) => entry.id));
  const own = themes.filter((theme) => cleanText(theme.id) && !libraryIds.has(cleanText(theme.id)) && Number(theme.current_version || 0) > 0)
    .map((theme) => ({ id: cleanText(theme.id), name: cleanText(theme.name) || cleanText(theme.id), library: false }));
  return [...library, ...own];
}

/** The style a document is drawn in: its own, else its type's default (documents/service.ts resolveInstanceTheme). */
export function documentStyleId(document: JsonObject) {
  return cleanText(asObject(document.theme_ref).theme_id) || cleanText(typeDefinitionFor(cleanText(document.document_type)).default_theme_id) || "thm_margin";
}

/**
 * The patch that puts a document in a style: its `theme_ref`. The style lays the pages out when they render
 * (FMDocModel.applyThemeLayout: margins, orientation, regions clear of artwork), so nothing else changes.
 */
export async function documentStylePatch(_orgId: string, _document: JsonObject, themeId: string): Promise<JsonObject> {
  // No version: the document pins the style's newest (patchDocumentInstance, style-pins.ts).
  return { theme_ref: { theme_id: themeId } };
}

async function readStyled(run: AgentRun, args: JsonObject) {
  const ctx = auth(run);
  const id = styleDocumentIdOf(run, args);
  if (!id) throw new Error("Say which document (document_id).");
  const document = await readDocumentInstance(ctx.orgId, id);
  requireDocumentDepartmentAccess(ctx, document, PERMISSION);
  return { ctx, id, document };
}

function tool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return { name, description, parameters: { type: "object", properties, required, additionalProperties: false }, permission: PERMISSION, ...(effect === "read" ? { publication: { effect: "read" as const } } : {}),
    async execute(run, args, key) { try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); } } };
}
const documentId = { type: "string", description: "The document's id. Default: the one this conversation is about." };

export const documentStyleTools: AgentTool[] = [
  tool("proposal_builder_styles", "The styles a document can have (themes: id and name, the library's Triangles, Margin (the left rail), Clean and Blank, then the organization's own) and the one it has now (current: its id and name).", { document_id: documentId }, [], "read", async (run, args) => {
    const { ctx, document } = await readStyled(run, args);
    const themes = await documentStyles(ctx.orgId);
    const current = documentStyleId(document);
    const status = await documentStyleStatus(ctx.orgId, document).catch(() => null);
    return {
      current: { id: current, name: themes.find((theme) => theme.id === current)?.name || current, version: status?.theme.version ?? null, latest_version: status?.theme.latest_version ?? null },
      newer_theme_version: status?.theme.newer === true,
      newer_branding: status?.branding.newer === true,
      themes: themes.map(({ id, name }) => ({ id, name }))
    };
  }),
  tool("proposal_builder_style", "Put a document in another style (theme_id: one of proposal_builder_styles' themes), as choosing a style in the document editor does: its page is refitted to the style's margins. Shows the preview.", {
    document_id: documentId,
    theme_id: { type: "string", description: "The style's id (from proposal_builder_styles, e.g. thm_triangles, thm_margin, thm_clean, thm_blank)." }
  }, ["theme_id"], "write", async (run, args) => {
    const { ctx, id, document } = await readStyled(run, args);
    const themes = await documentStyles(ctx.orgId);
    const wanted = cleanText(args.theme_id);
    const theme = themes.find((entry) => entry.id === wanted) || themes.find((entry) => entry.name.toLowerCase() === wanted.toLowerCase());
    if (!theme) return toolError(`There is no style "${wanted}". The styles: ${themes.map((entry) => `${entry.name} (${entry.id})`).join(", ")}.`);
    if (documentStyleId(document) === theme.id && cleanText(asObject(document.theme_ref).theme_id)) return { ok: true, unchanged: true, current: { id: theme.id, name: theme.name } };
    const saved = await patchDocumentInstance(ctx.orgId, id, await documentStylePatch(ctx.orgId, document, theme.id), ctx);
    run.changeLog.push(`Changed the document's style to ${theme.name}.`);
    pushWidgetRender(run, { widget: "preview", open: true, inline: true, title: cleanText(saved.title) || "Document", rows: [{ label: "Style", value: theme.name }] });
    return { ok: true, current: { id: theme.id, name: theme.name } };
  }),
  tool("proposal_builder_style_update", "Move a document to the newest version of its style and the company's current branding (colors, logo). A document keeps the style version and branding it was made with until this is asked for; proposal_builder_styles says whether newer ones exist. Not for a signed document. Shows the preview.", {
    document_id: documentId
  }, [], "write", async (run, args) => {
    const { ctx, id, document } = await readStyled(run, args);
    const before = await documentStyleStatus(ctx.orgId, document);
    if (!before.newer_available && Number(before.theme.version || 0) > 0 && before.branding.branding_id) return { ok: true, unchanged: true, theme_version: before.theme.version };
    const saved = await patchDocumentInstance(ctx.orgId, id, { style_update: true }, ctx);
    const theme = asObject(saved.theme_ref);
    run.changeLog.push("Moved the document to its style's newest version and the current branding.");
    pushWidgetRender(run, { widget: "preview", open: true, inline: true, title: cleanText(saved.title) || "Document", rows: [{ label: "Style version", value: String(theme.version || "") }] });
    return { ok: true, theme_version: Number(theme.version || 0) || null, branding_updated: before.branding.newer };
  })
];

export const documentStyleInstructions = `proposal_builder_styles lists a document's styles and the one it has; proposal_builder_style changes it. A document keeps the style version and branding it was made with: publishing a style or changing the company's colors or logo changes only documents made afterwards. When the person wants an existing document to follow such a change, proposal_builder_style_update moves it to the newest. Call the styles by their names, never their ids.`;
