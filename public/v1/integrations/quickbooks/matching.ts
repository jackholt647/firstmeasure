import { z } from "zod";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, conflict } from "../../platform/errors.js";
import { read, save, now } from "../storage.js";
import type { Obj } from "../contracts.js";
import { clientFor, publicAccount, requireAccount, saveAccount } from "./connection.js";

// First connect: the customers QuickBooks already has, paired with our contacts, for a person to confirm before
// anything is sent (docs/architecture/quickbooks.md). Confirmed pairs are linked as `matched`: their QuickBooks record
// is left as it is until the contact changes here. The sync also adopts an unlinked QuickBooks customer with the same
// email, or the same name where nothing disagrees, so skipping this step still makes no duplicates.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const digits = (value: unknown) => text(value).replace(/\D/g, "").slice(-10);
const name = (value: unknown) => text(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export async function proposeMatches(ctx: PlatformAuthContext) {
  const account = await requireAccount(ctx.orgId), acct = text(account.id);
  const client = await clientFor(ctx.orgId, account);
  const customers = (await client.query("Customer", "Active = true")).filter(c => c.Job !== true);
  const { listAllContacts } = await import("../../contacts/records.js");
  const contacts = (await listAllContacts(ctx.orgId)) as unknown as Obj[];
  const byEmail = new Map<string, Obj[]>(), byPhone = new Map<string, Obj[]>(), byName = new Map<string, Obj[]>();
  const add = (map: Map<string, Obj[]>, key: string, c: Obj) => { if (key) map.set(key, [...(map.get(key) || []), c]); };
  for (const c of contacts) {
    for (const e of [text(c.email), ...((Array.isArray(c.emails) ? c.emails : []) as Obj[]).map(x => text(x.value))]) add(byEmail, e.toLowerCase(), c);
    for (const p of [text(c.phone), ...((Array.isArray(c.phones) ? c.phones : []) as Obj[]).map(x => text(x.value))]) add(byPhone, digits(p), c);
    add(byName, name(c.name), c);
  }
  const unique = (list: Obj[] | undefined) => { const ids = [...new Set((list || []).map(c => text(c.id)))]; return ids.length === 1 ? list!.find(c => text(c.id) === ids[0])! : null; };
  const rows = [];
  for (const customer of customers) {
    const linked = await read(ctx.orgId, "quickbooks-ref", `${acct}:Customer:${text(customer.Id)}`);
    const email = text(object(customer.PrimaryEmailAddr).Address).toLowerCase(), phone = digits(object(customer.PrimaryPhone).FreeFormNumber);
    let match: Obj | null = null, reason = "";
    if (linked) { match = contacts.find(c => text(c.id) === text(linked.ourId)) || null; reason = "linked"; }
    else if (email && (match = unique(byEmail.get(email)))) reason = "email";
    else if (phone.length >= 7 && (match = unique(byPhone.get(phone)))) reason = "phone";
    else if ((match = unique(byName.get(name(customer.DisplayName))))) reason = "name";
    rows.push({
      quickbooks: { id: text(customer.Id), name: text(customer.DisplayName), email, phone: text(object(customer.PrimaryPhone).FreeFormNumber), balance: Number(customer.Balance || 0) },
      contact: match ? { id: text(match.id), name: text(match.name), email: text(match.email), phone: text(match.phone) } : null,
      reason, linked: !!linked,
    });
  }
  rows.sort((a, b) => Number(a.linked) - Number(b.linked) || Number(!a.contact) - Number(!b.contact) || a.quickbooks.name.localeCompare(b.quickbooks.name));
  return { account: publicAccount(account), customers: rows };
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
    if (!customer) throw conflict("quickbooks_customer_missing", "A QuickBooks customer in the list no longer exists. Reload the list.");
    const ref = await read(ctx.orgId, "quickbooks-ref", `${acct}:Customer:${pair.quickbooksId}`);
    if (ref && text(ref.ourId) !== text(contact.id)) throw conflict("quickbooks_customer_linked", `${text(customer.DisplayName)} is already matched to another contact.`);
    const key = `${acct}:customer:${text(contact.id)}`, prior = await read(ctx.orgId, "quickbooks-link", key);
    if (prior?.qbId && prior.qbId !== pair.quickbooksId) throw conflict("quickbooks_contact_linked", `${text(contact.name)} is already in QuickBooks as another customer.`);
    // The hash of what we would send now: nothing is written to QuickBooks until the contact changes here.
    const { customerHashFor } = await import("./sync.js");
    await save(ctx.orgId, "quickbooks-link", key, { kind: "customer", ourId: text(contact.id), entity: "Customer", qbId: pair.quickbooksId, syncToken: text(customer.SyncToken), hash: customerHashFor(contact as unknown as Obj), state: "matched", matchedBy: ctx.userId, error: "", at: now() }, prior ? Number(prior.revision) : 0);
    await save(ctx.orgId, "quickbooks-ref", `${acct}:Customer:${pair.quickbooksId}`, { kind: "customer", ourId: text(contact.id) }, ref ? Number(ref.revision) : 0);
    linked++;
  }
  const saved = await saveAccount(ctx.orgId, account, { matchedAt: now(), matchedBy: ctx.userId });
  return { linked, account: publicAccount(saved) };
}
