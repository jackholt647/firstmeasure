// A second API process for tests/company-cache-postgres.test.ts: the same app
// over the same PostgreSQL database, with its own company cache. Reads one JSON
// command per line on stdin and answers one JSON line on stdout.
import readline from "node:readline";

const { buildApp } = await import("../../src/app.js");
const app = await buildApp();
await app.ready();
const cache = await import("../../platform/company-cache.js");
const { measurePostgresUsage } = await import("../../src/database/postgres.js");
const { resolveOrganizationStructure } = await import("../../workforce/organization-structure.js");

const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
// Every command runs alone, in order, so measurements are this process's own.
let queue = Promise.resolve();
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  queue = queue.then(async () => {
    const message = JSON.parse(line) as { id: number; op: string; url?: string; cookie?: string; orgId?: string };
    try {
      if (message.op === "get") {
        const { result, usage } = await measurePostgresUsage(async () => app.inject({ method: "GET", url: message.url!, headers: { cookie: message.cookie! } }));
        send({ id: message.id, status: result.statusCode, body: result.json(), checkouts: usage.acquisitions });
      } else if (message.op === "structure") {
        // A request's view of the organization structure, through this process's cache.
        const structure = await new Promise((resolve, reject) => cache.runWithCompanyCacheScope({}, () => { resolveOrganizationStructure(message.orgId!).then(resolve, reject); }));
        send({ id: message.id, structure });
      } else if (message.op === "stats") {
        send({ id: message.id, stats: cache.companyCacheStats() });
      } else if (message.op === "close") {
        await app.close();
        send({ id: message.id, closed: true });
        process.exit(0);
      }
    } catch (error) {
      send({ id: message.id, error: error instanceof Error ? error.stack || error.message : String(error) });
    }
  });
});
send({ ready: true });
