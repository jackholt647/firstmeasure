// Thumbnails of what the Template Studio lists (docs/architecture/document-thumbnails.md): document themes, document
// templates, the designed documents in folders such as Marketing and presentations. One store, one queue, one route; a kind only
// says what its picture is drawn from and how (KINDS below). A workflow has an icon instead (workflows/icon.ts).
//
// One row per item in `document_thumbnails`, id `<kind>_<item id>`: what the assistant chose to show (`choice`), how
// often it was asked to be drawn again (`take`), and the picture of the published version and of the draft
// (`draft_*`), kept apart because only people who may edit an item see its draft. Two hashes keep the work small:
//   stamp    what a list can tell without opening the item (its version, the company's brand, the themes' versions).
//            A list compares stamps and queues what differs; it never draws and never waits.
//   content  everything the picture is drawn from. A job whose content has not changed only records the new stamp.
// `key` names one picture: it is in the picture's address, so a browser keeps a picture until there is another.

import { createHash } from "node:crypto";
import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { listDocumentFields, readDocument, readOrganization, upsertDocument } from "../platform/storage.js";
import { DESIGN_NAMES, themePagePictures } from "./agent/theme_tools.js";
import { DOCUMENT_CAPABILITIES } from "./capability_policy.js";
import { documentPagesInput, drawDocumentPages } from "./editing-assistant.js";
import { templateThemeId } from "./template-theme.js";
import { listAssetVersionDetails, listDocumentFolderItems, listDocumentTemplates, listDocumentThemes, readDocumentFolderItem, readDocumentTemplate, readDocumentTemplateVersion, readDocumentTheme, readDocumentThemeVersion } from "./storage.js";
import { organizationBranding } from "./theme-defaults.js";
import { builtinPreviews, sampledWidgetData, sampleParams } from "./widgets/samples.js";

const COLLECTION = "document_thumbnails";
/** Raise a kind's number when its pictures should all be drawn again (the renderer or the sample job changed). */
const DRAWING: Record<ThumbnailKind, number> = { theme: 1, template: 2, item: 2, presentation: 1 };
/** Open lists follow this topic: `{ kind, id, draft, thumbnail }` of a picture that was drawn. */
export const THUMBNAILS_TOPIC = "documents.thumbnails";

export const THUMBNAIL_KINDS = ["theme", "template", "item", "presentation"] as const;
export type ThumbnailKind = typeof THUMBNAIL_KINDS[number];
/** Kinds whose unpublished draft has a picture of its own. */
export const hasDraftThumbnail = (kind: ThumbnailKind) => kind === "template" || kind === "presentation";
/** One of FirstMate's decks (`presentation_deck`), drawn for the company as a presentation is: an item beside the organization's own. */
const LIBRARY_DECK = "library-deck-";
export const libraryDeckItem = (deckId: string) => `${LIBRARY_DECK}${deckId}`;
/** What a thumbnail shows: a theme's page design, a template's or document's page. */
export type ThumbnailChoice = { design?: string; page?: number };
/** `page` is a sheet of paper, shown whole; `screen` fills the card from its top. `key` is empty until it is drawn. */
export type Thumbnail = { key: string; fit: "page" | "screen"; pending: boolean };
type Ambient = { brand: JsonObject; shared: string };
/**
 * A version of an item is an item of its own here, named `<id>-version-<n>` (letters a stored id keeps): the same row, queue and route. It is drawn
 * with the company's brand as it is now, like everything else in a list, and it has no draft.
 */
export const versionItemId = (id: string, version: number) => `${id}-version-${version}`;
export function versionOfItem(id: string) {
  const match = /^(.+)-version-(\d+)$/.exec(id);
  return match ? { id: match[1]!, version: Number(match[2]) } : { id, version: 0 };
}
async function readItem(read: (orgId: string, id: string) => Promise<JsonObject>, orgId: string, name: string) {
  const { id, version } = versionOfItem(name), row = await read(orgId, id);
  return { id, row: version ? { ...row, draft: null, current_version: version } as JsonObject : row };
}
/** What an item's picture is drawn from. `stamp`: the same value a list row gives; `content`: everything it depends on. */
type Subject = { stamp: unknown; content: () => Promise<{ depends: unknown; draw: () => Promise<string> } | null> };
type Kind = {
  fit: "page" | "screen";
  /** The item's state as a list row tells it. Null: there is nothing to draw (no definition, an uploaded file). */
  rowStamp(row: JsonObject, draft: boolean): unknown;
  read(orgId: string, id: string, draft: boolean, choice: ThumbnailChoice, ambient: Ambient): Promise<Subject | null>;
  rows(orgId: string): Promise<JsonObject[]>;
};

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value) ?? "").digest("hex").slice(0, 24);
const filled = (value: unknown) => Object.keys(asObject(value)).length > 0;
const draftOf = (row: JsonObject) => asObject(asObject(row.draft).definition);

async function pageOf(input: Awaited<ReturnType<typeof documentPagesInput>>, title: string, wanted: number) {
  const draw = async (page: number) => (await drawDocumentPages(input.input, input.paper, title, { pages: [page], scale: 0.9 }));
  let drawn = await draw(wanted);
  if (!drawn.images.length && wanted > 1) drawn = await draw(1);
  if (!drawn.images[0] || drawn.error) throw new Error(drawn.error || "Nothing was drawn.");
  return drawn.images[0].image;
}

/** What is drawn, without the note of which theme was chosen for it: the theme it is drawn in is told apart by itself. */
const drawnOf = (job: { input: { resolved_definition?: unknown } }) => ({ ...asObject(job.input.resolved_definition), theme_ref: null });
/** A template's pages with a sample job in them: it is drawn and gone, never saved (document-widgets.md, "Samples"). */
async function sampleJob(orgId: string, row: JsonObject, definition: JsonObject) {
  const type = cleanText(row.document_type) || "generic";
  const sample: JsonObject = { document_type: type, status: "draft", title: cleanText(row.name), params: sampleParams(definition), theme_ref: { theme_id: await templateThemeId(orgId, row, definition) } };
  return documentPagesInput(orgId, sample, definition, (data, resolved) => sampledWidgetData(orgId, definition, resolved, data));
}

const KINDS: Record<ThumbnailKind, Kind> = {
  theme: {
    fit: "page",
    rowStamp: (row) => filled(draftOf(row)) ? [Number(row.current_version), asObject(row.draft).saved_at] : Number(row.current_version) || null,
    async read(orgId, name, _draft, choice, ambient) {
      const { id, row } = await readItem(readDocumentTheme, orgId, name), stamp = KINDS.theme.rowStamp(row, false);
      const definition = filled(draftOf(row)) ? draftOf(row) : asObject(asObject(stamp ? await readDocumentThemeVersion(orgId, id, Number(row.current_version)) : null).definition);
      const design = (DESIGN_NAMES as readonly string[]).includes(cleanText(choice.design)) ? cleanText(choice.design) : "default";
      return stamp && filled(definition) ? { stamp, content: async () => ({ depends: [design, definition, brandStamp("theme", ambient)], draw: async () => {
        const { images, error } = await themePagePictures(orgId, definition, [design]);
        if (!images[0] || error) throw new Error(error || "Nothing was drawn.");
        return images[0].image;
      } }) } : null;
    },
    rows: (orgId) => listDocumentThemes(orgId)
  },
  template: {
    fit: "page",
    rowStamp: (row, draft) => draft
      ? filled(draftOf(row)) ? [row.name, row.document_type, asObject(row.draft).saved_at] : null
      : Number(row.current_version) ? [row.name, row.document_type, Number(row.current_version)] : null,
    async read(orgId, name, draft, choice) {
      const { id, row } = await readItem(readDocumentTemplate, orgId, name);
      const stamp = KINDS.template.rowStamp(row, draft);
      if (!stamp) return null;
      const definition = draft ? draftOf(row) : asObject(asObject(await readDocumentTemplateVersion(orgId, id, Number(row.current_version))).definition);
      if (!filled(definition)) return null;
      return { stamp, content: async () => {
        const title = cleanText(row.name), page = Math.max(1, Math.round(Number(choice.page) || 1));
        const input = await sampleJob(orgId, row, definition);
        return { depends: [page, drawnOf(input), input.input.theme, input.input.themeContext, input.input.widgetData], draw: () => pageOf(input, title, page) };
      } };
    },
    rows: (orgId) => listDocumentTemplates(orgId)
  },
  // A folder's designed documents (Marketing, custom folders). Uploaded photos and files are their own pictures.
  item: {
    fit: "page",
    rowStamp: (row) => ["document", "visual_document"].includes(cleanText(row.item_type)) && (row.has_definition === true || filled(row.definition)) ? cleanText(row.updated_at) : null,
    async read(orgId, id, _draft, choice) {
      const row = await readDocumentFolderItem(orgId, id), stamp = KINDS.item.rowStamp(row, false);
      if (!stamp) return null;
      const definition = asObject(row.definition);
      return { stamp, content: async () => {
        const page = Math.max(1, Math.round(Number(choice.page) || 1));
        const marketing = await import("./marketing/pieces.js"), piece = marketing.pieceOf(row);
        if (piece) {
          const { marketingPagesInput } = await import("./marketing/resolve.js"), drawn = await marketingPagesInput(orgId, definition, { subject: (await marketing.subjectsOf(orgId, piece))[0]! });
          return { depends: [page, drawn.input.resolved_definition, drawn.input.theme, drawn.input.themeContext, drawn.input.widgetData], draw: () => pageOf(drawn, cleanText(row.name), page) };
        }
        const input = await documentPagesInput(orgId, { document_type: "generic", status: "draft", title: cleanText(row.name), ...(filled(definition.params) ? { params: sampleParams(definition) } : {}), ...(filled(definition.theme_ref) ? { theme_ref: definition.theme_ref } : {}) }, definition, (data, resolved) => sampledWidgetData(orgId, definition, resolved, data));
        return { depends: [page, input.input.resolved_definition, input.input.theme, input.input.themeContext, input.input.widgetData], draw: () => pageOf(input, cleanText(row.name), page) };
      } };
    },
    rows: async (orgId) => {
      const { listDocumentFolders } = await import("./storage.js");
      return (await Promise.all((await listDocumentFolders(orgId)).map((folder) => listDocumentFolderItems(orgId, cleanText(folder.id))))).flat();
    }
  },
  // A presentation module's first slide (modules/presentation-library.ts), with the company in it and nobody's estimate.
  presentation: {
    fit: "page",
    rowStamp: (row, draft) => draft ? filled(asObject(row.draft).layout) ? asObject(row.draft).saved_at : null : cleanText(row.version) || null,
    async read(orgId, id, draft, choice) {
      let row: JsonObject, layout: JsonObject;
      if (id.startsWith(LIBRARY_DECK)) {
        const deck = (await import("../config-library/library.js")).libraryEntry<JsonObject>("presentation_deck", id.slice(LIBRARY_DECK.length));
        if (!deck || draft) return null;
        row = { version: deck.sha256 }; layout = asObject(deck.data.layout);
      } else {
        const { module, published } = await (await import("./modules/presentation-editing.js")).loadPresentation(orgId, id);
        row = module; layout = asObject(draft ? asObject(module.draft).layout : published.renderer);
      }
      const stamp = KINDS.presentation.rowStamp(row, draft), pages = (await import("./modules/presentation-pages.js")).slidesOf(layout);
      const slide = pages[Math.max(1, Math.round(Number(choice.page) || 1)) - 1] || pages[0];
      return stamp && slide ? { stamp, content: async () => {
        const drawn = await (await import("./modules/presentation-picture.js")).presentationPagesInput(orgId, { ...layout, pages: [slide] });
        return { depends: [drawn.input.resolved_definition, drawn.input.theme, drawn.input.themeContext, drawn.input.widgetData], draw: () => pageOf(drawn, cleanText(row.name), 1) };
      } } : null;
    },
    rows: async (orgId) => {
      const { MODULES, records } = await import("./modules/storage.js");
      return (await records(orgId, MODULES)).filter((module) => module.kind === "presentation" && module.status !== "archived");
    }
  }
};

// ---- what every picture of an organization depends on -------------------------------------------------------------

async function ambientOf(orgId: string): Promise<Ambient> {
  const [branding, org, themes] = await Promise.all([
    organizationBranding(orgId).catch(() => ({}) as JsonObject),
    readOrganization(orgId).catch(() => ({}) as JsonObject),
    listDocumentThemes(orgId).catch(() => [] as JsonObject[])
  ]);
  const facts = Object.fromEntries(Object.entries(asObject(org)).filter(([key]) => /name|phone|email|address|website|license|logo/.test(key)));
  return { brand: branding, shared: hash([branding, facts, themes.map((theme) => [theme.id, theme.current_version])]) };
}
let samples = "";
/** The samples a template is drawn with come with the release: new ones are looked at once. */
const sampleStamp = () => samples ||= hash([(builtinPreviews() as unknown as JsonObject).WIDGETS, builtinPreviews().scope({}), builtinPreviews().scope({ params: { scope_items: {}, account: {}, change_cents: {} } })].map((value) => JSON.stringify(value).replace(/\d{4}-\d\d-\d\d(T[\d:.]+Z)?/g, "")));

function brandStamp(kind: ThumbnailKind, { brand, shared }: Ambient) {
  const { colors, typography, primary, secondary, accent, font_family } = brand;
  return kind === "theme" ? [colors, typography, primary, secondary, accent, font_family] : [shared, sampleStamp()];
}
const stampOf = (kind: ThumbnailKind, item: unknown, row: JsonObject, ambient: Ambient) => hash([DRAWING[kind], Number(row.take) || 0, asObject(row.choice), item, brandStamp(kind, ambient)]);

// ---- the store ----------------------------------------------------------------------------------------------------

const rowId = (kind: ThumbnailKind, id: string) => `${kind}_${id}`;
const part = (draft: boolean) => draft ? "draft_" : "";
async function readRow(orgId: string, kind: ThumbnailKind, id: string): Promise<JsonObject> {
  return asObject(asObject(await readDocument(orgId, COLLECTION, rowId(kind, id)).catch(() => null)).data);
}
async function patchRow(orgId: string, kind: ThumbnailKind, id: string, patch: JsonObject) {
  const row = await readRow(orgId, kind, id);
  await upsertDocument(orgId, COLLECTION, { id: rowId(kind, id), data: { ...row, ...patch, id: rowId(kind, id), kind, item_id: id, updated_at: new Date().toISOString() }, metadata: {} }, { replace: true });
}
const view = (kind: ThumbnailKind, row: JsonObject, draft: boolean, pending: boolean): Thumbnail => ({ key: cleanText(row[`${part(draft)}key`]), fit: KINDS[kind].fit, pending });

/**
 * List rows with `thumbnail` (and, with `drafts`, `draft_thumbnail` for a template or presentation with an unpublished draft). What is
 * missing or out of date is queued and announced when it is drawn; meanwhile the last picture stays.
 */
export async function withThumbnails<T extends JsonObject>(orgId: string, kind: ThumbnailKind, rows: T[], options: { drafts?: boolean } = {}): Promise<Array<T & { thumbnail: Thumbnail | null; draft_thumbnail?: Thumbnail }>> {
  if (!rows.length) return [];
  const [stored, ambient] = await Promise.all([
    listDocumentFields(orgId, COLLECTION, ["choice", "take", "stamp", "key", "draft_stamp", "draft_key"]).catch(() => []), ambientOf(orgId)
  ]);
  const known = new Map(stored.map((row) => [row.id, row.data]));
  const one = (row: JsonObject, draft: boolean): Thumbnail | null => {
    const item = KINDS[kind].rowStamp(row, draft);
    if (!item) return null;
    const id = cleanText(row.id), saved = known.get(rowId(kind, id)) || {};
    const stale = cleanText(saved[`${part(draft)}stamp`]) !== stampOf(kind, item, saved, ambient);
    return view(kind, saved, draft, stale && enqueue(orgId, kind, id, draft));
  };
  return rows.map((row) => {
    const draft = options.drafts && hasDraftThumbnail(kind) ? one(row, true) : null;
    return { ...row, thumbnail: one(row, false), ...(draft ? { draft_thumbnail: draft } : {}) };
  });
}

/** The stored picture, as bytes; null when it has not been drawn. */
export async function readThumbnail(orgId: string, kind: ThumbnailKind, id: string, draft = false): Promise<{ key: string; content_type: string; bytes: Buffer } | null> {
  const row = await readRow(orgId, kind, id);
  const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(cleanText(row[`${part(draft)}image`]));
  return match ? { key: cleanText(row[`${part(draft)}key`]), content_type: match[1]!, bytes: Buffer.from(match[2]!, "base64") } : null;
}

// ---- drawing ------------------------------------------------------------------------------------------------------

/** Brings one picture up to date. True when there is a picture of the item as it is now. */
async function drawNow(orgId: string, kind: ThumbnailKind, id: string, draft: boolean): Promise<boolean> {
  const item = versionOfItem(id).id;
  const [row, ambient, shown] = await Promise.all([readRow(orgId, kind, id), ambientOf(orgId), item === id ? null : readRow(orgId, kind, item)]);
  // A version shows the page its item shows.
  const subject = await KINDS[kind].read(orgId, id, draft, asObject((shown || row).choice) as ThumbnailChoice, ambient);
  if (!subject) return false;
  const at = part(draft), stamp = stampOf(kind, subject.stamp, row, ambient);
  if (cleanText(row[`${at}stamp`]) === stamp && cleanText(row[`${at}image`])) return true;
  const picture = await subject.content();
  if (!picture) return false;
  const content = hash([DRAWING[kind], Number(row.take) || 0, picture.depends]);
  let image = cleanText(row[`${at}content`]) === content ? cleanText(row[`${at}image`]) : "";
  // A published draft is the picture its draft already has.
  if (!image && cleanText(row[`${part(!draft)}content`]) === content) image = cleanText(row[`${part(!draft)}image`]);
  if (!image) image = await picture.draw();
  await patchRow(orgId, kind, id, { [`${at}stamp`]: stamp, [`${at}content`]: content, [`${at}key`]: content, [`${at}image`]: image });
  await publishRealtimeEvent({ organization_id: orgId, topic: THUMBNAILS_TOPIC, payload: { kind, id, draft, thumbnail: view(kind, { [`${at}key`]: content }, draft, false) } }).catch(() => null);
  return true;
}

type Job = { name: string; orgId: string; kind: ThumbnailKind; id: string; draft: boolean };
const waiting = new Map<string, Job>(), drawing = new Map<string, Job>(), again = new Set<string>();
/** A picture that could not be drawn is left alone for a while: a list read every few seconds must not retry it each time. */
const failed = new Map<string, number>();
const RETRY_MS = 10 * 60_000;
/** One at a time in a process: they share the browser with documents people are waiting for (platform/shared_browser.ts). */
const limit = () => Math.max(1, Math.floor(Number(process.env.DOCUMENT_THUMBNAIL_CONCURRENCY) || 1));
/** Tests that only read lists start no browser. */
const on = () => process.env.NODE_ENV !== "test" || process.env.DOCUMENT_THUMBNAILS === "1";
let idle: Array<() => void> = [];

function enqueue(orgId: string, kind: ThumbnailKind, id: string, draft: boolean, first = false): boolean {
  const name = JSON.stringify([orgId, kind, id, draft]);
  if (!on() || (!first && (failed.get(name) || 0) > Date.now())) return false;
  if (drawing.has(name)) { if (first) again.add(name); return true; }
  const job = { name, orgId, kind, id, draft };
  if (first) { const rest = [...waiting].filter(([key]) => key !== name); waiting.clear(); waiting.set(name, job); for (const [key, value] of rest) waiting.set(key, value); }
  else if (!waiting.has(name)) waiting.set(name, job);
  setImmediate(pump);
  return true;
}
function pump() {
  while (drawing.size < limit()) {
    const next = waiting.values().next().value as Job | undefined;
    if (!next) break;
    waiting.delete(next.name);
    drawing.set(next.name, next);
    void drawNow(next.orgId, next.kind, next.id, next.draft).then(() => { failed.delete(next.name); }, (error) => {
      failed.set(next.name, Date.now() + RETRY_MS);
      console.warn("[documents] thumbnail not drawn", next.kind, next.id, error instanceof Error ? error.message : error);
    }).finally(() => {
      drawing.delete(next.name);
      if (again.delete(next.name)) enqueue(next.orgId, next.kind, next.id, next.draft, true);
      setImmediate(pump);
    });
  }
  if (!waiting.size && !drawing.size) { const done = idle; idle = []; done.forEach((resolve) => resolve()); }
}
/** Tests: resolves once nothing waits and nothing is being drawn. */
export const thumbnailsIdle = () => new Promise<void>((resolve) => { idle.push(resolve); setImmediate(pump); });

const pending = new Map<string, NodeJS.Timeout>();
function later(name: string, waitMs: number, work: () => void) {
  clearTimeout(pending.get(name));
  const timer = setTimeout(() => { pending.delete(name); work(); }, waitMs);
  timer.unref?.();
  pending.set(name, timer);
}
/** Something was saved: its pictures are drawn again once the changes pause (a color being dragged saves many times). */
export function scheduleThumbnail(orgId: string, kind: ThumbnailKind, id: string, waitMs = 1500) {
  if (on()) later(`${orgId}:${kind}:${id}`, waitMs, () => { for (const draft of hasDraftThumbnail(kind) ? [true, false] : [false]) enqueue(orgId, kind, id, draft, true); });
}
/** A theme was published or the brand changed: the pictures there already are catch up. A list never opened draws nothing. */
export function scheduleOrganizationThumbnails(orgId: string, waitMs = 3000) {
  if (!on()) return;
  later(orgId, waitMs, () => void (async () => {
    const kinds = new Set((await listDocumentFields(orgId, COLLECTION, ["kind"])).map((row) => cleanText(row.data.kind)));
    for (const kind of THUMBNAIL_KINDS) if (kinds.has(kind)) await withThumbnails(orgId, kind, await KINDS[kind].rows(orgId), { drafts: true });
  })().catch(() => null));
}

// ---- an item's versions -------------------------------------------------------------------------------------------

/** How many of the newest versions have pictures: each is drawn once, when somebody looks at the history. */
const PICTURED_VERSIONS = 24;
/** An item's published versions, newest first: when, who, and a picture. The newest has the item's own picture. */
export async function pictureVersions(orgId: string, kind: "theme" | "template", id: string): Promise<JsonObject[]> {
  const read = { theme: readDocumentTheme, template: readDocumentTemplate }[kind];
  const [row, versions] = await Promise.all([read(orgId, id), listAssetVersionDetails(orgId, kind, id)]);
  const current = Number(row.current_version || 0);
  // A theme's own picture is its draft's while it has one, so its newest version is then drawn apart.
  const own = (version: number) => version === current && !(kind === "theme" && filled(draftOf(row)));
  const item = (version: number): JsonObject => ({ ...row, draft: null, id: own(version) ? id : versionItemId(id, version), current_version: version });
  const shown = versions.slice(0, PICTURED_VERSIONS);
  const rows = shown.map((entry) => item(Number(entry.version)));
  const pictures = await withThumbnails(orgId, kind, rows);
  return versions.map((entry, at) => ({ ...entry, current: Number(entry.version) === current, picture_id: rows[at]?.id ?? null, thumbnail: pictures[at]?.thumbnail ?? null }));
}

/** Every page of one version of a template, larger, for somebody looking at it before rolling back to it. Nothing is stored. */
export async function drawTemplateVersion(orgId: string, id: string, version: number): Promise<{ page_count: number; pages: string[] } | null> {
  const [row, saved] = await Promise.all([readDocumentTemplate(orgId, id), readDocumentTemplateVersion(orgId, id, version)]);
  const definition = asObject(asObject(saved).definition);
  if (!filled(definition)) return null;
  const { input, paper } = await sampleJob(orgId, row, definition);
  const drawn = await drawDocumentPages(input, paper, cleanText(row.name), { pages: Array.from({ length: 12 }, (_, index) => index + 1), scale: 1.25 });
  if (drawn.error) throw new Error(drawn.error);
  return { page_count: drawn.pageCount, pages: drawn.images.map((entry) => entry.image) };
}

// ---- choosing what one shows --------------------------------------------------------------------------------------

const CHOOSE_CAPABILITY: Record<ThumbnailKind, string> = { theme: DOCUMENT_CAPABILITIES.themeAuthoring, template: DOCUMENT_CAPABILITIES.studio, item: DOCUMENT_CAPABILITIES.studio, presentation: DOCUMENT_CAPABILITIES.studio };
/** Whether someone may see this kind's unpublished work and choose its pictures: the same as editing it. */
export const mayEditThumbnail = async (ctx: PlatformAuthContext, kind: ThumbnailKind) => hasPermission(ctx, "manage_company_settings") && await can(ctx, CHOOSE_CAPABILITY[kind]).catch(() => false);

export const readThumbnailChoice = async (orgId: string, kind: ThumbnailKind, id: string) => asObject((await readRow(orgId, kind, id)).choice) as ThumbnailChoice;

/** Chooses what a thumbnail shows and draws it now; `redraw` draws it again even when it is up to date. The item itself is not changed. */
export async function setThumbnail(ctx: PlatformAuthContext, kind: ThumbnailKind, id: string, change: ThumbnailChoice & { redraw?: boolean }) {
  if (!await mayEditThumbnail(ctx, kind)) throw forbidden("document_thumbnail_edit", "Choosing thumbnails needs permission to edit company settings.");
  const row = await readRow(ctx.orgId, kind, id), before = asObject(row.choice) as ThumbnailChoice;
  const choice: ThumbnailChoice = { ...before };
  if (kind === "theme" && change.design && (DESIGN_NAMES as readonly string[]).includes(change.design)) choice.design = change.design;
  if (kind !== "theme" && Number(change.page) >= 1) choice.page = Math.round(Number(change.page));
  if (change.redraw || JSON.stringify(choice) !== JSON.stringify(before)) await patchRow(ctx.orgId, kind, id, { choice, take: (Number(row.take) || 0) + (change.redraw ? 1 : 0) });
  const drafted = hasDraftThumbnail(kind) ? await drawNow(ctx.orgId, kind, id, true) : false;
  return { ...choice, drawn: await drawNow(ctx.orgId, kind, id, false) || drafted };
}

