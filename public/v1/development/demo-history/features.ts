/**
 * The apps the history writes into. A company that has used the platform for a year and a half
 * has every one of them on and started: any switch that is off is turned on through the ordinary
 * capability writer (recorded like any flag change), and every pending app offer is started as
 * the owner would start it (`startOfferedApp`), so no tab opens on a welcome offer.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';

export const DEMO_HISTORY_FEATURES = ['platform.documents', 'documents.esign', 'documents.payments', 'platform.materials', 'platform.money', 'platform.scheduling', 'platform.contacts', 'apps.projects', 'apps.channels', 'customer_portal.payments'] as const;

export async function ensureDemoHistoryFeatures(ctx: PlatformAuthContext) {
  const { isCapabilityEnabled, capabilityValuesForUser, saveCapabilityValues } = await import('../../platform/capabilities.js');
  const values = await capabilityValuesForUser(ctx.orgId, undefined, undefined, true);
  const off = DEMO_HISTORY_FEATURES.filter(key => values[key] !== true);
  if (off.length) await saveCapabilityValues(ctx.orgId, Object.fromEntries(off.map(key => [key, true])));
  const { readGlobal } = await import('../../platform/storage.js');
  const { offeredAppIds } = await import('../../platform/app-experience/offers.js');
  const { startOfferedApp } = await import('../../platform/app-experience/activation.js');
  const pending = offeredAppIds(((await readGlobal(ctx.orgId)).data as JsonObject)?.app_offers);
  const started: string[] = [], refused: string[] = [];
  for (const id of pending) {
    try { await startOfferedApp(ctx, id); started.push(id); } catch (error: any) { refused.push(`${id}: ${error?.code || error?.message}`); }
  }
  const still = [];
  for (const key of DEMO_HISTORY_FEATURES) if (!(await isCapabilityEnabled(ctx.orgId, key).catch(() => false))) still.push(key);
  return { enabled: off, started, refused, unavailable: still };
}
