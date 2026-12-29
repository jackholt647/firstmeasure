import test from 'node:test';
import assert from 'node:assert/strict';
import { withWorkflowEditor } from './helpers/workflow-editor-page.mjs';

// A question is edited where it stands (GP-738, GP-746): its words and its answers are typed into the card, touching it
// opens nothing, its controls stay on it while the settings open and close, and what is not words is in the settings:
// required, how it is answered, when it shows (said in words). "More" lists the kinds, by what they are for.
const step = (id, title, items) => ({ id, title, audience: ['internal'], sections: [{ id: `${id}_1`, title: '', items }] });
const pick = (id, label, options) => ({ id, kind: 'select', label, writes: `params.${id}`, options: options.map((name) => ({ value: name.toLowerCase(), label: name })) });
const TWO = { name: 'Test', steps: [step('one', 'One', [pick('pick', 'Your options', ['A', 'B'])]), step('two', 'Two', [pick('roof', 'Your roof', ['Tile', 'Slate'])])] };

test('a workflow field is edited at the field and its controls follow the page', () => withWorkflowEditor({ document: TWO, viewport: { width: 1100, height: 900 } }, async ({ page, definition, line, card, undo }) => {
  const config = async () => (await definition()).steps[0].sections[0].items[0], panel = page.locator('.fme-panel'), field = line('pick');
  const width = () => page.locator('.wfc .fms-card').first().evaluate((node) => node.getBoundingClientRect().width), whole = await width();
  assert.ok(whole >= 560 && whole <= 760, `a card is a comfortable width where there is room (${whole})`);

  await field.locator('.fms-q > b').click();
  assert.equal(await panel.isVisible(), false, 'selecting a field does not open the panel');
  const tools = field.locator('.wfc-tools');
  const place = () => page.evaluate(() => { const row = document.querySelector('.wfc-line[data-picked]'), t = row.querySelector('.wfc-tools').getBoundingClientRect(), f = row.getBoundingClientRect(); return { shown: t.width > 0, inside: t.x >= f.x - 12 && t.right <= f.right + 12, off: Math.abs(t.y - f.y) }; });
  let at = await place(); const off = at.off; assert.ok(at.shown && at.inside && off < 60, `its controls are on it (${JSON.stringify(at)})`);
  for (const opening of [true, false]) {
    if (opening) await tools.locator('[data-do=settings]').click(); else await panel.locator('[data-panel-close]').click();
    for (let i = 0; i < 5; i++) { at = await place(); assert.ok(at.shown && at.inside && Math.abs(at.off - off) < 4, `the controls stay on the field (${JSON.stringify(at)})`); await page.waitForTimeout(40); }
    assert.equal(await panel.isVisible(), opening);
    assert.ok(await page.evaluate(() => document.querySelector('.fms-view').scrollWidth <= document.querySelector('.fms-view').clientWidth), 'the page fits its room');
  }

  // Its words and its answers, typed where they are.
  await field.locator('[data-f=label]').click(); await page.keyboard.press('Control+A'); await page.keyboard.type('Pick a roof');
  await field.locator('[data-add-answer]').click(); await page.keyboard.type('C'); await page.keyboard.press('Enter');
  await field.locator('[data-do=settings]').click();
  const required = panel.locator('input[data-path$=".required"]'); await required.check();
  let now = await config();
  assert.equal(now.label, 'Pick a roof'); assert.equal(now.required, true); assert.deepEqual(now.options.map((option) => option.label), ['A', 'B', 'C']);
  await undo();
  assert.equal(await required.isChecked(), false, 'the open settings show what the undo brought back');
  assert.equal((await config()).required, undefined);

  // When it shows is said in words: which answer, how it compares, with which of its choices.
  const key = panel.locator('[data-when-part=key]');
  assert.equal((await key.locator('option').allTextContents()).some((text) => /pick a roof/i.test(text)), false, 'a field is not asked about itself');
  await key.selectOption({ label: 'Your roof' }); await panel.locator('[data-when-part=value]').selectOption({ label: 'Slate' });
  assert.equal(await panel.locator('textarea.code').count(), 0, 'no formula to read');
  assert.equal((await config()).when.replace(/"/g, "'"), "{{ params.roof == 'slate' }}");
  await panel.locator('[data-when-part=value]').focus(); await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal((await page.evaluate(() => window.ed.selected())).selected_id, 'pick', 'Escape closes the settings and keeps the field selected');
  assert.match((await config()).when, /slate/, 'and what was chosen');

  // What can be added: the everyday ones in a row on the card, every kind in More, a document's own among them.
  const before = await width();
  await card('one').locator('[data-add-more]').click();
  const offered = (await page.locator('.efr-pop button').allInnerTexts()).map((text) => text.trim());
  for (const kind of ['Question', 'Fork', 'Measurements', 'Line items', 'Payment schedule', 'Photos', 'Signature', 'Payment']) assert.ok(offered.includes(kind), `${kind} can be added (${offered.join(', ')})`);
  assert.equal(await width(), before, 'the menu opens over the page');
  await page.locator('.efr-pop button', { hasText: /^Signature$/ }).click();
  const items = (await definition()).steps[0].sections[0].items;
  assert.deepEqual([items.length, items[1].kind], [2, 'signature'], 'and goes after the line being worked on');
  assert.equal(await panel.isVisible(), true, 'a line that is more than words opens with its settings');
}));
