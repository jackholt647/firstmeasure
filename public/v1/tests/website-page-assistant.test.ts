import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// The page workspace (websites/page-flow.ts) and the shared assistant's website_page_* tools (websites/page-assistant.ts):
// a page is read, its wording and sections changed as its draft, and published only by its own tool.
test("the assistant reads a website page, changes its draft and publishes it; the workspace is about one page", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "website-page-assistant-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
  try {
    const signup = await import("../signup-sandbox/service.js");
    await signup.ensureSeedData();
    const { authContext } = await signup.createTestInstance("swf_instant_full_org");
    await (await import("../platform/capabilities.js")).saveCapabilityValues(authContext.orgId, { "platform.documents": true, "documents.templates_studio": true, "apps.web_editor": true, "web_editor.public_sites": true, "web_editor.portal_pages": true, "platform.customer_portal": true });
    await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
    const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session);
    const websites = await import("../websites/service.js");
    const storage = await import("../websites/storage.js");
    const site = await websites.createPublicSite(ctx.orgId, "Main site", ctx);
    const pageId = String(site.home_page_id);
    assert.ok(pageId, "the new site has a home page");
    const startVersion = Number((await storage.readPage(ctx.orgId, pageId)).published_version || 0);

    const { websitePageTools: tools, WEB_PAGE_EDIT_SUBJECT } = await import("../websites/page-assistant.js");
    const subject = `${WEB_PAGE_EDIT_SUBJECT}${pageId}`;
    const run = async (name: string, input: Record<string, unknown>, inWorkspace = true): Promise<any> => {
      const agentRun: any = { ctx, orgId: ctx.orgId, renders: [], pending_renders: [], changeLog: [], settings: {}, scratch: inWorkspace ? { threadSubjectId: subject } : {} };
      const result = await (tools.find((tool) => tool.name === name) as any).execute(agentRun, input);
      return { ...result, renders: agentRun.renders };
    };

    const listed = await run("website_pages_list", {}, false);
    assert.match(JSON.stringify(listed), new RegExp(pageId));
    const outsideWorkspace = await run("website_page_read", {}, false);
    assert.match(String(outsideWorkspace.error || JSON.stringify(outsideWorkspace)), /which page/i, "outside the workspace a page must be named");

    const read = await run("website_page_read", {});
    assert.equal(read.page_id, pageId, "in the workspace the page is the workspace's");
    assert.ok(read.root_id && read.sections.length, "its sections are listed under the root frame");
    let textId = "";
    const visit = (nodes: any[]) => nodes.forEach((node) => { if (!textId && node.type === "text") textId = node.id; visit(node.children || []); });
    visit(read.sections);
    assert.ok(textId, "the page has text");

    const edited = await run("website_page_edit_text", { edits: [{ node_id: textId, text: "Roofs done right" }] });
    assert.equal(edited.ok, true, JSON.stringify(edited));
    assert.ok(edited.renders.some((render: any) => render.type === "agentic_widget" && render.widget === "page" && render.set?.revision), "the open editor is told to read the new draft");
    const stored = await storage.readPage(ctx.orgId, pageId);
    assert.match(JSON.stringify((stored.draft as any).definition), /Roofs done right/, "the change is the page's draft");
    assert.equal(Number(stored.published_version || 0), startVersion, "nothing is published by an edit");

    const added = await run("website_page_layout", { changes: [{ op: "insert_text", inside: read.root_id, text: "Call us today" }] });
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal(added.new_ids.length, 1);
    const drawn = (await run("website_page_read", {})).sections as any[], own = drawn.find((section) => JSON.stringify(section).includes(added.new_ids[0]));
    assert.ok(own.type === "frame" && own.id !== added.new_ids[0], "what is put straight on the page gets a section with room around it");
    const paged = await run("website_page_layout", { changes: [{ op: "add_page" }] });
    assert.match(JSON.stringify(paged.errors), /sections/, "paged-document changes are refused on a web page");

    const published = await run("website_page_publish", {});
    assert.equal(published.version, startVersion + 1);

    // The portal's look: the same record the editor's tray saves, live at once, one setting never clearing another.
    const { portalLookTools } = await import("../websites/portal-assistant.js");
    await websites.ensureDefaultWebsites(ctx.orgId, ctx);
    const portalId = String((await storage.listSites(ctx.orgId)).find((entry: any) => entry.site_kind === "customer_portal")!.id);
    const portalRun = async (name: string, input: Record<string, unknown>): Promise<any> => {
      const agentRun: any = { ctx, orgId: ctx.orgId, renders: [], pending_renders: [], changeLog: [], settings: {}, scratch: { threadSubjectId: subject } };
      const result = await (portalLookTools.find((tool) => tool.name === name) as any).execute(agentRun, input);
      return { ...result, renders: agentRun.renders };
    };
    assert.deepEqual((await portalRun("portal_look_read", {})).style, { corners: "soft", background: "grey", bar: "line", tabs: "underline" });
    const styled = await portalRun("portal_look_save", { style: { corners: "round" }, customers_can: { reschedule_visits: true } });
    assert.equal(styled.ok, true, JSON.stringify(styled));
    assert.ok(styled.renders.some((render: any) => render.widget === "page"), "the open editor draws the portal again");
    const again = await portalRun("portal_look_save", { style: { bar: "brand" }, customers_can: { add_photos: true } });
    assert.deepEqual(again.style, { corners: "round", background: "grey", bar: "brand", tabs: "underline" });
    assert.equal(again.customers_can.reschedule_visits, true, "what was set before stays");
    assert.equal(again.customers_can.add_photos, true);
    assert.equal((await storage.readSite(ctx.orgId, portalId) as any).settings.portal_defaults.scheduling.enabled, true, "rescheduling turns scheduling on with it");
    assert.match(JSON.stringify(await portalRun("portal_look_save", { style: { corners: "pointy" } })), /soft, square, round/);

    // The website's own settings, as in Site settings: what is not named stays.
    const named = await portalRun("website_site_settings", { search_title: "Roofs that last", live_chat: true });
    assert.equal(named.ok, true, JSON.stringify(named));
    const described = await portalRun("website_site_settings", { search_description: "Family roofers since 1998." });
    assert.deepEqual([described.search_title, described.search_description, described.live_chat, described.name], ["Roofs that last", "Family roofers since 1998.", true, named.name]);
    assert.match(JSON.stringify(await portalRun("website_site_settings", { name: "" })), /needs a name/);
    assert.equal((await portalRun("website_site_settings", { site: "nowhere" })).ok === true, false);

    // The workspace's conversation: one per page, for those who may change websites.
    const { agenticSubject, agenticAbout } = await import("../flows/agentic.js");
    const flow: any = { agent: { subject: "web_page", ensure: [], widgets: [] } };
    assert.equal(agenticSubject(flow, "web_page_edit", { page_id: pageId }), subject);
    assert.deepEqual(agenticAbout(flow, pageId), { page_id: pageId });
    assert.throws(() => agenticSubject(flow, "web_page_edit", {}), /web_page/);
    const { requireWebPageEditing, webPageContext } = await import("../websites/page-flow.js");
    assert.equal(String((await requireWebPageEditing(ctx, pageId)).page.id), pageId);
    await assert.rejects(requireWebPageEditing(ctx, "page_missing"), (error: any) => Number(error.status ?? error.statusCode) === 404);
    assert.match(await webPageContext(ctx, pageId), /Main site/);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
