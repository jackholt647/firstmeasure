import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, PlatformError } from "../platform/errors.js";
import { requireBuilder } from "./apps.js";
import { SURFACE_KINDS } from "./contracts.js";
import { runtimeBundle, runtimeRead, runtimeSession, runtimeWrite } from "./gateway.js";
import { publicRoot } from "./kit.js";
import { appStudioStore, json, num, text } from "./storage.js";

/**
 * Running an app's development version on the server and looking at it (docs/architecture/app-studio.md, "Seeing
 * the app"). The assistant and outside agents use this to see what they built: a picture, the words on screen, what
 * the app asked for and what went wrong. It is the same frame, kit and host library a person's browser uses; only the
 * page around them is a stand-in whose requests are answered in this process, as the person the run is for.
 *
 * Nothing a preview does changes anything: reads are real (as that person), every action and storage write is a dry
 * run. It has no session cookie and no network except FirstMate's icon font.
 */
export const previewStepSchema = z.union([
  z.object({ click: z.string().min(1).max(300) }).strict(),
  z.object({ fill: z.string().min(1).max(300), value: z.string().max(2000) }).strict(),
  z.object({ select: z.string().min(1).max(300), value: z.string().max(400) }).strict(),
  z.object({ press: z.string().min(1).max(40) }).strict(),
  z.object({ wait: z.number().int().min(0).max(5000) }).strict(),
  z.object({ expect_text: z.string().min(1).max(400) }).strict(),
  z.object({ expect_no_text: z.string().min(1).max(400) }).strict(),
  z.object({ expect_visible: z.string().min(1).max(300) }).strict()
]);
export const previewInputSchema = z.object({
  surface: z.enum(SURFACE_KINDS).default("portal_tab"),
  device: z.enum(["desktop", "phone"]).default("desktop"),
  project_id: z.string().max(160).optional(),
  contact_id: z.string().max(160).optional(),
  steps: z.array(previewStepSchema).max(30).default([])
}).strict();
export type PreviewInput = z.input<typeof previewInputSchema>;

export type PreviewResult = {
  id: string; ok: boolean; started: boolean; surface: string; device: string; commit_id: string;
  text: string; console: { level: string; message: string; file?: string; line?: number }[];
  requests: { op: string; target: string; result: string }[];
  steps: { step: string; ok: boolean; note?: string }[];
  width: number; height: number; duration_ms: number; image: string;
};

const SIZES: Record<string, Record<string, [number, number]>> = {
  desktop: { portal_tab: [1280, 800], project_view: [980, 680], contact_view: [760, 680], tray: [380, 680] },
  phone: { portal_tab: [390, 780], project_view: [390, 780], contact_view: [390, 780], tray: [390, 780] }
};
let running = 0;
const MAX_RUNNING = 2;

const HARNESS = (orgId: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Preview</title>
<style>:root{--primary:#d93025;--primary-rgb:217,48,37;--primary-dark:#b0261e;--primary-readable:#d93025;--on-primary:#ffffff;--secondary:#111111;--bg:#f0f2f5;--panel:#ffffff}
html,body{height:100%;margin:0;font-family:system-ui,sans-serif}#panel{height:100%;display:flex}</style></head><body><div id="panel"></div>
<script>
  window.__APP = { orgId: ${JSON.stringify(orgId)} };
  window.fmLogs = [];
  window.fmState = "loading";
  window.PlatformUI = { showToast: (title, message) => window.fmLogs.push({ level: "info", message: "toast: " + message }), alert: async (message) => { window.fmLogs.push({ level: "info", message: "alert: " + message }); },
    confirm: async (message) => { window.fmLogs.push({ level: "info", message: "confirm (answered yes): " + message }); return true; }, prompt: async (message, value) => { window.fmLogs.push({ level: "info", message: "prompt (answered with its default): " + message }); return value || ""; } };
  window.Portal = { modules: { request: { openProject: async (project) => { window.fmLogs.push({ level: "info", message: "opened project " + project.id }); } }, contacts: { open: async (contact) => { window.fmLogs.push({ level: "info", message: "opened contact " + contact.id }); } } } };
  window.PlatformAPI = { baseUrl: () => location.origin + "/v1/platform", request: async (url, options = {}) => {
    const answer = JSON.parse(await window.fmGateway(String(url), JSON.stringify(options.body ?? null)));
    if (answer.ok === false) { const error = new Error(answer.message || "failed"); error.status = answer.status || 400; error.data = answer; throw error; }
    return answer;
  } };
</script><script src="/libraries/app-host/app-host.js"></script></body></html>`;

const CONTENT: Record<string, string> = { js: "application/javascript", css: "text/css", html: "text/html", json: "application/json", ttf: "font/ttf", woff2: "font/woff2" };

/** Render one place of the app's development version as `auth`, run the steps, and report what happened. */
export async function previewApp(auth: PlatformAuthContext, appId: string, input: PreviewInput): Promise<PreviewResult> {
  await requireBuilder(auth);
  const options = previewInputSchema.parse(input);
  const root = publicRoot();
  if (!root) throw new PlatformError("preview_unavailable", 503, "Previews are not available on this server.");
  if (running >= MAX_RUNNING) throw new PlatformError("preview_busy", 429, "Another preview is running. Try again in a few seconds.");
  running += 1;
  const started = Date.now();
  const requests: PreviewResult["requests"] = [];
  const consoleLines: PreviewResult["console"] = [];
  const steps: PreviewResult["steps"] = [];
  let browser: import("playwright-core").Browser | null = null;
  try {
    const session = await runtimeSession(auth, appId, "development");
    if (!session.built) {
      return { id: "", ok: false, started: false, surface: options.surface, device: options.device, commit_id: session.commit_id, text: "", requests, steps, width: 0, height: 0, duration_ms: Date.now() - started, image: "",
        console: session.diagnostics.filter((item) => item.severity === "error").slice(0, 30).map((item) => ({ level: "error", message: item.message, file: item.file, ...(item.line ? { line: item.line } : {}) })) };
    }
    const { chromium } = await import("playwright-core");
    const { resolveBrowserExecutablePath } = await import("../documents/pdf.js");
    let executablePath: string;
    try { executablePath = await resolveBrowserExecutablePath(); } catch { throw new PlatformError("preview_unavailable", 503, "Previews are not available on this server."); }
    browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu", "--font-render-hinting=medium", "--disable-dev-shm-usage"] });
    const [width, height] = SIZES[options.device]![options.surface]!;
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(6000);
    const origin = "http://preview.firstmate.invalid";
    const base = `/v1/app-studio/organizations/${auth.orgId}`;

    // Answers the stand-in page's requests in this process, as the person the preview is for. Writes are dry runs.
    await page.exposeFunction("fmGateway", async (url: string, body: string): Promise<string> => {
      const target = new URL(url);
      const route = target.pathname.startsWith(base) ? target.pathname.slice(base.length) : "";
      const fail = (error: unknown) => {
        const known = error instanceof PlatformError ? error : null;
        return JSON.stringify({ ok: false, error: known?.code || (error instanceof z.ZodError ? "validation_error" : "internal_error"), message: known?.message || (error instanceof z.ZodError ? error.issues[0]?.message : "The request failed."), status: known?.statusCode || 400, details: known?.details ?? null });
      };
      try {
        if (route === "/runtime/apps") return JSON.stringify({ ok: true, apps: [] });
        if (route === `/runtime/${appId}/session`) return JSON.stringify({ ok: true, session });
        if (route === `/runtime/${appId}/bundle`) return JSON.stringify({ ok: true, bundle: await runtimeBundle(auth, appId, "development", target.searchParams.get("hash") || "") });
        if (route === `/apps/${appId}/console`) return JSON.stringify({ ok: true });
        if (route === `/runtime/${appId}/read`) {
          const request = JSON.parse(Buffer.from(target.searchParams.get("q") || "", "base64url").toString("utf8")) as { op: string; source?: { provider: string; export: string }; key?: string };
          const name = request.source ? `${request.source.provider}.${request.source.export}` : String(request.key || "");
          try {
            const result = await runtimeRead(auth, appId, "development", request) as { status?: string };
            requests.push({ op: request.op, target: name, result: String(result?.status || "ok") });
            return JSON.stringify({ ok: true, result });
          } catch (error) { requests.push({ op: request.op, target: name, result: error instanceof PlatformError ? error.code : "error" }); return fail(error); }
        }
        if (route === `/runtime/${appId}/write`) {
          const request = (JSON.parse(body) as { request: { op: string; action?: string; key?: string } }).request;
          const name = String(request.action || request.key || "");
          try {
            const result = await runtimeWrite(auth, appId, "development", request, { dryRun: true });
            requests.push({ op: request.op, target: name, result: "dry run" });
            return JSON.stringify({ ok: true, result });
          } catch (error) { requests.push({ op: request.op, target: name, result: error instanceof PlatformError ? error.code : "error" }); return fail(error); }
        }
        return JSON.stringify({ ok: false, error: "not_found", message: "Not available in a preview.", status: 404 });
      } catch (error) { return fail(error); }
    });
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: HARNESS(auth.orgId) });
        const allowed = url.pathname === "/libraries/app-host/app-host.js" || /^\/app-kit\/v[0-9]+\/(shell\.html|kit\.css|kit\.js|kit\.json|icons\.css|fonts\/[A-Za-z0-9_-]+\.(ttf|woff2))$/.test(url.pathname) || /^\/fonts\/[A-Za-z0-9_-]+\.ttf$/.test(url.pathname);
        const file = allowed ? path.join(root, url.pathname) : "";
        if (!file || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
        return route.fulfill({ contentType: CONTENT[path.extname(file).slice(1)] || "application/octet-stream", body: fs.readFileSync(file) });
      }
      // Nothing is fetched from outside: the kit carries its own fonts and icons.
      return route.abort();
    });
    page.on("pageerror", (error) => consoleLines.push({ level: "error", message: `preview page: ${error.message}`.slice(0, 600) }));
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    // Scripts for the page are passed as text: a function compiled here can carry helpers the page does not have.
    const mountOptions = JSON.stringify({ appId, surface: options.surface, channel: "development", banner: false,
      projectId: options.project_id || (options.surface === "project_view" ? "preview_project" : ""), contactId: options.contact_id || (options.surface === "contact_view" ? "preview_contact" : "") });
    await page.evaluate(`window.FirstMateAppHost.mount(document.getElementById("panel"), Object.assign(${mountOptions}, { onLog: function (entry) { window.fmLogs.push(entry); }, onState: function (state) { window.fmState = state; } })); undefined`);
    await page.waitForFunction(`["running", "failed", "unbuilt"].includes(window.fmState)`, undefined, { timeout: 15000 }).catch(() => undefined);
    const state = String(await page.evaluate("window.fmState"));
    // The page's frame holds the kit's guard document; the app's own document is the one frame inside it.
    const guard = page.frameLocator("iframe[data-fm-app]");
    const frame = guard.frameLocator("iframe");
    await page.waitForTimeout(350);
    if (state === "running") {
      for (const step of options.steps) {
        const label = JSON.stringify(step);
        try {
          if ("click" in step) await frame.locator(step.click).first().click();
          else if ("fill" in step) await frame.locator(step.fill).first().fill(step.value);
          else if ("select" in step) await frame.locator(step.select).first().selectOption(step.value);
          else if ("press" in step) await page.keyboard.press(step.press);
          else if ("wait" in step) await page.waitForTimeout(step.wait);
          else if ("expect_text" in step) await frame.getByText(step.expect_text).first().waitFor({ state: "visible", timeout: 4000 });
          else if ("expect_no_text" in step) { if (await frame.getByText(step.expect_no_text).count()) throw new Error(`"${step.expect_no_text}" is on screen.`); }
          else if ("expect_visible" in step) await frame.locator(step.expect_visible).first().waitFor({ state: "visible", timeout: 4000 });
          steps.push({ step: label, ok: true });
        } catch (error) {
          steps.push({ step: label, ok: false, note: String((error as Error)?.message || error).split("\n")[0]!.slice(0, 300) });
        }
      }
      if (options.steps.length) await page.waitForTimeout(300);
    }
    const logs = await page.evaluate("window.fmLogs") as { level: string; message: string; line?: number }[];
    for (const entry of logs.slice(0, 60)) consoleLines.push({ level: entry.level, message: String(entry.message).slice(0, 600), ...(entry.line ? { line: entry.line } : {}) });
    // An app that tried to load another page in its place is gone: the guard says so in its own document, and that line is what is on screen.
    const words = state === "running" ? await frame.locator("body").innerText({ timeout: 3000 }).catch(() => guard.locator("#fm-left").innerText({ timeout: 1000 }).catch(() => "")) : await page.locator(".fm-app-host-note").innerText().catch(() => "");
    const picture = await page.screenshot({ type: "jpeg", quality: 72 });
    const id = "pv_" + randomUUID().replace(/-/g, "").slice(0, 16);
    const image = `data:image/jpeg;base64,${picture.toString("base64")}`;
    const ok = state === "running" && !consoleLines.some((line) => line.level === "error") && steps.every((step) => step.ok);
    const result: PreviewResult = { id, ok, started: state === "running", surface: options.surface, device: options.device, commit_id: session.commit_id, text: words.replace(/\n{3,}/g, "\n\n").slice(0, 4000),
      console: consoleLines, requests: requests.slice(0, 80), steps, width, height, duration_ms: Date.now() - started, image };
    const db = appStudioStore();
    await db.prepare("INSERT INTO app_studio_previews (id, organization_id, app_id, commit_id, surface, result_json, image, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(id, auth.orgId, appId, session.commit_id, options.surface, JSON.stringify({ ...result, image: "" }), image, auth.userId, Date.now());
    await db.prepare("DELETE FROM app_studio_previews WHERE organization_id=? AND app_id=? AND id NOT IN (SELECT id FROM app_studio_previews WHERE organization_id=? AND app_id=? ORDER BY created_at DESC LIMIT 24)").run(auth.orgId, appId, auth.orgId, appId);
    return result;
  } finally {
    running -= 1;
    await browser?.close().catch(() => undefined);
  }
}

export async function readPreview(organizationId: string, appId: string, previewId: string) {
  const row = await appStudioStore().prepare("SELECT * FROM app_studio_previews WHERE organization_id=? AND app_id=? AND id=?").get(organizationId, appId, previewId);
  if (!row) throw badRequest("preview_not_found", "That preview is no longer kept.");
  return { ...json<Omit<PreviewResult, "image">>(row.result_json, {} as Omit<PreviewResult, "image">), image: text(row.image), created_at: num(row.created_at) };
}
