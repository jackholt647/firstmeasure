import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";

// One Chromium per process for document renders (platform/shared_browser.ts, scaling phase 3): the same PDF as a
// browser launched for the render alone, one launch for many renders, a cap with a line, and a new browser after
// a crash. Needs a local Chrome or Edge (FIRSTMEASURE_PDF_BROWSER overrides the search).
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const sample = (label: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: 8.5in 11in; margin: 0 } html, body { margin: 0 }
  .fmdoc-page { width: 8.5in; height: 11in; box-sizing: border-box; padding: 0.75in; page-break-after: always; font: 14px Arial, sans-serif; position: relative }
  h1 { font-size: 28px; color: #123456 } .box { background: #e8eef7; border: 1px solid #99aacc; padding: 12px; margin-top: 16px }
  [data-signature-field] { position: absolute; left: 1in; bottom: 1.5in; width: 3in; height: 0.6in }
  .fmdoc-signature-line { border-bottom: 1px solid #000; width: 100%; height: 100% }
</style></head><body>
  <div class="fmdoc-page"><h1>Agreement ${label}</h1><p>Roof replacement at 100 Document Lane.</p>
    <div class="box">Total due: $12,345.67</div>
    <img alt="" width="40" height="40" src="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40'><rect width='40' height='40' fill='%23c00'/></svg>"></div>
  <div class="fmdoc-page"><h1>Terms</h1><p>${"Work is warranted for ten years. ".repeat(40)}</p>
    <div data-signature-field="customer_signature"><div class="fmdoc-signature-line"></div></div></div>
  <script>window.__fmdocReady = true;</script>
</body></html>`;

/** A PDF's bytes without what differs between any two prints of the same page: its dates and its file identifier. */
function comparable(bytes: Buffer) {
  return bytes.toString("latin1").replace(/\/(CreationDate|ModDate) ?\(D:[^)]*\)/g, "/$1()").replace(/\/ID ?\[[^\]]*\]/g, "/ID[]");
}

test("shared browser for document PDFs", async (t) => {
  process.env.NODE_ENV = "test";
  const pdf = await import("../documents/pdf.js");
  const shared = await import("../platform/shared_browser.js");
  let executablePath = "";
  try { executablePath = await pdf.resolveBrowserExecutablePath(); } catch { t.skip("no Chrome or Edge on this machine"); return; }
  const launch = { executablePath, args: pdf.DOCUMENT_BROWSER_ARGS };
  t.after(async () => { await shared.closeSharedBrowsers(); });
  const paper = { w_pt: 612, h_pt: 792 };

  await t.test("the PDF is the one a browser launched for this render alone produces", async () => {
    // The render as it was before the shared browser: the same page steps on a browser of its own.
    const own = await chromium.launch({ executablePath, headless: true, args: pdf.DOCUMENT_BROWSER_ARGS });
    let before: Buffer;
    try {
      const page = await own.newPage({ viewport: { width: 816, height: 1056 }, deviceScaleFactor: 1 });
      await page.emulateMedia({ media: "print" });
      await page.setContent(sample("A-1"), { waitUntil: "domcontentloaded" });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => (window as Window & { __fmdocReady?: boolean }).__fmdocReady === true);
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => null);
      before = Buffer.from(await page.pdf({ printBackground: true, width: "8.5in", height: "11in", margin: { top: "0px", right: "0px", bottom: "0px", left: "0px" }, preferCSSPageSize: true }));
    } finally { await own.close(); }
    process.env.FIRSTMEASURE_PDF_BROWSER_IDLE_MS = "5000";
    const first = await pdf.renderDocumentPdf({ html: sample("A-1"), paper, title: "Agreement A-1", strict: true });
    const again = await pdf.renderDocumentPdf({ html: sample("A-1"), paper, title: "Agreement A-1", strict: true });
    assert.equal(first.pageCount, 2);
    assert.equal(first.fileName, "agreement-a-1.pdf");
    assert.equal(first.signaturePlacements.length, 1);
    assert.equal(first.signaturePlacements[0]!.field, "customer_signature");
    assert.equal(first.signaturePlacements[0]!.page, 1);
    assert.deepEqual(again.signaturePlacements, first.signaturePlacements);
    assert.equal(comparable(first.bytes), comparable(before), "same bytes as the one-browser-per-render path, dates aside");
    assert.equal(comparable(again.bytes), comparable(before), "and the same on a browser that has rendered before");
  });

  await t.test("renders share one browser, and never a page: one document's content does not reach another", async () => {
    const launches = shared.sharedBrowserStats().launches;
    const results = await Promise.all(["B-1", "B-2", "B-3"].map((label) => pdf.renderDocumentPdf({ html: sample(label), paper, title: label })));
    assert.equal(shared.sharedBrowserStats().launches, launches, "no browser was launched for these");
    const sizes = new Set(results.map((result) => comparable(result.bytes)));
    assert.equal(sizes.size, 3, "each render is its own document");
    for (const result of results) assert.equal(result.pageCount, 2);
  });

  await t.test("at most the configured number of renders run at once; the rest wait their turn and all finish", async () => {
    process.env.FIRSTMEASURE_PDF_CONCURRENCY = "2";
    try {
      let now = 0, peak = 0;
      const results = await Promise.all(Array.from({ length: 6 }, (_, index) => shared.withSharedBrowser(launch, async (browser) => {
        now += 1; peak = Math.max(peak, now);
        const page = await browser.newPage();
        try { await page.setContent(`<p>${index}</p>`); await pause(60); return await page.textContent("p"); }
        finally { await page.close(); now -= 1; }
      })));
      assert.deepEqual(results, ["0", "1", "2", "3", "4", "5"]);
      assert.equal(peak, 2);
      assert.equal(shared.sharedBrowserStats().running, 0);
      assert.equal(shared.sharedBrowserStats().waiting, 0);
    } finally { delete process.env.FIRSTMEASURE_PDF_CONCURRENCY; }
  });

  await t.test("a browser that dies under a render is replaced and the render runs again", async () => {
    const before = shared.sharedBrowserStats();
    let attempts = 0;
    const text = await shared.withSharedBrowser(launch, async (browser) => {
      attempts += 1;
      const page = await browser.newPage();
      await page.setContent("<p>still here</p>");
      if (attempts === 1) await browser.close(); // the crash
      return await page.textContent("p");
    });
    assert.equal(text, "still here");
    assert.equal(attempts, 2);
    const after = shared.sharedBrowserStats();
    assert.equal(after.retries, before.retries + 1);
    assert.equal(after.launches, before.launches + 1);
    const next = await pdf.renderDocumentPdf({ html: sample("C-1"), paper, title: "C-1" });
    assert.equal(next.pageCount, 2, "later renders use the new browser");
    assert.equal(shared.sharedBrowserStats().launches, after.launches);
  });

  await t.test("a render's own failure is not retried and does not take the browser down", async () => {
    const before = shared.sharedBrowserStats();
    let attempts = 0;
    await assert.rejects(shared.withSharedBrowser(launch, async () => { attempts += 1; throw new Error("bad template"); }), /bad template/);
    assert.equal(attempts, 1);
    assert.equal(shared.sharedBrowserStats().launches, before.launches);
    assert.ok(shared.sharedBrowserForTest(launch)?.isConnected());
  });

  await t.test("a browser is retired after its share of renders and closed when idle", async () => {
    process.env.FIRSTMEASURE_PDF_BROWSER_RENDERS = "2";
    try {
      await shared.closeSharedBrowsers();
      const before = shared.sharedBrowserStats().launches;
      for (let index = 0; index < 5; index += 1) await shared.withSharedBrowser(launch, async (browser) => { const page = await browser.newPage(); await page.close(); });
      assert.equal(shared.sharedBrowserStats().launches, before + 3, "five renders at two per browser");
    } finally { delete process.env.FIRSTMEASURE_PDF_BROWSER_RENDERS; }
    process.env.FIRSTMEASURE_PDF_BROWSER_IDLE_MS = "0";
    await shared.withSharedBrowser(launch, async (browser) => { const page = await browser.newPage(); await page.close(); });
    await pause(300);
    assert.equal(shared.sharedBrowserStats().browsers, 0, "with no idle time allowed the browser closes when its work ends");
  });
});
