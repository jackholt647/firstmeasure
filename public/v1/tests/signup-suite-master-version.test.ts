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

test("a master's version follows the configuration a company is made from, so a switch change rebuilds it", () => {
  const before = masters.masterVersion();
  assert.equal(before, masters.masterVersion(), "stable while nothing changes");
  assert.ok(before.startsWith(`${masters.generatorVersion()}.`), "the generator's code is part of it");

  const workflow = library.libraryEntries("sandbox_configuration")[0];
  assert.ok(workflow, "a signup workflow is in the snapshot");
  edit("sandbox_configuration", workflow.id, (data) => { data.description = `${String(data.description || "")} (switch turned on)`; });
  const afterSwitch = masters.masterVersion();
  assert.notEqual(afterSwitch, before, "editing the signup workflow changes the version");

  const live = library.libraryEntries("guided_experience")[0];
  if (live) {
    edit("guided_experience", live.id, (data) => { data.title = `${String(data.title || "")} (reworded)`; });
    assert.equal(masters.masterVersion(), afterSwitch, "a kind read live does not rebuild the master");
  }
});
