import { z } from "zod";
import type { LibraryKind } from "../contracts.js";
import { capabilityValuesErrors, capabilityValueSchema, CAPABILITY_KEY } from "./capability_values.js";
import { SANDBOX_CONFIGURATION_KIND } from "./sandbox_configuration.js";
import { companyProfile, TRADES } from "../../signup-suite/company-profiles.js";

/**
 * A Signup Suite preset (docs/architecture/signup-journey.md, "Signup Suite"): a saved starting point at one layer of
 * the signup funnel, so a test organization can be launched there.
 *   - `incoming`: what we knew before signup (sources and loosely typed variables), launched into the signup workflow;
 *   - `signup`: also what came out of signup (its variables and the flags it set), launched as a new organization;
 *   - `configured`: also how the app was set up (setups finished with their selections, synthetic data, published
 *     setup actions), launched as a set-up organization.
 * `based_on` names an earlier preset whose data this one starts from; this entry's own fields are laid over it.
 * Variables are never checked against declarations: undeclared ones are kept and shown as such.
 */
export const SIGNUP_SUITE_PRESET_KIND = "signup_suite_preset";
export const SUITE_LAYERS = ["incoming", "signup", "configured"] as const;
export type SuiteLayer = (typeof SUITE_LAYERS)[number];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const json: z.ZodType<Json> = z.lazy(() => z.union([z.null(), z.boolean(), z.number().finite(), z.string().max(4000), z.array(json).max(200), z.record(json)]));
const variableKey = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,119}$/, "Variable keys are lower case letters, digits, _, . or -.");
const variables = z.record(variableKey, json).default({});
const SETTING_PATH = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;
/** Settings a preset sets through its own fields, or never (an organization's money). */
const NOT_SETTINGS: Record<string, string> = { app_flags: "set flags in signup.app_flags", app_offers: "set offered apps in signup.app_offers", credits_balance: "a preset never sets an organization's money", credits_ledger: "a preset never sets an organization's money", billing: "a preset never sets an organization's money" };

export const incomingSchema = z.object({
  sources: z.array(z.object({ id: z.string().trim().min(1).max(120), label: z.string().trim().max(200).optional() }).strict()).max(20).default([]),
  variables
}).strict();
export const signupSchema = z.object({
  variables,
  /** Flags the signup set, `group.flag: value`, laid over the workflow's own. */
  app_flags: z.record(z.string().regex(CAPABILITY_KEY), capabilityValueSchema).default({}),
  /** The apps offered (settings.app_offers); left out, the workflow's offers stay. */
  app_offers: z.array(z.string().max(80)).max(80).optional(),
  /** Other organization settings the signup left, by dot path into the organization's global data, like a sandbox
   * configuration's `defaults.settings`: where apps appear (`app_placements`), app group layouts (`app_groups`). */
  settings: z.record(z.string().regex(SETTING_PATH), json).default({})
}).strict();
export const setupLayerSchema = z.object({
  /** Guided setups finished, with the selections a person would have made (completeGuided). */
  setups: z.array(z.object({ experience_id: z.string().min(1).max(160), selections: z.record(json).default({}), tab: z.string().max(80).optional() }).strict()).max(40).default([]),
  /** Development synthetic data (development/synthetic-data.ts): a company and the categories to make, and for a Fully
   * set up launch the company profile and its trades turned on (signup-suite/company-profiles.ts; left out, the
   * default profile with every trade on). */
  synthetic: z.object({
    company: z.string().max(40).default("roofing"),
    categories: z.record(z.boolean()).default({}),
    profile: z.string().regex(/^[a-z0-9_]{2,60}$/).optional(),
    trades: z.record(z.string().regex(/^[a-z0-9_]{2,40}$/), z.boolean()).optional()
  }).strict().optional(),
  /** Published actions run as the owner, in order, like a sandbox configuration's setup steps. */
  steps: z.array(z.object({ action: z.string().regex(/^[a-z][A-Za-z0-9_.-]{2,159}$/), input: z.record(json).default({}), on_error: z.enum(["stop", "continue"]).default("continue") }).strict()).max(40).default([])
}).strict();

export const signupSuitePresetSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000).default(""),
  layer: z.enum(SUITE_LAYERS),
  based_on: z.string().regex(/^[a-z0-9][a-z0-9_-]{2,79}$/).optional(),
  /** The sandbox configuration the organization is made from (its workflow, base flags and setup steps). */
  workflow_id: z.string().regex(/^[A-Za-z0-9_-]{3,80}$/).default("swf_mvp_platform"),
  incoming: incomingSchema.default({}),
  signup: signupSchema.optional(),
  setup: setupLayerSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).default([])
}).strict();
export type SignupSuitePresetData = z.infer<typeof signupSuitePresetSchema>;

export const signupSuitePresetKind: LibraryKind<SignupSuitePresetData> = {
  kind: SIGNUP_SUITE_PRESET_KIND,
  title: "Signup Suite presets",
  description: "Saved starting points for test organizations at each layer of the signup funnel: incoming data, signup results, a set-up app.",
  idPattern: /^[a-z0-9][a-z0-9_-]{2,79}$/,
  schema: signupSuitePresetSchema as unknown as z.ZodType<SignupSuitePresetData>,
  validate: (data, ctx) => {
    const errors: string[] = [];
    if (data.signup) errors.push(...capabilityValuesErrors(data.signup.app_flags, "signup.app_flags"));
    for (const path of Object.keys(data.signup?.settings || {})) {
      const reason = NOT_SETTINGS[path.split(".")[0]!];
      if (reason) errors.push(`signup.settings.${path}: ${reason}.`);
    }
    if (data.layer === "incoming" && (data.signup || data.setup)) errors.push("An incoming preset holds only incoming data; make it a signup or configured preset to add more.");
    if (data.layer === "signup" && data.setup) errors.push("A signup preset holds no setup; make it a configured preset.");
    if (data.based_on === ctx.id) errors.push("based_on: a preset cannot be based on itself.");
    else if (data.based_on && !ctx.registries.entry(SIGNUP_SUITE_PRESET_KIND, data.based_on)) errors.push(`based_on: there is no preset ${data.based_on}.`);
    if (!ctx.registries.entry(SANDBOX_CONFIGURATION_KIND, data.workflow_id)) errors.push(`workflow_id: there is no sandbox configuration ${data.workflow_id}.`);
    const synthetic = data.setup?.synthetic;
    if (synthetic?.profile && !companyProfile(synthetic.profile)) errors.push(`setup.synthetic.profile: there is no company profile ${synthetic.profile} (signup-suite/company-profiles.ts).`);
    for (const trade of Object.keys(synthetic?.trades || {})) if (!TRADES.some((entry) => entry.id === trade)) errors.push(`setup.synthetic.trades.${trade}: not a trade (${TRADES.map((entry) => entry.id).join(", ")}).`);
    for (const [index, step] of (data.setup?.steps || []).entries()) if (!ctx.registries.action(step.action)) errors.push(`setup.steps.${index}.action: there is no published action ${step.action}.`);
    return errors;
  },
  titleOf: (data) => data.title
};
