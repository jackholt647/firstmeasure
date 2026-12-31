// One document of an organization in the editor its template has (apps/documents/document-editor.js), for browser tests:
// the whole server in this process, and a page of the editor's own files that talks to it as the person signed in.
// Screenshots go to DOCUMENT_EDITOR_SHOTS when it is set.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";

type Json = Record<string, any>;
const PUBLIC = new URL("../../../", import.meta.url);
const ORIGIN = "http://fm.test";
export const SHOTS = process.env.DOCUMENT_EDITOR_SHOTS || "";
const FILES = ["platform-api/platform-api.js", "documents-api/documents-api.js", "doc-model/firstmate-doc-model.js", "doc-widgets/firstmate-doc-widgets.js", "doc-widgets/slide-widgets.js", "doc-renderer/firstmate-doc-renderer.js", "doc-markdown/firstmate-markdown.js",
  "editor-frame/editor-frame.js", "doc-editor/firstmate-doc-editor.js", "doc-widgets/widget-previews.js", "doc-editor/sample-previews.js", "doc-editor/document-values.js", "doc-editor/widget-tray.js", "doc-fields/variable-blocks.js", "doc-fields/doc-fields.js",
  "doc-inline-edit/doc-inline-edit.js", "visuals/find.js", "visuals/library.js", "visuals/picker.js", "visual-editor/firstmate-visual-editor.js", "apps/documents/template-editor.js", "apps/documents/document-editor.js"];
const TYPES: Record<string, string> = { html: "text/html", css: "text/css", js: "text/javascript", glb: "model/gltf-binary", jpg: "image/jpeg", png: "image/png", webp: "image/webp", svg: "image/svg+xml", json: "application/json" };

let browser: Browser | null = null, made: Promise<Json> | null = null, storageRoot = "";
after(async () => {
  await browser?.close();
  await (await made)?.app.close();
  await (await import("./platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

/** An organization with a project, the server, and the session of the person who made it. */
export function organization(): Promise<Json> {
  made ||= (async () => {
    storageRoot = await mkdtemp(path.join(os.tmpdir(), "doc-editor-"));
    Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", MESSAGING_DRAFT_ONLY: "1" });
    const signup = await import("../../signup-sandbox/service.js");
    await signup.ensureSeedData();
    const { authContext: ctx } = await signup.createTestInstance("swf_instant_full_org") as Json;
    const project = await (await import("./project-contacts.js")).upsertProjectWithContacts(ctx.orgId, { id: "project_editor", data: { title: "Whitfield residence", branch_id: "default", address: "68 Northfield Rd", contacts: [{ name: "Dana Whitfield", email: "dana@example.test", primary: true }] } });
    await (await import("./platform-fixture.js")).enableExpandedPlatformFixture(ctx.orgId, { "platform.documents": true });
    const storage = await import("../../platform/storage.js"), { env } = await import("../../src/config/env.js");
    const session = await storage.createAuthSession({ identity_id: ctx.identityId || ctx.identity?.id, organization_id: ctx.orgId, user_id: ctx.userId, role: "owner" });
    const headers = { cookie: `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`, "x-platform-csrf": String(session.session.csrf_token) };
    const app = await (await import("../../src/app.js")).buildApp();
    await app.ready();
    const request = async (method: string, url: string, payload?: unknown) => {
      const response = await app.inject({ method: method as "GET", url: `/v1/documents/organizations/${ctx.orgId}${url}`, headers, ...(payload === undefined ? {} : { payload: payload as Json }) });
      assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body.slice(0, 400)}`);
      return response.json() as Json;
    };
    return { ctx, app, headers, projectId: String(project.id), request, create: async (body: Json) => (await request("POST", `/projects/${project.id}/documents`, body)).document, read: async (id: string) => (await request("GET", `/documents/${id}`)).document };
  })();
  return made;
}

export interface PageOptions { viewport?: { width: number; height: number }; dark?: boolean; touch?: boolean; offline?: (url: string, method: string) => number; path?: string }
/** A page of these library files on this server, signed in. `body` is what stands in it before them. */
export async function newPage(org: Json, files: string[], body: string, options: PageOptions) {
  browser ||= await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const page = await browser.newPage({ viewport: options.viewport || { width: 1280, height: 900 }, reducedMotion: SHOTS ? "no-preference" : "reduce", ...(options.touch ? { isMobile: true, hasTouch: true } : {}) });
  const errors: string[] = [], calls: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  page.on("console", (message) => { if (message.type() === "error" && /editor|resolveBindings/i.test(message.text()) || /document-editor\]/.test(message.text())) errors.push(message.text()); });
  page.setDefaultTimeout(20000);
  const theme = await readFile(new URL("portal/theme.css", PUBLIC), "utf8").catch(() => "");
  await page.route("**/*", async (route) => {
    const asked = route.request(), { origin, pathname, search } = new URL(asked.url());
    if (origin !== ORIGIN) return SHOTS && /cdnjs|fonts\.g/.test(origin) ? route.continue() : route.abort();
    if (pathname === "/logo.svg") return route.fulfill({ contentType: TYPES.svg, body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" rx="12" fill="#175cd3"/><circle cx="42" cy="40" r="20" fill="#fff"/></svg>' });
    if (pathname.startsWith("/v1/")) {
      const refused = options.offline?.(pathname, asked.method()) || 0;
      calls.push(`${asked.method()} ${pathname.replace(/^.*\/documents\/organizations\/[^/]+/, "")}`);
      if (refused) return refused === 1 ? route.abort("internetdisconnected") : route.fulfill({ status: refused, contentType: "application/json", body: "{}" });
      const answer = await org.app.inject({ method: asked.method(), url: pathname + search, headers: { ...org.headers, ...(asked.postDataBuffer() ? { "content-type": asked.headers()["content-type"] || "application/json" } : {}) }, payload: asked.postDataBuffer() || undefined });
      return route.fulfill({ status: answer.statusCode, contentType: String(answer.headers["content-type"] || "application/json"), body: answer.rawPayload }).catch(() => undefined);
    }
    if (pathname !== "/") return readFile(new URL(`.${pathname}`, PUBLIC)).then((body) => route.fulfill({ contentType: TYPES[pathname.split(".").pop()!] || "text/plain", body }), () => route.fulfill({ status: 404, body: "" }));
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html${options.dark ? ' data-fm-theme="dark"' : ""}><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${SHOTS ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ""}<style>${theme}</style><link rel="stylesheet" href="/libraries/apps/documents/documents.css"><style>html,body{margin:0;height:100%;font-family:system-ui,Segoe UI,sans-serif;background:var(--fm-bg,#f2f4f7);--primary:#b42318}#host{position:fixed;inset:12px;display:flex;flex-direction:column}#host>*{flex:1;min-height:0}</style><div id="host"></div>${body}${files.map((file) => `<script src="/libraries/${file}"></script>`).join("")}` });
  });
  await page.addInitScript("window.__name = (fn) => fn");
  await page.goto(`${ORIGIN}${options.path || "/"}`, { timeout: 60000 });
  return { page, errors, calls };
}

export interface Opened { page: Page; org: Json; shot(name: string): Promise<unknown>; text(): Promise<string>; saved(): Promise<Json>; calls: string[] }
/** Opens a document in the editor; `options.designer` false is a person who changes words and values only. */
export async function openDocument(id: string, run: (opened: Opened) => Promise<void>, options: PageOptions & { designer?: boolean; mode?: string; logo?: string } = {}) {
  const org = await organization();
  const { page, errors, calls } = await newPage(org, FILES, "", options);
  await page.evaluate(async ([id, orgId, options]: any[]) => {
    const w = window as any;
    w.__said = [];
    w.__APP = { userOrgId: orgId, orgName: "Sample Roofing" };
    w.Portal = { cfg: { orgId }, capabilities: { current: () => null }, ui: { showToast: (_: string, message: string, ok: boolean) => w.__said.push({ message, ok }) }, util: { currentActor: () => ({ id: "me", name: "Me" }) } };
    const api = w.DocumentsAPI.documents, asRecord = (answer: any) => answer.document || answer, catalog = await w.DocumentsAPI.catalog.get(orgId);
    const answer = (found: any) => options.logo ? JSON.parse(JSON.stringify(found).replaceAll('"logo_url":""', `"logo_url":"${options.logo}"`).replaceAll('"logo_url":null', `"logo_url":"${options.logo}"`)) : found;
    const store = w.store = w.FirstMateDocumentEditor.store({
      orgId, id, kind: "document", catalog: async () => catalog,
      async load() {
        const [record, resolved] = await Promise.all([api.get(orgId, id).then(asRecord), api.resolve(orgId, id, { trace: true })]);
        return { record, template: resolved.template_definition, answer: answer(resolved), defaultThemeId: "thm_margin" };
      },
      get: () => api.get(orgId, id).then(asRecord), patch: (body: any) => api.patch(orgId, id, body).then(asRecord),
      resolve: () => api.resolve(orgId, id, { trace: true }).then(answer), write: (writes: any[]) => api.editAsSent(orgId, id, { writes }).then(answer)
    });
    w.handle = w.FirstMateDocumentEditor.mount(document.querySelector("#host"), { store, designer: options.designer !== false, mode: options.mode, paramDefs: () => store.record.param_defs,
      head: () => ({ actions: () => [{ id: "preview", label: "Preview", icon: "fa-eye", run() {} }, { id: "send", label: "Send", icon: "fa-paper-plane", primary: true, run() {} }], menu: () => [{ label: "History", icon: "fa-clock-rotate-left", onClick() {} }] }),
      details: { title: "Details", render: (body: HTMLElement) => { body.textContent = "Details"; } }, media: { url: () => "" } });
  }, [id, org.ctx.orgId, { designer: options.designer, mode: options.mode, logo: options.logo ? `${ORIGIN}/logo.svg` : "" }]);
  const shot = (name: string) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve();
  await page.locator(".fmdoc-page").first().waitFor({ timeout: 20000 }).catch(async (error) => { await shot("failed"); throw new Error([...errors, String(error), await page.locator("#host").innerText()].join("\n")); });
  await page.waitForTimeout(400);
  try {
    await run({ page, org, shot, calls, text: () => page.locator(".fmde-stage").innerText(), async saved() { await page.waitForFunction(() => (window as any).store.saver.state === "saved" && !(window as any).store.dirty); return org.read(id); } });
  } catch (error) { if (errors.length) console.error(errors.join("\n")); await shot("failed"); throw error; } finally { await page.close(); }
  assert.deepEqual(errors, []);
}

export const APP_FILES = ["assistant-api/assistant-api.js", "agents-api/agents-api.js", ...FILES, "doc-workflow/firstmate-doc-workflow.js", "platform-assistant/platform-assistant.js", "flows/agentic.js", "apps/documents/project.js"];
export interface OpenedApp { page: Page; org: Json; shot(name: string): Promise<unknown>; view(): Promise<string>; read(): Promise<Json>; calls: string[]; said(): Promise<Json[]> }
/** What the portal gives an app here: who is signed in and what they may do. */
export function portalStub(org: Json, options: { agent?: boolean; designer?: boolean }) {
  return `<script>window.__said=[];window.__APP={userOrgId:${JSON.stringify(org.ctx.orgId)},orgName:"Sample Roofing"};window.FirstMateEmbeddableApps={registerApp:(app)=>{window.docsApp=app},need:async(name)=>window[name]};
    window.Portal={cfg:{orgId:window.__APP.userOrgId},can:(key)=>!(key==="apps.assistant"&&${options.agent === false}),appFlags:{current:()=>({}),has:()=>true},capabilities:{current:()=>(${JSON.stringify({ effective_by_key: { "documents.agent": options.agent !== false, ...(options.designer === false ? { "documents.designer_profile": false, "documents.templates_studio": false } : {}) } })}),value:(key,fallback)=>fallback},ui:{showToast:(_,message,ok)=>window.__said.push({message,ok})},navigation:{registerHandler:(_,handler)=>{(window.__routes||=[]).push(handler);return()=>{}},write(){},backOrClose:()=>null},util:{currentActor:()=>({id:"me",name:"Me"})}};</script>`;
}
/** Opens a project's document the way its Documents tab does: the app itself, in the workspace its document has. */
export async function openInProject(id: string, run: (opened: OpenedApp) => Promise<void>, options: PageOptions & { agent?: boolean; designer?: boolean } = {}) {
  const org = await organization();
  const stub = portalStub(org, options);
  const { page, errors, calls } = await newPage(org, APP_FILES, stub, options);
  const shot = (name: string) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve();
  try {
    await page.evaluate(async ([id, orgId, projectId]: string[]) => {
      const w = window as any, root = document.querySelector("#host")!, answer = await w.DocumentsAPI.documents.get(orgId, id);
      const project = { id: projectId, organization_id: orgId, title: "Whitfield residence", address: "68 Northfield Rd" };
      w.app = w.docsApp.mount({ root, panelRoot: root, orgId, projectId, project, active: true, params: { embed: { enabled: true, history: false, onReady: (service: any) => { w.docs = service; } } } });
      await w.docs.openDocument(answer.document || answer);
    }, [id, org.ctx.orgId, org.projectId]);
    await page.locator(".fmdx-doc-screen[data-view]").waitFor({ timeout: 15000 });
    await run({ page, org, shot, calls, view: () => page.locator(".fmdx-doc-screen").getAttribute("data-view").then(String), read: () => org.read(id), said: () => page.evaluate(() => (window as any).__said) });
  } catch (error) { if (errors.length) console.error(errors.join("\n")); await shot("failed"); throw error; } finally { await page.close(); }
  assert.deepEqual(errors, []);
}

/** Opens a document kept in a folder of Template Studio, the way its address does. */
export async function openInFolder(folderId: string, id: string, run: (opened: OpenedApp) => Promise<void>, options: PageOptions & { agent?: boolean; designer?: boolean } = {}) {
  const org = await organization();
  const { page, errors, calls } = await newPage(org, [...APP_FILES.slice(0, -1), "apps/documents/studio.js"], portalStub(org, options), options);
  const shot = (name: string) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve();
  try {
    await page.evaluate(async ([folder, id, orgId]: string[]) => {
      const w = window as any;
      w.app = w.docsApp.mount({ root: document.querySelector("#host"), orgId, active: true, params: {} });
      await w.__routes[0].apply({ tab: "documents_studio", studioSection: "folder", studioFolder: folder, studioDocument: id });
    }, [folderId, id, org.ctx.orgId]);
    await page.locator("[data-studio-item-screen] .fmde-stage [data-node-id]").first().waitFor({ timeout: 20000 });
    await run({ page, org, shot, calls, view: async () => "folder", read: async () => (await org.request("GET", `/folders/${folderId}/items/${id}`)).item, said: () => page.evaluate(() => (window as any).__said) });
  } catch (error) { if (errors.length) console.error(errors.join("\n")); await shot("failed"); throw error; } finally { await page.close(); }
  assert.deepEqual(errors, []);
}

const PRESENTATION_FILES = ["app-runtime/app-slots.js", "doc-parts/firstmate-doc-parts.js", "doc-present/firstmate-present-actions.js", "doc-present/firstmate-doc-present.js", "doc-present/templates/roofing-presentation.js", "visuals/firstmate-visuals.js", "visuals/visual-settings.js", "visuals/photo-tools.js", "visuals/material-maker.js", "visuals/set-builder.js", "doc-present/presentation-taps.js", "doc-present/presentation-media.js", "doc-present/firstmate-presentation-editor.js", "apps/documents/presentation-editor.js"];
export interface OpenedStudio { page: Page; org: Json; shot(name: string): Promise<unknown>; route(): Promise<Json>; calls: string[]; said(): Promise<Json[]> }
/** Template Studio itself at an address (`{ studioSection, studioDocument }`), with a browser history of its own: `history.back()` works as in the portal. */
export async function openStudio(route: Json, run: (opened: OpenedStudio) => Promise<void>, options: PageOptions & { agent?: boolean; designer?: boolean; mayUse?: boolean } = {}) {
  const org = await organization();
  const stub = `${portalStub(org, options)}<script>(() => {
    const steps = [], read = () => window.__route, tell = () => (window.__routes || []).forEach((handler) => handler.apply({ tab: "documents_studio", ...read() }));
    window.__route = ${JSON.stringify(route)};
    const go = (patch) => { window.__route = Object.fromEntries(Object.entries({ ...read(), ...patch }).filter(([, value]) => value)); };
    Object.assign(window.Portal.navigation, { push: (patch) => { steps.push(read()); go(patch); }, replace: go, back: () => { window.__route = steps.pop(); tell(); },
      backOrClose: (keys, patch) => { if (steps.length) { window.Portal.navigation.back(); return { backed: true }; } go(patch); return { backed: false }; } });
    const known = window.Portal.capabilities.current();
    window.Portal.capabilities.current = () => ({ effective_by_key: { "documents.templates_studio": true, "documents.theme_authoring": true, "documents.workflow_authoring": true, ...known.effective_by_key } });
    window.Portal.util.mayUse = () => ${options.mayUse !== false};
  })();</script>`;
  const { page, errors, calls } = await newPage(org, [...APP_FILES.slice(0, -1), ...PRESENTATION_FILES, "apps/documents/studio.js"], stub, options);
  const shot = (name: string) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve();
  try {
    await page.evaluate(async (orgId: string) => {
      const w = window as any;
      w.app = w.docsApp.mount({ root: document.querySelector("#host"), orgId, active: true, params: {} });
      await w.__routes[0].apply({ tab: "documents_studio", ...w.__route });
    }, org.ctx.orgId);
    await run({ page, org, shot, calls, route: () => page.evaluate(() => (window as any).__route), said: () => page.evaluate(() => (window as any).__said) });
  } catch (error) { if (errors.length) console.error(errors.join("\n")); await shot("failed"); throw error; } finally { await page.close(); }
  assert.deepEqual(errors, []);
}
