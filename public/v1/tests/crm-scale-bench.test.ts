import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// CRM at scale (docs/optimization-backlog.md, "CRM views build every row on every query"): seeds an organization with
// CRM_BENCH_LEADS leads (default 430) through the real writers, then times /query for each collection, the views
// rail, /map and the automations inventory, with the number of PostgreSQL round trips each makes. Not part of any
// suite: run it on purpose, on PostgreSQL (`node tests/run-embedded-postgres.mjs tests/crm-scale-bench.test.ts`).
// CRM_BENCH_OUT writes the timings and every response as JSON, so two runs can be compared for identical results.

const LEADS = Number(process.env.CRM_BENCH_LEADS || 430);
// CRM_BENCH_CLONE=<n>: after seeding CRM_BENCH_LEADS through the writers, copy them in the database until there are n
// (seeding thousands through the writers takes an hour). Every copy has its own ids and its own project, plan, nodes,
// events, contact and links, so the reads see what that many real leads look like.
const CLONE = Number(process.env.CRM_BENCH_CLONE || 0);
// CRM_BENCH_KEEP=<file>: keep the seeded organization (its database must outlive the run) and use it again when the file
// is there, so a change is timed on the very same leads.
const KEEP = process.env.CRM_BENCH_KEEP || "";
const kept = KEEP && existsSync(KEEP) ? JSON.parse(readFileSync(KEEP, "utf8")) as { org: string; cookie: string; csrf: string; root: string } : null;
// CRM_BENCH_ONLY=<pattern>: time only the reads whose name matches.
const ONLY = process.env.CRM_BENCH_ONLY ? new RegExp(process.env.CRM_BENCH_ONLY) : null;
// CRM_BENCH_STAFF=<n>: also n employees, crews and companies with work on the schedule, and money and documents on every
// project, for the people, money and documents kinds (GP-790).
const STAFF = Number(process.env.CRM_BENCH_STAFF || 0);
const RUNS = Number(process.env.CRM_BENCH_RUNS || 3);
const skip = process.env.CRM_BENCH === "1" ? false : "set CRM_BENCH=1 to run the CRM scale benchmark";
let storageRoot = "";
let app: any;

function readCookie(header: string | string[] | undefined, name: string) {
  const values = Array.isArray(header) ? header : header ? [header] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function createSessionClient() {
  let cookie = kept?.cookie || "", csrf = kept?.csrf || "";
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) } });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session"), csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) { cookie = [sessionCookie || "", csrfCookie || ""].filter(Boolean).join("; "); csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf); }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, session: () => ({ cookie, csrf }) };
}

before(async () => {
  if (skip) return;
  storageRoot = kept?.root || await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-bench-"));
  const url = String(process.env.TEST_POSTGRES_URL || "");
  if (url && !kept) {
    const pg = (await import("pg")).default;
    const db = new pg.Client({ connectionString: url });
    await db.connect(); await db.query("DROP SCHEMA IF EXISTS public CASCADE"); await db.query("CREATE SCHEMA public"); await db.end();
  }
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"),
    EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    FIRSTMEASURE_DATABASE_MODE: url ? "postgres" : "local", DATABASE_URL: url, POSTGRES_POOL_MAX: "10", POSTGRES_AUTO_MIGRATE: "false"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  if (skip) return;
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await (await import("../src/database/postgres.js")).closePostgresPools().catch(() => undefined);
  if (storageRoot && !KEEP) await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});

function seeded(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

/** `copies` more of everything seeded: every long hex id in a row gets a suffix, the same one in every table. */
async function cloneLeads(orgId: string, copies: number) {
  const pg = (await import("pg")).default;
  const db = new pg.Client({ connectionString: String(process.env.TEST_POSTGRES_URL) });
  await db.connect();
  const started = Date.now();
  try {
    await db.query("SET session_replication_role = replica");
    const tables: Array<[string, string]> = [["platform_documents", "AND collection='projects'"], ["contacts", ""], ["contact_links", ""], ["work_plans", ""], ["work_nodes", ""], ["work_events", "AND type IN ('lead.received','project.event_scheduled','project.event.completed','opportunity.won','opportunity.lost')"], ["crm_results", ""]];
    for (const [table, where] of tables) {
      const schema = (await db.query("SELECT table_schema FROM information_schema.tables WHERE table_name=$1 AND table_type='BASE TABLE' ORDER BY table_schema='public' DESC LIMIT 1", [table])).rows[0]?.table_schema;
      if (!schema) { console.log(`no table ${table}`); continue; }
      const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND is_generated='NEVER' AND column_name<>'event_sequence'", [schema, table])).rows.map(r => `"${r.column_name}"`).join(",");
      const done = await db.query(`INSERT INTO "${schema}"."${table}"(${cols}) SELECT ${cols.split(",").map(c => `(r).${c}`).join(",")} FROM (
        SELECT jsonb_populate_record(NULL::"${schema}"."${table}", regexp_replace(to_jsonb(t)::text, '(_[0-9a-f]{12,})', '\\1x' || k, 'g')::jsonb) AS r
        FROM "${schema}"."${table}" t, generate_series(1, ${copies}) k WHERE t.organization_id=$1 ${where}) q ON CONFLICT DO NOTHING`, [orgId]);
      console.log(`cloned ${table}: ${done.rowCount} rows`);
    }
    await db.query("ANALYZE");
  } finally { await db.end(); }
  console.log(`cloned in ${Math.round((Date.now() - started) / 1000)} s`);
}

/** Employees, crews and companies with this week's and next week's work; an invoice, a payment, a bill and two documents a project. */
async function seedStaffMoneyAndDocuments(orgId: string, ownerId: string) {
  const started = Date.now(), { listDocuments, upsertDocument } = await import("../platform/storage.js");
  const { createResourceGroup } = await import("../workforce/storage.js"), { createOrganizationConnection } = await import("../connections/storage.js");
  const { updateProjectData } = await import("../platform/project_document_mutation.js"), { saveAvailabilityEntry } = await import("../assignees/availability.js");
  const { createTodo } = await import("../work/todos.js"), { backgroundAuthContext } = await import("../platform/auth.js"), boss = await backgroundAuthContext(orgId, ownerId);
  const ago = (days: number, hour = 0) => new Date(Date.now() - days * 86_400_000 + hour * 3_600_000).toISOString(), user = (i: number) => `bench_user_${i % STAFF}`;
  const inBatches = async (count: number, run: (i: number) => Promise<unknown>) => { for (let i = 0; i < count; i += 8) await Promise.all(Array.from({ length: Math.min(8, count - i) }, (_, k) => run(i + k))); };
  await inBatches(STAFF, i => upsertDocument(orgId, "users", { id: user(i), data: { name: `Employee ${i}`, title: i % 3 ? "Installer" : "Estimator", email: `employee${i}@example.test`, status: "active", access_role_ids: [] } } as any));
  const crews: string[] = [];
  for (let i = 0; i < Math.ceil(STAFF / 5); i++) crews.push(String((await createResourceGroup(orgId, { name: `Crew ${i}`, kind_id: "crew", branch_id: "default", members: [0, 1, 2].map(k => ({ user_id: user(i * 5 + k), role: "member" })) }) as any).id));
  for (let i = 0; i < 5; i++) await createOrganizationConnection(orgId, { name: `Company ${i}`, connection_kind: "subcontractor" } as any, user(0));
  for (let i = 0; i < STAFF; i += 6) await saveAvailabilityEntry(orgId, { kind: "block", all_day: false, target: { kind: "assignee", id: `organization_user:${user(i)}` }, from: ago(1), until: ago(-1), category: "vacation" } as any, boss);
  const projects = (await listDocuments(orgId, "projects")).map(project => String(project.id));
  await inBatches(projects.length, async i => {
    const id = projects[i]!, cents = 500_000 + i * 1_000, put = (collection: string, key: string, data: Record<string, unknown>) => upsertDocument(orgId, collection as any, { id: `${key}_${i}`, data: { id: `${key}_${i}`, project_id: id, created_at: ago(30), ...data }, metadata: { project_id: id } } as any);
    await updateProjectData(orgId, id, data => ({ ...data, events: [...((data.events as any[]) || []), ...[0, 1].map(k => ({ id: `bench_ev_${i}_${k}`, title: "Work", status: "scheduled", start_at: ago(10 - ((i + k * 7) % 20), 1), end_at: ago(10 - ((i + k * 7) % 20), 7),
      resource_refs: [{ kind: "organization_user", id: user(i + k) }, { kind: "resource_group", id: crews[i % crews.length] }] }))] }));
    await put("payment_obligations", "ob", { amount_cents: cents, allocated_cents: 100_000, direction: "inbound", status: "partially_paid", label: "Payment", due_rule: "date", due_at: ago(i % 40 - 20).slice(0, 10) });
    await put("payment_invoices", "inv", { invoice_number: `INV-${i}`, title: "Roof replacement", total_cents: cents, status: "due", obligation_ids: [`ob_${i}`], issue_date: ago(30).slice(0, 10), due_date: ago(i % 40 - 20).slice(0, 10), line_items: [{ id: "l", description: "Roof", quantity: 1, amount_cents: cents }], portal_published_at: ago(30) });
    await put("payment_transactions", "pay", { amount_cents: 100_000, status: "settled", direction: "inbound", kind: "customer_payment", method: { type: "check", label: "#1" }, received_at: ago(i % 60) });
    await put("payment_allocations", "al", { payment_id: `pay_${i}`, obligation_id: `ob_${i}`, amount_cents: 100_000, status: "active" });
    await put("payment_payables", "bill", { amount_cents: 80_000, paid_cents: 0, status: "open", kind: "materials", vendor: { id: `vendor_${i % 9}`, name: `Vendor ${i % 9}` }, due_at: ago(i % 30 - 15).slice(0, 10) });
    for (const k of [0, 1]) await put("documents", `doc${k}`, { title: k ? "Contract" : "Proposal", document_type: k ? "contract" : "proposal", status: i % 3 ? "sent" : "draft", branch_id: "default", organization_id: orgId, created_by_user_id: user(i), updated_at: ago(i % 30),
      params: { scope_items: Array.from({ length: 12 }, (_, n) => ({ id: `row_${n}`, description: `Line ${n} with an ordinary amount of text about what is done`, amount_cents: 40_000 })), ...(i % 5 ? {} : { pricing_adjustments: [{ id: "early", description: "Sign early", expires_at: ago(-5), pricing: { formula: "round(rows_subtotal_cents * -10 / 100)" } }] }), terms: "Terms and conditions. ".repeat(400) },
      output_defs: { customer: { type: "signature", party: "customer", required: true } }, outputs: {}, delivery: i % 3 ? { sent_at: ago(i % 25) } : {} });
    if (i % 2) await createTodo(orgId, { title: "Call them", project_id: id, assigned_user_ids: [user(i)], due_at: ago(i % 10 - 5) }, boss);
  });
  console.log(`staff, money and documents on ${projects.length} projects in ${Math.round((Date.now() - started) / 1000)} s`);
}

/** The seeded organization: made through the platform's own writers, or the one an earlier run kept. */
async function seedOrganization(client: ReturnType<typeof createSessionClient>) {
  if (kept) return kept.org;
  const suffix = Date.now().toString(36);
  const reg = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "CRM Bench Co", organization_id: `org_crmbench_${suffix}`
  });
  const orgId = reg.organization.id as string;
  await enableExpandedPlatformFixture(orgId, { "crm.views": true, "crm.funnel": true, ...(STAFF ? { "platform.money": true, "money.profitability": true, "platform.documents": true } : {}) });
  await client.request("POST", `/v1/crm/organizations/${orgId}/presets/apply`, { industry: "roofing", employees: 12 });

  const { listScopeTemplates } = await import("../scopes/storage.js");
  const { isSalesTemplate } = await import("../scopes/categories.js");
  const { receiveLead } = await import("../leads/receive.js");
  const { instantiateScopeTemplateWorkPlan } = await import("../scopes/service.js");
  const { setOpportunityOutcome } = await import("../work/opportunities.js");
  const { listNodeRecords, listPlanRecords } = await import("../work/storage.js");
  const { transitionWorkNode } = await import("../work/service.js");
  const { updateProjectData } = await import("../platform/project_document_mutation.js");
  const templates = (await listScopeTemplates(orgId, "default", { include_disabled: true })).filter(t => t.enabled !== false && isSalesTemplate(t.definition));
  assert.ok(templates.length, "the roofing preset gives sales templates");
  const random = seeded(20261214);
  const started = Date.now();
  // A report-sized blob on some projects, as measured projects carry.
  const blob = { report: Array.from({ length: 200 }, (_, i) => ({ id: `face_${i}`, area: i * 3.1, pitch: "6/12", points: [[i, i + 1], [i + 2, i + 3]] })) };
  for (let i = 0; i < LEADS; i++) {
    const lead = await receiveLead(orgId, {
      source: { kind: i % 3 ? "web_form" : "phone_call", provider: i % 2 ? "website" : "" },
      contacts: [{ name: `Lead ${i} Person`, phone: `+1513${String(5550000 + i).padStart(7, "0")}`, email: `lead${i}@example.test` }],
      address: `${100 + i} Main St, Cincinnati, OH`, title: `Roof at ${100 + i} Main St`
    } as any);
    const projectId = String((lead as any).project_id || (lead as any).project?.id || (lead as any).id);
    assert.ok(projectId && projectId !== "undefined", JSON.stringify(lead).slice(0, 300));
    const r = random();
    if (i % 4 === 0) await updateProjectData(orgId, projectId, data => ({ ...data, firstmeasure: blob, events: [{ id: `ev_${i}`, title: "Inspection", event_type_default_id: "sales_appointment", start_at: new Date(Date.now() + (r - 0.5) * 20 * 86_400_000).toISOString(), status: "scheduled" }] }));
    if (r < 0.2) continue; // stays a new lead
    const template = templates[i % templates.length]!;
    await instantiateScopeTemplateWorkPlan(orgId, { project_id: projectId, template });
    const [plan] = await listPlanRecords(orgId, { project_id: projectId, sales: true });
    if (!plan) continue;
    // Move some along a stage or two by completing the open tasks of the active stage.
    const steps = Math.floor(random() * 3);
    for (let s = 0; s < steps; s++) {
      const open = (await listNodeRecords(orgId, { plan_id: String(plan.id) })).filter(n => ["ready", "active"].includes(String(n.status)) && !String(n.terminology_key).endsWith("stage") && !String(n.terminology_key).endsWith("phase"));
      for (const node of open.slice(0, 3)) await transitionWorkNode(orgId, String(node.id), "completed", {}).catch(() => undefined);
    }
    if (random() < 0.1) await setOpportunityOutcome(orgId, { plan_id: String(plan.id), outcome: "lost", reason: random() < 0.5 ? "price" : "not_interested" }).catch(() => undefined);
    if (i % 50 === 49) console.log(`seeded ${i + 1} leads in ${Math.round((Date.now() - started) / 1000)} s`);
  }
  console.log(`seeded ${LEADS} leads in ${Math.round((Date.now() - started) / 1000)} s`);

  if (CLONE > LEADS) await cloneLeads(orgId, Math.ceil(CLONE / LEADS) - 1);
  if (STAFF) await seedStaffMoneyAndDocuments(orgId, String(reg.user.id));
  if (KEEP) writeFileSync(KEEP, JSON.stringify({ org: orgId, root: storageRoot, ...client.session() }), { mode: 0o600 });
  return orgId;
}

test("CRM at scale: time each read", { skip, timeout: 3_600_000 }, async () => {
  const client = createSessionClient();
  const orgId = await seedOrganization(client);
  const { measurePostgresUsage } = await import("../src/database/postgres.js");
  const timings: Record<string, { ms: number[]; queries: number[] }> = {};
  const responses: Record<string, unknown> = {};
  const time = async (label: string, run: () => Promise<unknown>) => {
    if (ONLY && !ONLY.test(label)) return;
    for (let r = 0; r < RUNS; r++) {
      const t0 = performance.now();
      const { result, usage } = await measurePostgresUsage(run) as any;
      const ms = Math.round(performance.now() - t0);
      (timings[label] ||= { ms: [], queries: [] }).ms.push(ms);
      timings[label]!.queries.push(Number(usage?.queries || 0));
      if (r === 0 && !label.startsWith("phase")) responses[label] = result;
    }
  };
  const views = (await client.request("GET", `/v1/crm/organizations/${orgId}/views`)).views as any[];
  await time("views (rail)", () => client.request("GET", `/v1/crm/organizations/${orgId}/views`));
  await time("meta", () => client.request("GET", `/v1/crm/organizations/${orgId}/meta`));
  for (const collection of ["opportunities", "contacts", "follow_ups", "appointments", ...(STAFF ? ["people", "money", "documents"] : [])]) {
    await time(`query ${collection}`, () => client.request("POST", `/v1/crm/organizations/${orgId}/query`, { collection, limit: 200 }));
  }
  const pinned = views.filter(v => v.pinned);
  await time(`counts: ${pinned.length} pinned views`, () => Promise.all(pinned.map(v => client.request("POST", `/v1/crm/organizations/${orgId}/query`, { view_id: v.id, limit: 1 }))));
  for (const view of pinned.slice(0, 3)) await time(`query view ${view.name}`, () => client.request("POST", `/v1/crm/organizations/${orgId}/query`, { view_id: view.id, limit: 200 }));
  // As the CRM app asks: the rail's counts in one request, and a page of a view with only what the layout draws.
  await time("counts route (13 views)", () => client.request("POST", `/v1/crm/organizations/${orgId}/counts`, { view_ids: views.slice(0, 40).map(v => v.id) }));
  const openLeads = { filter: { match: "all", rules: [{ field: "state", operator: "in", value: ["new_lead", "open"] }] }, group_by: "stage_id" };
  const row_fields = ["contact_name", "title", "address", "contact_phone", "state", "stage_id", "scope_template_id", "value_cents", "next_appointment_at", "source_id", "created_at", "days_in_stage"];
  await time("page: leads by stage", () => client.request("POST", `/v1/crm/organizations/${orgId}/query`, { collection: "opportunities", definition: openLeads, per_group: 30, ends: true, row_fields }));
  await time("page: next rows of a group", () => client.request("POST", `/v1/crm/organizations/${orgId}/query`, { collection: "opportunities", definition: openLeads, group: "", offset: 30, limit: 30, row_fields }));
  await time("map opportunities", () => client.request("POST", `/v1/crm/organizations/${orgId}/map`, { collection: "opportunities", definition: { layout: "overview" } }));
  await time("automations inventory", () => client.request("GET", `/v1/automations/organizations/${orgId}/inventory`));
  // Where one opportunities query spends its time: each read collectionFor makes, alone.
  const records = await import("../crm/records.js");
  const { listDocuments } = await import("../platform/storage.js");
  const { listAllContactLinks, listAllContacts } = await import("../contacts/records.js");
  const { lastResults } = await import("../crm/results.js");
  const { readSourceCatalog } = await import("../crm/sources.js");
  const { readFunnel, projectMilestones } = await import("../crm/funnel.js");
  const { readAutomationEntries } = await import("../automations/inventory.js");
  const { listScopeTemplates } = await import("../scopes/storage.js");
  const { listNodeRecords, listPlanRecords } = await import("../work/storage.js");
  const src = await records.crmSources(orgId);
  const phases: Array<[string, () => Promise<unknown>]> = [
    ["phase: projects (listDocuments)", () => listDocuments(orgId, "projects")],
    ["phase: users (listDocuments)", () => listDocuments(orgId, "users")],
    ["phase: plans (listPlanRecords)", () => listPlanRecords(orgId, {})],
    ["phase: contact links", () => listAllContactLinks(orgId)],
    ["phase: contacts", () => listAllContacts(orgId, null)],
    ["phase: crmSources (all of the above)", () => records.crmSources(orgId)],
    ["phase: open actionable nodes", () => listNodeRecords(orgId, { actionable: true, open_only: true })],
    ["phase: active nodes", () => listNodeRecords(orgId, { status: "active" })],
    ["phase: lastResults", () => lastResults(orgId)],
    ["phase: source catalog", () => readSourceCatalog(orgId)],
    ["phase: funnel milestones", async () => projectMilestones(orgId, await readFunnel(orgId))],
    ["phase: scope templates", () => listScopeTemplates(orgId, "default", { include_disabled: true })],
    ["phase: opportunityRows (no extras)", () => records.opportunityRows(src, null)],
    ["phase: contactRows", () => records.contactRows(src, null)],
    ["phase: followUpRows", () => records.followUpRows(src, null)],
    ["phase: appointmentRows", () => records.appointmentRows(src, null)],
    ["phase: automation entries", () => readAutomationEntries(orgId, "default")]
  ];
  for (const [label, run] of phases) await time(label, run);
  if (!ONLY) {
  const projectsJson = JSON.stringify(await listDocuments(orgId, "projects")).length;
  console.log(`projects JSON ${Math.round(projectsJson / 1024)} KB, nodes ${(await listNodeRecords(orgId, {})).length}, plans ${(await listPlanRecords(orgId, {})).length}`);
  }
  const summary = Object.entries(timings).map(([label, t]) => `${label.padEnd(44)} ${t.ms.join(" / ").padEnd(22)} ms   ${t.queries.join(" / ")} queries`);
  console.log(`\n${LEADS} leads, ${pinned.length} pinned views\n${summary.join("\n")}`);
  if (process.env.CRM_BENCH_OUT) {
    // Times and read times change between runs; the rows must not.
    const stable = JSON.parse(JSON.stringify(responses, (key, value) => ["days_in_stage", "age_days"].includes(key) ? undefined : value));
    await writeFile(process.env.CRM_BENCH_OUT, JSON.stringify({ timings, responses: stable }, null, 1));
  }
});
