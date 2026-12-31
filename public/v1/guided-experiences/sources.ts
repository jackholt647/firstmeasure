import { roofingSetupOptions, roofingSupplierPresets } from "../pricebook/setups/roofing.js";
import { laborSetupOptions } from "../labor/labor-setup.js";
import { registerGuidedFacts, registerGuidedSource } from "./registry.js";
import { seesPay } from "../labor/pay-access.js";
import type { PlatformAuthContext } from "../platform/auth.js";

/** The labor setup's options for this person: each crew's pay only for people with payroll access (labor/pay-access.ts). */
async function laborSetupOptionsFor(auth: PlatformAuthContext) {
  const options = await laborSetupOptions(auth.orgId);
  if (seesPay(auth)) return options;
  return { ...options, assignees: options.assignees.map(({ pay: _pay, ...row }) => row), can: { ...options.can, pay: false, pay_needs: "manage_payroll" } };
}

/**
 * Guided sources: code that fills a setup step's options on the server when the experience is read (product catalogs,
 * prices for the organization's region, its groups and outside companies). Experiences are library entries
 * (config-library kind guided_experience) and name a source by id in a step's `source`; saving an entry that names one
 * not registered here is refused.
 */
let registered = false;
export function ensureGuidedSources() {
  if (registered) return;
  registered = true;
  // Products, rules and prices for the organization's price region. The chooser context supplies the region.
  registerGuidedSource("pricebook.roofing_setup", (_ctx, chooser) => roofingSetupOptions(chooser.organization.state, chooser.organization.region));
  registerGuidedSource("labor.setup", async (ctx) => laborSetupOptionsFor(ctx));
  registerGuidedSource("operations.suppliers", () => ({ suppliers: roofingSupplierPresets() }));
  registerGuidedSource("operations.workforce", async (ctx) => laborSetupOptionsFor(ctx));
  // Which Communications channels are on and set up, for the assistant's suggested questions (GP-748).
  registerGuidedFacts("comms", async (ctx) => (await import("../comms/setup.js")).commsChannelFacts(ctx.orgId));
  // What is on the schedule now, so a question about a double booking is there while there is one (GP-787).
  registerGuidedFacts("schedule", async (ctx) => (await import("../scheduling/schedule-facts.js")).scheduleFacts(ctx));
  // Whether storms hit this person's doors and customers (GP-796): a storm question is offered only when it has an answer.
  registerGuidedFacts("storms", async (ctx) => (await import("../weather/storm_publication.js")).stormFacts(ctx));
}
