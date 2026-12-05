import { chromium, type Browser } from "playwright-core";

/**
 * One headless Chromium per process for rendering (document and proposal PDFs, page pictures), in place of one
 * launch per render.
 *
 * - Renders share the browser and never a page or a context: each caller opens its own with `browser.newPage()`
 *   (which makes a context of its own) and closes it. Nothing a render loads is visible to another.
 * - At most `FIRSTMEASURE_PDF_CONCURRENCY` renders (default 4) run at once in a process; the rest wait in line, in
 *   order. Before this a burst of sends started a browser each.
 * - A browser that crashes or is closed under a render is replaced, and that render runs once more on the new one.
 *   Renders only read their input, so running one again is safe.
 * - A browser is retired after `FIRSTMEASURE_PDF_BROWSER_RENDERS` renders (default 200) so memory it has gathered
 *   is returned, and closed after `FIRSTMEASURE_PDF_BROWSER_IDLE_MS` without work (default 60 s; 0 in tests, so a
 *   test process ends when its work does).
 *
 * A browser is kept per launch configuration (executable and arguments), so callers with different arguments do
 * not change each other's output.
 */
export type SharedBrowserLaunch = { executablePath: string; args: string[] };

type Slot = { key: string; browser: Browser; active: number; served: number; retired: boolean; idle?: NodeJS.Timeout };

const slots = new Map<string, Slot>();
const launching = new Map<string, Promise<Slot>>();
const waiting: Array<() => void> = [];
let running = 0;
const counters = { launches: 0, renders: 0, retries: 0, queued_peak: 0 };

function numberSetting(name: string, fallback: number) {
  const raw = process.env[name];
  const value = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}
const concurrency = () => Math.max(1, Math.floor(numberSetting("FIRSTMEASURE_PDF_CONCURRENCY", 4)));
const rendersPerBrowser = () => Math.max(1, Math.floor(numberSetting("FIRSTMEASURE_PDF_BROWSER_RENDERS", 200)));
const idleMs = () => numberSetting("FIRSTMEASURE_PDF_BROWSER_IDLE_MS", process.env.NODE_ENV === "test" ? 0 : 60_000);

async function takeTurn() {
  if (running < concurrency()) { running += 1; return; }
  await new Promise<void>(resolve => {
    waiting.push(resolve);
    counters.queued_peak = Math.max(counters.queued_peak, waiting.length);
  });
}
function endTurn() {
  const next = waiting.shift();
  // The turn passes straight to the next in line, so `running` stays as it is.
  if (next) next(); else running -= 1;
}

async function closeSlot(slot: Slot) {
  if (slot.idle) clearTimeout(slot.idle);
  if (slots.get(slot.key) === slot) slots.delete(slot.key);
  await slot.browser.close().catch(() => undefined);
}

async function slotFor(launch: SharedBrowserLaunch): Promise<Slot> {
  const key = JSON.stringify([launch.executablePath, launch.args]);
  const current = slots.get(key);
  if (current && !current.retired && current.browser.isConnected()) return current;
  let pending = launching.get(key);
  if (!pending) {
    pending = (async () => {
      const browser = await chromium.launch({ executablePath: launch.executablePath, headless: true, args: launch.args });
      counters.launches += 1;
      const slot: Slot = { key, browser, active: 0, served: 0, retired: false };
      browser.on("disconnected", () => {
        slot.retired = true;
        if (slot.idle) clearTimeout(slot.idle);
        if (slots.get(key) === slot) slots.delete(key);
      });
      slots.set(key, slot);
      return slot;
    })().finally(() => launching.delete(key));
    launching.set(key, pending);
  }
  return pending;
}

function release(slot: Slot) {
  slot.active -= 1;
  if (slot.active > 0) return;
  if (slot.retired || !slot.browser.isConnected()) { void closeSlot(slot); return; }
  const wait = idleMs();
  if (wait <= 0) { slot.retired = true; void closeSlot(slot); return; }
  if (slot.idle) clearTimeout(slot.idle);
  slot.idle = setTimeout(() => { if (slot.active === 0) { slot.retired = true; void closeSlot(slot); } }, wait);
  slot.idle.unref();
}

/**
 * Runs `use` with the process's shared browser. `use` opens its own page (`browser.newPage(...)`) and must close
 * it; it must not close the browser.
 */
export async function withSharedBrowser<T>(launch: SharedBrowserLaunch, use: (browser: Browser) => Promise<T>): Promise<T> {
  await takeTurn();
  try {
    for (let attempt = 0; ; attempt += 1) {
      const slot = await slotFor(launch);
      slot.active += 1;
      slot.served += 1;
      if (slot.idle) { clearTimeout(slot.idle); slot.idle = undefined; }
      if (slot.served >= rendersPerBrowser()) {
        // Renders already on it finish; the next caller gets a new browser.
        slot.retired = true;
        if (slots.get(slot.key) === slot) slots.delete(slot.key);
      }
      try {
        const result = await use(slot.browser);
        counters.renders += 1;
        return result;
      } catch (error) {
        // The browser went away under this render (a crash, an out-of-memory kill): once more on a new one.
        if (attempt === 0 && !slot.browser.isConnected()) { counters.retries += 1; continue; }
        throw error;
      } finally {
        release(slot);
      }
    }
  } finally {
    endTurn();
  }
}

/** Closes every shared browser now (shutdown, tests). Renders in flight fail. */
export async function closeSharedBrowsers() {
  await Promise.all([...launching.values()].map(pending => pending.catch(() => null)));
  await Promise.all([...slots.values()].map(slot => { slot.retired = true; return closeSlot(slot); }));
}

/** Counters for tests and diagnostics: browsers launched, renders done, crash retries, and what is open now. */
export function sharedBrowserStats() {
  return { ...counters, running, waiting: waiting.length, browsers: slots.size, concurrency: concurrency() };
}

/** Test seam: the live browser for a launch configuration, if one is open. */
export function sharedBrowserForTest(launch: SharedBrowserLaunch) {
  return slots.get(JSON.stringify([launch.executablePath, launch.args]))?.browser || null;
}
