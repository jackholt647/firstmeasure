/**
 * Where a money record stands with QuickBooks: sent, waiting for the next sync, or refused. Only that is said, and where
 * to open it; the reasons and settings stay with the connection. Null: QuickBooks is not connected, or it never goes.
 */
import { currentAccount, effectiveSettings } from "../integrations/quickbooks/connection.js";
import type { SendKind } from "../integrations/quickbooks/defaults.js";
import { plainRefusal } from "../integrations/quickbooks/client.js";
import { quickbooksUrl } from "../integrations/quickbooks/records.js";
import { listLinks, type Kind } from "../integrations/quickbooks/sync.js";
import { db } from "../integrations/storage.js";
import { object, text } from "./values.js";
import type { JsonObject } from "../platform/storage.js";

export type QuickBooksMark = { state: "sent" | "waiting" | "failed"; message: string; url: string } | null;
/** How a record is known to QuickBooks: the links it may have, what switches it on, its date, and whether it is ready to go. */
export type QuickBooksPart = { links: string[]; sends: SendKind; date: string; goes: boolean };

const LINK = "quickbooks-link";
/** Past this many the whole list is read at once. */
const BY_ID = 600;

async function linksOf(orgId: string, account: string, keys: string[]) {
  const found = new Map<string, JsonObject>();
  if (keys.length > BY_ID) for (const link of await listLinks(orgId, account)) found.set(`${text(link.kind)}:${text(link.ourId)}`, link);
  else for (let at = 0; at < keys.length; at += 200) {
    const part = keys.slice(at, at + 200).map((key) => `${account}:${key}`);
    for (const row of await db().prepare(`SELECT id,value_json FROM integration_objects WHERE organization_id=? AND kind=? AND id IN (${part.map(() => "?").join(",")})`).all(orgId, LINK, ...part)) {
      found.set(text(row.id).slice(account.length + 1), object(JSON.parse(String(row.value_json))));
    }
  }
  return found;
}

/** The mark of each record, by its id. */
export async function quickBooksMarks(orgId: string, records: Array<{ id: string; part: QuickBooksPart | null }>): Promise<Map<string, QuickBooksMark>> {
  const marks = new Map<string, QuickBooksMark>(), known = records.filter((record): record is { id: string; part: QuickBooksPart } => !!record.part);
  const account = known.length ? await currentAccount(orgId) : null;
  if (!account || account.enabled !== true) return marks;
  const settings = effectiveSettings(account), links = await linksOf(orgId, text(account.id), [...new Set(known.flatMap((record) => record.part.links))]);
  for (const { id, part } of known) {
    const link = part.links.map((key) => links.get(key)).find((item) => item && (item.qbId || item.state === "failed"));
    if (link?.state === "failed") marks.set(id, { state: "failed", message: plainRefusal(text(link.error)), url: "" });
    else if (link && !["voided", "deleted", "moved"].includes(text(link.state)) && !link.qbDeleted) marks.set(id, { state: "sent", message: text(link.warning), url: quickbooksUrl(account, text(link.kind) as Kind, link.qbId) });
    else if (!link && part.goes && settings.send[part.sends] && part.date >= settings.startDate) marks.set(id, { state: "waiting", message: "", url: "" });
  }
  return marks;
}

/** What QuickBooks refused and waits for someone, by our own `kind:id`; empty when it is not connected. */
export async function quickBooksRefusals(orgId: string): Promise<Array<{ key: string; message: string }>> {
  const account = await currentAccount(orgId);
  if (!account || account.enabled !== true) return [];
  const rows = await db().prepare("SELECT value_json FROM integration_objects WHERE organization_id=? AND kind=? AND id LIKE ? AND value_json LIKE ? ORDER BY id").all(orgId, LINK, `${text(account.id)}:%`, "%\"state\":\"failed\"%");
  return rows.map((row) => object(JSON.parse(String(row.value_json)))).filter((link) => link.state === "failed")
    .map((link) => ({ key: `${text(link.kind)}:${text(link.ourId)}`, message: plainRefusal(text(link.error)) }));
}
export const quickBooksConnected = async (orgId: string) => (await currentAccount(orgId))?.enabled === true;
