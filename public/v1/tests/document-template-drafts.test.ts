import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// The one draft a template has while it is edited (documents/template-drafts.ts), and the assistant's tools over it.
test("a template's draft is saved apart from what is published, refuses a stale save, and is published or discarded", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "template-drafts-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
  try {
    const signup = await import("../signup-sandbox/service.js");
    await signup.ensureSeedData();
    const { authContext } = await signup.createTestInstance("swf_instant_full_org");
    await (await import("../platform/capabilities.js")).saveCapabilityValues(authContext.orgId, { "platform.documents": true, "documents.templates_studio": true });
    await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
    const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session);
    const drafts = await import("../documents/template-drafts.js");
    const storage = await import("../documents/storage.js");
    const { documentTemplateEditingTools: tools } = await import("../documents/template-assistant.js");
    const run = async (name: string, input: Record<string, unknown>): Promise<any> => await (tools.find((tool) => tool.name === name) as any).execute({ ctx, orgId: ctx.orgId, scratch: {}, renders: [], pending_renders: [] }, input);

    const [first] = (await drafts.findTemplates(ctx.orgId, "invoice"));
    assert.ok(first, "a template is found by name");
    const id = String(first.id), version = Number(first.current_version);
    const opened = await drafts.readTemplateForEditing(ctx.orgId, id);
    assert.equal(opened.has_draft, false);
    assert.ok((opened.definition.pages as unknown[]).length, "with no draft, the published definition is edited");

    const edited = structuredClone(opened.definition) as any;
    edited.pages[0].name = "Edited page";
    const saved = await drafts.saveTemplateDraft(ctx, id, edited, { expected_revision: opened.revision, department_access: "restricted", department_ids: [] });
    assert.equal(saved.has_draft, true);
    assert.equal((saved.definition as any).pages[0].name, "Edited page");
    assert.equal(saved.template.draft, undefined, "the row does not carry the draft's definition");
    assert.notEqual((await storage.readDocumentTemplateVersion(ctx.orgId, id, version) as any).definition.pages[0].name, "Edited page", "what is published is unchanged");
    assert.equal(Number((await storage.readDocumentTemplate(ctx.orgId, id)).current_version), version);

    await assert.rejects(drafts.saveTemplateDraft(ctx, id, edited, { expected_revision: opened.revision }), (error: any) => Number(error.status ?? error.statusCode) === 409, "a save over a newer one is refused");
    await assert.rejects(drafts.saveTemplateDraft(ctx, id, { pages: "no" } as any), /not valid/);

    const discarded = await drafts.discardTemplateDraft(ctx, id);
    assert.equal(discarded.has_draft, false);
    assert.notEqual((discarded.definition as any).pages[0].name, "Edited page");

    // The assistant edits the same draft, and publishing is its own step.
    const listed = await run("document_templates_list", {});
    assert.match(JSON.stringify(listed), new RegExp(id));
    await drafts.saveTemplateDraft(ctx, id, edited);
    const published = await drafts.publishTemplateDraft(ctx, id);
    assert.equal(Number(published.template.current_version), version + 1);
    assert.equal(published.has_draft, false);
    assert.equal((published.definition as any).pages[0].name, "Edited page");

    // The theme: none chosen follows the organization's default as it is when a document is made; chosen stays.
    const { saveBranchModule } = await import("../platform/storage.js");
    const { createDocumentInstance } = await import("../documents/service.js");
    const standard = (theme: string) => saveBranchModule(ctx.orgId, "default", "document_setup", { data: { default_theme_id: theme } }, { replace: true });
    const make = async (templateId: string): Promise<any> => (await createDocumentInstance(ctx.orgId, "", { title: "Theme", document_type: (await storage.readDocumentTemplate(ctx.orgId, templateId) as any).document_type, template_id: templateId, params: {} }, ctx)).document;
    const made = async (templateId: string) => String((await make(templateId)).theme_ref?.theme_id);
    const themed = (theme: string) => run("document_template_theme_set", { template: id, theme });
    await standard("thm_margin");
    const listedThemes = await run("document_template_themes", { template: id });
    assert.equal(listedThemes.company_default.theme_id, "thm_margin");
    assert.deepEqual([(await themed("default")).error, (await drafts.readTemplateForEditing(ctx.orgId, id)).definition.theme_ref ?? null], [undefined, null]);
    await drafts.publishTemplateDraft(ctx, id);
    const older = await make(id);
    assert.equal(older.theme_ref.theme_id, "thm_margin");
    await standard("thm_triangles");
    assert.equal((await drafts.readTemplateForEditing(ctx.orgId, id)).default_theme_id, "thm_triangles");
    assert.equal(await made(id), "thm_triangles", "a new document takes the new default");
    assert.equal(((await storage.readDocumentInstance(ctx.orgId, older.id)) as any).theme_ref.theme_id, "thm_margin", "an older one keeps its own");
    const before = await drafts.readTemplateForEditing(ctx.orgId, id);
    const display: any[] = [];
    const shownIn = await (tools.find((tool) => tool.name === "document_template_theme_show") as any).execute({ ctx, orgId: ctx.orgId, renders: display, pending_renders: [], scratch: { threadSubjectId: `agentic-flow:template_edit:${id}` } }, { theme: "clean" });
    assert.equal(shownIn.shown, "Clean", JSON.stringify(shownIn));
    assert.equal(display.at(-1)?.set?.theme, "thm_clean");
    assert.deepEqual(await drafts.readTemplateForEditing(ctx.orgId, id), before, "showing a theme changes nothing");
    await themed("Clean"); await drafts.publishTemplateDraft(ctx, id);
    assert.equal(await made(id), "thm_clean", "a chosen theme is kept whatever the default is");
    const untouched = (await storage.listDocumentTemplates(ctx.orgId) as any[]).find((row) => row.document_type === "proposal" && row.id !== id);
    const fresh = await drafts.readTemplateForEditing(ctx.orgId, String(untouched.id));
    assert.equal(fresh.definition.theme_ref, null, "an untouched library template follows the default");
    assert.equal(await made(String(untouched.id)), fresh.default_theme_id);

    const denied = { ...ctx, permissions: {}, effectivePermissions: {}, roles: ["viewer"], role: "viewer", isPlatformAdmin: false } as any;
    await assert.rejects(drafts.saveTemplateDraft(denied, id, edited), /permission/i);
  } finally {
    await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
});
