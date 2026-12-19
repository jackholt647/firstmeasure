import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import vm from 'node:vm';
import { chromium } from 'playwright-core';

/* GP-679: the shared schedule header is one line at every width, and what a person may show or hide is one menu,
 * however many departments and schedule layers there are. */
const library = await readFile(new URL('../../libraries/platform-schedule-view/schedule-header.js', import.meta.url), 'utf8');
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); });
after(() => browser?.close());

async function open({ zoom = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1700, height: 600 } });
  await page.setContent('<style>body{margin:0;font-family:Arial}</style><main></main>');
  await page.addScriptTag({ content: library });
  await page.evaluate((zoom) => {
    const Header = window.PlatformScheduleHeader;
    const hidden = new Set();
    const item = (id, note) => ({ label: id, note, on: !hidden.has(id), attrs: `data-item="${id}"` });
    const draw = () => {
      document.querySelector('main').innerHTML = Header.html({
        title: 'Dec 20 - Dec 26, 2026', nav: { prev: '', today: '', next: '' },
        headingHtml: zoom ? Header.zoomHtml({ value: 50, label: 'Zoom', fit: { label: 'Fit' } }) : '',
        extraHtml: zoom ? Header.menuHtml({ key: 'options', label: 'Options', summary: 'By project', icon: 'fa-bars', body: `<div class="psh-when-narrow">${Header.zoomHtml({ value: 50, label: 'Zoom' })}</div>` }) : '',
        views: [['Day', 'D'], ['4 Day', '4D'], ['Week', 'W'], ['Month', 'M']].map(([label, short]) => ({ label, short })),
        surfaces: ['Calendar', 'Routing', 'Timeline'].map((label) => ({ label, icon: 'fa-calendar' })),
        filters: { key: 'show', label: 'Show', title: 'Schedules to show', sections: [{ title: 'Departments', items: [item('Sales'), item('Production')] }, { items: [item('Sales actions', 'Planned for leads'), item('Marketing')] }] },
        newEvent: {}, column: { open: true, count: 4 }, settings: { label: 'Settings' }
      });
      document.querySelectorAll('[data-item]').forEach((button) => { button.onclick = () => { const id = button.dataset.item; if (!hidden.delete(id)) hidden.add(id); draw(); }; });
    };
    draw();
  }, zoom);
  return page;
}

for (const zoom of [false, true]) test(`one line at every width${zoom ? ', with the Timeline\'s zoom beside the title' : ''}`, async () => {
  const page = await open({ zoom });
  for (let width = 1700; width >= 500; width -= 50) {
    await page.setViewportSize({ width, height: 600 });
    const size = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      return { height: box('.psh').height, over: box('.psh-tools').right - box('.psh').right, overlap: box('.psh-heading').right - box('.psh-tools').left, title: document.querySelector('.psh-title').clientWidth };
    });
    assert.equal(size.height, 56, `height at ${width}`);
    assert.ok(size.over <= 0 && size.overlap <= 0, `fits at ${width}: ${JSON.stringify(size)}`);
    if (width >= 750) assert.ok(size.title >= 60, `the title can be read at ${width}: ${size.title}`);
  }
  await page.close();
});

test('departments and layers are rows of one menu that stays open and counts what is shown', async () => {
  const page = await open();
  assert.equal(await page.locator('.psh-tools [data-item]:visible').count(), 0);
  const summary = page.locator('[data-psh-menu="show"]>summary');
  assert.equal((await summary.innerText()).trim(), 'Show');
  await summary.click();
  assert.equal(await page.locator('.psh-pop [data-item]:visible').count(), 4);
  await page.locator('[data-item="Marketing"]').click();
  assert.equal((await summary.innerText()).trim(), 'Show · 3/4');
  assert.equal(await page.locator('[data-item="Marketing"]').getAttribute('aria-checked'), 'false');
  assert.ok(await page.locator('[data-item="Sales"]').isVisible());
  await page.close();
});

test('only what the organization uses is offered: its own active departments, and a layer with an event on the schedule', async () => {
  const source = (await readFile(new URL('../../libraries/apps/scheduling/app.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const take = (name) => source.match(new RegExp(`\\n  function ${name}\\([^)]*\\)\\{(?:[^\\n]*\\}(?=\\n)|[\\s\\S]*?\\n  \\})`))[0];
  const scope = vm.createContext({ clean: (value) => String(value ?? '').trim(), escapeHtml: String });
  vm.runInContext(`var crewMode=false, schedulingConfig=null, allEvents=[], floatingEvents=[], showSalesSchedule=false, showProductionSchedule=true, showOtherSchedule=true;
    var hiddenAppointmentDepartments=new Set(), hiddenScheduleLayers=new Set(), scheduleLayerList=[{id:'sales',title:'Sales actions'},{id:'marketing',title:'Marketing'}];
    var eventDepartments=(event)=>event.department_ids||[];
    ${['schedulingDepartments', 'departmentFiltersOffered', 'noDepartmentFilterOffered', 'departmentVisible', 'departmentFilterItems', 'scheduleLayerToggles'].map(take).join('')}`, scope);
  const rows = () => vm.runInContext('JSON.stringify([departmentFilterItems().map((item)=>item.label),scheduleLayerToggles().map((item)=>item.label)])', scope);
  assert.equal(rows(), '[[],[]]');
  vm.runInContext("schedulingConfig={appointment_catalog:{departments:[{id:'sales',label:'Sales',status:'archived'},{id:'service',label:'Service',status:'active'}]}}; floatingEvents=[{schedule_layer:'marketing',department_ids:['service']}]", scope);
  assert.equal(rows(), '[["Service"],["Marketing"]]');
  // A department nobody can switch back on never hides its events.
  assert.equal(vm.runInContext("departmentVisible('sales')", scope), true);
});
