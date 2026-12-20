/**
 * A piece's photos as they go on paper (docs/architecture/marketing-suite.md, "Photos"): turned upright, cut to the
 * size they print at and written again without metadata, so where a photo was taken never leaves with the print.
 */
import type { JsonObject } from "../../platform/storage.js";
import { readMediaFile } from "../../platform/storage.js";

const ASSET = /(?:^asset:|\/config-library\/assets\/)([0-9a-f]{64})/;
export const mediaPrefix = (orgId: string) => `/v1/platform/organizations/${encodeURIComponent(orgId)}/media/`;
/** A library photo by its address in a page. */
export const stockUrl = (value: string) => { const hash = ASSET.exec(value)?.[1]; return hash ? `/v1/config-library/assets/${hash}` : value; };
export const isStock = (value: unknown) => ASSET.test(String(value ?? ""));

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? "").trim();
const sharpFor = async (bytes: Buffer) => (await import("sharp")).default(bytes, { failOn: "none", limitInputPixels: 120_000_000 });

export type UsedPhoto = { node: string; name: string; media: JsonObject; media_id: string; stock: boolean; w: number; h: number; fit: string; crop: JsonObject };
/** Every picture a resolved design draws, with the size it is printed at in points. */
export function photosIn(definition: JsonObject): UsedPhoto[] {
  const out: UsedPhoto[] = [];
  const add = (node: JsonObject, media: unknown, w: number, h: number, fit = "cover", crop: unknown = null) => {
    const ref = obj(media), id = text(ref.media_id || ref.id);
    if (id || text(ref.url)) out.push({ node: text(node.id), name: text(node.name), media: ref, media_id: id, stock: !id && isStock(ref.url), w, h, fit, crop: obj(crop) });
  };
  const paper = obj(obj(obj(definition.settings).paper).size);
  const visit = (value: unknown, parent: { w: number; h: number }) => {
    const node = obj(value), frame = obj(node.frame), props = obj(node.props), fill = obj(obj(node.style).fill);
    const w = typeof frame.w === "number" && frame.w > 0 ? frame.w : parent.w, h = typeof frame.h === "number" && frame.h > 0 ? frame.h : parent.h;
    if (node.type === "image") add(node, props.media, w, h, text(props.fit) || "cover", props.crop);
    if (fill.type === "image") add(node, fill.media, w, h);
    list(node.children).forEach((child) => visit(child, { w, h }));
  };
  for (const page of list(definition.pages).map(obj)) {
    const size = { w: Number(paper.w_pt) || 612, h: Number(paper.h_pt) || 792 }, fill = obj(obj(page.style).fill);
    if (fill.type === "image") add(page, fill.media, size.w, size.h);
    list(page.children).forEach((child) => visit(child, size));
  }
  return out;
}

async function bytesOf(orgId: string, photo: UsedPhoto): Promise<Buffer | null> {
  if (photo.media_id) return (await readMediaFile(orgId, photo.media_id, "original").catch(() => null))?.bytes ?? null;
  const hash = ASSET.exec(text(photo.media.url))?.[1];
  if (hash) return (await (await import("../../config-library/assets.js")).readAsset(hash).catch(() => null))?.bytes ?? null;
  const inline = /^data:image\/[a-z+.-]+;base64,(.+)$/i.exec(text(photo.media.url));
  return inline ? Buffer.from(inline[1]!, "base64") : null;
}

// Library photos are the same for everyone and never change.
const ready = new Map<string, { url: string; dpi: number }>();

/** One picture as it prints: at most `dpi`, upright, no metadata. `dpi` in the answer is what it really has at that size. */
export async function printImage(orgId: string, photo: UsedPhoto, dpi: number): Promise<{ url: string; dpi: number } | null> {
  const zoom = { w: Math.max(Number(photo.crop.w) || 1, 0.01), h: Math.max(Number(photo.crop.h) || 1, 0.01) };
  const box = { w: photo.w * zoom.w, h: photo.h * zoom.h };
  const key = photo.stock ? [photo.media.url, Math.round(box.w), Math.round(box.h), photo.fit, dpi].join("|") : "";
  if (key && ready.has(key)) return ready.get(key)!;
  const bytes = await bytesOf(orgId, photo);
  if (!bytes?.length) return null;
  if (/^\s*<(\?xml|svg)/i.test(bytes.subarray(0, 200).toString("utf8"))) return { url: `data:image/svg+xml;base64,${bytes.toString("base64")}`, dpi: 9999 };
  const upright = await (await sharpFor(bytes)).rotate().toBuffer({ resolveWithObject: true });
  const { width, height } = upright.info, per = photo.fit === "contain" ? Math.max : Math.min;
  const real = per(width / box.w, height / box.h) * 72;
  const shrink = Math.min(1, dpi / real);
  const image = (await sharpFor(upright.data)).resize({ width: Math.max(1, Math.round(width * shrink)), height: Math.max(1, Math.round(height * shrink)) }).toColourspace("srgb");
  const clear = upright.info.channels === 4 && !(await (await sharpFor(upright.data)).stats()).isOpaque;
  const result = clear ? await image.png().toBuffer() : await image.jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer();
  const done = { url: `data:image/${clear ? "png" : "jpeg"};base64,${result.toString("base64")}`, dpi: Math.round(real) };
  if (key) { ready.set(key, done); if (ready.size > 30) ready.delete(ready.keys().next().value!); }
  return done;
}

/** Puts every photo into the definition itself. `found` says how sharp each is at its size; a photo that cannot be read is left out. */
export async function inlinePhotos(orgId: string, definition: JsonObject, dpi: number): Promise<Array<UsedPhoto & { dpi: number }>> {
  const found: Array<UsedPhoto & { dpi: number }> = [];
  for (const photo of photosIn(definition)) {
    if (/^(data:image\/svg|https?:)/i.test(text(photo.media.url)) && !photo.media_id) continue;
    const image = await printImage(orgId, photo, dpi);
    const { media } = photo;
    delete media.media_id; delete media.id;
    media.url = image?.url || "";
    found.push({ ...photo, dpi: image?.dpi ?? 0 });
  }
  return found;
}

const papers = new Map<string, string>();
/**
 * The paper a logo is legible on: white, or dark for a logo drawn in light colors on nothing. A design prints the logo
 * on this, so a white logo is never lost on a white card nor a dark one on a photo.
 */
export async function logoPaper(logo: string): Promise<string> {
  if (!logo.startsWith("data:")) return "#ffffff";
  const key = `${logo.length}:${logo.slice(-120)}`;
  if (papers.has(key)) return papers.get(key)!;
  const read = async () => {
    const at = logo.indexOf(","), bytes = /;base64,/i.test(logo.slice(0, 80)) ? Buffer.from(logo.slice(at + 1), "base64") : Buffer.from(decodeURIComponent(logo.slice(at + 1)));
    const { data, info } = await (await sharpFor(bytes)).resize({ width: 160, height: 160, fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let seen = 0, light = 0, clear = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      if (data[i + 3]! < 90) { clear += 1; continue; }
      seen += 1;
      if (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]! > 200) light += 1;
    }
    return clear > (seen + clear) * 0.08 && light > seen * 0.35 ? "#17202c" : "#ffffff";
  };
  const paper = await read().catch(() => "#ffffff");
  papers.set(key, paper); if (papers.size > 200) papers.delete(papers.keys().next().value!);
  return paper;
}
