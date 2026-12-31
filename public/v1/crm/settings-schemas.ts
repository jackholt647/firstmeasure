import { z } from "zod";

// What the Views settings accept (docs/architecture/crm.md, "Views settings"): shared by the routes, the published
// actions and the writers. Nothing else is imported here, so shared bootstrap can read it.

export const CHANNELS = ["web", "phone", "referral", "canvass", "event", "aggregator", "paid", "email", "walk_in", "other"] as const;
/** How an owner is picked from people. none: the lead stays without an owner. */
export const ROUTING_METHODS = ["rotation", "weighted", "balanced", "none"] as const;

const people = z.array(z.string().trim().min(1).max(160)).max(500);
const tell = z.object({ role_ids: people.default([]), user_ids: people.default([]) }).strict();
const clause = z.object({ id: z.string().max(200).optional(), field: z.string().trim().min(1).max(200), operator: z.string().trim().min(1).max(40), value: z.unknown().optional() }).strict();
const owners = { user_ids: people.default([]), method: z.enum(ROUTING_METHODS).default("rotation"), weights: z.record(z.number().min(0).max(100)).default({}) };
const place = { entry: z.enum(["scope", "unscoped"]).default("scope"), template_id: z.string().trim().max(200).default(""), stage_id: z.string().trim().max(200).default("") };
const route = z.object({
  id: z.string().trim().min(1).max(200), on: z.boolean().default(true), title: z.string().trim().max(160).default(""), description: z.string().trim().max(600).default(""),
  match: z.enum(["all", "any"]).default("all"), when: z.array(clause).max(20).default([]), ...place, ...owners,
  /** null: whom Everyone else tells. */
  tell: tell.nullable().default(null), call: z.boolean().nullable().optional()
}).strict();
export type LeadRoute = z.infer<typeof route>;
const everyone = z.object({ ...place, ...owners, tell: tell.nullable().optional(), call: z.boolean().nullable().optional() }).strict();
const limits = z.object({
  max_open_leads: z.number().int().min(0).max(10000), reassign_after_minutes: z.number().int().min(0).max(10080), reassign_limit: z.number().int().min(0).max(20),
  fallback_user_ids: people.max(50), notify: z.boolean(), max_open_opportunities: z.number().int().min(0).max(1000), manual_template_id: z.string().trim().max(200),
  unknown_numbers: z.enum(["new_lead", "log"]), known_contacts: z.enum(["new_lead", "log"])
}).partial().strict();
const score = z.object({ enabled: z.boolean(), rules: z.array(z.object({ id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), label: z.string().trim().max(120).default(""), conditions: z.object({}).passthrough().default({}), points: z.number().int().min(-1000).max(1000) }).strict()).max(40) }).partial().strict();
/** Any part may be left out and stays as it is. `routes` is the whole list, in order. */
export const leadRoutesInput = z.object({
  revision: z.string().max(80).optional(), routes: z.array(route).max(100).optional(), everyone: everyone.partial().optional(), limits: limits.optional(), score: score.optional(),
  custom: z.object({ routing_source: z.string().max(64000), scoring_source: z.string().max(64000) }).partial().strict().optional()
}).strict();
export type LeadRoutesInput = z.infer<typeof leadRoutesInput>;

/** One row by itself: what an assistant changes when it is asked to "send Google leads in Austin to Maria". */
export const leadRouteInput = z.object({
  id: z.string().trim().max(200).optional().describe("The row to change; leave out to add one."),
  source_ids: z.array(z.string().trim().min(1).max(64)).max(100).optional().describe("Lead sources, by id. A source's own campaigns are included."),
  cities: z.array(z.string().trim().min(1).max(120)).max(50).optional(), states: z.array(z.string().trim().length(2)).max(60).optional().describe("Two-letter states."),
  when: z.array(clause).max(20).optional().describe("Every condition of the row, in place of source_ids, cities and states."),
  user_ids: people.optional().describe("Who gets them; an empty list means the same people as everyone else."),
  method: z.enum(ROUTING_METHODS).optional().describe("How they share: rotation (taking turns), weighted (by share), balanced (fewest open leads), none (nobody)."), weights: z.record(z.number().min(0).max(100)).optional(),
  entry: z.enum(["scope", "unscoped"]).optional(), template_id: z.string().trim().max(200).optional().describe("The pipeline the leads start in; everyone else's when left out."), stage_id: z.string().trim().max(200).optional(),
  tell: tell.nullable().optional(), call: z.boolean().optional().describe("Queue a first call."), title: z.string().trim().max(160).optional(), description: z.string().trim().max(600).optional().describe("What the row is for, in plain words."),
  on: z.boolean().optional(), position: z.number().int().min(0).max(100).optional().describe("Its place in the list, from 0. The first row that matches wins."), remove: z.boolean().optional()
}).strict();


export const sourceInput = z.object({
  id: z.string().trim().max(64).optional().describe("The source to change; leave out to add one."),
  label: z.string().trim().min(1).max(120).optional(), parent_id: z.string().trim().max(64).optional().describe("The source it is inside of; empty for the top."),
  channel: z.enum(CHANNELS).optional(), rules: z.object({}).passthrough().optional().describe("What an arriving lead must match: { match: all|any, rules: [{ field: lead_source.utm_source, operator: equals, value: google }] }."),
  active: z.boolean().optional().describe("Off: new leads are no longer matched to it; what it has stays."), before: z.string().trim().max(64).nullable().optional().describe("Placed before this source; null for last.")
}).strict();

/** Money put into a source over a period. */
export const spendInput = z.object({
  id: z.string().trim().max(80).optional().describe("The entry to change; leave out to add one."), source_id: z.string().trim().min(1).max(64),
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), amount_cents: z.number().int().min(0).max(1_000_000_000_00), note: z.string().trim().max(500).optional()
}).strict();

/** The cancellation windows, in order. */
export const windowsInput = z.object({
  revision: z.number().int().min(0).optional(), enabled: z.boolean().default(true),
  rules: z.array(z.object({
    id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), label: z.string().trim().min(1).max(120), days: z.number().int().min(0).max(60),
    count: z.enum(["calendar", "business", "weekdays"]).default("business").describe("calendar: every day; business: every day but Sunday; weekdays: Monday to Friday."), holidays: z.enum(["us_federal", "none"]).default("us_federal"),
    conditions: z.object({}).passthrough().default({}).describe("When it applies: { match: all, rules: [{ field: address.state | contact.age | lead_source.kind, operator, value }] }. Empty: always."), note: z.string().trim().max(500).default("")
  }).strict()).max(50)
}).strict();
