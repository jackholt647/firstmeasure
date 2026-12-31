// The visualization library the picker and set builder tests stand on (tests/fixtures/visual-library.json): roofing,
// siding and a kitchen, as entries of the config library in this process only, in place of what ships.
import { readFile } from "node:fs/promises";

export async function useVisualLibrary() {
  const { applyLibraryChange, libraryEntries } = await import("../../config-library/library.js");
  const { VISUAL_SCHEMAS } = await import("../../visuals/schemas.js");
  const entries = JSON.parse(await readFile(new URL("../fixtures/visual-library.json", import.meta.url), "utf8")) as Record<string, Record<string, { name: string }>>;
  for (const kind of Object.keys(entries)) for (const { id, revision } of libraryEntries(kind)) if (!entries[kind]![id]) applyLibraryChange({ kind, id, revision, deleted: true });
  for (const [kind, rows] of Object.entries(entries)) for (const [id, data] of Object.entries(rows)) {
    applyLibraryChange({ kind, id, revision: 1, sha256: `${kind}-${id}`, title: data.name, data: VISUAL_SCHEMAS[kind as keyof typeof VISUAL_SCHEMAS].parse(data) } as never);
  }
}
