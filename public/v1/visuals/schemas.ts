import { z } from "zod";

/**
 * Visualization sets (docs/architecture/presentation-visuals.md). Everything a homeowner can look at, turn, open up
 * layer by layer and choose a finish on is these five kinds of data; code only draws them. Sizes are real: feet, or
 * inches where the field's name ends in `_in`, so a 4 ft roll of underlayment is 4 ft wide on any roof.
 *
 *   trade    -> what kind of work (roofing, siding, kitchens): whose sets come first in a search
 *   brand    -> who makes a product, its logo, and whether we may use its pictures
 *   material -> one product's look, the size one repeat of its picture really is, and its colors
 *   scene    -> what is looked at: a house, a room built from solids, a 3D file, a photo with areas marked on it
 *   set      -> an ordered list of layers laid on a scene, and the choices that decide what some are made of
 *
 * FirstMate's are config library entries. An organization's own are the same data in its `visual_library` collection,
 * under ids that start with `org.`.
 */
export const VISUAL_KINDS = ["visual_trade", "visual_brand", "visual_material", "visual_scene", "visual_set"] as const;
export type VisualKind = (typeof VISUAL_KINDS)[number];

export const libraryId = /^[a-z][a-z0-9_]{0,79}$/;
export const visualId = z.string().regex(/^(org\.)?[a-zA-Z][A-Za-z0-9_-]{0,119}$/);
const key = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/, "Use lowercase letters, numbers and underscores.");
const line = (max: number) => z.string().trim().min(1).max(max);
const words = z.array(z.string().trim().min(1).max(60)).max(40).default([]);
const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
const feet = z.number().min(-2000).max(2000), size = z.number().positive().max(2000);
const point2 = z.tuple([feet, feet]), point3 = z.tuple([feet, feet, feet]);
/** A library picture (`asset:<sha256>`) or one of the organization's own media items (`media:<id>`). */
export const pictureRef = z.string().regex(/^(asset:[0-9a-f]{64}|media:[A-Za-z0-9_-]{1,120})$/);
const found = { trades: z.array(key).max(20).default([]), tags: words, terms: words };

/** Whose picture this is. `ask` until the maker says yes; anything `refused` is left out everywhere it would be drawn. */
export const PERMISSIONS = ["ours", "allowed", "granted", "ask", "refused"] as const;
const credit = z.object({ owner: line(120), url: z.string().url().max(500).optional(), permission: z.enum(PERMISSIONS).default("ask"), note: z.string().trim().max(300).optional() }).strict();

export const visualTradeSchema = z.object({
  name: line(60), icon: z.string().regex(/^fa-[a-z0-9-]+$/).default("fa-house"), order: z.number().int().min(0).max(1000).default(100),
  /** Company services (company-profile/catalog.ts) that make this one of the company's own trades. */
  services: z.array(key).max(40).default([]), terms: words
}).strict();
export type VisualTrade = z.infer<typeof visualTradeSchema>;

export const visualBrandSchema = z.object({
  name: line(80), logo: pictureRef.optional(), logo_dark: pictureRef.optional(), url: z.string().url().max(300).optional(),
  trades: found.trades, terms: words, credit
}).strict();
export type VisualBrand = z.infer<typeof visualBrandSchema>;

/** One picture of a whole thing (a door leaf): it fills what it is put on. Everything else is laid at its real size. */
const fit = z.boolean().optional();
/** Degrees the picture is turned on the surface. */
const turn = z.number().min(-360).max(360).optional();
/** How a surface is drawn: a picture whose one repeat is a known size, a drawn pattern, or plain color. */
export const visualLookSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("image"), image: pictureRef, w: size, h: size, normal: pictureRef.optional(), /** The picture is gray and takes the color chosen. */ tint: z.boolean().default(false), fit, turn, credit }).strict(),
  z.object({ type: z.literal("pattern"), pattern: key, w: size, h: size, options: z.record(z.union([z.string().max(120), z.number(), z.boolean()])).default({}), turn }).strict(),
  z.object({ type: z.literal("color") }).strict()
]);
export const visualMaterialSchema = z.object({
  name: line(120), brand: visualId.optional(), about: z.string().trim().max(300).default(""), ...found,
  /** What sort of product it is (shingle, underlayment, siding, countertop): sets offer materials by it. */
  sort: key,
  look: visualLookSchema,
  colors: z.array(z.object({ id: key, name: line(80), hex, look: visualLookSchema.optional(), /** A color that is several, as granules are: a drawn pattern mixes them, and `hex` stays its swatch. */ blend: z.array(hex).min(2).max(12).optional() }).strict()).max(120).default([]),
  finish: z.object({ roughness: z.number().min(0).max(1).default(.85), metalness: z.number().min(0).max(1).default(0), relief: z.number().min(0).max(4).default(1), opacity: z.number().min(.05).max(1).default(1), glow: z.number().min(0).max(2).default(0) }).strict().default({}),
  thickness_in: z.number().min(0).max(24).default(0),
  /** What stands up from it in rows: the seams of a metal roof, the battens of a wall. */
  ribs: z.object({ every_in: z.number().min(1).max(120), width_in: z.number().min(.1).max(24), height_in: z.number().min(.1).max(12) }).strict().optional(),
  /** A product photo for lists and pop-ups. */
  photo: z.object({ image: pictureRef, credit }).strict().optional(),
  /** Names a price book item, a selection's option or a material list may use for it, so a choice finds its look. */
  matches: words
}).strict();
export type VisualMaterial = z.infer<typeof visualMaterialSchema>;

export const ROOF_EDGES = ["eave", "rake", "valley", "ridge", "hip", "wall_side", "wall_head", "transition", "parapet", "chimney", "skylight", "other"] as const;
export const OPENINGS = ["window", "door", "garage", "skylight", "vent", "other"] as const;
/** A house in feet, z up. A FirstMeasure report is read into this shape too, so a set works on either. */
export const houseSchema = z.object({
  faces: z.array(z.object({ id: line(60), ring: z.array(point3).min(3).max(400), holes: z.array(z.array(point3).min(3)).max(40).optional(), label: z.string().max(80).optional() }).strict()).min(1).max(2000),
  /** One per side of a face. `type` is the report's own, never worked out again from the shape. */
  edges: z.array(z.object({ face: line(60), type: z.enum(ROOF_EDGES), a: point3, b: point3 }).strict()).max(20000).default([]),
  /** Without walls, plain ones are drawn down from the eaves. */
  walls: z.array(z.object({ id: line(60), ring: z.array(point3).min(3).max(400), holes: z.array(z.array(point3).min(3)).max(200).optional(), label: z.string().max(80).optional() }).strict()).max(4000).default([]),
  openings: z.array(z.object({ id: line(60), wall: z.string().max(60).optional(), type: z.enum(OPENINGS), ring: z.array(point3).min(3).max(100) }).strict()).max(2000).default([]),
  ground: feet.optional()
}).strict();
export type HouseModel = z.infer<typeof houseSchema>;

/** Solids a room or an object is built from. x is right, y is up, z is towards whoever is looking. */
const solidShape = z.discriminatedUnion("type", [
  z.object({ type: z.literal("box"), size: z.tuple([size, size, size]), round: z.number().min(0).max(2).optional() }).strict(),
  z.object({ type: z.literal("cylinder"), r: size, r_top: z.number().min(0).max(500).optional(), h: size }).strict(),
  z.object({ type: z.literal("sphere"), r: size, scale: z.tuple([size, size, size]).optional() }).strict(),
  /** An outline pushed back by `depth`; `holes` are cut through it. */
  z.object({ type: z.literal("outline"), points: z.array(point2).min(3).max(400), holes: z.array(z.array(point2).min(3)).max(40).optional(), depth: size, bevel: z.number().min(0).max(1).optional() }).strict(),
  /** A side view turned around an upright line: a lamp, a basin, a bottle. */
  z.object({ type: z.literal("turned"), profile: z.array(point2).min(2).max(200) }).strict(),
  z.object({ type: z.literal("tube"), path: z.array(point3).min(2).max(100), r: size, closed: z.boolean().optional() }).strict()
]);
const solidSchema = z.object({
  part: key, shape: solidShape, at: point3.default([0, 0, 0]), turn: z.tuple([z.number(), z.number(), z.number()]).optional(),
  /** Copies along a row, a grid or a stack. */
  repeat: z.object({ count: z.tuple([z.number().int().min(1).max(200), z.number().int().min(1).max(200), z.number().int().min(1).max(200)]), step: point3 }).strict().optional(),
  color: hex.optional(), glow: z.number().min(0).max(2).optional(),
  /** Shown only while this option is chosen: another vanity, a farmhouse sink. */
  when: z.object({ choice: key, is: z.array(z.string().max(160)).min(1).max(40) }).strict().optional()
}).strict();
const viewSchema = z.object({
  id: key, name: line(60),
  /** What to face. Without one, the whole scene. */
  part: key.optional(), at: point3.optional(),
  /** Degrees around and above, and how much of the frame it fills. Left out, the best side is worked out. */
  around: z.number().min(-360).max(360).optional(), above: z.number().min(-20).max(90).optional(), fill: z.number().min(.1).max(3).optional()
}).strict();
export const visualSceneSchema = z.object({
  name: line(80), about: z.string().trim().max(300).default(""), ...found,
  shape: z.discriminatedUnion("type", [
    z.object({ type: z.literal("house"), house: houseSchema }).strict(),
    z.object({ type: z.literal("solids"), solids: z.array(solidSchema).min(1).max(1500) }).strict(),
    /** A .glb file: each part is the names of the meshes it is made of. */
    z.object({ type: z.literal("file"), file: pictureRef, scale: z.number().positive().max(10000).default(1), parts: z.record(key, z.array(line(200)).min(1).max(400)), credit }).strict(),
    /** A photo: each part is outlined on it (0..1 across and down) and lies on a flat quad of a known size. */
    z.object({ type: z.literal("photo"), image: pictureRef, credit, parts: z.array(z.object({ id: key, outlines: z.array(z.array(point2).min(3).max(400)).min(1).max(60), quad: z.array(point2).length(4).optional(), w: size.optional(), h: size.optional(),
      /** Lay it over what stands in front too. Left out, a shrub or a railing of other colors than the surface stays the photo's. */
      whole: z.boolean().optional() }).strict()).min(1).max(60) }).strict()
  ]),
  /** What people call each part, and where a tap on it looks. */
  parts: z.array(z.object({ id: key, name: line(60) }).strict()).max(80).default([]),
  views: z.array(viewSchema).max(40).default([])
}).strict();
export type VisualScene = z.infer<typeof visualSceneSchema>;

/** Where a layer lies. On a house: its roof, walls or openings, all of it or along named edges. In a room: named parts. */
export const layerTargetSchema = z.discriminatedUnion("surface", [
  z.object({ surface: z.literal("roof"), cover: z.enum(["all", "edges", "joints", "line"]).default("all"), edges: z.array(z.enum(ROOF_EDGES)).max(10).optional(), width_in: z.number().positive().max(240).optional(),
    /** Along eaves: how far past the outside wall it has to reach, in whole rolls of `width_in`. */
    past_wall_in: z.number().positive().max(120).optional(),
    /** `joints`: the size of one sheet in feet, 8 by 4 left out. */
    sheet: z.tuple([z.number().min(1).max(40), z.number().min(1).max(40)]).optional() }).strict(),
  z.object({ surface: z.literal("walls"), cover: z.enum(["all", "corners", "base", "around_openings"]).default("all"), width_in: z.number().positive().max(240).optional() }).strict(),
  z.object({ surface: z.literal("openings"), types: z.array(z.enum(OPENINGS)).max(6).optional(), piece: z.enum(["all", "frame", "glass", "panel", "trim"]).default("all") }).strict(),
  z.object({ surface: z.literal("trim"), piece: z.enum(["gutters", "downspouts", "fascia", "soffit", "ridge_cap", "ridge_vent", "drip_edge"]) }).strict(),
  z.object({ surface: z.literal("parts"), parts: z.array(key).min(1).max(60) }).strict()
]);
export type LayerTarget = z.infer<typeof layerTargetSchema>;
/** `material` or `material#color`. */
export const materialRef = z.string().regex(/^(org\.)?[a-zA-Z][A-Za-z0-9_-]{0,119}(#[a-z][a-z0-9_]{0,59})?$/);

export const visualSetSchema = z.object({
  name: line(80), about: z.string().trim().max(300).default(""), ...found,
  /** `property`: this home's own FirstMeasure model, and `scene` when there is none. */
  source: z.enum(["property", "scene"]).default("scene"), scene: visualId,
  choices: z.array(z.object({
    id: key, name: line(60), options: z.array(materialRef).max(200).default([]),
    /** Every material of these sorts too, the company's own included. */
    sorts: z.array(key).max(10).default([]),
    start: materialRef.optional()
  }).strict()).max(24).default([]),
  /** From the first thing put down to the last. */
  layers: z.array(z.object({
    id: key, name: line(60), about: z.string().trim().max(300).default(""), on: layerTargetSchema,
    choice: key.optional(), material: materialRef.optional(),
    /** What was there before the work: shown, then taken away. */
    old: z.boolean().optional()
  }).strict()).min(1).max(40),
  views: z.array(viewSchema).max(40).default([]),
  start: z.object({ show: z.enum(["finished", "layers", "before", "cutaway"]).default("finished"), view: key.optional() }).strict().default({})
}).strict();
export type VisualSet = z.infer<typeof visualSetSchema>;

export type VisualData = { visual_trade: VisualTrade; visual_brand: VisualBrand; visual_material: VisualMaterial; visual_scene: VisualScene; visual_set: VisualSet };
export const VISUAL_SCHEMAS: { [K in VisualKind]: z.ZodType<VisualData[K], z.ZodTypeDef, unknown> } = {
  visual_trade: visualTradeSchema, visual_brand: visualBrandSchema, visual_material: visualMaterialSchema, visual_scene: visualSceneSchema, visual_set: visualSetSchema
};

export const splitRef = (ref: string) => { const [id = "", color = ""] = ref.split("#"); return { id, color }; };
type Find = <K extends VisualKind>(kind: K, id: string) => VisualData[K] | null;

/** What is wrong with an entry beyond its shape: names that lead nowhere. One sentence each. */
export function visualProblems(kind: VisualKind, data: VisualData[VisualKind], find: Find): string[] {
  const out: string[] = [], twice = (what: string, ids: string[]) => { for (const id of new Set(ids.filter((entry, index) => ids.indexOf(entry) !== index))) out.push(`${what} ${id} is there twice.`); };
  for (const trade of kind === "visual_trade" ? [] : (data as VisualSet).trades) if (!find("visual_trade", trade)) out.push(`There is no trade ${trade}.`);
  const material = (where: string, ref: string) => {
    const { id, color } = splitRef(ref), entry = find("visual_material", id);
    if (!entry) out.push(`${where}: there is no material ${id}.`);
    else if (color && !entry.colors.some((option) => option.id === color)) out.push(`${where}: ${entry.name} has no color ${color}.`);
  };
  if (kind === "visual_material") {
    const entry = data as VisualMaterial;
    if (entry.brand && !find("visual_brand", entry.brand)) out.push(`There is no brand ${entry.brand}.`);
    twice("Color", entry.colors.map((color) => color.id));
    if (entry.look.type === "color" && !entry.colors.length) out.push("A plain color needs at least one color.");
  }
  if (kind === "visual_scene") {
    const entry = data as VisualScene, known = scenePartIds(entry);
    twice("View", entry.views.map((view) => view.id));
    for (const part of entry.parts) if (known && !known.has(part.id)) out.push(`Nothing in the scene is the part ${part.id}.`);
    for (const view of entry.views) if (view.part && known && !known.has(view.part)) out.push(`View ${view.id} looks at ${view.part}, which is not a part.`);
  }
  if (kind === "visual_set") {
    const entry = data as VisualSet, scene = find("visual_scene", entry.scene), choices = new Set(entry.choices.map((choice) => choice.id));
    twice("Choice", entry.choices.map((choice) => choice.id)); twice("Layer", entry.layers.map((layer) => layer.id));
    if (!scene) out.push(`There is no scene ${entry.scene}.`);
    else if (entry.source === "property" && scene.shape.type !== "house") out.push("A set shown on the home's own model needs a house for when there is none.");
    const known = scene ? scenePartIds(scene) : null, views = new Set([...entry.views, ...(scene?.views || [])].map((view) => view.id));
    for (const choice of entry.choices) {
      if (!choice.options.length && !choice.sorts.length) out.push(`${choice.name} has nothing to choose from.`);
      for (const option of [...choice.options, ...(choice.start ? [choice.start] : [])]) material(choice.name, option);
    }
    for (const layer of entry.layers) {
      if (!!layer.choice === !!layer.material) out.push(`${layer.name} needs a material or a choice, one of the two.`);
      if (layer.choice && !choices.has(layer.choice)) out.push(`${layer.name} follows ${layer.choice}, which is not a choice.`);
      if (layer.material) material(layer.name, layer.material);
      if (layer.on.surface === "roof" && layer.on.cover !== "all" && layer.on.cover !== "joints" && !layer.on.edges?.length) out.push(`${layer.name} needs the edges it runs along.`);
      if (scene && (layer.on.surface === "parts") === (scene.shape.type === "house")) out.push(`${layer.name} lies on ${layer.on.surface}, which this scene does not have.`);
      if (layer.on.surface === "parts" && known) for (const part of layer.on.parts) if (!known.has(part)) out.push(`${layer.name}: there is no part ${part} in the scene.`);
    }
    if (entry.start.view && !views.has(entry.start.view)) out.push(`There is no view ${entry.start.view}.`);
  }
  return out.slice(0, 40);
}
/** The parts a scene has; null for a house, whose surfaces are always the same. */
export function scenePartIds(scene: VisualScene): Set<string> | null {
  const { shape } = scene;
  return shape.type === "solids" ? new Set(shape.solids.map((solid) => solid.part)) : shape.type === "file" ? new Set(Object.keys(shape.parts)) : shape.type === "photo" ? new Set(shape.parts.map((part) => part.id)) : null;
}
/** Every picture an entry names, and what we may do with it. */
export function picturesOf(value: unknown): Array<{ ref: string; permission: string }> {
  const out: Array<{ ref: string; permission: string }> = [];
  const visit = (node: unknown, permission: string) => {
    if (typeof node === "string") { if (pictureRef.safeParse(node).success) out.push({ ref: node, permission }); return; }
    if (Array.isArray(node)) { node.forEach((entry) => visit(entry, permission)); return; }
    if (!node || typeof node !== "object") return;
    const own = (node as { credit?: { permission?: string } }).credit?.permission || permission;
    for (const entry of Object.values(node)) visit(entry, own);
  };
  visit(value, "ours");
  return out;
}
