// A document theme being edited (docs/architecture/document-themes.md): its published versions are immutable
// (documents/storage.ts), and the edit in progress is the theme's one draft, kept on the theme record (`draft`)
// until it is published or discarded. Everything that edits a theme goes through here: the theme widgets (the
// preview and the settings, wherever they are open), the Template Studio's theme workspace and the assistant's
// document_theme_* tools. Each save tells every open page (realtime topic `documents.theme.<id>`), so an open
// preview follows a change made anywhere, by a person or by the assistant.

import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { themeDefinitionProblems } from "./agent/theme_tools.js";
import { DOCUMENT_CAPABILITIES } from "./capability_policy.js";
import { ensureDefaultDocumentAssets } from "./library-copies.js";
import { themeDefinitionSchema } from "./schemas.js";
import { listDocumentThemes, patchDocumentTheme, publishDocumentTheme, readDocumentTheme, readDocumentThemeVersion } from "./storage.js";

export const THEME_EDIT_PERMISSION = "manage_company_settings";
export const themeTopic = (themeId: string) => `documents.theme.${themeId}`;

export async function requireThemeEditing(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, THEME_EDIT_PERMISSION)) throw forbidden("permission_denied", "Company settings permission is required to change themes.");
  await requireCapability(ctx, DOCUMENT_CAPABILITIES.themeAuthoring);
}

export type ThemeForEditing = {
  theme: JsonObject;
  /** What is being edited: the draft, else the published version. */
  definition: JsonObject;
  published: JsonObject | null;
  has_draft: boolean;
  revision: number;
};

/** A theme as an editor sees it: the draft when there is one, else the published definition. */
export async function readThemeForEditing(orgId: string, themeId: string): Promise<ThemeForEditing> {
  await ensureDefaultDocumentAssets(orgId);
  const theme = await readDocumentTheme(orgId, cleanText(themeId));
  const current = Number(theme.current_version || 0);
  const version = current ? await readDocumentThemeVersion(orgId, cleanText(theme.id), current) : null;
  const published = version ? asObject(asObject(version).definition) : null;
  const draft = asObject(asObject(theme.draft).definition);
  const hasDraft = Object.keys(draft).length > 0;
  const { draft: _draft, ...row } = theme;
  return { theme: row, definition: hasDraft ? draft : published || {}, published, has_draft: hasDraft, revision: Number(theme.revision || 0) };
}

/** Finds a theme by id or by name (case and spacing ignored), among the organization's themes that are not archived. */
export async function findTheme(orgId: string, idOrName: string) {
  const wanted = cleanText(idOrName);
  if (!wanted) return null;
  await ensureDefaultDocumentAssets(orgId);
  const themes = await listDocumentThemes(orgId);
  const plain = (value: unknown) => cleanText(value).toLowerCase().replace(/\s+/g, " ");
  return themes.find((theme) => cleanText(theme.id) === wanted) || themes.find((theme) => plain(theme.name) === plain(wanted)) || null;
}

function announce(ctx: PlatformAuthContext, themeId: string, change: "draft" | "published" | "discarded", revision: number) {
  void publishRealtimeEvent({ organization_id: ctx.orgId, topic: themeTopic(themeId), payload: { theme_id: themeId, change, revision, by_user_id: ctx.userId } }).catch(() => null);
  // Its thumbnail is drawn again, and a published change reaches the templates' (thumbnails.ts imports this file, so it is loaded here on use).
  void import("./thumbnails.js").then((thumbnails) => {
    thumbnails.scheduleThumbnail(ctx.orgId, "theme", themeId);
    if (change === "published") thumbnails.scheduleOrganizationThumbnails(ctx.orgId);
  }).catch(() => null);
}

/** Checks a whole theme definition: the stored shape and the layout rules (a default page design, margins in range). */
export function checkThemeDefinition(definition: JsonObject) {
  const parsed = themeDefinitionSchema.safeParse(definition);
  const errors = parsed.success ? [] : parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
  return [...errors, ...themeDefinitionProblems(definition)];
}

/** Saves the theme's draft. Refused, with the problems, when the definition would not publish. */
export async function saveThemeDraft(ctx: PlatformAuthContext, themeId: string, definition: JsonObject, options: { expected_revision?: number } = {}) {
  await requireThemeEditing(ctx);
  const errors = checkThemeDefinition(definition);
  if (errors.length) throw badRequest("document_theme_invalid", `The theme is not valid: ${errors.join("; ")}`, { errors });
  const theme = await readDocumentTheme(ctx.orgId, themeId);
  const saved = await patchDocumentTheme(ctx.orgId, cleanText(theme.id), {
    draft: { definition, saved_at: new Date().toISOString(), saved_by_user_id: ctx.userId, base_version: Number(theme.current_version || 0) },
    ...(options.expected_revision ? { expected_revision: options.expected_revision } : {})
  }, ctx);
  announce(ctx, cleanText(theme.id), "draft", Number(saved.revision || 0));
  return await readThemeForEditing(ctx.orgId, cleanText(theme.id));
}

export async function discardThemeDraft(ctx: PlatformAuthContext, themeId: string) {
  await requireThemeEditing(ctx);
  const saved = await patchDocumentTheme(ctx.orgId, themeId, { draft: null }, ctx);
  announce(ctx, themeId, "discarded", Number(saved.revision || 0));
  return await readThemeForEditing(ctx.orgId, themeId);
}

/** Publishes the draft (or the definition given) as the theme's next version; documents use it from then on. */
export async function publishThemeDraft(ctx: PlatformAuthContext, themeId: string, definition?: JsonObject) {
  await requireThemeEditing(ctx);
  const editing = await readThemeForEditing(ctx.orgId, themeId);
  const next = definition || editing.definition;
  const errors = checkThemeDefinition(next);
  if (errors.length) throw badRequest("document_theme_invalid", `The theme is not valid: ${errors.join("; ")}`, { errors });
  const theme = await publishDocumentTheme(ctx.orgId, themeId, { definition: next, expected_version: Number(editing.theme.current_version || 0) }, ctx);
  announce(ctx, themeId, "published", Number(theme.revision || 0));
  return await readThemeForEditing(ctx.orgId, themeId);
}

