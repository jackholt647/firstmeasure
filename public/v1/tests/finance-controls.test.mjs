import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { publishedActionPermission, publishedDataPermission } from '../platform/publication/permission-bundles.ts';

// Everything a person can do in Financials the assistant can do as well: each control names a published operation.
const libraries = new URL('../../libraries/', import.meta.url);
const published = { has:(id) => (publishedActionPermission(id) ?? publishedDataPermission(id)) !== undefined };

test('each control of Financials names operations that are published', async () => {
  const source = await readFile(new URL('apps/finance/core.js', libraries), 'utf8');
  const block = source.slice(source.indexOf('const ACTIONS = {'), source.indexOf('const flagHolds'));
  const lines = [...block.matchAll(/'([\w.]+)':\{ all:\[[^\]]*\](?:, operation:(\[[^\]]*\]|'[^']*'))? \}/g)];
  assert.ok(lines.length > 25);
  const ids = lines.map(([, id]) => id);
  assert.deepEqual(ids.filter((id, at) => ids.indexOf(id) !== at), [], 'each control is declared once');
  for (const [, id, operation = ''] of lines) for (const [, name] of operation.matchAll(/'([^']+)'/g)) assert.ok(published.has(name), `${id}: ${name} is not published`);
  // Typing a card, paying someone back and saving a file are a person's.
  assert.deepEqual(lines.filter((line) => !line[2]).map(([, id]) => id).sort(), ['record.charge', 'record.download', 'record.reimburse_approve', 'record.reimburse_ask', 'record.reimburse_decline', 'record.reimburse_paid']);
});

test('the widgets of Financials offer published actions only', async () => {
  const catalog = JSON.parse(await readFile(new URL('platform-widgets/catalog.json', libraries), 'utf8')), found = [];
  const walk = (value) => { if (!value || typeof value !== 'object') return; if (String(value.id || '').startsWith('financials.') && Array.isArray(value.actions)) found.push(value); Object.values(value).forEach(walk); };
  walk(catalog);
  assert.ok(found.length >= 6);
  for (const widget of found) for (const action of widget.actions) assert.ok(published.has(typeof action === 'string' ? action : action.id), `${widget.id}: ${JSON.stringify(action)}`);
});
