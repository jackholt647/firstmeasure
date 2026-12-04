import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import pg from "pg";

import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

/**
 * Records found by a key that does not name their organization (docs/architecture/global-lookups.md): customer
 * document, proposal, feedback and portal links, a processor account, a lead import address. Each is one indexed read;
 * the old read of every organization runs only when the index misses before its backfill has completed, and says so.
 *
 * Runs on local files, and on PostgreSQL when TEST_POSTGRES_URL is set
 * (node tests/run-embedded-postgres.mjs tests/global-lookups.test.ts), where it also counts the queries.
 */
const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim();
const ORG_A = "org_lookup_alpha";
const ORG_B = "org_lookup_beta";
const FALLBACK = "global_lookup_fallback_scan";

let storageRoot = "";
let storage: typeof import("../platform/storage.js");
let lookups: typeof import("../platform/lookups.js");
let documents: typeof import("../documents/storage.js");
let proposals: typeof import("../proposals/storage.js");
let feedback: typeof import("../feedback/storage.js");
let merchants: typeof import("../payments/merchant_config.js");
let email: typeof import("../email/api.js");
let platformApi: typeof import("../platform/api.js");
let previews: typeof import("../documents/preview-links.js");
let database: typeof import("../src/database/postgres.js");

const scans: string[] = [];
const originalWarn = console.warn;

function sha256(value: string) { return createHash("sha256").update(value).digest("hex"); }

/** Forgets the index and that its backfill ever ran: the state of a database from before the index existed. */
async function forgetIndex() {
  if (databaseUrl) {
    await database.queryPostgres("DELETE FROM platform_lookups");
    await database.queryPostgres("DELETE FROM platform_control_documents WHERE namespace = 'configuration' AND id = 'global_lookups'");
  } else {
    await rm(path.join(storageRoot, "platform", "lookups"), { recursive: true, force: true });
    await rm(path.join(storageRoot, "platform", "config", "global_lookups.json"), { force: true });
  }
  lookups.resetLookupStateForTests();
}

async function indexRows() {
  if (!databaseUrl) return -1;
  return Number((await database.queryPostgres<{ n: string }>("SELECT count(*) AS n FROM platform_lookups")).rows[0]!.n);
}

/** Every kind of link and address, each resolved to the record it names. */
async function resolveEverything() {
  const snapshot = await documents.findPublicDocumentSnapshot("doc-token-alpha");
  assert.equal(snapshot.orgId, ORG_A);
  assert.equal(snapshot.snapshot.id, "snapshot_alpha");
  const preview = await documents.findPublicDocumentSnapshot(previews.previewDocumentToken("doc-token-alpha"));
  assert.equal(preview.snapshot.id, "snapshot_alpha");
  const byMetadata = await documents.findPublicDocumentSnapshot("doc-token-in-metadata");
  assert.equal(byMetadata.snapshot.id, "snapshot_metadata");

  const proposal = await proposals.findPublicProposalSnapshot("proposal-token-beta");
  assert.equal(proposal.orgId, ORG_B);
  assert.equal(proposal.snapshot.id, "proposal_snapshot_beta");

  const request = await feedback.findFeedbackRequestByToken("legacy-feedback-token");
  assert.equal(request.orgId, ORG_A);
  assert.equal(request.document.id, "feedback_alpha");

  const owner = await platformApi.findCustomerPortalByUuid("portal-uuid-alpha", false);
  assert.deepEqual([owner.orgId, owner.document.id, owner.access_mode], [ORG_A, "portal_alpha", "owner"]);
  const portalPreview = await platformApi.findCustomerPortalByUuid("portal-preview-alpha", true);
  assert.deepEqual([portalPreview.orgId, portalPreview.access_mode], [ORG_A, "owner"]);
  const guest = await platformApi.findCustomerPortalByUuid("psg_guest-token-alpha", false);
  assert.deepEqual([guest.orgId, guest.document.id, guest.access_mode, guest.guest?.id], [ORG_A, "portal_alpha", "guest", "guest_1"]);

  // One account named by its owner and by an organization that shares it.
  assert.equal((await merchants.findOrganizationByForwardIds({ account_id: "acct_shared" }))?.orgId, ORG_B);
  assert.equal((await merchants.findOrganizationByForwardIds({ account_id: "acct_shared" }, { organizationId: ORG_A }))?.orgId, ORG_A);
  assert.equal((await merchants.findOrganizationByForwardIds({ account_id: "acct_shared" }, { belongs: async (orgId) => orgId === ORG_A }))?.orgId, ORG_A);
  assert.equal((await merchants.findOrganizationByForwardIds({ application_id: "app_beta" }))?.orgId, ORG_B);
  assert.equal((await merchants.findOrganizationByForwardIds({ business_id: "biz_beta" }))?.orgId, ORG_B);

  const current = await email.findLeadAssignment(["someone@example.test", "Leads-Alpha@firstmatemail.com"]);
  assert.deepEqual([current?.orgId, current?.branchId, current?.email], [ORG_A, "default", "leads-alpha@firstmatemail.com"]);
  const earlier = await email.findLeadAssignment(["old-alpha@leads.example.test"]);
  assert.deepEqual([earlier?.orgId, earlier?.branchId], [ORG_A, "default"]);
}

/** A link the index knows but the record refuses: the stored record still decides, as it did in the scan. */
async function resolveRefused() {
  await assert.rejects(platformApi.findCustomerPortalByUuid("psg_revoked-guest-token", false), { code: "portal_share_unavailable" });
  // Lead import switched off for the organization: its address is known but takes no mail.
  assert.equal(await email.findLeadAssignment(["leads-beta@firstmatemail.com"]), null);
}

/** A link or address nothing has: each answers as it always did. */
async function resolveNothing() {
  await assert.rejects(documents.findPublicDocumentSnapshot("no-such-document-token"), { code: "document_snapshot_not_found" });
  await assert.rejects(documents.findPublicDocumentSnapshot("preview_no-such-preview"), { code: "document_snapshot_not_found" });
  await assert.rejects(proposals.findPublicProposalSnapshot("no-such-proposal-token"), { code: "proposal_snapshot_not_found" });
  await assert.rejects(feedback.findFeedbackRequestByToken("no-such-feedback-token"), { code: "feedback_request_not_found" });
  await assert.rejects(platformApi.findCustomerPortalByUuid("no-such-portal", false), { code: "portal_not_found" });
  await assert.rejects(platformApi.findCustomerPortalByUuid("psg_no-such-guest", false), { code: "portal_not_found" });
  assert.equal(await merchants.findOrganizationByForwardIds({ account_id: "acct_nobody" }), null);
  assert.equal(await email.findLeadAssignment(["nobody@example.test"]), null);
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-global-lookups-"));
  process.env.FIRSTMATE_ENV = "test";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.PLATFORM_SESSION_SECRET = "global-lookups-test-session-secret-0123456789";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  if (databaseUrl) {
    const reset = new pg.Client({ connectionString: databaseUrl });
    await reset.connect();
    await reset.query("DROP SCHEMA IF EXISTS public CASCADE");
    await reset.query("CREATE SCHEMA public");
    await reset.end();
    process.env.FIRSTMEASURE_DATABASE_MODE = "postgres";
    process.env.DATABASE_URL = databaseUrl;
    process.env.POSTGRES_POOL_MAX = "2";
    process.env.POSTGRES_AUTO_MIGRATE = "false";
  }
  console.warn = (...values: unknown[]) => {
    try {
      const line = JSON.parse(String(values[0]));
      if (line?.event === FALLBACK) { scans.push(String(line.lookup)); return; }
    } catch { /* not ours */ }
    originalWarn(...values);
  };
  [storage, lookups, documents, proposals, feedback, merchants, email, platformApi, previews, database] = await Promise.all([
    import("../platform/storage.js"), import("../platform/lookups.js"), import("../documents/storage.js"), import("../proposals/storage.js"),
    import("../feedback/storage.js"), import("../payments/merchant_config.js"), import("../email/api.js"), import("../platform/api.js"),
    import("../documents/preview-links.js"), import("../src/database/postgres.js")
  ]);

  // Beta sorts after Alpha by name, as listOrganizations orders them.
  await storage.createOrganization({ id: ORG_A, name: "Alpha Roofing" });
  await storage.createOrganization({ id: ORG_B, name: "Beta Exteriors" });
  await enableExpandedPlatformFixture(ORG_A, { "platform.lead_import": true, "email.inbound_lead_import": true });

  await documents.saveDocumentSnapshot(ORG_A, "snapshot_alpha", { id: "snapshot_alpha", document_id: "document_alpha", public_token: "doc-token-alpha" });
  await storage.upsertDocument(ORG_A, "document_snapshots", { id: "snapshot_metadata", data: { id: "snapshot_metadata", document_id: "document_two" }, metadata: { public_token: "doc-token-in-metadata" } });
  await storage.upsertDocument(ORG_B, "proposal_snapshots", { id: "proposal_snapshot_beta", data: { id: "proposal_snapshot_beta", delivery: { public_token: "proposal-token-beta" } } });
  await storage.upsertDocument(ORG_A, "feedback_requests", { id: "feedback_alpha", data: { public_token: "legacy-feedback-token" } });
  await storage.upsertDocument(ORG_A, "customer_portals", {
    id: "portal_alpha",
    data: {
      public_uuid: "portal-uuid-alpha",
      preview_uuid: "portal-preview-alpha",
      guest_links: [
        { id: "guest_1", token_hash: sha256("psg_older-guest-token"), token_hashes: [sha256("psg_guest-token-alpha")] },
        { id: "guest_2", token_hash: sha256("psg_revoked-guest-token"), revoked_at: "2026-01-01T00:00:00.000Z" }
      ]
    }
  });
  await storage.upsertDocument(ORG_A, "payment_merchant_config", { id: "default", data: { provider: "forward", forward: { account_id: "acct_shared", shared_account: true } } });
  await storage.upsertDocument(ORG_B, "payment_merchant_config", { id: "default", data: { provider: "forward", forward: { account_id: "acct_shared", application_id: "app_beta", business_id: "biz_beta" } } });
  await storage.saveBranchModule(ORG_A, "default", "lead_import", { data: { enabled: true, inbound_email: "leads-alpha@firstmatemail.com", legacy_inbound_emails: ["old-alpha@leads.example.test"] } }, { replace: true });
  await storage.saveBranchModule(ORG_B, "default", "lead_import", { data: { enabled: true, inbound_email: "leads-beta@firstmatemail.com" } }, { replace: true });
});

after(async () => {
  console.warn = originalWarn;
  await closePlatformFixtureStores();
  if (databaseUrl) await database.closePostgresPools();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("a record is found by the row written with it, without reading every organization", async () => {
  scans.length = 0;
  await resolveEverything();
  // The backfill has not run, so any miss would have scanned and said so.
  assert.deepEqual(scans, []);
});

test("before the backfill completes, a miss falls back to the scan and logs it", async () => {
  await forgetIndex();
  scans.length = 0;
  await resolveEverything();
  for (const name of ["document_snapshot", "proposal_snapshot", "feedback_request", "customer_portal", "forward_merchant", "lead_import_address"]) {
    assert.ok(scans.includes(name), `${name} fell back to its scan`);
  }
  scans.length = 0;
  await resolveNothing();
  await resolveRefused();
  assert.equal(scans.length, 10, "each unknown or refused link scanned while the backfill was outstanding");
});

test("the backfill writes the rows of records stored before the index, and can run again", async () => {
  await forgetIndex();
  const first = await lookups.runLookupBackfill({ markComplete: false, batchSize: 1 });
  assert.equal(first.completed, false);
  assert.equal(first.organizations, 2);
  assert.ok(first.rows >= 14, `rows written: ${first.rows}`);
  const rows = await indexRows();
  const second = await lookups.runLookupBackfill({ markComplete: false });
  assert.deepEqual([second.organizations, second.records, second.rows], [first.organizations, first.records, first.rows]);
  assert.equal(await indexRows(), rows, "a second run adds nothing");
  assert.equal(await lookups.lookupsBackfilled(), false, "a rehearsal does not end the fallback");

  scans.length = 0;
  await resolveEverything();
  assert.deepEqual(scans, [], "every record is found from its backfilled row");
});

test("once the backfill is complete an unknown token is one indexed read, never a scan", async () => {
  await forgetIndex();
  assert.equal((await lookups.runLookupBackfill()).completed, true);
  assert.equal(await lookups.lookupsBackfilled(), true);
  scans.length = 0;
  await resolveEverything();
  await resolveNothing();
  await resolveRefused();
  assert.deepEqual(scans, []);

  // A record stored after the backfill is found by the row written with it.
  await storage.upsertDocument(ORG_B, "proposal_snapshots", { id: "proposal_snapshot_lost", data: { id: "proposal_snapshot_lost", delivery: { public_token: "proposal-token-lost" } } });
  assert.equal((await proposals.findPublicProposalSnapshot("proposal-token-lost")).snapshot.id, "proposal_snapshot_lost");

  if (!databaseUrl) return;
  const unknown: Array<[string, () => Promise<unknown>]> = [
    ["proposal", () => proposals.findPublicProposalSnapshot("no-such-proposal-token")],
    ["feedback", () => feedback.findFeedbackRequestByToken("no-such-feedback-token")],
    ["portal", () => platformApi.findCustomerPortalByUuid("no-such-portal", false)],
    ["guest link", () => platformApi.findCustomerPortalByUuid("psg_no-such-guest", false)],
    ["merchant", () => merchants.findOrganizationByForwardIds({ account_id: "acct_nobody", application_id: "app_nobody", business_id: "biz_nobody" })],
    ["lead address", () => email.findLeadAssignment(["nobody@example.test", "nobody-else@example.test"])],
    ["preview", () => documents.findPublicDocumentSnapshot("preview_no-such-preview")]
  ];
  for (const [name, read] of unknown) {
    const { usage } = await database.measurePostgresUsage(() => read().catch(() => null), { keepStatements: true });
    assert.equal(usage.queries, 1, `${name}: ${JSON.stringify(usage.statements)}`);
    assert.ok(usage.statements!.some((statement) => statement.includes("platform_lookups")), `${name} read the index`);
  }
  // A document link also asks the signing store whether it is a signing invitation; it still reads no organization.
  const { usage } = await database.measurePostgresUsage(() => documents.findPublicDocumentSnapshot("no-such-document-token").catch(() => null), { keepStatements: true });
  assert.ok(usage.queries <= 2, JSON.stringify(usage.statements));
  assert.ok(!usage.statements!.some((statement) => /platform_organizations ORDER BY|FROM platform_documents/.test(statement)), JSON.stringify(usage.statements));
});

test("a record's rows follow it: a new link replaces the old one, and a deleted record is not found", async () => {
  await documents.saveDocumentSnapshot(ORG_B, "snapshot_beta", { id: "snapshot_beta", document_id: "document_beta", public_token: "first-link" });
  assert.equal((await documents.findPublicDocumentSnapshot("first-link")).orgId, ORG_B);
  await documents.saveDocumentSnapshot(ORG_B, "snapshot_beta", { id: "snapshot_beta", document_id: "document_beta", public_token: "second-link" });
  await assert.rejects(documents.findPublicDocumentSnapshot("first-link"), { code: "document_snapshot_not_found" });
  assert.equal((await documents.findPublicDocumentSnapshot("second-link")).snapshot.id, "snapshot_beta");
  assert.deepEqual(await storage.findLookups([{ kind: "document_snapshot_token", key: sha256("first-link") }]), []);
  await storage.deleteDocument(ORG_B, "document_snapshots", "snapshot_beta");
  await assert.rejects(documents.findPublicDocumentSnapshot("second-link"), { code: "document_snapshot_not_found" });
  assert.deepEqual(await storage.findLookups([{ kind: "document_snapshot_token", key: sha256("second-link") }]), []);

  // A regenerated lead address: mail to the old one no longer reaches the branch.
  await enableExpandedPlatformFixture(ORG_B, { "platform.lead_import": true, "email.inbound_lead_import": true });
  assert.equal((await email.findLeadAssignment(["leads-beta@firstmatemail.com"]))?.orgId, ORG_B);
  await storage.saveBranchModule(ORG_B, "default", "lead_import", { data: { enabled: true, inbound_email: "leads-beta-2@firstmatemail.com", legacy_inbound_emails: [] } }, { replace: true });
  assert.equal(await email.findLeadAssignment(["leads-beta@firstmatemail.com"]), null);
  assert.equal((await email.findLeadAssignment(["leads-beta-2@firstmatemail.com"]))?.orgId, ORG_B);

  // A deleted organization's rows are never returned.
  await storage.createOrganization({ id: "org_lookup_gone", name: "Gone Gutters" });
  await storage.upsertDocument("org_lookup_gone", "proposal_snapshots", { id: "proposal_gone", data: { delivery: { public_token: "gone-token" } } });
  assert.equal((await proposals.findPublicProposalSnapshot("gone-token")).orgId, "org_lookup_gone");
  await storage.deleteOrganization("org_lookup_gone");
  assert.deepEqual(await storage.findLookups([{ kind: "proposal_snapshot_token", key: sha256("gone-token") }]), []);
});

test("an organization's price book is read by its id, with the manifests the full list gives", async () => {
  const pricebook = await import("../pricebook/storage.js");
  assert.deepEqual(await pricebook.listOrganizationPricebookManifests(ORG_A), []);
  await pricebook.getOrganizationPricebook(ORG_A);
  await pricebook.getOrganizationPricebook(ORG_B);
  const all = await pricebook.listPricebookManifests();
  for (const orgId of [ORG_A, ORG_B]) {
    const expected = all.filter((manifest) => String((manifest.organization_ref as { id?: string }).id ?? "") === orgId);
    assert.equal(expected.length, 1);
    assert.deepEqual(await pricebook.listOrganizationPricebookManifests(orgId), expected);
  }
  assert.deepEqual(await pricebook.listOrganizationPricebookManifests("org_without_a_price_book"), []);
  if (!databaseUrl) return;
  const { usage } = await database.measurePostgresUsage(() => pricebook.listOrganizationPricebookManifests(ORG_A), { keepStatements: true });
  assert.equal(usage.queries, 1, JSON.stringify(usage.statements));
});

test("organizations with autopay enrollments are named by one read", async () => {
  assert.deepEqual(await storage.listOrganizationIdsWithDocuments("payment_autopay"), []);
  await storage.upsertDocument(ORG_B, "payment_autopay", { id: "enrollment_1", data: { project_id: "project_1" } });
  assert.deepEqual(await storage.listOrganizationIdsWithDocuments("payment_autopay"), [ORG_B]);
  await storage.upsertDocument(ORG_A, "payment_autopay", { id: "enrollment_2", data: { project_id: "project_2" } });
  assert.deepEqual(await storage.listOrganizationIdsWithDocuments("payment_autopay"), [ORG_A, ORG_B]);
  if (!databaseUrl) return;
  const { usage } = await database.measurePostgresUsage(() => storage.listOrganizationIdsWithDocuments("payment_autopay"));
  assert.equal(usage.queries, 1);
  const autopay = await import("../payments/autopay.js");
  assert.deepEqual(await autopay.runAutopayTick({ now: new Date("2026-12-04T00:00:00.000Z") }), { organizations: 2, skipped: false });
});
