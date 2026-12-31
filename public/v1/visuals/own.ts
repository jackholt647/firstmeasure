import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { findPhotoAreas, WORN } from "./photo-areas.js";
import { companyTrades, readVisuals, saveOwnVisual, tradeNames, tradeWords, visualWears, type Visuals } from "./library.js";
import type { VisualMaterial, VisualScene, VisualSet } from "./schemas.js";

/**
 * Starting one of the organization's own visualizations (docs/architecture/presentation-visuals.md, "Making your own").
 * Each is one function that saves something whole, for the set builder and for the assistant.
 */
export type StartFrom =
  /** Any set, FirstMate's or the company's: a copy that changes on its own. */
  | { from: "set"; id: string }
  /** A house or a room that comes with FirstMate, or one of the company's own scenes. `property`: this customer's model. */
  | { from: "scene"; id?: string; property?: boolean }
  /** A photo with areas marked on it, or a 3D file with its parts named: the scene is saved first, then a set on it. */
  | { from: "photo" | "file"; scene: unknown };

/** What a house wears first. */
const ROOF_SORTS = ["shingle"];
const free = (name: string, taken: string[]) => { if (!taken.includes(name)) return name; for (let at = 2; ; at += 1) if (!taken.includes(`${name} ${at}`)) return `${name} ${at}`; };
const firstOf = (visuals: Visuals, sorts: string[], trades: string[]) => {
  const all = visuals.all("visual_material").filter((row) => !sorts.length || sorts.includes(row.data.sort));
  return all.find((row) => row.data.trades.some((trade) => trades.includes(trade))) || all[0] || null;
};

/** The first layer of a set nobody has touched: something real on its largest surface, so there is a picture at once. */
function firstLayer(visuals: Visuals, scene: VisualScene, trades: string[]): Pick<VisualSet, "layers" | "choices"> {
  const house = scene.shape.type === "house";
  if (house) {
    const material = firstOf(visuals, ROOF_SORTS, trades) || firstOf(visuals, [], trades);
    if (!material) throw badRequest("visual_no_material", "There is no material to start with yet.");
    const choice = { id: material.data.sort, name: tidy(material.data.sort), options: [], sorts: [material.data.sort] };
    return { choices: [choice], layers: [{ id: "roof", name: "Roof", about: "", on: { surface: "roof", cover: "all" }, choice: choice.id }] };
  }
  const rows = visuals.all("visual_material").map((row) => ({ id: row.id, sort: row.data.sort, trades: row.data.trades })), own = trades.length ? trades : scene.trades, words = tradeWords(visuals);
  const ids = partsOf(scene), nameOf = (id: string) => scene.parts.find((entry) => entry.id === id)?.name || tidy(id);
  // Slopes and walls of a photo are one layer: "Roof" and "Roof 2" wear the same.
  const same = new Map<string, string[]>();
  for (const id of ids) { const name = scene.shape.type === "photo" ? nameOf(id).replace(/ \d+$/, "") : nameOf(id); same.set(name, [...(same.get(name) || []), id]); }
  // An area that was found says what it is by its id; of one a person outlined, its name is what there is to go by.
  const wornBy = (name: string, id: string) => {
    const sorts = scene.shape.type === "photo" ? WORN[id.replace(/_\d+$/, "")] : undefined;
    if (!sorts) return visualWears(name, rows, own, words);
    const fits = sorts.flatMap((sort) => rows.filter((row) => row.sort === sort));
    return fits.find((row) => row.trades.some((trade) => own.includes(trade))) || fits[0] || null;
  };
  const dressed = [...same].flatMap(([name, parts]) => { const material = wornBy(name, parts[0]!); return material ? [{ name, parts, material }] : []; });
  if (!dressed.length) throw badRequest("visual_no_part", "Mark what can change first.");
  if (scene.shape.type !== "photo" || ids.length < 2) {
    // Of a model, the first of its parts (in the order it names them: the outside first) that says what it wears.
    const order = scene.parts.map((part) => part.name), byOrder = [...dressed].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    const { name, parts, material } = byOrder.find((entry) => visualWears(entry.name, rows, own, words, true)) || byOrder[0]!; return { choices: [], layers: [{ id: parts[0]!, name, about: "", on: { surface: "parts", parts: [parts[0]!] }, material: material.id }] };
  }
  // Everything on the photo the company does, each with its materials to choose from. The rest stays as photographed.
  const theirs = dressed.filter((entry) => entry.material.trades.some((trade) => own.includes(trade))), used = theirs.length ? theirs : dressed.slice(0, 1), choices: VisualSet["choices"] = [];
  for (const { material } of used) if (!choices.some((choice) => choice.id === material.sort)) choices.push({ id: material.sort, name: tidy(material.sort), options: [], sorts: [material.sort], start: material.id });
  return { choices, layers: used.map(({ name, parts, material }) => ({ id: parts[0]!, name, about: "", on: { surface: "parts", parts }, choice: material.sort })) };
}
const partsOf = (scene: VisualScene) => scene.shape.type === "solids" ? [...new Set(scene.shape.solids.map((solid) => solid.part))] : scene.shape.type === "file" ? Object.keys(scene.shape.parts) : scene.shape.type === "photo" ? scene.shape.parts.map((part) => part.id) : [];
const tidy = (key: string) => { const words = key.replace(/_/g, " "); return words.charAt(0).toUpperCase() + words.slice(1); };

export async function startOwnSet(ctx: PlatformAuthContext, start: StartFrom, options: { name?: string; trades?: string[] } = {}) {
  const visuals = await readVisuals(ctx.orgId), taken = visuals.own.filter((row) => row.kind === "visual_set").map((row) => (row.data as VisualSet).name);
  if (start.from === "set") {
    const set = visuals.get("visual_set", start.id);
    if (!set) throw notFound("visual_not_found", "It is no longer there.");
    return saveOwnVisual(ctx, "visual_set", { ...set, name: free(options.name?.trim() || set.name, taken) });
  }
  let sceneId = "", scene: VisualScene | null = null;
  if (start.from === "scene") {
    // The plainest house: the one the most trades use (a flat roof is only for roofers).
    const houses = visuals.all("visual_scene").filter((row) => row.data.shape.type === "house").sort((a, b) => b.data.trades.length - a.data.trades.length);
    sceneId = start.id || houses[0]?.id || "";
    scene = visuals.get("visual_scene", sceneId);
    if (!scene) throw notFound("visual_not_found", "It is no longer there.");
    if (start.property && scene.shape.type !== "house") throw badRequest("visual_property_house", "This customer's model needs a house for when there is none.");
  } else {
    const saved = await saveOwnVisual(ctx, "visual_scene", start.scene);
    sceneId = saved.id; scene = saved.data as VisualScene;
  }
  const trades = options.trades?.length ? options.trades : scene.trades, fresh = sceneId.startsWith("org.") && !visuals.get("visual_scene", sceneId) ? await readVisuals(ctx.orgId) : visuals;
  const name = free(options.name?.trim() || (start.from === "scene" && start.property ? "This customer's home" : scene.name), taken);
  return saveOwnVisual(ctx, "visual_set", { name, trades: trades.filter((id) => tradeNames(fresh)[id]), source: start.from === "scene" && start.property ? "property" : "scene", scene: sceneId, ...firstLayer(fresh, scene, trades) });
}

/** A material from a photo of a sample: what the photo shows across is `w` feet, and it repeats from there. */
export async function materialFromPhoto(ctx: PlatformAuthContext, input: { media_id: string; name: string; w: number; h: number; sort?: string; trades?: string[]; brand?: string; tint?: boolean; colors?: VisualMaterial["colors"]; owner?: string; finish?: Partial<VisualMaterial["finish"]>; thickness_in?: number }) {
  return saveOwnVisual(ctx, "visual_material", {
    name: input.name, sort: input.sort || "own", trades: input.trades || [], ...(input.brand ? { brand: input.brand } : {}),
    look: { type: "image", image: `media:${input.media_id}`, w: input.w, h: input.h, tint: !!input.tint, credit: { owner: input.owner || "Your company", permission: "ours" } },
    colors: input.colors || [], ...(input.finish ? { finish: input.finish } : {}), ...(input.thickness_in ? { thickness_in: input.thickness_in } : {})
  });
}

/** A photo of a house or a room, its surfaces found, as a visualization to choose on: for the assistant. Areas can be moved in the builder. */
export async function visualFromPhoto(ctx: PlatformAuthContext, mediaId: string, options: { name?: string; trades?: string[] } = {}) {
  const found = await findPhotoAreas(ctx.orgId, mediaId);
  if (!found.areas.length) throw badRequest("visual_photo_empty", "There is no roof, wall, cabinet or other surface to see on that photo.");
  const trades = options.trades?.length ? options.trades : await companyTrades(ctx.orgId), name = options.name?.trim() || "Your photo";
  return startOwnSet(ctx, { from: "photo", scene: { name, trades: [], shape: { type: "photo", image: `media:${mediaId}`, credit: { owner: "Your company", permission: "ours" }, parts: found.areas }, parts: found.parts } }, { name, trades });
}
