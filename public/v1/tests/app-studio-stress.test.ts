import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// App Studio under load and under abuse (docs/architecture/app-studio.md). Many people saving, reading and publishing
// at once must never lose a save, hand out a version number twice, or answer with a server error; and nothing an
// app or an agent can send should be able to make the server fall over rather than say no.
const root = await mkdtemp(path.join(os.tmpdir(), "app-studio-stress-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-app-studio-stress-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"),
  PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "silent"
});
const storage = await import("../platform/storage.js");
const { env } = await import("../src/config/env.js");
const { saveCapabilityValues } = await import("../platform/capabilities.js");
const { buildApp: buildServer } = await import("../src/app.js");
const { buildApp } = await import("../app-studio/bundle.js");
const { invalidateOrganizationApps } = await import("../app-studio/apps.js");
const app = await buildServer();
await app.ready();
after(async () => {
  await app.close();
  const { closePlatformFixtureStores } = await import("./helpers/platform-fixture.js");
  await closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

type Person = { userId: string; call: (method: string, url: string, payload?: unknown) => Promise<{ statusCode: number; json: () => any; body: string }> };
async function person(orgId: string, name: string, permissions: Record<string, boolean> | "owner"): Promise<Person> {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.test`, userId = `user_${name}_${randomUUID().slice(0, 6)}`;
  const identity = await storage.createIdentity({ email, name, memberships: [{ organization_id: orgId, user_id: userId }] });
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email, name, status: "active", ...(permissions === "owner" ? { org_permissions: { level: "owner", items: {} } } : { access_role_ids: [], org_permissions: { level: "custom", items: permissions } }) } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: permissions === "owner" ? "owner" : "member" });
  const cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
  return { userId, call: (method, url, payload) => app.inject({ method: method as "GET", url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { cookie, "x-platform-csrf": String(session.session.csrf_token) } }) as never };
}
const q = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const manifest = (extra: Record<string, unknown> = {}) => JSON.stringify({ manifest: 1, kit: "1", surfaces: { portal_tab: { entry: "src/main.js" } }, data: [], actions: [], permissions: [], ...extra });
const MAIN = `import { fm } from "firstmate";\nexport default function start({ root }) { root.textContent = "hi"; }\n`;
const NL = String.fromCharCode(10);

const ORG = String((await storage.createOrganization({ name: "Stress Roofing" })).id);
await saveCapabilityValues(ORG, { "platform.expanded_access": true, "apps.studio": true });
const base = `/v1/app-studio/organizations/${ORG}`;
const owner = await person(ORG, "owner", "owner");
await owner.call("POST", `${base}/studio/disclosure`, { name: "Olive Owner" });
async function newApp(title: string, extra: Record<string, unknown> = {}) {
  const id = (await owner.call("POST", `${base}/apps`, { details: { title }, surfaces: ["portal_tab"] })).json().app.id as string;
  const head = (await owner.call("GET", `${base}/apps/${id}`)).json().app.head_commit_id as string;
  const saved = (await owner.call("POST", `${base}/apps/${id}/commits`, { expected_head: head, changes: [{ path: "app.json", content: manifest(extra) }, { path: "src/main.js", content: MAIN }] })).json();
  return { id, head: saved.head as string };
}

test("many people saving the same file at once: every save lands exactly once, in order, and none is lost", async () => {
  const { id } = await newApp("Shared notes");
  const writers = await Promise.all(Array.from({ length: 8 }, (_, index) => person(ORG, `writer${index}`, { build_custom_apps: true })));
  const url = `${base}/apps/${id}`;
  let refused = 0;
  // Each writer appends its own lines, reading the newest file first and saving against the head it read; a refused save is retried.
  await Promise.all(writers.map(async (writer, index) => {
    for (let line = 0; line < 6; line += 1) {
      for (let attempt = 0; ; attempt += 1) {
        assert.ok(attempt < 200, "a writer eventually gets its save in");
        const head = (await writer.call("GET", url)).json().app.head_commit_id as string;
        const file = (await writer.call("GET", `${url}/file?path=notes.md&commit=${head}`)).json();
        const content = (file.ok ? file.file.content : "") + `w${index}-${line}` + NL;
        const saved = await writer.call("POST", `${url}/commits`, { expected_head: head, message: `w${index}-${line}`, changes: [{ path: "notes.md", content }] });
        if (saved.statusCode === 201) break;
        assert.equal(saved.json().error, "app_head_moved", saved.body);
        refused += 1;
      }
    }
  }));
  const final = (await owner.call("GET", `${url}/file?path=notes.md`)).json().file.content as string;
  const lines = final.trim().split(NL);
  assert.equal(lines.length, 48, "all 48 lines are there");
  assert.equal(new Set(lines).size, 48, "none twice");
  for (let index = 0; index < 8; index += 1) assert.deepEqual(lines.filter((line) => line.startsWith(`w${index}-`)), Array.from({ length: 6 }, (_, line) => `w${index}-${line}`), "each writer's lines are in the order it wrote them");
  assert.ok(refused > 0, "saves really did collide");
  const commits = (await owner.call("GET", `${url}/commits?limit=200`)).json().commits as { seq: number; parent_id: string; id: string }[];
  assert.deepEqual(commits.map((commit) => commit.seq), Array.from({ length: commits.length }, (_, index) => commits.length - index), "history is one unbroken line");
  commits.slice(0, -1).forEach((commit, index) => assert.equal(commit.parent_id, commits[index + 1]!.id));
});

test("publishing from several places at once never hands out a version twice", async () => {
  const { id } = await newApp("Race to publish");
  const results = await Promise.all(Array.from({ length: 12 }, () => owner.call("POST", `${base}/apps/${id}/publish`, {})));
  const versions = results.filter((response) => response.statusCode === 200).map((response) => response.json().version as number).sort((a, b) => a - b);
  assert.deepEqual(versions, Array.from({ length: versions.length }, (_, index) => index + 1), "version numbers are 1..n with no gaps and no repeats");
  assert.equal(results.every((response) => response.statusCode < 500), true);
  assert.equal((await owner.call("GET", `${base}/apps/${id}`)).json().app.published_version, versions.length);
});

test("a burst of requests from a running app is answered or told to slow down, never an error, and one person's burst does not slow another", async () => {
  const { id } = await newApp("Busy app", { data: ["company-profile.profile"] });
  assert.equal((await owner.call("POST", `${base}/apps/${id}/publish`, {})).json().version, 1);
  invalidateOrganizationApps(ORG);
  const people = await Promise.all(Array.from({ length: 4 }, (_, index) => person(ORG, `reader${index}`, { view_projects: true })));
  const read = (who: Person) => who.call("GET", `${base}/runtime/${id}/read?channel=published&q=${q({ op: "data.read", source: { provider: "company-profile", export: "profile" } })}`);
  const started = Date.now();
  const bursts = await Promise.all(people.map((who, index) => Promise.all(Array.from({ length: index === 0 ? 400 : 60 }, () => read(who)))));
  const elapsed = Date.now() - started;
  const tally = bursts.map((answers) => ({ ok: answers.filter((answer) => answer.statusCode === 200).length, slow: answers.filter((answer) => answer.statusCode === 429).length, other: answers.filter((answer) => ![200, 429].includes(answer.statusCode)).map((answer) => answer.statusCode) }));
  assert.deepEqual(tally.flatMap((entry) => entry.other), [], "nothing but an answer or 'slow down'");
  assert.equal(tally[0]!.ok, 240, "the first 240 in ten seconds are answered");
  assert.equal(tally[0]!.slow, 160, "the rest are told to wait");
  assert.deepEqual(tally.slice(1).map((entry) => [entry.ok, entry.slow]), [[60, 0], [60, 0], [60, 0]], "everyone else is unaffected");
  assert.ok(elapsed < 60_000, `580 requests took ${elapsed} ms`);
});

test("an organization with many apps: everyone's sign-in stays quick and lists exactly their apps", async () => {
  const ids: string[] = [];
  for (let index = 0; index < 40; index += 1) {
    const { id } = await newApp(`App ${String(index).padStart(2, "0")}`);
    assert.equal((await owner.call("POST", `${base}/apps/${id}/publish`, {})).statusCode, 200);
    if (index % 4 === 0) await owner.call("PATCH", `${base}/apps/${id}`, { visibility: "selected" });
    ids.push(id);
  }
  invalidateOrganizationApps(ORG);
  const viewer = await person(ORG, "manyapps", { view_projects: true });
  const started = Date.now();
  const sessions = await Promise.all(Array.from({ length: 25 }, () => viewer.call("GET", "/v1/platform/auth/session")));
  const each = (Date.now() - started) / sessions.length;
  const custom = (sessions[0]!.json().app_entitlements as { id: string; allowed: boolean }[]).filter((entry) => ids.some((id) => entry.id === `custom.${id}.tab`));
  assert.equal(custom.length, 40);
  assert.equal(custom.filter((entry) => entry.allowed).length, 30, "the ten set to 'only people I choose' are not theirs");
  assert.ok(each < 1500, `a session took ${Math.round(each)} ms on average`);
  const listed = (await viewer.call("GET", `${base}/runtime/apps`)).json().apps as { id: string }[];
  assert.equal(listed.filter((entry) => ids.includes(entry.id)).length, 30);
});

test("a large app builds in bounded time, and the same files always build the same thing", async () => {
  const files = [{ path: "app.json", encoding: "utf8" as const, content: manifest() }];
  const imports: string[] = [];
  for (let index = 0; index < 250; index += 1) {
    files.push({ path: `src/parts/part${index}.js`, encoding: "utf8", content: `import { ui } from "firstmate";${NL}export const part${index} = () => ui.card({ title: "Part ${index}", body: ${JSON.stringify("x".repeat(600))} });${NL}` });
    imports.push(`import { part${index} } from "./parts/part${index}.js";`);
  }
  files.push({ path: "src/main.js", encoding: "utf8", content: `${imports.join(NL)}${NL}export default function start({ root }) { root.append(${Array.from({ length: 250 }, (_, index) => `part${index}()`).join(", ")}); }${NL}` });
  const started = Date.now();
  const first = await buildApp(files);
  const elapsed = Date.now() - started;
  assert.equal(first.ok, true, JSON.stringify(first.diagnostics.slice(0, 3)));
  assert.equal(first.bundle!.modules.length, 251);
  assert.equal((await buildApp([...files].reverse())).bundle!.hash, first.bundle!.hash, "the order files arrive in does not matter");
  assert.ok(elapsed < 20_000, `251 files built in ${elapsed} ms`);
});

test("nothing an app, a person or an agent sends makes the server fall over: it says no", async () => {
  const { id, head } = await newApp("Target");
  const url = `${base}/apps/${id}`;
  const expectRefused = async (label: string, response: Promise<{ statusCode: number; body: string }>) => { const answer = await response; assert.ok(answer.statusCode >= 400 && answer.statusCode < 500, `${label}: ${answer.statusCode} ${answer.body.slice(0, 160)}`); };
  const save = (changes: unknown, extra: Record<string, unknown> = {}) => owner.call("POST", `${url}/commits`, { changes, ...extra });
  // Paths that try to leave the app, hide, or be something else.
  for (const bad of ["../x.js", "/etc/passwd", "src/../../x.js", ".env", "src/.hidden.js", "src\\x.js", "src/x.php", "src/x.html", "src/x.exe", "a/".repeat(12) + "x.js", "x".repeat(200) + ".js", "src/x.js\u0000.png", "", "CON", "src//x.js"]) {
    await expectRefused(`path ${JSON.stringify(bad).slice(0, 30)}`, save([{ path: bad, content: "x" }]));
  }
  await expectRefused("a file over the limit", save([{ path: "src/big.js", content: "x".repeat(400_001) }]));
  await expectRefused("binary in a text file", save([{ path: "src/x.js", content: "a\u0000b" }]));
  await expectRefused("a picture that is not base64", save([{ path: "assets/a.png", content: "not base64 !!", encoding: "base64" }]));
  await expectRefused("a picture sent as text", save([{ path: "assets/a.png", content: "x" }]));
  await expectRefused("the same path twice", save([{ path: "src/a.js", content: "1" }, { path: "src/a.js", content: "2" }]));
  await expectRefused("no changes", save([]));
  await expectRefused("301 files in one save", save(Array.from({ length: 101 }, (_, index) => ({ path: `src/f${index}.js`, content: "x" }))));
  await expectRefused("a head that is not the head", save([{ path: "src/a.js", content: "1" }], { expected_head: "c_" + "0".repeat(24) }));
  await expectRefused("restoring a commit from nowhere", owner.call("POST", `${url}/restore`, { commit_id: "c_" + "f".repeat(24) }));
  assert.equal((await owner.call("GET", url)).json().app.head_commit_id, head, "none of that changed anything");

  // Manifests: junk never breaks the build, it reports.
  const junk = ["", "null", "[]", "{", '{"manifest":2}', '{"manifest":1,"kit":"1","surfaces":{}}', '{"manifest":1,"kit":"1","surfaces":{"portal_tab":{"entry":"../../x.js"}}}', '{"manifest":1,"kit":"1","surfaces":{"portal_tab":{"entry":"src/main.js"}},"data":["*"]}',
    '{"manifest":1,"kit":"1","surfaces":{"portal_tab":{"entry":"src/main.js"}},"__proto__":{"x":1}}', JSON.stringify({ manifest: 1, kit: "1", surfaces: { portal_tab: { entry: "src/main.js" } }, data: Array.from({ length: 500 }, (_, index) => `a.b${index}`) }), "{".repeat(5000)];
  for (const text of junk) {
    const result = await buildApp([{ path: "app.json", encoding: "utf8", content: text }, { path: "src/main.js", encoding: "utf8", content: MAIN }]);
    assert.equal(result.ok, false, `junk manifest ${text.slice(0, 30)} is refused`);
    assert.ok(result.diagnostics.length > 0);
  }
  // Code that is hostile to the build itself: it is only ever compiled, never run.
  const hostile = await buildApp([{ path: "app.json", encoding: "utf8", content: manifest() }, { path: "src/main.js", encoding: "utf8", content: `process.exit(1); require("child_process").execSync("echo owned"); while(true){}${NL}export default () => {};${NL}` }]);
  assert.deepEqual(hostile.diagnostics.filter((item) => item.severity === "error").map((item) => item.code), ["import_unresolved"], "reaching for Node's modules is a build error: there is nothing to import but the kit and the app");
  const looping = await buildApp([{ path: "app.json", encoding: "utf8", content: manifest() }, { path: "src/main.js", encoding: "utf8", content: `process.exit(1); while(true){}${NL}export default () => {};${NL}` }]);
  assert.equal(looping.ok, true, "code that would hang or exit builds: none of it ran here, and where it runs there is no process to exit");
  const deep = await buildApp([{ path: "app.json", encoding: "utf8", content: manifest() }, { path: "src/main.js", encoding: "utf8", content: `export default () => ${"(".repeat(3000)}1${")".repeat(3000)};${NL}` }]);
  assert.ok(deep.ok || deep.diagnostics.length > 0, "deeply nested code builds or reports; it does not crash");

  // The gateway: bad requests of every shape.
  await owner.call("POST", `${url}/commits`, { changes: [{ path: "app.json", content: manifest({ data: ["company-profile.profile"], actions: ["work.todos.create"] }) }] });
  await owner.call("POST", `${url}/publish`, {});
  invalidateOrganizationApps(ORG);
  const run = `${base}/runtime/${id}`;
  for (const [label, query] of [["not base64", "%%%"], ["not JSON", Buffer.from("{").toString("base64url")], ["no op", q({})], ["an unknown op", q({ op: "sql.query", text: "select 1" })], ["extra fields", q({ op: "data.read", source: { provider: "company-profile", export: "profile" }, as: "owner" })],
    ["another organization", q({ op: "data.read", source: { provider: "company-profile", export: "profile", target: { scope: "organization", organizationId: "org_other" } } })], ["a provider that is a path", q({ op: "data.read", source: { provider: "../../etc", export: "passwd" } })],
    ["a storage key that is a path", q({ op: "storage.get", scope: "user", key: "../../x" })], ["a storage scope of someone else", q({ op: "storage.get", scope: "user:someone", key: "a" })]] as const) {
    await expectRefused(`read: ${label}`, owner.call("GET", `${run}/read?channel=published&q=${query}`));
  }
  await expectRefused("an action that is not declared", owner.call("POST", `${run}/write`, { channel: "published", request: { op: "actions.invoke", action: "workforce.users.add", input: {} } }));
  await expectRefused("a channel that does not exist", owner.call("POST", `${run}/write`, { channel: "admin", request: { op: "storage.set", scope: "user", key: "a", value: 1 } }));
  await expectRefused("an app that does not exist", owner.call("GET", `${base}/runtime/capp_000000000000/session`));
  await expectRefused("an app id that is a path", owner.call("GET", `${base}/runtime/..%2F..%2Fstudio/session`));
  // Storage cannot be filled past its limits.
  const set = (key: string, value: unknown) => owner.call("POST", `${run}/write`, { channel: "published", request: { op: "storage.set", scope: "user", key, value } });
  for (let index = 0; index < 23; index += 1) assert.equal((await set(`big${index}`, "y".repeat(63_000))).statusCode, 200);
  await expectRefused("storage past its size limit", set("one-more", "y".repeat(63_000)));
});
