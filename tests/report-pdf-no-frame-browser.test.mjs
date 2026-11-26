// GP-300: a browser with no PDF viewer of its own (the Android app's WebView, Chrome on Android) downloads a PDF put
// in a frame, and the Android app answers every download with its "Save or share" sheet, so each render of a
// project's report tabs opened that sheet by itself. There measurements/project.js draws the report with FirstMatePdf
// and never puts the file in a frame; a browser that shows PDFs keeps the frame. Runs the real project.js in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const app = readFileSync(new URL('../public/libraries/apps/measurements/project.js', import.meta.url), 'utf8');
const URL_ = 'https://example.test/v1/firstmeasure/projects/p1/artifacts/Summary.pdf';

async function render(browser, { pdfViewerEnabled, nativeApp = false }){
  const page = await browser.newPage();
  try {
    page.on('pageerror', (error) => { throw error; });
    await page.setContent('<!doctype html><html><head></head><body><div id="pane"></div></body></html>');
    await page.evaluate(({ pdfViewerEnabled, nativeApp }) => {
      Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', { get: () => pdfViewerEnabled });
      if (nativeApp) window.FirstMeasureNative = { postMessage(){} };
      window.PlatformCommerce = { onReady: (fn) => fn(), price: () => 0 };
      window.Portal = { util: {}, modules: {} };
      window.FirstMatePdf = { mount(host, options){ host.dataset.mounted = options.url || ''; return { destroy(){} }; } };
    }, { pdfViewerEnabled, nativeApp });
    await page.addScriptTag({ content: app });
    return await page.evaluate(async (url) => {
      const pane = document.getElementById('pane');
      pane.innerHTML = window.Portal.modules.projectMeasurements.reportFrameHtml(url);
      await new Promise((resolve) => setTimeout(resolve, 50));
      return {
        frames: [...pane.querySelectorAll('iframe')].map((frame) => frame.getAttribute('src')),
        mounted: [...pane.querySelectorAll('[data-report-pdf]')].map((host) => host.dataset.mounted || '')
      };
    }, URL_);
  } finally {
    await page.close();
  }
}

test('a report PDF is never framed where the browser has no PDF viewer', async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const phone = await render(browser, { pdfViewerEnabled: false });
    assert.deepEqual(phone.frames, [], 'no frame holds the report');
    assert.deepEqual(phone.mounted, [URL_], 'FirstMatePdf draws the report');

    const app = await render(browser, { pdfViewerEnabled: true, nativeApp: true });
    assert.deepEqual(app.frames, [], 'the native app never frames the report');
    assert.deepEqual(app.mounted, [URL_]);

    const desktop = await render(browser, { pdfViewerEnabled: true });
    assert.deepEqual(desktop.frames, [`${URL_}#view=Fit`], 'a browser that shows PDFs keeps the frame');
    assert.deepEqual(desktop.mounted, []);
  } finally {
    await browser.close();
  }
});
