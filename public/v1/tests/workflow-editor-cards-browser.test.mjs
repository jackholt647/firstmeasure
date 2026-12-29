import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { withWorkflowEditor } from './helpers/workflow-editor-page.mjs';

// One editor for every workflow (GP-746; docs/architecture/flows.md, "One editor"): a document's workflow, a call script
// and a staff workflow are steps as cards, written in where they stand. What is done to one is done the same way to the
// others, each is written back in its own form, and nothing nobody touched is written differently.
// node --experimental-sqlite --import tsx --test tests/workflow-editor-cards-browser.test.mjs

const item = (id, kind, rest) => ({ id, kind, ...rest });
const steps = () => [
  { id: 'hello', title: 'Hello', audience: ['internal'], sections: [{ id: 'hello_1', title: '', items: [
    item('greet', 'say', { text: 'Hi, is this {{contact.first_name}}?' }),
    item('need', 'select', { label: 'What do they need?', writes: 'params.need', options: [{ value: 'new_roof', label: 'New roof' }, { value: 'repair', label: 'Repair' }] }),
    item('age', 'number', { label: 'How old is the roof?', writes: 'params.age' })] }] },
  { id: 'book', title: 'Book the visit', audience: ['internal'], sections: [{ id: 'book_1', title: '', items: [item('when', 'date', { label: 'Which day?', writes: 'params.day' })] }] }
];
const DOCUMENT = { name: 'Test', steps: steps() };
const FLOW = { schema_version: 2, name: 'Test', kind: 'workflow', audience: 'staff', start: 'hello', outcomes: [], steps: [
  { id: 'hello', title: 'Hello', next: 'book', blocks: [
    { id: 'greet', kind: 'say', label: '', text: 'Hi, is this {{contact.first_name}}?' },
    { id: 'need', kind: 'choice', key: 'need', label: 'What do they need?', required: false, options: [{ id: 'new_roof', label: 'New roof' }, { id: 'repair', label: 'Repair' }] },
    { id: 'age', kind: 'ask', key: 'age', input: 'number', label: 'How old is the roof?', required: false, placeholder: '', options: [] }] },
  { id: 'book', title: 'Book the visit', next: null, blocks: [{ id: 'when', kind: 'ask', key: 'day', input: 'date', label: 'Which day?', required: false, placeholder: '', options: [] }] }] };
/** Each kind, and how its lines are read back: `lines(definition, step)`. */
const itemsOf = (definition, step) => definition.steps.find((row) => row.id === step).sections.flatMap((section) => section.items);
const KINDS = {
  'a document workflow': { mount: () => ({ document: DOCUMENT }), lines: itemsOf, layout: (definition) => definition.layout, to: (option) => option.to },
  'a call script': { mount: () => ({ call: DOCUMENT }), lines: itemsOf, layout: (definition) => definition.layout, to: (option) => option.to },
  'a staff workflow': { mount: () => ({ flow: FLOW }), lines: (definition, step) => definition.steps.find((row) => row.id === step).blocks, layout: (definition) => definition.style?.params?.layout, to: (option) => option.to }
};

/** What somebody wrote. (A script is also given its icon, colour and outcomes the first time it is written back.) */
const said = ({ name, start, steps: list, layout, style }) => ({ name, start, steps: list, layout, style });

for (const [name, kind] of Object.entries(KINDS)) {
  test(`${name} is written in where it stands, and every change is one step to undo`, () => withWorkflowEditor(kind.mount(), async ({ page, definition: read, card, line, undo, view }) => {
    const definition = async () => said(await read());
    const first = await definition();
    const lines = async (step = 'hello') => kind.lines(await definition(), step);
    /** Undoes one step and says everything is as it was before `was`. */
    const back = async (was, what) => { await page.keyboard.press('Escape'); await undo(); assert.deepEqual(await definition(), was, `${what} is one step to undo`); };

    // Every step is a card, the one being worked on marked; its values are pills with a name.
    assert.deepEqual(await page.locator('.wfc .fms-title').allInnerTexts(), ['Hello', 'Book the visit']);
    assert.match(await line('greet').innerText(), /Hi, is this first name ?\?/i);
    assert.equal(await page.locator('.fme-panel').isVisible(), false, 'no settings until they are asked for');

    // A question from the quick row, named by typing.
    await card('hello').locator('.wfc-add [data-add=ask]').click();
    await page.waitForFunction(() => document.activeElement?.dataset?.f === 'label');
    await page.keyboard.type('How many stories?');
    await page.keyboard.press('Enter');
    let list = await lines();
    assert.equal(list.length, 4); assert.equal(list[3].label, 'How many stories?');
    assert.equal(await page.locator('.fme-panel').isVisible(), false, 'writing a question opens nothing');
    await undo(); assert.equal((await lines())[3]?.label || '', '', 'the words are one step');
    await back(first, 'the question');

    // Words are typed into the page itself; what is there stays a value.
    await line('greet').locator('[data-f=text]').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Great.');
    assert.equal((await lines())[0].text, 'Hi, is this {{contact.first_name}}? Great.');
    await back(first, 'a run of typing');

    // A fork: two answers, one of them to a step made for it.
    await card('hello').locator('.wfc-add [data-add=choice]').click();
    const forkId = await page.locator('.wfc-line[data-picked]').getAttribute('data-line');
    await page.keyboard.press('Escape');
    const added = await definition();
    assert.ok((await lines()).find((entry) => entry.id === forkId), 'the fork is a line of the step');
    while (await line(forkId).locator('.fms-way [data-f]').count() < 2) await line(forkId).locator('[data-add-answer]').click();
    await page.keyboard.press('Escape');
    await line(forkId).locator('[data-target]').first().click();
    await page.locator('.efr-pop button', { hasText: 'A new step' }).click();
    const forked = await definition(), fork = (await lines()).find((entry) => entry.id === forkId), made = forked.steps.find((row) => !['hello', 'book'].includes(row.id));
    assert.ok(made, 'a step was made'); assert.equal(kind.to(fork.options[0]), made.id, 'the answer goes there');
    assert.equal(await card(made.id).count(), 1, 'and it is the card after it');
    assert.notDeepEqual(forked, added);
    while (await page.locator('[data-fme-undo]').isEnabled()) await undo();
    assert.deepEqual(await definition(), first, 'undone to where it began');

    // A line is dragged by its handle, within its step and onto another.
    const drag = async (id, over, below) => { await line(id).hover(); const grip = await line(id).locator('.wfc-grip').boundingBox(), to = await line(over).boundingBox(); await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2); await page.mouse.down(); await page.mouse.move(grip.x + 30, grip.y + 30, { steps: 3 }); await page.mouse.move(to.x + 60, to.y + (below ? to.height - 3 : 3), { steps: 5 }); await page.mouse.up(); };
    await drag('age', 'need', false);
    assert.deepEqual((await lines()).map((entry) => entry.id), ['greet', 'age', 'need']);
    await back(first, 'a drag');
    await line('when').scrollIntoViewIfNeeded();
    await drag('age', 'when', true);
    assert.deepEqual([(await lines()).length, (await lines('book')).map((entry) => entry.id)], [2, ['when', 'age']], 'onto another step');
    await back(first, 'a drag to another step');

    // "Only when" is said in words: which answer, how it compares, with which of its choices.
    await line('age').scrollIntoViewIfNeeded(); await line('age').locator('.wfc-box').click();
    await line('age').locator('[data-do=settings]').click();
    const when = page.locator('.fme-panel [data-when-part=key]');
    assert.equal((await when.locator('option').allTextContents()).some((text) => /How old/.test(text)), false, 'a question is not asked about itself');
    await when.selectOption({ label: 'What do they need?' });
    await page.locator('.fme-panel [data-when-part=value]').selectOption({ label: 'Repair' });
    assert.match(await line('age').locator('.wfc-cond').innerText(), /Only when.*What do they need\?.*Repair/i);
    const aged = (await lines()).find((entry) => entry.id === 'age');
    assert.match(JSON.stringify(aged.when || aged.conditions), /repair/);
    await page.locator('.fme-panel [data-panel-close]').click();
    while (await page.locator('[data-fme-undo]').isEnabled()) await undo();
    assert.deepEqual(await definition(), first);

    // How it is laid out is picked from pictures and kept in the definition.
    await page.locator('[data-fme-layout]').click();
    assert.ok((await page.locator('.wfc-layouts [data-layout-id]').count()) >= 4);
    await page.locator('.wfc-layouts [data-layout-id=long]').click();
    assert.equal(kind.layout(await definition()), 'long');
    await page.locator('.fme-play').waitFor();
    await undo(); assert.deepEqual(await definition(), first, 'the layout is one step to undo');

    // The three views of the one definition.
    await view('map');
    await page.locator('.fmwm-card').first().waitFor();
    assert.equal(await page.locator('.fmwm-card:not([data-node^="outcome:"])').count(), 2, 'a card for every step');
    await view('preview');
    await page.waitForFunction(() => /What do they need\?/.test(document.querySelector('.fme-stage')?.textContent || ''));
    assert.equal(await page.locator('.fme-stage [contenteditable=true]').count(), 0, 'a preview is played, not written in');
    await view('edit');
    await page.locator('.wfc .fms-card').first().waitFor();
    assert.deepEqual(await definition(), first, 'looking changes nothing');
  }));
}

test("all the assistant saves for one request comes into view and is one step to undo", async () => {
  for (const [name, kind] of Object.entries(KINDS)) await withWorkflowEditor(kind.mount(), async ({ page, definition: read, line, undo }) => {
    const definition = async () => said(await read());
    const before = await definition();
    const take = (count) => page.evaluate((count) => {
      const next = window.now(), rows = next.steps[1].sections ? next.steps[1].sections[0].items : next.steps[1].blocks;
      rows.push(next.steps[1].sections ? { id: `gate_${count}`, kind: 'text', label: `Gate code ${count}?`, writes: `params.gate_${count}` } : { id: `gate_${count}`, kind: 'ask', key: `gate_${count}`, input: 'text', label: `Gate code ${count}?`, required: false, placeholder: '', options: [] });
      if (window.ed.setDefinition) window.ed.setDefinition(next, { source: 'agent' }); else window.ed.take(next);
    }, count);
    await page.evaluate(() => { window.FirstMateEditorFrame.turn = () => 'turn_1'; });
    await take(1); await take(2);
    assert.equal(await page.evaluate(() => window.ed.activeStepId ? window.ed.activeStepId() : window.ed.stepId), 'book', `${name}: the step that changed`);
    await page.waitForTimeout(200);
    const at = await page.evaluate(() => { const view = document.querySelector('.fms-view').getBoundingClientRect(), row = document.querySelector('[data-line=gate_2]').getBoundingClientRect(); return row.top >= view.top && row.bottom <= view.bottom; });
    assert.equal(at, true, `${name}: what it added is on screen`);
    await undo();
    assert.deepEqual(await definition(), before, `${name}: one step`);
    assert.equal(await line('gate_1').count(), 0);
  });
});

test('on a phone the cards fill the width, the steps are a list to open, and settings are a sheet from the bottom', async () => {
  for (const kind of Object.values(KINDS)) await withWorkflowEditor({ ...kind.mount(), viewport: { width: 390, height: 780 }, touch: true }, async ({ page, card, line }) => {
    const box = await page.locator('.wfc .fms-card').first().boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.width > 330, `the card is as wide as the phone (${JSON.stringify(box)})`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
    await page.locator('.wfc-steps').tap();
    await page.locator('.wfc-tree[data-open] [data-go=book]').tap();
    await page.waitForFunction(() => /Step 2 of 2/.test(document.querySelector('.wfc-steps').textContent));
    await page.locator('.wfc-steps').tap(); await page.locator('.wfc-tree[data-open] [data-go=hello]').tap();
    await card('hello').locator('[data-line=age] .wfc-box').tap();
    await line('age').locator('[data-do=settings]').tap();
    const panel = await page.locator('.fme-panel').boundingBox();
    assert.ok(panel.x <= 12 && panel.x + panel.width >= 378 && panel.y + panel.height <= 781 && panel.y + panel.height > 740, `a sheet at the bottom (${JSON.stringify(panel)})`);
    assert.ok(panel.y > 780 * .22, 'with the page above it');
  });
});

test('a widget is picked from a list first, and the line that is added is that widget', () => withWorkflowEditor({ document: { ...DOCUMENT, contract: { params: { kept: { type: 'string' } }, outputs: { accepted: { type: 'signature' } } } } }, async ({ page, definition }) => {
  const before = JSON.stringify(await definition());
  await page.locator('[data-state=now] [data-add=widget]').click();
  assert.equal(JSON.stringify(await definition()), before, 'nothing is added until it is said which');
  await page.locator('.wfc-widgets input').fill('contact sum');
  await page.locator('.wfc-widgets').getByRole('button', { name: 'Contact summary' }).first().click();
  const lines = (await definition()).steps[0].sections.flatMap((section) => section.items);
  assert.deepEqual(lines.filter((line) => line.kind === 'widget').map((line) => line.widget), ['contact.summary']);
  assert.equal(await page.locator('.wfc-widgets').count(), 0);
  assert.equal(await page.locator('.fme-panel').isVisible(), false, 'its settings open when they are asked for');
  // Every other kind of line in the menu is added as itself.
  await page.locator('[data-state=now] [data-add-more]').click(); await page.locator('.efr-pop button').filter({ hasText: 'Signature' }).first().click();
  assert.ok((await definition()).steps[0].sections.flatMap((section) => section.items).every((line) => line.kind), 'no line without a kind');
  // And every one of them can be saved: what it writes is declared by the workflow.
  const { workflowDefinitionSchema } = await import('../documents/workflows/schemas.js');
  await page.locator('[data-state=now] [data-add-more]').click();
  const names = (await page.locator('.efr-pop button:not([disabled])').allInnerTexts()).map((name) => name.trim()).filter((name) => !/^(Widget|Picture)$/.test(name)); await page.keyboard.press('Escape');
  for (const name of names) { await page.locator('[data-state=now] [data-add-more]').click(); await page.locator('.efr-pop').getByRole('button', { name, exact: true }).or(page.locator('.efr-pop').getByRole('menuitem', { name, exact: true })).first().click(); }
  const checked = workflowDefinitionSchema.safeParse(await definition());
  assert.equal(checked.success, true, JSON.stringify(checked.error?.issues));
  const outputs = (await definition()).contract.outputs;
  assert.deepEqual([...new Set(Object.values(outputs).map((output) => output.type))].sort(), ['object', 'payment', 'select', 'signature'], 'a payment is one, or it could not be taken');
  await page.locator('[data-state=now] [data-add=widget]').click(); await page.keyboard.press('Escape');
  assert.equal(await page.locator('.wfc-widgets').count(), 0);
}));

test('a definition nobody edited is written back as it was, every shipped workflow included', () => withWorkflowEditor({ document: DOCUMENT }, async ({ page, changes }) => {
  assert.equal(await changes(), 0, 'opening writes nothing');
  const folder = new URL('../config-library/snapshot/document_workflow/', import.meta.url), files = (await readdir(folder)).filter((file) => file.endsWith('.json'));
  const shipped = (await Promise.all(files.map(async (file) => ({ id: file, ...JSON.parse(await readFile(new URL(file, folder), 'utf8')).data })))).filter((entry) => entry.definition?.steps?.length);
  assert.ok(shipped.length > 5, `the shipped workflows are read (${shipped.length})`);
  // Compared as the lines each page is read as (a page may be stored in an older form), whatever order the keys are in.
  const changed = await page.evaluate((list) => {
    const sorted = (value) => JSON.stringify(value, (_key, entry) => entry && typeof entry === 'object' && !Array.isArray(entry) ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]])) : entry);
    const E = window.FMWorkflowEditor, as = (value) => sorted(window.FMWorkflowLines.pages(value));
    return list.filter(({ definition }) => as(E.fromFlow(E.toFlow(definition), definition)) !== as(definition)).map((entry) => entry.id);
  }, shipped);
  assert.deepEqual(changed, []);
}));

test('a preview shows what comes after a question that decides the way, to look at only, until another answer is given', () => {
  const step = (id, title, next = null) => ({ id, title, blocks: [{ id: `say_${id}`, kind: 'say', text: `Words of ${title}` }], next });
  return withWorkflowEditor({ flow: { schema_version: 2, name: 'Forks', kind: 'call', start: 'one', style: { id: 'stage', params: { layout: 'cards' } }, steps: [
    { id: 'one', title: 'Opening', blocks: [{ id: 'talk', kind: 'choice', key: 'talk', label: 'Time to talk?', options: [{ id: 'yes', label: 'Yes', to: 'two' }, { id: 'later', label: 'Later', to: 'four' }] }, { id: 'note', kind: 'ask', key: 'note', label: 'Notes', input: 'text' }], next: 'two' },
    step('two', 'Details', 'three'), step('three', 'Book it'), step('four', 'Call back')] } }, async ({ page }) => {
    await page.getByRole('button', { name: 'Preview' }).or(page.getByRole('tab', { name: 'Preview' })).first().click();
    const cards = () => page.locator('.fme-play .fms-card').evaluateAll((all) => all.map((card) => [card.dataset.card, card.dataset.state, card.hasAttribute('data-maybe'), card.hasAttribute('data-pick')]));
    await page.locator('.fme-play .fms-card[data-maybe]').nth(1).waitFor();
    assert.deepEqual(await cards(), [['one', 'now', false, false], ['two', 'next', true, false], ['three', 'next', true, false]]);
    await page.locator('.fme-play .fms-card[data-card=two]').click();
    assert.equal((await cards())[0][1], 'now', 'a card that is only likely does not take the run along');
    await page.locator('.fme-play').getByText('Later', { exact: true }).click();
    assert.deepEqual((await cards()).map(([id]) => id), ['one'], 'another answer takes them away');
    await page.locator('.fme-play').getByText('Yes', { exact: true }).click();
    assert.deepEqual((await cards()).map(([id]) => id), ['one', 'two', 'three']);
    await page.locator('.fme-play').getByText('Later', { exact: true }).click();
    await page.locator('.fme-play [data-act=next]').click();
    await page.waitForFunction(() => document.querySelector('.fme-play .fms-card[data-state=now]')?.dataset.card === 'four');
    assert.deepEqual((await cards()).map(([id, state]) => [id, state]), [['one', 'done'], ['four', 'now']]);
    // On one long page, too, what is only likely does not look ready to fill in.
    await page.locator('[data-fme-layout]').click(); await page.locator('.wfc-layouts [data-layout-id=long]').click();
    await page.waitForFunction(() => { const card = document.querySelector('.fms[data-layout=long] .fms-card[data-maybe]'); return card && Number(getComputedStyle(card).opacity) < .5; });
  });
});
