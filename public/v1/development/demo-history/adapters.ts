/**
 * What the history needs from its sibling generators, behind one shape each.
 *
 * `demo-company` (people, crews, subs, board, templates, price book) and `demo-reports`
 * (the city's report corpus) are built by other sessions; until they are present these
 * adapters fall back to what the organization already has, so the history can run and be
 * tested on its own. The real modules win as soon as they exist.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import type { DemoAddress, Trade } from './plan.js';

export type StageKey = 'first_call' | 'appointment' | 'proposal' | 'signed' | 'materials' | 'scheduled' | 'in_production' | 'completed' | 'closed_out';
/** Stages of the Sales board; the rest are on each trade's production board when the company has them. */
export const SALES_STAGE_KEYS: readonly StageKey[] = ['first_call', 'appointment', 'proposal', 'signed'];

export interface HistoryCompany {
  ownerId: string;
  people: Record<string, string>;
  gmId: string;
  officeManagerId: string;
  salesReps: string[];
  productionManager: string;
  serviceTech: string;
  crews: { id: string; key?: string; name: string; leadId: string; memberIds: string[] }[];
  /** Each trade's subcontractors; the name goes on every ref to one, or the calendar shows the id (GP-601). */
  subs: { gutters: { id: string; name: string }[]; siding: { id: string; name: string }[] };
  /** The board every lead starts on (Sales). */
  boardId: string;
  /** Each trade's production board, started when the sale is signed. Without them the one board runs the whole job. */
  productionBoards?: Partial<Record<Trade, string>>;
  stages: Partial<Record<StageKey, string>>;
  /** The company's one proposal template (any trade: a proposal's scope pieces say what it covers). */
  templates: { proposal?: string; invoice?: string };
  pricebook: Partial<Record<Trade, Record<string, string>>>;
  /** The company's deposit schedule rows (40 / 30 / 30), as its proposal templates carry them. */
  paymentSchedule: JsonObject[];
}

export interface HistoryReports {
  addresses: DemoAddress[];
  attach: (projectId: string, key: string, options: { completedAt: string; orderedAt?: string; orderedBy?: { id: string; email: string; name: string } }) => Promise<unknown>;
  /** Copies again the report of any demo project whose link names an order that does not exist (demo-reports). */
  repairLinks: () => Promise<unknown>;
  real: boolean;
}

const text = (value: unknown) => String(value ?? '').trim();

async function optional<T>(path: string): Promise<T | null> {
  try { return await import(path) as T; }
  catch (error: any) { if (['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(error?.code) && String(error.message).includes('demo-')) return null; throw error; }
}

export async function loadCompany(ctx: PlatformAuthContext, input: { profile?: string; trades?: Partial<Record<Trade, boolean>> }): Promise<HistoryCompany & { real: boolean }> {
  const mod = await optional<{ demoCompany: (ctx: PlatformAuthContext, input: JsonObject) => Promise<HistoryCompany> }>('../demo-company/index.js');
  // The company works where its reports are: a yard in Cincinnati.
  if (mod) return { ...(await mod.demoCompany(ctx, { ...input, yard_address: { formatted: '4820 Spring Grove Ave, Cincinnati, OH 45232' } } as JsonObject)), real: true };
  return { ...(await fallbackCompany(ctx)), real: false };
}

/** Without the company generator: the organization's own users and board, everyone doubling up. */
async function fallbackCompany(ctx: PlatformAuthContext): Promise<HistoryCompany> {
  const { listDocuments } = await import('../../platform/storage.js');
  const { readIntakeRouting } = await import('../../scopes/router.js');
  const users = (await listDocuments(ctx.orgId, 'users')).map(u => text(u.id)).filter(Boolean);
  const others = users.filter(id => id !== ctx.userId);
  const pick = (i: number) => others[i % Math.max(1, others.length)] || ctx.userId;
  const routing = await readIntakeRouting(ctx.orgId, ctx.branchId || 'default').catch(() => ({} as JsonObject));
  return {
    ownerId: ctx.userId, people: {}, gmId: ctx.userId, officeManagerId: pick(0),
    salesReps: [pick(1), pick(2), pick(3)], productionManager: pick(4), serviceTech: pick(5),
    crews: [0, 1, 2].map(i => ({ id: `demo_history_crew_${i + 1}`, name: `Crew ${i + 1}`, leadId: pick(6 + i), memberIds: [pick(6 + i)] })),
    subs: { gutters: [], siding: [] },
    boardId: text((routing as JsonObject).default_template_id || (routing as JsonObject).manual_template_id),
    stages: {},
    templates: {},
    pricebook: {},
    paymentSchedule: [
      { id: 'deposit_1', label: 'Deposit', kind: 'percent', percent: 40, payment_kind: 'deposit', due_rule: 'on_signature' },
      { id: 'progress_2', label: 'Progress payment', kind: 'percent', percent: 30, payment_kind: 'progress', due_rule: 'manual' },
      { id: 'final_3', label: 'Final payment', kind: 'percent', percent: 30, payment_kind: 'final', due_rule: 'project_completion' }
    ]
  };
}

export async function loadReports(ctx: PlatformAuthContext): Promise<HistoryReports> {
  const mod = await optional<{ demoReportAddresses: () => DemoAddress[] | Promise<DemoAddress[]>; attachDemoReport: (ctx: PlatformAuthContext, projectId: string, key: string, options?: JsonObject) => Promise<unknown>; repairDemoReportLinks: (ctx: PlatformAuthContext) => Promise<unknown> }>('../demo-reports/index.js');
  // Where the corpus is not present (a local test store), the history still runs on street addresses alone.
  const listed = mod ? await Promise.resolve(mod.demoReportAddresses()).catch(() => [] as DemoAddress[]) : [];
  const addresses = await withRoofWaste(ctx, listed);
  // The link write expects the project's revision; the platform worker updates projects as it processes the
  // history's events, so a conflict is retried (the attach is idempotent: same report id, files and link). Any other
  // failure (a file copy to object storage) is tried once more; a failed attach leaves the project's link as it was.
  const attach = async (projectId: string, key: string, options: JsonObject) => {
    let otherFailures = 0;
    for (let attempt = 1; ; attempt++) {
      try { return await mod!.attachDemoReport(ctx, projectId, key, options); }
      catch (error: any) {
        const conflict = error?.code === 'revision_conflict';
        if (!conflict && ++otherFailures > 1) throw error;
        if (attempt >= 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, conflict ? 250 * attempt : 2000));
      }
    }
  };
  if (mod && addresses.length) return { addresses, attach: (projectId, key, options) => attach(projectId, key, options as JsonObject), repairLinks: () => mod.repairDemoReportLinks(ctx), real: true };
  return { addresses: fallbackAddresses(), attach: async () => null, repairLinks: async () => null, real: false };
}

/** A report that prints no waste gets the organization's roof waste for its squares, as its materials would. */
async function withRoofWaste(ctx: PlatformAuthContext, addresses: DemoAddress[]): Promise<DemoAddress[]> {
  if (!addresses.some(a => a.waste_percent == null && Number(a.squares) > 0)) return addresses;
  const { readMeasurementDefaults, organizationRoofWaste } = await import('../../materials/measurement-defaults.js');
  const { settings } = await readMeasurementDefaults(ctx.orgId);
  return addresses.map(a => a.waste_percent != null || !(Number(a.squares) > 0) ? a
    : { ...a, waste_percent: organizationRoofWaste(settings.materials.waste, { measurements: { roofSquares: { value: Number(a.squares), unit: 'roofing_square' } } }) });
}

const STREETS = ['Reemelin Rd', 'Glenway Ave', 'Harrison Ave', 'Werk Rd', 'Cleves Warsaw Pike', 'Montana Ave', 'Ridge Ave', 'Kenwood Rd', 'Madison Rd', 'Erie Ave', 'Observatory Ave', 'Paxton Ave', 'Beechmont Ave', 'Sutton Ave', 'Linwood Ave', 'Delta Ave', 'Ludlow Ave', 'Clifton Ave', 'Vine St', 'Colerain Ave', 'Galbraith Rd', 'Winton Rd', 'Daly Rd', 'North Bend Rd', 'Cheviot Rd'];
/** Only until the report corpus lands: plausible Cincinnati street addresses, no reports. */
function fallbackAddresses(): DemoAddress[] {
  return Array.from({ length: 120 }, (_, i) => ({ key: `fallback-${i}`, address: `${1200 + ((i * 397) % 4800)} ${STREETS[i % STREETS.length]}, Cincinnati, OH 452${String(10 + (i % 40)).padStart(2, '0')}, USA`, city: 'Cincinnati' }));
}

/** Payment recording: the payments session's simulator when present, else recorded check/cash. */
export interface HistoryPayments {
  real: boolean;
  warning?: string;
  record: (input: { projectId: string; obligationId: string; amountCents: number; at: string; method: 'check' | 'cash' | 'card' | 'ach'; payer: { name: string; email: string }; reference: string }) => Promise<unknown>;
  finish: () => Promise<void>;
}

export async function loadPayments(ctx: PlatformAuthContext, now: number): Promise<HistoryPayments> {
  const { createPayment } = await import('../../payments/storage.js');
  const offline = (input: Parameters<HistoryPayments['record']>[0], method: 'check' | 'cash') => createPayment(ctx.orgId, {
    id: `demo_payment_${input.reference}`, amount_cents: input.amountCents, project_id: input.projectId, obligation_id: input.obligationId,
    method: method === 'check' ? { type: 'check', label: `Check #${1000 + (Number.parseInt(input.reference.replace(/\D/g, '').slice(-4) || '0', 10) % 9000)}` } : { type: 'cash', label: 'Cash' },
    received_at: input.at, settled_at: input.at, notes: '', metadata: { demo_history: true }
  }, ctx);
  const mod = await optional<typeof import('../demo-payments/index.js')>('../demo-payments/index.js');
  if (mod) {
    // Card and bank payments are dated charges on the development simulator; cash and check are recorded as such.
    const pay = await mod.demoPayments(ctx);
    // demo-company may already have given the org its own (simulator) merchant; the history only needs dated charges.
    const ready = await pay.ensureReady().then(() => '', (error: any) => String(error?.code || error?.message || error));
    return {
      real: true, warning: ready,
      record: (input) => input.method === 'check' || input.method === 'cash'
        ? pay.recordOffline({ id: `demo_payment_${input.reference}`, projectId: input.projectId, obligationId: input.obligationId, amountCents: input.amountCents, method: input.method, checkNumber: input.method === 'check' ? String(1000 + (Number.parseInt(input.reference.replace(/\D/g, '').slice(-4) || '0', 10) % 9000)) : undefined, at: input.at, payer: { name: input.payer.name } })
        : pay.charge({ id: `demo_payment_${input.reference}`, projectId: input.projectId, obligationId: input.obligationId, amountCents: input.amountCents, rail: input.method === 'ach' ? 'bank' : 'card', at: input.at, payer: { name: input.payer.name, email: input.payer.email }, initiatedBy: 'customer' }),
      finish: async () => { await pay.settleThrough(new Date(now).toISOString()); }
    };
  }
  // No processor in this build: only cash and check are ever recorded as paid without one.
  return { real: false, record: (input) => offline(input, input.method === 'cash' ? 'cash' : 'check'), finish: async () => {} };
}
