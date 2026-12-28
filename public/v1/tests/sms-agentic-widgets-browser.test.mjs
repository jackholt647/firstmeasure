// The agentic SMS setup's widgets (GP-676, libraries/flows/agentic-sms-widgets.js) in a browser, with the platform stood
// in for: each piece is drawn and saved as plain answers, the tax ID goes only to the registration and never into the
// conversation, a number is looked up and reserved, and submitting runs only once the business has agreed.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright-core';

const source = await readFile(new URL('../../libraries/flows/agentic-sms-widgets.js', import.meta.url), 'utf8');
// What the server says goes to the carriers (messaging/registration_agreement.ts), as it stands for a business that also sends offers.
const AGREEMENT = JSON.parse(await readFile(new URL('./fixtures/sms-agreement.json', import.meta.url), 'utf8'));
const shared = await readFile(new URL('../../libraries/flows/sms-agreement.js', import.meta.url), 'utf8');
const SHOTS = process.env.SMS_WIDGET_SHOTS || '';
const status = () => ({
  on:true, simulated:true, state:'draft', registration_id:'reg_1',
  pieces:[['business', 'Your business'], ['brand', 'Name and website'], ['contact', 'Contact'], ['address', 'Address'], ['program', 'What you text about'], ['consent', 'How customers agree'], ['number', 'Your number'], ['review', 'Review and submit']].map(([id, label]) => ({ id, label, state:['number', 'business'].includes(id) ? 'missing' : 'done', missing:id === 'number' ? ['a number'] : id === 'business' ? ['the tax ID (EIN)'] : [] })), next:'business',
  values:{ business_type:'company', legal_name:'Ortiz Roofing LLC', tax_id_last4:'', stock_symbol:'', stock_exchange:'', investor_email:'', brand_name:'Ortiz Roofing', industry:'CONSTRUCTION', website:'https://www.ortizroofing.com', policy_pages:'firstmate', privacy_url:'https://dev.1m8.ai/p/1', terms_url:'https://dev.1m8.ai/t/1', first_name:'Dana', last_name:'Ortiz', email:'dana@ortizroofing.com', phone:'+15125550142', mobile_phone:'', street:'1024 Cedar Ridge Dr', address2:'', city:'Austin', state:'TX', postal_code:'78704', purposes:['conversations', 'updates'], opt_in_methods:['in_person'], opt_in_url:'', keyword_url:'', description:'Texts with customers about their jobs.', message_flow:'Customers agree in person.', disclosure:'Can we text you about your project? Message and data rates may apply. Reply STOP to opt out.', samples:['Ortiz Roofing: your crew arrives at 8 AM tomorrow. Reply STOP to opt out.', 'Ortiz Roofing: your estimate is ready. Reply STOP to opt out.'], standard_wording:true },
  from_company:[], number:{ primary:null, additional:[], can_add:false },
  plan:{ current:null, plans:[{ id:'p1', name:'Texting', description:'For a small team.', highlights:['1,000 texts'], price:'$29.00', cents:2900 }, { id:'p2', name:'Texting Plus', description:'For a busy office.', highlights:['5,000 texts', 'Extra numbers'], price:'$79.00', cents:7900 }], can_manage:true, card_on_file:false },
  review:{ steps:[{ id:'business', label:'Business check', state:'todo' }, { id:'carriers', label:'Carrier review', state:'todo' }, { id:'number', label:'Number ready to text', state:'todo' }], trouble:null, submitted_at:'', code:{ needed:false } },
  agreement:structuredClone(AGREEMENT)
});

async function page(browser, width = 900, height = 900){
  const view = await browser.newPage({ viewport:{ width, height } });
  view.setDefaultTimeout(6000);
  const errors = []; view.on('pageerror', (error) => errors.push(String(error)));
  await view.route('**/*', (route) => route.request().url() === 'http://app.test/' ? route.fulfill({ contentType:'text/html', body:'<!doctype html><html style="--primary:#1570ef;--primary-rgb:21,112,239"><body style="margin:0;padding:16px;font-family:system-ui"><div id="w"></div></body></html>' }) : route.fulfill({ status:404, body:'' }));
  await view.goto('http://app.test/');
  await view.evaluate((initial) => {
    window.setup = initial; window.calls = []; window.said = []; window.opened = [];
    const done = (id) => { const piece = window.setup.pieces.find((entry) => entry.id === id); piece.state = 'done'; piece.missing = []; };
    window.PlatformAPI = {
      baseUrl:() => 'http://app.test/v1/platform',
      publication:{ invoke:async (_org, action, _target, input) => {
        if (action !== 'comms.sms_setup.status') window.calls.push([action, input]);
        if (action === 'comms.sms_setup.save') { for (const [name, value] of Object.entries(input)) if (name in window.setup.values) window.setup.values[name] = value; }
        return { value:structuredClone(window.setup) };
      } },
      request:async (url, options = {}) => {
        const path = new URL(url).pathname.split('/compliance-profiles/reg_1')[1];
        if (!path.startsWith('/available')) window.calls.push([`${options.method} ${path}`, options.body]);
        if (path === '/available-numbers') return { numbers:[{ phone_number:'+15125550100', locality:'Austin', region:'TX' }, { phone_number:'+15125550101', locality:'Round Rock', region:'TX' }] };
        if (options.body?.brand?.ein) { window.setup.values.tax_id_last4 = options.body.brand.ein.slice(-4); done('business'); }
        if (path === '/select-number') { window.setup.number.primary = { number:options.body.phone_number, display:'', place:'Austin, TX', reserved:true }; done('number'); }
        if (path === '/agreement') { if (options.body.hash !== window.setup.agreement.hash) throw new Error('The registration changed since this page showed it.'); window.setup.agreement.agreed = { user_id:'user_1', agreed_at:'2026-12-28T10:00:00Z' }; }
        if (path === '/submit-brand') window.setup.review.steps[0].state = 'done';
        if (path === '/submit-campaign') { window.setup.state = 'submitted'; window.setup.review.steps[1].state = 'pending'; window.setup.review.submitted_at = '2026-12-18T10:00:00Z'; }
        return { ok:true, profile:{ brand_status:'VERIFIED' } };
      }
    };
    window.show = (section, render = null) => {
      window.handle?.destroy?.(); const host = document.createElement('div'); document.getElementById('w').replaceChildren(host);
      window.handle = window.FirstMateAgenticSmsWidgets.sources.sms.mount(host, { orgId:'org_1', widget:{ id:`sms_${section}`, config:{ section } }, render, say:(message) => window.said.push(message), open:(id) => window.opened.push(id) });
    };
  }, status());
  await view.addScriptTag({ content:shared }); await view.addScriptTag({ content:source });
  const shot = async (name) => { if (!SHOTS) return; await mkdir(SHOTS, { recursive:true }); await view.waitForTimeout(150); await view.screenshot({ path:`${SHOTS}/${name}-${width}.png`, fullPage:true }); };
  return { view, errors, shot };
}
const show = async (view, section, render = null) => { await view.evaluate(([name, value]) => window.show(name, value), [section, render]); await view.waitForSelector('.fmasms[data-section]'); };

test('the agentic SMS setup widgets: answers, the tax ID, a number, and submitting only once agreed (GP-676)', async () => {
  const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined });
  try {
    const { view, errors, shot } = await page(browser);
    await show(view, 'business'); await shot('business');
    // Nothing is saved without the tax ID, and a wrong one says so and keeps what was typed.
    await view.fill('[data-f=ein]', '12-34');
    await view.click('[data-do=save]');
    await view.waitForFunction(() => /9 digits/.test(document.querySelector('.fmasms-error').textContent));
    assert.equal(await view.inputValue('[data-f=ein]'), '12-34');
    await view.fill('[data-f=ein]', '12-3456789');
    await view.click('[data-do=save]');
    await view.waitForFunction(() => window.said.length === 1);
    let calls = await view.evaluate(() => window.calls);
    assert.deepEqual(calls.at(-1), ['PATCH ', { brand:{ ein:'123456789' } }]);
    assert.ok(!JSON.stringify([calls.filter(([name]) => name.startsWith('comms.')), await view.evaluate(() => window.said)]).includes('3456789'), 'the tax ID is never said nor sent through the action the agent has');
    assert.equal(await view.inputValue('[data-f=ein]'), '');
    assert.match(await view.getAttribute('[data-f=ein]', 'placeholder'), /6789/);
    // One person has no legal name or tax ID to give: the kind is one tap.
    await show(view, 'kind'); await shot('kind');
    await view.click('[data-value=sole_proprietor]');
    await view.waitForFunction(() => window.said.length === 2);
    await show(view, 'business');
    assert.equal(await view.locator('[data-f=ein]').count(), 0);
    await view.evaluate(() => { window.setup.values.business_type = 'company'; });

    for (const section of ['brand', 'contact', 'address', 'program', 'consent', 'wording']) { await show(view, section); await shot(section); }
    await show(view, 'consent');
    await view.click('[data-value=website_form]');
    await view.click('[data-do=save]');
    await view.waitForFunction(() => /page with your form/.test(document.querySelector('.fmasms-error').textContent));
    await view.fill('[data-f=opt_in_url]', 'https://www.ortizroofing.com/contact');
    await view.click('[data-do=save]');
    await view.waitForFunction(() => window.said.length === 3);
    calls = await view.evaluate(() => window.calls);
    assert.deepEqual(calls.at(-1), ['comms.sms_setup.save', { opt_in_methods:['in_person', 'website_form'], opt_in_url:'https://www.ortizroofing.com/contact' }]);

    // What is being typed stays when the agent saves something else, and shows what the agent changed.
    await show(view, 'address');
    await view.fill('[data-f=street]', '99 New St');
    await view.evaluate(() => { window.setup.values.city = 'Dallas'; window.handle.refresh({ set:{ changed:true } }); });
    await view.waitForFunction(() => document.querySelector('[data-f=city]').value === 'Dallas');
    assert.equal(await view.inputValue('[data-f=street]'), '99 New St');

    // Submitting waits for what is missing; numbers start from their own area code.
    await show(view, 'review');
    assert.equal(await view.locator('[data-do=submit]').count(), 0);
    await show(view, 'number');
    await view.waitForSelector('[data-number]');
    assert.equal(await view.inputValue('[data-f=area_code]'), '512');
    await view.click('[data-number="+15125550100"]'); await shot('number');
    await view.click('[data-do=reserve]');
    await view.waitForFunction(() => window.said.length === 4);
    assert.match(await view.evaluate(() => window.said.at(-1)), /\(512\) 555-0100/);
    await shot('number-have');
    await show(view, 'plan'); await shot('plan');
    assert.equal(await view.locator('[data-plan]').count(), 2);

    await show(view, 'review'); await shot('review');
    assert.ok(await view.isDisabled('[data-do=submit]'));
    // GP-747: every word that goes to the carriers is on the page above the one checkbox that agrees to it.
    const listed = await view.innerText('[data-sms-agreement]');
    for (const item of AGREEMENT.items.filter((entry) => entry.kind !== 'link')) assert.ok(listed.includes(item.text), `${item.id} is shown`);
    assert.equal(await view.locator('[data-section=review] a[target=_blank]').count(), 2);
    assert.equal(await view.locator('[data-section=review] input[type=checkbox]').count(), 1);
    await view.check('[data-agree]');
    // Something changed after the box was ticked (the agent saved it, or another window): it is read and ticked again.
    await view.evaluate(() => { window.setup.agreement.hash = 'changed'; });
    await view.click('[data-do=submit]');
    await view.waitForFunction(() => /changed/.test(document.querySelector('.fmasms-error')?.textContent || ''));
    assert.equal(await view.isChecked('[data-agree]'), false);
    assert.equal((await view.evaluate(() => window.calls)).some(([name]) => /submit/.test(name)), false, 'nothing went out');
    await view.check('[data-agree]');
    await view.evaluate(() => { window.calls = []; });
    await view.click('[data-do=submit]');
    await view.waitForFunction(() => window.opened.includes('sms_status'));
    assert.deepEqual((await view.evaluate(() => window.calls)).map(([name]) => name), ['POST /agreement', 'PATCH ', 'POST /submit-brand', 'POST /refresh-status', 'POST /submit-campaign', 'comms.setup.start']);
    await show(view, 'status'); await shot('status');
    assert.equal(await view.locator('[data-state=pending]').count(), 1);
    await show(view, 'contact');
    assert.equal(await view.locator('[data-do=save]').count(), 0, 'with the carriers nothing is changed');

    // Turned down for good: a new registration is agreed to again, with its fee, before it is sent.
    await view.evaluate(() => { window.setup.state = 'attention'; window.setup.review.steps[1].state = 'attention'; window.setup.review.trouble = { kind:'replace' }; });
    await show(view, 'status'); await shot('status-replace');
    assert.ok(await view.isDisabled('[data-do=replace]'));
    assert.match(await view.innerText('.fmsa-agree'), /fee for a new registration/);
    // Turned down: one thing to do, said.
    await view.evaluate(() => { window.setup.state = 'attention'; window.setup.review.steps[1].state = 'attention'; window.setup.review.trouble = { kind:'appeal' }; });
    await show(view, 'status'); await shot('status-appeal');
    await view.click('[data-do=appeal]');
    await view.waitForFunction(() => /what you corrected/i.test(document.querySelector('.fmasms-error').textContent));
    await view.fill('[data-f=reason]', 'We added the privacy policy to our website footer.');
    await view.click('[data-do=appeal]');
    await view.waitForFunction(() => window.calls.at(-1)[0] === 'POST /appeal-campaign');
    await view.evaluate(() => { window.setup.state = 'submitted'; window.setup.review.trouble = null; window.setup.review.code = { needed:true, requested:true, phone:'+15125550199' }; });
    await show(view, 'code'); await shot('code');
    // With the carriers, the code is still the person's to type.
    await view.fill('[data-f=otp]', '482913');
    await view.click('[data-do=verify]');
    await view.waitForFunction(() => window.said.length === 7);
    assert.deepEqual((await view.evaluate(() => window.calls)).find(([name]) => name === 'POST /sole-proprietor/otp/verify')[1], { otp_pin:'482913' });
    assert.deepEqual(errors, []);
    await view.close();

    // A phone: nothing wider than the screen.
    const phone = await page(browser, 390, 800);
    for (const section of ['kind', 'business', 'brand', 'contact', 'address', 'program', 'consent', 'wording', 'number', 'plan', 'review', 'status']) {
      // Ready to submit: everything that goes to the carriers is on the page.
      if (section === 'review') await phone.view.evaluate(() => { for (const piece of window.setup.pieces) { piece.state = 'done'; piece.missing = []; } });
      await show(phone.view, section); await phone.shot(section);
      assert.ok(await phone.view.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${section} fits a phone`);
    }
    assert.deepEqual(phone.errors, []);
  } finally { await browser.close(); }
});
