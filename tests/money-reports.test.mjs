// The shared Financials Reports view (GP-625, money/reports.js) used by Financials versions A, B and C (GP-607):
// each report is built from the data the version already loaded, for the chosen dates; every version opens it from
// its one Reports dialog and keeps no Reports dialog of its own. Runs money/reports.js in a stub window.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const plain = (value) => JSON.parse(JSON.stringify(value));

function load(){
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'public/libraries/apps/money/reports.js'), 'utf8'), { window, document: {}, console, Intl, Date });
  return window.FirstMateMoneyReports;
}

const data = {
  summary: {
    project_total_cents: 1000000,
    total_collected_cents: 400000,
    payments: [
      { id: 'p1', direction: 'inbound', status: 'settled', amount_cents: 300000, received_at: '2026-03-02T15:00:00Z', method: { label: 'Check' } },
      { id: 'p2', direction: 'inbound', status: 'settled', amount_cents: 100000, received_at: '2026-04-10T15:00:00Z', method: { type: 'card' } },
      { id: 'p3', direction: 'inbound', status: 'failed', amount_cents: 999900, received_at: '2026-04-11T15:00:00Z' },
      { id: 'p4', direction: 'outbound', status: 'settled', amount_cents: 5000, received_at: '2026-04-12T15:00:00Z' }
    ],
    payables: [
      { id: 'e1', kind: 'material_order', amount_cents: 200000, due_at: '2026-03-05', status: 'paid', vendor_ref: { name: 'ABC Supply' } },
      { id: 'e2', kind: 'labor', amount_cents: 150000, due_at: '2026-04-15', status: 'open' },
      { id: 'e3', kind: 'other', amount_cents: 70000, due_at: '2026-04-16', status: 'void' }
    ]
  },
  events: [{ id: 'ev1', type: 'payment.refunded', created_at: '2026-04-20T10:00:00Z', payload: { amount_cents: 20000 } }],
  invoices: [{ id: 'i1', status: 'open', total_cents: 500000, issue_date: '2026-03-01' }],
  labor: {
    entries: [{ kind: 'hourly', state: 'accrued', amount_cents: 64000, earned_at: '2026-04-15' }, { kind: 'commission', state: 'accrued', amount_cents: 30000, earned_at: '2026-04-15' }],
    shifts: [
      { user_id: 'u1', user: { name: 'Ana' }, worked_seconds: 28800, clock_in_at: '2026-04-15T12:00:00Z' },
      { user_id: 'u1', user: { name: 'Ana' }, worked_seconds: 14400, clock_in_at: '2026-04-16T12:00:00Z' },
      { user_id: 'u2', user: { name: 'Ben' }, worked_seconds: 7200, clock_in_at: '2026-04-16T12:00:00Z' }
    ]
  },
  categoryLabel: (id) => ({ material_order: 'Materials', labor: 'Labor', other: 'Other' })[id] || id
};
const all = { preset: 'all' };

test('cash flow: payments in less refunds, expenses out, void and failed left out, a running balance', () => {
  const report = load().report('cash_flow', data, all);
  assert.deepEqual(plain(report.figures.map((f) => f.value)), ['$3,800', '$3,500', '$300']);
  assert.equal(report.chart.type, 'flow');
  const last = report.chart.series.at(-1);
  assert.equal(last.balance, 30000);
  assert.ok(report.rows.length >= 2);
});

test('job cost: costs by category against the contract, with profit and margin', () => {
  const report = load().report('job_cost', data, all);
  assert.deepEqual(plain(report.figures.map((f) => f.value)), ['$10,000', '$3,500', '$6,500', '65%']);
  assert.deepEqual(plain(report.rows.map((row) => row.category)), ['Materials', 'Labor']);
});

test('custom dates keep only what falls in them', () => {
  const reports = load();
  const april = { preset: 'custom', from: '2026-04-01', to: '2026-04-30' };
  const payments = reports.report('payments', data, april);
  assert.equal(payments.rows.length, 1);
  assert.equal(payments.figures[0].value, '$1,000');
  assert.equal(payments.figures[2].value, '$200');
  const expenses = reports.report('expenses', data, april);
  assert.deepEqual(plain(expenses.rows.map((row) => row.title)), ['Labor']);
});

test('labor: hours per person and pay from payroll; hidden payroll says so instead of showing zeros', () => {
  const reports = load();
  const labor = reports.report('labor', data, all);
  assert.deepEqual(plain(labor.rows), [{ person: 'Ana', shifts: '2', hours: '12 h' }, { person: 'Ben', shifts: '1', hours: '2 h' }]);
  assert.equal(labor.figures[1].value, '$640');
  assert.equal(labor.figures[2].value, '$300');
  assert.equal(reports.report('labor', { ...data, labor: { hidden: true } }, all).unavailable, true);
  assert.equal(reports.report('labor', { ...data, labor: { status: 'refused', entries: [], shifts: [] } }, all).unavailable, true);
});

test('every report has figures, columns and rows a PDF table can carry', () => {
  const reports = load();
  for (const kind of reports.kinds) {
    const report = reports.report(kind, data, all);
    assert.ok(report.title && report.period, kind);
    for (const row of report.rows) for (const [key] of report.columns) assert.equal(typeof row[key], 'string', `${kind}.${key}`);
  }
});

test('versions A, B and C open the shared view and keep no Reports dialog of their own', () => {
  const manifest = fs.readFileSync(path.join(root, 'public/libraries/apps/firstmate-apps-manifest.js'), 'utf8');
  assert.match(manifest, /moneyVersionSharedBundles = \(\) => \[versionedBundle\('money\/reports\.js'/);
  for (const version of ['a', 'b', 'c']) {
    const source = fs.readFileSync(path.join(root, `public/libraries/apps/money/project-${version}.js`), 'utf8');
    assert.match(source, /FirstMateMoneyReports\.mount\(reportsHost, reportsContext\(\)\)/, version);
    assert.doesNotMatch(source, /report-form|generateMoneyReport|loadReports/, version);
  }
});
