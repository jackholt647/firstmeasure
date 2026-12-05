// A release across any number of web nodes without taking them all out together (scaling audit 2026-12-04,
// infrastructure finding 6). The platform lane used to activate every role at once: with one web node that is the
// node's own business (fm-release hands over on the node: rolling replace, or the standby handover), but with a fleet
// it restarted every web node in the same seconds.
//
// Here activation goes in waves. The first wave is every role that is not a web node (worker, legacy: one of each,
// nothing to stagger) plus the first web nodes; each later wave is the next web nodes. A wave is one node by
// default, or `fraction` of the web nodes, and never all of them when there is more than one: at least one web node
// is always left serving, on the old release or the new. A wave starts only after every node of the wave before
// answered ready on the release (fm-release activate waits for that on the node and puts the node back itself if it
// never does). The first failure stops the rollout: nodes not reached yet keep serving the release they had.
//
// Pure orchestration: no SSH, no addresses. The lane gives it the roles and what "activate" means.
import { isWebRole } from "../lib/common.mjs";

/** How many web nodes move at once: one by default, `fraction` of them (rounded down), never all when there are several. */
export function waveSize(webCount, fraction = 0) {
  if (webCount <= 1) return webCount;
  const share = Number.isFinite(Number(fraction)) ? Math.floor(webCount * Math.max(0, Math.min(1, Number(fraction)))) : 0;
  return Math.min(webCount - 1, Math.max(1, share));
}

/** The roles in the order they move. `together`: one wave (a release that restarts nothing). */
export function rolloutWaves(roles, { fraction = 0, together = false, isWeb = isWebRole } = {}) {
  if (!roles.length) return [];
  if (together) return [[...roles]];
  const web = roles.filter(isWeb);
  const others = roles.filter((role) => !isWeb(role));
  const size = waveSize(web.length, fraction);
  const waves = [];
  for (let index = 0; index < web.length; index += Math.max(1, size)) waves.push(web.slice(index, index + Math.max(1, size)));
  if (!waves.length) return [others];
  waves[0] = [...others, ...waves[0]];
  return waves;
}

const NOT_REACHED = "not reached: the rollout stopped at an earlier node";

/**
 * Runs `work(role)` wave by wave; resolves `{ results: { role: answer }, stopped }`. A wave whose answers are not all
 * `ok` stops the rollout unless `forgive(failedRoles)` resolves true (a pool node that vanished mid-release): those
 * answers are marked `left_out` and the next wave runs. Roles never reached answer
 * `{ ok: false, skipped: true, rolled_back: true }`: nothing was done to them.
 */
export async function runWaves(waves, work, { forgive = async () => false, log = () => {}, label = "activating" } = {}) {
  const results = {};
  let stopped = false;
  for (const [index, wave] of waves.entries()) {
    if (stopped) {
      for (const role of wave) results[role] = { ok: false, skipped: true, rolled_back: true, error: NOT_REACHED };
      continue;
    }
    if (waves.length > 1) log(`${label} wave ${index + 1} of ${waves.length}: ${wave.join(", ")}`);
    const answers = await Promise.all(wave.map(async (role) => {
      try { return await work(role); } catch (error) { return { ok: false, error: String(error?.message || error) }; }
    }));
    wave.forEach((role, at) => { results[role] = answers[at]; });
    const failed = wave.filter((role) => !results[role]?.ok);
    if (!failed.length) continue;
    if (await forgive(failed)) {
      for (const role of failed) results[role] = { ...results[role], left_out: true };
      continue;
    }
    stopped = true;
  }
  return { results, stopped };
}

/** The roles of a finished `runWaves` that really failed (not skipped, not forgiven). */
export function failedRoles(results) {
  return Object.keys(results).filter((role) => !results[role].ok && !results[role].skipped && !results[role].left_out);
}
