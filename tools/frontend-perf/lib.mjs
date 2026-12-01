// Shared pieces of the frontend performance harness (docs/architecture/frontend-performance.md).
// Dev only: signs in with a Playwright storageState from fm-dev-login and drives https://dev.1m8.ai.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { chromium } = createRequire(path.join(repo, "public", "v1", "package.json"))("playwright-core");

export const env = {
  base: process.env.BASE || "https://dev.1m8.ai",
  org: process.env.ORG || "",
  project: process.env.PROJECT || "",
  cpu: Number(process.env.CPU || 4),
  desktop: process.env.DESKTOP === "1",
  state: process.env.STATE || "",
};

export function storageState() {
  if (env.state) return env.state;
  if (env.org) return `/srv/agents/secrets/dev-test-orgs/${env.org}.storage-state.json`;
  return "/srv/agents/secrets/dev-storage-state.json";
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || "/srv/agents/cache/ms-playwright";
  const dir = fs.existsSync(cache) && fs.readdirSync(cache).filter((d) => d.startsWith("chromium-")).sort().pop();
  return dir ? path.join(cache, dir, "chrome-linux64", "chrome") : undefined;
}

// A phone (390x844, touch, DPR 3, Android UA) unless DESKTOP=1. The CPU throttle is set later, with throttle().
export async function launch({ camera = false } = {}) {
  const args = camera ? ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] : [];
  const browser = await chromium.launch({ executablePath: chromePath(), args });
  const ctx = await browser.newContext({
    storageState: storageState(),
    viewport: env.desktop ? { width: 1440, height: 900 } : { width: 390, height: 844 },
    isMobile: !env.desktop, hasTouch: !env.desktop, deviceScaleFactor: env.desktop ? 1 : 3,
    userAgent: env.desktop ? undefined : "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    permissions: camera ? ["camera"] : [],
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Performance.enable");
  return { browser, ctx, page, cdp };
}

export const throttle = (cdp, rate = env.cpu) => cdp.send("Emulation.setCPUThrottlingRate", { rate });
export async function metrics(cdp) {
  return Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
}

// Opens the portal with a project window on `tab` and returns the visible project frame (never the hidden spare).
export async function openProject(page, { project = env.project, tab = "materials", ready = ".r-tab-content" } = {}) {
  if (!project) throw Error("Set PROJECT (and ORG for its storage state).");
  await page.goto(`${env.base}/portal/?tab=viewer&project=${project}&projectTab=${tab}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  let frame = null;
  for (let i = 0; i < 160 && !frame; i++) {
    for (const f of page.frames()) {
      if (f.url().includes(project) && await f.evaluate((sel) => !!document.querySelector(sel) && getComputedStyle(window.frameElement).visibility !== "hidden", ready).catch(() => false)) frame = f;
    }
    if (!frame) await page.waitForTimeout(500);
  }
  if (!frame) throw Error("The project window did not open.");
  return frame;
}

// The project window can reopen on its last tab: click `tab` until `selector` is there, closing setup sheets on the way.
export async function showTab(page, frame, tab, selector) {
  for (let i = 0; i < 40; i++) {
    if (await frame.evaluate((sel) => !!document.querySelector(sel), selector).catch(() => false)) return true;
    await frame.evaluate((tab) => { document.querySelectorAll(".gxs-close,.gx-close").forEach((b) => b.click()); const t = document.querySelector(`[data-tab="${tab}"]`); if (t && !t.classList.contains("active")) t.click(); }, tab).catch(() => {});
    await page.waitForTimeout(1000);
  }
  return false;
}

export function chromeTracing(browser, page, file, extra = []) {
  const categories = ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8.execute", "toplevel", ...extra];
  return { start: () => browser.startTracing(page, { path: file, categories }), stop: () => browser.stopTracing() };
}
