import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// Edit mode's real target adapters (edit-mode/adapters.ts): a slot overlay published through the slot library's one
// writer (saveSlotOverlay, platform_slot_overlays), its checks as the publisher, and flow presentation overrides checked
// by the flow library (presentationIssues) and kept in ui_overlays.
const dir = await mkdtemp(path.join(os.tmpdir(), "edit-mode-adapters-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), INTERNAL_STORAGE_ROOT: path.join(dir, "internal"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await (await import("../edit-mode/store.js")).closeEditModeStore(); await (await import("../platform/slots/store.js")).closeSlotOverlayStore(); await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_em_adapters";
const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", identity: { email: "owner@sandbox.test" }, user: { name: "Owner" }, organization: { data: {} } } as any;

test("slot overlays and flow presentation publish through their libraries' own writers and checks", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ORG, name: "Sandbox", metadata: { sandbox_test_org: true, sandbox_instance_id: "sb_em" } });
  (await import("../edit-mode/adapters.js")).registerEditModeAdapters();
  const service = await import("../edit-mode/service.js");
  const { readSlotOverlay } = await import("../platform/slots/store.js");
  const { readUiOverlays } = await import("../edit-mode/targets.js");
  const slot = "slot:projects.header.end";
  const publish = async (ops: any[]) => {
    const current = (await service.getDraft(owner)).draft;
    const saved = await service.putDraft(owner, { expected_revision: current.revision, ops });
    return service.publishDraft(owner, { draft_revision: saved.draft.revision });
  };
  const refused = async (ops: any[], pattern: RegExp) => {
    await assert.rejects(publish(ops), (e: any) => e.code === "edit_mode_invalid" && pattern.test(JSON.stringify(e.details)), pattern.source);
    const current = (await service.getDraft(owner)).draft;
    await service.putDraft(owner, { expected_revision: current.revision, ops: [] });
  };

  // A slot: a built-in button relabelled and moved, a button added with an https link; stored by the slot library.
  const done = await publish([
    { id: "1", target: slot, op: "set", path: ["changes", "settings", "label"], value: "Project settings" },
    { id: "2", target: slot, op: "set", path: ["added", "@org:docs", "kind"], value: "button" },
    { id: "3", target: slot, op: "set", path: ["added", "@org:docs", "label"], value: "Help" },
    { id: "4", target: slot, op: "set", path: ["added", "@org:docs", "action"], value: { type: "route", route: { url: "https://1m8.ai/help" } } }
  ]);
  assert.equal(done.changeset!.targets[0]!.label, "My Projects views and actions", "the slot's own label");
  const stored = await readSlotOverlay(ORG, "projects.header.end");
  assert.equal(stored!.revision, 1);
  assert.deepEqual(stored!.changes, { settings: { label: "Project settings" } });
  assert.equal(stored!.added[0]!.id, "org:docs");
  // The slot library's checks and the publisher's own: nothing into Settings, flows real and published, actions runnable.
  await refused([{ id: "a", target: slot, op: "set", path: ["changes", "views", "group"], value: "settings" }], /settings/);
  await refused([{ id: "a", target: slot, op: "set", path: ["added", "@org:x", "kind"], value: "button" }, { id: "b", target: slot, op: "set", path: ["added", "@org:x", "label"], value: "Go" }, { id: "c", target: slot, op: "set", path: ["added", "@org:x", "action"], value: { type: "route", route: { url: "javascript:alert(1)" } } }], /url|https|link|route/i);
  await refused([{ id: "a", target: slot, op: "set", path: ["added", "@org:x", "kind"], value: "button" }, { id: "b", target: slot, op: "set", path: ["added", "@org:x", "label"], value: "Go" }, { id: "c", target: slot, op: "set", path: ["added", "@org:x", "action"], value: { type: "action", action_id: "nothing.real" } }], /nothing\.real/);
  await refused([{ id: "a", target: "slot:not.declared", op: "set", path: ["changes", "x", "hidden"], value: true }], /does not exist/);
  // Revert goes back through the slot library's writer too.
  const reverted = await service.revertChangeset(owner, done.changeset!.id, {});
  assert.equal(reverted.changeset.targets[0]!.after, null);
  const afterRevert = await readSlotOverlay(ORG, "projects.header.end");
  assert.ok(!afterRevert || (!afterRevert.added.length && !Object.keys(afterRevert.changes).length), "back to the defaults");

  // Flow presentation: the flow library's checks; stored in ui_overlays for the player's presentation source.
  await publish([{ id: "f", target: "flows:workflow", op: "set", path: ["id"], value: "panel" }]);
  assert.deepEqual((await readUiOverlays(ORG, "flows"))["flows:workflow"]!.value, { id: "panel" });
  await refused([{ id: "f", target: "flows:workflow", op: "set", path: ["id"], value: "neon" }], /no style/);
  await refused([{ id: "f", target: "flows:workflow", op: "set", path: ["params", "nonsense"], value: 1 }], /not a setting/);
  await refused([{ id: "f", target: "flows:everything", op: "set", path: ["id"], value: "panel" }], /does not exist/);
  await refused([{ id: "f", target: "flow:flow_missing", op: "set", path: ["id"], value: "panel" }], /does not exist/);
});
