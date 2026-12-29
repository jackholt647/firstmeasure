import { z } from "zod";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { env } from "../../src/config/env.js";
import { badRequest, conflict, forbidden, notFound } from "../../platform/errors.js";
import { organizationToday } from "../../platform/timezone.js";
import { db, id as newId, list, read, save, now } from "../storage.js";
import { beginAppAuthorization, connectionContext, forgetAppConnection, providerAppConfig, type AppConnectionConsumer } from "../provider-apps.js";
import { clearSampleCompany, quickbooksClient, sampleClient, seedSampleCompany, type QboClient, type QboEnvironment } from "./client.js";
import type { Obj } from "../contracts.js";
import { SEND_KINDS, quickbooksDefaults, type SendKind } from "./defaults.js";

// One QuickBooks Online company per organization (docs/architecture/quickbooks.md). The account record holds the
// organization's choices; tokens are in the connection vault and the realm id is the connection's account context
// (provider-apps.ts), so nothing here is shared with another organization.

export const QUICKBOOKS_KIND = "quickbooks";
export const CAPABILITY = "platform.quickbooks";
export const PERMISSION = "manage_company_settings";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};

/** A sample company stands in for QuickBooks on development and test hosts, never production. */
export function samplesAllowed() {
  return !env.isProduction || process.env.QUICKBOOKS_SAMPLES === "1";
}
export async function quickbooksEnvironment(): Promise<QboEnvironment> {
  const { readInternalDocument } = await import("../../internal/storage.js");
  const stored = text(object(object((await readInternalDocument("server_config", "intuit_environment").catch(() => null))?.data)).value);
  const value = stored || text(process.env.INTUIT_ENVIRONMENT);
  return value === "sandbox" ? "sandbox" : "production";
}

/**
 * What the organization chooses. Every choice has a default in the config library (`quickbooks_defaults/default`,
 * defaults.ts) or is guessed from the company's own lists (setup.ts); none is decided in code.
 * - startDate: only records dated on or after it go to QuickBooks (older ones are usually already there).
 * - projects: each project as a sub-customer of its customer, or invoices straight to the customer.
 * - branches: branches as QuickBooks locations or classes, or not at all.
 * - tax: our tax as its own line (QuickBooks totals always match ours), or taxable lines that QuickBooks taxes itself.
 * - paymentsFromQuickBooks: a payment entered in QuickBooks against an invoice we sent is recorded here, or only shown.
 * - estimates: which document types are estimates, and whether they go once accepted or once sent.
 */
export const settingsSchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  projects: z.enum(["sub_customer", "none"]).optional(),
  branches: z.enum(["none", "location", "class"]).optional(),
  tax: z.enum(["line", "quickbooks"]).optional(),
  paymentsFromQuickBooks: z.enum(["record", "show"]).optional(),
  accounts: z.object({
    deposit: z.string().max(40).optional(),
    bank: z.string().max(40).optional(),
    fees: z.string().max(40).optional(),
    refunds: z.string().max(40).optional(),
    /** The cost account purchase order lines, bill lines and expense lines are recorded to (job costing). */
    purchaseOrders: z.string().max(40).optional(),
    bills: z.string().max(40).optional(),
    expenses: z.string().max(40).optional(),
    /** The bank or credit card account project expenses and receipts are paid from. */
    expensesPaidFrom: z.string().max(40).optional(),
    /** The bank or credit card account supplier bills are paid from. */
    billsPaidFrom: z.string().max(40).optional(),
  }).strict().optional(),
  /** `sales`: the item every invoice line is recorded to; `tax`: the item sales tax lines are recorded to (tax "line"). */
  items: z.object({
    sales: z.string().max(40).optional(),
    tax: z.string().max(40).optional(),
    /** The item estimate lines are recorded to. */
    estimates: z.string().max(40).optional(),
    /** The items write-offs and retainage held back are recorded to; without one they go to `sales`. */
    writeOffs: z.string().max(40).optional(),
    retainage: z.string().max(40).optional(),
  }).strict().optional(),
  estimates: z.object({
    when: z.enum(["accepted", "sent"]).optional(),
    documentTypes: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  }).strict().optional(),
  locations: z.record(z.string().max(40)).optional(),
  send: z.object(Object.fromEntries(SEND_KINDS.map(kind => [kind, z.boolean().optional()])) as Record<SendKind, z.ZodOptional<z.ZodBoolean>>).strict().optional(),
}).strict();
export type QuickBooksSettings = {
  startDate: string; projects: "sub_customer" | "none"; branches: "none" | "location" | "class"; tax: "line" | "quickbooks";
  paymentsFromQuickBooks: "record" | "show"; accounts: Record<string, string>; items: Record<string, string>; locations: Record<string, string>;
  estimates: { when: "accepted" | "sent"; documentTypes: string[] };
  send: Record<SendKind, boolean>;
};
export function effectiveSettings(account: Obj): QuickBooksSettings {
  const s = object(account.settings), d = quickbooksDefaults(), chosen = object(s.estimates);
  // The library entry is the default. Without it (never on a real host: it ships in the snapshot) nothing is sent
  // until chosen, and each other choice is its first option.
  const pick = <T extends string>(value: unknown, options: readonly T[], fallback: T | undefined): T => options.includes(value as T) ? value as T : fallback && options.includes(fallback) ? fallback : options[0]!;
  return {
    startDate: text(s.startDate) || text(account.connectedAt).slice(0, 10),
    projects: pick(s.projects, ["sub_customer", "none"] as const, d?.projects),
    branches: pick(s.branches, ["none", "location", "class"] as const, d?.branches),
    tax: pick(s.tax, ["line", "quickbooks"] as const, d?.tax),
    paymentsFromQuickBooks: pick(s.paymentsFromQuickBooks, ["record", "show"] as const, d?.paymentsFromQuickBooks),
    accounts: object(s.accounts) as Record<string, string>,
    items: object(s.items) as Record<string, string>,
    locations: object(s.locations) as Record<string, string>,
    estimates: {
      when: pick(chosen.when, ["accepted", "sent"] as const, d?.estimates.when),
      documentTypes: Array.isArray(chosen.documentTypes) ? (chosen.documentTypes as unknown[]).map(text).filter(Boolean) : [...(d?.estimates.documentTypes || [])],
    },
    send: Object.fromEntries(SEND_KINDS.map(kind => [kind, typeof object(s.send)[kind] === "boolean" ? object(s.send)[kind] as boolean : d?.send[kind] === true])) as Record<SendKind, boolean>,
  };
}

export function publicAccount(account: Obj) {
  return {
    id: account.id, revision: account.revision, mode: account.mode, environment: account.environment || "", status: account.status,
    enabled: account.enabled === true, companyName: account.companyName || "", realmId: account.realmId || "",
    settings: effectiveSettings(account), connectedAt: account.connectedAt || "", connectedBy: account.connectedBy || "",
    lastSyncAt: account.lastSyncAt || "", nextSyncAt: account.nextSyncAt || "", lastError: account.lastError || "",
    counts: object(account.counts), matchedAt: account.matchedAt || "", referenceAt: object(account.reference).at || "", waiting: Number(account.waiting || 0),
  };
}

export async function currentAccount(org: string) {
  return (await list(org, QUICKBOOKS_KIND)).find(a => a.status !== "disconnected") || null;
}
export async function requireAccount(org: string) {
  const found = await currentAccount(org);
  if (!found) throw notFound("quickbooks_missing", "QuickBooks is not connected.");
  return found;
}
export async function saveAccount(org: string, account: Obj, changes: Obj) {
  const { id: key, revision, ...rest } = account;
  return save(org, QUICKBOOKS_KIND, text(key), { ...rest, ...changes }, Number(revision));
}

/** The API client for the account: QuickBooks itself, or the sample company. */
export async function clientFor(org: string, account: Obj): Promise<QboClient> {
  if (account.mode === "sample") return sampleClient(org, text(account.id));
  const context = await connectionContext(org, "intuit", text(account.id));
  const realm = text(context?.realmId);
  if (!realm) throw conflict("quickbooks_not_ready", "Finish signing in to QuickBooks first.");
  return quickbooksClient(org, text(account.id), realm, account.environment === "sandbox" ? "sandbox" : "production");
}

export async function quickbooksState(ctx: PlatformAuthContext) {
  const config = await providerAppConfig("intuit"), account = await currentAccount(ctx.orgId);
  const { readStructureBranches } = await import("../../workforce/organization-structure.js");
  const branches = (await readStructureBranches(ctx.orgId).catch(() => [])).filter(b => b.status !== "archived").map(b => ({ id: b.id, name: b.name }));
  const { setupProblems, waitingChoices } = await import("./setup.js");
  const { listDocumentTypes } = await import("../../documents/types/registry.js");
  return { configured: { oauth: config.configured, webhookUrl: config.webhookUrl }, environment: await quickbooksEnvironment(), samplesAllowed: samplesAllowed(), branches,
    documentTypes: listDocumentTypes().map(t => ({ id: t.id, label: t.label })),
    account: account ? { ...publicAccount(account), reference: object(account.reference), problems: setupProblems(account), waitingOn: waitingChoices(account) } : null };
}

const connectSchema = z.object({ mode: z.enum(["quickbooks", "sample"]).default("quickbooks") }).strict();

export async function connectQuickBooks(ctx: PlatformAuthContext, raw: unknown) {
  const input = connectSchema.parse(raw ?? {});
  if (input.mode === "sample" && !samplesAllowed()) throw forbidden("quickbooks_samples", "The sample company is for development hosts.");
  const config = await providerAppConfig("intuit");
  if (input.mode === "quickbooks" && !config.configured) throw conflict("quickbooks_unconfigured", "Signing in to QuickBooks is not configured on this server yet.");
  const existing = await currentAccount(ctx.orgId);
  if (existing) {
    if (existing.mode === "quickbooks" && existing.status === "authorizing" && input.mode === "quickbooks")
      return { account: publicAccount(existing), authorizeUrl: (await beginAppAuthorization(ctx, QUICKBOOKS_KIND, text(existing.id))).url };
    if (existing.mode === input.mode) return { account: publicAccount(existing) };
    throw conflict("quickbooks_connected", "Disconnect the current QuickBooks company first.");
  }
  const key = newId("qbo"), time = now();
  const base: Obj = { mode: input.mode, environment: input.mode === "sample" ? "sample" : await quickbooksEnvironment(), connectedBy: ctx.userId, connectedAt: time, counts: {}, settings: { startDate: await organizationToday(ctx.orgId) },
    status: input.mode === "sample" ? "setup" : "authorizing", enabled: false, nextSyncAt: time };
  if (input.mode === "sample") Object.assign(base, { realmId: `sample_${key}`, companyName: "Sample Company (FirstMate)" });
  const saved = await save(ctx.orgId, QUICKBOOKS_KIND, key, base, 0);
  if (input.mode === "sample") {
    await seedSampleCompany(ctx.orgId, key);
    const { refreshReference } = await import("./setup.js");
    return { account: publicAccount(await refreshReference(ctx.orgId, saved)) };
  }
  return { account: publicAccount(saved), authorizeUrl: (await beginAppAuthorization(ctx, QUICKBOOKS_KIND, key)).url };
}

export async function authorizeQuickBooks(ctx: PlatformAuthContext) {
  const account = await requireAccount(ctx.orgId);
  if (account.mode !== "quickbooks") throw conflict("quickbooks_sample", "The sample company does not sign in to QuickBooks.");
  return beginAppAuthorization(ctx, QUICKBOOKS_KIND, text(account.id));
}

export async function updateQuickBooks(ctx: PlatformAuthContext, raw: unknown) {
  const input = z.object({ settings: settingsSchema.optional(), enabled: z.boolean().optional(), expectedRevision: z.number().int().optional() }).strict().parse(raw ?? {});
  const account = await requireAccount(ctx.orgId);
  if (input.expectedRevision !== undefined && input.expectedRevision !== Number(account.revision)) throw conflict("integration_revision", "QuickBooks settings changed. Reload before saving.");
  const settings = { ...object(account.settings), ...(input.settings || {}) };
  if (input.settings?.accounts) settings.accounts = { ...object(object(account.settings).accounts), ...input.settings.accounts };
  if (input.settings?.items) settings.items = { ...object(object(account.settings).items), ...input.settings.items };
  if (input.settings?.locations) settings.locations = { ...object(object(account.settings).locations), ...input.settings.locations };
  if (input.settings?.send) settings.send = { ...object(object(account.settings).send), ...input.settings.send };
  if (input.settings?.estimates) settings.estimates = { ...object(object(account.settings).estimates), ...input.settings.estimates };
  if (input.enabled) {
    if (!["setup", "active", "error"].includes(text(account.status))) throw conflict("quickbooks_not_ready", "Finish signing in to QuickBooks first.");
    const { setupProblems } = await import("./setup.js");
    const problems = setupProblems({ ...account, settings });
    if (problems.length) throw badRequest("quickbooks_setup", problems[0]!);
  }
  const changes: Obj = { settings, nextSyncAt: now() };
  if (input.enabled !== undefined) Object.assign(changes, { enabled: input.enabled, ...(input.enabled ? { status: "active", lastError: "" } : {}) });
  return publicAccount(await saveAccount(ctx.orgId, account, changes));
}

/** Stops sending, forgets and revokes the tokens. What is already in QuickBooks stays there; links are kept for a reconnect. */
export async function disconnectQuickBooks(ctx: PlatformAuthContext, raw: unknown = {}) {
  const input = z.object({ forget: z.boolean().default(false) }).strict().parse(raw ?? {});
  const account = await requireAccount(ctx.orgId), key = text(account.id);
  if (account.mode === "quickbooks") await forgetAppConnection(ctx.orgId, "intuit", key);
  if (account.mode === "sample") await clearSampleCompany(ctx.orgId, key);
  if (input.forget || account.mode === "sample")
    for (const kind of ["quickbooks-link", "quickbooks-ref"])
      await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id LIKE ?").run(ctx.orgId, kind, `${key}:%`);
  await saveAccount(ctx.orgId, account, { status: "disconnected", enabled: false, disconnectedAt: now(), disconnectedBy: ctx.userId });
  return { disconnected: true };
}

export const quickbooksConsumer: AppConnectionConsumer = {
  app: "intuit",
  capability: CAPABILITY,
  permission: PERMISSION,
  async accepts(ctx, connectionId, context) {
    const account = await read(ctx.orgId, QUICKBOOKS_KIND, connectionId);
    if (!account || account.status === "disconnected") throw notFound("quickbooks_missing", "QuickBooks is not connected.");
    // A reconnection to a different company would send this organization's records into the wrong books.
    if (account.realmId && account.realmId !== context.realmId)
      throw conflict("quickbooks_other_company", "That is a different QuickBooks company from the one this organization was connected to. Disconnect first to switch companies.");
  },
  async authorized(ctx, connectionId, context) {
    const account = await read(ctx.orgId, QUICKBOOKS_KIND, connectionId);
    if (!account || account.status === "disconnected") throw notFound("quickbooks_missing", "QuickBooks is not connected.");
    let saved = await saveAccount(ctx.orgId, account, { realmId: text(context.realmId), status: account.enabled ? "active" : "setup", lastError: "", authorizedAt: now(), nextSyncAt: now() });
    try {
      const info = await (await clientFor(ctx.orgId, saved)).companyInfo();
      saved = await saveAccount(ctx.orgId, saved, { companyName: text(info.CompanyName || info.LegalName).slice(0, 200), country: text(info.Country) });
      const { refreshReference } = await import("./setup.js");
      saved = await refreshReference(ctx.orgId, saved);
    } catch { /* The company name and lists are fetched again on the next sync. */ }
    return publicAccount(saved);
  },
  async notified(org, connectionId) {
    // A webhook only says "look now": the sync reads the changes itself, so a forged or replayed nudge changes nothing.
    const account = await read(org, QUICKBOOKS_KIND, connectionId);
    if (!account || account.status === "disconnected" || !account.enabled) return;
    await saveAccount(org, account, { nextSyncAt: now() }).catch(() => undefined);
  },
};
