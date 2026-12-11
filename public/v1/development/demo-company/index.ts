/**
 * Development-only: a set-up roofing company, everything it has before any project exists (the Signup Suite's "Fully
 * set up" launch; the project history is development/demo-history). One profile so far: a roofing company with three
 * in-house roofing groups that does gutters and siding through subcontractors, in two departments (Sales and
 * Production) on a Sales board and a production board per trade. Trades can be turned off at launch; a trade that is off has no subcontractors, price book
 * items or proposal template.
 *
 * Everything is written through the domains' own writers, as the launching owner: the people generator
 * (roofing-people.ts), scope templates and intake routing, the equipment registry, the price book setup and catalog,
 * pay sheets, the appointment types (the appointment setup, answered), the CRM's referral partners board with a few
 * synthetic partners, every app setup marked finished, the document setup, the proposal delivery defaults, payment settings, default checklists and stats
 * views, and the organization's time zone. It never turns on an app, capability or offer: what the organization has is the
 * launch's configuration (a test checks it). Texts and calls are set up only where the configuration has them. The merchant account and payments readiness are the payments demo's (demoPayments.ensureReady). Nothing is sent and nobody is invited.
 *
 * Safe to run again: stable ids, and each part leaves what is already there (or what someone changed) as it is.
 * Development sandbox organizations only.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import { seedPeopleCompany } from '../roofing-people.js';
import { installDemoBoard, type DemoStageKey } from './board.js';
import { installDemoCrm } from './crm.js';
import { installDemoDashboards } from './dashboards.js';
import { installDemoDocuments } from './documents.js';
import { installDemoEquipment } from './equipment.js';
import { installDemoPaySheets } from './pay.js';
import { DEMO_DEPARTMENT_IDS, DEMO_GROUPS, DEMO_SUBS, demoPeopleCompany } from './people.js';
import { installDemoPricebook } from './pricebook.js';
import { demoProfile, demoProfileTimezone, demoTrades, type DemoProfileId, type DemoTrade, type DemoTrades } from './profile.js';
import { installDemoAppSetups, installDemoAppointments, installDemoChecklists, installDemoMoney, installDemoProfile, installDemoTimezone } from './settings.js';

export { DEMO_APP_SETUPS, installDemoAppSetups } from './settings.js';
export { DEMO_STAGES, DEMO_BOARD_ID, DEMO_LOST_COLUMN, DEMO_PRODUCTION_BOARDS, type DemoStageKey } from './board.js';
export { DEMO_PROFILES, DEMO_TRADES, DEFAULT_DEMO_PROFILE, demoProfileTimezone, demoTrades, type DemoTrade, type DemoTrades, type DemoProfileId } from './profile.js';

export type DemoCompanyInput = { profile?: DemoProfileId | string; trades?: Partial<Record<DemoTrade, boolean>> | null; yard_address?: JsonObject; /** IANA zone; default the profile's (America/New_York). */ time_zone?: string };
export type DemoSub = { id: string; name: string };
export type DemoCompany = {
  profile: DemoProfileId;
  trades: DemoTrades;
  timeZone: string;
  ownerId: string;
  departments: { sales: string; production: string };
  /** Person key (roofing-people.ts) -> user id, for every sub-user the company has. */
  people: Record<string, string>;
  gmId: string;
  officeManagerId: string;
  /** Sales manager first, then the estimator and the sales rep. */
  salesReps: string[];
  productionManager: string;
  serviceTech: string;
  crews: { id: string; key: string; name: string; leadId: string; memberIds: string[] }[];
  /** The subcontractors of each trade, with the names their schedule refs carry (GP-601). */
  subs: { gutters: DemoSub[]; siding: DemoSub[] };
  equipment: { yardId: string; units: Record<string, string> };
  /** The Sales board: every new lead and project starts on it. */
  boardId: string;
  /** Each trade's production board, started when a sale of that trade is signed. */
  productionBoards: Partial<Record<DemoTrade, string>>;
  boardRootId: string;
  lostColumnId: string;
  stages: Record<DemoStageKey, string>;
  /** One proposal for every trade: what a proposal covers is its scope pieces, not its template. */
  templates: { proposal: string; invoice: string; change_order: string; completion_certificate: string };
  pricebook: Record<DemoTrade, Record<string, string>>;
  paymentSchedule: JsonObject[];
  paySheets: string[];
  dashboards: string[];
};

export async function demoCompany(ctx: PlatformAuthContext, input: DemoCompanyInput = {}): Promise<DemoCompany> {
  const profile = demoProfile(input.profile);
  const trades = demoTrades(input.trades);
  // The people first: it checks this is a development sandbox organization and the owner may set it up.
  const { ids } = await seedPeopleCompany(ctx, demoPeopleCompany(trades));
  await installDemoProfile(ctx, trades);
  const timeZone = await installDemoTimezone(ctx, input.time_zone || demoProfileTimezone(profile));
  const board = await installDemoBoard(ctx, trades);
  const equipment = await installDemoEquipment(ctx.orgId, input.yard_address || { formatted: '1180 Industrial Park Road (synthetic)' });
  const pricebook = await installDemoPricebook(ctx, trades);
  const person = (key: string) => ids.people.get(key) || '';
  const crews = (trades.roofing ? DEMO_GROUPS : []).flatMap((spec) => {
    const id = ids.groups.get(spec.key);
    return id ? [{ id, key: spec.key, name: spec.name, leadId: person(spec.lead), memberIds: [spec.lead, ...spec.members].map(person).filter(Boolean) }] : [];
  });
  const subsOf = (trade: 'gutters' | 'siding') => trades[trade] ? DEMO_SUBS[trade].map((spec) => ({ id: ids.companies.get(spec.key) || '', name: spec.name })).filter((entry) => entry.id) : [];
  const subs = { gutters: subsOf('gutters'), siding: subsOf('siding') };
  const paySheets = await installDemoPaySheets(ctx, { crews, gutters: subs.gutters, siding: subs.siding });
  const documents = await installDemoDocuments(ctx, trades);
  await installDemoMoney(ctx);
  await installDemoChecklists(ctx, Object.values(board.productionBoards));
  await installDemoAppointments(ctx, trades);
  await installDemoAppSetups(ctx.orgId, ctx.userId);
  const dashboards = await installDemoDashboards(ctx.orgId, ctx.userId);
  await installDemoCrm(ctx);
  return {
    profile, trades, timeZone, ownerId: ctx.userId,
    departments: { sales: ids.departments.get(DEMO_DEPARTMENT_IDS.sales) || DEMO_DEPARTMENT_IDS.sales, production: ids.departments.get(DEMO_DEPARTMENT_IDS.production) || DEMO_DEPARTMENT_IDS.production },
    people: Object.fromEntries(ids.people),
    gmId: person('gm'), officeManagerId: person('morgan'), salesReps: ['derek', 'sam', 'jasmine'].map(person).filter(Boolean),
    productionManager: person('alex'), serviceTech: person('frank'),
    crews, subs,
    equipment: { yardId: equipment.yardId, units: equipment.units },
    boardId: board.boardId, productionBoards: board.productionBoards, boardRootId: board.boardRootId, lostColumnId: board.lostColumnId, stages: board.stages,
    templates: documents.templates, pricebook: pricebook.ids, paymentSchedule: documents.paymentSchedule, paySheets, dashboards
  };
}
