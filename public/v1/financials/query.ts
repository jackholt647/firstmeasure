/** The words a question about records is asked in: the routes, the saved views (config library `collection_view`) and the assistant share them. */
import { z } from "zod";

export const RECORD_TYPES = ["invoice", "scheduled", "payment", "refund", "credit", "payout", "dispute", "bill", "expense", "receipt", "financing"] as const;
export type RecordType = typeof RECORD_TYPES[number];
export const RECORD_STATES = [
  "draft", "due", "partial", "overdue", "paid", "void", "upcoming", "ready", "pending", "received", "cleared", "refunded", "part_refunded", "failed", "done", "applied", "open",
  "on_the_way", "arrived", "needs_response", "won", "lost", "planned", "reading", "review", "opened", "submitted", "funded", "check"
] as const;
export type RecordState = typeof RECORD_STATES[number];
export const RECORD_SORTS = ["date", "due", "amount", "open", "name", "project", "state", "method", "category"] as const;
/** What `summary.used` says an organization uses; a view that needs one it does not is not offered. */
export const USED = ["payouts", "disputes", "bills", "receipts", "scheduled", "recurring", "retainage", "credits", "quickbooks", "autopay", "tax", "payments_ready", "financing"] as const;
export const RECORD_COLUMNS = ["name", "project", "date", "due", "method", "category", "state", "files", "quickbooks", "open", "amount"] as const;

export const JOB_SORTS = ["name", "start", "end", "contract", "collected", "owed", "cost", "profit", "margin"] as const;
export const JOB_COLUMNS = ["name", "start", "state", "contract", "collected", "owed", "cost", "profit", "margin"] as const;
export const jobFilterFields = { state: z.enum(["open", "closed", ""]).optional(), result: z.enum(["profit", "loss", "unknown", ""]).optional() };
export const CASH_GRAINS = ["day", "week", "month"] as const;
/** What can wait on a person, worst first: money about to be lost, money late, then what is only waiting (attention.ts). */
export const ATTENTION_KINDS = ["dispute", "payment_failed", "overdue", "financing_funded", "financing_check", "production_hold", "bill_due", "reimbursement", "ready_to_invoice", "invoice_draft", "payment_unmatched", "receipt_review", "receipt_no_project", "quickbooks", "payments_setup"] as const;

export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date as YYYY-MM-DD.");
/** One word, several with commas between them, or a list. */
const several = <T extends readonly [string, ...string[]]>(words: T) => z.preprocess((value) => typeof value === "string" ? value.split(",").map((word) => word.trim()).filter(Boolean) : value, z.array(z.enum(words)));
const short = z.string().trim().max(200);

export const recordFilterFields = {
  direction: z.enum(["in", "out", ""]).optional(), types: several(RECORD_TYPES).optional(), states: several(RECORD_STATES).optional(), party: short.optional(), category: short.optional(), method: short.optional(),
  date_field: z.enum(["date", "due"]).optional(),
  stage: z.enum(["to_invoice", ""]).optional().describe("to_invoice: agreed and not billed yet, which is a payment of a schedule that is on no invoice, and a draft invoice.")
};
export const recordFiltersSchema = z.object(recordFilterFields).strict();
export type RecordFilters = z.infer<typeof recordFiltersSchema> & { from?: string; through?: string; q?: string };
export type RecordsQuery = RecordFilters & { sort?: typeof RECORD_SORTS[number]; dir?: "asc" | "desc"; limit?: number; cursor?: string };

// ── The arguments of each read (reads.ts) ────────────────────────────────────

const id = z.string().trim().max(200).optional();
const where = { project_id: id.describe("Only this project's money."), branch_id: id.describe("Only this branch's money."), today: day.optional().describe("The day it is; the organization's own day when left out.") };
const period = { from: day.optional().describe("First day, included."), through: day.optional().describe("Last day, included.") };
const paging = { dir: z.enum(["asc", "desc"]).optional(), limit: z.coerce.number().int().min(1).max(500).optional(), cursor: z.string().max(1000).optional() };
const q = z.string().trim().max(200).optional();
const yes = z.preprocess((value) => value === "1" ? true : value === "0" ? false : value === "" ? undefined : value, z.boolean().optional());

export const recordsArgs = z.object({ ...where, ...period, ...recordFilterFields, q, sort: z.enum(RECORD_SORTS).optional(), ...paging, counts_for: z.string().max(2000).optional().describe("Ids of saved views, with commas between them, to count in the same answer.") }).strip();
export const recordDetailArgs = z.object({ today: where.today }).strip();
export const summaryArgs = z.object({ ...where, ...period }).strip();
export const attentionArgs = z.object(where).strip();
export const jobsArgs = z.object({
  ...where, ...period, ...jobFilterFields, q, scheduled: yes, sort: z.enum(JOB_SORTS).optional(), ...paging
}).strip();
export const cashFlowArgs = z.object({
  ...where, ...period, grain: z.enum(CASH_GRAINS).optional().describe("One point a day, for every 7 days from `from`, or a calendar month; a day when left out."),
  items: z.preprocess((value) => value === "1" || value === true ? "period" : value, z.enum(["period", "undated"]).optional()).describe("The movements themselves too: those of the period, or those with no day: late money in, and what nobody has a date for."),
  limit: z.coerce.number().int().min(1).max(5000).optional(), cursor: paging.cursor
}).strip();
export const viewsArgs = z.object({ ...where, collection: z.enum(["finance.in", "finance.out", "finance.project"]) }).strip();
