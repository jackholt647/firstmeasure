import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * How an app shows a collection (GP-743, docs/architecture/data-grid.md "Views are data"): which columns, in what
 * order and importance, what it is sorted by, which layouts it offers and opens in, and which rows it starts with. The
 * screen declares the columns and layouts it can draw; an entry chooses among them, so an id a screen does not know is
 * left out there and never breaks it. Without an entry a screen shows everything it declares, in its own order.
 *
 * Id = `<app>.<view>` (`payroll.people`). Pages read entries directly, so `browser: true`: labels, formulas and
 * permissions have no place here.
 */
export const COLLECTION_VIEW = "collection_view";

const id = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use a short lower-case id.");
const unique = (label: string) => [(ids: string[]) => new Set(ids).size === ids.length, `A ${label} is listed once.`] as const;

const schema = z.object({
  /** What the screen is called where one is named. Not drawn as a heading. */
  title: z.string().trim().min(1).max(60),
  /** The published collection it lists: `<provider>.<export>`. */
  collection: z.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9_-]*$/, "Name a published collection as provider.export."),
  /** The layouts offered, in order; the first, or `default_layout`, opens. Leave out to offer every layout the screen has. */
  layouts: z.array(id).min(1).max(12).refine(...unique("layout")).optional(),
  default_layout: id.optional(),
  /**
   * Left to right. `priority` 0 stays longest as the room shrinks, then 1, 2 (left out: what the screen declares).
   * `"*"` stands for the columns made from the data itself, such as one per kind of pay.
   */
  columns: z.array(z.object({ id: z.union([id, z.literal("*")]), priority: z.number().int().min(0).max(20).optional() }).strict()).min(1).max(60)
    .refine((columns) => new Set(columns.map((column) => column.id)).size === columns.length, "A column is listed once."),
  /** What it is sorted by until someone clicks a heading. */
  sort: z.object({ id, dir: z.enum(["asc", "desc"]).default("asc") }).strict().optional(),
  /** Which rows it starts with, in the one condition contract (work/conditions.ts) over the collection's rows. */
  filters: z.record(z.unknown()).optional()
}).strict();
export type CollectionView = z.infer<typeof schema>;

export const collectionViewKind: LibraryKind<CollectionView> = {
  kind: COLLECTION_VIEW,
  title: "Collection views",
  description: "How an app shows a collection: its columns and their order and importance, sort, layouts and starting filter. Id = <app>.<view>.",
  idPattern: /^[a-z][a-z0-9_]{0,39}\.[a-z][a-z0-9_]{0,39}$/,
  schema: schema as unknown as LibraryKind<CollectionView>["schema"],
  browser: true,
  titleOf: (data) => data.title,
  validate(data, ctx) {
    const problems: string[] = [];
    const [provider, name] = data.collection.split(".") as [string, string];
    if (!ctx.registries.providerExport(provider, name)) problems.push(`${data.collection} is not a published collection.`);
    if (data.default_layout && data.layouts && !data.layouts.includes(data.default_layout)) problems.push(`default_layout ${data.default_layout} is not one of its layouts.`);
    if (data.sort && !data.columns.some((column) => column.id === data.sort!.id || column.id === "*")) problems.push(`It is sorted by ${data.sort.id}, which is not one of its columns.`);
    if (data.filters) problems.push(...ctx.registries.conditions(data.filters, "filters"));
    return problems;
  }
};
