import { z } from "zod";
import { hasPermission } from "../platform/auth.js";
import { isCapabilityEnabled, saveCapabilityValues } from "../platform/capabilities.js";
import { forbidden } from "../platform/errors.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { ensurePayRuleSchema, listPayRules, PAY_RULE_KINDS, PAY_SCHEDULE_EARNING_KINDS } from "./pay-rules.js";
import { getPayrollDatabase } from "./storage.js";

/**
 * Kinds of pay an organization switches on (docs/architecture/pay-rules.md, "Kinds of pay offered"). Commission and
 * piece rate are organization switches, off until someone turns them on in Payroll settings or asks the assistant.
 * A switch decides what is *offered*: the kinds a pay rule, a pay schedule choice, an export or a payment made outside
 * a pay run can pick, read from `pay_rule_vocabulary`. It never stops a rule that already pays that kind: earnings
 * are never dropped or zeroed because a switch went off, and settings say which rules still pay.
 */
export const SWITCHED_PAY_KINDS = { commission: "payroll.commissions", piece_rate: "payroll.piece_rate" } as const;
export type SwitchedPayKind = keyof typeof SWITCHED_PAY_KINDS;
const ruleKind = (version: { definition?: unknown }) => String((version.definition as { kind?: unknown } | undefined)?.kind || "commission");

/** Pay rule kinds this organization offers now. */
export async function offeredPayKinds(orgId: string): Promise<string[]> {
  const off = new Set<string>();
  for (const [kind, key] of Object.entries(SWITCHED_PAY_KINDS)) if (!(await isCapabilityEnabled(orgId, key))) off.add(kind);
  return PAY_RULE_KINDS.filter((kind) => !off.has(kind));
}

/** Schedule choice kinds offered: the catch-all, the offered rule kinds, and clawbacks while commission is offered. */
export async function offeredScheduleKinds(orgId: string): Promise<string[]> {
  const offered = new Set(await offeredPayKinds(orgId));
  return PAY_SCHEDULE_EARNING_KINDS.filter((kind) => kind === "*" || offered.has(kind) || (kind === "clawback" && offered.has("commission")));
}

/** Each switch, whether it is on, and the active rules of its kind that have worked out someone's pay. */
export async function payKindSwitches(orgId: string) {
  await ensurePayRuleSchema();
  const used = new Set(((await getPayrollDatabase().prepare("SELECT DISTINCT rule_id FROM pay_rule_units WHERE organization_id=?").all(orgId)) as { rule_id: string }[]).map((row) => row.rule_id));
  const rules = (await listPayRules(orgId)).filter((rule) => rule.status === "active" && used.has(rule.id));
  const out = [];
  for (const [kind, capability] of Object.entries(SWITCHED_PAY_KINDS)) {
    const paying = rules.filter((rule) => rule.versions.some((version) => ruleKind(version) === kind)).map((rule) => ({ id: rule.id, name: rule.name }));
    out.push({ kind, capability, enabled: await isCapabilityEnabled(orgId, capability), rules_paying: paying });
  }
  return out;
}

export const payKindsSetSchema = z.object({ commission: z.boolean().optional(), piece_rate: z.boolean().optional() }).strict()
  .refine((value) => value.commission !== undefined || value.piece_rate !== undefined, "Say which kind of pay to turn on or off.");

/**
 * Turn commission or piece-rate pay on or off as the person, the way Money's payment setup turns on its own switch:
 * the capabilities route is for operators only. Turning one off is never refused and changes no earnings; the
 * answer lists the rules that keep paying that kind.
 */
export async function setPayKinds(ctx: PublicationContext, input: z.infer<typeof payKindsSetSchema>) {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !hasPermission(ctx.auth, "manage_payroll|manage_company_settings")) {
    throw forbidden("payroll_access", "You need to be able to manage payroll for this.");
  }
  const values: Record<string, boolean> = {};
  for (const [kind, key] of Object.entries(SWITCHED_PAY_KINDS)) {
    const wanted = input[kind as SwitchedPayKind];
    if (wanted !== undefined && (await isCapabilityEnabled(ctx.organizationId, key)) !== wanted) values[key] = wanted;
  }
  if (Object.keys(values).length) await saveCapabilityValues(ctx.organizationId, values);
  return { switches: await payKindSwitches(ctx.organizationId) };
}
