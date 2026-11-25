// GP-249: a box ticked and unticked faster than the server answers must end the way the person left it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../public/libraries/platform-latest-write/platform-latest-write.js", import.meta.url), "utf8");
const load = () => { const window = {}; new Function("window", source)(window); return window.PlatformLatestWrite; };

// A fake server: every request waits until the test answers it, so the test decides the order answers arrive in.
function fakeServer(){
  const calls = [];
  const state = {};
  const send = (key, patch) => new Promise((resolve, reject) => calls.push({ key, patch, resolve: () => { Object.assign(state[key] ||= {}, patch); resolve({ item: { id: key, ...state[key] } }); }, reject }));
  return { calls, state, send };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("tick then untick while the first save is out ends unticked, in order, showing only the last answer", async () => {
  const server = fakeServer();
  const saved = [];
  const writer = load().create({ send: server.send, saved: (key, result) => saved.push(result.item.completed) });
  const first = writer.set("a", { completed: true }, { base: { completed: false } });
  await tick();
  assert.equal(server.calls.length, 1);
  writer.set("a", { completed: false }, { base: { completed: true } });
  await tick();
  assert.equal(server.calls.length, 1, "the second save waits for the first");
  assert.deepEqual(writer.pending("a"), { completed: false });
  server.calls[0].resolve();
  await tick();
  assert.equal(server.calls.length, 2);
  assert.deepEqual(server.calls[1].patch, { completed: false });
  assert.deepEqual(saved, [], "the answer to the tick is never shown");
  server.calls[1].resolve();
  const outcome = await first;
  assert.equal(outcome.ok, true);
  assert.deepEqual(saved, [false]);
  assert.equal(server.state.a.completed, false);
  assert.equal(writer.busy("a"), false);
});

test("flips that end where the server already is send nothing more", async () => {
  const server = fakeServer();
  const writer = load().create({ send: server.send });
  writer.set("a", { completed: true }, { base: { completed: false } });
  writer.set("a", { completed: false });
  await tick();
  assert.equal(server.calls.length, 0, "a tick and untick in the same moment is no save at all");
  writer.set("a", { completed: true }, { base: { completed: false } });
  await tick();
  writer.set("a", { completed: false });
  writer.set("a", { completed: true });
  server.calls[0].resolve();
  await tick();
  assert.equal(server.calls.length, 1, "the server already has what the person wants");
});

test("a failed newest choice goes back to what the server has, not to the click before", async () => {
  const server = fakeServer();
  const failures = [];
  const writer = load().create({ send: server.send, failed: (key, error, restore) => failures.push({ message: error.message, restore }) });
  writer.set("a", { completed: true }, { base: { completed: false } });
  await tick();
  writer.set("a", { completed: false });
  server.calls[0].resolve();
  await tick();
  server.calls[1].reject(new Error("offline"));
  await tick();
  assert.deepEqual(failures, [{ message: "offline", restore: { completed: true } }]);
});

test("a failed save the person has since undone is not reported", async () => {
  const server = fakeServer();
  const failures = [];
  const writer = load().create({ send: server.send, failed: () => failures.push(1) });
  const done = writer.set("a", { completed: true }, { base: { completed: false } });
  await tick();
  writer.set("a", { completed: false });
  server.calls[0].reject(new Error("offline"));
  const outcome = await done;
  assert.equal(outcome.ok, true);
  assert.equal(server.calls.length, 1);
  assert.deepEqual(failures, []);
});

test("keys save independently, and fields of one key are merged into one save", async () => {
  const server = fakeServer();
  const writer = load().create({ send: server.send });
  writer.set("a", { completed: true }, { base: { completed: false } });
  writer.set("b", { completed: true }, { base: { completed: false } });
  await tick();
  assert.equal(server.calls.length, 2);
  writer.set("a", { rating: "good" }, { base: { rating: "" } });
  writer.set("a", { completed: false });
  server.calls[0].resolve();
  await tick();
  assert.deepEqual(server.calls[2].patch, { completed: false, rating: "good" });
});

// Every checklist tick writer saves through this one helper, and every page that runs one loads it.
test("checklist tick writers use PlatformLatestWrite and their pages load it", () => {
  const read = (path) => fs.readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8");
  for (const path of ["libraries/apps/checklists/app.js", "libraries/apps/crew/app.js", "libraries/apps/materials/project.js", "v1/materials/shopping-list-page.ts"]) {
    assert.match(read(path), /PlatformLatestWrite\.create\(/, `${path} saves ticks through PlatformLatestWrite`);
  }
  const manifest = read("libraries/apps/firstmate-apps-manifest.js");
  assert.match(manifest, /const channelsLibBundles = \[\s*latestWriteBundle,/, "materials and crew bundles load it");
  assert.match(manifest, /latestWriteBundle,\s*versionedBundle\('checklists\/app\.js'/, "the Checklists tab loads it");
  const portal = read("portal/index.php");
  assert.ok(portal.indexOf("platform-latest-write.js") > 0 && portal.indexOf("platform-latest-write.js") < portal.indexOf("apps/materials/project.js"), "the portal loads it before the apps");
  assert.match(read("v1/materials/shopping-list-page.ts"), /<script src="\/libraries\/platform-latest-write\/platform-latest-write\.js/);
});
