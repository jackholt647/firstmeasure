/**
 * How a company's logo is placed on a marketing piece (docs/architecture/marketing-suite.md, "The logo"): the part of
 * the file that is the logo, its shape, and what it needs behind it on each background a design has. A logo that brings
 * its own background, or can be read where it stands, gets nothing; any other gets a plate drawn to its own shape.
 */
import type { JsonObject } from "../../platform/storage.js";

export type LogoPlace = "paper" | "tint" | "brand" | "deep" | "photo";
/** What an image's `props.mark` holds: the shape of the logo, the part of the file it is, and the plate ("" for none). */
export type LogoMark = { aspect: number; trim: { x: number; y: number; w: number; h: number }; plate: string };
type Rgb = [number, number, number];
const WHITE = "#ffffff", DARK = "#17202c", FALLBACK = "#1d4ed8";
/** How much of a logo's drawing may disappear into a background before it needs a plate there. */
const LOST = 0.35;

const hex = (value: string): Rgb => {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value.trim()), long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(value.trim());
  if (short) return [1, 2, 3].map((i) => parseInt(short[i]! + short[i]!, 16)) as Rgb;
  return long ? [1, 2, 3].map((i) => parseInt(long[i]!, 16)) as Rgb : hex(FALLBACK);
};
const linear = (value: number) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const light = (r: number, g: number, b: number) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
/** CSS color-mix(in oklab, ...), which the designs' dark and pale brand colors are made with. */
function mix(a: Rgb, b: Rgb, part: number): Rgb {
  const lab = ([r, g, bl]: Rgb) => {
    const [x, y, z] = [linear(r), linear(g), linear(bl)];
    const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z), m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z), s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  const one = lab(a), two = lab(b), [L, A, B] = one.map((value, i) => value * part + two[i]! * (1 - part)) as [number, number, number];
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((value) => Math.round(255 * Math.min(1, Math.max(0, value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055)))) as Rgb;
}
/** The flat backgrounds FirstMate's designs print on. A photo has no one color, so it is not here. */
export const backgrounds = (primary: string): Record<Exclude<LogoPlace, "photo">, Rgb> => {
  const brand = hex(primary), night: Rgb = [11, 18, 32];
  return { paper: [255, 255, 255], tint: mix(brand, [255, 255, 255], 0.08), brand, deep: mix(brand, night, 0.36) };
};

type Seen = { aspect: number; trim: LogoMark["trim"]; own: boolean; lost: (background: Rgb) => number };
const read = new Map<string, Seen>();

async function look(logo: string): Promise<Seen> {
  const at = logo.indexOf(","), bytes = /;base64,/i.test(logo.slice(0, 80)) ? Buffer.from(logo.slice(at + 1), "base64") : Buffer.from(decodeURIComponent(logo.slice(at + 1)));
  const { data, info } = await (await import("sharp")).default(bytes, { failOn: "none", limitInputPixels: 120_000_000 }).rotate().resize({ width: 320, height: 320, fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info, px = (x: number, y: number) => (y * width + x) * channels;
  const alpha = (x: number, y: number) => data[px(x, y) + 3]!;
  const white = (x: number, y: number) => { const i = px(x, y); return data[i]! > 246 && data[i + 1]! > 246 && data[i + 2]! > 246; };
  const around: Array<[number, number]> = []; for (let x = 0; x < width; x += 1) around.push([x, 0], [x, height - 1]); for (let y = 0; y < height; y += 1) around.push([0, y], [width - 1, y]);
  // A logo saved on white paper: the paper is cut down too, to an even edge around the logo.
  const onWhite = around.every(([x, y]) => alpha(x, y) > 250 && white(x, y));
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (onWhite ? !white(x, y) : alpha(x, y) > 24) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  if (right < left || bottom < top) return { aspect: width / height, trim: { x: 0, y: 0, w: 1, h: 1 }, own: true, lost: () => 0 };
  const edge = onWhite ? Math.round(Math.min(right - left, bottom - top) * 0.12) + 1 : 0;
  left = Math.max(0, left - edge); top = Math.max(0, top - edge); right = Math.min(width - 1, right + edge); bottom = Math.min(height - 1, bottom + edge);
  const w = right - left + 1, h = bottom - top + 1;
  let filled = 0;
  for (let y = top; y <= bottom; y += 1) for (let x = left; x <= right; x += 1) if (alpha(x, y) > 200) filled += 1;
  /** The share of the logo's edges, inside it and around it, that cannot be told apart on this background. */
  const lost = (background: Rgb) => {
    const shade = new Float64Array(w * h), solid = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const i = px(x + left, y + top), a = data[i + 3]! / 255, on = (c: number) => data[i + c]! * a + background[c]! * (1 - a);
      shade[y * w + x] = light(on(0), on(1), on(2)); solid[y * w + x] = a > 0.5 ? 1 : 0;
    }
    const paper = light(...background), ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    let edges = 0, gone = 0;
    const step = Math.max(2, Math.round(Math.max(w, h) / 120));
    const between = (i: number, j: number) => {
      const apart = solid[i] !== solid[j];
      if (!apart && !(solid[i] && ratio(shade[i]!, shade[j]!) >= 1.5)) return;
      edges += 1;
      if (apart ? ratio(shade[solid[i] ? i : j]!, paper) < 1.7 : false) gone += 1;
    };
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const i = y * w + x; if (x + step < w) between(i, i + step); if (y + step < h) between(i, i + step * w); }
    return edges ? gone / edges : 0;
  };
  return { aspect: w / h, trim: { x: left / width, y: top / height, w: w / width, h: h / height }, own: filled / (w * h) >= 0.72, lost };
}

/** The logo on every background. `logo` is the picture itself (a data address); anything else is drawn as it is. */
export async function logoMarks(logo: string, primary: string): Promise<Record<LogoPlace, LogoMark> | null> {
  if (!logo.startsWith("data:")) return null;
  const key = `${logo.length}:${logo.slice(-120)}`;
  let seen = read.get(key);
  if (!seen) {
    seen = await look(logo).catch(() => undefined);
    if (!seen) return null;
    read.set(key, seen); if (read.size > 200) read.delete(read.keys().next().value!);
  }
  const { aspect, trim, own, lost } = seen, flat = backgrounds(primary);
  const plate = lost([255, 255, 255]) <= Math.max(LOST, lost(hex(DARK))) ? WHITE : DARK;
  const on = (background: Rgb | null): LogoMark => ({ aspect, trim, plate: own || (background && lost(background) <= LOST) ? "" : plate });
  return { paper: on(flat.paper), tint: on(flat.tint), brand: on(flat.brand), deep: on(flat.deep), photo: on(null) };
}
