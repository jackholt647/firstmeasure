import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./platform-fixture.js";

// For tests of Scheduling's settings (GP-786): a company of its own per test, with the published read and actions the
// pages and the assistant both use.
const dir = await mkdtemp(path.join(os.tmpdir(), "scheduling-settings-"));
Object.assign(process.env, {
  NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", APPOINTMENT_CONFIRMATIONS_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error",
  ...Object.fromEntries(["PLATFORM", "PRICEBOOK", "FIRSTMEASURE", "MESSAGING", "CRM"].map((one) => [`${one}_STORAGE_ROOT`, path.join(dir, one.toLowerCase())])), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "projects.sqlite")
});
after(async () => {
  (await import("../../work/storage.js")).closeWorkDatabase(); await (await import("../../appointments/storage.js")).closeAppointmentsDatabase();
  await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {});
});

let count = 0, call = 0;
export const HOUR = 3_600_000, DAY = 24 * HOUR;
export async function company(flags: Record<string, boolean> = {}) {
  const storage = await import("../../platform/storage.js"), org = `org_sched_settings_${++count}`;
  await storage.createOrganization({ id: org, name: "Harbor Roofing" });
  await enableExpandedPlatformFixture(org, { "platform.scheduling": true, ...flags });
  await storage.upsertDocument(org, "users", { id: "owner", data: { id: "owner", name: "Avery Lane", status: "active", branch_id: "default", roles: ["sales_appointments"] } });
  (await import("../../platform/publication/bootstrap.js")).initializePublication();
  const person = (extra: Record<string, unknown> = {}) => ({ orgId: org, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", organization: { data: {} }, user: { data: { name: "Avery Lane" } }, capabilities: { effectiveByKey: { "platform.scheduling": true, ...flags } }, ...extra }) as any;
  const context = async (auth: any, command = false) => (await import("../../platform/publication/context.js")).userPublicationContext(auth, command ? { mode: "command" } : undefined as never);
  const target = { scope: "organization" as const, organizationId: org };
  return {
    org, owner: person(), person,
    async read(exported = "current", auth = person()) { const found = await (await import("../../platform/publication/providers.js")).readPublishedData(await context(auth), { provider: "scheduling-settings", export: exported, target }) as any; return found.value ?? found; },
    async save(action: string, input: Record<string, unknown>, auth = person()) { return ((await (await import("../../platform/publication/actions.js")).invokeAction(await context(auth, true), { action: `scheduling.${action}`, target }, input, { idempotencyKey: `call-${++call}` })) as any).value; },
    async module() { return (await storage.readBranchModule(org, "default", "scheduling")).data as any; },
    async project(id: string, more: Record<string, unknown> = {}) {
      const { upsertProjectWithContacts } = await import("./project-contacts.js");
      await upsertProjectWithContacts(org, { id, data: { id, title: "Maple Street", branch_id: "default", status: "open", address: "12 Maple Street", contacts: [{ id: `contact_${id}`, name: "Dana Reyes", email: "dana@example.test", phone: "+12065551234", primary: true }], ...more } });
    },
    async visit(project: string, id: string, start: Date, more: Record<string, unknown> = {}) {
      const { saveProjectScheduleEvent } = await import("../../platform/api.js");
      return (await saveProjectScheduleEvent(org, project, person(), { branch_id: "default", event: { id, title: "Roof inspection", event_type_default_id: "sales_appointment", start_at: start.toISOString(), duration_minutes: 60, ...more } }) as any).event;
    }
  };
}
export const refused = (code: string | RegExp) => (error: any) => { assert.match(String(error?.code || ""), typeof code === "string" ? new RegExp(`^${code}$`) : code, String(error?.message)); return true; };

