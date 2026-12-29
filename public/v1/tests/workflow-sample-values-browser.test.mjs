import test from 'node:test';
import assert from 'node:assert/strict';
import { withWorkflowEditor } from './helpers/workflow-editor-page.mjs';

// The words of a workflow or a call script (GP-746): a value in them is shown by its name and stays a value, "{" offers
// the values that can be used, and Preview reads them out with a sample caller. On a phone the settings panel is a sheet
// from the bottom, and the page stays in reach above it. What the assistant adds comes into view, whole.
const ask = (id, label) => ({ id, kind: 'text', label, writes: `params.${id}` });
const step = (id, title, items) => ({ id, title, audience: ['internal'], sections: [{ id: `${id}_1`, title: '', items }] });
const WORDS = 'Hi, is this {{contact.first_name}}? This is {{user.first_name}}.';
const HELLO = { name: 'Test', steps: [step('hi', 'Hello', [{ id: 'greet', kind: 'say', text: WORDS }, ask('name', 'Name')])] };

test('its values are shown by name and kept, { offers more, and Preview reads them with a sample', async () => {
  for (const mount of [{ call: HELLO }, { document: HELLO }]) await withWorkflowEditor(mount, async ({ page, definition, line, view }) => {
    const stored = async () => (await definition()).steps[0].sections[0].items[0].text, field = line('greet').locator('[data-f=text]');
    assert.match(await field.innerText(), /^Hi, is this first name ?\? This is your (first )?name ?\.$/i);
    assert.doesNotMatch(await page.locator('.wfc').innerText(), /\{\{/, 'nobody is shown a path');
    await field.click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' {');
    await page.locator('.efr-pop button', { hasText: /^First name$/ }).click();
    await page.keyboard.type('Bye!'); await page.keyboard.press('Escape');
    assert.equal((await stored()).replace(/\s+/g, ' '), `${WORDS} {{contact.first_name}} Bye!`, 'what was chosen is a value in the words, and the typing carries on after it');
    assert.match(await field.innerText(), /first name\s*Bye!$/i);
    // Typing on after a "{" leaves it what it is.
    await field.click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' {x'); await page.keyboard.press('Escape');
    assert.match(await stored(), /Bye! \{x$/);
    await view('preview');
    await page.waitForFunction(() => /Hi, is this \S/.test(document.querySelector('.fme-stage').innerText));
    const read = await page.locator('.fme-stage').innerText();
    assert.doesNotMatch(read, /\{\{|first name|contact\./i, `read out with a sample (${read.slice(0, 120)})`);
    assert.match(read, mount.document ? /is this Jordan\? This is Sam/ : /is this [A-Z]\w+\? This is /);
  });
});

test('on a phone the panel is a sheet from the bottom with the page above it', () => withWorkflowEditor({ document: HELLO, viewport: { width: 390, height: 844 }, touch: true }, async ({ page, line }) => {
  await line('name').locator('.wfc-box').tap();
  await line('name').locator('[data-do=settings]').tap();
  const at = await page.locator('.fme-panel').evaluate((panel) => { const r = panel.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
  assert.ok(at.left <= 16 && at.right >= 374, `as wide as the phone (${JSON.stringify(at)})`);
  assert.ok(at.bottom <= 845 && at.bottom > 780, 'at the bottom');
  assert.ok(at.top > 844 * 0.25, 'and the page keeps the top');
}));

test('what the assistant adds on another page is what the editor goes to, and one undo takes it back', () => {
  const nine = (n) => Array.from({ length: 9 }, (_, i) => ask(`q_${n}_${i}`, `Question ${n}.${i}`));
  return withWorkflowEditor({ document: { name: 'Test', steps: [step('one', 'One', nine(1)), step('two', 'Two', nine(2))] }, viewport: { width: 1200, height: 700 } }, async ({ page, undo }) => {
    assert.equal(await page.evaluate(() => window.ed.activeStepId()), 'one');
    await page.evaluate(() => {
      // The same workflow as the server hands it back: its keys in another order, a question more in the middle of page two.
      const flip = (v) => Array.isArray(v) ? v.map(flip) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, flip(v[k])])) : v;
      const next = window.now(); next.steps[1].sections[0].items.splice(6, 0, { id: 'stories', kind: 'text', label: 'How many stories?', writes: 'params.stories' });
      window.ed.setDefinition(flip(next), { source: 'agent' });
    });
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => window.ed.activeStepId()), 'two', 'the page that changed, not one whose keys are in another order');
    const seen = () => page.evaluate(() => { const view = document.querySelector('.fms-view').getBoundingClientRect(), row = document.querySelector('[data-line=stories]')?.getBoundingClientRect(); return row ? row.top >= view.top && row.bottom <= view.bottom : null; });
    assert.equal(await seen(), true, 'the new question is on screen, all of it');
    await undo();
    assert.equal(await seen(), null, 'undone in one');
  });
});
