import { backgroundAuthContext } from "../../platform/auth.js";
import { importLead, leadDeliveryRecord, recordLeadRejection, type ImportedLead } from "../../leads/intake.js";
import { authorizeLeadImport } from "../lead-intake.js";
import { read } from "../storage.js";
import type { Obj } from "../contracts.js";
import { graph } from "./graph.js";
import { pageToken } from "./connection.js";

// Facebook and Instagram lead ads on the organization's Meta connection (docs/architecture/meta-connections.md).
// A lead form submission on the chosen Page reaches the app-wide webhook naming the Page (provider-apps.ts); the
// webhook only says "look": the lead itself is read from the Graph API with the Page's token and imported like any
// other connection lead, once per lead id.

export const META_LEAD_PROVIDER = "facebook_lead_ads";
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});

/** Meta's `field_data` ([{ name, values }]) to a lead. Standard question names are mapped; the rest are kept. */
export function mapMetaLead(row: Obj, account: Obj): ImportedLead {
  const fields: Record<string, string> = {};
  for (const f of (Array.isArray(row.field_data) ? row.field_data : []).map(object)) {
    const name = text(f.name).toLowerCase().slice(0, 100);
    if (name) fields[name] = (Array.isArray(f.values) ? f.values : []).map(text).filter(Boolean).join(", ").slice(0, 2000);
  }
  const pick = (...keys: string[]) => keys.map((k) => fields[k]).find(Boolean) || "";
  const name = pick("full_name", "name") || [pick("first_name"), pick("last_name")].filter(Boolean).join(" ");
  const phone = pick("phone_number", "phone"), email = pick("email", "work_email");
  const address = [pick("street_address", "address"), pick("city"), [pick("state", "province"), pick("zip_code", "post_code", "zip")].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const known = new Set(["full_name", "name", "first_name", "last_name", "phone_number", "phone", "email", "work_email", "street_address", "address", "city", "state", "province", "zip_code", "post_code", "zip"]);
  const answers = Object.entries(fields).filter(([k]) => !known.has(k)).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`);
  const id = text(row.id);
  return {
    external_id: id, source_id: `meta-leads:${text(account.id)}`, branch_id: text(account.leadsBranchId) || "default", source_kind: "connection_lead",
    connection_id: text(account.id), provider: META_LEAD_PROVIDER,
    address: address.slice(0, 2000),
    title: (name || email || phone || "Facebook lead").slice(0, 300),
    summary: [`Facebook lead form${text(row.form_name) ? ` "${text(row.form_name).slice(0, 200)}"` : ""}`, row.platform === "ig" ? "on Instagram" : "", ...answers].filter(Boolean).join(". ").slice(0, 10000),
    contacts: [{ name: name.slice(0, 300), email: email.slice(0, 500), phones: phone ? [phone.slice(0, 80)] : [] }],
    provider_fields: { page_id: text(account.pageId), form_id: text(row.form_id), ad_id: text(row.ad_id), campaign: text(row.campaign_name), platform: text(row.platform), created_time: text(row.created_time), is_organic: row.is_organic === true },
    lead_source: { channel: row.is_organic === true ? "organic" : "paid", facebook_lead_id: id, platform: text(row.platform) || "fb" },
  };
}

export async function importMetaLeads(org: string, connectionId: string, events: Obj[]) {
  const account = await read(org, "meta-account", connectionId);
  if (!account || account.status !== "connected" || account.leads !== true || !text(account.pageId)) return;
  const ctx = await backgroundAuthContext(org, text(account.leadsBy) || text(account.connectedBy));
  await authorizeLeadImport(ctx, text(account.leadsBranchId) || "default");
  const token = await pageToken(org, connectionId, text(account.pageId));
  for (const event of events.filter((e) => e.field === "leadgen").slice(0, 50)) {
    const leadId = text(event.leadgenId);
    const source = `meta-leads:${connectionId}`;
    if (!leadId || (await leadDeliveryRecord(org, source, leadId))?.state === "imported") continue;
    try {
      const row = await graph("facebook", "GET", leadId, { fields: "id,created_time,field_data,form_id,ad_id,campaign_name,platform,is_organic" }, token);
      await importLead(org, mapMetaLead(row, account));
    } catch (error) {
      const status = Number(object(error).statusCode || 0);
      if (status >= 400 && status < 500)
        await recordLeadRejection(org, { source_id: source, external_id: leadId, connection_id: connectionId, branch_id: text(account.leadsBranchId) || "default" }, "The lead could not be read from Meta or imported. Check it in Meta Business Suite.", "failed");
    }
  }
}
