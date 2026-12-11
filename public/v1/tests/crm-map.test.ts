import assert from "node:assert/strict";
import test from "node:test";
import { buildCrmMap, stageColumns, type MapInput } from "../crm/map.js";
import type { AutomationEntry } from "../automations/inventory.js";
import { viewDefinitionSchema } from "../crm/views.js";

// The CRM overview's pipeline map (docs/architecture/crm-overview.md): columns as the engine readies stages,
// counts over the view's rows, automation counts per stage and automatic edges from the inventory's moves.

const stage = (id: string, depends_on?: string[], extra: Record<string, unknown> = {}) => ({ id, title: id.replace(/_/g, " "), terminology_key: "work.stage", ...(depends_on ? { depends_on } : {}), children: [{ id: `${id}_task`, terminology_key: "work.task" }], ...extra });
const template = (id: string, stages: unknown[]) => ({ id, name: id, definition: { work_plan: { root_nodes: [{ id: "phase", terminology_key: "work.phase", children: stages }] } } });
const entry = (ref: string, group: Partial<AutomationEntry["group"]>, extra: Partial<AutomationEntry> = {}): AutomationEntry => ({
  ref, source: "scope_trigger", source_key: ref, title: `T ${ref}`, description: "", explainer: "", description_source: "", missing: [],
  words: { when: "", then: [], only_if: "", summary: `S ${ref}` }, trigger: { kind: "event", event: "x", label: "" }, actions: [],
  group: { id: "", kind: "pipeline", label: "", ...group } as AutomationEntry["group"], topic: "pipeline", origin: "unknown", enabled: true, active: true, inactive_reason: "",
  edit: { where: "project_scopes" }, revision: 1, ...extra
});
const base = (over: Partial<MapInput>): MapInput => ({
  collection: "opportunities", result: { rows: [], fields: [], labels: {} }, rows: [], definition: { group_by: "", filter: {} },
  templates: [], salesTemplateIds: [], entries: [], automationsVisible: true, ...over
});

test("columns follow depends_on the way the engine readies stages", () => {
  const { column } = stageColumns([stage("a"), stage("b", ["a"]), stage("c", ["a"]), stage("d", ["b", "c"]), stage("e")]);
  assert.deepEqual(["a", "b", "c", "d", "e"].map(column), [0, 1, 1, 2, 0]);
});

test("a scope pipeline counts the view's rows and draws order and automatic edges", () => {
  const sale = template("sale", [stage("new", undefined), stage("visit", ["new"]), stage("close", ["visit"])]);
  const rows = [
    { id: "p1", scope_template_id: "sale", stage_id: "sale:new", value_cents: 100, days_in_stage: 2, state: "open" },
    { id: "p2", scope_template_id: "sale", stage_id: "sale:new", value_cents: 300, days_in_stage: 4, state: "open" },
    { id: "p3", scope_template_id: "sale", stage_id: "sale:close", value_cents: 50, days_in_stage: null, state: "open" },
    { id: "p4", scope_template_id: "", stage_id: "", state: "new_lead" }
  ];
  const entries = [
    entry("A-1", { id: "pipeline:sale", stage_id: "new" }, { moves: [{ from_stage_id: "new", to: { kind: "next_stage", template_id: "sale", label: "Moves to visit" } }] }),
    entry("A-2", { id: "pipeline:sale", stage_id: "new" }, { topic: "messages" }),
    entry("A-3", { id: "pipeline:sale", stage_id: "close" }, { moves: [{ from_stage_id: "close", to: { kind: "won", label: "Won" } }] }),
    entry("A-4", { id: "new_leads", kind: "new_leads" }),
    entry("A-5", { id: "pipeline:other", stage_id: "new" })
  ];
  const map = buildCrmMap(base({ rows, templates: [sale], entries }));
  assert.equal(map.pipelines.length, 1);
  const [pipeline] = map.pipelines;
  assert.equal(pipeline!.id, "pipeline:sale");
  assert.deepEqual(pipeline!.stages.map(s => [s.id, s.column, s.count, s.value_cents, s.avg_days_in_stage]), [["sale:new", 0, 2, 400, 3], ["sale:visit", 1, 0, 0, null], ["sale:close", 2, 1, 50, null]]);
  assert.deepEqual(pipeline!.stages[0]!.automations, { total: 2, by_topic: { pipeline: 1, messages: 1 } });
  assert.deepEqual(pipeline!.stages[1]!.depends_on, ["sale:new"]);
  assert.deepEqual(pipeline!.edges.filter(e => e.kind === "order").map(e => `${e.from}>${e.to}`), ["sale:new>sale:visit", "sale:visit>sale:close"]);
  const automatic = pipeline!.edges.filter(e => e.kind === "automatic");
  assert.deepEqual(automatic.map(e => [e.from, e.to, e.refs, e.label]), [["sale:new", "sale:visit", ["A-1"], "T A-1"]]);
  assert.deepEqual(pipeline!.exits.map(e => [e.from, e.to.kind, e.refs]), [["sale:close", "won", ["A-3"]]]);
  assert.deepEqual(pipeline!.entry, { count: 1, automations: 1, label: "New leads" });

  // Without the inventory, counts stay and refs do not.
  const hidden = buildCrmMap(base({ rows, templates: [sale], entries, automationsVisible: false }));
  assert.equal(hidden.automations_visible, false);
  assert.deepEqual(hidden.pipelines[0]!.edges.find(e => e.kind === "automatic")!.refs, []);
  assert.equal(hidden.pipelines[0]!.stages[0]!.automations.total, 2);
});

test("which pipelines: the filter's, else the rows', else the sales pipelines", () => {
  const a = template("a", [stage("s1")]), b = template("b", [stage("s1")]), c = template("c", [stage("s1")]);
  const rows = [{ id: "p", scope_template_id: "b", stage_id: "b:s1" }];
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows })).pipelines.map(p => p.template_id), ["b"]);
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows: [], salesTemplateIds: ["c", "a"] })).pipelines.map(p => p.template_id), ["a", "c"]);
  const filter = { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["c"] }] };
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows: [], definition: { group_by: "stage_id", filter } })).pipelines.map(p => p.template_id), ["c"]);
});

test("a contacts view grouped by a select field is a field pipeline; contact rules setting the field are its transitions", () => {
  const field = { key: "cf.partner_stage", label: "Partner stage", type: "select" as const, options: [{ value: "new", label: "New partner" }, { value: "introduced", label: "Introduced" }, { value: "referring", label: "Referring" }] };
  const rows = [{ id: "c1", "cf.partner_stage": "new" }, { id: "c2", "cf.partner_stage": "introduced" }, { id: "c3" }];
  const contactRules = [
    { id: "contact_rule_tagged", conditions: { match: "all", rules: [{ field: "payload.tag", operator: "equals", value: "Referral partner" }] } },
    { id: "contact_rule_followup", conditions: { match: "all", rules: [{ field: "contact.cf.partner_stage", operator: "equals", value: "introduced" }] } }
  ];
  const pinned = (conditions: unknown, key: string) => JSON.stringify(conditions).includes(`contact.cf.${key}`) && JSON.stringify(conditions).includes("introduced") ? "introduced" : "";
  const entries = [
    entry("A-T", { id: "contacts", kind: "contacts" }, { source: "org_rule", edit: { where: "contact_automations", rule_id: "contact_rule_tagged" }, moves: [{ to: { kind: "field", field_key: "partner_stage", value: "new", label: "Sets" } }] }),
    entry("A-F", { id: "contacts", kind: "contacts" }, { source: "org_rule", topic: "messages", edit: { where: "contact_automations", rule_id: "contact_rule_followup" }, moves: [{ from_stage_id: "introduced", to: { kind: "field", field_key: "partner_stage", value: "referring", label: "Sets" } }] })
  ];
  const map = buildCrmMap(base({ collection: "contacts", result: { rows, fields: [field], labels: {} }, rows, definition: { group_by: "cf.partner_stage", filter: {} }, entries, contactRules, pinnedFieldValue: pinned }));
  const [pipeline] = map.pipelines;
  assert.equal(pipeline!.id, "field:contacts:cf.partner_stage");
  assert.equal(pipeline!.kind, "field");
  assert.deepEqual(pipeline!.stages.map(s => [s.id, s.column, s.count, s.automations.total]), [["new", 0, 1, 0], ["introduced", 1, 1, 1], ["referring", 2, 0, 0]]);
  assert.deepEqual(pipeline!.edges.filter(e => e.kind === "automatic").map(e => [e.from, e.to, e.refs]), [["", "new", ["A-T"]], ["introduced", "referring", ["A-F"]]]);
  assert.deepEqual(pipeline!.entry, { count: 1, automations: 1, label: "Not set" });
  // Not grouped by a select field: no pipeline.
  assert.equal(buildCrmMap(base({ collection: "contacts", result: { rows, fields: [field], labels: {} }, rows, definition: { group_by: "", filter: {} } })).pipelines.length, 0);
});

test("views accept the overview layout and its widgets; old views parse unchanged", () => {
  const old = viewDefinitionSchema.parse({ layout: "board", group_by: "stage_id" });
  assert.equal(old.layout, "board");
  assert.deepEqual(old.overview, { widgets: [] });
  const view = viewDefinitionSchema.parse({ layout: "overview", overview: { widgets: [{ id: "w1", kind: "pipeline", style: "flowchart", span: "full" }, { id: "w2", kind: "summary", span: "half", options: { stats: ["count"] } }] } });
  assert.equal(view.overview.widgets[1]!.style, "");
  assert.throws(() => viewDefinitionSchema.parse({ overview: { widgets: [{ id: "w1", kind: "chart" }] } }));
  assert.throws(() => viewDefinitionSchema.parse({ overview: { widgets: [{ id: "w1", kind: "list" }, { id: "w1", kind: "summary" }] } }));
  assert.throws(() => viewDefinitionSchema.parse({ overview: { widgets: Array.from({ length: 13 }, (_, i) => ({ id: `w${i}`, kind: "list" })) } }));
  assert.throws(() => viewDefinitionSchema.parse({ overview: { widgets: [], extra: 1 } }));
});
