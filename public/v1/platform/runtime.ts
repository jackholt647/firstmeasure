import { env } from "../src/config/env.js";

/** HTTP replicas never own platform schedulers in the clustered deployment. */
export function platformBackgroundAllowed() {
  if (env.isTest || process.env.PLATFORM_BACKGROUND_DISABLED === "1") return false;
  return env.deploymentTopology === "single" || process.env.PLATFORM_PROCESS_ROLE === "worker";
}

/**
 * True in a clustered deployment's HTTP processes: the platform worker
 * (src/platform_worker.ts) runs the recurring lanes once under a lease, so
 * these processes start no timer for them. The same rule as
 * platformBackgroundAllowed, without its test and kill-switch cases, for
 * timers that had neither.
 */
export function platformTimersRunOnWorker() {
  return env.deploymentTopology === "cluster" && process.env.PLATFORM_PROCESS_ROLE !== "worker";
}
