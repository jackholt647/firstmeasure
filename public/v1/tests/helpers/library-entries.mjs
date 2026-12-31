import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// The library's entries as the checked-in snapshot has them. LIBRARY_ENTRIES names a folder of entries that are not in
// it yet (<kind>/<id>.json, the data alone), which are laid over it: a deck or a material can be tested before it is saved.
const snapshot = path.resolve(import.meta.dirname, "../../config-library/snapshot"), waiting = process.env.LIBRARY_ENTRIES || "";
const files = (folder) => existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".json")) : [];
const read = (folder, name) => JSON.parse(readFileSync(path.join(folder, name), "utf8"));

/** Every entry of a kind: { id: data }. */
export function libraryEntries(kind) {
  const out = {}, own = path.join(waiting, kind);
  for (const name of files(path.join(snapshot, kind))) { const entry = read(path.join(snapshot, kind), name); out[entry.id] = entry.data; }
  if (waiting) for (const name of files(own)) out[name.slice(0, -5)] = read(own, name);
  return out;
}

/** What GET /v1/config-library/read/<kind> answers. */
export const libraryAnswer = (kind) => JSON.stringify({ ok: true, kind, entries: Object.entries(libraryEntries(kind)).map(([id, data]) => ({ id, revision: 1, title: data.name || id, data })) });

/** Is there a picture for this address, in the snapshot or beside the waiting entries? */
export function hasLibraryAsset(sha256) {
  return [path.join(snapshot, "_assets"), path.join(waiting, "_assets")].some((folder) => existsSync(folder) && readdirSync(folder).some((name) => name.startsWith(sha256)));
}
