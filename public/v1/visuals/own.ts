import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { readVisuals, saveOwnVisual, tradeNames, tradeWords, visualWears, type Visuals } from "./library.js";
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
  const part = scene.parts[0]?.id || partsOf(scene)[0];
  const name = scene.parts.find((entry) => entry.id === part)?.name || tidy(part || ""), rows = visuals.all("visual_material").map((row) => ({ id: row.id, sort: row.data.sort, trades: row.data.trades }));
  const material = visualWears(name, rows, trades.length ? trades : scene.trades, tradeWords(visuals));
  if (!part || !material) throw badRequest("visual_no_part", "Mark what can change first.");
  return { choices: [], layers: [{ id: part, name, about: "", on: { surface: "parts", parts: [part] }, material: material.id }] };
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
