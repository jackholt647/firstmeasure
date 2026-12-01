// Summarises a Chrome trace of the page's main thread: busy time, long tasks, self time by event and the scripts
// behind it. Same-origin frames (project windows, the spare) share this thread, so this is the whole page.
// node tools/frontend-perf/trace-summary.mjs <trace.json> [--per-second] [--invalidations]
import fs from "node:fs";

export function summarize(file, { perSecond = false, invalidations = false } = {}) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const events = Array.isArray(data) ? data : data.traceEvents;
  const names = new Map();
  for (const e of events) if (e.ph === "M" && e.name === "thread_name") names.set(`${e.pid}:${e.tid}`, e.args.name);
  const counts = new Map();
  for (const e of events) { const k = `${e.pid}:${e.tid}`; if (names.get(k) === "CrRendererMain") counts.set(k, (counts.get(k) || 0) + 1); }
  const main = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  const all = events.filter((e) => `${e.pid}:${e.tid}` === main && e.ph === "X" && e.dur != null).sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const tasks = []; let end = -1;
  for (const e of all) if ((e.name === "RunTask" || e.name === "ThreadControllerImpl::RunTask") && e.ts >= end) { tasks.push(e); end = e.ts + e.dur; }
  const out = [];
  if (!tasks.length) return "No main-thread tasks in this trace.";
  const t0 = tasks[0].ts, t1 = Math.max(...all.map((e) => e.ts + e.dur));
  const busy = tasks.reduce((s, t) => s + t.dur, 0) / 1000, span = (t1 - t0) / 1000;
  out.push(`span ${span.toFixed(0)} ms, busy ${busy.toFixed(0)} ms (${(100 * busy / span).toFixed(1)} %), tasks ${tasks.length}, >50 ms ${tasks.filter((t) => t.dur > 5e4).length}, >200 ms ${tasks.filter((t) => t.dur > 2e5).length}`);
  if (perSecond) {
    const per = new Map();
    for (const t of tasks) { const s = Math.floor((t.ts - t0) / 1e6); per.set(s, (per.get(s) || 0) + t.dur / 1000); }
    out.push("busy ms per second: " + [...per].map(([s, v]) => `${s}:${Math.round(v)}`).join(" "));
  }
  // Self time by event name, and inclusive time of script entry points by script.
  const self = new Map(), byScript = new Map(), stack = [];
  for (const e of all) {
    while (stack.length && e.ts >= stack.at(-1).ts + stack.at(-1).dur) stack.pop();
    e.self = e.dur; if (stack.length) stack.at(-1).self -= e.dur; stack.push(e);
    if (["FunctionCall", "EvaluateScript", "TimerFire", "EventDispatch", "FireAnimationFrame"].includes(e.name)) {
      const d = e.args?.data || {}; const url = String(d.url || "").replace(/^https?:\/\/[^/]+/, "").split("?")[0];
      const key = `${e.name}${d.type ? " " + d.type : ""}${url ? " " + url : ""}`;
      byScript.set(key, (byScript.get(key) || 0) + e.dur);
    }
  }
  for (const e of all) self.set(e.name, (self.get(e.name) || 0) + e.self);
  const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `  ${(v / 1000).toFixed(1).padStart(8)} ms  ${k}`);
  out.push("self time by event:", ...top(self, 15), "script entry points (inclusive, nested ones overlap):", ...top(byScript, 20));
  const recalc = all.filter((e) => e.name === "UpdateLayoutTree");
  out.push(`style recalcs ${recalc.length}, ${(recalc.reduce((s, e) => s + e.dur, 0) / 1000).toFixed(0)} ms, elements ${recalc.reduce((s, e) => s + (e.args?.elementCount || 0), 0)}, largest ${Math.max(0, ...recalc.map((e) => e.args?.elementCount || 0))}`);
  if (invalidations) {
    // Needs the disabled-by-default-devtools.timeline.invalidationTracking (+ .stack) categories.
    const why = new Map(), who = new Map();
    for (const e of events) {
      if (!String(e.name).includes("InvalidationTracking")) continue;
      const d = e.args?.data || {};
      const k = `${e.name.replace("InvalidationTracking", "")} | ${d.reason || ""} | ${String(d.nodeName || "").slice(0, 60)}`;
      why.set(k, (why.get(k) || 0) + 1000);
      const s = d.stackTrace?.[0];
      if (s) { const w = `${String(s.url || "").split("/").pop()}:${s.lineNumber} ${s.functionName}`; who.set(w, (who.get(w) || 0) + 1000); }
    }
    out.push("invalidations (count):", ...top(why, 20).map((l) => l.replace(" ms", "")), "invalidated from (count):", ...top(who, 15).map((l) => l.replace(" ms", "")));
  }
  return out.join("\n");
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const [file, ...flags] = process.argv.slice(2);
  if (!file) { console.log("node tools/frontend-perf/trace-summary.mjs <trace.json> [--per-second] [--invalidations]"); process.exit(1); }
  console.log(summarize(file, { perSecond: flags.includes("--per-second"), invalidations: flags.includes("--invalidations") }));
}
