import { libraryEntries } from "../config-library/library.js";
import { LEAD_SOURCE, type LeadSource } from "../config-library/kinds/lead_source.js";
import { capabilityDefinition, isCapabilityEnabled } from "../platform/capabilities.js";
import type { PlatformAuthContext } from "../platform/auth.js";

/**
 * The lead sources a company can add, with what it has connected (docs/architecture/lead-import.md, "Sources"):
 * the config library's `lead_source` entries (the tiles of Settings › Lead import and the `leads.source` widget) in
 * their order, each with the switches it needs and whether they are on, and the accounts or connections that are
 * that source. A lead connection no entry claims belongs to the generic webhook or API entry for its protocol.
 * Read by `lead-import.sources`; it never changes anything.
 */
export type LeadSourceItem = { id: string; name: string; status: "active" | "paused" | "attention" | "setup"; detail: string; sample?: boolean };
export type LeadSourceState = {
  id: string; title: string; description: string; icon: string; color: string; setup: LeadSource["setup"];
  requires: { key: string; label: string; on: boolean }[];
  ready: boolean; status: "connected" | "attention" | "available" | "off"; items: LeadSourceItem[];
  protocol?: "webhook" | "api" | "any"; prompt?: string;
};

const text = (value: unknown) => String(value ?? "").trim();

export function leadSourceCatalog() {
  return libraryEntries<LeadSource>(LEAD_SOURCE).map((entry) => ({ id: entry.id, ...entry.data }))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
}

type Connection = { id: string; name: string; enabled: boolean; protocol: "webhook" | "api"; provider: string; error: string };

/** Which entry a lead connection is: the first whose `match` words are in its name or provider, else the generic one. */
export function claimConnection(catalog: ReturnType<typeof leadSourceCatalog>, connection: Pick<Connection, "name" | "provider" | "protocol">) {
  const haystack = `${connection.name} ${connection.provider}`.toLowerCase();
  const connectionSources = catalog.filter((source) => source.setup === "connection" && source.connection);
  return connectionSources.find((source) => source.connection!.match.some((word) => haystack.includes(word)))
    || connectionSources.find((source) => !source.connection!.match.length && source.connection!.protocol === connection.protocol)
    || connectionSources.find((source) => !source.connection!.match.length && source.connection!.protocol === "any")
    || null;
}

async function leadConnections(ctx: PlatformAuthContext): Promise<Connection[]> {
  const service = await import("../integrations/service.js");
  const rows: Connection[] = [];
  for (const row of await service.listConnections(ctx)) {
    if (!row.leadSource) continue;
    const lead = (await service.definition(ctx.orgId, row, text(row.draftVersion)).catch(() => null))?.leadImport;
    rows.push({ id: text(row.id), name: text(row.name) || "Connection", enabled: row.enabled === true, protocol: lead?.mode === "resource" ? "api" : "webhook", provider: text(lead?.provider), error: text(row.lastError) });
  }
  return rows;
}

export async function leadSources(ctx: PlatformAuthContext): Promise<{ sources: LeadSourceState[] }> {
  const catalog = leadSourceCatalog();
  const on = new Map<string, boolean>();
  const isOn = async (key: string) => { if (!on.has(key)) on.set(key, await isCapabilityEnabled(ctx.orgId, key).catch(() => false)); return on.get(key)!; };
  const ads = catalog.some((source) => source.setup === "google_ads")
    ? await (await import("../integrations/google-ads.js")).leadSourceItems(ctx).catch(() => []) : [];
  const meta = catalog.some((source) => source.setup === "meta_lead_ads")
    ? await (await import("../integrations/meta/connection.js")).metaState(ctx).then((state) => state.account).catch(() => null) : null;
  const connections = catalog.some((source) => source.setup === "connection") && await isOn("platform.connections") ? await leadConnections(ctx).catch(() => []) : [];
  const claimed = new Map<string, LeadSourceItem[]>();
  for (const connection of connections) {
    const source = claimConnection(catalog, connection);
    if (!source) continue;
    claimed.set(source.id, [...(claimed.get(source.id) || []), {
      id: connection.id, name: connection.name, status: connection.error ? "attention" : connection.enabled ? "active" : "paused",
      detail: connection.error || (connection.protocol === "api" ? "API polling" : "Webhook")
    }]);
  }
  const sources: LeadSourceState[] = [];
  for (const source of catalog) {
    const requires = [];
    for (const key of source.requires) requires.push({ key, label: text(capabilityDefinition(key)?.label) || key, on: await isOn(key) });
    const ready = requires.every((requirement) => requirement.on);
    const items: LeadSourceItem[] = source.setup === "google_ads" ? ads as LeadSourceItem[]
      : source.setup === "meta_lead_ads" ? (meta && !["disconnected", "authorizing"].includes(String(meta.status)) ? [{
        id: meta.id, name: meta.pageName || "Facebook Page",
        status: meta.status === "reconnect" || meta.lastError ? "attention" : meta.status !== "connected" ? "setup" : meta.leads ? "active" : "paused",
        detail: meta.lastError || (meta.status !== "connected" ? "Choose a Page" : meta.leads ? "Imports every lead form submission" : "Lead forms are not imported"),
      } as LeadSourceItem] : [])
      : source.setup === "email_inbox" ? (ready ? [{ id: "inbox", name: "Lead inbox", status: "active", detail: "Imports every email sent to it" }] : [])
      : claimed.get(source.id) || [];
    sources.push({
      id: source.id, title: source.title, description: source.description, icon: source.icon, color: source.color || "", setup: source.setup,
      requires, ready, items, ...(source.connection ? { protocol: source.connection.protocol, prompt: source.connection.prompt } : {}),
      status: !ready ? "off" : items.some((item) => item.status === "attention" || item.status === "setup") ? "attention" : items.length ? "connected" : "available"
    });
  }
  return { sources };
}

