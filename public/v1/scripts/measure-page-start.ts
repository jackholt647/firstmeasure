/**
 * Counts the API requests one portal page start makes, against a server on this machine (never dev).
 *
 *   node --experimental-sqlite --import tsx scripts/measure-page-start.ts [--projects 30] [--settle 9000] [--out file.json]
 *
 * Boots the real app on temporary storage, serves the real portal page with PHP, puts both behind one origin,
 * signs a fixture owner in, opens /portal/ in Chromium and lists every /v1/ request by endpoint with its count and
 * bytes (response bodies, uncompressed). Requests to other hosts are cut. Run it before and after a change to what
 * the page asks for at start (docs/architecture/shared-reads.md).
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
  env: { ...process.env, TEMP: storageRoot, TMP: storageRoot, TMPDIR: storageRoot, FIRSTMEASURE_NODE_BASE_URL: `http://127.0.0.1:${nodePort}/v1/platform` },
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
  const page = await context.newPage();
  step("browser ready");
  const rows: { endpoint: string; url: string; status: number; bytes: number; frame: string }[] = [];
  const pending: Promise<unknown>[] = [];
  await page.route("**/*", (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort()));
  page.on("response", (response) => {
    const url = response.url();
    if (!url.startsWith(`${origin}/v1/`)) return;
    const request = response.request();
    const frame = request.frame() === page.mainFrame() ? "page" : "frame";
    // The realtime stream never ends; it is counted, not measured.
    if ((response.headers()["content-type"] || "").includes("text/event-stream")) { rows.push({ endpoint: endpointOf(request.method(), url, owner.orgId), url, status: response.status(), bytes: 0, frame }); return; }
    pending.push(response.body().then((body) => rows.push({ endpoint: endpointOf(request.method(), url, owner.orgId), url, status: response.status(), bytes: body.length, frame }), () => undefined));
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error.message).slice(0, 200)));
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
  for (const row of table) console.log(`${String(row.count).padStart(3)} ${String(row.in_frames).padStart(3)}  ${String(row.bytes).padStart(9)}  ${row.statuses.padEnd(7)}  ${row.endpoint}`);
  if (errors.length) console.log(`page errors: ${[...new Set(errors)].slice(0, 8).join(" | ")}`);
  if (OUT) await writeFile(OUT, JSON.stringify({ summary, table, urls: rows.map((row) => `${row.frame} ${row.status} ${row.bytes} ${row.url.replace(origin, "")}`) }, null, 1));
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  // The page keeps its event stream and kept-alive connections open, so nothing here may wait on them: a run that
  // never exits holds the machine-wide heavy lock.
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
