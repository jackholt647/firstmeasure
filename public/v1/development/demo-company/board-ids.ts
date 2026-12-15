/**
 * Development-only: the ids of the demo company's boards and stages, which the demo history moves projects through.
 * Kept apart from board.ts (setup, given to every copy at launch) because a change here changes the history: it is in
 * the master's generator version (signup-suite/master.ts `generatorVersion`), and board.ts is not.
 */
import type { DemoTrade } from './profile.js';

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


/** The instance key the Signed stage's bindings start production with: one production plan per trade per project. */
export const DEMO_PRODUCTION_INSTANCE = 'sold';
