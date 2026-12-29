import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The automations inventory (docs/architecture/automations-app.md): every source found, refs stable and unique, words
// for an undescribed entry, describe writes only the text fields through each store's own writer, access.
// node --experimental-sqlite --import tsx --test --test-force-exit tests/automations-inventory.test.ts

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({
      method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) }
    });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session"), csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) { cookie = [sessionCookie || "", csrfCookie || ""].filter(Boolean).join("; "); csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf); }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-automations-inventory-"));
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
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Automations Inventory Test Co", organization_id: `org_autoinv_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id, { "apps.assistant": true });
  return { orgId: data.organization.id as string, userId: data.user?.id as string, suffix };
}

const sms = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, automation: "communications.sendSms.v1", input: { to: "{{project.contacts.0.phone}}", text }, ...extra });

/** A pipeline with every kind of scope automation, in the shapes the CRM editor and the template editor write. */
function pipeline() {
  const followUp = (stageId: string) => ({
    id: `auto_${stageId}_quote_follow`, title: "Quote follow-up", terminology_key: "work.task", actionable: false, show_in_todo_list: false,
    metadata: { background: true, crm_automation: { id: "quote_follow", all_stages: true } },
    external_triggers: [{ id: "stop_on_reply", event: "communication.received", transition: "completed" }],
    sequence: { enabled: true, steps: [
      { id: "s1", actions: [sms("a1", "Thanks for your interest!")] },
      { id: "s2", wait: { days: 2 }, actions: [{ id: "a2", automation: "communications.sendEmail.v1", input: { to: "{{project.contacts.0.email}}", subject: "Your quote" } }] }
    ] }
  });
  return {
    id: "inv_pipeline", name: "Inventory Sales", category_ids: ["sales"],
    work_plan: {
      title: "Inventory Sales",
      automation_bindings: { onStarted: [{ id: "welcome_note", automation: "notification.create.v1", input: { title: "New sale started" } }] },
      root_nodes: [{
        id: "pipeline", title: "Pipeline", terminology_key: "work.phase",
        children: [
          {
            id: "appointment", title: "Appointment", terminology_key: "work.stage",
            automation_bindings: { onReady: [sms("b_1", "See you soon", { title: "Confirm the visit", description: "Texts the customer when the visit is booked." })] },
            external_triggers: [{ id: "booked", event: "project.event_scheduled", transition: "completed", conditions: { match: "all", rules: [{ field: "payload.kind", operator: "equals", value: "sales" }] } }],
            timers: [{ id: "nudge", anchor: "ready", offset_minutes: 1440 }],
            children: [
              followUp("appointment"),
              { id: "checkin", title: "Check in", terminology_key: "work.task", actionable: false,
                sequence: { steps: [{ id: "c1", wait: { hours: 4 }, actions: [{ id: "t1", automation: "work.createTodo.v1", input: { title: "Call the customer" } }] }] } }
            ]
          },
          { id: "quote", title: "Quote", terminology_key: "work.stage", children: [followUp("quote")],
            // The shapes real templates use: a signed document by template, a visit by kind, a message with placeholders.
            external_triggers: [{ id: "estimate_signed", event: "document.signed", transition: "completed", conditions: { "payload.template_id": "tpl_kitchen_estimate" } }],
            automation_bindings: { "project.event_scheduled": [{ id: "visit_todo", automation: "work.createTodo.v1", input: { title: "Call {{project.contacts.0.first_name}} before you arrive" },
              conditions: { match: "all", rules: [{ field: "payload.event_kind", operator: "equals", value: "project_work" }, { field: "payload.parent_event_id", operator: "is_missing" }] } }],
              onReady: [{ id: "relay", automation: "notification.create.v1", input: { title: "{{event.payload.notice.title}}" }, conditions: { match: "all", rules: [{ field: "payload.notice.notify", operator: "not_equals", value: "false" }, { field: "payload.notice.target_role_ids", operator: "is_missing" }] } }] } }
        ]
      }]
    }
  };
}

test("the inventory finds every source, assigns stable unique refs, words every entry and describes through the owning writer", async () => {
  const owner = createSessionClient();
  const { orgId, userId, suffix } = await register(owner);
  const base = `/v1/automations/organizations/${orgId}/inventory`;

  // ── The fixture: one of every source ──
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  await saveScopeTemplate(orgId, "default", pipeline() as any, { publicationAuthorId: userId });
  const { readAutomationRules, saveAutomationRules } = await import("../work/rules.js");
  const rules = await readAutomationRules(orgId, "default");
  await saveAutomationRules(orgId, "default", { expected_revision: rules.revision, rules: [
    ...rules.rules,
    { id: "monday_report", enabled: true, schedule: { cron: "0 8 * * 1" }, automation: "notification.create.v1", input: { title: "Weekly pipeline" } },
    { id: "deposit_thanks", enabled: true, event: "payment.received", conditions: { "payload.payment_kind": "deposit" }, actions: [sms("thanks", "Thanks for your deposit")] },
    { id: "crm_new_lead_welcome", enabled: true, title: "Welcome new leads", event: "lead.received", actions: [sms("text_1", "Hi! We got your request.")] }
  ] }, { authorUserId: userId });
  const { saveContactRules } = await import("../crm/contact-rules.js");
  await saveContactRules(orgId, { rules: [{ id: "birthday", title: "Happy birthday", trigger: { kind: "date", date_field: "birthday", offset_days: 0, time: "09:00" }, actions: [{ kind: "text", text: "Happy birthday!" }] }] }, userId);
  const { saveRouting } = await import("../crm/routing.js");
  await saveRouting(orgId, { routing: { enabled: true, method: "rotation", user_ids: [userId] } }, userId);
  await owner.request("PUT", `/v1/flows/organizations/${orgId}/flows/inv_call`, { definition: {
    schema_version: 2, name: "Inventory call", kind: "call", start: "a", steps: [{ id: "a", title: "Hello", blocks: [{ id: "t", kind: "say", text: "Hi" }], next: null }],
    outcomes: [{ id: "booked", label: "Booked", effects: [{ automation: "work.createTodo.v1", input: { title: "Send the quote" } }] }, { id: "no_answer", label: "No answer" }]
  } });
  const integrations = await import("../integrations/storage.js");
  await integrations.save(orgId, "automation", "automation_inv", { title: "Push signed jobs", description: "", enabled: true, events: ["proposal.signed"], conditions: {}, settings: {},
    source: "return { outputs: {} }", bindings: {}, connections: ["conn_abc123"], author: userId, version: "v1", updatedAt: new Date().toISOString() }, 0);

  // ── Every source ──
  const first = await owner.request("GET", base);
  const entries = first.entries as any[];
  const bySource = first.counts.by_source as Record<string, number>;
  console.log(`automations inventory fixture counts: ${JSON.stringify(bySource)} (total ${first.counts.total})`);
  for (const source of ["scope_binding", "scope_trigger", "scope_timer", "scope_sequence", "org_rule", "intake_routing", "flow_effect", "connection"]) {
    assert.ok(bySource[source]! > 0, `found ${source}`);
  }
  assert.equal(first.errors, undefined, "every source read");
  const mine = entries.filter((entry) => entry.edit.template_id === "inv_pipeline");
  const key = (suffixKey: string) => `scope:inv_pipeline:${suffixKey}`;
  const find = (sourceKey: string) => entries.find((entry) => entry.source_key === sourceKey);

  // The CRM automation on every stage is one entry; the compiled machinery is inside it, not its own entry.
  const crm = find(key("crm_automation:quote_follow"));
  assert.ok(crm, "the all-stages CRM automation is one entry");
  assert.equal(mine.filter((entry) => entry.source === "scope_sequence").length, 2, "the all-stages automation once, the stage's own sequence once");
  assert.equal(crm.title, "Quote follow-up", "a CRM automation is named by its work item");
  assert.equal(crm.edit.where, "crm_automation");
  assert.equal(crm.origin, "crm");
  assert.ok(!entries.some((entry) => /sequence_/.test(entry.source_key) || /timer:sequence:/.test(entry.source_key)), "compiled machinery is not an entry");
  assert.ok(!mine.some((entry) => entry.source === "scope_trigger" && /stop_on_reply/.test(entry.source_key)), "stop-on-reply belongs to its sequence");
  assert.match(crm.words.summary, /stops when the customer replies/);
  assert.equal(crm.words.then.length, 2);
  assert.match(crm.words.then[1], /^After 2 days, email the customer “Your quote”/);
  const crmDetail = (await owner.request("GET", `${base}/${crm.ref}`)).entry;
  assert.ok(crmDetail.raw.compiled.timers.length === 1 && crmDetail.raw.compiled.automation_bindings.onTimer.length === 1, "the compiled timers and bindings show in the sequence's detail");
  assert.deepEqual(crmDetail.location.stage_ids, ["appointment", "quote"]);

  // A described binding, and words for everything.
  const binding = find(key("node:appointment:binding:onReady:b_1"));
  assert.equal(binding.title, "Confirm the visit");
  assert.deepEqual(binding.missing, []);
  assert.equal(binding.words.when, "When a lead enters “Appointment”");
  assert.equal(binding.group.stage_id, "appointment");
  assert.equal(binding.topic, "messages");
  const undescribed = find(key("node:appointment:trigger:booked"));
  assert.deepEqual(undescribed.missing, ["title", "description"], "an entry nobody described says so");
  assert.equal(undescribed.words.when, "When an appointment is scheduled");
  assert.equal(undescribed.words.only_if, "the kind is sales");
  assert.match(undescribed.words.summary, /^When an appointment is scheduled, if the kind is sales: mark “Appointment” completed\.$/);
  const timer = find(key("node:appointment:timer:nudge"));
  assert.equal(timer.words.when, "1 day after “Appointment” becomes ready");
  assert.ok(entries.every((entry) => entry.words.when && entry.words.summary), "every entry has words");
  const monday = find("rule:default:monday_report");
  assert.equal(monday.words.when, "Every Monday at 08:00");
  assert.equal(monday.group.kind, "organization");
  const deposit = find("rule:default:deposit_thanks");
  assert.equal(deposit.words.only_if, "the payment is a deposit");

  // Words never show machinery: placeholders are said, ids are names, conditions are sentences.
  const signed = find(key("node:quote:trigger:estimate_signed"));
  assert.equal(signed.words.only_if, "the document is “Kitchen Remodel Estimate”", "a document template by its name");
  const said = (pattern: RegExp) => entries.find((entry) => pattern.test(entry.words.summary))?.words.summary || "";
  assert.match(said(/if the payment is the final/), /if the payment is the final payment: /, "payment kinds read as words");
  assert.match(said(/Hi! We got your request/), /request\.”$/, "no full stop after one that ends the quote");
  const visit = find(key("node:quote:binding:project.event_scheduled:visit_todo"));
  assert.equal(visit.words.only_if, "it is a work visit and it is not part of another visit");
  assert.equal(visit.words.then[0], "Create the to-do “Call [the customer's first name] before you arrive”");
  const relay = find(key("node:quote:binding:onReady:relay"));
  assert.equal(relay.words.then[0], "Notify the team with the notice's title");
  assert.equal(relay.words.only_if, "the lead source has not turned its notices off and the lead source names no roles of its own to tell");
  const notifyDefault = find("rule:default:platform_notify_new_lead");
  if (notifyDefault) assert.equal(notifyDefault.words.then[0], "Notify the team with the notice's title");
  if (process.env.SHOW_WORDS) for (const entry of entries) if (entry.words.only_if || /\[|“/.test(entry.words.then.join(" "))) console.log("WORDS", entry.words.summary);
  for (const entry of entries) {
    const said = [entry.words.when, ...entry.words.then, entry.words.only_if, entry.words.summary].join(" ");
    assert.ok(!/\{\{|\}\}|payload\.|event\.payload|_ids?/.test(said), `${entry.source_key} says machinery: ${said}`);
  }
  assert.equal(find("rule:default:contact_rule_birthday").group.kind, "contacts");
  assert.equal(find("rule:default:contact_rule_birthday").edit.where, "contact_automations");
  assert.equal(find("rule:default:crm_routing_assign").edit.where, "lead_routing");
  assert.equal(find("rule:default:crm_new_lead_welcome").group.kind, "new_leads");
  assert.ok(entries.some((entry) => entry.source === "org_rule" && entry.origin === "platform_default"), "platform defaults are listed");
  assert.equal(find("intake:default:rule:missed_calls_unscoped").words.then[0], "Let it arrive as a new lead with no pipeline");
  const outcome = find("flow:inv_call:outcome:booked");
  assert.equal(outcome.words.when, "When the flow “Inventory call” ends with “Booked”");
  assert.ok(!find("flow:inv_call:outcome:no_answer"), "an outcome without effects is not an automation");
  const connection = find("connection:automation_inv");
  assert.equal(connection.title, "Push signed jobs");
  assert.deepEqual(connection.missing, ["description"]);

  // ── Refs: A- and four base32 characters, unique, stable across reads, from the source key alone ──
  const refs = entries.map((entry) => entry.ref);
  assert.equal(new Set(refs).size, refs.length, "refs are unique");
  assert.ok(refs.every((ref) => /^A-[A-Z2-7]{4,}$/.test(ref)), "refs are A- and base32");
  const { assignRefs, refHash } = await import("../automations/inventory.js");
  assert.equal(binding.ref, `A-${refHash(binding.source_key).slice(0, binding.ref.length - 2)}`);
  const again = await owner.request("GET", base);
  assert.deepEqual(again.entries.map((entry: any) => entry.ref), refs, "the same refs on every read");
  // Two keys sharing a prefix both get longer refs; the rest stay at four.
  let a = "", b = "";
  const seen = new Map<string, string>();
  for (let i = 0; !a; i += 1) { const k = `collide:${i}`, h = refHash(k).slice(0, 4); if (seen.has(h)) { a = seen.get(h)!; b = k; } else seen.set(h, k); }
  const [refA, refB, refC] = assignRefs([a, b, "other:key"]);
  assert.ok(refA!.length > 6 && refB!.length > 6 && refA !== refB, "colliding refs get longer");
  assert.equal(refC!.length, 6, "others keep four characters");

  // Templates › Messages reads the texts and emails themselves, values said in words; every other read has none.
  assert.ok(entries.every((entry) => entry.actions.every((action: any) => !action.message)));
  const sending = (await owner.request("GET", `${base}?messages=1`)).entries as any[];
  assert.ok(sending.length && sending.length < entries.length && sending.every((entry) => entry.actions.some((action: any) => action.message)), "only what sends one");
  const messages = sending.flatMap((entry) => entry.actions.map((action: any) => action.message).filter(Boolean));
  assert.ok(messages.some((message) => message.channel === "email" && message.subject === "Your quote") && messages.some((message) => message.channel === "sms" && message.text));
  assert.doesNotMatch(JSON.stringify(messages), /\{\{/);

  // Filters and detail.
  const missing = await owner.request("GET", `${base}?missing=description&group=pipeline`);
  assert.ok(missing.entries.length && missing.entries.every((entry: any) => entry.missing.includes("description") && entry.group.kind === "pipeline"));
  const detail = (await owner.request("GET", `${base}/${binding.ref.toLowerCase()}`)).entry;
  assert.equal(detail.raw.id, "b_1");
  assert.equal(detail.catalog.actions[0].handler_file, "public/v1/work/automations/builtins.ts");
  assert.ok(detail.catalog.actions[0].input_schema, "the action's input schema");
  assert.equal(detail.location.template_id, "inv_pipeline");
  assert.equal(detail.catalog.event.name, "work.node.ready");
  assert.equal((await owner.raw("GET", `${base}/A-2222222`)).statusCode, 404);

  // ── Describe: only the words change, through each owner ──
  const { readScopeTemplate } = await import("../scopes/storage.js");
  const before = await readScopeTemplate(orgId, "default", "inv_pipeline");
  const stale = await owner.raw("PATCH", `${base}/${undescribed.ref}`, { title: "Booked", expected_revision: undescribed.revision - 1 });
  assert.equal(stale.statusCode, 409, "an old revision is a conflict");
  assert.equal((await owner.raw("PATCH", `${base}/${undescribed.ref}`, { automation: "x", expected_revision: undescribed.revision })).statusCode, 400, "nothing but the words");
  const described = (await owner.request("PATCH", `${base}/${undescribed.ref}`, { title: "Booked moves the lead on", description: "When a sales visit is booked the Appointment stage is done.", expected_revision: undescribed.revision })).entry;
  assert.equal(described.ref, undescribed.ref, "describing keeps the ref");
  assert.deepEqual(described.missing, []);
  const afterTemplate = await readScopeTemplate(orgId, "default", "inv_pipeline");
  assert.equal(afterTemplate.version, Number(before.version) + 1, "a new template version");
  const strip = (definition: any) => JSON.parse(JSON.stringify(definition, (k, v) => k === "title" && v === "Booked moves the lead on" || k === "description" && typeof v === "string" && v.startsWith("When a sales visit") ? undefined : v));
  const { metadata: _m1, ...beforeRest } = before.definition as any;
  const { metadata: _m2, ...afterRest } = afterTemplate.definition as any;
  assert.deepEqual(strip(afterRest), strip(beforeRest), "nothing else in the template changed");
  assert.equal((afterTemplate.definition as any).metadata.publication_author_id, (before.definition as any).metadata.publication_author_id, "code still runs as its publisher");

  // The all-stages CRM automation: every stage's copy, and the editor's name.
  await owner.request("PATCH", `${base}/${crm.ref}`, { title: "Quote follow-ups", description: "Texts at once, emails two days later, stops on reply.", expected_revision: afterTemplate.version });
  const crmTemplate = (await readScopeTemplate(orgId, "default", "inv_pipeline")).definition as any;
  const stages = crmTemplate.work_plan.root_nodes[0].children;
  for (const stage of stages) {
    const node = stage.children.find((child: any) => child.metadata?.crm_automation?.id === "quote_follow");
    assert.equal(node.sequence.description, "Texts at once, emails two days later, stops on reply.");
    assert.equal(node.title, "Quote follow-ups");
  }

  // An organization rule, keeping who its code runs as.
  const rulesBefore = await readAutomationRules(orgId, "default");
  await owner.request("PATCH", `${base}/${monday.ref}`, { description: "Every Monday morning the team gets the pipeline summary.", expected_revision: monday.revision });
  const rulesAfter = await readAutomationRules(orgId, "default");
  assert.equal(rulesAfter.revision, rulesBefore.revision + 1);
  const savedRule = rulesAfter.rules.find((rule) => rule.id === "monday_report")!;
  assert.equal(savedRule.description, "Every Monday morning the team gets the pipeline summary.");
  assert.deepEqual({ ...savedRule, description: undefined }, { ...rulesBefore.rules.find((rule) => rule.id === "monday_report"), description: undefined }, "only the description changed");

  // A contact automation through its settings (the generated rule follows), routing through its settings.
  const contact = (await owner.request("GET", `${base}?source=org_rule&text=birthday`)).entries[0];
  await owner.request("PATCH", `${base}/${contact.ref}`, { description: "Texts each contact on their birthday.", expected_revision: contact.revision });
  const { readContactRules } = await import("../crm/contact-rules.js");
  assert.equal((await readContactRules(orgId)).rules[0]!.description, "Texts each contact on their birthday.");
  assert.equal((await readAutomationRules(orgId, "default")).rules.find((rule) => rule.id === "contact_rule_birthday")!.description, "Texts each contact on their birthday.");
  const routingEntry = (await owner.request("GET", base)).entries.find((entry: any) => entry.source_key === "rule:default:crm_routing_assign");
  await owner.request("PATCH", `${base}/${routingEntry.ref}`, { description: "Gives each new lead to the next person in turn.", expected_revision: routingEntry.revision });
  assert.equal((await readAutomationRules(orgId, "default")).rules.find((rule) => rule.id === "crm_routing_assign")!.description, "Gives each new lead to the next person in turn.");

  // Intake routing, a flow outcome (a new published version) and a connection automation.
  const intake = (await owner.request("GET", base)).entries.find((entry: any) => entry.source_key === "intake:default:default");
  await owner.request("PATCH", `${base}/${intake.ref}`, { title: "Leads arrive as new leads", expected_revision: intake.revision });
  const { readIntakeRouting } = await import("../scopes/router.js");
  assert.equal((await readIntakeRouting(orgId, "default") as any).default_title, "Leads arrive as new leads");
  await owner.request("PATCH", `${base}/${outcome.ref}`, { description: "A booked call becomes a to-do to send the quote.", expected_revision: outcome.revision });
  const flow = (await owner.request("GET", `/v1/flows/organizations/${orgId}/flows/inv_call`)).flow;
  assert.equal(flow.published_version, 2, "the flow's new version plays");
  assert.equal(flow.definition.outcomes[0].description, "A booked call becomes a to-do to send the quote.");
  assert.deepEqual(flow.definition.outcomes[0].effects, [{ automation: "work.createTodo.v1", input: { title: "Send the quote" }, explainer: "" }], "its effects are unchanged");
  await owner.request("PATCH", `${base}/${connection.ref}`, { description: "Sends signed jobs to the other system.", expected_revision: connection.revision });
  const storedConnection = await integrations.read(orgId, "automation", "automation_inv");
  assert.equal(storedConnection!.description, "Sends signed jobs to the other system.");
  assert.equal(storedConnection!.source, "return { outputs: {} }");

  // Clearing a field.
  const cleared = (await owner.request("PATCH", `${base}/${binding.ref}`, { title: "", expected_revision: (await owner.request("GET", `${base}/${binding.ref}`)).entry.revision })).entry;
  assert.deepEqual(cleared.missing, ["title"]);

  // The switch: a binding and a rule turn off through their writers (`revision` is accepted too); a trigger has none.
  const bindingNow = (await owner.request("GET", `${base}/${binding.ref}`)).entry;
  const off = (await owner.request("PATCH", `${base}/${binding.ref}`, { enabled: false, revision: bindingNow.revision })).entry;
  assert.equal(off.enabled, false);
  const offBinding = ((await readScopeTemplate(orgId, "default", "inv_pipeline")).definition as any).work_plan.root_nodes[0].children[0].automation_bindings.onReady[0];
  assert.equal(offBinding.enabled, false);
  assert.equal(offBinding.automation, "communications.sendSms.v1", "only the switch changed");
  const mondayNow = (await owner.request("GET", `${base}/${monday.ref}`)).entry;
  await owner.request("PATCH", `${base}/${monday.ref}`, { enabled: false, revision: mondayNow.revision });
  assert.equal((await readAutomationRules(orgId, "default")).rules.find((rule) => rule.id === "monday_report")!.enabled, false);
  const triggerNow = (await owner.request("GET", `${base}/${undescribed.ref}`)).entry;
  assert.equal((await owner.raw("PATCH", `${base}/${undescribed.ref}`, { enabled: false, revision: triggerNow.revision })).statusCode, 400, "a trigger has no switch");
  assert.equal((await owner.raw("PATCH", `${base}/${binding.ref}`, { enabled: "no", revision: off.revision })).statusCode, 400);

  // The app's conversation: one per person and pipeline.
  const thread = (await owner.request("POST", `/v1/automations/organizations/${orgId}/conversation`, { branch_id: "default" })).thread;
  assert.equal(thread.subject_id, "automations:all");
  assert.equal((await owner.request("POST", `/v1/automations/organizations/${orgId}/conversation`, {})).thread.id, thread.id, "the same conversation again");
  assert.equal((await owner.request("POST", `/v1/automations/organizations/${orgId}/conversation`, { template_id: "inv_pipeline" })).thread.subject_id, "automations:inv_pipeline");
  const { automationsConversationContext } = await import("../automations/assistant.js");
  assert.match(await automationsConversationContext({ orgId, userId, permissions: { "*": true } } as any, "automations:inv_pipeline"), /selected_refs/);

  // ── Access ──
  const anonymous = createSessionClient();
  assert.equal((await anonymous.raw("GET", base)).statusCode, 401, "signed out");
  const email = `viewer-${suffix}@example.test`, password = "correct horse battery staple";
  await owner.request("POST", `/v1/platform/organizations/${orgId}/users`, { data: { email, password, name: "Vera Viewer", status: "active", role: "viewer", send_invite: false } });
  const viewer = createSessionClient();
  await viewer.request("POST", "/v1/platform/auth/login", { email, password, organization_id: orgId });
  assert.equal((await viewer.raw("GET", base)).statusCode, 403, "listing needs company settings");
  assert.equal((await viewer.raw("GET", `${base}/${binding.ref}`)).statusCode, 403, "reading needs company settings");
  assert.equal((await viewer.raw("PATCH", `${base}/${binding.ref}`, { title: "x", expected_revision: 1 })).statusCode, 403, "describing needs company settings");
  assert.equal((await viewer.raw("POST", `/v1/automations/organizations/${orgId}/conversation`, {})).statusCode, 403, "the conversation needs company settings");
  const other = createSessionClient();
  await register(other);
  assert.equal((await other.raw("GET", base)).statusCode, 403, "another organization's session");
  const { declaredRouteAccess } = await import("../platform/security/route-access.js");
  for (const [method, url] of [["GET", "/inventory"], ["GET", "/inventory/:ref"], ["PATCH", "/inventory/:ref"], ["POST", "/conversation"]] as const) {
    assert.equal(declaredRouteAccess(method, `/v1/automations/organizations/:orgId${url}`), "customer_or_staff", `${method} ${url} is declared`);
  }

  // ── The agent tools ──
  const { automationsTools } = await import("../automations/assistant.js");
  assert.deepEqual(automationsTools.map((tool) => tool.name), ["automations_list", "automations_get", "automations_describe"]);
  assert.ok(automationsTools.every((tool) => tool.permission === "manage_company_settings"));
  const run: any = { orgId, branchId: "default", userId, ctx: null, settings: {}, scratch: {}, changeLog: [], renders: [] };
  const listed = await automationsTools[0]!.execute(run, { missing: "description" }, "k1") as any;
  assert.ok(listed.entries.length > 0 && listed.entries.every((entry: any) => entry.missing.includes("description")));
  const got = await automationsTools[1]!.execute(run, { ref: binding.ref }, "k2") as any;
  assert.equal(got.entry.raw.id, "b_1");
  const refused = await automationsTools[2]!.execute(run, { ref: binding.ref, title: "x", revision: got.entry.revision }, "k3") as any;
  assert.ok(refused.ok === false || refused.error || refused.errors, "describing from a run with no signed-in person is refused");
});

test("the inventory leaves out what the organization does not run, falls back to the explainer and counts groups and stages", async () => {
  const owner = createSessionClient();
  const { orgId, userId } = await register(owner);
  const base = `/v1/automations/organizations/${orgId}/inventory`;
  const { saveScopeTemplate, patchScopeFlags, readScopeFlagState } = await import("../scopes/storage.js");
  await saveScopeTemplate(orgId, "default", pipeline() as any, { publicationAuthorId: userId });
  const { readAutomationRules, saveAutomationRules } = await import("../work/rules.js");
  const rules = await readAutomationRules(orgId, "default");
  await saveAutomationRules(orgId, "default", { expected_revision: rules.revision, rules: [
    ...rules.rules,
    { id: "explained", enabled: true, title: "Thank payers", explainer: "We text you a thank-you when your payment arrives.", event: "payment.received", actions: [sms("t", "Thank you!")] },
    { id: "described", enabled: true, title: "Thank depositors", description: "Texts a thank-you for each deposit.", explainer: "We text you when your deposit arrives.", event: "payment.received", actions: [sms("d", "Thanks!")] },
    { id: "titled_only", enabled: true, title: "Weekly nudge", schedule: { cron: "0 9 * * 1" }, automation: "notification.create.v1", input: { title: "Nudge" } }
  ] }, { authorUserId: userId });

  // ── Description: the stored description, else the explainer; missing only when neither ──
  const first = await owner.request("GET", base);
  const find = (entries: any[], key: string) => entries.find((entry) => entry.source_key === key);
  const explained = find(first.entries, "rule:default:explained");
  assert.equal(explained.description, "We text you a thank-you when your payment arrives.");
  assert.equal(explained.description_source, "explainer");
  assert.equal(explained.explainer, "We text you a thank-you when your payment arrives.", "the stored explainer is still its own field");
  assert.deepEqual(explained.missing, [], "an explainer counts as a description, a rule title as a title");
  const described = find(first.entries, "rule:default:described");
  assert.equal(described.description, "Texts a thank-you for each deposit.");
  assert.equal(described.description_source, "description");
  const titled = find(first.entries, "rule:default:titled_only");
  assert.equal(titled.description_source, "", "a rule whose explainer is only its title has no description");
  assert.deepEqual(titled.missing, ["description"]);
  const written = (await owner.request("PATCH", `${base}/${explained.ref}`, { description: "Texts each payer a thank-you.", revision: explained.revision })).entry;
  assert.equal(written.description_source, "description");
  const savedRule = (await readAutomationRules(orgId, "default")).rules.find((rule) => rule.id === "explained")!;
  assert.equal(savedRule.description, "Texts each payer a thank-you.", "a describe writes the description");
  assert.equal(savedRule.explainer, "We text you a thank-you when your payment arrives.", "and leaves the explainer");

  // ── With no kinds of work answered, every scope that is on runs ──
  const kitchenKey = (entry: any) => entry.edit?.template_id === "kitchen_remodel";
  const kitchenBefore = first.entries.filter(kitchenKey);
  assert.ok(kitchenBefore.length > 0, "the library's kitchen board has automations");
  assert.ok(first.entries.every((entry: any) => entry.active === true && entry.inactive_reason === ""));
  assert.equal(first.counts.inactive, 0);

  // ── A roofer that does re-roofs: the kitchen, siding and gutter boards are not its work ──
  const { saveCompanyProfile } = await import("../company-profile/profile.js");
  await saveCompanyProfile(orgId, { company_type: "roofing_contractor", services: ["roof_replacement"] }, userId);
  const roofer = await owner.request("GET", base);
  assert.equal(roofer.entries.filter(kitchenKey).length, 0, "kitchen remodel is left out");
  assert.ok(roofer.entries.some((entry: any) => entry.edit?.template_id === "roof_replacement"), "the re-roof board stays");
  assert.ok(roofer.entries.some((entry: any) => entry.edit?.template_id === "inv_pipeline"), "a pipeline that is no kind of work stays");
  assert.ok(roofer.counts.inactive >= kitchenBefore.length);
  const all = await owner.request("GET", `${base}?include_inactive=1`);
  const kitchen = all.entries.filter(kitchenKey);
  assert.equal(kitchen.length, kitchenBefore.length, "include_inactive returns them");
  assert.ok(kitchen.every((entry: any) => entry.active === false && entry.inactive_reason === "Kitchen remodeling is not one of the company profile's kinds of work."));
  assert.deepEqual(kitchen.map((entry: any) => entry.ref), kitchenBefore.map((entry: any) => entry.ref), "the same refs");
  assert.equal((await owner.request("GET", `${base}/${kitchen[0].ref}`)).entry.active, false, "an inactive entry still opens by ref");

  // A project scope turned off in Settings › Project Scopes.
  const flags = await readScopeFlagState(orgId, "default");
  await patchScopeFlags(orgId, { expected_revision: flags.revision, flags: { inv_pipeline: false } }, "default");
  const off = await owner.request("GET", base);
  assert.ok(!off.entries.some((entry: any) => entry.edit?.template_id === "inv_pipeline"), "a scope turned off is left out");
  const offAll = await owner.request("GET", `${base}?include_inactive=true`);
  const pipelineOff = offAll.entries.filter((entry: any) => entry.edit?.template_id === "inv_pipeline");
  assert.ok(pipelineOff.length && pipelineOff.every((entry: any) => !entry.active && entry.inactive_reason === "This project scope is turned off in Settings › Project Scopes."));
  await patchScopeFlags(orgId, { expected_revision: (await readScopeFlagState(orgId, "default")).revision, flags: { inv_pipeline: true } }, "default");

  // Archived and unpublished flows.
  const flowDefinition = (name: string) => ({ schema_version: 2, name, kind: "call", start: "a", steps: [{ id: "a", title: "Hello", blocks: [{ id: "t", kind: "say", text: "Hi" }], next: null }],
    outcomes: [{ id: "booked", label: "Booked", effects: [{ automation: "work.createTodo.v1", input: { title: "Send the quote" } }] }] });
  await owner.request("PUT", `/v1/flows/organizations/${orgId}/flows/inv_live`, { definition: flowDefinition("Live call") });
  await owner.request("PUT", `/v1/flows/organizations/${orgId}/flows/inv_old`, { definition: flowDefinition("Old call") });
  await owner.request("PUT", `/v1/flows/organizations/${orgId}/flows/inv_draft`, { definition: flowDefinition("Draft call"), publish: false });
  const flowStorage = await import("../flows/storage.js");
  await flowStorage.archiveHead(orgId, "inv_old", true);
  const flowsNow = await owner.request("GET", base);
  assert.ok(find(flowsNow.entries, "flow:inv_live:outcome:booked")?.active, "a published flow runs");
  assert.ok(!find(flowsNow.entries, "flow:inv_old:outcome:booked") && !find(flowsNow.entries, "flow:inv_draft:outcome:booked"), "archived and draft flows are left out");
  const flowsAll = await owner.request("GET", `${base}?include_inactive=1`);
  assert.equal(find(flowsAll.entries, "flow:inv_old:outcome:booked").inactive_reason, "This flow is archived.");
  assert.equal(find(flowsAll.entries, "flow:inv_draft:outcome:booked").inactive_reason, "This flow has not been published.");
  const archivedRef = find(flowsAll.entries, "flow:inv_old:outcome:booked");
  assert.equal((await owner.raw("PATCH", `${base}/${archivedRef.ref}`, { title: "x", revision: archivedRef.revision })).statusCode, 400, "an archived flow's words wait for it to be restored");
  assert.equal((await flowStorage.readHead(orgId, "inv_old"))?.archived, true, "and it stays archived");

  // ── Facets: every group with its stages, counted whatever the other filters ──
  const facetGroup = flowsNow.facets.groups.find((group: any) => group.id === "pipeline:inv_pipeline");
  assert.equal(facetGroup.kind, "pipeline");
  assert.equal(facetGroup.count, flowsNow.counts.by_group_id["pipeline:inv_pipeline"]);
  assert.deepEqual(facetGroup.stages.map((stage: any) => stage.id), ["appointment", "quote"]);
  const quoteCount = facetGroup.stages.find((stage: any) => stage.id === "quote").count;
  const quote = await owner.request("GET", `${base}?group=pipeline:inv_pipeline&stage=quote`);
  assert.equal(quote.entries.length, quoteCount, "the stage filter matches its facet count");
  assert.ok(quote.entries.every((entry: any) => entry.group.stage_id === "quote"));
  assert.deepEqual(quote.facets, flowsNow.facets, "facets ignore the other filters");
  assert.equal(Object.values(flowsNow.facets.topics as Record<string, number>).reduce((a, b) => a + b, 0), flowsNow.entries.length);

  // The agent's list takes the same switch.
  const { automationsTools } = await import("../automations/assistant.js");
  const run: any = { orgId, branchId: "default", userId, ctx: null, settings: {}, scratch: {}, changeLog: [], renders: [] };
  const hidden = await automationsTools[0]!.execute(run, { group: "pipeline:kitchen_remodel" }, "k1") as any;
  const shown = await automationsTools[0]!.execute(run, { group: "pipeline:kitchen_remodel", include_inactive: true }, "k2") as any;
  assert.equal(hidden.entries.length, 0);
  assert.equal(shown.entries.length, kitchenBefore.length);

  // Published (GP-770), so an agent may find and show the inventory's widgets; only for who may open the inventory.
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { initializePublication } = await import("../platform/publication/bootstrap.js");
  const { readPublishedData } = await import("../platform/publication/providers.js");
  const { listWidgets } = await import("../platform/widgets/catalog.js");
  initializePublication();
  const auth = await backgroundAuthContext(orgId, userId);
  const source = { provider: "automations", export: "inventory", target: { scope: "organization" as const, organizationId: orgId } };
  const published = await readPublishedData(userPublicationContext(auth, { executionKind: "agent", mode: "evaluate" }), source) as any;
  assert.deepEqual([published.value.total, published.value.on + published.value.off, published.value.on], [published.value.automations.length, published.value.total, published.value.automations.filter((entry: any) => entry.enabled).length]);
  assert.deepEqual(published.value.automations.map((entry: any) => entry.ref), (await owner.request("GET", base)).entries.map((entry: any) => entry.ref));
  assert.ok((await listWidgets(userPublicationContext(auth, { executionKind: "agent", mode: "evaluate" }))).some((widget) => widget.id === "automations.inventory"));
  const field = userPublicationContext({ ...auth, role: "member", permissions: { view_projects: true } } as any, { executionKind: "agent", mode: "evaluate" });
  const refused = await readPublishedData(field, source) as any;
  assert.equal(refused.code, "publication_permission_denied", JSON.stringify(refused).slice(0, 200));
});
