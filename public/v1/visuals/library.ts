import { createHash, randomUUID } from "node:crypto";
import { assetUrl, MAX_ASSET_BYTES } from "../config-library/assets.js";
import { libraryEntries, libraryEntry } from "../config-library/library.js";
import { readCompanyProfile } from "../company-profile/profile.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { listDocuments, readDocument, readMediaFile, upsertDocument, type JsonObject } from "../platform/storage.js";
import { readGlb } from "./files.js";
import { sharedLibrary } from "./shared.js";
import { splitRef, VISUAL_SCHEMAS, visualProblems, type VisualBrand, type VisualData, type VisualKind, type VisualMaterial, type VisualScene, type VisualSet, type VisualTrade } from "./schemas.js";

/**
 * The visualization library as one organization sees it: FirstMate's entries (config library) and its own
 * (`visual_library`), read and searched the same way (docs/architecture/presentation-visuals.md).
 */
export const VISUAL_COLLECTION = "visual_library";
export type Found = { id: string; kind: string; name: string; about?: string; trades?: string[]; tags?: string[]; terms?: string[]; brand?: string; own?: boolean; recent?: boolean; /** The products it is made of, by name. */ materials?: string[]; /** What it lets the customer choose, by name, and their ids in the same order. */ choices?: string[]; choice_ids?: string[];
  /** Changes when anything drawn in it does: a kept picture of it is good until then. */ stamp?: string; revision?: number; scene?: string; source?: string; shape?: string; sort?: string; /** A material as a swatch: its first color, picture and how wide one repeat is. */ hex?: string; image?: string; w?: number; h?: number; /** How a drawn one is drawn. */ look?: VisualMaterial["look"]; colors?: Array<{ id: string; name: string; hex: string; blend?: string[]; image?: string }> };
/** What it is wanted for: the slide's words, what the estimate lets the customer choose, what is on the slide already. */
export type Slide = { text?: string; estimate?: string[]; here?: string[] };
type FindOptions = { query?: string; trades?: string[]; kinds?: string[]; tags?: string[]; names?: Record<string, string>; slide?: Slide | null; recent?: string[] };
const { find, wears } = sharedLibrary<{ wears<T extends { id: string; sort?: string; trades?: string[] }>(name: string, rows: T[], trades: string[], vocabulary: Record<string, string[]>, known?: boolean): T | null; find<T extends Found>(items: T[], options: FindOptions): { items: T[]; others: T[] } }>("visuals/find.js");
export { find as findVisuals, wears as visualWears };

type Row<K extends VisualKind = VisualKind> = { kind: K; id: string; data: VisualData[K]; own: boolean; revision: number; /** Taken out of the library: offered nowhere, still drawn by the slides that show it. */ removed?: boolean };
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const ownRow = (document: JsonObject): Row | null => {
  const data = object(document.data), kind = text(data.kind) as VisualKind, parsed = VISUAL_SCHEMAS[kind]?.safeParse(data.entry);
  return parsed?.success ? { kind, id: `org.${text(document.id)}`, data: parsed.data, own: true, revision: Number(data.revision) || 1, ...(data.removed === true ? { removed: true } : {}) } : null;
};

/** Everything, once per call: the library's in memory, the organization's own in one read. */
export async function readVisuals(orgId: string) {
  const kept = orgId ? (await listDocuments(orgId, VISUAL_COLLECTION)).map((row) => ownRow(row as unknown as JsonObject)).filter((row): row is Row => !!row) : [], own = kept.filter((row) => !row.removed);
  const get = <K extends VisualKind>(kind: K, id: string): VisualData[K] | null =>
    id.startsWith("org.") ? (kept.find((row) => row.kind === kind && row.id === id)?.data as VisualData[K] | undefined) ?? null : libraryEntry<VisualData[K]>(kind, id)?.data ?? null;
  const all = <K extends VisualKind>(kind: K): Row<K>[] => [
    ...own.filter((row) => row.kind === kind) as Row<K>[],
    ...libraryEntries<VisualData[K]>(kind).map((entry) => ({ kind, id: entry.id, data: entry.data, own: false, revision: entry.revision }))
  ];
  return { get, all, own };
}
export type Visuals = Awaited<ReturnType<typeof readVisuals>>;

/** The company's own trades, its main one first: from what it said it does, else none (nothing is put behind "Other"). */
export async function companyTrades(orgId: string): Promise<string[]> {
  const profile = await readCompanyProfile(orgId).catch(() => null), services = (profile?.services || []).map((entry) => entry.id);
  return libraryEntries<VisualTrade>("visual_trade")
    .map((entry) => ({ id: entry.id, order: entry.data.order, at: Math.min(...entry.data.services.map((id) => services.indexOf(id)).filter((at) => at >= 0), Infinity) }))
    .filter((entry) => Number.isFinite(entry.at)).sort((a, b) => a.at - b.at || a.order - b.order).map((entry) => entry.id);
}
/** The words of each trade, its own name first: what a part of a picture is likely called. */
export const tradeWords = (visuals: Visuals) => Object.fromEntries(visuals.all("visual_trade").sort((a, b) => a.data.order - b.data.order).map((row) => [row.id, [row.data.name, ...row.data.terms]]));
export const tradeNames = (visuals: Visuals) => Object.fromEntries(visuals.all("visual_trade").map((row) => [row.id, row.data.name]));

/** The products a set names itself: what somebody looks it up by ("Tiger Paw"). */
const named = (set: VisualSet) => [...new Set([...set.layers.flatMap((layer) => layer.material ? [layer.material] : []), ...set.choices.flatMap((choice) => choice.options)].map((ref) => splitRef(ref).id))];
/** Sets, materials and scenes as search rows, with what a list needs to draw them. */
export function visualRows(visuals: Visuals, kinds: VisualKind[] = ["visual_set", "visual_material", "visual_scene"], pictures: Pictures = {}): Found[] {
  const revisions = new Map<string, number>((["visual_set", "visual_scene", "visual_material"] as const).flatMap((kind) => visuals.all(kind).map((row) => [`${kind}:${row.id}`, row.revision] as const)));
  const sorts = new Map<string, string[]>();
  for (const row of visuals.all("visual_material")) sorts.set(row.data.sort, [...(sorts.get(row.data.sort) || []), row.id]);
  return kinds.flatMap((kind) => visuals.all(kind).map((row): Found => {
    const data = row.data as VisualSet & VisualMaterial, brand = data.brand ? visuals.get("visual_brand", data.brand)?.name : undefined;
    const base: Found = { id: row.id, kind, name: data.name, about: data.about, trades: data.trades, tags: [...(data.tags || []), ...(data.sort ? [data.sort] : [])], terms: [...(data.terms || []), ...(data.colors || []).map((color) => color.name)], revision: row.revision, ...(brand ? { brand } : {}), ...(row.own ? { own: true } : {}) };
    if (kind === "visual_set") {
      const set = row.data as VisualSet, used = [...set.layers.flatMap((layer) => layer.material ? [layer.material] : []), ...set.choices.flatMap((choice) => [...choice.options, ...choice.sorts.flatMap((sort) => sorts.get(sort) || [])])].map((ref) => splitRef(ref).id);
      const stamp = ([`visual_set:${row.id}`, `visual_scene:${set.scene}`, ...new Set(used.map((id) => `visual_material:${id}`))] as const).map((id) => `${id}@${revisions.get(id) || 0}`).join(" ");
      return { ...base, scene: set.scene, source: set.source, shape: visuals.get("visual_scene", set.scene)?.shape.type, materials: named(set).flatMap((id) => visuals.get("visual_material", id)?.name || []), choices: set.choices.map((choice) => choice.name), choice_ids: set.choices.map((choice) => choice.id), stamp: createHash("sha1").update(stamp).digest("hex").slice(0, 12) };
    }
    if (kind === "visual_scene") return { ...base, shape: (row.data as VisualScene).shape.type, stamp: String(row.revision) };
    if (kind === "visual_material") {
      const entry = drawn(row.data as VisualMaterial, pictures), first = entry.colors[0], look = first?.look || entry.look;
      return { ...base, sort: entry.sort, stamp: String(row.revision), ...(first ? { hex: first.hex } : look.type === "pattern" && /^#[0-9a-f]{6}$/i.test(String(look.options.color)) ? { hex: String(look.options.color) } : {}), ...(look.type === "image" && !look.tint ? { image: look.image } : {}), ...(look.type !== "color" ? { w: look.w, h: look.h } : {}), ...(look.type === "pattern" ? { look } : {}), colors: entry.colors.map(({ id, name, hex, blend, look: own }) => ({ id, name, hex, ...(blend?.length ? { blend } : {}), ...(own?.type === "image" && !own.tint ? { image: own.image } : {}) })) };
    }
    return base;
  }));
}

/** A picture's address for a page. The organization's own go through `media`, which only its caller can sign. */
type Pictures = { media?: (id: string) => string };
/** What the page draws: pictures as addresses, and nothing we were refused. */
function drawn<T>(value: T, pictures: Pictures): T {
  const visit = (node: unknown): unknown => {
    if (typeof node === "string") return node.startsWith("asset:") ? assetUrl(node.slice(6)) : /^media:[A-Za-z0-9_-]+$/.test(node) ? pictures.media?.(node.slice(6)) ?? "" : node;
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== "object") return node;
    const entry = node as JsonObject;
    if (object(entry.credit).permission === "refused") {
      if (entry.type === "image") return { type: "color" };
      return visit(Object.fromEntries(Object.entries(entry).filter(([key]) => !["credit", "logo", "logo_dark", "image"].includes(key))));
    }
    return Object.fromEntries(Object.entries(entry).flatMap(([key, item]) => key === "credit" ? [] : [[key, visit(item)]]));
  };
  return visit(value) as T;
}

export type VisualBundle = { id: string; set: VisualSet; scene: VisualScene; materials: Record<string, VisualMaterial>; brands: Record<string, VisualBrand> };
/** Everything one set needs to be drawn, in one answer. Null when the set or its scene is gone. */
export function visualBundle(visuals: Visuals, setId: string, pictures: Pictures = {}): VisualBundle | null {
  const set = visuals.get("visual_set", setId), scene = set && visuals.get("visual_scene", set.scene);
  if (!set || !scene) return null;
  const materials: Record<string, VisualMaterial> = {}, brands: Record<string, VisualBrand> = {};
  const choices = set.choices.map((choice) => {
    const listed = new Set(choice.options.map((ref) => splitRef(ref).id));
    // Everything of the sorts asked for that suits the set's trades, after what is named.
    const more = choice.sorts.length ? visuals.all("visual_material").filter((row) => !listed.has(row.id) && choice.sorts.includes(row.data.sort) && (!set.trades.length || !row.data.trades.length || row.data.trades.some((trade) => set.trades.includes(trade)))).map((row) => row.id) : [];
    return { ...choice, options: [...choice.options, ...more] };
  });
  const wanted = [...choices.flatMap((choice) => [...choice.options, ...(choice.start ? [choice.start] : [])]), ...set.layers.flatMap((layer) => layer.material ? [layer.material] : [])];
  for (const ref of wanted) {
    const { id } = splitRef(ref), data = materials[id] ? null : visuals.get("visual_material", id);
    if (!data) continue;
    materials[id] = data;
    const brand = data.brand ? visuals.get("visual_brand", data.brand) : null;
    if (brand) brands[data.brand!] = brand;
  }
  return drawn({ id: setId, set: { ...set, choices }, scene, materials, brands }, pictures);
}

/** An entry as it is stored, and the same as a page draws it: a builder changes the first and shows the second. */
export function visualEntry(visuals: Visuals, kind: VisualKind, id: string, pictures: Pictures = {}) {
  const data = visuals.get(kind, id);
  return data ? { id, kind, own: id.startsWith("org."), revision: visuals.all(kind).find((row) => row.id === id)?.revision || 1, data, drawn: drawn(data, pictures) } : null;
}
/** Is the organization's own 3D file one a page may open, and are its parts in it? Library files were checked on upload. */
async function fileProblems(orgId: string, scene: VisualScene): Promise<string[]> {
  if (scene.shape.type !== "file" || !scene.shape.file.startsWith("media:")) return [];
  const file = await readMediaFile(orgId, scene.shape.file.slice(6)).catch(() => null);
  if (!file) return ["The 3D file is no longer there."];
  const found = file.bytes.length > MAX_ASSET_BYTES ? { problem: `A 3D file is at most ${MAX_ASSET_BYTES / 1024 / 1024} MB.` } : readGlb(file.bytes);
  if (!("names" in found)) return [found.problem];
  const names = new Set((found as { names: string[] }).names);
  return Object.entries(scene.shape.parts).filter(([, meshes]) => !meshes.some((name) => names.has(name))).map(([part]) => `Nothing in the 3D file is the part ${part}.`);
}

/** Saves one of the organization's own. The caller has checked who may. */
export async function saveOwnVisual(ctx: PlatformAuthContext, kind: VisualKind, value: unknown, id = "", expectedRevision?: number) {
  const parsed = VISUAL_SCHEMAS[kind].safeParse(value);
  if (!parsed.success) throw badRequest("visual_invalid", "This is not ready to save.", { errors: parsed.error.issues.slice(0, 12).map((issue) => `${issue.path.join(".") || "entry"}: ${issue.message}`) });
  if (id && !id.startsWith("org.")) throw badRequest("visual_shared", "FirstMate's own are not changed here. Copy it and change the copy.");
  const visuals = await readVisuals(ctx.orgId), errors = visualProblems(kind, parsed.data, visuals.get);
  if (kind === "visual_scene" && !errors.length) errors.push(...await fileProblems(ctx.orgId, parsed.data as VisualScene));
  if (errors.length) throw badRequest("visual_invalid", errors[0]!, { errors });
  const documentId = id ? id.slice(4) : `v_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const current = id ? ownRow(await readDocument(ctx.orgId, VISUAL_COLLECTION, documentId) as unknown as JsonObject) : null;
  if (id && current?.kind !== kind) throw notFound("visual_not_found", "It is no longer there.");
  if (expectedRevision && current && current.revision !== expectedRevision) throw conflict("visual_changed", "Someone else changed this. Open it again to see their changes.");
  const revision = (current?.revision || 0) + 1;
  await upsertDocument(ctx.orgId, VISUAL_COLLECTION, { id: documentId, data: { kind, entry: parsed.data as unknown as JsonObject, revision, saved_by_user_id: ctx.userId } }, { replace: true });
  return { id: `org.${documentId}`, kind, revision, data: parsed.data };
}
/** It leaves the library. A slide that shows it, or a customer's link, goes on drawing it, and changing it from there puts it back; what else in the library uses it is named first. */
export async function deleteOwnVisual(ctx: PlatformAuthContext, id: string) {
  const visuals = await readVisuals(ctx.orgId), row = visuals.own.find((entry) => entry.id === id);
  if (!row) throw notFound("visual_not_found", "It is no longer there.");
  const users = visuals.own.filter((entry) => entry.id !== id && new RegExp(`"${id.replace(".", "\\.")}["#]`).test(JSON.stringify(entry.data)));
  if (users.length) throw conflict("visual_in_use", `${users.map((entry) => (entry.data as { name: string }).name).slice(0, 3).join(", ")} still ${users.length > 1 ? "use" : "uses"} it.`);
  await upsertDocument(ctx.orgId, VISUAL_COLLECTION, { id: id.slice(4), data: { kind: row.kind, entry: row.data as unknown as JsonObject, revision: row.revision + 1, removed: true, saved_by_user_id: ctx.userId } }, { replace: true });
  return { id, deleted: true };
}
