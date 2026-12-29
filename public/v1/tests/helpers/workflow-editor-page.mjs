import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// The one workflow editor (docs/architecture/flows.md, "One editor") alone on a page, with the browser files as they are
// and no organization or database (the kinds, the styles and a preview's steps are the server's own, called directly): a
// document's workflow, a call script or a staff workflow, mounted as its host mounts it.
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const TYPES = { js: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png' };
const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/portal/theme.css">
<style>:root{--primary:#d93025;--primary-rgb:217,48,37}html,body{margin:0;height:100%;font-family:Arial,sans-serif;background:var(--fm-bg,#f2f4f7)}#host{height:100vh;box-sizing:border-box;padding:10px}</style>
<script>window.__APP={orgId:'org_test'};window.PlatformAPI={baseUrl:()=>location.origin+'/v1/platform',request:async(url,options={})=>{const answer=await fetch(url,{method:options.method||'GET',body:options.body?JSON.stringify(options.body):undefined}),body=await answer.json().catch(()=>({}));if(!answer.ok)throw Object.assign(new Error(body.message||'Not here'),{status:answer.status,data:body});return body;}};</script></head>
<body><div id="host"></div></body></html>`;

/** The values a document or a call may name, as its host lists them. */
export const VALUES = [{ label: 'Customer', icon: 'fa-user', items: [{ expr: 'contact.first_name', title: 'First name' }] }, { label: 'You', icon: 'fa-id-badge', items: [{ expr: 'user.first_name', title: 'Your name' }] }];

/**
 * Runs `run({ page, definition, stage, line, value })` over a mounted editor and says no page error happened.
 * `document` or `call` is a workflow definition for FMWorkflowEditor; `flow` is one for FirstMateFlowEditor.
 */
export async function withWorkflowEditor({ document: doc, call, flow, viewport = { width: 1280, height: 850 }, touch = false }, run) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const { flowLibrary, previewStep } = await import('../../flows/service.js'), errors = [];
  let page = null;
  try {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce', ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/flows/library')) return json(route, 200, flowLibrary());
      if (url.pathname.endsWith('/flows/preview')) {
        const { definition, ...input } = JSON.parse(route.request().postData());
        try { return await json(route, 200, { ok: true, ...previewStep(definition, input) }); } catch (error) { return json(route, 400, { error: error.code || 'failed', message: error.message }); }
      }
      if (url.origin !== 'http://editor.test' || url.pathname.startsWith('/v1/')) return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
      try { return await route.fulfill({ contentType: TYPES[url.pathname.split('.').pop()] || 'text/plain', body: await readFile(path.join(PUBLIC, decodeURIComponent(url.pathname))) }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('http://editor.test/');
    for (const file of ['doc-model/firstmate-doc-model.js', 'editor-frame/editor-frame.js', 'flows/flow-player.js', 'flows/flow-editor.js', 'doc-workflow/firstmate-workflow-editor.js']) await page.addScriptTag({ url: `/libraries/${file}` });
    await page.evaluate(({ doc, call, flow, VALUES }) => {
      const host = document.getElementById('host');
      window.changes = 0;
      const onChange = () => { window.changes++; };
      window.ed = flow ? window.FirstMateFlowEditor.mount(host, { definition: flow, autosaveDraft: true, onChange })
        : window.FMWorkflowEditor.mount(host, { definition: doc || call, call: !!call, workflow: { id: 'w1', name: 'Test' }, values: () => VALUES, resolveScope: () => ({ contact: { first_name: 'Jordan' }, user: { first_name: 'Sam' } }), onChange,
          panels: [{ id: 'setup', label: 'Setup', render(el) { el.textContent = 'Setup of this workflow'; } }, { id: 'data', label: 'Data', wide: true, render(el) { el.textContent = 'Its data'; } }] });
      window.now = () => JSON.parse(JSON.stringify(window.ed.getDefinition ? window.ed.getDefinition() : window.ed.definition));
    }, { doc, call, flow, VALUES });
    await page.waitForSelector('.wfc .fms-card');
    await run({
      page,
      definition: () => page.evaluate(() => window.now()),
      changes: () => page.evaluate(() => window.changes),
      card: (id) => page.locator(`.wfc [data-step="${id}"]`),
      line: (id) => page.locator(`.wfc [data-line="${id}"]`),
      undo: () => page.locator('[data-fme-undo]').click(),
      view: (name) => page.locator(`[data-editor-mode=${name}]`).first().click()
    });
    if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
  } catch (error) {
    if (page) console.log('PAGE', errors, (await page.locator('body').innerText().catch(() => '')).slice(0, 900));
    throw error;
  } finally { await browser.close(); }
}
