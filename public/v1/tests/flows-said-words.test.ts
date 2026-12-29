import assert from "node:assert/strict";
import test from "node:test";
import { fill, fillSaid } from "../flows/effects.js";

// What a caller reads out never has a hole where a name is not known (GP-746); what is sent to a customer is as before.
test("a name nobody has is a blank to say by hand, only in words read out", () => {
  const line = "Hi, is this {{contact.first_name}}? This is {{user.first_name}} with {{organization.name}}. {{answers.day}}";
  const context = { answers: {}, contact: {}, user: { first_name: "Sam" }, organization: { name: "Summit" } };
  assert.equal(fillSaid(line, context), "Hi, is this ___? This is Sam with Summit. ");
  assert.equal(fillSaid(line, { ...context, contact: { first_name: "Alex" } }), "Hi, is this Alex? This is Sam with Summit. ");
  assert.equal(fill("Hi {{contact.first_name}}", context), "Hi ");
});
