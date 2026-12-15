/**
 * Development-only: turns the demo history plan into an organization's records, through the
 * domain writers, each step at its own time (`clock.ts`). Nothing is sent: no email, text,
 * push or processor charge leaves the platform (documents go out with no portal link or PDF,
 * executed copies are not mailed, appointment confirmations are off, payments are recorded
 * offline or on the development simulator).
 */
import { createHash } from 'node:crypto';
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import { scopeItemPriceResult } from '../../proposals/scope.js';
import { atTime, onRealClock, prepareDemoClock, realTime } from './clock.js';
import { planDemoHistory, summarizePlan, type ProjectPlan, type PlanTouch, type Trade } from './plan.js';
import { loadCompany, loadPayments, loadReports, SALES_STAGE_KEYS, type HistoryCompany, type StageKey } from './adapters.js';

const text = (value: unknown) => String(value ?? '').trim();
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const MIN = 60_000;
/** Past sales appointments this recent are finished with the disposition flow; older ones predate it. */
const DISPOSITION_DAYS = 45;
const plus = (iso: string, ms: number) => new Date(+new Date(iso) + ms).toISOString();

export interface HistoryInput {
  profile?: string;
  trades?: Partial<Record<Trade, boolean>>;
  /** The launch time every date is relative to (default: now). */
  now?: number;
  /** Projects written at once. */
  concurrency?: number;
  /** For tests: only the first N projects of the plan. */
  limit?: number;
  /** For tests: only the first project of each of these plan stages. */
  stages?: string[];
  onProgress?: (done: number, total: number, checkpoints: Record<string, string[]>) => void;
  /** Phases finished by an earlier run of this history (resume). */
  checkpoints?: Record<string, string[]>;
  /** The company demo-company already set up (its ids); without one it is set up here. */
  company?: HistoryCompany & { real: boolean };
  /**
   * A finished history whose report copies or job photos failed: retry only those (`HistoryRun.repair`), which are
   * safe to run again, on every project of the same plan. Nothing else is written a second time.
   */
  repair?: boolean;
  /** A run started before projects had `project_` ids: keep its `demo_` ids (`demoProjectId`). */
  legacyIds?: boolean;
  /** Awaited before each project, on the real clock: the worker waits here while a copy of a master runs. */
  pause?: () => Promise<unknown>;
}

export interface HistoryResult {
  created: number;
  skipped: number;
  plan: ReturnType<typeof summarizePlan>;
  timings_ms: Record<string, number>;
  step_counts: Record<string, number>;
  failures: Record<string, { count: number; first: string }>;
  adapters: { company: boolean; reports: boolean; payments: boolean };
  seconds: number;
}

/** A stable id in this organization for a demo record. */
export const demoId = (org: string, key: string) => 'demo_' + createHash('sha256').update(`${org}:demo-history:${key}`).digest('hex').slice(0, 24);

/**
 * A demo project's id. The portal takes only a `project_` id as a platform project's own (portal/scripts/core.js
 * canonicalProjectId); any other id on a card with a report is re-keyed to the report order, and the project window
 * then opens a project that does not exist. Runs started before this kept `demo_` ids (`legacy`), so resuming or
 * repairing one finds its own projects.
 */
export const demoProjectId = (org: string, key: string, legacy = false) => legacy ? demoId(org, key) : 'project_' + demoId(org, key);

/**
 * Every work event the history emits is recorded as delivered (`recordingWorkHistory`): it is history, and the platform
 * worker running it later would apply today's rules, notifications and bindings to it for hours after the company is
 * ready. What its delivery would have made that the demo wants, the Feed's posts, the history writes itself
 * (`HistoryRun.feed`), each project's once the project is done.
 */
export async function generateDemoHistory(ctx: PlatformAuthContext, input: HistoryInput = {}): Promise<HistoryResult> {
  const { recordingWorkHistory } = await import('../../work/engine.js');
  return recordingWorkHistory(() => buildDemoHistory(ctx, input));
}

async function buildDemoHistory(ctx: PlatformAuthContext, input: HistoryInput): Promise<HistoryResult> {
  await prepareDemoClock();
  const started = realTime();
  const now = input.now ?? started;
  const company = input.company?.salesReps ? input.company : await loadCompany(ctx, { profile: input.profile, trades: input.trades });
  const reports = await loadReports(ctx);
  const payments = await loadPayments(ctx, now);
  let plans = planDemoHistory({ now, addresses: reports.addresses, trades: input.trades });
  const summary = summarizePlan(plans, now);
  if (input.stages) plans = input.stages.map(stage => plans.find(p => p.stage === stage)).filter((p): p is ProjectPlan => !!p);
  if (input.limit) plans = plans.slice(0, input.limit);
  const run = new HistoryRun(ctx, company, reports, payments, now);
  run.checkpoints = { ...(input.checkpoints || {}) };
  run.legacyIds = input.legacyIds === true;
  if (payments.warning) run.failures['payments.ready'] = { count: 1, first: payments.warning };
  await run.prepare();
  // The company's channels first: they are written from the plan, so #general and the rest are not empty while the
  // history builds (it takes the better part of an hour).
  if (!input.repair) await run.step('channels', () => atTime(now - 3 * 3_600_000, () => run.companyChannels(plans)));
  let done = 0, created = 0, skipped = 0;
  const queue = [...plans];
  const worker = async () => {
    for (let plan = queue.shift(); plan; plan = queue.shift()) {
      if (input.pause) await onRealClock(() => input.pause!());
      if (await (input.repair ? run.repair(plan) : run.project(plan))) created++; else skipped++;
      input.onProgress?.(++done, plans.length, run.checkpoints);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, input.concurrency ?? 4) }, worker));
  if (!input.repair) await run.step('payments.finish', () => payments.finish());
  // The time clock last, over the jobs just written: six weeks of one hourly group's shifts, their reviews, pay and pay runs.
  if (!input.repair) await run.step('timesheets', () => run.timesheets(plans));
  // The salaried staff's past pay dates, paid, so the next run holds only the days since the last (salaries.ts).
  if (!input.repair) await run.step('salaries', () => run.salaries());
  // Commission on the sales just written: each sold job's Estimator field, what the reps' rules say they earned, and
  // the commission schedule's past pay runs paid (commissions.ts). Only where commission pay is offered.
  if (!input.repair) await run.step('commissions', () => run.commissions(plans));
  // Where those shifts went, for Timesheets › Map (tracking.ts), where Location Tracking is on.
  if (!input.repair) await run.step('tracking', () => run.tracking(plans));
  // What customers said about the finished jobs of the last six months (feedback.ts): the Feedback app's Responses.
  if (!input.repair) await run.step('feedback', () => run.feedbackRequests(plans));
  // No project keeps a report link to an order that was never made (a copy that failed in an earlier run or version).
  await run.step('reports.repair', () => onRealClock(() => reports.repairLinks()));
  // The organization's own activity (not on a project).
  await run.step('feed', () => run.feed(null));
  return { created, skipped, plan: summary, timings_ms: run.timings, step_counts: run.counts, failures: run.failures, adapters: { company: company.real, reports: reports.real, payments: payments.real }, seconds: Math.round((realTime() - started) / 100) / 10 };
}

class HistoryRun {
  timings: Record<string, number> = {};
  /** Project key -> phases finished (`all` when the project is done). */
  checkpoints: Record<string, string[]> = {};
  legacyIds = false;
  counts: Record<string, number> = {};
  failures: Record<string, { count: number; first: string }> = {};
  private personas = new Map<string, PlatformAuthContext>();
  private proposalTemplate = '';
  private stageIds: Partial<Record<StageKey, string>> = {};
  private photos: Buffer[] = [];
  private invitations = new Map<string, string>();
  readonly org: string;
  readonly branch: string;

  constructor(readonly ctx: PlatformAuthContext, readonly company: HistoryCompany, readonly reports: Awaited<ReturnType<typeof loadReports>>, readonly payments: Awaited<ReturnType<typeof loadPayments>>, readonly now: number) {
    this.org = ctx.orgId; this.branch = ctx.branchId || 'default';
  }

  async step<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
    const t = realTime();
    try { return await run(); }
    catch (error: any) {
      const entry = this.failures[name] ||= { count: 0, first: '' };
      entry.count++; if (!entry.first) entry.first = (text(error?.code ? `${error.code}: ${error.message}` : error?.message || error) + (error?.details ? ` ${JSON.stringify(error.details)}` : '')).slice(0, 600);
      return undefined;
    } finally { this.timings[name] = (this.timings[name] || 0) + realTime() - t; this.counts[name] = (this.counts[name] || 0) + 1; }
  }

  async prepare() {
    // Generating materials and pricing work orders read published data (the price book, the measurements): this
    // process registers the providers as a web process does at startup.
    (await import('../../platform/publication/bootstrap.js')).initializePublication();
    // The company's one proposal template, else the library's itemized roofing proposal.
    this.proposalTemplate = this.company.templates.proposal || '';
    if (!this.proposalTemplate) {
      const { ensureDefaultDocumentAssets } = await import('../../documents/library-copies.js');
      await this.step('templates', () => ensureDefaultDocumentAssets(this.org, this.ctx, { refresh: false }));
      const { listDocuments } = await import('../../platform/storage.js');
      const ids = (await listDocuments(this.org, 'document_templates')).map(t => text(t.id));
      const fallback = ids.find(id => id === 'tpl_instant_roofing_detailed') || ids.find(id => id.startsWith('tpl_instant_roofing_')) || '';
      this.proposalTemplate = fallback;
    }
    // Stages: the company's keys, else the board's stages in order.
    this.stageIds = { ...this.company.stages };
    if (!Object.keys(this.stageIds).length && this.company.boardId) {
      const { readScopeTemplate } = await import('../../scopes/storage.js');
      const template = await readScopeTemplate(this.org, this.branch, this.company.boardId).catch(() => null) as JsonObject | null;
      const stages = ((object(object(template?.definition).work_plan).root_nodes as JsonObject[] | undefined)?.[0]?.children as JsonObject[] | undefined || []).map(s => text(s.id));
      const keys: StageKey[] = ['first_call', 'appointment', 'proposal', 'signed', 'scheduled', 'in_production', 'completed'];
      keys.forEach((key, i) => { const id = stages[Math.min(stages.length - 1, Math.round(i * (stages.length - 1) / (keys.length - 1)))]; if (id) this.stageIds[key] = id; });
    }
    // The job photos are the portal's sample exterior shots. This module runs from source (public/v1/development/...)
    // or from the build (public/v1/dist/development/...), so look for public/portal from each ancestor.
    const { readFile, access } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const path = await import('node:path');
    const here = path.dirname(fileURLToPath(import.meta.url));
    const roots = [1, 2, 3, 4, 5].map(up => path.resolve(here, ...Array(up).fill('..'))).concat([process.cwd(), path.resolve(process.cwd(), '..')]);
    let dir = '';
    for (const root of roots) {
      const candidate = path.join(root, 'portal', 'samples', 'full-exterior');
      if (await access(path.join(candidate, 'front.jpg')).then(() => true, () => false)) { dir = candidate; break; }
    }
    for (const name of ['front.jpg', 'back.jpg', 'front-left.jpg', 'back-right.jpg', 'left.jpg', 'front-right.jpg']) {
      const bytes = dir ? await readFile(path.join(dir, name)).catch(() => null) : null;
      if (bytes) this.photos.push(bytes);
    }
    if (!this.photos.length) this.failures['photos.samples'] = { count: 1, first: `No sample job photos found from ${here}.` };
  }

  /** Writes as a member of the company. Sub-users have no login: the owner's access, their name. */
  async persona(userId: string) {
    if (!userId || userId === this.ctx.userId) return this.ctx;
    let found = this.personas.get(userId);
    if (!found) {
      const { readDocument } = await import('../../platform/storage.js');
      const user = await readDocument(this.org, 'users', userId).catch(() => null);
      const data = object(user?.data);
      found = { ...this.ctx, userId, user: { ...object(this.ctx.user), ...data, id: userId }, identity: { ...object(this.ctx.identity), email: text(data.email), name: text(data.name) } } as PlatformAuthContext;
      this.personas.set(userId, found);
    }
    return found;
  }

  who(plan: ProjectPlan, by: PlanTouch['by']) {
    const c = this.company;
    switch (by) {
      case 'rep': return plan.kind === 'repair' ? c.serviceTech || c.salesReps[0]! : c.salesReps[plan.rep % c.salesReps.length] || c.ownerId;
      case 'office': return c.officeManagerId || c.ownerId;
      case 'production': return c.productionManager || c.ownerId;
      case 'owner': return c.gmId || c.ownerId;
      case 'tech': return c.serviceTech || c.ownerId;
      case 'crew': { const w = plan.work.find(w => w.assignee.kind === 'crew'); return w && w.assignee.kind === 'crew' ? this.company.crews[w.assignee.index]?.leadId || c.productionManager : c.productionManager || c.ownerId; }
      default: return c.ownerId;
    }
  }

  /**
   * One project, in phases. A phase that finished is recorded (`checkpoints`), so a run that
   * stopped part-way (the process died) picks the project up at its next phase.
   */
  async project(plan: ProjectPlan): Promise<boolean> {
    const { readDocument } = await import('../../platform/storage.js');
    const projectId = demoProjectId(this.org, plan.key, this.legacyIds);
    const done = new Set(this.checkpoints[plan.key] || []);
    if (done.has('all')) return false;
    const exists = !!(await readDocument(this.org, 'projects', projectId).catch(() => null));
    // Made by a run that stopped before recording it: carry on after the lead.
    if (exists && !done.size) done.add('lead');
    const phase = async (name: string, run: () => Promise<unknown>) => {
      if (done.has(name)) return;
      await run();
      done.add(name);
      this.checkpoints[plan.key] = [...done];
    };
    const rep = this.who(plan, 'rep');
    const name = `${plan.customer.first} ${plan.customer.last}`;
    const scope = plan.kind === 'repair' ? 'Roof repair' : plan.trades.length === 1 ? { roofing: 'Roof replacement', gutters: 'Gutters', siding: 'Siding' }[plan.trades[0]!] : plan.trades.map(t => ({ roofing: 'Roof', gutters: 'gutters', siding: 'siding' })[t]).join(' + ');
    const street = plan.address.address.split(',')[0];
    let created = false;

    // 1. The lead arrives.
    await phase('lead', async () => {
      const lead = await this.step('lead', () => this.past(plan.lead_at, async () => {
        const { receiveLead } = await import('../../leads/receive.js');
        return receiveLead(this.org, {
          branch_id: this.branch, project_id: projectId,
          source: { kind: plan.source, label: SOURCE_LABELS[plan.source] || plan.source },
          contacts: [{ first_name: plan.customer.first, last_name: plan.customer.last, name, email: plan.customer.email, phone: plan.customer.phone }],
          address: plan.address.address, title: `${plan.customer.last} — ${scope}`,
          summary: plan.kind === 'repair' ? 'Roof leak / repair request' : `${scope} estimate request`,
          // A report address carries its point; one with only a street is looked up on save (projects/location.ts).
          project_data: { ...(Number.isFinite(plan.address.lat) && Number.isFinite(plan.address.lng) ? { lat: plan.address.lat, lng: plan.address.lng } : {}), assigned_user_id: rep, sales_rep_id: rep, project_type: 'residential', property_type: 'residential', estimated_value: plan.total, tags: [plan.kind === 'repair' ? 'Repair' : 'Replacement', ...plan.trades.map(t => t[0]!.toUpperCase() + t.slice(1))], demo_history: { key: plan.key, stage: plan.stage } },
          notification: false
        });
      }));
      if (!lead) throw new Error('lead');
      created = true;
    }).catch(() => null);
    if (!done.has('lead')) return false;
    const planId = await this.boardPlan(projectId);
    // With production boards, a sale's stages are on the Sales board and the job's on each of its trades' boards.
    const split = !!Object.keys(this.company.productionBoards || {}).length;
    const moveTo = async (board: { planId: string; templateId: string }, key: StageKey, by: string) => {
      const id = this.stageIds[key]; if (!board.planId || !id) return;
      // Earlier stages are done and this one is under way: the board and stats read the first active stage, as for
      // any organization's work. Never a manual override: it marks the card MANUAL and outranks the canceled column a
      // lost sale belongs in. (This process runs no work engine, so the stage is started here rather than by one.)
      await this.completeStagesBefore(board.planId, id, by);
      await this.startStage(board.planId, id, by);
      // The organization's default checklists for this stage (Checklist settings), as its stage automation adds them.
      await this.stageChecklists(projectId, board.templateId, id);
    };
    const stage = (key: StageKey, at: string, by: string) => this.step('stage', () => this.past(at, async () => {
      if (!split || SALES_STAGE_KEYS.includes(key)) return moveTo({ planId, templateId: this.company.boardId }, key, by);
      for (const board of await this.productionPlans(projectId)) await moveTo(board, key, by);
    }));
    /** One trade's production board: its own install dates. */
    const tradeStage = (trade: Trade, key: StageKey, at: string, by: string) => this.step('stage', () => this.past(at, async () => {
      for (const board of (await this.productionPlans(projectId)).filter(b => b.trade === trade)) await moveTo(board, key, by);
    }));

    // 2. First call and the appointment.
    await phase('front', async () => {
      await stage('first_call', plan.lead_at, this.company.officeManagerId || rep);
      if (plan.contacted_at) await this.step('call', () => this.past(plan.contacted_at!, () => this.call(plan, projectId, rep, name, '', 'first')));
      if (plan.appointment_at) {
        await this.step('appointment', () => this.past(plan.contacted_at!, () => this.event(projectId, {
          id: demoId(this.org, `${plan.key}:appointment`), title: plan.kind === 'repair' ? `Repair visit — ${plan.customer.last}` : `Inspection — ${plan.customer.last}`,
          // A repair visit is the service tech's (Production), a sales inspection the rep's.
          event_type_default_id: plan.kind === 'repair' ? 'project_work' : 'sales_appointment', start_at: plan.appointment_at, end_at: plus(plan.appointment_at!, 90 * MIN),
          assigned_user_ids: [rep], resource_refs: [{ kind: 'user', id: rep, role: 'assignee' }], customer_visible: true,
          confirmation: { required: false }, notes: `Meet ${plan.customer.first} at ${street}.`
        }, plan.appointment_at! < new Date(this.now).toISOString())));
        await stage('appointment', plan.contacted_at!, rep);
        // The rep finishes a recent past sales appointment with the disposition flow (docs/architecture/sales-app.md).
        const visitEnd = plus(plan.appointment_at!, 90 * MIN);
        if (plan.kind !== 'repair' && visitEnd < new Date(this.now).toISOString() && +new Date(this.now) - +new Date(visitEnd) < DISPOSITION_DAYS * 86_400_000) {
          await this.step('disposition', () => this.past(visitEnd, () => this.disposition(plan, projectId, rep)));
        }
      }
    });
    // 3. Inspection: the measurement report.
    await phase('report', async () => {
      if (!plan.report || !plan.address.key || plan.address.key.startsWith('fallback')) return;
      // Upcoming appointments have their report already (ordered ahead of the visit).
      const when = plan.inspected_at || plus(plan.contacted_at || plan.lead_at, 3 * 3_600_000);
      const repUser = object((await this.persona(rep)).user);
      // On the real clock: the report's own dates are its options, and copying its files to object storage is a
      // signed request that a shifted clock would make the store refuse ("request time too skewed").
      await this.step('report', () => onRealClock(() => this.reports.attach(projectId, plan.address.key, { completedAt: when, orderedAt: plus(when, -26 * 3_600_000) < plan.lead_at ? plan.lead_at : plus(when, -26 * 3_600_000), orderedBy: { id: rep, email: text(repUser.email), name: text(repUser.name) } })));
      await this.step('report.photo_date', () => this.datePhotos(projectId, when));
    });
    // 4. Proposal, presented or sent; signed or lost.
    const documentId = plan.proposal_at ? demoId(this.org, `${plan.key}:proposal`) : '';
    await phase('proposal', async () => {
      if (!plan.proposal_at) return;
      await this.step('proposal', () => this.past(plan.proposal_at!, () => this.proposal(plan, projectId, rep, name)));
      await stage('proposal', plan.proposal_at, rep);
    });
    await phase('outcome', async () => {
      if (plan.signed_at && documentId) await this.step('sign', () => this.past(plan.signed_at!, () => this.sign(plan, documentId, rep, name)));
      if (plan.signed_at) {
        await this.step('won', () => this.past(plan.signed_at!, async () => {
          const { setOpportunityOutcome } = await import('../../work/opportunities.js');
          await setOpportunityOutcome(this.org, { project_id: projectId, outcome: 'won', actor_user_id: rep });
        }));
        await stage('signed', plan.signed_at, rep);
        // Sold: the sale is done, and the Sales board's Signed stage starts each of the job's trades' production
        // boards (its bindings, as the work engine runs them).
        if (split && planId) {
          await this.step('sold', () => this.past(plus(plan.signed_at!, 5 * MIN), async () => {
            await this.finishPlan(planId, rep, 'Sold');
            await this.startProduction(planId, projectId, rep);
          }));
        }
      }
      if (plan.lost_at) {
        await this.step('lost', () => this.past(plan.lost_at!, async () => {
          const { setOpportunityOutcome } = await import('../../work/opportunities.js');
          await setOpportunityOutcome(this.org, { project_id: projectId, outcome: 'lost', reason: plan.lost_reason || '', actor_user_id: rep });
        }));
      }
    });
    // 5. Production: hand-off, materials, checklist, schedule, portal, completion.
    await phase('production', async () => {
      if (!plan.handed_at) return;
      // The signed proposal's materials, generated as the office would with Generate materials, and the work order
      // priced on each assignee's pay sheet: what the job costs, so its margin is real. Every list comes from the
      // formulas (the document's recipe, the pay sheets); the history types no list of its own.
      // Only a replacement: the proposal's recipe orders the materials on its accepted lines (each trade's scope
      // piece, built as the line-items step builds it); a repair's one line of work has none to order.
      if (documentId && plan.kind !== 'repair') await this.step('materials.generate', () => this.past(plan.materials_at!, () => this.generateMaterials(projectId)));
      await this.step('work_order', () => this.past(plan.materials_at!, () => this.workOrder(plan, projectId)));
      await this.step('checklist', () => this.past(plan.materials_at!, () => this.checklist(plan, projectId)));
      for (const [i, work] of plan.work.entries()) {
        await this.step('schedule', () => this.past(plan.scheduled_at!, () => this.event(projectId, {
          id: demoId(this.org, `${plan.key}:work:${i}`), title: `${{ roofing: plan.kind === 'repair' ? 'Roof repair' : 'Roof replacement', gutters: 'Gutter install', siding: 'Siding install' }[work.trade]} — ${plan.customer.last}`,
          event_type_default_id: 'project_work', start_at: work.start_at, end_at: work.end_at, customer_visible: true, customer_show_crew: true,
          ...this.assignee(work.assignee)
        }, work.end_at < new Date(this.now).toISOString())));
      }
      // What the crew must know about the job: a note the office pins for them, on the job's home in the field app.
      await this.step('crew_note', () => this.past(plan.scheduled_at!, () => this.crewNote(plan, projectId)));
      await stage('materials', plan.materials_at!, this.company.productionManager || rep);
      await stage('scheduled', plan.scheduled_at!, this.company.productionManager || rep);
      if (plan.portal_at) await this.step('portal', () => this.past(plan.portal_at!, () => this.portal(plan, projectId, name)));
      // Jobs still under way talk on their project channel; finished ones said what they needed to in notes.
      if (!plan.completed_at && +new Date(plan.scheduled_at!) > this.now - 45 * 86_400_000) await this.step('project_thread', () => this.projectThread(plan, projectId));
      const start = plan.work[0]?.start_at;
      if (start && +new Date(start) <= this.now) {
        if (!split) await stage('in_production', start, this.company.productionManager || rep);
        // Each trade's board is in production from its own first install day.
        else for (const trade of plan.trades) {
          const first = plan.work.filter(w => w.trade === trade).map(w => w.start_at).sort()[0];
          if (first && +new Date(first) <= this.now) await tradeStage(trade, 'in_production', first, this.company.productionManager || rep);
        }
        // The crew goes through the safety checklist on the morning of each install day, and signs it.
        await this.step('safety', () => this.safety(plan, projectId));
      }
    });
    await phase('complete', async () => {
      if (!plan.completed_at) return;
      await this.step('complete', () => this.past(plan.completed_at!, () => this.complete(plan, projectId)));
      await stage('completed', plan.completed_at, this.company.productionManager || rep);
      // The job is done: its board finishes too, so its completion date is a fact stats and the assistant read. With
      // production boards that is when it is closed out (paid in full); until then it waits in Completed.
      const pm = this.company.productionManager || rep;
      if (!split) { if (planId) await this.step('finish', () => this.past(plus(plan.completed_at!, 5 * MIN), () => this.finishPlan(planId, pm))); }
      else {
        const closed = closedOutAt(plan, this.now);
        if (closed) {
          await stage('closed_out', closed, pm);
          await this.step('finish', () => this.past(plus(closed, 5 * MIN), async () => { for (const board of await this.productionPlans(projectId)) await this.finishPlan(board.planId, pm, 'Closed out'); }));
        }
      }
      // What the customer asked to have done after the install, on their punch list; most of it done since.
      await this.step('punch', () => this.punchList(plan, projectId));
    });
    // 6. Money: invoices on the schedule, payments when they came in.
    await phase('money', async () => {
      if (plan.invoices.length && documentId) await this.step('receivables', () => this.money(plan, projectId, name));
    });
    // 7. Notes, follow-ups and to-dos along the way.
    await phase('touches', async () => {
      for (const [i, touch] of plan.touches.entries()) {
        if (touch.kind === 'todo') await this.step('todo', () => this.past(+new Date(touch.at) > this.now ? this.now - 3_600_000 : touch.at, () => this.todo(plan, projectId, touch)));
        else if (touch.kind === 'note') await this.step('note', () => this.past(touch.at, () => this.note(projectId, this.who(plan, touch.by), touch.text)));
        else if (touch.kind === 'call' && touch.at !== plan.contacted_at) await this.step('call', () => this.past(touch.at, () => this.call(plan, projectId, this.who(plan, touch.by), name, touch.text, String(i))));
      }
    });
    // 8. Its Feed posts, last: after every write, so a photo's post has the date the history gave it (datePhotos).
    await phase('feed', () => this.step('feed', () => this.feed(projectId)));
    done.add('all');
    this.checkpoints[plan.key] = ['all'];
    return created || exists;
  }

  /** The feedback requests of the finished jobs of the last six months, and what their customers did with them. */
  async feedbackRequests(plans: ProjectPlan[]) {
    const { seedDemoFeedback } = await import('./feedback.js');
    return seedDemoFeedback({
      orgId: this.org, branchId: this.branch, now: this.now, plans,
      projectId: plan => demoProjectId(this.org, plan.key, this.legacyIds),
      repName: async plan => plan.kind === 'repair' ? '' : text(object((await this.persona(this.who(plan, 'rep'))).user).name)
    });
  }

  /**
   * Retries what a finished run may have lost to a refused storage request: the measurement report (attaching one
   * that is already there does nothing) and the completed job's photos (same ids, so they replace themselves; finished
   * checklist items are left). Returns whether the project was there to repair.
   */
  async repair(plan: ProjectPlan): Promise<boolean> {
    const { readDocument } = await import('../../platform/storage.js');
    const projectId = demoProjectId(this.org, plan.key, this.legacyIds);
    const project = await readDocument(this.org, 'projects', projectId).catch(() => null);
    if (!project) return false;
    if (plan.report && plan.address.key && !plan.address.key.startsWith('fallback')) {
      const rep = this.who(plan, 'rep');
      const when = plan.inspected_at || plus(plan.contacted_at || plan.lead_at, 3 * 3_600_000);
      const repUser = object((await this.persona(rep)).user);
      await this.step('report', () => onRealClock(() => this.reports.attach(projectId, plan.address.key, { completedAt: when, orderedAt: plus(when, -26 * 3_600_000) < plan.lead_at ? plan.lead_at : plus(when, -26 * 3_600_000), orderedBy: { id: rep, email: text(repUser.email), name: text(repUser.name) } })));
    }
    if (plan.completed_at) {
      // The job photos, not the report's satellite image: both of this history's photos are on the project.
      const photos = JSON.stringify(object(project.data).photos || []);
      const missing = [0, 1].some(i => !photos.includes(demoId(this.org, `${plan.key}:photo:${i}`)));
      if (missing) await this.step('complete', () => atTime(plan.completed_at!, () => this.complete(plan, projectId)));
    }
    await this.step('feed', () => this.feed(projectId));
    return true;
  }

  /**
   * The Feed posts the platform worker would have made delivering a project's activity events (`recordFeedEvent`: one
   * per activity, one per project photo), in the order they happened, dated when they happened. `null`: the
   * organization's activity on no project. A post that is already there is left (safe to run again).
   */
  async feed(projectId: string | null) {
    const { listEventRecords } = await import('../../work/storage.js');
    const { recordFeedEvent } = await import('../../channels/feed.js');
    const events: JsonObject[] = [];
    for (let before = ''; ;) {
      const page = await listEventRecords(this.org, { visibility: 'activity', limit: 500, ...(projectId ? { project_id: projectId } : { no_project: true }), ...(before ? { before } : {}) });
      events.push(...page);
      if (page.length < 500) break;
      before = text(page[page.length - 1]!.created_at);
    }
    for (const event of events.reverse()) await recordFeedEvent(event);
  }

  /**
   * The report's satellite photo was saved on the real clock (the copy is a signed storage request), so it would lead
   * the feed as "added today" on every job. It is dated when the report was delivered, on the media and on the project.
   */
  async datePhotos(projectId: string, at: string) {
    const { readDocument, mutateMediaDescriptionMetadata } = await import('../../platform/storage.js');
    const { updateProjectData } = await import('../../platform/project_document_mutation.js');
    const photos = (object((await readDocument(this.org, 'projects', projectId)).data).photos as unknown[] | undefined || []).map(object);
    const satellite = (p: JsonObject) => text(object(p.metadata).source) === 'satellite_top_down' || text(p.media_id || p.id).startsWith('satellite_');
    const ids = photos.filter(satellite).map(p => text(p.media_id || p.id)).filter(Boolean);
    if (!ids.length) return;
    for (const id of ids) await mutateMediaDescriptionMetadata(this.org, id, metadata => text(metadata.uploaded_at) === at ? null : { ...metadata, uploaded_at: at });
    await updateProjectData(this.org, projectId, data => ({ ...object(data), photos: (object(data).photos as unknown[] | undefined || []).map(raw => { const p = object(raw); return satellite(p) ? { ...p, uploaded_at: at, metadata: { ...object(p.metadata), uploaded_at: at } } : raw; }) }));
  }

  /**
   * Runs at a planned time, but never after launch: a job scheduled for next week was scheduled, given its materials
   * and moved on the board before now. Its own dates (the install on the calendar) stay in the future; what the office
   * did about it is history, never feed activity from tomorrow.
   */
  past<T>(when: string | number, run: () => Promise<T>) {
    const latest = this.now - 20 * MIN;
    return atTime(+new Date(when) > latest ? latest : when, run);
  }

  async boardPlan(projectId: string) {
    const { listPlanRecords } = await import('../../work/storage.js');
    const plans = await listPlanRecords(this.org, { project_id: projectId });
    const board = plans.find(p => text(p.template_id) === this.company.boardId) || plans.find(p => p.sales === true) || plans[0];
    return text(board?.id);
  }

  /** The job's production plans, one per trade board it is on. */
  async productionPlans(projectId: string) {
    const { listPlanRecords } = await import('../../work/storage.js');
    const boards = Object.entries(this.company.productionBoards || {}) as [Trade, string][];
    const plans = await listPlanRecords(this.org, { project_id: projectId });
    return boards.flatMap(([trade, templateId]) => plans.filter(p => text(p.template_id) === templateId && text(p.status) !== 'canceled').map(p => ({ trade, templateId, planId: text(p.id) })));
  }

  /**
   * What the Sales board does when its Signed stage completes: each `scopes.activateTemplate.v1` binding there whose
   * conditions match the project starts that board, under the same key the engine uses, so the engine running the
   * same binding later starts nothing twice. Read from the board, so an owner's rewiring is what the history follows.
   */
  async startProduction(planId: string, projectId: string, by: string) {
    const { listNodeRecords } = await import('../../work/storage.js');
    const { readDocument } = await import('../../platform/storage.js');
    const { readScopeTemplate } = await import('../../scopes/storage.js');
    const { instantiateScopeTemplateWorkPlan } = await import('../../scopes/service.js');
    const { evaluateConditions } = await import('../../work/conditions.js');
    const signedId = this.stageIds.signed;
    const node = (await listNodeRecords(this.org, { plan_id: planId })).find(n => text(n.template_node_id || n.id) === signedId);
    const project = { id: projectId, ...object((await readDocument(this.org, 'projects', projectId)).data) };
    const bindings = ((object(node?.automation_bindings).onCompleted as unknown[] | undefined) || []).map(object)
      .filter(b => text(b.automation) === 'scopes.activateTemplate.v1' && b.enabled !== false && evaluateConditions(object(b.conditions), { project, node, plan: { id: planId, project_id: projectId } }));
    for (const binding of bindings) {
      const input = object(binding.input), templateId = text(input.template_id);
      if (!templateId) continue;
      const template = await readScopeTemplate(this.org, this.branch, templateId).catch(() => null);
      if (!template) continue;
      await instantiateScopeTemplateWorkPlan(this.org, {
        project_id: projectId, branch_id: this.branch, template, source_type: 'scope_transition', source_id: planId,
        source_key: `scope_transition:${projectId}:${templateId}:${text(input.instance_key)}`,
        context: { activated_by_plan_id: planId, activated_by_node_id: text(node?.id), activated_by_event: 'work.node.completed', actor_user_id: by }
      });
    }
  }

  async completeStagesBefore(planId: string, stageId: string, by: string) {
    const { listNodeRecords } = await import('../../work/storage.js');
    const { transitionWorkNode } = await import('../../work/service.js');
    // The board's own order (sort_order), never the order of `stageIds`' keys: the company record comes back from
    // Postgres jsonb with its keys sorted by length, which once put Completed before First call.
    const nodes = (await listNodeRecords(this.org, { plan_id: planId })).filter(n => text(n.terminology_key).endsWith('stage'))
      .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
    const target = nodes.findIndex(n => text(n.template_node_id || n.id) === stageId);
    for (const [at, node] of nodes.entries()) {
      if (target < 0 || at >= target || ['completed', 'canceled', 'skipped'].includes(text(node.status))) continue;
      await transitionWorkNode(this.org, text(node.id), 'completed', { actor_user_id: by, reason: 'Moved on the board' });
    }
  }

  async startStage(planId: string, stageId: string, by: string) {
    const { listNodeRecords } = await import('../../work/storage.js');
    const { transitionWorkNode } = await import('../../work/service.js');
    const node = (await listNodeRecords(this.org, { plan_id: planId })).find(n => text(n.terminology_key).endsWith('stage') && text(n.template_node_id || n.id) === stageId);
    if (!node || ['active', 'completed', 'canceled', 'skipped'].includes(text(node.status))) return;
    await transitionWorkNode(this.org, text(node.id), 'active', { actor_user_id: by, reason: 'Moved on the board' })
      .catch(() => transitionWorkNode(this.org, text(node.id), 'ready', { actor_user_id: by, reason: 'Moved on the board' }));
  }

  async finishPlan(planId: string, by: string, reason = 'Job complete') {
    const { listNodeRecords } = await import('../../work/storage.js');
    const { transitionWorkNode } = await import('../../work/service.js');
    const nodes = await listNodeRecords(this.org, { plan_id: planId });
    // Stages in board order; the phase above them completes with its last child.
    for (const node of nodes.filter(n => text(n.terminology_key).endsWith('stage')).sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))) {
      if (['completed', 'canceled', 'skipped'].includes(text(node.status))) continue;
      await transitionWorkNode(this.org, text(node.id), 'completed', { actor_user_id: by, reason }).catch(async () => transitionWorkNode(this.org, text(node.id), 'skipped', { actor_user_id: by, reason }));
    }
  }

  assignee(a: ProjectPlan['work'][number]['assignee']): JsonObject {
    if (a.kind === 'crew') {
      const crew = this.company.crews[a.index % Math.max(1, this.company.crews.length)];
      return crew ? { resource_refs: [{ kind: 'resource_group', id: crew.id, name: crew.name, role: 'crew' }], assigned_user_ids: crew.memberIds } : {};
    }
    if (a.kind === 'sub') {
      const subs = this.company.subs[a.trade];
      const sub = subs[a.index % Math.max(1, subs.length)];
      return sub ? { resource_refs: [{ kind: 'organization_connection', id: sub.id, name: sub.name, role: 'crew' }] } : {};
    }
    const tech = this.company.serviceTech;
    return tech ? { resource_refs: [{ kind: 'user', id: tech, role: 'assignee' }], assigned_user_ids: [tech] } : {};
  }

  async event(projectId: string, event: JsonObject, past: boolean) {
    const { saveProjectScheduleEvent } = await import('../../platform/api.js');
    // A past event is already done: no lifecycle notices or confirmations fire for it later.
    const named = await this.namedRefs(event);
    const body = past ? { ...named, status: 'completed', completed_at: event.end_at, completed_emitted_at: event.end_at } : named;
    try {
      return await saveProjectScheduleEvent(this.org, projectId, this.ctx, { branch_id: this.branch, event: body });
    } catch (error: any) {
      // An assignee the event type's policy refuses (a fallback company without the sales role, say)
      // falls back to the owner, then to unassigned, and the run notes it.
      if (error?.code !== 'event_assignment_not_allowed') throw error;
      const note = this.failures[`event.assignee_refused.${text(body.event_type_default_id)}`] ||= { count: 0, first: text(JSON.stringify({ rejected: error.details?.rejected, rules: error.details?.policy?.rules })).slice(0, 500) };
      note.count++;
      try { return await saveProjectScheduleEvent(this.org, projectId, this.ctx, { branch_id: this.branch, event: await this.namedRefs({ ...body, assigned_user_ids: [this.ctx.userId], resource_refs: [{ kind: 'user', id: this.ctx.userId, role: 'assignee' }] }) }); }
      catch { return saveProjectScheduleEvent(this.org, projectId, this.ctx, { branch_id: this.branch, event: { ...body, assigned_user_ids: [], resource_refs: [] } }); }
    }
  }

  /** A person on an event is shown by the name on their ref, as a crew's is; without one the calendar shows the id. */
  async namedRefs(event: JsonObject) {
    const refs = Array.isArray(event.resource_refs) ? event.resource_refs.map(object) : [];
    if (!refs.some(r => text(r.kind) === 'user' && !text(r.name))) return event;
    return { ...event, resource_refs: await Promise.all(refs.map(async r => text(r.kind) !== 'user' || text(r.name) ? r : { ...r, name: text(object((await this.persona(text(r.id))).user).name) || text(object((await this.persona(text(r.id))).user).email) })) };
  }

  /** "Finish the appointment" (flow_template/sales_disposition) played as the rep, its answers from the plan. No work
   *  engine runs here, so its effects (to-dos, lost) stay with the steps that record them. */
  async disposition(plan: ProjectPlan, projectId: string, rep: string) {
    const flows = await import('../../flows/runs.js');
    const id = demoId(this.org, `${plan.key}:disposition`);
    const auth = await this.persona(rep);
    if (await flows.readRunView(auth, id).catch(() => null)) return;
    let view: any = await flows.startRun(auth, { flow_id: 'sales_disposition', source: { kind: 'project', project_id: projectId } }, { id });
    const pick = <T,>(list: T[], n: number) => list.filter((_, i) => (plan.index + i) % n === 0).slice(0, 2);
    const lostEarly = !!plan.lost_at && !plan.proposal_at;
    const reason = text(plan.lost_reason).toLowerCase();
    // Answers by step: where the flow goes is read from the project as it stands at the end of the visit.
    const lostReason = { lost_reason: reason.includes('insurance') ? 'insurance_denied' : reason.includes('wait') ? 'not_ready' : reason.includes('no-show') ? 'no_decision' : 'other' };
    const byStep: Record<string, JsonObject> = {
      how_it_went: { tactics: pick(['roof_photos', 'damage_found', 'good_better_best', 'warranty', 'financing', 'insurance_help'], 3), selling_points: pick(['warranty', 'reputation', 'materials', 'price', 'crew', 'financing'], 3),
        objections: lostEarly ? ['timing'] : pick(['price', 'other_quotes', 'decision_maker', 'none'], 2), notes: plan.touches.find(t => t.kind === 'note')?.text || '' },
      no_proposal: { decision_no_proposal: lostEarly ? 'lost' : 'send' },
      proposal_out: { decision_proposal: plan.lost_at ? 'lost' : 'deciding' },
      send: { send_by: (plan.proposal_at || plus(plan.appointment_at!, 2 * 86_400_000)).slice(0, 10) },
      deciding: { call_back_on: plus(plan.appointment_at!, 3 * 86_400_000).slice(0, 10) },
      lost: lostReason,
      sold: {}
    };
    for (let i = 0; i < 6 && view.run.status === 'open'; i++) {
      view = await flows.advanceRun(auth, id, { step_id: view.run.step_id, answers: byStep[view.run.step_id] || {}, revision: view.run.revision });
    }
  }

  async call(plan: ProjectPlan, projectId: string, userId: string, name: string, notes = '', which = 'first') {
    const store = await import('../../comms/calls/storage.js');
    const id = demoId(this.org, `${plan.key}:call:${which}`);
    if (await store.readCall(this.org, id).catch(() => null)) return;
    const connected = new Date(Date.now() + 20_000).toISOString(), ended = new Date(Date.now() + (3 + plan.index % 9) * MIN).toISOString();
    await store.insertCall({ id, organization_id: this.org, branch_id: this.branch, project_id: projectId, owner_user_id: userId, mode: 'external', direction: 'outbound', state: 'ended', customer_number: plan.customer.phone, customer_name: name, metadata: { purpose: 'Customer call', demo_history: true } });
    await store.patchCall(this.org, id, { notes: notes || plan.touches.find(t => t.kind === 'call')?.text || 'Spoke with the homeowner.', connected_at: connected, ended_at: ended, wrap_up_state: 'saved' });
  }

  async note(projectId: string, userId: string, body: string) {
    const channels = await import('../../channels/storage.js');
    const { ensureProjectChannelRecord, postMessage } = await import('../../channels/service.js');
    const channel = await ensureProjectChannelRecord(this.org, projectId, '', this.ctx.userId);
    await channels.upsertChannelMember({ organization_id: this.org, channel_id: channel.id, user_id: userId, role: 'member' });
    await postMessage(await this.persona(userId), channel.id, { text: body, project_note: true, client_msg_id: demoId(this.org, `${projectId}:note:${body}`) });
  }

  /** A note pinned for the crew (a project note pinned by the production manager, who manages projects). */
  async crewNote(plan: ProjectPlan, projectId: string) {
    const channels = await import('../../channels/storage.js');
    const { ensureProjectChannelRecord, postMessage } = await import('../../channels/service.js');
    const userId = this.company.productionManager || this.company.officeManagerId || this.company.ownerId;
    const channel = await ensureProjectChannelRecord(this.org, projectId, '', this.ctx.userId);
    await channels.upsertChannelMember({ organization_id: this.org, channel_id: channel.id, user_id: userId, role: 'member' });
    const body = crewNoteText(plan);
    await postMessage(await this.persona(userId), channel.id, { text: body, project_note: true, pin: true, client_msg_id: demoId(this.org, `${projectId}:crew-note`) });
  }

  async todo(plan: ProjectPlan, projectId: string, touch: PlanTouch) {
    const { createTodo } = await import('../../work/todos.js');
    const userId = this.who(plan, touch.by);
    const due = +new Date(touch.at) > this.now ? touch.at : new Date(this.now + 86_400_000).toISOString();
    const result = await createTodo(this.org, { id: demoId(this.org, `${plan.key}:todo:${touch.text}`), project_id: projectId, title: touch.text, assigned_user_ids: [userId], due_at: due }, await this.persona(userId));
    // Production to-dos for finished jobs were done before the install.
    const nodeId = text(object(result.todo).id);
    if (plan.completed_at && nodeId) {
      const { transitionWorkNode } = await import('../../work/service.js');
      await atTime(plus(plan.work[0]?.start_at || plan.completed_at, -20 * 3_600_000), () => transitionWorkNode(this.org, nodeId, 'completed', { actor_user_id: userId, reason: 'Done' }));
    }
  }

  async proposal(plan: ProjectPlan, projectId: string, rep: string, name: string) {
    const { createDocumentInstance, sendDocument } = await import('../../documents/service.js');
    const ctx = await this.persona(rep);
    const template = this.proposalTemplate;
    if (!template) throw new Error('No proposal template.');
    const id = demoId(this.org, `${plan.key}:proposal`);
    const { readDocumentInstance } = await import('../../documents/storage.js');
    if (await readDocumentInstance(this.org, id).catch(() => null)) return id; // a resumed run: already made
    const book = this.company.pricebook;
    const summary = plan.lines.map((l, i) => {
      // The company's own price book item for the line; siding is sold per square (100 ft²).
      const key = (plan.kind === 'repair' ? ['demo_repair_flashing', 'demo_repair_service_call'] : PRICEBOOK_KEYS[l.trade]).find(k => book[l.trade]?.[k]);
      const perSquare = l.unit === 'sqft' && key && !key.includes('removal');
      const quantity = perSquare ? Math.round(l.quantity / 10) / 10 : l.quantity, unit = perSquare ? 'sq' : l.unit, unit_price = perSquare ? Math.round(l.total / quantity * 100) / 100 : l.unit_price;
      return { id: `${l.trade}_${i}`, name: l.label, quantity, unit, unit_price, ...(key ? { pricebook_ref: { item_id: book[l.trade]![key] } } : {}) } as JsonObject;
    });
    // A repair is one line of work; a replacement's lines are built as the proposal's line-items step builds them.
    const items = plan.kind === 'repair' ? summary : await this.replacementLines(plan, projectId, ctx, summary);
    // Replacements use the template's own deposit schedule (40 / 30 / 30); a repair is due when done.
    const schedule = plan.kind === 'repair' ? [{ id: 'full_1', label: 'Due on completion', kind: 'percent', percent: 100, payment_kind: 'final', due_rule: 'project_completion' }]
      : this.company.paymentSchedule;
    await createDocumentInstance(this.org, projectId, { id, document_type: 'proposal', template_id: template, title: `${plan.kind === 'repair' ? 'Repair' : 'Proposal'} — ${street(plan)}`, params: { scope_items: items, ...(plan.kind === 'repair' ? {} : { scope_pieces: plan.trades.map(trade => SCOPE_PIECES[trade]) }), payment_schedule: schedule }, metadata: { demo_history: true } }, ctx, { createOnly: true });
    // Out to the customer with no portal link and no PDF: the history sends nothing.
    const sent = await sendDocument(this.org, id, { recipients: [{ name, email: plan.customer.email, role: 'customer', signer_id: 'customer' }], include_portal: false, include_pdf: false,
      // Expiry on the real clock: the platform's signing sweep runs on it and would expire a backdated one at once.
      expires_at: new Date(realTime() + 120 * 86_400_000).toISOString(), consent_contact: 'office@example.test', message: '' }, ctx);
    const token = text((sent.signing?.invitations || []).map(i => object(i).token).find(Boolean));
    if (token) this.invitations.set(id, token);
    const title = `${plan.kind === 'repair' ? 'Repair' : 'Proposal'} — ${street(plan)}`;
    await this.email(plan, projectId, 'proposal', `Proposal: ${title}`, `Hi ${plan.customer.first},

Your proposal is ready to review.`, rep);
    return id;
  }

  /**
   * A replacement's lines as the line-items step builds them: each trade's scope piece generated from the price book
   * and the job's measurements (the roof as Good / Better / Best, with the option this customer picks), so the signed
   * scope names every material the job takes and Generate materials orders them. The plan sets what each trade sells
   * for (the revenue profile), so its lines are priced to that figure, in proportion to the price book. A trade the
   * price book cannot build keeps its one summary line.
   */
  async replacementLines(plan: ProjectPlan, projectId: string, ctx: PlatformAuthContext, summary: JsonObject[]): Promise<JsonObject[]> {
    const { generatePieceScope } = await import('../../pricebook/scope-generation.js');
    const { readOrganizationPricebook } = await import('../../pricebook/storage.js');
    const catalog = (await readOrganizationPricebook(this.org)).catalog as unknown as JsonObject;
    const measured = await this.jobMeasurements(plan, projectId, ctx);
    return plan.lines.map((line, i) => {
      const piece = SCOPE_PIECES[line.trade];
      let root: JsonObject;
      try { root = generatePieceScope(catalog, text(piece.template_id), measured, text(piece.variant)); } catch { return summary[i]!; }
      dropUnresolved(root);
      if (text(piece.variant) === 'options') chooseOption(root, roofOption(plan));
      if (!priceTo(root, line.total)) return summary[i]!;
      return { ...root, id: `${line.trade}_${i}`, name: text(piece.name) || text(root.name), scope_template_id: text(piece.template_id) };
    });
  }

  /**
   * What the estimate prices from: the project's measurement report, else the plan's own figures (a job with no
   * report), in the keys scope generation reads. Gutters and siding are the plan's (the report's eaves for gutters).
   */
  async jobMeasurements(plan: ProjectPlan, projectId: string, ctx: PlatformAuthContext): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    if (plan.report) {
      const { effectiveProjectMeasurements } = await import('../../platform/publication/firstmeasure-datasets.js');
      const { userPublicationContext } = await import('../../platform/publication/context.js');
      const result = await effectiveProjectMeasurements(userPublicationContext(ctx, { projectId }), projectId).catch(() => null);
      const measurements = result?.status === 'ready' ? object(object(result.value).measurements) : {};
      for (const [key, entry] of Object.entries(measurements)) {
        const value = object(entry).value;
        if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
      }
    }
    const waste = Number(plan.address.waste_percent) >= 0 && plan.address.waste_percent != null ? Number(plan.address.waste_percent) : 0;
    out.wastePercent = waste;
    const sold = (trade: Trade) => plan.lines.find(l => l.trade === trade)?.quantity;
    // The plan sold the roof with its waste; the price book adds the waste back.
    if (!(out.roofSquares! > 0) && sold('roofing')) out.roofSquares = Math.round(sold('roofing')! / (1 + waste / 100) * 100) / 100;
    if (sold('gutters')) {
      out.gutterLf = sold('gutters')!;
      // Reports do not measure downspouts: the estimator's count, one 10 ft downspout per 35 ft of gutter, at least two.
      if (!(out.downspoutLf! > 0)) out.downspoutLf = Math.max(2, Math.ceil(out.gutterLf / 35)) * 10;
    }
    if (sold('siding')) out.wallNetArea = sold('siding')!;
    return out;
  }

  async sign(plan: ProjectPlan, documentId: string, rep: string, name: string) {
    const signing = await import('../../documents/signing/service.js');
    const { signingStore } = await import('../../documents/signing/store.js');
    const { readDocumentInstance } = await import('../../documents/storage.js');
    const doc = await readDocumentInstance(this.org, documentId);
    const store = await import('../../documents/signing/store.js');
    const packageId = text(object(doc.signing).package_id) || text((await signingStore().prepare("SELECT id FROM document_signing_packages WHERE organization_id=? AND document_id=? AND status IN ('open','completed') ORDER BY updated_at DESC LIMIT 1").get(this.org, documentId))?.id);
    const existing = packageId ? await store.readPackage(packageId) : null;
    // A resumed run may find it signed already (the worker stopped after signing): only the follow-up is left.
    if (existing?.status !== 'completed') {
      // In person, witnessed by the rep; otherwise the customer's own invitation, as their portal link carries it.
      const token = this.invitations.get(documentId);
      let access = plan.presented || !token ? await signing.presentedSigningAccess(this.org, documentId, '', await this.persona(rep)) : await signing.publicSigningAccess(token);
      const witnessed = access.authentication === 'presenter_witnessed_in_person';
      for (const field of access.signer.fields) {
        if (access.pkg.receipts[field]) continue;
        const prep = await signing.prepareSigning(access);
        await signing.acceptSigning(access, field, {
          value: { type: 'typed', signer_name: name }, content_hash: prep.content_hash, challenge: prep.challenge,
          consent: { intent: true, electronic_records: true, can_access_and_retain: true, disclosure_hash: prep.disclosure.hash, ...(witnessed ? { presenter_witnessed: true } : {}) }
        }, { ip_address: '', user_agent: 'demo history', request_id: demoId(this.org, `${documentId}:sign:${field}`) }, { deferOutbox: true });
        access = { ...access, pkg: (await store.readPackage(access.pkg.id))! };
      }
    }
    if (!packageId) throw new Error('The proposal has no signing package.');
    // Executed copies are mailed by the outbox; the history mails nothing.
    await signingStore().prepare("UPDATE document_signing_outbox SET delivered=1 WHERE package_id=? AND event_type='document.signing.deliver_copy'").run(packageId);
    await signing.drainSigningOutboxFor(this.org);
    const { ensureReceivablesForSignedDocument } = await import('../../documents/receivables.js');
    const signed = await readDocumentInstance(this.org, documentId);
    await this.email(plan, text(signed.project_id), 'executed', `Signed: ${text(signed.title) || 'Proposal'}`, `Hi ${plan.customer.first},

Thank you. Your signed proposal is attached for your records.`, rep);
    await ensureReceivablesForSignedDocument(this.org, documentId, text(object(signed.delivery).current_snapshot_id), { signed_at: plan.signed_at });
  }

  /**
   * An email to the customer on the project's Communications, as a document send records it (one thread per email),
   * written as already sent: nothing is delivered. The history sends documents with no link or PDF, which emails no one
   * and so records nothing, and it must never mail anyone.
   */
  async email(plan: ProjectPlan, projectId: string, key: string, subject: string, body: string, userId: string) {
    const store = await import('../../messaging/communications_storage.js');
    const { ensureOrgEmailInbox } = await import('../../email/engine.js');
    const inbox = object(await ensureOrgEmailInbox(this.org, this.branch));
    const to = { address: plan.customer.email.toLowerCase(), name: `${plan.customer.first} ${plan.customer.last}`, type: 'to' };
    const conversation = await store.createConversationRecord({
      id: demoId(this.org, `${plan.key}:email:${key}`), organization_id: this.org, branch_id: this.branch, channel_strategy: 'email', subject,
      participants: [to, ...(text(inbox.address) ? [{ address: text(inbox.address), type: 'internal' }] : [])],
      context: { project_id: projectId }, metadata: { source: 'comms', recipient_key: to.address, demo_history: true }, created_by_user_id: userId
    }, true);
    await store.createMessageRecord({
      id: demoId(this.org, `${plan.key}:email:${key}:message`), organization_id: this.org, branch_id: this.branch, conversation_id: text(conversation.id),
      direction: 'outbound', channel: 'email', purpose: 'transactional', status: 'sent', subject, text_body: body,
      sender: { address: text(inbox.address), name: text(inbox.display_name || inbox.name) }, recipients: [to], context: { project_id: projectId },
      source: { type: 'user', id: 'document_delivery', user_id: userId }, tags: ['document-send'], metadata: { demo_history: true },
      idempotency_key: demoId(this.org, `${plan.key}:email:${key}`), created_by_user_id: userId
    });
  }

  /** Generates every materials set the signed document published (Operations' Generate materials). */
  async generateMaterials(projectId: string) {
    const { userPublicationContext } = await import('../../platform/publication/context.js');
    const { readMaterialsLedger, materialsCommand } = await import('../../materials/calculus.js');
    const ctx = userPublicationContext(await this.persona(this.company.productionManager || this.ctx.userId), { projectId, mode: 'command' });
    const ledger = await readMaterialsLedger(ctx, projectId) as unknown as { revision: number; sets: JsonObject[] };
    for (const set of ledger.sets.filter(s => text(object(s.origin).type) === 'document' && !(Array.isArray(s.lines) && s.lines.length))) {
      const setId = text(set.id);
      const evaluated = await materialsCommand(ctx, projectId, { key: demoId(this.org, `${projectId}:materials:${setId}:evaluate`), expected_revision: (await readMaterialsLedger(ctx, projectId) as unknown as { revision: number }).revision, operation: 'evaluate', input: { set_id: setId } });
      const evaluationId = text(object(evaluated.result).evaluation_id);
      await materialsCommand(ctx, projectId, { key: demoId(this.org, `${projectId}:materials:${setId}:apply`), expected_revision: (evaluated.ledger as unknown as { revision: number }).revision, operation: 'apply', input: { set_id: setId, evaluation_id: evaluationId, reason: 'Generate from accepted document' } });
    }
  }

  /** One work order per assignee on the job, priced on their pay sheet from the job's measurements. */
  async workOrder(plan: ProjectPlan, projectId: string) {
    const { listProjectMaterialLists, createMaterialList } = await import('../../materials/storage.js');
    const { generateLaborList } = await import('../../labor/generation.js');
    const lists = await listProjectMaterialLists(this.org, projectId).catch(() => [] as JsonObject[]);
    const by = await this.persona(this.company.productionManager || this.ctx.userId);
    for (const [i, work] of plan.work.entries()) {
      const ref = this.workResourceRef(work.assignee);
      if (!ref) continue;
      const id = demoId(this.org, `${plan.key}:work_order:${i}`);
      if (!(lists as JsonObject[]).some(l => text(l.id) === id)) {
        await createMaterialList(this.org, projectId, { id, resource_type: 'labor', title: `${{ roofing: 'Roofing', gutters: 'Gutters', siding: 'Siding' }[work.trade]} work order`, assignment: { work_resource_ref: ref }, metadata: { demo_history: true } }, by);
      }
      // The job's own quantities stand in only where the project has no measurement dataset (no report).
      const qty = (trade: Trade) => plan.lines.find(l => l.trade === trade)?.quantity;
      const legacy = { ...(qty('roofing') ? { roofSquares: { value: qty('roofing')!, unit: 'roofing_square' } } : {}), ...(qty('gutters') ? { eavesLf: { value: qty('gutters')!, unit: 'ft' } } : {}), ...(qty('siding') ? { wallNetArea: { value: qty('siding')!, unit: 'ft2' } } : {}) };
      await generateLaborList(this.org, { list_id: id, legacy_measurements: legacy }, by);
      await this.typeUnpriced(id, { 'roof.squares': qty('roofing'), 'roof.eave_length': qty('gutters'), 'exterior_wall.net_area': qty('siding') }, by);
    }
  }

  /**
   * A work order line the pay sheet could not price because the measurement report does not have its figure (a roof
   * report has no wall area for a siding job) is priced on the same sheet from the job's own quantity on the estimate,
   * as the office would enter it: the sheet's evaluation with that measurement, so the organization's waste and
   * rounding apply as on any generated line. It is a person's line, not a generated one, so generating again keeps it.
   */
  async typeUnpriced(listId: string, quantities: Record<string, number | undefined>, by: PlatformAuthContext) {
    const { readMaterialList, createMaterialVersion } = await import('../../materials/storage.js');
    const { readPaySheet, evaluatePaySheet } = await import('../../labor/pay-sheets.js');
    const { listMeasurementDefinitions } = await import('../../platform/publication/measurement-schemas.js');
    const { readMeasurementDefaults } = await import('../../materials/measurement-defaults.js');
    const list = await readMaterialList(this.org, listId);
    const items = (Array.isArray(list.current_items) ? list.current_items : []).map(object);
    if (!items.some(item => object(item.metadata).unresolved === true)) return;
    const sheetId = text(object(object(list.metadata).labor_generation).pay_sheet_id);
    const sheet = sheetId ? await readPaySheet(this.org, sheetId).catch(() => null) : null;
    if (!sheet) return;
    // The estimate's quantities as measurements, in the dictionary's own keys and units (siding is sold per ft²).
    const definitions = new Map(listMeasurementDefinitions().map(d => [d.id, d]));
    const measured: Record<string, { value: number; unit: string }> = {};
    for (const [id, value] of Object.entries(quantities)) {
      const definition = definitions.get(id);
      if (definition?.key && value) measured[definition.key] = { value, unit: definition.unit };
    }
    const { settings } = await readMeasurementDefaults(this.org);
    const evaluation = evaluatePaySheet(sheet, { measurements: { measurements: measured }, quantities: { ...settings.labor.quantities, roof_waste_percent: null } });
    let changed = false;
    const next = items.map(item => {
      const meta = object(item.metadata);
      if (meta.unresolved !== true) return item;
      const line = evaluation.lines.find(l => l.entry_id === text(meta.pay_entry_id) && l.kind !== 'minimum');
      if (!line || !line.quantity) return item;
      // The entry's minimum, when it has one, is part of what the line costs.
      const total = evaluation.lines.filter(l => l.entry_id === line.entry_id).reduce((sum, l) => sum + (l.total_cents || 0), 0) / 100;
      changed = true;
      return { id: text(item.id).replace('ps_unresolved_', 'ps_typed_'), section: 'labor', name: line.label, quantity: line.quantity, unit: line.unit || 'ea', projected_unit_price: Math.round(total / line.quantity * 100) / 100, projected_total: total,
        metadata: { pay_sheet_id: sheet.id, pay_entry_id: line.entry_id, compensation_kind: 'piece_rate', quantity_label: 'From the estimate', ...(line.exact_quantity !== undefined ? { exact_quantity: line.exact_quantity } : {}), demo_history: true } };
    });
    if (changed) await createMaterialVersion(this.org, listId, { expected_revision: Number(list.revision), reason: 'revision', notes: 'Quantities from the estimate', items: next }, by);
  }

  /** The assignee a work order is for: the crew or the subcontractor on the schedule. A repair is the tech's time. */
  workResourceRef(a: ProjectPlan['work'][number]['assignee']): JsonObject | null {
    if (a.kind === 'crew') {
      const crew = this.company.crews[a.index % Math.max(1, this.company.crews.length)];
      return crew ? { kind: 'resource_group', id: crew.id, name: crew.name } : null;
    }
    if (a.kind === 'sub') {
      const subs = this.company.subs[a.trade];
      const sub = subs[a.index % Math.max(1, subs.length)];
      return sub ? { kind: 'organization_connection', id: sub.id, name: sub.name } : null;
    }
    return null;
  }

  async checklist(plan: ProjectPlan, projectId: string) {
    const { createProjectChecklist, listProjectChecklists } = await import('../../workforce/crew_storage.js');
    // The company's default checklists start with the job; only a company without any gets this one.
    const existing = await listProjectChecklists(this.org, projectId);
    if (existing.length) return existing;
    const items = plan.kind === 'repair' ? ['Photograph the damage before work', 'Complete the repair', 'Water test', 'Photograph the finished repair']
      : ['Confirm material delivery', 'Dumpster on site', 'Protect landscaping and siding', 'Tear-off and deck inspection', 'Ice and water shield at eaves and valleys', 'Install shingles and ridge', 'Magnetic sweep of the yard', 'Final photos', 'Customer walkthrough'];
    return [await createProjectChecklist(this.org, projectId, { id: demoId(this.org, `${plan.key}:checklist`), title: plan.kind === 'repair' ? 'Repair checklist' : 'Installation checklist', kind: 'work', items: items.map(title => ({ title })) }, this.company.productionManager || this.ctx.userId)];
  }

  async portal(plan: ProjectPlan, projectId: string, name: string) {
    const { ensureCustomerPortalRecord } = await import('../../platform/api.js');
    await ensureCustomerPortalRecord(this.org, projectId, {}, '');
    await this.note(projectId, this.company.officeManagerId || this.ctx.userId, `Sent ${name.split(' ')[0]} the customer portal link: schedule, documents and payments in one place.`);
  }

  /**
   * Adds the default checklists Checklist settings has on for this stage of the board: those on for every stage and
   * those on for this one, as the board's automations add them when a scope starts or reaches a stage. Each is added
   * once per project (and a deleted one stays deleted). A board nobody set up in Checklist settings adds none here.
   */
  async stageChecklists(projectId: string, templateId: string, stageId: string) {
    if (!templateId) return;
    const { defaultChecklistsForScopeStart, addScopeStartDefaults } = await import('../../workforce/checklist-defaults.js');
    const due = await defaultChecklistsForScopeStart(this.org, templateId, [stageId]);
    if (due?.configured && due.checklists.length) await addScopeStartDefaults(this.org, projectId, due.checklists);
  }

  /**
   * The safety checklist, done by the crew lead before work starts on each install day (the first one ticks the
   * items, every one is signed for), and signed. A job not started yet keeps it open.
   */
  async safety(plan: ProjectPlan, projectId: string) {
    const { listProjectChecklists, patchProjectChecklistItem, signProjectChecklist } = await import('../../workforce/crew_storage.js');
    const list = (await listProjectChecklists(this.org, projectId)).find(l => text(object(l.metadata).setup_use_case) === 'crew_safety');
    if (!list) return;
    const first = plan.work.map(w => w.start_at).filter(at => +new Date(at) <= this.now).sort()[0];
    if (!first) return;
    const by = this.who(plan, 'crew');
    const items = (Array.isArray(list.items) ? list.items : []).map(object);
    for (const [i, item] of items.entries()) {
      if (item.completed === true) continue;
      await this.past(plus(first, (i - items.length - 10) * MIN), () => patchProjectChecklistItem(this.org, projectId, text(item.id), { completed: true }, by, true));
    }
    if (list.signature_required === true && !object(object(list.metadata).crew_signature).signer_name) {
      const name = text(object((await this.persona(by)).user).name) || 'Crew lead';
      await this.past(plus(first, -9 * MIN), async () => signProjectChecklist(this.org, projectId, text(list.id), { signer_name: name, signed_at: new Date().toISOString(), type: 'typed' }, by));
    }
  }

  /**
   * A finished job's punch list: one to four things the homeowner asked for after the install, added in their portal
   * (recorded as the portal records a customer's item) a day or two after completion. Most were done by the crew within
   * the week; on the latest completions some are still open. Only completed jobs; nothing when the company has no punch
   * list default on its Completed stage.
   */
  async punchList(plan: ProjectPlan, projectId: string) {
    if (!plan.completed_at) return;
    const { listProjectChecklists, createProjectChecklistItem, patchProjectChecklistItem } = await import('../../workforce/crew_storage.js');
    const { emitWorkEvent } = await import('../../work/engine.js');
    const list = (await listProjectChecklists(this.org, projectId)).find(isPunch);
    if (!list || (Array.isArray(list.items) && list.items.length)) return;
    const r = (n: number) => ((plan.index + 1) * 2654435761 + n * 40503) % 1000 / 1000;
    const pool = [...new Set(plan.trades.flatMap(t => PUNCH[t] || []))].concat(PUNCH.any!);
    const count = 1 + Math.floor(r(1) * 4);
    const picks: string[] = [];
    for (let n = 0; picks.length < count && n < 40; n++) { const pick = pool[Math.floor(r(n + 2) * pool.length)]!; if (!picks.includes(pick)) picks.push(pick); }
    const done = +new Date(plan.completed_at);
    const recent = this.now - done < 14 * 86_400_000;
    const crew = this.who(plan, 'crew');
    for (const [i, title] of picks.entries()) {
      const raised = Math.min(this.now - 2 * 3_600_000, done + (20 + i * 3 + Math.floor(r(i + 50) * 30)) * 3_600_000);
      const id = demoId(this.org, `${plan.key}:punch:${i}`);
      await atTime(raised, async () => {
        await createProjectChecklistItem(this.org, projectId, text(list.id), { id, title, description: `Asked for by ${plan.customer.first} ${plan.customer.last} after the install.`, sort_order: i, metadata: { raised_by: 'customer', source: 'customer_portal', demo_history: true } }, 'customer_portal');
        await emitWorkEvent({ organization_id: this.org, branch_id: this.branch, project_id: projectId, type: 'customer.checklist.item_added', idempotency_key: `customer.checklist.item_added:${id}`, payload: { project_id: projectId, checklist_id: text(list.id), checklist_item_id: id, source: 'customer_portal' } }).catch(() => undefined);
      });
      // Closed by the crew within the week; a recent job's last items are still open.
      const closed = raised + (1 + Math.floor(r(i + 80) * 5)) * 86_400_000;
      if ((recent && i >= Math.floor(picks.length / 2)) || closed > this.now - 3_600_000) continue;
      await atTime(closed, () => patchProjectChecklistItem(this.org, projectId, id, { completed: true }, crew, true));
    }
  }

  async complete(plan: ProjectPlan, projectId: string) {
    const crew = this.who(plan, 'crew');
    const { listProjectChecklists, patchProjectChecklistItem } = await import('../../workforce/crew_storage.js');
    // The crew's lists; the customer's punch list is the customer's (punchList).
    for (const list of (await listProjectChecklists(this.org, projectId)).filter(l => !isPunch(l))) {
      for (const item of (Array.isArray(list.items) ? list.items : []).map(object)) {
        if (item.completed === true) continue;
        await this.step('checklist.item', () => patchProjectChecklistItem(this.org, projectId, text(item.id), { completed: true }, crew, true));
      }
    }
    if (!this.photos.length) return;
    const { storeMediaUpload } = await import('../../platform/storage.js');
    const { saveProjectPhotoList, projectPhotoReference } = await import('../../projects/media-assignment.js');
    const ids: JsonObject[] = [];
    for (let i = 0; i < 2; i++) {
      const bytes = this.photos[(plan.index + i) % this.photos.length]!;
      const id = demoId(this.org, `${plan.key}:photo:${i}`);
      const who = object((await this.persona(crew)).user);
      const stored = await storeMediaUpload(this.org, { id, ownerType: 'project', ownerId: projectId, slot: 'photos', collection: 'projects', fileName: i ? 'finished-roof.jpg' : 'completed-front.jpg', contentType: 'image/jpeg', bytes, metadata: { project_id: projectId, uploaded_at: new Date().toISOString(), uploaded_by_user_id: crew, uploaded_by_name: text(who.name), label: i ? 'Finished roof' : 'Completed job', demo_history: true } });
      ids.push(projectPhotoReference(stored, projectId));
    }
    await saveProjectPhotoList(await this.persona(crew), projectId, ids, []);
  }

  async money(plan: ProjectPlan, projectId: string, name: string) {
    const { listProjectObligations } = await import('../../payments/storage.js');
    const { createInvoice, markInvoiceDue } = await import('../../payments/invoices.js');
    const obligations = (await listProjectObligations(this.org, projectId, { skipFlag: true })).sort((a, b) => text(a.created_at).localeCompare(text(b.created_at)) || Number(a.sequence ?? 0) - Number(b.sequence ?? 0));
    if (!obligations.length) throw new Error('The signed proposal made no payment schedule.');
    const office = await this.persona(this.company.officeManagerId || this.ctx.userId);
    // A resumed run leaves what an earlier run already invoiced or recorded.
    const { listProjectInvoices } = await import('../../payments/invoices.js');
    const invoiced = new Set((await listProjectInvoices(this.org, projectId).catch(() => [] as JsonObject[])).flatMap(v => (Array.isArray(v.obligation_ids) ? v.obligation_ids : []).map(text)));
    for (const [i, inv] of plan.invoices.entries()) {
      const obligation = obligations[Math.min(i, obligations.length - 1)]!;
      // Already invoiced, or already paid (a resumed run, or allocations replayed onto it): nothing to do here.
      const open = Math.max(0, Math.round(Number(obligation.amount_cents) || 0) - Math.round(Number(obligation.allocated_cents) || 0));
      if (invoiced.has(text(obligation.id)) || open <= 0) continue;
      const invoice = await this.step('invoice', () => atTime(inv.issued_at, async () => {
        const made = await createInvoice(this.org, projectId, { obligation_ids: [text(obligation.id)], issue_date: inv.issued_at.slice(0, 10), due_date: inv.due_at.slice(0, 10), notes: inv.label }, office);
        const due = await markInvoiceDue(this.org, text(made.id), { due_at: inv.due_at }, office);
        const amount = (Math.round(Number(made.total_cents) || 0) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
        await this.email(plan, projectId, `invoice:${inv.key}`, `Invoice ${text(made.invoice_number)}`, `Hi ${plan.customer.first},

Here is invoice ${text(made.invoice_number)} for ${amount} (${inv.label}), due ${new Date(inv.due_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}.`, office.userId);
        return due;
      }));
      void invoice;
      if (inv.paid_at) await this.step('payment', () => atTime(inv.paid_at!, () => this.payments.record({ projectId, obligationId: text(obligation.id), amountCents: Math.round(Number(obligation.amount_cents) || inv.amount * 100), at: inv.paid_at!, method: inv.method || 'check', payer: { name, email: plan.customer.email }, reference: demoId(this.org, `${plan.key}:${inv.key}`) })));
    }
  }

  /**
   * The company's shared channels: a few messages every working day for the last four weeks, about the real jobs
   * (installs that day, finished jobs, new leads, signed work), at working hours in the organization's time zone, with
   * replies in threads. Written straight to the store with their own times; nothing is notified.
   */
  async companyChannels(plans: ProjectPlan[]) {
    // Only where the organization has the Channels app: talk in channels nobody can open is not history.
    const { isCapabilityEnabled } = await import('../../platform/capabilities.js');
    if (!(await isCapabilityEnabled(this.org, 'apps.channels').catch(() => false))) return;
    const channels = await import('../../channels/storage.js');
    const existing = await channels.listChannelRecords(this.org, { includeArchived: true });
    const c = this.company;
    const people = [c.gmId, c.officeManagerId, c.productionManager, ...c.salesReps, ...c.crews.map(x => x.leadId)].filter((v, i, a) => v && a.indexOf(v) === i);
    const zone = await this.timezone();
    const gm = c.gmId || c.ownerId, office = c.officeManagerId || gm, production = c.productionManager || gm;
    const rep = (p: ProjectPlan) => c.salesReps[p.rep % Math.max(1, c.salesReps.length)] || gm;
    const lead = (i: number) => c.crews[i % Math.max(1, c.crews.length)]?.leadId || production;
    type Line = { channel: 'general' | 'sales' | 'production'; at: number; by: string; text: string; replies?: { by: string; text: string; after: number }[] };
    const lines: Line[] = [];
    const days = workingDays(this.now, 28, zone);
    for (const [d, day] of days.entries()) {
      const at = (h: number, m: number) => zonedTime(day.date, h, m, zone);
      const sameDay = (iso: string | null | undefined) => !!iso && localDate(+new Date(iso), zone) === day.date;
      // Production: the morning line-up and the day's finished jobs.
      const installs = plans.filter(p => p.work.some(w => sameDay(w.start_at)));
      if (installs.length) lines.push({ channel: 'production', at: at(6, 40 + d % 15), by: production, text: `Today: ${installs.slice(0, 4).map(p => `${p.customer.last} (${street(p)}), ${p.work.find(w => sameDay(w.start_at))!.trade === 'roofing' ? 'roof' : p.work.find(w => sameDay(w.start_at))!.trade}`).join('; ')}. Materials are on site.`, replies: [{ by: lead(d), text: 'Copy. Rolling out at 7.', after: 9 }] });
      else lines.push({ channel: 'production', at: at(7, 5 + d % 20), by: production, text: ['No installs today: punch list and warranty calls this morning, yard cleanup after lunch.', 'Light day. Two crews on punch list, one helping load tomorrow\'s delivery.', 'Rain day. Crews are on the shop, dumpster swaps are pushed to tomorrow.'][d % 3]! });
      for (const [i, p] of plans.filter(p => sameDay(p.completed_at)).slice(0, 3).entries()) lines.push({ channel: 'production', at: at(15, 10 + i * 17), by: lead(d + i), text: `${p.customer.last} on ${street(p)} is finished. Final photos are on the job; magnet sweep done.`, replies: [{ by: production, text: 'Thanks. Sending the final invoice.', after: 22 }] });
      const tomorrow = days[d - 1]?.date;
      const next = tomorrow ? plans.filter(p => p.work.some(w => !!w.start_at && localDate(+new Date(w.start_at), zone) === tomorrow)) : [];
      if (next.length) lines.push({ channel: 'production', at: at(13, 30 + d % 20), by: office, text: `Deliveries for tomorrow confirmed: ${next.slice(0, 3).map(p => street(p)).join(', ')}. Driver is there by 7.` });
      // Sales: new leads and signed work.
      const leads = plans.filter(p => sameDay(p.lead_at));
      if (leads.length) lines.push({ channel: 'sales', at: at(9, 15 + d % 30), by: office, text: `${leads.length === 1 ? 'New lead' : `${leads.length} new leads`}: ${leads.slice(0, 3).map(p => `${p.customer.first} ${p.customer.last}, ${street(p)} (${SOURCE_LABELS[p.source] || p.source})`).join('; ')}. Assigned in the board.` });
      for (const [i, p] of plans.filter(p => sameDay(p.signed_at)).slice(0, 2).entries()) lines.push({ channel: 'sales', at: at(16, 5 + i * 21), by: rep(p), text: `${p.customer.last} signed: ${p.trades.join(' + ')} on ${street(p)}, ${money(p.total)}.`, replies: [{ by: gm, text: 'Nice work.', after: 14 }, { by: production, text: 'Got it. I will get them on the schedule.', after: 31 }] });
      if (day.weekday === 'Tue' || day.weekday === 'Thu') lines.push({ channel: 'sales', at: at(11, 40), by: gm, text: `${plans.filter(p => p.proposal_at && !p.signed_at && !p.lost_at && +new Date(p.proposal_at) < +new Date(`${day.date}T12:00:00Z`)).length} proposals are out. Follow up on anything older than a week before Friday.` });
      // General: the week's rhythm.
      if (day.weekday === 'Mon') lines.push({ channel: 'general', at: at(7, 0), by: gm, text: 'Safety meeting at the yard at 7:00. Harnesses and ladder inspections.', replies: [{ by: lead(d), text: 'We will be there.', after: 6 }] });
      if (day.weekday === 'Wed') lines.push({ channel: 'general', at: at(12, 15), by: office, text: 'Lunch is on the company Friday. Reply with your order by Thursday noon.' });
      if (day.weekday === 'Fri') lines.push({ channel: 'general', at: at(14, 30), by: office, text: 'Timesheets are due by 5 today. Have a good weekend.' });
    }
    let posted = 0;
    const done = lines.filter(l => l.at < this.now).sort((a, b) => a.at - b.at);
    for (const [key, topic] of [['general', 'Company-wide updates'], ['sales', 'Leads, appointments and proposals'], ['production', 'Crews, materials and the schedule']] as const) {
      let channel = existing.find(x => object(x.settings).demo_history_key === key) || existing.find(x => x.type === 'public' && x.name === key && !x.archived_at);
      if (!channel) channel = await channels.createChannelRecord({ organization_id: this.org, type: 'public', name: key, topic, created_by: this.ctx.userId, settings: { demo_history_key: key } });
      for (const id of [this.ctx.userId, ...people]) await channels.upsertChannelMember({ organization_id: this.org, channel_id: channel.id, user_id: id, role: id === this.ctx.userId ? 'owner' : 'member' });
      for (const line of done.filter(l => l.channel === key)) {
        const client = demoId(this.org, `channel:${key}:${line.at}:${line.text}`);
        const author = line.by || this.ctx.userId;
        let parent = await channels.findMessageByClientId(channel.id, author, client);
        if (!parent) { parent = await channels.createMessageRecord({ organization_id: this.org, channel_id: channel.id, author_id: author, client_msg_id: client, parent_id: null, text: line.text, language_code: 'en', language_confidence: 1, tags: [], metadata: { demo_history: true }, created_at: new Date(line.at).toISOString() }); posted++; }
        for (const [i, reply] of (line.replies || []).entries()) {
          const when = line.at + reply.after * MIN;
          if (when >= this.now || !reply.by) continue;
          const replyClient = `${client}:reply:${i}`;
          if (await channels.findMessageByClientId(channel.id, reply.by, replyClient)) continue;
          await channels.createMessageRecord({ organization_id: this.org, channel_id: channel.id, author_id: reply.by, client_msg_id: replyClient, parent_id: parent.id, text: reply.text, language_code: 'en', language_confidence: 1, tags: [], metadata: { demo_history: true }, created_at: new Date(when).toISOString() });
          posted++;
        }
      }
    }
    return { posted };
  }

  /**
   * Six weeks of one hourly group's time clock on the jobs just written, reviewed as an office would, paid in pay runs
   * (timesheets.ts). Only where the organization has the time clock; pay runs only with Payroll's pay runs on.
   */
  async timesheets(plans: ProjectPlan[]) {
    const { isCapabilityEnabled } = await import('../../platform/capabilities.js');
    if (!(await isCapabilityEnabled(this.org, 'crew.time_clock').catch(() => false))) return null;
    const { writeDemoTimesheets } = await import('./timesheets.js');
    return writeDemoTimesheets({ ctx: this.ctx, now: this.now, zone: await this.timezone(), plans, company: this.company,
      projectId: (key) => demoProjectId(this.org, key, this.legacyIds), step: (name, run) => this.step(name, run) });
  }

  /** Salaries paid on every past pay date of their schedule (salaries.ts). Only with Payroll's pay runs on. */
  async salaries() {
    const { writeDemoSalaryRuns } = await import('./salaries.js');
    return writeDemoSalaryRuns({ ctx: this.ctx, now: this.now, zone: await this.timezone(), company: this.company, step: (name, run) => this.step(name, run) });
  }

  /** Commission on the sold jobs, earned by the reps' own pay rules and paid in past pay runs (commissions.ts). */
  async commissions(plans: ProjectPlan[]) {
    const { writeDemoCommissions } = await import('./commissions.js');
    return writeDemoCommissions({ ctx: this.ctx, now: this.now, plans, rep: (plan) => this.who(plan, 'rep'),
      projectId: (key) => demoProjectId(this.org, key, this.legacyIds), step: (name, run) => this.step(name, run) });
  }

  /**
   * The phone's breadcrumbs for the shifts just written, so Timesheets › Map shows each group's days (tracking.ts).
   * Only where the organization's Location Tracking switch is on.
   */
  async tracking(plans: ProjectPlan[]) {
    const { isCapabilityEnabled } = await import('../../platform/capabilities.js');
    if (!(await isCapabilityEnabled(this.org, 'crew.location_tracking').catch(() => false))) return null;
    const { writeDemoTracking } = await import('./tracking.js');
    return writeDemoTracking({ org: this.org, now: this.now, plans, company: this.company,
      projectId: (key) => demoProjectId(this.org, key, this.legacyIds), step: (name, run) => this.step(name, run) });
  }

  /** The organization's time zone (as its calendar and stats read it); Eastern for a company that has none set. */
  async timezone() {
    const { configuredOrganizationTimezone } = await import('../../platform/timezone.js');
    return (await configuredOrganizationTimezone(this.org, this.branch).catch(() => '')) || 'America/New_York';
  }

  /** A short thread on an active job's project channel: the hand-off, materials, the crew's arrival. */
  async projectThread(plan: ProjectPlan, projectId: string) {
    const start = plan.work[0]?.start_at;
    if (!plan.scheduled_at || !start) return;
    const zone = await this.timezone();
    const rep = this.who(plan, 'rep'), production = this.who(plan, 'production'), crew = this.who(plan, 'crew');
    const day = new Date(start).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: zone });
    const messages: [number, string, string][] = [
      [workingHours(+new Date(plan.signed_at || plan.scheduled_at) + 2 * 3_600_000, zone), rep, `Handing this one to production. ${plan.customer.first} works from home and asked for a call the day before we start.`],
      [workingHours(+new Date(plan.scheduled_at) + 3_600_000, zone), production, `On the schedule for ${day}. Materials ordered for delivery the morning of.`],
      [workingHours(+new Date(start) - 20 * 3_600_000, zone), crew, `Called ${plan.customer.first}, all set. We will be there at 7.`]
    ];
    for (const [at, by, body] of messages) {
      if (at >= this.now) continue;
      await atTime(at, () => this.message(projectId, by, body));
    }
  }

  /** A message on the project's channel (not a note): what the people on the job say to each other. */
  async message(projectId: string, userId: string, body: string) {
    const channels = await import('../../channels/storage.js');
    const { ensureProjectChannelRecord, postMessage } = await import('../../channels/service.js');
    const channel = await ensureProjectChannelRecord(this.org, projectId, '', this.ctx.userId);
    await channels.upsertChannelMember({ organization_id: this.org, channel_id: channel.id, user_id: userId, role: 'member' });
    await postMessage(await this.persona(userId), channel.id, { text: body, client_msg_id: demoId(this.org, `${projectId}:message:${body}`) });
  }
}

const street = (plan: ProjectPlan) => plan.address.address.split(',')[0]!;
/**
 * A finished job is closed out once it is paid in full: after its last payment (or a day after completion when it had
 * nothing to collect). Null while money is still owed, or when that is still ahead of launch.
 */
export function closedOutAt(plan: ProjectPlan, now: number): string | null {
  if (!plan.completed_at) return null;
  if (plan.invoices.some(invoice => !invoice.paid_at)) return null;
  const last = plan.invoices.map(invoice => invoice.paid_at!).concat(plan.invoices.length ? [] : [plus(plan.completed_at, 86_400_000)]).sort().reverse()[0]!;
  const at = plus(last > plan.completed_at ? last : plan.completed_at, 2 * 3_600_000);
  return +new Date(at) <= now - 20 * MIN ? at : null;
}
const money = (dollars: number) => dollars.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** The calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function localDate(at: number, zone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

/** The instant of a local wall-clock time (date YYYY-MM-DD, hour, minute) in a time zone, daylight saving included. */
export function zonedTime(date: string, hour: number, minute: number, zone: string) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess)).map(part => [part.type, part.value]));
  const shown = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return guess - (shown - guess);
}

/** Monday to Friday in a time zone, the most recent first, over the last `span` days before `now`. */
export function workingDays(now: number, span: number, zone: string) {
  const days: { date: string; weekday: string }[] = [];
  for (let i = 0; i < span; i++) {
    const at = now - i * 86_400_000;
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(new Date(at));
    if (weekday !== 'Sat' && weekday !== 'Sun') days.push({ date: localDate(at, zone), weekday });
  }
  return days;
}

/** The instant moved into working hours (7:30 to 17:00 on a weekday) in a time zone: later the same day, else the next working morning. */
export function workingHours(at: number, zone: string) {
  for (let step = 0; step < 8; step++) {
    const day = localDate(at + step * 86_400_000, zone);
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(new Date(zonedTime(day, 12, 0, zone)));
    if (weekday === 'Sat' || weekday === 'Sun') continue;
    const open = zonedTime(day, 7, 30, zone), close = zonedTime(day, 17, 0, zone);
    if (step === 0 && at >= open && at < close) return at;
    if (step === 0 && at >= close) continue;
    return open + (Math.abs(at) % 90) * MIN;
  }
  return at;
}

const SOURCE_LABELS: Record<string, string> = { referral: 'Referral', google: 'Google', website: 'Website form', canvass: 'Door knocking', angi: 'Angi', facebook: 'Facebook', storm: 'Storm / insurance', yard_sign: 'Yard sign', repeat: 'Repeat customer' };

/**
 * What a proposal covers, as the proposal flow records it (`params.scope_pieces`): the company has one proposal, and a
 * job's trades are its pieces, never a different template.
 */
const SCOPE_PIECES: Record<Trade, JsonObject> = {
  roofing: { id: 'piece_roof_replacement', template_id: 'roof_replacement', variant: 'options', name: 'Roof Replacement' },
  gutters: { id: 'piece_gutters', template_id: 'gutters', name: 'Gutter Replacement' },
  siding: { id: 'piece_siding_replacement', template_id: 'siding_replacement', name: 'Siding Replacement' }
};
/** The roof option a customer picks: Better most often, Good or Best about one in five each. Fixed per job. */
function roofOption(plan: ProjectPlan) {
  const n = createHash('sha256').update(`${plan.key}:roof-option`).digest()[0]! % 5;
  return n === 0 ? 'Good' : n === 4 ? 'Best' : 'Better';
}
/** The picked option is selected and the others passed over, as the customer's choice on the proposal leaves them. */
function chooseOption(root: JsonObject, title: string) {
  const options = (Array.isArray(root.children) ? root.children : []).map(object).filter(o => text(object(o.selection).mode) === 'choice');
  if (!options.some(o => text(o.name) === title)) return;
  for (const option of options) option.selection = { ...object(option.selection), selected: text(option.name) === title };
}
/** A line whose measurement the job does not have would print with no quantity: the estimator leaves it off. */
function dropUnresolved(row: JsonObject) {
  if (!Array.isArray(row.children)) return;
  row.children = row.children.map(object).filter(child => !child.quantity_unresolved);
  (row.children as JsonObject[]).forEach(dropUnresolved);
}
const PRICE_KEYS = ['unit_price', 'unitPrice', 'base_price', 'basePrice', 'variant_base_price'];
/**
 * Scales every price in the piece (options passed over too, so they compare as the price book has them) so that what
 * the customer picked sells for the plan's total, to the cent of each unit price. False when there is nothing priced.
 */
function priceTo(root: JsonObject, total: number) {
  const current = scopeItemPriceResult(root).amount_cents;
  if (!(current > 0) || !(total > 0)) return false;
  const factor = Math.round(total * 100) / current;
  const scale = (row: JsonObject) => {
    for (const key of PRICE_KEYS) if (typeof row[key] === 'number') row[key] = Math.round((row[key] as number) * factor * 100) / 100;
    if (Array.isArray(row.children)) row.children.map(object).forEach(scale);
  };
  scale(root);
  return true;
}
const PRICEBOOK_KEYS: Record<Trade, string[]> = { roofing: ['gaf_hd', 'gaf_uhdz', 'owens_duration'], gutters: ['demo_gutter_6in', 'gutter_replace'], siding: ['siding_panel', 'demo_siding_fiber_cement'] };

/** A punch list: the company's customer punch list default (Checklist settings). */
const isPunch = (list: JsonObject) => text(object(list.metadata).setup_use_case) === 'punchlist';

/** What homeowners ask for after an install, by trade; one job gets one to four. */
const PUNCH: Partial<Record<Trade | 'any', string[]>> = {
  roofing: ['Touch up the drip edge paint over the porch', 'Reseal the flashing around the bathroom vent', 'Replace the cracked ridge cap shingle over the garage', 'Pick up shingle scraps behind the AC unit', 'Check the attic for daylight at the new ridge vent', 'Re-secure the satellite dish mount the crew moved'],
  gutters: ['Replace cracked downspout elbow by the garage', 'Add a splash block at the back downspout', 'Adjust the gutter pitch over the front door, it drips', 'Re-hang the downspout strap that came loose'],
  siding: ['Caulk the gap at the kitchen window trim', 'Replace the scuffed panel beside the back door', 'Re-hang the porch light on the new siding', 'Paint the J-channel around the dryer vent to match'],
  any: ['Pick up nails in the side yard', 'Sweep the driveway for nails again', 'Re-seed the strip of lawn the dumpster flattened', 'Reattach the hose reel on the side of the house', 'Straighten the bent flower bed edging', 'Clean the smudges off the front gutter']
};


/** What the office tells the crew about a job, by trade: believable instructions, picked by the job's index. */
const CREW_NOTES: Record<'repair' | Trade, string[]> = {
  roofing: [
    "Here's what you need to do: full tear-off to the deck. Photo any soft decking before you replace it, it's a change order. Ice and water shield in both valleys and 6 ft up from the eaves. Keep the magnet sweep going along the driveway, {first} has two kids.",
    "Here's what you need to do: tear off one layer, new drip edge all around, and swap every pipe boot. The back slope is steep, harnesses on. Dumpster goes on the left side of the driveway, not the lawn. {first} works from home, so knock before you start.",
    "Here's what you need to do: architectural shingles to match the sample {first} picked (in the proposal). Ridge vent the full length, close up the old box vents. Watch the skylight flashing on the front slope, we re-flash it, we don't replace it."
  ],
  gutters: [
    "Here's what you need to do: take down the old gutters and haul them away. 6 in seamless with 3x4 downspouts, the front left downspout goes into the drain tile, not onto the walk. Check the fascia behind the gutters and photo anything rotten before you hang.",
    "Here's what you need to do: new gutters on all four sides with guards on the back, under the oaks. Pitch toward the corners, {first} had water over the front door. Downspout extensions on the patio side."
  ],
  siding: [
    "Here's what you need to do: strip the old siding on the back and the garage side, house wrap with taped seams, then the new lap siding in the color {first} chose. Every window gets new J-channel. Protect the flower beds on the front, tarps down before you start.",
    "Here's what you need to do: replace the siding on the two hail-damaged walls only and match the existing profile. The meter box stays where it is, work around it. Photo every wall before and after for the insurance file."
  ],
  repair: [
    "Here's what you need to do: find the leak over the back bedroom (stain on the ceiling by the window). Check the step flashing at the chimney first, then the pipe boot. Photo what you find before you fix it, and tell {first} what it was before you leave.",
    "Here's what you need to do: replace the missing shingles on the front slope from the storm, match the color from the bundle in the garage. Seal the exposed nails along the ridge. {first} will be home, ring the bell when you arrive."
  ]
};
function crewNoteText(plan: ProjectPlan) {
  const notes = plan.kind === 'repair' ? CREW_NOTES.repair : CREW_NOTES[plan.trades[0] || 'roofing'];
  return notes[plan.index % notes.length]!.replaceAll('{first}', plan.customer.first);
}
