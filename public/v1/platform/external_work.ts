import { insidePlatformPostgresTransaction } from "../src/database/postgres.js";

/**
 * Slow work that leaves the process (a page render, object storage, email) announces itself here, so a test or a
 * diagnostic can see whether it ran while a database transaction was open. A transaction holds a pool connection
 * and its locks for as long as it lasts; this kind of work takes seconds.
 *
 * Nothing listens in normal running: the call is a function call and a check. With
 * EXTERNAL_WORK_TRANSACTION_WARN=1 a process logs each kind once when it happens inside a transaction.
 */
export type ExternalWork = { kind: string; inTransaction: boolean };
type Probe = (work: ExternalWork) => void;

const probes = new Set<Probe>();
const warned = new Set<string>();

export function noteExternalWork(kind: string) {
  if (!probes.size && process.env.EXTERNAL_WORK_TRANSACTION_WARN !== "1") return;
  const work = { kind, inTransaction: insidePlatformPostgresTransaction() };
  for (const probe of probes) probe(work);
  if (work.inTransaction && process.env.EXTERNAL_WORK_TRANSACTION_WARN === "1" && !warned.has(kind)) {
    warned.add(kind);
    console.warn(JSON.stringify({ event: "external_work_in_transaction", kind, at: String(new Error().stack).split("\n").slice(2, 7).map(line => line.trim()) }));
  }
}

/** Listen for external work (tests). Returns the function that stops listening. */
export function watchExternalWork(probe: Probe) {
  probes.add(probe);
  return () => { probes.delete(probe); };
}
