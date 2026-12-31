// What presentations did when they were shown (libraries/apps/presentation-activity) on a page of its own: the whole
// server in this process, a company with two of FirstMate's decks, four people, a few hundred made-up sittings and one
// customer who looks through a real link. For its browser tests, and for looking at it while it is made:
//   npx tsx tests/helpers/presentation-activity-page.ts 4807      then open http://127.0.0.1:4807/?view=page&dark=1
import http from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { organization } from "./document-editor-page.js";

type Json = Record<string, any>;
const PUBLIC = new URL("../../../", import.meta.url), ORIGIN = "http://fm.test";
export const SHOTS = process.env.PRESENTATION_ACTIVITY_SHOTS || "";
const TYPES: Record<string, string> = { css: "text/css", js: "text/javascript", jpg: "image/jpeg", png: "image/png", webp: "image/webp", svg: "image/svg+xml", json: "application/json", woff2: "font/woff2" };
const FILES = ["platform-api/platform-api.js", "platform-ui/platform-ui.js", "doc-model/firstmate-doc-model.js", "doc-widgets/firstmate-doc-widgets.js", "doc-renderer/firstmate-doc-renderer.js", "doc-markdown/firstmate-markdown.js", "doc-parts/firstmate-doc-parts.js",
  "visuals/firstmate-visuals.js", "platform-dashboard/dashboard.js", "app-screens/app-screens.js", "apps/presentation-activity/core.js"];
export const PEOPLE = [["rep_maya", "Maya Ortiz"], ["rep_luis", "Luis Barrera"], ["rep_theo", "Theo Lindqvist"]] as const;

let made: Promise<Json> | null = null;
/** The company; `itemized` and `options` are its presentations, `link` posts what the customer's page would send. */
export function activityCompany(): Promise<Json> {
  made ||= (async () => {
    const org = await organization(), orgId = org.ctx.orgId, { upsertDocument } = await import("../../platform/storage.js"), inject = async (method: string, url: string, payload?: Json, headers = org.headers) => {
      const answer = await org.app.inject({ method, url: `/v1/document-modules/${url}`, headers, ...(payload ? { payload } : {}) });
      if (answer.statusCode >= 400) throw new Error(`${method} ${url}: ${answer.statusCode} ${answer.body.slice(0, 300)}`);
      return answer.json() as Json;
    };
    for (const [id, name] of PEOPLE) await upsertDocument(orgId, "users", { id, data: { name, email: `${id}@example.test`, status: "active" } });
    const { libraryEntry } = await import("../../config-library/library.js"), model = (await import("../../documents/schemas.js")).FMDocModel as any, service = await import("../../documents/modules/presentation-service.js");
    const ctx = (await import("../../platform/publication/context.js")).userPublicationContext(await (await import("../../platform/auth.js")).buildAuthContext(org.ctx.sessionId, org.ctx.session), { executionKind: "module" });
    const ids: Json = {};
    for (const [key, name] of [["itemized", "Roof replacement"], ["options", "Good, better, best"]] as const) {
      const layout = structuredClone((libraryEntry("presentation_deck", `roofing_${key}`)!.data as Json).layout);
      layout.pages.push({ ...model.createPage("body", { id: "pop_warranty", name: "What the warranty covers", children: [] }), popup: { style: "window" } }, { ...model.createPage("body", { id: "pop_vent", name: "How ventilation works", children: [] }), popup: { style: "window" } });
      ids[key] = String((await service.publishPresentation(ctx, service.scopePresentationDefinition({ name, customerContract: "review", layout }))).id);
    }
    const sample = await import("../../scripts/presentation-activity-sample.js"), store = (await import("../../documents/modules/presentation-activity-store.js")).activityStore(), people = [PEOPLE[0][0], org.ctx.userId, PEOPLE[1][0], PEOPLE[2][0]];
    const sent = await store.transaction(() => sample.makeUp(orgId, { customers: 320, days: 75, people, projects: ["project_other"], modules: [ids.itemized, ids.options] }));
    // One real customer, by a real link, who came back and is looking now.
    const document = await org.create({ document_type: "proposal", template_id: null, title: "Roof replacement", params: { scope_items: [{ id: "roof", name: "Roof", quantity: 1, unit_price: 14600, amount: 14600 }] } });
    const { presentation } = await inject("POST", `organizations/${orgId}/presentations`, { documentId: document.id, moduleId: ids.itemized });
    const { token } = await inject("POST", `organizations/${orgId}/presentations/${presentation.id}/shares`, { expectedRevision: presentation.revision, access: "choose", recipients: [{ name: "Dana Whitfield", email: "dana@example.test" }] });
    const slides = (await inject("GET", `organizations/${orgId}/presentation-activity/presentations/${ids.itemized}/slides`)).layout.pages.filter((page: Json) => !page.popup).map((page: Json) => page.id) as string[];
    const activity = await import("../../documents/modules/presentation-activity-service.js"), { linkForActivity } = service, link = await linkForActivity(token);
    const looks = (picks: Array<[number, number]>, more: Json[] = []) => { let at = 0; return [...picks.map(([slide, seconds]) => ({ at: at += seconds * 1000, type: "slide", slide: slides[slide]!, ms: seconds * 1000 })), ...more.map((event) => ({ at, slide: slides[2], ...event }))]; };
    const post = (sitting: string, part: number, how: "in_person" | "link", now: number, events: Json[]) => activity.recordActivity({ orgId, instance: link.instance, how, personId: people[0]!, ...(how === "link" ? { shareId: link.shareId } : {}), branchId: "default", now }, { sitting: sitting.padEnd(20, "0"), part, how, events } as never);
    const now = Date.now(), evening = new Date(now - 86_400_000).setHours(21, 14, 0, 0);
    await post("presented", 1, "in_person", now - 3 * 86_400_000, [...looks([[0, 42], [1, 95], [2, 260], [3, 130], [4, 75]], [{ type: "open", what: "pop_warranty", ms: 48_000 }]), { at: 602_000, type: "end", slide: "" }]);
    await post("evening", 1, "link", evening, [...looks([[2, 144], [3, 61], [4, 88]], [{ type: "open", what: "pop_warranty", ms: 71_000 }]), { at: 293_000, type: "end", slide: "" }]);
    const look = (part: number, seconds: number) => post("today", part, "link", Date.now(), looks([[4, seconds]]).map((event) => ({ ...event, ...(part > 1 ? { more: true } : {}) })));
    await look(1, 34);
    const { makeActivityTotals } = await import("../../documents/modules/presentation-activity-totals.js");
    while (await makeActivityTotals(500, 0)) { /* every day that changed */ }
    return { ...org, ids, sent, people, look, inject, token, documentId: String(document.id) };
  })();
  return made;
}

/** The page. `view`: page (at `module` when one is named), visits, strip, tile (`tile`: one dashboard kind) or setting; `who`: member may not compare people or change settings. */
function pageHtml(org: Json, query: URLSearchParams, theme: string) {
  const has = (key: string) => query.get(key) || "", tile = has("tile"), size = tile ? `width:${has("w") || 520}px;height:${has("h") || 380}px;margin:24px;border:1px solid var(--fm-border);border-radius:14px;overflow:hidden` : "height:100vh";
  return `<!doctype html><html${has("dark") ? ' data-fm-theme="dark"' : ""}><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Presentation activity</title>
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400..800&display=block">
    <style>${theme}</style><style>:root{--primary:#c8372d;--primary-readable:#c8372d;--primary-rgb:200,55,45;--on-primary:#fff}html[data-fm-theme=dark]{--primary-readable-on-dark:#ff9d94}*{box-sizing:border-box}body{margin:0;background:var(--fm-bg);color:var(--fm-text);font-family:Inter,sans-serif}#host{position:relative;background:var(--fm-surface);${size}}</style>
    <body><div id="host"></div><script>
      const may=${JSON.stringify(has("who") === "member" ? { view_projects: true } : { "*": true })};window.said=[];window.places=[];
      window.__APP={userOrgId:${JSON.stringify(org.ctx.orgId)},orgName:"Summit Roofing Co.",platformApiBase:location.origin+"/v1/platform"};
      window.Portal={cfg:{orgId:window.__APP.userOrgId},currentUser:{permissions:may},ui:{showToast:(title,message,ok)=>said.push({title,message,ok})}};
      const files=new Map();window.FirstMateEmbeddableApps={need:async(name)=>window[name],ensureFiles:(urls)=>Promise.all(urls.map((url)=>{if(!files.has(url))files.set(url,new Promise((done,no)=>{const s=document.createElement('script');s.src=url;s.onload=done;s.onerror=no;document.head.append(s);}));return files.get(url);}))};
    </script>${FILES.map((file) => `<script src="/libraries/${file}"></script>`).join("")}<script>
      const core=FirstMatePresentationActivity,host=document.getElementById('host'),orgId=__APP.userOrgId;
      ${tile ? `const dash=document.createElement('script');dash.src='/libraries/apps/presentation-activity/dashboard.js';dash.onload=()=>{const kind=FirstMateDashboard.pool.get?.(${JSON.stringify(tile)})||FirstMateDashboard.pool.definition?.(${JSON.stringify(tile)});window.tile=kind.mount(host,{scope:{organization:orgId,period:${JSON.stringify(has("period") || "last_30_days")}}});};document.head.append(dash);`
      : has("view") === "visits" ? `window.view=core.mountView('visits',host,{orgId},{scope:{project:${JSON.stringify(org.projectId)}}});`
      : has("view") === "strip" ? `host.style.padding='16px';window.view=core.mountView('visits',host,{orgId},{scope:{project:${JSON.stringify(org.projectId)}},params:{strip:true},area:()=>host});`
      : has("view") === "setting" ? `host.style.padding='24px';window.view=core.setting(host,orgId);`
      : `window.view=core.open(host,{orgId,module:${JSON.stringify(has("module"))},back:()=>places.push('back'),onPlace:(id)=>places.push(id)});`}
    </script></body></html>`;
}
async function answer(org: Json, method: string, url: string, body?: string | null) {
  const { pathname, search, searchParams } = new URL(url, ORIGIN);
  if (pathname === "/") return { status: 200, type: "text/html", body: pageHtml(org, searchParams, await readFile(new URL("portal/theme.css", PUBLIC), "utf8")) as string | Buffer, headers: {} as Json };
  if (pathname.startsWith("/v1/")) {
    const got = await org.app.inject({ method, url: pathname + search, headers: { ...org.headers, ...(body ? { "content-type": "application/json" } : {}) }, payload: body || undefined }), sheet = got.headers["content-disposition"];
    return { status: got.statusCode as number, type: String(got.headers["content-type"] || "application/json"), body: got.rawPayload as Buffer, headers: sheet ? { "content-disposition": sheet } : {} };
  }
  return readFile(new URL(`.${pathname}`, PUBLIC)).then((file) => ({ status: 200, type: TYPES[pathname.split(".").pop()!] || "text/plain", body: file as string | Buffer, headers: {} as Json }), () => ({ status: 404, type: "text/plain", body: "" as string | Buffer, headers: {} as Json }));
}

let browser: Browser | null = null;
export const closeActivityBrowser = () => browser?.close();
export interface OpenedActivity { page: Page; org: Json; shot(name: string): Promise<unknown>; calls: string[] }
export async function openActivity(query: Record<string, string>, run: (opened: OpenedActivity) => Promise<void>, options: { width?: number; height?: number; touch?: boolean } = {}) {
  const org = await activityCompany();
  browser ||= await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const page = await browser.newPage({ viewport: { width: options.width || 1280, height: options.height || 900 }, reducedMotion: "reduce", acceptDownloads: true, ...(options.touch ? { isMobile: true, hasTouch: true } : {}) }), errors: string[] = [], calls: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack || error.message)); page.setDefaultTimeout(20_000);
  await page.route("**/*", async (route) => {
    const asked = route.request(), url = new URL(asked.url());
    if (url.origin !== ORIGIN) return SHOTS ? route.continue() : route.abort();
    if (url.pathname.startsWith("/v1/")) calls.push(`${asked.method()} ${url.pathname}${url.search}`);
    const got = await answer(org, asked.method(), asked.url(), asked.postData());
    return route.fulfill({ status: got.status, contentType: got.type, body: got.body, headers: { "content-type": got.type, ...got.headers } }).catch(() => undefined);
  });
  const shot = (name: string) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve();
  try { await page.goto(`${ORIGIN}/?${new URLSearchParams(query)}`); await run({ page, org, shot, calls }); if (errors.length) throw new Error(errors.join("\n")); }
  catch (error) { if (errors.length) console.error(errors.join("\n")); await shot("failed"); throw error; } finally { await page.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const org = await activityCompany(), port = Number(process.argv[2]) || 4807;
  http.createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part) => parts.push(part)).on("end", () => void answer(org, request.method || "GET", request.url || "/", Buffer.concat(parts).toString()).then((got) => { response.writeHead(got.status, { "content-type": got.type, "cache-control": "no-store", ...got.headers }); response.end(got.body); }));
  }).listen(port, "127.0.0.1", () => console.log(JSON.stringify({ port, ids: org.ids })));
}
