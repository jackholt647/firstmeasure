import { z } from "zod";
import { envelope, id, label, registerBlockKind, type AnyBlock } from "./registry.js";

/**
 * The `module` block (docs/architecture/flows.md, mapping table; build plan phase 2): a step's own code, the setup-step
 * module contract (docs/architecture/setup-steps.md, "Steps with their own code"). Organization-authored code is never
 * named here: a module is one of ours, either a path under the setups' folders (`src`, `?v=` allowed) or the id of an
 * entry in FLOW_MODULES (`legacy_widget`, every setup's code by the widget id its step named). The browser renderer
 * (`libraries/flows/blocks/module.js`) holds the same list and loads only same-origin paths under /libraries/.
 *
 * It collects what the module reports: a setup step's answer under its `key` (saved by the step's `action`), or the
 * experience's selections it patches (`selects`). Staff only. A guided setup's step decodes into one of these
 * (`decode/guided-steps-v1.ts`).
 */
/** The FLOW_MODULES ids (libraries/flows/blocks/module.js); tests/setup-modules-contract.test.mjs keeps the two equal. */
export const FLOW_MODULE_IDS = [
  "operations-path", "operations-proposal-setup", "operations-document", "operations-ready",
  "comms-setup", "comms-hub", "appointments-setup", "equipment-setup", "workforce-setup", "sales-team-setup", "team-setup",
  "sales-team-people", "sales-team-done", "team-people", "team-done",
  "equipment-locations", "equipment-kinds", "equipment-units", "equipment-done",
  "appointments-kind", "appointments-texting", "appointments-done",
  "workforce-who", "workforce-count", "workforce-work", "workforce-pay", "workforce-invite", "workforce-see", "workforce-done",
  "roof-types", "brand-cards", "material-defaults", "default-material", "supplier-columns", "labor-assignees",
  "supplier-pick", "supplier-products", "supplier-ordering"
] as const;
/**
 * Where module code may live: our setups and setup steps, the New appointment pop-up's pieces (GP-325,
 * appointment-booking/booking-blocks.js) and the appointment editor's (apps/scheduling/event-blocks.js), as an ES
 * module, with an optional version query.
 */
export const MODULE_SRC = /^\/libraries\/(guided-experiences|setup-steps|appointment-booking|apps\/scheduling)\/[a-z0-9][a-z0-9_-]*\.js(\?v=[A-Za-z0-9._-]{1,60})?$/;

const copy = z.object({ key: z.string().trim().max(120).optional(), text: z.string().max(2000).default("") }).strict();
export const moduleBlock = z.object({ ...envelope, kind: z.literal("module"),
  src: z.string().trim().max(300).regex(MODULE_SRC, "A module is one of our own files under /libraries/guided-experiences/, /libraries/setup-steps/, /libraries/appointment-booking/ or /libraries/apps/scheduling/.").optional(),
  /** A registered setup widget: an entry in FLOW_MODULES, or (played by an older definition) a widget the page registered. */
  legacy_widget: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/).optional(),
  /** A setup step's answer, saved by the step's own action (`action.input_from`). */
  key: id.optional(),
  /** The experience's selections this step's code fills (a guided step's `selects`). */
  selects: z.array(id).max(30).default([]),
  /** The step's data (fixed options, or what a guided source filled in), handed to the module as `ctx.options`. */
  options: z.record(z.unknown()).default({}),
  required: z.boolean().default(true),
  /** The step fills the sheet instead of fitting its content (a style that only fits warns, fit.ts). */
  fill: z.boolean().optional(),
  skip_label: copy.optional(),
  /** A setup step injected by its experience's requirements (setup-steps.ts `injectedStep`). */
  setup_step: z.object({ id, version: z.number().int().positive().optional(), injected_for: z.string().trim().max(80).default(""),
    skip_answer: z.record(z.unknown()).optional(), answered: z.boolean().optional() }).strict().optional()
}).strict();
export type ModuleBlock = z.infer<typeof moduleBlock>;

const KNOWN = new Set<string>(FLOW_MODULE_IDS);
registerBlockKind({ kind: "module", family: "module", title: "Setup step code", description: "One of the setups' own step modules, mounted with the setup-step module contract.",
  schema: moduleBlock, collects: true, value: () => ({ type: "object" }), audiences: ["staff"], needs: { width: 560 }, effects: "authored",
  validate(block: AnyBlock) {
    const module = block as unknown as ModuleBlock, issues = [];
    if (!module.src === !module.legacy_widget) issues.push({ path: ["src"], message: "Name the step's module (src) or one of the setups' widgets (legacy_widget), not both." });
    if (module.legacy_widget && !KNOWN.has(module.legacy_widget)) issues.push({ path: ["legacy_widget"], message: `"${module.legacy_widget}" is not one of the setups' modules.` });
    return issues;
  } });
