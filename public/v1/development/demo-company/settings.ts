/**
 * Development-only: the demo company's settings, through each domain's own writer: what kind of company it is (the
 * company profile setup steps' answers), invoice and tax settings, the payments simulator as its merchant account
 * (development data only: payments/readiness.ts refuses the simulator on production data), and its default
 * checklists (the checklists setup's roofing picks, read from the config library).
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
  // The payments simulator as the merchant account, approved: deposits and progress payments can be taken on dev.
  const { env } = await import('../../src/config/env.js');
  if (env.dataEnvironment === 'production') return { payments: 'skipped' };
  const { saveCapabilityValues } = await import('../../platform/capabilities.js');
  await import('../../platform/capability_defs.js');
  await saveCapabilityValues(ctx.orgId, { 'platform.money': true, 'money.take_payment': true, 'money.merchant_processing': true, 'money.payment_schedules': true });
  const { getMerchantConfig, upsertMerchantConfig } = await import('../../payments/merchant_config.js');
  const config = object(await getMerchantConfig(ctx.orgId).catch(() => ({})));
  const forward = object(config.forward);
  if (text(config.provider) !== 'mock' || forward.boarding_status !== 'APPROVED' || forward.processing_enabled !== true) {
    await upsertMerchantConfig(ctx.orgId, { provider: 'mock', forward: { account_id: `acct_mock_${ctx.orgId.slice(-12)}`, boarding_status: 'APPROVED', processing_enabled: true, payouts_enabled: true } }, { skipFlag: true });
  }
  return { payments: 'simulator' };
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
