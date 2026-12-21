// The page workspace (config `flow_template/web_page_edit`): a website page or a customer portal page opened in
// Templates › Websites or Templates › Portal is an agentic workspace about that page (subject `web_page`, one
// conversation per page): the conversation on the left, and beside it the page in the shared visual editor
// (libraries/apps/web-editor/app.js, the same canvas and floating panels as before). The agent changes the page with the
// shared assistant's website_page_* tools (websites/page-assistant.ts); every change is saved as the page's draft and
// the open editor follows it. Here: what the agent is told about the page on every turn, its opening line and the
// answers offered to tap.

import { asObject, cleanText } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden, notFound } from "../platform/errors.js";
import { registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../flows/agentic.js";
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
const REPLIES = ["Make the headline stronger", "Add a reviews section", "Tighten the wording"];
const PORTAL_REPLIES = ["Add a welcome note", "Add a section about our warranty", "Tighten the wording"];
const PLACEHOLDER = "Say what to change...";

export async function webPageContext(ctx: PlatformAuthContext, pageId: string) {
  const found = await readWebPageForEditing(ctx.orgId, pageId);
  if (!found) return "";
  const { page, site } = found;
  const portal = portalOf(site), role = cleanText(page.role) || "page";
  const summary = portal && cleanText(site.home_page_id) === cleanText(page.id);
  const published = Number(page.published_version || 0);
  const where = portal
    ? summary
      ? "the customer portal's Summary tab: the project's title, address, contacts, next steps, photos and proposals are always shown above it, and this page is what the company adds beneath them"
      : "a tab of the customer portal, seen by the company's customers on their project"
    : role === "header" ? `the header every page of the website "${cleanText(site.name)}" shows`
    : role === "footer" ? `the footer every page of the website "${cleanText(site.name)}" shows`
    : `a page of the website "${cleanText(site.name)}"${cleanText(page.slug) ? ` at /${cleanText(page.slug)}` : ""}${cleanText(site.home_page_id) === cleanText(page.id) ? " (its home page)" : ""}`;
  return `The open page: "${nameOf(page)}" (page_id ${cleanText(page.id)}), ${where}. ${published ? `Published as version ${published}` : "Never published"}${page.enabled === false && role === "page" && published ? ", hidden" : ""}.

You are beside this page in the page editor: the page is drawn on the right as visitors see it, and the person can click anything on it to change it. Read it with website_page_read, then change it with website_page_edit_text (wording) and website_page_layout (sections, text, pictures, styles); website_page_replace only for what they cannot express. Every change is saved as the page's draft and shows in the editor at once; ${portal ? "customers" : "visitors"} see it only after it is published, which the person does with Publish or by asking you to (website_page_publish). Colors and fonts come from the company's branding (var(--fm-primary), var(--fm-text), var(--fm-display-font), var(--fm-body-font)); keep {{bindings}} in text, they are filled in for each ${portal ? "customer's project" : "visitor"}. Keep replies to one to three short sentences in plain words: never ids, field names or JSON, and never say AI.`;
}

registerAgenticOpening(WEB_PAGE_EDIT_FLOW_ID, async (ctx, subject, lines) => {
  const found = await readWebPageForEditing(ctx.orgId, cleanText(asObject(subject).page_id));
  if (!found) return lines;
  return [{ content: `This is ${nameOf(found.page)}. Tell me what to change and I'll do it here, or change anything yourself on the page.`, suggested_replies: portalOf(found.site) ? PORTAL_REPLIES : REPLIES, composer_placeholder: PLACEHOLDER }];
});
registerAgenticContext(WEB_PAGE_EDIT_FLOW_ID, (ctx, about) => webPageContext(ctx, cleanText(about.page_id)));
registerAgenticReopen(WEB_PAGE_EDIT_FLOW_ID, async (ctx, { record }) => {
  const found = await readWebPageForEditing(ctx.orgId, record);
  return found ? { content: `What would you like to change on ${nameOf(found.page)}?`, suggested_replies: portalOf(found.site) ? PORTAL_REPLIES : REPLIES, composer_placeholder: PLACEHOLDER } : null;
});
registerAgenticDone(WEB_PAGE_EDIT_FLOW_ID, () => true);
