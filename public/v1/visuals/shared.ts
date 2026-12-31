import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
/** A browser file the server uses too, from public/libraries. The server runs from its source in tests and from `dist` when
 * released, one folder deeper, so both places are looked in. */
export function sharedLibrary<T>(file: string): T {
  const places = [fileURLToPath(new URL(`../../libraries/${file}`, import.meta.url)), path.resolve(process.cwd(), "../libraries", file), path.resolve(process.cwd(), "public/libraries", file)];
  const found = places.find((place) => existsSync(place));
  if (!found) throw new Error(`Unable to load public/libraries/${file}.`);
  return require(found) as T;
}
