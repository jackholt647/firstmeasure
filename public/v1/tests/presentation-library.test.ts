// The visualization library and the finished presentations: every entry resolves, every set draws from what exists, every
// slide's 3D view is one the library has, no words are filler, and every maker's picture says whose it is.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { VISUAL_KINDS, VISUAL_SCHEMAS, picturesOf, splitRef, visualProblems, type VisualData, type VisualKind, type VisualSet } from "../visuals/schemas.js";
import { visualBundle, type Visuals } from "../visuals/library.js";
import { hasLibraryAsset, libraryEntries } from "./helpers/library-entries.mjs";

type Json = Record<string, any>;
const require = createRequire(import.meta.url);
const Model = require("../../libraries/doc-model/firstmate-doc-model.js"), Present = require("../../libraries/doc-present/firstmate-doc-present.js");
const Actions = require("../../libraries/doc-present/firstmate-present-actions.js"), Samples = require("../../libraries/doc-present/templates/roofing-presentation.js");

const problems: string[] = [], library = {} as { [K in VisualKind]: Record<string, VisualData[K]> };
for (const kind of VISUAL_KINDS) {
  const table: Json = library[kind] = {};
  for (const [id, data] of Object.entries(libraryEntries(kind))) {
    const parsed = VISUAL_SCHEMAS[kind].safeParse(data);
    if (parsed.success) table[id] = parsed.data; else problems.push(`${kind} ${id}: ${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
  }
}
const find = <K extends VisualKind>(kind: K, id: string): VisualData[K] | null => library[kind][id] ?? null;
const sets = library.visual_set, decks = libraryEntries("presentation_deck") as Record<string, Json>;
// The library is filled on dev and exported; a checkout from before that has none of it.
const none = Object.keys(sets).length ? false : "the library has no visualizations yet";

test("every entry of the visualization library resolves", { skip: none }, () => {
  for (const kind of VISUAL_KINDS) for (const [id, data] of Object.entries(library[kind])) for (const problem of visualProblems(kind, data as never, find)) problems.push(`${kind} ${id}: ${problem}`);
  assert.deepEqual(problems, []);
});

test("every set draws: a scene, and a material in a real color for every layer it starts with", { skip: none }, () => {
  const visuals = { get: find, all: (kind: VisualKind) => Object.entries(library[kind]).map(([id, data]) => ({ kind, id, data, own: false, revision: 1 })), own: [] } as unknown as Visuals;
  for (const id of Object.keys(sets)) {
    const bundle = visualBundle(visuals, id)!;
    assert.ok(bundle?.scene, `${id} has a scene`);
    assert.ok(bundle.set.layers.length, `${id} shows something`);
    for (const choice of bundle.set.choices) {
      const offered = choice.options.reduce((sum, option) => sum + (splitRef(option).color ? 1 : Math.max(1, bundle.materials[splitRef(option).id]?.colors.length || 0)), 0);
      assert.ok(offered > 1, `${id}: ${choice.name} is a choice of more than one`);
      for (const option of choice.options) assert.ok(bundle.materials[splitRef(option).id], `${id}: ${option} came with it`);
    }
    for (const layer of bundle.set.layers) if (layer.material) assert.ok(bundle.materials[splitRef(layer.material).id], `${id}: ${layer.name}`);
    assert.ok((sets[id] as VisualSet).about, `${id} says what it is`);
  }
});

test("a picture that belongs to a maker names its owner and what we may do with it", { skip: none }, () => {
  for (const [id, brand] of Object.entries(library.visual_brand)) if (brand.logo || brand.logo_dark) {
    assert.ok(brand.credit?.owner, `${id}: whose logo`);
    assert.notEqual(brand.credit!.permission, "ours", `${id}: a maker's logo is never ours`);
  }
  for (const kind of VISUAL_KINDS) for (const [id, data] of Object.entries(library[kind])) for (const picture of picturesOf(data)) {
    assert.ok(picture.permission, `${kind} ${id}`);
    if (picture.ref.startsWith("asset:")) assert.ok(hasLibraryAsset(picture.ref.slice(6)), `${kind} ${id}: ${picture.ref} is in the library`);
  }
  for (const [id, material] of Object.entries(library.visual_material)) for (const node of [material.look, ...material.colors] as Json[]) {
    if (node.image && !node.credit) assert.fail(`${id}: a picture without a credit`);
    if (node.credit && node.credit.permission !== "ours") assert.ok(node.credit.owner, `${id}: whose picture`);
  }
});

const words = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((entry) => words(entry, out));
  else if (value && typeof value === "object") Object.values(value).forEach((entry) => words(entry, out));
  return out;
};
const FILLER = /\b(lorem|ipsum|dolor sit|consectetur|adipiscing|incididunt|tbd|todo|xxx+|placeholder text|your text here|insert text)\b/i;

test("no deck, sample or entry holds filler words", () => {
  for (const [id, deck] of Object.entries(decks)) for (const text of words(deck)) assert.doesNotMatch(text, FILLER, `${id}: ${text.slice(0, 80)}`);
  for (const id of Object.keys(decks)) for (const text of words(Samples.sampleState(id.replace(/^roofing_/, "")))) assert.doesNotMatch(text, FILLER, `${id} sample: ${text.slice(0, 80)}`);
  for (const kind of VISUAL_KINDS) for (const [id, data] of Object.entries(library[kind])) for (const text of words(data)) assert.doesNotMatch(text, FILLER, `${kind} ${id}`);
});

test("every deck is a valid document whose taps, steps and 3D views lead somewhere", { skip: none }, () => {
  assert.ok(Object.keys(decks).length >= 8);
  for (const [id, deck] of Object.entries(decks)) {
    const layout = deck.layout, pages = layout.pages as Json[];
    assert.deepEqual(Model.validateDocument(layout).errors, [], id);
    const popups = pages.filter((page) => page.popup).map((page) => page.id), slides = Actions.slides(layout).map((page: Json) => page.id);
    for (const page of pages) {
      const nodes = new Map<string, Json>();
      Model.walkNodes({ kind: "document", pages: [page] }, (node: Json) => { nodes.set(node.id, node); });
      const command = (where: string, action: Json) => {
        const set = sets[nodes.get(action.node)?.props?.config?.set || nodes.get(action.node)?.config?.set] as VisualSet | undefined;
        assert.ok(set, `${where}: ${action.node} is a 3D view`);
        const views = new Set([...set!.views, ...find("visual_scene", set!.scene)!.views].map((view) => view.id)), asked = action.command;
        if (asked.do === "look") assert.ok(views.has(asked.view), `${where}: view ${asked.view}`);
        if (asked.do === "choose") assert.ok(set!.choices.some((choice) => choice.id === asked.choice), `${where}: choice ${asked.choice}`);
        if (asked.do === "layers") for (const layer of ["finished", "before", "none", "all"].includes(asked.show) ? [] : [asked.show].flat()) assert.ok(set!.layers.some((entry) => entry.id === layer), `${where}: layer ${layer}`);
      };
      for (const node of nodes.values()) {
        const where = `${id}/${page.id}/${node.id}`, action = node.props?.action, visual = node.props?.config?.set || node.config?.set;
        if (visual) assert.ok(sets[visual], `${where}: there is no set ${visual}`);
        const linked = Object.entries((node.props?.config?.links || {}) as Record<string, Json>), priced = Samples.sampleState(id.replace(/^roofing_/, "")).groups as Json[];
        for (const [choice, link] of linked) {
          assert.ok(sets[visual]!.choices.some((entry) => entry.id === choice), `${where}: choice ${choice}`);
          const offered = priced.find((group) => group.id === link.group)?.options.map((option: Json) => option.id) || [];
          for (const [option, material] of Object.entries(link.options as Record<string, string>)) { assert.ok(offered.includes(option), `${where}: ${link.group} has ${option}`); assert.ok(find("visual_material", splitRef(material).id), `${where}: ${material}`); }
        }
        if (!action) continue;
        if (action.type === "goto") assert.ok(slides.includes(action.page), `${where} goes to ${action.page}`);
        if (action.type === "popup") assert.ok(popups.includes(action.popup || action.page), `${where} opens ${action.popup || action.page}`);
        if (action.type === "visual") command(where, action);
      }
      for (const step of Present.pageSteps(page)) for (const action of step.actions) { assert.ok(nodes.has(action.node), `${id}/${page.id}: ${action.node}`); if (action.effect === "visual") command(`${id}/${page.id} step`, action); }
    }
  }
});

test("a company's own facts on a slide are bound or left to fill in, never made up", { skip: none }, () => {
  for (const [id, deck] of Object.entries(decks)) for (const text of words(deck.layout.pages)) {
    assert.doesNotMatch(text, /\b\d[\d,.]*\+?\s*(years|yrs|roofs|homes|reviews|projects|customers)\b.*(experience|completed|business|served)/i, `${id}: ${text.slice(0, 80)}`);
    assert.doesNotMatch(text, /\d\.\d\s*★|★★/, `${id}: a rating nobody gave`);
  }
});
