import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type { MapInput } from "../crm/map.js";
import type { AutomationEntry } from "../automations/inventory.js";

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
/** A movement rule's inventory entry: where a lead may come from, one move per stage it allows. */
const rule = (ref: string, templateId: string, to: "lost" | "cancelled", from: string[]) => entry(ref, { id: `pipeline:${templateId}` }, {
  source: "movement_rule", trigger: { kind: "rule", event: "movement", label: "" },
  moves: from.map(stageId => ({ from_stage_id: stageId, to: { kind: to, label: to === "lost" ? "Lost" : "Cancelled" } }))
});
const base = (over: Partial<MapInput>): MapInput => ({
  collection: "opportunities", result: { rows: [], fields: [], labels: {} }, rows: [], definition: { group_by: "", filter: {} },
  templates: [], salesTemplateIds: [], entries: [], automationsVisible: true, ...over
});

// Modules load after before() points storage at a temporary folder: views.ts reads the storage root when imported.
const mapModule = () => import("../crm/map.js");
let buildCrmMap: typeof import("../crm/map.js").buildCrmMap;
let stageColumns: typeof import("../crm/map.js").stageColumns;
let viewDefinitionSchema: typeof import("../crm/views.js").viewDefinitionSchema;

test("columns follow depends_on the way the engine readies stages", async () => {
  ({ buildCrmMap, stageColumns } = await mapModule());
  ({ viewDefinitionSchema } = await import("../crm/views.js"));
  const { column } = stageColumns([stage("a"), stage("b", ["a"]), stage("c", ["a"]), stage("d", ["b", "c"]), stage("e")]);
  assert.deepEqual(["a", "b", "c", "d", "e"].map(column), [0, 1, 1, 2, 0]);
});

test("a scope pipeline counts the view's rows and draws an arrow only where something moves a lead", () => {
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
  // A-1 only moves the lead on: it is the arrow (its ref is on the edge) and a row of its stage like any other.
  assert.deepEqual(pipeline!.stages[0]!.automations, { total: 2, by_topic: { pipeline: 1, messages: 1 } });
  assert.deepEqual(pipeline!.stages[0]!.automation_list.map(a => a.ref).sort(), ["A-1", "A-2"]);
  assert.deepEqual(pipeline!.stages[1]!.depends_on, ["sale:new"]);
  // No arrow for the stage order alone: visit > close has nothing that moves a lead along it.
  assert.deepEqual(pipeline!.edges.map(e => `${e.from}>${e.to}:${e.kind}`), ["sale:new>sale:visit:automatic"]);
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

test("a sales pipeline gets a Lost lane by stage; other pipelines get none", async () => {
  const { lostStage } = await import("../crm/lost.js");
  const node = (template_node_id: string, status: string, from?: string, extra: Record<string, unknown> = {}) => ({
    template_node_id, terminology_key: "work.stage", status, metadata: from ? { history: [{ from, to: "canceled" }] } : {}, ...extra
  });
  // The stage the loss canceled while active wins over one it canceled while ready; a manual stage wins over both.
  assert.equal(lostStage({}, [node("new", "completed"), node("visit", "canceled", "active"), node("close", "canceled", "blocked")]), "visit");
  assert.equal(lostStage({}, [node("new", "canceled", "ready"), node("visit", "canceled", "blocked")]), "new");
  assert.equal(lostStage({ metadata: { manual_stage_override: { stage_id: "close" } } }, [node("new", "canceled", "active")]), "close");
  // Lost after its last stage finished: the last finished stage. Nothing ran: unknown.
  assert.equal(lostStage({}, [node("new", "completed"), node("visit", "skipped")]), "visit");
  assert.equal(lostStage({}, [node("new", "canceled", "blocked")]), null);

  const sale = template("sale", [stage("new"), stage("visit", ["new"])]), other = template("other", [stage("s1")]);
  const loss = (template_id: string, stage_id: string | null, reason = "", value_cents = 100) => ({ plan_id: `p${Math.random()}`, project_id: "x", template_id, stage_id, reason, value_cents, at: "" });
  const losses = [
    loss("sale", "visit", "price"), loss("sale", "visit", "price", 300), loss("sale", "new", "not_interested"), loss("sale", null),
    loss("sale", "gone_stage", "price"), loss("other", "s1", "price")
  ];
  const entries = [
    entry("L-1", { id: "pipeline:sale", stage_id: "visit" }, { moves: [{ from_stage_id: "visit", to: { kind: "lost", label: "Lost" } }] }),
    entry("L-2", { id: "pipeline:other", stage_id: "s1" }, { moves: [{ from_stage_id: "s1", to: { kind: "lost", label: "Lost" } }] })
  ];
  const map = buildCrmMap(base({ templates: [sale, other], salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], losses, entries,
    definition: { group_by: "", filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["sale", "other"] }] } } }));
  const lane = map.pipelines.find(p => p.template_id === "sale")!.lost!;
  assert.deepEqual(lane, {
    window_days: 30, total: 5, value_cents: 700,
    by_stage: [{ stage_id: "sale:new", count: 1, value_cents: 100 }, { stage_id: "sale:visit", count: 2, value_cents: 400 }, { stage_id: null, count: 2, value_cents: 200 }],
    reasons: [{ reason: "price", label: "Price", count: 3 }, { reason: "not_interested", label: "Not interested", count: 1 }],
    refs: ["L-1"]
  });
  // The automated lost exit stays as it was.
  assert.deepEqual(map.pipelines.find(p => p.template_id === "sale")!.exits.map(e => [e.from, e.to.kind, e.refs]), [["sale:visit", "lost", ["L-1"]]]);
  // Not a sales pipeline: no lane. No losses read (a contacts map): no lane either.
  assert.equal("lost" in map.pipelines.find(p => p.template_id === "other")!, false);
  assert.equal("lost" in buildCrmMap(base({ templates: [sale], rows: [{ id: "r", scope_template_id: "sale", stage_id: "sale:new" }], salesCategoryIds: ["sale"] })).pipelines[0]!, false);
  // Refs hide with the inventory; counts stay.
  const hidden = buildCrmMap(base({ templates: [sale], salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], losses, entries, automationsVisible: false })).pipelines[0]!.lost!;
  assert.deepEqual([hidden.total, hidden.refs], [5, []]);
});

test("each stage lists its automations by phase: entering, during, leaving", () => {
  const sale = template("sale", [stage("new"), stage("signed", ["new"])]);
  const at = (ref: string, stageId: string, extra: Partial<AutomationEntry>) => entry(ref, { id: "pipeline:sale", stage_id: stageId }, extra);
  const entries = [
    at("E-timer", "new", { title: "Nudge", trigger: { kind: "timer", event: "work.node.timer", label: "" }, edit: { where: "project_scopes", node_id: "new_task" } }),
    at("E-ready", "signed", { title: "Order materials", trigger: { kind: "hook", event: "work.node.ready", label: "" }, edit: { where: "project_scopes", node_id: "signed" },
      actions: [{ automation: "sales.markWon.v1", title: "" }, { automation: "materials.order.v1", title: "" }],
      words: { when: "When a lead enters Signed", then: ["Mark the sale won", "Order the materials"], only_if: "", summary: "" },
      moves: [{ from_stage_id: "signed", to: { kind: "won", label: "Won" } }] }),
    at("E-viewed", "signed", { title: "Customer viewed", trigger: { kind: "event", event: "proposal.viewed", label: "" }, edit: { where: "project_scopes", node_id: "signed_task" } }),
    at("E-done", "signed", { title: "A wrap up", trigger: { kind: "hook", event: "work.node.completed", label: "" }, edit: { where: "project_scopes", node_id: "signed" } }),
    at("E-seq", "signed", { title: "Thank you texts", trigger: { kind: "sequence", event: "work.node.ready", label: "" }, edit: { where: "crm_automation", node_id: "signed_task" } }),
    at("E-moves", "new", { title: "Booked", trigger: { kind: "event", event: "project.event_scheduled", label: "" }, edit: { where: "project_scopes", node_id: "new_task" },
      moves: [{ from_stage_id: "new", to: { kind: "next_stage", label: "Moves on" } }] }),
    at("E-child", "new", { title: "Child ready", trigger: { kind: "hook", event: "work.node.ready", label: "" }, edit: { where: "project_scopes", node_id: "new_task" } })
  ];
  const [pipeline] = buildCrmMap(base({ templates: [sale], entries, salesTemplateIds: ["sale"] })).pipelines;
  const listed = (id: string) => pipeline!.stages.find(s => s.id === id)!.automation_list.map(a => [a.phase, a.ref]);
  // Entering Signed marks it won and starts a sequence; a hook on work inside the stage is "during", not entering it.
  assert.deepEqual(listed("sale:signed"), [["enter", "E-ready"], ["enter", "E-seq"], ["during", "E-viewed"], ["exit", "E-done"]]);
  // E-moves only moves the lead on (a trigger finishing work): it is listed too, so its arrow has a row to light.
  assert.deepEqual(listed("sale:new"), [["during", "E-child"], ["during", "E-timer"], ["exit", "E-moves"]]);
  assert.deepEqual(pipeline!.stages[1]!.automation_list[0]!.then, ["Mark the sale won", "Order the materials"]);
  const item = pipeline!.stages[1]!.automation_list[0]!;
  assert.deepEqual(Object.keys(item).sort(), ["edit", "enabled", "only_if", "phase", "ref", "source", "then", "title", "topic", "trigger", "when"]);
  // Hidden inventory: counts only.
  const hidden = buildCrmMap(base({ templates: [sale], entries, salesTemplateIds: ["sale"], automationsVisible: false })).pipelines[0]!;
  assert.deepEqual(hidden.stages.map(s => [s.automations.total, s.automation_list.length]), [[3, 0], [4, 0]]);
});

test("sources are entry boards routed by intake routing; counts are the view's open leads from each", () => {
  const sale = template("sale", [stage("new"), stage("visit", ["new"])]);
  const rows = [
    { id: "a", scope_template_id: "sale", stage_id: "sale:new", state: "open", source_id: "web" },
    { id: "b", scope_template_id: "sale", stage_id: "sale:visit", state: "open", source_id: "web" },
    { id: "c", scope_template_id: "", stage_id: "", state: "new_lead", source_id: "phone" },
    { id: "d", scope_template_id: "sale", stage_id: "sale:new", state: "won", source_id: "phone" },
    { id: "e", scope_template_id: "other", stage_id: "other:x", state: "open", source_id: "phone" }
  ];
  const sources = [
    { id: "web", label: "Website", channel: "web", active: true }, { id: "phone", label: "Phone", channel: "phone", active: true },
    { id: "ads", label: "Ads", channel: "paid", active: true }, { id: "idle", label: "Idle", channel: "other", active: true },
    { id: "old", label: "Old", channel: "other", active: false }
  ];
  const intake = {
    // Website and Ads leads start the sale pipeline; Phone leads arrive with no pipeline; the default is another one.
    rule: (context: any) => context.lead_source.source_id === "web" || context.source === "ads" ? { id: "to_sale", entry: "scope", template_id: "sale" }
      : context.lead_source.source_id === "phone" ? { id: "calls", entry: "unscoped", template_id: "" } : null,
    fallback: { entry: "scope", template_id: "other" }
  };
  const entries = [
    entry("intake:default:rule:to_sale", { id: "new_leads", kind: "new_leads" }, { source: "intake_routing", trigger: { kind: "routing", event: "lead.received", label: "" }, edit: { where: "lead_routing", rule_id: "to_sale", branch_id: "default" } }),
    entry("intake:default:default", { id: "new_leads", kind: "new_leads" }, { source: "intake_routing", trigger: { kind: "routing", event: "lead.received", label: "" }, edit: { where: "lead_routing", branch_id: "default" } })
  ];
  const [pipeline] = buildCrmMap(base({ rows, templates: [sale], entries, sources, intake,
    definition: { group_by: "", filter: { match: "all", rules: [{ field: "scope_template_id", operator: "equals", value: "sale" }] } } })).pipelines;
  assert.deepEqual(pipeline!.sources.map(s => [s.id, s.count, s.to, s.routed, s.refs]), [
    ["web", 2, { kind: "stage", id: "sale:new" }, true, ["intake:default:rule:to_sale"]],
    // A new lead counts; a won one and one in another pipeline do not.
    ["phone", 1, { kind: "new_leads" }, true, []],
    // Routed here with no leads yet: shown. Idle (default route, no leads) and an inactive source are left out.
    ["ads", 0, { kind: "stage", id: "sale:new" }, true, ["intake:default:rule:to_sale"]]
  ]);
  // The routing rule is the board's arrow: its ref, no rows.
  assert.deepEqual(pipeline!.sources[0]!.automation_list, []);
  // No rule: routing's default decides, and the default's entry is the ref.
  const plain = buildCrmMap(base({ rows, templates: [sale], entries, sources, intake: { rule: () => null, fallback: intake.fallback } })).pipelines[0]!;
  assert.deepEqual(plain.sources.map(s => [s.id, s.to, s.routed, s.refs]), [["web", { kind: "pipeline", id: "other" }, false, ["intake:default:default"]], ["phone", { kind: "pipeline", id: "other" }, false, ["intake:default:default"]]]);
  const hidden = buildCrmMap(base({ rows, templates: [sale], entries, sources, intake, automationsVisible: false })).pipelines[0]!;
  assert.deepEqual(hidden.sources.map(s => [s.id, s.count, s.refs.length, s.automation_list.length]), [["web", 2, 0, 0], ["phone", 1, 0, 0], ["ads", 0, 0, 0]]);
});

test("source boards add up: catalog sources, kinds the catalog does not know, no source, and Other past the cap", () => {
  const sale = template("sale", [stage("new"), stage("visit", ["new"])]);
  const lead = (id: string, extra: Record<string, unknown>) => ({ id, scope_template_id: "sale", stage_id: "sale:new", state: "open", ...extra });
  const rows = [
    lead("g", { source_id: "lsa", source_kind: "connection_lead", source_provider: "google_lsa" }),
    ...[1, 2, 3].map(n => lead(`r${n}`, { source_kind: "referral", source_label: "Referral" })),
    lead("r4", { source_kind: "referral", source_label: "Friend" }),
    ...[1, 2].map(n => lead(`s${n}`, { source_kind: "yard_sign" })),
    lead("x", {}),
    { id: "n", scope_template_id: "", stage_id: "", state: "new_lead", source_kind: "storm", source_label: "Storm / insurance" }
  ];
  const sources = [{ id: "lsa", label: "Google LSA", channel: "paid", active: true }];
  // Referral leads start the sale pipeline by a rule on their kind (the condition contract, on the lead's own data).
  const intake = { rule: (context: any) => context.lead_source?.kind === "referral" ? { id: "refs", entry: "scope", template_id: "sale" } : null, fallback: { entry: "unscoped", template_id: "" } };
  const one = (over: Partial<MapInput> = {}) => buildCrmMap(base({ rows, templates: [sale], salesTemplateIds: ["sale"], sources, intake, ...over })).pipelines[0]!;
  const boards = one().sources;
  assert.deepEqual(boards.map(b => [b.id, b.kind, b.label, b.count, b.to.kind, b.routed]), [
    ["raw:referral", "raw", "Referral", 4, "stage", true],
    ["raw:yard_sign", "raw", "Yard sign", 2, "new_leads", false],
    ["lsa", "catalog", "Google LSA", 1, "new_leads", false],
    ["raw:storm", "raw", "Storm / insurance", 1, "new_leads", false],
    ["none", "none", "No source", 1, "new_leads", false]
  ]);
  // They add up to the open leads in the pipeline and the new leads.
  assert.equal(boards.reduce((sum, b) => sum + b.count, 0), 9);
  // Past the cap the smallest fold into Other, and the total stays.
  const many = Array.from({ length: 12 }, (_v, n) => lead(`m${n}`, { source_kind: `kind_${String(n).padStart(2, "0")}` }));
  const capped = one({ rows: [...rows, ...many] }).sources;
  assert.equal(capped.length, 8);
  assert.deepEqual(capped.at(-1)!.id, "other");
  assert.equal(capped.reduce((sum, b) => sum + b.count, 0), 9 + 12);
});

test("pipelines, stages and hand-offs carry a colour and an icon: their own, else distinct fallbacks", async () => {
  const { MAP_PALETTE, MAP_DEFAULT_ICON } = await mapModule();
  const sale = { ...template("sale", [stage("new", undefined, { metadata: { color: "#123456" } }), stage("signed", ["new"], { icon: "fa-pen" })]), color: "#175cd3", icon: "fa-handshake" };
  const own = { ...template("roofing", [stage("build")]), color: "#0891b2", icon: "fa-house-chimney" };
  const ids = ["a_scope", "b_scope", "c_scope", "d_scope"];
  const bare = ids.map(id => template(id, [stage("x")]));
  const entries = [...[own, ...bare].map(t => entry(`H-${t.id}`, { id: "pipeline:sale", stage_id: "signed" }, { moves: [{ from_stage_id: "signed", to: { kind: "pipeline", template_id: t.id, label: "Starts" } }] })), rule("R-lost", "sale", "lost", ["new"])];
  const pipeline = buildCrmMap(base({ templates: [sale, own, ...bare], salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], entries })).pipelines[0]!;
  assert.deepEqual([pipeline.color, pipeline.icon], ["#175cd3", "fa-handshake"]);
  // A stage's own colour or icon, else its pipeline's.
  assert.deepEqual(pipeline.stages.map(s => [s.color, s.icon]), [["#123456", "fa-handshake"], ["#175cd3", "fa-pen"]]);
  const handoffs = pipeline.outcomes.filter(o => o.kind === "pipeline");
  assert.deepEqual([handoffs[0]!.color, handoffs[0]!.icon], ["#0891b2", "fa-house-chimney"]);
  // Templates with none: palette colours, never two alike side by side (and none of them the own one), generic icon.
  const colours = handoffs.map(o => o.color);
  assert.equal(new Set(colours).size, colours.length);
  for (const o of handoffs.slice(1)) { assert.ok(MAP_PALETTE.includes(o.color)); assert.equal(o.icon, MAP_DEFAULT_ICON); }
  // Deterministic: the same map gives the same colours.
  assert.deepEqual(buildCrmMap(base({ templates: [sale, own, ...bare], salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], entries })).pipelines[0]!.outcomes.map(o => o.color), pipeline.outcomes.map(o => o.color));
  // Won, lost and cancelled name their meaning.
  assert.deepEqual(pipeline.outcomes.filter(o => o.kind === "lost").map(o => [o.color, o.icon]), [["lost", "lost"]]);
});

test("outcomes: only what something moves a lead to; the won stage is the won end; rules make Lost and Cancelled", () => {
  const rescind = { automation_bindings: { onReady: [{ id: "r", automation: "sales.startRescission.v1", input: {} }] } };
  const sale = template("sale", [stage("new"), stage("close", ["new"]), stage("window", ["close"], rescind)]);
  const roofing = template("roofing", [stage("build")]);
  const loss = (stage_id: string | null, reason = "", value_cents = 100) => ({ plan_id: `p${Math.random()}`, project_id: "x", template_id: "sale", stage_id, reason, value_cents, at: "" });
  const losses = [loss("new", "price"), loss("window", "", 500), loss("close", "Cancelled in the cancellation window", 200)];
  const now = Date.parse("2026-12-14T12:00:00Z"), day = 86_400_000;
  const entries = [
    entry("O-won", { id: "pipeline:sale", stage_id: "close" }, { moves: [{ from_stage_id: "close", to: { kind: "won", label: "Won" } }] }),
    entry("O-hand", { id: "pipeline:sale", stage_id: "window" }, { moves: [{ from_stage_id: "window", to: { kind: "pipeline", template_id: "roofing", label: "Starts “roofing”" } }] }),
    entry("O-r", { id: "pipeline:sale", stage_id: "window" }, { actions: [{ automation: "sales.startRescission.v1", title: "Start" }], trigger: { kind: "hook", event: "work.node.ready", label: "" }, edit: { where: "project_scopes", node_id: "window" } }),
    // The pipeline's rules: lost only before Closing, cancelled only from the window on.
    rule("R-lost", "sale", "lost", ["new"]), rule("R-cancel", "sale", "cancelled", ["window"])
  ];
  const rows = [
    { id: "h", scope_template_id: "roofing", stage_id: "roofing:build", state: "won", value_cents: 50 },
    // Won in the last 30 days counts; won earlier does not.
    { id: "w1", scope_template_id: "sale", stage_id: "sale:window", state: "won", value_cents: 900, won_at: new Date(now - 3 * day).toISOString() },
    { id: "w2", scope_template_id: "sale", stage_id: "sale:window", state: "won", value_cents: 400, won_at: new Date(now - 40 * day).toISOString() }
  ];
  const input = base({ rows, result: { rows, fields: [], labels: {} }, templates: [sale, roofing], salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], losses, entries, now,
    cancelledReason: "Cancelled in the cancellation window",
    definition: { group_by: "", filter: { match: "all", rules: [{ field: "scope_template_id", operator: "equals", value: "sale" }] } } });
  const pipeline = buildCrmMap(input).pipelines[0]!;
  // Closing marks the sale won: it is the won end, with its leads won in 30 days, and there is no separate Won.
  assert.equal(pipeline.won_stage_id, "sale:close");
  assert.deepEqual(pipeline.stages.map(s => s.won), [undefined, { count_30d: 1, value_cents: 900 }, undefined]);
  assert.deepEqual(pipeline.outcomes.map(o => [o.id, o.kind, o.label, o.count, o.value_cents, o.from, o.auto_from, o.refs, o.pipeline_id]), [
    // Left a stage the cancel rule allows, or lost with the cancellation reason: cancelled. Lost counts the rest.
    ["pipeline:sale>cancelled", "cancelled", "Cancelled", 2, 700, ["sale:window"], [], ["R-cancel"], undefined],
    // A rule's arrows are not automatic.
    ["pipeline:sale>lost", "lost", "Lost", 1, 100, ["sale:new"], [], ["R-lost"], undefined],
    ["pipeline:sale>pipeline:roofing", "pipeline", "roofing", 1, 50, ["sale:window"], ["sale:window"], ["O-hand"], "roofing"]
  ]);
  assert.deepEqual(pipeline.outcomes.map(o => o.from_refs), [{ "sale:window": ["R-cancel"] }, { "sale:new": ["R-lost"] }, { "sale:window": ["O-hand"] }]);
  assert.deepEqual(pipeline.exits.filter(x => x.to.kind === "lost" || x.to.kind === "cancelled").map(x => [x.from, x.to.kind, x.kind]), [["sale:new", "lost", "rule"], ["sale:window", "cancelled", "rule"]]);
  assert.equal(pipeline.outcomes[0]!.window_days, 30);
  // The rule is listed on the board it guards.
  assert.deepEqual(pipeline.outcomes[1]!.automation_list.map(a => [a.ref, a.phase, a.source]), [["R-lost", "enter", "movement_rule"]]);
  // A hand-off lists nothing: what happens on entering Roofing is on its first stage.
  assert.deepEqual(pipeline.outcomes.find(o => o.kind === "pipeline")!.automation_list, []);
  // An automation that moves to lost after the won stage draws its arrow too, beside the rule's.
  const lostLate = entry("O-late", { id: "pipeline:sale", stage_id: "window" }, { moves: [{ from_stage_id: "window", to: { kind: "lost", label: "Lost" } }] });
  const late = buildCrmMap({ ...input, entries: [...entries, lostLate] }).pipelines[0]!.outcomes.find(o => o.kind === "lost")!;
  assert.deepEqual([late.from, late.auto_from], [["sale:new", "sale:window"], ["sale:window"]]);
  assert.equal(pipeline.won_stage_by, "marks_won");
  // Won only by hand: the first stage that hands off to another pipeline is the won stage.
  const byHand = buildCrmMap({ ...input, entries: entries.filter(e => e.ref !== "O-won") }).pipelines[0]!;
  assert.deepEqual([byHand.won_stage_id, byHand.won_stage_by, byHand.outcomes.map(o => o.kind)], ["sale:window", "hands_off", ["cancelled", "lost", "pipeline"]]);
  // Nothing marks won or hands off: no Won is assumed.
  const unmarked = buildCrmMap({ ...input, entries: entries.filter(e => e.ref !== "O-won" && e.ref !== "O-hand") }).pipelines[0]!;
  assert.equal(unmarked.won_stage_id, undefined);
  assert.deepEqual(unmarked.outcomes.map(o => o.kind), ["cancelled", "lost"]);
  // The Lost lane is as it was: every loss.
  assert.equal(pipeline.lost!.total, 3);
  // No rule into Cancelled: no Cancelled; Lost counts every loss.
  const plain = buildCrmMap({ ...input, entries: entries.filter(e => e.ref !== "R-cancel") }).pipelines[0]!;
  assert.deepEqual(plain.outcomes.map(o => [o.kind, o.count]), [["lost", 3], ["pipeline", 1]]);
  // No rules at all: nothing is assumed of a sales pipeline, no Lost or Cancelled end.
  const bare = buildCrmMap({ ...input, entries: entries.filter(e => e.source !== "movement_rule") }).pipelines[0]!;
  assert.deepEqual(bare.outcomes.map(o => o.kind), ["pipeline"]);
  // Hidden inventory: counts and arrows stay, refs and lists do not.
  const hidden = buildCrmMap({ ...input, automationsVisible: false }).pipelines[0]!;
  assert.deepEqual(hidden.outcomes.map(o => [o.kind, o.count, o.refs.length, o.automation_list.length]), [["cancelled", 2, 0, 0], ["lost", 1, 0, 0], ["pipeline", 1, 0, 0]]);
});

test("a call script's outcomes are arrows from the stage that plays it, listed under its call", () => {
  const sale = template("sale", [stage("call"), stage("visit", ["call"]), stage("signed", ["visit"])]);
  const entries = [
    entry("C-call", { id: "pipeline:sale", stage_id: "call" }, { title: "First call", trigger: { kind: "hook", event: "work.node.ready", label: "" },
      actions: [{ automation: "crm.callLists.add.v1", title: "" }], plays: [{ flow_id: "flow_first_call", list_key: "first_call" }] }),
    entry("F-booked", { id: "flows", kind: "flows" }, { source: "flow_effect", title: "Booked", trigger: { kind: "outcome", event: "flow.run.outcome", label: "" },
      edit: { where: "flows", flow_id: "flow_first_call" }, moves: [{ to: { kind: "next_stage", template_id: "sale", label: "Moves on" } }] }),
    entry("F-no", { id: "flows", kind: "flows" }, { source: "flow_effect", title: "Not interested", trigger: { kind: "outcome", event: "flow.run.outcome", label: "" },
      edit: { where: "flows", flow_id: "flow_first_call" }, moves: [{ to: { kind: "lost", label: "Lost" } }] }),
    entry("F-other", { id: "flows", kind: "flows" }, { source: "flow_effect", title: "Other script", edit: { where: "flows", flow_id: "flow_other" }, moves: [{ to: { kind: "lost", label: "Lost" } }] })
  ];
  const pipeline = buildCrmMap(base({ templates: [sale], entries, salesTemplateIds: ["sale"], salesCategoryIds: ["sale"] })).pipelines[0]!;
  assert.deepEqual(pipeline.edges.map(e => [e.from, e.to, e.kind, e.refs]), [["sale:call", "sale:visit", "automatic", ["F-booked"]]]);
  assert.deepEqual(pipeline.exits.map(x => [x.from, x.to.kind, x.refs]), [["sale:call", "lost", ["F-no"]]]);
  const call = pipeline.stages[0]!.automation_list.find(a => a.ref === "C-call")!;
  assert.deepEqual(call.outcomes!.map(o => [o.ref, o.phase]), [["F-booked", "exit"], ["F-no", "exit"]]);
  // A script's outcome is listed under its call, not again on the board it leads to.
  assert.deepEqual(pipeline.outcomes.find(o => o.kind === "lost")!.automation_list, []);
});

test("a stage people finish by doing its to-dos draws a step arrow naming them", async () => {
  const { stageFinish } = await mapModule();
  const todo = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, terminology_key: "work.task", actionable: true, ...extra });
  const claim = { id: "claim", terminology_key: "work.stage", children: [todo("file_claim"), todo("hidden", { metadata: { background: true } })] };
  assert.deepEqual(stageFinish(claim)!.steps, [{ node_id: "file_claim", title: "file_claim" }]);
  // A trigger that finishes the stage is preferred over people.
  const auto = { ...claim, external_triggers: [{ event: "document.signed", transition: "completed" }] };
  assert.deepEqual([[...stageFinish(auto)!.nodes], stageFinish(auto)!.steps], [["claim"], []]);
  // Nothing finishes it: no arrow.
  assert.equal(stageFinish({ id: "x", terminology_key: "work.stage", children: [{ id: "note", terminology_key: "work.task" }] }), null);
  const sale = template("sale", [stage("inspect", undefined, { children: [todo("inspect_roof")] }), stage("claim", ["inspect"])]);
  const pipeline = buildCrmMap(base({ templates: [sale], salesTemplateIds: ["sale"] })).pipelines[0]!;
  assert.deepEqual(pipeline.edges.map(e => [e.from, e.to, e.kind, e.steps, e.label]), [["sale:inspect", "sale:claim", "step", [{ node_id: "inspect_roof", title: "inspect_roof" }], "When “inspect_roof” is done"]]);
});

test("hand-offs part-way: exits from a middle stage, a chain, one pipeline reached from two stages, a source into a middle stage", () => {
  const sale = template("sale", [stage("call"), stage("visit", ["call"]), stage("quote", ["visit"]), stage("signed", ["quote"])]);
  const claim = template("claim", [stage("contingency"), stage("approved", ["contingency"])]);
  const fix = template("fix", [stage("scheduled"), stage("paid", ["scheduled"])]);
  const roofing = template("roofing", [stage("build")]);
  const to = (template_id: string, label: string) => ({ kind: "pipeline" as const, template_id, label });
  const entries = [
    entry("S-claim", { id: "pipeline:sale", stage_id: "visit" }, { moves: [{ from_stage_id: "visit", to: to("claim", "Insurance claim") }] }),
    entry("S-fix", { id: "pipeline:sale", stage_id: "visit" }, { moves: [{ from_stage_id: "visit", to: to("fix", "Repair") }] }),
    entry("S-fix2", { id: "pipeline:sale", stage_id: "signed" }, { moves: [{ from_stage_id: "signed", to: to("fix", "Repair") }] }),
    entry("S-roof", { id: "pipeline:sale", stage_id: "signed" }, { moves: [{ from_stage_id: "signed", to: to("roofing", "Roofing") }] }),
    entry("C-roof", { id: "pipeline:claim", stage_id: "approved" }, { moves: [{ from_stage_id: "approved", to: to("roofing", "Roofing") }] }),
    rule("S-lost", "sale", "lost", ["call", "visit", "quote"]), rule("C-lost", "claim", "lost", ["contingency"])
  ];
  const rows = [{ id: "l1", scope_template_id: "sale", stage_id: "sale:visit", state: "open", source_id: "inspect" }];
  const map = buildCrmMap(base({ templates: [sale, claim, fix, roofing], rows, entries, salesTemplateIds: ["sale", "claim"], salesCategoryIds: ["sale", "claim"],
    sources: [{ id: "inspect", label: "Free inspection", channel: "web", active: true }],
    intake: { rule: (context: any) => context.source === "inspect" ? { id: "r1", entry: "scope", template_id: "sale", stage_id: "visit" } : null, fallback: { entry: "scope", template_id: "sale" } },
    losses: [] }));
  const selling = map.pipelines[0]!;
  // The won stage is the last one that hands off; an earlier hand-off is an exit. Lost is where its rule allows.
  assert.deepEqual([selling.won_stage_id, selling.won_stage_by], ["sale:signed", "hands_off"]);
  assert.deepEqual(selling.outcomes.find(o => o.kind === "lost")!.from, ["sale:call", "sale:visit", "sale:quote"]);
  assert.deepEqual(selling.outcomes.filter(o => o.kind === "pipeline").map(o => [o.pipeline_id, o.from]),
    [["claim", ["sale:visit"]], ["fix", ["sale:visit", "sale:signed"]], ["roofing", ["sale:signed"]]]);
  // The free inspection source lands in the visit, a middle stage.
  assert.deepEqual(selling.sources.find(s => s.id === "inspect")!.to, { kind: "stage", id: "sale:visit" });
  // The chain: the claim and the repair are drawn linked, and the claim hands off to roofing.
  assert.deepEqual(map.linked.map(p => p.template_id), ["claim", "fix", "roofing"]);
  assert.deepEqual(map.linked[0]!.outcomes.filter(o => o.kind === "pipeline").map(o => [o.pipeline_id, o.from]), [["roofing", ["claim:approved"]]]);
  // Where the hand-off boards end, on this map: the claim's Approved goes to this map's Roofing and its Lost to this
  // map's Lost; the repair just finishes, so it has no arrows out.
  const ends = (id: string) => { const o = selling.outcomes.find(item => item.pipeline_id === id)!; return [o.exits, o.closes]; };
  assert.deepEqual(ends("claim"), [[
    { to: { kind: "outcome", id: "pipeline:sale>lost" }, via: "lost", label: "Lost" },
    { to: { kind: "outcome", id: "pipeline:sale>pipeline:roofing" }, via: "handoff", label: "roofing" }
  ], false]);
  assert.deepEqual(ends("fix"), [[], true]);
  assert.deepEqual(ends("roofing"), [[], true]);
  // The claim's own lost column is "Denied": the arrow says so. Not a sales pipeline, the column is still its lost end.
  (claim.definition.work_plan as any).metadata = { canceled_column: { id: "cancelled", title: "Denied" } };
  const denied = buildCrmMap(base({ templates: [sale, claim, fix, roofing], rows, entries, salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], losses: [] })).pipelines[0]!;
  assert.deepEqual(denied.outcomes.find(o => o.pipeline_id === "claim")!.exits!.map(e => [e.via, e.label]), [["lost", "Denied"], ["handoff", "roofing"]]);
  // An end that lands on nothing shown here is left out: without Roofing on this map, the claim only has its Lost.
  const noRoof = buildCrmMap(base({ templates: [sale, claim, fix, roofing], rows, entries: entries.filter(e => e.ref !== "S-roof"), salesTemplateIds: ["sale", "claim"], salesCategoryIds: ["sale", "claim"], losses: [] })).pipelines[0]!;
  assert.deepEqual(noRoof.outcomes.find(o => o.pipeline_id === "claim")!.exits!.map(e => e.via), ["lost"]);
});

test("a projects view draws the scopes its projects are in, production too, with no won or lost ends", async () => {
  const sale = { ...template("sale", [stage("new"), stage("signed", ["new"])]), color: "#175cd3", icon: "fa-handshake" };
  const roofing = { ...template("roofing", [stage("tear_off"), stage("install", ["tear_off"]), stage("done", ["install"])]), color: "#dc2626", icon: "fa-house-chimney" };
  const gutters = template("gutters", [stage("hang")]);
  const rows = [
    { id: "p1", scope_template_id: "roofing", stage_id: "roofing:install", phase: "production", value_cents: 100 },
    { id: "p2", scope_template_id: "roofing", stage_id: "roofing:install", phase: "production", value_cents: 200 },
    { id: "p3", scope_template_id: "roofing", stage_id: "roofing:done", phase: "completed" },
    { id: "p4", scope_template_id: "gutters", stage_id: "gutters:hang", phase: "production" },
    { id: "p5", scope_template_id: "sale", stage_id: "sale:new", phase: "sale" },
    { id: "p6", scope_template_id: "", stage_id: "", phase: "new_lead" }
  ];
  const entries = [
    entry("P-won", { id: "pipeline:sale", stage_id: "signed" }, { moves: [{ from_stage_id: "signed", to: { kind: "won", label: "Won" } }] }),
    entry("P-hand", { id: "pipeline:sale", stage_id: "signed" }, { moves: [{ from_stage_id: "signed", to: { kind: "pipeline", template_id: "roofing", label: "Starts" } }] }),
    entry("P-lost", { id: "pipeline:roofing", stage_id: "install" }, { moves: [{ from_stage_id: "install", to: { kind: "lost", label: "Lost" } }] })
  ];
  const sources = [{ id: "web", label: "Website", channel: "web", active: true }];
  const map = buildCrmMap(base({ collection: "projects", rows, templates: [sale, roofing, gutters], salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], entries, sources,
    losses: [{ plan_id: "x", project_id: "x", template_id: "sale", stage_id: "new", reason: "", value_cents: 0, at: "" }] }));
  // The scopes the rows are in, in template order.
  const { MAP_PALETTE } = await mapModule();
  assert.deepEqual(map.pipelines.map(p => [p.template_id, p.icon]), [["sale", "fa-handshake"], ["roofing", "fa-house-chimney"], ["gutters", "fa-diagram-project"]]);
  assert.deepEqual(map.pipelines.slice(0, 2).map(p => p.color), ["#175cd3", "#dc2626"]);
  assert.ok(MAP_PALETTE.includes(map.pipelines[2]!.color));
  const roof = map.pipelines.find(p => p.template_id === "roofing")!;
  assert.deepEqual(roof.stages.map(s => [s.id, s.count, s.value_cents]), [["roofing:tear_off", 0, 0], ["roofing:install", 2, 300], ["roofing:done", 1, 0]]);
  // A production pipeline ends at its last stage: no won, lost or cancelled, no won stage, no sources, no Lost lane.
  assert.deepEqual([roof.outcomes, roof.won_stage_id, roof.sources, "lost" in roof], [[], undefined, [], false]);
  // The sales scope keeps its won stage and its hand-off, without won or lost outcomes; new leads count by phase.
  const selling = map.pipelines.find(p => p.template_id === "sale")!;
  assert.deepEqual([selling.won_stage_id, selling.outcomes.map(o => [o.kind, o.pipeline_id]), selling.entry!.count, "lost" in selling], ["sale:signed", [["pipeline", "roofing"]], 1, false]);
});

test("stage edits change the template's stage graph; parallel stages share a group on the map", async () => {
  const { applyStageEdit } = await import("../crm/pipeline-edit.js");
  const make = () => ({ work_plan: { root_nodes: [{ id: "phase", terminology_key: "work.phase", children: [stage("a"), stage("b", ["a"]), stage("c", ["b"])] }] } }) as any;
  const graph = (definition: any) => definition.work_plan.root_nodes[0].children.map((n: any) => `${n.title === n.id.replace(/_/g, " ") ? n.id : n.title}<${(n.depends_on || []).map((d: string) => d.startsWith("stage_") ? "N" : d).join("+")}`);
  // Insert after b: N waits for b, c waits for N.
  let d = make(); let id = applyStageEdit(d, { op: "insert_after", stage_id: "b", title: "Survey" });
  assert.match(id, /^stage_[0-9a-f]{8}$/);
  assert.deepEqual(graph(d), ["a<", "b<a", "Survey<b", "c<N"]);
  assert.equal(d.work_plan.root_nodes[0].children[2].terminology_key, "work.stage");
  // Insert before a: N takes a's place at the start, a waits for N.
  d = make(); applyStageEdit(d, { op: "insert_before", stage_id: "a", title: "Intro", color: "#123456" });
  assert.deepEqual(graph(d), ["Intro<", "a<N", "b<a", "c<b"]);
  assert.deepEqual(d.work_plan.root_nodes[0].children[0].metadata, { color: "#123456" });
  // Parallel to b: N waits for a beside b; c waits for both.
  d = make(); applyStageEdit(d, { op: "add_parallel", stage_id: "b", title: "Permit" });
  assert.deepEqual(graph(d), ["a<", "b<a", "Permit<a", "c<b+N"]);
  const map = buildCrmMap(base({ templates: [{ id: "t", name: "t", definition: d }], salesTemplateIds: ["t"] })).pipelines[0]!;
  const groups = map.stages.map(s => [s.title, s.column, s.parallel_group]);
  assert.equal(groups[1]![2], groups[2]![2], "b and its parallel stage are one group");
  assert.notEqual(groups[0]![2], groups[1]![2]);
  assert.deepEqual(groups.map(g => g[1]), [0, 1, 1, 2]);
  // Rename.
  d = make(); applyStageEdit(d, { op: "rename", stage_id: "b", title: "Visit" });
  assert.deepEqual(graph(d), ["a<", "Visit<a", "c<b"]);
  // Remove b: c waits for a. Removing the first stage leaves c's successor first.
  d = make(); applyStageEdit(d, { op: "remove", stage_id: "b" });
  assert.deepEqual(graph(d), ["a<", "c<a"]);
  applyStageEdit(d, { op: "remove", stage_id: "a" });
  assert.deepEqual(graph(d), ["c<"]);
  assert.throws(() => applyStageEdit(d, { op: "remove", stage_id: "c" }), /at least one stage/);
  // Something else naming the stage or its work blocks the removal, and nothing changes.
  d = make(); d.work_plan.root_nodes[0].children[2].children[0].depends_on = ["b_task"];
  assert.throws(() => applyStageEdit(d, { op: "remove", stage_id: "b" }), (error: any) => error.code === "pipeline_stage_in_use");
  assert.deepEqual(graph(d), ["a<", "b<a", "c<b"]);
  assert.throws(() => applyStageEdit(make(), { op: "rename", stage_id: "zzz", title: "x" }), (error: any) => error.code === "pipeline_stage_not_found");
});

test("which pipelines: the filter's, else the rows', else the sales pipelines", () => {
  const a = template("a", [stage("s1")]), b = template("b", [stage("s1")]), c = template("c", [stage("s1")]);
  const rows = [{ id: "p", scope_template_id: "b", stage_id: "b:s1" }];
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows })).pipelines.map(p => p.template_id), ["b"]);
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows: [], salesTemplateIds: ["c", "a"] })).pipelines.map(p => p.template_id), ["a", "c"]);
  const filter = { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["c"] }] };
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows: [], definition: { group_by: "stage_id", filter } })).pipelines.map(p => p.template_id), ["c"]);
});

test("the pipelines a view's pipelines hand off to are linked, once each, without an entry", () => {
  const sale = template("sale", [stage("new"), stage("signed", ["new"])]);
  const roof = template("roof", [stage("order"), stage("install", ["order"])]);
  const entries = [
    entry("H-1", { id: "pipeline:sale", stage_id: "signed" }, { moves: [{ from_stage_id: "signed", to: { kind: "pipeline", template_id: "roof", label: "Starts roof" } }] }),
    entry("H-2", { id: "pipeline:sale", stage_id: "new" }, { moves: [{ from_stage_id: "new", to: { kind: "stage", template_id: "roof", stage_id: "order", label: "Starts roof" } }] }),
    entry("H-3", { id: "pipeline:sale", stage_id: "new" }, { moves: [{ from_stage_id: "new", to: { kind: "pipeline", template_id: "gone", label: "Starts gone" } }] })
  ];
  const map = buildCrmMap(base({ templates: [sale, roof], salesTemplateIds: ["sale"], entries }));
  assert.deepEqual(map.pipelines.map(p => p.template_id), ["sale"]);
  assert.deepEqual(map.pipelines[0]!.exits.filter(e => e.to.kind === "pipeline").map(e => [e.from, e.to.id]), [["sale:signed", "roof"], ["sale:new", "roof"], ["sale:new", "gone"]]);
  assert.deepEqual(map.linked.map(p => [p.id, p.stages.map(s => s.id), p.entry]), [["pipeline:roof", ["roof:order", "roof:install"], undefined]]);
  // A target already shown is not linked again.
  assert.equal(buildCrmMap(base({ templates: [sale, roof], salesTemplateIds: ["sale", "roof"], entries })).linked.length, 0);
});

test("linked pipelines follow hand-offs at any depth, breadth first, none twice, at most six", () => {
  const sale = template("sale", [stage("new"), stage("signed", ["new"])]);
  // sale → roof → warranty → sale (a cycle), and from roof a long chain p1 → p2 → … → p6.
  const chain = ["p1", "p2", "p3", "p4", "p5", "p6"];
  const templates = [sale, template("roof", [stage("order")]), template("warranty", [stage("claim")]), ...chain.map(id => template(id, [stage("a")]))];
  const hand = (ref: string, from: string, stageId: string, to: string) => entry(ref, { id: `pipeline:${from}`, stage_id: stageId }, { moves: [{ from_stage_id: stageId, to: { kind: "pipeline", template_id: to, label: `Starts ${to}` } }] });
  const entries = [
    hand("H-1", "sale", "signed", "roof"), hand("H-2", "roof", "order", "warranty"), hand("H-3", "warranty", "claim", "sale"), hand("H-4", "roof", "order", "p1"),
    ...chain.slice(0, -1).map((id, i) => hand(`C-${i}`, id, "a", chain[i + 1]!))
  ];
  const map = buildCrmMap(base({ templates, salesTemplateIds: ["sale"], entries }));
  assert.deepEqual(map.linked.map(p => p.template_id), ["roof", "warranty", "p1", "p2", "p3", "p4"]);
  // The way back to the shown pipeline stays an exit of warranty; sale is never linked.
  assert.deepEqual(map.linked.find(p => p.template_id === "warranty")!.exits.map(e => e.to.id), ["sale"]);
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
    entry("A-F", { id: "contacts", kind: "contacts" }, { source: "org_rule", topic: "messages", actions: [{ automation: "contacts.setField.v1", title: "" }, { automation: "messages.sendText.v1", title: "" }], edit: { where: "contact_automations", rule_id: "contact_rule_followup" }, moves: [{ from_stage_id: "introduced", to: { kind: "field", field_key: "partner_stage", value: "referring", label: "Sets" } }] })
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

// ---- Through the server: the inventory's moves, the route, the preset and writing a contact field ----

let app: any = null;
let storageRoot = "";
function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function createSessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) } });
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
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-map-"));
  // Runs on SQLite by default and on PostgreSQL through tests/run-embedded-postgres.mjs, which sets TEST_POSTGRES_URL
  // (there the CRM's project list is reused while unchanged: crm/project-source.ts).
  const postgresUrl = String(process.env.TEST_POSTGRES_URL || "");
  if (postgresUrl) {
    const pg = (await import("pg")).default;
    const db = new pg.Client({ connectionString: postgresUrl });
    await db.connect(); await db.query("DROP SCHEMA IF EXISTS public CASCADE"); await db.query("CREATE SCHEMA public"); await db.end();
  }
  Object.assign(process.env, {
    FIRSTMEASURE_DATABASE_MODE: postgresUrl ? "postgres" : "local", DATABASE_URL: postgresUrl, POSTGRES_POOL_MAX: "4", POSTGRES_AUTO_MIGRATE: "false",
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
  if (process.env.TEST_POSTGRES_URL) await (await import("../src/database/postgres.js")).closePostgresPools().catch(() => undefined);
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "CRM Map Test Co", organization_id: `org_crmmap_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id, { "crm.views": true });
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

/** A sales pipeline in the shapes real templates use: one-child stages finished by an event, a stage whose two
 * children both finish on one event, a stage an event finishes only partly, a won binding and a finishItem timer. */
function salesTemplate() {
  const task = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, terminology_key: "work.task", ...extra });
  return {
    id: "map_sale", name: "Map Sale", category_ids: ["sales"],
    work_plan: { title: "Map Sale", root_nodes: [{ id: "phase", title: "Sales", terminology_key: "work.phase", children: [
      { id: "lead", title: "New lead", terminology_key: "work.stage", children: [task("contact", { external_triggers: [{ event: "project.event_scheduled", transition: "completed" }] })] },
      { id: "visit", title: "Visit", terminology_key: "work.stage", depends_on: ["lead"], children: [
        task("hold", { external_triggers: [{ event: "proposal.sent", transition: "completed" }] }),
        task("done", { external_triggers: [{ event: "project.event.completed", transition: "completed" }, { event: "proposal.sent", transition: "skipped" }] })
      ] },
      { id: "claim", title: "Claim", terminology_key: "work.stage", depends_on: ["visit"], children: [
        task("sign", { external_triggers: [{ event: "document.signed", transition: "completed" }] }), task("file", { depends_on: ["sign"] })
      ] },
      { id: "close", title: "Closing", terminology_key: "work.stage", depends_on: ["claim"], children: [
        task("signed", { external_triggers: [{ event: "proposal.signed", transition: "completed" }], automation_bindings: { onCompleted: [{ id: "won", automation: "sales.markWon.v1", input: {}, title: "Count the sale won" }] } })
      ] },
      { id: "window", title: "Window", terminology_key: "work.stage", depends_on: ["close"], automation_bindings: { onReady: [{ id: "rescind", automation: "sales.startRescission.v1", input: {}, title: "Start the cancellation window" }] }, children: [
        task("wait", { timers: [{ id: "closed", anchor: "ready", offset_minutes: 4320 }], automation_bindings: { onTimer: [{ id: "finish", automation: "work.finishItem.v1", input: { transition: "completed" } }] } })
      ] }
    ] }] }
  };
}

test("the inventory derives stage transitions, and /map draws them", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  // Its movement rules: lost only before Closing, cancelled only from the window; both refuse anything else.
  const ruled = salesTemplate() as any;
  ruled.work_plan.metadata = { movement_rules: [
    { id: "lost_before_close", title: "Lost before Closing", to: { kind: "lost" }, from: { before: "close" }, enforce: true },
    { id: "cancelled_in_window", title: "Cancelled in the window", to: { kind: "cancelled" }, from: { from_stage: "window" }, enforce: true }
  ] };
  await saveScopeTemplate(orgId, "default", ruled, { publicationAuthorId: userId });

  const inventory = await client.request("GET", `/v1/automations/organizations/${orgId}/inventory?template_id=map_sale`);
  const moves = (node: string, event?: string) => inventory.entries.filter((e: any) => e.edit.node_id === node && (!event || e.trigger.event === event)).flatMap((e: any) => e.moves || []);
  // One child finished by the event: the stage moves on.
  assert.deepEqual(moves("contact", "project.event_scheduled"), [{ from_stage_id: "lead", to: { kind: "next_stage", template_id: "map_sale", label: "Moves to “Visit”" } }]);
  // proposal.sent finishes both children (one completed, one skipped): it moves on; the appointment alone does not.
  assert.equal(moves("hold", "proposal.sent").length, 1);
  assert.equal(moves("done", "proposal.sent").length, 1);
  assert.equal(moves("done", "project.event.completed").length, 0);
  // Signing finishes one child; the other waits for it and has no trigger: no move.
  assert.equal(moves("sign").length, 0);
  assert.deepEqual(moves("signed").map((m: any) => m.to.kind).sort(), ["next_stage", "won"]);
  // A timer's finishItem on the window's only child moves the lead out of the last stage.
  assert.deepEqual(moves("wait").map((m: any) => [m.from_stage_id, m.to.kind, m.to.label]), [["window", "next_stage", "Moves to the end of the pipeline"]]);
  // Each rule is an entry of its own, with a move from every stage it allows.
  const rules = inventory.entries.filter((e: any) => e.source === "movement_rule");
  assert.deepEqual(rules.map((e: any) => [e.title, e.trigger.kind, e.words.when, e.moves.map((m: any) => `${m.from_stage_id}>${m.to.kind}`)]), [
    ["Lost before Closing", "rule", "Can come from every stage before “Closing”", ["lead>lost", "visit>lost", "claim>lost"]],
    ["Cancelled in the window", "rule", "Can come from “Window” and every stage after it", ["window>cancelled"]]
  ]);

  const map = await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["map_sale"] }] }, layout: "overview" } });
  assert.equal(map.automations_visible, true);
  const pipeline = map.pipelines.find((p: any) => p.template_id === "map_sale");
  assert.ok(pipeline, JSON.stringify(map));
  assert.deepEqual(pipeline.stages.map((s: any) => [s.id, s.column]), [["map_sale:lead", 0], ["map_sale:visit", 1], ["map_sale:claim", 2], ["map_sale:close", 3], ["map_sale:window", 4]]);
  const automatic = pipeline.edges.filter((e: any) => e.kind === "automatic").map((e: any) => `${e.from}>${e.to}:${e.refs.length}`);
  assert.deepEqual(automatic, ["map_sale:lead>map_sale:visit:1", "map_sale:visit>map_sale:claim:2", "map_sale:close>map_sale:window:1"]);
  assert.deepEqual(pipeline.exits.filter((e: any) => e.kind === "automatic").map((e: any) => [e.from, e.to.kind]), [["map_sale:close", "won"]]);
  // Claim is finished by signing and then filing, which nothing does by itself and no one is asked to: no arrow on.
  assert.equal(pipeline.edges.some((e: any) => e.from === "map_sale:claim"), false);
  // Closing's automations only finish work and mark won: they are rows like any other.
  assert.equal(pipeline.stages.find((s: any) => s.id === "map_sale:close").automations.total, pipeline.stages.find((s: any) => s.id === "map_sale:close").automation_list.length);
  assert.ok(pipeline.stages.find((s: any) => s.id === "map_sale:close").automation_list.some((a: any) => pipeline.exits.find((e: any) => e.to.kind === "won").refs.includes(a.ref)));
  // The lane names what declares how leads are lost: here, the rule.
  assert.deepEqual(pipeline.lost, { window_days: 30, total: 0, value_cents: 0, by_stage: [], reasons: [], refs: [rules[0].ref] });

  // Two leads lost: one from its first stage, one after it moved on to Visit. Read from the work events.
  const { createProject } = await import("../projects/create.js");
  const { listPlanRecords, listNodeRecords } = await import("../work/storage.js");
  const { transitionWorkNode } = await import("../work/service.js");
  const { setOpportunityOutcome } = await import("../work/opportunities.js");
  const planOf = async (title: string) => {
    const project = await createProject(orgId, { data: { title, scope_template_id: "map_sale" } });
    const [plan] = await listPlanRecords(orgId, { project_id: project.id, sales: true });
    assert.ok(plan, `no sales plan for ${title}`);
    return plan!;
  };
  const first = await planOf("Lost early"), second = await planOf("Lost at the visit");
  const contact = (await listNodeRecords(orgId, { plan_id: String(second.id) })).find(n => n.template_node_id === "contact")!;
  await transitionWorkNode(orgId, String(contact.id), "completed", {});
  assert.equal((await listNodeRecords(orgId, { plan_id: String(second.id) })).find(n => n.template_node_id === "visit")!.status, "active");
  await setOpportunityOutcome(orgId, { plan_id: String(first.id), outcome: "lost", reason: "not_interested" });
  await setOpportunityOutcome(orgId, { plan_id: String(second.id), outcome: "lost" });
  const after = await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["map_sale"] }] }, layout: "overview" } });
  const lost = after.pipelines.find((p: any) => p.template_id === "map_sale").lost;
  assert.equal(lost.total, 2);
  assert.deepEqual(lost.by_stage.map((s: any) => [s.stage_id, s.count]), [["map_sale:lead", 1], ["map_sale:visit", 1]]);
  assert.deepEqual(lost.reasons, [{ reason: "not_interested", label: "Not interested", count: 1 }]);

  // The flowchart's data: stage lists by phase, sources and their routes, and the ends of the pipeline.
  const windowList = after.pipelines.find((p: any) => p.template_id === "map_sale").stages.find((s: any) => s.id === "map_sale:window").automation_list;
  // Starting the window, then its timer; the timer's finishItem moves the lead on.
  assert.deepEqual(windowList.map((a: any) => a.phase), ["enter", "during", "exit"]);
  assert.equal(windowList[0].edit.node_id, "window");
  const { saveSourceCatalog } = await import("../crm/sources.js");
  const { saveIntakeRouting } = await import("../scopes/router.js");
  const { CANCELLED_IN_WINDOW_REASON } = await import("../crm/rescission.js");
  await saveSourceCatalog(orgId, { sources: [{ id: "ads", label: "Ads", channel: "paid" }, { id: "door", label: "Door knocking", channel: "canvass" }, { id: "idle", label: "Idle", channel: "other" }] });
  await saveIntakeRouting(orgId, "default", { data: { routing_mode: "formula", default_entry: "unscoped", rules: [
    { id: "ads_to_sale", title: "Ads start the sale", entry: "scope", template_id: "map_sale", formula: { match: "all", conditions: [{ field: "lead_source.source_id", operator: "equals", value: "ads" }] } }
  ] } });
  await createProject(orgId, { data: { title: "Knocked", scope_template_id: "map_sale", lead_source: { source_id: "door" } } });
  const cancelled = await planOf("Cancelled");
  // The rules refuse a cancellation before the window and a loss from Closing on, naming the rule.
  await assert.rejects(setOpportunityOutcome(orgId, { plan_id: String(cancelled.id), outcome: "lost", reason: CANCELLED_IN_WINDOW_REASON }),
    (error: any) => error.code === "movement_refused" && /New lead/.test(error.message) && /Window/.test(error.message));
  const { updatePlanRecord, readPlanRecord } = await import("../work/storage.js");
  // The lead's stage set by hand (a manual stage override), as a person moving it on the board does.
  const at = async (planId: string, stageId: string) => updatePlanRecord(orgId, planId, { metadata: { ...((await readPlanRecord(orgId, planId))!.metadata as object), manual_stage_override: { stage_id: stageId } } });
  await at(String(cancelled.id), "close");
  await assert.rejects(setOpportunityOutcome(orgId, { plan_id: String(cancelled.id), outcome: "lost", reason: "price" }), (error: any) => error.code === "movement_refused");
  await at(String(cancelled.id), "window");
  await setOpportunityOutcome(orgId, { plan_id: String(cancelled.id), outcome: "lost", reason: CANCELLED_IN_WINDOW_REASON });
  for (const pass of [1, 2]) {
    const flow = await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["map_sale"] }] }, layout: "overview" } });
    const sale = flow.pipelines.find((p: any) => p.template_id === "map_sale");
    // Refs are the inventory's: the routing default for Door knocking, the rule for Ads.
    const keyOf = new Map(inventory.entries.map((e: any) => [e.ref, e.source_key]));
    const routes = await client.request("GET", `/v1/automations/organizations/${orgId}/inventory`);
    for (const e of routes.entries) keyOf.set(e.ref, e.source_key);
    assert.deepEqual(sale.sources.map((s: any) => [s.id, s.count, s.to, s.routed, s.refs.map((ref: string) => keyOf.get(ref))]), [
      ["door", 1, { kind: "new_leads" }, false, ["intake:default:default"]],
      ["ads", 0, { kind: "stage", id: "map_sale:lead" }, true, ["intake:default:rule:ads_to_sale"]]
    ], `read ${pass}`);
    // Closing marks the sale won (its signed work's markWon): the won stage, so no separate Won; lost by hand before it.
    assert.equal(sale.won_stage_id, "map_sale:close");
    assert.deepEqual(sale.stages.find((s: any) => s.id === "map_sale:close").won, { count_30d: 0, value_cents: 0 });
    assert.deepEqual(sale.outcomes.map((o: any) => [o.kind, o.count, o.from]), [["cancelled", 1, ["map_sale:window"]], ["lost", 2, ["map_sale:lead", "map_sale:visit", "map_sale:claim"]]]);
    assert.equal(sale.lost.total, 3);
  }
});

test("editing a pipeline's stages from the map: permission, revision, push to running leads or not", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  await saveScopeTemplate(orgId, "default", salesTemplate() as any, { publicationAuthorId: userId });
  const { createProject } = await import("../projects/create.js");
  const { listPlanRecords, listNodeRecords } = await import("../work/storage.js");
  const project = await createProject(orgId, { data: { title: "Running lead", scope_template_id: "map_sale" } });
  const [plan] = await listPlanRecords(orgId, { project_id: project.id, sales: true });
  const nodesOf = async () => (await listNodeRecords(orgId, { plan_id: String(plan!.id) })).map(n => String(n.template_node_id));
  const before = await nodesOf();
  const mapOf = async () => (await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["map_sale"] }] } } })).pipelines.find((p: any) => p.template_id === "map_sale");
  let pipeline = await mapOf();
  assert.equal(pipeline.editable, true);
  const base = `/v1/crm/organizations/${orgId}/pipelines/map_sale`;
  assert.equal((await client.request("GET", `${base}/instances`)).open, 1, "one lead runs this pipeline");
  assert.equal(pipeline.open_count, 1, "the map counts the open leads for editors");
  assert.deepEqual(await client.request("GET", `${base}/instances?count_only=1`), { ok: true, open: 1 });

  // Insert after Visit, not pushed: the map shows it at once; the running lead keeps its version.
  const inserted = await client.request("POST", `${base}/stages`, { op: "insert_after", stage_id: "map_sale:visit", title: "Inspection", expected_revision: pipeline.revision });
  assert.match(inserted.stage_id, /^map_sale:stage_/);
  assert.equal(inserted.revision, pipeline.revision + 1);
  pipeline = await mapOf();
  assert.deepEqual(pipeline.stages.map((s: any) => [s.title, s.column]), [["New lead", 0], ["Visit", 1], ["Inspection", 2], ["Claim", 3], ["Closing", 4], ["Window", 5]]);
  assert.deepEqual(await nodesOf(), before, "not pushed: the lead's work is unchanged");

  // A stale revision is refused and changes nothing.
  const stale = await client.raw("POST", `${base}/stages`, { op: "rename", stage_id: "visit", title: "Old", expected_revision: inserted.revision - 1 });
  assert.equal(stale.statusCode, 409);
  assert.equal(JSON.parse(stale.body).code, "pipeline_changed");

  // A parallel stage beside Claim, pushed: the lead's plan gets the new stage and the inserted one.
  const parallel = await client.request("POST", `${base}/stages`, { op: "add_parallel", stage_id: "claim", title: "Permit", expected_revision: inserted.revision, apply_to_instances: "open" });
  assert.equal(parallel.instances.updated, 1);
  const after = await nodesOf();
  for (const id of [inserted.stage_id, parallel.stage_id].map((value: string) => value.split(":")[1]!)) assert.ok(after.includes(id), `pushed: ${id} is on the lead`);
  pipeline = await mapOf();
  const claim = pipeline.stages.find((s: any) => s.title === "Claim"), permit = pipeline.stages.find((s: any) => s.title === "Permit");
  assert.equal(claim.parallel_group, permit.parallel_group);
  assert.deepEqual(pipeline.stages.find((s: any) => s.title === "Closing").depends_on.sort(), [claim.id, permit.id].sort());

  // Rename and remove.
  const renamed = await client.request("POST", `${base}/stages`, { op: "rename", stage_id: parallel.stage_id, title: "Permits", expected_revision: parallel.revision });
  const removed = await client.request("POST", `${base}/stages`, { op: "remove", stage_id: inserted.stage_id, expected_revision: renamed.revision });
  pipeline = await mapOf();
  assert.deepEqual(pipeline.stages.map((s: any) => s.title), ["New lead", "Visit", "Claim", "Permits", "Closing", "Window"]);
  assert.equal(pipeline.revision, removed.revision);
  assert.deepEqual(pipeline.stages.find((s: any) => s.title === "Claim").depends_on, ["map_sale:visit"]);

  // Without the scope editor's permission: refused, and the map says so.
  const email = `viewer-${Date.now().toString(36)}@example.test`, password = "correct horse battery staple";
  await client.request("POST", `/v1/platform/organizations/${orgId}/users`, { data: { email, password, name: "Vera Viewer", status: "active", role: "viewer", send_invite: false } });
  const viewer = createSessionClient();
  await viewer.request("POST", "/v1/platform/auth/login", { email, password, organization_id: orgId });
  assert.equal((await viewer.raw("POST", `${base}/stages`, { op: "rename", stage_id: "visit", title: "x", expected_revision: removed.revision })).statusCode, 403);
  assert.equal((await viewer.raw("GET", `${base}/instances`)).statusCode, 403);
});

test("a result leaves a pipeline at a middle stage for another, and a routing rule enters a lead at a middle stage", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const exits = ["insurance_claim", "small_repair"];
  const exitRule = (status: string[]) => ({ match: "all", rules: [{ field: "payload.outcome_id", operator: "in", value: exits }, { field: "event.project_id", operator: "is_present" }, { field: "node.status", operator: "in", value: status }] });
  const leave = (completes: boolean) => [
    ...(completes ? [{ id: "exit_leaves", event: "crm.disposition.recorded", transition: "completed", conditions: exitRule(["ready", "active"]) }] : []),
    { id: "exit_skips", event: "crm.disposition.recorded", transition: "skipped", conditions: exitRule(["blocked", "pending"]) }];
  const handOff = (where: string) => ["insurance_claim:claim", "small_repair:fix"].map(pair => { const [outcome, template] = pair.split(":"); return {
    id: `${where}_${template}`, automation: "scopes.activateTemplate.v1", input: { template_id: template, instance_key: "x" },
    conditions: { match: "all", rules: [{ field: "payload.outcome_id", operator: "equals", value: outcome }] } }; });
  const node = (id: string, deps: string[] = [], extra: Record<string, unknown> = {}) => ({ id, title: id, terminology_key: "work.stage", completion_mode: "manual", ...(deps.length ? { depends_on: deps } : {}), ...extra });
  const sale = { id: "exit_sale", name: "Sale", category_ids: ["sales"], work_plan: { root_nodes: [{ id: "phase", title: "Sale", terminology_key: "work.phase", completion_mode: "all_children", children: [
    node("call"),
    node("visit", ["call"], { external_triggers: leave(true), automation_bindings: { onCompleted: handOff("visit") } }),
    node("quote", ["visit"], { external_triggers: leave(true), automation_bindings: { onCompleted: handOff("quote") } }),
    node("signed", ["quote"], { external_triggers: leave(false) })
  ] }] } };
  const simple = (id: string) => ({ id, name: id, work_plan: { root_nodes: [{ id: `${id}_phase`, title: id, terminology_key: "work.phase", completion_mode: "all_children", children: [node(`${id}_one`), node(`${id}_two`, [`${id}_one`])] }] } });
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  for (const template of [simple("claim"), simple("fix"), sale]) await saveScopeTemplate(orgId, "default", template as any, { publicationAuthorId: userId });
  const config = (await client.request("GET", `/v1/work/organizations/${orgId}/branches/default/config`)).configuration;
  await client.request("PUT", `/v1/work/organizations/${orgId}/branches/default/config`, { ...config, follow_ups: { ...config.follow_ups,
    outcomes: [...config.follow_ups.outcomes, { id: "insurance_claim", label: "Insurance claim", action: "none" }, { id: "small_repair", label: "Small repair", action: "none" }] } });
  // The map: a result leaves for the board it starts, never for the stage after (which it skips), and each stage lists it.
  const drawn = (await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["exit_sale"] }] }, layout: "overview" } })).pipelines[0];
  assert.deepEqual(drawn.edges, []);
  assert.deepEqual(drawn.exits.map((e: any) => [e.from, e.to.id, e.refs.length]).sort(), [["exit_sale:quote", "claim", 2], ["exit_sale:quote", "fix", 2], ["exit_sale:visit", "claim", 2], ["exit_sale:visit", "fix", 2]]);
  const visitList = drawn.stages.find((s: any) => s.id === "exit_sale:visit").automation_list;
  for (const exit of drawn.exits.filter((e: any) => e.from === "exit_sale:visit")) for (const ref of exit.refs) assert.ok(visitList.some((a: any) => a.ref === ref), `${ref} is on the board`);
  assert.deepEqual(visitList.filter((a: any) => a.trigger.event === "crm.disposition.recorded").map((a: any) => a.only_if).sort(), [
    "the result is “Insurance claim” or “Small repair” and the lead has not reached this stage", "the result is “Insurance claim” or “Small repair” and the lead is in this stage"]);

  const { createProject } = await import("../projects/create.js");
  const { listPlanRecords, listNodeRecords } = await import("../work/storage.js");
  const { transitionWorkNode } = await import("../work/service.js");
  const { drainWorkEvents } = await import("../work/engine.js");
  const state = async (projectId: string) => {
    await drainWorkEvents(); await drainWorkEvents();
    const plans = await listPlanRecords(orgId, { project_id: projectId });
    const salePlan = plans.find(plan => plan.template_id === "exit_sale")!;
    const nodes = await listNodeRecords(orgId, { plan_id: String(salePlan.id) });
    return { sale: String(salePlan.status), stages: Object.fromEntries(nodes.filter(n => String(n.terminology_key).endsWith("stage")).map(n => [n.template_node_id, n.status])),
      others: plans.filter(plan => plan.template_id !== "exit_sale").map(plan => plan.template_id).sort() };
  };
  const finish = async (projectId: string, stageId: string) => {
    const [plan] = await listPlanRecords(orgId, { project_id: projectId });
    const stage = (await listNodeRecords(orgId, { plan_id: String(plan!.id) })).find(n => n.template_node_id === stageId)!;
    await transitionWorkNode(orgId, String(stage.id), "completed", {});
  };

  // At the visit, "Insurance claim": the visit finishes, the rest of the sale is skipped, the claim starts.
  const one = await createProject(orgId, { data: { title: "Hail claim", scope_template_id: "exit_sale" } });
  await finish(one.id, "call");
  await client.request("POST", `/v1/crm/organizations/${orgId}/results`, { project_id: one.id, outcome_id: "insurance_claim", disposition: "met", channel: "visit" });
  assert.deepEqual(await state(one.id), { sale: "completed", stages: { call: "completed", visit: "completed", quote: "skipped", signed: "skipped" }, others: ["claim"] });

  // At the quote, "Small repair": the quote finishes, signing is skipped, the repair starts.
  const two = await createProject(orgId, { data: { title: "Small leak", scope_template_id: "exit_sale" } });
  await finish(two.id, "call"); await finish(two.id, "visit");
  await client.request("POST", `/v1/crm/organizations/${orgId}/results`, { project_id: two.id, outcome_id: "small_repair", disposition: "answered" });
  assert.deepEqual(await state(two.id), { sale: "completed", stages: { call: "completed", visit: "completed", quote: "completed", signed: "skipped" }, others: ["fix"] });

  // Any other result changes nothing.
  const three = await createProject(orgId, { data: { title: "Still deciding", scope_template_id: "exit_sale" } });
  await finish(three.id, "call");
  await client.request("POST", `/v1/crm/organizations/${orgId}/results`, { project_id: three.id, outcome_id: "follow_up", follow_up_at: new Date(Date.now() + 86400000).toISOString() });
  assert.deepEqual((await state(three.id)).stages, { call: "completed", visit: "ready", quote: "blocked", signed: "blocked" });

  // Routing: a lead from the free inspection form enters at the visit; the call is skipped.
  const { readIntakeRouting, saveIntakeRouting } = await import("../scopes/router.js");
  const routing = await readIntakeRouting(orgId, "default");
  await saveIntakeRouting(orgId, "default", { ...routing, default_template_id: "exit_sale", routing_mode: "formula", expected_revision: routing.revision, rules: [
    { id: "inspection", title: "Free inspections skip the call", entry: "scope", template_id: "exit_sale", stage_id: "visit", formula: { match: "all", conditions: [{ field: "lead_source.form_name", operator: "equals", value: "Free roof inspection" }] } }] });
  assert.equal((await readIntakeRouting(orgId, "default")).rules[0]!.stage_id, "visit", "the entry stage is kept");
  const { receiveLead } = await import("../leads/receive.js");
  const inspected = await receiveLead(orgId, { source: { kind: "web_form", provider: "Web form", form_name: "Free roof inspection" } as any, address: "9 Oak St", contacts: [{ name: "Ivy Inspect", phone: nextTestPhone() }] }) as any;
  const plain = await receiveLead(orgId, { source: { kind: "web_form", provider: "Web form", form_name: "Contact us" } as any, address: "10 Oak St", contacts: [{ name: "Pat Plain", phone: nextTestPhone() }] }) as any;
  const projectOf = (result: any) => String(result.project?.id || result.project_id);
  assert.deepEqual((await state(projectOf(inspected))).stages, { call: "skipped", visit: "ready", quote: "blocked", signed: "blocked" });
  assert.deepEqual((await state(projectOf(plain))).stages, { call: "ready", visit: "blocked", quote: "blocked", signed: "blocked" });
});

test("the referral partners preset: a contact board, its automations, writing a field from the board and from a rule", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { installReferralPartners, PARTNER_TAG } = await import("../crm/presets.js");
  assert.deepEqual(await installReferralPartners(orgId, userId), { field: true, rules: 3, views: 1 });
  assert.deepEqual(await installReferralPartners(orgId, userId), { field: false, rules: 0, views: 0 }, "applying again adds nothing");

  const { createContact, readContact } = await import("../contacts/records.js");
  const partner = await createContact(orgId, { name: "Dana Realtor", phone: nextTestPhone(), tags: [PARTNER_TAG], custom_field_values: { partner_stage: "introduced" } });
  await createContact(orgId, { name: "Not a partner", phone: nextTestPhone() });

  const views = await client.request("GET", `/v1/crm/organizations/${orgId}/views`);
  const board = views.views.find((v: any) => v.preset_key === "referral_partner_board");
  assert.equal(board.name, "Referral partners");
  assert.equal(board.definition.layout, "board");
  assert.equal(board.pinned, true);

  const query = await client.request("POST", `/v1/crm/organizations/${orgId}/query`, { view_id: board.id });
  assert.deepEqual(query.rows.map((r: any) => r.id), [partner.id]);
  const field = query.fields.find((f: any) => f.key === "cf.partner_stage");
  assert.equal(field.type, "select");
  assert.equal(field.writable, true);
  assert.equal(field.groupable, true);
  assert.equal(query.rows[0].revision, partner.revision);
  assert.equal(query.rows[0]["cf.partner_stage"], "introduced");

  const map = await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { view_id: board.id });
  const [pipeline] = map.pipelines;
  assert.equal(pipeline.id, "field:contacts:cf.partner_stage");
  assert.deepEqual(pipeline.stages.map((s: any) => [s.id, s.count]), [["new_partner", 0], ["introduced", 1], ["referring", 0], ["top_partner", 0], ["dormant", 0]]);
  assert.equal(pipeline.stages.find((s: any) => s.id === "introduced").automations.total, 1);
  assert.equal(pipeline.stages.find((s: any) => s.id === "dormant").automations.total, 1);
  assert.deepEqual(pipeline.edges.filter((e: any) => e.kind === "automatic").map((e: any) => `${e.from}>${e.to}`), [">new_partner"]);

  // The board writes the field through the published contact field writer, with the row's revision.
  const write = (revision: number, value: string) => client.raw("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, {
    action: "custom-fields.contact.write", version: "1", target: { scope: "organization", organizationId: orgId, id: partner.id },
    input: { values: { partner_stage: value }, expectedRevision: revision }, idempotencyKey: `move-${revision}-${value}`
  });
  const moved = await write(partner.revision, "referring");
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal((await readContact(orgId, partner.id)).custom_field_values.partner_stage, "referring");
  assert.ok((await write(partner.revision, "top_partner")).statusCode >= 400, "a stale revision is refused");

  // contacts.setField.v1 sets the field on the event's contact.
  const { registerBuiltinWorkAutomations } = await import("../work/automations/builtins.js");
  try { registerBuiltinWorkAutomations(); } catch { /* registered by the app */ }
  const { workAutomation } = await import("../work/registry.js");
  const setField = workAutomation("contacts.setField.v1")!;
  await setField({ event: { organization_id: orgId, type: "contact.updated" }, contact: { id: partner.id }, project: {}, plan: {}, node: {}, idempotencyKey: "k1" } as any, { field: "cf.partner_stage", value: "dormant" });
  assert.equal((await readContact(orgId, partner.id)).custom_field_values.partner_stage, "dormant");
  await assert.rejects(async () => await setField({ event: { organization_id: orgId }, contact: { id: partner.id }, project: {}, plan: {}, node: {}, idempotencyKey: "k2" } as any, { field: "no_such_field", value: "x" }));

  // The contact automations' moves: the tag rule enters New partner from no stage.
  const inventory = await client.request("GET", `/v1/automations/organizations/${orgId}/inventory?group=contacts`);
  const tagged = inventory.entries.find((e: any) => e.title === "Start new referral partners");
  assert.deepEqual(tagged.moves, [{ to: { kind: "field", field_key: "partner_stage", value: "new_partner", label: "Sets partner stage to “new_partner”" } }]);
  assert.ok(inventory.entries.filter((e: any) => e.group.kind === "contacts").every((e: any) => e.title && e.description));
});

test("collections built from the CRM's project fields equal those built from whole projects; counts equal /query totals", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  await saveScopeTemplate(orgId, "default", salesTemplate() as any, { publicationAuthorId: userId });
  const { createProject } = await import("../projects/create.js");
  const { upsertDocument, readDocument, listDocuments } = await import("../platform/storage.js");
  const records = await import("../crm/records.js");
  // Projects with the fields rows read, and others they do not (a report), some won, lost, merged or in departments.
  for (let i = 0; i < 6; i++) {
    const project = await createProject(orgId, { data: { title: `Lead ${i}`, scope_template_id: "map_sale" } });
    const data = (await readDocument(orgId, "projects", project.id)).data as Record<string, unknown>;
    await upsertDocument(orgId, "projects", { id: project.id, data: {
      ...data, address: `${i} Elm St`, customer_name: `Customer ${i}`, customer_phone: `+1513555010${i}`, tags: ["hail", `t${i}`],
      department_ids: i % 2 ? ["dept_a"] : [], lead_source: { kind: "web_form", source_id: "src_web", referrer_contact_id: i === 1 ? "contact_x" : "" },
      events: [{ id: `ev${i}`, title: "Inspection", event_type_default_id: "sales_appointment", start_at: new Date(Date.now() + (i - 3) * 86_400_000).toISOString(), status: "scheduled" }],
      proposals: i === 2 ? [{ id: "pr1", status: "signed", total_cents: 1234500 }] : [], won_at: i === 2 ? new Date().toISOString() : "",
      lost_at: i === 3 ? new Date().toISOString() : "", lost_reason: i === 3 ? "price" : "", merged_into: i === 5 ? "project_other" : "",
      custom_field_values: { roof: { layers: i } }, custom_field_schema: { fields: [{ path: "roof.layers", label: "Layers", type: "number" }] },
      feedback: i === 4 ? { rating: 5 } : {}, firstmeasure: { report: Array.from({ length: 50 }, (_, n) => ({ n })) }
    } });
  }
  const src = await records.crmSources(orgId);
  const whole = { ...src, projects: (await listDocuments(orgId, "projects")).map(d => ({ id: String(d.id), ...(d.data as object) })) };
  assert.ok(JSON.stringify(src.projects).length < JSON.stringify(whole.projects).length, "only the CRM's fields are read");
  for (const build of ["opportunityRows", "contactRows", "followUpRows", "appointmentRows"] as const) {
    assert.deepEqual(await records[build](src, null), await records[build](whole, null), build);
  }

  const views = (await client.request("GET", `/v1/crm/organizations/${orgId}/views`)).views as any[];
  const pinned = views.filter(v => v.pinned);
  assert.ok(pinned.length >= 2);
  const { counts } = await client.request("POST", `/v1/crm/organizations/${orgId}/counts`, { view_ids: [...pinned.map(v => v.id), "view_missing"] });
  for (const view of pinned) {
    const { total } = await client.request("POST", `/v1/crm/organizations/${orgId}/query`, { view_id: view.id, limit: 1, definition: { group_by: "" } });
    assert.equal(counts[view.id], total, view.name);
  }
  assert.equal("view_missing" in counts, false);

  // Built twice with nothing written: the same rows. After a write: the write shows (on PostgreSQL the project list is
  // reused while its fingerprint is unchanged).
  const query = () => client.request("POST", `/v1/crm/organizations/${orgId}/query`, { collection: "opportunities", limit: 100 });
  const first = await query();
  assert.deepEqual((await query()).rows, first.rows);
  const target = first.rows.find((row: any) => row.title === "Lead 0");
  const data = (await readDocument(orgId, "projects", target.project_id)).data as Record<string, unknown>;
  await upsertDocument(orgId, "projects", { id: target.project_id, data: { ...data, title: "Lead 0 renamed" } });
  assert.equal((await query()).rows.find((row: any) => row.project_id === target.project_id).title, "Lead 0 renamed");
  const { deleteDocument } = await import("../platform/storage.js");
  await deleteDocument(orgId, "projects", target.project_id);
  assert.equal((await query()).rows.some((row: any) => row.project_id === target.project_id), false);
});
