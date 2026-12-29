import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./platform-fixture.js";

/** The app, a signed-in owner and projects with signed proposals, for tests of what customers owe and pay. */
let app: any = null;

export function moneyFixture(name: string, env: Record<string, string> = {}) {
  let storageRoot = "";
  before(async () => {
    storageRoot = await mkdtemp(path.join(os.tmpdir(), `firstmate-${name}-`));
    Object.assign(process.env, {
      NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error",
      FORWARD_WEBHOOK_SECRET: "", FORWARD_PRIVATE_KEY: "", FORWARD_PUBLIC_KEY: "",
      PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"),
      CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
      MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"),
      FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
      FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
      PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
      ...env
    });
    const { buildApp } = await import("../../src/app.js");
    app = await buildApp();
    await app.ready();
  });
  after(async () => {
    await app?.close();
    await closePlatformFixtureStores();
    const { closeWorkforceDatabase } = await import("../../workforce/storage.js");
    await closeWorkforceDatabase();
    if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  });
}

/** The running app, for a request that is not a signed-in person's. */
export const moneyApp = () => app;

export function sessionClient() {
  const jar = new Map<string, string>();
  const raw = async (method: string, url: string, payload?: unknown): Promise<any> => {
    const csrf = decodeURIComponent(jar.get("fm_platform_session_csrf") || "");
    const response = await app.inject({
      method, url, payload,
      headers: { cookie: [...jar].map(([key, value]) => `${key}=${value}`).join("; "), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) }
    });
    for (const line of [response.headers["set-cookie"] ?? []].flat() as string[]) {
      const match = /^([^=]+)=([^;]*)/.exec(line);
      if (match?.[1]?.startsWith("fm_platform_session")) jar.set(match[1], match[2] || "");
    }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown): Promise<any> => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${String(response.body).slice(0, 600)}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  /** A request that must be refused: its error code. */
  const refused = async (method: string, url: string, payload?: unknown): Promise<string> => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode >= 400, `${method} ${url} should have been refused: ${String(response.body).slice(0, 300)}`);
    const body = JSON.parse(response.body);
    return String(body.error?.code || body.code || body.error || "");
  };
  return { raw, request, refused };
}

export type SessionClient = ReturnType<typeof sessionClient>;

export async function registerOwner(client: SessionClient, flags: Record<string, Record<string, boolean>> = {}) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `money-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Money Owner", company: "Money Test Roofing", organization_id: `org_money_${suffix}`
  });
  const orgId = String(data.organization.id);
  await enableExpandedPlatformFixture(orgId);
  const { saveGlobal } = await import("../../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: {
    platform: { expanded_access: true, proposals: true, money: true, materials: true, ...flags.platform },
    money: { merchant_processing: true, invoices: true, ...flags.money }
  } } }, { replace: false });
  return { orgId, userId: String(data.user.id) };
}

/** A project whose customer signed: a deposit (due now) and a final payment (due on completion). Dollars. */
export async function signedProject(client: SessionClient, orgId: string, projectId: string, amounts: { deposit: number; final: number; email?: string }) {
  const email = amounts.email ?? `${projectId}@example.test`;
  const contact = { id: `contact_${projectId}`, role: "customer", name: "Pat Customer", email, primary: true };
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, {
    data: { id: projectId, address: "42 Ledger Lane", title: `Roof ${projectId}` }, metadata: { kind: "platform_project" }
  });
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}/contacts`, { contacts: [contact] });
  const total = amounts.deposit + amounts.final;
  const created = await client.request("POST", `/v1/proposals/organizations/${orgId}/projects/${projectId}/proposals`, {
    title: "Money Proposal", contacts: [contact],
    editable: { title: "Money Proposal", pricing: { total }, pages: [
      { id: "pricing", kind: "pricing", lineItems: [{ label: "Roof", amount: total }] },
      { id: "signature", kind: "signature", depositAmount: amounts.deposit, completionAmount: amounts.final }
    ] }
  });
  const sent = await client.request("POST", `/v1/proposals/organizations/${orgId}/proposals/${created.proposal.id}/send`, {
    expected_revision: created.proposal.revision, recipients: [contact], include_pdf: false, include_portal: true
  });
  const { signLegacyProposalForTest } = await import("./signed-proposal.js");
  await signLegacyProposalForTest(String(sent.snapshot.delivery.public_token), "Pat Customer");
}

/** Records a check for what an invoice bills, on its amounts in order. */
export async function payInvoice(client: SessionClient, orgId: string, invoice: any, cents: number) {
  const { obligations } = await client.request("GET", `/v1/payments/organizations/${orgId}/projects/${invoice.project_id}/obligations`);
  const allocations: Array<{ obligation_id: string; amount_cents: number }> = [];
  let left = cents;
  for (const id of invoice.obligation_ids as string[]) {
    const obligation = obligations.find((item: any) => item.id === id);
    const amount = Math.min(left, Math.max(0, Number(obligation.amount_cents) - Number(obligation.allocated_cents || 0)));
    if (amount > 0) allocations.push({ obligation_id: id, amount_cents: amount });
    left -= amount;
  }
  return client.request("POST", `/v1/payments/organizations/${orgId}/payments`, { project_id: invoice.project_id, amount_cents: cents, method: { type: "check" }, allocations });
}

/** The simulated processor, approved, so a payment is a real processor charge. */
export async function boardMockMerchant(client: SessionClient, orgId: string) {
  await client.request("PATCH", `/v1/payments/organizations/${orgId}/merchant-config`, { provider: "mock" });
  const { getBoardingProvider } = await import("../../payments/providers/index.js");
  const boarding = (await getBoardingProvider(orgId))!;
  const application = await boarding.createApplication({
    processing_plan_id: "partppl_3HpoNDtV6PtzrHasDxATGCIww6m", external_account_id: orgId, company: { legal_name: "Money Test Roofing LLC" }
  });
  await boarding.submitApplication(application.id);
  await client.request("POST", `/v1/payments/organizations/${orgId}/merchant-mock/advance`, { application_id: application.id, to: "APPROVED" });
}
