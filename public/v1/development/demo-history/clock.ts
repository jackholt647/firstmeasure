/**
 * Development-only: run a piece of work as if it happened at another time.
 *
 * The demo history writes through the real domain writers, and every one of them stamps
 * the server clock (`new Date()`, `Date.now()`); none takes a caller time for its
 * `created_at`, history row, activity event or revision. Rather than patch dozens of
 * tables after the fact, `atTime(when, run)` shifts the clock for `run` and everything it
 * awaits, through an AsyncLocalStorage scope, so the writers' own stamps read `when`
 * (plus the real time that passes while it runs, so expiry windows still behave).
 *
 * It installs only in the demo history's own worker process (`worker.ts`, forked by
 * `startDemoHistory`), which serves no requests and runs no other organization's queues, or in
 * a test; never in a web or platform worker process. Even there, nothing outside a scope sees a
 * shifted clock, and a scope is switched off when its `run` settles, so a timer started inside
 * it reads the real clock afterwards. Development data only; production never loads this module.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

type Scope = { offset: number; active: boolean };
const scopes = new AsyncLocalStorage<Scope>();
const RealDate = Date;
const realNow = RealDate.now.bind(RealDate);
let installed = false;

function shift() {
  const scope = scopes.getStore();
  return scope?.active ? scope.offset : 0;
}

function install() {
  if (installed) return;
  const { env } = require_env();
  if (env.isProduction || env.dataEnvironment !== 'development') throw new Error('The demo clock runs only on development data.');
  // Never in a process that serves anyone else: only the demo history's own worker (worker.ts), or a test.
  if (process.env.PLATFORM_PROCESS_ROLE !== 'demo_history' && process.env.NODE_ENV !== 'test') throw new Error('The demo clock runs only in the demo history worker process.');
  // Date.now is shared by every reference to Date, including ones captured before install.
  RealDate.now = () => realNow() + shift();
  // `new Date()` with no arguments is the other way code reads the clock. A Proxy keeps
  // `instanceof Date`, statics and subclassing exactly as they were.
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return Reflect.construct(target, args.length ? args : [realNow() + shift()], newTarget);
    },
    apply(target, thisArg, args) {
      // Date() called as a function returns a string of the current time.
      return shift() ? new RealDate(realNow() + shift()).toString() : Reflect.apply(target, thisArg, args);
    }
  }) as DateConstructor;
  installed = true;
}

let envModule: typeof import('../../src/config/env.js') | null = null;
function require_env() {
  if (!envModule) throw new Error('Call prepareDemoClock() before atTime().');
  return envModule;
}

/** Loads what the clock checks and installs it. Call once before the first `atTime`. */
export async function prepareDemoClock() {
  envModule = await import('../../src/config/env.js');
  install();
}

/** Runs `run` with the clock reading `when` (ISO string or epoch ms) as it starts. */
export async function atTime<T>(when: string | number | Date, run: () => Promise<T>): Promise<T> {
  install();
  const target = typeof when === 'number' ? when : new RealDate(when as string).getTime();
  if (!Number.isFinite(target)) return run();
  const scope: Scope = { offset: target - realNow(), active: true };
  try {
    return await scopes.run(scope, run);
  } finally {
    scope.active = false;
  }
}

/** The real time, whatever scope the caller is in. */
export const realTime = () => realNow();

/**
 * Runs `run` on the real clock, even inside a shifted scope. For signed requests to outside services (object
 * storage), which a shifted clock would make the service refuse, and whose client may keep a "correction" for the
 * skew it saw and apply it to every later request, shifted or not.
 */
export function onRealClock<T>(run: () => T): T {
  return scopes.run({ offset: 0, active: false }, run);
}
