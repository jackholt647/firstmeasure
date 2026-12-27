import { z } from "zod";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, conflict } from "../../platform/errors.js";
import { db, read, save, now } from "../storage.js";
import type { Obj } from "../contracts.js";
import { clientFor, publicAccount, requireAccount, saveAccount } from "./connection.js";
import { plainRefusal } from "./client.js";

// Customers on both sides (docs/architecture/quickbooks.md, "The widgets"): the customers QuickBooks has and our
// contacts, side by side. A row is matched (the two are one customer), suggested (the same email, phone or name, for a
// person to confirm), only in QuickBooks, or only here. A confirmed pair is linked as `matched`: its QuickBooks record is
// left as it is until the contact changes here. The sync also adopts an unlinked QuickBooks customer with the same email,
// or the same name where nothing disagrees, so leaving this alone still makes no duplicates. Matching, unmatching and
// adding a contact write here only; `sendCustomers` (sync.ts) is what writes a customer to QuickBooks.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const digits = (value: unknown) => text(value).replace(/\D/g, "").slice(-10);
const name = (value: unknown) => text(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// The company's customers, kept for a minute so typing in the search or turning a page does not read all of them from
// QuickBooks again. Every write checks QuickBooks itself, so an old list can never link the wrong one.
const CUSTOMER_CACHE_MS = 60_000;
const customerCache = new Map<string, { at: number; rows: Promise<Obj[]> }>();
function quickbooksCustomers(org: string, account: Obj, fresh = false) {
  const key = `${org}:${text(account.id)}`, held = customerCache.get(key);
  if (!fresh && held && Date.now() - held.at < CUSTOMER_CACHE_MS) return held.rows;
  const rows = clientFor(org, account).then(client => client.query("Customer", "Active = true")).then(list => list.filter(c => c.Job !== true) as Obj[]);
  if (customerCache.size > 200) customerCache.clear();
  customerCache.set(key, { at: Date.now(), rows });
  rows.catch(() => customerCache.delete(key));
  return rows;
}
const forgetCustomers = (org: string, account: Obj) => customerCache.delete(`${org}:${text(account.id)}`);

type Side = { id: string; name: string; email: string; phone: string };
export type CustomerRow = { quickbooks: (Side & { balance: number; url: string }) | null; contact: Side | null; state: "matched" | "suggested" | "quickbooks_only" | "here_only"; reason: string; error: string; canUnmatch: boolean };

async function customerRows(org: string, account: Obj, fresh = false): Promise<CustomerRow[]> {
  const acct = text(account.id);
  const { listAllContacts } = await import("../../contacts/records.js");
  const { listLinks } = await import("./sync.js");
  const { quickbooksUrl } = await import("./records.js");
  const [customers, contacts, links] = await Promise.all([quickbooksCustomers(org, account, fresh), listAllContacts(org) as unknown as Promise<Obj[]>, listLinks(org, acct)]);
  const linked = links.filter(l => l.kind === "customer"), byCustomer = new Map(linked.filter(l => l.qbId).map(l => [text(l.qbId), l])), byContact = new Map(linked.map(l => [text(l.ourId), l]));
  const contactById = new Map(contacts.map(c => [text(c.id), c]));
  // Suggestions come from contacts not in QuickBooks yet.
  const byEmail = new Map<string, Obj[]>(), byPhone = new Map<string, Obj[]>(), byName = new Map<string, Obj[]>();
  const add = (map: Map<string, Obj[]>, key: string, c: Obj) => { if (key) map.set(key, [...(map.get(key) || []), c]); };
  for (const c of contacts) {
    if (byContact.get(text(c.id))?.qbId) continue;
    for (const e of [text(c.email), ...((Array.isArray(c.emails) ? c.emails : []) as Obj[]).map(x => text(x.value))]) add(byEmail, e.toLowerCase(), c);
    for (const p of [text(c.phone), ...((Array.isArray(c.phones) ? c.phones : []) as Obj[]).map(x => text(x.value))]) add(byPhone, digits(p), c);
    add(byName, name(c.name), c);
  }
  const side = (c: Obj): Side => ({ id: text(c.id), name: text(c.name), email: text(c.email), phone: text(c.phone) });
  const rows: CustomerRow[] = [], shown = new Set<string>();
  for (const customer of customers) {
    const id = text(customer.Id), email = text(object(customer.PrimaryEmailAddr).Address).toLowerCase(), phone = digits(object(customer.PrimaryPhone).FreeFormNumber);
    const link = byCustomer.get(id);
    // One contact, not offered twice, and not one a person already said this customer is not.
    const unique = (list: Obj[] | undefined) => {
      const free = [...new Map((list || []).map(c => [text(c.id), c])).values()].filter(c => !shown.has(text(c.id)) && !refused(byContact.get(text(c.id))).includes(id));
      return free.length === 1 ? free[0]! : null;
    };
    let match: Obj | null = null, reason = "";
    if (link) match = contactById.get(text(link.ourId)) || null;
    else if (email && (match = unique(byEmail.get(email)))) reason = "email";
    else if (phone.length >= 7 && (match = unique(byPhone.get(phone)))) reason = "phone";
    else if ((match = unique(byName.get(name(customer.DisplayName))))) reason = "name";
    if (match) shown.add(text(match.id));
    rows.push({
      quickbooks: { id, name: text(customer.DisplayName), email, phone: text(object(customer.PrimaryPhone).FreeFormNumber), balance: Number(customer.Balance || 0), url: quickbooksUrl(account, "customer", id) },
      // A customer sent for a name on an invoice has no contact of its own; it is still ours.
      contact: match ? side(match) : link ? { id: "", name: text(customer.DisplayName), email, phone: "" } : null,
      state: link ? "matched" : match ? "suggested" : "quickbooks_only", reason, error: "", canUnmatch: !!match && link?.state === "matched",
    });
  }
  for (const c of contacts) {
    const id = text(c.id), link = byContact.get(id);
    // Linked to a customer QuickBooks no longer lists (made inactive there): still matched.
    if (shown.has(id)) continue;
    rows.push({ quickbooks: link?.qbId ? { id: text(link.qbId), name: text(link.label) || text(c.name), email: "", phone: "", balance: 0, url: quickbooksUrl(account, "customer", link.qbId) } : null, contact: side(c),
      state: link?.qbId ? "matched" : "here_only", reason: "", error: link?.state === "failed" ? plainRefusal(text(link.error)) : "", canUnmatch: !!link?.qbId && link.state === "matched" });
  }
  return rows;
}
const refused = (link: Obj | undefined) => Array.isArray(link?.notQbIds) ? (link!.notQbIds as unknown[]).map(text) : [];

export const customerQuerySchema = z.object({
  state: z.enum(["matched", "suggested", "quickbooks_only", "here_only", "to_match"]).optional(),
  text: z.string().trim().max(120).optional(),
  contact_id: z.string().trim().max(160).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  /** Read the customers from QuickBooks again rather than the last minute's. */
  refresh: z.union([z.boolean(), z.enum(["true", "false"]).transform(v => v === "true")]).optional(),
}).strict();

const ORDER = { suggested: 0, quickbooks_only: 1, here_only: 2, matched: 3 } as const;
const matches = (row: Side | null, words: string[], number: string) => !!row && (words.every(w => `${row.name} ${row.email}`.toLowerCase().includes(w)) || (number.length >= 4 && row.phone.replace(/\D/g, "").includes(number)));

/** A page of customers on both sides. `to_match`: in QuickBooks and not matched yet, suggestions first. */
export async function queryCustomers(ctx: PlatformAuthContext, raw: unknown) {
  const q = customerQuerySchema.parse(raw ?? {}), account = await requireAccount(ctx.orgId);
  const words = text(q.text).toLowerCase().split(/\s+/).filter(Boolean), number = text(q.text).replace(/\D/g, "");
  const all = (await customerRows(ctx.orgId, account, q.refresh === true)).filter(r => (!q.contact_id || r.contact?.id === q.contact_id) && (!words.length || matches(r.quickbooks, words, number) || matches(r.contact, words, number)));
  const counts = { all: all.length, matched: 0, suggested: 0, quickbooks_only: 0, here_only: 0, to_match: 0 };
  for (const r of all) { counts[r.state]++; if (r.state === "suggested" || r.state === "quickbooks_only") counts.to_match++; }
  const rows = all.filter(r => !q.state || (q.state === "to_match" ? r.state === "suggested" || r.state === "quickbooks_only" : r.state === q.state));
  const title = (r: CustomerRow) => r.quickbooks?.name || r.contact?.name || "";
  rows.sort((a, b) => ORDER[a.state] - ORDER[b.state] || title(a).localeCompare(title(b)));
  const pages = Math.max(1, Math.ceil(rows.length / q.limit)), page = Math.min(q.page, pages);
  return { customers: rows.slice((page - 1) * q.limit, page * q.limit), total: rows.length, page, pages, limit: q.limit, counts, enabled: account.enabled === true };
}

/** What a row can be matched with by hand: contacts not in QuickBooks, or QuickBooks customers not matched yet. */
export async function matchChoices(ctx: PlatformAuthContext, raw: unknown) {
  const q = z.object({ side: z.enum(["contact", "quickbooks"]), text: z.string().trim().max(120).default("") }).strict().parse(raw ?? {});
  const account = await requireAccount(ctx.orgId), words = q.text.toLowerCase().split(/\s+/).filter(Boolean), number = q.text.replace(/\D/g, "");
  const rows = (await customerRows(ctx.orgId, account)).filter(r => r.state !== "matched").map(r => q.side === "contact" ? r.contact : r.quickbooks);
  const found = rows.filter((r): r is Side => !!r && (!words.length || matches(r, words, number))).sort((a, b) => a.name.localeCompare(b.name));
  return { choices: found.slice(0, 30).map(r => ({ id: r.id, name: r.name, email: r.email, phone: r.phone })), more: Math.max(0, found.length - 30) };
}

const confirmSchema = z.object({ pairs: z.array(z.object({ quickbooksId: z.string().min(1).max(40), contactId: z.string().min(1).max(120) }).strict()).max(5000) }).strict();

export async function confirmMatches(ctx: PlatformAuthContext, raw: unknown) {
  const input = confirmSchema.parse(raw ?? {});
  const account = await requireAccount(ctx.orgId), acct = text(account.id);
  const client = await clientFor(ctx.orgId, account);
  const { readContact } = await import("../../contacts/records.js");
  const seenContacts = new Set<string>(), seenCustomers = new Set<string>();
  let linked = 0;
  for (const pair of input.pairs) {
    if (seenContacts.has(pair.contactId) || seenCustomers.has(pair.quickbooksId)) throw badRequest("quickbooks_match_twice", "Each contact and each QuickBooks customer can be matched once.");
    seenContacts.add(pair.contactId); seenCustomers.add(pair.quickbooksId);
    const contact = await readContact(ctx.orgId, pair.contactId);
    const customer = await client.read("Customer", pair.quickbooksId);
    if (!customer || customer.Job === true) throw conflict("quickbooks_customer_missing", "A QuickBooks customer in the list no longer exists. Reload the list.");
    const ref = await read(ctx.orgId, "quickbooks-ref", `${acct}:Customer:${pair.quickbooksId}`);
    if (ref && text(ref.ourId) !== text(contact.id)) throw conflict("quickbooks_customer_linked", `${text(customer.DisplayName)} is already matched to another contact.`);
    const key = `${acct}:customer:${text(contact.id)}`, prior = await read(ctx.orgId, "quickbooks-link", key);
    if (prior?.qbId && prior.qbId !== pair.quickbooksId) throw conflict("quickbooks_contact_linked", `${text(contact.name)} is already in QuickBooks as another customer.`);
    // The hash of what we would send now: nothing is written to QuickBooks until the contact changes here.
    const { customerHashFor } = await import("./sync.js");
    await save(ctx.orgId, "quickbooks-link", key, { kind: "customer", ourId: text(contact.id), entity: "Customer", label: text(customer.DisplayName), qbId: pair.quickbooksId, syncToken: text(customer.SyncToken), hash: customerHashFor(contact as unknown as Obj), state: "matched", matchedBy: ctx.userId, error: "", at: now() }, prior ? Number(prior.revision) : 0);
    await save(ctx.orgId, "quickbooks-ref", `${acct}:Customer:${pair.quickbooksId}`, { kind: "customer", ourId: text(contact.id) }, ref ? Number(ref.revision) : 0);
    linked++;
  }
  const saved = await saveAccount(ctx.orgId, account, { matchedAt: now(), matchedBy: ctx.userId });
  return { linked, account: publicAccount(saved) };
}

/**
 * Undoes a match made by a person or the sync. Refused once something was sent under the customer: QuickBooks would keep
 * those records while new ones went to another. The customer stays in QuickBooks, and the sync never pairs these two again
 * by itself.
 */
export async function removeMatch(ctx: PlatformAuthContext, raw: unknown) {
  const { contactId } = z.object({ contactId: z.string().min(1).max(120) }).strict().parse(raw ?? {});
  const account = await requireAccount(ctx.orgId), acct = text(account.id), key = `${acct}:customer:${contactId}`;
  const link = await read(ctx.orgId, "quickbooks-link", key);
  if (!link?.qbId) throw conflict("quickbooks_not_matched", "This contact is not matched to a QuickBooks customer.");
  if (link.state !== "matched") throw conflict("quickbooks_match_sent", "FirstMate added or updated this customer in QuickBooks, so the match can't be undone here. Merge or change the customer in QuickBooks.");
  const { quickbooksRecords } = await import("./records.js");
  const { listDocumentFields } = await import("../../platform/storage.js");
  const projects = new Set((await listDocumentFields(ctx.orgId, "projects", ["primary_contact_id", "contact_ids"])).filter(p => text(p.data.primary_contact_id) === contactId || (Array.isArray(p.data.contact_ids) && text(p.data.contact_ids[0]) === contactId)).map(p => p.id));
  const sent = (await quickbooksRecords(ctx.orgId, account)).some(r => r.kind !== "customer" && r.kind !== "vendor" && !!r.qbId && (r.contactId === contactId || projects.has(r.projectId)));
  if (sent) throw conflict("quickbooks_match_used", "Records were already sent under this customer, so the match can't be undone here. Change the customer in QuickBooks.");
  const { id: _id, revision, ...rest } = link, qbId = text(link.qbId);
  await save(ctx.orgId, "quickbooks-link", key, { ...rest, qbId: "", hash: "", state: "unmatched", notQbIds: [...new Set([...refused(link), qbId])].slice(-20), matchedBy: ctx.userId, at: now() }, Number(revision));
  await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?").run(ctx.orgId, "quickbooks-ref", `${acct}:Customer:${qbId}`);
  return { unmatched: true };
}

/** Adds a FirstMate contact for each QuickBooks customer named, from what QuickBooks holds, and matches the two. */
export async function addContacts(ctx: PlatformAuthContext, raw: unknown) {
  const { quickbooksIds } = z.object({ quickbooksIds: z.array(z.string().min(1).max(40)).min(1).max(50) }).strict().parse(raw ?? {});
  const account = await requireAccount(ctx.orgId), acct = text(account.id), client = await clientFor(ctx.orgId, account);
  const { createContact } = await import("../../contacts/records.js");
  const added: Array<{ quickbooksId: string; contactId: string; name: string }> = [];
  for (const quickbooksId of new Set(quickbooksIds)) {
    const customer = await client.read("Customer", quickbooksId);
    if (!customer || customer.Job === true) throw conflict("quickbooks_customer_missing", "A QuickBooks customer in the list no longer exists. Reload the list.");
    if (await read(ctx.orgId, "quickbooks-ref", `${acct}:Customer:${quickbooksId}`)) throw conflict("quickbooks_customer_linked", `${text(customer.DisplayName)} is already matched to a contact.`);
    const bill = object(customer.BillAddr), first = text(customer.GivenName), last = text(customer.FamilyName), company = text(customer.CompanyName);
    const address = [text(bill.Line1), text(bill.City), [text(bill.CountrySubDivisionCode), text(bill.PostalCode)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const person = !!(first || last), email = text(object(customer.PrimaryEmailAddr).Address).split(",")[0]!.trim(), phone = text(object(customer.PrimaryPhone).FreeFormNumber);
    const contact = await createContact(ctx.orgId, {
      contact_kind: person || !company ? "human" : "org", name: person ? [first, last].filter(Boolean).join(" ") : text(customer.DisplayName), ...(person ? { first_name: first, last_name: last, ...(company ? { company } : {}) } : {}),
      ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(address ? { address } : {}),
    });
    await confirmMatches(ctx, { pairs: [{ quickbooksId, contactId: contact.id }] });
    added.push({ quickbooksId, contactId: contact.id, name: text(contact.name) });
  }
  return { added };
}

/** Sends contacts to QuickBooks as customers now. */
export async function sendContacts(ctx: PlatformAuthContext, raw: unknown) {
  const { contactIds } = z.object({ contactIds: z.array(z.string().min(1).max(120)).min(1).max(50) }).strict().parse(raw ?? {});
  const { sendCustomers } = await import("./sync.js");
  const results = await sendCustomers(ctx, contactIds);
  forgetCustomers(ctx.orgId, await requireAccount(ctx.orgId));
  return { results };
}
