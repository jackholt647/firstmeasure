import assert from "node:assert/strict";
import { test } from "node:test";

import { anonymousClickId, applyFinancingStep, financingClickId, financingConfirmedAt, financingView, readFinancingClickId, type FinancingRecord } from "../financing/records.js";

const at = "2026-12-29T12:00:00.000Z";
const record = (patch: Partial<FinancingRecord> = {}) => ({ ...financingView({ id: "financing_" + "a".repeat(24), data: { project_id: "p1", offer_id: "o1", state: "opened", opened_at: at, history: [{ at, step: "opened", by: "homeowner" }] } }), ...patch });

test("a click id is letters and digits, and reads back", () => {
  const id = "financing_" + "0123456789abcdef01234567", click = financingClickId("org_9f-A", id);
  assert.match(click, /^[a-z0-9]+$/i);
  assert.deepEqual(readFinancingClickId(click), { orgId: "org_9f-A", id });
  assert.equal(readFinancingClickId(anonymousClickId("org_9f-A")), null);
  for (const bad of ["", "fzz", "org_1", click + "0", null]) assert.equal(readFinancingClickId(bad), null);
});

test("steps move forward and the same notice twice changes nothing", () => {
  const applied = applyFinancingStep(record(), { step: "applied", by: "lender", notice_id: "n1" }, at)!;
  assert.equal(applied.state, "applied");
  assert.equal(applyFinancingStep(applied, { step: "applied", by: "lender", notice_id: "n1" }, at), null);
  const funded = applyFinancingStep(applied, { step: "funded", by: "lender", notice_id: "n2" }, at)!;
  assert.equal(funded.state, "funded"); assert.equal(funded.funded_by, "lender");
  assert.equal(applyFinancingStep(funded, { step: "funded", by: "company" }, at), null);
});

test("a late applied notice never moves a funded record back", () => {
  const funded = applyFinancingStep(record(), { step: "funded", by: "lender", notice_id: "n2" }, at)!;
  const late = applyFinancingStep(funded, { step: "applied", by: "lender", notice_id: "n1" }, at)!;
  assert.equal(late.state, "funded"); assert.equal(late.applied_at, at);
});

test("only the lender's own funded notice can be reversed", () => {
  const lender = applyFinancingStep(record(), { step: "funded", by: "lender", notice_id: "n2" }, at)!;
  assert.equal(applyFinancingStep(lender, { step: "reversed", by: "lender", notice_id: "n2" }, at)!.state, "check");
  const byHand = applyFinancingStep(record(), { step: "funded", by: "homeowner" }, at)!;
  assert.equal(applyFinancingStep(byHand, { step: "reversed", by: "lender", notice_id: "n2" }, at), null);
});

test("put away stays away when funded later, and reopens where it was", () => {
  const closed = applyFinancingStep(record(), { step: "closed", by: "company", user_id: "u1" }, at)!;
  const funded = applyFinancingStep(closed, { step: "funded", by: "lender", notice_id: "n2" }, at)!;
  assert.equal(funded.state, "closed"); assert.equal(funded.funded_at, at);
  assert.equal(applyFinancingStep(funded, { step: "reopened", by: "company", user_id: "u1" }, at)!.state, "funded");
});

test("who said it was funded counts: the lender's word confirms the company's, and only theirs or the homeowner's lets a charge start", () => {
  const later = "2026-12-30T12:00:00.000Z";
  const company = applyFinancingStep(record(), { step: "funded", by: "company", user_id: "u1" }, at)!;
  assert.equal(financingConfirmedAt(company), "");
  const homeowner = applyFinancingStep(company, { step: "funded", by: "homeowner" }, later)!;
  assert.equal(homeowner.funded_by, "homeowner"); assert.equal(homeowner.funded_at, at, "when it was funded stays"); assert.equal(financingConfirmedAt(homeowner), later);
  assert.equal(applyFinancingStep(homeowner, { step: "funded", by: "company" }, later), null);
  const lender = applyFinancingStep(homeowner, { step: "funded", by: "lender", notice_id: "n2" }, later)!;
  assert.equal(lender.funded_by, "lender");
  const back = applyFinancingStep(lender, { step: "reversed", by: "lender", notice_id: "n2" }, later)!;
  assert.equal(back.state, "check"); assert.equal(financingConfirmedAt(back), "");
  const again = applyFinancingStep(back, { step: "funded", by: "homeowner" }, "2027-01-02T00:00:00.000Z")!;
  assert.equal(financingConfirmedAt(again), "2027-01-02T00:00:00.000Z", "counted from the newest word, not the one taken back");
});
