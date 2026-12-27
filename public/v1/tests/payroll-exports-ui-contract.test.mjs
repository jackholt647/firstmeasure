import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

const library = (file) => readFile(new URL(`../../libraries/apps/payroll/${file}`, import.meta.url), 'utf8');
const exporter = await library('export.js');
const exportsSource = await readFile(new URL('../payroll/exports.ts', import.meta.url), 'utf8');

test('a pay run\u2019s files are the ones the server offers for it, made from its id', () => {
  assert.match(exporter, /entry\.group === 'pay_run_file'/);
  assert.match(exporter, /\{ type:data\.export, batch_id:batch\.id/);
  assert.match(exporter, /\{ template_id:data\.exportTemplate, batch_id:batch\.id/);
  for (const type of ['pay_run_summary', 'gusto_employees', 'gusto_contractors', 'quickbooks_payroll', 'quickbooks_bills']) assert.match(exportsSource, new RegExp(`type: "${type}"`), type);
  // A pay run has to be drafted before its files exist: they show, off, with a way to draft it.
  assert.match(exporter, /Draft this pay run first/);
  assert.match(exporter, /data-export-draft/);
});

test('reports for dates are in the same list, and every prepared file can be downloaded again', () => {
  assert.match(exporter, /data-report-from/);
  assert.match(exporter, /data-report-through/);
  assert.match(exporter, /entry\.group !== 'pay_run_file' && entry\.scope !== 'payroll_run'/);
  assert.match(exporter, /artifacts\.downloadUrl\(ctx\.orgId, file\.id\)/);
  // Titles show; what a report holds is its tooltip.
  assert.match(exporter, /tip\(clean\(`\$\{file\.description \|\| ''\} \$\{file\.purpose \|\| ''\}`\)\)/);
});

test('the app asks for nothing with window.prompt and says "pay run", never "batch"', async () => {
  const files = (await readdir(new URL('../../libraries/apps/payroll/', import.meta.url))).filter((file) => file.endsWith('.js') && !file.startsWith('journey-map'));
  const source = (await Promise.all(files.map(library))).join('\n');
  assert.doesNotMatch(source, /window\.prompt|[^\w.]prompt\(/);
  const visible = [...source.matchAll(/\bt\('[a-z_0-9]+', '((?:[^'\\]|\\.)*)'/g)].map((match) => match[1]);
  assert.ok(visible.length > 100);
  assert.deepEqual(visible.filter((text) => /\bbatch/i.test(text)), []);
});
