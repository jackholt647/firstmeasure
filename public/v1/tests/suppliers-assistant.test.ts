import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

type TestClient = ReturnType<typeof createSessionClient>;

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [
        sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "",
        csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""
      ].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    let data: any = null;
    try {
      data = response.body ? JSON.parse(response.body) : null;
    } catch {
      data = null;
    }
    return { statusCode: response.statusCode, body: response.body, data };
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.data;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-suppliers-assistant-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.WORK_SCHEDULER_DISABLED = "1";
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.OPENAI_API_KEY = "";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.MESSAGING_STORAGE_ROOT = path.join(storageRoot, "messaging");
  process.env.V1_LOG_LEVEL = "error";
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkDatabase } = await import("../work/storage.js");
  (await closeWorkDatabase());
  if (storageRoot) {
    try {
      await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error: any) {
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
    }
  }
});

async function registerOwner(client: TestClient) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `suppliers-owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Suppliers Test Owner",
    company: "Suppliers Assistant Test Org",
    organization_id: `org_suppliers_${suffix}`
  });
  await enableExpandedPlatformFixture(registered.organization.id);
  return { orgId: String(registered.organization.id), userId: String(registered.user?.id || ""), suffix };
}


test("the assistant's supplier tools and the supplier setup's data (GP-575 agentic supplier setup)", async () => {
  const owner = createSessionClient();
  const { orgId, userId } = await registerOwner(owner);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "platform.materials": true, "platform.pricebook": true });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  const { supplierTools } = await import("../materials/suppliers-assistant.js");
  const tool = (name: string) => supplierTools.find((entry) => entry.name === name)!;
  const run = (subject = "main"): any => ({ agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: subject, input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

  // A distributor and a person ("Joe down the street") are both suppliers, added by name; in the setup the picker redraws.
  const inSetup = run("agentic-flow:suppliers_setup");
  const added: any = await tool("suppliers_add").execute(inSetup, { suppliers: [{ name: "ABC Supply", order_email: "orders@abc.example" }, { name: "Joe", phone: "555-0100" }] });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(added.added.sort(), ["ABC Supply", "Joe"]);
  assert.ok(inSetup.renders.some((render: any) => render.widget === "supplier_picker" && render.open), "in the setup a new supplier shows in the picker");
  const joe = added.suppliers.find((row: any) => row.name === "Joe");
  assert.equal(joe.phone, "555-0100");
  assert.equal(added.suppliers.find((row: any) => row.name === "ABC Supply").order_email, "orders@abc.example");
  // The same name again is kept, never added twice.
  const again: any = await tool("suppliers_add").execute(run(), { suppliers: [{ name: "abc supply" }] });
  assert.deepEqual(again.added, []);
  assert.equal(again.suppliers.length, 2);
  // A bad email is refused with what to do.
  const bad: any = await tool("supplier_update").execute(run(), { supplier_id: joe.id, order_email: "joe at the corner" });
  assert.match(String(bad.error || bad.errors || JSON.stringify(bad)), /not an email/);
  const updated: any = await tool("supplier_update").execute(inSetup, { supplier_id: "Joe", delivery_fee: { amount: 40, free_above: 1000 } });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.deepEqual(updated.supplier.delivery_fee, { amount: 40, free_above: 1000 });

  // A product the price book does not have (from a price sheet) is added to it and priced for the supplier.
  const abc = added.suppliers.find((row: any) => row.name === "ABC Supply");
  const priced: any = await tool("supplier_prices_set").execute(inSetup, { supplier_id: abc.id, new_items: [{ name: "Test Architectural Shingle", unit: "bundle", cost: 38.5, sku: "TAS-1", category: "shingle_roofs" }] });
  assert.equal(priced.ok, true, JSON.stringify(priced));
  assert.ok(inSetup.renders.some((render: any) => render.widget === "supplier_prices" && render.set?.supplier_id === abc.id), "the price list opens on that supplier");
  const list: any = await tool("supplier_prices_read").execute(run(), { supplier_id: abc.id });
  const shingle = list.products.find((row: any) => row.name === "Test Architectural Shingle");
  assert.ok(shingle, JSON.stringify(list));
  assert.equal(shingle.cost, 38.5);
  assert.equal(shingle.sku, "TAS-1");
  // Typed costs only take price book ids; another supplier's costs can be copied; a product can be dropped.
  const unknown: any = await tool("supplier_prices_set").execute(run(), { supplier_id: abc.id, prices: [{ item_id: "not-an-item", cost: 1 }] });
  assert.match(JSON.stringify(unknown), /not price book item ids/);
  const copied: any = await tool("supplier_prices_set").execute(run(), { supplier_id: joe.id, copy_from_supplier: "ABC Supply" });
  assert.equal(copied.ok, true, JSON.stringify(copied));
  assert.equal((await tool("supplier_prices_read").execute(run(), { supplier_id: joe.id }) as any).products[0].cost, 38.5);
  await tool("supplier_prices_set").execute(run(), { supplier_id: joe.id, remove_item_ids: [shingle.item_id] });
  assert.equal((await tool("supplier_prices_read").execute(run(), { supplier_id: joe.id }) as any).products.length, 0);
  // A price sheet is read only from a file attached in the conversation.
  const noSheet: any = await tool("supplier_price_sheet_read").execute(run(), { supplier_id: abc.id });
  assert.match(JSON.stringify(noSheet), /No file is attached/);

  // The picker's data: the saved suppliers and the suggested ones, as the person.
  const { readPublishedData } = await import("../platform/publication/providers.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const status: any = await readPublishedData(userPublicationContext(ctx), { provider: "suppliers-setup", export: "status", target: { scope: "organization", organizationId: orgId } });
  assert.equal(status.status, "ready", JSON.stringify(status));
  assert.deepEqual(status.value.suppliers.map((row: any) => row.name).sort(), ["ABC Supply", "Joe"]);
  assert.ok(Array.isArray(status.value.suggestions));

  const removed: any = await tool("supplier_remove").execute(run(), { supplier_id: joe.id });
  assert.equal(removed.removed, "Joe");
  assert.deepEqual(((await tool("suppliers_read").execute(run(), {})) as any).suppliers.map((row: any) => row.name), ["ABC Supply"]);
});
