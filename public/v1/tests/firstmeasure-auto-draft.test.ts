import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// Orders with auto_draft: true are held for the drafting account, drafted by measure/internal/.auto_draft (stood in for
// here) and sent to QA. Anything that goes wrong must end with the order in the drafting queue, never stuck.
test("auto draft holds, drafts and hands back orders", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "firstmeasure-auto-draft-test-")), editor = path.join(root, "editor");
  Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "sqlite", FIRSTMEASURE_STORAGE_ROOT: root, FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "projects-index.sqlite"), FIRSTMEASURE_JOB_WORKERS: "0", INTERNAL_STORAGE_ROOT: path.join(root, "internal"), PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PROVIDER_KEYS_PATH: path.join(root, "keys.json"), FIRSTMEASURE_EDITOR_RUNTIME_ROOT: editor, FIRSTMEASURE_PDF_BROWSER: process.execPath, PUBLIC_BASE_URL: "http://127.0.0.1:1" });
  delete process.env.ANTHROPIC_API_KEY; delete process.env.FIRSTMEASURE_AUTO_DRAFT_API_KEY;
  await mkdir(path.join(editor, ".auto_draft"), { recursive: true });
  // The stand-in: the address says how the draft goes.
  await writeFile(path.join(editor, ".auto_draft", "index.mjs.php"), `<?php exit; ?>
    export const notSuitable = (m) => m.pins.length > 1 ? "more than one structure" : "";
    export async function askClaude(ask, { ready, onState, patienceMs, apiKey }) {
      const g = globalThis.fakeOrders ??= { asked: [], now: 0, most: 0 }; ready(); if (await apiKey() !== "test-key" || !(patienceMs > 0)) throw new Error("no key or no patience"); g.asked.push(ask.key); g.now++; g.most = Math.max(g.most, g.now); onState("claude");
      try { if (g.broke) throw Object.assign(new Error("The Anthropic account is out of credits, and that did not pass in 7 minutes."), { keep: true, waited: true }); if (g.hold) await g.hold; ready(); return { message: "paid", ms: 50 }; } finally { g.now--; }
    }
    export async function stepOrder(record, save, deps) {
      if (deps.data.apiKey || deps.data.cookies) throw new Error("drawing needs no key and no sign-in");
      if (!record.answer) { const key = "q-" + deps.data.manifest.id; if (!(await deps.functions.recall(key))) return { ask: { key, words: "w", at: 0, file: deps.data.folder + "/q.json" } }; }
      await save({ turns: [{ cost: .05, usage: { input_tokens: 10, output_tokens: 5 } }], cost_usd: .05, answer: { kept: true } });
      if (/unsure/.test(deps.data.manifest.address) && !globalThis.sure) throw Object.assign(new Error("poor draft"), { final: true }); return { done: true };
    }
    export async function sendOrder(record, save, deps) {
      if (!record.answer || !deps.data.cookies.length) throw new Error("nothing to send"); (globalThis.sentOrders ??= []).push(deps.data.manifest.id);
      await deps.functions.saveMetadata({ geometry: { points: [1] } });
      if (/poor/.test(deps.data.manifest.address)) throw Object.assign(new Error("poor draft"), { final: true });
      if (/crash/.test(deps.data.manifest.address)) throw new Error("browser crashed sk-ant-secret123");
    }`);
  try {
    const storage = await import("../firstmeasure/storage.js"), auto = await import("../firstmeasure/auto_draft.js"), internal = await import("../internal/storage.js"), index = await import("../firstmeasure/project_index.js");
    await index.ensureFirstMeasureProjectIndexReady();
    const order = async (address: string, extra: Record<string, unknown> = {}) => (await storage.createProject({ address, pins: [{ lat: 35, lng: -80 }], auto_draft: true, ...extra } as never) as { project_id?: string; id?: string; projectId?: string });
    const benches = auto.orderBenches(2), g = globalThis as Record<string, any>;
    const idOf = (made: Record<string, unknown>) => String(made.project_id ?? made.projectId ?? made.id ?? (made.manifest as { id?: string })?.id);
    const record = async (id: string) => (await internal.readInternalDocument("auto_drafts", id))?.data as Record<string, any>;
    const workflow = async (id: string) => ((await storage.readManifest(id)).workflow ?? {}) as Record<string, any>;
    const settle = async (running: Set<string>) => { for (let i = 0; i < 600 && running.size; i++) await new Promise((r) => setTimeout(r, 50)); assert.equal(running.size, 0); };
    const run = async (id: string) => { await storage.updateStatus(id, "ready"); const running = new Set<string>(); await auto.tickAutoDrafts(running, benches); await settle(running); };

    await t.test("the flag must be exactly true", () => { assert.equal(auto.wantsAutoDraft({ auto_draft: true }), true); for (const v of ["true", 1, false, undefined]) assert.equal(auto.wantsAutoDraft({ auto_draft: v }), false); });
    await t.test("a worker without a key passes the order straight to people", async () => {
      const id = idOf(await order("1 No Key Way")); assert.equal(await auto.requestAutoDraft(id), true); await auto.tickAutoDrafts(new Set(), benches);
      assert.equal((await storage.readManifest(id)).workflow?.reserved_to ?? null, null); assert.equal((await record(id)).status, "handed_over"); assert.equal((await internal.listInternalDocuments("auto_draft_open")).length, 0);
    });
    await t.test("a key saved on the provider keys page turns it on without a restart", async () => {
      assert.equal(await auto.autoDraftReady(), false);
      await internal.saveInternalDocument("server_config", "firstmeasure_auto_draft_api_key", { data: { key: "firstmeasure_auto_draft_api_key", value: "page-key" } }, { replace: true });
      assert.equal(await auto.autoDraftReady(), true);
      await internal.deleteInternalDocument("server_config", "firstmeasure_auto_draft_api_key"); assert.equal(await auto.autoDraftReady(), false);
    });
    await writeFile(path.join(root, "keys.json"), JSON.stringify({ anthropic: { api_key: "test-key" } }));
    await t.test("a flagged order is reserved for the drafting account and waits for imagery", async () => {
      const id = idOf(await order("2 Good Way")); assert.equal((await storage.readManifest(id)).auto_draft, true); assert.equal(await auto.requestAutoDraft(id), true);
      assert.equal((await workflow(id)).reserved_to?.name, "Drafting Desk");
      const running = new Set<string>(); await auto.tickAutoDrafts(running, benches); assert.equal(running.size, 0); assert.equal((await record(id)).status, "waiting");
      await run(id); const manifest = await storage.readManifest(id);
      assert.equal((await record(id)).status, "submitted"); assert.equal((await record(id)).cost_usd, .05); assert.equal((await workflow(id)).assigned_to?.name, "Drafting Desk");
      const drafter = await internal.readInternalUser("drafting-desk@internal.invalid") as Record<string, unknown>; assert.equal(drafter.is_offline, true); assert.equal(drafter.role, "technician");
    });
    await t.test("a poor draft goes to people at once, without its geometry", async () => {
      const id = idOf(await order("3 poor Way")); await auto.requestAutoDraft(id); await run(id); const manifest = await storage.readManifest(id);
      assert.equal((await record(id)).status, "handed_over"); assert.equal(manifest.workflow?.assigned_to ?? null, null); assert.equal(manifest.workflow?.reserved_to ?? null, null); assert.ok(["ready", "requeue", "queued"].includes(String(manifest.status)), String(manifest.status));
      assert.equal((await storage.readAppMetadata(id) as Record<string, unknown>).geometry, undefined);
    });
    await t.test("a poor draft can be sent again with its paid drawing, until a person has the order", async () => {
      const id = idOf(await order("7 unsure Way")); await auto.requestAutoDraft(id); await run(id); assert.equal((await record(id)).status, "handed_over");
      g.sure = true; await auto.sendAutoDraftAgain(id); assert.equal((await record(id)).status, "waiting"); assert.equal((await workflow(id)).reserved_to?.name, "Drafting Desk"); await assert.rejects(auto.sendAutoDraftAgain(id), /no saved drawing/);
      const running = new Set<string>(); await auto.tickAutoDrafts(running, benches); await settle(running); assert.equal((await record(id)).status, "submitted"); assert.equal((await record(id)).reason, null);
      const other = idOf(await order("8 poor Way")); await auto.requestAutoDraft(other); await run(other); const manifest = await storage.readManifest(other);
      manifest.workflow = { ...manifest.workflow, assigned_to: { email: "tech@example.com", name: "Tech" } } as never; manifest.status = "in_progress"; await storage.saveManifest(other, manifest);
      await assert.rejects(auto.sendAutoDraftAgain(other), /already has/); assert.equal((await record(other)).status, "handed_over");
    });
    await t.test("a crash is retried after a pause with the paid answer, then goes to people; secrets stay out of the reason", async () => {
      const id = idOf(await order("4 crash Way")); await auto.requestAutoDraft(id); await run(id);
      let r = await record(id); assert.equal(r.status, "waiting"); assert.deepEqual(r.answer, { kept: true }); assert.doesNotMatch(r.reason, /secret123/);
      const again = async () => { const running = new Set<string>(); await auto.tickAutoDrafts(running, benches); await settle(running); r = await record(id); };
      await again(); assert.equal(r.attempts, 1); // still in the pause
      for (const attempts of [2, 3]) { await internal.saveInternalDocument("auto_drafts", id, { data: { retry_at: "" } }); await again(); assert.equal(r.attempts, attempts); }
      assert.equal(r.status, "handed_over");
    });
    await t.test("orders it does not draft go straight to people, at no cost", async () => {
      const id = idOf(await order("5 Two Way", { pins: [{ lat: 35, lng: -80 }, { lat: 35.001, lng: -80 }] })); await auto.requestAutoDraft(id); await run(id);
      const r = await record(id); assert.equal(r.status, "handed_over"); assert.equal(r.cost_usd, 0); assert.equal((await storage.readManifest(id)).workflow?.reserved_to ?? null, null);
    });
    await t.test("an order somebody else took is left alone", async () => {
      const id = idOf(await order("6 Taken Way")); await auto.requestAutoDraft(id); const manifest = await storage.readManifest(id);
      manifest.workflow = { ...manifest.workflow, reserved_to: null, assigned_to: { email: "tech@example.com", name: "Tech" } } as never; manifest.status = "in_progress"; await storage.saveManifest(id, manifest);
      const running = new Set<string>(); await auto.tickAutoDrafts(running, benches); await settle(running);
      assert.equal((await record(id)).status, "handed_over"); assert.equal((await workflow(id)).assigned_to?.email, "tech@example.com"); assert.equal((await internal.listInternalDocuments("auto_draft_open")).length, 0);
    });
    const open = async () => (await internal.listInternalDocuments("auto_draft_open")).length, patch = (id: string, data: Record<string, unknown>) => internal.saveInternalDocument("auto_drafts", id, { data });
    await t.test("any number wait for Claude at once, and a restart in the middle pays for nothing twice", async () => {
      const ids: string[] = []; for (let i = 0; i < 40; i++) { const id = idOf(await order(`${i} Many Way`)); await auto.requestAutoDraft(id); await storage.updateStatus(id, "ready"); ids.push(id); }
      let go = () => {}; g.fakeOrders = { asked: [], now: 0, most: 0, hold: new Promise<void>((done) => { go = done; }) }; const first = new Set<string>(); await auto.tickAutoDrafts(first, benches);
      for (let i = 0; i < 600 && g.fakeOrders.now < 40; i++) await new Promise((r) => setTimeout(r, 25)); assert.equal(g.fakeOrders.most, 40);
      const one = await record(ids[0]!); assert.equal(one.status, "drafting"); assert.equal(one.doing, "claude"); const second = new Set<string>(); await auto.tickAutoDrafts(second, benches); assert.equal(second.size, 0); // another worker leaves them alone
      const paid = new Set(ids.slice(0, 10)); for (const id of paid) { await internal.saveInternalDocument("auto_draft_answers", `${id}-q-${id}`, { data: { message: "paid", ms: 50 } }); }
      await auto.parkAutoDrafts(first); go(); await settle(first); assert.ok((await record(ids[0]!)).cut_off); g.fakeOrders = { asked: [], now: 0, most: 0 };
      const next = new Set<string>(); await auto.tickAutoDrafts(next, benches); await settle(next); for (const id of ids) { const r = await record(id); assert.equal(r.status, "submitted", r.reason); assert.equal(r.attempts, 1); assert.deepEqual(r.answers ?? [], []); }
      assert.equal(g.fakeOrders.asked.length, 30); assert.equal(g.fakeOrders.asked.filter((k: string) => paid.has(k.slice(2))).length, 0); assert.equal(await open(), 0);
    });
    await t.test("a person gets the order when Claude keeps refusing, or when it takes too long in all", async () => {
      const id = idOf(await order("9 Broke Way")); await auto.requestAutoDraft(id); g.fakeOrders = { asked: [], now: 0, most: 0, broke: true }; await run(id); let r = await record(id); assert.equal(r.status, "handed_over"); assert.match(r.reason, /out of credits/); assert.equal((await workflow(id)).assigned_to ?? null, null);
      const slow = idOf(await order("10 Slow Way")); await auto.requestAutoDraft(slow); await patch(slow, { begun_at: new Date(Date.now() - 3_600_000).toISOString() }); g.fakeOrders = { asked: [], now: 0, most: 0 }; await run(slow); r = await record(slow); assert.equal(r.status, "handed_over"); assert.match(r.reason, /in time/); assert.equal(g.fakeOrders.asked.length, 0);
    });
    await t.test("a server that keeps dying gives the order to a person, and one cut short while handing over is handed over", async () => {
      const id = idOf(await order("11 Dying Way")); await auto.requestAutoDraft(id); await storage.updateStatus(id, "ready"); await patch(id, { status: "drafting", worker: "dead", doing: "computing", attempts: 3 }); const running = new Set<string>(); await auto.tickAutoDrafts(running, benches); await settle(running); assert.equal((await record(id)).status, "handed_over");
      const half = idOf(await order("12 Half Way")); await auto.requestAutoDraft(half); await patch(half, { status: "drafting", worker: "dead", handing: "poor draft" }); await auto.tickAutoDrafts(running, benches); const r = await record(half); assert.equal(r.status, "handed_over"); assert.equal(r.reason, "poor draft"); assert.equal((await workflow(half)).reserved_to ?? null, null);
    });
    await t.test("an order that dropped out of the line is found again", async () => {
      const id = idOf(await order("13 Lost Way")); await auto.requestAutoDraft(id); await internal.deleteInternalDocument("auto_draft_open", id); assert.equal(await auto.sweepAutoDrafts(new Set()), 0); // just now is no reason yet
      await patch(id, { updated_at: new Date(Date.now() - 120_000).toISOString() }); assert.equal(await auto.sweepAutoDrafts(new Set()), 1); await run(id); assert.equal((await record(id)).status, "submitted");
    });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => null); }
});

// It ships on the measure-internal lane, so a platform checkout may not have it.
const folder = fileURLToPath(new URL("../../measure/internal/.auto_draft", import.meta.url));
test("the real pipeline runs in its own thread and reports back through it", { skip: !existsSync(path.join(folder, "index.mjs.php")) }, async () => {
  const { unpackPipeline } = await import("../firstmeasure/auto_draft.js");
  const { runAutoDraft } = await import(pathToFileURL(unpackPipeline(folder)).href), asked: string[] = [], file = (name: string) => import.meta.resolve(name);
  const functions = { read: async (name: string) => { asked.push(name); return null; }, readMetadata: async () => null, saveMetadata: async () => {}, onUsage: async () => {} };
  const data = { manifest: { id: "x", lat: 35, lng: -80, pins: [] }, apiKey: "test", apple: null, cookies: [], editorUrl: "", executablePath: "", modules: { sharp: file("sharp"), geotiff: file("geotiff"), playwright: file("playwright-core") } };
  await assert.rejects(runAutoDraft({}, async () => {}, { functions, data }), (e: Error & { final?: boolean }) => /height map/.test(e.message) && e.final === true);
  assert.ok(asked.includes("dsm.tif"));
});
