// The whole forms API suite again with platform.flows_forms on (flows-build-plan.md, phase 3, "Unchanged behaviour
// (forms)"): published forms served with their decoded flow and every submission replayed through flows/runs.ts must
// behave exactly as they do without it.
process.env.FORMS_TEST_FLOWS = "1";
await import("./forms-api.test.ts");
