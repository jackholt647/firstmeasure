import { readAsset } from "../config-library/assets.js";
import { readMediaFile, type JsonObject } from "../platform/storage.js";
import { splitRef, type VisualMaterial } from "./schemas.js";
import type { VisualBundle } from "./library.js";

/**
 * What a printed page needs to draw its visualizations: the drawing code and the pictures it starts with, all in the page,
 * because a print fetches nothing. There is no graphics card either; visual-canvas.js draws the same view without one.
 */
const FILES = ["vendor/three-r128.min.js", "visual-geometry.js", "visual-house.js", "visual-patterns.js", "visual-canvas.js", "visual-photo.js", "visual-engine.js", "firstmate-visuals.js"];
const MOST = 24 * 1024 * 1024;
const LIBRARY = /^\/v1\/config-library\/assets\/([0-9a-f]{64})$/, MEDIA = /^\/v1\/platform\/organizations\/([^/]+)\/media\/([^/]+)\/file$/;

/** The pictures its first look shows, and no others: a set may offer hundreds of colors. */
function shown(visual: VisualBundle, start: JsonObject): string[] {
  const choices = (start.choices && typeof start.choices === "object" ? start.choices : {}) as Record<string, string>;
  const refs = visual.set.layers.map((layer) => { const choice = visual.set.choices.find((entry) => entry.id === layer.choice); return layer.material || choices[layer.choice || ""] || choice?.start || choice?.options[0] || ""; });
  const looks = refs.map((ref) => { const { id, color } = splitRef(ref), entry = visual.materials[id] as VisualMaterial | undefined; return (entry?.colors.find((option) => option.id === color) || entry?.colors[0])?.look || entry?.look; });
  return [...looks, visual.scene.shape].flatMap((entry) => entry && "image" in entry ? [entry.image, ...("normal" in entry && entry.normal ? [entry.normal] : [])] : entry && "file" in entry ? [entry.file] : []);
}

/** Scripts for the print page, or "" when nothing on it is a visualization. `orgId`: whose own pictures may be put in it. */
export async function visualPrintScripts(definition: JsonObject, widgetData: Record<string, unknown>, orgId: string, readFile: (path: string) => Promise<string>, inline: (source: string) => string, json: (value: unknown) => string) {
  const bundles = Object.entries(widgetData).filter((entry): entry is [string, VisualBundle] => { const value = entry[1] as VisualBundle | null; return !!value?.set?.layers && !!value.scene?.shape && !!value.materials; });
  if (!bundles.length) return "";
  const starts = new Map<string, JsonObject>(), visit = (node: unknown) => { if (Array.isArray(node)) { node.forEach(visit); return; } if (!node || typeof node !== "object") return; const entry = node as JsonObject, props = entry.props as JsonObject | undefined; if (String(props?.widget || "").split("@")[0] === "doc.visual") starts.set(String(entry.id), ((props!.config as JsonObject | undefined)?.start || {}) as JsonObject); Object.values(entry).forEach(visit); };
  visit(definition);
  const pictures: Record<string, string> = {}; let size = 0;
  for (const address of new Set(bundles.flatMap(([node, visual]) => shown(visual, starts.get(node) || {})))) {
    const library = LIBRARY.exec(address), media = MEDIA.exec(address);
    const file = library ? await readAsset(library[1]!).then((asset) => ({ bytes: asset.bytes, type: asset.content_type }), () => null)
      : media && orgId && decodeURIComponent(media[1]!) === orgId ? await readMediaFile(orgId, decodeURIComponent(media[2]!)).then((found) => ({ bytes: found.bytes, type: String(found.contentType || "") }), () => null) : null;
    if (!file || !/^(image\/(png|jpeg|webp|gif|avif)|model\/gltf-binary)$/.test(file.type) || size + file.bytes.length > MOST) continue;
    size += file.bytes.length; pictures[address] = `data:${file.type};base64,${file.bytes.toString("base64")}`;
  }
  const kinds = new Set(bundles.map(([, visual]) => visual.scene.shape.type)), files = FILES.filter((file) => file !== "visual-photo.js" || kinds.has("photo"));
  if (kinds.has("file")) files.splice(1, 0, "vendor/three-r128-gltf.min.js", "visual-file.js");
  const sources = await Promise.all(files.map((file) => readFile(`visuals/${file}`)));
  return `<script>window.__fmvPictures=${json(pictures)};</script>\n${sources.map((source) => `<script>${inline(source)}</script>`).join("\n")}`;
}
