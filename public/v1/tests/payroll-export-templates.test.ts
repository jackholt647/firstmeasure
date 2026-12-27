import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// Export templates (docs/architecture/pay-rules.md#export-templates). The built-in templates make exactly the files the
// pay run export made before templates existed (tests/fixtures/payroll-pay-run-files.json, captured from that code on
// one pay run of employees, a contractor paid with payroll, bills, reimbursements, payments made outside a run and
// clawbacks). A company's own template chooses its columns, their order, formatting and who is in the file.
// Storage is chosen when the first module loads, so the temporary root is set before anything is imported.
const root = await mkdtemp(path.join(os.tmpdir(), 'payroll-templates-'));
Object.assign(process.env, { NODE_ENV: 'test', FIRSTMATE_ENV: 'test', PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: 'local', FIRSTMEASURE_INDEX_DB_PATH: path.join(root, 'index.sqlite') });
const golden = JSON.parse(await readFile(new URL('./fixtures/payroll-pay-run-files.json', import.meta.url), 'utf8'));
const templates = await import('../payroll/export-templates.js');
const range = JSON.parse(await readFile(new URL('./fixtures/payroll-date-range-reports.json', import.meta.url), 'utf8'));
const contextOf = (extra: Record<string, unknown> = {}): any => ({ batch: golden.batch, emails: new Map(Object.entries(golden.emails)), ...extra });
const parse = (definition: unknown) => templates.templateDefinitionSchema.parse(definition);
const rows = (csv: string, delimiter = ',') => csv.replace(/^﻿/, '').trim().split('\r\n').map((line) => line.split(delimiter));

test('the built-in templates make exactly the files the pay run export made before', () => {
  const payRun = templates.BUILT_IN_TEMPLATES.filter((template) => template.scope === 'pay_run');
  assert.deepEqual(payRun.map((template) => template.id), ['pay_run_summary', 'gusto_employees', 'gusto_contractors', 'quickbooks_payroll', 'quickbooks_bills']);
  for (const template of payRun) {
    const csv = templates.tableCsv(templates.renderTemplate(template.definition, contextOf()), template.definition);
    assert.equal(csv, golden.files[template.id], template.id);
  }
  // The summary keeps its PDF, with the columns it always had.
  const summary = templates.BUILT_IN_TEMPLATES[0]!;
  assert.deepEqual(summary.formats, ['csv', 'pdf']);
  assert.deepEqual(templates.renderTemplate(summary.definition, contextOf()).keys, ['section', 'name', 'hourly_cents', 'salary_cents', 'piece_rate_cents', 'commission_cents', 'adjustment_cents', 'reimbursement_cents', 'off_cycle_cents', 'taken_back_cents', 'net_cents', 'status', 'payment_reference']);
});

// The reports for a date range are templates too, and make exactly the files they made before (July 2026 of the same organization).
test('the built-in date-range reports make exactly the files they made before, and print', () => {
  const dated = templates.BUILT_IN_TEMPLATES.filter((template) => template.scope === 'date_range');
  // Every report Reports lists is one, so every one can be duplicated and changed (GP-593).
  assert.deepEqual(dated.map((template) => [template.id, template.formats.join()]), [['contractor_payments', 'csv,pdf'], ['earnings_ledger', 'csv,pdf'], ['commissions', 'csv,pdf'], ['timesheets', 'csv,pdf'], ['reimbursements', 'csv,pdf']]);
  const ctx = (projected = false): any => ({ batch: {}, emails: new Map(), timezone: range.timezone, range: range.range,
    entries: range.entries.filter((entry: any) => entry.eligible_at.slice(0, 10) >= range.range.from && entry.eligible_at.slice(0, 10) <= range.range.through && (projected || entry.state !== 'projected')),
    reimbursements: range.receipts.map((receipt: any) => receipt.reimbursement_request).filter((request: any) => request.id && request.requested_at.slice(0, 10) >= range.range.from && request.requested_at.slice(0, 10) <= range.range.through),
    shifts: range.timesheets });
  for (const [file, id, projected] of [['earnings_ledger', 'earnings_ledger', false], ['commissions', 'commissions', false], ['reimbursements', 'reimbursements', false], ['earnings_ledger_projected', 'earnings_ledger', true],
    ['contractor_payments', 'contractor_payments', false], ['contractor_payments_projected', 'contractor_payments', true], ['timesheets', 'timesheets', false]] as const) {
    const template = dated.find((entry) => entry.id === id)!;
    assert.equal(templates.tableCsv(templates.renderTemplate(template.definition, ctx(projected)), template.definition), range.files[file], file);
  }
  // A company's report for dates: its own columns, a total, sorted by name.
  const own = parse({ name: 'Commissions by rep', rows: 'earning', kinds: ['commission'], people: ['employees'], sort: 'name', totals: 'grand',
    columns: [{ header: 'Rep', source: 'person.name' }, { header: 'Day', source: 'entry.earned_on', format: { date: 'MM/DD/YYYY' } }, { header: 'Amount', source: 'entry.amount' }, { header: 'From', source: 'range.from' }] });
  assert.deepEqual(templates.renderTemplate(own, ctx()).rows, [['Ana Lopez', '07/06/2026', '250.00', '2026-07-01'], ['Mary Ann de la Cruz', '07/06/2026', '999.99', '2026-07-01'], ['Total', '', '1249.99', '']]);
  assert.throws(() => parse({ name: 'x', rows: 'earning', people: ['employees'], columns: [{ header: 'Gross', source: 'pay.net' }] }), /one row per person of a pay run or one row per pay item/);
  // Commission amount is the earning's amount only for a commission.
  const commission = parse({ name: 'Commission split', rows: 'earning', people: ['employees'], columns: [{ header: 'Kind', source: 'entry.kind' }, { header: 'Commission', source: 'entry.commission' }] });
  assert.deepEqual(templates.renderTemplate(commission, ctx()).rows.slice(0, 2), [['Hourly', '0.00'], ['Commission', '250.00']]);
  // A company's timesheet report: a day, hours in whole and quarter hours, sorted by last name, with the dates.
  const shifts = parse({ name: 'Hours by person', rows: 'shift', people: ['employees'], sort: 'last_name', date: 'MM/DD/YYYY', number: { decimals: 1 },
    columns: [{ header: 'Name', source: 'shift.worker' }, { header: 'Email', source: 'shift.worker_email' }, { header: 'Day', source: 'shift.date' }, { header: 'Hours', source: 'shift.hours' }, { header: 'Open', source: 'shift.status' }, { header: 'From', source: 'range.from' }] });
  assert.deepEqual(templates.renderTemplate(shifts, ctx()).rows, [
    ['Ben "Benny" Carter', 'ben@example.com', '07/07/2026', '4.3', 'Closed', '07/01/2026'], ['Amy Lopez', 'amy@example.com', '07/08/2026', '3.8', 'Closed', '07/01/2026'],
    ['Ana Lopez', 'ana@example.com', '07/06/2026', '8.0', 'Closed', '07/01/2026'], ['Ana Lopez', 'ana@example.com', '07/31/2026', '0.0', 'Active', '07/01/2026']]);
  assert.throws(() => parse({ name: 'x', rows: 'shift', people: ['employees'], columns: [{ header: 'Name', source: 'person.name' }] }), /one row per person of a pay run/);
  assert.throws(() => parse({ name: 'x', rows: 'earning', people: ['employees'], columns: [{ header: 'Hours', source: 'shift.hours' }] }), /one row per shift/);
});

test('days and times are the company\'s, and a day written as a moment stays that day', () => {
  const evening = '2026-12-21T01:30:00.000Z', chicago = 'America/Chicago', user = { type: 'organization_user', id: 'u', name: 'Uma', worker_type: 'employee' };
  const earned = (more: Record<string, unknown>) => ({ payee: user, kind: 'hourly', subgroup: 'hourly', amount_cents: 100, eligible_at: evening, ...more });
  const render = (rows: string, sources: string[], extra: Record<string, unknown>, timezone: string | undefined = chicago) => templates.renderTemplate(parse({ name: 'x', rows, people: ['employees'], columns: sources.map((source) => ({ header: source, source })) }), { batch: {}, emails: new Map(), timezone, ...extra } as any).rows;
  const entries = [earned({}), earned({ subgroup: 'off_cycle', eligible_at: '2026-12-21T00:00:00.000Z' }), earned({ eligible_at: '2026-12-21T12:00:00.000Z' }), earned({ eligible_at: '2026-12-21' }), earned({ eligible_at: '' })];
  assert.deepEqual(render('earning', ['entry.earned_on'], { entries }), [['2026-12-20'], ['2026-12-21'], ['2026-12-21'], ['2026-12-21'], ['']]);
  assert.deepEqual(render('earning', ['entry.earned_on'], { entries }, 'Pacific/Auckland'), [['2026-12-21'], ['2026-12-21'], ['2026-12-21'], ['2026-12-21'], ['']]);
  assert.deepEqual(render('earning', ['entry.earned_on', 'entry.earned_at'], { entries: entries.slice(0, 1) }, ''), [['2026-12-21', evening]], 'no zone given: UTC; the exact moment stays as stored');
  const shifts = [{ user: { name: 'Uma' }, clocked_in_at: evening, clocked_out_at: '2026-12-21T06:05:59.000Z' }, { user: { name: 'Uma' }, clocked_in_at: '2026-07-01T12:59:00.000Z', clocked_out_at: '' }];
  assert.deepEqual(render('shift', ['shift.date', 'shift.clocked_in_at', 'shift.clocked_out_at'], { shifts }), [['2026-12-20', '2026-12-20 19:30', '2026-12-21 00:05'], ['2026-07-01', '2026-07-01 07:59', '']]);
  const reimbursements = [{ requested_by: { name: 'Uma' }, requested_at: evening, approved_at: evening, paid_at: '' }];
  assert.deepEqual(render('reimbursement', ['reimbursement.requested_on', 'reimbursement.approved_on', 'reimbursement.paid_on'], { reimbursements }), [['2026-12-20', '2026-12-20', '']]);
});

// Nothing that pays people in UTC may change, and nothing at all when no zone is given: the golden files hold both.
test('a pay run\'s period is days in its pay schedule\'s zone, in Gusto, QuickBooks and a company\'s file', async () => {
  const { payrollOccurrence } = await import('../payroll/schedule.js');
  const files = (batch: any, schedule_timezone?: string) => Object.fromEntries(templates.BUILT_IN_TEMPLATES.filter((template) => template.scope === 'pay_run').map((template) => [template.id, templates.tableCsv(templates.renderTemplate(template.definition, contextOf({ batch, schedule_timezone })), template.definition)]));
  assert.deepEqual(files(golden.batch, 'UTC'), golden.files, 'UTC');
  for (const zone of ['America/Chicago', 'Europe/Zurich', 'Pacific/Auckland']) {
    const occurrence = payrollOccurrence({ timezone: zone, recurrence: { frequency: 'weekly', weekday: 5 } }, golden.batch.pay_date)!;
    const batch = { ...golden.batch, period_start: occurrence.period_start, period_end: occurrence.period_end };
    assert.notEqual(batch.period_start, golden.batch.period_start);
    // The same week in another zone: every file, Memo included, is the one the UTC schedule makes.
    assert.deepEqual(files(batch, zone), golden.files, zone);
    const own = parse({ name: 'Own', rows: 'person', people: ['employees'], date: 'MM/DD/YYYY', columns: ['run.period_start', 'run.period_end', 'run.memo_deductions'].map((source) => ({ header: source, source })) });
    assert.deepEqual(templates.renderTemplate(own, contextOf({ batch, schedule_timezone: zone })).rows, templates.renderTemplate(own, contextOf()).rows, zone);
  }
  const days = { ...golden.batch, period_start: '2026-07-04', period_end: '2026-07-10' };
  assert.deepEqual(files(days, 'America/Chicago'), golden.files, 'an off-cycle run stores days');
});

test('a company template sets its columns, their order, formatting and who is in the file', () => {
  const definition = parse({
    name: 'ADP import', rows: 'person', people: ['employees', 'bills'], sort: 'last_name', group: 'none', totals: 'grand', skip_zero: true,
    number: { thousands: true, negative: 'parentheses' }, date: 'MM/DD/YYYY', file: { type: 'csv', delimiter: 'semicolon', bom: false },
    columns: [
      { header: 'Co Code', source: 'fixed', value: 'ACM' },
      { header: 'File #', source: 'person.id' },
      { header: 'Worker', source: 'person.name' },
      { header: 'Paid through', source: 'person.paid_through' },
      { header: 'Terms', source: 'person.payment_terms' },
      { header: 'Reg Earnings', source: 'pay.hourly', format: { unit: 'cents', thousands: false } },
      { header: 'Taken off', source: 'pay.deductions' },
      { header: 'Net', source: 'pay.net' },
      { header: 'Commission', source: 'pay.commission', format: { zero: 'blank' } },
      { header: 'Check date', source: 'run.pay_date' },
      { header: 'Due', source: 'bill.due_date', format: { date: 'YYYYMMDD' } }
    ]
  });
  const csv = templates.tableCsv(templates.renderTemplate(definition, contextOf()), definition);
  assert.ok(!csv.startsWith('﻿'), 'no byte order mark when turned off');
  const table = rows(csv, ';');
  assert.deepEqual(table[0], ['Co Code', 'File #', 'Worker', 'Paid through', 'Terms', 'Reg Earnings', 'Taken off', 'Net', 'Commission', 'Check date', 'Due']);
  // Employees and bills only (Cora, paid with payroll as a contractor, is left out), all together by last name.
  assert.deepEqual(table.slice(1, -1).map((row) => row[2]), ['Cher', 'Haul Away', 'Ben "Benny" Carter', 'Mary Ann de la Cruz', 'Acme Roofing, LLC', 'Amy Lopez', 'Ana Lopez', 'Dev Patel'].map((name) => name.includes('"') ? `"${name.replace(/"/g, '""')}"` : name));
  const ana = table.find((row) => row[2] === 'Ana Lopez')!;
  assert.deepEqual(ana, ['ACM', 'u_ana', 'Ana Lopez', 'Payroll', '', '123456', '(300.00)', '1,226.56', '250.00', '07/10/2026', '20260710']);
  const acme = table.find((row) => row[2] === 'Acme Roofing, LLC')!;
  assert.deepEqual(acme, ['ACM', 'conn_acme_roofing', 'Acme Roofing, LLC', 'Payables', 'Net 30', '0', '(100.00)', '7,915.00', '', '07/10/2026', '20260809']);
  const total = table[table.length - 1]!;
  assert.equal(total[2], 'Pay run total'); assert.equal(total[7], '13,542.06', 'the grand total adds up the people shown');
});

test('pay item rows rename their items, and a person-row template cannot use pay item columns', () => {
  const definition = parse({
    name: 'Bills, renamed', rows: 'pay_item', pay_items: 'work_and_reimbursement', people: ['bills'], pay_item_labels: { work: 'Subcontract labor', reimbursements: 'Job materials' },
    columns: [{ header: 'Vendor', source: 'person.name' }, { header: 'Account', source: 'line.label' }, { header: 'Code', source: 'line.key' }, { header: 'Amount', source: 'line.amount' }]
  });
  const table = templates.renderTemplate(definition, contextOf());
  assert.deepEqual(table.rows, [['Acme Roofing, LLC', 'Subcontract labor', 'work', '7900.00'], ['Acme Roofing, LLC', 'Job materials', 'reimbursements', '15.00'], ['Dev Patel', 'Subcontract labor', 'work', '580.00'], ['Haul Away', 'Subcontract labor', 'work', '120.00']]);
  assert.throws(() => parse({ name: 'x', rows: 'person', people: ['employees'], columns: [{ header: 'Item', source: 'line.label' }] }), /one row per pay item/);
  assert.throws(() => parse({ name: 'x', rows: 'pay_item', people: ['employees'], totals: 'sections', columns: [{ header: 'A', source: 'person.name' }] }), /Totals need one row per person/);
  assert.throws(() => parse({ name: 'x', rows: 'person', people: ['employees'], columns: [{ header: 'A', source: 'person.field' }] }), /Choose which custom field/);
  assert.throws(() => parse({ name: 'x', rows: 'person', people: [], columns: [{ header: 'A', source: 'person.name' }] }));
});

test('branches, departments, approved hours and custom fields come from what the template reads', () => {
  const definition = parse({ name: 'Detail', rows: 'person', people: ['employees'], columns: [{ header: 'Name', source: 'person.name' }, { header: 'Branch', source: 'person.branch' }, { header: 'Department', source: 'person.department' }, { header: 'Hours', source: 'person.hours' }, { header: 'Emp #', source: 'person.field', field: 'employee_number' }] });
  const table = templates.renderTemplate(definition, contextOf({
    people: new Map([['organization_user:u_ana', { branches: ['Main branch', 'North yard'], departments: ['Roofing'] }]]),
    hours: new Map([['u_ana', 37.5 * 3600]]), fields: new Map([['u_ana', { employee_number: 'E-0042' }]])
  }));
  assert.deepEqual(table.rows.find((row) => row[0] === 'Ana Lopez'), ['Ana Lopez', 'Main branch; North yard', 'Roofing', '37.50', 'E-0042']);
  assert.deepEqual(table.rows.find((row) => row[0] === 'Cher'), ['Cher', '', '', '0.00', '']);
  assert.equal(templates.EXPORT_SOURCES.every((source) => source.label && source.description && source.group), true, 'every source says what it is');
});

test('templates are stored per organization, previewed, used for files, gated by payroll management and branch scope', async (t) => {
  const core = await import('../platform/storage.js'), store = await import('../payroll/storage.js'), service = await import('../payroll/service.js');
  const { saveCapabilityValues } = await import('../platform/capabilities.js'), { userPublicationContext } = await import('../platform/publication/context.js');
  const { readPublishedData } = await import('../platform/publication/providers.js');
  const { invokeAction } = await import('../platform/publication/actions.js');
  const org = 'org_templates';
  try {
    await core.createOrganization({ id: org, name: 'Templates' });
    await saveCapabilityValues(org, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true, 'platform.money': true });
    await core.upsertDocument(org, 'users', { id: 'alice', data: { name: 'Alice Archer', email: 'alice@example.com', status: 'active', worker_classification: 'employee', custom_fields: { employee_number: 'E-1' } } });
    await core.upsertDocument(org, 'users', { id: 'bob', data: { name: 'Bob Builder', email: 'bob@example.com', status: 'active', worker_classification: 'employee', branch_id: 'north', custom_fields: { employee_number: 'E-2' } } });
    const caps = { effectiveByKey: { 'apps.payroll': true, 'payroll.pay_runs': true } };
    const auth = (userId: string, permissions: Record<string, boolean>, extra: Record<string, unknown> = {}): any => ({ orgId: org, userId, role: 'member', user: { id: userId, name: userId }, permissions, applicationAccess: { management: { enabled: true, permissions: { '*': true } } }, capabilities: caps, ...extra });
    const manager = auth('alice', { manage_payroll: true, manage_company_settings: true });
    const command = userPublicationContext(manager, { mode: 'command' }), target = { scope: 'organization' as const, organizationId: org };
    (await import('../platform/publication/bootstrap.js')).initializePublication();
    let key = 0;
    const run = async (ctx: any, action: string, input: any = {}, id?: string) => (await invokeAction(ctx, { action, target: { ...target, ...(id ? { id } : {}) } }, input, { idempotencyKey: `${action}:${++key}` })).value as any;
    const schedule = await store.createPayrollSchedule(org, { name: 'Weekly', recurrence: { frequency: 'weekly', weekday: 5 } } as any);
    await (await import('../payroll/pay-rules.js')).savePayDefault(org, { subject: { type: 'organization', id: org }, entries: [], schedules: [{ effective_from: '2026-01-01', schedule_id: schedule.id }] }, { userId: 'alice' } as any);
    for (const [id, name, cents] of [['alice', 'Alice Archer', 150000], ['bob', 'Bob Builder', 90000]] as const) await service.recordPayrollLedgerEntries(org, [{ payee: { type: 'organization_user', id, name }, schedule_id: schedule.id, kind: 'hourly', state: 'accrued', amount_cents: cents, currency: 'USD', worked_at: '2026-07-06T15:00:00.000Z', source_event_id: `hours-${id}` } as any]);
    const batch = (await run(command, 'payroll.batch.create', { schedule_id: schedule.id, pay_date: '2026-07-10' })).batch;
    const csvOf = async (artifactId: string) => (await store.readPayrollArtifact(org, artifactId, true) as any).content.toString('utf8');
    const definition = { name: 'Paychex', rows: 'person', people: ['employees'], columns: [{ header: 'Employee ID', source: 'person.field', field: 'employee_number' }, { header: 'Gross', source: 'pay.hourly' }] };
    let saved: any, firstFile: any;

    await t.test('the list holds the built-in templates and every source a column can use', async () => {
      const catalog = (await readPublishedData(userPublicationContext(manager), { provider: 'payroll', export: 'export_templates', target }) as any).value;
      // Commissions are off in this organization, so the Commission report is not offered.
      assert.deepEqual(catalog.templates.map((row: any) => [row.id, row.built_in, row.scope]), [['pay_run_summary', true, 'pay_run'], ['gusto_employees', true, 'pay_run'], ['gusto_contractors', true, 'pay_run'], ['quickbooks_payroll', true, 'pay_run'], ['quickbooks_bills', true, 'pay_run'], ['contractor_payments', true, 'date_range'], ['earnings_ledger', true, 'date_range'], ['timesheets', true, 'date_range'], ['reimbursements', true, 'date_range']]);
      // Reports lists the same reports, so every one it lists has a template to duplicate (GP-593).
      const reports = (await (await import('../payroll/exports.js')).payrollExportCatalog(org)).filter((entry: any) => entry.group !== 'pay_run_file' && entry.scope !== 'payroll_run');
      assert.deepEqual(reports.map((entry: any) => entry.type), ['contractor_payments', 'earnings_ledger', 'timesheets', 'reimbursements']);
      assert.ok(reports.every((entry: any) => catalog.templates.some((template: any) => template.id === entry.type)));
      assert.deepEqual(catalog.sources.find((source: any) => source.id === 'entry.amount').rows, ['earning']);
      assert.ok(catalog.sources.some((source: any) => source.id === 'person.field' && source.needs === 'field'));
      assert.deepEqual(catalog.date_formats, ['YYYY-MM-DD', 'MM/DD/YYYY', 'M/D/YYYY', 'DD/MM/YYYY', 'YYYYMMDD']);
    });

    await t.test('a saved template is the organization’s, with a revision; a built-in cannot be changed', async () => {
      saved = await run(command, 'payroll.exportTemplate.save', { based_on: 'gusto_employees', definition });
      assert.match(saved.id, /^pay_export_/); assert.equal(saved.revision, 1); assert.equal(saved.based_on, 'gusto_employees'); assert.equal(saved.built_in, false);
      await assert.rejects(run(command, 'payroll.exportTemplate.save', { id: 'gusto_employees', definition }), /does not match|Invalid|built-in/);
      await assert.rejects(run(command, 'payroll.exportTemplate.save', { id: saved.id, expected_revision: 9, definition }), /changed this export template/);
      const listed = (await readPublishedData(userPublicationContext(manager), { provider: 'payroll', export: 'export_templates', target }) as any).value.templates;
      assert.equal(listed.at(-1).id, saved.id);
    });

    await t.test('a preview shows the first rows of a pay run without saving anything', async () => {
      const before = (await store.listPayrollArtifacts(org)).length;
      const preview = await run(userPublicationContext(manager), 'payroll.exportTemplate.preview', { batch_id: batch.id, definition: { ...definition, columns: [...definition.columns, { header: 'Note', source: 'fixed', value: 'July' }] } });
      assert.deepEqual(preview.headers, ['Employee ID', 'Gross', 'Note']);
      assert.deepEqual(preview.rows, [['E-1', '1500.00', 'July'], ['E-2', '900.00', 'July']]);
      assert.equal(preview.row_count, 2);
      assert.equal((await store.listPayrollArtifacts(org)).length, before);
      assert.deepEqual((await run(userPublicationContext(manager), 'payroll.exportTemplate.preview', { batch_id: batch.id, template_id: saved.id, limit: 1 })).rows, [['E-1', '1500.00']]);
    });

    await t.test('a file made from a template records it, and later changes to the template leave the file as it was', async () => {
      firstFile = await run(command, 'payroll.artifact.generate', { template_id: saved.id, batch_id: batch.id });
      assert.equal(firstFile.report_type, 'pay_run_template'); assert.equal(firstFile.metadata.template.id, saved.id); assert.equal(firstFile.metadata.template.revision, 1);
      assert.match(firstFile.file_name, /^Paychex - Weekly - pay date Jul 10, 2026 - Generated/);
      const original = await csvOf(firstFile.id);
      assert.equal(original, '﻿Employee ID,Gross\r\nE-1,1500.00\r\nE-2,900.00\r\n');
      const changed = await run(command, 'payroll.exportTemplate.save', { id: saved.id, expected_revision: 1, definition: { ...definition, name: 'Paychex', columns: [{ header: 'Gross pay', source: 'pay.hourly', format: { unit: 'cents' } }] } });
      assert.equal(changed.revision, 2);
      const second = await run(command, 'payroll.artifact.generate', { template_id: saved.id, batch_id: batch.id });
      assert.notEqual(second.id, firstFile.id); assert.equal(second.metadata.template.revision, 2);
      assert.equal(await csvOf(second.id), '﻿Gross pay\r\n150000\r\n90000\r\n');
      assert.equal(await csvOf(firstFile.id), original, 'the earlier file is unchanged');
      // The same template on the same pay run gives the same file back.
      assert.equal((await run(command, 'payroll.artifact.generate', { template_id: saved.id, batch_id: batch.id })).id, second.id);
      // A built-in file is made by its template too.
      const gusto = await run(command, 'payroll.artifact.generate', { type: 'gusto_employees', format: 'csv', batch_id: batch.id });
      assert.equal(gusto.metadata.template.id, 'gusto_employees'); assert.equal(gusto.report_type, 'gusto_employees');
      const summaryPdf = await run(command, 'payroll.artifact.generate', { type: 'pay_run_summary', format: 'pdf', batch_id: batch.id });
      assert.equal(summaryPdf.content_type, 'application/pdf');
    });

    await t.test('a report for dates takes the company\'s days, and so do the pay run\'s own reports', async () => {
      const tz = 'org_templates_zone', zoned = { scope: 'organization' as const, organizationId: tz };
      await core.createOrganization({ id: tz, name: 'Zone' }); await core.patchOrganization(tz, { timezone: 'America/Chicago' });
      await saveCapabilityValues(tz, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true, 'platform.money': true });
      await core.upsertDocument(tz, 'users', { id: 'alice', data: { name: 'Alice', email: 'alice@example.com', status: 'active', worker_classification: 'employee' } });
      const by = userPublicationContext({ ...manager, orgId: tz }, { mode: 'command' });
      const act = async (action: string, input: any, id?: string) => (await invokeAction(by, { action, target: { ...zoned, ...(id ? { id } : {}) } }, input, { idempotencyKey: `${action}:${++key}` })).value as any;
      const file = async (input: any) => rows((await store.readPayrollArtifact(tz, (await act('payroll.artifact.generate', input)).id, true) as any).content.toString('utf8'));
      const weekly = await store.createPayrollSchedule(tz, { name: 'Weekly', timezone: 'America/Chicago', recurrence: { frequency: 'weekly', weekday: 5 } } as any);
      const first = '2026-07-01T02:00:00.000Z', last = '2026-08-01T02:00:00.000Z', payee = { type: 'organization_user', id: 'alice', name: 'Alice' };
      // Evenings in Chicago: June 30 and July 31.
      for (const [at, cents] of [[first, 100], [last, 200]] as const) await service.recordPayrollLedgerEntries(tz, [{ payee, schedule_id: weekly.id, kind: 'hourly', state: 'accrued', amount_cents: cents, currency: 'USD', worked_at: at, source_event_id: `evening-${cents}` } as any]);
      const july = { from: '2026-07-01', through: '2026-07-31' }, june = { from: '2026-06-30', through: '2026-06-30' };
      const earned = async (dates: any) => (await file({ type: 'earnings_ledger', ...dates })).slice(1).map((row) => [row[0], row[6]]);
      assert.deepEqual([await earned(july), await earned(june)], [[['2026-07-31', '2.00']], [['2026-06-30', '1.00']]]);
      const crew = await import('../workforce/crew_storage.js'), { getWorkforceDatabase } = await import('../workforce/storage.js');
      await crew.listCrewTimeShifts(tz);
      const db = getWorkforceDatabase();
      for (const [index, at] of [first, last].entries()) await db.prepare("INSERT INTO crew_time_shifts (id, organization_id, user_id, status, clocked_in_at, clocked_out_at, created_at, updated_at) VALUES (?, ?, 'alice', 'closed', ?, ?, ?, ?)").run(`shift_${index}`, tz, at, new Date(Date.parse(at) + 3600_000).toISOString(), at, at);
      const clocked = async (dates: any) => (await file({ type: 'timesheets', ...dates })).slice(1).map((row) => row.slice(2, 4));
      assert.deepEqual([await clocked(july), await clocked(june)], [[['2026-07-31 21:00', '2026-07-31 22:00']], [['2026-06-30 21:00', '2026-06-30 22:00']]]);
      const paid = (await act('payroll.batch.create', { schedule_id: weekly.id, pay_date: '2026-08-07' })).batch;
      const detail = await file({ type: 'batch_detail', batch_id: paid.id });
      assert.deepEqual(detail.slice(1).map((row) => row[detail[0]!.indexOf('Earned on')]), ['2026-06-30', '2026-07-31']);
    });

    await t.test('files of a real run take the days, and the approved hours, of its schedule\'s zone', async () => {
      const { getWorkforceDatabase } = await import('../workforce/storage.js'), { zonedInstant } = await import('../platform/timezone.js');
      for (const zone of ['UTC', 'America/Chicago', 'Europe/Zurich']) {
        const id = `org_period_${zone.toLowerCase().replace('/', '_')}`, here = { scope: 'organization' as const, organizationId: id };
        // The company sits in another zone than the schedule, whose zone it is that counts.
        await core.createOrganization({ id, name: zone }); await core.patchOrganization(id, { timezone: 'Asia/Tokyo' });
        await saveCapabilityValues(id, { 'platform.expanded_access': true, 'apps.payroll': true, 'payroll.pay_runs': true, 'platform.money': true });
        await core.upsertDocument(id, 'users', { id: 'alice', data: { name: 'Alice Archer', email: 'alice@example.com', status: 'active', worker_classification: 'employee' } });
        const by = userPublicationContext({ ...manager, orgId: id }, { mode: 'command' });
        const act = async (action: string, input: any) => (await invokeAction(by, { action, target: here }, input, { idempotencyKey: `${action}:${++key}` })).value as any;
        const file = async (input: any) => rows((await store.readPayrollArtifact(id, (await act('payroll.artifact.generate', input)).id, true) as any).content.toString('utf8'));
        const weekly = await store.createPayrollSchedule(id, { name: 'Weekly', timezone: zone, recurrence: { frequency: 'weekly', weekday: 5 } } as any);
        await service.recordPayrollLedgerEntries(id, [{ payee: { type: 'organization_user', id: 'alice', name: 'Alice Archer' }, schedule_id: weekly.id, kind: 'hourly', state: 'accrued', amount_cents: 100, currency: 'USD', worked_at: '2026-07-06T15:00:00.000Z', source_event_id: 'h' } as any]);
        const crew = await import('../workforce/crew_storage.js'); await crew.listCrewTimeShifts(id);
        // Clocked in at the very start (2 hours) and end (4 hours) of the week, and just before it (1) and after it (8).
        for (const [index, [day, hour]] of ([[3, 22], [4, 0], [10, 22], [11, 0]] as const).entries()) {
          const start = zonedInstant(2026, 7, day, hour, 30, zone), at = start.toISOString(), hours = 2 ** index;
          await getWorkforceDatabase().prepare("INSERT INTO crew_time_shifts (id, organization_id, user_id, status, clocked_in_at, clocked_out_at, created_at, updated_at) VALUES (?, ?, 'alice', 'closed', ?, ?, ?, ?)").run(`${id}_${index}`, id, at, new Date(start.getTime() + hours * 3600_000).toISOString(), at, at);
          await crew.setCrewTimeShiftApproval(id, `${id}_${index}`, { status: 'approved' }, 'alice');
        }
        const batch_id = (await act('payroll.batch.create', { schedule_id: weekly.id, pay_date: '2026-07-10' })).batch.id;
        const columns = [['Period start', 'run.period_start'], ['Period end', 'run.period_end'], ['Hours', 'person.hours']].map(([header, source]) => ({ header, source }));
        const shown = async (input: any) => { const [head, first] = await file({ ...input, batch_id }); return [first![head!.indexOf('Period start')], first![head!.indexOf('Period end')]]; };
        for (const type of ['gusto_employees', 'quickbooks_payroll', 'batch_summary']) assert.deepEqual(await shown({ type }), ['2026-07-04', '2026-07-10'], `${zone} ${type}`);
        const preview = await act('payroll.exportTemplate.preview', { batch_id, definition: { name: 'Own', rows: 'person', people: ['employees'], columns: [...columns, { header: 'Memo', source: 'run.memo' }] } });
        assert.deepEqual(preview.rows, [['2026-07-04', '2026-07-10', '6.00', 'Pay date 2026-07-10, period 2026-07-04 to 2026-07-10']], zone);
      }
    });

    await t.test('a private custom field is left blank for someone who may not read it', async () => {
      await core.saveBranchModule(org, 'default', 'custom_fields', { data: { fields: [{ entity: 'user', path: 'employee_number', key: 'employee_number', label: 'Employee number', type: 'text', private: true }] } });
      const numbers = { name: 'Numbers', rows: 'person', people: ['employees'], columns: [{ header: 'Name', source: 'person.name' }, { header: 'Emp #', source: 'person.field', field: 'employee_number' }] };
      const payrollOnly = auth('alice', { manage_payroll: true });
      const hidden = await run(userPublicationContext(payrollOnly), 'payroll.exportTemplate.preview', { batch_id: batch.id, definition: numbers });
      assert.deepEqual(hidden.rows, [['Alice Archer', ''], ['Bob Builder', '']]);
      assert.match(hidden.warnings.join(' '), /employee_number is private/);
      const shown = await run(userPublicationContext(manager), 'payroll.exportTemplate.preview', { batch_id: batch.id, definition: numbers });
      assert.deepEqual(shown.rows, [['Alice Archer', 'E-1'], ['Bob Builder', 'E-2']]);
    });

    await t.test('only payroll managers see, save or use templates, and a branch-limited viewer previews only their branch', async () => {
      const crew = userPublicationContext(auth('bob', {}), { mode: 'command' });
      assert.equal((await readPublishedData(userPublicationContext(auth('bob', {})), { provider: 'payroll', export: 'export_templates', target }) as any).status, 'denied');
      await assert.rejects(run(crew, 'payroll.exportTemplate.save', { definition }));
      await assert.rejects(run(crew, 'payroll.exportTemplate.preview', { batch_id: batch.id, template_id: saved.id }));
      await assert.rejects(run(crew, 'payroll.artifact.generate', { template_id: saved.id, batch_id: batch.id }));
      const structure = { branches: [{ id: 'default', status: 'active' }, { id: 'north', status: 'active' }], catalog: { regions: [] }, users: [{ id: 'alice', branch_ids: ['default'] }, { id: 'bob', branch_ids: ['north'] }], groups: [], connections: [] };
      const local = auth('alice', { manage_payroll: true }, { organizationStructure: structure, user: { id: 'alice', name: 'Alice', branch_id: 'default' }, capabilities: { effectiveByKey: { ...caps.effectiveByKey, 'platform.multiple_branches': true } } });
      const preview = await run(userPublicationContext(local), 'payroll.exportTemplate.preview', { batch_id: batch.id, definition: { name: 'Names', rows: 'person', people: ['employees'], columns: [{ header: 'Name', source: 'person.name' }] } });
      assert.deepEqual(preview.rows, [['Alice Archer']]);
    });

    await t.test('a removed template is no longer offered or used', async () => {
      const current = (await readPublishedData(userPublicationContext(manager), { provider: 'payroll', export: 'export_templates', target }) as any).value.templates.find((row: any) => row.id === saved.id);
      await run(command, 'payroll.exportTemplate.archive', { expected_revision: current.revision }, saved.id);
      assert.equal((await readPublishedData(userPublicationContext(manager), { provider: 'payroll', export: 'export_templates', target }) as any).value.templates.some((row: any) => row.id === saved.id), false);
      await assert.rejects(run(command, 'payroll.artifact.generate', { template_id: saved.id, batch_id: batch.id }), /was removed/);
      await assert.rejects(run(command, 'payroll.exportTemplate.archive', { expected_revision: 1 }, 'gusto_employees'), /cannot be removed/);
      assert.ok(await csvOf(firstFile.id), 'files made from it stay');
    });
  } finally {
    await (await import('./helpers/platform-fixture.js')).closePlatformFixtureStores();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
