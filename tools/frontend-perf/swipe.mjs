// Phone Ops tab swipe: how long each finger move waits for the main thread, and the work per swipe.
// ORG=<org> PROJECT=<project with Ops lists> [CPU=4] [REPS=3] [VARIANTS=base,nohas] [TRACE=swipe.json] node tools/frontend-perf/swipe.mjs
// Variants are applied in the test page only: base (as served), nohas (every :has() rule deleted: the style floor).
import { launch, throttle, metrics, openProject, showTab, chromeTracing, env } from "./lib.mjs";
import { summarize } from "./trace-summary.mjs";

const REPS = Number(process.env.REPS || 3);
const variants = (process.env.VARIANTS || "base").split(",");
const { browser, page, cdp } = await launch();
const frame = await openProject(page);
if (!await showTab(page, frame, "materials", ".mt-phone-lists .mt-resource-column")) throw Error("No phone Ops lists (is this a phone run, with Operations on?)");
await page.waitForTimeout(Number(process.env.SETTLE || 12000));
await frame.evaluate(() => {
  const L = window.__fmPerfSwipe = { moves: [], cancels: 0 };
  window.addEventListener("pointermove", (e) => L.moves.push(performance.now() - e.timeStamp), { capture: true, passive: true });
  window.addEventListener("pointercancel", () => { L.cancels++; }, { capture: true, passive: true });
});
const fb = await (await frame.frameElement()).boundingBox();
const box = await frame.evaluate(() => { const r = document.querySelector("[data-mt-material-scroll]").getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width }; });
const y = fb.y + box.t + 200;
const send = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
async function swipe(dir) {
  const start = dir < 0 ? fb.x + box.l + box.w - 40 : fb.x + box.l + 40;
  await send("touchStart", start);
  for (let i = 1; i <= 20; i++) { await send("touchMove", start + dir * i * 13); await new Promise((r) => setTimeout(r, 16)); }
  await send("touchEnd", start + dir * 260);
}
await throttle(cdp);
const tracing = process.env.TRACE ? chromeTracing(browser, page, process.env.TRACE, ["disabled-by-default-devtools.timeline.invalidationTracking", "disabled-by-default-devtools.timeline.stack"]) : null;
if (tracing) await tracing.start();
const rows = [];
for (const v of variants) {
  if (v === "nohas") await frame.evaluate(() => {
    const walk = (list, owner) => { for (let i = list.length - 1; i >= 0; i--) { const r = list[i]; if (r.cssRules && !r.selectorText) walk(r.cssRules, r); else if (r.selectorText?.includes(":has(")) { try { owner.deleteRule(i); } catch {} } } };
    for (const s of document.styleSheets) { try { walk(s.cssRules, s); } catch {} }
  });
  for (let r = 0; r < REPS; r++) for (const dir of [-1, 1]) {
    await frame.evaluate(() => { window.__fmPerfSwipe.moves = []; window.__fmPerfSwipe.cancels = 0; });
    const a = await metrics(cdp);
    await swipe(dir);
    await page.waitForTimeout(700);
    const b = await metrics(cdp);
    const L = await frame.evaluate(() => window.__fmPerfSwipe);
    const ms = (k) => Math.round((b[k] - a[k]) * 1000);
    rows.push({ v, moves: L.moves.length, cancels: L.cancels, qAvg: Math.round(L.moves.reduce((s, x) => s + x, 0) / Math.max(1, L.moves.length)), qMax: Math.round(Math.max(0, ...L.moves)), task: ms("TaskDuration"), style: ms("RecalcStyleDuration"), recalcs: b.RecalcStyleCount - a.RecalcStyleCount, layout: ms("LayoutDuration"), script: ms("ScriptDuration") });
    console.log(JSON.stringify(rows.at(-1)));
  }
}
if (tracing) { await tracing.stop(); console.log(summarize(process.env.TRACE, { invalidations: true })); }
for (const v of variants) {
  const rs = rows.filter((r) => r.v === v), avg = (k) => Math.round(rs.reduce((s, r) => s + r[k], 0) / rs.length);
  console.log(`${v} (CPU ${env.cpu}x): finger move -> handler ${avg("qAvg")} ms avg, ${avg("qMax")} ms max; per swipe task ${avg("task")} ms, style ${avg("style")} ms (${avg("recalcs")} recalcs), layout ${avg("layout")} ms, script ${avg("script")} ms; cancelled ${rs.filter((r) => r.cancels).length}/${rs.length}`);
}
await browser.close();
