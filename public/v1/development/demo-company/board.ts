/**
 * Development-only: the demo company's one board. Every organization starts on the MVP platform's one pipeline
 * (`generic_roofing`, scopes/flow-setup.ts); the demo company runs the same board from first call to finished job, in
 * the Sales and Production lanes, with a stage for each point of the job's life. Stages move by hand (no automations:
 * a finished job simply sits in Completed); a lost or undecided job is the board's Cancelled column, named Lost.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';

export const DEMO_BOARD_ID = 'generic_roofing';
export const DEMO_BOARD_ROOT = 'roofing_phase';
export const DEMO_LOST_COLUMN = 'cancelled';
/** Stage key -> [stage node id, title, colour, lane]. Ids are the board's own node ids; keys are what callers use. */
export const DEMO_STAGES = {
  first_call: ['demo_first_call', 'First call', '#667085', 'sales'],
  appointment: ['demo_appointment', 'Appointment', '#6b5ca5', 'sales'],
  proposal: ['demo_proposal', 'Proposal', '#0e7490', 'sales'],
  signed: ['demo_signed', 'Signed', '#16a34a', 'sales'],
  scheduled: ['demo_scheduled', 'Scheduled', '#2563eb', 'production'],
  in_production: ['demo_in_production', 'In production', '#d97706', 'production'],
  completed: ['demo_completed', 'Completed', '#059669', 'production']
} as const;
export type DemoStageKey = keyof typeof DEMO_STAGES;

export function demoBoardDefinition(): JsonObject {
  const entries = Object.values(DEMO_STAGES);
  return {
    id: DEMO_BOARD_ID,
    name: 'Roofing',
    description: 'Every job from the first call to the finished roof: sales, then production.',
    details: 'First call, Appointment, Proposal and Signed are Sales; Scheduled, In production and Completed are Production. Move a card by hand; Lost holds jobs that did not go ahead.',
    color: '#dc2626',
    icon: 'fa-house-chimney',
    status: 'active',
    category_ids: ['sales', 'production'],
    work_plan: {
      title: 'Roofing',
      terminology: { phase: 'Phase', stage: 'Stage', task: 'To-do', board: 'Board' },
      metadata: { board_color: '#dc2626', canceled_column: { id: DEMO_LOST_COLUMN, title: 'Lost', color: '#667085' } },
      root_nodes: [{
        id: DEMO_BOARD_ROOT, title: 'Roofing', terminology_key: 'work.phase', completion_mode: 'all_children',
        children: entries.map(([id, title, color, lane], index) => ({
          id, title, terminology_key: 'work.stage', completion_mode: 'manual',
          ...(index ? { depends_on: [entries[index - 1]![0]] } : {}),
          metadata: { color, lane }
        }))
      }]
    },
    metadata: { demo_company: true }
  };
}

const text = (value: unknown) => String(value ?? '').trim();
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const stageIds = (definition: unknown) => (((object(object(definition).work_plan).root_nodes as JsonObject[] | undefined)?.[0]?.children as JsonObject[] | undefined) || []).map((node) => text(node.id));

/**
 * Saves the board (replacing the MVP pipeline's stages), turns it on and every other board off, and makes it what
 * every new lead and project starts. Leaves it as it is when it already has these stages.
 */
export async function installDemoBoard(ctx: PlatformAuthContext) {
  const branchId = ctx.branchId || 'default';
  const { readScopeTemplate, saveScopeTemplate, listScopeTemplates, readScopeFlagState, patchScopeFlags } = await import('../../scopes/storage.js');
  const { readIntakeRouting, saveIntakeRouting } = await import('../../scopes/router.js');
  const { ensureProductionCategory } = await import('../../scopes/flow-setup.js');
  await ensureProductionCategory(ctx.orgId);
  const definition = demoBoardDefinition();
  const current = await readScopeTemplate(ctx.orgId, branchId, DEMO_BOARD_ID).catch(() => null) as JsonObject | null;
  const wanted = stageIds(definition);
  const changed = !current || text(current.status) === 'archived' || stageIds(current.definition).join() !== wanted.join();
  if (changed) {
    const version = Number(current?.current_version || current?.version || 0);
    await saveScopeTemplate(ctx.orgId, branchId, { ...definition, ...(version ? { expected_version: version } : {}) }, { publicationAuthorId: ctx.userId });
  }
  const others = (await listScopeTemplates(ctx.orgId, branchId, { include_disabled: true })).map((row) => text(row.id)).filter((id) => id && id !== DEMO_BOARD_ID);
  const flags = await readScopeFlagState(ctx.orgId, branchId);
  const toggles = Object.fromEntries([[DEMO_BOARD_ID, true] as const, ...others.map((id) => [id, false] as const)].filter(([id, on]) => flags.flags[id] !== on));
  if (Object.keys(toggles).length) await patchScopeFlags(ctx.orgId, { expected_revision: flags.revision, flags: toggles }, branchId);
  const routing = await readIntakeRouting(ctx.orgId, branchId);
  if (routing.default_template_id !== DEMO_BOARD_ID || routing.manual_template_id !== DEMO_BOARD_ID || routing.default_entry !== 'scope') {
    const { revision, updated_at: _updatedAt, ...data } = routing as JsonObject & { revision: number };
    await saveIntakeRouting(ctx.orgId, branchId, { expected_revision: revision, data: { ...data, routing_mode: 'default', default_entry: 'scope', default_template_id: DEMO_BOARD_ID, manual_template_id: DEMO_BOARD_ID } });
  }
  return {
    boardId: DEMO_BOARD_ID, boardRootId: DEMO_BOARD_ROOT, lostColumnId: DEMO_LOST_COLUMN, changed,
    stages: Object.fromEntries(Object.entries(DEMO_STAGES).map(([key, [id]]) => [key, id])) as Record<DemoStageKey, string>
  };
}
