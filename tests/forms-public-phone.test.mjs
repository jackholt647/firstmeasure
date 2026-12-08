// GP-632: website forms lay out a phone number as it is typed and check it before sending
// (libraries/flows/blocks/public.js, FirstMatePublicBlocks.formatPhone / phoneValid / validate).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/libraries/flows/blocks/public.js', import.meta.url), 'utf8');
const window = {};
vm.runInNewContext(source, { window, document: {} });
const Blocks = window.FirstMatePublicBlocks;

test('a North American number is laid out as it is typed', () => {
  const steps = ['3', '30', '303', '3035', '303555', '3035550', '3035550142'].map(Blocks.formatPhone);
  assert.deepEqual(steps, ['3', '30', '303', '(303) 5', '(303) 555', '(303) 555-0', '(303) 555-0142']);
  assert.equal(Blocks.formatPhone('13035550142'), '1 (303) 555-0142');
  assert.equal(Blocks.formatPhone('303.555.0142'), '(303) 555-0142');
});

test('another country\'s number keeps what was typed', () => {
  assert.equal(Blocks.formatPhone('+44 20 7946 0958'), '+44 20 7946 0958');
  assert.equal(Blocks.formatPhone('020 7946 0958'), '020 7946 0958');
});

test('a phone number needs ten digits, or 7 to 15 written with + or 0', () => {
  for (const good of ['(303) 555-0142', '1 (303) 555-0142', '303-555-0142 ext 4', '+44 20 7946 0958', '0207946095']) assert.equal(Blocks.phoneValid(good), true, good);
  for (const bad of ['555-0142', '(303) 555-01425', 'call me', '+12']) assert.equal(Blocks.phoneValid(bad), false, bad);
});

test('the contact block says what is wrong with the phone number, and a blank address asks for it', () => {
  const contact = { id: 'c', kind: 'contact_details', key: 'contact', fields: { name: { enabled: true, required: true }, phone: { enabled: true, required: true } } };
  assert.match(Blocks.validate(contact, { name: 'Jo', phone: '555-0142' }), /valid phone number/);
  assert.equal(Blocks.validate(contact, { name: 'Jo', phone: '(303) 555-0142' }), '');
  assert.equal(Blocks.validate({ id: 'a', kind: 'ask', input: 'address', key: 'address', required: true }, ''), 'Enter the address.');
});
