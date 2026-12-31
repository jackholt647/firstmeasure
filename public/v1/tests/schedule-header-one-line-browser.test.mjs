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

async function open({ actions = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1700, height: 600 } });
  await page.setContent('<style>body{margin:0;font-family:Arial}</style><main></main>');
  await page.addScriptTag({ content: library });
  await page.evaluate((actions) => {
    const Header = window.PlatformScheduleHeader;
    const hidden = new Set();
    const item = (id, note) => ({ label: id, note, on: !hidden.has(id), attrs: `data-item="${id}"` });
    const draw = () => {
      document.querySelector('main').innerHTML = Header.html({
        title: 'Dec 20 - Dec 26, 2026', nav: { prev: '', today: '', next: '' },
        actions: actions ? [{ id: 'map', label: 'Map', icon: 'fa-map', on: true }, { id: 'route', label: 'Plan route', icon: 'fa-route' }] : [],
        views: [['Day', 'D'], ['4 Day', '4D'], ['Week', 'W'], ['Month', 'M']].map(([label, short]) => ({ label, short, active: label === 'Week' })),
        surfaces: ['Calendar', 'Routing', 'Timeline'].map((label) => ({ label, icon: 'fa-calendar', active: label === 'Calendar' })),
        filters: { key: 'show', label: 'Show', title: 'Schedules to show', sections: [{ title: 'Departments', items: [item('Sales'), item('Production')] }, { items: [item('Sales actions', 'Planned for leads'), item('Marketing')] }] },
        newEvent: {}, column: { open: true, count: 4 }, settings: { label: 'Settings' }
      });
      document.querySelectorAll('[data-item]').forEach((button) => { button.onclick = () => { const id = button.dataset.item; if (!hidden.delete(id)) hidden.add(id); draw(); }; });
    };
    draw();
  }, actions);
  return page;
}

for (const actions of [false, true]) test(`one line at every width${actions ? ', with the open view\'s buttons' : ''}, and nothing is out of reach`, async () => {
  const page = await open({ actions });
  let folded = false, labels = true;
  for (let width = 1700; width >= 500; width -= 50) {
    await page.setViewportSize({ width, height: 600 });
    const size = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect(), seen = (selector) => !!document.querySelector(selector)?.offsetParent;
      return { height: box('.psh').height, over: box('.psh-tools').right - box('.psh').right, overlap: box('.psh-heading').right - box('.psh-tools').left, title: document.querySelector('.psh-title').clientWidth,
        views: seen('.psh-views') && seen('.psh-surfaces'), menu: seen('.psh-viewmenu'), labels: seen('.psh-column-toggle .psh-label'), fresh: seen('.psh-new'), column: seen('.psh-column-toggle'), settings: seen('[aria-label="Settings"]') };
    });
    assert.equal(size.height, 56, `height at ${width}`);
    assert.ok(size.over <= 0 && size.overlap <= 0, `fits at ${width}: ${JSON.stringify(size)}`);
    if (width >= 750) assert.ok(size.title >= 60, `the title can be read at ${width}: ${size.title}`);
    // The ranges and the views are buttons, or one menu, never both and never neither.
    assert.notEqual(size.views, size.menu, `views at ${width}`);
    assert.ok(size.fresh && size.column && size.settings, `every button is there at ${width}`);
    // Narrower only ever folds more: labels first, then the views.
    if (folded) assert.ok(size.menu, `stays folded at ${width}`);
    if (!labels) assert.equal(size.labels, false, `labels stay folded at ${width}`);
    folded = size.menu; labels = size.labels;
  }
  assert.ok(folded && !labels, 'the narrowest header is icons and one menu');
  await page.locator('.psh-viewmenu>summary').click();
  await page.waitForFunction(() => document.querySelector('.psh-viewmenu .psh-pop button').innerText.trim());
  assert.deepEqual(await page.locator('.psh-viewmenu .psh-pop button').evaluateAll((nodes) => nodes.map((node) => `${node.innerText.trim()}:${node.getAttribute('aria-checked')}`)),
    ['Calendar:true', 'Routing:false', 'Timeline:false', 'Day:false', '4 Day:false', 'Week:true', 'Month:false']);
  await page.close();
});

test('departments and layers are rows of one menu that stays open and counts what is shown', async () => {
  const page = await open();
  assert.equal(await page.locator('.psh-tools [data-item]:visible').count(), 0);
  const summary = page.locator('[data-psh-menu="show"]>summary');
  assert.equal((await summary.innerText()).trim(), 'Show');
  await summary.click();
  await page.locator('[data-item="Sales"]').waitFor(); // it opens with movement
  assert.equal(await page.locator('.psh-pop [data-item]:visible').count(), 4);
  await page.locator('[data-item="Marketing"]').click();
  assert.equal((await summary.innerText()).trim(), 'Show · 3/4');
  assert.equal(await page.locator('[data-item="Marketing"]').getAttribute('aria-checked'), 'false');
  assert.ok(await page.locator('[data-item="Sales"]').isVisible());
  await page.close();
});

test('what the organization has is offered: its own active departments with their appointment types, and every layer', async () => {
  const source = (await readFile(new URL('../../libraries/apps/scheduling/app.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const take = (name) => source.match(new RegExp(`\\n  function ${name}\\([^)]*\\)\\{(?:[^\\n]*\\}(?=\\n)|[\\s\\S]*?\\n  \\})`))[0];
  const scope = vm.createContext({ clean: (value) => String(value ?? '').trim(), escapeHtml: String });
  vm.runInContext(`var crewMode=false, schedulingConfig=null, allEvents=[], floatingEvents=[], showSalesSchedule=false, showProductionSchedule=true, showOtherSchedule=true, presets=[];
    var hiddenAppointmentDepartments=new Set(), hiddenScheduleLayers=new Set(), hiddenScheduleTypes=new Set(), scheduleLayerList=[{id:'sales',title:'Sales actions'},{id:'marketing',title:'Marketing',types:[{id:'marketing_post',title:'Post'},{id:'marketing_text',title:'Text blast'}]}];
    var eventDepartments=(event)=>event.department_ids||[], appointmentTypes=()=>presets, appointmentTypeTitle=(preset)=>preset.label, eventTypeId=(event)=>event.type_id||'', isMaterialEvent=(event)=>event.type_id==='material_delivery', isProductionEvent=(event)=>event.type_id==='project_work', isProjectSection=(event)=>event.type_id==='schedule_group';
    var rememberShownSchedules=()=>{}, persistSchedulePreference=()=>{};
    ${['schedulingDepartments', 'departmentFiltersOffered', 'noDepartmentFilterOffered', 'departmentVisible', 'departmentFilterItems', 'scheduleLayerToggles',
      'eventTypeHidden', 'departmentTypes', 'scheduleTypeRows', 'appointmentTypeFilterItems', 'scheduleParentTypeIds', 'scheduleParentOn', 'setDepartmentShown',
      'toggleScheduleParent', 'toggleScheduleType', 'rememberScheduleVisibility', 'eventMatchesMode'].map(take).join('')}`, scope);
  const rows = () => vm.runInContext(`JSON.stringify([...departmentFilterItems(),...appointmentTypeFilterItems(),...scheduleLayerToggles()].map((item)=>[item.label,item.on,...(item.children||[]).map((child)=>child.label+':'+child.on)]))`, scope);
  // GP-690: layers are offered before any of their events is planned, with their types under them.
  assert.equal(rows(), '[["Sales actions",true],["Marketing",true,"Post:true","Text blast:true"]]');
  // An organization with no departments hides appointment types one by one.
  vm.runInContext("presets=[{id:'apt_repair',label:'Repair',configuration:{department_ids:[]}}]", scope);
  assert.equal(JSON.parse(rows())[0].join(), 'Repair,true');
  vm.runInContext(`schedulingConfig={appointment_catalog:{departments:[{id:'sales',label:'Sales',status:'archived'},{id:'service',label:'Service',status:'active'}]}};
    presets=[{id:'apt_repair',label:'Repair',configuration:{department_ids:['service']}},{id:'apt_warranty',label:'Warranty',configuration:{department_ids:['service']}},{id:'apt_walk',label:'Walkthrough',configuration:{department_ids:[]}}]`, scope);
  assert.equal(rows(), '[["Service",true,"Repair:true","Warranty:true"],["No department",true,"Walkthrough:true"],["Sales actions",true],["Marketing",true,"Post:true","Text blast:true"]]');
  // A department nobody can switch back on never hides its events.
  assert.equal(vm.runInContext("departmentVisible('sales')", scope), true);
  const shown = (event) => vm.runInContext(`eventMatchesMode(${JSON.stringify(event)})`, scope);
  const repair = { department_ids: ['service'], appointment_preset_id: 'apt_repair' };
  const warranty = { department_ids: ['service'], appointment_preset_id: 'apt_warranty' };
  const post = { schedule_layer: 'marketing', type_id: 'marketing_post', department_ids: ['service'] };
  // One type off: the department is partly shown, and only that type's events go.
  vm.runInContext("toggleScheduleType('apt_repair','department:service')", scope);
  assert.equal(JSON.parse(rows())[0].join(), 'Service,mixed,Repair:false,Warranty:true');
  assert.deepEqual([shown(repair), shown(warranty)], [false, true]);
  // The partly shown department turns every type back on; again, the whole department goes.
  vm.runInContext("toggleScheduleParent('department:service')", scope);
  assert.equal(JSON.parse(rows())[0].join(), 'Service,true,Repair:true,Warranty:true');
  vm.runInContext("toggleScheduleParent('department:service')", scope);
  assert.equal(JSON.parse(rows())[0].join(), 'Service,false,Repair:false,Warranty:false');
  assert.deepEqual([shown(repair), shown(warranty)], [false, false]);
  // A type of a department that is off brings the department back with only that type.
  vm.runInContext("toggleScheduleType('apt_warranty','department:service')", scope);
  assert.equal(JSON.parse(rows())[0].join(), 'Service,mixed,Repair:false,Warranty:true');
  assert.deepEqual([shown(repair), shown(warranty)], [false, true]);
  // An event that names no appointment type goes with the types of its kind, once all of them are off (GP-775).
  const plain = { department_ids: ['service'], type_id: 'visit' };
  vm.runInContext("presets=presets.map((preset)=>preset.id==='apt_walk'?preset:{...preset,configuration:{...preset.configuration,event_type_id:'visit'}})", scope);
  assert.equal(shown(plain), true);
  vm.runInContext("hiddenScheduleTypes.add('apt_warranty')", scope);
  assert.equal(shown(plain), false);
  vm.runInContext("hiddenScheduleTypes.delete('apt_warranty')", scope);
  // Work in whole days and deliveries name none either: they go with the type booked in days, and the one for deliveries.
  vm.runInContext("var kept=presets; presets=[{id:'install',label:'Installation',configuration:{department_ids:['service'],timing_mode:'days'}},{id:'delivery',label:'Delivery',configuration:{department_ids:['service'],delivery:true}},{id:'fix',label:'Fix',configuration:{department_ids:['service']}}]; hiddenScheduleTypes.add('install')", scope);
  const [work, section, delivery] = ['project_work', 'schedule_group', 'material_delivery'].map((type_id) => ({ department_ids: ['service'], type_id }));
  assert.deepEqual([work, section, delivery].map(shown), [false, false, true]);
  vm.runInContext("hiddenScheduleTypes.delete('install');hiddenScheduleTypes.add('delivery')", scope);
  assert.deepEqual([work, section, delivery].map(shown), [true, true, false]);
  vm.runInContext("hiddenScheduleTypes.delete('delivery');presets=kept", scope);
  // A layer's type is hidden the same way.
  assert.equal(shown(post), true);
  vm.runInContext("toggleScheduleType('marketing_post','layer:marketing')", scope);
  assert.equal(shown(post), false);
  assert.equal(JSON.parse(rows()).at(-1).join(), 'Marketing,mixed,Post:false,Text blast:true');
});

test('a row with types draws them indented under it, and a partly shown row is mixed and not counted as shown', async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 700 } });
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: library });
  await page.evaluate(() => {
    document.querySelector('main').innerHTML = window.PlatformScheduleHeader.html({ title: 'Week', filters: { key: 'show', label: 'Show', title: 'Schedules to show', sections: [
      { title: 'Departments', items: [{ label: 'Service', on: 'mixed', attrs: 'data-row="service"', children: [{ label: 'Repair', on: false, attrs: 'data-row="repair"' }, { label: 'Warranty', on: true, attrs: 'data-row="warranty"' }] }, { label: 'Sales', on: true, attrs: 'data-row="sales"' }] }
    ] } });
  });
  const summary = page.locator('[data-psh-menu="show"]>summary');
  assert.equal((await summary.innerText()).trim(), 'Show · 1/2');
  await summary.click();
  assert.equal(await page.locator('[data-row="service"]').getAttribute('aria-checked'), 'mixed');
  assert.equal(await page.locator('[data-row="repair"]').getAttribute('class'), 'psh-child');
  const left = (selector) => page.locator(selector).locator('.psh-check').evaluate((node) => node.getBoundingClientRect().left);
  assert.ok(await left('[data-row="repair"]') > await left('[data-row="service"]') + 10, 'types are indented under their department');
  assert.deepEqual(await page.locator('.psh-pop [data-row]').evaluateAll((nodes) => nodes.map((node) => node.dataset.row)), ['service', 'repair', 'warranty', 'sales']);
  await page.close();
});

test('a row\'s note is its tooltip, not a line under it, and a long menu runs down to the window\'s bottom', async () => {
  // GP-692: no grey subtitles in the Show menu, and no small box that scrolls while the window has room.
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: library });
  await page.evaluate(() => {
    const items = Array.from({ length: 22 }, (_, index) => ({ label: `Row ${index}`, on: true, attrs: `data-row="${index}"` }));
    items[0] = { ...items[0], note: 'Texts and emails planned for contacts.', title: 'Hide Row 0' };
    items[1] = { ...items[1], title: 'Hide Row 1' };
    document.querySelector('main').innerHTML = window.PlatformScheduleHeader.html({ title: 'Week', filters: { key: 'show', label: 'Show', title: 'Schedules to show', sections: [{ title: 'Layers', items }] } });
  });
  await page.locator('[data-psh-menu="show"]>summary').click();
  assert.equal(await page.locator('[data-row="0"]').getAttribute('title'), 'Texts and emails planned for contacts.');
  assert.equal(await page.locator('[data-row="1"]').getAttribute('title'), 'Hide Row 1');
  assert.equal(await page.locator('.psh-pop small').count(), 0);
  const pop = await page.locator('.psh-pop').evaluate((node) => ({ height: node.getBoundingClientRect().height, scrolls: node.scrollHeight > node.clientHeight + 1 }));
  assert.ok(pop.height > 600, `the menu grows past the old 420px cap (${pop.height}px)`);
  assert.equal(pop.scrolls, false);
  await page.close();
});

test('the open view\'s own options lead the one Show menu and are not counted as hidden schedules', async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 700 } });
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: library });
  await page.evaluate(() => {
    document.querySelector('main').innerHTML = window.PlatformScheduleHeader.html({ title: 'Week', filters: { key: 'show', label: 'Show', title: 'Show', sections: [
      { own: true, items: [{ label: 'Free people', on: false, attrs: 'data-row="free"' }] }, { title: 'Departments', items: [{ label: 'Sales', on: true, attrs: 'data-row="sales"' }] }
    ] } });
  });
  assert.equal(await page.locator('.psh-menu:visible').count(), 1);
  assert.equal((await page.locator('[data-psh-menu="show"]>summary').innerText()).trim(), 'Show');
  assert.deepEqual(await page.locator('.psh-pop [data-row]').evaluateAll((nodes) => nodes.map((node) => node.dataset.row)), ['free', 'sales']);
  await page.close();
});
