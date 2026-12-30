import type { JsonObject } from "../platform/storage.js";
import { readBranchModule, saveBranchModule } from "../platform/storage.js";
import { PlatformError } from "../platform/errors.js";
import { addToPresetViews, installPresetViews, renamePresetViews, replacePresetDefaults, type PresetView, type ViewDefinition } from "./views.js";
import { VIEW_KINDS } from "./kinds/index.js";
import { readSourceCatalog, saveSourceCatalog } from "./sources.js";
import { DEFAULT_FUNNEL, FUNNEL_MODULE, saveFunnel } from "./funnel.js";
import { RESCISSION_MODULE, saveRescission } from "./rescission.js";

// CRM presets (docs/architecture/crm.md, "Presets"). Every organization gets the base
// views. A setup applies an industry pack (sources, funnel, cancellation rules, views and
// the industry sales scopes) and a team-size tier (which CRM features are on). Applying
// only adds: nothing an organization already set is replaced, and a preset view someone
// deleted stays deleted.

const any = (field: string, value: unknown[]) => ({ field, operator: "in", value });
const all = (...rules: JsonObject[]) => ({ match: "all", rules });

/** Project tiles show each project's cover photo, its stage and where it is, and no line of text (GP-700). */
const PROJECT_TILES = { image: "cover" as const, pills: ["stage_id", "phase"], text: "" };

// Every preset view lists the layouts it is worth looking at in (GP-735), the first the one it opens on; a view drawn in
// one has no layout switch. Lists people work through are the list alone; leads have no map here (My Projects does).
const PIPELINE_DESCRIPTION = "Every open lead, stage by stage, and where they go next.";

/** The views every organization starts with. Pinned ones show in everyone's rail. */
export const BASE_VIEWS: PresetView[] = [
  { key: "new_leads", name: "New leads", collection: "opportunities", pinned: true, definition: {
    filter: all(any("state", ["new_lead"])), layout: "list", layouts: ["list"], sort: [{ key: "created_at", dir: "desc" }], columns: ["contact_name", "contact_phone", "source_id", "created_at", "age_days"],
    icon: "fa-bolt", description: "Leads nobody has started a scope on yet." } },
  { key: "pipeline", name: "Pipeline", collection: "opportunities", pinned: true, definition: {
    filter: all(any("state", ["new_lead", "open"])), layout: "pipeline", layouts: ["pipeline"], group_by: "stage_id", sort: [{ key: "created_at", dir: "desc" }],
    icon: "fa-table-columns", description: PIPELINE_DESCRIPTION } },
  // The pipeline widget over the whole view (GP-717): every open lead and new lead, stage by stage, and where they go next.
  { key: "lead_pipeline", name: "Lead pipeline", collection: "opportunities", pinned: true, definition: {
    filter: all(any("state", ["new_lead", "open"])), layout: "pipeline", layouts: ["pipeline"], group_by: "stage_id", sort: [{ key: "created_at", dir: "desc" }],
    icon: "fa-diagram-next", description: "Every lead in the pipeline, stage by stage, and where they go next." } },
  { key: "follow_ups_due", name: "To-dos due", collection: "follow_ups", pinned: true, definition: {
    filter: all({ field: "due_at", operator: "before", value: "now+1d" }), layout: "list", layouts: ["list"], sort: [{ key: "due_at", dir: "asc" }],
    icon: "fa-phone-volume", description: "Calls and to-dos due today or overdue." } },
  { key: "upcoming_appointments", name: "Upcoming appointments", collection: "appointments", pinned: true, definition: {
    filter: all({ field: "upcoming", operator: "equals", value: true }), layout: "calendar", layouts: ["calendar", "list"], sort: [{ key: "start_at", dir: "asc" }],
    icon: "fa-calendar-check", description: "Booked appointments from now on." } },
  { key: "unconfirmed_soon", name: "Unconfirmed in the next 2 days", collection: "appointments", definition: {
    filter: all({ field: "start_at", operator: "after", value: "now" }, { field: "start_at", operator: "before", value: "now+2d" }, any("confirmation", ["pending"])),
    layout: "list", layouts: ["list"], sort: [{ key: "start_at", dir: "asc" }], icon: "fa-circle-question", description: "Appointments soon that the customer has not confirmed." } },
  { key: "stale_leads", name: "Gone quiet", collection: "opportunities", definition: {
    filter: all(any("state", ["open"]), { match: "any", rules: [{ field: "last_touch_at", operator: "before", value: "now-14d" }, { field: "last_touch_at", operator: "is_missing" }] }),
    layout: "list", layouts: ["list"], sort: [{ key: "last_touch_at", dir: "asc" }], icon: "fa-hourglass-end", description: "Open leads nobody has reached in two weeks." } },
  { key: "won_recently", name: "Won in the last 30 days", collection: "opportunities", definition: {
    filter: all(any("state", ["won"]), { field: "won_at", operator: "after", value: "now-30d" }), layout: "list", layouts: ["list"], sort: [{ key: "won_at", dir: "desc" }],
    columns: ["contact_name", "scope_template_id", "value_cents", "source_id", "won_at"], icon: "fa-trophy" } },
  { key: "lost_recently", name: "Lost in the last 30 days", collection: "opportunities", definition: {
    filter: all(any("state", ["lost"]), { field: "lost_at", operator: "after", value: "now-30d" }), layout: "list", layouts: ["list"], group_by: "lost_reason", sort: [{ key: "lost_at", dir: "desc" }],
    icon: "fa-circle-xmark", description: "Grouped by why they were lost." } },
  { key: "all_contacts", name: "All contacts", collection: "contacts", definition: { layout: "list", layouts: ["list", "tiles"], sort: [{ key: "last_activity_at", dir: "desc" }], icon: "fa-address-book" } },
  { key: "customers", name: "Customers", collection: "contacts", definition: {
    filter: all({ field: "customer", operator: "equals", value: true }), layout: "list", layouts: ["list", "tiles"], sort: [{ key: "last_activity_at", dir: "desc" }], icon: "fa-user-check" } },
  { key: "referral_partners", name: "Who sent you leads", collection: "contacts", definition: {
    filter: all({ field: "leads_referred", operator: "greater_or_equal", value: 1 }), layout: "list", layouts: ["list"], sort: [{ key: "leads_referred", dir: "desc" }],
    columns: ["name", "phone", "leads_referred", "value_won_cents", "last_activity_at"], icon: "fa-handshake", description: "Everyone who has sent you a lead." } },
  // The views that work like the My Projects and My Contacts apps, with their icons (GP-715): My Projects opens on the
  // full-screen map and switches to the board by stage, tiles and the list; My Contacts opens on
  // tiles and switches to the list (GP-734).
  { key: "my_projects", name: "My Projects", collection: "projects", pinned: true, definition: {
    layout: "map", layouts: ["map", "board", "tiles", "list"], group_by: "stage_id", sort: [{ key: "created_at", dir: "desc" }], tiles: PROJECT_TILES,
    icon: "fa-briefcase", description: "Every project on the map, by stage, as tiles and as a list." } },
  { key: "my_contacts", name: "My Contacts", collection: "contacts", pinned: true, definition: {
    layout: "tiles", layouts: ["tiles", "list"], sort: [{ key: "name", dir: "asc" }],
    icon: "fa-address-book", description: "Every contact as tiles and as a list." } },
  // The assistant as a view (GP-770). Last, so nobody's CRM opens on another view than before.
  { key: "assistant", name: "Assistant", collection: "assistant", pinned: true, definition: {
    layout: "assistant", layouts: ["assistant"], icon: "fa-wand-magic-sparkles" } }
];

/** What the Feed was, as three views (GP-776, crm/kinds), each starting as its kind says. Not installed until they are finished. */
export const KIND_VIEWS: PresetView[] = [
  { key: "photos", name: "Photos", collection: "photos", definition: { ...VIEW_KINDS.photos.start, icon: VIEW_KINDS.photos.icon } },
  { key: "activity", name: "Activity", collection: "activity", definition: { ...VIEW_KINDS.activity.start, icon: VIEW_KINDS.activity.icon } },
  { key: "team", name: "Team", collection: "team", definition: { ...VIEW_KINDS.team.start, icon: VIEW_KINDS.team.icon } }
];

/**
 * Base views no longer installed (GP-720): every project on a map, by stage and as tiles, and every contact as a list
 * and as tiles (GP-700), each one layout (GP-715). My Projects and My Contacts do all of it with a layout switch. An
 * organization that already has them keeps them (deleting one is a person's choice, and a deleted preset stays
 * deleted); RENAMED_BASE_VIEWS and ADDED_TO_BASE_VIEWS still reach those copies.
 */
export const RETIRED_BASE_VIEWS: PresetView[] = [
  { key: "projects_map", name: "Project map", collection: "projects", pinned: true, definition: {
    layout: "map", layouts: ["map"], group_by: "stage_id", sort: [{ key: "created_at", dir: "desc" }],
    icon: "fa-map-location-dot", description: "Every project on the map, with the list by stage beside it." } },
  { key: "project_stages", name: "Project stages", collection: "projects", pinned: true, definition: {
    layout: "board", layouts: ["board"], group_by: "stage_id", sort: [{ key: "created_at", dir: "desc" }],
    icon: "fa-table-columns", description: "Every project by stage. Drag a card to move it." } },
  { key: "project_tiles", name: "Project tiles", collection: "projects", pinned: true, definition: {
    layout: "tiles", layouts: ["tiles"], sort: [{ key: "created_at", dir: "desc" }], tiles: PROJECT_TILES, icon: "fa-grip", description: "Every project as a tile." } },
  { key: "contact_list", name: "Contact list", collection: "contacts", pinned: true, definition: {
    layout: "list", layouts: ["list"], sort: [{ key: "name", dir: "asc" }], icon: "fa-address-book", description: "Every contact." } },
  { key: "contact_tiles", name: "Contact tiles", collection: "contacts", pinned: true, definition: {
    layout: "tiles", layouts: ["tiles"], sort: [{ key: "name", dir: "asc" }], icon: "fa-id-card", description: "Every contact as a tile." } }
];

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

/**
 * The roofing Dashboard (GP-716): open leads as an overview with the pipeline board, the week's calendar of what is
 * scheduled for them and a row of the basic numbers. Pinned before every other view, so it is everyone's first (default)
 * view in a roofing company until they move or hide it. It is the overview only, so it has no layout switch (GP-730).
 */
export const DASHBOARD_VIEW: PresetView = { key: "dashboard", name: "Dashboard", collection: "opportunities", pinned: true, position: -1, definition: {
  filter: all(any("state", ["new_lead", "open"])), layout: "overview", layouts: ["overview"], group_by: "stage_id", sort: [{ key: "created_at", dir: "desc" }],
  overview: { widgets: [
    { id: "w1", kind: "pipeline", style: "board", span: 12 },
    { id: "w2", kind: "schedule", style: "timeline", span: 12 },
    { id: "w3", kind: "summary", style: "stats", span: 12, options: { stats: ["rows", "value", "new", "won"] } }
  ] },
  assistant_open: true,
  icon: "fa-gauge-high", description: "Your pipeline, this week's calendar and the numbers that matter, in one place." } };

export const PACK_VIEWS: Record<string, PresetView[]> = {
  roofing: [
    DASHBOARD_VIEW,
    { key: "roofing_claims_open", name: "Open claims", collection: "opportunities", definition: {
      filter: all(any("state", ["open"]), any("cf.claim.status", ["filed", "adjuster_scheduled", "supplement"])), layout: "list", layouts: ["list", "board"], group_by: "cf.claim.status", sort: [{ key: "created_at", dir: "asc" }],
      icon: "fa-file-contract", description: "Insurance sales waiting on the carrier." } }
  ],
  in_home: [
    { key: "in_home_in_window", name: "In the cancellation window", collection: "opportunities", definition: {
      filter: all({ field: "rescission_until", operator: "after", value: "now" }), layout: "list", layouts: ["list"], sort: [{ key: "rescission_until", dir: "asc" }], columns: ["contact_name", "value_cents", "won_at", "rescission_until"],
      icon: "fa-hourglass-half", description: "Sold, and the customer can still cancel." } }
  ],
  appointments: [
    { key: "appointments_rebook", name: "Due to rebook", collection: "contacts", definition: {
      filter: all({ field: "customer", operator: "equals", value: true }, { field: "next_appointment_at", operator: "is_missing" }, { field: "last_activity_at", operator: "before", value: "now-42d" }),
      layout: "list", layouts: ["list"], sort: [{ key: "last_activity_at", dir: "asc" }], icon: "fa-rotate", description: "Clients with nothing booked who have not been in for six weeks." } }
  ]
};

// ---- Referral partners: a board of contacts by a contact choice field (docs/architecture/crm-overview.md) ----

/** The contact tag (its id) partners carry; a default tag in contact settings (contacts/contracts.ts). */
export const PARTNER_TAG = "referral_partner";
export const PARTNER_FIELD = "partner_stage";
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
export const PARTNER_VIEW: PresetView = { key: "referral_partner_board", name: "Referral partners", collection: "contacts", pinned: true, definition: {
  filter: all({ field: "tags", operator: "contains", value: PARTNER_TAG }), group_by: `cf.${PARTNER_FIELD}`, layout: "overview", layouts: ["overview", "board", "list"],
  sort: [{ key: "leads_referred", dir: "desc" }], columns: ["name", "phone", `cf.${PARTNER_FIELD}`, "leads_referred", "value_won_cents", "last_activity_at"],
  icon: "fa-handshake", description: "Realtors and other partners tagged Referral Partner, by partner stage." } };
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
 * it, as an overview) and its contact automations. Only adds: the field and rules go in once, when the organization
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
  added.views = await installPresetViews(orgId, [PARTNER_VIEW]);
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

/** Base views whose default name changed after organizations had them (GP-700: "Projects map" is "Project map"). */
export const RENAMED_BASE_VIEWS = [{ key: "projects_map", from: "Projects map", to: "Project map" }, { key: "follow_ups_due", from: "Follow-ups due", to: "To-dos due" }];
/** Settings added to preset views after organizations had them (GP-700: Project tiles' tile setting; GP-732: the Dashboard opens the assistant; GP-715, GP-730 and GP-735: the layouts each offers). */
export const ADDED_TO_BASE_VIEWS: { key: string; definition: Partial<ViewDefinition>; when?: Record<string, unknown> }[] = [
  { key: "dashboard", definition: { assistant_open: true } },
  { key: "project_tiles", definition: { tiles: PROJECT_TILES } },
  // Every preset view, pack and partner ones included, offers the layouts it ships with. A view someone left on another
  // layout keeps it, with its collection's usual ones; an organization without the view is not given one.
  ...[...BASE_VIEWS, ...RETIRED_BASE_VIEWS, ...Object.values(PACK_VIEWS).flat(), PARTNER_VIEW]
    .map(({ key, definition }) => ({ key, definition: { layouts: definition.layouts! }, when: { layout: definition.layout! } }))
];
/** Base views whose defaults changed after organizations had them; only copies nobody has saved follow (GP-734: My Contacts opens on tiles; GP-735: Pipeline is the pipeline, not a board). */
export const REPLACED_BASE_DEFAULTS: { key: string; from: Partial<ViewDefinition>; to: Partial<ViewDefinition> }[] = [
  { key: "my_contacts", from: { layout: "list", layouts: ["list", "tiles"] }, to: { layout: "tiles", layouts: ["tiles", "list"], description: "Every contact as tiles and as a list." } },
  { key: "pipeline", from: { layout: "board", group_by: "stage_id" }, to: { layout: "pipeline", layouts: ["pipeline"], description: PIPELINE_DESCRIPTION } }
];
const baseInstalled = new Set<string>();
/** Installs the base views once per organization (cheap after the first call in a process). */
export async function ensureBaseViews(orgId: string) {
  if (baseInstalled.has(orgId)) return 0;
  const installed = await installPresetViews(orgId, BASE_VIEWS);
  await renamePresetViews(orgId, RENAMED_BASE_VIEWS);
  await replacePresetDefaults(orgId, REPLACED_BASE_DEFAULTS);
  await addToPresetViews(orgId, ADDED_TO_BASE_VIEWS);
  baseInstalled.add(orgId);
  return installed;
}

/** The preset key of a sales pipeline's own board view. */
export const pipelineViewKey = (templateId: string) => `pipeline_${templateId}`;
const PIPELINE_CHECK_MS = 60_000;
/** Pipeline boards sit after every base and pack view in the menu. */
const PIPELINE_VIEW_POSITION = 1000;
const pipelinesChecked = new Map<string, number>(), pipelineLayoutsAdded = new Set<string>();
/** One pipeline's own view: its cards to drag from stage to stage, and the pipeline they move through (GP-735). */
const PIPELINE_VIEW_LAYOUTS: ViewDefinition["layouts"] = ["board", "pipeline"];
/**
 * A board per sales pipeline (docs/architecture/crm.md, "A board per pipeline"). With one sales pipeline the base
 * Pipeline view is its board. With more than one, each pipeline gets its own board view named after it: open leads
 * in that pipeline, by stage. Only adds: a board someone renamed, changed or deleted is left as they left it, and
 * Pipeline stays. Looked at no more than once a minute per organization in a process (`force` for tests and for the
 * moment a pipeline is added).
 */
export async function ensurePipelineViews(orgId: string, options: { force?: boolean } = {}) {
  const last = pipelinesChecked.get(orgId) || 0;
  if (!options.force && Date.now() - last < PIPELINE_CHECK_MS) return 0;
  pipelinesChecked.set(orgId, Date.now());
  const { listScopeTemplates } = await import("../scopes/storage.js");
  const { isSalesTemplate } = await import("../scopes/categories.js");
  const sales = (await listScopeTemplates(orgId, "default")).filter(template => isSalesTemplate(template.definition));
  if (sales.length < 2) return 0;
  // Boards made before they listed their layouts, once per organization in a process.
  if (!pipelineLayoutsAdded.has(orgId)) {
    await addToPresetViews(orgId, sales.map(template => ({ key: pipelineViewKey(String(template.id)), definition: { layouts: PIPELINE_VIEW_LAYOUTS }, when: { layout: "board" } })));
    pipelineLayoutsAdded.add(orgId);
  }
  // After the base views (New leads first) whether they were installed before or after these boards.
  return installPresetViews(orgId, sales.map((template, index) => ({
    key: pipelineViewKey(String(template.id)), name: String(template.name || template.id).slice(0, 80), collection: "opportunities" as const, pinned: true,
    position: PIPELINE_VIEW_POSITION + index,
    definition: {
      filter: all(any("state", ["open"]), any("scope_template_id", [String(template.id)])), layout: "board", layouts: PIPELINE_VIEW_LAYOUTS, group_by: "stage_id", sort: [{ key: "created_at", dir: "desc" }],
      icon: "fa-table-columns"
    }
  })));
}

/**
 * Applies an industry pack: views, sources, funnel, cancellation rules and scopes the
 * organization does not have yet. With `capabilities`, also turns CRM features on or off for
 * the team size. Returns what it changed.
 */
export async function applyCrmPreset(orgId: string, input: { industry: IndustryPack; employees?: number; capabilities?: boolean; authorUserId?: string }) {
  const pack = input.industry;
  const added: JsonObject = { views: 0, sources: 0, funnel: false, rescission: false, scopes: [] as string[], capabilities: {} };
  added.views = Number(await installPresetViews(orgId, [...BASE_VIEWS, ...(PACK_VIEWS[pack] || [])]));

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
