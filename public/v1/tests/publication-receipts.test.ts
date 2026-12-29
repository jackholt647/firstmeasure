import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

// GP-595: the assistant files receipts a person attached in its conversation through the published receipts.*
// actions, as that person and with the receipt routes' checks. Nobody's agent can approve a reimbursement.
test("receipt actions file a chat attachment as the person and never approve", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "publication-receipts-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"), OPENAI_API_KEY: "", PLATFORM_HEARTBEAT_DISABLED: "1" });
  const core = await import("../platform/storage.js");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { invokeAction, listActions } = await import("../platform/publication/actions.js");
  const { actOnReimbursementRequest } = await import("../payments/reimbursements.js");
  const org = "org_receipts_agent";
  try {
    await core.createOrganization({ id: org, name: "Receipts" });
    await saveCapabilityValues(org, { "platform.expanded_access": true, "platform.money": true, "crew.receipts": true, "crew.reimbursements": true });
    await core.upsertDocument(org, "projects", { id: "proj_assigned", data: { name: "Assigned job", events: [{ id: "ev1", kind: "project_work", assigned_user_ids: ["crew1"] }] } });
    await core.upsertDocument(org, "projects", { id: "proj_other", data: { name: "Other job", events: [] } });
    (await import("../platform/publication/bootstrap.js")).initializePublication();

    const profile = { roles: [], effective_permissions: {} } as any;
    const crew = (permissions: Record<string, boolean>, userId = "crew1"): any => ({ orgId: org, userId, identityId: `id_${userId}`, role: "member", branchId: "default", user: { id: userId, name: `Crew ${userId}` }, permissions, accessProfile: profile, capabilities: { effectiveByKey: {} } });
    const member = crew({ "crew.receipts.upload": true, "crew.reimbursements.request": true });
    const manager: any = { orgId: org, userId: "boss", identityId: "id_boss", role: "member", branchId: "default", user: { id: "boss", name: "Boss" }, permissions: { view_projects: true, manage_projects: true, view_financials: true, manage_project_billing: true, manage_payroll: true }, accessProfile: profile, capabilities: { effectiveByKey: {} } };
    const target = { scope: "organization" as const, organizationId: org };
    let key = 0;
    const invoke = async (auth: any, action: string, input: any = {}, id?: string) => (await invokeAction(userPublicationContext(auth, { executionKind: "agent", mode: "command" }), { action, target: { ...target, ...(id ? { id } : {}) } }, input, { idempotencyKey: `${action}:${++key}` })).value as any;
    // What the assistant's attachment route stores (assistant/api.ts): media owned by the person's conversation.
    const attach = async (userId: string, body: string) => (await core.storeMediaUpload(org, {
      bytes: Buffer.from(body), fileName: "receipt.txt", contentType: "text/plain", ownerType: "assistant_user", ownerId: userId,
      slot: "attachment", scope: "assistant_conversation", metadata: { thread_id: "thread_1" }, thumbnails: false, compression: false
    } as any)).id as string;

    await t.test("a crew member files their attachment on an assigned project and asks to be paid back", async () => {
      const mediaId = await attach("crew1", "North Supply\nReceipt #A-1\nTotal $42.10\n");
      const filed = await invoke(member, "receipts.file", { media_id: mediaId, project_id: "proj_assigned", reimbursement: { funding_source: "personal" } });
      assert.equal(filed.created, true);
      assert.equal(filed.receipt.project_id, "proj_assigned");
      assert.equal(filed.receipt.uploaded_by.user_id, "crew1");
      assert.equal(filed.receipt.total_cents, 4210);
      assert.deepEqual(filed.receipt.reimbursement, { status: "submitted", funding_source: "personal", amount_cents: 4210, project_id: "proj_assigned" });
      const stored = await (await import("../payments/expenses.js")).readReceipt(org, filed.receipt.id);
      const fileMedia = await core.readMediaMetadata(org, String((stored.file as any).media_id));
      assert.notEqual((stored.file as any).media_id, mediaId, "the receipt keeps its own copy with receipt privacy");
      assert.equal((fileMedia.owner as any).type, "organization_user");
      const mine = await invoke(member, "receipts.list");
      assert.deepEqual(mine.receipts.map((row: any) => row.id), [filed.receipt.id]);
    });

    await t.test("the crew member's agent cannot approve, and no published action approves", async () => {
      const ids = listActions().map((action) => action.id);
      assert.ok(ids.includes("receipts.file") && ids.includes("receipts.reimbursement.request"));
      const { publishedActionPermission } = await import("../platform/publication/permission-bundles.js");
      for (const id of ids.filter((id) => id.startsWith("receipts."))) assert.notEqual(publishedActionPermission(id), undefined, `${id} needs a permission bundle`);
      assert.equal(publishedActionPermission("receipts.receipt.categorize"), "manage_project_billing");
      assert.deepEqual(ids.filter((id) => /reimburs|receipt/i.test(id) && /approve|mark_?paid|review|act/i.test(id)), []);
      const [receipt] = (await invoke(member, "receipts.list")).receipts;
      await assert.rejects(actOnReimbursementRequest(org, receipt.id, { action: "approve" }, member), { code: "reimbursement_manage_forbidden" });
      await assert.rejects(invoke(member, "receipts.receipt.categorize", { target_keys: ["x"] }, receipt.id), { code: "publication_permission_denied" });
      await assert.rejects(invoke(member, "receipts.receipt.update", { total_cents: 1 }, receipt.id), { code: "publication_permission_denied" });
    });

    await t.test("upload permission, project assignment and attachment ownership are enforced", async () => {
      const mediaId = await attach("crew1", "Total $5.00\n");
      await assert.rejects(invoke(crew({ "crew.receipts.upload": false }), "receipts.file", { media_id: mediaId }), { code: "crew_permission_denied" });
      await assert.rejects(invoke(member, "receipts.file", { media_id: mediaId, project_id: "proj_other" }), { code: "crew_project_forbidden" });
      const someoneElses = await attach("crew2", "Total $9.00\n");
      await assert.rejects(invoke(member, "receipts.file", { media_id: someoneElses }), { code: "receipt_media_reuse_forbidden" });
      const noRequest = await invoke(crew({ "crew.receipts.upload": true, "crew.reimbursements.request": false }), "receipts.file", { media_id: mediaId, reimbursement: { funding_source: "personal" } });
      assert.equal(noRequest.receipt.reimbursement, null);
      assert.equal(noRequest.reimbursement_error.code, "crew_permission_denied");
    });

    await t.test("the office corrects, attaches and sees every receipt", async () => {
      const mediaId = await attach("boss", "Total $12.00\n");
      const filed = await invoke(manager, "receipts.file", { media_id: mediaId });
      assert.equal(filed.receipt.project_id, "");
      const assigned = await invoke(manager, "receipts.receipt.assignProject", { project_id: "proj_other" }, filed.receipt.id);
      assert.equal(assigned.receipt.project_id, "proj_other");
      const updated = await invoke(manager, "receipts.receipt.update", { total_cents: 1250, title: "Lumber" }, filed.receipt.id);
      assert.equal(updated.receipt.total_cents, 1250);
      assert.equal((await invoke(manager, "receipts.list", { everyone: true })).count, 3);
      const crewList = await invoke(member, "receipts.list", { everyone: true });
      assert.equal(crewList.count, 2);
      assert.ok(crewList.receipts.every((row: any) => row.uploaded_by.user_id === "crew1"), "a crew member only ever lists their own");
      await assert.rejects(invoke(member, "receipts.reimbursement.request", { funding_source: "personal" }, filed.receipt.id), { code: "receipt_forbidden" });
    });
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
