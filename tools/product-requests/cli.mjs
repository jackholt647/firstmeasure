#!/usr/bin/env node
// Read and sort what organizations asked FirstMate for (docs/architecture/product-requests.md). The same API as the
// staff Requests page; every change is recorded under the key's name. Never print, copy or commit a key.
//
// Key: FM_REQUESTS_KEY, or ~/.config/firstmate/product-requests-key (with --prod, product-requests-key-prod). An agent
// machine gets its dev key with `sh tools/product-requests/enroll.sh agents:<machine>`.
// Origin: https://dev.1m8.ai, or https://app.1m8.ai with --prod, or FM_REQUESTS_ORIGIN.
//
//   node tools/product-requests/cli.mjs list [words] [filters] [--sort organizations|latest|oldest]   topics, most asked for first
//   node tools/product-requests/cli.mjs show <topic id>                    one topic, every request in its own words
//   node tools/product-requests/cli.mjs requests [words] [filters]         every request as JSON lines, oldest first
//   node tools/product-requests/cli.mjs options                            the types, statuses, sources and organizations
//   node tools/product-requests/cli.mjs merge <topic id> <other topic id> [...]   they mean the same: the first keeps its name
//   node tools/product-requests/cli.mjs unmerge <topic id> <merged topic id>      put one back
//   node tools/product-requests/cli.mjs split <request id> ["title"]       take one request out on its own
//   node tools/product-requests/cli.mjs set <topic id> [--title ".."] [--status id] [--type id] [--note ".."]
//
// Filters: --type --status --source --org (each takes a comma list), --from --to (dates), --days n. --json prints raw answers.
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const option = (name) => { const index = args.indexOf(name); if (index < 0) return undefined; const value = args[index + 1]; args.splice(index, 2); return value; };
const toggle = (name) => { const index = args.indexOf(name); if (index < 0) return false; args.splice(index, 1); return true; };
const prod = toggle("--prod"), json = toggle("--json");
const origin = (process.env.FM_REQUESTS_ORIGIN || (prod ? "https://app.1m8.ai" : "https://dev.1m8.ai")).replace(/\/+$/, "");
const keyFile = path.join(os.homedir(), ".config", "firstmate", prod ? "product-requests-key-prod" : "product-requests-key");
const key = (process.env.FM_REQUESTS_KEY || (existsSync(keyFile) ? readFileSync(keyFile, "utf8") : "")).trim();

async function call(method, route, body) {
  if (!key) { console.error(`No key in ${keyFile}. ${prod ? "A platform administrator creates one on the Requests page." : "Run: sh tools/product-requests/enroll.sh agents:<machine>"}`); process.exit(2); }
  const response = await fetch(`${origin}/v1/internal/product-requests${route}`, { method, headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let answer; try { answer = JSON.parse(text); } catch { answer = { message: text.slice(0, 300) }; }
  if (!response.ok) { console.error(`${method} ${route}: ${response.status} ${answer.error || ""} ${answer.message || ""}`.trim()); process.exit(1); }
  return answer;
}
const enc = encodeURIComponent;
const print = (value) => console.log(JSON.stringify(value, null, 2));
const usage = () => { console.error(readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("//   ")).map((line) => line.slice(5)).join("\n")); process.exit(2); };
const words = (given) => Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined && value !== ""));
const filters = () => words({ type: option("--type"), status: option("--status"), source: option("--source"), organization_id: option("--org"), from: option("--from"), to: option("--to"), days: option("--days") });
const line = (topic) => `${String(topic.organizations).padStart(4)} companies  ${String(topic.people).padStart(4)} people  ${topic.type.padEnd(9)} ${topic.status.padEnd(12)} ${topic.latest_at.slice(0, 10)}  ${topic.title}  [${topic.id}]`;
function show({ topic, requests }) {
  if (json) return print({ topic, requests });
  console.log(line(topic));
  if (topic.note) console.log(`note: ${topic.note}`);
  for (const request of requests) console.log(`\n${request.sent_at.slice(0, 16)}  ${request.organization.name} · ${request.person.name} <${request.person.email}> · ${request.source}${request.attachments.length ? ` · ${request.attachments.length} attached` : ""}  [${request.id}]\n  ${request.text.replace(/\n/g, "\n  ")}`);
}

const command = args.shift();
switch (command) {
  case "list": {
    const query = { ...filters(), ...words({ sort: option("--sort") }) };
    if (args.length) query.q = args.join(" ");
    let offset = 0, totals;
    do {
      const page = await call("GET", `/topics?${new URLSearchParams({ ...query, limit: "200", offset: String(offset) })}`);
      totals = page.totals; offset = page.next_offset;
      for (const topic of page.topics) console.log(json ? JSON.stringify(topic) : line(topic));
    } while (offset);
    if (!json) console.log(`${totals.topics} topics, ${totals.requests} requests from ${totals.people} people at ${totals.organizations} companies`);
    break;
  }
  case "requests": {
    const query = filters();
    if (args.length) query.q = args.join(" ");
    let cursor;
    do {
      const page = await call("GET", `/requests?${new URLSearchParams({ ...query, limit: "500", ...(cursor ? { cursor } : {}) })}`);
      for (const request of page.requests) console.log(JSON.stringify(request));
      cursor = page.next_cursor;
    } while (cursor);
    break;
  }
  case "show": if (!args[0]) usage(); show(await call("GET", `/topics/${enc(args[0])}`)); break;
  case "options": print(await call("GET", "/options")); break;
  case "merge": if (args.length < 2) usage(); show(await call("POST", `/topics/${enc(args[0])}/merge`, { from: args.slice(1) })); break;
  case "unmerge": if (args.length !== 2) usage(); show(await call("POST", `/topics/${enc(args[0])}/unmerge`, { topic_id: args[1] })); break;
  case "split": if (!args[0]) usage(); show(await call("POST", `/requests/${enc(args[0])}/split`, args[1] ? { title: args[1] } : {})); break;
  case "set": {
    const change = Object.fromEntries(Object.entries({ title: option("--title"), status: option("--status"), type: option("--type"), note: option("--note") }).filter(([, value]) => value !== undefined));
    if (!args[0] || !Object.keys(change).length) usage();
    show(await call("PATCH", `/topics/${enc(args[0])}`, change));
    break;
  }
  default: usage();
}
