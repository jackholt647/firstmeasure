import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// docs/architecture/signup-journey.md, "Master company and copies": a Fully set up launch that matches a ready master
// is a copy of it, with the launch's name and logo and its own owner login; the master is never listed or opened, and
// deleting the copy leaves the master whole. A stand-in master (an org launch marked finished) keeps this quick; the
// copy itself is checked in depth by org-copy-postgres.test.ts. PostgreSQL only:
//   node tests/run-embedded-postgres.mjs tests/signup-suite-master-postgres.test.ts
test("a Fully set up launch copies the ready master, takes the launch's name and logo, and never shows the master", { skip: !process.env.TEST_POSTGRES_URL, timeout: 600_000 }, async () => {
  const url = String(process.env.TEST_POSTGRES_URL);
  const root = await mkdtemp(path.join(os.tmpdir(), "suite-master-pg-"));
  Object.assign(process.env, Object.fromEntries(["PLATFORM", "PRICEBOOK", "SIGNUP_SANDBOX", "MESSAGING", "CHANNELS", "CALLS"].map((key) => [key + "_STORAGE_ROOT", path.join(root, key.toLowerCase())])));
  Object.assign(process.env, { FIRSTMATE_ENV: "development", NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", PLATFORM_SESSION_SECRET: "suite-master-test-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"),
    FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: url, DATABASE_ADMIN_URL: url, POSTGRES_POOL_MAX: "8", POSTGRES_AUTO_MIGRATE: "true", POSTGRES_ALLOW_EMPTY_IMPORT: "true", FIRSTMEASURE_JOB_WORKERS: "0" });
  await import("../platform/capability_defs.js");
  await import("../platform/widgets/catalog.js");
  const { saveLibraryEntry } = await import("../platform/capability-library.js");
  const suite = await import("../signup-suite/service.js");
  const masters = await import("../signup-suite/master.js");
  const { sandboxStore } = await import("../signup-sandbox/storage.js");
  const { saveStatus } = await import("../development/demo-history/status.js");
  const storage = await import("../platform/storage.js");
  const home = process.cwd();
  process.chdir(root);
  try {
    const author = { kind: "person" as const, id: "operator@1m8.test" };
    await saveLibraryEntry("signup_suite_preset", "test_master_org", { title: "Org", layer: "signup", signup: { variables: {}, app_flags: {}, settings: {} } }, author);
    await saveLibraryEntry("signup_suite_preset", "test_demo_default", { title: "Demo company", layer: "configured", tags: ["default"], signup: { variables: {}, app_flags: {}, settings: {} }, setup: { synthetic: { company: "roofing", categories: { projects: true } } } }, author);
    const [target] = await masters.masterTargets();
    assert.ok(target, "the default Fully set up preset is a master target");
    assert.equal(target!.id, "test_demo_default");

    // No master yet: the launch would build live, and the preview says so.
    const plan = (await suite.planLaunch(target!.input)).plan as unknown as Record<string, unknown>;
    assert.equal(await masters.readyMaster(plan as never), null);
    assert.equal((await masters.masterAvailability(plan as never))?.ready, 0);

    // The sweep builds the master (a stand-in: an org launch with a finished history, as a real build ends).
    let builtOrg = "";
    const swept = await masters.ensureMasters({ build: async () => {
      const launched = await suite.launch({ layer: "org", preset_id: "test_master_org", organization: { name: "Master Roofing" } });
      const record = (await sandboxStore.readTestOrg(String(launched.testOrg.id)))!;
      await sandboxStore.saveTestOrg({ ...record, suite: { ...(record.suite as Record<string, unknown>), master: { key: target!.key, target: target!.id }, setup: { status: "complete" } } });
      builtOrg = String(record.org_id);
      const at = new Date().toISOString();
      await saveStatus(builtOrg, { status: "complete", done: 1, total: 1, started_at: at, finished_at: at });
      await storage.upsertDocument(builtOrg, "projects", { id: "project_master_one", data: { title: "Master project" } });
      return String(record.id);
    } });
    assert.ok(swept.started, JSON.stringify(swept));
    const ready = await masters.readyMaster(plan as never);
    assert.equal(ready?.org_id, builtOrg);
    assert.deepEqual(await masters.ensureMasters({ build: async () => { throw new Error("nothing is due"); } }), { removed: [], fresh: true }, "a fresh master is not rebuilt");
    const summary = await masters.masterSummary();
    assert.equal(summary.targets[0]?.master?.id, ready?.id);
    assert.match(String(summary.last_sweep?.result || ""), /\S/, "the sweep says what it did");

    // A release stops the master's build part-way: the card says stopped, and the sweep waits for it to resume rather
    // than building another (here it resumed a moment ago, so it is tried again later).
    const { readStatus } = await import("../development/demo-history/status.js");
    const { HEARTBEAT_STALE_MS, AUTO_RESUME_TRIES } = await import("../development/demo-history/index.js");
    const complete = await readStatus(builtOrg);
    const stale = new Date(Date.now() - HEARTBEAT_STALE_MS - 1000).toISOString();
    await saveStatus(builtOrg, { ...complete, status: "running", run_id: "stopped-by-release", heartbeat_at: stale, done: 1, total: 2, finished_at: "", now: Date.now(), auto_resumed_at_done: 1, auto_resumed_at: new Date().toISOString(), auto_resumes: 1 });
    const stoppedTarget = (await masters.masterSummary()).targets[0] as any;
    assert.equal(stoppedTarget.building?.stopped, true, JSON.stringify(stoppedTarget));
    const waited = await masters.ensureMasters({ build: async () => { throw new Error("a stopped master is resumed, not rebuilt"); } });
    assert.equal(waited.stopped, ready?.id, JSON.stringify(waited));
    // One that never gets further is failed, and the sweep removes and rebuilds it (the test stops short of that).
    await saveStatus(builtOrg, { ...(await readStatus(builtOrg)), auto_resumes: AUTO_RESUME_TRIES });
    assert.equal(((await masters.masterStatus()).masters.find((entry) => entry.id === ready?.id))?.state, "failed");
    await saveStatus(builtOrg, complete);
    assert.equal((await masters.readyMaster(plan as never))?.id, ready?.id, "finished again");
    // A finished history with work events still waiting for a worker is still building: a copy would catch it changing.
    const { createEventRecord } = await import("../work/storage.js");
    const { event: waiting } = await createEventRecord({ organization_id: builtOrg, branch_id: "default", type: "lead.received", idempotency_key: "master-waiting", payload: {} });
    assert.equal(((await masters.masterStatus()).masters.find((entry) => entry.id === ready?.id))?.state, "building");
    assert.equal(await masters.readyMaster(plan as never), null);
    await (await import("../src/database/postgres.js")).queryPostgres("UPDATE work_events SET status = 'completed' WHERE id = $1", [String(waiting!.id)]);
    assert.equal((await masters.readyMaster(plan as never))?.id, ready?.id, "ready once the queue is empty");

    // A dry run finds every key a copy would repeat (here a leftover-style index across organizations) and writes nothing.
    const { queryPostgres } = await import("../src/database/postgres.js");
    const organizations = async () => Number((await queryPostgres("SELECT count(*)::int AS n FROM platform_organizations")).rows[0]!.n);
    const before = await organizations();
    await queryPostgres("CREATE UNIQUE INDEX test_leftover_uq ON platform_documents (collection, id) WHERE collection = 'projects'");
    const flagged = (await masters.checkMasterCopy("", { wait: true })).check as any;
    assert.ok(flagged.problems.some((problem: any) => problem.constraint === "test_leftover_uq"), JSON.stringify(flagged.problems));
    assert.ok(flagged.keys.some((key: any) => key.index === "test_leftover_uq"), "the index is listed as one the rules do not keep apart");
    assert.equal(await organizations(), before, "a dry run writes nothing");
    await queryPostgres("DROP INDEX test_leftover_uq");
    assert.deepEqual(((await masters.checkMasterCopy("", { wait: true })).check as any).problems, [], "the master copies cleanly");
    assert.equal(((await masters.masterSummary()).last_check as any)?.status, "complete", "the check's findings are kept");

    // The launch copies it: the launch's name and logo, its own owner login, the master's data.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const launched = await suite.launch({ ...target!.input, organization: { name: "Copy Roofing", logo: { filename: "logo.png", content_type: "image/png", data_base64: png } } });
    assert.equal(launched.copied, true);
    assert.equal(launched.setup, "complete");
    assert.equal(launched.org_name, "Copy Roofing");
    const copyOrg = String(launched.testOrg.org_id);
    // A copy of a master made before the demo company finished every app setup has them finished when it is made.
    const { readBranchModule } = await import("../platform/storage.js");
    const { DEMO_APP_SETUPS } = await import("../development/demo-company/index.js");
    const workflows = (await readBranchModule(copyOrg, "default", "app_setup_workflows")).data.workflows as Record<string, { status: string }>;
    for (const key of DEMO_APP_SETUPS) assert.equal(workflows[key]?.status, "complete", `${key} is set up in the copy`);
    assert.notEqual(copyOrg, builtOrg);
    assert.equal(launched.authContext?.orgId, copyOrg, "the owner signs in to the copy");
    assert.equal((await storage.readOrganization(copyOrg) as Record<string, unknown>).name, "Copy Roofing");
    assert.match(String(((await storage.readGlobal(copyOrg)).data as Record<string, any>).branding?.logo || ""), /\/media\/.+\/logo\?rev=/);
    assert.equal(((await storage.readDocument(copyOrg, "projects", "project_master_one")).data as Record<string, unknown>).title, "Master project");
    assert.equal((await storage.readOrganization(builtOrg) as Record<string, unknown>).name, "Master Roofing", "the master keeps its name");
    const suiteRecord = (await sandboxStore.readTestOrg(String(launched.testOrg.id)))!.suite as Record<string, any>;
    assert.equal(suiteRecord.copy.master, ready?.id);
    assert.ok(suiteRecord.copy.ms >= 0 && suiteRecord.copy.rows > 0, JSON.stringify(suiteRecord.copy));

    // The master is nobody's launch.
    const listed = (await suite.listInstances()).map((entry) => entry.id);
    assert.ok(listed.includes(String(launched.testOrg.id)));
    assert.equal(listed.includes(String(ready?.id)), false, "the master is not listed");

    // A copy whose process went away (a release) is resumed from its checkpoints, never removed: the sweep picks up a
    // running copy whose lock is free and finishes it. A live one (its lock held) is left alone however long it takes,
    // and so is one launched a moment ago. (Chunks and resuming are checked in depth by org-copy-postgres.test.ts.)
    const instanceId = String(launched.testOrg.id);
    const copyRecord = (await sandboxStore.readTestOrg(instanceId))!;
    const running = (startedAt: string) => sandboxStore.saveTestOrg({ ...copyRecord, suite: { ...(copyRecord.suite as Record<string, unknown>), setup: { status: "running", started_at: startedAt } } });
    const copies = await import("../signup-suite/copies.js");
    const setupOf = async () => (((await sandboxStore.readTestOrg(instanceId))!.suite as Record<string, any>).setup);
    const settled = async () => { for (let i = 0; i < 300 && (await setupOf()).status === "running"; i += 1) await new Promise((resolve) => setTimeout(resolve, 100)); return setupOf(); };
    await running(new Date().toISOString());
    assert.deepEqual(await suite.resumeStoppedCopies(), [], "a copy launched a moment ago is left alone");
    await running(new Date(Date.now() - 10 * 60_000).toISOString());
    const lock = await copies.holdCopyLock(instanceId);
    assert.deepEqual(await suite.resumeStoppedCopies(), [], "a copy that is alive is left alone");
    // While it runs, demo histories wait between projects and nothing resumes (a launch is a person waiting).
    assert.deepEqual(await copies.runningCopies(), [instanceId]);
    assert.deepEqual(await (await import("../signup-suite/api.js")).resumeStoppedSuiteHistories(), [], "no resume while a copy runs");
    let clock = Date.now();
    assert.equal(await copies.waitWhileCopying({ pollMs: 1, now: () => (clock += 31 * 60_000) }), false, "a stuck record never holds a history for long");
    await lock.release();
    assert.deepEqual(await copies.runningCopies(), [], "its connection gone, the copy is not running");
    assert.deepEqual(await suite.resumeStoppedCopies(), [instanceId], "the sweep resumes it");
    assert.equal((await settled()).status, "complete", "and it finishes");
    assert.equal(((await storage.readDocument(copyOrg, "projects", "project_master_one")).data as Record<string, unknown>).title, "Master project", "nothing it wrote was removed");
    // Stop and Resume: a stopped copy stays stopped (the sweep leaves it), and Resume finishes it.
    await running(new Date(Date.now() - 10 * 60_000).toISOString());
    assert.equal((await suite.stopCopy(instanceId))?.status, "stopped");
    assert.deepEqual(await suite.resumeStoppedCopies(), [], "a stopped copy is not resumed by the sweep");
    assert.equal((await suite.continueCopy(instanceId))?.status, "running");
    assert.equal((await settled()).status, "complete");
    assert.equal(((await storage.readDocument(builtOrg, "projects", "project_master_one")).data as Record<string, unknown>).title, "Master project");

    // The ready master is of older generator code and a master of the current code is building: a launch waits for the
    // new one (it would otherwise miss what the demo company gained), and copies it once it is ready.
    const setVersion = (id: string, version: string) => storage.mutatePlatformConfiguration("signup_suite_master", (current) => {
      const doc = (current || {}) as Record<string, any>;
      return { ...doc, masters: { ...doc.masters, [id]: { ...doc.masters[id], version } } };
    });
    await setVersion(String(ready!.id), `older00code.${masters.masterVersion().split(".")[1]}`);
    const next = await suite.launch({ layer: "org", preset_id: "test_master_org", organization: { name: "Next Master" } });
    const nextId = String(next.testOrg.id), nextOrg = String(next.testOrg.org_id);
    const nextRecord = (await sandboxStore.readTestOrg(nextId))!;
    await sandboxStore.saveTestOrg({ ...nextRecord, suite: { ...(nextRecord.suite as Record<string, unknown>), master: { key: target!.key, target: target!.id }, setup: { status: "running", started_at: new Date().toISOString() } } });
    await storage.mutatePlatformConfiguration("signup_suite_master", (current) => {
      const doc = (current || {}) as Record<string, any>;
      return { ...doc, masters: { ...doc.masters, [nextId]: { key: target!.key, target: target!.id, version: masters.masterVersion(), created_at: new Date().toISOString() } } };
    });
    assert.equal((await masters.awaitedMaster(plan as never))?.id, nextId);
    assert.ok((await masters.masterAvailability(plan as never))?.waits, "the preview says the launch waits");
    const waitingLaunch = await suite.launch({ ...target!.input, organization: { name: "Waiting Roofing" } }, { background: true });
    const waitingId = String(waitingLaunch.testOrg.id);
    const waitingSetup = async () => (((await sandboxStore.readTestOrg(waitingId))!.suite as Record<string, any>).setup);
    assert.equal((await waitingSetup()).waiting_for, nextId);
    assert.deepEqual(await copies.runningCopies(), [], "a waiting launch is not a running copy (it would hold the master's build)");
    assert.deepEqual(await suite.resumeStoppedCopies(), [], "nothing starts while its master builds");
    await sandboxStore.saveTestOrg({ ...(await sandboxStore.readTestOrg(nextId))!, suite: { ...((await sandboxStore.readTestOrg(nextId))!.suite as Record<string, unknown>), setup: { status: "complete" } } });
    const at = new Date().toISOString();
    await saveStatus(nextOrg, { status: "complete", done: 1, total: 1, started_at: at, finished_at: at });
    await storage.upsertDocument(nextOrg, "projects", { id: "project_next_one", data: { title: "Next master project" } });
    assert.deepEqual(await suite.resumeStoppedCopies(), [waitingId], "its master ready, the copy starts");
    for (let i = 0; i < 300 && (await waitingSetup()).status === "running"; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await waitingSetup()).status, "complete");
    const waitedCopy = ((await sandboxStore.readTestOrg(waitingId))!.suite as Record<string, any>).copy;
    assert.equal(waitedCopy.master, nextId, "copied from the new master");
    assert.equal(((await storage.readDocument(String(waitingLaunch.testOrg.org_id), "projects", "project_next_one")).data as Record<string, unknown>).title, "Next master project");
    assert.equal(await masters.awaitedMaster(plan as never), null, "with a current master ready, nothing waits");

    // Deleting the copy removes its data and leaves the master.
    await suite.deleteInstance(String(launched.testOrg.id));
    assert.equal(await storage.readDocument(copyOrg, "projects", "project_master_one").catch(() => null), null);
    assert.equal(((await storage.readDocument(builtOrg, "projects", "project_master_one")).data as Record<string, unknown>).title, "Master project");
  } finally { process.chdir(home); }
});
