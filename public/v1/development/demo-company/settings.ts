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

/**
 * The appointment setup, answered as the company would (setup step `appointments.kinds` and the `appointments.setup`
 * experience, through their own writers): a sales appointment the sales team runs, and a production appointment per
 * trade that is on, matching the boards: roof installations by the crews, roof repairs by the service technician,
 * gutters and siding by the subcontractors. Each keeps the setup's own texts and timing. Scheduling asks for this
 * setup on every New appointment until it is applied, whatever guided progress says. Left as it is once applied.
 */
export async function installDemoAppointments(ctx: PlatformAuthContext, trades: DemoTrades) {
  const { readAppointmentSetup, saveAppointmentKinds, applyAppointmentSetup } = await import('../../appointments/setup.js');
  if ((await readAppointmentSetup(ctx.orgId)).applied_at) return readAppointmentSetup(ctx.orgId);
  const goes: ReadonlyArray<readonly [string, 'sales' | 'production', 'sales_team' | 'crews' | 'technician' | 'subcontractors']> = [
    ['sales', 'sales', 'sales_team'],
    ...(trades.roofing ? [['roof_installation', 'production', 'crews'], ['roof_repair', 'production', 'technician']] as const : []),
    ...(trades.gutters ? [['gutter_installation', 'production', 'subcontractors']] as const : []),
    ...(trades.siding ? [['siding_installation', 'production', 'subcontractors']] as const : [])
  ];
  const kinds = await saveAppointmentKinds(ctx, { kinds: goes.map(([id, category]) => ({ id, category })) });
  return applyAppointmentSetup(ctx, { appointment_types: goes.map(([id, , attendee]) => {
    const kind = kinds.kinds.find((entry) => entry.id === id);
    return { id, reminder: kind ? kind.reminder : true, on_my_way: kind ? kind.on_my_way : true, attendees: [attendee] };
  }) });
}

/**
 * The app setups an organization finishes once (public/libraries/app-setup-workflows, kept in the branch module
 * `app_setup_workflows`): while one an app is under is not complete, every person with that app sees a "Setup" pill on
 * it, the crew's Today, Receipts and Schedule under the Crew field app among them. These are the required ones that
 * keep their own record (Messaging, Money and Feedback are read from their real state instead); a test checks the list
 * against the browser's inventory.
 */
export const DEMO_APP_SETUPS = ['apps.crew', 'apps.payroll', 'apps.sales', 'calls.app', 'platform.lead_import', 'settings.live_chat'] as const;
const APP_SETUP_MODULE = 'app_setup_workflows';

/**
 * Marks each of those setups complete, as if the owner had finished it with its defaults, for every app whether or not
 * it is on today, so nobody in a launched company has anything left to set up. Only the record is written: what the
 * company has is its configuration's. A record already complete is left as it is. Run by the demo company and again
 * when a Signup Suite copy finishes (a copy of a master made before this). Returns the setups it completed.
 */
export async function installDemoAppSetups(orgId: string, userId: string, branchId = 'default') {
  const { readBranchModule, saveBranchModule } = await import('../../platform/storage.js');
  const current = await readBranchModule(orgId, branchId, APP_SETUP_MODULE).catch(() => null);
  const data = object(current?.data), workflows = object(data.workflows);
  const at = new Date().toISOString();
  const completed = DEMO_APP_SETUPS.filter((key) => text(object(workflows[key]).status) !== 'complete');
  if (!completed.length) return [];
  const next = { ...workflows };
  for (const key of completed) next[key] = { ...object(workflows[key]), status: 'complete', values: object(object(workflows[key]).values), visited_steps: [], active_step: '',
    started_at: text(object(workflows[key]).started_at) || at, updated_at: at, completed_at: at, completed_by: userId, source: 'demo_company' };
  await saveBranchModule(orgId, branchId, APP_SETUP_MODULE, { data: { ...data, schema_version: 1, workflows: next }, expected_revision: Number(current?.revision || 0) }, { replace: true });
  return completed;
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

/**
 * The demo company's default checklists, in Checklist settings like any organization's (the owner edits them there and
 * picks their stages in the Automations Hub): the checklists setup's roofing picks, with
 * - a Safety checklist on every project from its first stage, worded for any exterior job (roof, gutters or siding);
 * - Work completion from Scheduled on;
 * - the Customer punch list on Completed only, empty: its items are what each customer asks for after the install.
 */
const SAFETY = {
  title: 'Safety checklist', description: 'Confirmed by the crew before work starts each day.',
  items: [
    'PPE on: hard hat, safety glasses, gloves and work boots',
    'Overhead power lines located; ladders and material kept 10 ft clear',
    'Ladders footed, set at 4 to 1 and tied off at the top',
    'Fall protection anchored and harnesses checked for work over 6 ft',
    'Weather checked: no climbing in rain, ice or wind over 25 mph',
    'Tarps over landscaping, AC units and the driveway; ground below the work marked off',
    'First aid kit and fire extinguisher on site'
  ]
};

export async function installDemoChecklists(ctx: PlatformAuthContext, productionBoards: string[] = []) {
  const { libraryData } = await import('../../config-library/library.js');
  const { saveSetupDefaults, readDefaultChecklistSettings, saveChecklistDefaults } = await import('../../workforce/checklist-defaults.js') as unknown as {
    saveSetupDefaults: (orgId: string, chosen: JsonObject[], actorUserId: string) => Promise<void>;
    readDefaultChecklistSettings: (orgId: string) => Promise<{ checklists: JsonObject[]; pipelines: Record<string, { checklists: Record<string, unknown> }> }>;
    saveChecklistDefaults: (orgId: string, projectId: string, input: JsonObject, actorUserId: string) => Promise<unknown>;
  };
  const { DEMO_BOARD_ID, DEMO_STAGES } = await import('./board.js');
  const setup = object(libraryData('guided_experience', 'checklists.setup'));
  const roofing = list(setup.variants).map(object).find((variant) => text(variant.id) === 'roofing');
  const useCases = list(object(object(object(roofing).content).use_cases).use_cases).map(object);
  const chosen = useCases.map((entry): JsonObject => ({ use_case: text(entry.id), ...object(entry.checklist) }))
    .map((entry) => entry.use_case === 'crew_safety' ? { ...entry, title: SAFETY.title, description: SAFETY.description, items: SAFETY.items.map((title) => ({ title })) }
      : entry.use_case === 'punchlist' ? { ...entry, items: [] } : entry);
  if (!chosen.length) return { checklists: 0 };
  const current = await readDefaultChecklistSettings(ctx.orgId);
  let saved = 0;
  if (!chosen.every((entry) => current.checklists.some((row) => text(row.use_case) === entry.use_case))) { await saveSetupDefaults(ctx.orgId, chosen, ctx.userId); saved = chosen.length; }
  // Which stages of which board add each one. Set once per board: after that it is the owner's. The safety checklist
  // is on every stage of every board (a project has one, from its first call); work completion and the customer's punch
  // list belong to the production boards.
  const has = new Set((await readDefaultChecklistSettings(ctx.orgId)).checklists.map((row) => text(row.use_case)));
  const ids = (keys: Array<keyof typeof DEMO_STAGES>) => keys.map((key) => DEMO_STAGES[key][0]);
  const boards: [string, JsonObject][] = [
    [DEMO_BOARD_ID, { ...(has.has('crew_safety') ? { crew_safety: 'all' } : {}) }],
    ...productionBoards.map((id): [string, JsonObject] => [id, {
      ...(has.has('crew_safety') ? { crew_safety: 'all' } : {}),
      ...(has.has('work_completion') ? { work_completion: ids(['scheduled', 'in_production', 'completed']) } : {}),
      ...(has.has('punchlist') ? { punchlist: ids(['completed']) } : {})
    }])
  ];
  for (const [id, stages] of boards) {
    if (current.pipelines[id] || !Object.keys(stages).length) continue;
    await saveChecklistDefaults(ctx.orgId, '', { pipeline: { id, checklists: stages } }, ctx.userId);
  }
  return { checklists: saved };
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
