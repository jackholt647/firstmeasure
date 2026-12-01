// What runs while nobody touches the page, per document (portal, project window, the hidden spare), and the idle cost.
// ORG=<org> PROJECT=<project> [CPU=4] [SETTLE=45000] [IDLE=30000] [TRACE=idle.json] node tools/frontend-perf/idle.mjs
// SETTLE waits past boot and the spare frame, which starts once the thread has been quiet (about 30 s at 4x).
import { launch, throttle, metrics, openProject, chromeTracing } from "./lib.mjs";
import { summarize } from "./trace-summary.mjs";

const { browser, ctx, page, cdp } = await launch();
await ctx.addInitScript(() => {
  // Count live intervals and document observers, with the script that made them.
  const S = window.__fmPerfIdle = { intervals: new Map(), observers: [] };
  const where = () => { for (const l of (new Error().stack || "").split("\n").slice(2)) { const m = l.match(/https?:\/\/[^/]+(\/[^)\s?]+)[^)\s]*:(\d+):\d+/); if (m) return `${m[1]}:${m[2]}`; } return "?"; };
  const si = window.setInterval, ci = window.clearInterval;
  window.setInterval = function (fn, ms, ...rest) { const id = si.call(this, fn, ms, ...rest); S.intervals.set(id, `${ms}ms ${where()}`); return id; };
  window.clearInterval = function (id) { S.intervals.delete(id); return ci.call(this, id); };
  const MO = window.MutationObserver;
  window.MutationObserver = class extends MO { constructor(cb) { super(cb); this.__rec = { at: where(), on: [] }; S.observers.push(this.__rec); } observe(t, o) { this.__rec.on.push(`${t === document || t === document.documentElement || t === document.body ? t.nodeName.toLowerCase() : "element"}${o?.subtree ? "+subtree" : ""}`); return super.observe(t, o); } };
});
await openProject(page, { tab: process.env.TAB || "materials" });
await page.waitForTimeout(Number(process.env.SETTLE || 45000));
for (const f of page.frames()) {
  const info = await f.evaluate(() => {
    const S = window.__fmPerfIdle || { intervals: new Map(), observers: [] }, fe = window.frameElement;
    const rules = [...document.styleSheets].reduce((n, s) => { try { return n + s.cssRules.length; } catch { return n; } }, 0);
    return { doc: fe ? (getComputedStyle(fe).visibility === "hidden" ? "hidden frame" : "frame") : "page", url: location.search.slice(0, 60), scripts: document.querySelectorAll("script[src]").length, cssRules: rules, nodes: document.getElementsByTagName("*").length, intervals: [...S.intervals.values()], documentObservers: S.observers.filter((o) => o.on.some((x) => !x.startsWith("element"))).map((o) => `${o.at} [${o.on.join(",")}]`), animations: document.getAnimations().map((a) => `${a.animationName || "transition"} on .${String(a.effect?.target?.className || "").split(" ")[0]}`) };
  }).catch(() => null);
  if (info && info.url !== undefined && f.url() !== "about:blank") console.log(JSON.stringify(info, null, 1));
}
await throttle(cdp);
const trace = process.env.TRACE || "idle-trace.json";
const tracing = chromeTracing(browser, page, trace);
const a = await metrics(cdp);
await tracing.start();
await page.waitForTimeout(Number(process.env.IDLE || 30000));
await tracing.stop();
const b = await metrics(cdp);
console.log(summarize(trace));
console.log(`JS heap ${Math.round(b.JSHeapUsedSize / 1e6)} MB, ${b.Nodes} nodes, ${b.Documents} documents, ${b.JSEventListeners} listeners; style recalcs while idle ${b.RecalcStyleCount - a.RecalcStyleCount}`);
await browser.close();
