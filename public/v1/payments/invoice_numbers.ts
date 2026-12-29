/**
 * An organization's own invoice numbers (GP-763): a prefix and the next number, kept with its payment settings. Until it
 * gives a number to start from, an invoice keeps the number made from its date and id.
 */
import { badRequest } from "../platform/errors.js";
import { listDocuments, readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { isRevisionConflict, withProjectDocumentLock } from "../platform/project_document_mutation.js";
import { PAYMENT_INVOICE_COLLECTION } from "./storage.js";

const MODULE = "payment_settings";
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();

export const numberPrefix = (settings: unknown) => text(object(settings).invoice_number_prefix).slice(0, 12);
/** The next number, or null while the organization has none of its own. */
export function nextNumber(settings: unknown): number | null {
  const next = Number(object(settings).invoice_next_number);
  return Number.isInteger(next) && next > 0 ? next : null;
}

/** The branch whose settings count: its own, or the default branch's while it has none. */
async function numberingBranch(orgId: string, branchId: string) {
  for (const id of new Set([branchId, "default"])) {
    const module = await readBranchModule(orgId, id, MODULE).catch(() => null);
    if (module) return { id, module };
  }
  return null;
}

/** Takes the next number, once: two invoices made at the same moment never get the same one. */
export const takeInvoiceNumber = (orgId: string, branchId: string): Promise<string | null> => withProjectDocumentLock(orgId, "invoice-numbers", async () => {
  // Another process can hold no lock of this one: the settings' revision settles it.
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const found = await numberingBranch(orgId, branchId), next = nextNumber(found?.module.data);
    if (!found || next === null) return null;
    try {
      await saveBranchModule(orgId, found.id, MODULE, { expected_revision: found.module.revision, data: { invoice_next_number: next + 1 } });
      return `${numberPrefix(found.module.data)}${next}`;
    } catch (error) {
      if (!isRevisionConflict(error)) throw error;
    }
  }
  throw badRequest("invoice_number_busy", "Another invoice is being numbered. Try again.");
});

/** The number the next invoice would get, without taking it (a preview); null while the organization has none of its own. */
export async function peekInvoiceNumber(orgId: string, branchId: string): Promise<string | null> {
  const found = await numberingBranch(orgId, branchId), next = nextNumber(found?.module.data);
  return found && next !== null ? `${numberPrefix(found.module.data)}${next}` : null;
}

/** Refuses a start that would give an invoice a number another one has. */
export async function assertNumbersFree(orgId: string, prefix: string, next: number) {
  let last = 0;
  for (const document of await listDocuments(orgId, PAYMENT_INVOICE_COLLECTION)) {
    const number = text(object(document.data).invoice_number);
    if (number.startsWith(prefix) && /^\d{1,12}$/.test(number.slice(prefix.length))) last = Math.max(last, Number(number.slice(prefix.length)));
  }
  if (next <= last) throw badRequest("invoice_number_used", `Invoice ${prefix}${last} exists. Start at ${last + 1} or higher.`);
}
