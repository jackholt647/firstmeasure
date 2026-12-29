import assert from "node:assert/strict";
import test from "node:test";

// How an app shows a collection, as data (config-library/kinds/collection_view.ts, docs/architecture/data-grid.md).
process.env.CONFIG_LIBRARY_SOURCE = "snapshot";
const { registerAllLibraryKinds } = await import("../config-library/kinds/index.js");
const { checkEntry } = await import("../config-library/writes.js");
const { libraryKind } = await import("../config-library/kinds.js");
const { initializePublication } = await import("../platform/publication/bootstrap.js");
registerAllLibraryKinds();
initializePublication();
const errors = (id: string, data: unknown) => checkEntry("collection_view", id, data, null).errors.join(" ");

const people = {
  title: "People", collection: "payroll.upcoming", layouts: ["list", "cards"], default_layout: "list",
  columns: [{ id: "name", priority: 0 }, { id: "*" }, { id: "total", priority: 0 }],
  sort: { id: "total", dir: "desc" },
  filters: { match: "all", rules: [{ field: "payee.type", operator: "equals", value: "organization_user" }] }
};

test("a view of a published collection is accepted, and pages may read it", () => {
  assert.equal(errors("payroll.people", people), "");
  assert.equal(errors("payroll.people", { title: "People", collection: "payroll.upcoming", columns: [{ id: "name" }] }), "", "only the columns are needed");
  assert.equal(libraryKind("collection_view")!.browser, true);
});

test("what it names must exist and agree with itself", () => {
  assert.match(errors("payroll.people", { ...people, collection: "payroll.nope" }), /not a published collection/);
  assert.match(errors("payroll.people", { ...people, default_layout: "map" }), /not one of its layouts/);
  assert.match(errors("payroll.people", { ...people, columns: [{ id: "name" }] }), /sorted by total/);
  assert.match(errors("payroll.people", { ...people, columns: [{ id: "name" }, { id: "name" }] }), /listed once/);
  assert.match(errors("payroll.people", { ...people, filters: { match: "all", rules: [{ field: "payee.type", operator: "looks_like", value: "x" }] } }), /not supported/);
});

test("it holds a view and nothing else: no labels, formulas or access", () => {
  assert.notEqual(errors("payroll.people", { ...people, permission: "manage_payroll" }), "");
  assert.notEqual(errors("payroll.people", { ...people, columns: [{ id: "name", label: "Who" }] }), "");
  assert.notEqual(errors("people", people), "", "the id names the app and the view");
});

const jobs = { title: "Losing money", icon: "fa-arrow-trend-down", order: 30, collection: "finance.jobs", filters: { result: "loss" }, columns: [{ id: "name" }, { id: "profit" }], sort: { id: "profit", dir: "asc" } };
const overdue = { title: "Overdue", collection: "finance.in", used: "scheduled", action: "remind_all", group: "party", filters: { direction: "in", types: ["invoice"], states: ["overdue"] }, columns: [{ id: "name" }, { id: "due" }, { id: "open" }], sort: { id: "due", dir: "asc" } };

test("the views of Financials are in the words of its own questions", () => {
  assert.equal(errors("finance.jobs.loss", jobs), "");
  assert.equal(errors("finance.in.overdue", overdue), "");
  assert.match(errors("finance.jobs.loss", { ...jobs, filters: { result: "sad" } }), /filters\.result/);
  assert.match(errors("finance.jobs.loss", { ...jobs, filters: { states: ["overdue"] } }), /filters/, "a records filter is not one of jobs");
  assert.match(errors("finance.jobs.loss", { ...jobs, columns: [{ id: "due" }] }), /not a column of jobs/);
  assert.match(errors("finance.jobs.loss", { ...jobs, sort: { id: "open", dir: "asc" } }), /cannot be sorted by open/);
  assert.match(errors("finance.jobs.loss", { ...jobs, action: "remind_all" }), /not for a list of jobs/);
  assert.match(errors("finance.in.overdue", { ...overdue, columns: [{ id: "margin" }] }), /not a column of money records/);
  assert.match(errors("finance.in.overdue", { ...overdue, filters: { state: "open" } }), /filters/);
  assert.match(errors("finance.out.overdue", overdue), /starts with finance\.in/);
});
