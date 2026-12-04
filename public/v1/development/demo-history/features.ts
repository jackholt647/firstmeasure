/**
 * The apps the history writes into. The history adds data, never apps: the organization's configuration (on dev, the
 * saved `swf_mvp_platform` sandbox configuration) decides which apps are on, where they are placed and which are left
 * as offers. These are the switches the history's writers need, every one of which that configuration has on; one that
 * is off is turned on through the ordinary capability writer (recorded like any flag change). An offered app is started
 * (`startOfferedApp`, as the owner would) only when its offer holds back one of these switches (a configuration that
 * leaves Docs as an offer); every other offer stays an offer. Nothing else is switched and no placement is changed.
 *
 * Not here on purpose: `apps.channels` (the configuration has Channels only behind the Notes tray, its app off; the
 * company channels' talk is written only where the app is on), `documents.payments` and `customer_portal.payments`
 * (the configuration does not set them; invoices and payments are recorded in Money).
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';

export const DEMO_HISTORY_FEATURES = ['platform.documents', 'documents.esign', 'platform.materials', 'platform.money', 'platform.scheduling', 'platform.contacts', 'apps.projects'] as const;

export async function ensureDemoHistoryFeatures(ctx: PlatformAuthContext) {
  const { isCapabilityEnabled, capabilityValuesForUser, saveCapabilityValues } = await import('../../platform/capabilities.js');
  const values = await capabilityValuesForUser(ctx.orgId, undefined, undefined, true);
  const off = DEMO_HISTORY_FEATURES.filter(key => values[key] !== true);
  if (off.length) await saveCapabilityValues(ctx.orgId, Object.fromEntries(off.map(key => [key, true])));
  const { readGlobal } = await import('../../platform/storage.js');
  const { offeredAppIds, offerSwitches } = await import('../../platform/app-experience/offers.js');
  const { startOfferedApp } = await import('../../platform/app-experience/activation.js');
  const needed = new Set<string>(DEMO_HISTORY_FEATURES);
  const pending = offeredAppIds(((await readGlobal(ctx.orgId)).data as JsonObject)?.app_offers).filter(id => offerSwitches(id).some(key => needed.has(key)));
  const started: string[] = [], refused: string[] = [];
  for (const id of pending) {
    try { await startOfferedApp(ctx, id); started.push(id); } catch (error: any) { refused.push(`${id}: ${error?.code || error?.message}`); }
  }
  const still = [];
  for (const key of DEMO_HISTORY_FEATURES) if (!(await isCapabilityEnabled(ctx.orgId, key).catch(() => false))) still.push(key);
  return { enabled: off, started, refused, unavailable: still };
}
