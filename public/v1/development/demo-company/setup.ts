/**
 * Development-only: the demo company's **setup**, the part a copy of a master is given at launch (Jack, 2026-12-15:
 * "We literally were just changing some basic pipeline stuff. Why would it have to take an hour and a half to do a
 * full regen?"). Setup is configuration the demo history does not depend on: the boards (board.ts; their ids, which the
 * history moves projects through, are board-ids.ts), the exits, results, lead source and intake rule (exits.ts), the
 * CRM's referral partners (crm.ts) and the dashboards (dashboards.ts). These files are left out of the master's
 * generator version (signup-suite/master.ts `SETUP_FILES`), so changing them rebuilds no master: every copy runs the
 * current setup when it is made (signup-suite/service.ts `resumeCopy`). Every step adds what is missing and brings up
 * to date what differs, so running it twice changes nothing.
 *
 * Leads for a demo source (`DEMO_SOURCE_LEADS`) come with it: the master's history makes none, so each copy is given
 * them, received through `receiveLead` like any lead (routing and the company's new-lead rules run; nothing sends a
 * text or an email). A retry makes the same leads (stable request ids), never more.
 */
import { createHash } from 'node:crypto';
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import { DEMO_PRODUCTION_BOARDS } from './board-ids.js';
import { installDemoBoard } from './board.js';
import { installDemoCrm } from './crm.js';
import { installDemoDashboards } from './dashboards.js';
import { DEMO_INSPECTION_SOURCE } from './exits.js';
import type { DemoTrade, DemoTrades } from './profile.js';

/** Demo leads given to each copy, per catalog source: how many. */
export const DEMO_SOURCE_LEADS: Record<string, number> = { [DEMO_INSPECTION_SOURCE.id]: 4 };

/** The trades a company already has: a trade whose production board exists (a copy keeps the master's trades). */
async function tradesOf(ctx: PlatformAuthContext): Promise<DemoTrades> {
  const { listScopeTemplates } = await import('../../scopes/storage.js');
  const ids = new Set((await listScopeTemplates(ctx.orgId, ctx.branchId || 'default', { include_disabled: true })).map((row) => String(row.id)));
  return Object.fromEntries((Object.keys(DEMO_PRODUCTION_BOARDS) as DemoTrade[]).map((trade) => [trade, ids.has(DEMO_PRODUCTION_BOARDS[trade].id)])) as DemoTrades;
}

/** Brings a demo company's setup to the current code. Returns what it changed. */
export async function applyDemoSetup(ctx: PlatformAuthContext, trades?: DemoTrades): Promise<JsonObject> {
  const board = await installDemoBoard(ctx, trades || await tradesOf(ctx));
  const crm = await installDemoCrm(ctx);
  const dashboards = await installDemoDashboards(ctx.orgId, ctx.userId);
  return { boards_changed: board.changed, partners_added: crm.partners, dashboards: dashboards.length };
}

/** A UUID that is always the same for this text (the leads route takes its request id as a UUID). */
const stableUuid = (seed: string) => {
  const hex = createHash('sha256').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

/** Gives a company its demo sources' leads (`DEMO_SOURCE_LEADS`) once: a second run finds them made and makes none. */
export async function seedDemoSourceLeads(ctx: PlatformAuthContext): Promise<JsonObject> {
  const { generateSyntheticLeads } = await import('../synthetic-leads.js');
  const report: JsonObject = {};
  for (const [sourceId, count] of Object.entries(DEMO_SOURCE_LEADS)) {
    const made = await generateSyntheticLeads(ctx, { count, source_id: sourceId, request_id: stableUuid(`demo_source_leads:${sourceId}`) }) as JsonObject;
    report[sourceId] = { created: Number(made.created) || 0, skipped: Number(made.skipped) || 0 };
  }
  return report;
}
