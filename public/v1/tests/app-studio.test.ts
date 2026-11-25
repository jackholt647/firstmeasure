import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// App Studio (docs/architecture/app-studio.md): an organization's own apps. These are the rules that keep a custom
// app inside what the person using it may do, checked through the real routes.
const root = await mkdtemp(path.join(os.tmpdir(), "app-studio-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-app-studio-session-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"),
  PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error"
});

const storage = await import("../platform/storage.js");
const { env } = await import("../src/config/env.js");
const { saveCapabilityValues } = await import("../platform/capabilities.js");
const { buildApp: buildServer } = await import("../src/app.js");
const { buildApp } = await import("../app-studio/bundle.js");
const { diffLines } = await import("../app-studio/repository.js");
const { clearAuthCacheForTests } = await import("../app-studio/permissions.js");
const { invalidateOrganizationApps } = await import("../app-studio/apps.js");
const { appPublicationContext, authorizePublication, userPublicationContext } = await import("../platform/publication/context.js");
const { backgroundAuthContext } = await import("../platform/auth.js");

const app = await buildServer();
await app.ready();
// The server first, then the stores it was using, then the folder they were in.
after(async () => {
  await app.close();
  const { closePlatformFixtureStores } = await import("./helpers/platform-fixture.js");
  await closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

type Person = { userId: string; call: (method: string, url: string, payload?: unknown) => Promise<{ statusCode: number; json: () => any }> };
async function person(orgId: string, name: string, permissions: Record<string, boolean> | "owner"): Promise<Person> {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.test`;
  const userId = `user_${name}_${randomUUID().slice(0, 6)}`;
  const identity = await storage.createIdentity({ email, name, memberships: [{ organization_id: orgId, user_id: userId }] });
  // An empty role list is authoritative: this person has exactly the listed permissions.
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email, name, status: "active",
    ...(permissions === "owner" ? { org_permissions: { level: "owner", items: {} } } : { access_role_ids: [], org_permissions: { level: "custom", items: permissions } }) } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: permissions === "owner" ? "owner" : "member" });
  const cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
  return { userId, call: (method, url, payload) => app.inject({ method: method as "GET", url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { cookie, "x-platform-csrf": String(session.session.csrf_token) } }) as never };
}
async function setPermissions(orgId: string, who: Person, permissions: Record<string, boolean>) {
  const current = await storage.readDocument(orgId, "users", who.userId);
  await storage.upsertDocument(orgId, "users", { id: who.userId, data: { ...(current.data as object), access_role_ids: [], org_permissions: { level: "custom", items: permissions } } });
  clearAuthCacheForTests();
}
const q = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const manifest = (extra: Record<string, unknown> = {}) => JSON.stringify({ manifest: 1, kit: "1", surfaces: { portal_tab: { entry: "src/main.js" } }, data: [], actions: [], permissions: [], ...extra });
const MAIN = `import { fm } from "firstmate";\nexport default function start({ root }) { root.textContent = "hi"; }\n`;

test("the build links an app's own files and the kit, and refuses everything else", async () => {
  const files = (extra: Record<string, string>, manifestExtra: Record<string, unknown> = {}) => Object.entries({ "app.json": manifest(manifestExtra), "src/main.js": MAIN, ...extra }).map(([path, content]) => ({ path, encoding: "utf8" as const, content }));
  const good = await buildApp(files({ "src/main.js": `import { fm } from "firstmate";\nimport { label } from "./lib/words.js";\nimport data from "./data.json";\nexport default function start({ root }) { root.textContent = label(data.name); }\n`,
    "src/lib/words.js": "export const label = (name) => `Hello ${name}`;\n", "src/data.json": `{"name":"Ada"}`, "styles/app.css": ".mine { color: var(--fm-primary); }\n" }));
  assert.equal(good.ok, true, JSON.stringify(good.diagnostics));
  assert.deepEqual(good.bundle!.entries, { portal_tab: "src/main.js" });
  assert.match(good.bundle!.css, /^@layer app \{/);
  assert.deepEqual(good.bundle!.modules.map((module) => module.id), ["src/data.json", "src/lib/words.js", "src/main.js"]);
  assert.equal((await buildApp(files({ "src/main.js": `import { fm } from "firstmate";\nimport { label } from "./lib/words.js";\nimport data from "./data.json";\nexport default function start({ root }) { root.textContent = label(data.name); }\n`,
    "src/lib/words.js": "export const label = (name) => `Hello ${name}`;\n", "src/data.json": `{"name":"Ada"}`, "styles/app.css": ".mine { color: var(--fm-primary); }\n" }))).bundle!.hash, good.bundle!.hash, "the same files always build the same bundle");

  const codes = async (extra: Record<string, string>, manifestExtra: Record<string, unknown> = {}) => (await buildApp(files(extra, manifestExtra))).diagnostics.filter((item) => item.severity === "error").map((item) => `${item.code}@${item.file}${item.line ? ":" + item.line : ""}`);
  assert.deepEqual(await codes({ "src/main.js": `import React from "react";\n` }), ["import_unresolved@src/main.js:1"], "no packages");
  assert.deepEqual(await codes({ "src/main.js": `import x from "https://cdn.example/x.js";\n` }), ["import_unresolved@src/main.js:1"], "no code from the network");
  assert.deepEqual(await codes({ "src/main.js": `import x from "../../outside.js";\n` }), ["import_unresolved@src/main.js:1"], "no path out of the app");
  assert.deepEqual(await codes({ "src/main.js": `export default function start() {\n  const = 3;\n}\n` }), ["syntax@src/main.js:2"]);
  assert.deepEqual(await codes({ "src/main.js": `const value = await Promise.resolve(1);\nexport default () => value;\n` }), ["syntax@src/main.js:1"], "await at the top of a file is named, with its file and line");
  assert.deepEqual(await codes({}, { surfaces: { portal_tab: { entry: "src/missing.js" } } }), ["entry_missing@app.json"]);
  assert.deepEqual(await codes({}, { kit: "99" }), ["kit_unknown@app.json"]);
  // Styles cannot leave the kit's look or load anything.
  for (const [css, code] of [["@import url('x.css');", "style_import"], ["@font-face { font-family: X; src: url(x.woff); }", "style_font_face"], [".a { font-family: Comic Sans MS; }", "style_font_family"],
    [".a { color: red !important; }", "style_important"], [":root { --fm-primary: red; }", "style_token_override"], [".a { background: url(https://evil.example/p.png); }", "style_url"], ["@layer kit { .fm-button { color: red; } }", "style_layer"]] as const) {
    assert.ok((await codes({ "styles/app.css": css })).some((entry) => entry.startsWith(code + "@styles/app.css")), `${code} is refused`);
  }
  // A comment or a string that only mentions a rule is not the rule.
  assert.deepEqual(await codes({ "styles/app.css": `/* no !important or @import here */\n.a::after { content: "@font-face font-family: x"; }\n` }), []);
  const warned = await buildApp(files({ "src/main.js": `export default function start() { fetch("/v1/platform/auth/session"); localStorage.setItem("a", "b"); }\n` }));
  assert.equal(warned.ok, true);
  assert.deepEqual(warned.diagnostics.map((item) => item.code).sort(), ["app_browser_storage", "app_network"], "what a frame cannot do is said at build time");
});

test("a line diff shows what changed and nothing else", () => {
  const before = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n"), next = ["a", "b", "C", "d", "e", "f", "g", "h", "i"].join("\n");
  const diff = diffLines(before, next)!;
  assert.deepEqual([diff.added, diff.removed], [2, 1]);
  assert.deepEqual(diff.hunks.map((hunk) => `${hunk.old_start},${hunk.new_start}:` + hunk.lines.map((line) => line.kind + line.text).join("|")), ["1,1: a| b|-c|+C| d| e| f| g| h|+i"], "changes close together are one hunk");
  const NL = String.fromCharCode(10);
  const far = diffLines(Array.from({ length: 30 }, (_, index) => `l${index}`).join(NL), Array.from({ length: 30 }, (_, index) => index === 2 ? "X" : index === 25 ? "Y" : `l${index}`).join(NL))!;
  assert.deepEqual(far.hunks.map((hunk) => `${hunk.old_start},${hunk.new_start}:` + hunk.lines.map((line) => line.kind + line.text).join("|")), ["1,1: l0| l1|-l2|+X| l3| l4| l5", "23,23: l22| l23| l24|-l25|+Y| l26| l27| l28"]);
  const rebuilt = diff.hunks.flatMap((hunk) => hunk.lines).filter((line) => line.kind !== " ");
  assert.deepEqual(rebuilt.map((line) => line.kind + line.text), ["-c", "+C", "+i"]);
  assert.deepEqual(diffLines("", "x\ny")!.hunks[0]!.lines.map((line) => line.kind + line.text), ["+x", "+y"]);
  assert.equal(diffLines("same", "same")!.hunks.length, 0);
});

test("a custom app only ever does what the person using it may do, and only what it declared", async () => {
  const ORG = String((await storage.createOrganization({ name: "Studio Roofing" })).id);
  const OTHER = String((await storage.createOrganization({ name: "Other Roofing" })).id);
  for (const org of [ORG, OTHER]) await saveCapabilityValues(org, { "platform.expanded_access": true, "apps.studio": true });
  const base = `/v1/app-studio/organizations/${ORG}`;
  const owner = await person(ORG, "owner", "owner");
  const builder = await person(ORG, "builder", { build_custom_apps: true, manage_custom_apps: true, view_projects: true });
  const viewer = await person(ORG, "viewer", { view_projects: true });
  const crew = await person(ORG, "crew", {});
  const outsider = await person(OTHER, "outsider", "owner");

  // No app before the terms are accepted, and none without the permission.
  const details = { title: "Job board", description: "Open jobs at a glance", icon: "fa-table-columns", color: "#0f766e" };
  assert.equal((await owner.call("POST", `${base}/apps`, { details, surfaces: ["portal_tab"] })).json().error, "disclosure_required");
  assert.equal((await viewer.call("POST", `${base}/studio/disclosure`, { name: "Viewer" })).json().error, "app_build_denied");
  assert.equal((await owner.call("POST", `${base}/studio/disclosure`, { name: "Olive Owner" })).json().disclosure.accepted, true);
  assert.equal((await builder.call("POST", `${base}/studio/disclosure`, { name: "Bea Builder" })).statusCode, 200);
  const created = (await owner.call("POST", `${base}/apps`, { details, surfaces: ["portal_tab", "project_view"] })).json();
  assert.equal(created.ok, true, JSON.stringify(created));
  const APP = created.app.id as string;
  const appUrl = `${base}/apps/${APP}`;
  const opened = (await owner.call("GET", appUrl)).json();
  assert.deepEqual(Object.keys(opened.tree).sort(), ["app.json", "src/main.js", "src/project.js", "styles/app.css"], "a new app starts with a manifest and one entry per place");
  assert.equal((await viewer.call("GET", appUrl)).json().error, "app_build_denied", "the files are for builders");
  assert.equal((await outsider.call("GET", appUrl)).statusCode, 403, "another organization's session never reaches it");

  // Saving: one commit per save, refused when someone else saved first, and every earlier state can be restored.
  let head = opened.app.head_commit_id as string;
  const save = async (who: Person, changes: unknown[], expected = head) => (await who.call("POST", `${appUrl}/commits`, { expected_head: expected, message: "Edit", changes })).json();
  const first = await save(owner, [{ path: "app.json", content: manifest({ data: ["company-profile.profile", "contacts.settings"], actions: ["work.todos.list"] }) }, { path: "src/main.js", content: MAIN }, { path: "src/project.js", delete: true }]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal((await save(builder, [{ path: "src/main.js", content: MAIN + "// late\n" }])).error, "app_head_moved", "a stale save is refused, not merged");
  head = first.head;
  assert.equal((await save(owner, [{ path: "../escape.js", content: "x" }])).error, "validation_error");
  assert.equal((await save(owner, [{ path: "src/run.php", content: "x" }])).error, "validation_error");
  const restored = (await owner.call("POST", `${appUrl}/restore`, { commit_id: opened.app.head_commit_id })).json();
  assert.ok(restored.tree["src/project.js"], "restoring brings the earlier files back as a new commit");
  const again = (await owner.call("POST", `${appUrl}/restore`, { commit_id: first.head })).json();
  head = again.head;
  assert.equal(((await owner.call("GET", `${appUrl}/commits`)).json().commits as unknown[]).length, 4, "nothing in history is rewritten");
  const diff = (await owner.call("GET", `${appUrl}/diff?from=${opened.app.head_commit_id}&to=${head}`)).json().files as { path: string; kind: string }[];
  assert.deepEqual(diff.map((file) => `${file.kind} ${file.path}`), ["modified app.json", "modified src/main.js", "deleted src/project.js"]);

  // Publishing: only with the permission, only what builds, and only what the publisher could use themself.
  assert.equal((await viewer.call("POST", `${appUrl}/publish`, {})).json().error, "app_manage_denied");
  const refused = (await builder.call("POST", `${appUrl}/publish`, {})).json();
  assert.equal(refused.error, "app_publish_blocked");
  assert.deepEqual((refused.details.diagnostics as { code: string; message: string }[]).filter((item) => item.code === "publisher_lacks_operation").map((item) => /uses (\S+):/.exec(item.message)?.[1]), ["contacts.settings"],
    "a builder without contacts access cannot publish an app that reads contacts");
  for (const [extra, code] of [[{ data: ["nothing.here"] }, "operation_unknown"], [{ actions: ["sandbox.people.seedRoofing"] }, "operation_blocked"], [{ actions: ["payments.payment.refund"] }, "operation_blocked"]] as const) {
    const bad = await save(owner, [{ path: "app.json", content: manifest(extra) }]);
    head = bad.head;
    const blocked = (await owner.call("POST", `${appUrl}/publish`, {})).json();
    assert.ok((blocked.details?.diagnostics as { code: string }[] | undefined)?.some((item) => item.code === code), `${code}: ${JSON.stringify(blocked)}`);
  }
  head = (await save(owner, [{ path: "app.json", content: manifest({ data: ["company-profile.profile", "contacts.settings"], actions: ["work.todos.list"], permissions: [{ key: "approve", label: "Approve jobs", default: false }] }) }])).head;
  const published = (await owner.call("POST", `${appUrl}/publish`, { notes: "First" })).json();
  assert.equal(published.version, 1, JSON.stringify(published));

  // The app joins App experience for everyone in the organization, under ids no platform app can have.
  const sessionApps = async (who: Person) => ((await who.call("GET", "/v1/platform/auth/session")).json().app_entitlements as { id: string; allowed: boolean }[]).filter((entry) => entry.id.startsWith("custom.")).map((entry) => `${entry.id}:${entry.allowed}`);
  assert.deepEqual(await sessionApps(viewer), [`custom.${APP}.tab:true`]);
  assert.deepEqual(((await viewer.call("GET", `${base}/runtime/apps`)).json().apps as { id: string; surfaces: { kind: string }[] }[]).map((entry) => [entry.id, entry.surfaces.map((surface) => surface.kind)]), [[APP, ["portal_tab"]]]);
  assert.deepEqual(await sessionApps(outsider), [], "another organization never sees it");

  const run = `${base}/runtime/${APP}`;
  const read = async (who: Person, request: unknown, channel = "published") => (await who.call("GET", `${run}/read?channel=${channel}&q=${q(request)}`)).json();
  const profile = { op: "data.read", source: { provider: "company-profile", export: "profile" } };
  const money = { op: "data.read", source: { provider: "contacts", export: "settings" } };
  const contacts = { op: "data.read", source: { provider: "assignee-directory", export: "types" } };

  // Declared and permitted: answered. Declared but not permitted for this person: refused by the data layer, as it would be anywhere.
  assert.equal((await read(viewer, profile)).result?.status, "ready", JSON.stringify(await read(viewer, profile)));
  assert.equal((await read(crew, profile)).result?.status, "denied", "an app shows a person nothing they could not see without it");
  assert.equal((await read(viewer, money)).result?.status, "denied");
  assert.notEqual((await read(owner, money)).result?.status, "denied", JSON.stringify(await read(owner, money)));
  // Not declared: refused before any permission is looked at, even for the owner.
  const undeclared = await read(owner, contacts);
  assert.equal(undeclared.error, "app_operation_undeclared", JSON.stringify(undeclared));
  // The organization is never taken from the app.
  assert.equal((await read(viewer, { op: "data.read", source: { provider: "company-profile", export: "profile", target: { scope: "organization", organizationId: OTHER } } })).error, "validation_error");
  assert.equal((await outsider.call("GET", `${run}/read?channel=published&q=${q(profile)}`)).statusCode, 403);

  // What the app may do for this person is told to the frame up front.
  const session = (await viewer.call("GET", `${run}/session`)).json().session;
  assert.deepEqual(session.operations.map((operation: { id: string; allowed: boolean }) => `${operation.id}:${operation.allowed}`), ["company-profile.profile:true", "contacts.settings:false", "work.todos.list:true"]);
  assert.deepEqual(session.permissions, { approve: false });
  assert.equal(session.viewer.id, viewer.userId);
  // The content host is named by the server's own setting and nothing else; unset, the page runs frames from srcdoc.
  assert.equal(session.frame_origin, "", "no content host unless the server is given one");
  process.env.APP_STUDIO_CONTENT_ORIGIN = "https://1m8usercontent.com/";
  try {
    assert.equal((await viewer.call("GET", `${run}/session`)).json().session.frame_origin, "https://1m8usercontent.com");
    const shell = await app.inject({ method: "GET", url: "/v1/app-studio/frame/v1/shell.html" });
    assert.deepEqual([shell.statusCode, String(shell.headers["content-security-policy"]).startsWith("sandbox allow-scripts; default-src 'none';"), shell.headers["set-cookie"]], [200, true, undefined], "the frame document needs no sign-in and sets nothing");
    assert.equal((await app.inject({ method: "GET", url: "/v1/app-studio/frame/v99/shell.html" })).statusCode, 404);
  } finally { delete process.env.APP_STUDIO_CONTENT_ORIGIN; }
  const bundle = (await viewer.call("GET", `${run}/bundle?hash=${session.bundle_hash}`)).json().bundle;
  assert.ok(bundle.js.includes("__fmApp") && !("modules" in bundle), "the published code, without the build's source map");
  assert.equal((await viewer.call("GET", `${run}/session?channel=development`)).json().error, "app_build_denied", "only builders run the development version");

  // An app's permission can be given to one person in this app only, by someone who holds it, and it is off until given.
  const grant = (who: Person, body: unknown, id = APP) => who.call("PUT", `${base}/apps/${id}/grants`, body).then((response) => response.json());
  assert.equal((await grant(builder, { permission: "view_contacts", subject_kind: "user", subject_id: viewer.userId, allow: true })).error, "app_grant_exceeds_own", "nobody gives what they do not hold");
  assert.equal((await grant(owner, { permission: "manage_billing", subject_kind: "user", subject_id: viewer.userId, allow: true })).error, "app_permission_unused", "only what the app asks for");
  assert.equal((await grant(viewer, { permission: "view_contacts", subject_kind: "user", subject_id: viewer.userId, allow: true })).error, "app_manage_denied");
  assert.equal((await grant(owner, { permission: "view_contacts", subject_kind: "user", subject_id: viewer.userId, allow: true })).ok, true);
  assert.equal((await grant(owner, { permission: "custom:approve", subject_kind: "user", subject_id: viewer.userId, allow: true })).ok, true);
  assert.notEqual((await read(viewer, money)).result?.status, "denied", "the person now reads contact settings inside this app");
  assert.equal((await read(crew, money)).result?.status, "denied", "and nobody else does");
  assert.deepEqual((await viewer.call("GET", `${run}/session`)).json().session.permissions, { approve: true });
  // ... and nowhere else: not through the platform's own data route, and not in another app.
  const direct = (await viewer.call("POST", `/v1/publication/organizations/${ORG}/data/read`, { provider: "contacts", export: "settings", target: { scope: "organization", organizationId: ORG } })).json();
  assert.equal(direct.status, "denied", JSON.stringify(direct));
  const second = (await owner.call("POST", `${base}/apps`, { details: { ...details, title: "Second" }, surfaces: ["portal_tab"] })).json().app.id as string;
  const secondHead = (await owner.call("GET", `${base}/apps/${second}`)).json().app.head_commit_id;
  await owner.call("POST", `${base}/apps/${second}/commits`, { expected_head: secondHead, changes: [{ path: "app.json", content: manifest({ data: ["contacts.settings"] }) }] });
  assert.equal((await owner.call("POST", `${base}/apps/${second}/publish`, {})).json().version, 1);
  invalidateOrganizationApps(ORG);
  assert.equal((await viewer.call("GET", `${base}/runtime/${second}/read?channel=published&q=${q(money)}`)).json().result?.status, "denied", "a permission given in one app means nothing in another");
  // What was handed out lasts only while the person who gave it still holds it.
  const lender = await person(ORG, "lender", { manage_custom_apps: true, view_contacts: true });
  assert.equal((await grant(lender, { permission: "view_contacts", subject_kind: "user", subject_id: crew.userId, allow: true })).ok, true);
  assert.notEqual((await read(crew, money)).result?.status, "denied");
  await setPermissions(ORG, lender, { manage_custom_apps: true });
  assert.equal((await read(crew, money)).result?.status, "denied", "taking the giver's access away takes back what they gave");
  assert.equal((await grant(owner, { permission: "view_contacts", subject_kind: "user", subject_id: viewer.userId, allow: null })).ok, true);
  assert.equal((await read(viewer, money)).result?.status, "denied", "removing the entry returns the person to their own access");

  // A version stops doing what its publisher can no longer do, until someone who can publishes it again.
  head = (await save(builder, [{ path: "app.json", content: manifest({ data: ["company-profile.profile"] }) }])).head;
  assert.equal((await builder.call("POST", `${appUrl}/publish`, {})).json().version, 2);
  assert.equal((await read(viewer, profile)).result?.status, "ready");
  await setPermissions(ORG, builder, { build_custom_apps: true, manage_custom_apps: true });
  const lapsed = await read(viewer, profile);
  assert.equal(lapsed.error, "app_publisher_lapsed", JSON.stringify(lapsed));
  assert.equal((await owner.call("POST", `${appUrl}/publish`, {})).json().version, 3);
  assert.equal((await read(viewer, profile)).result?.status, "ready");

  // The development version runs as the builder, with the builder's own permissions, and keeps its own storage.
  const write = async (who: Person, request: unknown, channel = "published") => (await who.call("POST", `${run}/write`, { channel, request })).json();
  assert.equal((await write(viewer, { op: "storage.set", scope: "organization", key: "board", value: { columns: 3 } })).ok, true);
  assert.deepEqual((await read(crew, { op: "storage.get", scope: "organization", key: "board" })).result.value, { columns: 3 }, "organization storage is shared by the app's people");
  assert.equal((await read(owner, { op: "storage.get", scope: "organization", key: "board" }, "development")).result.found, false, "development never touches what the published app saved");
  assert.equal((await write(viewer, { op: "storage.set", scope: "user", key: "mine", value: 1 })).ok, true);
  assert.equal((await read(crew, { op: "storage.get", scope: "user", key: "mine" })).result.found, false, "a person's own storage is theirs");
  assert.equal((await viewer.call("GET", `${base}/runtime/${second}/read?channel=published&q=${q({ op: "storage.get", scope: "organization", key: "board" })}`)).json().result.found, false, "one app never reads another's storage");
  assert.equal((await write(viewer, { op: "storage.set", scope: "user", key: "big", value: "x".repeat(70_000) })).error, "app_storage_value_too_large");
  assert.equal((await write(viewer, { op: "actions.invoke", action: "work.todos.list", input: {} })).error, "app_operation_undeclared", "version 3 no longer declares it");

  // Who has the app is App experience: taking it away closes its routes for that person.
  assert.equal((await owner.call("PATCH", appUrl, { visibility: "selected" })).json().app.visibility, "selected");
  assert.deepEqual(await sessionApps(viewer), [`custom.${APP}.tab:false`, `custom.${second}.tab:true`]);
  assert.equal((await read(viewer, profile)).error, "app_access_denied");
  await owner.call("PATCH", appUrl, { visibility: "everyone" });
  assert.equal((await read(viewer, profile)).result?.status, "ready");
  // Taking it down removes it for everyone but its builders; the switch being off removes everything.
  assert.equal((await owner.call("POST", `${appUrl}/unpublish`, {})).json().app.published_version, 0);
  assert.equal((await read(viewer, profile)).error, "app_not_published");
  await saveCapabilityValues(ORG, { "apps.studio": false });
  assert.deepEqual(await sessionApps(viewer), []);
  assert.equal((await owner.call("GET", `${base}/studio`)).statusCode, 403);
});

test("an app grant cannot be forged, and it only ever removes", async () => {
  const ORG = String((await storage.createOrganization({ name: "Grant Roofing" })).id);
  await saveCapabilityValues(ORG, { "platform.expanded_access": true });
  const admin = await person(ORG, "admin", "owner");
  const auth = await backgroundAuthContext(ORG, admin.userId);
  const target = { scope: "organization" as const, organizationId: ORG };
  const policy = { scopes: ["organization" as const], permissions: ["view_projects"] };
  await authorizePublication(appPublicationContext(auth, { appId: "capp_aaaaaaaaaaaa", operations: ["projects.record"] }), target, policy, "projects.record");
  await assert.rejects(() => authorizePublication(appPublicationContext(auth, { appId: "capp_aaaaaaaaaaaa", operations: ["projects.record"] }), target, policy, "contacts.settings"), /has not declared contacts\.settings/);
  // A context that only says it is an app, or carries a grant shaped like one, is refused: grants are issued, not built.
  await assert.rejects(() => authorizePublication({ ...userPublicationContext(auth), executionKind: "app" }, target, policy, "projects.record"), /needs its app grant/);
  await assert.rejects(() => authorizePublication({ ...userPublicationContext(auth), executionKind: "app", app: { appId: "capp_aaaaaaaaaaaa", organizationId: ORG, operations: ["projects.record"] } }, target, policy, "projects.record"), /needs its app grant/);
  await assert.rejects(() => authorizePublication({ ...appPublicationContext(auth, { appId: "capp_aaaaaaaaaaaa", operations: ["projects.record"] }), executionKind: "api" }, target, policy, "contacts.settings"), /needs its app grant/,
    "a grant is never dropped by changing the kind");
  assert.throws(() => appPublicationContext(auth, { appId: "capp_aaaaaaaaaaaa", operations: ["projects.*"] }), /explicit operations/);
});

test("the documents' example apps build, and use only operations that exist", async () => {
  // The examples are what a model copies first. If FirstMate changes under them (an operation renamed or removed, a
  // kit rule tightened) this fails, and the document is corrected before any model learns something untrue.
  const { readFile } = await import("node:fs/promises");
  const { initializePublication } = await import("../platform/publication/bootstrap.js");
  const { manifestRequirements } = await import("../app-studio/permissions.js");
  await initializePublication();
  const text = (await readFile(new URL("../../app-kit/v1/docs/examples.md", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const sections = text.split(/^## /m).slice(1).filter((section) => /^\d/.test(section));
  assert.equal(sections.length, 3);
  for (const section of sections) {
    const title = section.split("\n")[0]!;
    const files = [...section.matchAll(/^`([^`\n]+)`\n```[a-z]*\n([\s\S]*?)\n```/gm)].map((match) => ({ path: match[1]!, encoding: "utf8" as const, content: match[2]! + "\n" }));
    assert.ok(files.some((file) => file.path === "app.json"), `${title}: has its manifest`);
    const built = await buildApp(files);
    assert.deepEqual(built.diagnostics, [], `${title}: builds with no errors or warnings`);
    assert.deepEqual(manifestRequirements(built.bundle!.manifest).diagnostics, [], `${title}: every operation it declares is published and open to apps`);
    // Everything the code calls is declared: an example that forgets one would teach apps that fail at run time.
    const code = files.filter((file) => file.path.endsWith(".js")).map((file) => file.content).join("\n");
    const used = [...code.matchAll(/fm\.(?:data\.(?:read|list|select)|actions\.run|can)\("([^"]+)"/g)].map((match) => match[1]!);
    const declared = new Set([...built.bundle!.manifest.data, ...built.bundle!.manifest.actions]);
    assert.deepEqual([...new Set(used)].filter((id) => !declared.has(id)), [], `${title}: declares what it uses`);
  }
});
