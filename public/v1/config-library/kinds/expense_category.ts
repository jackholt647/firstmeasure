import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * Expense categories every company starts with (docs/architecture/financials-app.md): what a bill, an expense or a
 * receipt is filed under. One entry per category; its id is what is stored on the cost, so an entry is never renamed to
 * mean something else. A company renames, hides and adds its own in Financials' settings (payments/expenses.ts reads
 * both). `resource_type` is the kind of cost it counts as on a job: with the job's materials, labor or equipment, or as
 * a row of its own (`other`).
 */
export const EXPENSE_CATEGORY = "expense_category";
const schema = z.object({
  label: z.string().trim().min(1).max(60), resource_type: z.enum(["material", "labor", "equipment", "other"]), order: z.number().int().min(0).max(1000).default(100)
}).strict();
export type ExpenseCategoryDefault = z.infer<typeof schema>;

export const expenseCategoryKind: LibraryKind<ExpenseCategoryDefault> = {
  kind: EXPENSE_CATEGORY,
  title: "Expense categories",
  description: "What bills, expenses and receipts can be filed under before a company changes the list.",
  idPattern: /^[a-z][a-z0-9_]{1,59}$/,
  schema: schema as unknown as LibraryKind<ExpenseCategoryDefault>["schema"],
  titleOf: (data) => data.label
};
