// GP-231: the Order materials window. Its Email / Purchase order / Shopping list tabs sit in the window's header beside
// the X; the email is one To / Subject / Attached header (what it carries are switches in Attached), not a card per
// supplier with its own Copy and Send; the footer is Copy, Mark as ordered, Send, all on the right, and Send and Choose
// supplier carry a Setup tag until email or suppliers are set up.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../../libraries/apps/materials/project.js', import.meta.url), 'utf8');
const between = (from, to) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start > 0 && end > start, `${from} is found`);
  return source.slice(start, end);
};
const dialog = between('  function renderOrderDialog(){', '\n  }\n');
const email = between('  function renderOrderEmail(group){', '\n  }\n');

test('the order tabs are in the window header, before the close button, not in the content', () => {
  const head = dialog.slice(dialog.indexOf('<div class="mt-modal-head mt-order-head">'));
  assert.ok(head.indexOf('${tabBar}') > 0 && head.indexOf('${tabBar}') < head.indexOf('data-mt-close-order'), 'tabs sit before the X');
  assert.doesNotMatch(dialog, /data-mt-order-tabpanel="\$\{tab\}">\$\{tabBar\}/, 'the content no longer starts with the tabs');
});

test('the email footer is Copy, Mark as ordered, Send, and Send has a Setup tag until email is set up', () => {
  const footer = dialog.slice(dialog.indexOf("        : `<button type=\"button\" class=\"mt-btn\" data-mt-copy-order"));
  const copy = footer.indexOf('data-mt-copy-order'), mark = footer.indexOf('${markButton}'), send = footer.indexOf('data-mt-send-all');
  assert.ok(copy >= 0 && copy < mark && mark < send, 'Copy, then Mark as ordered, then Send');
  assert.match(footer, /\$\{canEmail \? '' : '<button type="button" class="mt-setup-pill" data-mt-email-setup/);
  assert.match(dialog, /const canEmail = orderEmailReady\(\);/);
  assert.doesNotMatch(source, /\.mt-order-send \.mt-btn\[data-mt-order-mark\]\{margin-left:auto/, 'Mark as ordered is not pushed away from Send');
  assert.doesNotMatch(source, /\.mt-order-send \.mt-btn\{min-height:40px/, 'footer buttons are the normal height');
});

test('one email header with To, Subject and Attached, collapsible, with switches and no per-supplier Copy or Send', () => {
  for (const label of ['>To<', '>Subject<', '>Attached<']) assert.ok(email.includes(label), `${label} row`);
  assert.match(email, /data-mt-email-collapse/);
  assert.match(source, /orderSwitch\('attach', 'PDF'/);
  assert.match(source, /orderSwitch\('table', 'Table in email'/);
  assert.doesNotMatch(source, /data-mt-send-order=/, 'no Send per supplier');
  assert.doesNotMatch(source, /class="mt-supplier-card/, 'no card per supplier');
});

test('Choose supplier says No supplier with a Setup tag when the organization has none, and opens the supplier setup', () => {
  assert.match(source, /noSuppliers \? 'No supplier' : 'Choose supplier'/);
  assert.match(source, /data-mt-supplier-setup/);
  assert.match(between('  async function openSupplierSetup(button){', '\n  }\n'), /FirstMateSupplierColumns\?\.openSetup/);
});
