// Where a placed widget's definition comes from (docs/architecture/document-widgets.md, "Versions and the library"):
// `fm.<name>@<version>` is a config library entry (`document_widget/<name>-<version>`), `org.<id>@<version>` a
// published version in the organization's own library. Both are immutable once published, so `id@version` always means
// the same widget. Platform widgets (`doc.*`) are code in libraries/doc-widgets and are not found here.

import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, notFound } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { libraryData, libraryEntries } from "../../config-library/library.js";
import { archiveDocumentWidget, createDocumentWidget, listDocumentWidgets, patchDocumentWidget, publishDocumentWidget, readDocumentWidget, readDocumentWidgetVersion } from "../storage.js";
import { documentWidgetDefinitionSchema, type DocumentWidgetDefinition } from "./definition.js";
import { checkWidget } from "./run.js";

export const DOCUMENT_WIDGET_KIND = "document_widget";
/** `org.<id>@0` is the organization's unpublished draft: previews only, never on a saved template. */
export const DRAFT_VERSION = 0;

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();

export const isCustomWidget = (id: string) => id.startsWith("fm.") || id.startsWith("org.");
export function widgetRef(ref: string): { id: string; version: number } {
  const at = ref.lastIndexOf("@");
  return at < 0 ? { id: ref, version: 1 } : { id: ref.slice(0, at), version: Number(ref.slice(at + 1)) || 0 };
}
const entryOf = (id: string) => { const at = id.lastIndexOf("-"); return { id: `fm.${id.slice(0, at)}`, version: Number(id.slice(at + 1)) }; };

/** The definition a placed widget names; null when there is none. */
export async function widgetDefinition(orgId: string, id: string, version: number): Promise<DocumentWidgetDefinition | null> {
  if (id.startsWith("fm.")) return libraryData<DocumentWidgetDefinition>(DOCUMENT_WIDGET_KIND, `${id.slice(3)}-${version}`);
  if (!id.startsWith("org.")) return null;
  const assetId = id.slice(4);
  const definition = version === DRAFT_VERSION
    ? obj(obj((await readDocumentWidget(orgId, assetId).catch(() => null))?.draft).definition)
    : obj((await readDocumentWidgetVersion(orgId, assetId, version).catch(() => null))?.definition);
  const parsed = documentWidgetDefinitionSchema.safeParse(definition);
  return parsed.success ? parsed.data : null;
}

export type WidgetListing = { id: string; version: number; source: "library" | "organization"; definition: DocumentWidgetDefinition; has_draft?: boolean; name?: string; versions: number[] };

/** Every widget that can be placed: the newest version of each, the library's and the organization's own. */
export async function listWidgets(orgId: string, options: { retired?: boolean } = {}): Promise<WidgetListing[]> {
  const library = new Map<string, WidgetListing>();
  for (const entry of libraryEntries<DocumentWidgetDefinition>(DOCUMENT_WIDGET_KIND)) {
    const { id, version } = entryOf(entry.id), known = library.get(id);
    const versions = [...(known?.versions || []), version].sort((a, b) => a - b);
    library.set(id, known && known.version > version ? { ...known, versions } : { id, version, source: "library", definition: entry.data, versions });
  }
  const own = await Promise.all((await listDocumentWidgets(orgId)).map(async (row): Promise<WidgetListing | null> => {
    const current = Number(row.current_version || 0), draft = obj(obj(row.draft).definition), hasDraft = Object.keys(draft).length > 0;
    const definition = await widgetDefinition(orgId, `org.${text(row.id)}`, current || DRAFT_VERSION);
    return definition ? { id: `org.${text(row.id)}`, version: current, source: "organization", definition, has_draft: hasDraft, name: text(row.name), versions: Array.from({ length: current }, (_, index) => index + 1) } : null;
  }));
  return [...library.values(), ...own.filter((row): row is WidgetListing => !!row)]
    .filter((row) => options.retired || !row.definition.retired)
    .sort((a, b) => a.definition.title.localeCompare(b.definition.title));
}

/** What a page may know about a widget: everything but its code. */
export function publicDefinition(definition: DocumentWidgetDefinition) {
  const { code: _code, ...rest } = definition;
  return rest;
}

function parse(value: unknown): DocumentWidgetDefinition {
  const parsed = documentWidgetDefinitionSchema.safeParse(value);
  if (!parsed.success) throw badRequest("document_widget_invalid", "The widget is not valid.", { errors: parsed.error.issues.slice(0, 12).map((issue) => `${issue.path.join(".") || "widget"}: ${issue.message}`) });
  return parsed.data;
}

/** Checks a definition and runs every sample; refuses with what to fix. */
export async function requireSoundWidget(value: unknown): Promise<DocumentWidgetDefinition> {
  const definition = parse(value);
  const errors = await checkWidget(definition);
  if (errors.length) throw badRequest("document_widget_invalid", "The widget is not ready.", { errors });
  return definition;
}

/** Saves the organization's widget as a draft: a new one, or the next state of one it has. */
export async function saveWidgetDraft(ctx: PlatformAuthContext, value: unknown, widgetId = "") {
  const definition = await requireSoundWidget(value);
  const draft = { definition, saved_at: new Date().toISOString(), saved_by_user_id: ctx.userId };
  const assetId = widgetId.replace(/^org\./, "");
  if (widgetId && !widgetId.startsWith("org.")) throw badRequest("document_widget_shared", "FirstMate's own widgets are not changed here. Copy it and change the copy.");
  const row = assetId
    ? await patchDocumentWidget(ctx.orgId, assetId, { draft, name: definition.title, description: definition.description }, ctx)
    : await createDocumentWidget(ctx.orgId, { name: definition.title, description: definition.description }, ctx).then((created) => patchDocumentWidget(ctx.orgId, text(created.id), { draft }, ctx));
  return { id: `org.${text(row.id)}`, version: Number(row.current_version || 0), definition };
}

/** Publishes the draft as the widget's next version: from then on it is in the widget section of every template. */
export async function publishWidgetDraft(ctx: PlatformAuthContext, widgetId: string) {
  const assetId = widgetId.replace(/^org\./, "");
  const row = await readDocumentWidget(ctx.orgId, assetId);
  const draft = obj(obj(row.draft).definition);
  if (!Object.keys(draft).length) {
    if (!Number(row.current_version || 0)) throw notFound("document_widget_draft_missing", "There is nothing to publish.");
    return { id: `org.${assetId}`, version: Number(row.current_version), published: false };
  }
  const definition = await requireSoundWidget(draft);
  const published = await publishDocumentWidget(ctx.orgId, assetId, { definition, expected_version: Number(row.current_version || 0) }, ctx);
  return { id: `org.${assetId}`, version: Number(published.current_version || 0), published: true };
}

/** Takes the widget off the list. Templates that use it keep it. */
export const retireWidget = (ctx: PlatformAuthContext, widgetId: string) => archiveDocumentWidget(ctx.orgId, widgetId.replace(/^org\./, ""), ctx);
