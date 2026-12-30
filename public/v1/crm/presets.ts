import type { JsonObject } from "../platform/storage.js";
import { readBranchModule, saveBranchModule } from "../platform/storage.js";
import { PlatformError } from "../platform/errors.js";
import { syncDefaultViews } from "./defaults.js";
import { readSourceCatalog, saveSourceCatalog } from "./sources.js";
import { DEFAULT_FUNNEL, FUNNEL_MODULE, saveFunnel } from "./funnel.js";
import { RESCISSION_MODULE, saveRescission } from "./rescission.js";

// CRM presets (docs/architecture/crm.md, "Presets"). The views every company starts with are
// config library entries (crm/defaults.ts). A setup applies an industry pack (sources, funnel, cancellation rules, views and
// the industry sales scopes) and a team-size tier (which CRM features are on). Applying
// only adds: nothing an organization already set is replaced, and a preset view someone
// deleted stays deleted.

const any = (field: string, value: unknown[]) => ({ field, operator: "in", value });
const all = (...rules: JsonObject[]) => ({ match: "all", rules });

type SourceSeed = { id: string; label: string; channel: string; parent_id?: string; rules?: JsonObject };
const rule = (field: string, operator: string, value: unknown) => all({ field, operator, value });
const COMMON_SOURCES: SourceSeed[] = [
  { id: "website", label: "Website", channel: "web", rules: rule("lead_source.kind", "in", ["web_form", "live_chat"]) },
  { id: "google_ads", label: "Google Ads", channel: "paid", parent_id: "website", rules: { match: "any", rules: [{ field: "lead_source.utm_source", operator: "contains", value: "google" }, { field: "lead_source.gclid", operator: "is_present" }, { field: "lead_source.provider", operator: "equals", value: "google_ads" }] } },
  { id: "meta_ads", label: "Facebook and Instagram", channel: "paid", parent_id: "website", rules: { match: "any", rules: [{ field: "lead_source.utm_source", operator: "in", value: ["facebook", "fb", "instagram", "ig", "meta"] }, { field: "lead_source.fbclid", operator: "is_present" }] } },
  { id: "phone", label: "Phone call", channel: "phone", rules: rule("lead_source.kind", "in", ["missed_call", "call"]) },
  { id: "google_lsa", label: "Google LSA", channel: "paid", rules: rule("lead_source.provider", "equals", "google_lsa") },
  { id: "referral", label: "Referral", channel: "referral", rules: rule("lead_source.kind", "in", ["referral", "partner_referral"]) },
  { id: "repeat_customer", label: "Repeat customer", channel: "referral" }
];
const PACK_SOURCES: Record<string, SourceSeed[]> = {
  roofing: [
    { id: "canvassing", label: "Door knocking", channel: "canvass", rules: rule("lead_source.kind", "equals", "canvassing") },
    { id: "storm", label: "Storm response", channel: "canvass", parent_id: "canvassing" },
    { id: "lead_vendors", label: "Lead vendors", channel: "aggregator" },
    { id: "angi", label: "Angi", channel: "aggregator", parent_id: "lead_vendors", rules: rule("lead_source.provider", "contains", "angi") },
    { id: "homeadvisor", label: "HomeAdvisor", channel: "aggregator", parent_id: "lead_vendors", rules: rule("lead_source.provider", "contains", "homeadvisor") },
    { id: "yard_signs", label: "Yard signs", channel: "other" },
    { id: "insurance_agents", label: "Insurance agents", channel: "referral", parent_id: "referral" }
  ],
  in_home: [
    { id: "events", label: "Home shows and events", channel: "event" },
    { id: "canvassing", label: "Door knocking", channel: "canvass", rules: rule("lead_source.kind", "equals", "canvassing") },
    { id: "lead_vendors", label: "Lead vendors", channel: "aggregator" },
    { id: "direct_mail", label: "Direct mail", channel: "email" },
    { id: "tv_radio", label: "TV and radio", channel: "paid" }
  ],
  home_services: [
    { id: "lead_vendors", label: "Lead vendors", channel: "aggregator" },
    { id: "google_lsa", label: "Google local services", channel: "paid", parent_id: "lead_vendors" },
    { id: "yard_signs", label: "Yard signs and trucks", channel: "other" }
  ],
  appointments: [
    { id: "walk_in", label: "Walk-in", channel: "walk_in" },
    { id: "online_booking", label: "Online booking", channel: "web", parent_id: "website" },
    { id: "social", label: "Social media", channel: "paid" }
  ],
  general: []
};

const step = (id: string, label: string, term: string, when: JsonObject[], extra: JsonObject = {}) => ({ id, label, term, when, ...extra });
const nodeDone = (templateNodeId: string) => [
  { event: "work.node.completed", conditions: { "node.template_node_id": templateNodeId } },
  { event: "work.node.skipped", conditions: { "node.template_node_id": templateNodeId } }
];
const [LEAD, SET, SAT, WON] = DEFAULT_FUNNEL.milestones;
const PACK_FUNNELS: Record<string, JsonObject[] | null> = {
  roofing: [LEAD!, { ...SET!, label: "Inspection set" }, { ...SAT!, label: "Inspected" },
    step("contingency", "Contingency signed", "", [{ event: "work.node.completed", conditions: { "node.template_node_id": "sign_contingency" } }]),
    WON!, step("net", "Sale stands", "", nodeDone("rescission_window"))],
  in_home: [LEAD!, SET!, { ...SAT!, label: "Sat" }, { ...WON!, label: "Sold" }, step("net", "Net sale", "", nodeDone("rescission_window"))],
  home_services: null,
  appointments: [{ ...LEAD!, label: "New client" }, step("booked", "Booked", "", [{ event: "project.event_scheduled" }], { credit: "actor" }), step("visited", "Visited", "", [{ event: "project.event.completed" }], { credit: "assignee" })],
  general: null
};

const FEDERAL_RULE = { id: "federal_cooling_off", label: "Federal cooling-off rule", days: 3, count: "business", holidays: "us_federal", conditions: {}, note: "Sales made in the customer's home over $25 (16 CFR 429). Check your state's rules; some are longer, such as for older customers or insurance work." };
const PACK_RESCISSION: Record<string, JsonObject | null> = {
  roofing: { enabled: true, rules: [FEDERAL_RULE] },
  in_home: { enabled: true, rules: [FEDERAL_RULE] },
  home_services: null, appointments: null, general: null
};

// ---- Referral partners: a board of contacts by a contact choice field (docs/architecture/crm-overview.md) ----

/** The contact tag (its id) partners carry; a default tag in contact settings (contacts/contracts.ts). */
export const PARTNER_TAG = "referral_partner";
export const PARTNER_FIELD = "partner_stage";
/** The Referral partners board is a default view of this pack (config library, crm_view_default). */
export const PARTNER_PACK = "partners";
export const PARTNER_STAGES = [
  { value: "new_partner", label: "New partner", color: "#2563eb" },
  { value: "introduced", label: "Introduced", color: "#7c3aed" },
  { value: "referring", label: "Referring", color: "#16a34a" },
  { value: "top_partner", label: "Top partner", color: "#d97706" },
  { value: "dormant", label: "Dormant", color: "#667085" }
];
export const PARTNER_FIELD_DEFINITION: JsonObject = {
  entity: "contact", path: PARTNER_FIELD, key: PARTNER_FIELD, type: "select", label: "Partner stage", options: PARTNER_STAGES,
  required: false, enabled: true, location: "overview", order: 20,
  description: "Where a referral partner (a realtor, an insurance agent, a property manager) is in your relationship with them."
};
const stageIs = (value: string) => ({ match: "all", rules: [{ field: `contact.cf.${PARTNER_FIELD}`, operator: "equals", value }] });
/** Contact automations the preset adds (crm/contact-rules.ts shape); every one has a title and a description. */
export const PARTNER_RULES: JsonObject[] = [
  { id: "partner_new", title: "Start new referral partners", enabled: true,
    description: "When someone is tagged Referral Partner and has no partner stage yet, put them in New partner so they show on the Referral partners board, and ask the owner to welcome them.",
    trigger: { kind: "tagged", tag: PARTNER_TAG }, conditions: { match: "all", rules: [{ field: `contact.cf.${PARTNER_FIELD}`, operator: "is_missing" }] },
    actions: [{ kind: "field", field: `cf.${PARTNER_FIELD}`, value: "new_partner" }, { kind: "todo", title: "Welcome {{contact.name}} as a referral partner", message: "Call to introduce yourself and how referrals work.", role_ids: ["manager"], due_minutes: 1440 }] },
  { id: "partner_introduced", title: "Thank a partner for an introduction", enabled: true,
    description: "When a partner moves to Introduced, make a to-do to thank them within two days.",
    trigger: { kind: "updated", field: `cf.${PARTNER_FIELD}` }, conditions: stageIs("introduced"),
    actions: [{ kind: "todo", title: "Thank {{contact.name}} for the introduction", message: "A call, a card or a small gift.", role_ids: ["manager"], due_minutes: 2880 }] },
  { id: "partner_dormant", title: "Reconnect with a dormant partner", enabled: true,
    description: "When a partner moves to Dormant, make a to-do to check in with them.",
    trigger: { kind: "updated", field: `cf.${PARTNER_FIELD}` }, conditions: stageIs("dormant"),
    actions: [{ kind: "todo", title: "Reconnect with {{contact.name}}", message: "It has been a while: ask how business is and what they need.", role_ids: ["manager"], due_minutes: 0 }] }
];

/**
 * The referral partners preset: the Partner stage contact field, the Referral partners board (a contacts view grouped by
 * it, as a board) and its contact automations. Only adds: the field and rules go in once, when the organization
 * has no Partner stage field yet (a rule someone deleted later stays deleted), and the view by its preset key.
 */
export async function installReferralPartners(orgId: string, authorUserId: string) {
  const added = { field: false, rules: 0, views: 0 };
  for (let attempt = 0; ; attempt++) {
    const module = await readBranchModule(orgId, "default", "custom_fields").catch(error => { if (error instanceof PlatformError && error.statusCode === 404) return null; throw error; });
    const data = (module?.data || {}) as JsonObject, fields = Array.isArray(data.fields) ? (data.fields as JsonObject[]) : [];
    const retired = Array.isArray(data.retired_fields) ? (data.retired_fields as JsonObject[]) : [];
    if ([...fields, ...retired].some(f => String(f.path || f.key) === PARTNER_FIELD && String(f.entity || "project") === "contact")) break;
    try {
      await saveBranchModule(orgId, "default", "custom_fields", { data: { ...data, fields: [...fields, PARTNER_FIELD_DEFINITION] }, metadata: (module?.metadata || {}) as JsonObject, expected_revision: Number(module?.revision || 0) }, { replace: true });
      added.field = true;
      break;
    } catch (error) { if (!(error instanceof PlatformError) || error.code !== "revision_conflict" || attempt >= 2) throw error; }
  }
  // The tag is a default in contact settings; an organization that removed it gets it back, since the board needs it.
  const { contactSettings, saveContactSettings } = await import("../contacts/service.js");
  const settings = await contactSettings(orgId);
  const tags = (Array.isArray(settings.tags) ? settings.tags : []) as JsonObject[];
  if (!tags.some(tag => String(tag.id) === PARTNER_TAG)) await saveContactSettings(orgId, { ...settings, tags: [...tags, { id: PARTNER_TAG, label: "Referral Partner", enabled: true }] });
  if (added.field) {
    const { readContactRules, saveContactRules } = await import("./contact-rules.js");
    const current = await readContactRules(orgId);
    const missing = PARTNER_RULES.filter(rule => !current.rules.some(existing => existing.id === rule.id));
    if (missing.length) { await saveContactRules(orgId, { ...current, rules: [...current.rules, ...missing] }, authorUserId); added.rules = missing.length; }
  }
  await syncDefaultViews(orgId);
  added.views = (await syncDefaultViews(orgId, { pack: PARTNER_PACK })).added;
  return added;
}

export const INDUSTRY_PACKS = {
  roofing: { label: "Roofing and exteriors", scopes: ["insurance_roof_sale"], description: "Inspections, insurance claims and contingency agreements, canvassing and storm leads, a cancellation window." },
  in_home: { label: "In-home sales", scopes: ["in_home_sale"], description: "Set, sit and sell at the table, with a cancellation window before production." },
  home_services: { label: "Home services and repair", scopes: [], description: "Fast response, same-day visits and repeat customers." },
  appointments: { label: "Appointment businesses", scopes: [], description: "Clients who book visits, such as salons, clinics and studios. Booked and visited, and who is due back." },
  general: { label: "Something else", scopes: [], description: "The base CRM: leads, to-dos, appointments and sources." }
} as const;
export type IndustryPack = keyof typeof INDUSTRY_PACKS;
export const isIndustryPack = (value: unknown): value is IndustryPack => typeof value === "string" && value in INDUSTRY_PACKS;

/**
 * Which CRM features a team of this size starts with. A one-person shop sees a list, its
 * appointments and its follow-ups; worklists, the funnel and spend arrive as the team grows.
 * Every value is an ordinary capability the company can change later.
 */
export function sizeTier(employees: number) {
  const n = Number.isFinite(employees) && employees > 0 ? Math.floor(employees) : 1;
  const tier = n <= 2 ? "solo" : n <= 10 ? "small" : n <= 50 ? "mid" : n <= 250 ? "large" : "enterprise";
  const at = (min: "solo" | "small" | "mid" | "large") => ["solo", "small", "mid", "large", "enterprise"].indexOf(tier) >= ["solo", "small", "mid", "large"].indexOf(min);
  return {
    tier,
    capabilities: {
      "crm.views": true,
      "crm.sources": true,
      "crm.worklists": at("small"),
      "crm.funnel": at("small"),
      "crm.call_lists": at("small"),
      "crm.source_spend": at("mid")
    } as Record<string, boolean>
  };
}

async function hasModule(orgId: string, moduleId: string) {
  try { await readBranchModule(orgId, "default", moduleId); return true; }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return false; throw error; }
}

/**
 * Applies an industry pack: views, sources, funnel, cancellation rules and scopes the
 * organization does not have yet. With `capabilities`, also turns CRM features on or off for
 * the team size. Returns what it changed.
 */
export async function applyCrmPreset(orgId: string, input: { industry: IndustryPack; employees?: number; capabilities?: boolean; authorUserId?: string }) {
  const pack = input.industry;
  const added: JsonObject = { views: 0, sources: 0, funnel: false, rescission: false, scopes: [] as string[], capabilities: {} };
  await syncDefaultViews(orgId);
  added.views = (await syncDefaultViews(orgId, { pack })).added;

  const catalog = await readSourceCatalog(orgId);
  if (!catalog.sources.length) {
    const seeds = [...COMMON_SOURCES, ...(PACK_SOURCES[pack] || [])];
    const ids = new Set(seeds.map(s => s.id));
    const sources = seeds.filter((s, i) => seeds.findIndex(x => x.id === s.id) === i).map((s, position) => ({ id: s.id, label: s.label, channel: s.channel, parent_id: s.parent_id && ids.has(s.parent_id) ? s.parent_id : "", rules: s.rules || {}, active: true, position }));
    await saveSourceCatalog(orgId, { sources });
    added.sources = sources.length;
  }
  const funnel = PACK_FUNNELS[pack];
  if (funnel && !(await hasModule(orgId, FUNNEL_MODULE))) { await saveFunnel(orgId, { milestones: funnel }); added.funnel = true; }
  const rescission = PACK_RESCISSION[pack];
  if (rescission && !(await hasModule(orgId, RESCISSION_MODULE))) { await saveRescission(orgId, rescission); added.rescission = true; }

  // The pack's scopes are scope library entries (scopes/library.ts), copied once.
  const { scopeLibraryEntry } = await import("../scopes/library.js");
  const { installLibraryScopeTemplate, readScopeTemplate } = await import("../scopes/storage.js");
  for (const id of INDUSTRY_PACKS[pack].scopes) {
    if (!scopeLibraryEntry(id)) continue;
    const exists = await readScopeTemplate(orgId, "default", id).then(() => true, (error) => { if (error instanceof PlatformError && error.statusCode === 404) return false; throw error; });
    if (exists) continue;
    await installLibraryScopeTemplate(orgId, "default", id);
    (added.scopes as string[]).push(id);
  }

  // Roofing and exteriors work through realtors, insurance agents and property managers: their board.
  if (pack === "roofing") added.referral_partners = await installReferralPartners(orgId, input.authorUserId || "");

  // Features follow the team size only when the person setting up asked for it.
  if (input.capabilities === true) {
    const { saveCapabilityValues } = await import("../platform/capabilities.js");
    const wanted: Record<string, boolean> = { ...sizeTier(Number(input.employees || 1)).capabilities, ...(PACK_RESCISSION[pack] ? { "crm.rescission": true } : {}) };
    await saveCapabilityValues(orgId, wanted);
    added.capabilities = wanted;
  }
  return added;
}
