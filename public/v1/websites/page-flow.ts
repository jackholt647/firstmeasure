// The page workspace (config `flow_template/web_page_edit`): a website page or a customer portal page opened in
// Templates › Websites or Templates › Portal is an agentic workspace about that page (subject `web_page`, one
// conversation per page): the conversation on the left, and beside it the page in the shared visual editor
// (libraries/apps/web-editor/app.js, the same canvas and floating panels as before). The agent changes the page with the
// shared assistant's website_page_* tools (websites/page-assistant.ts); every change is saved as the page's draft and
// the open editor follows it. Here: what the agent is told about the page on every turn and what is on it now; its
// opening line and the replies offered to tap are the entry's (flows/editor-assistant.ts).

import { asObject, cleanText } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden, notFound } from "../platform/errors.js";
import { pageFacts } from "../documents/document-facts.js";
import { registerEditorFlow, type EditorRecord } from "../flows/editor-assistant.js";
import { pageHasUnpublishedChanges } from "./service.js";
import { readPage, readSite } from "./storage.js";

export const WEB_PAGE_EDIT_FLOW_ID = "web_page_edit";

/** The page and its site, or null when either is gone. */
export async function readWebPageForEditing(orgId: string, pageId: string) {
  if (!pageId) return null;
  const page = await readPage(orgId, pageId).catch(() => null);
  if (!page) return null;
  const site = await readSite(orgId, cleanText(page.website_id)).catch(() => null);
  return site ? { page, site } : null;
}

/**
 * Who may open the page workspace and talk in it: whoever may change the company's websites (the website write routes'
 * permission and capability, websites/api.ts), with websites or portal pages on as the page's site is; about a page of
 * this organization.
 */
export async function requireWebPageEditing(ctx: PlatformAuthContext, pageId: string) {
  if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required.");
  const found = await readWebPageForEditing(ctx.orgId, pageId);
  if (!found) throw notFound("website_page_not_found", "The requested website page was not found.");
  const capability = portalOf(found.site) ? "web_editor.portal_pages" : "web_editor.public_sites";
  if (!(await can(ctx, "apps.web_editor").catch(() => false)) || !(await can(ctx, capability).catch(() => false))) throw forbidden("capability_disabled", "Websites are not available to this user.");
  return found;
}

const portalOf = (site: Record<string, unknown>) => cleanText(site.site_kind) === "customer_portal";
const nameOf = (page: Record<string, unknown>) => cleanText(page.title) || "this page";

export async function webPageRecord(ctx: PlatformAuthContext, pageId: string): Promise<EditorRecord | null> {
  const found = await readWebPageForEditing(ctx.orgId, pageId);
  if (!found) return null;
  const { page, site } = found;
  const portal = portalOf(site), role = cleanText(page.role) || "page";
  const summary = portal && cleanText(site.home_page_id) === cleanText(page.id);
  const published = Number(page.published_version || 0);
  const where = portal
    ? summary
      ? "the customer portal's Summary tab: the project's title, address, contacts, next steps, photos and proposals are always shown above it, and this page is what the company adds beneath them. Nothing of the company's can go above them: when they ask for something at the top, put it first on this page and say it is right under the project's own information"
      : "a tab of the customer portal, seen by the company's customers on their project"
    : role === "header" ? `the header every page of the website "${cleanText(site.name)}" shows`
    : role === "footer" ? `the footer every page of the website "${cleanText(site.name)}" shows`
    : `a page of the website "${cleanText(site.name)}"${cleanText(page.slug) ? ` at /${cleanText(page.slug)}` : ""}${cleanText(site.home_page_id) === cleanText(page.id) ? " (its home page)" : ""}`;
  const seo = asObject(page.seo), changed = published > 0 && await pageHasUnpublishedChanges(ctx.orgId, page).catch(() => false);
  return {
    name: nameOf(page),
    facts: { ...pageFacts(asObject(asObject(page.draft).definition)), portal, role: summary ? "summary" : role, home: cleanText(site.home_page_id) === cleanText(page.id), published: published > 0, has_draft: changed, hidden_page: page.enabled === false, in_menu: asObject(page.nav).header === true, seo: Boolean(cleanText(seo.description)) },
    context: `The open page: "${nameOf(page)}" (page_id ${cleanText(page.id)}), ${where}. ${published ? `Published as version ${published}` : "Never published"}${page.enabled === false && role === "page" && published ? ", hidden" : ""}.

You are beside this page in the page editor: it is drawn as ${portal ? "customers" : "visitors"} see it. Read it with website_page_read, then change it with website_page_edit_text (wording) and website_page_layout (sections, text, pictures, buttons, tables, forms, styles); website_page_replace only for what they cannot express. Look at it with website_page_view after a visual change. Every change is saved as the page's draft and shows in the editor at once; ${portal ? "customers" : "visitors"} see it only after it is published (the Publish button, or website_page_publish when they ask you to). ui_context.device is the width the editor shows it at: a wish about phones is a "phone" one. Colors and fonts come from the company's branding (var(--fm-primary), var(--fm-text), var(--fm-display-font), var(--fm-body-font)); keep {{bindings}} in text, they are filled in for each ${portal ? "customer's project" : "visitor"}.${portal ? " The portal's look and its built-in pages (schedule, photos, documents, payments: ui_context.portal_tab says when one is open) are changed with portal_look_read and portal_look_save, not with website_page_*." : ""}`
  };
}
export const webPageContext = async (ctx: PlatformAuthContext, pageId: string) => (await webPageRecord(ctx, pageId))?.context || "";
registerEditorFlow(WEB_PAGE_EDIT_FLOW_ID, "page_id", webPageRecord);
