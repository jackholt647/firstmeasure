/**
 * Development-only: pay sheets for the demo company's assignees (docs/architecture/pay-sheets.md). The in-house
 * roofing groups are paid by the square with steep adders and bring their own dump trailer; gutter subcontractors by
 * the foot of gutter and downspout; siding subcontractors by the square of wall. Rates are placeholders in the range a
 * Northeast residential company pays. Safe to run again: a sheet is found by its assignee and schema and brought up to
 * this definition.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';

const measurement = (definition: string, per_structure = false) => ({ kind: 'measurement' as const, definition, ...(per_structure ? { per_structure } : {}) });
const ROOF_WORK = ['roofing.tear_off', 'roofing.dry_in', 'roofing.install'];
const TRIM = ['roofing.edge_metal', 'roofing.ridge_cap', 'roofing.valleys', 'roofing.wall_flashing', 'roofing.cleanup'];
const DUMP_TRAILER = { name: 'Dump trailer', included: true, provides: [{ item: 'disposal.debris', capacity: 10, per_load: true }] };

type Sheet = { subject: { type: 'resource_group' | 'organization_connection'; id: string }; name: string; schema_ids: string[]; inputs: unknown[]; entries: unknown[]; equipment: unknown[]; work?: unknown[]; duration: unknown };

function roofSheet(id: string, name: string, rateCents: number): Sheet {
  return {
    subject: { type: 'resource_group', id }, name: `${name} — by the square`, schema_ids: ['roofing'],
    inputs: [
      { name: 'squares', label: 'Roof squares', source: measurement('roof.squares', true), required: true },
      { name: 'steep_squares', label: 'Squares over 8/12 up to 12/12', source: measurement('roof.squares_9_to_12'), required: false },
      { name: 'very_steep_squares', label: 'Squares over 12/12', source: measurement('roof.squares_13_plus'), required: false },
      { name: 'extra_layers', label: 'Extra layers to tear off', source: { kind: 'manual' }, required: false, default: 0 }
    ],
    entries: [
      { label: 'Tear off and install', kind: 'piece_rate', unit: 'sq', rate_cents: rateCents, input: 'squares', covers: ROOF_WORK },
      { label: 'Steep adder', kind: 'piece_rate', unit: 'sq', rate_cents: 1000, input: 'steep_squares', covers: ROOF_WORK },
      { label: 'Very steep adder', kind: 'piece_rate', unit: 'sq', rate_cents: 2500, input: 'very_steep_squares', covers: ROOF_WORK },
      { label: 'Extra layer', kind: 'piece_rate', unit: 'layer', rate_cents: 20000, input: 'extra_layers', when: 'extra_layers' }
    ],
    equipment: [DUMP_TRAILER], work: TRIM.map((item) => ({ item, included: true })), duration: { input: 'squares', units_per_day: 18 }
  };
}

function gutterSheet(id: string, name: string, gutterCents: number, downspoutCents: number): Sheet {
  return {
    subject: { type: 'organization_connection', id }, name: `${name} — by the foot`, schema_ids: ['gutters'],
    inputs: [
      { name: 'gutter_feet', label: 'Gutter (eaves)', source: measurement('roof.eave_length'), required: true },
      { name: 'downspout_feet', label: 'Downspout feet', source: { kind: 'manual' }, required: false, default: 0 },
      { name: 'remove_feet', label: 'Old gutter to remove (ft)', source: { kind: 'manual' }, required: false, default: 0 }
    ],
    entries: [
      { label: 'Seamless gutter installed', kind: 'piece_rate', unit: 'ft', rate_cents: gutterCents, input: 'gutter_feet', minimum_cents: 45000 },
      { label: 'Downspout installed', kind: 'piece_rate', unit: 'ft', rate_cents: downspoutCents, input: 'downspout_feet', when: 'downspout_feet' },
      { label: 'Remove old gutter', kind: 'piece_rate', unit: 'ft', rate_cents: 75, input: 'remove_feet', when: 'remove_feet' }
    ],
    equipment: [], duration: { input: 'gutter_feet', units_per_day: 250 }
  };
}

function sidingSheet(id: string, name: string, squareCents: number): Sheet {
  return {
    subject: { type: 'organization_connection', id }, name: `${name} — by the square`, schema_ids: ['siding'],
    inputs: [
      { name: 'wall_area', label: 'Net wall area (sq ft)', source: measurement('exterior_wall.net_area'), required: true },
      { name: 'trim_feet', label: 'Trim and terminations (ft)', source: measurement('exterior_wall.termination_length'), required: false }
    ],
    entries: [
      { label: 'Siding installed (per 100 sq ft)', kind: 'piece_rate', unit: 'sq', rate_cents: squareCents, input: 'wall_area', multiplier: 0.01, minimum_cents: 150000 },
      { label: 'Trim and corners', kind: 'piece_rate', unit: 'ft', rate_cents: 225, input: 'trim_feet', when: 'trim_feet' }
    ],
    equipment: [], duration: { input: 'wall_area', units_per_day: 600 }
  };
}

export type PaySubjects = { crews: { id: string; name: string }[]; gutters: { id: string; name: string }[]; siding: { id: string; name: string }[] };

export async function installDemoPaySheets(ctx: PlatformAuthContext, subjects: PaySubjects) {
  const { listPaySheets, savePaySheet } = await import('../../labor/pay-sheets.js');
  const sheets: Sheet[] = [
    ...subjects.crews.map((crew, index) => roofSheet(crew.id, crew.name, [7000, 6800, 6500][index] ?? 6500)),
    ...subjects.gutters.map((company, index) => gutterSheet(company.id, company.name, [450, 425][index] ?? 450, [350, 325][index] ?? 350)),
    ...subjects.siding.map((company, index) => sidingSheet(company.id, company.name, [16500, 15000][index] ?? 15000))
  ];
  const existing = await listPaySheets(ctx.orgId);
  const ids: string[] = [];
  for (const sheet of sheets) {
    const match = existing.find((row) => row.subject.type === sheet.subject.type && row.subject.id === sheet.subject.id && row.schema_ids.join() === sheet.schema_ids.join());
    const saved = await savePaySheet(ctx.orgId, (match ? { ...sheet, id: match.id, expected_revision: match.revision } : sheet) as never, ctx as never) as { id?: string };
    ids.push(String(saved?.id || match?.id || ''));
  }
  return ids;
}
