import { isCapabilityEnabled } from "../platform/capabilities.js";
import { listWorkEventDefinitions } from "./events.js";

/**
 * The events of features this organization has off (`capability` in work/events.ts). They are never sent there, so nothing
 * offers them: not a trigger picker, a notification choice, an agent's catalog or a default rule that listens for one.
 */
export async function eventsTurnedOff(orgId: string): Promise<ReadonlySet<string>> {
  const gated = listWorkEventDefinitions().filter((event) => event.capability), off = new Set<string>();
  const on = new Map(await Promise.all([...new Set(gated.map((event) => event.capability!))].map(async (key) => [key, await isCapabilityEnabled(orgId, key).catch(() => false)] as const)));
  for (const event of gated) if (!on.get(event.capability!)) off.add(event.name);
  return off;
}
