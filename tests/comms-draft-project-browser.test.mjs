// GP-193: a new project is a draft with no id until its first save. Its Comms tab still draws: an empty inbox, never the
// whole company's conversations, and nothing is asked of the server for it. Send saves the draft first, so what is
// written belongs to the project. Once the draft is saved the tab shows the project's own.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { box, conversation, did, inbound, launch, names, openProjectTab, pane, poll, row, rows, send, start } from './helpers/comms-kit-page.mjs';

const conversations = () => [
  conversation('mine', 'sms', { name:'Pat Customer', address:'+12065550100', project_id:'project_saved', messages:[inbound('About this roof', 5)] }),
  conversation('other', 'sms', { name:'Another Customer', address:'+12065550111', project_id:'project_9', messages:[inbound('Someone else entirely', 1)] })
];
const CONTACTS = [{ id:'c1', name:'Pat Customer', email:'pat@example.com', phone:'+12065550100', primary:true }];
let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());

test('a draft project draws an empty inbox, and the project\'s own once it is saved', async () => {
  const { page, server, errors, close } = await openProjectTab(browser, { project:{ title:'' }, conversations:conversations(), contacts:CONTACTS });
  try {
    assert.equal(await page.getByRole('heading', { name:'Comms' }).isVisible(), true);
    assert.equal(await page.getByRole('button', { name:'Send', exact:true }).first().isVisible(), true);
    await poll(page);
    assert.equal(await rows(page).count(), 0, 'not the company\'s conversations');
    assert.deepEqual(server.requests(/^GET (inbox|upcoming|projects)/).map((request) => request.path), [], 'nothing is read for a draft');

    // It gets its id in place.
    await page.evaluate(() => { window.project.id = 'project_saved'; window.tab.setActive(true); });
    await poll(page);
    await row(page, 'Pat Customer').waitFor();
    assert.deepEqual(await names(page), ['Pat Customer']);
    const reads = server.requests(/^GET inbox/).map((request) => request.path);
    assert.ok(reads.length && reads.every((path) => path.includes('project_id=project_saved')), reads.join(' '));
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('Send on a draft saves the project first, and the message is that project\'s', async () => {
  const { page, server, close } = await openProjectTab(browser, { project:{ title:'' }, conversations:conversations(), contacts:CONTACTS });
  try {
    await start(page, 'Text');
    await pane(page).getByRole('textbox', { name:'To' }).fill('206 555 0100');
    await page.keyboard.press('Enter');
    assert.deepEqual(await did(page, 'save-project'), [[]]);
    await box(page).fill('Hello from the draft');
    const held = server.hold(/POST messages/);
    await send(page).click();
    await held.arrived;
    assert.equal(server.requests(/POST messages/)[0].body.project_id, 'project_saved');
    held.release();
  } finally { await close(); }
});
