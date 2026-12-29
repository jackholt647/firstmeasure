// How the customer portal looks and what customers can do on its built-in pages (schedule, photos, documents), for the
// shared FirstMate assistant (GP-752). The same settings as the portal's tray in the editor
// (libraries/apps/web-editor/app.js): both save to the customer_portal site record through patchSite, as the person, and
// the live portal reads them from there. The portal's own pages (Summary, pages a company adds) are website_page_* tools.
// The website's Site settings are here too (website_site_settings).

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { pushWidgetRender } from "../flows/agentic.js";
import { can } from "../platform/auth.js";
import { WEB_PAGE_EDIT_PERMISSION, WEB_PAGE_EDIT_SUBJECT } from "./page-assistant.js";
import { normalizePortalStyle, patchSite, PORTAL_STYLE_OPTIONS } from "./service.js";
import { listSites } from "./storage.js";

/** What customers can do, as portal_defaults keeps it (platform/portal_settings.ts); `also` goes on with it. */
const CUSTOMERS_CAN = {
  reschedule_visits: { path: ["scheduling", "reschedule"], also: ["scheduling", "enabled"] },
  add_photos: { path: ["uploads", "photos"] },
  comment_on_photos: { path: ["comments", "photos"] },
  add_files: { path: ["uploads", "documents"] },
  comment_on_documents: { path: ["comments", "documents"] }
} as Record<string, { path: [string, string]; also?: [string, string] }>;

async function portalSite(run: AgentRun) {
  if (!run.ctx) throw new Error("A signed-in user is required to work with the customer portal.");
  for (const switched of ["apps.web_editor", "web_editor.portal_pages"]) {
    if (!(await can(run.ctx, switched).catch(() => false))) throw new Error("The customer portal's pages are not turned on for this company.");
  }
  const site = (await listSites(run.orgId)).find((entry) => cleanText(entry.site_kind) === "customer_portal" && cleanText(entry.status) !== "archived");
  if (!site) throw new Error("This company has no customer portal yet.");
  return site;
}

/** A website of the company, by id or name; the only one when none is named. */
async function publicSite(run: AgentRun, wanted: string) {
  if (!run.ctx) throw new Error("A signed-in user is required to work with the website.");
  for (const switched of ["apps.web_editor", "web_editor.public_sites"]) {
    if (!(await can(run.ctx, switched).catch(() => false))) throw new Error("Websites are not turned on for this company.");
  }
  const sites = (await listSites(run.orgId)).filter((entry) => cleanText(entry.site_kind) !== "customer_portal" && cleanText(entry.status) !== "archived");
  const found = wanted ? sites.filter((site) => cleanText(site.id) === wanted || cleanText(site.name).toLowerCase() === wanted.toLowerCase()) : sites;
  if (found.length === 1) return found[0]!;
  throw new Error(!sites.length ? "This company has no website yet." : `Say which website: ${sites.slice(0, 8).map((site) => `${cleanText(site.name)} (${cleanText(site.id)})`).join(", ")}.`);
}

function siteSays(site: JsonObject) {
  const { seo, chat } = asObject(site.settings);
  return { site_id: cleanText(site.id), name: cleanText(site.name), search_title: cleanText(asObject(seo).title), search_description: cleanText(asObject(seo).description), live_chat: asObject(chat).enabled === true, chat_widget_key: cleanText(asObject(chat).widget_key) };
}

function look(site: JsonObject) {
  const settings = asObject(site.settings), defaults = asObject(settings.portal_defaults);
  return {
    style: normalizePortalStyle(settings.portal_style),
    customers_can: Object.fromEntries(Object.entries(CUSTOMERS_CAN).map(([name, { path: [group, key], also }]) => [name, asObject(defaults[group])[key] === true && (!also || asObject(defaults[also[0]])[also[1]] === true)]))
  };
}

const guarded = (execute: AgentTool["execute"]): AgentTool["execute"] => async (run, args, key) => {
  try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); }
};

export const portalLookTools: AgentTool[] = [
  {
    name: "portal_look_read",
    description: "Read how the customer portal looks (corners, background, top bar, tabs) and what customers can do on its built-in pages.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    permission: WEB_PAGE_EDIT_PERMISSION,
    publication: { effect: "read" },
    execute: guarded(async (run) => look(await portalSite(run)))
  },
  {
    name: "portal_look_save",
    description: "Change how the customer portal looks, or what customers can do on its built-in pages. Give only what changes. It applies to every page of the portal and customers see it at once: there is no draft.",
    parameters: {
      type: "object",
      properties: {
        style: { type: "object", properties: Object.fromEntries(Object.entries(PORTAL_STYLE_OPTIONS).map(([key, options]) => [key, { type: "string", enum: [...options] }])), additionalProperties: false },
        customers_can: { type: "object", properties: Object.fromEntries(Object.keys(CUSTOMERS_CAN).map((name) => [name, { type: "boolean" }])), additionalProperties: false }
      },
      required: [],
      additionalProperties: false
    },
    permission: WEB_PAGE_EDIT_PERMISSION,
    gate: (run) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true,
    execute: guarded(async (run, args) => {
      const site = await portalSite(run), current = asObject(site.settings), style = asObject(args.style), wanted = Object.entries(asObject(args.customers_can));
      for (const [key, value] of Object.entries(style)) {
        const options = (PORTAL_STYLE_OPTIONS as Record<string, readonly string[]>)[key];
        if (!options?.includes(cleanText(value))) return toolError(options ? `${key} is one of ${options.join(", ")}. Nothing was saved.` : `There is no "${key}" to set; the style has ${Object.keys(PORTAL_STYLE_OPTIONS).join(", ")}. Nothing was saved.`);
      }
      const defaults: JsonObject = { ...asObject(current.portal_defaults) };
      const set = ([group, key]: [string, string], value: boolean) => { defaults[group] = { ...asObject(defaults[group]), [key]: value }; };
      for (const [name, value] of wanted) {
        const setting = CUSTOMERS_CAN[name];
        if (!setting || typeof value !== "boolean") return toolError(`customers_can takes ${Object.keys(CUSTOMERS_CAN).join(", ")}, each true or false. Nothing was saved.`);
        set(setting.path, value);
        if (value && setting.also) set(setting.also, true);
      }
      if (!Object.keys(style).length && !wanted.length) return toolError("Say what to change.");
      const saved = await patchSite(run.orgId, cleanText(site.id), {
        expected_revision: Number(site.revision || 0),
        settings: { ...(Object.keys(style).length ? { portal_style: { ...normalizePortalStyle(current.portal_style), ...style } } : {}), ...(wanted.length ? { portal_defaults: defaults } : {}) }
      }, run.ctx!);
      run.changeLog.push("Changed how the customer portal looks.");
      // The open editor draws the portal again.
      if (cleanText(run.scratch.threadSubjectId || run.subjectId).startsWith(WEB_PAGE_EDIT_SUBJECT)) pushWidgetRender(run, { widget: "page", open: true, set: { portal_revision: String(Number(saved.revision || 0)) } });
      return { ok: true, ...look(saved), note: "Customers see it now." };
    })
  },
  {
    name: "website_site_settings",
    description: "Read or change a website's own settings: its name, what search engines show for the whole site, and its live chat. Give only what changes; with nothing to change it answers what they are. Visitors see it at once. One page's settings, the home page included, are website_page_settings.",
    parameters: {
      type: "object",
      properties: {
        site: { type: "string", description: "The website's id or name. Leave out when the company has one." },
        name: { type: "string" }, search_title: { type: "string" }, search_description: { type: "string" },
        live_chat: { type: "boolean", description: "Whether the site shows the live chat." }, chat_widget_key: { type: "string" }
      },
      required: [],
      additionalProperties: false
    },
    permission: WEB_PAGE_EDIT_PERMISSION,
    gate: (run) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true,
    execute: guarded(async (run, args) => {
      const site = await publicSite(run, cleanText(args.site)), settings = asObject(site.settings), given = (key: string) => typeof args[key] === "string" ? cleanText(args[key]) : undefined;
      const name = given("name"), title = given("search_title"), description = given("search_description"), key = given("chat_widget_key");
      if (name === "") return toolError("A website needs a name. Nothing was saved.");
      if ((name?.length ?? 0) > 80 || (title?.length ?? 0) > 120 || (description?.length ?? 0) > 300) return toolError("A name has at most 80 characters, a search title 120 and a search description 300. Nothing was saved.");
      const seo = { ...(title === undefined ? {} : { title }), ...(description === undefined ? {} : { description }) };
      const chat = { ...(typeof args.live_chat === "boolean" ? { enabled: args.live_chat } : {}), ...(key === undefined ? {} : { widget_key: key }) };
      const changes: JsonObject = {
        ...(Object.keys(seo).length ? { seo: { ...asObject(settings.seo), ...seo } } : {}),
        ...(Object.keys(chat).length ? { chat: { ...asObject(settings.chat), ...chat } } : {})
      };
      if (name === undefined && !Object.keys(changes).length) return { ok: true, ...siteSays(site) };
      const saved = await patchSite(run.orgId, cleanText(site.id), { expected_revision: Number(site.revision || 0), ...(name ? { name } : {}), ...(Object.keys(changes).length ? { settings: changes } : {}) }, run.ctx!);
      run.changeLog.push("Changed the website's settings.");
      return { ok: true, ...siteSays(saved), note: "Visitors see it now." };
    })
  }
];

export const portalLookInstructions = `The customer portal's look (corners, background, top bar, tabs) and what customers can do on its built-in pages (reschedule visits, add photos or files, comment) are read with portal_look_read and changed with portal_look_save: use them when the person asks how the portal looks as a whole, or when context.portal_tab says a built-in page is open. The words and sections of its Summary and added pages are website_page_* tools. A website's own name, search words and live chat are website_site_settings.`;
