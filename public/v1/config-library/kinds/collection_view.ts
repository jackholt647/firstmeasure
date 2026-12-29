import { z } from "zod";
import { JOB_COLUMNS, JOB_SORTS, jobFilterFields, RECORD_COLUMNS, RECORD_SORTS, recordFiltersSchema, USED } from "../../financials/query.js";
import type { LibraryKind } from "../contracts.js";

/**
 * How an app shows a collection (GP-743, docs/architecture/data-grid.md "Views are data"): which columns, in what
 * order and importance, what it is sorted by, which layouts it offers and opens in, and which rows it starts with. The
 * screen declares the columns and layouts it can draw; an entry chooses among them, so an id a screen does not know is
 * left out there and never breaks it. Without an entry a screen shows everything it declares, in its own order.
 *
 * Id = `<app>.<view>` (`payroll.people`), or `<app>.<list>.<view>` where one list has several (`finance.in.overdue`): the
 * views of Financials (docs/architecture/financials-app.md) list its records or its jobs, so their collection, columns,
 * filters and sort are in the words of those two questions (financials/query.ts), not a published collection and
 * conditions. Pages read entries directly, so `browser: true`: labels, formulas and permissions have no place here.
 */
export const COLLECTION_VIEW = "collection_view";

const id = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use a short lower-case id.");
const unique = (label: string) => [(ids: string[]) => new Set(ids).size === ids.length, `A ${label} is listed once.`] as const;

type FinanceList = { rows: string; columns: readonly string[]; sorts: readonly string[]; filters: z.ZodTypeAny; actions: boolean };
const RECORDS: FinanceList = { rows: "money records", columns: RECORD_COLUMNS, sorts: RECORD_SORTS, filters: recordFiltersSchema, actions: true };
/** Money in, Money out and a project's Money, which are records, and Jobs. */
const FINANCE: Record<string, FinanceList> = {
  "finance.in": RECORDS, "finance.out": RECORDS, "finance.project": RECORDS,
  "finance.jobs": { rows: "jobs", columns: JOB_COLUMNS, sorts: JOB_SORTS, filters: z.object(jobFilterFields).strict(), actions: false }
};

const schema = z.object({
  /** What the screen is called where one is named. Not drawn as a heading. */
  title: z.string().trim().min(1).max(60),
  /** The published collection it lists: `<provider>.<export>`. */
  collection: z.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9_-]*$/, "Name a published collection as provider.export."),
  /** Its mark where views are listed: a Font Awesome solid icon. */
  icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/, "Use a Font Awesome icon such as fa-clock.").optional(),
  /** Its place among the views of the same list, lowest first. */
  order: z.number().int().min(0).max(10_000).optional(),
  /** Offered only to an organization that uses this (`used` in the Financials summary). */
  used: z.enum(USED).optional(),
  /** Rows are drawn under a heading for each month or each customer or vendor. */
  group: z.enum(["", "month", "party"]).optional(),
  /** The button that does one thing for every row. */
  action: z.enum(["", "remind_all", "invoice_all", "accept_all"]).optional(),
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
  /** Which rows it starts with, in the one condition contract (work/conditions.ts) over the collection's rows; for Financials, the filters of its records or jobs question. */
  filters: z.record(z.unknown()).optional()
}).strict();
export type CollectionView = z.infer<typeof schema>;

export const collectionViewKind: LibraryKind<CollectionView> = {
  kind: COLLECTION_VIEW,
  title: "Collection views",
  description: "How an app shows a collection: its columns and their order and importance, sort, layouts and starting filter. Id = <app>.<view>, or <app>.<list>.<view>.",
  idPattern: /^[a-z][a-z0-9_]{0,39}(\.[a-z][a-z0-9_]{0,39}){1,2}$/,
  schema: schema as unknown as LibraryKind<CollectionView>["schema"],
  browser: true,
  titleOf: (data) => data.title,
  validate(data, ctx) {
    const finance = Object.hasOwn(FINANCE, data.collection) ? FINANCE[data.collection] : null;
    if (finance) return financeProblems(finance, data, ctx.id);
    const problems: string[] = [];
    if (data.group || data.action || data.used) problems.push("group, action and used are for Financials' lists.");
    const [provider, name] = data.collection.split(".") as [string, string];
    if (!ctx.registries.providerExport(provider, name)) problems.push(`${data.collection} is not a published collection.`);
    if (data.default_layout && data.layouts && !data.layouts.includes(data.default_layout)) problems.push(`default_layout ${data.default_layout} is not one of its layouts.`);
    if (data.sort && !data.columns.some((column) => column.id === data.sort!.id || column.id === "*")) problems.push(`It is sorted by ${data.sort.id}, which is not one of its columns.`);
    if (data.filters) problems.push(...ctx.registries.conditions(data.filters, "filters"));
    return problems;
  }
};

function financeProblems(list: FinanceList, data: CollectionView, id: string) {
  const problems: string[] = [];
  if (!id.startsWith(`${data.collection}.`)) problems.push(`A view of ${data.collection} has an id that starts with ${data.collection}.`);
  for (const column of data.columns) if (!list.columns.includes(column.id)) problems.push(`${column.id} is not a column of ${list.rows}.`);
  if (data.sort && !list.sorts.includes(data.sort.id)) problems.push(`A list of ${list.rows} cannot be sorted by ${data.sort.id}.`);
  if (!list.actions && (data.group || data.action || data.used)) problems.push(`group, action and used are not for a list of ${list.rows}.`);
  const filters = list.filters.safeParse(data.filters || {});
  if (!filters.success) problems.push(...filters.error.issues.map((issue) => `filters${issue.path.length ? `.${issue.path.join(".")}` : ""}: ${issue.message}`));
  return problems;
}
