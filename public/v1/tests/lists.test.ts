import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Generic lists (docs/architecture/list-actions.md, "Lists"): call lists, worklists (mixed) and lists that play a
// flow per entry, in the call list store. Covered here: the kinds and entry states, two people working one list,
// who may put what on a list, results on a worklist entry, a flow list that resumes on its run, the automations
// lists.add.v1 / lists.remove.v1, the routes, the published data and the assistant's tools.
// node --experimental-sqlite --import tsx --test --test-force-exit tests/lists.test.ts

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function createSessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => await (app.inject as any)({
    method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) }
  });
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session"), csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) { cookie = [sessionCookie || "", csrfCookie || ""].filter(Boolean).join("; "); csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf); }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-lists-test-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error: any) { if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error; }
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Lists Test Co", organization_id: `org_lists_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id, { "apps.assistant": true });
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

test("the store: kinds, contact entries, states, and two people working one list", async () => {
  const lists = await import("../comms/call-lists.js");
  const { createOrganization } = await import("../platform/storage.js");
  const orgId = `org_lists_store_${Math.random().toString(36).slice(2, 8)}`;
  await createOrganization({ id: orgId, name: "Store" });

  // A list is a call list unless it says otherwise; a flow list names its flow; the kind never changes.
  const calls = await lists.ensureCallList(orgId, { key: "welcome", title: "Welcome calls" });
  assert.equal(calls.list_kind, "call");
  await assert.rejects(() => lists.ensureCallList(orgId, { key: "emails", title: "Emails", list_kind: "flow" }), /names the flow/);
  await assert.rejects(() => lists.ensureCallList(orgId, { key: "odd", list_kind: "broadcast" }), /one of/);
  await assert.rejects(() => lists.ensureCallList(orgId, { key: "welcome", list_kind: "mixed" }), /another kind/);
  assert.equal((await lists.ensureCallList(orgId, { key: "welcome", list_kind: "mixed", create_only: true })).list_kind, "call", "create_only leaves an existing list as it is");

  // Projects and contacts go on in one transaction; a subject has one entry per list.
  const added = await lists.addListEntries(orgId, "sweep", { list: { title: "Sweep", list_kind: "mixed", owner_user_id: "u1" },
    subjects: [{ project_id: "p1", contact_id: "c1", priority: 2 }, { project_id: "p2", priority: 1 }, { subject_type: "contact", contact_id: "c9" }, { project_id: "p1" }] });
  assert.equal(added.list.list_kind, "mixed");
  assert.deepEqual([added.added, added.existing], [3, 1]);
  let entries = await lists.listEntries(orgId, "sweep");
  assert.deepEqual(entries.map(e => [e.subject_type, e.project_id, e.contact_id, e.state]).sort(), [["contact", "", "c9", "pending"], ["project", "p1", "c1", "pending"], ["project", "p2", "", "pending"]]);

  // Two people ask for the next entry at once: they never get the same one.
  const [a, b] = await Promise.all([lists.claimNextListEntry(orgId, "sweep", "u1"), lists.claimNextListEntry(orgId, "sweep", "u2")]);
  assert.ok(a.entry && b.entry && a.entry.id !== b.entry.id, "two workers get different entries");
  // Asking again renews the same entry; a third person gets the one left, a fourth gets none and is told why.
  assert.equal((await lists.claimNextListEntry(orgId, "sweep", "u1")).entry!.id, a.entry!.id);
  const c = await lists.claimNextListEntry(orgId, "sweep", "u3");
  assert.ok(c.entry && ![a.entry!.id, b.entry!.id].includes(c.entry.id));
  const d = await lists.claimNextListEntry(orgId, "sweep", "u4");
  assert.equal(d.entry, null);
  assert.equal(d.held_by_others, 3);
  // Someone else's entry cannot be marked, or taken by asking for it.
  await assert.rejects(() => lists.setListEntryState(orgId, a.entry!.id, { state: "done", user_id: "u2" }), /Someone else/);
  assert.equal((await lists.claimNextListEntry(orgId, "sweep", "u2", { entry_id: a.entry!.id })).entry, null);

  // Done and skipped leave the queue and free the claim; skipped can be put back.
  const done = await lists.setListEntryState(orgId, a.entry!.id, { state: "done", user_id: "u1", result: { outcome_id: "follow_up" } });
  assert.deepEqual([done.state, done.status, done.worked_by_user_id, done.claimed_by_user_id, done.result.outcome_id], ["done", "completed", "u1", "", "follow_up"]);
  const skipped = await lists.setListEntryState(orgId, b.entry!.id, { state: "skipped", user_id: "u2" });
  assert.equal(skipped.state, "skipped");
  let counts = (await lists.readListWithCounts(orgId, "sweep"))!.counts;
  assert.deepEqual(counts, { pending: 1, done: 1, skipped: 1, upcoming: 0, total: 3 });
  assert.equal((await lists.setListEntryState(orgId, b.entry!.id, { state: "pending", user_id: "u2" })).state, "pending");
  await assert.rejects(() => lists.setListEntryState(orgId, b.entry!.id, { state: "finished" }), /one of/);

  // A claim lapses by itself when its holder walks away; closing the list lets go at once.
  await lists.releaseListClaims(orgId, "sweep", "u3");
  const short = await lists.claimNextListEntry(orgId, "sweep", "u3", { ttl_ms: 1 });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal((await lists.claimNextListEntry(orgId, "sweep", "u4", { entry_id: short.entry!.id })).entry!.id, short.entry!.id, "an expired claim is anyone's");
  // Entries passed over in this sitting are not offered again.
  const rest = await lists.claimNextListEntry(orgId, "sweep", "u4", { exclude_ids: [short.entry!.id] });
  assert.ok(!rest.entry || rest.entry.id !== short.entry!.id);

  // Adding someone again puts a worked entry back to pending unless told not to.
  assert.equal((await lists.addListEntries(orgId, "sweep", { subjects: [{ project_id: "p1" }], reopen: false })).entries[0]!.state, "done");
  const reopened = (await lists.addListEntries(orgId, "sweep", { subjects: [{ project_id: "p1" }] })).entries[0]!;
  assert.deepEqual([reopened.state, reopened.flow_run_id, reopened.contact_id], ["pending", "", "c1"], "back to pending, and it keeps its contact");

  // Who sees a list: its maker, the people and roles named, or everyone when nobody is named.
  await lists.ensureCallList(orgId, { key: "team", title: "Team", list_kind: "mixed", assigned_role_ids: ["sales"] });
  const keysFor = async (viewer: Record<string, unknown>, options = {}) => (await lists.listLists(orgId, viewer, options)).map(l => l.key).sort();
  assert.deepEqual(await keysFor({ user_id: "u1", role_ids: [] }), ["sweep", "welcome"]);
  assert.deepEqual(await keysFor({ user_id: "u7", role_ids: ["sales"] }), ["sweep", "team", "welcome"], "an unassigned list is everyone's");
  assert.deepEqual(await keysFor({ user_id: "u1", role_ids: [] }, { mine: true }), ["sweep"], "mine: lists I made or am named on");
  assert.deepEqual(await keysFor({ include_all: true }, { kinds: ["mixed"] }), ["sweep", "team"]);

  // The Calls tab and the call workflow settings keep showing call lists only.
  await lists.upsertCallListEntry(orgId, "welcome", { source_key: "project:p5", project_id: "p5", title: "Welcome" });
  assert.deepEqual((await lists.callListQueue(orgId, { include_all: true })).columns.map(column => column.key), ["welcome"]);
  assert.deepEqual((await lists.listCallLists(orgId)).call_lists.map(list => list.key), ["welcome"]);

  // Removing by project takes it off one list or all of them; only pending entries go.
  assert.equal((await lists.removeCallListEntry(orgId, { project_id: "p5", list_key: "welcome" })).removed, 1);
  assert.equal((await lists.removeCallListEntry(orgId, { project_id: "p2" })).removed, 1);
  entries = await lists.listEntries(orgId, "sweep");
  assert.ok(!entries.some(e => e.project_id === "p2"), "removed entries are off the list");
});

test("people make and work lists: access, results, a flow list that resumes, automations, routes, published data and the assistant", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { receiveLead } = await import("../leads/receive.js");
  const leads = ["list_lead_a", "list_lead_b", "list_lead_c"];
  for (const [i, id] of leads.entries()) await receiveLead(orgId, { project_id: id, source: { kind: "web_form" }, address: `${i + 1} Elm St`, contacts: [{ name: `Person ${i + 1}`, phone: `555-072-${1000 + i}` }] });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  const service = await import("../comms/lists.js");
  const store = await import("../comms/call-lists.js");
  const base = `/v1/lists/organizations/${orgId}`;

  // A worklist from rows: only what the person can see goes on, and it is theirs.
  const made = await client.request("POST", `${base}/lists`, { title: "Estimate sent", list_kind: "mixed",
    subjects: [...leads.map(project_id => ({ type: "project", project_id })), { type: "project", project_id: "not_a_project" }], origin: { kind: "stage", stage_id: "estimate_sent" } });
  assert.deepEqual([made.added, made.left_out, made.list.list_kind, made.list.owner_user_id], [3, 1, "mixed", userId]);
  assert.deepEqual(made.list.assigned_user_ids, [userId]);
  assert.deepEqual(made.list.counts, { pending: 3, done: 0, skipped: 0, upcoming: 0, total: 3 });
  const key = made.list.key as string;
  assert.ok((await client.request("GET", `${base}/lists?mine=1&kinds=mixed`)).lists.some((l: any) => l.key === key));
  const read = await client.request("GET", `${base}/lists/${key}`);
  assert.equal(read.entries.length, 3);
  assert.ok(read.entries.every((e: any) => e.contact_id), "a project's entry names its primary contact");
  // Someone the list is not for does not find it.
  const stranger = { ...ctx, userId: "u_stranger", role: "member", user: { ...ctx.user, id: "u_stranger", role_ids: [] }, permissions: { view_projects: true } } as typeof ctx;
  await assert.rejects(() => service.readList(stranger, key), /not available/);
  assert.equal((await client.raw("POST", `${base}/lists`, { title: "Bad", list_kind: "flow", subjects: [] })).statusCode, 400, "a flow list names its flow");

  // Working it: take the next entry, text them, record the result; the entry is done and the result is the project's.
  const first = await client.request("POST", `${base}/lists/${key}/next`, {});
  assert.ok(first.entry?.id);
  const outcomes = (await client.request("GET", `/v1/crm/organizations/${orgId}/meta`)).outcomes;
  const again = outcomes.find((o: any) => o.action === "reschedule");
  const result = await client.request("POST", `/v1/crm/organizations/${orgId}/results`, { entry_id: first.entry.id, disposition: "texted", channel: "text", outcome_id: again.id, note: "Sent the estimate link." });
  assert.equal(result.result.path, "follow_up_created", "a texted worklist entry is a result on the project, not a call disposition");
  let entry = (await store.readListEntry(orgId, first.entry.id))!;
  assert.deepEqual([entry.state, entry.result.channel, entry.worked_by_user_id], ["done", "text", userId]);
  assert.ok((await client.request("GET", `/v1/crm/organizations/${orgId}/projects/${entry.project_id}/results`)).results.length === 1);
  // Skipping is remembered on a worklist; the list picks up at what is left.
  const second = await client.request("POST", `${base}/lists/${key}/next`, {});
  assert.notEqual(second.entry.id, first.entry.id);
  assert.equal((await client.request("POST", `${base}/list-entries/${second.entry.id}/state`, { state: "skipped" })).list.counts.skipped, 1);
  const third = await client.request("POST", `${base}/lists/${key}/next`, {});
  assert.ok(third.entry && ![first.entry.id, second.entry.id].includes(third.entry.id));
  // A call on a worklist entry takes the call list's own disposition path.
  const called = await client.request("POST", `/v1/crm/organizations/${orgId}/results`, { entry_id: third.entry.id, disposition: "no_answer", outcome_id: again.id });
  assert.equal(called.result.path, "call_list");
  assert.equal((await client.request("POST", `${base}/lists/${key}/next`, {})).entry, null, "nothing left");
  await client.request("POST", `${base}/lists/${key}/release`, {});

  // A call list from a selection shows in the Calls tab; more can be added, and a subject keeps its one entry.
  const callList = await service.createList(ctx, { title: "Morning calls", list_kind: "call", subjects: [{ project_id: leads[0] }] });
  const more = await service.addToList(ctx, callList.list.key, { subjects: [{ project_id: leads[0] }, { project_id: leads[1] }] });
  assert.deepEqual([more.added, more.existing, more.list.counts.pending], [1, 1, 2]);
  assert.ok((await client.request("POST", `/v1/call-lists/organizations/${orgId}/call-lists/queue`, {})).columns.some((c: any) => c.key === callList.list.key && c.tasks.length === 2));
  assert.ok(!(await client.request("POST", `/v1/call-lists/organizations/${orgId}/call-lists/queue`, {})).columns.some((c: any) => c.key === key), "a worklist is not in the Calls tab");

  // A flow list plays its flow per entry: the entry keeps its run, so the list resumes there; finishing the run finishes the entry.
  const flows = await import("../flows/service.js");
  const flowStorage = await import("../flows/storage.js");
  await flowStorage.writeVersion(orgId, "welcome_call", { name: "Welcome call", kind: "workflow", publish: true, authorId: userId,
    definition: { name: "Welcome call", start: "hello", steps: [{ id: "hello", next: "wrap", blocks: [{ id: "s", kind: "say", text: "Welcome aboard." }] }, { id: "wrap", blocks: [{ id: "t", kind: "say", text: "Thanks." }] }] } });
  const flowList = await service.createList(ctx, { title: "Welcome calls", list_kind: "flow", flow_id: "welcome_call", subjects: leads.slice(0, 2).map(project_id => ({ project_id })) });
  assert.deepEqual([flowList.list.list_kind, flowList.list.flow_id, flowList.added], ["flow", "welcome_call", 2]);
  const taken = await service.nextEntry(ctx, flowList.list.key, {});
  let view = await flows.startRun(ctx, { flow_id: "welcome_call", source: { kind: "call_list_entry", project_id: taken.entry!.project_id, entry_id: taken.entry!.id } });
  assert.equal((await store.readListEntry(orgId, taken.entry!.id))!.flow_run_id, view.run.id, "the entry keeps the run it is worked with");
  // Left in the middle and reopened: the same entry comes back, on its run.
  await service.releaseList(ctx, flowList.list.key);
  const resumed = await service.nextEntry(ctx, flowList.list.key, {});
  assert.deepEqual([resumed.entry!.id, resumed.entry!.flow_run_id], [taken.entry!.id, view.run.id]);
  while (view.run.status === "open") view = await flows.advanceRun(ctx, view.run.id, { step_id: view.step.id, answers: {} });
  entry = (await store.readListEntry(orgId, taken.entry!.id))!;
  assert.deepEqual([entry.state, entry.result.flow_run_id, entry.claimed_by_user_id], ["done", view.run.id, ""]);
  const after = await service.nextEntry(ctx, flowList.list.key, {});
  assert.ok(after.entry && after.entry.id !== taken.entry!.id && !after.entry.flow_run_id, "the next entry starts a run of its own");

  // Automations add to any list and take off it.
  (await import("../work/automations/builtins.js")).registerBuiltinWorkAutomations();
  const registry = await import("../work/registry.js");
  const { ACTION_CATALOG } = await import("../work/automations/catalog.js");
  assert.ok(ACTION_CATALOG["lists.add.v1"] && ACTION_CATALOG["lists.remove.v1"] && ACTION_CATALOG["crm.callLists.add.v1"]);
  const workContext = (projectId: string, extra: Record<string, unknown> = {}) => ({ event: { organization_id: orgId, branch_id: "default" }, project: { id: projectId }, plan: { id: "plan_1", project_id: projectId }, node: { id: "node_1", title: "Check in" },
    contact: {}, scope: {}, proposal: {}, now: new Date().toISOString(), idempotencyKey: `test:${projectId}:${Math.random()}`, data: { resolve: async () => undefined }, services: {}, ...extra }) as any;
  const addedByRule = await registry.workAutomation("lists.add.v1")!(workContext(leads[2]!), { list: { key: "daily_calls", title: "Today's calls", list_kind: "call", assigned_role_ids: ["sales"] }, per_day: true }) as any;
  assert.match(addedByRule.list_key, /^daily_calls_\d{4}-\d{2}-\d{2}$/, "one list per day");
  const daily = (await store.readListWithCounts(orgId, addedByRule.list_key))!;
  assert.deepEqual([daily.list_kind, daily.assigned_role_ids, daily.counts.pending, daily.metadata.per_day_of], ["call", ["sales"], 1, "daily_calls"]);
  await registry.workAutomation("lists.add.v1")!(workContext(leads[2]!), { list: { key: "daily_calls", title: "Today's calls" }, per_day: true });
  assert.equal((await store.readListWithCounts(orgId, addedByRule.list_key))!.counts.total, 1, "the same project is one entry");
  const mixedByRule = await registry.workAutomation("lists.add.v1")!(workContext(leads[2]!), { list: { key: "production_check", title: "Production check", list_kind: "mixed" } }) as any;
  assert.equal((await store.readListWithCounts(orgId, mixedByRule.list_key))!.list_kind, "mixed");
  const contactOnly = await registry.workAutomation("lists.add.v1")!(workContext("", { project: {}, plan: {}, contact: { id: "contact_x" } }), { list: { key: "contact_calls", title: "Contact calls" } }) as any;
  assert.deepEqual([contactOnly.subject_type, contactOnly.contact_id, contactOnly.project_id], ["contact", "contact_x", ""]);
  await assert.rejects(async () => registry.workAutomation("lists.add.v1")!(workContext(leads[2]!), { list: { key: "x", list_kind: "nope" } }), /one of/);
  assert.equal(((await registry.workAutomation("lists.remove.v1")!(workContext(leads[2]!), { list_key: "production_check" })) as any).removed, 1);
  // With no list named it comes off every list it is still on (the daily list, and any a person put it on).
  assert.ok(((await registry.workAutomation("lists.remove.v1")!(workContext(leads[2]!), {})) as any).removed >= 1, "no list named: every list");
  assert.equal((await store.readListWithCounts(orgId, addedByRule.list_key))!.counts.pending, 0);
  assert.equal(((await registry.workAutomation("lists.remove.v1")!(workContext(leads[2]!), {})) as any).removed, 0, "nothing is left to remove");
  // The older call list automation still works, on a call list.
  const legacy = await registry.workAutomation("crm.callLists.add.v1")!(workContext(leads[1]!), { list: { key: "new_customers", title: "New customers" } }) as any;
  assert.equal((await store.readListWithCounts(orgId, legacy.list_key))!.list_kind, "call");

  // Published data: the lists and their entries, as the person may see them.
  const { registerCrmPublication } = await import("../crm/publication.js");
  registerCrmPublication();
  const { readPublishedData } = await import("../platform/publication/providers.js");
  const { userPublicationContext, systemPublicationContext } = await import("../platform/publication/context.js");
  const target = { scope: "organization" as const, organizationId: orgId };
  const publishedLists: any = await readPublishedData(userPublicationContext(ctx), { provider: "crm", export: "lists", target } as any);
  assert.equal(publishedLists.status, "ready");
  assert.ok(publishedLists.value.some((l: any) => l.id === flowList.list.key && l.list_kind === "flow" && l.counts.done === 1));
  const publishedEntries: any = await readPublishedData(systemPublicationContext({ kind: "work", organizationId: orgId, operations: ["crm.list_entries"] }), { provider: "crm", export: "list_entries", target } as any);
  assert.equal(publishedEntries.status, "ready");
  assert.ok(publishedEntries.value.some((e: any) => e.list_key === key && e.state === "skipped") && publishedEntries.value.some((e: any) => e.list_key === flowList.list.key && e.state === "done" && e.flow_run_id === view.run.id));

  // The assistant: its lists, a list from a view definition, and more onto it.
  const { crmTools } = await import("../crm/assistant.js");
  const tool = (name: string) => crmTools.find((entry) => entry.name === name)!;
  const run: any = { agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: "main", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] };
  const mine: any = await tool("crm_lists").execute(run, {});
  assert.ok(mine.lists.some((l: any) => l.list_key === key && l.counts.done === 2));
  const everyone = JSON.stringify({ filter: { match: "all", rules: [] } });
  const fromView: any = await tool("crm_list_create").execute(run, { name: "All leads", list_kind: "call", collection: "opportunities", definition: everyone });
  assert.deepEqual([fromView.ok, fromView.added, fromView.list_kind], [true, 3, "call"]);
  assert.match(run.changeLog.at(-1), /Made the list "All leads" with 3 entries/);
  const addedMore: any = await tool("crm_list_add").execute(run, { list_key: fromView.list_key, project_ids: [leads[0], "nope"] });
  assert.deepEqual([addedMore.added, addedMore.already_on_it, addedMore.left_out], [0, 1, 1]);
  assert.equal(((await tool("crm_list_create").execute(run, { name: "Empty", list_kind: "mixed", project_ids: [] })) as any).ok, false, "nothing to put on it is an error, not an empty list");
  assert.equal(((await tool("crm_list_create").execute(run, { name: "Flow", list_kind: "flow", project_ids: [leads[0]] })) as any).ok, false);

  // Putting a list away: its maker or a manager; it leaves the person's lists.
  await client.request("POST", `${base}/lists/${key}/archive`, {});
  assert.ok(!(await client.request("GET", `${base}/lists`)).lists.some((l: any) => l.key === key));
});
