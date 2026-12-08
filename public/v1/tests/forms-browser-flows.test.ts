// The forms browser suite again with platform.flows_forms on: the embed plays each form as a flow (public_page style).
process.env.FORMS_TEST_FLOWS = "1";
await import("./forms-browser.test.ts");
