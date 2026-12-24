import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

type Json = Record<string, any>;
// Attempts at the same property must be independent, keep their price even when they fail, and never touch the project.
test("model tests run blind attempts beside the project", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "firstmeasure-model-tests-")), editor = path.join(root, "editor");
  Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "sqlite", FIRSTMEASURE_STORAGE_ROOT: root, FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "projects-index.sqlite"), FIRSTMEASURE_JOB_WORKERS: "0", INTERNAL_STORAGE_ROOT: path.join(root, "internal"), PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PROVIDER_KEYS_PATH: path.join(root, "keys.json"), FIRSTMEASURE_EDITOR_RUNTIME_ROOT: editor });
  await mkdir(path.join(editor, ".auto_draft"), { recursive: true }); await writeFile(path.join(root, "keys.json"), JSON.stringify({ anthropic: { api_key: "test-key" } }));
  await writeFile(path.join(editor, ".auto_draft", "index.mjs.php"), `<?php exit; ?>
    export async function runModelTest(record, save, deps) {
      if (record.sketch || record.quality || deps.functions.readMetadata) throw new Error("not blind");
      await save({ turns: [{ model: record.choice.model, cost: .05, usage: { input_tokens: 10, output_tokens: 5 } }], cost_usd: .05 });
      if (deps.data.follow) await save({ seen: { labels: deps.data.follow.parents.map((p) => p.label), images: deps.data.follow.notes.map((n) => n.image.length > 0), points: deps.data.follow.parents[0].metadata.geometry.points.length } });
      if (record.kind === "ask") return save({ reply: "Answer to " + deps.data.follow.text, marks: [], heard: deps.data.follow.before.map((b) => b.kind + ":" + b.text + ">" + b.reply + ":" + b.notes.filter((n) => n.image).length), drawings: deps.data.follow.drawings.length });
      const kept = await deps.functions.recall("k-0"); if (kept) await save({ recalled: kept }); else await deps.functions.remember("k-0", "paid answer");
      if (globalThis.holdModelTest) { globalThis.heldModelTests = (globalThis.heldModelTests || 0) + 1; await globalThis.holdModelTest; }
      if (record.choice.model === "bad") throw new Error("broke sk-ant-secret123");
      await deps.functions.saveDrawing({ metadata: { geometry: { points: [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 35 }], manualFaces: [{ layer: 2, pointIndices: [0, 1, 2] }] } } });
      await save({ quality: { facets: 1 } });
    }
    export async function makeTestViews(save, deps) { await deps.functions.saveView("height", new Uint8Array([255, 216, 1])); await save({ layers: [{ id: "height" }] }); }`);
  try {
    const storage = await import("../firstmeasure/storage.js"), tests = await import("../firstmeasure/model_tests.js"), internal = await import("../internal/storage.js"), index = await import("../firstmeasure/project_index.js"); await index.ensureFirstMeasureProjectIndexReady();
    const made = await storage.createProject({ address: "1 Test Way", pins: [{ lat: 35, lng: -80 }] } as never) as Record<string, any>, id = String(made.project_id ?? made.projectId ?? made.id ?? made.manifest?.id), before = JSON.stringify(await storage.readManifest(id));
    const read = async (run: string) => (await internal.readInternalDocument("model_test_runs", run))?.data as Record<string, any>, pick = (model: string, more = {}) => ({ approach: "a", model, ...more });
    const settle = async (running: Set<string>) => { for (let i = 0; i < 400 && running.size; i++) await new Promise((r) => setTimeout(r, 25)); assert.equal(running.size, 0); };
    const deleteRuns = async (ids: string[]) => { for (const key of ids) await internal.deleteInternalDocument("model_test_runs", key); };
    await assert.rejects(tests.addRuns(id, [pick("good")], 1), /not available/);
    await internal.saveInternalDocument("model_test_state", "options", { data: { approaches: [{ id: "a", kind: "draw" }, { id: "f", kind: "fix" }, { id: "q", kind: "ask" }], models: [{ id: "good" }, { id: "bad" }], efforts: ["low"] } });
    let runs: Record<string, any>[] = [];
    await t.test("several choices, several each, numbered", async () => {
      runs = await tests.addRuns(id, [pick("good", { effort: "low", extra: { checks: 1 }, junk: 1 }), pick("bad")], 2); assert.deepEqual(runs.map((r) => [r.n, r.choice.model]), [[1, "good"], [2, "good"], [3, "bad"], [4, "bad"]]); assert.deepEqual(runs[0]!.choice, { approach: "a", model: "good", effort: "low", extra: { checks: 1 } });
      await assert.rejects(tests.addRuns(id, [pick("good")], 21), /at a time/); await assert.rejects(tests.addRuns(id, [pick("good", { effort: "huge" })], 1), /thinking/);
    });
    await t.test("they run within the limit, and a failure keeps its price but no secret", async () => {
      const running = new Set<string>(); await tests.tickModelTests(running, 3); assert.equal(running.size, 3); await settle(running); await tests.tickModelTests(running, 3); await settle(running);
      const done = await read(runs[0]!.id), failed = await read(runs[2]!.id); assert.equal(done.status, "done"); assert.deepEqual(done.sketch, { v: 2, w: 100, h: 50, faces: [[2, "0,0 100,0 100,50"]] }); assert.equal(failed.status, "failed"); assert.equal(failed.cost_usd, .05); assert.doesNotMatch(failed.reason, /secret123/);
      assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0);
    });
    await t.test("one cut off by a restart starts again, one still beating is left alone", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), running = new Set<string>(); assert.equal(run!.n, 5);
      await internal.saveInternalDocument("model_test_runs", run!.id as string, { data: { status: "running", starts: 1, beat_at: new Date().toISOString() } }); await tests.tickModelTests(running, 3); assert.equal(running.size, 0);
      await internal.saveInternalDocument("model_test_runs", run!.id as string, { data: { beat_at: new Date(Date.now() - 200_000).toISOString() } }); await tests.tickModelTests(running, 3); await settle(running); const r = await read(run!.id as string); assert.equal(r.status, "done"); assert.equal(r.starts, 2);
    });
    await t.test("releases never use up an attempt, a server that keeps dying does, and paid answers are kept", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), key = run!.id as string, g = globalThis as Json; let r: Json = {};
      const held: (() => void)[] = []; g.holdModelTest = undefined; // six releases in a row, each cutting it off after its first answer
      for (let i = 1; i <= 6; i++) {
        const running = new Set<string>(); g.holdModelTest = new Promise<void>((go) => { held.push(go); }); await tests.tickModelTests(running, 3); assert.equal(running.size, 1);
        for (let n = 0; n < 500 && g.heldModelTests !== i; n++) await new Promise((d) => setTimeout(d, 10));
        await tests.parkModelTests(running); r = await read(key); assert.deepEqual([r.status, r.cut_off, r.starts, r.crashes], ["waiting", true, i, 0]); await tests.tickModelTests(running, 3); assert.equal((await read(key)).starts, i); // a stopping worker takes nothing new
      }
      delete g.holdModelTest; const running = new Set<string>(); await tests.tickModelTests(running, 3); await settle(running); r = await read(key); assert.equal(r.status, "done"); assert.equal(r.recalled, "paid answer");
      held.at(-1)!(); await new Promise((d) => setTimeout(d, 300)); assert.equal((await read(key)).status, "done"); // a copy that was still winding down leaves it finished
      assert.equal((await internal.listInternalDocuments("model_test_answers")).length, 0); assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0); await deleteRuns([key]);
    });
    await t.test("a failed attempt can be tried again under its own number, others cannot", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), key = run!.id as string, gone = { data: { status: "running", beat_at: new Date(Date.now() - 200_000).toISOString() } }, idle = new Set<string>();
      await internal.saveInternalDocument("model_test_answers", `${key}-k-0`, { data: { run: key, key: "k-0", message: "from before" } });
      await internal.saveInternalDocument("model_test_runs", key, { data: { ...gone.data, crashes: 2, starts: 3, cost_usd: .2 } }); await tests.tickModelTests(idle, 3); let r = await read(key); assert.equal(r.status, "failed"); assert.match(r.reason, /unexpectedly during 3/); assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0);
      await assert.rejects(tests.retryRun(runs[0]!.id), /failed or was stopped/); await assert.rejects(tests.retryRun("nope1234"), /no such/);
      const again = await tests.retryRun(key); assert.equal(again.status, "waiting"); assert.equal(again.n, run!.n); assert.equal(again.reason, null); assert.equal(again.cost_usd, .2);
      const running = new Set<string>(); await tests.tickModelTests(running, 3); await settle(running); r = await read(key); assert.equal(r.status, "done"); assert.equal(r.recalled, "from before"); assert.equal(r.retries, 1); await deleteRuns([key]);
      // An attempt that failed on its own starts fresh: its old answer is what failed.
      await tests.retryRun(runs[2]!.id); const second = new Set<string>(); await tests.tickModelTests(second, 3); await settle(second); r = await read(runs[2]!.id); assert.equal(r.status, "failed"); assert.equal(r.recalled, undefined);
    });
    await t.test("a follow-up gets its drawings and screenshots, and refuses what is not there", async () => {
      await internal.saveInternalDocument("model_test_shots", "shot1", { data: { id: "shot1", project_id: id, type: "image/jpeg", image: "/9j/" } }); const fix = [{ approach: "f", model: "good" }], parents = [runs[0]!.id, runs[1]!.id], notes = [{ shot: "shot1", parent: parents[0], view: "2D", area: [1.4, 2, 3, 4], text: "here" }];
      await assert.rejects(tests.addRuns(id, fix, 1), /needs a drawing/); await assert.rejects(tests.addRuns(id, [pick("good")], 1, { parents, text: "x" }), /cannot follow up/); await assert.rejects(tests.addRuns(id, fix, 1, { parents: [runs[2]!.id], text: "x" }), /no drawing/); await assert.rejects(tests.addRuns(id, fix, 1, { parents }), /what should change/); await assert.rejects(tests.addRuns(id, fix, 1, { parents: [parents[1]], notes }), /missing/);
      const [run] = await tests.addRuns(id, fix, 1, { parents, notes, text: "join them" }), running = new Set<string>(); await tests.tickModelTests(running, 3); await settle(running); const r = await read(run!.id as string);
      assert.equal(r.status, "done"); assert.deepEqual(r.seen, { labels: ["drawing #1", "drawing #2"], images: [true], points: 3 }); assert.deepEqual(r.follow.notes[0].area, [1, 2, 3, 4]); assert.equal(r.n, 6);
    });
    await t.test("a conversation is remembered, and carries on through the fix it leads to", async () => {
      const parents = [runs[0]!.id], q = [{ approach: "q", model: "good" }], notes = [{ shot: "shot1", parent: parents[0], view: "2D", text: "here" }], work = async (made: Json[]) => { const running = new Set<string>(["x", "y", "z"]); await tests.tickModelTests(running, made[0]!.kind === "ask" ? 3 : 9); for (const k of ["x", "y", "z"]) running.delete(k); await settle(running); return read(made[0]!.id as string); };
      const first = await work(await tests.addRuns(id, q, 1, { parents, notes, text: "Q1" })), talk = first.follow.talk; assert.equal(first.status, "done"); assert.equal(first.n, undefined); assert.equal(talk, first.id); assert.deepEqual(first.heard, []);
      const waiting = await tests.addRuns(id, q, 1, { parents, text: "Q2", talk }); await assert.rejects(tests.addRuns(id, q, 1, { parents, text: "Q3", talk }), /still answering/); const second = await work(waiting); assert.deepEqual(second.heard, ["ask:Q1>Answer to Q1:1"]);
      await assert.rejects(tests.addRuns(id, q, 1, { parents: [runs[1]!.id], text: "x", talk }), /something else/); await assert.rejects(tests.addRuns(id, q, 2, { parents, text: "x" }), /one model/);
      const fixed = await work(await tests.addRuns(id, [{ approach: "f", model: "good" }], 1, { parents, text: "Fix it", talk })); assert.equal(fixed.n, 7); assert.deepEqual(fixed.follow.turns, [first.id, second.id]);
      await work(await tests.addRuns(id, q, 1, { parents, text: "Later", talk })); const after = await work(await tests.addRuns(id, q, 1, { parents: [fixed.id], text: "And now?" })); assert.deepEqual(after.heard.map((h: string) => h.split(">")[0]), ["ask:Q1", "ask:Q2", "fix:Fix it"]); assert.equal(after.drawings, 1);
    });
    await t.test("pictures for the fix window do not wait for attempts", async () => {
      await internal.saveInternalDocument("model_test_open", `views-${id}`, { data: { id: `views-${id}`, kind: "views", project_id: id } }); const running = new Set<string>(["x"]); await tests.tickModelTests(running, 1); running.delete("x"); await settle(running);
      assert.equal(((await internal.readInternalDocument("model_test_views", id))?.data as Json).status, "ready"); assert.ok(((await internal.readInternalDocument("model_test_views", `${id}-height`))?.data as Json).image); assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0);
    });
    await t.test("a sketch keeps the holes a lower roof shows through, and old sketches are redrawn", async () => {
      const sq = (a: number, b: number) => [{ x: a, y: a }, { x: b, y: a }, { x: b, y: b }, { x: a, y: b }], points = [...sq(0, 100), ...sq(20, 40), ...sq(60, 70)], face = { layer: 2, pointIndices: [0, 1, 2, 3], holeIndices: [[4, 5, 6, 7], [8, 9, 10, 11]] };
      const connections = [[8, 9], [9, 10], [10, 11], [11, 8]].map(([startIdx, endIdx]) => ({ startIdx, endIdx, type: "skylight" })), s = tests.sketchOf({ points, connections, manualFaces: [face, { layer: 1, pointIndices: [4, 5, 6, 7] }] })!;
      assert.deepEqual(s.faces, [[1, "20,20 40,20 40,40 20,40"], [2, "0,0 100,0 100,100 0,100", "20,20 40,20 40,40 20,40"]]);
      const old = (await read(runs[0]!.id as string)).sketch; await internal.saveInternalDocument("model_test_runs", runs[0]!.id as string, { data: { ...(await read(runs[0]!.id as string)), sketch: { w: 1, h: 1, faces: [] } } }); await tests.redrawSketches(); assert.deepEqual((await read(runs[0]!.id as string)).sketch, old);
    });
    await t.test("the project is untouched", async () => { assert.equal(JSON.stringify(await storage.readManifest(id)), before); assert.equal((await storage.readAppMetadata(id).catch(() => null) as Record<string, unknown> | null)?.geometry, undefined); });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => null); }
});
