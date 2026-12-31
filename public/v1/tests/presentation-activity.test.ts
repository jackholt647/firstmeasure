import assert from "node:assert/strict";
import test, { before } from "node:test";
import { organization } from "./helpers/document-editor-page.js";

// What is recorded while a presentation is shown and what the reports make of it (documents/modules/presentation-activity-*.ts):
// over the routes as the pages use them, with a few hundred made-up sittings added up a second time by hand from what was sent.

type Json = Record<string, any>;
let org: Json, moduleId = "", presentation: Json, documentId = "";
const api = async (method: string, rest: string, payload?: Json, headers: Json = org.headers) => {
  const response = await org.app.inject({ method, url: `/v1/document-modules/${rest}`, headers, ...(payload === undefined ? {} : { payload }) });
  return { status: response.statusCode as number, body: String(response.headers["content-type"]).includes("json") ? response.json() as Json : response.body, text: response.body as string };
};
const mine = (rest: string) => `organizations/${org.ctx.orgId}/${rest}`;
const ok = async (method: string, rest: string, payload?: Json) => { const { status, body } = await api(method, mine(rest), payload); assert.ok(status < 300, `${method} ${rest}: ${JSON.stringify(body).slice(0, 400)}`); return body as Json; };
const totals = async () => (await import("../documents/modules/presentation-activity-totals.js")).makeActivityTotals(500, 0);
const store = async () => (await import("../documents/modules/presentation-activity-store.js")).activityStore();
const batch = (sitting: string, part: number, events: Json[], how = "in_person", more: Json = {}) => ({ sitting: sitting.padEnd(20, "0"), part, how, events, ...more });

before(async () => {
  org = await organization();
  const model = (await import("../documents/schemas.js")).FMDocModel as any, service = await import("../documents/modules/presentation-service.js");
  const ctx = (await import("../platform/publication/context.js")).userPublicationContext(await (await import("../platform/auth.js")).buildAuthContext(org.ctx.sessionId, org.ctx.session), { executionKind: "module" });
  const layout = model.createDocument({ kind: "document", paper: { w_pt: 960, h_pt: 540 } });
  const shape = (id: string) => model.createNode("shape", { id, name: `Button ${id}`, frame: { x: 0, y: 0, w: 100, h: 40 } });
  layout.pages = ["Welcome", "Your roof", "Your options", "Agreement"].map((name, index) => model.createPage("body", { id: `s${index + 1}`, name, children: [shape(`n${index + 1}`)] }));
  layout.pages.push({ ...model.createPage("body", { id: "pop1", name: "How ventilation works", children: [shape("p1")] }), popup: { style: "window" } });
  moduleId = String((await service.publishPresentation(ctx, service.scopePresentationDefinition({ name: "Roof presentation", customerContract: "review", layout }))).id);
  documentId = String((await org.create({ document_type: "proposal", template_id: null, title: "Estimate", params: { scope_items: [{ id: "good", name: "Good", quantity: 1, unit_price: 100, amount: 100 }] } })).id);
  presentation = (await ok("POST", "presentations", { documentId, moduleId })).presentation;
});

test("the page is told how to time it, and a batch counts once, in any order, for what the presentation has", async () => {
  assert.equal(presentation.activity.attention.in_person.gap_s, 360); assert.equal(presentation.activity.send.every_s, 20);
  const post = (body: Json) => api("POST", mine(`presentations/${presentation.id}/activity`), body), began = new Date(Date.now() - 600_000).toISOString();
  const second = batch("first-sitting", 2, [{ at: 60_000, type: "slide", slide: "s1", ms: 5000, more: true }, { at: 61_000, type: "open", slide: "s2", what: "pop1", node: "n2", ms: 9000 }, { at: 90_000, type: "slide", slide: "s2", ms: 30_000 }, { at: 90_100, type: "slide", slide: "s3", ms: 100 }, { at: 100_000, type: "end", slide: "" }], "in_person", { began });
  const first = batch("first-sitting", 1, [{ at: 20_000, type: "slide", slide: "s1", ms: 20_000 },
    // None of this is in the presentation, or could be somebody's words.
    { at: 1, type: "slide", slide: "not_a_slide", ms: 900_000 }, { at: 2, type: "open", slide: "s1", what: "s2", ms: 1000 }, { at: 3, type: "choice", slide: "s1", what: "package", value: "best" }, { at: 4, type: "answer", slide: "s1", what: "n1", value: "Maria" }, { at: 5, type: "visual", slide: "s1", node: "n1", what: "call me at 5" }], "in_person", { began });
  assert.deepEqual((await post(second)).body, { recorded: true }); assert.deepEqual((await post(first)).body, { recorded: true });
  assert.deepEqual((await post(first)).body, { recorded: false }); assert.deepEqual((await post(second)).body, { recorded: false });
  const { visits } = await ok("GET", `projects/${org.projectId}/presentation-activity`);
  assert.equal(visits.length, 1);
  assert.deepEqual([visits[0].ms, visits[0].how, visits[0].slides.map((slide: Json) => [slide.name, slide.ms, slide.times]), visits[0].opened, visits[0].live], [55_100, "in_person", [["Welcome", 25_000, 1], ["Your roof", 30_000, 1]], [{ name: "How ventilation works", times: 1, ms: 9000 }], false]);
  assert.ok(!JSON.stringify(await (await store()).prepare("SELECT events_json FROM presentation_activity_batches").all()).match(/Maria|call me/));
  for (const body of [batch("first-sitting", 3, []), batch("x", 1, [{ at: 1, type: "end" }], "in_person", { note: "typed" }), batch("first-sitting", 3, [{ at: 1, type: "end", said: "hello" }])]) assert.equal((await post(body)).status, 400);
  // A preview of the editor's own has no instance to post to.
  assert.equal((await api("POST", mine(`presentations/${moduleId}/activity`), first)).status, 404);
});

test("a customer's link adds to its own presentation only, a little at a time, and somebody of the company is not a customer", async () => {
  const { instance: _i, ...shared } = await ok("POST", `presentations/${presentation.id}/shares`, { expectedRevision: (await ok("GET", `presentations/${presentation.id}`)).presentation.revision, access: "choose", recipients: [{ name: "Dana Whitfield", email: "dana@example.test" }] });
  const url = `public/presentations/${shared.token}/activity`, body = batch("link-sitting", 1, [{ at: 12_000, type: "slide", slide: "s2", ms: 12_000 }], "link"), events: Json[] = [];
  const realtime = await import("../platform/realtime.js"), after = (await realtime.pollRealtimeEvents(org.ctx.orgId, org.ctx.userId, 0) as Json).cursor ?? 0;
  assert.deepEqual((await api("POST", url, body)).body, { recorded: false }, "signed in to the company that sent it");
  assert.deepEqual((await api("POST", url, body, {})).body, { recorded: true });
  events.push(...((await realtime.pollRealtimeEvents(org.ctx.orgId, org.ctx.userId, Number(after)) as Json).events || []).filter((event: Json) => event.topic === "presentation.activity"));
  assert.deepEqual(events.at(-1)?.payload, { project_id: org.projectId, presentation_id: presentation.id, document_id: documentId, live: true });
  const { visits, live } = await ok("GET", `projects/${org.projectId}/presentation-activity`);
  assert.deepEqual([live, visits[0].how, visits[0].customer, visits[0].live, visits[0].slides[0].again], [true, "link", "Dana Whitfield", true, true]);
  // The id a page makes up is its own: naming ours adds nothing to it.
  await api("POST", url, batch("first-sitting", 3, [{ at: 1_000_000, type: "slide", slide: "s1", ms: 1_000_000 }], "link"), {});
  assert.equal((await ok("GET", `projects/${org.projectId}/presentation-activity`)).visits.find((visit: Json) => visit.how === "in_person").ms, 55_100);
  assert.equal((await api("POST", "public/presentations/not-a-token/activity", body, {})).status, 404);
  assert.equal((await api("POST", url, batch("big", 1, Array.from({ length: 200 }, (_, at) => ({ at, type: "visual", slide: "s1", node: "n1", what: "x".repeat(150) })), "link"), {})).status, 413);
  let refused = 0; for (let part = 2; part < 40; part += 1) if ((await api("POST", url, batch("link-sitting", part, [{ at: 13_000, type: "slide", slide: "s2", ms: 1, more: true }], "link"), {})).status === 429) refused += 1;
  assert.ok(refused > 10, `${refused} refused`);
  // Somebody without the project cannot read or write it.
  assert.equal((await api("POST", mine(`presentations/${presentation.id}/activity`), body, {})).status, 401);
  assert.equal((await api("GET", mine(`projects/${org.projectId}/presentation-activity`), undefined, {})).status, 401);
});

test("off means nothing is recorded, on open pages too", async () => {
  assert.deepEqual(await ok("PUT", "presentation-activity/settings", { on: false }), { settings: { on: false } });
  assert.equal((await ok("GET", `presentations/${presentation.id}`)).presentation.activity, null);
  assert.deepEqual(await ok("POST", `presentations/${presentation.id}/activity`, batch("while-off", 1, [{ at: 9000, type: "slide", slide: "s1", ms: 9000 }])), { recorded: false });
  assert.deepEqual(await ok("PUT", "presentation-activity/settings", { on: true }), { settings: { on: true } });
});

test("several hundred sittings add up to what adding them up by hand gives", async () => {
  const sample = await import("../scripts/presentation-activity-sample.js"), db = await store();
  await (await import("../documents/modules/presentation-activity-service.js")).removeMarkedActivity(org.ctx.orgId, sample.MADE_UP);
  // Late batches are refused from a device, so the made-up ones are sent at the time they happened.
  const people = [org.ctx.userId, "rep_two", "rep_three", "rep_four"], sent = await db.transaction(() => sample.makeUp(org.ctx.orgId, { customers: 220, days: 60, people, projects: [org.projectId], modules: [moduleId] }));
  assert.ok(sent.length > 300, `${sent.length} sittings`);
  while (await totals()) { /* all of them */ }
  const { from, to } = { from: new Date(Date.now() - 70 * 86_400_000).toISOString().slice(0, 10), to: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) };
  const report = await ok("GET", `presentation-activity/presentations/${moduleId}?from=${from}&to=${to}&person=rep_two`), all = await ok("GET", `presentation-activity?from=${from}&to=${to}`);

  // By hand, from the events as they were sent.
  const look = (sitting: (typeof sent)[number]) => {
    const slides = new Map<string, { ms: number; looks: number }>(); let stay = 0, counted = false, ms = 0, left = "";
    for (const event of sitting.parts.flatMap((part) => part.events)) if (event.type === "slide") {
      const row = slides.get(event.slide) || { ms: 0, looks: 0 }; if (!event.more) { stay = 0; counted = false; }
      stay += event.ms!; if (!counted && stay >= 1000) { counted = true; row.looks += 1; }
      row.ms += event.ms!; ms += event.ms!; left = event.slide; slides.set(event.slide, row);
    }
    return { slides, ms, left, sitting };
  };
  const middle = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2; };
  const near = (value: number, exact: number, what: string) => assert.ok(Math.abs(value - exact) <= exact * 0.06, `${what}: ${value} for ${exact}`);
  const looked = sent.map(look).filter((row) => row.ms >= 5000), hers = looked.filter((row) => row.sitting.person === "rep_two");
  assert.ok(hers.length > 40);
  assert.equal(report.figures.sittings, hers.length); assert.equal(report.figures.ms, hers.reduce((sum, row) => sum + row.ms, 0));
  near(report.figures.typical_ms, middle(hers.map((row) => row.ms)), "typical presentation");
  for (const slide of report.slides) {
    const seen = hers.filter((row) => row.slides.get(slide.id)?.looks);
    assert.equal(slide.seen, seen.length, slide.name); assert.equal(slide.ms, seen.reduce((sum, row) => sum + row.slides.get(slide.id)!.ms, 0), slide.name);
    assert.equal(slide.times, seen.reduce((sum, row) => sum + row.slides.get(slide.id)!.looks, 0)); assert.equal(slide.left, hers.filter((row) => row.left === slide.id).length);
    near(slide.typical_ms, middle(seen.map((row) => row.slides.get(slide.id)!.ms)), slide.name);
    assert.equal(slide.left_share, Math.round(slide.left / slide.seen * 1000) / 10);
  }
  const signed = hers.filter((row) => row.sitting.outcome === "signed"); assert.equal(report.signed.sittings, signed.length); assert.equal(report.signed.sittings + report.not_signed.sittings, hers.length);
  near(report.signed.typical_ms, middle(signed.map((row) => row.ms)), "typical of the signed");
  // A customer is one, on the day of the first sitting, whoever comes back.
  const customers = new Map<string, (typeof looked)[number]>(); for (const row of [...looked].sort((a, b) => a.sitting.began - b.sitting.began)) if (!customers.has(String(row.sitting.instance.id))) customers.set(String(row.sitting.instance.id), row);
  const firsts = [...customers.values()], cents = (rows: typeof firsts) => rows.filter((row) => row.sitting.outcome === "signed").reduce((sum, row) => sum + (row.sitting.instance.outputs as Json).pricing.totals.total_cents, 0);
  const hersFirst = firsts.filter((row) => row.sitting.person === "rep_two"); assert.equal(report.figures.customers, hersFirst.length); assert.equal(report.figures.signed_cents, cents(hersFirst));
  assert.equal(report.figures.signed_share, Math.round(report.figures.signed / hersFirst.length * 1000) / 10);
  const opened = hers.flatMap((row) => row.sitting.parts.flatMap((part) => part.events)).filter((event) => event.type === "open"); assert.equal(report.opened.reduce((sum: number, row: Json) => sum + row.times, 0), opened.length); assert.equal(report.opened.reduce((sum: number, row: Json) => sum + row.ms, 0), opened.reduce((sum, event) => sum + event.ms!, 0));
  const better = report.choices.find((group: Json) => group.id === "package").options.find((option: Json) => option.value === "better");
  const has = (row: (typeof firsts)[number], id: string) => (row.sitting.instance.outputs as Json).offered.groups[0].options.some((option: Json) => option.id === id && option.selected);
  assert.deepEqual([better.name, better.chosen, better.signed], ["Better", hersFirst.filter((row) => has(row, "better")).length, hersFirst.filter((row) => has(row, "better") && row.sitting.outcome === "signed").length]);
  assert.equal(better.tried, hers.filter((row) => row.sitting.parts.some((part) => part.events.some((event) => event.type === "choice" && event.what === "package" && event.value === "better"))).length);

  // The whole company's page, and the same filters. The two sittings the tests before this made are in it.
  const module = all.presentations.find((row: Json) => row.id === moduleId), others = 2; assert.equal(module.sittings, looked.length + others + 1); assert.equal(all.figures.sittings, module.sittings);
  assert.equal(all.days.reduce((sum: number, row: Json) => sum + row.in_person + row.link, 0), all.figures.sittings);
  assert.equal(all.people.find((row: Json) => row.id === "rep_two").sittings, hers.length); assert.equal(all.people.reduce((sum: number, row: Json) => sum + row.sittings, 0), all.figures.sittings);
  const link = await ok("GET", `presentation-activity?from=${from}&to=${to}&how=link&person=rep_two`); assert.equal(link.figures.sittings, hers.filter((row) => row.sitting.how === "link").length);
  // rep_four presented a month and more ago, and has not since.
  const lately = await ok("GET", `presentation-activity?from=${new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10)}`), four = lately.people.find((row: Json) => row.id === "rep_four");
  assert.deepEqual([four.stopped, four.sittings, four.previous_sittings > 0, !!four.last_day], [true, 0, true, true]);

  // Made again from the start, nothing moves; taken out, nothing is left of them.
  const before_ = JSON.stringify(all.figures); await db.prepare("INSERT INTO presentation_activity_dirty SELECT DISTINCT organization_id, module_id, day, '2026-01-01' FROM presentation_activity_totals").run(); while (await totals()) { /* again */ }
  assert.equal(JSON.stringify((await ok("GET", `presentation-activity?from=${from}&to=${to}`)).figures), before_);
  const csv = await api("GET", mine(`presentation-activity/presentations/${moduleId}/export?of=slides&from=${from}&to=${to}&person=rep_two`)); assert.equal(csv.status, 200); assert.equal(csv.text.trim().split("\r\n").length, report.slides.length + 1);
});

test("too few is said, not worked out, and people are compared only by who may", async () => {
  const some = await ok("GET", `presentation-activity?how=link&person=${org.ctx.userId}&from=2020-01-01&to=2020-02-01`); assert.deepEqual([some.figures.sittings, some.figures.typical_ms, some.figures.signed_share], [0, null, null]);
  const { figures } = await import("../documents/modules/presentation-activity-reports.js").then(async (reports) => {
    const auth = await (await import("../platform/auth.js")).buildAuthContext(org.ctx.sessionId, org.ctx.session) as Json, own = { ...auth, role: "member", userId: "rep_two", permissions: { view_projects: true } } as never;
    assert.equal(reports.comparesPeople(auth as never), true); assert.equal(reports.comparesPeople(own), false);
    const all = await reports.readActivitySummary(own, { person: "rep_three" }); assert.deepEqual([all.compares, all.people, all.options.people], [false, [], []]);
    return reports.readActivitySummary({ ...(auth as Json) } as never, { person: "rep_two" }).then((theirs) => { assert.equal(all.figures.sittings, theirs.figures.sittings, "asking for somebody else's gives their own"); return all; });
  });
  assert.ok(figures.sittings > 0);
  // Each operation is in a permission bundle: without one the assistant and the API cannot offer it.
  const bundles = await import("../platform/publication/permission-bundles.js");
  assert.deepEqual(["summary", "presentation", "visits"].map((name) => bundles.publishedDataPermission(`presentation-activity.${name}`)), ["view_projects", "view_projects", "view_projects"]);
  assert.equal(bundles.publishedActionPermission("presentation-activity.settings.save"), "manage_company_settings");
  // The published data is the same answer.
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  const { userPublicationContext } = await import("../platform/publication/context.js"), { readPublishedData } = await import("../platform/publication/providers.js") as Json, auth = await (await import("../platform/auth.js")).buildAuthContext(org.ctx.sessionId, org.ctx.session);
  if (readPublishedData) { const answer = await readPublishedData(userPublicationContext(auth, { executionKind: "api" }), { provider: "presentation-activity", export: "summary", target: { scope: "organization", organizationId: org.ctx.orgId } }) as Json; assert.equal(answer.status, "ready"); assert.equal(answer.value.figures.sittings, (await ok("GET", "presentation-activity")).figures.sittings); }
});

test("signing is known a moment later, on every day it had, and old events go while the totals stay", async () => {
  const service = await import("../documents/modules/presentation-activity-service.js"), documents = await import("../documents/storage.js"), db = await store();
  const outcome = async () => String((await db.prepare("SELECT outcome FROM presentation_activity_customers WHERE subject = ?").get(documentId))?.outcome);
  assert.equal(await outcome(), "open");
  const document = await documents.readDocumentInstance(org.ctx.orgId, documentId); await documents.saveDocumentInstance(org.ctx.orgId, documentId, { ...document, status: "signed", delivery: { signed_at: new Date().toISOString() } } as never);
  await service.presentationOutcome(org.ctx.orgId, documentId, "document.signed"); await totals(); assert.equal(await outcome(), "signed");
  const ago = Date.now(), { purgeActivity } = await import("../documents/modules/presentation-activity-totals.js"), count = async (table: string) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM presentation_activity_${table}`).get())?.n);
  const [sittings, kept] = [await count("sittings"), await count("totals")]; await purgeActivity(ago + 91 * 86_400_000); assert.deepEqual([await count("batches"), await count("sittings"), await count("totals")], [0, sittings, kept]);
  await purgeActivity(ago + 900 * 86_400_000); assert.deepEqual([await count("sittings"), await count("totals")], [0, kept]);
});

test("something is only called different when they sign if it is more than chance", async () => {
  const { sharesDiffer, timesDiffer } = await import("../documents/modules/presentation-activity-reports.js");
  const times = (...seconds: number[]) => seconds.map((bucket) => ({ bucket, n: 1 })), run = (from: number, step: number, n: number) => times(...Array.from({ length: n }, (_, at) => from + at * step));
  assert.equal(timesDiffer(run(60, 5, 12), run(20, 5, 12)), true);
  // Typical times twice as far apart, but as mixed as cards.
  assert.equal(timesDiffer(times(10, 20, 30, 80, 90, 100, 15, 85, 25, 95), times(12, 22, 32, 42, 52, 88, 98, 18, 28, 38)), false);
  assert.equal(timesDiffer(run(30, 0, 40), run(30, 0, 40)), false); assert.equal(timesDiffer([], run(1, 1, 40)), false);
  // 3 of 11 against 2 of 35 is a handful of people; 40 of 100 against 20 of 100 is not.
  assert.equal(sharesDiffer(3, 11, 2, 35), false); assert.equal(sharesDiffer(40, 100, 20, 100), true); assert.equal(sharesDiffer(0, 20, 0, 20), false);
});
