// Scope-of-work variants in the material calculations editor (GP-298): the Workflow tab edits the questions and which
// categories each answer uses by hand, every save is valid measurement defaults, the categories show their tags, the
// agent's material_calculations_view renders switch the tab and bring categories up, and `launch` reaches the
// conversation route. The editor runs against the industry defaults with the materials API and assistant stubbed.
// Run from public/v1 with --import tsx (CHROME_PATH to pick a Chrome).
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.resolve(here, '../../libraries/apps/materials');

test('the Workflow tab, category tags, agent tab switches and launch parameters', async () => {
  const d = await import('../materials/measurement-defaults.ts');
  const settings = d.industryMeasurementDefaults();
  const fixture = { ok:true, settings, stored:false, revision:0, described:settings.materials.rules.map((rule) => d.describeMeasurementRule(rule, () => '')) };
  let executablePath;
  for (const candidate of [process.env.CHROME_PATH, '/usr/bin/chromium', chromium.executablePath()].filter(Boolean)) { try { await access(candidate); executablePath = candidate; break; } catch {} }
  const browser = await chromium.launch({ executablePath, headless:true });
  try {
    const page = await browser.newPage({ viewport:{ width:1360, height:900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // Every save goes through the server's own checks.
    await page.exposeFunction('__parse', (value) => { try { d.parseMeasurementDefaults(value); return ''; } catch (error) { return error.message; } });
    await page.route('http://editor.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({ contentType:'text/html; charset=utf-8', body:`<!doctype html><meta charset="utf-8"><body><script>
        window.__saves = []; window.__posts = [];
        let data = ${JSON.stringify(fixture)};
        window.MaterialsAPI = { async request(path, options = {}) {
          if (path.includes('/calculations/conversation')) { window.__posts.push(options.body); return { ok:true, thread:{ id:'t1' } }; }
          if (options.method === 'PUT') {
            const problem = await window.__parse(options.body.settings);
            if (problem) throw Object.assign(new Error(problem), { status:400 });
            window.__saves.push(options.body.settings); data = { ...data, settings:options.body.settings, revision:data.revision + 1 }; return data;
          }
          return data;
        } };
        window.PlatformAssistant = { mountSurface(host, options) { window.__surface = options; host.textContent = 'assistant'; void options.loadContext(); return { ready:Promise.resolve() }; } };
      </script><script src="/lib/calculations-editor.js"></script></body>` });
      return route.fulfill({ contentType:'application/javascript', body:await readFile(path.join(LIB, path.basename(url.pathname)), 'utf8') });
    });
    await page.goto('http://editor.test/');
    await page.evaluate(() => window.FirstMateCalculationsEditor.open({ orgId:'org_x', launch:{ topic:'roof_type_variants', tab:'workflow', context:'We are setting up roof-type variants.' } }));
    await page.waitForSelector('[data-mcw]');
    assert.deepEqual(await page.$$eval('[data-mce-tab]', (tabs) => tabs.map((tab) => [tab.dataset.mceTab, tab.getAttribute('aria-selected')])), [['lists', 'false'], ['workflow', 'true']], 'opened on the launch tab');
    assert.deepEqual(await page.evaluate(() => window.__posts), [{ focus:'materials', launch:{ topic:'roof_type_variants', tab:'workflow', context:'We are setting up roof-type variants.' } }], 'the launch reaches the conversation route');
    assert.match(await page.textContent('[data-mcw]'), /No questions yet/, 'off by default');

    await page.click('[data-mcw-add-question]');
    await page.waitForSelector('[data-mcw-question]');
    const workflow = (await page.evaluate(() => window.__saves.at(-1))).workflow;
    assert.deepEqual(workflow.questions.map((question) => [question.key, question.default, question.options.map((option) => option.value)]), [['roof_type', 'shingles', ['shingles', 'metal', 'shake', 'tile']]]);

    // Shingles: every answer but shake, said in plain words.
    await page.click('[data-mcw-cat="Shingles"] [data-mcw-chip="shake"]');
    await page.waitForFunction(() => window.__saves.length >= 2);
    await page.fill('[data-mcw-cat="Shingles"] [data-mcw-field="applies_when"]', 'Not shake roofs.');
    await page.press('[data-mcw-cat="Shingles"] [data-mcw-field="applies_when"]', 'Tab');
    await page.waitForFunction(() => window.__saves.length >= 3);
    assert.deepEqual((await page.evaluate(() => window.__saves.at(-1))).groups, [{ name:'Shingles', applies_when:'Not shake roofs.', when:[{ question:'roof_type', in:['shingles', 'metal', 'tile'] }] }]);
    // Removing an answer a tag names keeps the tag valid.
    await page.click('[data-mcw-option="3"] [data-mcw-remove-option]');
    await page.waitForFunction(() => window.__saves.length >= 4);
    assert.deepEqual((await page.evaluate(() => window.__saves.at(-1))).groups[0].when, [{ question:'roof_type', in:['shingles', 'metal'] }]);

    // The agent brings up the categories it means: the materials tab, the category open and marked, with its tag.
    await page.evaluate(() => window.__surface.onReply({ role:'assistant', data:{ renders:[{ type:'material_calculations_view', tab:'materials', groups:['shingles'] }] } }));
    await page.waitForSelector('.mce-cat.is-brought-up');
    assert.equal(await page.$eval('[data-mce-tab][aria-selected="true"]', (tab) => tab.dataset.mceTab), 'lists');
    assert.equal(await page.$eval('.mce-cat.is-brought-up', (section) => section.dataset.mceCat), 'materials:Shingles');
    assert.match(await page.textContent('[data-mce-cat="materials:Shingles"] [data-mce-cat-tag]'), /Not shake roofs\. · What kind of roof is this: Shingles, Metal/);
    assert.equal(await page.$('[data-mce-cat="materials:Dry-in"] [data-mce-cat-tag]'), null, 'an untagged category says nothing');
    await page.evaluate(() => window.__surface.onReply({ role:'assistant', data:{ renders:[{ type:'material_calculations_view', tab:'workflow' }] } }));
    assert.equal(await page.$eval('[data-mce-tab][aria-selected="true"]', (tab) => tab.dataset.mceTab), 'workflow');

    // Removing the only question removes the tags that depended on it, and the workflow.
    await page.click('[data-mcw-remove-question]');
    await page.waitForFunction(() => window.__saves.length >= 5);
    const last = await page.evaluate(() => window.__saves.at(-1));
    assert.equal(last.workflow, undefined);
    assert.deepEqual(last.groups, [{ name:'Shingles', applies_when:'Not shake roofs.', when:[] }], 'the plain words stay; the condition goes');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
