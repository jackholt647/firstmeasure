import assert from "node:assert/strict";
import test from "node:test";
import { documentWorkflowKind } from "../config-library/kinds/document-workflow.js";

// A ready-made call script (Templates › Workflows › New) says how it is shown and how its calls can end (GP-746).
const entry = (definition: Record<string, unknown>) => ({ name: "First call", status: "active", seeding: "on_request", purpose: "call_script", metadata: {}, pricebook_defaults: [], definition: {
  schema_version: 1, name: "First call", contract: { params: {}, outputs: {} }, layout: "cards", start: "hello", outcomes: [{ id: "booked", label: "Visit booked" }],
  steps: [{ id: "hello", title: "Say hello", sections: [{ id: "s1", items: [{ kind: "select", label: "Good time?", writes: "params.good_time", options: [{ value: "yes", label: "Yes", outcome: "booked" }] }] }] }], ...definition
} });
const problems = (value: unknown) => { const parsed = documentWorkflowKind.schema.safeParse(value); return parsed.success ? documentWorkflowKind.validate!(parsed.data as never, {} as never) : parsed.error.issues.map((issue) => issue.message); };

test("the library keeps a script's layout, start and outcomes, and checks them as any workflow's", () => {
  assert.deepEqual(problems(entry({ contract: { params: { good_time: { type: "string" } }, outputs: {} } })), []);
  assert.match(String(problems(entry({ layout: "carousel" }))), /layout/);
  assert.match(String(problems(entry({ outcomes: [{ id: "later" }] }))), /booked/);
  assert.ok(problems(entry({ colour: "red" })).length, "anything else is refused, as before");
});
