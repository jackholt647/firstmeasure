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
    // One paid question per attempt, asked the way the real pipeline does: leave it, end, and start again once it is answered.
    export async function askClaude(ask, { apiKey, signal, ready, onState }) {
      const g = globalThis.fakeClaude ??= { asked: 0, now: 0, most: 0, hold: null }; if (await apiKey() !== "test-key") throw new Error("no key"); ready(); onState("claude"); g.asked++; g.now++; g.most = Math.max(g.most, g.now);
      try { if (g.refuse) onState("busy", { cause: "credit", said: "The Anthropic account is out of credits", since: "2026-01-01T00:00:00.000Z", next_at: "2026-01-01T00:15:00.000Z", tries: 3 }); if (g.hold) await Promise.race([g.hold, new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason)))]); ready(); return { message: "paid answer", ms: 1234 }; } finally { g.now--; }
    }
    export async function stepTest(record, save, deps, { limitMs, signal }) {
      if (deps.data.apiKey || !(limitMs > 0) || !signal) throw new Error("the attempt's own process needs no key, and a limit");
      const g = globalThis.fakeBench ??= { now: 0, most: 0, order: [] }; g.now++; g.most = Math.max(g.most, g.now); g.order.push(record.n ?? "ask"); try { await new Promise((r) => setTimeout(r, 5)); return await step(record, save, deps); } finally { g.now--; }
    }
    async function step(record, save, deps) {
      if (globalThis.breakModelTest) throw globalThis.breakModelTest(record);
      const follow = deps.data.follows ? await deps.functions.follow() : null; deps = { ...deps, data: { ...deps.data, follow } }; const paid = record.kind === "ask" || await deps.functions.recall("k-0"); if (!paid) return { ask: { key: "k-0", at: 0, file: deps.data.folder + "/q.json" } };
      if (record.sketch || record.quality || deps.functions.readMetadata) throw new Error("not blind");
      await save({ turns: [{ model: record.choice.model, cost: .05, usage: { input_tokens: 10, output_tokens: 5 } }], cost_usd: .05 + (deps.data.start?.cost_usd || 0), listing: Boolean(deps.data.start?.files.companion) });
      if (deps.data.follow) await save({ seen: { labels: deps.data.follow.parents.map((p) => p.label), images: deps.data.follow.notes.map((n) => n.image.length > 0), points: deps.data.follow.parents[0].metadata.geometry.points.length } });
      if (record.kind === "ask") return save({ reply: "Answer to " + deps.data.follow.text, marks: [], heard: deps.data.follow.before.map((b) => b.kind + ":" + b.text + ">" + b.reply + ":" + b.notes.filter((n) => n.image).length), drawings: deps.data.follow.drawings.length }).then(() => ({ done: true }));
      await save({ recalled: paid.message, took: paid.ms });
      if (globalThis.holdModelTest) { globalThis.heldModelTests = (globalThis.heldModelTests || 0) + 1; await globalThis.holdModelTest; }
      if (record.choice.model === "bad") throw new Error("broke sk-ant-secret123");
      await deps.functions.saveDrawing({ metadata: { geometry: { points: [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 35 }], manualFaces: [{ layer: 2, pointIndices: [0, 1, 2] }] } } });
      await save({ quality: { facets: 1 } }); return { done: true };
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
    const g = globalThis as Json; let runs: Record<string, any>[] = [];
    await t.test("several choices, several each, numbered", async () => {
      runs = await tests.addRuns(id, [pick("good", { effort: "low", extra: { checks: 1 }, junk: 1 }), pick("bad")], 2); assert.deepEqual(runs.map((r) => [r.n, r.choice.model]), [[1, "good"], [2, "good"], [3, "bad"], [4, "bad"]]); assert.deepEqual(runs[0]!.choice, { approach: "a", model: "good", effort: "low", extra: { checks: 1 } });
      await assert.rejects(tests.addRuns(id, [pick("good")], 1001), /1001 attempts.*typing slip/); await assert.rejects(tests.addRuns(id, [pick("good")], 0), /at least one/); await assert.rejects(tests.addRuns(id, [pick("good", { effort: "huge" })], 1), /thinking/);
    });
    await t.test("an edited system prompt goes along with the attempt, and later edits leave it alone", async () => {
      const options = await internal.readInternalDocument("model_test_state", "options"), old = options!.data as Json; await assert.rejects(tests.savePrompt({ base: "shared", name: "Short", text: "Draw." }), /no such system prompt/);
      await internal.saveInternalDocument("model_test_state", "options", { data: { prompts: [{ id: "shared", text: "Standard." }, { id: "other", text: "Other." }], approaches: old.approaches.map((a: Json) => ({ ...a, prompt: a.id === "a" ? "shared" : "other" })) } });
      const saved = await tests.savePrompt({ base: "shared", name: " Short  one ", text: "Draw <b>it</b>.\r\nNow." }); assert.deepEqual([saved.name, saved.text, saved.hash.length], ["Short one", "Draw <b>it</b>.\nNow.", 12]);
      for (const [value, why] of [[{ name: "", text: "x" }, /a name/], [{ name: "n", text: " \n" }, /empty/], [{ name: "standard", text: "x" }, /taken/], [{ name: "short ONE", text: "x" }, /already/], [{ name: "n", text: "x".repeat(100_001) }, /too long/], [{ id: "gone", name: "n", text: "x" }, /gone/]] as const) await assert.rejects(tests.savePrompt({ base: "shared", ...value }), why);
      const [plain, edited] = await tests.addRuns(id, [pick("good"), pick("good", { prompt: saved.id })], 1); assert.equal(plain!.prompt, undefined); assert.deepEqual(edited!.prompt, { base: "shared", id: saved.id, name: "Short one", hash: saved.hash }); assert.equal((edited!.choice as Json).prompt, undefined); // the list never carries the text
      const later = await tests.savePrompt({ id: saved.id, name: "Short one", text: "Changed." }); assert.notEqual(later.hash, saved.hash); await internal.deleteInternalDocument("model_test_prompts", saved.id); assert.equal((await read(String(edited!.id))).prompt.text, "Draw <b>it</b>.\nNow.");
      await internal.saveInternalDocument("model_test_runs", String(edited!.id), { data: { status: "failed" } }); await tests.retryRun(String(edited!.id)); assert.equal((await read(String(edited!.id))).prompt.text, "Draw <b>it</b>.\nNow.");
      const other = await tests.savePrompt({ base: "other", name: "Mine", text: "x" }); await assert.rejects(tests.addRuns(id, [pick("good", { prompt: other.id })], 1), /another approach/); await assert.rejects(tests.addRuns(id, [pick("good", { prompt: saved.id })], 1), /gone/);
      for (const r of [plain!, edited!]) { await internal.deleteInternalDocument("model_test_open", String(r.id)); await internal.deleteInternalDocument("model_test_runs", String(r.id)); }
    });
    await t.test("all of them run at once, computing takes turns, and a failure keeps its price but no secret", async () => {
      const running = new Set<string>(); let answer = () => {}; g.fakeClaude = { asked: 0, now: 0, most: 0, hold: new Promise<void>((go) => { answer = go; }) }; await tests.tickModelTests(running, tests.workbench(2)); assert.equal(running.size, 4);
      for (let i = 0; i < 400 && g.fakeClaude.now < 4; i++) await new Promise((r) => setTimeout(r, 10)); assert.equal(g.fakeClaude.now, 4); assert.equal((await read(runs[0]!.id)).doing, "claude"); answer(); await settle(running); assert.equal(g.fakeClaude.asked, 4); assert.ok(g.fakeBench.most <= 2, String(g.fakeBench.most));
      const done = await read(runs[0]!.id), failed = await read(runs[2]!.id); assert.equal(done.status, "done"); assert.equal(done.doing, null); assert.deepEqual([done.recalled, done.took], ["paid answer", 1234]); assert.deepEqual(done.sketch, { v: 3, w: 100, h: 50, faces: [[2, "0,0 100,0 100,50"]] }); assert.equal(failed.status, "failed"); assert.equal(failed.cost_usd, .05); assert.doesNotMatch(failed.reason, /secret123/);
      for (const c of ["model_test_open", "model_test_answers"]) assert.equal((await internal.listInternalDocuments(c)).length, 0, c); assert.equal((await internal.listInternalDocuments("model_test_workers")).length, 1);
    });
    await t.test("stills of a video are kept in batches, only for a video the project has", async () => {
      const m = await storage.createProject({ address: "9 Film St", lat: 40, lng: -80 }), pid = String((m.manifest as unknown as Json).id); await storage.patchManifest(pid, { elevation_photos: [{ file_name: "a.jpg" }], exterior_reference_videos: [{ file_name: "walk.mp4", view: "orbital_video" }, { file_name: "bad.mov" }] } as Json);
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64"); await assert.rejects(tests.keepStills(pid, { file: "other.mp4", batches: 1 }), /not a video/); await assert.rejects(tests.keepStills(pid, { file: "walk.mp4", n: 0, stills: [{ at: 1, image: "nonsense" }] }), /could not be read/);
      await tests.keepStills(pid, { file: "walk.mp4", n: 0, stills: [{ at: 1, image: jpeg }] }); await tests.keepStills(pid, { file: "walk.mp4", n: 1, stills: [{ at: 2.5, image: jpeg }] }); assert.deepEqual(await tests.stillsOf(pid), []);
      await Promise.all([tests.keepStills(pid, { file: "walk.mp4", batches: 2, cut: 2, length: 3.5, count: 2 }), tests.keepStills(pid, { file: "bad.mov", failed: "no picture" })]); const got = (await tests.stillsOf(pid)).sort((a, b) => String(b.file).localeCompare(String(a.file))) as Array<Json & { stills: Json[] }>;
      assert.deepEqual(got.map((v) => [v.file, v.stills.map((s) => s.at), v.failed]), [["walk.mp4", [1, 2.5], null], ["bad.mov", [], "no picture"]]); assert.deepEqual(got.map((v) => v.length), [3.5, 0]); assert.equal((got[0]!.stills[0]!.image as Buffer)[0], 0xff);
    });
    await t.test("an exterior attempt keeps the roof it was built from, whatever is picked later", async () => {
      const old = (await internal.readInternalDocument("model_test_state", "options"))!.data as Json; await internal.saveInternalDocument("model_test_state", "options", { data: { approaches: [...old.approaches, { id: "x", kind: "draw", stage: "exterior", needs: ["roof"] }] } });
      const roof = String(runs[0]!.id), before = (await internal.readInternalDocument("model_test_drawings", roof))!.data as Json, geometry = (x: number) => ({ geometry: { points: [{ x, y: 1 }], manualFaces: [] }, exteriorsWalls: { secret: 1 } }); await internal.saveInternalDocument("model_test_drawings", roof, { data: { metadata: geometry(1) } });
      await assert.rejects(tests.addRuns(id, [pick("good", { approach: "x" })], 1), /finished roof/); await assert.rejects(tests.addRuns(id, [pick("good", { approach: "x" })], 1, null, false, String(runs[2]!.id)), /finished roof/);
      const [one] = await tests.addRuns(id, [pick("good", { approach: "x" })], 1, null, false, roof), kept = one!.input as Json; assert.equal(one!.stage, "exterior"); assert.deepEqual([kept.roof, kept.label, kept.from], [roof, "drawing #1", "a"]);
      await internal.saveInternalDocument("model_test_drawings", roof, { data: { metadata: geometry(2) } }); const copy = (await internal.readInternalDocument("model_test_inputs", kept.copy))!.data as Json; assert.equal(copy.metadata.geometry.points[0].x, 1); assert.equal(copy.metadata.exteriorsWalls, undefined);
      const [two] = await tests.addRuns(id, [pick("good", { approach: "x" })], 1, null, false, roof); assert.notEqual((two!.input as Json).copy, kept.copy); await internal.saveInternalDocument("model_test_drawings", String(one!.id), { data: { metadata: geometry(3) } });
      await assert.rejects(tests.addRuns(id, [pick("good", { approach: "x" })], 1, null, false, String(one!.id)), /finished roof/); await assert.rejects(tests.addRuns(id, [pick("good", { approach: "f" })], 1, { parents: [one!.id], text: "x" }), /Only roofs/);
      for (const r of [one!, two!]) for (const c of ["model_test_open", "model_test_runs", "model_test_drawings"]) await internal.deleteInternalDocument(c, String(r.id)); await internal.saveInternalDocument("model_test_drawings", roof, { data: before }, { replace: true }); await internal.saveInternalDocument("model_test_state", "options", { data: { approaches: old.approaches } });
    });
    await t.test("the workbench lets those under way go first, and someone waiting never queues behind a full one", async () => {
      const bench = tests.workbench(1), order: string[] = [], held: (() => void)[] = [], job = (name: string, rank: number) => bench(rank, () => { order.push(name); return new Promise<void>((go) => held.push(go)); }, () => order.push(`${name} waits`)), all = [job("a", 2), job("new", 2), job("under way", 1), job("asked", 0), job("asked too", 0)];
      await new Promise((go) => setTimeout(go, 5)); assert.deepEqual(order, ["new waits", "under way waits", "asked too waits", "a", "asked"]); for (let i = 0; i < 5; i++) { held.shift()!(); await new Promise((r) => setTimeout(r, 5)); } await Promise.all(all); assert.deepEqual(order.slice(5), ["asked too", "under way", "new"]);
      await assert.rejects(bench(1, async () => { throw new Error("x"); }), /x/); assert.equal(await bench(1, async () => 5), 5); // a failure gives its place back
    });
    await t.test("one that is under way can be stopped, and tried again without paying twice", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), key = run!.id as string, running = new Set<string>(), bench = tests.workbench(2); g.fakeClaude = { asked: 0, now: 0, most: 0, hold: new Promise(() => {}) }; await tests.tickModelTests(running, bench);
      for (let i = 0; i < 400 && !g.fakeClaude.now; i++) await new Promise((r) => setTimeout(r, 10)); await internal.saveInternalDocument("model_test_open", key, { data: { id: key, stop: true } }); await tests.tickModelTests(running, bench); await settle(running); let r = await read(key); assert.equal(r.status, "stopped"); assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0);
      await tests.retryRun(key); g.fakeClaude.hold = null; await tests.tickModelTests(running, bench); await settle(running); r = await read(key); assert.equal(r.status, "done"); await deleteRuns([key]);
    });
    await t.test("one cut off by a restart starts again, one still beating is left alone", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), running = new Set<string>(); assert.equal(run!.n, 5);
      await internal.saveInternalDocument("model_test_runs", run!.id as string, { data: { status: "running", starts: 1, beat_at: new Date().toISOString() } }); await tests.tickModelTests(running, tests.workbench(3)); assert.equal(running.size, 0);
      // Now by its worker's sign of life, which all of a worker's attempts share.
      const beat = (ago: number) => internal.saveInternalDocument("model_test_workers", "other", { data: { id: "other", beat_at: new Date(Date.now() - ago).toISOString() } }); await beat(1000); await internal.saveInternalDocument("model_test_runs", run!.id as string, { data: { beat_at: null, worker: "other" } }); await tests.tickModelTests(running, tests.workbench(3)); assert.equal(running.size, 0); await beat(200_000); await tests.tickModelTests(running, tests.workbench(3)); await settle(running); const r = await read(run!.id as string); assert.equal(r.status, "done"); assert.equal(r.starts, 2);
    });
    await t.test("releases never use up an attempt, a server that keeps dying does, and paid answers are kept", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), key = run!.id as string; let r: Json = {}; g.fakeClaude = { asked: 0, now: 0, most: 0, hold: null };
      const held: (() => void)[] = []; g.holdModelTest = undefined; // six releases in a row, each cutting it off after its first answer
      for (let i = 1; i <= 6; i++) {
        const running = new Set<string>(); g.holdModelTest = new Promise<void>((go) => { held.push(go); }); await tests.tickModelTests(running, tests.workbench(3)); assert.equal(running.size, 1);
        for (let n = 0; n < 500 && g.heldModelTests !== i; n++) await new Promise((d) => setTimeout(d, 10));
        await tests.parkModelTests(running); r = await read(key); assert.deepEqual([r.status, r.cut_off, r.starts, r.crashes], ["waiting", true, i, 0]); await tests.tickModelTests(running, tests.workbench(3)); assert.equal((await read(key)).starts, i); // a stopping worker takes nothing new
      }
      delete g.holdModelTest; const running = new Set<string>(); await tests.tickModelTests(running, tests.workbench(3)); await settle(running); r = await read(key); assert.equal(r.status, "done"); assert.equal(r.recalled, "paid answer");
      held.at(-1)!(); await new Promise((d) => setTimeout(d, 300)); assert.equal((await read(key)).status, "done"); assert.equal(g.fakeClaude.asked, 1); // six restarts, one paid answer; a copy that was still winding down leaves it finished
      assert.equal((await internal.listInternalDocuments("model_test_answers")).length, 0); assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0); await deleteRuns([key]);
    });
    await t.test("why it waits is stored and survives a restart, and nothing that waits for Claude counts as a crash", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), key = run!.id as string; g.fakeClaude = { asked: 0, now: 0, most: 0, refuse: true, hold: new Promise(() => {}) }; const first = new Set<string>(); await tests.tickModelTests(first, tests.workbench(2));
      let r: Json = {}; for (let i = 0; i < 400 && r.doing !== "busy"; i++) { await new Promise((d) => setTimeout(d, 10)); r = await read(key); } assert.equal(r.wait.cause, "credit"); await tests.parkModelTests(first); r = await read(key); assert.equal(r.status, "waiting"); assert.equal(r.wait.since, "2026-01-01T00:00:00.000Z");
      for (let i = 0; i < 5; i++) { await internal.saveInternalDocument("model_test_runs", key, { data: { status: "running", doing: "busy", worker: "dead", beat_at: null } }); g.fakeClaude.now = 0; const running = new Set<string>(); await tests.tickModelTests(running, tests.workbench(2)); for (let n = 0; n < 400 && !g.fakeClaude.now; n++) await new Promise((d) => setTimeout(d, 10)); r = await read(key); assert.deepEqual([r.crashes, r.silent], [0, i + 1]); await tests.parkModelTests(running); }
      g.fakeClaude = { asked: 0, now: 0, most: 0, hold: null }; const last = new Set<string>(); await tests.tickModelTests(last, tests.workbench(2)); await settle(last); r = await read(key); assert.equal(r.status, "done"); assert.equal(r.wait, null); assert.deepEqual([r.silent, r.crashes], [0, 0]); await deleteRuns([key]);
    });
    await t.test("this server's own trouble is waited out, a process that keeps dying ends it, and one that dropped out of the line is found", async () => {
      const [a, b, c] = (await tests.addRuns(id, [pick("good")], 3)).map((r) => String(r.id)) as [string, string, string], bench = tests.workbench(2), running = new Set<string>(); await internal.deleteInternalDocument("model_test_open", c);
      g.breakModelTest = (r: Json) => r.id === a ? Object.assign(new Error("too many clients"), { code: "53300" }) : Object.assign(new Error("the draft stopped unexpectedly"), { crashed: true }); await tests.tickModelTests(running, bench); await settle(running);
      let r = await read(a); assert.equal(r.status, "waiting"); assert.equal(r.wait.cause, "server_here"); assert.deepEqual([r.hiccups, r.crashes], [1, 0]); assert.equal((await read(b)).crashes, 1); await tests.tickModelTests(running, bench); assert.equal(running.size, 0); // not before its time
      const now = async () => { for (const k of [a, b]) if ((await internal.readInternalDocument("model_test_open", k))) await internal.saveInternalDocument("model_test_open", k, { data: { next_at: "" } }); await tests.tickModelTests(running, bench); await settle(running); }; await now(); await now();
      assert.equal((await read(b)).status, "failed"); assert.match((await read(b)).reason, /broke off 3 times/); assert.equal((await read(a)).status, "waiting"); delete g.breakModelTest; await now(); assert.equal((await read(a)).status, "done");
      assert.equal(await tests.sweepModelTests(running), 0); await internal.saveInternalDocument("model_test_runs", c, { data: { updated_at: new Date(Date.now() - 120_000).toISOString() } }); assert.equal(await tests.sweepModelTests(running), 1); await now(); assert.equal((await read(c)).status, "done"); await deleteRuns([a, b, c]);
    });
    await t.test("missing buildings are finished under the same number, and a try that fails leaves it as it was", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), key = String(run!.id), running = new Set<string>(), bench = tests.workbench(2); await tests.tickModelTests(running, bench); await settle(running); await assert.rejects(tests.finishRun(key), /no missing buildings/);
      const buildings = { list: [{ n: 1, pins: [1], drawn: true }, { n: 2, pins: [2], drawn: false }] }, before = { status: "done", quality: { facets: 9 }, notes: ["not drawn: building 2 (credit)"], buildings }; await internal.saveInternalDocument("model_test_runs", key, { data: before });
      const made = await tests.finishRun(key); assert.equal(made.status, "waiting"); assert.equal((made as Json).finishing, true); assert.equal((made as Json).finish, undefined); await assert.rejects(tests.finishRun(key), /no missing buildings/); const copy = (await internal.readInternalDocument("model_test_inputs", (await read(key)).finish.copy))!.data as Json; assert.deepEqual(copy.before.drawn, [1]);
      g.breakModelTest = () => new Error("Claude answered 400: no"); await tests.tickModelTests(running, bench); await settle(running); delete g.breakModelTest; const r = await read(key); assert.equal(r.status, "done"); assert.match(r.reason, /missing buildings could not be drawn: .*400/); assert.deepEqual([r.quality.facets, r.finish, r.n], [9, null, run!.n]); await deleteRuns([key]);
    });
    await t.test("a failed attempt can be tried again under its own number, others cannot", async () => {
      const [run] = await tests.addRuns(id, [pick("good")], 1), key = run!.id as string, gone = { data: { status: "running", beat_at: new Date(Date.now() - 200_000).toISOString() } }, idle = new Set<string>();
      await internal.saveInternalDocument("model_test_answers", `${key}-k-0`, { data: { run: key, key: "k-0", message: "from before" } });
      await internal.saveInternalDocument("model_test_runs", key, { data: { ...gone.data, crashes: 2, starts: 3, cost_usd: .2 } }); await tests.tickModelTests(idle, tests.workbench(3)); let r = await read(key); assert.equal(r.status, "failed"); assert.match(r.reason, /unexpectedly during 3/); assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0);
      await assert.rejects(tests.retryRun(runs[0]!.id), /failed or was stopped/); await assert.rejects(tests.retryRun("nope1234"), /no such/);
      const again = await tests.retryRun(key); assert.equal(again.status, "waiting"); assert.equal(again.n, run!.n); assert.equal(again.reason, null); assert.equal(again.cost_usd, .2);
      const running = new Set<string>(); await tests.tickModelTests(running, tests.workbench(3)); await settle(running); r = await read(key); assert.equal(r.status, "done"); assert.equal(r.recalled, "from before"); assert.equal(r.retries, 1); await deleteRuns([key]);
      // An attempt that failed on its own starts fresh: its old answer is what failed.
      g.fakeClaude.asked = 0; await tests.retryRun(runs[2]!.id); const second = new Set<string>(); await tests.tickModelTests(second, tests.workbench(3)); await settle(second); r = await read(runs[2]!.id); assert.equal(r.status, "failed"); assert.equal(g.fakeClaude.asked, 1);
    });
    await t.test("a follow-up gets its drawings and screenshots, and refuses what is not there", async () => {
      await internal.saveInternalDocument("model_test_shots", "shot1", { data: { id: "shot1", project_id: id, type: "image/jpeg", image: "/9j/" } }); const fix = [{ approach: "f", model: "good" }], parents = [runs[0]!.id, runs[1]!.id], notes = [{ shot: "shot1", parent: parents[0], view: "2D", area: [1.4, 2, 3, 4], text: "here" }];
      await assert.rejects(tests.addRuns(id, fix, 1), /needs a drawing/); await assert.rejects(tests.addRuns(id, [pick("good")], 1, { parents, text: "x" }), /cannot follow up/); await assert.rejects(tests.addRuns(id, fix, 1, { parents: [runs[2]!.id], text: "x" }), /no drawing/); await assert.rejects(tests.addRuns(id, fix, 1, { parents }), /what should change/); await assert.rejects(tests.addRuns(id, fix, 1, { parents: [parents[1]], notes }), /missing/);
      const [run] = await tests.addRuns(id, fix, 1, { parents, notes, text: "join them" }), running = new Set<string>(); await tests.tickModelTests(running, tests.workbench(3)); await settle(running); const r = await read(run!.id as string);
      assert.equal(r.status, "done"); assert.deepEqual(r.seen, { labels: ["drawing #1", "drawing #2"], images: [true], points: 3 }); assert.deepEqual(r.follow.notes[0].area, [1, 2, 3, 4]); assert.equal(r.n, 6);
    });
    await t.test("a conversation is remembered, and carries on through the fix it leads to", async () => {
      const parents = [runs[0]!.id], q = [{ approach: "q", model: "good" }], notes = [{ shot: "shot1", parent: parents[0], view: "2D", text: "here" }], work = async (made: Json[]) => { const running = new Set<string>(); await tests.tickModelTests(running, tests.workbench(1)); await settle(running); return read(made[0]!.id as string); };
      const first = await work(await tests.addRuns(id, q, 1, { parents, notes, text: "Q1" })), talk = first.follow.talk; assert.equal(first.status, "done"); assert.equal(first.n, undefined); assert.equal(talk, first.id); assert.deepEqual(first.heard, []);
      const waiting = await tests.addRuns(id, q, 1, { parents, text: "Q2", talk }); await assert.rejects(tests.addRuns(id, q, 1, { parents, text: "Q3", talk }), /still answering/); const second = await work(waiting); assert.deepEqual(second.heard, ["ask:Q1>Answer to Q1:1"]);
      await assert.rejects(tests.addRuns(id, q, 1, { parents: [runs[1]!.id], text: "x", talk }), /something else/); await assert.rejects(tests.addRuns(id, q, 2, { parents, text: "x" }), /one model/);
      const fixed = await work(await tests.addRuns(id, [{ approach: "f", model: "good" }], 1, { parents, text: "Fix it", talk })); assert.equal(fixed.n, 7); assert.deepEqual(fixed.follow.turns, [first.id, second.id]);
      await work(await tests.addRuns(id, q, 1, { parents, text: "Later", talk })); const after = await work(await tests.addRuns(id, q, 1, { parents: [fixed.id], text: "And now?" })); assert.deepEqual(after.heard.map((h: string) => h.split(">")[0]), ["ask:Q1", "ask:Q2", "fix:Fix it"]); assert.equal(after.drawings, 1);
    });
    await t.test("pictures for the fix window do not wait for attempts", async () => {
      await internal.saveInternalDocument("model_test_open", `views-${id}`, { data: { id: `views-${id}`, kind: "views", project_id: id } }); const running = new Set<string>(["x"]); await tests.tickModelTests(running, tests.workbench(1)); running.delete("x"); await settle(running);
      assert.equal(((await internal.readInternalDocument("model_test_views", id))?.data as Json).status, "ready"); assert.ok(((await internal.readInternalDocument("model_test_views", `${id}-height`))?.data as Json).image); assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0);
    });
    await t.test("starting data is fetched once, reused with its first time and price, and fetching again leaves older attempts theirs", async () => {
      const data = await import("../firstmeasure/model_test_data.js"), needs = (more = {}) => ({ wants: ["ground", "quad", "planes"], format: { ground: "1", quad: "1", planes: "a" }, place: "here", ...more }); let made = 0, quad = false; const asked: string[][] = [];
      const gather = async (need: string[], files: Json, keep: Function, lack: Function) => { asked.push(need); if (!need.includes("ground")) assert.ok(files.ground); await new Promise((r) => setTimeout(r, 10)); for (const p of need) if (p === "quad" && !quad) await lack(p, "no capture"); else await keep(p, Buffer.from(`${p}-${++made}`), { ms: 4000, cost_usd: p === "quad" ? null : .01 }); }, get = (asks = {}, more = {}) => data.startingData("house1", needs(more), asks, gather as never), since = new Date(Date.now() - 1000).toISOString(), said = async (s: Json, p: string) => String(await (await import("node:fs/promises")).readFile(s.files[p]));
      const batch = await Promise.all([1, 2, 3, 4].map(() => get({ since }))); assert.deepEqual(asked, [["ground", "quad", "planes"]]); assert.deepEqual(batch.map((s) => s.fetched.length), [2, 0, 0, 0]); assert.equal(new Set(batch.map((s) => s.copy.id)).size, 1); assert.deepEqual(batch[3]!.parts.map((p) => [p.part, p.ms, p.cost_usd]), [["ground", 4000, .01], ["planes", 4000, .01]]); assert.equal(batch[3]!.missing.quad, "no capture");
      quad = true; const later = await get({ since: new Date(Date.now() + 5).toISOString() }); assert.deepEqual(asked.at(-1), ["quad"]); assert.equal(later.copy.id, batch[0]!.copy.id); assert.equal(later.parts.find((p) => p.part === "quad")!.cost_usd, null); assert.equal(await said(later, "ground"), "ground-1"); // what was missing is looked for by the next one, alone
      const [one, two] = await Promise.all([get({ token: "t1" }), get({ token: "t1" })]); assert.equal(one!.copy.id, two!.copy.id); assert.notEqual(one!.copy.id, later.copy.id); assert.equal((await get()).copy.id, one!.copy.id); const old = await get({ copy: later.copy.id }); assert.equal(await said(old, "ground"), "ground-1"); assert.equal(old.fetched.length, 0);
      await data.dropKeptFiles(); const count = asked.length; assert.equal(await said(await get({ copy: later.copy.id }), "planes"), "planes-2"); assert.equal(asked.length, count); // from the database, after a restart
      const planes = await get({}, { format: { ground: "1", quad: "1", planes: "b" } }); assert.deepEqual(asked.at(-1), ["planes"]); assert.equal(planes.copy.id, one!.copy.id); assert.notEqual((await get({}, { format: { ground: "2", quad: "1", planes: "b" } })).copy.id, one!.copy.id); const moved = await get({}, { place: "there" }); assert.ok(moved.fetched.includes("ground"));
      const fails = data.startingData("house2", needs(), {}, async () => { throw new Error("down"); }); await assert.rejects(fails, /down/); assert.equal((await data.keptFor("house2")).current, undefined); const half = await data.startingData("house2", needs({ wants: ["ground"] }), {}, async (_n, _f, keep) => keep("ground", Buffer.from("x"), { ms: 1, cost_usd: 0, partial: true })); assert.ok(half.files.ground); assert.equal((await data.keptFor("house2")).current, undefined);
      const left = (await data.forgetData("house1")).length; assert.equal(left, 4); assert.deepEqual(await data.keptFor("house1"), {}); assert.equal((await internal.listInternalDocuments("model_test_data_parts")).length, 1);
    });
    await t.test("an attempt remembers its copy, and a follow-up starts from the same one", async () => {
      const file = path.join(editor, ".auto_draft", "index.mjs.php"), before = await (await import("node:fs/promises")).readFile(file, "utf8");
      await writeFile(file, `${before}
        export const startNeeds = async () => ({ wants: ["ground"], format: { ground: "1", companion: "1" }, place: "x" });
        export const gatherStart = async (need, deps) => { globalThis.fetches = (globalThis.fetches || 0) + 1; await deps.functions.keep("ground", new TextEncoder().encode("g" + globalThis.fetches), { ms: 7000, cost_usd: 0 }); };`);
      const work = async (made: Json[]) => { const running = new Set<string>(); await tests.tickModelTests(running, tests.workbench(2)); await settle(running); return Promise.all(made.map((r) => read(r.id as string))); };
      const first = await work(await tests.addRuns(id, [pick("good")], 3)); assert.deepEqual(first.map((r) => r.status), ["done", "done", "done"]); assert.equal((globalThis as Json).fetches, 1); assert.equal(first.filter((r) => r.data.parts[0].reused).length, 2); assert.deepEqual([...new Set(first.map((r) => r.data.parts[0].ms))], [7000]);
      const [fresh, again] = await work(await tests.addRuns(id, [pick("good")], 2, null, true)); assert.equal((globalThis as Json).fetches, 2); assert.equal(fresh!.data.copy, again!.data.copy); assert.notEqual(fresh!.data.copy, first[0]!.data.copy);
      const [fix] = await work(await tests.addRuns(id, [{ approach: "f", model: "good" }], 1, { parents: [first[0]!.id], text: "x" })); assert.equal(fix!.data.copy, first[0]!.data.copy); const [next] = await work(await tests.addRuns(id, [pick("good")], 1)); assert.equal(next!.data.copy, fresh!.data.copy); assert.equal((globalThis as Json).fetches, 2);
      // The actual inputs (and the all-in cost) change without fetching again.
      const data=await import("../firstmeasure/model_test_data.js");
      const saved=await data.startingData(id,{wants:["ground","companion"],format:{ground:"1",companion:"1"},place:"x"},{},
        async (need,_,keep)=>{assert.deepEqual(need,["companion"]);await keep("companion",Buffer.from("[]"),{ms:100,cost_usd:.08,count:2});});
      saved.release();
      const withPhotos=async()=>{const made=await tests.addRuns(id,[pick("good")],1);await internal.saveInternalDocument("model_test_runs",String(made[0]!.id),{data:{use_companion:true}});return (await work(made))[0]!;};
      const on=await withPhotos();
      assert.equal(on.data.used_companion,true); assert.equal(on.listing,true); assert.equal(on.cost_usd,.13);
      assert.equal(on.data.parts.find((p:Json)=>p.part==="companion").reused,true);
      const [off]=await work(await tests.addRuns(id,[pick("good")],1));
      assert.equal(off!.listing,false);assert.equal(off!.cost_usd,.05);assert.equal(off!.data.copy,on.data.copy);
      const [newBase]=await work(await tests.addRuns(id,[pick("good")],1,null,true));
      assert.equal(newBase!.listing,false);assert.equal((await withPhotos()).data.parts.at(-1).id,on.data.parts.at(-1).id);
      await internal.saveInternalDocument("model_test_open", `data-${id}`, { data: { id: `data-${id}`, kind: "data", project_id: id, forget: true } }); await work([]); const kept = await internal.readInternalDocument("model_test_data", id); assert.equal(kept, null); assert.equal((await internal.listInternalDocuments("model_test_open")).length, 0);
      // A paid search with zero matches is still a paid, reusable result.
      // A sibling attempt, an ordinary reuse and a control must not buy it again.
      const {env}=await import("../src/config/env.js"), sharp=(await import("sharp")).default;
      const previous={dataEnvironment:env.dataEnvironment,openaiApiKey:env.openaiApiKey}, real=globalThis.fetch;
      const property=(await storage.createProject({address:"2 Test Way",pins:[{lat:35,lng:-80}]})).manifest;
      const propertyId=String(property.id);
      await storage.saveArtifact(propertyId,"google.png",await sharp({create:{width:400,height:400,channels:3,background:"white"}}).png().toBuffer());
      let searches=0;
      try {
        Object.assign(env,{dataEnvironment:"development",openaiApiKey:"fixture"});
        globalThis.fetch=async (_url,init)=>{
          const payload=JSON.parse(String(init?.body));assert.equal(payload.tools[0].type,"web_search");searches++;
          return Response.json({output:[{type:"web_search_call"},{type:"message",content:[{text:'{"pages":[]}'}]}],usage:{input_tokens:500,output_tokens:20}});
        };
        const attempt=(options:Json,n=1)=>tests.addRuns(propertyId,[pick("good")],n,null,false,"",options).then(work);
        const [miss]=await attempt({use_companion:true});assert.equal(searches,0);assert.equal(miss!.listing,false);
        const paid=await attempt({fetch_companion:true,use_companion:true},3);
        assert.equal(searches,1);assert.ok(paid.every(r=>!r.listing&&r.data.parts.at(-1).part==="companion"&&r.data.parts.at(-1).count===0));
        assert.equal(new Set(paid.map(r=>r.data.parts.at(-1).id)).size,1);
        await attempt({fetch_companion:true,use_companion:true});await attempt({});assert.equal(searches,1);
        // A worker without the key leaves the search to a web server that has one.
        const photos=await import("../firstmeasure/photo_tests.js");
        Object.assign(env,{openaiApiKey:""});
        const waiting=photos.searchPhotos(propertyId,"2 Test Way","web-token","org",{waitMs:400});
        while(!(await internal.listInternalDocuments("model_test_photo_asks")).length) await new Promise(go=>setTimeout(go,5));
        Object.assign(env,{openaiApiKey:"fixture"});
        await Promise.all([photos.answerPhotoAsks(),photos.answerPhotoAsks()]);
        const found=await waiting;assert.equal(searches,2);assert.equal(found.about.count,0);assert.match(found.about.note,/Terra/);
        assert.equal((await internal.listInternalDocuments("model_test_photo_asks")).length,0);
      } finally { globalThis.fetch=real;Object.assign(env,previous); }
      await writeFile(file, before); // what follows runs with an edition from before this
    });
    await t.test("structure creation prefers photography for every available side and building", async () => {
      const photo = Buffer.from("photo"), tile = Buffer.from("tile");
      const all = { north: photo, south: photo, east: photo, west: photo };
      const calls: string[] = [];
      const image = async (_id: string, side: string) => { calls.push(side); return tile; };
      const full = await tests.quadFor("all-photo", { photograph: async () => all, image });
      assert.deepEqual(full.images, all);
      assert.deepEqual(calls, []);
      const mixed = await tests.quadFor("mixed", { photograph: async () => ({ ...all, east: undefined }), image });
      assert.deepEqual(mixed.images, { ...all, east: tile });
      assert.deepEqual([full.photos, mixed.photos], [["north","south","east","west"], ["north","south","west"]]);
      assert.deepEqual(calls, ["east"]);
      const failed = await tests.quadFor("offline", { photograph: async () => { throw Error("offline"); }, image });
      assert.deepEqual(Object.values(failed.images as Json), [tile,tile,tile,tile]);
      assert.deepEqual(failed.photos, []);
      const partial = await tests.quadFor("no-mesh", { photograph: async () => ({north: photo}), image: async () => { throw { statusCode:404 }; } });
      assert.deepEqual(partial.images, {north:photo});
      const buildings = await tests.quadPlaces("many", [{lat:1,lng:2},{lat:3,lng:4},{lat:5,lng:6}], {
        photograph: async () => [all, {east:photo}, {south:photo}],
        draw: async (_,at) => {
          assert.deepEqual(at, [{lat:3,lon:4},{lat:5,lon:6}]);
          return [{north:tile,south:tile,east:tile,west:tile}, null];
        }
      });
      assert.deepEqual(buildings.map(b => b.images), [all, {north:tile,south:tile,east:photo,west:tile}, {south:photo}]);
    });
    await t.test("new drawings refresh legacy quad and near parts once, keeping the original copy", async () => {
      const data = await import("../firstmeasure/model_test_data.js");
      const needs = { wants:["ground","quad","near"], format:{ground:"1",quad:"1",near:"1"}, place:"same" };
      const gather: import("../firstmeasure/model_test_data.js").Gather = async (need, _files, keep) => {
        for (const name of need) await keep(name, Buffer.from(name), {ms:1,cost_usd:null});
      };
      const old = await data.startingData("old-quad",needs,{},gather);
      const fresh = {...needs,photoFirst:true};
      const next = await data.startingData("old-quad",fresh,{},gather);
      assert.deepEqual(next.fetched, ["quad","near"]);
      assert.notEqual(next.copy.id, old.copy.id);
      assert.equal(next.copy.parts.ground?.id, old.copy.parts.ground?.id);
      const resumed = await data.startingData("old-quad",fresh,{copy:old.copy.id},gather);
      assert.deepEqual(resumed.fetched, []);
      assert.equal(resumed.copy.parts.quad?.id,old.copy.parts.quad?.id);
      const again = await data.startingData("old-quad",fresh,{},gather);
      assert.deepEqual(again.fetched, []);
      for (const start of [old,next,resumed,again]) start.release();
      await data.forgetData("old-quad");
    });
    await t.test("the quad view is drawn once for a batch, waits its turn, and says why there is none", async () => {
      const error = (code: string, statusCode: number) => Object.assign(new Error(code), { code, statusCode }); let calls = 0, busy = 2; const image = async (_id: string, side: string) => { calls++; if (busy-- > 0) throw error("quad_busy", 503); return Buffer.from(side); };
      const [one, two] = await Promise.all([tests.quadFor("batch", { image, waitMs: 1 }), tests.quadFor("batch", { image, waitMs: 1 })]); assert.equal(one, two); assert.deepEqual(Object.entries(one.images as Json).map(([k, v]) => [k, String(v)]), ["north", "south", "east", "west"].map((k) => [k, k])); assert.ok(calls <= 12); const before = calls; await tests.quadFor("batch", { image }); assert.equal(calls, before);
      const none = (code: string, status: number, why = "x") => tests.quadFor("none", { image: async () => { throw error(code, status); }, capture: async () => { throw error(why, 502); }, waitMs: 1 }); assert.match(String((await none("google_3d_manifest_not_found", 404, "google_3d_tiles_not_found")).missing), /no 3D pictures of this place/); assert.match(String((await none("google_3d_manifest_not_found", 404)).missing), /try again/); assert.match(String((await none("quad_render_failed", 502)).missing), /could not draw/); // a failure is not remembered
      let made = 0; const late = await tests.quadFor("late", { image: async (_id, side) => { if (!made) throw error("google_3d_manifest_not_found", 404); return Buffer.from(side); }, capture: async () => { made++; }, waitMs: 1 }); assert.equal(made, 1); assert.equal(Object.keys(late.images as Json).length, 4); // a property without a capture gets one
      const stuck = await tests.quadFor("stuck", { image: async () => { throw error("google_3d_manifest_not_found", 404); }, capture: async () => {}, waitMs: 1 }); assert.match(String(stuck.missing), /shows nothing/);
      let drawn = 0; const spots = await tests.quadPlaces("far", [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }], { draw: async (_id, at) => { if (!drawn++) throw error("google_3d_manifest_not_found", 404); assert.deepEqual(at[1], { lat: 3, lon: 4 }); return [{ north: Buffer.from("n") }, null]; }, capture: async () => {}, waitMs: 1 }); assert.equal(drawn, 2); assert.ok(spots[0]!.images); assert.match(String(spots[1]!.missing), /does not reach/); // each building its own four pictures
      const farm = String((await storage.createProject({ address: "3 Test Way", lat: 35, lng: -80, pins: [{ lat: 35, lng: -80 }, { lat: 35.001, lng: -80 }] })).manifest.id); let asked: Json = {}; await tests.captureFor(farm, async (input) => { asked = input; }); assert.equal(asked.lat, 35); assert.ok(Number(asked.radiusMeters) >= 150); // reaches the far pin
    });
    await t.test("a sketch keeps the holes a lower roof shows through, and old sketches are redrawn", async () => {
      const sq = (a: number, b: number) => [{ x: a, y: a }, { x: b, y: a }, { x: b, y: b }, { x: a, y: b }], points = [...sq(0, 100), ...sq(20, 40), ...sq(60, 70)], face = { layer: 2, pointIndices: [0, 1, 2, 3], holeIndices: [[4, 5, 6, 7], [8, 9, 10, 11]] };
      const connections = [[8, 9], [9, 10], [10, 11], [11, 8]].map(([startIdx, endIdx]) => ({ startIdx, endIdx, type: "skylight" })), s = tests.sketchOf({ points, connections, manualFaces: [face, { layer: 1, pointIndices: [4, 5, 6, 7] }] })!;
      assert.deepEqual(s.faces, [[1, "20,20 40,20 40,40 20,40"], [2, "0,0 100,0 100,100 0,100", "20,20 40,20 40,40 20,40"]]);
      const old = (await read(runs[0]!.id as string)).sketch; await internal.saveInternalDocument("model_test_runs", runs[0]!.id as string, { data: { ...(await read(runs[0]!.id as string)), sketch: { w: 1, h: 1, faces: [] } } }); await tests.redrawSketches(); assert.deepEqual((await read(runs[0]!.id as string)).sketch, old);
    });
    await t.test("a sketch tells which roof is on top from the heights, whatever order the faces came in", async () => {
      const box = (x: number, y: number, w: number, h: number, z: number, tilt = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([a, b]) => ({ x: a!, y: b!, z: z + tilt * (b! - y) })), draw = (...boxes: ReturnType<typeof box>[]) => tests.sketchOf({ points: boxes.flat(), connections: [], manualFaces: boxes.map((_, i) => ({ layer: 1, pointIndices: [0, 1, 2, 3].map((k) => i * 4 + k) })) })!;
      const main = box(0, 0, 100, 50, 6, .02), porch = (z: number) => box(20, 47, 40, 23, z); // the porch reaches 3 in under the main roof, which is 7 high there
      for (const [first, second] of [[main, porch(5)], [porch(5), main]] as const) { const s = draw(first, second); assert.equal(s.covered!.length, 3); assert.ok(s.covered!.includes("20,47 60,47") && s.covered!.includes("60,47 60,50")); assert.ok(s.lines!.includes("60,50 60,70") && s.lines!.includes("100,50 0,50")); assert.match(String(s.faces.at(-1)![1]), /^0,0 /); }
      const over = draw(porch(9), main); assert.deepEqual(over.covered, ["60,50 20,50"]); assert.match(String(over.faces.at(-1)![1]), /^20,47 /); // now the porch is above, so the main roof's edge is the covered one
      const joined = draw(box(0, 0, 50, 50, 6), box(50, 0, 50, 50, 6)); assert.deepEqual(joined.covered, []); assert.equal(joined.lines!.length, 7); // a shared line is drawn once
      assert.equal(draw(main.map((p) => ({ ...p, z: null as unknown as number })), porch(5)).covered, undefined);
    });
    await t.test("the project is untouched", async () => { assert.equal(JSON.stringify(await storage.readManifest(id)), before); assert.equal((await storage.readAppMetadata(id).catch(() => null) as Record<string, unknown> | null)?.geometry, undefined); });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => null); }
});
