import type { JsonObject } from "../../agents/util.js";
import { forbidden } from "../../platform/errors.js";
import { registerAction } from "../../platform/publication/actions.js";
import { jsonValueSchema, type PublicationContext, type SourceRef } from "../../platform/publication/contracts.js";
import { backendImplementationDigest } from "../../platform/publication/implementation.js";
import { registerDataProvider } from "../../platform/publication/providers.js";
import { contentHash } from "../../platform/publication/validation.js";
import { RECORD_KINDS, RECORD_STATES } from "./records.js";

// What the assistant, a widget or an outside agent may read of the QuickBooks connection, and the customer matching it
// may do (docs/architecture/quickbooks.md, "The widgets"). The arguments of the two lists are the widgets' own
// configuration, so what was read can be shown as it was read. Tokens and the account lists are never here.

const id = { type: "string", minLength: 1, maxLength: 160 }, date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, search = { type: "string", maxLength: 120 };
const paging = { page: { type: "integer", minimum: 1, maximum: 10000 }, limit: { type: "integer", minimum: 1, maximum: 100 } };
export const recordArgs = { type: "object", additionalProperties: false, properties: { kind: { type: "string", enum: [...RECORD_KINDS] }, state: { type: "string", enum: [...RECORD_STATES, "attention", "connected"] }, text: search, project_id: id, contact_id: id, record_id: id, from: date, to: date, ...paging } };
export const customerArgs = { type: "object", additionalProperties: false, properties: { state: { type: "string", enum: ["matched", "suggested", "quickbooks_only", "here_only", "to_match"] }, text: search, contact_id: id, ...paging } };

const access = { scopes: ["organization" as const], permissions: ["manage_company_settings"], capabilities: ["platform.quickbooks"] };
const person = (ctx: PublicationContext) => { if (!ctx.auth) throw forbidden("quickbooks_user", "QuickBooks is read by a person."); return ctx.auth; };
const answer = (value: unknown) => ({ value: JSON.parse(JSON.stringify(value)) as unknown, revision: contentHash(value) });

let registered = false;
export function registerQuickBooksPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "quickbooks", version: "1", apps: ["settings"], exports: {
    status: { description: "Whether QuickBooks Online is connected: the company, whether records are being sent, the last sync, what still has to be chosen, what is sent and from which date, and counts per kind. The widget quickbooks.settings shows it.", schemaVersion: "1", schema: jsonValueSchema, access,
      read: async (ctx) => answer(await (await import("./records.js")).quickbooksSummary(person(ctx))) },
    records: { description: "The records QuickBooks could hold and where each stands: invoices, payments (payment_in: entered in QuickBooks), credits and write-offs (credit), refunds, card payout deposits, estimates, purchase orders, bills, bill payments (bill_payment_in: paid in QuickBooks), receipts, expenses, and the customers, projects and vendors sent. Each has its title, project, customer, date, amountCents, state (synced: in QuickBooks; failed, with QuickBooks' error; waiting: goes with the next sync; not_sent, with the reason; removed: voided or deleted there), qbId, qbUrl and qbBalance. state also takes connected (in QuickBooks now) and attention (failed or with a warning). To answer whether one record is in QuickBooks, pass record_id, or text (an invoice number, project, customer or amount). Show the same list with the widget quickbooks.records and the same filters.", schemaVersion: "1", argsSchema: recordArgs, schema: jsonValueSchema, access,
      read: async (ctx, ref: SourceRef) => answer(await (await import("./records.js")).queryRecords(person(ctx), ref.args)) },
    customers: { description: "The customers in QuickBooks beside the company's contacts: matched, suggested (the same email, phone or name, for a person to confirm), quickbooks_only, here_only (a contact not in QuickBooks), or to_match (the first two kinds not matched yet). Each has quickbooks {id, name, email, phone, balance} and contact {id, name, email, phone}. Show it with the widget quickbooks.customers.", schemaVersion: "1", argsSchema: customerArgs, schema: jsonValueSchema, access,
      read: async (ctx, ref: SourceRef) => answer(await (await import("./matching.js")).queryCustomers(person(ctx), ref.args)) },
  } });

  const publish = (key: string, description: string, effect: "write" | "external", inputSchema: JsonObject, run: (ctx: ReturnType<typeof person>, input: unknown) => Promise<unknown>) => registerAction({
    id: `quickbooks.${key}`, version: "1", domain: "connections", implementation: backendImplementationDigest(), description, inputSchema, outputSchema: jsonValueSchema, policy: access, effect, executionKinds: ["api", "agent"], idempotency: "required",
    execute: async (ctx, _target, input) => JSON.parse(JSON.stringify(await run(person(ctx), input))) as JsonObject,
  });
  const some = (items: JsonObject, maxItems: number) => ({ type: "array", minItems: 1, maxItems, items });
  publish("customers.match", "Match QuickBooks customers with contacts, each pair one customer. Writes nothing in QuickBooks. Only pairs the person confirmed.", "write",
    { type: "object", additionalProperties: false, required: ["pairs"], properties: { pairs: some({ type: "object", additionalProperties: false, required: ["quickbooksId", "contactId"], properties: { quickbooksId: id, contactId: id } }, 200) } },
    async (ctx, input) => ({ linked: (await (await import("./matching.js")).confirmMatches(ctx, input)).linked }));
  publish("customers.unmatch", "Undo a contact's match with a QuickBooks customer. Refused once records were sent under it.", "write",
    { type: "object", additionalProperties: false, required: ["contactId"], properties: { contactId: id } }, async (ctx, input) => (await import("./matching.js")).removeMatch(ctx, input));
  publish("customers.addContacts", "Add a FirstMate contact for each QuickBooks customer named and match the two. Writes nothing in QuickBooks.", "write",
    { type: "object", additionalProperties: false, required: ["quickbooksIds"], properties: { quickbooksIds: some(id, 50) } }, async (ctx, input) => (await import("./matching.js")).addContacts(ctx, input));
  publish("customers.send", "Send contacts to QuickBooks as customers now, without waiting for an invoice. A customer plainly the same there is matched, not made twice. Only contacts the person asked to send.", "external",
    { type: "object", additionalProperties: false, required: ["contactIds"], properties: { contactIds: some(id, 50) } }, async (ctx, input) => (await import("./matching.js")).sendContacts(ctx, input));
  publish("sync", "Sync with QuickBooks now: send what is waiting and bring balances and payments back.", "external", { type: "object", additionalProperties: false, properties: {} },
    async (ctx) => { const { settings: _settings, ...account } = await (await import("./sync.js")).syncNow(ctx); return account; });
  publish("records.retry", "Send one record QuickBooks refused again with the next sync, once what it complained about is fixed. record_id is the id quickbooks.records gives; kind is only needed when two kinds share it.", "external",
    { type: "object", additionalProperties: false, required: ["record_id"], properties: { kind: { type: "string", enum: [...RECORD_KINDS] }, record_id: id } },
    async (ctx, input) => { const { kind, record_id } = input as { kind?: string; record_id: string }; return (await import("./sync.js")).retryRecord(ctx, kind || "", record_id); });
}
