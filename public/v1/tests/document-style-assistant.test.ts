import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// The document style tools (GP-335): the styles a document can have, and changing its style as the editor's theme switch does.
const dir = await mkdtemp(path.join(os.tmpdir(), "document-style-assistant-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_document_styles";
const person = (userId: string, permissions: Record<string, boolean> = { "*": true }, role = "owner") => ({ orgId: ORG, userId, role, permissions, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true, "platform.documents": true } }, applicationAccess: { management: { enabled: true, permissions } } }) as any;
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

test("proposal_builder_styles and proposal_builder_style: the library's styles, the current one, applied with the page refitted", async () => {
  await import("../src/app.js").catch(() => null);
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Document styles" });
  const { ensureDefaultDocumentAssets } = await import("../documents/library-copies.js");
  await ensureDefaultDocumentAssets(ORG);
  const owner = person("owner");
  const service = await import("../documents/service.js");
  const { document } = await service.createDocumentInstance(ORG, "", { document_type: "proposal", template_id: "tpl_instant_roofing_detailed" }, owner);
  const docId = String(document.id);
  assert.ok(document.template_ref, "the proposal is drawn from its template");
  const subject = `agentic-flow:proposal_generate:${docId}`;

  const { documentStyleTools, documentStylePatch } = await import("../documents/style-assistant.js");
  const tool = (name: string) => documentStyleTools.find((entry) => entry.name === name)!;
  const listed = await tool("proposal_builder_styles").execute(run(owner, subject), {}, "r1") as any;
  const ids = listed.themes.map((theme: any) => theme.id);
  // Every library style, in its order (Blank is on dev's library, not yet in the snapshot tests read).
  const { libraryThemeStyles } = await import("../documents/library-copies.js");
  const library = libraryThemeStyles().map((entry) => entry.id);
  assert.ok(library.includes("thm_triangles") && library.includes("thm_margin") && library.includes("thm_clean"));
  assert.deepEqual(ids.slice(0, library.length), library);
  assert.ok(ids.includes(listed.current.id), "the current style is one of them");
  assert.ok(listed.current.name);

  // Another style than the current one, by the conversation's document.
  const target = listed.themes.find((theme: any) => theme.id !== listed.current.id && theme.id !== "thm_clean" && library.includes(theme.id));
  const expected = await documentStylePatch(ORG, document, target.id);
  const applied = run(owner, subject);
  const result = await tool("proposal_builder_style").execute(applied, { theme_id: target.id }, "w1") as any;
  assert.deepEqual(result, { ok: true, current: { id: target.id, name: target.name } });
  const { readDocumentInstance } = await import("../documents/storage.js");
  const saved = await readDocumentInstance(ORG, docId);
  assert.equal((saved.theme_ref as any)?.theme_id, target.id);
  // The page is refitted the way the editor does: the same overrides as the patch the picker sends.
  assert.ok(Array.isArray(expected.overrides) && expected.overrides.length, "a style with other margins refits the page");
  assert.deepEqual((saved.overrides as any[]).map(({ id: _id, ...op }) => op), (expected.overrides as any[]).map(({ id: _id, ...op }: any) => op));
  assert.equal(applied.renders.at(-1).widget, "preview");
  assert.match(applied.changeLog.join(" "), new RegExp(target.name));
  assert.equal(((await tool("proposal_builder_styles").execute(run(owner, subject), {}, "r2")) as any).current.id, target.id);

  // By name too; the same style again changes nothing; an unknown one lists what there is.
  const clean = await tool("proposal_builder_style").execute(run(owner, subject), { theme_id: "clean" }, "w2") as any;
  assert.equal(clean.current.id, "thm_clean");
  assert.equal(((await readDocumentInstance(ORG, docId)).theme_ref as any)?.theme_id, "thm_clean");
  assert.equal(((await tool("proposal_builder_style").execute(run(owner, subject), { theme_id: "thm_clean" }, "w3")) as any).unchanged, true);
  assert.match(JSON.stringify(await tool("proposal_builder_style").execute(run(owner, subject), { theme_id: "thm_nope" }, "w4")), /no style .*thm_nope.*Triangles \(thm_triangles\)/);

  // A named document wins over the conversation's; no document at all, or no access, is refused.
  assert.equal(((await tool("proposal_builder_styles").execute(run(owner, "material-calculations"), { document_id: docId }, "r3")) as any).current.id, "thm_clean");
  assert.match(JSON.stringify(await tool("proposal_builder_styles").execute(run(owner, "material-calculations"), {}, "r4")), /Say which document/);
  assert.match(JSON.stringify(await tool("proposal_builder_style").execute(run(person("viewer", { view_projects: false }, "member"), subject), { theme_id: "thm_clean" }, "w5")), /needs access to projects/);
});
