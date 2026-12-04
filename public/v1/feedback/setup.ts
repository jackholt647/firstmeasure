import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../platform/publication/actions.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { forbidden } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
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
 */
export const FEEDBACK_TIMING_RULES = {
  project_completed: "platform_feedback_after_completion",
  final_payment: "platform_feedback_after_final_payment",
  crew_completed: "platform_feedback_after_crew_closeout"
} as const;
export type FeedbackTiming = keyof typeof FEEDBACK_TIMING_RULES | "manual" | "workflow";
const TIMINGS = ["project_completed", "final_payment", "crew_completed", "manual", "workflow"] as const;
const ruleTiming = new Map<string, FeedbackTiming>(Object.entries(FEEDBACK_TIMING_RULES).map(([timing, id]) => [id, timing as FeedbackTiming]));

/** The timing the organization's rules give, else the stored manual/workflow choice. */
export async function readFeedbackTiming(orgId: string, branchId = "default", stored = "") {
  const { rules } = await readAutomationRules(orgId, cleanText(branchId) || "default").catch(() => ({ rules: [] as Array<Record<string, unknown>> }));
  const on = rules.find((rule) => ruleTiming.has(cleanText(rule.id)) && rule.enabled !== false);
  if (on) return ruleTiming.get(cleanText(on.id))!;
  return cleanText(stored) === "manual" ? "manual" : "workflow";
}

/**
 * Switches the chosen timing's rule on and the other feedback timings off. A rule left as its default (off) is not
 * stored; one switched on is stored as the organization's copy of the default. Nothing else in the rules changes.
 */
export async function saveFeedbackTiming(orgId: string, branchId: string, timing: string, options: { authorUserId?: string } = {}) {
  const chosen = cleanText(timing) as FeedbackTiming;
  const branch = cleanText(branchId) || "default";
  if ((await readFeedbackTiming(orgId, branch, chosen)) === chosen) return chosen;
  const current = await readAutomationRules(orgId, branch);
  const want = FEEDBACK_TIMING_RULES[chosen as keyof typeof FEEDBACK_TIMING_RULES] || "";
  const rules = current.rules.map((rule) => ruleTiming.has(cleanText(rule.id)) ? { ...rule, enabled: cleanText(rule.id) === want } : rule);
  await saveAutomationRules(orgId, branch, { expected_revision: current.revision, rules }, options);
  return readFeedbackTiming(orgId, branch, chosen);
}

/** The feedback settings with `delivery.trigger` as the organization's rules have it. */
export async function readFeedbackSettingsWithTiming(orgId: string, branchId: string) {
  const result = await readFeedbackSettings(orgId, branchId);
  const delivery = asObject(result.settings.delivery);
  const settings: JsonObject = { ...result.settings, delivery: { ...delivery, trigger: await readFeedbackTiming(orgId, branchId, cleanText(delivery.trigger)) } };
  return { ...result, settings };
}

/** Saves the feedback settings and, when they name a timing, the organization rules that carry it out. */
export async function writeFeedbackSettingsWithTiming(orgId: string, branchId: string, input: Record<string, unknown>, options: { authorUserId?: string } = {}) {
  const trigger = cleanText(asObject(input.delivery).trigger);
  await writeFeedbackSettings(orgId, branchId, input);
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
  timing: z.enum(TIMINGS),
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
      read: async (ctx) => { const value = await readFeedbackSetup(ctx.organizationId, ctx.branchId || "default"); return { value, revision: String(value.revision) }; } }
  } });
  registerAction({ id: "feedback.setup.apply", version: "1", domain: "feedback", implementation: backendImplementationDigest(),
    description: "Finish the feedback setup: when a feedback request goes out (switches on the organization rule for that timing and off the others; manual or workflow switches them all off), the channels it goes by (sms, email, portal), and whether customers who rate high are offered a public review, with the review link.",
    inputSchema: json(applyInputSchema) as Record<string, unknown>, outputSchema: { type: "object" },
    effect: "write", idempotency: "required", executionKinds: ["api", "agent", "module"],
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["apps.feedback"] },
    validateInput: (value) => { applyInputSchema.parse(value); },
    execute: (ctx, _target, value) => applyFeedbackSetup(ctx.organizationId, ctx.branchId || "default", value, person(ctx).userId) });
}
