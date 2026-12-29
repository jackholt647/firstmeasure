// Website and customer portal pages in the shared FirstMate assistant.
//
// There is no separate website agent. The global assistant gets these tools, so "change the headline on our home page"
// or "add a warranty section to the portal" work from the dock, any side chat and the page workspace alike (the agentic
// flow web_page_edit, websites/page-flow.ts, which Templates › Websites and Templates › Portal open a page in). A change
// is saved as the page's draft (websites/service.ts saveSitePageDraft), which the open page editor follows; visitors
// and customers see it once it is published. A page is a `view` DocModel: one root frame whose children are its
// sections, edited with the same text and layout changes as a document template (documents/editing-assistant.ts).

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { applyLayoutChanges, applyTextEdits, fullDefinition, layoutChanges, LAYOUT_OPS as DOCUMENT_LAYOUT_OPS, outline, photoPicture, stylesInUse } from "../documents/editing-assistant.js";
import { PAGED_PART_OPS } from "../documents/layout-parts.js";
import { openMadeInTemplates, pushWidgetRender } from "../flows/agentic.js";
import { noteChange, noteDone, registerEditorRestore, rememberEdit, summarized, takeSummary, undoing } from "../flows/editor-assistant.js";
import { can, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { phoneVersion, inSections, placeSection, READY_PAGES, READY_SECTIONS, readySection, sectionsOf } from "./page-parts.js";
import { webPagePictures } from "./page-picture.js";
import { FMDocModel } from "./schemas.js";
import { createSitePage, patchSite, patchSitePage, publishSitePage, saveSitePageDraft } from "./service.js";
import { listSitePages, listSites } from "./storage.js";
import { siteWidgets } from "./widget-catalog.js";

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

const UNDO_KIND = "website_page";
/** The open editor reads the page again. */
function follow(run: AgentRun, pageId: string, saved: JsonObject) {
  if (workspacePage(run) === pageId) pushWidgetRender(run, { widget: "page", open: true, set: { revision: String(Number(saved.revision || 0)) } });
}
/** Saves what a tool changed as the page's draft, on the revision it read: a person's save in between wins. */
async function save(run: AgentRun, found: { page: JsonObject; site: JsonObject }, definition: JsonObject, note: string) {
  const pageId = cleanText(found.page.id), revision = Number(found.page.revision || 0), offer = undoing(run, UNDO_KIND, pageId, revision);
  const saved = await saveSitePageDraft(run.orgId, cleanText(found.site.id), pageId, definition, revision, auth(run));
  await rememberEdit(run, UNDO_KIND, pageId, asObject(asObject(found.page.draft).definition), Number(saved.revision || 0), offer);
  noteChange(run, note);
  follow(run, pageId, saved);
  return { ok: true, page_id: pageId, published: false, note: `Saved as the page's draft; the open editor shows it. ${isPortal(found.site) ? "Customers" : "Visitors"} see it once it is published.` };
}
registerEditorRestore(UNDO_KIND, async (run, pageId, definition) => {
  const found = await pageArg(run, { page: pageId });
  await save(run, found, definition, "");
  return { revision: Number((await pageArg(run, { page: pageId })).page.revision || 0) };
});
const draftOf = (page: JsonObject) => FMDocModel.deepClone(asObject(asObject(page.draft).definition)) as JsonObject;

// The layout changes a page takes are a document's, without the ones about sheets of paper and with its own two.
const PAGE_ONLY_OPS = ["add_section", "phone_version"], NOT_ON_A_PAGE = new Set(["page_break", "add_page", "remove_page", ...PAGED_PART_OPS]);
const documentProps = asObject(asObject(layoutChanges.items).properties);
const PAGE_OPS = [...asArray(asObject(documentProps.op).enum).map(cleanText).filter((op) => !NOT_ON_A_PAGE.has(op)), ...PAGE_ONLY_OPS];
const pageChanges: JsonObject = { ...layoutChanges, items: { ...asObject(layoutChanges.items), properties: {
  ...Object.fromEntries(Object.entries(documentProps).filter(([key]) => !["page_id", "after_page", "copy_from", "paper", "orientation", "width_in", "height_in", "margins_in"].includes(key))),
  op: { type: "string", enum: PAGE_OPS }, section: { type: "string" }, phone: { type: "string", enum: ["make", "on", "off"] }
} } };
const LAYOUT_GUIDE = `${DOCUMENT_LAYOUT_OPS.split("\n").filter((line) => !/^- (page_break|add_page|duplicate_page|page_setup)\b/.test(line)).join("\n").replace("; remove_page {page_id}", "").replace("{node_id|page_id, prop", "{node_id, prop").replace("(document_photos)", "(website_photos, or a photo they attached)")}
- insert_widget {before|after|inside, widget: an item's id from website_page_read items, config?: its settings, width?, height?}: a contact or estimate form, a menu, a video, a photo grid, and on the portal its own items
- add_section {before|after: a section (else at the end), section: ${Object.entries(READY_SECTIONS).map(([key, says]) => `${key} (${says})`).join(", ")}}: one of the editor's ready-made sections; its words are examples, so write this company's in right after (its nodes are returned)
- phone_version {node_id: the section, phone: make|off|on}: every section already becomes one column on a phone by itself. make lays out a phone version of its own, which is then a section right after it to change by itself; off goes back to the automatic one.
A section is a child of the page's root frame (root_id in website_page_read). To add one of your own, use insert_box before or after a section and put things inside its returned id. Sections made in the editor place what is in them freely (x and y in points from the section's corner, the page is 720 wide), so give x, y, width and height there and make the section taller (look height) when it needs the room.`;

/** The items a page can hold, by the words and settings its palette shows. */
const itemsOf = (widgets: JsonObject[]) => widgets.filter((widget) => widget.disabled !== true).map((widget) => ({
  widget: cleanText(widget.id), name: cleanText(widget.title),
  settings: asArray(widget.configPanel).map(asObject).map((field) => ({ key: cleanText(field.key), label: cleanText(field.label), ...(asArray(field.options).length ? { choices: asArray(field.options).slice(0, 20).map((option) => asArray(option).map(String)) } : { kind: cleanText(field.kind) }) }))
}));

/** What a phone version of its own means for the one reading the page. */
const phoneNote = (definition: JsonObject) => sectionsOf(definition).some((section) => cleanText(asObject(section.props).view_variant) === "mobile")
  ? { phone_versions: "A section named \"… · Mobile\" is the phone version of the section before it, with its own words: change both when wording changes for everyone." } : {};

export const websitePageTools: AgentTool[] = [
  tool("website_pages_list", "List this company's websites and customer portal pages: each site with its pages (title, address, header/footer, published or draft, hidden, in which menus).", {}, [], false, async (run) => {
    const kinds = await allowedKinds(auth(run)), sites: JsonObject[] = [];
    for (const site of await listSites(run.orgId)) {
      if (cleanText(site.status) === "archived" || !kinds[cleanText(site.site_kind)]) continue;
      const pages = await listSitePages(run.orgId, cleanText(site.id));
      sites.push({
        site_id: cleanText(site.id), site: isPortal(site) ? "Customer portal" : cleanText(site.name), kind: isPortal(site) ? "customer_portal" : "website",
        pages: pages.map((page) => ({ page_id: cleanText(page.id), title: cleanText(page.title), role: cleanText(page.role) || "page", ...(cleanText(page.slug) && !isPortal(site) ? { address: `/${cleanText(page.slug)}` } : {}), ...(cleanText(site.home_page_id) === cleanText(page.id) ? { home: true } : {}), published: Number(page.published_version || 0) > 0, ...(page.enabled === false && cleanText(page.role || "page") === "page" ? { hidden: true } : {}), menus: ["header", "footer"].filter((menu) => asObject(page.nav)[menu] === true) }))
      });
    }
    return { sites };
  }),
  tool("website_page_read", "Read a website or portal page as it is being edited (its unpublished draft included): its title, address, menus and search settings, and its sections with every node in them (id, type, text as written with its {{bindings}}, font, photos, widgets). items: true adds the items that can be put on it (forms, menus, videos, the portal's own) with their settings. detail:\"full\" adds the complete definition.", { page: pageProp, items: { type: "boolean" }, detail: { type: "string", enum: ["outline", "full"] } }, [], false, async (run, args) => {
    const found = await pageArg(run, args);
    const { page, site } = found, definition = asObject(asObject(page.draft).definition), nav = asObject(page.nav);
    return {
      page_id: cleanText(page.id), title: cleanText(page.title), site: isPortal(site) ? "Customer portal" : cleanText(site.name), role: cleanText(page.role) || "page",
      ...(cleanText(page.slug) && !isPortal(site) ? { address: `/${cleanText(page.slug)}` } : {}), seo: asObject(page.seo), menus: { header: nav.header === true, footer: nav.footer === true }, hidden: page.enabled === false,
      published_version: Number(page.published_version || 0), root_id: cleanText(asObject(definition.root).id),
      ...stylesInUse(definition),
      sections: pageOutline(definition), ...phoneNote(definition),
      ...(args.items === true ? { items: itemsOf((await siteWidgets(run.orgId, site)).widgets) } : {}),
      ...(cleanText(args.detail) === "full" ? fullDefinition(definition) : {})
    };
  }),
  tool("website_page_view", "See a website or portal page as it is being edited, drawn as it will be on a computer or a phone: pictures from the top down. Look after every change to how it looks, and at the phone too when you changed a section's layout. section: only from that node down.", {
    page: pageProp, device: { type: "string", enum: ["desktop", "phone"] }, section: { type: "string" }
  }, [], false, async (run, args) => {
    const found = await pageArg(run, args), shown = await webPagePictures(run.orgId, found.site, found.page, cleanText(args.device) === "phone" ? "phone" : "desktop", cleanText(args.section));
    if (!shown.images.length) return toolError(shown.error || "The page could not be drawn.");
    return { ok: true, device: cleanText(args.device) || "desktop", pictures: shown.images.length, ...(shown.parts > shown.images.length ? { note: "The page goes on below: pass section to see further down." } : {}), ...(shown.error ? { problem: shown.error } : {}), look_for: "Text cut off or over something else, an empty place, words that are still an example, colors that cannot be read.", model_images: shown.images };
  }),
  tool("website_photos", "Find photos to put on a page: the company's own, by what is in them (\"a finished dark roof\"), or the newest without a search. Returns media ids. look: up to 4 media ids to see the photos themselves before choosing.", {
    search: { type: "string" }, project_id: { type: "string" }, look: { type: "array", items: { type: "string" } }
  }, [], false, async (run, args) => {
    const ctx = auth(run), { searchPhotos } = await import("../media-search/search.js"), { resolveFeedSource } = await import("../channels/feed.js");
    const seen = async (id: string, project = "") => resolveFeedSource(ctx, { kind: "media", id, project_id: project }).then(() => true, () => false);
    const look = asArray(args.look).map(cleanText).filter(Boolean).slice(0, 4);
    if (look.length) {
      const allowed = (await Promise.all(look.map(async (id) => (await seen(id)) ? id : ""))).filter(Boolean), pictures = await Promise.all(allowed.map((id) => photoPicture(run.orgId, id)));
      const shown = allowed.filter((_, index) => pictures[index]);
      return { shown, model_images: pictures.filter(Boolean), next: "Never use a photo on a public page that shows a person's face, a house number or a license plate without asking." };
    }
    const found = cleanText(args.search) ? await searchPhotos(ctx, { query: args.search, projectId: args.project_id, limit: 24 }) : null;
    if (found?.available && found.results.length) return { photos: found.results.map((photo) => ({ media_id: photo.media_id, label: photo.title, project: photo.project_title, uploaded: photo.uploaded_at })) };
    const { listMedia } = await import("../platform/storage.js");
    const newest = (await listMedia(run.orgId)).map(asObject).filter((media) => /^image\/(jpeg|png|webp)/.test(cleanText(media.content_type || media.mime_type || asObject(media.metadata).mime_type)) && !media.deleted_at && !media.trashed_at && !media.in_trash)
      .sort((a, b) => cleanText(b.created_at || b.uploaded_at).localeCompare(cleanText(a.created_at || a.uploaded_at))).slice(0, 40);
    const visible = (await Promise.all(newest.map(async (media) => (await seen(cleanText(media.id || media.media_id), cleanText(media.project_id))) ? media : null))).filter((media): media is JsonObject => Boolean(media));
    return { photos: visible.slice(0, 24).map((media) => ({ media_id: cleanText(media.id || media.media_id), label: cleanText(media.title || media.file_name || media.name), uploaded: cleanText(media.created_at || media.uploaded_at) })), ...(cleanText(args.search) ? { note: "Nothing matched those words; these are the newest." } : {}) };
  }),
  tool("website_page_edit_text", "Change a website or portal page's wording. Each edit names a text node (website_page_read) and either find/replace (keeps everything else in it) or text (the whole new text; paragraphs separated by blank lines, the node's style kept). Keep the {{bindings}} in the text.", summarized({
    page: pageProp,
    edits: { type: "array", items: { type: "object", properties: { node_id: { type: "string" }, find: { type: "string" }, replace: { type: "string" }, text: { type: "string" } }, required: ["node_id"], additionalProperties: false } }
  }), ["edits"], true, async (run, given) => {
    const args = takeSummary(run, given), found = await pageArg(run, args), definition = draftOf(found.page);
    applyTextEdits(definition, asArray(args.edits));
    return await save(run, found, definition, "Changed the page's wording.");
  }),
  tool("website_page_layout", `Change a website or portal page's layout: its sections, text, photos, buttons, tables, items and how each looks. Changes apply in order; node ids come from website_page_read (new nodes' ids are returned). Ops:
${LAYOUT_GUIDE}`, summarized({ page: pageProp, changes: pageChanges }), ["changes"], true, async (run, given) => {
    const args = takeSummary(run, given), found = await pageArg(run, args), definition = draftOf(found.page);
    const changes = asArray(args.changes).map(asObject).slice(0, 40);
    if (!changes.length) return toolError("Say what to change.");
    const other = changes.find((change) => !PAGE_OPS.includes(cleanText(change.op)));
    if (other) return toolError(`${cleanText(other.op)} is for paged documents; a web page has sections instead. Nothing was saved.`);
    const catalog = changes.some((change) => ["insert_widget", "add_section"].includes(cleanText(change.op))) ? (await siteWidgets(run.orgId, found.site)).widgets : [];
    const widgets = new Map(catalog.map((widget) => [cleanText(widget.id), widget])), created: string[] = [], added: JsonObject[] = [];
    for (const change of changes) {
      const op = cleanText(change.op);
      if (op === "add_section") {
        const section = readySection(cleanText(change.section), catalog);
        placeSection(definition, section, change);
        created.push(cleanText(section.id));
        added.push(section);
      } else if (op === "phone_version") {
        const mobile = phoneVersion(definition, cleanText(change.node_id), (cleanText(change.phone) || "make") as "make" | "on" | "off");
        if (mobile && change.phone !== "off") { created.push(cleanText(mobile.id)); added.push(mobile); }
      } else created.push(...(await applyLayoutChanges(run.orgId, definition, [change], { widgets })).created);
    }
    inSections(definition, created);
    const saved = await save(run, found, definition, "Changed the page's layout.");
    return { ...saved, ...(created.length ? { new_ids: created } : {}), ...(added.length ? { new_sections: asArray(outline({ pages: [{ id: "new", role: "page", children: added }] }, definition)[0]?.nodes) } : {}), look: "Look at it with website_page_view and put right what is off before you reply." };
  }),
  tool("website_page_replace", "Replace a website or portal page's whole definition (a view DocModel: one root frame whose children are its sections), only for changes website_page_edit_text and website_page_layout cannot express. Start from website_page_read with detail full and keep everything you were not asked to change. Returns {ok:false, errors} to fix and retry.", summarized({ page: pageProp, definition: { type: "string", description: "The full definition as a JSON string." } }), ["definition"], true, async (run, given) => {
    const args = takeSummary(run, given), found = await pageArg(run, args);
    const definition = parseJsonArg(args.definition, "definition");
    const validation = FMDocModel.validateDocument(definition);
    if (cleanText(definition.kind) !== "view" || !validation.ok) return { ok: false, errors: cleanText(definition.kind) !== "view" ? ["kind must be \"view\"."] : validation.errors.slice(0, 10).map((entry: { path: string; message: string }) => `${entry.path}: ${entry.message}`) };
    return await save(run, found, definition, "Changed the page.");
  }),
  tool("website_page_create", `Make a new page on a website or in the customer portal. It starts as a draft nobody sees until it is published. from: "blank", a layout (${Object.entries(READY_PAGES).map(([key, parts]) => `${key}: ${parts.join(", ")}`).join("; ")}), or the id of a page to copy. Write this company's own words into it with the other website_page tools.`, {
    site: { type: "string", description: "The site's id or name (website_pages_list); leave out when the company has one website, or for the site of the open page." }, title: { type: "string" }, address: { type: "string" }, from: { type: "string" }
  }, ["title"], true, async (run, args) => {
    const ctx = auth(run), kinds = await allowedKinds(ctx), open = await readWebPageForEditing(run.orgId, workspacePage(run)), wanted = cleanText(args.site).toLowerCase();
    const sites = (await listSites(run.orgId)).filter((site) => cleanText(site.status) !== "archived" && kinds[cleanText(site.site_kind)]);
    const matching = wanted ? sites.filter((site) => cleanText(site.id).toLowerCase() === wanted || cleanText(site.name).toLowerCase() === wanted || (isPortal(site) && /portal/.test(wanted))) : open ? sites.filter((site) => cleanText(site.id) === cleanText(open.site.id)) : sites.filter((site) => !isPortal(site));
    if (matching.length !== 1) return toolError(`Say which site: ${sites.map((site) => `${isPortal(site) ? "Customer portal" : cleanText(site.name)} (${cleanText(site.id)})`).join(", ") || "there is none yet"}.`);
    const site = matching[0]!, from = cleanText(args.from) || "blank";
    const layout = READY_PAGES[from.toLowerCase()], copied = layout || from.toLowerCase() === "blank" ? null : (await pageArg(run, { page: from })).page;
    const catalog = layout ? (await siteWidgets(run.orgId, site)).widgets : [];
    let page = await createSitePage(run.orgId, cleanText(site.id), { title: cleanText(args.title), ...(cleanText(args.address) ? { slug: cleanText(args.address).replace(/^\//, "") } : {}) }, ctx);
    if (layout || copied) {
      const definition = copied ? draftOf(copied) : draftOf(page);
      if (copied) definition.root = FMDocModel.reassignIds(definition.root) as JsonObject;
      if (layout) definition.root = { ...asObject(definition.root), children: layout.map((key) => readySection(key, catalog)) };
      page = await saveSitePageDraft(run.orgId, cleanText(site.id), cleanText(page.id), definition, Number(page.revision || 0), ctx);
    }
    run.changeLog.push(`Made the page ${cleanText(page.title)}.`);
    openMadeInTemplates(run, "page", cleanText(page.id), cleanText(page.title), { site: cleanText(site.id) });
    return { ok: true, page_id: cleanText(page.id), title: cleanText(page.title), ...(isPortal(site) ? {} : { address: `/${cleanText(page.slug)}` }), published: false, sections: pageOutline(asObject(asObject(page.draft).definition)), note: "Nobody sees it until it is published. It is in Templates, on its site." };
  }),
  tool("website_page_settings", "Change a website or portal page's title, its search settings (the title and description search engines and shared links show), whether it is shown, which menus it is in and where, and whether it is the website's home page. These apply right away, without publishing. The address follows the title only when asked (address).", summarized({
    page: pageProp, title: { type: "string" }, address: { type: "string", description: "The page's address, e.g. about-us (websites only)." },
    seo_title: { type: "string" }, seo_description: { type: "string" },
    shown: { type: "boolean", description: "Whether visitors can open it; on the portal, whether it is a tab." }, in_header_menu: { type: "boolean" }, in_footer_menu: { type: "boolean" }, menu_position: { type: "integer", description: "Its place among the site's pages, 1 is first." },
    home_page: { type: "boolean", description: "true makes it the website's home page (websites only)." }
  }), [], true, async (run, given) => {
    const args = takeSummary(run, given), found = await pageArg(run, args), { page, site } = found, siteId = cleanText(site.id), pageId = cleanText(page.id), ctx = auth(run);
    const ordinary = (cleanText(page.role) || "page") === "page", patch: JsonObject = {}, nav: JsonObject = {};
    if (cleanText(args.title)) patch.title = cleanText(args.title);
    if (cleanText(args.address)) { if (isPortal(site) || !ordinary) return toolError("Only a website's own pages have an address."); patch.slug = cleanText(args.address).replace(/^\//, ""); }
    if (args.seo_title !== undefined || args.seo_description !== undefined) patch.seo = { ...(args.seo_title !== undefined ? { title: cleanText(args.seo_title) } : {}), ...(args.seo_description !== undefined ? { description: cleanText(args.seo_description) } : {}) };
    if ([args.shown, args.in_header_menu, args.in_footer_menu, args.menu_position].some((value) => value !== undefined)) {
      if (!ordinary) return toolError("A header or footer is on every page; it is in no menu itself.");
      if (isPortal(site) && cleanText(site.home_page_id) === pageId) return toolError("The Summary is always the portal's first tab.");
      if (args.shown === true && !Number(page.published_version || 0)) return toolError("It has never been published, so there is nothing to show yet: publishing it shows it.");
    }
    // On the portal a page is a tab or it is not: shown and in the menu are one switch, as in the editor.
    const tab = isPortal(site) ? args.shown ?? args.in_header_menu : undefined;
    if (typeof (tab ?? args.shown) === "boolean") patch.enabled = tab ?? args.shown;
    if (typeof (tab ?? args.in_header_menu) === "boolean") nav.header = tab ?? args.in_header_menu;
    if (typeof args.in_footer_menu === "boolean" && !isPortal(site)) nav.footer = args.in_footer_menu;
    let reorder: string[] = [];
    if (Number(args.menu_position) >= 1) {
      const pages = (await listSitePages(run.orgId, siteId)).filter((entry) => (cleanText(entry.role) || "page") === "page").sort((a, b) => Number(asObject(a.nav).order || 0) - Number(asObject(b.nav).order || 0)).map((entry) => cleanText(entry.id)).filter((id) => id !== pageId);
      reorder = [...pages.slice(0, Number(args.menu_position) - 1), pageId, ...pages.slice(Number(args.menu_position) - 1)];
      nav.order = reorder.indexOf(pageId);
    }
    if (Object.keys(nav).length) patch.nav = nav;
    if (args.home_page === true && isPortal(site)) return toolError("The customer portal always opens on its Summary.");
    if (!Object.keys(patch).length && args.home_page !== true) return toolError("Say what to change.");
    const saved = Object.keys(patch).length ? await patchSitePage(run.orgId, siteId, pageId, { ...patch, expected_revision: Number(page.revision || 0) }, ctx) : page;
    for (const [order, id] of reorder.entries()) if (id !== pageId) await patchSitePage(run.orgId, siteId, id, { nav: { order } }, ctx);
    if (args.home_page === true) await patchSite(run.orgId, siteId, { home_page_id: pageId, expected_revision: Number(site.revision || 0) }, ctx);
    noteChange(run, "Changed the page's settings.");
    follow(run, pageId, saved);
    return { ok: true, title: cleanText(saved.title), ...(cleanText(saved.slug) && !isPortal(site) ? { address: `/${cleanText(saved.slug)}` } : {}), shown: saved.enabled === true, menus: { header: asObject(saved.nav).header === true, footer: asObject(saved.nav).footer === true }, ...(args.home_page === true ? { home_page: true } : {}), note: "In effect now." };
  }),
  tool("website_page_publish", "Publish a website or portal page's draft: visitors (or customers, on the portal) see it from then on. Only when the person asks to publish.", { page: pageProp }, [], true, async (run, args) => {
    const found = await pageArg(run, args);
    const saved = await publishSitePage(run.orgId, cleanText(found.site.id), cleanText(found.page.id), Number(found.page.revision || 0), auth(run));
    noteDone(run, `Published the page ${cleanText(found.page.title)}.`);
    follow(run, cleanText(found.page.id), saved);
    return { ok: true, page_id: cleanText(found.page.id), version: Number(saved.published_version || 0) };
  })
];

export const websitePageInstructions = `## Editing website and portal pages
The company's websites and its customer portal are made of pages: read one with website_page_read (website_pages_list finds it; items: true lists the forms and other items it can hold), change its wording with website_page_edit_text and its sections, photos, buttons, tables and items with website_page_layout (website_page_replace only for what those cannot express), and look at it with website_page_view. website_page_create makes a page, website_photos finds the company's photos, and website_page_settings has its title, address, search words, menus and whether it is shown. Wording and layout are saved as the page's draft; visitors and customers see them once it is published, which you do only when they say so (website_page_publish). Never put a claim on a page the company has not given (years in business, awards, reviews, licenses, prices): ask, or leave it out.
A chart or a small tool on a page is a table, shapes, or an item: there is no code on a page, so say so when they ask for something only code could do, and offer the closest thing.`;
