import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const docsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const output = [];
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) output.push(...await walk(target));
    else output.push(target);
  }
  return output;
}

const files = await walk(docsRoot);
const textFiles = files.filter((file) => /\.(?:html|css|js|mjs|json|xml|md)$/.test(file));
const textByFile = new Map(await Promise.all(textFiles.map(async (file) => [file, await readFile(file, "utf8")])));

test("documentation contains no private development base URLs", () => {
  const forbidden = [
    ["local", "host"].join(""),
    ["127", "0", "0", "1"].join("."),
    [31, 1].join("0"),
    ["Local", "Testing"].join(" ")
  ];
  for (const [file, source] of textByFile) {
    for (const needle of forbidden) {
      assert.equal(source.includes(needle), false, `${path.relative(docsRoot, file)} contains forbidden marker ${needle}`);
    }
  }
});

test("every HTML id is unique and every relative href resolves", async () => {
  const htmlFiles = files.filter((file) => file.endsWith(".html"));
  for (const file of htmlFiles) {
    const source = textByFile.get(file);
    const ids = [...source.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, `${path.relative(docsRoot, file)} has duplicate ids`);

    const hrefs = [...source.matchAll(/\shref="([^"]+)"/g)].map((match) => match[1]);
    for (const href of hrefs) {
      if (/^(?:https?:|mailto:|#)/.test(href)) {
        if (href.startsWith("#")) assert.ok(ids.includes(href.slice(1)), `${href} is missing in ${file}`);
        continue;
      }
      const [relativeTarget, fragment] = href.split("#");
      let target = path.resolve(path.dirname(file), relativeTarget);
      const targetInfo = await stat(target).catch(() => null);
      if (targetInfo?.isDirectory()) target = path.join(target, "index.html");
      assert.ok(await stat(target).catch(() => null), `${href} from ${path.relative(docsRoot, file)} does not resolve`);
      if (fragment && target.endsWith(".html")) {
        const targetSource = textByFile.get(target) ?? await readFile(target, "utf8");
        assert.match(targetSource, new RegExp(`\\sid=["']${fragment}["']`), `${href} points to a missing id`);
      }
    }
  }
});

test("sandbox explorer enforces its security and workflow contract", () => {
  const source = textByFile.get(path.join(docsRoot, "app.js"));
  assert.match(source, /startsWith\("fmk_test_"\)/);
  assert.match(source, /Live keys are refused before any network request/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
  assert.match(source, /headers\["Idempotency-Key"\] = state\.idempotencyKey/);
  assert.match(source, /idempotent_replay/);
  assert.match(source, /POLL_DELAYS/);
  assert.match(source, /downloadResponse/);
  assert.match(source, /pagehide/);
  assert.doesNotMatch(source, /normalizeDocumentedReportOptions/);
});

test("reference describes sandbox limits and authoritative launch pricing", () => {
  const source = textByFile.get(path.join(docsRoot, "apis", "firstmeasure", "index.html"));
  assert.match(source, /amount_charged<\/code> is always <code>0/);
  assert.match(source, /no outbound completion webhook/i);
  assert.match(source, /Residential full report<\/td><td>\$7/);
  assert.match(source, /Commercial or multifamily full report<\/td><td>\$12/);
  assert.doesNotMatch(source, /gutter/i);
  assert.doesNotMatch(source, /weather report/i);
  assert.match(source, /Request echo diagnostic/);
});

const firstmateDir = path.join(docsRoot, "apis", "firstmate");
const firstmatePages = ["index", "install", "connect", "keys", "limits", "http", "versions", "reference", "changelog"].map((name) => path.join(firstmateDir, `${name}.html`));

test("every FirstMate API page exists, shares the navigation, and loads its scripts", () => {
  for (const file of firstmatePages) {
    const source = textByFile.get(file);
    assert.ok(source, `${path.relative(docsRoot, file)} is missing`);
    for (const page of firstmatePages) assert.ok(source.includes(`href="${path.basename(page)}"`), `${path.basename(file)} does not link ${path.basename(page)}`);
    assert.match(source, /<script src="\.\.\/\.\.\/\.\.\/libraries\/api-access\/agent-setup\.js"><\/script>\s*<script src="setup-notes\.js"><\/script>\s*<script src="firstmate\.js"><\/script>/);
    assert.match(source, /llms\.txt/, `${path.basename(file)} does not point agents at llms.txt`);
  }
  for (const entry of ["index.html", "apis/index.html", "libraries/index.html", "apis/firstmeasure/index.html"]) {
    assert.match(textByFile.get(path.join(docsRoot, entry)), /apis\/firstmate\/connect\.html|firstmate\/connect\.html/, `${entry} has no FirstMate API navigation`);
  }
});

test("customer pages name no internal files, permission ids or staff tools", () => {
  const forbidden = [/public\/v1/, /\.ts\b/, /api-access\//, /exposure\.ts/, /\bconnect_api(_write)?\b/, /restricted_open/, /platform\.api_access/, /capability_defs/, /docs\/architecture/];
  for (const file of firstmatePages) {
    const visible = textByFile.get(file).replace(/<script[\s\S]*?<\/script>/g, "");
    for (const pattern of forbidden) assert.doesNotMatch(visible, pattern, `${path.basename(file)} mentions ${pattern}`);
  }
});

test("the operation reference and restricted list are rendered from the live catalog, not copied", () => {
  const script = textByFile.get(path.join(firstmateDir, "firstmate.js"));
  assert.match(script, /\/v1\/api\/reference\?summary=1/);
  assert.match(script, /\/v1\/api\/reference\/" \+ operation\.kind/);
  assert.match(script, /\/v1\/api\/reference\/changelog/);
  assert.doesNotMatch(textByFile.get(path.join(firstmateDir, "reference.html")), /company-profile\.save|contacts\.records/, "operation ids are not hand-copied into the reference page");
  assert.match(textByFile.get(path.join(firstmateDir, "limits.html")), /id="restrictedList"/);
});

test("connect uses the shared setup snippets, adds key-out-of-file forms, and never stores a key", async () => {
  const shared = (await import(pathToFileURL(path.resolve(docsRoot, "..", "libraries", "api-access", "agent-setup.js")).href)).default;
  const ids = shared.setups({ client: "other", origin: "https://app.1m8.ai" }).map((setup) => setup.id);
  const context = {};
  new Function("window", textByFile.get(path.join(firstmateDir, "setup-notes.js")))(context);
  const extras = context.FirstMateSetupNotes;
  for (const id of ids) assert.ok(extras.notes[id], `the docs have no notes for the shared setup ${id}`);
  for (const id of Object.keys(extras.notes)) assert.ok(ids.includes(id), `notes for ${id}, which the shared setup no longer has`);
  assert.match(extras.checked, /^\d{4}-\d{2}-\d{2}$/);
  const url = "https://app.1m8.ai/v1/api/mcp", key = shared.KEY_PLACEHOLDER;
  const text = (id) => extras.notes[id].blocks({ url, key }).map((block) => block.text).join("\n");
  for (const id of Object.keys(extras.notes)) for (const block of extras.notes[id].blocks({ url, key })) if (block.language === "json") JSON.parse(block.text);
  assert.match(text("claude-code"), /"type": "http"[\s\S]*\$\{FIRSTMATE_API_KEY\}/);
  assert.match(text("codex"), /bearer_token_env_var = "FIRSTMATE_API_KEY"/);
  assert.match(text("cursor"), /\$\{env:FIRSTMATE_API_KEY\}/);
  assert.match(extras.rest.blocks({ url, key }).map((block) => block.text).join("\n"), /\/v1\/api\/data\/read/);
  for (const source of [...textByFile.values()]) assert.doesNotMatch(source, /fmpk_[A-Za-z0-9_-]{16,}/, "a real-looking key is committed");
  const script = textByFile.get(path.join(firstmateDir, "firstmate.js"));
  assert.match(script, /FirstMateAgentSetup/);
  assert.doesNotMatch(script, /localStorage|sessionStorage|document\.cookie/);
  assert.match(script, /pagehide[\s\S]{0,60}keyInput\.value = ""/);
});

test("the install page and root llms.txt lead an agent to the install guide, from the shared setup module", async () => {
  const shared = (await import(pathToFileURL(path.resolve(docsRoot, "..", "libraries", "api-access", "agent-setup.js")).href)).default;
  const installs = shared.installs({ origin: "https://app.1m8.ai" });
  assert.deepEqual(installs.map((entry) => entry.id), ["claude-code", "codex", "cursor", "antigravity", "claude-app", "chatgpt", "mcp"]);
  const all = (entry) => [...entry.steps, ...entry.signIn].map((step) => step.code || "").join("\n");
  const byId = Object.fromEntries(installs.map((entry) => [entry.id, entry]));
  assert.match(all(byId["claude-code"]), /^claude mcp add --transport http firstmate https:\/\/app\.1m8\.ai\/v1\/api\/mcp$/m);
  assert.match(all(byId["claude-code"]), /^claude mcp login firstmate$/m);
  assert.match(all(byId.codex), /^codex mcp add firstmate --url https:\/\/app\.1m8\.ai\/v1\/api\/mcp$/m);
  assert.match(all(byId.antigravity), /"serverUrl"/);
  for (const entry of installs) {
    assert.ok(entry.who === "agent" || entry.who === "person");
    for (const step of [...entry.steps, ...entry.signIn]) { assert.ok(step.text); if (step.language === "json") JSON.parse(step.code); assert.doesNotMatch(step.code || "", /fmpk_/, `${entry.id} sign-in install must not need a key`); }
  }
  assert.equal(byId.chatgpt.who, "person");
  assert.equal(byId["claude-app"].who, "person");
  const link = shared.cursorInstallLink("https://app.1m8.ai");
  const url = new URL(link);
  assert.equal(url.protocol, "cursor:");
  assert.equal(url.searchParams.get("name"), "firstmate");
  assert.deepEqual(JSON.parse(Buffer.from(url.searchParams.get("config"), "base64").toString("utf8")), { url: "https://app.1m8.ai/v1/api/mcp" });
  const page = textByFile.get(path.join(firstmateDir, "install.html"));
  assert.match(page, /id="installTabs"/);
  assert.match(page, /\/v1\/api\/install\.md/);
  assert.match(page, /Settings › Connections › API &amp; agents/);
  const script = textByFile.get(path.join(firstmateDir, "firstmate.js"));
  assert.match(script, /shared\.installs\(/);
  assert.match(script, /cursorInstallLink\(origin\)/);
  const llms = await readFile(path.resolve(docsRoot, "..", "llms.txt"), "utf8");
  assert.match(llms, /^# FirstMate\r?\n\r?\n> /);
  assert.ok(llms.indexOf("/v1/api/install.md") < llms.indexOf("/v1/api/llms.txt"), "llms.txt points to the install guide first");
  assert.match(llms, /\/v1\/api\/mcp/);
  assert.match(llms, /Settings › Connections › API & agents/);
  assert.doesNotMatch(llms, /dev\.1m8\.ai/);
  for (const marker of ["local" + "host", "127.0" + ".0.1"]) assert.ok(!llms.includes(marker));
  for (const href of llms.match(/\]\((\/documentation\/[^)#?]+)/g) || []) {
    const file = path.resolve(docsRoot, "..", href.slice(3));
    await stat(file).catch(() => assert.fail(`llms.txt links a missing page ${href.slice(2)}`));
  }
});
