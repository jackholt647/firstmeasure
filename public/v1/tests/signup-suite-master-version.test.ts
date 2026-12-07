import assert from "node:assert/strict";
import test from "node:test";

const library = await import("../config-library/library.js");
const { contentHash } = await import("../config-library/canonical.js");
const masters = await import("../signup-suite/master.js");

function edit(kind: string, id: string, change: (data: Record<string, unknown>) => void) {
  const current = library.libraryEntry(kind, id);
  assert.ok(current, `${kind}/${id} is in the snapshot`);
  const data = JSON.parse(JSON.stringify(current.data)) as Record<string, unknown>;
  change(data);
  library.applyLibraryChange({ ...current, data: data as never, revision: current.revision + 1, sha256: contentHash(data as never) });
}

test("a master's version follows the templates a company is made from, not the configuration a copy is given at launch", () => {
  const before = masters.masterVersion();
  assert.equal(before, masters.masterVersion(), "stable while nothing changes");
  assert.ok(before.startsWith(`${masters.generatorVersion()}.`), "the generator's code is part of it");

  const workflow = library.libraryEntries("sandbox_configuration")[0];
  assert.ok(workflow, "a signup workflow is in the snapshot");
  edit("sandbox_configuration", workflow.id, (data) => { data.description = `${String(data.description || "")} (switch turned on)`; });
  assert.equal(masters.masterVersion(), before, "a signup workflow edit reaches copies at launch: no rebuild");

  const template = library.libraryEntries("scope_template")[0];
  assert.ok(template, "a scope template is in the snapshot");
  edit("scope_template", template.id, (data) => { data.description = `${String(data.description || "")} (another step)`; });
  const afterTemplate = masters.masterVersion();
  assert.notEqual(afterTemplate, before, "editing a template a company is made from changes the version");

  const live = library.libraryEntries("guided_experience")[0];
  if (live) {
    edit("guided_experience", live.id, (data) => { data.title = `${String(data.title || "")} (reworded)`; });
    assert.equal(masters.masterVersion(), afterTemplate, "a kind read live does not rebuild the master");
  }
});

test("a master is matched by its sample data, so editing a preset's switches, setups or steps keeps it", () => {
  const plan = { workflow_id: "swf_x", incoming: {}, signup: { variables: {}, app_flags: { "crew.field_payments": false }, settings: {} },
    setup: { setups: [], steps: [], synthetic: { company: "roofing", categories: { projects: true }, trades: {} } } };
  const key = masters.masterKey(plan);
  assert.match(key, /^v2\./);
  const switched = { ...plan, signup: { ...plan.signup, app_flags: { "crew.field_payments": true } }, setup: { ...plan.setup, steps: [{ action: "x.y", input: {} }] } };
  assert.equal(masters.masterKey(switched), key, "switches and steps are given to a copy at launch");
  assert.notEqual(masters.legacyMasterKey(switched), masters.legacyMasterKey(plan), "the old key followed the whole plan");
  assert.deepEqual(masters.planKeys(plan), [key, masters.legacyMasterKey(plan)], "a master built before still serves");
  const fewerTrades = { ...plan, setup: { ...plan.setup, synthetic: { ...plan.setup.synthetic, trades: { siding: false } } } };
  assert.notEqual(masters.masterKey(fewerTrades), key, "different sample data is a different company");
  assert.notEqual(masters.masterKey({ ...plan, workflow_id: "swf_y" }), key, "a different signup workflow is a different company");
});
