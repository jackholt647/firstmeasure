/** An organization on its own storage holding the Financials fixture, for tests that read it as different people. */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PlatformAuthContext } from "../../platform/auth.js";

export async function financialsOrg(org: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "financials-"));
  Object.assign(process.env, {
    NODE_ENV: "test", CONFIG_LIBRARY_SOURCE: "snapshot", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", OPENAI_API_KEY: "", PLATFORM_STORAGE_ROOT: path.join(root, "platform"),
    CRM_STORAGE_ROOT: path.join(root, "crm"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "fm", "index.sqlite")
  });
  const { createOrganization, patchOrganization, upsertDocument } = await import("../../platform/storage.js"), { connectFinancialsQuickBooks, saveFinancialsFixture } = await import("./financials-fixture.js"), { saveCapabilityValues } = await import("../../platform/capabilities.js");
  await createOrganization({ id: org, name: "Sample Roofing" } as never);
  await patchOrganization(org, { timezone: "America/New_York" });
  await upsertDocument(org, "users", { id: "fin_owner", data: { id: "fin_owner", name: "Riley Chen" } });
  await saveFinancialsFixture(org, "fin_owner");
  await connectFinancialsQuickBooks(org);
  await saveCapabilityValues(org, { "platform.expanded_access": true, "platform.money": true, "apps.crew": true, "crew.receipts": true, "crew.reimbursements": true });
  const as = (permissions: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ orgId: org, userId: "fin_owner", role: "member", permissions, branchId: "default", organization: {}, user: {}, accessProfile: { roles: [] }, ...more }) as unknown as PlatformAuthContext;
  return {
    /** Everything, a person who only reads money, and whoever else a test needs. */
    owner: as({ "*": true }, { role: "owner" }), reader: as({ view_financials: true }), as,
    close: async () => { await (await import("./platform-fixture.js")).closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => undefined); }
  };
}
