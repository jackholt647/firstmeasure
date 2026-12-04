// GP-518: the project window's green Value pill showed $0 on nearly every project. The portal never loads the shared
// priority-fields library, so the header is drawn by project-request/app.js itself, and its projectTagTotal guessed a
// total from project record fields and legacy proposals, falling back to 0. The pill must show the project's published
// value (project-summary.value, priority_fields/publication.ts), read once per project, and hide when there is none.
// This runs the header's value functions from the shipped file against a stubbed publication client.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(repo, 'public/libraries/apps/project-request/app.js'), 'utf8');

function slice(from, to){
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `app.js still has ${from}`);
  return source.slice(start, end);
}

function harness(read){
  const reads = [], renders = [];
  const context = vm.createContext({
    window:{ PlatformAPI:{ publication:{ read:(orgId, ref) => { reads.push({ orgId, ref }); return read(ref); } } } },
    activeBaseProject:{ id:'p1', updated_at:'2026-12-01' },
    projectIdentity:(project) => String(project?.id || ''),
    projectOrgId:() => 'org1',
    moneyEnabled:() => true,
    renderProjectStageBar:() => renders.push(1)
  });
  vm.runInContext(slice('  const projectValueStates = new Map();', '  function projectTagDate(value){') + ';this.api={requestProjectValue,projectTagTotal,markProjectValueStale};', context);
  return { api:context.api, reads, renders, context };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('the pill reads the published project value once and hides when there is none', async () => {
  let amount = 11899.9;
  const { api, reads, renders, context } = harness(async () => ({ status:'ready', value:{ amount } }));
  assert.equal(api.projectTagTotal(), null, 'nothing is shown before the value arrives');
  api.requestProjectValue();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(reads[0].ref)), { provider:'project-summary', export:'value', target:{ scope:'project', organizationId:'org1', projectId:'p1' } });
  assert.equal(api.projectTagTotal(), 11899.9);
  assert.equal(renders.length, 1);
  // The 10 s header tick reuses it: no new read, no redraw.
  api.requestProjectValue(); api.requestProjectValue();
  await settle();
  assert.equal(reads.length, 1);
  assert.equal(renders.length, 1);
  // A money or document change reads it again; the same value does not redraw.
  api.markProjectValueStale('p1'); api.requestProjectValue();
  await settle();
  assert.equal(reads.length, 2);
  assert.equal(renders.length, 1);
  amount = null;
  api.markProjectValueStale('p1'); api.requestProjectValue();
  await settle();
  assert.equal(api.projectTagTotal(), null, 'no value hides the pill instead of showing $0');
  assert.equal(renders.length, 2);
  // A project change (new revision) reads it again too.
  amount = 0;
  context.activeBaseProject = { id:'p1', updated_at:'2026-12-02' };
  api.requestProjectValue();
  await settle();
  assert.equal(api.projectTagTotal(), 0, 'zero is a real value');
});

test('the pill is never guessed from the project record', () => {
  const total = slice('  function projectTagTotal(', '  function markProjectValueStale(');
  assert.doesNotMatch(total, /project\?\.|proposal|financials|contract_/);
  assert.match(source, /dollar_value: \{ value:projectTagTotal\(project\) == null \? ''/);
});
