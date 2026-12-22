/**
 * Development-only: the demo company's boards, one per part of the business. **Sales** (the MVP platform's one
 * pipeline, `generic_roofing` in scopes/flow-setup.ts, kept as the organization's entry scope) runs every lead from
 * the first call to signed or lost, whatever the trade. A won sale starts a production board for each trade the job
 * has: **Roofing** (the in-house roofing groups), **Gutters** and **Siding** (the subcontractors), each from pre-production
 * through scheduled, in production, completed and closed out. A roof-and-gutters job is on both.
 *
 * What starts production is data, not code: the Sales board's Signed stage carries one `scopes.activateTemplate.v1`
 * binding per trade, each with a condition on the project's tags (Roofing, Gutters, Siding), editable in the Automations
 * Hub like any board's wiring (docs/architecture/opportunities.md). A booked sales appointment, a completed one, a
 * sent proposal and a signed one move a lead along Sales (exits.ts `FORWARD`); production stages move by hand. Lost is
 * the Sales board's Cancelled column, and its movement rules say where a lead is lost or cancelled from.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import type { DemoTrade, DemoTrades } from './profile.js';
import { libraryData } from '../../config-library/library.js';
import { addSalesMoves, demoMovementRules, demoInsuranceClaimDefinition, demoInspectionRoutingRule, demoRepairDefinition, DEMO_EXIT_OUTCOMES, DEMO_INSPECTION_SOURCE } from './exits.js';

export { DEMO_BOARD_ID, DEMO_BOARD_ROOT, DEMO_LOST_COLUMN, DEMO_SALES_STAGES, DEMO_PRODUCTION_STAGES, DEMO_STAGES, DEMO_PRODUCTION_BOARDS, DEMO_PRODUCTION_INSTANCE, type DemoStageKey } from './board-ids.js';
import { DEMO_BOARD_ID, DEMO_BOARD_ROOT, DEMO_LOST_COLUMN, DEMO_SALES_STAGES, DEMO_PRODUCTION_STAGES, DEMO_STAGES, DEMO_PRODUCTION_BOARDS, DEMO_PRODUCTION_INSTANCE, type DemoStageKey } from './board-ids.js';

/** The platform board each trade's crew work comes from: its board-level bindings (the to-dos a crew visit gives whoever is on it) are the demo board's too. */
const LIBRARY_BOARDS: Record<DemoTrade, string> = { roofing: 'roof_replacement', gutters: 'gutters', siding: 'siding_replacement' };
const CREW_VISIT_EVENT = 'project.event_scheduled';

/** The library board's bindings on a scheduled visit, so the demo board needs no copy of their wording. */
function crewVisitBindings(trade: DemoTrade): JsonObject[] {
  const library = object(libraryData('scope_template', LIBRARY_BOARDS[trade]));
  const bindings = object(object(library.work_plan).automation_bindings)[CREW_VISIT_EVENT];
  return Array.isArray(bindings) ? JSON.parse(JSON.stringify(bindings)) as JsonObject[] : [];
}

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
        title: `Start the ${board.name.toLowerCase()} job`, description: `A signed job tagged ${board.tag} starts on the ${board.name} board.`,
        explainer: `A signed job tagged ${board.tag} starts on the ${board.name} board.`
      }))
  };
  // Leaving part-way (exits.ts): an insurance claim (which ends on Roofing) or a repair, chosen by the visit's result.
  addSalesMoves(nodes, { first_call: DEMO_SALES_STAGES.first_call[0], appointment: DEMO_SALES_STAGES.appointment[0], proposal: DEMO_SALES_STAGES.proposal[0], signed: DEMO_SALES_STAGES.signed[0] },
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
      metadata: { board_color: '#175cd3', canceled_column: { id: DEMO_LOST_COLUMN, title: 'Lost', color: '#667085' }, movement_rules: demoMovementRules(DEMO_SALES_STAGES.signed[0]) },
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
// Key order is not compared: a saved template comes back with its keys in the store's order.
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value as JsonObject).sort().map((key) => [key, sorted((value as JsonObject)[key])])) : value;
const shape = (definition: unknown) => JSON.stringify(sorted([stageIds(definition), text(object(definition).name), ((rootNode(definition)?.children as JsonObject[] | undefined) || []).map((node) => [object(node.automation_bindings), node.external_triggers || [], node.timers || []]), object(object(object(definition).work_plan).metadata).movement_rules || [], object(object(object(definition).work_plan).automation_bindings)]));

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
    // A copy's leads already run the older version: they take the new one's triggers and hand-offs, keeping where they are.
    if (version) await (await import('../../scopes/instances.js')).updateScopeInstances(ctx.orgId, branchId, id, { mode: 'apply', actor_user_id: ctx.userId });
  }
  const mine = new Set(definitions.map((definition) => text(definition.id)));
  const others = (await listScopeTemplates(ctx.orgId, branchId, { include_disabled: true })).map((row) => text(row.id)).filter((id) => id && !mine.has(id));
  const flags = await readScopeFlagState(ctx.orgId, branchId);
  const toggles = Object.fromEntries([...[...mine].map((id) => [id, true] as const), ...others.map((id) => [id, false] as const)].filter(([id, value]) => flags.flags[id] !== value));
  if (Object.keys(toggles).length) await patchScopeFlags(ctx.orgId, { expected_revision: flags.revision, flags: toggles }, branchId);
  // The free inspection form's leads enter Sales at Appointment; everything else starts at the first call.
  const { saveSourceCatalog, readSourceCatalog } = await import('../../crm/sources.js');
  const catalog = await readSourceCatalog(ctx.orgId) as unknown as { sources?: JsonObject[] };
  // Added, or brought up to date (a copy of an older master gets the current source, `setup.ts`), keeping its place.
  const listed = (catalog.sources || []).map(({ path_label: _label, depth: _depth, ...rest }) => rest as JsonObject);
  const at = listed.findIndex((source) => text(source.id) === DEMO_INSPECTION_SOURCE.id);
  const wanted = { ...DEMO_INSPECTION_SOURCE, position: at >= 0 ? listed[at]!.position ?? at : listed.length } as JsonObject;
  if (at < 0 || JSON.stringify(listed[at]) !== JSON.stringify({ ...listed[at], ...wanted })) {
    await saveSourceCatalog(ctx.orgId, { ...catalog, sources: at < 0 ? [...listed, wanted] : listed.map((source, index) => index === at ? { ...source, ...wanted } : source) } as never);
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
  // Added, or brought up to date where they differ (a copy of an older master), keeping their place.
  const merged = [...outcomes.map((item) => { const ours = DEMO_EXIT_OUTCOMES.find((outcome) => outcome.id === text(item.id)); return ours ? { ...item, ...ours } : item; }),
    ...DEMO_EXIT_OUTCOMES.filter((outcome) => !outcomes.some((item) => text(item.id) === outcome.id))];
  if (JSON.stringify(merged) !== JSON.stringify(outcomes)) await saveWorkConfiguration(ctx.orgId, branchId, { ...config, follow_ups: { ...followUps, outcomes: merged } });
  return {
    boardId: DEMO_BOARD_ID, boardRootId: DEMO_BOARD_ROOT, lostColumnId: DEMO_LOST_COLUMN, changed,
    productionBoards: Object.fromEntries(on.map((trade) => [trade, DEMO_PRODUCTION_BOARDS[trade].id])) as Partial<Record<DemoTrade, string>>,
    stages: Object.fromEntries(Object.entries(DEMO_STAGES).map(([key, [id]]) => [key, id])) as Record<DemoStageKey, string>
  };
}
