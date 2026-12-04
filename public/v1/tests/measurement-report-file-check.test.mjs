import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// The "Standard Report Pending — We are checking for the report file" card (measurements/project.js) is shown for an
// order that reads finished (or has a status the card does not know) while no report file is known. It used to say
// "checking" forever: the check ran only from the Reports tab and never redrew the project's Measurements card. Now
// the card starts the check itself, both places redraw when it ends, and a check that finds no file says so.

const source = await readFile(new URL('../../libraries/apps/measurements/project.js', import.meta.url), 'utf8');
function fn(name) {
  const start = source.search(new RegExp(`\\n  (async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }\n', start) + 4);
}

function harness({ files = ['Report.pdf', 'Summary.pdf'], status = 'completed', fail = false } = {}) {
  const calls = [];
  const context = {
    console, Date, Set, Map, Promise, Array, Object, String, Number, JSON, CustomEvent: class { constructor(type) { this.type = type; } },
    document: { dispatchEvent: (event) => calls.push(event.type) },
    measurementAssetCache: new Map(), measurementAssetLoads: new Set(),
    fmUrl: (path) => `/v1/firstmeasure/${path}`,
    fmJson: async (path) => { calls.push(`fetch ${path}`); if (fail) throw Object.assign(new Error('missing'), { status: 404 }); return { project: { status, files: files.map((name) => ({ name })), manifest: {} } }; },
    activeMeasurementProjectId: () => 'fm1', renderMeasurementsPanel: () => calls.push('render'),
    mergeReportManifestIntoActiveProject: () => {}, reportReleaseHoldIsActive: () => false, reportOrderMeasurement: () => ({}),
    reportOrderState: { ordered: false }, isRejectedStatus: () => false, isCancelledStatus: () => false,
    isFirstMeasureReturnedReportStatus: (value) => ['completed', 'complete'].includes(value),
    reportOrderKnownAssetUrls: () => ({}), reportOrderReleaseHoldIsActive: () => false, reportOrderIsRejected: () => false, reportOrderIsCancelled: () => false,
    escapeHtml: (value) => String(value), globalThis: {}
  };
  vm.createContext(context);
  vm.runInContext(`const REPORT_FILE_RECHECK_MS = 60000;\n${['reportAssetCheckIsStale', 'ensureReportAssets', 'loadMeasurementAssets', 'reportCompletePlaceholderHtml', 'reportFileUnavailableHtml'].map(fn).join('\n')}`, context);
  return { context, calls };
}

test('the card starts the check itself and redraws the Reports tab and the Measurements card when it ends', async () => {
  const { context, calls } = harness();
  const first = context.reportCompletePlaceholderHtml('standard');
  assert.match(first, /checking for the report file/, 'while the check runs, it says so');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, ['fetch projects/fm1', 'render', 'fm:measure-order-status'], 'redrawn whether or not reportOrderState says ordered');
  assert.equal(context.measurementAssetCache.get('fm1').reportUrl, '/v1/firstmeasure/projects/fm1/artifacts/Report.pdf');
  context.reportCompletePlaceholderHtml('standard');
  assert.equal(calls.filter((call) => call.startsWith('fetch')).length, 1, 'a found file is never looked up again');
});

test('a finished check with no file says the file is not available, and checks again after a minute', async () => {
  for (const options of [{ files: ['pdf_state.json'], status: 'uploaded' }, { fail: true }]) {
    const { context, calls } = harness(options);
    context.reportCompletePlaceholderHtml('standard');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const after = context.reportCompletePlaceholderHtml('standard');
    assert.match(after, /data-report-file-unavailable/);
    assert.doesNotMatch(after, /fa-spin|checking/);
    assert.equal(calls.filter((call) => call.startsWith('fetch')).length, 1, 'no check within the minute');
    context.measurementAssetCache.get('fm1').checkedAt -= 61000;
    context.reportCompletePlaceholderHtml('standard');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.filter((call) => call.startsWith('fetch')).length, 2, 'checked again after a minute');
  }
});

test('the copy is new language keys', () => {
  for (const key of ['report_file_unavailable_title', 'report_file_unavailable_customer_title', 'report_file_unavailable_body']) assert.ok(source.includes(`"measurements","${key}"`), key);
});
