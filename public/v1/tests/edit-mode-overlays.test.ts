import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// Edit mode on the server (edit-mode/*.ts): who may use it, drafts that are only the caller's, publish as one
// changeset through target adapters (a fake slot library and flow presentation kept in ui_overlays), the checks an
// adapter makes, rebase of different properties, 409 on the same property, all or nothing, history, revert, and the
// library destination for platform administrators only.
const dir = await mkdtemp(path.join(os.tmpdir(), "edit-mode-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), INTERNAL_STORAGE_ROOT: path.join(dir, "internal"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await (await import("../edit-mode/store.js")).closeEditModeStore(); await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const SANDBOX = "org_em_sandbox", PLAIN = "org_em_plain";
const person = (orgId: string, userId: string, email: string, name = userId) => ({ orgId, userId, role: "owner", permissions: { "*": true }, branchId: "default", identity: { email }, user: { name }, organization: { data: {} } }) as any;

// A slot library as slots-core will register it: declared slots, what each accepts, actions the publisher may run.
const SLOTS: Record<string, { emphasis: string[]; actions: string[]; max_added: number }> = {
  "project.header.actions": { emphasis: ["default", "primary", "quiet"], actions: ["flow", "action", "route", "url"], max_added: 4 }
};
const slotStore = new Map<string, { value: any; revision: number }>();
const libraryStore = new Map<string, { value: any; revision: number }>();
const PUBLISHED_FLOWS = new Set(["flow_closeout"]);
const RUNNABLE_ACTIONS = new Set(["projects.archive"]);
let failWrites = false;
function checkSlot(ctx: any, id: string, value: any) {
  const slot = SLOTS[id]!, errors: string[] = [];
  const items = [...(value.added || []), ...Object.values(value.changes || {})] as any[];
  for (const item of items) {
    if (item.label !== undefined && (typeof item.label !== "string" || item.label.length > 40 || /[<>]/.test(item.label))) errors.push("A label is at most 40 characters of plain text.");
    if (item.emphasis !== undefined && !slot.emphasis.includes(item.emphasis)) errors.push(`This slot does not draw ${item.emphasis} buttons.`);
    const action = item.action;
    if (!action) continue;
    if (!slot.actions.includes(action.type)) errors.push(`This slot does not take ${action.type} buttons.`);
    if (action.type === "flow" && !PUBLISHED_FLOWS.has(action.flow_id)) errors.push(`The flow ${action.flow_id} is not published.`);
    if (action.type === "action" && !(RUNNABLE_ACTIONS.has(action.action_id) && ctx.permissions["*"])) errors.push(`You may not run ${action.action_id}.`);
    if (action.type === "route" && action.route !== "project.materials") errors.push(`${action.route} is not a page.`);
    if (action.type === "url" && !/^https:\/\//.test(String(action.url))) errors.push("A link must start with https://.");
  }
  if ((value.added || []).length > slot.max_added) errors.push("Too many buttons.");
  return errors;
}

test("edit mode: access, drafts, publish, conflicts, history, revert and library defaults", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: SANDBOX, name: "Sandbox", metadata: { sandbox_test_org: true, sandbox_instance_id: "sb_1" } });
  await s.createOrganization({ id: PLAIN, name: "Plain" });
  const { saveInternalUser } = await import("../internal/storage.js");
  await saveInternalUser({ email: "admin@1m8.test", name: "Platform admin", role: "admin", status: "active" });
  const targets = await import("../edit-mode/targets.js"), service = await import("../edit-mode/service.js"), { editModeAccess } = await import("../edit-mode/access.js");
  const { env } = await import("../src/config/env.js");

  targets.registerEditTarget({
    prefix: "slot",
    label: () => "Project header buttons",
    exists: (_ctx, id) => !!SLOTS[id],
    read: async (orgId, id) => slotStore.get(`${orgId}/${id}`) ?? { value: null, revision: 0 },
    check: checkSlot,
    async write(ctx, id, value, expected) {
      if (failWrites) throw new Error("disk full");
      const key = `${ctx.orgId}/${id}`, current = slotStore.get(key)?.revision ?? 0;
      if (current !== expected) throw new (await import("../platform/errors.js")).PlatformError("slot_conflict", 409);
      slotStore.set(key, { value, revision: current + 1 });
      return { revision: current + 1 };
    },
    library: {
      read: async (id) => libraryStore.get(id) ?? { value: null, revision: 0 },
      async write(caller, id, value, expected) {
        assert.equal(caller.author.id, "admin@1m8.test", "the library writer is told who published");
        const current = libraryStore.get(id)?.revision ?? 0;
        assert.equal(current, expected);
        libraryStore.set(id, { value, revision: current + 1 });
        return { revision: current + 1 };
      }
    }
  });
  const STYLES = ["cards", "setup_sheet", "panel"];
  targets.registerEditTarget(targets.uiOverlayTarget({
    prefix: "flow",
    exists: (_ctx, id) => id === "flow_closeout",
    check: (_ctx, _id, value: any) => Object.entries(value.presentation || {}).flatMap(([key, v]) => key === "style" && !STYLES.includes(String(v)) ? [`${v} is not a style.`] : key === "size" && !["s", "m", "l", "full"].includes(String(v)) ? [`${v} is not a size.`] : [])
  }));

  const sandboxOwner = person(SANDBOX, "sb_owner", "owner@sandbox.test", "Jack");
  const sandboxOther = person(SANDBOX, "sb_ben", "ben@sandbox.test", "Ben");
  const admin = person(SANDBOX, "admin", "admin@1m8.test", "Platform admin");
  const plainOwner = person(PLAIN, "plain_owner", "owner@plain.test");

  // Who may use it.
  assert.deepEqual(await editModeAccess(sandboxOwner), { allowed: true, destinations: ["organization"] });
  assert.deepEqual(await editModeAccess(admin), { allowed: true, destinations: ["organization", "library"] });
  assert.deepEqual(await editModeAccess(plainOwner), { allowed: false, destinations: [], reason: "no_permission" });
  await assert.rejects(service.getDraft(plainOwner), (e: any) => e.statusCode === 403);
  await assert.rejects(service.putDraft(sandboxOwner, { destination: "library", ops: [] }), (e: any) => e.code === "edit_mode_library_denied", "library: platform administrators only");
  const was = env.dataEnvironment;
  (env as any).dataEnvironment = "production";
  try {
    assert.deepEqual(await editModeAccess(admin), { allowed: false, destinations: [], reason: "not_development" });
    for (const call of [() => service.getDraft(admin), () => service.putDraft(admin, { ops: [] }), () => service.publishDraft(admin, {}), () => service.history(admin, {}), () => service.revertChangeset(admin, "emc_x", {})]) {
      await assert.rejects(call(), (e: any) => e.statusCode === 404, "production: every route is a 404");
    }
  } finally { (env as any).dataEnvironment = was; }

  // Drafts: the caller's own, saved with a revision.
  const slot = "slot:project.header.actions", flow = "flow:flow_closeout";
  let draft = (await service.putDraft(sandboxOwner, { expected_revision: 0, ops: [
    { id: "1", target: slot, op: "set", path: ["changes", "close", "label"], value: "Ops Closeout" },
    { id: "2", target: slot, op: "set", path: ["added", "@org_new", "label"], value: "Order materials" },
    { id: "3", target: slot, op: "set", path: ["added", "@org_new", "action"], value: { type: "flow", flow_id: "flow_closeout" } },
    { id: "4", target: flow, op: "set", path: ["presentation", "style"], value: "cards" }
  ] })).draft;
  assert.equal(draft.revision, 1);
  assert.deepEqual(draft.bases[slot], { revision: 0, value: null }, "a base the browser did not send is the published value");
  assert.equal((await service.getDraft(sandboxOther)).draft.ops.length, 0, "another person's draft is not mine");
  await assert.rejects(service.putDraft(sandboxOwner, { expected_revision: 0, ops: [] }), (e: any) => e.code === "edit_mode_draft_conflict", "a stale tab cannot overwrite the draft");
  for (const bad of [{ target: "widget:x", op: "set", path: ["x"], value: 1 }, { target: slot, op: "set", path: ["__proto__", "x"], value: 1 }, { target: slot, op: "drop", path: ["x"] }, { target: slot, op: "set", path: ["x"] }]) {
    await assert.rejects(service.putDraft(sandboxOwner, { expected_revision: 1, ops: [bad] }), (e: any) => e.statusCode === 400, JSON.stringify(bad));
  }

  // Publish: one changeset, the draft emptied, both stores written.
  const first = await service.publishDraft(sandboxOwner, { draft_revision: 1, note: "Ops buttons" });
  assert.equal(first.changeset!.targets.length, 2);
  assert.deepEqual(first.changeset!.targets.map((t) => [t.target, t.revision_before, t.revision_after]), [[slot, 0, 1], [flow, 0, 1]]);
  assert.equal(first.draft.ops.length, 0);
  assert.deepEqual(slotStore.get(`${SANDBOX}/project.header.actions`)!.value, { changes: { close: { label: "Ops Closeout" } }, added: [{ id: "org_new", label: "Order materials", action: { type: "flow", flow_id: "flow_closeout" } }] });
  assert.deepEqual((await targets.readUiOverlays(SANDBOX))[flow], { value: { presentation: { style: "cards" } }, revision: 1 }, "flow presentation kept in ui_overlays");
  assert.deepEqual(Object.keys(await targets.readUiOverlays(PLAIN)), [], "another organization sees nothing");

  // Checks run as the publisher; a failing target refuses the whole publish.
  const refuse = async (ops: any[], pattern: RegExp, who = sandboxOwner) => {
    const current = await service.getDraft(who);
    const saved = await service.putDraft(who, { expected_revision: current.draft.revision, ops: [...ops, { id: "ok", target: flow, op: "set", path: ["presentation", "size"], value: "l" }] });
    await assert.rejects(service.publishDraft(who, { draft_revision: saved.draft.revision }), (e: any) => e.code === "edit_mode_invalid" && pattern.test(JSON.stringify(e.details)), pattern.source);
    assert.equal((await targets.readUiOverlays(SANDBOX))[flow]!.revision, 1, "nothing of a refused publish is written");
  };
  await refuse([{ id: "a", target: "slot:not.a.slot", op: "set", path: ["changes", "x", "hidden"], value: true }], /does not exist/);
  await refuse([{ id: "a", target: slot, op: "set", path: ["changes", "close", "emphasis"], value: "danger" }], /does not draw danger/);
  await refuse([{ id: "a", target: slot, op: "set", path: ["added", "@org_b", "action"], value: { type: "flow", flow_id: "flow_draft" } }], /not published/);
  await refuse([{ id: "a", target: slot, op: "set", path: ["added", "@org_b", "action"], value: { type: "action", action_id: "payroll.run" } }], /may not run/);
  await refuse([{ id: "a", target: slot, op: "set", path: ["added", "@org_b", "action"], value: { type: "route", route: "nowhere" } }], /not a page/);
  await refuse([{ id: "a", target: slot, op: "set", path: ["added", "@org_b", "action"], value: { type: "url", url: "javascript:alert(1)" } }], /https/);
  await refuse([{ id: "a", target: slot, op: "set", path: ["changes", "close", "label"], value: "<b>Close</b>" }], /plain text/);
  await refuse([{ id: "a", target: flow, op: "set", path: ["presentation", "style"], value: "neon" }], /not a style/);

  // A write that fails part way puts back what was already written.
  {
    const current = await service.getDraft(sandboxOwner);
    const saved = await service.putDraft(sandboxOwner, { expected_revision: current.draft.revision, ops: [
      { id: "f", target: flow, op: "set", path: ["presentation", "size"], value: "s" },
      { id: "s", target: slot, op: "set", path: ["changes", "archive", "hidden"], value: true }
    ] });
    failWrites = true;
    await assert.rejects(service.publishDraft(sandboxOwner, { draft_revision: saved.draft.revision }), /disk full/);
    failWrites = false;
    const flowNow = (await targets.readUiOverlays(SANDBOX))[flow]!;
    assert.deepEqual(flowNow.value, { presentation: { style: "cards" } }, "the flow written first is put back");
  }
  await service.putDraft(sandboxOwner, { expected_revision: (await service.getDraft(sandboxOwner)).draft.revision, ops: [] });

  // Concurrent edits: Ben and I start from the same revision.
  const base = slotStore.get(`${SANDBOX}/project.header.actions`)!;
  const mine = await service.putDraft(sandboxOwner, { expected_revision: (await service.getDraft(sandboxOwner)).draft.revision, ops: [{ id: "m1", target: slot, op: "set", path: ["changes", "close", "label"], value: "Close it out" }] });
  const bens = await service.putDraft(sandboxOther, { expected_revision: 0, ops: [{ id: "b1", target: slot, op: "set", path: ["changes", "archive", "hidden"], value: true }] });
  assert.equal(bens.draft.bases[slot]!.revision, base.revision);
  await service.publishDraft(sandboxOther, { draft_revision: bens.draft.revision, note: "Hide archive" });
  const rebased = await service.publishDraft(sandboxOwner, { draft_revision: mine.draft.revision });
  assert.deepEqual(slotStore.get(`${SANDBOX}/project.header.actions`)!.value.changes, { close: { label: "Close it out" }, archive: { hidden: true } }, "different properties: both stay");
  assert.equal(rebased.changeset!.targets[0]!.revision_before, base.revision + 1);
  // The same property: 409 naming it, with the current value to resolve against.
  const ben2 = await service.putDraft(sandboxOther, { expected_revision: (await service.getDraft(sandboxOther)).draft.revision, ops: [{ id: "b2", target: slot, op: "set", path: ["changes", "close", "label"], value: "Closeout" }] });
  const mine2 = await service.putDraft(sandboxOwner, { expected_revision: (await service.getDraft(sandboxOwner)).draft.revision, ops: [{ id: "m2", target: slot, op: "set", path: ["changes", "close", "label"], value: "Ops Closeout" }] });
  await service.publishDraft(sandboxOther, { draft_revision: ben2.draft.revision });
  let conflictError: any;
  await assert.rejects(service.publishDraft(sandboxOwner, { draft_revision: mine2.draft.revision }), (e: any) => (conflictError = e).code === "edit_mode_conflict");
  assert.deepEqual(conflictError.details.conflicts, [{ target: slot, path: ["changes", "close", "label"], base: "Close it out", theirs: "Closeout", mine: "Ops Closeout" }]);
  assert.equal(conflictError.details.current[slot].revision, slotStore.get(`${SANDBOX}/project.header.actions`)!.revision);
  // Keep mine: the browser moves the base to what is published now and publishes again.
  const kept = await service.putDraft(sandboxOwner, { expected_revision: mine2.draft.revision, ops: mine2.draft.ops, bases: { [slot]: conflictError.details.current[slot] } });
  await service.publishDraft(sandboxOwner, { draft_revision: kept.draft.revision, note: "Keep mine" });
  assert.equal(slotStore.get(`${SANDBOX}/project.header.actions`)!.value.changes.close.label, "Ops Closeout");

  // History: newest first, by target, and revert as a new changeset.
  const all = (await service.history(sandboxOwner, {})).changesets;
  assert.deepEqual(all.map((c) => [c.author_name, c.note]), [["Jack", "Keep mine"], ["Ben", ""], ["Jack", ""], ["Ben", "Hide archive"], ["Jack", "Ops buttons"]]);
  assert.ok(all.every((c) => c.organization_id === SANDBOX));
  assert.deepEqual((await service.history(sandboxOwner, { target: flow })).changesets.map((c) => c.note), ["Ops buttons"], "a target's own history");
  assert.equal((await service.history(person(PLAIN, "x", "x@plain.test"), {}).catch((e) => e)).statusCode, 403);
  const hide = all.find((c) => c.note === "Hide archive")!;
  const reverted = await service.revertChangeset(sandboxOwner, hide.id, {});
  assert.equal(reverted.changeset.reverts, hide.id);
  assert.deepEqual(slotStore.get(`${SANDBOX}/project.header.actions`)!.value.changes, { close: { label: "Ops Closeout" } }, "Archive shown again; the later rename stays");
  await assert.rejects(service.revertChangeset(sandboxOwner, hide.id, {}), (e: any) => e.code === "edit_mode_nothing_to_publish", "reverting twice changes nothing");
  // Reverting Ben's rename puts back a label changed since: refused as a conflict, nothing written.
  await assert.rejects(service.revertChangeset(sandboxOwner, all[1]!.id, {}), (e: any) => e.code === "edit_mode_conflict");
  assert.equal(slotStore.get(`${SANDBOX}/project.header.actions`)!.value.changes.close.label, "Ops Closeout");

  // Library defaults: platform administrators only, through the library writer.
  await assert.rejects(service.putDraft(sandboxOwner, { destination: "library", ops: [] }), (e: any) => e.statusCode === 403);
  const lib = await service.putDraft(admin, { destination: "library", expected_revision: 0, ops: [{ id: "l1", target: slot, op: "set", path: ["added", "@lib_order", "label"], value: "Order materials" }] });
  const libPublish = await service.publishDraft(admin, { draft_revision: lib.draft.revision, note: "Library button" });
  assert.equal(libPublish.changeset!.destination, "library");
  assert.deepEqual(libraryStore.get("project.header.actions"), { value: { added: [{ id: "lib_order", label: "Order materials" }] }, revision: 1 });
  assert.ok((await service.history(admin, {})).changesets.some((c) => c.destination === "library"), "administrators see library changesets");
  assert.ok(!(await service.history(sandboxOwner, {})).changesets.some((c) => c.destination === "library"), "others do not");
  await assert.rejects(service.putDraft(admin, { destination: "library", expected_revision: libPublish.draft.revision, ops: [{ id: "l2", target: flow, op: "set", path: ["presentation", "style"], value: "panel" }] }),
    (e: any) => e.code === "edit_mode_library_unsupported", "a target kind without library defaults refuses");
});
