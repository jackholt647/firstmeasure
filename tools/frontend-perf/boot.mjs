// Boot: a trace from navigation to TAB visible and AFTER ms beyond, at the CPU throttle; optionally the camera.
// ORG=<org> PROJECT=<project> [CPU=4] [TAB=materials] [AFTER=30000] [CAMERA=1] [TRACE=boot.json] node tools/frontend-perf/boot.mjs
import { launch, throttle, openProject, chromeTracing } from "./lib.mjs";
import { summarize } from "./trace-summary.mjs";

const trace = process.env.TRACE || "boot-trace.json";
const { browser, page, cdp } = await launch({ camera: process.env.CAMERA === "1" });
await throttle(cdp);
const tracing = chromeTracing(browser, page, trace, ["loading"]);
await tracing.start();
const t0 = Date.now();
const frame = await openProject(page, { tab: process.env.TAB || "materials" });
console.log(`project window ready ${Date.now() - t0} ms after navigation`);
await page.waitForTimeout(Number(process.env.AFTER || 30000));
await tracing.stop();
console.log(summarize(trace, { perSecond: true }));
if (process.env.CAMERA === "1") {
  // The window's own "Take photos" button: tap -> getUserMedia called/resolved -> video live, in the frame's clock.
  const res = await frame.evaluate(async () => {
    const t = performance.now(), out = {};
    const btn = [...document.querySelectorAll("button,[role=button]")].find((b) => /camera|photo/i.test((b.getAttribute("aria-label") || "") + b.className) && b.getBoundingClientRect().top > innerHeight - 200);
    if (!btn) return { error: "no camera button" };
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => { out.getUserMediaCalled ??= Math.round(performance.now() - t); const s = await gum(c); out.getUserMediaResolved ??= Math.round(performance.now() - t); return s; };
    btn.click();
    for (let i = 0; i < 400 && !out.live; i++) {
      await new Promise((r) => setTimeout(r, 25));
      for (const d of [document, window.parent.document]) {
        const v = d.querySelector("video");
        if (v && out.videoShown == null) out.videoShown = Math.round(performance.now() - t);
        if (v && v.readyState >= 2 && out.live == null) out.live = Math.round(performance.now() - t);
      }
    }
    return out;
  });
  console.log("camera (ms after the tap)", JSON.stringify(res));
}
await browser.close();
