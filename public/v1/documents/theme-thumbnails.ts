// A picture of every document theme (docs/architecture/document-themes.md): one page of the sample proposal drawn with
// the theme by the PDF's own renderer (themePagePictures), so the Themes list shows what documents will look like.
//
// One row per theme in `document_theme_thumbnails`, id = the theme's id: the page design it shows (`design`, chosen by
// the assistant's document_theme_change; the default page otherwise), the picture, and the `key` it was drawn from. The
// key is a hash of everything the picture depends on: the theme as it is being edited, the page design, the company
// brand and how often it was asked to be drawn again (`take`). A picture whose key is not the theme's key now is out of date. It is drawn again a moment after a theme is
// saved, published or discarded, and whenever an out-of-date or missing one is asked for, so a theme that changed any
// other way (a library update, a company rebrand, a copied organization) corrects itself on the next visit.

import { createHash } from "node:crypto";
import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { listDocumentFields, readDocument, upsertDocument } from "../platform/storage.js";
import { DESIGN_NAMES, themePagePictures } from "./agent/theme_tools.js";
import { organizationBranding } from "./theme-defaults.js";
import { readThemeForEditing, requireThemeEditing } from "./theme-drafts.js";

const COLLECTION = "document_theme_thumbnails";
/** Raise when the sample page or the renderer changes enough that every thumbnail should be drawn again. */
const DRAWING = 1;
/** Open theme lists follow this topic: a theme's picture was drawn again. */
export const THEME_THUMBNAILS_TOPIC = "documents.theme_thumbnails";

export type ThemeThumbnail = { key: string; design: string; content_type: string; bytes: Buffer };

const designOf = (row: JsonObject | null) => {
  const design = cleanText(asObject(row).design);
  return (DESIGN_NAMES as readonly string[]).includes(design) ? design : "default";
};

const takeOf = (row: JsonObject | null) => Number(asObject(row).take) || 0;

/** What of the company brand a theme's colors and fonts can follow. */
async function brandOf(orgId: string) {
  const { colors, typography, primary, secondary, accent, font_family } = await organizationBranding(orgId).catch(() => ({}) as JsonObject);
  return { colors, typography, primary, secondary, accent, font_family };
}

const keyFor = (definition: JsonObject, row: JsonObject | null, brand: JsonObject) =>
  createHash("sha256").update(JSON.stringify([DRAWING, takeOf(row), designOf(row), definition, brand])).digest("hex").slice(0, 24);

async function readRow(orgId: string, themeId: string): Promise<JsonObject | null> {
  const row = await readDocument(orgId, COLLECTION, themeId).catch(() => null);
  return row ? asObject(row.data) : null;
}

async function writeRow(orgId: string, themeId: string, data: JsonObject) {
  await upsertDocument(orgId, COLLECTION, { id: themeId, data: { ...data, id: themeId, updated_at: new Date().toISOString() }, metadata: {} }, { replace: true });
}

function pictureOf(row: JsonObject | null): ThemeThumbnail | null {
  const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(cleanText(asObject(row).image));
  return match ? { key: cleanText(asObject(row).key), design: designOf(row), content_type: match[1]!, bytes: Buffer.from(match[2]!, "base64") } : null;
}

/** Each theme with `thumbnail` { key, design }: the key its picture has now. The picture is GET .../themes/:id/thumbnail?v=<key>. */
export async function themesWithThumbnails<T extends JsonObject>(orgId: string, themes: T[]): Promise<Array<T & { thumbnail: JsonObject | null }>> {
  if (!themes.length) return [];
  const [rows, brand] = await Promise.all([listDocumentFields(orgId, COLLECTION, ["design", "take"]).catch(() => []), brandOf(orgId)]);
  const chosen = new Map(rows.map((row) => [row.id, row.data]));
  return themes.map((theme) => {
    const draft = asObject(asObject(theme.draft).definition);
    const definition = Object.keys(draft).length ? draft : asObject(theme.definition);
    const row = chosen.get(cleanText(theme.id)) || null;
    return { ...theme, thumbnail: Object.keys(definition).length ? { key: keyFor(definition, row, brand), design: designOf(row) } : null };
  });
}

const drawing = new Map<string, Promise<ThemeThumbnail | null>>();

/**
 * A theme's picture as the theme is now: the stored one when it is up to date, else drawn and stored. The last picture
 * is returned when drawing fails (its key then differs from the theme's), and null when there is none.
 */
export async function readThemeThumbnail(orgId: string, themeId: string): Promise<{ picture: ThemeThumbnail | null; current: boolean }> {
  const [editing, stored, brand] = await Promise.all([readThemeForEditing(orgId, themeId), readRow(orgId, themeId), brandOf(orgId)]);
  if (!Object.keys(editing.definition).length) return { picture: null, current: false };
  const design = designOf(stored);
  const key = keyFor(editing.definition, stored, brand);
  const last = pictureOf(stored);
  if (last?.key === key) return { picture: last, current: true };
  const job = `${orgId}:${themeId}:${key}`;
  let work = drawing.get(job);
  if (!work) {
    work = draw(orgId, themeId, editing.definition, design, key).finally(() => drawing.delete(job));
    drawing.set(job, work);
  }
  const drawn = await work.catch((error) => { console.warn("[documents] theme thumbnail not drawn", themeId, error); return null; });
  return drawn ? { picture: drawn, current: true } : { picture: last, current: false };
}

async function draw(orgId: string, themeId: string, definition: JsonObject, design: string, key: string): Promise<ThemeThumbnail | null> {
  const { images, error } = await themePagePictures(orgId, definition, [design]);
  const image = images[0]?.image;
  if (!image || error) throw new Error(error || "Nothing was drawn.");
  // Another page design may have been chosen while this was drawn: the choice stays, and the key says this is not it.
  const latest = await readRow(orgId, themeId);
  await writeRow(orgId, themeId, { design: latest ? designOf(latest) : design, take: takeOf(latest), key, image });
  return pictureOf({ design, key, image });
}

/** Draws the picture if it is out of date, and tells open theme lists. */
async function refresh(orgId: string, themeId: string) {
  const { picture, current } = await readThemeThumbnail(orgId, themeId);
  if (picture && current) await publishRealtimeEvent({ organization_id: orgId, topic: THEME_THUMBNAILS_TOPIC, payload: { theme_id: themeId, key: picture.key, design: picture.design } }).catch(() => null);
  return current ? picture : null;
}

const pending = new Map<string, NodeJS.Timeout>();
/** A theme was saved: its picture is drawn again once the changes pause (a color being dragged saves many times). */
export function scheduleThemeThumbnail(orgId: string, themeId: string, waitMs = 1500) {
  const job = `${orgId}:${themeId}`;
  clearTimeout(pending.get(job));
  const timer = setTimeout(() => {
    pending.delete(job);
    void refresh(orgId, themeId).catch(() => null);
  }, waitMs);
  timer.unref?.();
  pending.set(job, timer);
}

export const readThemeThumbnailDesign = async (orgId: string, themeId: string) => designOf(await readRow(orgId, themeId));

/** Chooses the page design a theme's thumbnail shows and draws it now; `redraw` draws it again even when it is up to date. */
export async function setThemeThumbnail(ctx: PlatformAuthContext, themeId: string, change: { design?: string; redraw?: boolean }) {
  await requireThemeEditing(ctx);
  const row = asObject(await readRow(ctx.orgId, themeId));
  const design = change.design && (DESIGN_NAMES as readonly string[]).includes(change.design) ? change.design : designOf(row);
  if (design !== designOf(row) || change.redraw) await writeRow(ctx.orgId, themeId, { ...row, design, take: takeOf(row) + (change.redraw ? 1 : 0) });
  const picture = await refresh(ctx.orgId, themeId);
  return { design, drawn: !!picture };
}
