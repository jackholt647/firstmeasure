import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

type Json = Record<string, any>;
test("full exterior test copies stay blind, never become work and can be removed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "firstmeasure-exterior-tests-"));
  Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "sqlite", FIRSTMEASURE_STORAGE_ROOT: root, FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "projects-index.sqlite"), FIRSTMEASURE_JOB_WORKERS: "0", INTERNAL_STORAGE_ROOT: path.join(root, "internal"), PLATFORM_STORAGE_ROOT: path.join(root, "platform") });
  try {
    const storage = await import("../firstmeasure/storage.js"), ext = await import("../firstmeasure/exterior_tests.js"), tests = await import("../firstmeasure/model_tests.js"), internal = await import("../internal/storage.js"), index = await import("../firstmeasure/project_index.js"); await index.ensureFirstMeasureProjectIndexReady();
    const doc = async (c: string, id: string) => (await internal.readInternalDocument(c, id))?.data as Json | undefined, gone = (id: string) => assert.rejects(storage.readManifest(id));
    await assert.rejects(ext.startExterior({ address: "x" }), /location/);
    const { test: id, answer } = await ext.startExterior({ address: "1 Test Way", lat: 35, lng: -80, pins: [{ lat: 35, lng: -80, note: "secret" }], email: "a@b.c", photos: [{ file_name: "customer-reference-0.jpg", original_name: "Jane.jpg", view: "front" }], videos: [{ file_name: "customer-reference-1.mp4", view: "orbital_video" }] });
    const manifest = await storage.readManifest(id) as Json; assert.equal(manifest.status, "model_test"); assert.equal(manifest.measurement_scope, "full_house"); assert.equal(manifest.elevation_photos[0].elevation_view, "front");
    for (const word of [answer, "secret", "a@b.c", "Jane"]) assert.ok(!JSON.stringify(manifest).includes(word), word);
    // Whatever a later save asks for, it is not work.
    for (const status of ["queued", "completed", "awaiting_review"]) { await storage.updateStatus(id, status).catch(() => null); const now = await storage.readManifest(id) as Json; assert.equal(now.status, "model_test"); assert.equal(index.indexedQueueGroup(now as never, { status: now.status, assignedToEmail: "", qaClaimedByEmail: "" }), ""); }
    const put = (project: string, names: string[]) => names.reduce((p, n) => p.then(() => storage.saveArtifact(project, n, n.endsWith(".json") ? "{}" : "x")).then(() => undefined), Promise.resolve() as Promise<undefined>), finish = () => ext.finishExterior(id, { answer, facts: { original: "exteriors_x", faces: 6 } });
    await put(id, ["azure.png", "rgb.tif", "dsm.tif", "customer-reference-0.jpg"]); await assert.rejects(finish(), /mask.tif is missing/); await put(id, ["mask.tif"]); await assert.rejects(finish(), /no drawing/);
    await put(answer, ["app_metadata.json"]); await assert.rejects(finish(), /customer-reference-1.mp4 was not uploaded/); await storage.saveArtifact(id, "customer-reference-1.mp4", "x");
    await put(id, ["app_metadata.json"]); await assert.rejects(finish(), /do not belong in a test copy: app_metadata.json/); await rm(path.join(storage.projectDir(id), "app_metadata.json"));
    await put(id, ["structure-1-dsm.tif", "structure-2-dsm.tif"]); await storage.saveArtifact(id, "structure-supplemental-status.json", JSON.stringify({ structures: [{ structure_index: 1, status: "ready" }, { structure_index: 2, status: "skipped" }] })); await assert.rejects(finish(), /not listed as ready: structure-2-dsm.tif/); await rm(path.join(storage.projectDir(id), "structure-2-dsm.tif"));
    assert.equal((await finish()).project_id, id); assert.equal((await doc("model_test_houses", id))!.kind, "exterior"); assert.deepEqual((await doc("model_test_notes", `house-${id}`))!.facts, { original: "exteriors_x", faces: 6, answer });
    for (const n of ["app_metadata.json", "pdf_state.json", "model_data.xml", "Report.pdf", "editor-history-1.bin"]) assert.ok(ext.isAnswerFile(n), n); for (const n of ["insights.json", "customer-reference-0.jpg", "dsm.tif", "google.png"]) assert.ok(!ext.isAnswerFile(n), n);
    await internal.saveInternalDocument("model_test_state", "options", { data: { approaches: [{ id: "a", kind: "draw" }], models: [{ id: "m" }] } }); await assert.rejects(tests.addRuns(answer, [{ approach: "a", model: "m" }], 1), /Pick the test copy/);
    const [run] = await tests.addRuns(id, [{ approach: "a", model: "m" }], 1); await assert.rejects(ext.deleteExterior(id), /Stop its attempts/); await internal.saveInternalDocument("model_test_runs", String(run!.id), { data: { status: "done" } });
    const real = await storage.createProject({ address: "2 Real Way" } as never) as Json; await assert.rejects(ext.deleteExterior(real.manifest.id), /not a full exterior test copy/); await assert.rejects(ext.deleteExterior(answer), /not a full exterior test copy/);
    assert.deepEqual(await ext.deleteExterior(id), { deleted: [id, answer], attempts: 1 }); await gone(id); await gone(answer); assert.equal(await doc("model_test_houses", id), undefined); assert.equal(await doc("model_test_runs", String(run!.id)), undefined); await storage.readManifest(real.manifest.id);
  } finally { await rm(root, { recursive: true, force: true }).catch(() => null); }
});
