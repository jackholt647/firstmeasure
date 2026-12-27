import { z } from "zod";
import { libraryData } from "../../config-library/library.js";

// The platform's defaults for a QuickBooks Online connection: data, the config library entry
// `quickbooks_defaults/default` (docs/architecture/quickbooks.md, "Setup"). An organization's own choices are kept on
// its connection and always win. Kept apart from connection.ts so the config library kind can import the schema alone.

export const QUICKBOOKS_DEFAULTS_KIND = "quickbooks_defaults";
export const QUICKBOOKS_DEFAULTS_ID = "default";

/** Every kind of record the connector can send; each has a `send.*` switch. */
export const SEND_KINDS = ["customers", "invoices", "payments", "refunds", "deposits", "estimates", "purchaseOrders", "bills", "billPayments", "expenses"] as const;
export type SendKind = typeof SEND_KINDS[number];

export const quickbooksDefaultsSchema = z.object({
  // `billPayments` came after the entry: an entry saved without it sends them where bills go.
  send: z.preprocess(raw => raw && typeof raw === "object" && !("billPayments" in raw) && "bills" in raw ? { ...raw, billPayments: raw.bills } : raw,
    z.object(Object.fromEntries(SEND_KINDS.map(kind => [kind, z.boolean()])) as Record<SendKind, z.ZodBoolean>).strict()),
  projects: z.enum(["sub_customer", "none"]),
  branches: z.enum(["none", "location", "class"]),
  tax: z.enum(["line", "quickbooks"]),
  paymentsFromQuickBooks: z.enum(["record", "show"]),
  /**
   * `when`: `accepted` sends a document once the customer signs it; `sent` sends it as a pending estimate once it is
   * sent, and marks it accepted when signed. `documentTypes`: the document types that are estimates.
   */
  estimates: z.object({
    when: z.enum(["accepted", "sent"]),
    documentTypes: z.array(z.string().trim().min(1).max(60)).max(20),
  }).strict(),
}).strict();
export type QuickBooksDefaults = z.infer<typeof quickbooksDefaultsSchema>;

/** The library entry, or null where it is missing (then every kind of record is off until chosen). */
export function quickbooksDefaults(): QuickBooksDefaults | null {
  const parsed = quickbooksDefaultsSchema.safeParse(libraryData(QUICKBOOKS_DEFAULTS_KIND, QUICKBOOKS_DEFAULTS_ID));
  return parsed.success ? parsed.data : null;
}
