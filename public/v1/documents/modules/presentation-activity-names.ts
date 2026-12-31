/** What the ids in the recorded activity are called: read from the presentation as published, never stored with it. */
import type { JsonObject } from "../../platform/storage.js";
import { readDocument } from "../../platform/storage.js";
import { readVisuals, visualBundle, type Visuals } from "../../visuals/library.js";
import { splitRef } from "../../visuals/schemas.js";
import { getRecord, MODULES, VERSIONS } from "./storage.js";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(object) : [];

export type DeckSlide = { id: string; name: string; index: number };
export type DeckNames = {
  id: string; name: string; version: string; archived: boolean; slides: DeckSlide[]; layout: JsonObject;
  /** A slide or pop-up this or an earlier version had. */
  page: (id: string) => string; node: (id: string) => string; visual: (node: string, what: string, value: string) => string;
};

const pageName = (page: JsonObject, fallback: string) => { const name = text(page.name); return name && !/^(page|slide|custom)( ?\d*)?$/i.test(name) ? name : fallback; };
export async function deckNames(orgId: string, moduleId: string, versions: string[] = [], visuals?: Visuals): Promise<DeckNames | null> {
  const module = await getRecord(orgId, MODULES, moduleId).catch(() => null);
  if (!module) return null;
  const read = async (version: string) => object(object((await getRecord(orgId, VERSIONS, `${moduleId}_${version}`).catch(() => null))?.definition).renderer);
  const current = text(module.version), layout = await read(current);
  const older = await Promise.all([...new Set(versions)].filter((version) => version !== current).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).slice(0, 8).map(read));
  const pages = new Map<string, string>(), nodes = new Map<string, { name: string; set: string }>();
  let slides: DeckSlide[] = [];
  const walk = (value: unknown) => { for (const node of list(value)) {
    const props = object(node.props), config = object(props.config), id = text(node.id);
    if (id && !nodes.has(id)) nodes.set(id, { name: text(node.name) || text(config.title) || text(props.title), set: text(props.widget).startsWith("doc.visual") ? text(config.set) : "" });
    walk(node.children);
  } };
  for (const [at, own] of [layout, ...older].entries()) {
    let index = 0;
    const found = list(own.pages).map((page) => {
      const popup = Boolean(page.popup && typeof page.popup === "object"), id = text(page.id);
      if (!popup) index += 1;
      const name = pageName(page, popup ? "Pop-up" : `Slide ${index}`);
      if (!pages.has(id)) pages.set(id, name);
      walk(page.children);
      return { id, name, popup };
    });
    if (at === 0) slides = found.filter((page) => !page.popup).map((page, order) => ({ id: page.id, name: page.name, index: order + 1 }));
  }
  const sets = [...new Set([...nodes.values()].map((node) => node.set).filter(Boolean))], words = new Map<string, Map<string, string>>();
  if (sets.length) {
    const library = visuals || await readVisuals(orgId);
    for (const id of sets) {
      const bundle = visualBundle(library, id), known = new Map<string, string>();
      if (bundle) {
        for (const row of [...bundle.scene.parts, ...bundle.scene.views, ...bundle.set.views, ...bundle.set.layers]) known.set(row.id, row.name);
        for (const choice of bundle.set.choices) for (const ref of choice.options) {
          const { id: material, color } = splitRef(ref), entry = bundle.materials[material];
          if (entry) known.set(`${choice.id}|${ref}`, [entry.name, entry.colors.find((option) => option.id === color)?.name].filter(Boolean).join(", "));
          // A color somebody picked from a material that is offered whole.
          for (const option of entry?.colors || []) known.set(`${choice.id}|${material}#${option.id}`, `${entry!.name}, ${option.name}`);
        }
      }
      words.set(id, known);
    }
  }
  return {
    id: moduleId, name: text(object(module.draft).name) || text(module.name) || "Presentation", version: current, archived: text(module.status) === "archived", slides, layout,
    page: (id) => pages.get(id) || "", node: (id) => nodes.get(id)?.name || "",
    // Nothing is said of something the picture does not have.
    visual: (node, what, value) => { const known = words.get(nodes.get(node)?.set || ""); return known?.get(value ? `${what}|${value}` : what) || ""; }
  };
}

export async function personNames(orgId: string, ids: string[]) {
  const wanted = [...new Set(ids.filter(Boolean))].slice(0, 500);
  return new Map(await Promise.all(wanted.map(async (id) => {
    const user = object((await readDocument(orgId, "users", id).catch(() => null))?.data);
    return [id, text(user.name || user.display_name || [user.first_name, user.last_name].filter(Boolean).join(" ")) || text(user.email)] as const;
  })));
}
