// GP-233: what kind of contact someone is (contacts/contact-types.js, docs/architecture/contacts.md "Contact types"),
// and the one checkbox filter that shows contacts, emails, texts and calls by kind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { conversation, inbound, names, openProjectTab, withBrowser } from '../../../tests/helpers/comms-kit-page.mjs';

const lib = new URL('../../libraries/', import.meta.url);
const read = (path) => readFile(new URL(path, lib), 'utf8');
// Values made inside the vm context have its prototypes: compare plain copies.
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

async function load(){
  const window = {};
  vm.runInNewContext(await read('apps/contacts/contact-types.js'), { window, globalThis:window, localStorage:{ getItem:() => null, setItem(){}, removeItem(){} } });
  return window.FirstMateContactTypes;
}

test('types: built-ins, the organization\'s own tags, then Other; derived from projects, tags and suppliers', async () => {
  const types = await load();
  const catalog = types.catalog([{ id:'org', label:'Org' }, { id:'customer', label:'Customer' }, { id:'vendor', label:'Vendor' }, { id:'referral_partner', label:'Referral Partner' }, { id:'old', label:'Old', enabled:false }]);
  same(catalog.map((type) => type.id), ['lead', 'customer', 'supplier', 'tag:referral_partner', 'other'], 'customer and vendor tags are the built-in types; org and switched-off tags are not types');
  assert.equal(catalog[3].label, 'Referral Partner');

  const facts = (lifecycle) => types.projectFacts({ lifecycle });
  same(facts({ opportunities:{ open:1 } }), { lead:true, customer:false }, 'an open opportunity is a lead');
  same(facts({ new_lead:true }), { lead:true, customer:false }, 'a new lead is a lead');
  same(facts({ opportunities:{ open:1, won:1 } }), { lead:false, customer:true }, 'a won sale is a customer');
  same(facts({}), { lead:false, customer:true }, 'work that is not a sale is a customer\'s');
  same(facts({ status:'lost', opportunities:{ lost:1 } }), { lead:false, customer:false }, 'a lost sale is neither');

  const suppliers = types.supplierIndex([{ id:'s1', name:'ABC Supply', order_email:'Orders@ABC.example', phone:'', locations:[{ phone:'(303) 555-0199' }] }]);
  assert.equal(suppliers.of('orders@abc.example')?.id, 's1', 'emails match without case');
  assert.equal(suppliers.of('+1 303-555-0199')?.id, 's1', 'a location\'s phone matches in any format');
  assert.equal(suppliers.of('someone@else.example'), null);

  const of = (contact, options) => types.ofContact(contact, options).sort();
  same(of({ tags:[] }, {}), ['other'], 'nothing known is Other');
  same(of({ tags:['org', 'referral_partner'] }, {}), ['tag:referral_partner']);
  same(of({ tags:['vendor'] }, {}), ['supplier'], 'the vendor tag is a supplier');
  same(of({ email:'orders@abc.example' }, { suppliers }), ['supplier'], 'a supplier by its email');
  same(of({ tags:['vip'] }, { projects:[{ lead:true }, { customer:true }] }), ['customer', 'lead', 'tag:vip'], 'a contact is every type it is');
});

test('the filter: counts per type, a type shows unless turned off, the button names what shows', async () => {
  const types = await load();
  const items = [['lead'], ['customer', 'tag:vip'], ['other'], ['customer']];
  const counts = types.counts(items, (item) => item);
  same([...counts], [['lead', 1], ['customer', 2], ['tag:vip', 1], ['other', 1]]);
  const hidden = new Set(['customer']);
  same(items.filter((item) => types.shown(item, hidden)), [['lead'], ['customer', 'tag:vip'], ['other']], 'something of a type still shown stays');
  assert.equal(types.shown(['customer'], new Set()), true, 'nothing off shows everything');
  // The button reads document only for its stylesheet.
  const document = { getElementById:() => ({}), createElement:() => ({}), head:{ append(){} } };
  const window = {};
  vm.runInNewContext(await read('apps/contacts/contact-types.js'), { window, document, globalThis:window, localStorage:{ getItem:() => null } });
  const catalog = window.FirstMateContactTypes.catalog([{ id:'vip', label:'VIP' }]);
  const label = (off) => /<span>([^<]*)<\/span>/.exec(window.FirstMateContactTypes.buttonHtml({ list:'x', types:catalog, counts, hidden:new Set(off) }))[1];
  assert.equal(label([]), 'All');
  assert.equal(label(['supplier']), 'All', 'turning off a type with none changes nothing');
  assert.equal(label(['customer', 'tag:vip', 'other']), 'Leads', 'one type left is named');
  assert.equal(label(['customer']), '3 types');
  assert.equal(label(['lead', 'customer', 'tag:vip', 'other']), 'None');
  assert.match(window.FirstMateContactTypes.buttonHtml({ list:'x', types:catalog, counts, hidden:new Set(['customer']) }), /class="fm-ctf-button on"/, 'the button says when something is off');
});

test('a project\'s Comms tab has the one filter: a type turned off hides its conversations, and stays off', () => withBrowser(async (browser) => {
  const project = { project_id:'project_1' };
  const { page, errors, close } = await openProjectTab(browser, {
    project:{ id:'project_1', lifecycle:{} }, contacts:[{ id:'c1', name:'Pat Customer', email:'pat@example.com', phone:'+12065550100', primary:true }],
    conversations:[
      conversation('c1', 'sms', { ...project, name:'Pat Customer', address:'+12065550100', messages:[inbound('Hello', 20)] }),
      conversation('e1', 'email', { ...project, name:'ABC Supply', address:'orders@abc.example', messages:[inbound('Your order', 10)] })
    ],
    before:() => { window.PlatformAPI = { contacts:{ get:async (_org, id) => ({ contact:{ id, name:'Pat Customer', tags:[] } }) } }; window.MaterialsAPI = { suppliers:{ list:async () => ({ suppliers:[{ id:'s1', name:'ABC Supply', order_email:'orders@abc.example' }] }) } }; }
  });
  try {
    await page.getByRole('button', { name:'Filter' }).click();
    const type = (name) => page.getByRole('menuitemcheckbox', { name:new RegExp(name) });
    await type('Supplier').click();
    await page.waitForFunction(() => document.querySelectorAll('.ck-rows .ck-row').length === 1);
    assert.deepEqual(await names(page), ['Pat Customer']);
    assert.equal(await page.getByRole('button', { name:'Filter' }).getAttribute('aria-pressed'), 'true', 'the button says when something is off');
    assert.deepEqual(await page.evaluate(() => [...FirstMateContactTypes.readHidden('comms-project')]), ['supplier'], 'remembered for the next project');
    await type('Supplier').click();
    await page.waitForFunction(() => document.querySelectorAll('.ck-rows .ck-row').length === 2);
    assert.deepEqual(errors, []);
  } finally { await close(); }
}));

test('My Contacts and the portal use the one filter', async () => {
  const contacts = await read('apps/contacts/app.js');
  assert.equal(/id="ctFilter"|CONTACT_FILTERS|contacts_filter_new_leads/.test(contacts), false, 'Manage view has no Show select');
  assert.match(contacts, /ContactTypes\(\)\.buttonHtml\(\{ list:TYPE_LIST/);
  assert.match(contacts, /_supplier:supplier/, 'suppliers no contact stands for are listed');

  const manifest = await read('apps/firstmate-apps-manifest.js');
  for (const before of ['contacts/app.js', 'comms/workspace.js']) {
    assert.match(manifest, new RegExp(`versionedBundle\\('contacts/contact-types\\.js', '[^']+'\\), versionedBundle\\('${before.replace(/[./]/g, '\\$&')}'`), `the manifest loads contact-types.js before ${before}`);
  }
  const portal = await readFile(new URL('../../portal/index.php', import.meta.url), 'utf8');
  assert.ok(portal.indexOf('apps/contacts/contact-types.js') > 0 && portal.indexOf('apps/contacts/contact-types.js') < portal.indexOf('apps/contacts/app.js'), 'the portal page loads it');
});
