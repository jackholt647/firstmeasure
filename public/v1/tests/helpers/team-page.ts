import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext } from "playwright-core";
import type { Json } from "./team-company.js";

// A page with the Team view on it, signed in as someone and talking to the server at `origin`; the browser files are this checkout's.

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const TYPES: Json = { js: "text/javascript", css: "text/css", json: "application/json", jpg: "image/jpeg", png: "image/png", svg: "image/svg+xml", woff2: "font/woff2" };
const SCRIPTS = ["platform-language/platform-language", "platform-api/platform-api", "platform-ui/platform-ui", "app-runtime/firstmate-embeddable-apps", "app-runtime/app-chrome", "view-kinds/view-kinds", "view-kinds/team"];
const html = (org: string, user: string, host: Json, theme: string) => `<!doctype html><html data-fm-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/portal/theme.css">
<style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:Montserrat,sans-serif;font-size:14px;background:var(--fm-bg,#f0f2f5)}#head{display:flex;justify-content:flex-end;height:44px}#main{height:calc(100% - 44px)}</style>
<script>window.__APP={platformApiBase:location.origin+"/v1/platform",orgId:${JSON.stringify(org)},userId:${JSON.stringify(user)}};window.Portal={cfg:{orgId:${JSON.stringify(org)},userId:${JSON.stringify(user)}},can:(flag)=>flag==='platform.photos_feed',util:{injectCSS:(id,css)=>{if(!document.getElementById('css_'+id)){const s=document.createElement('style');s.id='css_'+id;s.textContent=css;document.head.append(s);}},mayUse:(name)=>!/manage_company_users/.test(name)},navigation:{navigate:(to)=>{window.__went=to;}}};</script>
${SCRIPTS.map(name => `<script src="/libraries/${name}.js"></script>`).join("")}</head><body><div id="head"></div><div id="main"></div>
<script>window.start=(extra={})=>{window.team?.destroy();window.team=window.FirstMateViewKinds.mount(document.getElementById('main'),{orgId:${JSON.stringify(org)},kind:'team',surface:'view',scope:{},definition:()=>({filter:{match:'all',rules:[]},sort:[]}),search:()=>'',tools:document.getElementById('head'),open:{project:(id)=>{window.__project=id;}},...${JSON.stringify(host)},...extra});};start();</script></body></html>`;

export type Person = { id: string; cookies(): string };
export async function openTeam(browser: Browser, origin: string, who: Person, org: string, options: { shots?: string; width?: number; height?: number; theme?: string; touch?: boolean; motion?: boolean; host?: Json; context?: BrowserContext } = {}) {
  const { width = 1100, height = 860, theme = "light", touch = false, host = {} } = options;
  const context = options.context || await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: options.motion ? "no-preference" : "reduce", permissions: ["microphone"] });
  await context.addCookies(who.cookies().split("; ").map(pair => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), url: origin })));
  const errors: string[] = [], page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return url.hostname === "cdnjs.cloudflare.com" ? route.continue().catch(() => undefined) : route.abort();
    if (url.pathname === "/team.html") return route.fulfill({ contentType: "text/html", body: html(org, who.id, host, theme) });
    if (url.pathname.startsWith("/v1/")) return route.continue().catch(() => undefined);
    try { return await route.fulfill({ contentType: TYPES[url.pathname.split(".").pop() || ""] || "application/octet-stream", body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); } catch { return route.fulfill({ status: 404, body: "" }).catch(() => undefined); }
  });
  page.setDefaultTimeout(15000);
  await page.goto(`${origin}/team.html`);
  const shot = async (name: string) => { if (!options.shots) return; await mkdir(options.shots, { recursive: true }); await page.waitForTimeout(350); await page.screenshot({ path: path.join(options.shots, `${name}.png`) }); };
  const post = (words: string) => page.locator(".vkt-post:not([data-gone])", { hasText: words }).first();
  return { page, context, errors, shot, post };
}
export const HOUSE = ["front", "left", "right", "back", "front-left", "front-right", "back-left"];
export const house = (name: string) => path.join(PUBLIC, `portal/samples/full-exterior/${name}.jpg`);
