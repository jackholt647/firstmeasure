import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const publicRoot = new URL('../../', import.meta.url);

test('document settings keep what was chosen before and save themselves without losing required documents', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('http://fixture/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main style="position:fixed;inset:0"></main>' });
      try { return await route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript', body: await readFile(new URL(path.slice(1), publicRoot)) }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    await page.goto('http://fixture/');
    await page.evaluate(async () => {
      window.saved = [];
      window.__APP = { userOrgId: 'org' };
      window.Portal = { util: { mayUse: () => true }, can: () => true };
      const file = (path) => new Promise((done, failed) => { const tag = document.createElement('script'); tag.src = path; tag.onload = done; tag.onerror = failed; document.head.append(tag); });
      window.FirstMateEmbeddableApps = { ensureFiles: (list) => list.reduce((before, path) => before.then(() => file(path)), Promise.resolve()) };
      window.PlatformAPI = { branchModules: {
        get: async (_org, _branch, id) => ({ module: { data: id === 'presentation_style'
          ? { proposal_defaults: { send_include_pdf: false, send_include_portal: false, completion_message: 'Old {{company}} message' } }
          : { required_documents: [{ key: 'permit', label: 'Permit', document_type: 'permit', enabled: true }], other_setting: 'retain' } } }),
        save: async (_org, _branch, _id, data) => { window.saved.push(JSON.parse(JSON.stringify(data))); }
      } };
      await file('/libraries/settings-kit/kit.js'); await file('/libraries/settings-kit/apps.js');
      window.frame = (await window.FirstMateAppSettings.load('documents')).mount(document.querySelector('main'), { orgId: 'org', branchId: 'default' });
    });
    const sending = page.locator('.fmst-view [data-doc="documents:settings"]');
    await sending.waitFor();
    const pdf = page.locator('[data-path="send_include_pdf"]'), portal = page.locator('[data-path="send_include_portal"]'), message = page.locator('[data-path="completion_message"]');
    assert.equal(await pdf.isChecked(), false);
    assert.equal(await portal.isChecked(), false);
    assert.equal(await message.inputValue(), 'Old {{company}} message');
    await portal.evaluate((box) => box.click());
    await message.fill('');
    await message.blur();
    await page.waitForFunction(() => window.saved.at(-1)?.completion_message === '' && window.saved.at(-1).send_include_portal === true);
    const saved = await page.evaluate(() => window.saved.at(-1));
    assert.equal(saved.send_include_pdf, false);
    assert.equal(saved.other_setting, 'retain');
    assert.deepEqual(saved.required_documents, [{ key: 'permit', label: 'Permit', document_type: 'permit', enabled: true }]);
    await page.locator('.fmst-nav [data-go="required"]').click();
    assert.equal(await page.locator('[data-path="required_documents.0.label"]').inputValue(), 'Permit');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('document Send dialog loads branch defaults and allows per-send overrides', async () => {
  const projectSource = await readFile(new URL('../../libraries/apps/documents/project.js', import.meta.url), 'utf8');
  const send = projectSource.slice(projectSource.indexOf('    async function openSendModal(docRecord){'), projectSource.indexOf('    function renderSendSuccess('));
  const client = await readFile(new URL('../../libraries/documents-api/documents-api.js', import.meta.url), 'utf8');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<main></main>');
    await page.evaluate(() => {
      Object.defineProperty(document, "cookie", { value: "", configurable: true });
      window.fetch = async url => {
        window.settingsUrl = url;
        return { ok: true, text: async () => JSON.stringify({ ok: true, settings: { send_include_pdf: false, send_include_portal: false } }) };
      };
    });
    await page.addScriptTag({ content: client });
    await page.evaluate(async send => {
      DocumentsAPI.configure({ baseUrl: 'https://app.test/v1/documents' });
      const text = v => String(v ?? '').trim();
      const obj = v => v && typeof v === 'object' ? v : {};
      const open = new Function('bindings', 'const {api,orgId,project,state,firstText,objectValue,cleanText,arrayValue,projectContacts,esc,openModal,showToast,errorMessage} = bindings;'+send+'; return openSendModal({id:"doc",branch_id:"west",title:"Document"});');
      await open({
        api: () => DocumentsAPI, orgId: () => 'org', project: () => ({}), state: {},
        firstText: (...v) => v.map(text).find(Boolean) || '', objectValue: obj,
        cleanText: text, arrayValue: v => Array.isArray(v) ? v : [], projectContacts: () => [],
        esc: text, showToast: () => {}, errorMessage: text,
        openModal: html => { document.querySelector('main').innerHTML = html; return { el: document.querySelector('main') }; }
      });
    }, send);
    assert.equal(await page.evaluate(() => settingsUrl), 'https://app.test/v1/documents/organizations/org/settings?branch_id=west');
    assert.equal(await page.locator('[data-send-pdf]').isChecked(), false);
    assert.equal(await page.locator('[data-send-portal]').isChecked(), false);
    await page.locator('[data-send-pdf]').check();
    assert.equal(await page.locator('[data-send-pdf]').isChecked(), true);
  } finally { await browser.close(); }
});
