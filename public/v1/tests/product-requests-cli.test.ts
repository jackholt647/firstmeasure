import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// tools/product-requests against a server of our own: a machine enrolls with its SSH key, then reads and sorts. Its home
// folder and signing key are made here, so nothing touches this machine's real keys.
const root = await mkdtemp(path.join(os.tmpdir(), "request-cli-")), home = path.join(root, "home"), signing = path.join(root, "signing");
const run = (file: string, args: string[], extra: Record<string, string> = {}) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
  const { FM_REQUESTS_KEY: _key, ...environment } = process.env;
  execFile(file, args, { env: { ...environment, HOME: home, ...extra } }, (error, out, err) => resolve({ code: Number((error as { code?: number } | null)?.code ?? 0), out: String(out), err: String(err) }));
});
await mkdir(home, { recursive: true });
assert.equal((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", signing])).code, 0);
await writeFile(path.join(root, "machines.json"), JSON.stringify({ machines: [{ name: "agents:test", public_key: (await readFile(`${signing}.pub`, "utf8")).trim() }] }));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite", CONFIG_LIBRARY_AGENT_MACHINES: path.join(root, "machines.json"),
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-request-cli-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"),
  PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error"
});
const app = await (await import("../src/app.js")).buildApp();
const origin = await app.listen({ port: 0, host: "127.0.0.1" });
const { submitRequest } = await import("../product-requests/service.js");
after(async () => {
  await app.close();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});
const tools = path.resolve(import.meta.dirname, "..", "..", "..", "tools", "product-requests");
const cli = (args: string[], extra: Record<string, string> = {}) => run(process.execPath, [path.join(tools, "cli.mjs"), ...args], { FM_REQUESTS_ORIGIN: origin, ...extra });
const enroll = (machine: string, extra: Record<string, string> = {}) => run("sh", [path.join(tools, "enroll.sh"), machine], { FM_DEV_ORIGIN: origin, FM_CONFIG_LIBRARY_SIGNING_KEY: signing, ...extra });
const send = async (org: string, user: string, type: string, text: string, source: "settings" | "api" = "settings") => await submitRequest({ orgId: org, userId: user, identity: { email: `${user}@${org}.test`, name: user }, user: { name: user }, organization: { name: `${org} Roofing` } } as never, { type, text }, { source, receiptId: randomUUID() });
const lines = (out: string) => out.trim().split("\n").filter(Boolean);

test("a listed machine enrolls and its key reads and sorts requests; anything else is refused", async () => {
  await send("acme", "ann", "idea", "QR code on invoices");
  await send("bolt", "bob", "idea", "Scan to pay on the invoice", "api");
  const third = await send("bolt", "bea", "problem", "Calendar shows the wrong day");

  const before = await cli(["list"]);
  assert.equal(before.code, 2);
  assert.match(before.err, /No key in .*enroll\.sh/);
  assert.match((await enroll("agents:unknown")).err, /Enrollment refused \(403\)[\s\S]*not a listed agent machine/);
  const enrolled = await enroll("agents:test"), file = path.join(home, ".config", "firstmate", "product-requests-key");
  assert.equal(enrolled.code, 0, enrolled.err);
  const key = (await readFile(file, "utf8")).trim();
  assert.match(key, /^fmpr_/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(!`${enrolled.out}${enrolled.err}`.includes(key), "the key is never printed");

  const topics = async (args: string[]) => { const answer = await cli(["list", "--json", ...args]); assert.equal(answer.code, 0, answer.err); return lines(answer.out).map((line) => JSON.parse(line)); };
  const all = await topics([]), named = (title: RegExp) => all.find((topic) => title.test(topic.title)).id as string;
  assert.equal(all.length, 3);
  assert.match(lines((await cli(["list"])).out).at(-1)!, /^3 topics, 3 requests from 3 people at 2 companies$/);
  for (const [args, count] of [[["invoice"], 2], [["--type", "problem"], 1], [["--type", "idea,problem"], 3], [["--source", "api"], 1], [["--org", "acme"], 1], [["--days", "1"], 3], [["--to", "2020-01-01"], 0], [["--from", "2020-01-01", "--status", "new"], 3], [["--sort", "oldest", "wrong", "day"], 1]] as [string[], number][])
    assert.equal((await topics(args)).length, count, args.join(" "));
  const raw = lines((await cli(["requests", "--org", "bolt"])).out).map((line) => JSON.parse(line));
  assert.deepEqual(raw.map((request) => [request.text, request.source]), [["Scan to pay on the invoice", "api"], ["Calendar shows the wrong day", "settings"]]);
  assert.equal(JSON.parse((await cli(["options"])).out).types.length, 3);

  const qr = named(/QR/), scan = named(/Scan/);
  const merged = await cli(["merge", qr, scan]);
  assert.match(lines(merged.out)[0]!, /^ *2 companies +2 people +idea .*QR code on invoices/);
  assert.match(merged.out, /Scan to pay on the invoice/, "every request in its own words");
  assert.match(lines((await cli(["unmerge", qr, scan])).out)[0]!, /^ *1 companies/);
  await cli(["merge", qr, scan]);
  const split = await cli(["split", raw[0].id, "Pay by scanning"]);
  assert.match(split.out, /Pay by scanning/, split.err);
  assert.equal((await topics([])).length, 3);
  const set = await cli(["set", qr, "--title", "QR code on invoices and receipts", "--status", "planned", "--note", "Asked twice"]);
  assert.match(set.out, /planned[\s\S]*QR code on invoices and receipts[\s\S]*note: Asked twice/, set.err);
  assert.match((await cli(["show", (await topics(["--type", "problem"]))[0].id])).out, new RegExp(third.text));

  // What was asked wrongly says so, and changes nothing.
  assert.deepEqual([(await cli(["set", qr])).code, (await cli(["merge", qr])).code, (await cli([])).code], [2, 2, 2]);
  const status = await cli(["set", qr, "--status", "someday"]);
  assert.equal(status.code, 1);
  assert.match(status.err, /400 /);
  assert.match((await cli(["show", "top_none"])).err, /404 /);
  assert.match((await cli(["list"], { FM_REQUESTS_KEY: "fmpr_not_a_key" })).err, /401 .*not valid/);
  assert.equal((await enroll("agents:test")).code, 0);
  assert.match((await cli(["list"], { FM_REQUESTS_KEY: key })).err, /401 /, "enrolling again replaces the key");
  assert.equal((await cli(["list"])).code, 0);
});
