import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// A workflow's icon in Template Studio (documents/workflows/icon.ts): its own, else the document type it makes, else
// what it does, else the neutral one. Setting it publishes a version; every version says the icon it had.

type Json = Record<string, any>;
let storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "document-workflow-icons-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", CONFIG_LIBRARY_SOURCE: "snapshot" });
});
after(async () => {
  (await import("../config-library/library.js")).resetLibraryForTests();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

const page = (...kinds: string[]) => ({ id: "p", title: "Page", items: kinds.map((kind, at) => ({ id: `i${at}`, kind })) });
const type = (kind: string, icon: string, id = `dt_${kind}`) => ({ id, label: kind, color: "#000", icon, kind, department_ids: [], archived: false });

test("an icon is the workflow's own, else its document type's, else what it does, else the neutral one", async () => {
  const { workflowIcon, WORKFLOW_ICON } = await import("../documents/workflows/icon.js");
  const context = { types: [type("proposal", "fa-file-signature"), type("invoice", "fa-sack-dollar")], assignments: { tpl_moved: "dt_invoice" }, templates: [
    { id: "tpl_p", document_type: "proposal", metadata: { default_workflow_id: "wfl_p" } },
    { id: "tpl_moved", document_type: "proposal", metadata: { default_workflow_id: "wfl_moved" } },
    { id: "tpl_co", document_type: "change_order", metadata: { default_workflow_id: "wfl_co" } },
    { id: "tpl_old", document_type: "proposal", status: "archived", metadata: { default_workflow_id: "wfl_old" } }
  ] } as any;
  const icon = (row: Json, definition: Json = { name: row.name, steps: [page("text")] }) => workflowIcon(row, definition, context);

  assert.deepEqual(icon({ id: "wfl_p", name: "Roof proposal" }, { icon: "fa-house", steps: [page("text")] }), { icon: "fa-house", source: "workflow" }, "its own icon comes first");
  assert.deepEqual(icon({ id: "wfl_x" }, { icon: "javascript:alert(1)", steps: [] }), { icon: WORKFLOW_ICON, source: "default" }, "only an icon name is an icon");
  assert.deepEqual(icon({ id: "wfl_p", name: "Payment and signature" }), { icon: "fa-file-signature", source: "document_type" }, "the type of the templates that start with it");
  assert.deepEqual(icon({ id: "wfl_moved" }), { icon: "fa-sack-dollar", source: "document_type" }, "as New document files the template, in the organization's own type");
  assert.deepEqual(icon({ id: "wfl_co" }), { icon: "fa-pen-to-square", source: "document_type" }, "a kind the organization has no type for uses the kind's icon");
  assert.deepEqual(icon({ id: "wfl_setup", metadata: { document_setup: { document_kind: "invoice" } } }), { icon: "fa-sack-dollar", source: "document_type" }, "a workflow the documents setup made says its kind");
  assert.equal(icon({ id: "wfl_old", name: "Old" }).source, "default", "an archived template says nothing");

  const purpose = (name: string, ...kinds: string[]) => icon({ id: `wfl_${name}`, name }, { name, steps: [page(...(kinds.length ? kinds : ["text"]))] }).icon;
  assert.equal(purpose("New lead intake"), "fa-user-plus");
  assert.equal(purpose("Roof inspection"), "fa-magnifying-glass");
  assert.equal(purpose("Schedule the install"), "fa-calendar-days");
  assert.equal(purpose("Customer sign-off"), "fa-signature");
  assert.equal(purpose("Collect deposit"), "fa-credit-card");
  assert.equal(purpose("Site notes", "measurements", "text"), "fa-magnifying-glass", "its fields say it when its name does not");
  assert.equal(purpose("Wrap up", "text", "signature"), "fa-signature");
  assert.equal(purpose("Wrap up two", "payment"), "fa-credit-card");
  assert.equal(purpose("Paperwork", "text", "date"), WORKFLOW_ICON);
});

test("the studio's workflows have icons, and setting one publishes a version that every list and history shows", async () => {
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session), orgId = ctx.orgId;
  const store = await import("../documents/storage.js"), icons = await import("../documents/workflows/icon.js");
  await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(orgId);
  const listed = async () => new Map((await icons.withWorkflowIcons(orgId, await store.listDocumentWorkflows(orgId) as Json[])).map((row: Json) => [row.id, row]));

  const rows = await listed();
  assert.ok(rows.size >= 3);
  for (const row of rows.values()) {
    assert.match(row.icon, /^fa-[a-z0-9-]+$/);
    assert.equal("thumbnail" in row, false, "no picture is drawn for a workflow");
  }
  assert.deepEqual([rows.get("wfl_invoice")!.icon, rows.get("wfl_invoice")!.icon_source], ["fa-file-invoice-dollar", "document_type"]);

  const before = Number(rows.get("wfl_invoice")!.current_version);
  const tool = icons.workflowIconTools[0]!, run = { orgId, ctx, scratch: {}, settings: {} } as any;
  assert.deepEqual(await tool.execute(run, { name: "wfl_invoice", icon: "fa-receipt" }, "k1"), { ok: true, id: "wfl_invoice", icon: "fa-receipt", version: before + 1, changed: true });
  assert.deepEqual([(await listed()).get("wfl_invoice")!.icon, (await listed()).get("wfl_invoice")!.icon_source], ["fa-receipt", "workflow"]);
  const saved = await store.readDocumentWorkflowVersion(orgId, "wfl_invoice") as Json;
  assert.equal(saved.definition.icon, "fa-receipt", "the icon is part of the version");
  assert.equal((await tool.execute(run, { name: "wfl_invoice", icon: "fa-receipt" }, "k2") as Json).changed, false, "the same icon publishes nothing");
  assert.match(JSON.stringify(await tool.execute(run, { name: "wfl_invoice", icon: "<b>" }, "k3")), /Font Awesome/);

  const versions = await icons.workflowVersionIcons(orgId, "wfl_invoice");
  assert.deepEqual(versions.slice(0, 2).map((entry: Json) => [entry.version, entry.current, entry.icon]), [[before + 1, true, "fa-receipt"], [before, false, "fa-file-invoice-dollar"]], "each version with the icon it had");
  assert.ok((versions[0] as Json).steps.length, "and its pages, for someone deciding to roll back");
  assert.equal("definition" in versions[0]!, false);

  assert.equal((await tool.execute(run, { name: "wfl_invoice", icon: "" }, "k4") as Json).icon, null);
  assert.equal((await listed()).get("wfl_invoice")!.icon_source, "document_type", "cleared, it is worked out again");

  const { workflowDefinitionSchema } = await import("../documents/workflows/schemas.js");
  assert.equal(workflowDefinitionSchema.safeParse({ name: "W", icon: "url(x)", steps: [{ id: "s", title: "S", items: [] }] }).success, false, "a definition's icon is checked on publish");
});
