/**
 * Synthetic leads (dev console, Leads section): N made-up leads, each sent through receiveLead exactly as a real
 * lead arrives, so contact matching, source stamping, intake routing and the organization's lead.received rules
 * all run. Development sandbox organizations only. Never imported by production boot.
 */
import { createHash, randomInt } from "node:crypto";
import { z } from "zod";

import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { readDocument, type JsonObject } from "../platform/storage.js";
import { sandboxError } from "../signup-sandbox/storage.js";
import { requireDevelopmentOrganization } from "./synthetic-data.js";

/** What a synthetic lead can carry; each is a toggle in the section. */
export const LEAD_FIELDS = [
  { id: "name", label: "Name", icon: "fa-user", default: true },
  { id: "phone", label: "Phone", icon: "fa-phone", default: true },
  { id: "email", label: "Email", icon: "fa-envelope", default: true },
  { id: "address", label: "Address", icon: "fa-location-dot", default: true },
  { id: "source", label: "Source", icon: "fa-bullhorn", default: true },
  { id: "note", label: "Note", icon: "fa-comment", default: false }
] as const;
export const MAX_LEADS = 25;
/** How many leads are received at once. */
const LEAD_CONCURRENCY = 3;

const fields = z.object(Object.fromEntries(LEAD_FIELDS.map(f => [f.id, z.boolean().default(f.default)]))).strict();
const inputSchema = z.object({
  count: z.number().int().min(1).max(MAX_LEADS).default(1),
  fields: fields.default({}),
  /** A source from the organization's catalog; empty picks one at random. */
  source_id: z.string().trim().max(64).default(""),
  /** Exact values (the Signup Suite's "specific lead"): each one given replaces the made-up value, on every lead. */
  custom: z.object({
    name: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(40).optional(),
    email: z.string().trim().max(160).optional(),
    address: z.string().trim().max(240).optional(),
    note: z.string().trim().max(2000).optional()
  }).strict().default({}),
  request_id: z.string().uuid().optional()
}).strict();
export type LeadCustom = z.infer<typeof inputSchema>["custom"];

const FIRST = ["Avery", "Jordan", "Taylor", "Morgan", "Riley", "Casey", "Jamie", "Quinn", "Drew", "Skyler", "Parker", "Reese", "Rowan", "Emerson", "Hayden", "Logan", "Sam", "Alex", "Dana", "Kendall"];
const LAST = ["Morgan", "Rivera", "Chen", "Patel", "Nguyen", "Johnson", "Garcia", "Williams", "Brooks", "Foster", "Hughes", "Kim", "Lopez", "Murphy", "Bennett", "Coleman", "Reyes", "Sullivan", "Ward", "Price"];
/**
 * Street addresses in Cincinnati, where the demo companies work (development/demo-history), each checked against the
 * U.S. Census geocoder the server places projects with (projects/location.ts), so every lead gets a pin on the map.
 * Points on real streets, not people: no name or other detail goes with them.
 */
const ADDRESSES = [
  "1307 Harrison Ave, Cincinnati, OH 45214", "1321 Ludlow Ave, Cincinnati, OH 45217",
  "1572 Harrison Ave, Cincinnati, OH 45214", "1599 Linwood Ave, Cincinnati, OH 45219",
  "1660 North Bend Rd, Cincinnati, OH 45224", "1704 Harrison Ave, Cincinnati, OH 45214",
  "1844 Madison Rd, Cincinnati, OH 45206", "1967 Linwood Ave, Cincinnati, OH 45219",
  "2059 Daly Rd, Cincinnati, OH 45212", "2239 Reading Rd, Cincinnati, OH 45202",
  "2362 North Bend Rd, Cincinnati, OH 45239", "2443 Reading Rd, Cincinnati, OH 45202",
  "2480 Madison Rd, Cincinnati, OH 45208", "2539 Madison Rd, Cincinnati, OH 45208",
  "2687 Observatory Ave, Cincinnati, OH 45208", "2758 Glenway Ave, Cincinnati, OH 45204",
  "2828 Montana Ave, Cincinnati, OH 45211", "2900 Reading Rd, Cincinnati, OH 45206",
  "2911 Reading Rd, Cincinnati, OH 45206", "2971 Harrison Ave, Cincinnati, OH 45211",
  "3211 Colerain Ave, Cincinnati, OH 45225", "3331 Galbraith Rd, Cincinnati, OH 45236",
  "3358 Linwood Ave, Cincinnati, OH 45226", "3455 Paxton Ave, Cincinnati, OH 45208",
  "3536 Galbraith Rd, Cincinnati, OH 45236", "3573 Observatory Ave, Cincinnati, OH 45208",
  "3652 Reemelin Rd, Cincinnati, OH 45211", "3786 Clifton Ave, Cincinnati, OH 45220",
  "3842 Galbraith Rd, Cincinnati, OH 45236", "3868 Clifton Ave, Cincinnati, OH 45220",
  "3939 Montgomery Rd, Cincinnati, OH 45212", "3962 Paxton Ave, Cincinnati, OH 45209",
  "3995 Glenway Ave, Cincinnati, OH 45205", "4050 Erie Ave, Cincinnati, OH 45227",
  "4116 Montgomery Rd, Cincinnati, OH 45212", "4160 Galbraith Rd, Cincinnati, OH 45236",
  "4202 North Bend Rd, Cincinnati, OH 45211", "4234 Reemelin Rd, Cincinnati, OH 45211",
  "4290 North Bend Rd, Cincinnati, OH 45211", "4402 Montgomery Rd, Cincinnati, OH 45212",
  "4425 Harrison Ave, Cincinnati, OH 45211", "4477 Werk Rd, Cincinnati, OH 45248",
  "4552 Harrison Ave, Cincinnati, OH 45236", "4650 Galbraith Rd, Cincinnati, OH 45236",
  "4679 North Bend Rd, Cincinnati, OH 45211", "4782 Winton Rd, Cincinnati, OH 45232",
  "4883 Colerain Ave, Cincinnati, OH 45223", "4972 Reading Rd, Cincinnati, OH 45237",
  "5044 Winton Rd, Cincinnati, OH 45232", "5067 North Bend Rd, Cincinnati, OH 45211",
  "5068 Clifton Ave, Cincinnati, OH 45215", "5156 Glenway Ave, Cincinnati, OH 45238",
  "5389 Reemelin Rd, Cincinnati, OH 45211", "5429 Kenwood Rd, Cincinnati, OH 45227",
  "5487 Erie Ave, Cincinnati, OH 45227", "5501 Cheviot Rd, Cincinnati, OH 45247",
  "5507 Cheviot Rd, Cincinnati, OH 45247", "5514 Werk Rd, Cincinnati, OH 45248",
  "5560 Ridge Ave, Cincinnati, OH 45213", "5589 Madison Rd, Cincinnati, OH 45227",
  "5623 Erie Ave, Cincinnati, OH 45227", "5632 Werk Rd, Cincinnati, OH 45248",
  "5676 Kenwood Rd, Cincinnati, OH 45227", "5679 Madison Rd, Cincinnati, OH 45227",
  "5734 Galbraith Rd, Cincinnati, OH 45236", "5750 Clifton Ave, Cincinnati, OH 45215",
  "5764 Madison Rd, Cincinnati, OH 45227", "5774 Glenway Ave, Cincinnati, OH 45238"
];
const NOTES = ["Saw some shingles in the yard after the storm.", "Wants a quote for a full roof replacement.", "Leak over the kitchen when it rains hard.", "Asked about gutters and a new roof together.", "Neighbor had their roof done and recommended us.", "Insurance adjuster is coming next week."];
const AREA_CODES = [212, 312, 404, 415, 469, 503, 512, 602, 615, 617, 702, 720, 773, 801, 864, 919];
/** Without a source catalog, a source is one of these, as the real intake sources send them. */
const BUILT_IN_SOURCES: JsonObject[] = [
  { kind: "web_form", provider: "Web form", page_url: "https://example.com/roofing?utm_source=google&utm_medium=cpc&utm_campaign=spring_roofs" },
  { kind: "web_form", provider: "Facebook lead ad", page_url: "https://example.com/free-inspection?utm_source=facebook&utm_medium=paid_social" },
  { kind: "referral", provider: "Referral" },
  { kind: "aggregator", provider: "Angi" },
  { kind: "phone_call", provider: "Phone" },
  { kind: "email", provider: "Email" }
];
const KIND_BY_CHANNEL: Record<string, string> = { web: "web_form", paid: "web_form", phone: "phone_call", referral: "referral", canvass: "canvassing", event: "event", aggregator: "aggregator", email: "email", walk_in: "walk_in" };

/** The built-in sources offered by id when an organization has no source catalog. */
const builtInId = (index: number) => `builtin:${index}`;
const BUILT_IN_LABELS = ["Web form (Google ad)", "Facebook lead ad", "Referral", "Angi", "Phone", "Email"];

const pick = <T>(list: readonly T[]): T => list[randomInt(list.length)]!;
const digits = (n: number) => String(randomInt(10 ** n)).padStart(n, "0");

/** The sources the section offers: the organization's active catalog, by path. */
export async function syntheticLeadOptions(ctx: PlatformAuthContext) {
  await requireDevelopmentOrganization(ctx);
  const { readSourceCatalog, withPaths } = await import("../crm/sources.js");
  const sources = withPaths((await readSourceCatalog(ctx.orgId)).sources).filter(s => s.active)
    .map(s => ({ id: s.id, label: s.path_label || s.label, channel: s.channel }));
  // Without a catalog the made-up sources can be picked too.
  const builtIn = sources.length ? [] : BUILT_IN_SOURCES.map((_, index) => ({ id: builtInId(index), label: BUILT_IN_LABELS[index] || `Source ${index + 1}`, channel: "" }));
  return { fields: LEAD_FIELDS, max: MAX_LEADS, sources: [...sources, ...builtIn] };
}

/**
 * One made-up lead. Phones are 555-01xx (reserved for fiction) and emails @example.com, so nothing reaches a real
 * person even if a rule on lead.received calls, texts or emails it. `custom` values (typed in the Signup Suite) are used
 * as given: whoever types a real phone or email is choosing to let those rules reach it.
 */
export function syntheticLead(chosen: Record<string, boolean>, sources: { id: string; label: string; channel: string }[], sourceId = "", custom: LeadCustom = {}) {
  const typedName = custom.name?.split(/\s+/).filter(Boolean) ?? [];
  const first = typedName.length ? typedName[0]! : pick(FIRST), last = typedName.length ? typedName.slice(1).join(" ") : pick(LAST);
  const contact: JsonObject = {};
  if (chosen.name) Object.assign(contact, { name: custom.name || `${first} ${last}`, first_name: first, last_name: last });
  if (chosen.phone) contact.phone = custom.phone || `(${pick(AREA_CODES)}) 555-01${digits(2)}`;
  if (chosen.email) contact.email = custom.email || `${first}.${last || "lead"}.${digits(4)}@example.com`.toLowerCase().replace(/\s+/g, "");
  const address = chosen.address ? custom.address || pick(ADDRESSES) : "";
  let source: JsonObject = { kind: "manual_lead" };
  if (chosen.source) {
    const builtIn = sourceId.startsWith("builtin:") ? BUILT_IN_SOURCES[Number(sourceId.slice(8))] : undefined;
    const catalogOnly = sources.filter(s => !s.id.startsWith("builtin:"));
    const catalog = builtIn ? undefined : sourceId ? catalogOnly.find(s => s.id === sourceId) : catalogOnly.length ? pick(catalogOnly) : undefined;
    source = builtIn ? { ...builtIn, provider: BUILT_IN_LABELS[Number(sourceId.slice(8))] || builtIn.provider } : catalog ? { kind: KIND_BY_CHANNEL[catalog.channel] || "manual_lead", provider: catalog.label, source_id: catalog.id } : { ...pick(BUILT_IN_SOURCES) };
  }
  return { contact, address, summary: chosen.note ? custom.note || pick(NOTES) : "", source: { ...source, synthetic: true } };
}

export async function generateSyntheticLeads(ctx: PlatformAuthContext, raw: unknown) {
  await requireDevelopmentOrganization(ctx);
  if (!hasPermission(ctx, "manage_projects")) throw sandboxError(403, "permission_denied", "You need manage_projects access to add leads.");
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw sandboxError(400, "invalid_leads", `Choose 1 to ${MAX_LEADS} leads and on/off fields.`);
  const chosen = parsed.data.fields as Record<string, boolean>;
  if (!chosen.name && !chosen.phone && !chosen.email && !chosen.address && !chosen.note) throw sandboxError(400, "empty_lead", "Turn on at least a name, phone, email, address or note.");
  const branchId = String(ctx.branchId || "") || "default";
  (await import("../workforce/branch-guards.js")).assertBranchManageable(ctx, branchId);
  const { sources } = await syntheticLeadOptions(ctx);
  if (parsed.data.source_id && !sources.some(s => s.id === parsed.data.source_id)) throw sandboxError(400, "unknown_source", "Choose a source from this organization's catalog.");

  const { receiveLead } = await import("../leads/receive.js");
  const made: (JsonObject | null)[] = new Array(parsed.data.count).fill(null);
  let skipped = 0;
  // Each lead is its own project, contact and routing, so a few are received at once: a batch takes about as long as
  // one lead (starting the entry scope is most of it) instead of one after another. Listed in the order asked.
  let next = 0;
  const receiveOne = async (index: number) => {
    // A retry of the same request (request_id) names the same projects, so leads already made are not made twice.
    const projectId = parsed.data.request_id ? `project_synthetic_${createHash("sha256").update(`${ctx.orgId}:${parsed.data.request_id}:${index}`).digest("hex").slice(0, 32)}` : "";
    if (projectId && await readDocument(ctx.orgId, "projects", projectId).then(() => true, () => false)) { skipped++; return; }
    const lead = syntheticLead(chosen, sources, parsed.data.source_id, parsed.data.custom);
    const contacts = Object.keys(lead.contact).length ? [lead.contact] : [];
    const result = await receiveLead(ctx.orgId, {
      branch_id: branchId,
      ...(projectId ? { project_id: projectId } : {}),
      source: lead.source as never,
      contacts: contacts as never,
      address: lead.address,
      summary: lead.summary
    });
    const data = (result.project.data ?? {}) as JsonObject, source = (data.lead_source ?? {}) as JsonObject;
    // Where intake routing put it: a scope and its stage, or nothing yet (a new lead).
    const scope = (((data.work_projection ?? {}) as JsonObject).active_instances as JsonObject[] | undefined)?.[0];
    made[index] = {
      project_id: result.project.id, title: data.title ?? "", name: lead.contact.name ?? "", phone: lead.contact.phone ?? "", email: lead.contact.email ?? "",
      address: lead.address, source: String(source.source_path || source.provider || ""), matched: result.matched_contact_ids.length > 0,
      new_lead: ((data.lifecycle ?? {}) as JsonObject).new_lead === true, routed: scope ? [scope.title, scope.stage_title].map(v => String(v ?? "")).filter(Boolean).join(" › ") : ""
    };
  };
  await Promise.all(Array.from({ length: Math.min(LEAD_CONCURRENCY, parsed.data.count) }, async () => {
    while (next < parsed.data.count) await receiveOne(next++);
  }));
  const leads = made.filter((lead): lead is JsonObject => !!lead);
  return { organization_id: ctx.orgId, created: leads.length, skipped, leads };
}
