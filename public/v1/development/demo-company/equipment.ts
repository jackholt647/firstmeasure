/**
 * Development-only: the demo roofing company's equipment and yard, through the equipment registry's own writers.
 * Types are kinds of equipment; units are the things the company owns. Safe to run again: stable ids, and a unit or
 * type someone edited is left as it is.
 */
import type { JsonObject } from '../../platform/storage.js';
import { demoId } from './ids.js';

type TypeSpec = { key: string; name: string; kind: 'vehicle' | 'trailer' | 'tool' | 'other'; category: string; icon: string; description: string };
const TYPES: TypeSpec[] = [
  { key: 'crew_truck', name: 'Crew truck', kind: 'vehicle', category: 'vehicles', icon: 'fa-truck-pickup', description: 'Heavy-duty pickup that tows a dump trailer and carries the crew.' },
  { key: 'dump_truck', name: 'Dump truck', kind: 'vehicle', category: 'vehicles', icon: 'fa-truck', description: 'One-ton dump body for tear-off debris.' },
  { key: 'service_van', name: 'Service van', kind: 'vehicle', category: 'vehicles', icon: 'fa-van-shuttle', description: 'Repair and service calls.' },
  { key: 'dump_trailer', name: 'Dump trailer', kind: 'trailer', category: 'trailers', icon: 'fa-trailer', description: '14 ft hydraulic dump trailer for tear-off.' },
  { key: 'hoist', name: 'Ladder hoist', kind: 'tool', category: 'tools', icon: 'fa-elevator', description: 'Powered ladder hoist for bundles up to 250 lb.' },
  { key: 'compressor', name: 'Air compressor', kind: 'tool', category: 'tools', icon: 'fa-wind', description: 'Gas compressor that runs two to three nailers.' },
  { key: 'ladder', name: '32 ft extension ladder', kind: 'tool', category: 'tools', icon: 'fa-stairs', description: 'Fiberglass extension ladder with standoff.' },
  { key: 'fall_kit', name: 'Fall protection kit', kind: 'tool', category: 'tools', icon: 'fa-user-shield', description: 'Harnesses, ropes, lifelines and roof anchors for a crew of three.' },
  { key: 'magnet', name: 'Magnetic nail sweeper', kind: 'tool', category: 'tools', icon: 'fa-magnet', description: 'Rolling magnet for clean-up.' }
];
type UnitSpec = { key: string; type: string; name: string; identifier: string; year?: number; make?: string; model?: string; plate?: string };
const UNITS: UnitSpec[] = [
  { key: 'truck_01', type: 'crew_truck', name: 'Truck 01', identifier: 'T-01', year: 2022, make: 'Ford', model: 'F-350 Super Duty', plate: 'DEMO-101' },
  { key: 'truck_02', type: 'dump_truck', name: 'Truck 02', identifier: 'T-02', year: 2021, make: 'Ford', model: 'F-450 Dump', plate: 'DEMO-102' },
  { key: 'truck_03', type: 'crew_truck', name: 'Truck 03', identifier: 'T-03', year: 2019, make: 'Chevrolet', model: 'Silverado 3500HD', plate: 'DEMO-103' },
  { key: 'service_van', type: 'service_van', name: 'Service van', identifier: 'V-01', year: 2020, make: 'Ford', model: 'Transit 250', plate: 'DEMO-104' },
  { key: 'trailer_1', type: 'dump_trailer', name: 'Dump trailer 1', identifier: 'DT-1', year: 2021, make: 'Big Tex', model: '14LP' },
  { key: 'trailer_2', type: 'dump_trailer', name: 'Dump trailer 2', identifier: 'DT-2', year: 2023, make: 'Big Tex', model: '14LP' },
  { key: 'hoist_1', type: 'hoist', name: 'Ladder hoist', identifier: 'H-1', make: 'Bil-Jax', model: 'Hoist 400' },
  { key: 'compressor_1', type: 'compressor', name: 'Compressor 1', identifier: 'C-1', make: 'Rolair', model: 'GD5000' },
  { key: 'compressor_2', type: 'compressor', name: 'Compressor 2', identifier: 'C-2', make: 'Rolair', model: 'GD5000' },
  { key: 'compressor_3', type: 'compressor', name: 'Compressor 3', identifier: 'C-3', make: 'Makita', model: 'MAC5200' },
  { key: 'ladder_1', type: 'ladder', name: 'Ladder 1', identifier: 'L-1' },
  { key: 'ladder_2', type: 'ladder', name: 'Ladder 2', identifier: 'L-2' },
  { key: 'ladder_3', type: 'ladder', name: 'Ladder 3', identifier: 'L-3' },
  { key: 'fall_kit_1', type: 'fall_kit', name: 'Fall kit 1', identifier: 'FK-1' },
  { key: 'fall_kit_2', type: 'fall_kit', name: 'Fall kit 2', identifier: 'FK-2' },
  { key: 'fall_kit_3', type: 'fall_kit', name: 'Fall kit 3', identifier: 'FK-3' },
  { key: 'magnet_1', type: 'magnet', name: 'Nail sweeper', identifier: 'M-1' }
];

export async function installDemoEquipment(orgId: string, address: JsonObject) {
  const { ensureEquipmentSeed } = await import('../../equipment/service.js');
  const store = await import('../../equipment/storage.js');
  await ensureEquipmentSeed(orgId);
  const categories = new Map((await store.listCategories(orgId)).map((row) => [String(row.seed_key), row.id]));
  const types = new Set((await store.listTypes(orgId, { includeArchived: true })).map((row) => row.id));
  const units = new Set((await store.listUnits(orgId, { includeArchived: true })).map((row) => row.id));
  const yardId = demoId(orgId, 'yard');
  if (!(await store.listYards(orgId, { includeArchived: true })).some((row) => row.id === yardId)) await store.saveYard(orgId, { id: yardId, name: 'Shop & yard', address });
  let created = 0;
  for (const spec of TYPES) {
    const id = demoId(orgId, `equipment-type:${spec.key}`);
    if (!types.has(id)) await store.saveType(orgId, { id, name: spec.name, kind: spec.kind, category_id: categories.get(spec.category), icon: spec.icon, description: spec.description, tracking: 'unit' } as never);
  }
  const ids: Record<string, string> = {};
  for (const spec of UNITS) {
    const id = ids[spec.key] = demoId(orgId, `equipment:${spec.key}`);
    if (units.has(id)) continue;
    await store.saveUnit(orgId, {
      id, type_id: demoId(orgId, `equipment-type:${spec.type}`), name: spec.name, identifier: spec.identifier, ownership: 'owned', status: 'available',
      ...(spec.year ? { year: spec.year } : {}), ...(spec.make ? { make: spec.make } : {}), ...(spec.model ? { model: spec.model } : {}), ...(spec.plate ? { license_plate: spec.plate } : {}),
      location: { yard_id: yardId, name: 'Shop & yard' }, home_location: { yard_id: yardId }
    } as never);
    created += 1;
  }
  return { yardId, units: ids, created };
}
