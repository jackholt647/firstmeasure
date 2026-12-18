/**
 * Lead import sample data, the synthetic category `lead_import` (development/synthetic-data.ts): what Settings › Lead
 * import shows in a company that has used it for a while. A sample Google Ads connection (integrations/google-ads.ts, on
 * its recorded fixtures) is connected and polled once, so its leads, a wiped-out lead, conversations and call
 * recordings arrive the way real ones do; and a few deliveries from the email lead inbox and the API go through the
 * delivery ledger (leads/intake.ts), one of them uncertain and waiting for review.
 *
 * Idempotent: the sample account is connected once (an existing one is polled again) and every other delivery has a
 * stable external id, so the ledger takes each one once. Outside connections are never copied with an organization
 * (platform/org-copy/rules.ts), so a master demo company leaves this out and each copy of it seeds its own
 * (signup-suite/service.ts `resumeCopy`). Development sandbox organizations only; never imported by production boot.
 */
import type { PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { importLead, leadDeliveryRecord, recordLeadRejection } from "../leads/intake.js";

type Delivery =
  | { state: "imported"; lead: Parameters<typeof importLead>[1] }
  | { state: "rejected" | "uncertain"; source_id: string; external_id: string; reason: string };

function deliveries(branch: string): Delivery[] {
  const email = `email:${branch}`, api = "publication:roof-quote-widget";
  return [
    { state: "imported", lead: {
      source_id: email, external_id: "<sample-lead-0001@leads.angi.example.test>", branch_id: branch, source_kind: "email_lead", provider: "Angi",
      title: "Rachel Kim", summary: "Roof leak over the kitchen after last week's hail. Wants an inspection and help with the insurance claim.",
      contacts: [{ name: "Rachel Kim", email: "rachel.kim@example.test", phones: ["+15125550173"] }],
      provider_fields: { service: "Roof repair", lead_fee: "38.00" },
      lead_source: { kind: "email", provider: "Angi", confidence: 0.94, subject: "New lead: Roof repair - Rachel Kim", from: "leads@angi.example.test" } } },
    { state: "rejected", source_id: email, external_id: "<sample-newsletter-0002@mail.supplier.example.test>", reason: "not_a_lead" },
    { state: "imported", lead: {
      source_id: api, external_id: "quote-48213", branch_id: branch, source_kind: "publication", provider: "Roof quote widget",
      title: "Owen Patel", summary: "Instant quote request: full replacement, about 24 squares, architectural shingles.",
      contacts: [{ name: "Owen Patel", email: "owen.patel@example.test", phones: ["+15125550129"] }],
      provider_fields: { quote_low: 14200, quote_high: 17800, squares: 24 },
      lead_source: { kind: "api", provider: "Roof quote widget" } } },
    { state: "uncertain", source_id: api, external_id: "quote-48219",
      reason: "Delivery stopped during lead creation. Check whether a project was made for Lena Brooks before resolving." }
  ];
}

export async function seedLeadImport(ctx: PlatformAuthContext) {
  if (!await isCapabilityEnabled(ctx.orgId, "platform.lead_import")) return { created: 0, note: "Lead import is off for this organization." };
  const branch = ctx.branchId || "default";
  const ads = await import("../integrations/google-ads.js");
  const before = (await ads.googleAdsState(ctx)).connection;
  // A real Google Ads connection is left alone; otherwise the sample account stands in for one.
  if (before && before.mode !== "sample") return { created: 0, note: "Google Ads is connected to a real account." };
  if (!before) await ads.connectGoogleAds(ctx, { mode: "sample", branchId: branch });
  const poll = await ads.pollConnection(ctx.orgId);
  const counts = (poll.ran ? (poll.value as { counts?: Record<string, number> }).counts : undefined) || {};
  let created = 0;
  for (const delivery of deliveries(branch)) {
    // Already in the ledger: left as it is (a repeat would count another attempt).
    const { source_id, external_id } = delivery.state === "imported" ? delivery.lead : delivery;
    if (await leadDeliveryRecord(ctx.orgId, source_id, external_id)) continue;
    if (delivery.state === "imported") { if (!(await importLead(ctx.orgId, delivery.lead)).duplicate) created++; continue; }
    await recordLeadRejection(ctx.orgId, { source_id: delivery.source_id, external_id: delivery.external_id, branch_id: branch }, delivery.reason, delivery.state);
  }
  return { created, google_ads: { connected: !before, leads: Number(counts.leads || 0), skipped: Number(counts.skipped || 0), recordings: Number(counts.recordings || 0) } };
}
