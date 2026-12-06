import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { putProjectContacts } from "./helpers/project-contacts.js";

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => await (app.inject as any)({
    method, url, payload,
    headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) }
  });
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || "", csrfCookie || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    const json = response.body ? JSON.parse(response.body) : null;
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return json;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-automation-contracts-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.V1_LOG_LEVEL = "error";
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  if (storageRoot) {
    try {
      await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error: any) {
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
    }
  }
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Automation Contracts Test Co", organization_id: `org_contracts_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id);
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

async function createProject(client: ReturnType<typeof createSessionClient>, orgId: string, projectId: string, extra: Record<string, unknown> = {}) {
  // A project made by hand starts the scope it names (docs/architecture/opportunities.md).
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, {
    scope_template_id: "sales_pipeline",
    data: { id: projectId, title: "Contracts Project", address: "1 Contract Way", events: [], ...extra },
    metadata: { kind: "platform_project" }
  });
}

async function readProject(client: ReturnType<typeof createSessionClient>, orgId: string, projectId: string) {
  const { readDocument } = await import("../platform/storage.js");
  return (await readDocument(orgId, "projects", projectId)).data as Record<string, any>;
}

const patch = (id: string, values: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id, automation: "project.patch.v1", input: { values }, ...extra });

function pipelineDefinition(id: string, overrides: { contact?: Record<string, unknown>; extraTasks?: Record<string, unknown>[] } = {}) {
  return {
    schema_version: 1, id, kind: "pipeline", name: "Contracts Pipeline", status: "active",
    work_plan: { title: "Contracts Pipeline", root_nodes: [{
      id: "phase", title: "Sales", terminology_key: "work.phase", completion_mode: "all_children",
      children: [{
        id: "lead_stage", title: "New Lead", terminology_key: "work.stage", completion_mode: "all_children",
        children: [{
          id: "contact", title: "Contact lead", terminology_key: "work.task", actionable: true,
          external_triggers: [{ event: "communication.received", transition: "completed" }],
          ...(overrides.contact || {})
        }, ...(overrides.extraTasks || [])]
      }, {
        id: "won_stage", title: "Won", terminology_key: "work.stage", completion_mode: "all_children", depends_on: ["lead_stage"],
        children: [{ id: "celebrate", title: "Celebrate", terminology_key: "work.task", actionable: true,
          automation_bindings: { onReady: [patch("mark_won", { stage_marker: "won" })] } }]
      }]
    }] }
  };
}

test("conditions: one contract covers the equality map, operator groups, numbers and relative dates", async () => {
  const { evaluateConditions, explainConditions, validateConditions, allConditions } = await import("../work/conditions.js");
  const now = "2026-10-06T12:00:00.000Z";
  const context = {
    payload: { payment_kind: "deposit", amount_cents: 250000, received_at: "2026-10-05T12:00:00.000Z" },
    project: { claims: {}, tags: ["roof", "insurance"], lead_source: { kind: "Referral" }, total_cents: "1500000" }
  };
  // The original map form keeps its meaning, including the payload fallback and "" for missing.
  assert.equal(evaluateConditions({ payment_kind: "deposit", "project.claims.welcome_call": "" }, context), true);
  assert.equal(evaluateConditions({ "payload.payment_kind": ["final", "progress"] }, context), false);
  assert.equal(evaluateConditions({}, context), true);

  const group = { match: "all", rules: [
    { field: "project.total_cents", operator: "greater_than", value: 1000000 },
    { field: "payload.received_at", operator: "after", value: "now-3d" },
    { field: "project.tags", operator: "contains", value: "insurance" },
    { match: "any", rules: [{ field: "payload.payment_kind", operator: "in", value: ["deposit", "final"] }, { field: "project.missing", operator: "is_present" }] }
  ] };
  assert.equal(evaluateConditions(group, context, { now }), true);
  assert.equal(evaluateConditions({ match: "all", rules: [{ field: "payload.received_at", operator: "before", value: "now-3d" }] }, context, { now }), false);
  assert.equal(evaluateConditions({ match: "any", rules: [{ field: "project.total_cents", operator: "less_than", value: 5 }, { field: "project.nope", operator: "is_missing" }] }, context), true);
  // A non-numeric field never satisfies a numeric comparison.
  assert.equal(evaluateConditions({ rules: [{ field: "project.lead_source.kind", operator: "greater_than", value: 1 }] }, context), false);
  // Maps and groups combine.
  assert.equal(evaluateConditions(allConditions({ payment_kind: "deposit" }, group, {}), context, { now }), true);
  assert.deepEqual(allConditions({}, undefined), {});

  const trace = explainConditions(group, context, { now });
  assert.equal(trace.rules?.[0]?.actual, "1500000");
  assert.equal(trace.rules?.[3]?.kind, "group");

  // Intake routing compares case-insensitively and reads comma lists.
  assert.equal(evaluateConditions({ field: "lead_source.kind", operator: "equals", value: "referral, web" }, context.project, { caseInsensitive: true, commaLists: true, payloadFallback: false }), true);

  assert.deepEqual(validateConditions(group), []);
  assert.equal(validateConditions({ rules: [{ field: "a", operator: "roughly", value: 1 }] }).length, 1);
  assert.equal(validateConditions({ rules: [{ field: "a", operator: "greater_than", value: "lots" }] }).length, 1);
  assert.equal(validateConditions({ rules: [{ field: "a", operator: "before", value: "someday" }] }).length, 1);
  assert.equal(validateConditions({ "project.x": { nested: true } }).length, 1);
});

test("binding keys: a hook is exactly one event and both spellings merge without shadowing", async () => {
  const { bindingsForEvent, eventForBindingKey, bindingKeyForEvent, normalizeBindingKeys } = await import("../work/bindings.js");
  assert.equal(eventForBindingKey("onCompleted", "node"), "work.node.completed");
  assert.equal(eventForBindingKey("onStatusChanged", "node"), "work.node.status_changed");
  assert.equal(eventForBindingKey("onStarted", "plan"), "work.plan.started");
  assert.equal(eventForBindingKey("payment.received", "node"), "payment.received");
  assert.equal(bindingKeyForEvent("work.node.status_changed", "node"), "onStatusChanged");
  assert.equal(bindingKeyForEvent("work.plan.completed", "node"), "work.plan.completed");

  const bindings = { onCompleted: [{ id: "a", automation: "x" }], "work.node.completed": [{ id: "b", automation: "y" }, { id: "a", automation: "dup" }], "project.event.completed": [{ id: "c", automation: "z" }] };
  assert.deepEqual(bindingsForEvent(bindings, "work.node.completed", "node").map((binding) => binding.id), ["a", "b"]);
  // A hook no longer answers another domain's event that shares its suffix.
  assert.deepEqual(bindingsForEvent(bindings, "project.event.completed", "node").map((binding) => binding.id), ["c"]);
  assert.deepEqual(bindingsForEvent({ onCompleted: [{ id: "a" }] }, "project.event.completed", "node"), []);
  assert.deepEqual(Object.keys(normalizeBindingKeys(bindings, "node")).sort(), ["onCompleted", "project.event.completed"]);
  assert.deepEqual((normalizeBindingKeys(bindings, "node").onCompleted as any[]).map((binding) => binding.id), ["a", "b"]);
});

test("sequences compile to timers and bindings, and recompile idempotently", async () => {
  const { compileNodeSequence, workSequenceSchema } = await import("../work/sequences.js");
  const node = {
    id: "follow_up", title: "Follow up",
    automation_bindings: { onReady: [{ id: "own", automation: "project.patch.v1", input: {} }] },
    timers: [{ id: "manual", anchor: "ready", offset_minutes: 5 }],
    sequence: { steps: [
      { id: "now", actions: [{ automation: "communications.sendSms.v1", input: { text: "hi" } }] },
      { id: "later", wait: { days: 2 }, conditions: { "project.replied": "" }, actions: [{ id: "email", automation: "communications.sendEmail.v1", input: { subject: "s" } }, { automation: "work.createTodo.v1", input: { title: "Call" } }] },
      { id: "last", wait: { hours: 12 }, enabled: false, actions: [{ automation: "work.createTodo.v1", input: { title: "x" } }] },
      { id: "final", wait: { weeks: 1 }, actions: [{ automation: "work.createTodo.v1", input: { title: "Close out" } }] }
    ] }
  };
  const compiled = compileNodeSequence(node) as any;
  assert.deepEqual(compiled.timers.map((timer: any) => [timer.id, timer.offset_minutes]), [["manual", 5], ["sequence:later", 2880], ["sequence:final", 2880 + 720 + 10080]]);
  assert.deepEqual(compiled.automation_bindings.onReady.map((binding: any) => binding.id), ["own", "sequence_now_1"]);
  assert.deepEqual(compiled.automation_bindings.onTimer.map((binding: any) => binding.id), ["sequence_later_email", "sequence_later_2", "sequence_final_1"]);
  assert.deepEqual(compiled.automation_bindings.onTimer[0].conditions, { match: "all", rules: [{ "payload.timer_id": "sequence:later" }, { "project.replied": "" }] });
  assert.deepEqual(compileNodeSequence(compiled), compiled, "recompiling changes nothing");
  // Removing the sequence removes what it compiled and leaves hand-written entries.
  const cleared = compileNodeSequence({ ...compiled, sequence: undefined }) as any;
  assert.deepEqual(cleared.timers.map((timer: any) => timer.id), ["manual"]);
  assert.deepEqual(Object.keys(cleared.automation_bindings), ["onReady"]);
  assert.equal(workSequenceSchema.safeParse({ steps: [{ id: "a", actions: [{ automation: "x" }] }, { id: "a", actions: [{ automation: "x" }] }] }).success, false);
  assert.equal(workSequenceSchema.safeParse({ steps: [{ id: "a", wait: { fortnights: 1 }, actions: [{ automation: "x" }] }] }).success, false);
});

test("every registered action has an authoring contract consistent with its runtime input contract", async () => {
  const { registerBuiltinWorkAutomations } = await import("../work/automations/builtins.js");
  const { listWorkAutomationDefinitions } = await import("../work/registry.js");
  const { ACTION_CATALOG } = await import("../work/automations/catalog.js");
  const { Ajv } = await import("ajv");
  registerBuiltinWorkAutomations();
  const definitions = listWorkAutomationDefinitions().filter((action) => !/^(test\.|scope-test\.)/.test(action.id));
  const ajv = new Ajv({ strict: false });
  for (const action of definitions) {
    assert.ok(ACTION_CATALOG[action.id], `${action.id} needs a catalog entry in work/automations/catalog.ts`);
    assert.ok(action.title, `${action.id} has a title`);
    assert.doesNotThrow(() => ajv.compile(action.input_schema as object), `${action.id} input schema compiles`);
    // Every input the handler documents is a typed property.
    for (const key of Object.keys(action.input || {})) assert.ok((action.input_schema as any).properties?.[key], `${action.id}.${key} is typed in the catalog`);
  }
  for (const id of Object.keys(ACTION_CATALOG)) assert.ok(definitions.some((action) => action.id === id), `${id} is registered`);
});

test("the authoring catalog describes events, fields, operators, actions and hooks", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const { catalog } = await client.request("GET", `/v1/scopes/organizations/${orgId}/automation-catalog`);
  const timer = catalog.events.find((event: any) => event.name === "work.node.timer");
  assert.ok(timer.fields.some((field: any) => field.field === "payload.timer_id"));
  assert.deepEqual(timer.usable_as, ["binding", "organization_rule"]);
  assert.ok(catalog.conditions.operators.some((operator: any) => operator.id === "greater_than"));
  const sms = catalog.actions.find((action: any) => action.id === "communications.sendSms.v1");
  assert.equal(sms.title, "Send a text message");
  assert.equal(sms.input_schema.properties.text["x-control"], "template_long_text");
  assert.ok(!catalog.actions.some((action: any) => action.internal), "setup actions are left out by default");
  assert.ok(catalog.hooks.work_item.some((hook: any) => hook.key === "onReady" && hook.event === "work.node.ready"));
  const internal = await client.request("GET", `/v1/scopes/organizations/${orgId}/automation-catalog?include_internal=1`);
  assert.ok(internal.catalog.actions.some((action: any) => action.id === "materials.initializeFromScope.v1"));
});

test("organization rules run several actions in order with per-action conditions", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const projectId = "project_multi_action";
  await createProject(client, orgId, projectId, { total_cents: 2500000 });
  const saved = await client.request("PUT", `/v1/work/organizations/${orgId}/branches/default/automation-rules`, {
    rules: [{
      id: "big_deposit", title: "Big deposit", event: "test.deposit",
      conditions: { match: "all", rules: [{ field: "project.total_cents", operator: "greater_than", value: 1000000 }] },
      automation: "project.patch.v1", input: { values: { first: "ran" } },
      actions: [
        { id: "second", automation: "project.patch.v1", input: { values: { second: "after {{project.first}}" } } },
        { id: "gated", automation: "project.patch.v1", input: { values: { gated: "ran" } }, conditions: { "payload.flavor": "special" } },
        { id: "third", automation: "project.patch.v1", input: { values: { third: "ran" } }, conditions: { "project.second": "after ran" } }
      ]
    }, {
      id: "small_only", event: "test.deposit", conditions: { rules: [{ field: "project.total_cents", operator: "less_than", value: 1000 }] },
      actions: [{ id: "only", automation: "project.patch.v1", input: { values: { small: "ran" } } }]
    }]
  });
  assert.equal(saved.rules.find((rule: any) => rule.id === "big_deposit").actions.length, 3);
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "test.deposit", project_id: projectId, payload: { flavor: "plain" } });
  const project = await readProject(client, orgId, projectId);
  assert.equal(project.first, "ran");
  assert.equal(project.second, "after ran", "a later action sees what an earlier one wrote");
  assert.equal(project.third, "ran");
  assert.equal(project.gated, undefined);
  assert.equal(project.small, undefined);

  const invalid = await client.raw("PUT", `/v1/work/organizations/${orgId}/branches/default/automation-rules`, {
    rules: [{ id: "bad", event: "test.x", actions: [{ id: "a", automation: "project.patch.v1" }, { id: "a", automation: "project.patch.v1" }] }]
  });
  assert.equal(invalid.statusCode, 400);
  const badCondition = await client.raw("PUT", `/v1/work/organizations/${orgId}/branches/default/automation-rules`, {
    rules: [{ id: "bad", event: "test.x", conditions: { rules: [{ field: "a", operator: "roughly", value: 1 }] }, automation: "project.patch.v1" }]
  });
  assert.equal(badCondition.statusCode, 400);
});

test("a sequence runs its first step at once and later steps from the scheduler, and stops when the work item completes", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const projectId = "project_sequence";
  await createProject(client, orgId, projectId);
  await client.request("POST", `/v1/work/organizations/${orgId}/projects/${projectId}/plans`, {
    id: "plan_sequence", title: "Sequence", source_key: "test:sequence", metadata: { hide_from_boards: true },
    root_nodes: [{
      id: "cadence", title: "Follow-up cadence", terminology_key: "work.task", actionable: true,
      external_triggers: [{ event: "communication.received", transition: "completed" }],
      sequence: { steps: [
        { id: "first", actions: [patch("p1", { step_one: "ran" })] },
        { id: "second", wait: { minutes: 0.0001 }, actions: [patch("p2", { step_two: "ran" })] },
        { id: "third", wait: { days: 3 }, actions: [patch("p3", { step_three: "ran" })] }
      ] }
    }]
  });
  assert.equal((await readProject(client, orgId, projectId)).step_one, "ran");
  const { runWorkSchedulerTick } = await import("../work/scheduler.js");
  await new Promise((resolve) => setTimeout(resolve, 25));
  await runWorkSchedulerTick();
  let project = await readProject(client, orgId, projectId);
  assert.equal(project.step_two, "ran");
  assert.equal(project.step_three, undefined, "the three-day step has not fired");
  // The reply completes the work item; its remaining timer is no longer a candidate.
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "communication.received", project_id: projectId, payload: {} });
  const { timerCandidateNodes } = await import("../work/storage.js");
  assert.equal((await timerCandidateNodes()).filter((candidate) => candidate.plan_id === "plan_sequence").length, 0);
});

test("saving a template stores one spelling per event and rejects malformed conditions", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const definition = pipelineDefinition("contracts_save", { contact: {
    automation_bindings: { "work.node.completed": [patch("raw", { a: 1 })], onCompleted: [patch("hook", { b: 1 })], "payment.received": [patch("pay", { c: 1 })] }
  } });
  const saved = await client.request("PUT", `/v1/scopes/organizations/${orgId}/branches/default/templates/contracts_save`, definition);
  const contact = saved.template.definition.work_plan.root_nodes[0].children[0].children[0];
  assert.deepEqual(Object.keys(contact.automation_bindings).sort(), ["onCompleted", "payment.received"]);
  assert.deepEqual(contact.automation_bindings.onCompleted.map((binding: any) => binding.id), ["hook", "raw"]);

  const bad = pipelineDefinition("contracts_save_bad", { contact: { automation_bindings: { onReady: [patch("x", {}, { conditions: { rules: [{ field: "project.total", operator: "bigger", value: 1 }] } })] } } });
  const response = await client.raw("PUT", `/v1/scopes/organizations/${orgId}/branches/default/templates/contracts_save_bad`, bad);
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).error, "scope_template_conditions");
});

test("a dry run reports what would happen and changes nothing", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const projectId = "project_dry_run";
  await createProject(client, orgId, projectId, { total_cents: 2000000 });
  await putProjectContacts(client, orgId, projectId, [{ name: "Lead", phone: "+15555550100", email: "lead@example.test", primary: true }]);
  const definition = pipelineDefinition("contracts_dry", { contact: {
    sequence: { steps: [
      { id: "text", explainer: "We text new leads right away.", actions: [{ automation: "communications.sendSms.v1", input: { to: "{{project.customer_phone}}", text: "Hi from {{organization.name}}" } }] },
      { id: "nudge", wait: { days: 2 }, conditions: { rules: [{ field: "project.total_cents", operator: "greater_than", value: 1000000 }] },
        actions: [{ automation: "communications.sendEmail.v1", input: { to: "{{project.customer_email}}", text: "missing subject" } }, patch("flag", { nudged: "yes" })] }
    ] }
  } });
  const rules = [{ id: "reply_rule", title: "Reply rule", event: "communication.received", actions: [
    { id: "note", automation: "project.patch.v1", input: { values: { replied: "yes" } } },
    { id: "never", automation: "project.patch.v1", input: { values: { never: "yes" } }, conditions: { "project.replied": "no" } }
  ] }];
  const plansBefore = (await client.request("GET", `/v1/work/organizations/${orgId}/projects/${projectId}/plans`)).plans || [];
  const { result } = await client.request("POST", `/v1/scopes/organizations/${orgId}/branches/default/automation-dry-run`, {
    definition, rules, project_id: projectId,
    steps: [{ advance: { days: 2 } }, { event: "communication.received", payload: { channel: "sms" } }, { advance: { days: 30 } }]
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const actionsOf = (step: any) => step.events.flatMap((event: any) => event.actions);
  const start = actionsOf(result.steps[0]);
  const text = start.find((action: any) => action.automation === "communications.sendSms.v1");
  assert.equal(text.would_run, true);
  assert.equal(text.input.to, "+15555550100", "inputs are interpolated from the real project");
  assert.equal(text.label, "We text new leads right away.");

  const nudge = actionsOf(result.steps[1]);
  const email = nudge.find((action: any) => action.automation === "communications.sendEmail.v1");
  assert.equal(email.would_run, true);
  assert.equal(email.conditions.matched, true);
  assert.ok(email.input_issues.some((issue: string) => issue.includes("subject")), "missing required input is reported");
  assert.equal(nudge.find((action: any) => action.id === "sequence_nudge_flag").would_run, true);

  const reply = result.steps[2].events[0];
  assert.deepEqual(reply.transitions.map((transition: any) => [transition.work_item.id, transition.to, transition.applied]), [["contact", "completed", true]]);
  assert.equal(reply.actions.find((action: any) => action.id === "org_rule:reply_rule:note").would_run, true);
  assert.equal(reply.actions.find((action: any) => action.id === "org_rule:reply_rule:never").reason, "conditions_not_met");
  // Completing the contact step unlocks the next stage, whose onReady action is reported too.
  assert.ok(actionsOf(result.steps[2]).some((action: any) => action.id === "mark_won" && action.would_run));
  assert.equal(result.final.work_items.find((item: any) => item.id === "contact").status, "completed");
  assert.equal(result.final.project_changes.stage_marker, "won");
  // Nothing more fires once the work item is done.
  assert.equal(actionsOf(result.steps[3]).length, 0);

  // Nothing was saved or sent.
  const project = await readProject(client, orgId, projectId);
  assert.equal(project.replied, undefined);
  assert.equal(project.nudged, undefined);
  const plans = await client.request("GET", `/v1/work/organizations/${orgId}/projects/${projectId}/plans`);
  assert.equal((plans.plans || []).length, plansBefore.length, "no scope instance was created");
  const { listMessageRecords } = await import("../messaging/communications_storage.js");
  assert.equal((await listMessageRecords(orgId, { project_id: projectId })).length, 0);

  const invalid = await client.request("POST", `/v1/scopes/organizations/${orgId}/branches/default/automation-dry-run`, {
    definition: pipelineDefinition("contracts_dry_bad", { contact: { automation_bindings: { onReady: [{ id: "x", automation: "does.not.exist.v1", input: {} }] } } }), steps: []
  });
  assert.equal(invalid.result.ok, false);
  assert.ok(invalid.result.errors[0].includes("does.not.exist.v1"));
});

test("template edits reach running instances only when pushed, and a push keeps progress", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const templateUrl = `/v1/scopes/organizations/${orgId}/branches/default/templates/contracts_push`;
  const first = await client.request("PUT", templateUrl, pipelineDefinition("contracts_push", { contact: {
    external_triggers: [{ event: "test.contacted", transition: "completed" }],
    automation_bindings: { onCompleted: [patch("on_contact", { contacted_by: "v1" })] }
  }, extraTasks: [{ id: "old_step", title: "Old step", terminology_key: "work.task", actionable: true }] }));
  const { instantiateScopeTemplateWorkPlan } = await import("../scopes/service.js");
  const { listNodeRecords } = await import("../work/storage.js");
  for (const projectId of ["project_push_a", "project_push_b"]) {
    await createProject(client, orgId, projectId);
    await instantiateScopeTemplateWorkPlan(orgId, { project_id: projectId, branch_id: "default", template: first.template });
  }
  const second = await client.request("PUT", templateUrl, { ...pipelineDefinition("contracts_push", { contact: {
    title: "Reach the lead",
    external_triggers: [{ event: "test.contacted", transition: "completed" }],
    automation_bindings: { onCompleted: [patch("on_contact", { contacted_by: "v2" })] }
  }, extraTasks: [{ id: "qualify", title: "Qualify", terminology_key: "work.task", actionable: true, automation_bindings: { onReady: [patch("qualify_ready", { qualify: "ready" })] } }] }), expected_version: first.template.version });
  assert.equal(second.instances, undefined, "a plain save does not touch running instances");

  // Unpushed: the running instance still behaves as version 1.
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "test.contacted", project_id: "project_push_a", payload: {} });
  assert.equal((await readProject(client, orgId, "project_push_a")).contacted_by, "v1");

  const preview = await client.request("GET", `${templateUrl}/instances`);
  assert.equal(preview.needing_update, 2);
  const previewB = preview.instances.find((instance: any) => instance.project_id === "project_push_b");
  assert.deepEqual(previewB.changes.added.map((node: any) => node.id), ["qualify"]);
  assert.deepEqual(previewB.changes.removed.map((node: any) => [node.id, node.action]), [["old_step", "kept"]]);
  assert.ok(previewB.changes.updated.some((node: any) => node.id === "contact" && node.changed.includes("automations") && node.changed.includes("title")));
  assert.equal((await readProject(client, orgId, "project_push_b")).qualify, undefined, "a preview changes nothing");

  const applied = await client.request("POST", `${templateUrl}/instances/update`, { project_ids: ["project_push_b"], removed_work: "skip" });
  assert.equal(applied.updated, 1);
  const nodes = await listNodeRecords(orgId, { project_id: "project_push_b" });
  const byId = Object.fromEntries(nodes.map((node) => [node.template_node_id, node]));
  assert.equal(byId.contact.title, "Reach the lead");
  assert.equal(byId.contact.status, "ready", "existing work keeps its status");
  assert.equal(byId.qualify.status, "ready", "new work becomes ready through the normal rules");
  assert.equal(byId.old_step.status, "skipped");
  assert.equal((await readProject(client, orgId, "project_push_b")).qualify, "ready", "the new work item's automation ran");
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "test.contacted", project_id: "project_push_b", payload: {} });
  assert.equal((await readProject(client, orgId, "project_push_b")).contacted_by, "v2");

  const after = await client.request("GET", `${templateUrl}/instances`);
  assert.equal(after.instances.find((instance: any) => instance.project_id === "project_push_b").up_to_date, true);
  assert.equal(after.needing_update, 1, "the other project was left alone");

  // Saving with apply_to_instances pushes in the same request.
  const third = await client.request("PUT", templateUrl, { ...second.template.definition, description: "v3", expected_version: second.template.version, apply_to_instances: "open" });
  assert.equal(third.template.definition.apply_to_instances, undefined);
  assert.ok(third.instances.updated >= 1);
});

test("a push reaches a copied organization's instances, whose work rows carry new ids, without rewriting their dependencies", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const templateUrl = `/v1/scopes/organizations/${orgId}/branches/default/templates/contracts_copied`;
  const first = await client.request("PUT", templateUrl, pipelineDefinition("contracts_copied"));
  const { instantiateScopeTemplateWorkPlan } = await import("../scopes/service.js");
  const { listNodeRecords, listDependenciesForNode, getWorkDatabase } = await import("../work/storage.js");
  const projectId = "project_copied_push";
  await createProject(client, orgId, projectId);
  const plan = await instantiateScopeTemplateWorkPlan(orgId, { project_id: projectId, branch_id: "default", template: first.template }) as any;
  // An organization copy gives every plan and work row a new id (platform/org-copy), so a row's id is no longer the
  // one computed from its plan and template node. Moving the rows to a plan with another id does the same here.
  const db = getWorkDatabase();
  const oldPlanId = String(plan.id || plan.plan?.id);
  const row = await db.prepare("SELECT * FROM work_plans WHERE organization_id = ? AND id = ?").get(orgId, oldPlanId) as Record<string, string | number | null>;
  const copiedPlanId = `${oldPlanId}_copied`;
  const columns = Object.keys(row);
  await db.prepare(`INSERT INTO work_plans (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...columns.map((column) => column === "id" ? copiedPlanId : column === "source_key" ? `${row.source_key}:copied` : row[column] ?? null));
  await db.prepare("UPDATE work_nodes SET plan_id = ? WHERE plan_id = ?").run(copiedPlanId, oldPlanId);
  await db.prepare("DELETE FROM work_plans WHERE id = ?").run(oldPlanId);
  await db.prepare("UPDATE work_plans SET source_key = ? WHERE id = ?").run(row.source_key ?? null, copiedPlanId);
  const before = Object.fromEntries((await listNodeRecords(orgId, { plan_id: copiedPlanId })).map((node) => [node.template_node_id, node])) as Record<string, any>;
  const dependencyIds = async (nodeId: string) => (await listDependenciesForNode(nodeId)).map((dependency: any) => dependency.depends_on_node_id);
  assert.deepEqual(await dependencyIds(before.won_stage.id), [before.lead_stage.id]);

  // Version 2: the same stages, one more task in the first and a third stage after Won.
  const definition = pipelineDefinition("contracts_copied", { extraTasks: [{ id: "qualify", title: "Qualify", terminology_key: "work.task", actionable: true }] }) as any;
  definition.work_plan.root_nodes[0].children.push({ id: "install_stage", title: "Install", terminology_key: "work.stage", completion_mode: "all_children", depends_on: ["won_stage"],
    children: [{ id: "install", title: "Install", terminology_key: "work.task", actionable: true }] });
  await client.request("PUT", templateUrl, { ...definition, expected_version: first.template.version });
  const preview = await client.request("GET", `${templateUrl}/instances`);
  const changes = preview.instances.find((instance: any) => instance.project_id === projectId).changes;
  assert.deepEqual(changes.updated.filter((node: any) => node.changed.includes("dependencies")), [], "unchanged dependencies are not a change");
  assert.deepEqual(changes.added.map((node: any) => node.id).sort(), ["install", "install_stage", "qualify"]);

  const applied = await client.request("POST", `${templateUrl}/instances/update`, {});
  assert.equal(applied.updated, 1);
  const after = Object.fromEntries((await listNodeRecords(orgId, { plan_id: copiedPlanId })).map((node) => [node.template_node_id, node])) as Record<string, any>;
  assert.equal(after.won_stage.id, before.won_stage.id);
  assert.deepEqual(await dependencyIds(after.won_stage.id), [before.lead_stage.id], "existing dependencies are left as they were");
  assert.deepEqual(await dependencyIds(after.install_stage.id), [before.won_stage.id], "a new stage depends on the row that exists");
  assert.equal(after.qualify.parent_id, before.lead_stage.id, "a new task sits under its stage's row");
  assert.equal(after.install.parent_id, after.install_stage.id);
});

test("action inputs resolve list positions in templates", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const projectId = "project_list_index";
  await createProject(client, orgId, projectId);
  await putProjectContacts(client, orgId, projectId, [{ name: "Jane", phone: "+15555550111" }, { name: "Sam", phone: "+15555550112" }]);
  await client.request("PUT", `/v1/work/organizations/${orgId}/branches/default/automation-rules`, {
    rules: [{ id: "copy_contact", event: "test.copy_contact", actions: [
      { id: "copy", automation: "project.patch.v1", input: { values: { first_phone: "{{project.contacts.0.phone}}", second_name: "{{project.contacts.1.name}}", missing: "[{{project.contacts.5.phone}}]" } } }
    ] }]
  });
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "test.copy_contact", project_id: projectId, payload: {} });
  const project = await readProject(client, orgId, projectId);
  assert.equal(project.first_phone, "+15555550111");
  assert.equal(project.second_name, "Sam");
  assert.equal(project.missing, "[]");
});

test("a proposal signed through Documents advances the sales pipeline like any signed proposal", async () => {
  const { matchesWorkEvent } = await import("../work/engine.js");
  assert.equal(matchesWorkEvent("proposal.signed", { type: "document.signed", payload: { document_source: "proposals" } }), true);
  assert.equal(matchesWorkEvent("proposal.signed", { type: "document.signed", payload: { document_type: "proposal" } }), true);
  assert.equal(matchesWorkEvent("proposal.signed", { type: "document.signed", payload: { document_type: "contract", document_tags: ["proposal"] } }), true);
  assert.equal(matchesWorkEvent("proposal.signed", { type: "document.signed", payload: { document_type: "change_order", document_tags: ["change"] } }), false);
  assert.equal(matchesWorkEvent("proposal.signed", { type: "document.sent", payload: { document_type: "proposal" } }), false);

  const client = createSessionClient();
  const { orgId } = await register(client);
  const projectId = "project_documents_signature";
  await createProject(client, orgId, projectId);
  const { listNodeRecords } = await import("../work/storage.js");
  const step = async () => (await listNodeRecords(orgId, { project_id: projectId })).find((node) => node.template_node_id === "sign_sales_proposal");
  assert.ok(await step(), "the project starts the sales scope it named");
  assert.notEqual((await step())!.status, "completed");
  // A change order is not a proposal: the pipeline does not move.
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "document.signed", project_id: projectId, payload: { document_id: "doc_change", document_type: "automation_contract_test", document_tags: ["change"] } });
  assert.notEqual((await step())!.status, "completed");
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "document.signed", project_id: projectId, payload: { document_id: "doc_proposal", document_type: "automation_contract_test", document_tags: ["proposal"] } });
  assert.equal((await step())!.status, "completed");
});

// CRM settings › Automations (public/libraries/apps/crm/automations.js) writes through the template
// route with the shapes its own model builds; this loads that model so the test saves what the screen saves.
const moveCadence = (stage: string, late = false) => ({
  id: `cadence_${stage}`, title: `Cadence ${stage}`, terminology_key: "work.task", metadata: { background: true },
  sequence: { steps: [
    { id: "first", actions: [patch("p1", { [`${stage}_first`]: "ran" })] },
    { id: "second", wait: { minutes: 0.0001 }, actions: [patch("p2", { [`${stage}_second`]: "ran" })] },
    ...(late ? [{ id: "third", wait: { days: 3 }, actions: [patch("p3", { [`${stage}_third`]: "ran" })] }] : [])
  ] }
});
const moveStage = (id: string, dependsOn: string[], late = false) => ({
  id: `${id}_stage`, title: `Stage ${id}`, terminology_key: "work.stage", completion_mode: "all_children", ...(dependsOn.length ? { depends_on: dependsOn } : {}),
  automation_bindings: { onStarted: [patch("entered", { [`${id}_entered`]: "yes" })] },
  children: [{ id: `${id}_task`, title: `Work ${id}`, terminology_key: "work.task", actionable: true }, moveCadence(id, late)]
});

test("a stage set by hand starts as the pipeline reaching it does: its automations run, the stage left stops, a stage passed over sends nothing", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const projectId = "project_manual_move";
  await createProject(client, orgId, projectId);
  const stage = moveStage;
  const { saveWorkConfiguration } = await import("../work/config.js");
  // No wait here, so each move is seen at once; the wait has its own test below.
  await saveWorkConfiguration(orgId, "default", { data: { stage_moves: { settle_seconds: 0 } } });
  await client.request("POST", `/v1/work/organizations/${orgId}/projects/${projectId}/plans`, {
    id: "plan_manual_move", title: "Manual move", source_key: "test:manual_move",
    root_nodes: [{ id: "phase", title: "Sales", terminology_key: "work.phase", completion_mode: "all_children",
      children: [stage("a", [], true), stage("b", ["a_stage"]), stage("c", ["b_stage"])] }]
  });
  const { setManualPlanStage } = await import("../work/service.js");
  const { listNodeRecords, timerCandidateNodes, listAutomationRuns, readPlanRecord } = await import("../work/storage.js");
  const { runWorkSchedulerTick } = await import("../work/scheduler.js");
  const { listProjectChanges } = await import("../history/storage.js");
  const nodes = async () => Object.fromEntries((await listNodeRecords(orgId, { plan_id: "plan_manual_move" })).map((node) => [node.template_node_id, node])) as Record<string, any>;
  const runs = async () => (await listAutomationRuns(orgId, { project_id: projectId })).length;
  const tick = async () => { await new Promise((resolve) => setTimeout(resolve, 25)); await runWorkSchedulerTick(); };
  const move = (stageId: string) => setManualPlanStage(orgId, "plan_manual_move", stageId, { actor_user_id: userId });
  assert.equal((await readProject(client, orgId, projectId)).a_first, "ran");

  // Forward, past a stage: the target starts, and its sequence counts from the move.
  const before = Date.now();
  const forward = await move("c_stage");
  assert.equal(forward.stage.stage_id, "c_stage");
  assert.equal(forward.stage.manual_override, false, "the pipeline itself is in the stage; nothing is only shown");
  assert.equal((asObjectOf((await readPlanRecord(orgId, "plan_manual_move"))?.metadata).manual_stage_override as any)?.stage_id, undefined);
  let byId = await nodes();
  assert.deepEqual(["a_stage", "a_task", "cadence_a", "b_stage", "b_task", "c_stage", "c_task"].map((id) => byId[id].status), ["skipped", "skipped", "skipped", "skipped", "skipped", "active", "ready"]);
  assert.ok(Date.parse(byId.c_stage.started_at) >= before - 1000, "the stage starts at the time of the move");
  assert.ok(["ready", "active"].includes(byId.cadence_c.status));
  let project = await readProject(client, orgId, projectId);
  assert.equal(project.c_entered, "yes", "the stage's own start automation ran");
  assert.equal(project.c_first, "ran", "the stage's sequence started");
  // The stage left: its timers are no longer candidates. The stage passed over: never ready, so nothing of its runs.
  assert.deepEqual((await timerCandidateNodes()).filter((candidate) => candidate.plan_id === "plan_manual_move" && (candidate.ready_at || candidate.started_at)).map((candidate) => candidate.template_node_id), ["cadence_c"]);
  assert.equal(byId.cadence_b.ready_at || "", "", "the stage passed over never became ready, so its timers have no start");
  await tick();
  project = await readProject(client, orgId, projectId);
  assert.equal(project.c_second, "ran", "later steps come from the scheduler, as always");
  assert.equal(project.a_second, undefined, "the stage left sends nothing more");
  assert.deepEqual([project.b_entered, project.b_first, project.b_second], [undefined, undefined, undefined], "a stage passed over sends nothing");
  const history = await listProjectChanges(orgId, { project_id: projectId, domain: "scope" });
  assert.ok(history.some((change: any) => change.op === "stage_moved" && /Stage c/.test(change.summary)), "the move is in project history");

  // The same move again changes nothing and sends nothing.
  const sent = await runs();
  await move("c_stage");
  await tick();
  assert.equal(await runs(), sent);

  // Back: the stage reopens with the work the move closed and later stages wait again. Its cadence runs again,
  // without repeating what it sent inside the no-repeat window.
  const back = await move("a_stage");
  assert.equal(back.stage.stage_id, "a_stage");
  byId = await nodes();
  assert.deepEqual(["a_stage", "a_task", "cadence_a", "b_stage", "c_stage", "cadence_c"].map((id) => byId[id].status), ["active", "ready", "ready", "blocked", "blocked", "blocked"]);
  await tick();
  // And forward again: the stage starts again and repeats nothing.
  await move("c_stage");
  await tick();
  byId = await nodes();
  assert.deepEqual(["c_stage", "cadence_c"].map((id) => byId[id].status), ["active", "ready"]);
  const all = await listAutomationRuns(orgId, { project_id: projectId });
  const sequenceRuns = all.filter((run: any) => String(run.binding_id || "").startsWith("sequence_"));
  assert.equal(new Set(sequenceRuns.map((run: any) => `${run.node_id}:${run.binding_id}`)).size, sequenceRuns.length, "no sequence step ran twice for a work item");
  assert.equal((await readProject(client, orgId, projectId)).a_third, undefined);

  // With the setting off a move is only shown: nothing starts and nothing is skipped.
  await saveWorkConfiguration(orgId, "default", { data: { stage_moves: { start_automations: false } } });
  await createProject(client, orgId, "project_manual_shown");
  await client.request("POST", `/v1/work/organizations/${orgId}/projects/project_manual_shown/plans`, {
    id: "plan_manual_shown", title: "Manual shown", source_key: "test:manual_shown",
    root_nodes: [{ id: "phase", title: "Sales", terminology_key: "work.phase", completion_mode: "all_children", children: [stage("a", []), stage("b", ["a_stage"])] }]
  });
  const shown = await setManualPlanStage(orgId, "plan_manual_shown", "b_stage", { actor_user_id: userId });
  assert.equal(shown.stage.manual_override, true);
  const shownNodes = Object.fromEntries((await listNodeRecords(orgId, { plan_id: "plan_manual_shown" })).map((node) => [node.template_node_id, node])) as Record<string, any>;
  assert.deepEqual([shownNodes.a_stage.status, shownNodes.b_stage.status], ["active", "blocked"]);
  assert.equal((await readProject(client, orgId, "project_manual_shown")).b_first, undefined);
});

test("a manual move starts its stage after a wait, once, and a stage re-entered does not repeat what it sent", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const projectId = "project_move_wait";
  await createProject(client, orgId, projectId);
  const { saveWorkConfiguration, readWorkConfiguration } = await import("../work/config.js");
  assert.deepEqual((await readWorkConfiguration(orgId, "default")).stage_moves, { start_automations: true, settle_seconds: 60, no_repeat_hours: 24 }, "the defaults");
  await saveWorkConfiguration(orgId, "default", { data: { stage_moves: { settle_seconds: 0.3 } } });
  await client.request("POST", `/v1/work/organizations/${orgId}/projects/${projectId}/plans`, {
    id: "plan_move_wait", title: "Move wait", source_key: "test:move_wait",
    root_nodes: [{ id: "phase", title: "Sales", terminology_key: "work.phase", completion_mode: "all_children",
      children: [moveStage("a", []), moveStage("b", ["a_stage"]), moveStage("c", ["b_stage"])] }]
  });
  const { setManualPlanStage } = await import("../work/service.js");
  const { listNodeRecords, listAutomationRuns, readPlanRecord } = await import("../work/storage.js");
  const { runWorkSchedulerTick } = await import("../work/scheduler.js");
  const nodes = async () => Object.fromEntries((await listNodeRecords(orgId, { plan_id: "plan_move_wait" })).map((node) => [node.template_node_id, node])) as Record<string, any>;
  const move = (stageId: string) => setManualPlanStage(orgId, "plan_move_wait", stageId, { actor_user_id: userId });
  const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 450)); await runWorkSchedulerTick(); await new Promise((resolve) => setTimeout(resolve, 40)); await runWorkSchedulerTick(); };
  // How many times a cadence's step ran for this project.
  const sent = async (stage: string, step: string) => {
    const nodeId = (await nodes())[`cadence_${stage}`].id;
    return (await listAutomationRuns(orgId, { project_id: projectId })).filter((run: any) => run.node_id === nodeId && String(run.binding_id).startsWith(`sequence_${step}_`) && run.status === "succeeded").length;
  };
  const { listEventRecords } = await import("../work/storage.js");
  const stageIds = Object.fromEntries(Object.entries(await nodes()).map(([key, node]) => [key, node.id])) as Record<string, string>;
  const started = async (stage: string) => (await listEventRecords(orgId, { node_id: stageIds[`${stage}_stage`] }))
    .filter((event: any) => event.type === "work.node.started").length;

  // Moved in and out before the wait ends: shown at once, and nothing of the stage ever runs.
  const shown = await move("b_stage");
  assert.equal(shown.stage.stage_id, "b_stage");
  assert.equal(shown.stage.manual_override, true);
  assert.ok(Date.parse(shown.stage.starts_at) > Date.now(), "the start is pending, not done");
  await runWorkSchedulerTick();
  assert.equal((await nodes()).b_stage.status, "blocked", "nothing starts during the wait, the first step included");
  assert.equal((await readProject(client, orgId, projectId)).b_first, undefined);
  await move("a_stage");
  await settle();
  let byId = await nodes();
  assert.deepEqual([byId.a_stage.status, byId.b_stage.status], ["active", "blocked"]);
  assert.equal((await readProject(client, orgId, projectId)).b_first, undefined, "a move undone inside the wait starts nothing");
  assert.equal(await sent("b", "first"), 0);

  // In, out and back in inside the wait: one pending start, so the stage starts once.
  await move("b_stage");
  await move("a_stage");
  await move("b_stage");
  assert.equal(await sent("b", "first"), 0);
  await settle();
  byId = await nodes();
  assert.deepEqual([byId.a_stage.status, byId.b_stage.status], ["skipped", "active"]);
  assert.equal(await sent("b", "first"), 1);
  assert.equal(await sent("b", "second"), 1);
  assert.equal(await started("b"), 1);
  assert.equal(Object.keys((((await readPlanRecord(orgId, "plan_move_wait"))?.metadata as any) || {}).manual_stage_override || {}).length, 0, "the pipeline is in the stage; nothing is only shown");

  // Two people move the same project at the same moment: one start.
  await Promise.all([move("c_stage"), move("c_stage")]);
  await settle();
  assert.equal((await nodes()).c_stage.status, "active");
  assert.equal(await started("c"), 1);
  assert.equal(await sent("c", "first"), 1);

  // Back into a stage it was in recently: the stage and its cadence run again, and repeat nothing they sent.
  await move("b_stage");
  await settle();
  byId = await nodes();
  assert.deepEqual([byId.b_stage.status, byId.cadence_b.status, byId.c_stage.status], ["active", "ready", "blocked"]);
  assert.equal(await started("b"), 2, "the stage did start again");
  assert.equal(await sent("b", "first"), 1, "sent inside the no-repeat window: not sent again");
  assert.equal(await sent("b", "second"), 1);

  // After the no-repeat window, re-entering sends again.
  await saveWorkConfiguration(orgId, "default", { data: { stage_moves: { no_repeat_hours: 0.000001 } } });
  await move("c_stage");
  await settle();
  await move("b_stage");
  await settle();
  assert.equal(await sent("b", "first"), 2);
  assert.equal(await sent("b", "second"), 2);
});

const asObjectOf = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;

async function crmAutomationsModel() {
  const scope = globalThis as any;
  scope.window ||= scope;
  scope.document ||= { currentScript: null };
  await import("../../libraries/apps/crm/automations.js" as string);
  return scope.window.FirstMateCrmAutomations.model;
}

test("an automation made in the CRM is a cadence beside its stage: saved through the template route, new leads only unless pushed", async () => {
  const model = await crmAutomationsModel();
  const client = createSessionClient();
  const { orgId } = await register(client);
  const templateUrl = `/v1/scopes/organizations/${orgId}/branches/default/templates/contracts_crm_auto`;
  const first = await client.request("PUT", templateUrl, pipelineDefinition("contracts_crm_auto", { contact: { external_triggers: [{ event: "test.contacted", transition: "completed" }] } }));
  const { instantiateScopeTemplateWorkPlan } = await import("../scopes/service.js");
  const { listNodeRecords } = await import("../work/storage.js");
  const { runWorkSchedulerTick } = await import("../work/scheduler.js");
  await createProject(client, orgId, "project_crm_auto_a");
  await instantiateScopeTemplateWorkPlan(orgId, { project_id: "project_crm_auto_a", branch_id: "default", template: first.template });

  // The cadence the editor builds: a to-do at once, another after a wait, stopped by a reply.
  const form = {
    id: "followup", title: "Lead follow-up", enabled: true, all_stages: false, stop_on_reply: true,
    steps: [
      { id: "", wait: { value: 0, unit: "days" }, conditions: null, actions: [{ type: "todo", title: "Say hello" }], saved: [] },
      { id: "", wait: { value: 0.0001, unit: "minutes" }, conditions: null, actions: [{ type: "todo", title: "Check in" }], saved: [] },
      { id: "", wait: { value: 3, unit: "days" }, conditions: null, actions: [{ type: "email", subject: "Still interested?", text: "Hello" }], saved: [] }
    ]
  };
  const definition = model.withAutomation(first.template.definition, form, "lead_stage");
  const stage = model.stagesOf(definition).find((node: any) => node.id === "lead_stage");
  const node = stage.children.find((child: any) => model.isCrmAutomation(child));
  assert.equal(node.id, "auto_lead_stage_followup");
  assert.equal(node.metadata.background, true);
  assert.equal(node.actionable, false);
  assert.deepEqual(node.external_triggers, [{ id: "stop_on_reply", event: "communication.received", transition: "completed" }]);
  assert.deepEqual(node.sequence.steps.map((step: any) => [step.id, step.wait, step.actions[0].automation]), [
    ["s1", undefined, "work.createTodo.v1"], ["s2", { minutes: 0.0001 }, "work.createTodo.v1"], ["s3", { days: 3 }, "communications.sendEmail.v1"]
  ]);
  assert.equal(node.sequence.steps[2].actions[0].input.to, "{{project.contacts.0.email}}");
  assert.deepEqual(model.readAutomation(node).steps.map((step: any) => step.actions[0].type), ["todo", "todo", "email"], "the saved work item reads back as the form");
  assert.match(model.describeAutomation(model.readAutomation(node), "stage").join(" | "), /enters the stage: add the to-do “Say hello”.*then after 3 days: email the customer “Still interested\?”.*Stops when the customer replies/);

  // A plain save: the lead already in the stage is untouched; a new one gets the cadence.
  const second = await client.request("PUT", templateUrl, { ...definition, expected_version: first.template.version });
  assert.equal(second.instances, undefined);
  assert.equal(second.template.definition.work_plan.root_nodes[0].children[0].children.at(-1).sequence.steps.length, 3, "the template keeps the authored sequence");
  assert.ok(!(await listNodeRecords(orgId, { project_id: "project_crm_auto_a" })).some((item) => item.template_node_id === node.id));
  await createProject(client, orgId, "project_crm_auto_b");
  await instantiateScopeTemplateWorkPlan(orgId, { project_id: "project_crm_auto_b", branch_id: "default", template: second.template });
  await new Promise((resolve) => setTimeout(resolve, 25));
  await runWorkSchedulerTick();
  const todosOf = async (projectId: string) => (await listNodeRecords(orgId, {})).filter((item) => (item.metadata as any)?.automation === "work.createTodo.v1" && item.project_id === projectId).map((item) => item.title).sort();
  assert.deepEqual(await todosOf("project_crm_auto_b"), ["Check in", "Say hello"]);
  assert.deepEqual(await todosOf("project_crm_auto_a"), []);
  const nodeB = (await listNodeRecords(orgId, { project_id: "project_crm_auto_b" })).find((item) => item.template_node_id === node.id)!;
  assert.equal(nodeB.status, "ready");

  // The push is the person's choice on save: the lead already there starts the cadence now.
  const renamed = model.withAutomation(second.template.definition, { ...model.readAutomation(node), title: "Lead follow-up cadence" }, "lead_stage");
  const third = await client.request("PUT", templateUrl, { ...renamed, expected_version: second.template.version, apply_to_instances: "open" });
  assert.ok(third.instances.updated >= 1);
  await new Promise((resolve) => setTimeout(resolve, 25));
  await runWorkSchedulerTick();
  assert.deepEqual(await todosOf("project_crm_auto_a"), ["Check in", "Say hello"]);

  // A reply ends the cadence and nothing else; finishing the stage's own work moves the lead on.
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "communication.received", project_id: "project_crm_auto_a", payload: {} });
  let nodes = Object.fromEntries((await listNodeRecords(orgId, { project_id: "project_crm_auto_a" })).map((item) => [item.template_node_id, item]));
  assert.equal(nodes[node.id].status, "completed");
  assert.equal(nodes.lead_stage.status, "active");
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "test.contacted", project_id: "project_crm_auto_b", payload: {} });
  nodes = Object.fromEntries((await listNodeRecords(orgId, { project_id: "project_crm_auto_b" })).map((item) => [item.template_node_id, item]));
  assert.equal(nodes.lead_stage.status, "completed", "the cadence does not hold its stage open");
  assert.equal(nodes[node.id].status, "skipped");
  assert.equal((nodes[node.id].metadata as any).history.at(-1).reason, "parent_finished");
  assert.equal(nodes.won_stage.status, "active");

  // All stages: the same automation on every stage; deleting it removes every copy.
  const everywhere = model.withAutomation(third.template.definition, { ...form, id: "nudge", title: "Nudge", all_stages: true, stop_on_reply: false, steps: [form.steps[0]] }, "");
  const view = model.pipelineView(everywhere, null);
  assert.deepEqual(view.all.map((entry: any) => [entry.form.id, entry.stage_ids, entry.missing]), [["nudge", ["lead_stage", "won_stage"], []]]);
  assert.deepEqual(view.stages.map((entry: any) => entry.own.map((item: any) => item.id)), [["followup"], []]);
  const fourth = await client.request("PUT", templateUrl, { ...everywhere, expected_version: third.template.version });
  const removed = model.withoutAutomation(fourth.template.definition, "nudge");
  assert.equal(model.pipelineView(removed, null).all.length, 0);
  await client.request("PUT", templateUrl, { ...removed, expected_version: fourth.template.version });

  // A stale version is refused, so two people cannot overwrite each other.
  const stale = await client.raw("PUT", templateUrl, { ...removed, expected_version: first.template.version });
  assert.equal(stale.statusCode, 409);

  // New leads: an automation made here is an organization rule on lead.received, saved through the rules route.
  const rulesUrl = `/v1/work/organizations/${orgId}/branches/default/automation-rules`;
  const current = await client.request("GET", rulesUrl);
  const rule = model.buildLeadRule({ id: "hello", title: "Greet new leads", enabled: true, steps: [{ conditions: null, actions: [{ type: "todo", title: "Greet {{project.title}}" }], saved: [] }] }, null);
  assert.equal(rule.id, "crm_new_lead_hello");
  assert.equal(rule.event, "lead.received");
  const saved = await client.request("PUT", rulesUrl, { expected_revision: current.revision, rules: [...current.rules, rule] });
  const listed = model.leadRules(saved.rules, null);
  assert.ok(listed.some((entry: any) => entry.id === "crm_new_lead_hello" && entry.kind === "own" && /add the to-do/.test(entry.what)));
  assert.ok(listed.some((entry: any) => entry.kind === "default"), "the platform's new-lead defaults are listed too");
  assert.ok(saved.rules.filter((entry: any) => entry.library_default).every((entry: any) => current.rules.some((before: any) => before.id === entry.id)), "saving did not freeze or drop a default");
  const { receiveLead } = await import("../leads/receive.js");
  const { drainWorkEvents } = await import("../work/engine.js");
  await receiveLead(orgId, { project_id: "project_crm_auto_lead", title: "Walk-in", source: { kind: "walk_in" }, contacts: [{ name: "Lee Park", phone: "555-070-2200" }] });
  await drainWorkEvents();
  const greeted = (await todosOf("project_crm_auto_lead")).filter((title) => String(title).startsWith("Greet "));
  assert.equal(greeted.length, 1, "the new-lead automation ran once for the lead");
});
