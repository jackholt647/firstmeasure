/**
 * Tells a named approver that a pay run waits for them, in the attention feed (platform/attention.ts): the bar at the
 * top and the pinned line in the bell. It is read from the pay runs each time, so there is one per request, and it is
 * gone as soon as they decide or the run is reopened, rejected or voided. Whoever asked is not told about their own run.
 */
import type { PlatformAuthContext } from "../platform/auth.js";
import { registerAttentionSource } from "../platform/attention.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { publishAttentionChanged } from "../platform/shell_events.js";
import { asArray, asObject, cleanText, listPayrollBatches, type JsonObject } from "./storage.js";

const approversOf = (approval: JsonObject) => asArray(approval.requested_approvers).map((entry) => cleanText(asObject(entry).user_id)).filter(Boolean);
const dayText = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export async function payRunApprovalNotices(orgId: string, auth?: PlatformAuthContext): Promise<JsonObject[]> {
  const features = auth?.capabilities?.effectiveByKey;
  if (!auth || features?.["apps.payroll"] !== true || features["payroll.pay_runs"] !== true) return [];
  const mayOpen = auth.appEntitlements.some((app) => app.id === "portal.payroll" && app.allowed && !app.offered);
  // Every open page asks for this feed, so only the headers of drafts are read: a run waiting for approval is one.
  return (await listPayrollBatches(orgId, { status: "draft", headers_only: true, limit: 200 })).flatMap((run) => {
    const approval = asObject(run.approval), asked = asObject(approval.submitted_by);
    if (cleanText(approval.status) !== "pending" || !approversOf(approval).includes(auth.userId) || cleanText(asked.user_id) === auth.userId) return [];
    if (asArray(approval.decisions).some((entry) => cleanText(asObject(entry).user_id) === auth.userId)) return [];
    return [{
      id: `attention_pay_run_${run.id}_${Date.parse(cleanText(approval.submitted_at)) || 0}`,
      key: "pay_run_approval",
      priority: 105,
      surfaces: ["topbar", "notification"],
      tone: "primary",
      state: "active",
      // No amount: the bar is on every page, on screens other people see.
      title: `Pay run ${dayText(run.pay_date)} needs your approval`,
      body: mayOpen ? `${cleanText(asked.name) || "Someone"} asked you to approve it.`
        : `${cleanText(asked.name) || "Someone"} asked you to approve it, but Payroll is not one of your apps. Ask them to turn it on for you in People, under App experience.`,
      cta_label: mayOpen ? "Open" : "",
      // The other places of Payroll are cleared, or the run would open behind whichever one was open last.
      frontend_action: mayOpen ? { route: { tab: "payroll", payrollRun: run.id, payrollView: null, payrollWhy: null, payrollWhyTab: null } } : {},
      created_at: cleanText(approval.submitted_at),
      dismissible: { topbar: true }
    }];
  });
}

/** After any step of a run's approval, the approvers' open pages read the feed again, and theirs and the asker's read Payroll again. */
export async function payRunApprovalChanged(orgId: string, run: JsonObject) {
  const approval = asObject(run.approval), people = [...approversOf(approval), ...approversOf(asObject(approval.prior))];
  if (!people.length) return;
  await publishAttentionChanged(orgId, people);
  const askers = [approval, asObject(approval.prior)].map((entry) => cleanText(asObject(entry.submitted_by).user_id)).filter(Boolean);
  // The step itself is saved: a page that misses this shows it when it next reads.
  await publishRealtimeEvent({ organization_id: orgId, topic: "published.payroll", user_ids: [...people, ...askers], payload: { action: "payroll.batch.action" } }).catch(() => null);
}

export function registerPayRunApprovalNotices() {
  registerAttentionSource("payroll_approvals", (orgId, ctx) => payRunApprovalNotices(orgId, ctx.auth));
}
