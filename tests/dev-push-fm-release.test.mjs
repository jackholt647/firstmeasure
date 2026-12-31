// FM-500: fm-release activates a Node server release with its cluster primary's rolling replace (FM-389) when the
// running primary supports it, so a dev push never leaves nginx and the load balancer without a server; it restarts
// otherwise, and a restart systemd reports failed is left to readiness rather than failing the release at once.
// Runs the real tools/dev-push/host/fm-release.py against a fake host: releases under a temp root, fake systemctl,
// journalctl and /proc, and a local HTTP server standing in for Node's readiness.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HELPER = path.join(import.meta.dirname, '..', 'tools', 'dev-push', 'host', 'fm-release.py');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const SUPERVISOR = '// built server\nconst ROLLING_REPLACE = "v1-rolling-replace";\n';
const SERVICE = 'firstmeasure-development-web.service';
const STANDBY = 'firstmeasure-development-web-standby.service';

function release(releases, id, server) {
  const dir = path.join(releases, id);
  fs.mkdirSync(path.join(dir, 'public/v1/dist/src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'public/v1/dist/src/server.js'), server);
  fs.writeFileSync(path.join(dir, 'release.env'), `RELEASE_ID=${id}\n`);
  fs.writeFileSync(path.join(dir, 'dev-push-release.json'), JSON.stringify({ release_id: id, router: true }));
}

// journal: what the primary logs after the Nth SIGHUP ('complete' or 'failed'); restartCode: what `systemctl restart` exits with.
// standby: the role has the standby copy of the API on its own port; each service then answers for the release it was
// last restarted onto (not for `current`), and `notReady` lists releases a service never becomes ready on.
async function fakeHost({ newServer = SUPERVISOR, journal = ['complete'], children = true, restartCode = 0, standby = false, unreadable = false, notReady = {}, runs = 'dist/src/server.js' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm500-release-'));
  const root = path.join(tmp, 'opt');
  const releases = path.join(root, 'releases');
  release(releases, A, SUPERVISOR);
  release(releases, B, newServer);
  fs.symlinkSync(path.join(releases, A), path.join(root, 'current'));
  const state = path.join(tmp, 'state');
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'main'), A);
  fs.writeFileSync(path.join(state, 'standby'), A);
  const answerFor = which => (request, response) => {
    const id = standby ? fs.readFileSync(path.join(state, which), 'utf8').trim() : path.basename(fs.realpathSync(path.join(root, 'current')));
    const ok = !(notReady[which] || []).includes(id);
    response.end(JSON.stringify({ ok, release_id: id, data_environment: 'development', outbound_safety: { ok: true, enforced: true } }));
  };
  const server = http.createServer(answerFor('main'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const second = http.createServer(answerFor('standby'));
  await new Promise(resolve => second.listen(0, '127.0.0.1', resolve));
  const proc = path.join(tmp, 'proc');
  fs.mkdirSync(path.join(proc, '77/task/77'), { recursive: true });
  fs.symlinkSync(path.join(releases, A, 'public/v1'), path.join(proc, '77/cwd'));
  fs.writeFileSync(path.join(proc, '77/task/77/children'), children ? '78 79 ' : '');
  fs.writeFileSync(path.join(proc, '77/cmdline'), ['/usr/bin/node', '--experimental-sqlite', runs, ''].join('\0'));
  fs.writeFileSync(path.join(proc, '77/environ'), ['FIRSTMEASURE_DATA_ENVIRONMENT=development', `V1_PORT=${server.address().port}`, `RELEASE_ID=${A}`].join('\0'));
  fs.mkdirSync(path.join(proc, '88/task/88'), { recursive: true });
  fs.symlinkSync(path.join(releases, A, 'public/v1'), path.join(proc, '88/cwd'));
  fs.writeFileSync(path.join(proc, '88/task/88/children'), '89 ');
  fs.writeFileSync(path.join(proc, '88/cmdline'), ['/usr/bin/node', '--experimental-sqlite', runs, ''].join('\0'));
  fs.writeFileSync(path.join(proc, '88/environ'), ['FIRSTMEASURE_DATA_ENVIRONMENT=development', `V1_PORT=${second.address().port}`, `RELEASE_ID=${A}`].join('\0'));
  const config = path.join(tmp, 'role.json');
  fs.writeFileSync(config, JSON.stringify({ role: 'web', releases_root: releases, services: [SERVICE], reload: ['php8.3-fpm.service'], readiness: 'http', ...(standby ? { standby: { service: STANDBY } } : {}) }));
  const events = path.join(tmp, 'restarts.log');
  fs.writeFileSync(events, '');
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(tmp, 'systemctl.log');
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(bin, 'systemctl'), `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(log)}
case "$1" in
  is-active) exit 0 ;;
  show) if [[ "$2" == ${STANDBY} ]]; then echo 88; else echo 77; fi ;;
  restart)
    if [[ ${standby ? 1 : 0} == 1 ]]; then
      # The service now runs the release \`current\` names. Logged with what the OTHER service was running at that moment.
      if [[ "$2" == ${STANDBY} ]]; then me=standby; other=main; pid=88; else me=main; other=standby; pid=77; fi
      id="$(basename "$(readlink -f ${JSON.stringify(path.join(root, 'current'))})")"
      echo "$me $id $(cat ${JSON.stringify(state)}/$other)" >> ${JSON.stringify(events)}
      printf %s "$id" > ${JSON.stringify(state)}/$me
      ln -sfn ${JSON.stringify(releases)}/$id/public/v1 ${JSON.stringify(proc)}/$pid/cwd
    fi
    exit ${restartCode} ;;
  kill) # a rolling replace: the primary's workers now run the release current names
    if [[ ${standby ? 1 : 0} == 1 ]]; then printf %s "$(basename "$(readlink -f ${JSON.stringify(path.join(root, 'current'))})")" > ${JSON.stringify(state)}/main; fi
    exit 0 ;;
  reload) exit 0 ;;
  *) exit 9 ;;
esac
`, { mode: 0o755 });
  // Each SIGHUP's outcome names the release `current` pointed at when the journal is read.
  fs.writeFileSync(path.join(bin, 'journalctl'), `#!/usr/bin/env bash
outcomes=(${journal.join(' ')})
n=0
while read -r line; do
  [[ "$line" == kill* ]] || continue
  outcome="\${outcomes[$n]:-complete}"; n=$((n+1))
done < ${JSON.stringify(log)}
if (( n == 0 )); then ${unreadable ? 'grep -q systemd-journald ' + JSON.stringify(log) + ' || echo "No journal files were found." >&2' : ':'}; exit 0; fi
id="$(basename "$(readlink -f ${JSON.stringify(path.join(root, 'current'))})")"
if [[ "$outcome" == complete ]]; then echo "v1 HTTP cluster rolling replace complete: release=$id in 1234 ms."
else echo "v1 HTTP cluster rolling replace failed: the new worker exited before it was ready; the remaining workers keep release x."; fi
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'lsattr'), '#!/usr/bin/env bash\necho "--------------e------- $2"\n', { mode: 0o755 });
  return {
    calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(line => line && !line.startsWith('show') && !line.startsWith('is-active')),
    current: () => path.basename(fs.realpathSync(path.join(root, 'current'))),
    running: which => fs.readFileSync(path.join(state, which), 'utf8').trim(),
    // [service restarted, release it moved onto, release the other service was running then]
    restarts: () => fs.readFileSync(events, 'utf8').trim().split('\n').filter(Boolean).map(line => line.split(' ')),
    run: (...args) => new Promise(done => {
      const child = spawn('python3', [HELPER, ...args], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FM_RELEASE_ROOT: root, FM_RELEASE_CONFIG: config, FM_RELEASE_PROC: proc,
          FM_RELEASE_LOCK: path.join(tmp, 'fm-release.lock'), FM_RELEASE_AWAITING: path.join(tmp, 'awaiting-release'), FM_RELEASE_ROLLING_TIMEOUT: '20', FM_RELEASE_STANDBY_TIMEOUT: '3', FM_RELEASE_READY_TIMEOUT: '3' }
      });
      let out = '';
      child.stdout.on('data', chunk => { out += chunk; });
      child.stderr.on('data', chunk => { out += chunk; });
      child.on('close', status => {
        server.close();
        second.close();
        let answer = {};
        try { answer = JSON.parse(out.trim().split('\n').at(-1)); } catch { /* reported below */ }
        done({ status, out, answer });
      });
    })
  };
}

const SIGHUP = `kill --kill-whom=main --signal=SIGHUP ${SERVICE}`;

test('a release with the running primary\'s server.js hands over by rolling replace, never restarting Node', async () => {
  const host = await fakeHost();
  const { status, out, answer } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 0, out);
  assert.deepEqual(answer.rolling, [SERVICE]);
  assert.equal(host.current(), B);
  assert.deepEqual(host.calls(), [SIGHUP, 'reload php8.3-fpm.service']);
});

test('a node whose journal cannot be read has journald restarted first, so the hand-over is seen', async () => {
  const host = await fakeHost({ unreadable: true });
  const { status, out, answer } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 0, out);
  assert.deepEqual(answer.rolling, [SERVICE]);
  assert.deepEqual(host.calls(), ['restart systemd-journald', SIGHUP, 'reload php8.3-fpm.service']);
});

test('a release that changes the primary (server.js) restarts as before', async () => {
  const host = await fakeHost({ newServer: `${SUPERVISOR}// changed\n` });
  const { status, out, answer } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 0, out);
  assert.deepEqual(answer.rolling, []);
  assert.deepEqual(host.calls(), [`restart ${SERVICE}`, 'reload php8.3-fpm.service']);
});

test('a process that is not a cluster primary restarts', async () => {
  const host = await fakeHost({ children: false });
  const { status, out } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 0, out);
  assert.deepEqual(host.calls(), [`restart ${SERVICE}`, 'reload php8.3-fpm.service']);
});

test('the background worker restarts even while it has a child process of its own', async () => {
  const host = await fakeHost({ runs: 'dist/src/firstmeasure_worker.js' });
  const { status, out } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 0, out);
  assert.deepEqual(host.calls(), [`restart ${SERVICE}`, 'reload php8.3-fpm.service']);
});

test('a failed rolling replace rolls back by rolling replace too', async () => {
  const host = await fakeHost({ journal: ['failed', 'complete'] });
  const { status, out, answer } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 1, out);
  assert.match(answer.error, /rolling replace failed/);
  assert.equal(answer.rolled_back, true, out);
  assert.equal(host.current(), A);
  assert.deepEqual(host.calls(), [SIGHUP, SIGHUP, 'reload php8.3-fpm.service']);
});

test('a restart systemd reports failed is judged by readiness, not failed at once', async () => {
  // The dev worker's start preflight sometimes hits a hung Spaces call: systemd retries it, and fm-release waits.
  const host = await fakeHost({ newServer: `${SUPERVISOR}// changed\n`, restartCode: 1 });
  const { status, out } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 0, out);
  assert.equal(host.current(), B);
});

test('rollback (the router putting a role back) hands over by rolling replace', async () => {
  const host = await fakeHost();
  const { status, out } = await host.run('rollback', 'platform', B);
  assert.equal(status, 0, out);
  assert.equal(host.current(), B);
  assert.deepEqual(host.calls(), [SIGHUP, 'reload php8.3-fpm.service']);
});

// ---- Standby handover (scaling audit 2026-12-04): a restart of the main service never leaves both ports down.
const CHANGED = `${SUPERVISOR}// changed\n`;

/** Every restart happened while the other service was serving a release it is ready on: nginx always had an upstream. */
function assertNeverBothDown(host, notReady = {}) {
  for (const [service, release, other] of host.restarts()) {
    const otherName = service === 'main' ? 'standby' : 'main';
    assert.ok(!(notReady[otherName] || []).includes(other), `${service} was restarted onto ${release} while ${otherName} was not ready (on ${other})`);
  }
}

test('with a standby, a release that changes server.js moves the standby first and restarts main only once it is ready', async () => {
  const host = await fakeHost({ newServer: CHANGED, standby: true });
  const { status, out, answer } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 0, out);
  assert.deepEqual(answer.handover, [SERVICE]);
  assert.deepEqual(answer.rolling, []);
  assert.deepEqual(host.calls(), [`restart ${STANDBY}`, `restart ${SERVICE}`, 'reload php8.3-fpm.service']);
  // When main went down, the standby was already serving the new release.
  assert.deepEqual(host.restarts(), [['standby', B, A], ['main', B, B]]);
  assert.deepEqual([host.current(), host.running('main'), host.running('standby')], [B, B, B]);
  assertNeverBothDown(host);
});

test('a standby that never gets ready on the release aborts: main is not restarted and keeps serving the old release', async () => {
  const notReady = { standby: [B] };
  const host = await fakeHost({ newServer: CHANGED, standby: true, notReady });
  const { status, out, answer } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 1, out);
  assert.match(answer.error, /standby not ready/);
  assert.equal(answer.rolled_back, true);
  assert.equal(answer.main_restarted, false);
  assert.equal(answer.standby_error, null, 'the standby is back on the old release');
  assert.ok(!host.calls().includes(`restart ${SERVICE}`), out);
  assert.deepEqual(host.calls(), [`restart ${STANDBY}`, `restart ${STANDBY}`, 'reload php8.3-fpm.service']);
  assert.deepEqual([host.current(), host.running('main'), host.running('standby')], [A, A, A]);
  assertNeverBothDown(host, notReady);
});

test('main failing to start on the release is put back while the standby keeps serving; the standby follows last', async () => {
  const notReady = { main: [B] };
  const host = await fakeHost({ newServer: CHANGED, standby: true, notReady });
  const { status, out, answer } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 1, out);
  assert.equal(answer.rolled_back, true, out);
  // Forward: standby, then main. Back: main first (the standby is what serves), then the standby.
  assert.deepEqual(host.restarts().map(([service, release]) => `${service} ${release}`), [`standby ${B}`, `main ${B}`, `main ${A}`, `standby ${A}`]);
  assert.deepEqual([host.current(), host.running('main'), host.running('standby')], [A, A, A]);
  // At no restart was the other service down or unready: main was only ever restarted with the standby ready, and
  // the standby only with main ready.
  const [, , backMain, backStandby] = host.restarts();
  assert.equal(backMain[2], B, 'the standby (ready on the new release) served while main went back');
  assert.equal(backStandby[2], A, 'main was back on the old release before the standby moved');
});

test('with a standby, a release the primary can roll onto still hands over by rolling replace and restarts nothing', async () => {
  const host = await fakeHost({ standby: true });
  const { status, out, answer } = await host.run('activate', 'platform', B, '--expect', A);
  assert.equal(status, 0, out);
  assert.deepEqual(answer.rolling, [SERVICE]);
  assert.deepEqual(answer.handover, []);
  assert.deepEqual(host.calls(), [SIGHUP, 'reload php8.3-fpm.service']);
});

test('rollback with a standby goes the same way: standby first, then main', async () => {
  const host = await fakeHost({ newServer: CHANGED, standby: true });
  const { status, out } = await host.run('rollback', 'platform', B);
  assert.equal(status, 0, out);
  assert.deepEqual(host.calls(), [`restart ${STANDBY}`, `restart ${SERVICE}`, 'reload php8.3-fpm.service']);
  assertNeverBothDown(host);
});
