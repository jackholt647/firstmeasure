/**
 * Who has the marketing suite (docs/architecture/marketing-suite.md, "Who has it"): an organization switch, on for new
 * companies through the default configuration. The designs are written for roofing, so a company that said it does
 * something else is not given them. Turning it off leaves what was made where it is.
 */

export const MARKETING_SUITE = "documents.marketing_suite";
const ROOF_WORK = new Set(["roof_replacement", "roof_repair", "roof_inspection", "storm_insurance", "commercial_low_slope"]);

export async function marketingSuiteOn(orgId: string): Promise<boolean> {
  const { effectiveCapabilities } = await import("../../platform/capabilities.js");
  return (await effectiveCapabilities(orgId).catch(() => null))?.effectiveByKey?.[MARKETING_SUITE] === true;
}
export async function marketingSuiteFits(orgId: string): Promise<boolean> {
  const profile = await (await import("../../company-profile/profile.js")).readCompanyProfile(orgId).catch(() => null);
  if (!profile || (!profile.answered.type && !profile.answered.services)) return true;
  return profile.industry === "roofing" || profile.services.some((service) => ROOF_WORK.has(service.id));
}
