// The sample job's photos (`/portal/samples/...`) as data URLs, for a picture drawn in a page that can load nothing.

import { readFile } from "node:fs/promises";
import { browserLibraryFile } from "./widgets/samples.js";

const SAMPLE = /^\/portal\/samples\/(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp)$/i;
const loaded = new Map<string, Promise<string>>();

function samplePhoto(address: string) {
  let photo = loaded.get(address);
  if (!photo) {
    photo = (async () => {
      const bytes = await readFile(browserLibraryFile(`..${address}`, new URL("./widgets/samples.ts", import.meta.url).href));
      const small = await (await import("sharp")).default(bytes, { failOn: "none" }).rotate().resize({ width: 720, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
      return `data:image/jpeg;base64,${small.toString("base64")}`;
    })().catch(() => address);
    loaded.set(address, photo);
  }
  return photo;
}

/** A copy of a value with every sample photo's address replaced by the photo. */
export async function withSamplePhotos<T>(value: T): Promise<T> {
  if (typeof value === "string") return (SAMPLE.test(value) ? await samplePhoto(value) : value) as T;
  if (Array.isArray(value)) return await Promise.all(value.map(withSamplePhotos)) as T;
  if (value && typeof value === "object") return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, entry]) => [key, await withSamplePhotos(entry)]))) as T;
  return value;
}
