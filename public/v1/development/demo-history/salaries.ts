/**
 * Development-only: the demo company's salaries, paid. Salaried people (the office, the general manager) earn by the day
 * from when their salary took effect (roofing-people.ts, the `salaried` plan); without past pay runs the first run
 * anyone drafts would hold every day of it. Here each past pay date of their schedule was paid the way the office pays:
 * drafted the day before, approved by the owner, made final, and paid on the day. The next pay date is left to come,
 * so it holds only the days since the last one.
 *
 * Who is salaried is read from the pay rules (whoever the `salary` rule applies to today), and when they are paid from
 * their pay schedule, so nothing here names a person, a rate or a schedule. Through the pay engine's own writers
 * (refreshPayeeEarnings, createPayrollBatch, applyPayrollBatchAction), each at its own time (`atTime`), and safe to run
 * again: a pay date that already has a run continues from the run's state.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import { atTime } from './clock.js';
import { localDate, zonedTime } from './run.js';

const MIN = 60_000;
const DAY = 86_400_000;
const text = (value: unknown) => String(value ?? '').trim();
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

export type SalaryRunStep = { action: 'draft' | 'submit' | 'approve' | 'finalize' | 'paid'; at: number };
/** A past pay date of a salary schedule, paid: drafted the day before at 10:00, approved, final, paid on the day. */
export function planSalaryRuns(input: { now: number; zone: string; from: string; payDates: string[] }) {
  const today = localDate(input.now, input.zone);
  return input.payDates.filter((date) => date > input.from && date < today).sort().map((pay_date) => {
    const before = addDays(pay_date, -1);
    const steps: SalaryRunStep[] = [
      { action: 'draft', at: zonedTime(before, 10, 0, input.zone) }, { action: 'submit', at: zonedTime(before, 10, 8, input.zone) },
      { action: 'approve', at: zonedTime(before, 14, 30, input.zone) }, { action: 'finalize', at: zonedTime(before, 16, 0, input.zone) },
      { action: 'paid', at: zonedTime(pay_date, 7, 30, input.zone) }
    ];
    return { pay_date, reference: `Direct deposit ${pay_date}`, steps: steps.filter((entry) => entry.at < input.now) };
  });
}

export type SalaryWriteInput = {
  ctx: PlatformAuthContext;
  now: number;
  zone: string;
  company: { officeManagerId?: string; gmId?: string; ownerId: string };
  step: <T>(name: string, run: () => Promise<T>) => Promise<T | undefined>;
};

export async function writeDemoSalaryRuns(input: SalaryWriteInput) {
  const { ctx, now, zone, step } = input;
  const org = ctx.orgId;
  const { isCapabilityEnabled } = await import('../../platform/capabilities.js');
  if (!(await isCapabilityEnabled(org, 'apps.payroll').catch(() => false)) || !(await isCapabilityEnabled(org, 'payroll.pay_runs').catch(() => false))) return null;
  const rules = await import('../../payroll/pay-rules.js');
  const { payeesWithPay, refreshPayeeEarnings } = await import('../../payroll/pay-refresh.js');
  const { payrollPayDates } = await import('../../payroll/schedule.js');
  const service = await import('../../payroll/service.js');
  const payStore = await import('../../payroll/storage.js');
  const payables = await import('../../payroll/payables.js');
  const storage = await import('../../platform/storage.js');
  const { userPublicationContext } = await import('../../platform/publication/context.js');
  const today = localDate(now, zone);
  const plans = new Map((await rules.listPayPlans(org)).map((plan) => [plan.id, plan]));

  // Whoever the salary rule applies to today, by the schedule that pays their salary, and since when they earn it.
  const groups = new Map<string, { schedule: JsonObject; payees: Array<{ type: string; id: string }>; from: string }>();
  for (const payee of await payeesWithPay(org)) {
    const layers = await rules.payLayersFor(org, payee);
    if (!rules.effectiveRuleSlots(layers, plans as never, today).has('salary')) continue;
    const resolved = await rules.resolvePaySchedule(org, payee, 'salary').catch(() => null);
    if (!resolved?.schedule) continue;
    const from = layers.flatMap((layer) => layer.entries).map((entry) => entry.effective_from).filter(Boolean).sort()[0] || `${today.slice(0, 4)}-01-01`;
    const group = groups.get(resolved.schedule_id) || { schedule: resolved.schedule as unknown as JsonObject, payees: [], from };
    group.payees.push(payee);
    if (from < group.from) group.from = from;
    groups.set(resolved.schedule_id, group);
  }
  if (!groups.size) return { payees: 0, runs: 0 };

  const office = input.company.officeManagerId || input.company.gmId || input.company.ownerId;
  const owner = input.company.ownerId;
  const approvalRequired = (await payStore.readPayrollSettings(org)).approval_required;
  const actor = async (userId: string) => { const user = object((await storage.readDocument(org, 'users', userId).catch(() => null) as JsonObject | null)?.data); return { user_id: userId, name: text(user.name || user.email) || userId }; };
  let runs = 0, payees = 0;
  for (const [scheduleId, group] of groups) {
    payees += group.payees.length;
    const planned = planSalaryRuns({ now, zone, from: group.from, payDates: payrollPayDates(group.schedule, group.from, today) });
    for (const run of planned) {
      for (const runStep of run.steps) {
        if (!approvalRequired && ['submit', 'approve', 'finalize'].includes(runStep.action)) continue;
        const batch = (await payStore.listPayrollBatches(org, { schedule_id: scheduleId, from: run.pay_date, through: run.pay_date, limit: 1 }))[0] as JsonObject | undefined;
        const approval = text(object(batch?.approval).status);
        const at = runStep.at;
        if (runStep.action === 'draft') {
          if (batch) continue;
          // What their salary has earned by then, then the run.
          for (const payee of group.payees) await step('salaries.pay', () => atTime(at - 2 * MIN, () => refreshPayeeEarnings(org, payee as never, { asOf: new Date(at - 2 * MIN).toISOString(), context: userPublicationContext(ctx) })));
          const routes = await payables.routesForSchedule(org, scheduleId);
          // A pay date with nothing earned on this schedule (salary paid on another) is skipped, not a failure.
          const created = await step('salaries.run', () => atTime(at, () => service.createPayrollBatch(org, { schedule_id: scheduleId, pay_date: run.pay_date }, office, routes)
            .catch((error: any) => { if (error?.code === 'payroll_batch_empty') return null; throw error; })));
          if (created) { runs++; await step('salaries.run', () => atTime(at, () => payables.syncPayRunBills(org, created as JsonObject, ctx))); }
          continue;
        }
        if (!batch || ['paid', 'void'].includes(text(batch.status))) continue;
        const id = text(batch.id);
        if (runStep.action === 'submit' && ['', 'draft', 'not_required'].includes(approval)) {
          const approvers = [await actor(owner)];
          await step('salaries.run', () => atTime(at, async () => service.applyPayrollBatchAction(org, id, { action: 'submit_approval', approvers, actor: await actor(office) })));
        } else if (runStep.action === 'approve' && approval === 'pending') {
          await step('salaries.run', () => atTime(at, async () => service.applyPayrollBatchAction(org, id, { action: 'approve', note: '', actor: await actor(owner) })));
        } else if (runStep.action === 'finalize' && approval === 'approved') {
          await step('salaries.run', () => atTime(at, async () => service.applyPayrollBatchAction(org, id, { action: 'finalize', actor: await actor(office) })));
        } else if (runStep.action === 'paid') {
          const paid = await step('salaries.run', () => atTime(at, async () => service.applyPayrollBatchAction(org, id, { action: 'paid', payment_reference: run.reference, actor: await actor(office) })));
          if (paid) await step('salaries.run', () => atTime(at, () => payables.syncPayRunBills(org, paid as JsonObject, ctx)));
        }
      }
    }
  }
  return { payees, runs };
}
