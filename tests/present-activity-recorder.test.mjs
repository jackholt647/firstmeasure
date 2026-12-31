import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
const { start } = createRequire(import.meta.url)("../public/libraries/doc-present/firstmate-present-activity.js");

// What counts as somebody looking at a slide (libraries/doc-present/firstmate-present-activity.js), on a clock that is moved by hand.
const RULES = { attention: { in_person: { gap_s: 360, keep_s: 60 }, link: { gap_s: 120, keep_s: 30 }, glance_ms: 1000, new_sitting_s: 1800, embed_s: 300 }, send: { every_s: 20 } };
const SECOND = 1000, MINUTE = 60_000;

function target() {
  const listeners = new Map();
  return {
    addEventListener: (name, run) => listeners.set(name, [...(listeners.get(name) || []), run]), removeEventListener: (name, run) => listeners.set(name, (listeners.get(name) || []).filter((entry) => entry !== run)),
    fire: (type, more = {}) => (listeners.get(type) || []).forEach((run) => run({ type, target: { closest: () => null }, ...more })), count: () => [...listeners.values()].flat().length
  };
}
function bench(how, options = {}) {
  let time = Date.parse("2026-12-31T17:00:00Z"); const jobs = new Map(); let next = 1;
  const store = () => { const kept = new Map(); return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) }; };
  const page = Object.assign(target(), { sessionStorage: options.session || store(), localStorage: options.local || store() }), document = Object.assign(target(), { visibilityState: "visible", querySelector: () => document.frame || null }), root = target();
  const timers = {
    setInterval: (run, every) => { jobs.set(next, { run, every, at: time + every }); return next++; }, clearInterval: (id) => jobs.delete(id),
    setTimeout: (run, wait) => { jobs.set(next, { run, at: time + wait }); return next++; }, clearTimeout: (id) => jobs.delete(id)
  };
  const sent = []; let online = true;
  const activity = start({ config: options.config === undefined ? RULES : options.config, how, key: "p1", keep: "p1", root, document, window: page, now: () => time, timers, send: options.send || (async (batch, how_) => { if (!online) throw new Error("offline"); sent.push(JSON.parse(JSON.stringify({ ...batch, leaving: how_.leaving }))); }) });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    activity, page, document, root, sent, network: (on) => { online = on; }, now: () => time,
    /** Time passes, with the page's own ticks. */
    async pass(ms) { const until = time + ms; for (;;) { const due = [...jobs.entries()].filter(([, job]) => job.at <= until).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; const [id, job] = due; time = Math.max(time, job.at); if (job.every) job.at = time + job.every; else jobs.delete(id); job.run(); await settle(); } time = until; await settle(); },
    /** The device sleeps: time passes and nothing runs. */
    async sleep(ms) { time += ms; for (const job of jobs.values()) job.at = Math.max(job.at, time + 1); await settle(); },
    touch: () => root.fire("pointerdown"), async done() { activity.stop(); await settle(); },
    /** Milliseconds on each slide, from everything sent, each batch once. */
    slides() { const seen = new Set(), out = {}; for (const batch of sent) { const key = `${batch.sitting}:${batch.part}`; if (seen.has(key)) continue; seen.add(key); for (const event of batch.events) if (event.type === "slide") out[event.slide] = (out[event.slide] || 0) + event.ms; } return out; },
    events: (type) => sent.flatMap((batch) => batch.events).filter((event) => event.type === type)
  };
}

test("beside the customer, talking over a slide for minutes counts whole", async () => {
  const b = bench("in_person");
  b.activity.note({ type: "slide", slide: "a" });
  await b.pass(4 * MINUTE); b.activity.note({ type: "slide", slide: "b" });
  await b.pass(30 * SECOND); await b.done();
  assert.deepEqual(b.slides(), { a: 4 * MINUTE, b: 30 * SECOND });
  assert.equal(b.events("end").length, 1);
});

test("alone with the link, a page nobody touches counts for a moment only", async () => {
  const b = bench("link");
  b.activity.note({ type: "slide", slide: "a" });
  await b.pass(90 * SECOND); b.touch();              // reading: counts whole
  await b.pass(20 * MINUTE); b.activity.note({ type: "slide", slide: "b" }); // gone for a coffee: half a minute of it counts
  await b.pass(10 * SECOND); await b.done();
  assert.deepEqual(b.slides(), { a: 120 * SECOND, b: 10 * SECOND });
});

test("a hidden page and a sleeping device count nothing", async () => {
  const b = bench("in_person");
  b.activity.note({ type: "slide", slide: "a" });
  await b.pass(10 * SECOND); b.document.visibilityState = "hidden"; b.document.fire("visibilitychange");
  await b.pass(5 * MINUTE); b.document.visibilityState = "visible"; b.document.fire("visibilitychange");
  await b.pass(20 * SECOND); b.touch();
  await b.sleep(12 * MINUTE); await b.pass(6 * SECOND); b.touch(); await b.pass(5 * SECOND); await b.done();
  // Up to the last tick before it slept, and nothing until the next touch.
  assert.equal(b.slides().a, (10 + 20 + 5) * SECOND);
});

test("a video that plays is attention, one that only loops in the background is not", async () => {
  const b = bench("link"), video = (more) => ({ tagName: "VIDEO", paused: false, closest: () => ({ getAttribute: () => "film" }), ...more });
  b.activity.note({ type: "slide", slide: "a" });
  const film = video({});
  for (let at = 0; at < 300; at += 1) { b.document.fire("timeupdate", { target: film }); await b.pass(SECOND); }
  b.document.fire("timeupdate", { target: film }); await b.done();
  assert.equal(b.slides().a, 300 * SECOND);
  const watched = b.events("video"); assert.equal(watched.reduce((sum, event) => sum + event.ms, 0), 300 * SECOND);
  assert.equal(watched.filter((event) => !event.more).length, 1, "one look, however many pieces it was sent in"); assert.equal(watched[0].node, "film");
  const c = bench("link"), loop = video({ muted: true, loop: true });
  c.activity.note({ type: "slide", slide: "a" });
  for (let at = 0; at < 600; at += 1) { c.document.fire("timeupdate", { target: loop }); await c.pass(SECOND); }
  await c.done(); assert.equal(c.slides().a, 30 * SECOND); assert.equal(c.events("video").length, 0);
});

test("a pop-up's time is its own and the slide's; a form in front of the slide is neither's", async () => {
  const b = bench("in_person");
  b.activity.note({ type: "slide", slide: "a" }); await b.pass(10 * SECOND);
  b.activity.note({ type: "open", slide: "a", what: "more", node: "btn" }); await b.pass(50 * SECOND);
  b.activity.note({ type: "close", slide: "a", what: "more", ms: 1 }); await b.pass(5 * SECOND);
  b.activity.note({ type: "action", slide: "a", what: "custom", node: "sign" }); b.activity.hold(); await b.pass(3 * MINUTE); await b.done();
  assert.equal(b.slides().a, 65 * SECOND);
  const open = b.events("open"); assert.equal(open.reduce((sum, event) => sum + event.ms, 0), 50 * SECOND); assert.equal(open.filter((event) => !event.more).length, 1); assert.equal(open[0].node, "btn");
  assert.deepEqual(b.events("action").map((event) => [event.what, event.node]), [["custom", "sign"]]);
});

test("back after half an hour away is another sitting; a page opened again is the same one", async () => {
  const b = bench("link");
  b.activity.note({ type: "slide", slide: "a" }); await b.pass(10 * SECOND);
  b.document.visibilityState = "hidden"; b.document.fire("visibilitychange"); await b.sleep(45 * MINUTE);
  b.document.visibilityState = "visible"; b.document.fire("visibilitychange"); await b.pass(8 * SECOND); await b.done();
  assert.equal(new Set(b.sent.map((batch) => batch.sitting)).size, 2);
  assert.equal(b.slides().a, 18 * SECOND);
  const kept = new Map(), session = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
  const first = bench("link", { session }); first.activity.note({ type: "slide", slide: "a" }); await first.pass(25 * SECOND); first.page.fire("pagehide"); await first.pass(1);
  const second = bench("link", { session }); second.activity.note({ type: "slide", slide: "b" }); await second.pass(5 * SECOND); await second.done();
  assert.equal(first.sent[0].sitting, second.sent[0].sitting);
  assert.ok(second.sent[0].part > Math.max(...first.sent.map((batch) => batch.part)));
});

test("a lost network only means later: nothing is thrown, lost or sent as something else", async () => {
  const b = bench("link");
  b.network(false); b.activity.note({ type: "slide", slide: "a" }); await b.pass(2 * MINUTE); b.activity.note({ type: "choice", slide: "a", what: "package", value: "best" });
  await b.pass(30 * SECOND); assert.equal(b.sent.length, 0); assert.ok(b.activity.state().waiting > 0);
  b.network(true); b.page.fire("online"); await b.pass(1); assert.ok(b.sent.length > 0);
  await b.done(); assert.equal(b.activity.state().waiting, 0); assert.equal(b.slides().a, 150 * SECOND + 1);
  const parts = b.sent.map((batch) => batch.part); assert.deepEqual([...parts].sort((x, y) => x - y), parts);
  // Kept on the device while the page is closed, and sent by the next one.
  const kept = new Map(), local = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
  const lost = bench("link", { local }); lost.network(false); lost.activity.note({ type: "slide", slide: "a" }); await lost.pass(25 * SECOND); await lost.done();
  const next = bench("link", { local }); await next.pass(1); assert.equal(next.slides().a, 25 * SECOND); assert.equal(kept.size, 0);
  // Refused for good is not sent again and again.
  let calls = 0; const refused = bench("link", { send: async () => { calls += 1; throw Object.assign(new Error("no"), { final: true }); } });
  refused.activity.note({ type: "slide", slide: "a" }); await refused.pass(21 * SECOND); await refused.pass(10 * MINUTE); assert.ok(calls <= 4, String(calls));
});

test("a preview records nothing, and a broken event never reaches the presentation", async () => {
  const quiet = bench("in_person", { config: null }); quiet.activity.note({ type: "slide", slide: "a" }); await quiet.pass(MINUTE); quiet.activity.stop();
  assert.equal(quiet.sent.length, 0); assert.equal(quiet.root.count(), 0);
  const b = bench("in_person"); for (const event of [null, 4, {}, { type: "slide" }, { type: "made_up", slide: "a" }, { type: "choice", slide: {} }]) assert.doesNotThrow(() => b.activity.note(event));
  await b.done(); assert.equal(b.root.count() + b.document.count() + b.page.count(), 0, "nothing listens once it is closed");
});
