/**
 * Build or list the demo report corpus on a dev host (README.md). Development data only.
 *
 *   node dist/development/demo-reports/cli.js build --city Cincinnati --state OH --prefix cin [--limit N] [--no-render]
 *   node dist/development/demo-reports/cli.js list
 *   node dist/development/demo-reports/cli.js render <key|all>     re-queue the corpus PDFs
 *   node dist/development/demo-reports/cli.js repair-links <orgId> [--user <userId>] [projectId...]
 *       copy again the report of every sample project whose order does not exist (or of the projects named)
 */
import { env } from "../../src/config/env.js";

const args = process.argv.slice(2);
const flag = (name: string, fallback = "") => { const at = args.indexOf(`--${name}`); return at >= 0 ? String(args[at + 1] || "") : fallback; };

async function sourceIds(city: string, state: string) {
  const { queryPostgres } = await import("../../src/database/postgres.js");
  // One completed, non-internal residential report per address, newest first.
  const { rows } = await queryPostgres<{ id: string }>(`SELECT DISTINCT ON (lower(address)) id FROM projects
    WHERE status='completed' AND project_type='residential' AND has_report_pdf=1 AND has_model_data=1 AND has_pdf_state=1 AND is_filler=0
      AND COALESCE(manifest_json->>'internal_only','false') NOT IN ('true','1') AND id NOT LIKE 'fullhouse\\_%' AND id NOT LIKE 'exteriors\\_%'
      AND id NOT LIKE 'demo\\_corpus\\_%' AND COALESCE(manifest_json->>'development_report','false')<>'true'
      AND manifest_json->'components'->>'city' ILIKE $1 AND address ILIKE $2
    ORDER BY lower(address), completed_at DESC`, [city, `%, ${city}, ${state} %`]);
  return rows.map((row) => row.id);
}

async function main() {
  if (env.isProduction || env.dataEnvironment !== "development") throw new Error("Development only.");
  const command = args[0];
  if (command === "build") {
    const city = flag("city"), state = flag("state"), prefix = flag("prefix");
    if (!city || !state || !/^[a-z]{2,6}$/.test(prefix)) throw new Error("build needs --city, --state and a short --prefix.");
    const ids = await sourceIds(city, state);
    const limit = Number(flag("limit", "0"));
    const { buildDemoReportCorpus } = await import("./build-corpus.js");
    const results = await buildDemoReportCorpus(limit > 0 ? ids.slice(0, limit) : ids, { prefix, city, render: !args.includes("--no-render"), log: (line) => console.log(line) });
    console.log(JSON.stringify({ sources: ids.length, built: results.filter((r) => r.corpusId).length, skipped: results.filter((r) => r.skipped).length }));
  } else if (command === "list") {
    const { demoReportAddresses } = await import("./index.js");
    for (const entry of await demoReportAddresses()) console.log(JSON.stringify(entry));
  } else if (command === "render") {
    const { demoCorpusIds, queueDemoReportRender } = await import("./index.js");
    const ids = await demoCorpusIds(args[1] === "all" ? undefined : args[1]);
    for (const id of ids) console.log(id, await queueDemoReportRender(id));
  } else if (command === "repair-links") {
    const orgId = String(args[1] || "");
    if (!orgId) throw new Error("repair-links needs an organization id.");
    const { backgroundAuthContext } = await import("../../platform/auth.js");
    const { listDocuments } = await import("../../platform/storage.js");
    // The copies are made as a person of the organization: --user, or its first user with an account.
    const userId = flag("user") || String((await listDocuments(orgId, "users")).find((user) => (user.data as Record<string, unknown>)?.identity_id)?.id || "");
    if (!userId) throw new Error("No user with an account in that organization; pass --user.");
    const projectIds = args.slice(2).filter((value, index, rest) => !value.startsWith("--") && rest[index - 1] !== "--user");
    const { repairDemoReportLinks } = await import("./index.js");
    console.log(JSON.stringify(await repairDemoReportLinks(await backgroundAuthContext(orgId, userId), { projectIds })));
  } else {
    throw new Error("Usage: cli.js build|list|render|repair-links");
  }
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
