import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ORG = "org_pay_kinds";

/*
 * docs/architecture/pay-rules.md, "Kinds of pay offered". Commission and piece rate are switches: off, they are not
 * offered anywhere pay is set up (the vocabulary, the export catalog), and turning one off never stops a rule that
 * already pays it. The switch is turned by a published action, as the person.
 */
test("commission and piece rate are offered only while their switches are on, and switching off drops no pay", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "pay-kinds-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite") });
  const core = await import("../platform/storage.js");
  const store = await import("../payroll/storage.js");
  const { seedSamplePayRules } = await import("../payroll/sample-pay-rules.js");
  const { saveCapabilityValues, effectiveCapabilities, isCapabilityEnabled } = await import("../platform/capabilities.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { invokeAction } = await import("../platform/publication/actions.js");
  const { readPublishedData } = await import("../platform/publication/providers.js");
  try {
    await core.createOrganization({ id: ORG, name: "Pay kinds" });
    await saveCapabilityValues(ORG, { "platform.expanded_access": true, "apps.payroll": true });
    (await import("../platform/publication/bootstrap.js")).initializePublication();
    const authFor = async (permissions: Record<string, boolean> = { manage_payroll: true }) => ({ orgId: ORG, userId: "owner", role: "member", permissions, applicationAccess: { management: { enabled: true, permissions: { "*": true } } }, capabilities: await effectiveCapabilities(ORG) }) as any;
    let auth = await authFor();
    const target = { scope: "organization" as const, organizationId: ORG };
    let key = 0;
    const act = (action: string, input: Record<string, unknown>) => invokeAction(userPublicationContext(auth, { mode: "command" }), { action, target }, input, { idempotencyKey: `kinds:${++key}` });
    const read = async (name: string) => {
      const result = await readPublishedData(userPublicationContext(auth), { provider: "payroll", export: name, target });
      if (result.status !== "ready") throw Error(`expected ${name}: ${JSON.stringify(result)}`);
      return result.value as any;
    };
    await seedSamplePayRules(ORG, { userId: "owner" });

    // Off by default: never offered, and no rule of either kind pays anyone yet.
    let vocabulary = await read("pay_rule_vocabulary");
    assert.deepEqual(vocabulary.earning_kinds, ["hourly", "salary", "reimbursement", "adjustment"]);
    assert.deepEqual(vocabulary.schedule_earning_kinds, ["*", "hourly", "salary", "reimbursement", "adjustment"], "no clawbacks without commission");
    assert.deepEqual(vocabulary.pay_kinds.map((item: any) => [item.kind, item.enabled, item.rules_paying.length]), [["commission", false, 0], ["piece_rate", false, 0]]);
    assert.equal(vocabulary.labels.earning_kinds.commission, "Commission", "every kind is still named");
    let catalog = await read("export_templates");
    assert.ok(!catalog.sources.some((source: any) => source.id === "pay.commission" || source.id === "pay.piece_rate"));
    assert.ok(!catalog.templates.some((template: any) => template.id === "commissions"), "the built-in Commission report is not offered");

    // Someone who does not manage payroll cannot turn one on.
    auth = await authFor({});
    await assert.rejects(() => act("payroll.payKinds.set", { commission: true }));
    auth = await authFor();

    // The person turns commission on: offered everywhere, with clawbacks.
    const on = await act("payroll.payKinds.set", { commission: true });
    assert.equal((on.value as any).switches.find((item: any) => item.kind === "commission").enabled, true);
    assert.equal(await isCapabilityEnabled(ORG, "payroll.commissions"), true);
    auth = await authFor();
    vocabulary = await read("pay_rule_vocabulary");
    assert.deepEqual(vocabulary.earning_kinds, ["hourly", "salary", "commission", "reimbursement", "adjustment"]);
    assert.ok(vocabulary.schedule_earning_kinds.includes("clawback"));
    catalog = await read("export_templates");
    assert.ok(catalog.sources.some((source: any) => source.id === "pay.commission") && !catalog.sources.some((source: any) => source.id === "pay.piece_rate"));
    assert.ok(catalog.templates.some((template: any) => template.id === "commissions"));

    // A commission rule worked out someone's pay. Turning commission off is not refused; the rule is named as still paying.
    const db = store.getPayrollDatabase();
    await db.prepare(`INSERT INTO pay_rule_units (organization_id, payee_type, payee_id, rule_id, unit_key, digest, status, evaluated_at) VALUES (?, 'organization_user', 'ana', 'estimator_commission_sold', 'p1', 'x', 'ok', ?)`).run(ORG, new Date().toISOString());
    const off = await act("payroll.payKinds.set", { commission: false });
    const commission = (off.value as any).switches.find((item: any) => item.kind === "commission");
    assert.deepEqual([commission.enabled, commission.rules_paying.map((rule: any) => rule.id)], [false, ["estimator_commission_sold"]]);
    assert.equal(Number(((await db.prepare("SELECT COUNT(*) AS n FROM pay_rule_units WHERE organization_id=?").get(ORG)) as any).n), 1, "nothing it worked out is touched");
    auth = await authFor();
    assert.ok(!(await read("pay_rule_vocabulary")).earning_kinds.includes("commission"));

    // Asking for nothing is refused rather than read as a change.
    await assert.rejects(() => act("payroll.payKinds.set", {}));
  } finally {
    await store.closePayrollDatabase().catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
