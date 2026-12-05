/**
 * Counts the API requests one portal page start makes, against a server on this machine (never dev).
 *
 *   node --experimental-sqlite --import tsx scripts/measure-page-start.ts [--projects 30] [--settle 9000] [--out file.json]
 *
 * Boots the real app on temporary storage, serves the real portal page with PHP, puts both behind one origin,
 * signs a fixture owner in, opens /portal/ in Chromium and lists every /v1/ request by endpoint with its count and
 * bytes (response bodies, uncompressed). Requests to other hosts are cut. Run it before and after a change to what
 * the page asks for at start (docs/architecture/shared-reads.md).
 *
 * With --files it also counts every file the page loads (scripts, styles, language files) and times the start;
 * --open a,b opens those portal tabs and reports what each had to load; --snapshot file writes what the shell shows
 * so two runs can be compared (docs/architecture/lazy-apps.md).
 */
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => { const at = args.indexOf(`--${name}`); return at >= 0 ? String(args[at + 1]) : fallback; };
const PROJECTS = Number(arg("projects", "30"));
const PLAIN = args.includes("--plain");   // an organization without the platform apps
const SETTLE_MS = Number(arg("settle", "9000"));
const OUT = arg("out", "");
const FILES = args.includes("--files");                       // count every file the page loads, and time its start
const OPEN = arg("open", "").split(",").filter(Boolean);       // portal tabs to open after the start, e.g. crm,scheduling
const OPEN_ALL = args.includes("--open-all");                 // open every tab in the left column
const SNAPSHOT = arg("snapshot", "");
const EAGER = args.includes("--eager");                       // every file at start, as before lazy apps (FIRSTMATE_LAZY_APPS=0)                         // write what the shell shows, to compare two runs
const publicRoot = fileURLToPath(new URL("../../", import.meta.url));

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Ids become placeholders so the same endpoint counts once however many records it is asked for. */
export function endpointOf(method: string, url: string, orgId: string) {
  const parsed = new URL(url);
  const pathname = parsed.pathname.replace(orgId, ":org")
    .replace(/\/(projects|users|documents|contacts|plans|conversations|channels|templates|views|modules)\/[^/]+/g, "/$1/:id")
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}|\/[a-z]+_[0-9a-f]{12,}/g, "/:id");
  const keys = [...new Set([...parsed.searchParams.keys()])].sort();
  return `${method} ${pathname}${keys.length ? `?${keys.join("&")}` : ""}`;
}

const startedAt = Date.now();
const step = (text: string) => console.error(`[page-start ${((Date.now() - startedAt) / 1000).toFixed(1)}s] ${text}`);
const storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-page-start-"));
const nodePort = await freePort(), phpPort = await freePort(), port = await freePort();
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1",
  EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error",
  PLATFORM_SESSION_SECRET: "page-start-fixture-session-secret", FIRSTMEASURE_INTERNAL_API_SECRET: "page-start-fixture-internal-secret",
  PUBLIC_BASE_URL: `http://127.0.0.1:${port}`, CORS_ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
  PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"),
  CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
  PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook")
});

const { buildApp } = await import("../src/app.js");
const app = await buildApp();
await app.listen({ host: "127.0.0.1", port: nodePort });
step("server listening");

const storage = await import("../platform/storage.js");
const { customerFixture } = await import("../tests/helpers/security-fixture.js");
const { enableExpandedPlatformFixture, closePlatformFixtureStores } = await import("../tests/helpers/platform-fixture.js");
const owner = await customerFixture();
if (!PLAIN) await enableExpandedPlatformFixture(owner.orgId);
for (let index = 0; index < PROJECTS; index++) {
  await storage.upsertDocument(owner.orgId, "projects", { id: `project_${String(index).padStart(3, "0")}`, data: {
    name: `Fixture project ${index}`, address: `${100 + index} Main St, Springfield, IL`, status: "active",
    created_at: new Date(Date.UTC(2026, 10, 1 + (index % 28))).toISOString()
  } });
}

step("fixture ready");
const phpBinary = spawnSync("php", ["-r", "echo PHP_BINARY;"], { encoding: "utf8" }).stdout.trim();
const php = spawn(phpBinary, ["-S", `127.0.0.1:${phpPort}`, "-t", publicRoot], {
  env: { ...process.env, TEMP: storageRoot, TMP: storageRoot, TMPDIR: storageRoot, FIRSTMEASURE_NODE_BASE_URL: `http://127.0.0.1:${nodePort}/v1/platform`, ...(EAGER ? { FIRSTMATE_LAZY_APPS: "0" } : {}) },
  stdio: "ignore"
});
// One origin for the page and its API, as in every deployment.
const proxy = http.createServer((request, response) => {
  const upstream = http.request({ host: "127.0.0.1", port: request.url?.startsWith("/v1/") ? nodePort : phpPort, path: request.url, method: request.method, headers: request.headers },
    (answer) => { response.writeHead(answer.statusCode || 502, answer.headers); answer.pipe(response); });
  upstream.on("error", () => { response.writeHead(502); response.end(); });
  request.pipe(upstream);
});
await new Promise<void>((resolve) => proxy.listen(port, "127.0.0.1", resolve));

const { chromium } = await import("playwright-core");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
const origin = `http://127.0.0.1:${port}`;
let exitCode = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const [name, value] = owner.cookie.split(/=(.*)/s);
  await context.addCookies([{ name, value, url: origin }, { name: `${name}_csrf`, value: owner.csrf, url: origin }]);
  // Long tasks, for "when could the person use the page" (the end of the last one before the page went quiet).
  await context.addInitScript(() => {
    const perf = ((window as any).__fmPerf = { long: [] as number[][] });
    try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) perf.long.push([Math.round(entry.startTime), Math.round(entry.duration)]); }).observe({ type: "longtask", buffered: true }); } catch { /* not supported */ }
  });
  // The TypeScript loader wraps named functions in a helper that pages do not have.
  await context.addInitScript("globalThis.__name = globalThis.__name || ((value) => value);");
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  step("browser ready");
  type Row = { endpoint: string; url: string; status: number; bytes: number; frame: string; phase: string };
  const rows: Row[] = [];     // API requests
  const files: Row[] = [];    // everything else this site served: scripts, styles, language files, images
  let phase = "start";
  const pending: Promise<unknown>[] = [];
  await page.route("**/*", (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort()));
  page.on("response", (response) => {
    const url = response.url();
    if (!url.startsWith(`${origin}/`)) return;
    const request = response.request();
    const frame = request.frame() === page.mainFrame() ? "page" : "frame";
    const api = url.startsWith(`${origin}/v1/`);
    const at = phase;
    const endpoint = api ? endpointOf(request.method(), url, owner.orgId) : new URL(url).pathname;
    // The realtime stream never ends; it is counted, not measured.
    if ((response.headers()["content-type"] || "").includes("text/event-stream")) { rows.push({ endpoint, url, status: response.status(), bytes: 0, frame, phase: at }); return; }
    pending.push(response.body().then((body) => (api ? rows : files).push({ endpoint, url, status: response.status(), bytes: body.length, frame, phase: at }), () => undefined));
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`[${phase}] ${String(error.message).slice(0, 300)}`));
  page.on("console", (message) => { if (message.type() === "error" && !/Failed to load resource|ERR_FAILED|ERR_BLOCKED/.test(message.text())) errors.push(`[${phase}] console: ${message.text().slice(0, 300)}`); });
  await page.goto(`${origin}/portal/`, { waitUntil: "load", timeout: 120_000 });
  if (/login\.php/.test(page.url())) throw new Error("The fixture session was not accepted by the portal page.");
  step("page loaded");
  await page.waitForTimeout(SETTLE_MS);
  await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, 5000))]);

  // What each document's shared read layer did (libraries/platform-api): requests sent, shared, answered by a part.
  for (const frame of page.frames()) {
    const stats = await frame.evaluate(() => (window as any).PlatformAPI?.bootstrap?.stats?.() ?? null).catch(() => null);
    if (stats) console.log(`${frame === page.mainFrame() ? "page " : "frame"} reads ${JSON.stringify(stats)}`);
  }
  const byEndpoint = new Map<string, { count: number; frames: number; bytes: number; statuses: Set<number> }>();
  for (const row of rows) {
    const entry = byEndpoint.get(row.endpoint) || { count: 0, frames: 0, bytes: 0, statuses: new Set<number>() };
    entry.count++; if (row.frame === "frame") entry.frames++; entry.bytes += row.bytes; entry.statuses.add(row.status);
    byEndpoint.set(row.endpoint, entry);
  }
  const table = [...byEndpoint].map(([endpoint, entry]) => ({ endpoint, count: entry.count, in_frames: entry.frames, bytes: entry.bytes, statuses: [...entry.statuses].sort().join(",") }))
    .sort((a, b) => b.count - a.count || a.endpoint.localeCompare(b.endpoint));
  const summary = { requests: rows.length, in_frames: rows.filter((row) => row.frame === "frame").length, endpoints: table.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0),
    repeated: table.filter((row) => row.count > 1).length, projects: PROJECTS, settle_ms: SETTLE_MS, page_errors: errors.length };
  console.log(JSON.stringify(summary));
  if (!FILES) for (const row of table) console.log(`${String(row.count).padStart(3)} ${String(row.in_frames).padStart(3)}  ${String(row.bytes).padStart(9)}  ${row.statuses.padEnd(7)}  ${row.endpoint}`);

  // Files: how many and how large, by kind and by document, and how long the page's scripts ran.
  const kindOf = (pathname: string) => (/\.js$/.test(pathname) ? "script" : /\.css$/.test(pathname) ? "style" : /\.json$/.test(pathname) ? "json" : /\.(png|jpe?g|svg|gif|webp|ico)$/.test(pathname) ? "image" : /\.(woff2?|ttf|otf)$/.test(pathname) ? "font" : "other");
  const tally = (list: Row[]) => {
    const kinds: Record<string, { files: number; bytes: number }> = {};
    for (const row of list) { const entry = (kinds[kindOf(row.endpoint)] ||= { files: 0, bytes: 0 }); entry.files++; entry.bytes += row.bytes; }
    return { files: list.length, bytes: list.reduce((sum, row) => sum + row.bytes, 0), distinct: new Set(list.map((row) => row.endpoint)).size,
      distinct_bytes: [...new Map(list.map((row) => [row.endpoint, row.bytes])).values()].reduce((sum, bytes) => sum + bytes, 0), kinds };
  };
  const timing = await page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    const long = ((window as any).__fmPerf?.long || []) as number[][];
    // Usable: after the page's own scripts ran, the end of the last long task that another followed within 2 s.
    let usable = Math.round(navigation.domContentLoadedEventEnd);
    for (const [start, duration] of long) { if (start > usable + 2000) break; usable = Math.max(usable, start + duration); }
    return { dom_content_loaded_ms: Math.round(navigation.domContentLoadedEventEnd), load_ms: Math.round(navigation.loadEventEnd), usable_ms: usable,
      long_tasks: long.length, long_task_ms: long.reduce((sum, entry) => sum + entry[1], 0), scripts_in_document: document.scripts.length };
  });
  const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((metric: { name: string; value: number }) => [metric.name, metric.value]));
  const startFiles = { all: tally(files), page: tally(files.filter((row) => row.frame === "page")), frame: tally(files.filter((row) => row.frame === "frame")) };
  const fileSummary = { ...startFiles, timing: { ...timing, script_s: Number(metrics.ScriptDuration?.toFixed(2)), task_s: Number(metrics.TaskDuration?.toFixed(2)), heap_mb: Math.round((metrics.JSHeapUsedSize || 0) / 1048576) } };
  if (FILES) console.log(JSON.stringify(fileSummary, null, 1));

  // What the shell shows and knows once started: compare it between two runs to see that nothing changed.
  const snapshot = async () => page.evaluate(() => {
    const visible = (node: Element) => !!(node as HTMLElement).offsetParent || getComputedStyle(node).position === "fixed";
    const plain = (value: unknown, depth = 0): unknown => {
      if (typeof value === "function") return "(function)";
      if (value === null || typeof value !== "object") return value;
      if (value instanceof Node || depth > 5) return "(object)";
      if (Array.isArray(value)) return value.map((entry) => plain(entry, depth + 1));
      return Object.fromEntries(Object.keys(value as object).sort().map((key) => [key, plain((value as Record<string, unknown>)[key], depth + 1)]));
    };
    const runtime = (window as any).FirstMateEmbeddableApps;
    let apps: unknown = null;
    try {
      const ids = (((window as any).FirstMateAppsManifest?.apps || []) as { id: string }[]).map((app) => app.id).sort();
      apps = ids.map((id) => { const { bundles, bundle, mount, render, ...rest } = runtime.getApp(id) || {}; return plain({ id, ...rest }); });
    } catch (error) { apps = String(error); }
    return {
      tabs: [...document.querySelectorAll(".fm-link")].map((node) => ({ tab: (node as HTMLElement).dataset.tab || "", text: (node.textContent || "").trim().replace(/\s+/g, " "), icon: node.querySelector("i")?.className || "", shown: visible(node) })),
      shell: [...document.querySelectorAll("[id]")].filter((node) => !node.closest(".fm-tabpanel") && !/^(fm-opening|tab_)/.test(node.id)).map((node) => `${node.id}${visible(node) ? "" : " (hidden)"}`).sort(),
      apps
    };
  });
  const shellSnapshot = SNAPSHOT || OPEN.length || OPEN_ALL ? await snapshot() : null;

  // Opening apps: how long until the app is on screen, what it had to load, what went wrong.
  const opened: Record<string, unknown>[] = [];
  const toOpen = OPEN_ALL ? (shellSnapshot!.tabs.filter((tab) => tab.tab && tab.shown).map((tab) => tab.tab)) : OPEN;
  for (const id of [...new Set(toOpen)]) {
    phase = `open ${id}`;
    const filesBefore = files.length, requestsBefore = rows.length, errorsBefore = errors.length, began = Date.now();
    const clicked = await page.evaluate((tab) => { const link = document.querySelector(`.fm-link[data-tab="${tab}"]`) as HTMLElement | null; link?.click(); return !!link; }, id);
    let ready = clicked;
    if (clicked) {
      ready = await page.waitForFunction((tab) => {
        const panel = document.getElementById(`tab_${tab}`);
        return !!panel && panel.classList.contains("active") && panel.children.length > 0 && !panel.querySelector(".fm-tab-loading:not(.is-overlay), .fm-opening-status");
      }, id, { timeout: 30_000 }).then(() => true, () => false);
    }
    const ms = Date.now() - began;
    await page.waitForTimeout(1500);
    await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, 3000))]);
    const panel = await page.evaluate((tab) => { const node = document.getElementById(`tab_${tab}`); return node ? { elements: node.querySelectorAll("*").length, text: (node.textContent || "").trim().replace(/\s+/g, " ").slice(0, 160) } : null; }, id);
    const loaded = files.slice(filesBefore);
    opened.push({ app: id, clicked, ready, ready_ms: ms, files: loaded.length, scripts: loaded.filter((row) => kindOf(row.endpoint) === "script").length, bytes: loaded.reduce((sum, row) => sum + row.bytes, 0),
      requests: rows.length - requestsBefore, errors: errors.slice(errorsBefore), panel });
    step(`opened ${id}`);
  }
  if (opened.length) for (const entry of opened) console.log(JSON.stringify(entry));
  if (errors.length) console.log(`page errors: ${[...new Set(errors)].slice(0, 30).join("\n  ")}`);
  if (SNAPSHOT) await writeFile(SNAPSHOT, JSON.stringify({ shell: shellSnapshot, opened: opened.map((entry) => ({ app: entry.app, ready: entry.ready, errors: entry.errors, panel: entry.panel })) }, null, 1));
  if (OUT) await writeFile(OUT, JSON.stringify({ summary, table, files: fileSummary, opened, errors,
    urls: rows.map((row) => `${row.frame} ${row.status} ${row.bytes} ${row.url.replace(origin, "")}`),
    file_urls: files.map((row) => `${row.phase} ${row.frame} ${row.status} ${row.bytes} ${row.endpoint}`) }, null, 1));
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  // The page keeps its event stream and kept-alive connections open, so nothing here may wait on them: a run that
  // never exits holds whatever started it.
  const within = (work: Promise<unknown>, ms: number) => Promise.race([work.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, ms))]);
  await within(browser.close(), 5000);
  php.kill();
  proxy.closeAllConnections();
  proxy.close();
  await within(app.close(), 5000);
  await within(closePlatformFixtureStores(), 5000);
  await within(rm(storageRoot, { recursive: true, force: true }), 5000);
}
process.exit(exitCode);
