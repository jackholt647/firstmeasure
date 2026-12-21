// Website and customer portal pages in the shared FirstMate assistant.
//
// There is no separate website agent. The global assistant gets these tools, so "change the headline on our home page"
// or "add a warranty section to the portal" work from the dock, any side chat and the page workspace alike (the agentic
// flow web_page_edit, websites/page-flow.ts, which Templates › Websites and Templates › Portal open a page in). A change
// is saved as the page's draft (websites/service.ts saveSitePageDraft), which the open page editor follows; visitors
// and customers see it once it is published. A page is a `view` DocModel: one root frame whose children are its
// sections, edited with the same text and layout changes as a document template (documents/editing-assistant.ts).

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonArg, toolError, truncateJson, type JsonObject } from "../agents/util.js";
import { applyLayoutChanges, find, layoutChanges, outline, paragraphBlocks, replaceInBlocks, stylesInUse } from "../documents/editing-assistant.js";
import { pushWidgetRender } from "../flows/agentic.js";
import { can, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { FMDocModel } from "./schemas.js";
import { patchSitePage, publishSitePage, saveSitePageDraft } from "./service.js";
import { listSitePages, listSites } from "./storage.js";

// The page workspace's flow registers its context, opening and reopen lines with this import.
import { readWebPageForEditing, WEB_PAGE_EDIT_FLOW_ID } from "./page-flow.js";

/** The page workspace's conversation: `agentic-flow:web_page_edit:<page id>` (websites/page-flow.ts). */
export const WEB_PAGE_EDIT_SUBJECT = `agentic-flow:${WEB_PAGE_EDIT_FLOW_ID}:`;
export const WEB_PAGE_EDIT_PERMISSION = "manage_company_settings";

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("websites_user", "A signed-in user is required to work with website pages.");
  return run.ctx;
}
const subjectOf = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId);
/** In the page workspace the page is already open beside the conversation. */
const workspacePage = (run: AgentRun) => subjectOf(run).startsWith(WEB_PAGE_EDIT_SUBJECT) ? subjectOf(run).slice(WEB_PAGE_EDIT_SUBJECT.length).split("@")[0]! : "";
const isPortal = (site: JsonObject) => cleanText(site.site_kind) === "customer_portal";

/** The site kinds this person may change here: websites and the portal are separate switches. */
async function allowedKinds(ctx: PlatformAuthContext) {
  const [sites, portal] = await Promise.all([can(ctx, "web_editor.public_sites").catch(() => false), can(ctx, "web_editor.portal_pages").catch(() => false)]);
  return { public: sites, customer_portal: portal } as Record<string, boolean>;
}

/** The page a tool is about: its id or title, else the workspace's page. */
async function pageArg(run: AgentRun, args: JsonObject) {
  const ctx = auth(run), kinds = await allowedKinds(ctx);
  const wanted = cleanText(args.page) || workspacePage(run);
  if (!wanted) throw new Error("Say which page: call website_pages_list and pass its id or title as page.");
  const direct = await readWebPageForEditing(run.orgId, wanted);
  if (direct) {
    if (!kinds[cleanText(direct.site.site_kind)]) throw new Error(isPortal(direct.site) ? "Portal pages are not turned on for this company." : "Websites are not turned on for this company.");
    return direct;
  }
  const lower = wanted.toLowerCase(), found: { page: JsonObject; site: JsonObject }[] = [];
  for (const site of await listSites(run.orgId)) {
    if (cleanText(site.status) === "archived" || !kinds[cleanText(site.site_kind)]) continue;
    for (const page of await listSitePages(run.orgId, cleanText(site.id))) {
      if (cleanText(page.title).toLowerCase() === lower || cleanText(page.slug).toLowerCase() === lower.replace(/^\//, "")) found.push({ page, site });
    }
  }
  if (!found.length) throw new Error(`There is no page "${wanted}". Call website_pages_list.`);
  if (found.length > 1) throw new Error(`More than one page matches "${wanted}": ${found.slice(0, 8).map(({ page, site }) => `${cleanText(page.title)} on ${cleanText(site.name)} (${cleanText(page.id)})`).join(", ")}. Ask which one, or pass its id.`);
  return found[0]!;
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: WEB_PAGE_EDIT_PERMISSION,
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) {
      try {
        if (run.ctx && !(await can(run.ctx, "apps.web_editor").catch(() => false))) return toolError("Websites are not available to this user.");
        return await execute(run, args, key);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

const pageProp = { type: "string", description: "The page's id or title (or its address, e.g. /about). Leave out in the page workspace, which is about one page." };

/** The page's sections and every node in them (the root frame drawn as the one "page" of the outline). */
function pageOutline(definition: JsonObject) {
  const root = asObject(definition.root);
  return asArray(outline({ pages: [{ id: cleanText(root.id), role: "page", children: asArray(root.children) }] }, definition)[0]?.nodes);
}

/** Saves what a tool changed as the page's draft, on the revision it read: a person's save in between wins. */
async function save(run: AgentRun, found: { page: JsonObject; site: JsonObject }, definition: JsonObject, note: string) {
  const pageId = cleanText(found.page.id);
  const saved = await saveSitePageDraft(run.orgId, cleanText(found.site.id), pageId, definition, Number(found.page.revision || 0), auth(run));
  run.changeLog.push(note);
  // The open editor reads the new draft.
  if (workspacePage(run) === pageId) pushWidgetRender(run, { widget: "page", open: true, set: { revision: String(Number(saved.revision || 0)) } });
  return { ok: true, page_id: pageId, published: false, note: `Saved as the page's draft; the open editor shows it. ${isPortal(found.site) ? "Customers" : "Visitors"} see it once it is published.` };
}

const LAYOUT_OPS = `- insert_text {before|after|inside, text, like?: a text node to copy the look of (do this to match the page's style), size_pt?, weight?, color?, family?}
- insert_photos {before|after|inside, media_ids, columns? (1-4), height?, fit?}: one photo, or rows of photos side by side
- side_by_side {node_ids (2-3, in order left to right), widths? (parts, e.g. [1,1] or [2,3]), gap?, height?}: puts them next to each other in one row where the first one was
- move {node_id, before|after|inside}; remove {node_id}
- replace_photo {node_id, media_id}
- style {node_id, size_pt?, weight?, color?, family?, italic?, align?, fill?, visible?, height?}
- set {node_id, prop (props.*, style.*, frame.*, visible, bind, name), value}: any property, for what the others do not cover.
A section is a child of the page's root frame: to add one, insert inside the root (its id is in website_page_read) or before/after a section.
Colors and fonts: prefer the brand's tokens (var(--fm-primary), var(--fm-text), var(--fm-display-font), var(--fm-body-font)).`;
const PAGE_OPS = new Set(["insert_text", "insert_photos", "side_by_side", "move", "remove", "replace_photo", "style", "set"]);

export const websitePageTools: AgentTool[] = [
  tool("website_pages_list", "List this company's websites and customer portal pages: each site with its pages (title, address, header/footer, published or draft, hidden).", {}, [], false, async (run) => {
    const kinds = await allowedKinds(auth(run)), sites: JsonObject[] = [];
    for (const site of await listSites(run.orgId)) {
      if (cleanText(site.status) === "archived" || !kinds[cleanText(site.site_kind)]) continue;
      const pages = await listSitePages(run.orgId, cleanText(site.id));
      sites.push({
        site: isPortal(site) ? "Customer portal" : cleanText(site.name), kind: isPortal(site) ? "customer_portal" : "website",
        pages: pages.map((page) => ({ page_id: cleanText(page.id), title: cleanText(page.title), role: cleanText(page.role) || "page", ...(cleanText(page.slug) && !isPortal(site) ? { address: `/${cleanText(page.slug)}` } : {}), ...(cleanText(site.home_page_id) === cleanText(page.id) ? { home: true } : {}), published: Number(page.published_version || 0) > 0, ...(page.enabled === false && cleanText(page.role || "page") === "page" ? { hidden: true } : {}) }))
      });
    }
    return { sites };
  }),
  tool("website_page_read", "Read a website or portal page as it is being edited (its unpublished draft included): its title, address and search settings, and its sections with every node in them (id, type, text as written with its {{bindings}}, font, photos, widgets). detail:\"full\" adds the complete definition.", { page: pageProp, detail: { type: "string", enum: ["outline", "full"] } }, [], false, async (run, args) => {
    const found = await pageArg(run, args);
    const { page, site } = found, definition = asObject(asObject(page.draft).definition);
    return {
      page_id: cleanText(page.id), title: cleanText(page.title), site: isPortal(site) ? "Customer portal" : cleanText(site.name), role: cleanText(page.role) || "page",
      ...(cleanText(page.slug) && !isPortal(site) ? { address: `/${cleanText(page.slug)}` } : {}), seo: asObject(page.seo),
      published_version: Number(page.published_version || 0), root_id: cleanText(asObject(definition.root).id),
      ...stylesInUse(definition),
      sections: pageOutline(definition),
      ...(cleanText(args.detail) === "full" ? { definition: JSON.parse(truncateJson(definition, 70_000)) } : {})
    };
  }),
  tool("website_page_edit_text", "Change a website or portal page's wording. Each edit names a text node (website_page_read) and either find/replace (keeps everything else in it) or text (the whole new text; paragraphs separated by blank lines, the node's style kept). Keep the {{bindings}} in the text.", {
    page: pageProp,
    edits: { type: "array", items: { type: "object", properties: { node_id: { type: "string" }, find: { type: "string" }, replace: { type: "string" }, text: { type: "string" } }, required: ["node_id"], additionalProperties: false } }
  }, ["edits"], true, async (run, args) => {
    const found = await pageArg(run, args);
    const definition = FMDocModel.deepClone(asObject(asObject(found.page.draft).definition)) as JsonObject;
    const edits = asArray(args.edits).map(asObject).slice(0, 40);
    if (!edits.length) return toolError("Say what to change.");
    for (const edit of edits) {
      const nodeId = cleanText(edit.node_id), node = find(definition, nodeId)?.node;
      if (!node || cleanText(node.type) !== "text") return toolError(`${nodeId} is not a text node of this page. Nothing was saved.`);
      const props = asObject(node.props), current = asArray(props.blocks).map(asObject);
      if (cleanText(edit.find)) {
        const replaced = replaceInBlocks(current, String(edit.find), String(edit.replace ?? ""));
        if (!replaced.count) return toolError(`"${cleanText(edit.find)}" is not in ${nodeId} as written (it may be split by styling: use text). Nothing was saved.`);
        node.props = { ...props, blocks: replaced.blocks };
      } else if (edit.text !== undefined) {
        const { text: _text, bind: _bind, binding: _binding, ...runStyle } = asObject(asArray(current[0]?.runs)[0]);
        node.props = { ...props, blocks: paragraphBlocks(String(edit.text), node).map((block) => ({ ...block, runs: block.runs.map((entry) => ({ ...runStyle, ...entry })) })) };
      } else return toolError("Each edit needs find and replace, or text.");
    }
    return await save(run, found, definition, "Changed a website page's wording.");
  }),
  tool("website_page_layout", `Change a website or portal page's layout. Changes apply in order; node ids come from website_page_read (new nodes' ids are returned). Ops:
${LAYOUT_OPS}`, { page: pageProp, changes: layoutChanges }, ["changes"], true, async (run, args) => {
    const found = await pageArg(run, args);
    const definition = FMDocModel.deepClone(asObject(asObject(found.page.draft).definition)) as JsonObject;
    const changes = asArray(args.changes).map(asObject).slice(0, 40);
    if (!changes.length) return toolError("Say what to change.");
    const other = changes.find((change) => !PAGE_OPS.has(cleanText(change.op)));
    if (other) return toolError(`${cleanText(other.op)} is for paged documents; a web page has sections instead. Nothing was saved.`);
    const { created } = await applyLayoutChanges(run.orgId, definition, changes);
    return { ...(await save(run, found, definition, "Changed a website page's layout.")), ...(created.length ? { new_ids: created } : {}) };
  }),
  tool("website_page_replace", "Replace a website or portal page's whole definition (a view DocModel: one root frame whose children are its sections), for changes website_page_edit_text and website_page_layout cannot express, such as a new section built from scratch. Start from website_page_read with detail full and keep everything you were not asked to change. Returns {ok:false, errors} to fix and retry.", { page: pageProp, definition: { type: "string", description: "The full definition as a JSON string." } }, ["definition"], true, async (run, args) => {
    const found = await pageArg(run, args);
    const definition = parseJsonArg(args.definition, "definition");
    const validation = FMDocModel.validateDocument(definition);
    if (cleanText(definition.kind) !== "view" || !validation.ok) return { ok: false, errors: cleanText(definition.kind) !== "view" ? ["kind must be \"view\"."] : validation.errors.slice(0, 10).map((entry: { path: string; message: string }) => `${entry.path}: ${entry.message}`) };
    return await save(run, found, definition, "Changed a website page.");
  }),
  tool("website_page_settings", "Change a website or portal page's title, or its search settings (the title and description search engines and shared links show). The address follows the title only when asked (address).", {
    page: pageProp, title: { type: "string" }, address: { type: "string", description: "The page's address, e.g. about-us (websites only)." },
    seo_title: { type: "string" }, seo_description: { type: "string" }
  }, [], true, async (run, args) => {
    const found = await pageArg(run, args);
    const patch: JsonObject = { expected_revision: Number(found.page.revision || 0) };
    if (cleanText(args.title)) patch.title = cleanText(args.title);
    if (cleanText(args.address) && !isPortal(found.site) && (cleanText(found.page.role) || "page") === "page") patch.slug = cleanText(args.address).replace(/^\//, "");
    if (args.seo_title !== undefined || args.seo_description !== undefined) patch.seo = { ...(args.seo_title !== undefined ? { title: cleanText(args.seo_title) } : {}), ...(args.seo_description !== undefined ? { description: cleanText(args.seo_description) } : {}) };
    if (Object.keys(patch).length < 2) return toolError("Say what to change.");
    const saved = await patchSitePage(run.orgId, cleanText(found.site.id), cleanText(found.page.id), patch, auth(run));
    run.changeLog.push("Changed a website page's settings.");
    if (workspacePage(run) === cleanText(found.page.id)) pushWidgetRender(run, { widget: "page", open: true, set: { revision: String(Number(saved.revision || 0)) } });
    return { ok: true, title: cleanText(saved.title), ...(cleanText(saved.slug) && !isPortal(found.site) ? { address: `/${cleanText(saved.slug)}` } : {}) };
  }),
  tool("website_page_publish", "Publish a website or portal page's draft: visitors (or customers, on the portal) see it from then on. Only when the person asks to publish.", { page: pageProp }, [], true, async (run, args) => {
    const found = await pageArg(run, args);
    const saved = await publishSitePage(run.orgId, cleanText(found.site.id), cleanText(found.page.id), Number(found.page.revision || 0), auth(run));
    run.changeLog.push("Published a website page.");
    if (workspacePage(run) === cleanText(found.page.id)) pushWidgetRender(run, { widget: "page", open: true, set: { revision: String(Number(saved.revision || 0)) } });
    return { ok: true, page_id: cleanText(found.page.id), version: Number(saved.published_version || 0) };
  })
];

export const websitePageInstructions = `## Editing website and portal pages
The company's websites and its customer portal are made of pages: read one with website_page_read (website_pages_list finds it), change its wording with website_page_edit_text and its sections with website_page_layout (website_page_replace only for what those cannot express), and its title or search settings with website_page_settings. Every change is saved as the page's draft; nothing visitors or customers see changes until it is published, which you do only when they say so (website_page_publish).`;
