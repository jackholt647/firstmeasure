/**
 * Development-only: the demo company's price book, for the trades that are on. Roofing is what the price book setup
 * (pricebook.setup.apply, as the owner) writes for a GAF and Owens Corning shingle installer in the Northeast, plus
 * the market items the roofing proposals price from, with this company's sell prices and costs. Gutters and siding are
 * the company's own items. Prices are sized for the profile's tickets: a 25-square replacement about $15.5k, gutters
 * $1.8k-$3.5k, siding $9k-$28k, repairs $450-$2.5k.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { DemoTrade, DemoTrades } from './profile.js';

type Price = { price: number; cost: number };
/** Market items (already in every organization's book): this company's sell price and cost. */
const MARKET: Record<DemoTrade, Record<string, Price>> = {
  roofing: {
    tearoff: { price: 85, cost: 38 }, gaf_hd: { price: 398, cost: 168 }, gaf_uhdz: { price: 465, cost: 205 }, owens_duration: { price: 405, cost: 172 },
    underlayment: { price: 42, cost: 17 }, gaf_feltbuster: { price: 49, cost: 21 }, ice_water: { price: 78, cost: 36 }, gaf_weatherwatch: { price: 92, cost: 44 },
    starter: { price: 2.45, cost: 0.95 }, ridge_cap: { price: 4.25, cost: 1.85 }, drip_edge: { price: 3.25, cost: 1.15 }, valley_metal: { price: 8.75, cost: 3.4 },
    step_flashing: { price: 9.5, cost: 3.6 }, chimney_flashing: { price: 225, cost: 85 }, pipe_boot: { price: 95, cost: 32 }, ridge_vent: { price: 7.5, cost: 2.9 },
    steep_slope: { price: 35, cost: 15 }, pipe_boot_lifetime: { price: 385, cost: 140 }, warranty_system_plus: { price: 450, cost: 120 }, sealant_misc: { price: 65, cost: 22 }
  },
  gutters: {
    gutter_replace: { price: 14.25, cost: 6.1 }, downspout: { price: 11.5, cost: 4.8 }, gutter_removal: { price: 2.25, cost: 0.9 }, gutter_guard: { price: 9.5, cost: 4.1 }
  },
  siding: {}
};
type Own = { id: string; name: string; category: string; unit: string; price: number; cost: number; description: string; options?: unknown[] };
const colors = (values: string[]) => [{ id: 'color', label: 'Color', input_type: 'single_select', required: false, values: values.map((label, index) => ({ id: label.toLowerCase().replace(/[^a-z0-9]+/g, '_'), label, ...(index ? {} : { is_default: true }) })) }];
/** The company's own items (ids for siding are the ones scope generation names). */
const OWN: Record<DemoTrade, Own[]> = {
  roofing: [
    { id: 'demo_decking', name: 'Replace roof decking (7/16" OSB)', category: 'shingle_roofs', unit: 'ea', price: 95, cost: 32, description: 'Per 4×8 sheet of rotted or delaminated decking replaced.' },
    { id: 'demo_dumpster', name: 'Dumpster and disposal', category: 'disposal', unit: 'ea', price: 595, cost: 410, description: 'Roll-off dumpster, haul-away and landfill fees.' },
    { id: 'demo_repair_service_call', name: 'Roof repair — service call', category: 'misc', unit: 'ea', price: 395, cost: 140, description: 'Trip, inspection and the first hour of repair.' },
    { id: 'demo_repair_shingles', name: 'Shingle repair (per square)', category: 'shingle_roofs', unit: 'sq', price: 650, cost: 240, description: 'Remove and replace damaged shingles and underlayment, matched as closely as possible.' },
    { id: 'demo_repair_flashing', name: 'Reflash chimney or wall', category: 'flashing', unit: 'ea', price: 875, cost: 290, description: 'New step and counter flashing, sealed.' },
    { id: 'demo_repair_pipe_boot', name: 'Replace pipe boot', category: 'accessories', unit: 'ea', price: 245, cost: 70, description: 'New lifetime pipe boot, shingles reset around it.' }
  ],
  gutters: [
    { id: 'demo_gutter_6in', name: '6" seamless K-style gutter', category: 'gutters', unit: 'lf', price: 17.5, cost: 7.6, description: '6-inch .032 aluminum seamless gutter with hidden hangers every 24".', options: colors(['White', 'Brown', 'Black', 'Musket Brown']) },
    { id: 'demo_downspout_3x4', name: '3"×4" downspout', category: 'gutters', unit: 'lf', price: 14.5, cost: 6.2, description: 'Oversized downspout for 6-inch gutter.', options: colors(['White', 'Brown', 'Black']) },
    { id: 'demo_gutter_elbows', name: 'Downspout elbows and extensions', category: 'gutters', unit: 'ea', price: 28, cost: 9, description: 'A, B elbows and 3 ft extensions, per downspout.' }
  ],
  siding: [
    { id: 'siding_panel', name: 'Vinyl siding (installed)', category: 'siding', unit: 'sq', price: 495, cost: 210, description: 'Double 4" vinyl lap siding over new house wrap, per 100 sq ft of wall.', options: colors(['Arctic White', 'Pebblestone Clay', 'Granite Gray', 'Sandstone Beige']) },
    { id: 'demo_siding_fiber_cement', name: 'Fiber cement lap siding (installed)', category: 'siding', unit: 'sq', price: 1050, cost: 470, description: 'Pre-finished fiber cement lap siding, 7" exposure, per 100 sq ft of wall.', options: colors(['Arctic White', 'Iron Gray', 'Navy Blue', 'Evening Blue', 'Khaki Brown']) },
    { id: 'demo_siding_removal', name: 'Remove existing siding', category: 'siding', unit: 'sq', price: 110, cost: 45, description: 'Strip and dispose of existing siding, per 100 sq ft.' },
    { id: 'demo_house_wrap', name: 'House wrap', category: 'siding', unit: 'sq', price: 55, cost: 18, description: 'Weather-resistive barrier, taped seams, per 100 sq ft.' },
    { id: 'siding_trim', name: 'Trim, corners and J-channel', category: 'siding', unit: 'lf', price: 9.75, cost: 3.6, description: 'Outside and inside corners, J-channel and window/door trim.' },
    { id: 'demo_soffit_fascia', name: 'Soffit and fascia', category: 'siding', unit: 'lf', price: 21, cost: 8.5, description: 'Vented vinyl soffit and aluminum fascia wrap.' }
  ]
};
export const DEMO_PRICEBOOK_SOURCE = 'demo_company';

/** The ids each enabled trade has, by key (the item id itself; market and own items alike). */
export function demoPricebookIds(trades: DemoTrades): Record<DemoTrade, Record<string, string>> {
  const ids = (trade: DemoTrade) => trades[trade] ? Object.fromEntries([...Object.keys(MARKET[trade]), ...OWN[trade].map((item) => item.id)].map((id) => [id, id])) : {};
  return { roofing: ids('roofing'), gutters: ids('gutters'), siding: ids('siding') };
}

export async function installDemoPricebook(ctx: PlatformAuthContext, trades: DemoTrades) {
  const { getOrganizationPricebook, saveOrganizationCatalog } = await import('../../pricebook/storage.js');
  let setup: unknown = null;
  if (trades.roofing) {
    // What finishing the price book setup writes: lib-* products, measurement defaults (materials from the report).
    const { initializePublication } = await import('../../platform/publication/bootstrap.js');
    const { invokeAction } = await import('../../platform/publication/actions.js');
    const { userPublicationContext } = await import('../../platform/publication/context.js');
    initializePublication();
    const result = await invokeAction(userPublicationContext(ctx, { mode: 'command' }), { action: 'pricebook.setup.apply', target: { scope: 'organization', organizationId: ctx.orgId } },
      { trade: 'roofing', roof_types: ['shingle'], brands: ['gaf', 'owens_corning'], region: 'northeast', waste: 'roof' }, { idempotencyKey: `demo-company:pricebook:${ctx.orgId}` }) as { value?: { items?: number } };
    setup = { items: result.value?.items ?? null };
  }
  const book = await getOrganizationPricebook(ctx.orgId);
  const items = book.catalog.items as Record<string, unknown>[];
  const byId = new Map(items.map((item) => [String(item.id), item]));
  const next = new Map(byId);
  let changed = 0;
  const put = (item: Record<string, unknown>) => { next.set(String(item.id), item); changed += 1; };
  for (const trade of Object.keys(MARKET) as DemoTrade[]) {
    if (!trades[trade]) continue;
    for (const [id, { price, cost }] of Object.entries(MARKET[trade])) {
      const item = byId.get(id);
      if (!item) continue;
      const metadata = (item.metadata || {}) as Record<string, unknown>;
      // A price someone changed after the demo company set it is theirs.
      if (metadata.price_source && metadata.price_source !== DEMO_PRICEBOOK_SOURCE) continue;
      if (Number(item.unit_price) === price && Number(item.internal_cost) === cost) continue;
      put({ ...item, unit_price: price, unitPrice: price, base_price: price, internal_cost: cost, metadata: { ...metadata, price_source: DEMO_PRICEBOOK_SOURCE } });
    }
    for (const own of OWN[trade]) {
      if (byId.has(own.id) && ((byId.get(own.id)!.metadata || {}) as Record<string, unknown>).source !== DEMO_PRICEBOOK_SOURCE) continue;
      const item = { id: own.id, kind: 'atomic', name: own.name, category: own.category, segment: 'all', unit: own.unit, unit_price: own.price, unitPrice: own.price, base_price: own.price, internal_cost: own.cost,
        description: own.description, external_description: own.description, autoAdd: false, ...(own.options ? { options: own.options } : {}), metadata: { source: DEMO_PRICEBOOK_SOURCE, price_source: DEMO_PRICEBOOK_SOURCE } };
      const before = byId.get(own.id);
      if (before && Number(before.unit_price) === own.price && Number(before.internal_cost) === own.cost && String(before.name) === own.name) continue;
      put(item);
    }
  }
  if (changed) await saveOrganizationCatalog(ctx.orgId, { ...book.catalog, items: [...next.values()] }, Number(book.manifest.revision));
  return { setup, changed, ids: demoPricebookIds(trades) };
}
