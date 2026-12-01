// The Order Materials window (materials/project.js), GP-244: a supplier with no order email takes one in To and keeps it,
// the attached purchase order opens its tab, the shopping list's Checklists note is a tooltip, and the supplier menu's
// ⋯ opens Operations settings › Suppliers for whoever may change them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/libraries/apps/materials/project.js'), 'utf8');
const body = (name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = source.indexOf('\n  function ', start + 10);
  return source.slice(start, next < 0 ? undefined : next);
};

test('a supplier with no order email takes one in To, saved to the supplier or its location', () => {
  assert.match(body('renderOrderEmail'), /group\.choice\.email \? [^:]+: renderMissingOrderEmail\(group\.choice\.target\)/);
  assert.match(body('renderMissingOrderEmail'), /data-mt-supplier-email=/);
  assert.match(body('renderMissingOrderEmail'), /canManageSuppliers\(\)/);
  const save = body('saveSupplierOrderEmail');
  assert.match(save, /api\.saveLocation\(orgId\(\), target\.supplier\.id, target\.location\.id, \{ name: [^}]*order_email: email, expected_revision: target\.location\.revision \}\)/);
  assert.match(save, /api\.save\(orgId\(\), target\.supplier\.id, \{ name: [^}]*order_email: email, expected_revision: target\.supplier\.revision \}\)/);
  // Enter in the field saves; it must not submit the window's form (which would close the dialog).
  assert.match(source, /\[data-mt-supplier-email\]'\)\.forEach\(\(input\) => input\.addEventListener\('keydown', \(event\) => \{\s*if \(event\.key !== 'Enter'\) return;\s*event\.preventDefault\(\);/);
});

test('the attached purchase order has an edit button that opens the Purchase order tab on that supplier', () => {
  assert.match(body('renderOrderEmail'), /class="mt-email-file-edit" data-mt-edit-po="\$\{escapeHtml\(orderGroupKey\(group\)\)\}"/);
  assert.match(source, /\[data-mt-edit-po\]'\)\.forEach\(\(button\) => button\.addEventListener\('click', \(event\) => \{\s*event\.preventDefault\(\);\s*state\.orderPoKey = button\.dataset\.mtEditPo;\s*state\.orderTab = 'po';/);
});

test('the shopping list says where it is saved in a tooltip, not on the page', () => {
  const panel = body('renderShoppingPanel');
  assert.match(panel, /<span>\$\{escapeHtml\(orderDateLabel\(\)\)\}\$\{savedMark\}<\/span>/);
  assert.match(panel, /mt-shop-note" title="\$\{escapeHtml\(saved\)\}"/);
});

test('a pickup list is titled "Material pickup", not the project address (GP-433)', () => {
  assert.match(body('shoppingListInput'), /title: 'Material pickup',/);
  assert.match(body('renderShoppingPanel'), /cleanText\(shopping\.checklist\?\.title\) \|\| 'Material pickup'/);
  assert.doesNotMatch(source, /Pickup for \$\{place\}/);
});

test('the supplier menu offers Manage suppliers only to whoever may open Operations settings › Suppliers', () => {
  assert.match(body('toggleOrderSupplierMenu'), /const manage = canOpenSupplierSettings\(\) \? [^:]*data-supplier-manage[^:]*: '';/);
  assert.match(body('canOpenSupplierSettings'), /FirstMateMaterialsSettings\?\.sections\?\.\(materialsSettingsOptions\(\)\)\?\.includes\?\.\('suppliers'\)/);
  const open = body('openSupplierSettingsFromOrder');
  assert.match(open, /FirstMateMaterialsSettings\?\.open\?\.\(\{ \.\.\.materialsSettingsOptions\(\), section: 'suppliers'/);
  assert.match(open, /onClose: [^\n]*loadSuppliers\(true\)[^\n]*syncOrderDialog\(true\)/);
});

test('Send stays clickable without email set up and opens the email setup instead of sending (GP-250)', () => {
  // Only "nothing to send" disables Send; missing email is the title, not a disabled reason.
  assert.match(source, /const sendReason = !sendable\.length \?/);
  assert.match(source, /data-mt-send-all title="\$\{escapeHtml\(sendReason \|\| \(!canEmail \? 'Set up email/);
  assert.match(source, /\[data-mt-send-all\]'\)\?\.addEventListener\('click', async \(event\) => \{[^]*?if \(!orderEmailReady\(\)\) \{ event\.preventDefault\(\); void openOrderEmailSetup\(button\); return; \}[^]*?placeOrders\(groups, \{ send: true \}\)/);
  assert.match(source, /data-mt-email-setup title=/);
  assert.match(body('openOrderEmailSetup'), /rerenderOrderDialog\(button\)/);
});

test('a supplier order keeps its purchase order when the email changes: its key is its lists, not who it goes to (GP-251)', () => {
  const orderGroupKey = new Function('cleanText', `${body('orderGroupKey')}; return orderGroupKey;`)((value) => String(value ?? '').trim());
  const lists = [{ id: 'ml_b' }, { id: 'ml_a' }];
  const before = orderGroupKey({ key: 'email:', choice: { target: null, email: '' }, lists });
  assert.equal(orderGroupKey({ key: 'email:orders@supplier.test', choice: { target: null, email: 'orders@supplier.test' }, lists }), before);
  assert.equal(orderGroupKey({ key: 'sup_1:loc_1', choice: { target: { key: 'sup_1:loc_1' } }, lists: [...lists].reverse() }), before);
  assert.notEqual(orderGroupKey({ key: 'email:', lists: [{ id: 'ml_a' }] }), before);
  assert.match(body('purchaseOrderDraft'), /state\.orderPurchaseOrders\[key\]/);
  assert.match(body('orderEmailOptions'), /state\.orderPurchaseOrders\[orderGroupKey\(group\)\]/);
});
