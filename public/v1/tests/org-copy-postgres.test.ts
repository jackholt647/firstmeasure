import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// docs/architecture/signup-journey.md, "Copying an organization": a demo company copied in bulk is the same company
// (every store's rows, documents, revisions that verify, signatures that verify, media), with new logins, and nothing
// mutable shared with the source or another copy. PostgreSQL only:
//   node tests/run-embedded-postgres.mjs tests/org-copy-postgres.test.ts   (DEMO_LIMIT to vary the company's size)
test("an organization copies exactly into a new one, with new logins, and shares nothing mutable", { skip: !process.env.TEST_POSTGRES_URL, timeout: 3_600_000 }, async () => {
  const url = String(process.env.TEST_POSTGRES_URL);
  const root = await mkdtemp(path.join(os.tmpdir(), "org-copy-pg-"));
  Object.assign(process.env, Object.fromEntries(["PLATFORM", "PRICEBOOK", "SIGNUP_SANDBOX", "MESSAGING", "CHANNELS", "CALLS"].map((key) => [key + "_STORAGE_ROOT", path.join(root, key.toLowerCase())])));
  Object.assign(process.env, { FIRSTMATE_ENV: "test", NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", PLATFORM_SESSION_SECRET: "org-copy-test-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"),
    FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: url, DATABASE_ADMIN_URL: url, POSTGRES_POOL_MAX: "24", POSTGRES_AUTO_MIGRATE: "true", POSTGRES_ALLOW_EMPTY_IMPORT: "true", FIRSTMEASURE_JOB_WORKERS: "0" });
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext: ctx } = await signup.createTestInstance("swf_instant_full_org");
  const { ensureDemoHistoryFeatures } = await import("../development/demo-history/features.js");
  await ensureDemoHistoryFeatures(ctx);
  const { generateDemoHistory } = await import("../development/demo-history/run.js");
  const built = Date.now();
  const history = await generateDemoHistory(ctx, { limit: Number(process.env.DEMO_LIMIT || 12), concurrency: 1 });
  console.log("BUILT", Math.round((Date.now() - built) / 1000) + "s", "failures", JSON.stringify(history.failures).slice(0, 600));

  // A FirstMeasure order on one project, as demo-reports attaches one: the order owned by the organization, its files
  // (the saved editor state names the order), and the project's link with the report URLs.
  const fm = await import("../firstmeasure/storage.js");
  const storageEarly = await import("../platform/storage.js");
  const orderId = "a1b2c3d4e5f6a7b8c9d0e1f200000000";
  const linkedProject = (await storageEarly.listDocuments(ctx.orgId, "projects"))[0]!;
  await fm.createProject({ id: orderId, address: "1 Copy Test Way, Cincinnati, OH", project_type: "residential", lat: 39.1, lng: -84.5, organization_ref: { id: ctx.orgId }, owner_ref: { id: ctx.userId, email: ctx.identity?.email || "" }, issuer: { name: "Owner", email: ctx.identity?.email || "" }, status: "development_copying", report_mode: "full" });
  const reportPdf = Buffer.from("%PDF-1.4 copy test report");
  await fm.saveArtifact(orderId, "Report.pdf", reportPdf);
  await fm.saveArtifact(orderId, "pdf_state.json", JSON.stringify({ folderId: orderId, pages: [] }));
  const reportUrl = `/v1/firstmeasure/projects/${orderId}/artifacts/Report.pdf`;
  await storageEarly.upsertDocument(ctx.orgId, "projects", { id: String(linkedProject.id), data: { ...(linkedProject.data as Record<string, unknown>), measurement_project_id: orderId, measurement_project: { id: orderId, folder: orderId, status: "completed", report_url: reportUrl }, report_url: reportUrl } }, { replace: true });

  const { copyOrganization, deleteOrganizationData } = await import("../platform/org-copy/copy.js");
  const { TABLE_RULES, COLLECTION_RULES } = await import("../platform/org-copy/rules.js");
  const { hashPassword, loginPlatformIdentity } = await import("../platform/auth.js");
  const { queryPostgres } = await import("../src/database/postgres.js");
  const storage = await import("../platform/storage.js");
  const source = ctx.orgId;
  const ownerHash = await hashPassword("owner-password-1");
  const otherHash = await hashPassword("nobody-knows-this");
  // The first copy writes on several connections at once; the second on the reading connection alone.
  const copy = (tag: string, connections?: number) => copyOrganization(source, {
    ownerIdentityId: ctx.identityId, connections,
    login: (person) => person.isOwner ? { email: `owner-${tag}@copy.test`, password_hash: ownerHash, password_algo: "bcrypt" } : { email: person.email.replace("@", `+${tag}@`), password_hash: otherHash, password_algo: "bcrypt" }
  });

  const first = await copy("a");
  console.log("COPY ms", first.ms, "timings", JSON.stringify(first.timings), "objects", first.objects);
  assert.equal(first.timings.writers, 3, "written on three connections");
  console.log("ROWS", JSON.stringify(first.rows));
  const target = first.org_id;

  // Every copied table holds as many of the copy's rows as of the source's.
  const tables = (await queryPostgres(`SELECT c.relname AS name, array_agg(a.attname::text) AS columns FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 WHERE n.nspname = current_schema() AND c.relkind = 'r' GROUP BY c.relname`)).rows as Array<{ name: string; columns: string[] }>;
  const counted = async (orgId: string) => {
    const out: Record<string, number> = {};
    for (const table of tables) {
      const rule = TABLE_RULES[table.name];
      if (rule?.copy !== "copy" || (rule as { where?: string }).where || table.name === "platform_documents") continue;
      const column = ["organization_id", "org_id", "owner_org_id"].find((name) => table.columns.includes(name));
      if (!column) continue;
      const n = Number((await queryPostgres(`SELECT count(*)::int AS n FROM "${table.name}" WHERE "${column}" = $1`, [orgId])).rows[0]!.n);
      if (n) out[table.name] = n;
    }
    // Documents, collection by collection: the ones with a copy rule.
    for (const row of (await queryPostgres("SELECT collection, count(*)::int AS n FROM platform_documents WHERE organization_id = $1 GROUP BY collection", [orgId])).rows) {
      if (COLLECTION_RULES[row.collection]?.copy === "copy") out[`documents:${row.collection}`] = Number(row.n);
    }
    return out;
  };
  const before = await counted(source);
  const ledgerless = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).filter(([name]) => name !== "document_signing_ledger"));
  assert.deepEqual(ledgerless(await counted(target)), ledgerless(before), "the copy has every row the source has");
  assert.ok((before["documents:projects"] || 0) > 5 && (before.work_events || 0) > 50, "a real company was copied");

  // People: the same users, each with a new login, and the owner signs in with theirs.
  const users = await storage.listDocuments(target, "users");
  assert.equal(users.length, (await storage.listDocuments(source, "users")).length);
  for (const user of users) {
    const identityId = String((user.data as Record<string, unknown>).identity_id || "");
    if (!identityId) continue;
    const identity = await storage.readIdentity(identityId);
    assert.ok(first.identities.some((entry) => entry.id === identityId), `${identityId} is a login the copy made`);
    assert.deepEqual((identity.memberships as Array<Record<string, unknown>>).map((entry) => entry.organization_id), [target]);
  }
  const owner = await loginPlatformIdentity({ email: "owner-a@copy.test", password: "owner-password-1", organizationId: target });
  assert.equal(owner.orgId, target);
  assert.equal((await storage.readOrganization(target) as Record<string, unknown>).id, target);

  // Same settings and flags (agents on where the source has them).
  const flags = (orgId: string) => storage.readGlobal(orgId).then((global) => JSON.stringify((global.data as Record<string, unknown>).app_flags || {}));
  assert.equal(await flags(target), await flags(source));

  // Document revisions rebuild and verify in the copy.
  const { reconstructRevision } = await import("../documents/versions/history.js");
  const heads = (await queryPostgres("SELECT subject_type, subject_id, seq FROM document_revision_heads WHERE organization_id = $1", [target])).rows;
  for (const head of heads) assert.ok(await reconstructRevision(target, head.subject_type, head.subject_id, Number(head.seq)), `${head.subject_type} ${head.subject_id} rebuilds`);
  console.log("REVISIONS verified", heads.length);

  // Signatures: each package's accepted content hash holds, the signed document still matches what was signed, the
  // ledger chain with the copy's entries verifies, and the sealed PDFs are byte for byte the source's.
  const { digest } = await import("../documents/signing/model.js");
  const { signingSource } = await import("../documents/signing/service.js");
  const { verifyLedgerFrom } = await import("../documents/signing/ledger.js");
  const packages = (await queryPostgres("SELECT id, document_id, value_json FROM document_signing_packages WHERE organization_id = $1", [target])).rows;
  let signed = 0;
  for (const row of packages) {
    const pkg = JSON.parse(row.value_json);
    if (!pkg.content_hash) continue;
    assert.equal(digest({ content: pkg.content, signers: pkg.signers, fields: pkg.fields, disclosure: pkg.disclosure }), pkg.content_hash, `package ${row.id} content`);
    const document = await storage.readDocument(target, "documents", row.document_id).catch(() => null);
    if (document && Object.keys(pkg.receipts || {}).length) { assert.equal(digest(signingSource(document.data as Record<string, unknown>)), pkg.source_hash, `document ${row.document_id} still matches what was signed`); signed += 1; }
  }
  const pdfs = async (orgId: string) => (await queryPostgres("SELECT md5(coalesce(value_json::jsonb->>'review_pdf','') || '|' || coalesce(value_json::jsonb->>'final_pdf','')) AS h FROM document_signing_packages WHERE organization_id = $1", [orgId])).rows.map((row) => String(row.h)).sort();
  assert.deepEqual(await pdfs(target), await pdfs(source), "every package's PDFs are the source's, byte for byte");
  // What was sealed is the source row's own JSON text, field by field (never read into the copier).
  const sealedText = async (orgId: string) => (await queryPostgres(`SELECT md5(string_agg(e.key || '=' || e.value::text, '|' ORDER BY e.key)) AS h FROM document_signing_packages p, json_each(p.value_json::json) e
    WHERE p.organization_id = $1 AND p.value_json::jsonb ? 'content_hash' AND e.key IN ('content','content_hash','source_hash','source','signers','fields','disclosure','review_pdf','final_pdf','final_pdf_hash','receipts','seal') GROUP BY p.id`, [orgId])).rows.map((row) => String(row.h)).sort();
  const sealedSource = await sealedText(source);
  assert.ok(sealedSource.length > 0, "the source has sealed packages");
  assert.deepEqual(await sealedText(target), sealedSource, "every sealed package's sealed fields are the source's exact text");
  const ledger = (await queryPostgres("SELECT min(seq)::int AS seq, count(*)::int AS n FROM document_signing_ledger WHERE organization_id = $1", [target])).rows[0]!;
  if (ledger.n) assert.equal((await verifyLedgerFrom(Number(ledger.seq))).ok, true, "the ledger verifies with the copy's entries");
  console.log("SIGNING packages", packages.length, "signed", signed, "ledger entries", ledger.n);

  // FirstMeasure orders: the copy's order has a new id, belongs to the copy, its link and URLs follow, its files are its
  // own (the saved state names the new order), and the source's order is untouched.
  const copiedOrders = (await queryPostgres("SELECT id, manifest_json FROM projects WHERE organization_id = $1", [target])).rows;
  assert.equal(copiedOrders.length, (await queryPostgres("SELECT id FROM projects WHERE organization_id = $1", [source])).rows.length);
  const newOrder = String(copiedOrders.find((row) => row.manifest_json.address === "1 Copy Test Way, Cincinnati, OH")?.id || "");
  assert.match(newOrder, /^[0-9a-f]{32}$/);
  assert.notEqual(newOrder, orderId);
  assert.equal(((await fm.readManifest(newOrder)) as Record<string, any>).organization_ref.id, target);
  const link = (await storage.readDocument(target, "projects", String(linkedProject.id))).data as Record<string, any>;
  assert.equal(link.measurement_project_id, newOrder);
  assert.equal(link.report_url, `/v1/firstmeasure/projects/${newOrder}/artifacts/Report.pdf`);
  assert.deepEqual((await fm.readArtifact(newOrder, "Report.pdf")).content, reportPdf);
  assert.equal(JSON.parse(String((await fm.readArtifact(newOrder, "pdf_state.json")).content)).folderId, newOrder);
  assert.equal(JSON.parse(String((await fm.readArtifact(orderId, "pdf_state.json")).content)).folderId, orderId, "the source's order files are unchanged");
  assert.equal(((await fm.readManifest(orderId)) as Record<string, any>).organization_ref.id, source);
  assert.equal(((await storage.readDocument(source, "projects", String(linkedProject.id))).data as Record<string, any>).measurement_project_id, orderId);

  // Media: the copy's files are its own.
  const mediaDir = path.join(process.env.PLATFORM_STORAGE_ROOT!, "organizations", target, "media");
  const files = await readdir(mediaDir).catch(() => []);
  assert.equal(files.length, (await readdir(path.join(process.env.PLATFORM_STORAGE_ROOT!, "organizations", source, "media")).catch(() => [])).length);

  // Nothing mutable is shared: a change in the copy leaves the source as it was, and a second copy shares no key.
  const project = (await storage.listDocuments(target, "projects"))[0]!;
  await storage.upsertDocument(target, "projects", { id: String(project.id), data: { ...(project.data as Record<string, unknown>), title: "Changed in the copy" } }, { replace: true });
  assert.notEqual(((await storage.readDocument(source, "projects", String(project.id))).data as Record<string, unknown>).title, "Changed in the copy");
  const second = await copy("b", 0);
  assert.equal(second.timings.writers, undefined, "written on the reading connection");
  assert.deepEqual(second.rows, first.rows, "both ways copy the same rows");
  const ids = async (orgId: string) => new Set((await queryPostgres("SELECT id FROM work_events WHERE organization_id = $1", [orgId])).rows.map((row) => row.id));
  const [a, b] = [await ids(target), await ids(second.org_id)];
  assert.equal([...a].filter((id) => b.has(id)).length, 0, "two copies share no work event id");
  console.log("SECOND COPY ms", second.ms);

  // Removing a copy removes every row it had and leaves the source whole.
  const secondOrders = (await queryPostgres("SELECT id FROM projects WHERE organization_id = $1", [second.org_id])).rows.map((row) => String(row.id));
  assert.equal(secondOrders.includes(newOrder), false, "two copies share no order");
  await deleteOrganizationData(second.org_id);
  for (const id of secondOrders) assert.equal(await fm.readManifest(id).catch(() => null), null, "a removed copy's orders are gone");
  assert.deepEqual((await fm.readArtifact(orderId, "Report.pdf")).content, reportPdf, "the source's report survives removing a copy");
  // The signing ledger is one append-only chain: its entries stay (removing them would break every later entry).
  assert.deepEqual(ledgerless(await counted(second.org_id)), {});
  assert.deepEqual(ledgerless(await counted(source)), ledgerless(before));
});
