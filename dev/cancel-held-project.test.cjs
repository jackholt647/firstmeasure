'use strict';

// FM-649: Cancel Project in the internal project details modal stays available for a completed project whose
// report is still holding for release, and the server's cancel_project accepts it and ends the hold.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const internalRoot = path.join(__dirname, '..', 'public', 'measure', 'internal');
const projectsSource = fs.readFileSync(path.join(internalRoot, 'portal_scripts', 'projects.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(internalRoot, 'index.php'), 'utf8');

function sliceBetween(source, start, end) {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `missing ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing ${end}`);
  return source.slice(from, to);
}

test('the modal allows cancelling a completed project only while its release hold is active', () => {
  const method = sliceBetween(projectsSource, '    projectModalCanCancel(', '    renderProjectModalQueueTools(');
  const projects = vm.runInNewContext(`({${method}})`);
  assert.equal(projects.projectModalCanCancel('completed', true), true);
  assert.equal(projects.projectModalCanCancel('Completed', true), true);
  assert.equal(projects.projectModalCanCancel('completed', false), false);
  for (const status of ['rejected', 'rejected_no_coverage', 'cancelled']) {
    assert.equal(projects.projectModalCanCancel(status, true), false, status);
  }
  for (const status of ['queued', 'in_progress', 'awaiting_review', 'requeue']) {
    assert.equal(projects.projectModalCanCancel(status, false), true, status);
  }
});

test('the modal passes the release hold to the Cancel Project button', () => {
  assert.match(projectsSource, /releaseHoldActive: this\.releaseHoldIsActive\(m\)/);
  const render = sliceBetween(projectsSource, '    renderProjectModalQueueTools(', '    async wireQaReservation(');
  assert.match(render, /const canCancelProject = !!canCancelProjects && this\.projectModalCanCancel\(normalizedStatus, releaseHoldActive\);/);
});

test('cancel_project accepts a held completed project and ends its hold', () => {
  const handler = sliceBetween(indexSource, "if ($action === 'cancel_project') {", "if ($action === 'delete_user') {");
  assert.match(handler, /\$cancelsReleaseHold = \$status === 'completed' && portalProjectReleaseHoldActive\(\$manifest\);/);
  assert.match(handler, /if \(!\$cancelsReleaseHold && in_array\(\$status, \['completed',/);
  assert.match(handler, /\$patch\['delivery_hold_status'\] = 'cancelled';/);
  assert.match(handler, /'release_hold' => \[\s*'status' => 'cancelled'/);
});

const php = spawnSync('php', ['-v'], { encoding: 'utf8' });
test('portalProjectReleaseHoldActive reads the hold like the release job does', { skip: php.status !== 0 && 'php not installed' }, () => {
  const fn = sliceBetween(indexSource, 'function portalProjectReleaseHoldActive(', '\nfunction ');
  const now = 1_800_000_000;
  const future = new Date((now + 3600) * 1000).toISOString();
  const past = new Date((now - 60) * 1000).toISOString();
  const cases = [
    [{ delivery_hold_status: 'holding', delivery_hold_scheduled_release_at: future }, true],
    [{ delivery: { release_hold: { status: 'holding', scheduled_release_at: future } } }, true],
    [{ delivery_hold_status: 'holding', delivery_hold_scheduled_release_at: past }, false],
    [{ delivery_hold_status: 'released', delivery_hold_scheduled_release_at: future }, false],
    [{ delivery_hold_status: 'cancelled', delivery: { release_hold: { status: 'holding', scheduled_release_at: future } } }, false],
    [{ delivery_hold_status: 'holding' }, false],
    [{}, false]
  ];
  const script = `${fn}\n$cases = json_decode(stream_get_contents(STDIN), true);\n`
    + `echo json_encode(array_map(fn($m) => portalProjectReleaseHoldActive($m, ${now}), $cases));`;
  const result = spawnSync('php', ['-r', script], { input: JSON.stringify(cases.map(([m]) => m)), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout), cases.map(([, expected]) => expected));
});
