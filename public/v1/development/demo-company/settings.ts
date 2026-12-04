/**
 * Development-only: the demo company's settings, through each domain's own writer: what kind of company it is (the
 * company profile setup steps' answers), invoice and tax settings, and its default checklists (the checklists setup's
 * roofing picks, read from the config library). Payments readiness (the merchant account) is the payments demo's.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import type { DemoTrades } from './profile.js';

const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? '').trim();

export async function installDemoProfile(ctx: PlatformAuthContext, trades: DemoTrades) {
  const { readCompanyProfile, saveCompanyProfile } = await import('../../company-profile/profile.js');
  const services = [
    ...(trades.roofing ? ['roof_replacement', 'roof_repair', 'roof_inspection'] : []),
    ...(trades.gutters ? ['gutters', 'gutter_guards'] : []),
    ...(trades.siding ? ['siding', 'soffit_fascia'] : [])
  ];
  const current = await readCompanyProfile(ctx.orgId);
  const patch = {
    company_type: trades.roofing || !trades.siding ? 'roofing_contractor' : 'siding_contractor',
    services, sales_team: 'managed_team', workforce: trades.gutters || trades.siding ? 'crews_and_subs' : 'crews', locations: 1,
    lead_flow: { job_known: 'yes', first_call: 'yes', visit: 'yes', handoff: 'same' }
  };
  const had = current as unknown as JsonObject;
  if (Object.entries(patch).every(([key, value]) => JSON.stringify(had[key]) === JSON.stringify(value))) return current;
  return saveCompanyProfile(ctx.orgId, patch, ctx.userId);
}

/** Invoices due in 10 days. Residential re-roofing is not taxed to the customer here (the contractor pays tax on materials), so sales tax is off with the state rate ready. */
export const DEMO_PAYMENT_SETTINGS = { sales_tax_enabled: false, default_sales_tax_percent: 6.25, default_due_days: 10, surcharge_enabled: false };

export async function installDemoMoney(ctx: PlatformAuthContext) {
  const { readBranchModule, saveBranchModule } = await import('../../platform/storage.js');
  const current = object(object(await readBranchModule(ctx.orgId, 'default', 'payment_settings').catch(() => null))?.data);
  if (Object.entries(DEMO_PAYMENT_SETTINGS).some(([key, value]) => current[key] !== value)) {
    await saveBranchModule(ctx.orgId, 'default', 'payment_settings', { data: { ...current, ...DEMO_PAYMENT_SETTINGS } }, { replace: true });
  }
  // The merchant account and payments readiness are the payments demo's (demoPayments.ensureReady), not set here.
  return { payment_settings: DEMO_PAYMENT_SETTINGS };
}

/** The checklists setup's roofing picks (crew safety, work completion, the customer's punch list) as the default checklists. */
export async function installDemoChecklists(ctx: PlatformAuthContext) {
  const { libraryData } = await import('../../config-library/library.js');
  const { saveSetupDefaults, readDefaultChecklistSettings } = await import('../../workforce/checklist-defaults.js') as unknown as {
    saveSetupDefaults: (orgId: string, chosen: JsonObject[], actorUserId: string) => Promise<void>; readDefaultChecklistSettings: (orgId: string) => Promise<{ checklists: JsonObject[] }>;
  };
  const setup = object(libraryData('guided_experience', 'checklists.setup'));
  const roofing = list(setup.variants).map(object).find((variant) => text(variant.id) === 'roofing');
  const useCases = list(object(object(object(roofing).content).use_cases).use_cases).map(object);
  const punch = ['Driveway, lawn and beds swept for nails', 'Gutters and downspouts clear of debris', 'All slopes and flashing match the proposal', 'Final photos shared with the customer'];
  const chosen = useCases.map((entry): JsonObject => ({ use_case: text(entry.id), ...object(entry.checklist) }))
    .map((entry) => entry.use_case === 'punchlist' && !list(entry.items).length ? { ...entry, items: punch.map((title) => ({ title })) } : entry);
  if (!chosen.length) return { checklists: 0 };
  const current = await readDefaultChecklistSettings(ctx.orgId);
  if (chosen.every((entry) => current.checklists.some((row) => text(row.use_case) === entry.use_case))) return { checklists: 0 };
  await saveSetupDefaults(ctx.orgId, chosen, ctx.userId);
  return { checklists: chosen.length };
}

/** The company's time zone, where the platform keeps it (platform/timezone.ts): scheduling, appointments and agents read it. */
export async function installDemoTimezone(ctx: PlatformAuthContext, timeZone: string) {
  const { patchOrganization, readOrganization } = await import('../../platform/storage.js');
  const { safeTimezone } = await import('../../platform/timezone.js');
  const zone = safeTimezone(timeZone, '');
  if (!zone) throw new Error(`Unknown time zone: ${timeZone}`);
  if (text(object(await readOrganization(ctx.orgId).catch(() => null)).timezone) !== zone) await patchOrganization(ctx.orgId, { timezone: zone });
  return zone;
}

/**
 * Texts and calls as if the owner had finished the Communications setup's phone step (comms/setup.ts): its switches on,
 * the company inbox, and on development the simulated carrier approval with the development host's one verified test
 * line (comms/calls/development.ts, Phone Settings' "Skip to fully onboarded"). Nothing is bought, registered or
 * provisioned. Without that test line on the host, setup stays pending (`phone: 'pending'`): nothing is made up.
 */
export async function installDemoPhone(ctx: PlatformAuthContext) {
  await import('../../config-library/kinds/capability_values.js'); // the whole capability registry, as the server has it
  const { saveCapabilityValues, isCapabilityEnabled } = await import('../../platform/capabilities.js');
  const { ensureOrgEmailInbox } = await import('../../email/engine.js');
  const development = await import('../../comms/calls/development.js');
  const { PlatformError } = await import('../../platform/errors.js');
  const switches = { 'comms.sms': true, 'apps.messaging': true, 'platform.sms_settings': true } as const;
  const on = await Promise.all(Object.keys(switches).map((key) => isCapabilityEnabled(ctx.orgId, key)));
  if (on.some((value) => !value)) await saveCapabilityValues(ctx.orgId, switches);
  await ensureOrgEmailInbox(ctx.orgId, ctx.branchId || 'default');
  const status = await development.developmentCallStatus(ctx.orgId);
  if (!status) return { phone: 'pending' as const };
  if (status.onboarded) return { phone: 'ready' as const };
  try {
    await development.completeDevelopmentOnboarding(ctx);
    return { phone: 'ready' as const };
  } catch (error) {
    if (error instanceof PlatformError && error.code === 'development_transport_required') return { phone: 'pending' as const };
    throw error;
  }
}
