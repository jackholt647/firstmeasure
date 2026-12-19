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
    const run = async (name: string, input: Record<string, unknown>): Promise<any> => await (tools.find((tool) => tool.name === name) as any).execute({ ctx, orgId: ctx.orgId, renders: [], pending_renders: [] }, input);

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

    const denied = { ...ctx, permissions: {}, effectivePermissions: {}, roles: ["viewer"], role: "viewer", isPlatformAdmin: false } as any;
    await assert.rejects(drafts.saveTemplateDraft(denied, id, edited), /permission/i);
  } finally {
    await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
});
