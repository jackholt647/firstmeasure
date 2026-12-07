import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../platform/publication/actions.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import type { JsonObject } from "../platform/storage.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { readAutomationRules, saveAutomationRules } from "../work/rules.js";
import { asArray, asObject, cleanText, readFeedbackSettings, writeFeedbackSettings } from "./storage.js";

/**
 * When a feedback request goes out, and the feedback setup (GP-517, docs/architecture/guided-experiences.md,
 * "Feedback setup").
 *
 * Timing is organization rules, not a setting: each automatic timing is a default organization rule
 * (`automation_rule_default` entries in the config library, off by default) that runs `feedback.requestReview.v1` on
 * its event. Choosing a timing switches its rule on for the organization and the others off; the feedback settings'
 * `delivery.trigger` is read back from the rules, and keeps only "manual" or "workflow" (a scope's own automation
 * asks) when no rule is on. The engine has no feedback code of its own.
 *
 * A timing none of those fit ("on the 2nd of every month", "three days after the job is done") is a **schedule**: the
 * organization's own rule `feedback_scheduled_requests`, a cron that runs `feedback.requestFinished.v1`, which asks
 * every customer whose work finished (or final payment came in, or crew closed out) within a window of days and who
 * was not asked yet. The agentic feedback setup sets it from the person's words (feedback/assistant.ts).
 */
export const FEEDBACK_TIMING_RULES = {
  project_completed: "platform_feedback_after_completion",
  final_payment: "platform_feedback_after_final_payment",
  crew_completed: "platform_feedback_after_crew_closeout"
} as const;
export const FEEDBACK_SCHEDULE_RULE = "feedback_scheduled_requests";
export type FeedbackTiming = keyof typeof FEEDBACK_TIMING_RULES | "manual" | "workflow" | "schedule";
const TIMINGS = ["project_completed", "final_payment", "crew_completed", "manual", "workflow"] as const;
const ruleTiming = new Map<string, FeedbackTiming>(Object.entries(FEEDBACK_TIMING_RULES).map(([timing, id]) => [id, timing as FeedbackTiming]));

/** A schedule's shape (feedback.requestFinished.v1's input plus when it runs, in the organization's own words and time). */
export const feedbackScheduleSchema = z.object({
  every: z.enum(["day", "week", "month"]),
  day_of_month: z.number().int().min(1).max(28).optional(),
  weekday: z.number().int().min(0).max(6).optional(),
  hour: z.number().int().min(0).max(23).default(10),
  after: z.enum(["work_finished", "final_payment", "crew_closeout"]).default("work_finished"),
  min_days: z.number().int().min(0).max(90).default(0),
  max_days: z.number().int().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(300)
}).strict();
export type FeedbackSchedule = z.infer<typeof feedbackScheduleSchema>;

/** The timing the organization's rules give, else the stored manual/workflow choice. */
export async function readFeedbackTiming(orgId: string, branchId = "default", stored = "") {
  const { rules } = await readAutomationRules(orgId, cleanText(branchId) || "default").catch(() => ({ rules: [] as Array<Record<string, unknown>> }));
  if (rules.some((rule) => cleanText(rule.id) === FEEDBACK_SCHEDULE_RULE && rule.enabled !== false)) return "schedule" as FeedbackTiming;
  const on = rules.find((rule) => ruleTiming.has(cleanText(rule.id)) && rule.enabled !== false);
  if (on) return ruleTiming.get(cleanText(on.id))!;
  return (cleanText(stored) === "manual" ? "manual" : "workflow") as FeedbackTiming;
}

/** The organization's feedback schedule, when it has one switched on: its words, and what it runs. */
export async function readFeedbackSchedule(orgId: string, branchId = "default") {
  const { rules } = await readAutomationRules(orgId, cleanText(branchId) || "default").catch(() => ({ rules: [] as Array<Record<string, unknown>> }));
  const rule = rules.find((entry) => cleanText(entry.id) === FEEDBACK_SCHEDULE_RULE && entry.enabled !== false);
  if (!rule) return null;
  const input = asObject(rule.input);
  return { description: cleanText(rule.explainer || rule.title), cron: cleanText(asObject(rule.schedule).cron), after: cleanText(input.after) || "work_finished",
    min_days: Number(input.min_days) || 0, max_days: Number(input.max_days) || 0 };
}

/**
 * Switches the chosen timing's rule on and the other feedback timings (and a schedule) off. A rule left as its default
 * (off) is not stored; one switched on is stored as the organization's copy of the default. Nothing else in the rules
 * changes. "schedule" keeps the schedule as it is (Settings › Feedback saving back what it read).
 */
export async function saveFeedbackTiming(orgId: string, branchId: string, timing: string, options: { authorUserId?: string } = {}) {
  const chosen = cleanText(timing) as FeedbackTiming;
  const branch = cleanText(branchId) || "default";
  if (chosen === "schedule" || (await readFeedbackTiming(orgId, branch, chosen)) === chosen) return readFeedbackTiming(orgId, branch, chosen);
  const current = await readAutomationRules(orgId, branch);
  const want = FEEDBACK_TIMING_RULES[chosen as keyof typeof FEEDBACK_TIMING_RULES] || "";
  // A limit to some kinds of work goes with the timing: the rule switched on takes the one that was on's.
  const previous = current.rules.find((rule) => ruleTiming.has(cleanText(rule.id)) && rule.enabled !== false && cleanText(rule.id) !== want);
  const carried = previous ? feedbackRuleLimit(previous) : null;
  const carry = !!carried && (carried.template_ids.length > 0 || carried.category_ids.length > 0);
  const rules = current.rules.filter((rule) => cleanText(rule.id) !== FEEDBACK_SCHEDULE_RULE)
    .map((rule) => !ruleTiming.has(cleanText(rule.id)) ? rule
      : cleanText(rule.id) === want ? { ...rule, enabled: true, ...(carry ? { conditions: withFeedbackRuleLimit(rule, chosen, carried) } : {}) }
      : { ...rule, enabled: false });
  await saveAutomationRules(orgId, branch, { expected_revision: current.revision, rules }, options);
  return readFeedbackTiming(orgId, branch, chosen);
}

/**
 * Which kinds of work a timing's rule asks for. By default every project; a limit is one more member of the rule's
 * conditions, in the one condition contract (work/conditions.ts): a group that matches when the work is one of the
 * named scope templates or carries one of the named scope categories. Work finishing reads the scope that finished
 * (`plan`); the final payment and the crew closeout read the project's scopes (its work projection's flat lists).
 */
export type FeedbackRuleLimit = { template_ids: string[]; category_ids: string[] };
const LIMIT_FIELDS = {
  plan: { template: "plan.template_id", category: "plan.metadata.scope_category_ids" },
  project: { template: "project.work_projection.template_ids", category: "project.work_projection.category_ids" }
} as const;
const ALL_LIMIT_FIELDS = new Set<string>(Object.values(LIMIT_FIELDS).flatMap((entry) => [entry.template, entry.category]));
const limitFieldsFor = (timing: string) => timing === "project_completed" ? LIMIT_FIELDS.plan : LIMIT_FIELDS.project;
const conditionMembers = (conditions: unknown): unknown[] => {
  const value = asObject(conditions);
  if (Array.isArray(value.rules) && cleanText(value.match).toLowerCase() !== "any") return value.rules;
  if (Array.isArray(value.conditions) && cleanText(value.match).toLowerCase() !== "any") return value.conditions;
  return Object.keys(value).length ? [value] : [];
};
const isLimitMember = (member: unknown) => {
  const rules = asArray(asObject(member).rules);
  return rules.length > 0 && rules.every((rule) => ALL_LIMIT_FIELDS.has(cleanText(asObject(rule).field)));
};
const listOf = (value: unknown) => [...new Set((Array.isArray(value) ? value : [value]).map(cleanText).filter(Boolean))];

/** A rule's limit (empty lists: every project) and the rest of its conditions. */
export function feedbackRuleLimit(rule: Record<string, unknown>): FeedbackRuleLimit {
  const limit: FeedbackRuleLimit = { template_ids: [], category_ids: [] };
  for (const member of conditionMembers(rule.conditions).filter(isLimitMember)) {
    for (const entry of asArray(asObject(member).rules).map(asObject)) {
      const field = cleanText(entry.field);
      if (field.endsWith("template_id") || field.endsWith("template_ids")) limit.template_ids.push(...listOf(entry.value));
      else limit.category_ids.push(...listOf(entry.value));
    }
  }
  return { template_ids: [...new Set(limit.template_ids)], category_ids: [...new Set(limit.category_ids)] };
}

/** The rule's conditions with this limit in place of any it had (no limit: the conditions it had without one). */
export function withFeedbackRuleLimit(rule: Record<string, unknown>, timing: string, limit: FeedbackRuleLimit | null) {
  const base = conditionMembers(rule.conditions).filter((member) => !isLimitMember(member));
  const fields = limitFieldsFor(timing);
  const parts = [
    ...(limit?.template_ids.length ? [{ field: fields.template, operator: "in", value: limit.template_ids }] : []),
    ...(limit?.category_ids.length ? [{ field: fields.category, operator: "contains", value: limit.category_ids }] : [])
  ];
  const members = [...base, ...(parts.length ? [{ match: "any", rules: parts }] : [])];
  return members.length ? { match: "all", rules: members } : {};
}

/** The organization's kinds of work a limit can name: its scope templates (not sales or intake) and their categories. */
export async function feedbackKindsOfWork(orgId: string, branchId = "default") {
  const [{ listScopeTemplates }, { readScopeCategories, templateCategoryIds, SALES_CATEGORY, INTAKE_CATEGORY }] = await Promise.all([import("../scopes/storage.js"), import("../scopes/categories.js")]);
  const templates = (await listScopeTemplates(orgId, cleanText(branchId) || "default").catch(() => [] as JsonObject[]))
    .map((template) => ({ id: cleanText(template.id), name: cleanText(template.name) || cleanText(template.id), category_ids: templateCategoryIds(template.definition) }))
    .filter((template) => template.id && !template.category_ids.some((id) => id === SALES_CATEGORY || id === INTAKE_CATEGORY));
  const used = new Set(templates.flatMap((template) => template.category_ids));
  const categories = (await readScopeCategories(orgId).catch(() => ({ categories: [] as Array<{ id: string; label: string; enabled: boolean }> }))).categories
    .filter((category) => category.enabled && used.has(category.id)).map((category) => ({ id: category.id, label: category.label }));
  return { templates, categories };
}

/**
 * Each timing's rule as the Delivery tab and the agent describe it: whether it is on, its event, the condition it
 * carries besides its limit (the final payment's), which kinds of work it asks for, and the organization's kinds of
 * work. An organization still on the crew closeout timing (no longer offered) reads it too.
 */
export async function readFeedbackTimingRules(orgId: string, branchId = "default") {
  const branch = cleanText(branchId) || "default";
  const [{ rules }, kinds] = await Promise.all([
    readAutomationRules(orgId, branch).catch(() => ({ rules: [] as Array<Record<string, unknown>> })),
    feedbackKindsOfWork(orgId, branch)
  ]);
  const timings = Object.fromEntries((Object.entries(FEEDBACK_TIMING_RULES) as [keyof typeof FEEDBACK_TIMING_RULES, string][]).map(([timing, id]) => {
    const rule = rules.find((entry) => cleanText(entry.id) === id) || {};
    const limit = feedbackRuleLimit(rule);
    return [timing, {
      rule_id: id, enabled: rule.enabled === true, title: cleanText(rule.title), event: cleanText(rule.event),
      final_payment_only: timing === "final_payment", limit,
      applies_to: limit.template_ids.length || limit.category_ids.length ? "limited" : "all"
    }];
  }));
  return { timings, kinds_of_work: kinds, schedule: await readFeedbackSchedule(orgId, branch) };
}

/**
 * Limits a timing's rule to some kinds of work (scope templates and/or scope categories), or back to every project
 * with an empty limit. Unknown ids are refused. The rule's on/off and its other conditions stay as they are.
 */
export async function saveFeedbackRuleLimit(orgId: string, branchId: string, timing: string, input: Partial<FeedbackRuleLimit>, options: { authorUserId?: string } = {}) {
  const key = cleanText(timing) as keyof typeof FEEDBACK_TIMING_RULES;
  const id = FEEDBACK_TIMING_RULES[key];
  if (!id) throw badRequest("feedback_timing_unknown", "Only an automatic timing (when work is completed, after the final payment) can be limited to some kinds of work.");
  const branch = cleanText(branchId) || "default";
  const limit: FeedbackRuleLimit = { template_ids: listOf(input.template_ids ?? []), category_ids: listOf(input.category_ids ?? []) };
  if (limit.template_ids.length || limit.category_ids.length) {
    const kinds = await feedbackKindsOfWork(orgId, branch);
    const unknown = [...limit.template_ids.filter((entry) => !kinds.templates.some((template) => template.id === entry)),
      ...limit.category_ids.filter((entry) => !kinds.categories.some((category) => category.id === entry))];
    if (unknown.length) throw badRequest("feedback_kind_of_work_unknown", `These are not kinds of work this company has: ${unknown.join(", ")}.`, { unknown });
  }
  const current = await readAutomationRules(orgId, branch);
  const rules = current.rules.map((rule) => cleanText(rule.id) === id ? { ...rule, conditions: withFeedbackRuleLimit(rule, key, limit) } : rule);
  await saveAutomationRules(orgId, branch, { expected_revision: current.revision, rules }, options);
  return (await readFeedbackTimingRules(orgId, branch)).timings[key]!;
}

/** The cron for a schedule, in the server's clock (the scheduler reads cron there), from the organization's hour. */
async function scheduleCron(orgId: string, branchId: string, schedule: FeedbackSchedule) {
  const { resolveOrganizationTimezone, systemTimezone, zonedParts } = await import("../platform/timezone.js");
  const zone = await resolveOrganizationTimezone(orgId, branchId).catch(() => "UTC");
  const now = new Date();
  const there = zonedParts(now, zone), here = zonedParts(now, systemTimezone());
  // Whole hours between the organization's clock and the server's (a half-hour zone is rounded).
  const shift = Math.round(((here.hour * 60 + here.minute) - (there.hour * 60 + there.minute) + (here.day !== there.day ? (Date.UTC(here.year, here.month - 1, here.day) > Date.UTC(there.year, there.month - 1, there.day) ? 1440 : -1440) : 0)) / 60);
  const hour = ((schedule.hour + shift) % 24 + 24) % 24;
  if (schedule.every === "day") return `0 ${hour} * * *`;
  if (schedule.every === "week") return `0 ${hour} * * ${schedule.weekday ?? 1}`;
  return `0 ${hour} ${schedule.day_of_month ?? 1} * *`;
}

/**
 * Sets a schedule: the organization's own rule that runs feedback.requestFinished.v1 on a cron, with the other feedback
 * timings switched off. The window defaults to everything since the last run (a day, a week, a month) plus a little.
 */
export async function saveFeedbackSchedule(orgId: string, branchId: string, input: unknown, options: { authorUserId?: string } = {}) {
  const schedule = feedbackScheduleSchema.parse(input);
  const branch = cleanText(branchId) || "default";
  const span = schedule.every === "day" ? 1 : schedule.every === "week" ? 7 : 31;
  const maxDays = Math.max(schedule.min_days + 1, schedule.max_days ?? schedule.min_days + span + 3);
  const rule = {
    id: FEEDBACK_SCHEDULE_RULE, enabled: true, title: "Ask for feedback on a schedule", explainer: schedule.description,
    customer_visible: true, schedule: { cron: await scheduleCron(orgId, branch, schedule) },
    automation: "feedback.requestFinished.v1",
    input: { after: schedule.after, min_days: schedule.min_days, max_days: maxDays }
  };
  const current = await readAutomationRules(orgId, branch);
  const rules = [...current.rules.filter((entry) => cleanText(entry.id) !== FEEDBACK_SCHEDULE_RULE)
    .map((entry) => ruleTiming.has(cleanText(entry.id)) ? { ...entry, enabled: false } : entry), rule];
  await saveAutomationRules(orgId, branch, { expected_revision: current.revision, rules }, options);
  return readFeedbackSchedule(orgId, branch);
}

/** In plain words, when requests go out (the agent's and the summary widget's line). */
export async function describeFeedbackTiming(orgId: string, branchId = "default", stored = "") {
  const timing = await readFeedbackTiming(orgId, branchId, stored);
  if (timing === "schedule") return { timing, label: (await readFeedbackSchedule(orgId, branchId))?.description || "On a schedule" };
  const labels: Record<string, string> = { project_completed: "When the job is done", final_payment: "After the final payment", crew_completed: "When the crew closes out", manual: "Only when someone asks from a project", workflow: "When a project's workflow asks" };
  return { timing, label: labels[timing] || timing };
}

/**
 * The channels this organization can send a feedback request by: a text needs its Text Messages switch (`comms.sms`),
 * an email its Email switch (`comms.email`), the portal card the Customer Portal (`platform.customer_portal`). The
 * settings show only these, a save cannot switch another on, and a request never goes out by one that is off.
 */
export const FEEDBACK_CHANNEL_CAPABILITIES = { sms: "comms.sms", email: "comms.email", portal: "platform.customer_portal" } as const;
export type FeedbackChannel = keyof typeof FEEDBACK_CHANNEL_CAPABILITIES;
export async function availableFeedbackChannels(orgId: string): Promise<Record<FeedbackChannel, boolean>> {
  const entries = await Promise.all((Object.entries(FEEDBACK_CHANNEL_CAPABILITIES) as [FeedbackChannel, string][])
    .map(async ([channel, capability]) => [channel, await isCapabilityEnabled(orgId, capability).catch(() => false)] as const));
  return Object.fromEntries(entries) as Record<FeedbackChannel, boolean>;
}
/** A channel as the settings hold it: text and email are on unless switched off, the portal only when switched on. */
const channelOn = (channels: JsonObject, key: FeedbackChannel) => key === "portal" ? channels[key] === true : channels[key] !== false;
function refuseUnavailable(channels: FeedbackChannel[], available: Record<FeedbackChannel, boolean>) {
  const off = channels.filter((key) => !available[key]);
  if (off.length) throw badRequest("feedback_channel_unavailable", `This organization cannot send feedback requests by ${off.join(", ")}: switch it on for the organization first.`, { channels: off });
}

/** The feedback settings with `delivery.trigger` as the organization's rules have it, and the channels it can use. */
export async function readFeedbackSettingsWithTiming(orgId: string, branchId: string) {
  const result = await readFeedbackSettings(orgId, branchId);
  const delivery = asObject(result.settings.delivery);
  const settings: JsonObject = { ...result.settings, delivery: { ...delivery, trigger: await readFeedbackTiming(orgId, branchId, cleanText(delivery.trigger)) } };
  return { ...result, settings, available_channels: await availableFeedbackChannels(orgId), timing_rules: await readFeedbackTimingRules(orgId, branchId) };
}

/**
 * Saves the feedback settings and, when they name a timing, the organization rules that carry it out. A save that
 * switches on a channel the organization does not have is refused; one already on stays as it is stored (it does not
 * send while its switch is off, and is back when the switch is).
 */
export async function writeFeedbackSettingsWithTiming(orgId: string, branchId: string, input: Record<string, unknown>, options: { authorUserId?: string } = {}) {
  if (input.channels !== undefined) {
    const stored = asObject((await readFeedbackSettings(orgId, branchId)).settings.channels), next = asObject(input.channels);
    const turnedOn = (Object.keys(FEEDBACK_CHANNEL_CAPABILITIES) as FeedbackChannel[]).filter((key) => channelOn(next, key) && !channelOn(stored, key));
    if (turnedOn.length) refuseUnavailable(turnedOn, await availableFeedbackChannels(orgId));
  }
  const trigger = cleanText(asObject(input.delivery).trigger);
  // A schedule is not a stored setting: what is stored stays as it was.
  const delivery = trigger === "schedule" ? { ...asObject(input.delivery), trigger: "workflow" } : asObject(input.delivery);
  await writeFeedbackSettings(orgId, branchId, { ...input, delivery });
  if (trigger) await saveFeedbackTiming(orgId, branchId, trigger, options);
  return readFeedbackSettingsWithTiming(orgId, branchId);
}

// ── The setup ───────────────────────────────────────────────────────────
const CHANNELS = ["sms", "email", "portal"] as const;
const applyInputSchema = z.object({
  timing: z.enum(TIMINGS),
  channels: z.array(z.enum(CHANNELS)).min(1).max(3),
  // Public reviews: offered to customers who rate high (`threshold`), or never (all feedback stays private).
  reviews: z.enum(["threshold", "never"]),
  review_url: z.string().trim().max(1000).optional().default(""),
  review_threshold: z.coerce.number().int().min(1).max(10).optional()
}).passthrough();

const statusSchema = z.object({
  answered: z.object({ applied: z.boolean() }).strict(),
  timing: z.enum([...TIMINGS, "schedule"]),
  channels: z.array(z.enum(CHANNELS)),
  reviews: z.enum(["threshold", "always", "never"]),
  review_url: z.string(),
  review_threshold: z.number().int(),
  revision: z.number().int()
}).strict();

/** What the setup shows: the current timing, channels and public review link, and whether feedback was set up. */
export async function readFeedbackSetup(orgId: string, branchId = "default") {
  const { settings, revision } = await readFeedbackSettingsWithTiming(orgId, branchId);
  const channels = asObject(settings.channels), review = asObject(settings.review);
  const destination = asArray(review.destinations).map(asObject).find((entry) => entry.enabled !== false && cleanText(entry.url));
  return {
    answered: { applied: revision > 0 },
    timing: cleanText(asObject(settings.delivery).trigger) as FeedbackTiming,
    channels: CHANNELS.filter((key) => channels[key] === true),
    reviews: (cleanText(review.mode) || "threshold") as "threshold" | "always" | "never",
    review_url: cleanText(destination?.url),
    review_threshold: Number(review.threshold) || 4,
    revision
  };
}

function isUrl(value: string) {
  try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:"; } catch { return false; }
}

/** Finishes the setup: the timing (as organization rules), the channels, and where happy customers leave a review. */
export async function applyFeedbackSetup(orgId: string, branchId: string, input: unknown, authorUserId: string) {
  const parsed = applyInputSchema.parse(input);
  refuseUnavailable(parsed.channels, await availableFeedbackChannels(orgId));
  const { settings, revision } = await readFeedbackSettings(orgId, branchId);
  const review = asObject(settings.review);
  const destinations = asArray(review.destinations).map(asObject);
  const url = cleanText(parsed.review_url);
  // A link given here is the first review destination (a Google review link unless it says otherwise); the rest stay.
  const nextDestinations = parsed.reviews === "threshold" && isUrl(url)
    ? (destinations.length
      ? destinations.map((entry, index) => index === 0 ? { ...entry, url, enabled: true } : entry)
      : [{ id: "google", label: "Google", url, icon: "fab fa-google", enabled: true }])
    : destinations;
  await writeFeedbackSettingsWithTiming(orgId, branchId, {
    ...settings,
    enabled: true,
    delivery: { ...asObject(settings.delivery), trigger: parsed.timing },
    channels: Object.fromEntries(CHANNELS.map((key) => [key, parsed.channels.includes(key)])),
    review: { ...review, mode: parsed.reviews, ...(parsed.review_threshold ? { threshold: parsed.review_threshold } : {}), destinations: nextDestinations },
    ...(revision ? { expected_revision: revision } : {}),
    source: "feedback_setup"
  }, { authorUserId });
  return readFeedbackSetup(orgId, branchId);
}

/** Everything the Feedback settings hold, with when requests go out in plain words: the agent's and the summary's view. */
export async function readFeedbackOverview(orgId: string, branchId = "default") {
  const { settings, revision } = await readFeedbackSettings(orgId, branchId);
  const when = await describeFeedbackTiming(orgId, branchId, cleanText(asObject(settings.delivery).trigger));
  const channels = asObject(settings.channels);
  const { timings, kinds_of_work } = await readFeedbackTimingRules(orgId, branchId);
  const rule = (timings as Record<string, unknown>)[when.timing] || null;
  return {
    enabled: settings.enabled !== false,
    timing: when.timing, timing_label: when.label, schedule: await readFeedbackSchedule(orgId, branchId),
    timing_rule: rule, kinds_of_work,
    channels: CHANNELS.filter((key) => channels[key] === true),
    messages: asObject(settings.messages), survey: asObject(settings.survey), review: asObject(settings.review),
    set_up: revision > 0, revision
  };
}

const destinationInputSchema = z.object({
  url: z.string().trim().url().max(1000),
  label: z.string().trim().max(60).optional(),
  // First in the list: the one shown first to a happy customer.
  primary: z.boolean().optional()
}).strict();
/** Adds a review page (or updates the one on the same site) and makes sure happy customers are offered it. */
export async function saveReviewDestination(orgId: string, branchId: string, input: unknown, auth: PlatformAuthContext) {
  const parsed = destinationInputSchema.parse(input);
  const { reviewSiteOf, reviewSiteLabel } = await import("./review-search.js");
  const site = reviewSiteOf(parsed.url);
  const label = cleanText(parsed.label) || reviewSiteLabel(site) || "Review us";
  const icons: Record<string, string> = { google: "fab fa-google", facebook: "fab fa-facebook", yelp: "fab fa-yelp", bbb: "fas fa-shield-halved" };
  const { settings, revision } = await readFeedbackSettings(orgId, branchId);
  const review = asObject(settings.review);
  const destinations = asArray(review.destinations).map(asObject);
  const same = (entry: JsonObject) => cleanText(entry.url) === parsed.url || (!!site && (cleanText(entry.id) === site || reviewSiteOf(cleanText(entry.url)) === site));
  const existing = destinations.find(same);
  const entry = { ...(existing || {}), id: cleanText(existing?.id) || site || `destination_${destinations.length + 1}`, label, url: parsed.url, icon: icons[site] || cleanText(existing?.icon) || "fas fa-star", enabled: true };
  const rest = destinations.filter((other) => !same(other));
  const next = parsed.primary === false ? [...rest, entry] : [entry, ...rest];
  await writeFeedbackSettings(orgId, branchId, { ...settings, review: { ...review, mode: cleanText(review.mode) === "never" ? "threshold" : review.mode, destinations: next.slice(0, 8) },
    ...(revision ? { expected_revision: revision } : {}), source: "feedback_setup" });
  await markFeedbackSetupDone(auth);
  return readFeedbackOverview(orgId, branchId);
}

/**
 * The guided feedback setup is done once the agentic one saved something, so its trigger stops asking which setup to run
 * (GP-324; the documents setup does the same).
 */
export async function markFeedbackSetupDone(auth: PlatformAuthContext) {
  try { await (await import("../guided-experiences/service.js")).markGuidedCompleted(auth, "feedback.setup", { via: "agentic" }); }
  catch (error) { console.warn("[feedback-setup] the guided setup could not be marked done", error instanceof Error ? error.message : error); }
}

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
const readAccess: AccessPolicy = { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["apps.feedback"], systemKinds: ["agent"] };
const person = (ctx: PublicationContext) => { if (!ctx.auth) throw forbidden("feedback_setup_person", "The feedback setup is answered by a person."); return ctx.auth; };

let registered = false;
export function registerFeedbackSetupPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "feedback-setup", version: "1", apps: ["feedback"], exports: {
    status: { description: "The feedback setup's answers as they stand: when a request goes out (an organization rule: project_completed, final_payment or crew_completed; else manual or workflow), the channels it goes by, whether happy customers are offered a public review and the review link, and whether feedback has been set up.",
      schema: json(statusSchema), schemaVersion: "1", access: readAccess,
      read: async (ctx) => { const value = await readFeedbackSetup(ctx.organizationId, ctx.branchId || "default"); return { value, revision: String(value.revision) }; } },
    settings: { description: "Everything in Feedback settings: whether it is on, when requests go out (timing and its words, a schedule when there is one), the channels, every message (text, email subject and body, portal card), the survey (question, scale, comment prompts, thank-you) and public reviews (who is offered one: threshold, always or never; the minimum rating; the review pages).",
      schema: { type: "object", additionalProperties: true }, schemaVersion: "1", access: readAccess,
      read: async (ctx) => { const value = await readFeedbackOverview(ctx.organizationId, ctx.branchId || "default"); return { value, revision: String(value.revision) }; } },
    review_profiles: { description: "The company's public review pages found by searching its name and address (its Google Business profile, and Yelp, Facebook, BBB and similar), for the person to pick from; the latest search the agent ran, else a new one. needs_details when the company's name or address is not known.",
      schema: { type: "object", additionalProperties: true }, schemaVersion: "1", access: readAccess,
      read: async (ctx) => {
        const { findReviewProfiles, latestReviewSearch } = await import("./review-search.js");
        const value = await latestReviewSearch(ctx.organizationId, ctx.branchId || "default") || await findReviewProfiles(ctx.organizationId, { branchId: ctx.branchId || "default" });
        return { value, revision: value.searched_at };
      } }
  } });
  registerAction({ id: "feedback.review_destination.save", version: "1", domain: "feedback", implementation: backendImplementationDigest(),
    description: "Add a public review page customers who rate high are sent to (a Google review link, a Yelp or Facebook page...), or update the one on the same site. First in the list unless primary is false. Switches public reviews on when they were off.",
    inputSchema: json(destinationInputSchema) as Record<string, unknown>, outputSchema: { type: "object" },
    effect: "write", idempotency: "required", executionKinds: ["api", "agent", "module"],
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["apps.feedback"] },
    validateInput: (value) => { destinationInputSchema.parse(value); },
    execute: (ctx, _target, value) => saveReviewDestination(ctx.organizationId, ctx.branchId || "default", value, person(ctx)) });
  registerAction({ id: "feedback.setup.apply", version: "1", domain: "feedback", implementation: backendImplementationDigest(),
    description: "Finish the feedback setup: when a feedback request goes out (switches on the organization rule for that timing and off the others; manual or workflow switches them all off), the channels it goes by (sms, email, portal), and whether customers who rate high are offered a public review, with the review link.",
    inputSchema: json(applyInputSchema) as Record<string, unknown>, outputSchema: { type: "object" },
    effect: "write", idempotency: "required", executionKinds: ["api", "agent", "module"],
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["apps.feedback"] },
    validateInput: (value) => { applyInputSchema.parse(value); },
    execute: (ctx, _target, value) => applyFeedbackSetup(ctx.organizationId, ctx.branchId || "default", value, person(ctx).userId) });
}
