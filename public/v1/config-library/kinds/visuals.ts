import type { LibraryKind } from "../contracts.js";
import { libraryId, picturesOf, VISUAL_SCHEMAS, visualProblems, type VisualData, type VisualKind } from "../../visuals/schemas.js";

/** FirstMate's visualization library (docs/architecture/presentation-visuals.md): five kinds, one shape of declaration. */
const declare = <K extends VisualKind>(kind: K, title: string, description: string): LibraryKind<VisualData[K]> => ({
  kind, title, description, idPattern: libraryId, schema: VISUAL_SCHEMAS[kind] as unknown as LibraryKind<VisualData[K]>["schema"],
  titleOf: (data) => data.name,
  validate: (data, ctx) => visualProblems(kind, data, (other, id) => (ctx.registries.entry(other, id)?.data as never) ?? null),
  assetsOf: (data) => picturesOf(data).flatMap(({ ref }) => ref.startsWith("asset:") ? [ref.slice(6)] : []),
  browser: true
});
export const visualKinds = [
  declare("visual_trade", "Visual trades", "Kinds of work the presentation library is sorted by, and the company services that make each one a company's own."),
  declare("visual_brand", "Visual brands", "Who makes a product: its name, logo, and whether its pictures may be used."),
  declare("visual_material", "Visual materials", "One product's look at its real size, and its colors: a shingle, an underlayment, a siding, a countertop."),
  declare("visual_scene", "Visual scenes", "What is looked at: a house, a room built from solids, a 3D file or a photo with its areas marked."),
  declare("visual_set", "Visualization sets", "Layers laid on a scene in order, and the choices that decide what some are made of.")
] as const;
