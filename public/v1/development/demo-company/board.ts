/**
 * Development-only: the demo company's boards, one per part of the business. **Sales** (the MVP platform's one
 * pipeline, `generic_roofing` in scopes/flow-setup.ts, kept as the organization's entry scope) runs every lead from
 * the first call to signed or lost, whatever the trade. A won sale starts a production board for each trade the job
 * has: **Roofing** (the in-house roofing groups), **Gutters** and **Siding** (the subcontractors), each from pre-production
 * through scheduled, in production, completed and closed out. A roof-and-gutters job is on both.
 *
 * What starts production is data, not code: the Sales board's Signed stage carries one `scopes.activateTemplate.v1`
 * binding per trade, each with a condition on the project's tags (Roofing, Gutters, Siding), editable in the Automations
 * Hub like any board's wiring (docs/architecture/opportunities.md). Stages move by hand; Lost is the Sales board's
 * Cancelled column.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import type { DemoTrade, DemoTrades } from './profile.js';
import { libraryData } from '../../config-library/library.js';
import { addSalesExits, demoInsuranceClaimDefinition, demoInspectionRoutingRule, demoRepairDefinition, DEMO_EXIT_OUTCOMES, DEMO_INSPECTION_SOURCE } from './exits.js';

export const DEMO_BOARD_ID = 'generic_roofing';
export const DEMO_BOARD_ROOT = 'roofing_phase';
export const DEMO_LOST_COLUMN = 'cancelled';
/** Stage key -> [stage node id, title, colour]. Ids are the boards' own node ids; keys are what callers use. */
export const DEMO_SALES_STAGES = {
  first_call: ['demo_first_call', 'First call', '#667085'],
  appointment: ['demo_appointment', 'Appointment', '#6b5ca5'],
  proposal: ['demo_proposal', 'Proposal', '#0e7490'],
  signed: ['demo_signed', 'Signed', '#16a34a']
} as const;
/** The same stages on every production board. */
export const DEMO_PRODUCTION_STAGES = {
  materials: ['demo_materials', 'Pre-production', '#7c3aed'],
  scheduled: ['demo_scheduled', 'Scheduled', '#2563eb'],
  in_production: ['demo_in_production', 'In production', '#d97706'],
  completed: ['demo_completed', 'Completed', '#059669'],
  closed_out: ['demo_closed_out', 'Closed out', '#475467']
} as const;
export const DEMO_STAGES = { ...DEMO_SALES_STAGES, ...DEMO_PRODUCTION_STAGES } as const;
export type DemoStageKey = keyof typeof DEMO_STAGES;
/** Each trade's production board: id, name, colour, icon, the tag that starts it, and who does the work. */
export const DEMO_PRODUCTION_BOARDS: Record<DemoTrade, { id: string; name: string; color: string; icon: string; tag: string; description: string }> = {
  roofing: { id: 'demo_roofing', name: 'Roofing', color: '#dc2626', icon: 'fa-house-chimney', tag: 'Roofing', description: 'Signed roofing jobs, installed by our roofing groups: pre-production (permits, material order and delivery), schedule, install, completion and close-out.' },
  gutters: { id: 'demo_gutters', name: 'Gutters', color: '#0891b2', icon: 'fa-water', tag: 'Gutters', description: 'Signed gutter jobs, installed by our gutter subcontractors: pre-production (permits, material order and delivery), schedule, install, completion and close-out.' },
  siding: { id: 'demo_siding', name: 'Siding', color: '#65a30d', icon: 'fa-border-all', tag: 'Siding', description: 'Signed siding jobs, installed by our siding subcontractors: pre-production (permits, material order and delivery), schedule, install, completion and close-out.' }
};

/** The platform board each trade's crew work comes from: its board-level bindings (the to-dos a crew visit gives whoever is on it) are the demo board's too. */
const LIBRARY_BOARDS: Record<DemoTrade, string> = { roofing: 'roof_replacement', gutters: 'gutters', siding: 'siding_replacement' };
const CREW_VISIT_EVENT = 'project.event_scheduled';

/** The library board's bindings on a scheduled visit, so the demo board needs no copy of their wording. */
function crewVisitBindings(trade: DemoTrade): JsonObject[] {
  const library = object(libraryData('scope_template', LIBRARY_BOARDS[trade]));
  const bindings = object(object(library.work_plan).automation_bindings)[CREW_VISIT_EVENT];
  return Array.isArray(bindings) ? JSON.parse(JSON.stringify(bindings)) as JsonObject[] : [];
}
/** The instance key the Signed stage's bindings start production with: one production plan per trade per project. */
export const DEMO_PRODUCTION_INSTANCE = 'sold';

const stageNodes = (entries: readonly (readonly [string, string, string])[]) => entries.map(([id, title, color], index) => ({
  id, title, terminology_key: 'work.stage', completion_mode: 'manual',
  ...(index ? { depends_on: [entries[index - 1]![0]] } : {}),
  metadata: { color }
}));

export function demoBoardDefinition(trades: Partial<DemoTrades> = { roofing: true, gutters: true, siding: true }): JsonObject {
  const entries = Object.values(DEMO_SALES_STAGES);
  const nodes = stageNodes(entries) as JsonObject[];
  // The sale is won when it is signed: Signed completing starts each trade's production board the job has.
  const signed = nodes[nodes.length - 1]!;
  signed.automation_bindings = {
    onCompleted: (Object.entries(DEMO_PRODUCTION_BOARDS) as [DemoTrade, typeof DEMO_PRODUCTION_BOARDS[DemoTrade]][])
      .filter(([trade]) => trades[trade] !== false)
      .map(([trade, board]) => ({
        id: `start_${trade}_production`, automation: 'scopes.activateTemplate.v1',
        input: { template_id: board.id, instance_key: DEMO_PRODUCTION_INSTANCE },
        conditions: { match: 'all', rules: [{ field: 'project.tags', operator: 'contains', value: board.tag }] },
        explainer: `A signed job tagged ${board.tag} starts on the ${board.name} board.`
      }))
  };
  // Leaving part-way (exits.ts): an insurance claim (which ends on Roofing) or a repair, chosen by the visit's result.
  addSalesExits(nodes, { appointment: DEMO_SALES_STAGES.appointment[0], proposal: DEMO_SALES_STAGES.proposal[0], signed: DEMO_SALES_STAGES.signed[0] },
    { insurance: trades.roofing !== false, repair: true });
  return {
    id: DEMO_BOARD_ID,
    name: 'Sales',
    description: 'Every lead from the first call to signed or lost, for every trade.',
    details: 'First call, Appointment, Proposal and Signed. At Appointment or Proposal the result "Insurance claim" or "Small repair" sends the lead to that board instead. A signed job starts on the board of each trade it has (Roofing, Gutters, Siding, Repair); Lost holds jobs that did not go ahead.',
    color: '#175cd3',
    icon: 'fa-handshake',
    status: 'active',
    category_ids: ['sales'],
    work_plan: {
      title: 'Sales',
      terminology: { phase: 'Phase', stage: 'Stage', task: 'To-do', board: 'Board' },
      metadata: { board_color: '#175cd3', canceled_column: { id: DEMO_LOST_COLUMN, title: 'Lost', color: '#667085' } },
      root_nodes: [{ id: DEMO_BOARD_ROOT, title: 'Sales', terminology_key: 'work.phase', completion_mode: 'all_children', children: nodes }]
    },
    metadata: { demo_company: true }
  };
}

export function demoProductionBoardDefinition(trade: DemoTrade): JsonObject {
  const board = DEMO_PRODUCTION_BOARDS[trade];
  return {
    id: board.id,
    name: board.name,
    description: board.description,
    details: 'Pre-production, Scheduled, In production, Completed and Closed out (paid in full). Started by a signed sale on the Sales board.',
    color: board.color,
    icon: board.icon,
    status: 'active',
    category_ids: ['production'],
    work_plan: {
      title: board.name,
      terminology: { phase: 'Phase', stage: 'Stage', task: 'To-do', board: 'Board' },
      metadata: { board_color: board.color },
      ...(crewVisitBindings(trade).length ? { automation_bindings: { [CREW_VISIT_EVENT]: crewVisitBindings(trade) } } : {}),
      root_nodes: [{ id: `${board.id}_phase`, title: board.name, terminology_key: 'work.phase', completion_mode: 'all_children', children: stageNodes(Object.values(DEMO_PRODUCTION_STAGES)) }]
    },
    metadata: { demo_company: true }
  };
}

const text = (value: unknown) => String(value ?? '').trim();
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const rootNode = (definition: unknown) => (object(object(definition).work_plan).root_nodes as JsonObject[] | undefined)?.[0];
const stageIds = (definition: unknown) => ((rootNode(definition)?.children as JsonObject[] | undefined) || []).map((node) => text(node.id));
/** What the generator owns of a board: its stages, the Signed stage's production bindings and the board's own bindings. */
const shape = (definition: unknown) => JSON.stringify([stageIds(definition), text(object(definition).name), ((rootNode(definition)?.children as JsonObject[] | undefined) || []).map((node) => [object(node.automation_bindings), node.external_triggers || [], node.timers || []]), object(object(object(definition).work_plan).automation_bindings)]);

/**
 * Saves the Sales board (replacing the MVP pipeline's stages) and a production board per trade the company has, turns
 * them on and every other board off, and makes Sales what every new lead and project starts. Leaves a board as it is
 * when it already has this shape.
 */
export async function installDemoBoard(ctx: PlatformAuthContext, trades: Partial<DemoTrades> = { roofing: true, gutters: true, siding: true }) {
  const branchId = ctx.branchId || 'default';
  const { readScopeTemplate, saveScopeTemplate, listScopeTemplates, readScopeFlagState, patchScopeFlags } = await import('../../scopes/storage.js');
  const { readIntakeRouting, saveIntakeRouting } = await import('../../scopes/router.js');
  const { ensureProductionCategory } = await import('../../scopes/flow-setup.js');
  await ensureProductionCategory(ctx.orgId);
  const on = (Object.keys(DEMO_PRODUCTION_BOARDS) as DemoTrade[]).filter((trade) => trades[trade] !== false);
  // Production boards first: the Sales board's bindings name them.
  // Then Repair and the insurance claim (which ends on Roofing), which Sales hands off to.
  const definitions = [...on.map((trade) => demoProductionBoardDefinition(trade)), demoRepairDefinition(),
    ...(trades.roofing !== false ? [demoInsuranceClaimDefinition(DEMO_PRODUCTION_BOARDS.roofing.id)] : []), demoBoardDefinition(trades)];
  let changed = false;
  for (const definition of definitions) {
    const id = text(definition.id);
    const current = await readScopeTemplate(ctx.orgId, branchId, id).catch(() => null) as JsonObject | null;
    if (current && text(current.status) !== 'archived' && shape(current.definition) === shape(definition)) continue;
    const version = Number(current?.current_version || current?.version || 0);
    await saveScopeTemplate(ctx.orgId, branchId, { ...definition, ...(version ? { expected_version: version } : {}) }, { publicationAuthorId: ctx.userId });
    changed = true;
  }
  const mine = new Set(definitions.map((definition) => text(definition.id)));
  const others = (await listScopeTemplates(ctx.orgId, branchId, { include_disabled: true })).map((row) => text(row.id)).filter((id) => id && !mine.has(id));
  const flags = await readScopeFlagState(ctx.orgId, branchId);
  const toggles = Object.fromEntries([...[...mine].map((id) => [id, true] as const), ...others.map((id) => [id, false] as const)].filter(([id, value]) => flags.flags[id] !== value));
  if (Object.keys(toggles).length) await patchScopeFlags(ctx.orgId, { expected_revision: flags.revision, flags: toggles }, branchId);
  // The free inspection form's leads enter Sales at Appointment; everything else starts at the first call.
  const { saveSourceCatalog, readSourceCatalog } = await import('../../crm/sources.js');
  const catalog = await readSourceCatalog(ctx.orgId) as unknown as { sources?: JsonObject[] };
  if (!(catalog.sources || []).some((source) => text(source.id) === DEMO_INSPECTION_SOURCE.id)) {
    await saveSourceCatalog(ctx.orgId, { ...catalog, sources: [...(catalog.sources || []), { ...DEMO_INSPECTION_SOURCE, position: (catalog.sources || []).length }] });
  }
  const inspection = demoInspectionRoutingRule(DEMO_BOARD_ID, DEMO_SALES_STAGES.appointment[0]);
  const routing = await readIntakeRouting(ctx.orgId, branchId);
  const ruled = routing.routing_mode === 'formula' && routing.rules.some((rule) => rule.id === inspection.id && rule.stage_id === inspection.stage_id);
  if (routing.default_template_id !== DEMO_BOARD_ID || routing.manual_template_id !== DEMO_BOARD_ID || routing.default_entry !== 'scope' || !ruled) {
    const { revision, updated_at: _updatedAt, ...data } = routing as JsonObject & { revision: number };
    await saveIntakeRouting(ctx.orgId, branchId, { expected_revision: revision, data: { ...data, routing_mode: 'formula', default_entry: 'scope', default_template_id: DEMO_BOARD_ID, manual_template_id: DEMO_BOARD_ID,
      rules: [...routing.rules.filter((rule) => rule.id !== inspection.id), inspection] } });
  }
  // The results that send a lead to an insurance claim or a repair.
  const { readWorkConfiguration, saveWorkConfiguration } = await import('../../work/config.js');
  const config = await readWorkConfiguration(ctx.orgId, branchId) as JsonObject;
  const followUps = object(config.follow_ups);
  const outcomes = Array.isArray(followUps.outcomes) ? followUps.outcomes as JsonObject[] : [];
  const missing = DEMO_EXIT_OUTCOMES.filter((outcome) => !outcomes.some((item) => text(item.id) === outcome.id));
  if (missing.length) await saveWorkConfiguration(ctx.orgId, branchId, { ...config, follow_ups: { ...followUps, outcomes: [...outcomes, ...missing] } });
  return {
    boardId: DEMO_BOARD_ID, boardRootId: DEMO_BOARD_ROOT, lostColumnId: DEMO_LOST_COLUMN, changed,
    productionBoards: Object.fromEntries(on.map((trade) => [trade, DEMO_PRODUCTION_BOARDS[trade].id])) as Partial<Record<DemoTrade, string>>,
    stages: Object.fromEntries(Object.entries(DEMO_STAGES).map(([key, [id]]) => [key, id])) as Record<DemoStageKey, string>
  };
}
