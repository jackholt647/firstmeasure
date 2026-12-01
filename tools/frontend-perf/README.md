# Frontend performance harness

Measures the portal on dev.1m8.ai the way a phone feels it: a phone viewport (390x844, touch, DPR 3), the CPU
throttled (default 4x, about a mid-range Android phone) and Chrome traces of the one main thread that the portal,
its project windows and the spare frame share. The rules and budgets it checks are in
[docs/architecture/frontend-performance.md](../../docs/architecture/frontend-performance.md).

Sign in first: `fm-dev-login` (shared org) or `fm-dev-login --new-org "<label>"` (your own; pass `ORG=`). Use a
project whose Operations tab has lists for `swipe.mjs`.

```
ORG=<org> PROJECT=<project> node tools/frontend-perf/swipe.mjs        # Ops phone swipe: finger -> handler delay, work per swipe
ORG=<org> PROJECT=<project> VARIANTS=base,nohas node tools/frontend-perf/swipe.mjs   # against the no-:has() floor
ORG=<org> PROJECT=<project> CAMERA=1 node tools/frontend-perf/boot.mjs              # boot trace (busy per second), camera timing
ORG=<org> PROJECT=<project> node tools/frontend-perf/idle.mjs         # intervals, observers, animations per document; idle cost
node tools/frontend-perf/trace-summary.mjs <trace.json> [--per-second] [--invalidations]
```

Env: `CPU` (throttle), `DESKTOP=1`, `STATE` (a storageState file), `CHROME_PATH`, `TRACE` (trace file), `BASE`.
Compare arms in one session or one time window: a release landing mid-run, or other agents measuring on the same
machine, moves the numbers. Headless Chromium has no GPU, so it measures main-thread cost, not paint or blur.
To try your own files before they are live, use the live layer, or `page.route` them in a copy of these scripts
(routing slows every request, so route both arms).
