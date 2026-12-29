import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Financials as published data (financials/publication.ts): the assistant, widgets and outside agents read what the
// app's own screens read, as the same person.
let root = "", reads: any, providers: any, context: any;
const org = "org_fin_publication", today = "2026-07-15";
const auth = (permissions: Record<string, boolean>) => ({ orgId: org, userId: "fin_owner", role: "member", permissions, branchId: "default", organization: {}, user: {}, capabilities: { effectiveByKey: { "platform.money": true, "platform.expanded_access": true } } }) as any;
const company = { scope: "organization", organizationId: org }, maple = { scope: "project", organizationId: org, projectId: "fin_maple" };

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "financials-publication-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", OPENAI_API_KEY: "", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), CRM_STORAGE_ROOT: path.join(root, "crm"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "fm", "index.sqlite") });
  const { createOrganization, upsertDocument } = await import("../platform/storage.js"), { saveFinancialsFixture } = await import("./helpers/financials-fixture.js"), { saveCapabilityValues } = await import("../platform/capabilities.js");
  await createOrganization({ id: org, name: "Sample Roofing", timezone: "America/New_York" } as never);
  await upsertDocument(org, "users", { id: "fin_owner", data: { id: "fin_owner", name: "Riley Chen" } } as never);
  await saveFinancialsFixture(org, "fin_owner");
  await saveCapabilityValues(org, { "platform.expanded_access": true, "platform.money": true } as never);
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  reads = await import("../financials/reads.js"); providers = await import("../platform/publication/providers.js"); context = await import("../platform/publication/context.js");
});
after(async () => { await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); });

const ask = (name: string, target: unknown, args = {}, permissions: Record<string, boolean> = { view_financials: true, view_projects: true }) =>
  providers.readPublishedData(context.userPublicationContext(auth(permissions)), { provider: "financials", export: name, target, args });
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test("every read answers what the app's screens show", async () => {
  const me = auth({ view_financials: true, view_projects: true });
  for (const [name, target, args, own] of [
    ["records", company, { today, direction: "in", states: ["overdue"] }, () => reads.readRecords(me, { today, direction: "in", states: ["overdue"] })],
    ["records", maple, { today }, () => reads.readRecords(me, { today, project_id: "fin_maple" })],
    ["summary", company, { today, from: "2026-07-01", through: "2026-07-31" }, () => reads.readSummary(me, { today, from: "2026-07-01", through: "2026-07-31" })],
    ["summary", maple, { today }, () => reads.readSummary(me, { today, project_id: "fin_maple" })],
    ["attention", company, { today }, () => reads.readAttentionList(me, { today })],
    ["jobs", company, { today, result: "loss" }, () => reads.readJobs(me, { today, result: "loss" })],
    ["cash_flow", company, { today, from: "2026-07-01", through: "2026-07-31" }, () => reads.readCashFlow(me, { today, from: "2026-07-01", through: "2026-07-31" })],
    ["record", { ...company, id: "invoice:inv_1002" }, { today }, () => reads.readRecordDetail(me, "invoice:inv_1002", { today })]
  ] as const) {
    const answer = await ask(name, target, args);
    assert.equal(answer.status, "ready", `${name}: ${JSON.stringify(answer).slice(0, 400)}`);
    assert.deepEqual(plain(answer.value), plain(await own()), name);
  }
});

test("a project's figures stay the project's, and a filter that does not exist is refused, not ignored", async () => {
  const other = await ask("record", { ...maple, id: "invoice:inv_1008" }, { today });
  assert.notEqual(other.status, "ready", "a record of another project");
  for (const attempt of [() => ask("records", maple, { today, project_id: "fin_harbor" }), () => ask("records", company, { today, customer: "Avery" })]) {
    const answer = await attempt().catch((error: Error) => ({ status: "refused", message: error.message }));
    assert.notEqual(answer.status, "ready", JSON.stringify(answer).slice(0, 200));
  }
});

test("someone who may not see financials gets none of it", async () => {
  for (const name of ["records", "summary", "attention", "jobs", "cash_flow"]) {
    const answer = await ask(name, company, name === "cash_flow" ? { from: "2026-07-01", through: "2026-07-31" } : {}, { view_projects: true }).catch(() => ({ status: "denied" }));
    assert.equal(answer.status, "denied", name);
  }
});
