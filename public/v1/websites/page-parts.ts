// The larger pieces a website or portal page is made from (GP-758): the page editor's ready-made sections and page
// layouts, and a section's own phone version. They are the editor's own builders (libraries/visual-editor), run here as
// they run in the page, so a section the assistant adds is the one the Templates panel would have added.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { FMDocModel } from "./schemas.js";

type Sections = Record<string, () => JsonObject>;
let builders: ((catalog: JsonObject) => Sections) | null = null;
function sectionBuilders() {
  if (builders) return builders;
  const name = "libraries/visual-editor/firstmate-visual-editor.js";
  const candidates = [fileURLToPath(new URL(`../../${name}`, import.meta.url)), path.resolve(process.cwd(), "..", name), path.resolve(process.cwd(), "public", name), path.resolve(process.cwd(), name)];
  let source = "";
  for (const file of candidates) { try { source = readFileSync(file, "utf8"); break; } catch { /* the next place */ } }
  if (!source) throw new Error(`Unable to read ${name}.`);
  // Building a section only makes document nodes; the rest of the library is never called, so an empty page is enough.
  const empty = () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} });
  const page = { ...empty(), currentScript: null, getElementById: () => null, querySelector: () => null, createElement: empty, head: empty(), body: empty(), documentElement: empty() };
  const scope: JsonObject = { FMDocModel, document: page, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
  scope.window = scope;
  new Function("window", "document", source)(scope, page);
  return builders = (scope.FMVisualEditor as { sections: (catalog: JsonObject) => Sections }).sections;
}

export const READY_SECTIONS: Record<string, string> = {
  hero: "a big opening headline, a line under it and a button", about: "a heading and a paragraph about the company", services: "a heading over three cards", gallery: "a heading over three photos",
  testimonial: "a customer's words", cta: "a dark band with a line and a button", contact: "a contact form beside a line about calling", faq: "three questions with answers"
};
/** The page layouts the New page window offers, by their sections. */
export const READY_PAGES: Record<string, string[]> = { landing: ["hero", "services", "testimonial", "cta"], about: ["about", "gallery", "cta"], contact: ["contact", "faq", "cta"] };

/** One ready-made section, new ids and all. `widgets` is the page's catalog: the contact section shows its first form. */
export function readySection(key: string, widgets: JsonObject[]) {
  const make = sectionBuilders()({ widgets })[key];
  if (!make) throw new Error(`There is no ready-made section "${key}". There is ${Object.keys(READY_SECTIONS).join(", ")}.`);
  return make();
}

const rootOf = (definition: JsonObject) => asObject(definition.root);
export const sectionsOf = (definition: JsonObject) => asArray(rootOf(definition).children).map(asObject);
/** The section of the page `id` is, or is in. */
function sectionAt(definition: JsonObject, id: string) {
  const sections = sectionsOf(definition), at = sections.findIndex((section) => cleanText(section.id) === id || Boolean(FMDocModel.findNode({ ...definition, root: section }, id)));
  return at;
}

/** What was put straight on the page, beside its sections, gets a section of its own, as the editor's own items do: on its
 * own it would touch the page's edges. */
export function inSections(definition: JsonObject, ids: string[]) {
  const added = new Set(ids);
  definition.root = { ...rootOf(definition), children: sectionsOf(definition).map((node) => {
    if (!added.has(cleanText(node.id)) || cleanText(node.type) === "frame") return node;
    const widget = cleanText(node.type) === "widget", section = FMDocModel.createNode("frame", { name: cleanText(node.name) || "Section" }) as JsonObject;
    section.frame = { x: 0, y: 0, w: 720, h: "auto", rotation: 0, z: 0, layout: "flow", constraints: { h: "left", v: "top" } };
    section.props = { background: null, clip: false, flow: { direction: "column", gap: 12, padding: [32, 40, 32, 40], align: "stretch", wrap: false }, overflow: "visible" };
    // As wide as the section: a height given to an item stays.
    if (widget || cleanText(asObject(node.frame).layout) !== "flow") node.frame = { ...asObject(node.frame), x: 0, y: 0, w: 0, layout: "flow" };
    node.anchor = "flow";
    section.children = [node];
    return section;
  }) };
}

/** Puts a section on the page: before or after the section named (or the one that node is in), else at its end. */
export function placeSection(definition: JsonObject, section: JsonObject, where: { before?: unknown; after?: unknown } = {}) {
  const root = rootOf(definition), sections = sectionsOf(definition), id = cleanText(where.before) || cleanText(where.after);
  let index = sections.length;
  if (id && id !== cleanText(root.id)) {
    const at = sectionAt(definition, id);
    if (at < 0) throw new Error(`There is no section ${id} on this page.`);
    index = cleanText(where.before) ? at : at + 1;
    // A section's phone version stays right after it.
    if (cleanText(asObject(sections[index]?.props).view_variant) === "mobile") index += cleanText(where.before) ? -1 : 1;
  }
  definition.root = { ...root, children: [...sections.slice(0, index), section, ...sections.slice(index)] };
}

/**
 * A section's own phone version, as the editor's phone buttons make it: "make" lays it out anew for a phone (Magic
 * Mobile), "off" goes back to the version every section gets by itself, "on" shows the one made earlier again.
 */
export function phoneVersion(definition: JsonObject, id: string, to: "make" | "on" | "off") {
  const at = sectionAt(definition, id);
  if (at < 0) throw new Error(`There is no section ${id || "(section is missing)"} on this page.`);
  const desktop = FMDocModel.desktopViewSection(definition, sectionsOf(definition)[at]!) as JsonObject | null;
  if (!desktop) throw new Error("That section has no version for computers.");
  const own = FMDocModel.mobileViewSection(definition, desktop) as JsonObject | null;
  if (to !== "make" && !own) { if (to === "off") return null; throw new Error("That section has no phone version of its own yet: make one."); }
  const width = Number(asObject(asObject(asObject(definition.settings).paper).size).w_pt) || 720;
  const mobile = to === "make" ? FMDocModel.createMobileViewSection(desktop, { magic: true, parent_width_pt: width }) as JsonObject : { ...own!, props: { ...asObject(own!.props), mobile_enabled: to === "on" } };
  const children = sectionsOf(definition).filter((section) => cleanText(section.id) !== cleanText(own?.id)).flatMap((section) => cleanText(section.id) === cleanText(desktop.id)
    ? [{ ...section, props: { ...asObject(section.props), mobile_variant_enabled: to !== "off" } }, mobile] : [section]);
  definition.root = { ...rootOf(definition), children };
  return mobile;
}
