/**
 * Development-only: the demo company's commissions, so a salesperson's Earnings tab and Payroll's pay runs have real
 * commission in them (docs/architecture/pay-rules.md, "Who is paid for a role on a project").
 *
 * Pay is not decided here. The sales roles' pay defaults (roofing-people.ts `ROLE_PAY`, the sample `estimator` plan
 * with its rate as a parameter) say what a sale pays and when; this step only gives each sold job the fact those rules
 * read and then lets payroll do what a company does each month:
 *
 * 1. Each sold sale's Estimator field (`assignments.estimator`, the assignee field the sample rules select on) names the
 *    rep who ran it, as the sales appointment's field default would, written on the appointment day. A field someone
 *    already set is kept.
 * 2. Each rep's earnings are refreshed, so the rules post what the sales earned (a share when sold, a share when
 *    completed; a canceled sale is taken back by the rules themselves).
 * 3. The monthly commission schedule's past pay runs are drafted, entered and marked paid on their pay dates, so older
 *    commissions are paid and the latest wait for the next run.
 *
 * Only while the organization offers commission pay (`payroll.commissions`) and has pay runs. Safe to run again: a set
 * field is kept, a refresh posts only differences, and a pay date that already has a run is left as it is.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import { atTime } from './clock.js';
import type { ProjectPlan } from './plan.js';

const MIN = 60_000;
const DAY = 86_400_000;
const text = (value: unknown) => String(value ?? '').trim();
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
/** The commission schedule roofing-people.ts installs for the sales roles. */
export const COMMISSION_SCHEDULE_ID = 'sample_monthly_commission';
/** How far back pay runs are made: the sales pay defaults start on PAY_FROM (roofing-people.ts). */
const RUNS_FROM = '2026-01-01';

/** The sold sales: a signed proposal on a sales job (a repair is the service technician's, not a sale). */
export function commissionedPlans(plans: ProjectPlan[]) {
  return plans.filter((plan) => plan.signed_at && plan.kind !== 'repair');
}

export type DemoCommissionsInput = {
  ctx: PlatformAuthContext;
  now: number;
  plans: ProjectPlan[];
  projectId: (key: string) => string;
  /** Who ran the sale (the history's own `who(plan, 'rep')`). */
  rep: (plan: ProjectPlan) => string;
  step: <T>(name: string, run: () => Promise<T>) => Promise<T | null | undefined>;
};

export async function writeDemoCommissions(input: DemoCommissionsInput) {
  const { ctx, now, step } = input;
  const org = ctx.orgId;
  const { isCapabilityEnabled } = await import('../../platform/capabilities.js');
  const on = async (key: string) => isCapabilityEnabled(org, key).catch(() => false);
  if (!(await on('payroll.commissions')) || !(await on('apps.payroll'))) return { skipped: 'commission pay is off' };

  // 1. The Estimator field on each sold job.
  const { updateProjectData } = await import('../../platform/project_document_mutation.js');
  const sold = commissionedPlans(input.plans);
  const reps = new Set<string>();
  let fields = 0;
  for (const plan of sold) {
    const rep = input.rep(plan);
    if (!rep) continue;
    reps.add(rep);
    const when = plan.appointment_at || plan.contacted_at || plan.signed_at!;
    // A sale whose project the history could not make (a failed lead step) has nothing to name.
    const wrote = await step('commissions.estimator', () => atTime(Math.min(+new Date(when), now - DAY), () => updateProjectData(org, input.projectId(plan.key), (data) => {
      const values = object(data.custom_field_values);
      const assignments = object(values.assignments);
      if (text(object(assignments.estimator).subject_id)) return null;
      const meta = object(data.custom_field_value_meta);
      return {
        ...data,
        custom_field_values: { ...values, assignments: { ...assignments, estimator: { subject_type: 'organization_user', subject_id: rep } } },
        custom_field_value_meta: { ...meta, 'assignments.estimator': { source: 'event_scheduler', set_at: new Date().toISOString() } }
      };
    }).catch((error) => { if (text((error as { code?: unknown }).code) === 'not_found' || /not_found/.test(String((error as Error).message))) return null; throw error; })));
    if (wrote) fields++;
  }

  // 2. What the sales earned, worked out by the reps' own pay rules.
  const { refreshPayeeEarnings } = await import('../../payroll/pay-refresh.js');
  const { userPublicationContext } = await import('../../platform/publication/context.js');
  const asOf = now - 20 * MIN;
  let unresolved = 0;
  for (const rep of reps) {
    const result = await step('commissions.pay', () => atTime(asOf, () => refreshPayeeEarnings(org, { type: 'organization_user', id: rep }, { asOf: new Date(asOf).toISOString(), context: userPublicationContext(ctx) })));
    const open = (result?.unresolved || []).filter((entry) => entry.rule_id.startsWith('estimator_commission') || entry.rule_id.startsWith('inside_sales'));
    unresolved += open.length;
    if (open.length) await step('commissions.pay_unresolved', async () => { throw new Error(open.map((entry) => entry.reason).join('; ')); });
  }

  // 3. The commission schedule's past pay runs, paid on their pay dates; the next one is left to come.
  let runs = 0;
  if (await on('payroll.pay_runs')) {
    const storage = await import('../../payroll/storage.js');
    const service = await import('../../payroll/service.js');
    const { payrollOccurrences } = await import('../../payroll/schedule.js');
    const schedule = await storage.readPayrollSchedule(org, COMMISSION_SCHEDULE_ID).catch(() => null);
    const today = new Date(now).toISOString().slice(0, 10);
    const approvalRequired = (await storage.readPayrollSettings(org)).approval_required === true;
    const owner = text(ctx.user.name) || text(ctx.user.email) || ctx.userId;
    for (const occurrence of schedule ? payrollOccurrences(schedule, RUNS_FROM, today) : []) {
      const payDate = text(occurrence.pay_date);
      if (!payDate || payDate >= today) continue;
      const existing = (await storage.listPayrollBatches(org, { schedule_id: COMMISSION_SCHEDULE_ID, from: payDate, through: payDate, limit: 1 }))[0];
      if (existing) continue;
      const paid = await step('commissions.pay_run', () => atTime(`${payDate}T15:00:00.000Z`, async () => {
        const batch = await service.createPayrollBatch(org, { schedule_id: COMMISSION_SCHEDULE_ID, pay_date: payDate }, ctx.userId);
        if (!Number(batch.total_cents || 0)) { await service.applyPayrollBatchAction(org, text(batch.id), { action: 'void', actor_user_id: ctx.userId }); return null; }
        // With approval required (the default) the owner, as the named approver, approves it and makes it final.
        if (approvalRequired) {
          const id = text(batch.id), actor = { user_id: ctx.userId, name: owner };
          await service.applyPayrollBatchAction(org, id, { action: 'submit_approval', approvers: [actor], actor });
          await service.applyPayrollBatchAction(org, id, { action: 'approve', note: '', actor });
          await service.applyPayrollBatchAction(org, id, { action: 'finalize', actor });
        }
        await service.applyPayrollBatchAction(org, text(batch.id), { action: 'run', actor_user_id: ctx.userId });
        return service.applyPayrollBatchAction(org, text(batch.id), { action: 'paid', actor_user_id: ctx.userId, payment_reference: `Commissions ${payDate}` });
      }));
      if (paid) runs++;
    }
  }
  return { sold: sold.length, fields, reps: reps.size, unresolved, runs };
}
