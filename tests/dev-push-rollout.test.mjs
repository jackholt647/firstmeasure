// A release across a fleet of web nodes (tools/dev-push/router/rollout.mjs): web nodes move in waves, a wave only
// after the one before is ready, never every web node at once; the first failed readiness stops the rollout and the
// nodes not reached keep serving the release they had. The node list is data (DEV_PUSH_INVENTORY).
// A simulated fleet stands in for the hosts: a node is out of service while it activates.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { failedRoles, rolloutWaves, runWaves, waveSize } from '../tools/dev-push/router/rollout.mjs';
import { INVENTORY, loadInventory } from '../tools/dev-push/router/hosts.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const webNames = count => Array.from({ length: count }, (_, index) => (index ? `web-${index + 1}` : 'web'));

/** Nodes on release "old"; activating one takes it out of service for a few ticks. `broken`: nodes that never get ready. */
function fleet(roles, { broken = [] } = {}) {
  const nodes = Object.fromEntries(roles.map(role => [role, { release: 'old', serving: true }]));
  const web = roles.filter(role => role === 'web' || role.startsWith('web-'));
  const seen = { order: [], minWebServing: web.length, maxWebOut: 0 };
  const note = () => {
    const serving = web.filter(role => nodes[role].serving).length;
    seen.minWebServing = Math.min(seen.minWebServing, serving);
    seen.maxWebOut = Math.max(seen.maxWebOut, web.length - serving);
  };
  const move = (to, failing) => async role => {
    seen.order.push(role);
    nodes[role].serving = false;
    note();
    await tick(); await tick(); await tick();
    if (failing.includes(role)) { // fm-release puts the node back itself
      nodes[role].serving = true;
      return { ok: false, rolled_back: true, error: `${role} not ready` };
    }
    nodes[role].release = to;
    nodes[role].serving = true;
    return { ok: true };
  };
  return { nodes, seen, web, activate: move('new', broken), rollback: move('old', []) };
}

test('a wave is one web node by default, a fraction when asked, and never every web node', () => {
  assert.equal(waveSize(1), 1);
  assert.equal(waveSize(2), 1);
  assert.equal(waveSize(20), 1);
  assert.equal(waveSize(20, 0.25), 5);
  assert.equal(waveSize(4, 0.25), 1);
  assert.equal(waveSize(3, 1), 2, 'even "all at once" leaves one node serving');
  assert.equal(waveSize(2, 1), 1);
  assert.equal(waveSize(8, 'nonsense'), 1);
  assert.equal(waveSize(0), 0);
});

test('other roles go with the first web wave; web nodes follow in order', () => {
  assert.deepEqual(rolloutWaves(['web', 'worker', 'legacy']), [['worker', 'legacy', 'web']]);
  assert.deepEqual(rolloutWaves(['web', 'worker', 'legacy', 'web-2', 'web-3']), [['worker', 'legacy', 'web'], ['web-2'], ['web-3']]);
  assert.deepEqual(rolloutWaves([...webNames(8), 'worker'], { fraction: 0.25 }), [['worker', 'web', 'web-2'], ['web-3', 'web-4'], ['web-5', 'web-6'], ['web-7', 'web-8']]);
  assert.deepEqual(rolloutWaves(['worker', 'legacy']), [['worker', 'legacy']]);
  assert.deepEqual(rolloutWaves(['web', 'web-2', 'worker'], { together: true }), [['web', 'web-2', 'worker']], 'a release that restarts nothing');
  assert.deepEqual(rolloutWaves([]), []);
});

for (const [count, fraction] of [[2, 0], [3, 0], [20, 0], [20, 0.25], [7, 0.5], [5, 1]]) {
  test(`${count} web nodes at fraction ${fraction}: never zero live upstreams, never fewer serving than the wave allows`, async () => {
    const roles = [...webNames(count), 'worker', 'legacy'];
    const sim = fleet(roles);
    const waves = rolloutWaves(roles, { fraction });
    const { results, stopped } = await runWaves(waves, sim.activate);
    assert.equal(stopped, false);
    assert.deepEqual(failedRoles(results), []);
    assert.ok(roles.every(role => sim.nodes[role].release === 'new'));
    assert.ok(sim.seen.minWebServing >= 1, `web nodes serving fell to ${sim.seen.minWebServing}`);
    assert.ok(sim.seen.maxWebOut <= waveSize(count, fraction), `${sim.seen.maxWebOut} web nodes were out at once`);
    if (!fraction) assert.equal(sim.seen.minWebServing, count - 1, 'one at a time keeps N-1 serving');
    // Ordering: a node of a later wave never starts before every node of the wave before finished.
    assert.deepEqual(sim.seen.order.filter(role => sim.web.includes(role)), waves.flat().filter(role => sim.web.includes(role)));
  });
}

test('a wave waits for the wave before it', async () => {
  const events = [];
  await runWaves([['web'], ['web-2'], ['web-3']], async role => {
    events.push(`start ${role}`);
    await tick(); await tick();
    events.push(`ready ${role}`);
    return { ok: true };
  });
  assert.deepEqual(events, ['start web', 'ready web', 'start web-2', 'ready web-2', 'start web-3', 'ready web-3']);
});

test('a failed readiness stops the rollout: nodes not reached keep serving the old release', async () => {
  const roles = [...webNames(5), 'worker', 'legacy'];
  const sim = fleet(roles, { broken: ['web-2'] });
  const lines = [];
  const { results, stopped } = await runWaves(rolloutWaves(roles), sim.activate, { log: line => lines.push(line) });
  assert.equal(stopped, true);
  assert.deepEqual(failedRoles(results), ['web-2']);
  assert.deepEqual(sim.seen.order.filter(role => role.startsWith('web')), ['web', 'web-2'], 'web-3..5 were never touched');
  for (const role of ['web-3', 'web-4', 'web-5']) {
    assert.deepEqual({ ...results[role], error: undefined }, { ok: false, skipped: true, rolled_back: true, error: undefined });
    assert.deepEqual(sim.nodes[role], { release: 'old', serving: true });
  }
  assert.deepEqual(sim.nodes['web-2'], { release: 'old', serving: true }, 'the failed node put itself back');
  assert.ok(sim.seen.minWebServing >= 4);
  assert.match(lines.join('\n'), /wave 2 of 5: web-2/);

  // The lane then puts back what moved, in the same waves: again never more than one web node out.
  const moved = roles.filter(role => results[role].ok);
  assert.deepEqual(moved.sort(), ['legacy', 'web', 'worker']);
  const back = await runWaves(rolloutWaves(roles), async role => (results[role].ok ? sim.rollback(role) : { ok: true }), { forgive: async () => true });
  assert.equal(back.stopped, false);
  assert.ok(roles.every(role => sim.nodes[role].release === 'old' && sim.nodes[role].serving));
  assert.ok(sim.seen.minWebServing >= 4);
});

test('the only web node failing leaves it on the old release (fm-release puts it back) and reports it', async () => {
  const sim = fleet(['web', 'worker', 'legacy'], { broken: ['web'] });
  const { results, stopped } = await runWaves(rolloutWaves(['web', 'worker', 'legacy']), sim.activate);
  assert.equal(stopped, true);
  assert.deepEqual(failedRoles(results), ['web']);
  assert.deepEqual(sim.nodes.web, { release: 'old', serving: true });
});

test('a pool node that vanished mid-release is left out and the rollout goes on', async () => {
  const roles = webNames(4);
  const sim = fleet(roles, { broken: ['web-2'] });
  const asked = [];
  const { results, stopped } = await runWaves(rolloutWaves(roles), sim.activate, { forgive: async failed => { asked.push(failed); return true; } });
  assert.equal(stopped, false);
  assert.deepEqual(asked, [['web-2']]);
  assert.equal(results['web-2'].left_out, true);
  assert.deepEqual(failedRoles(results), []);
  assert.deepEqual(['web', 'web-3', 'web-4'].map(role => sim.nodes[role].release), ['new', 'new', 'new']);
});

test('an activation that throws is a failure of that node, not of the router', async () => {
  const { results, stopped } = await runWaves([['web'], ['web-2']], async role => { if (role === 'web') throw new Error('ssh: connection reset'); return { ok: true }; });
  assert.equal(stopped, true);
  assert.match(results.web.error, /connection reset/);
  assert.equal(results['web-2'].skipped, true);
});

test('the node list is data: DEV_PUSH_INVENTORY replaces the built-in list, and a bad file is refused', () => {
  assert.equal(loadInventory(''), INVENTORY);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-push-inventory-'));
  const file = path.join(dir, 'inventory.json');
  const list = { web: { address: 'root@10.0.0.1' }, 'web-2': { address: 'root@10.0.0.2' }, 'web-3': { address: 'root@10.0.0.3' }, worker: { address: 'root@10.0.0.9' } };
  fs.writeFileSync(file, JSON.stringify(list));
  assert.deepEqual(loadInventory(file), list);
  assert.deepEqual(rolloutWaves(Object.keys(loadInventory(file))), [['worker', 'web'], ['web-2'], ['web-3']]);
  fs.writeFileSync(file, JSON.stringify({ web: { address: 'root@10.0.0.1 -oProxyCommand=x' } }));
  assert.throws(() => loadInventory(file), /needs "address"/);
  fs.writeFileSync(file, JSON.stringify({ 'Web One': { address: 'root@10.0.0.1' } }));
  assert.throws(() => loadInventory(file), /bad role name/);
  fs.writeFileSync(file, '{}');
  assert.throws(() => loadInventory(file), /no roles/);
  fs.rmSync(dir, { recursive: true, force: true });
});
