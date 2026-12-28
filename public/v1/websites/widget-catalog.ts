// The items a website or portal page can hold beyond text, pictures and shapes: what the page editor's palette offers
// (websites/api.ts catalog route) and what the assistant may put in (website_page_layout insert_widget).

import { asObject, cleanText } from "../agents/util.js";
import { capabilityDisabledPatch, documentCapabilityEnabled, documentCapabilityState, widgetCapability } from "../documents/capability_policy.js";
import { listDocuments, type JsonObject } from "../platform/storage.js";
import { leadFormsForOrg, WEBSITE_DOC_WIDGET_IDS } from "./service.js";
import { listSitePages } from "./storage.js";

/** Everything a page of this site can hold beyond text, pictures and shapes, with this company's own choices in it. */
export async function siteWidgets(orgId: string, site: JsonObject) {
  // documents/api.js reaches back here through its routes, so it is read when it is needed.
  const { DOCUMENT_WIDGET_CATALOG } = await import("../documents/api.js");
  const portal = cleanText(site.site_kind) === "customer_portal";
  const [capabilityState, leadForms, pages, users, projects] = await Promise.all([
    documentCapabilityState(orgId), leadFormsForOrg(orgId), listSitePages(orgId, cleanText(site.id)),
    portal ? listDocuments(orgId, "users").catch(() => []) : [], portal ? listDocuments(orgId, "projects").catch(() => []) : []
  ]);
  const pageOptions = pages.filter((page) => cleanText(page.role || "page") === "page").map((page) => [cleanText(page.id), cleanText(page.title) || "Untitled page"] as [string, string]);
  const userOptions = users.map((record) => {
    const data = asObject(record.data), profile = asObject(data.profile);
    return [cleanText(record.id), cleanText(data.name || data.full_name || profile.name || data.email || record.id)] as [string, string];
  }).filter(([id]) => Boolean(id));
  const projectOptions = projects.map((record) => {
    const data = asObject(record.data);
    return [cleanText(record.id), cleanText(data.project_title || data.title || data.address || record.id)] as [string, string];
  }).filter(([id]) => Boolean(id));
  const curated = DOCUMENT_WIDGET_CATALOG.filter((descriptor) => WEBSITE_DOC_WIDGET_IDS.includes(String(descriptor.id))).map((descriptor) => {
    const capability = widgetCapability(descriptor.id);
    return capability && !documentCapabilityEnabled(capabilityState, capability) ? { ...descriptor, ...capabilityDisabledPatch(capability) } : descriptor;
  });
  return {
    capabilities: capabilityState.effectiveByKey, lead_forms: leadForms,
    widgets: [...webWidgetCatalog(leadForms, pageOptions), ...curated, ...(portal ? portalWidgetCatalog(userOptions, projectOptions) : [])] as JsonObject[]
  };
}

/**
 * Editor-palette metadata for the web.* widgets. configPanel follows the
 * shared field DSL (document-engine contracts §4); the lead-form select gets
 * per-org options baked in by the catalog route.
 */
export function webWidgetCatalog(
  leadForms: Array<{ id: string; name: string; kind: string; enabled: boolean }>,
  pageOptions: Array<[string, string]> = []
) {
  const formOptions = leadForms.filter((form) => form.enabled).map((form) => [form.id, form.name || form.id]);
  return [
    {
      id: "web.nav_menu",
      version: 1,
      title: "Navigation menu",
      category: "layout",
      icon: "fa-bars",
      defaults: { config: { source: "header", layout: "horizontal", align: "center", gap_pt: 18, link_style: "plain" }, frame: { w: 400, h: 32 } },
      configPanel: [
        { key: "source", label: "Menu", kind: "select", options: [["header", "Header menu"], ["footer", "Footer menu"]] },
        { key: "layout", label: "Layout", kind: "select", options: [["horizontal", "Horizontal"], ["vertical", "Vertical"]] },
        { key: "align", label: "Align", kind: "select", options: [["start", "Start"], ["center", "Center"], ["end", "End"]] },
        { key: "gap_pt", label: "Gap (pt)", kind: "number", min: 0, max: 96 },
        { key: "link_style", label: "Link style", kind: "select", options: [["plain", "Plain"], ["underline", "Underline"], ["pill", "Pill"]] }
      ],
      has_server_resolver: true
    },
    {
      id: "web.lead_form",
      version: 1,
      title: "Lead form",
      category: "input",
      icon: "fa-envelope-open-text",
      defaults: { config: { form_id: formOptions.length ? formOptions[0]![0] : "" }, frame: { w: 420, h: 320 } },
      configPanel: [
        { key: "form_id", label: "Form", kind: "select", options: formOptions }
      ],
      has_server_resolver: true
    },
    {
      id: "web.page_embed",
      version: 1,
      title: "Embedded page section",
      category: "layout",
      icon: "fa-window-restore",
      defaults: { config: { page_id: pageOptions.length ? pageOptions[0]![0] : "" }, frame: { w: 720, h: 360 } },
      configPanel: [
        { key: "page_id", label: "Page", kind: "select", options: pageOptions }
      ],
      has_server_resolver: true
    }
  ];
}

/** Portal-only widgets. Kept out of public-site catalogs so project-aware
 * surfaces cannot be accidentally offered on an anonymous marketing page. */
export function portalWidgetCatalog(userOptions: Array<[string, string]> = [], projectOptions: Array<[string, string]> = []) {
  const titleFields: JsonObject[] = [
    { key: "title", label: "Title", kind: "text" },
    { key: "subtitle", label: "Subtitle", kind: "text" }
  ];
  const widget = (id: string, title: string, icon: string, category: string, defaults: JsonObject, configPanel: JsonObject[]) => ({
    id, version: 1, title, icon, category, defaults, configPanel, has_server_resolver: !["portal.project_header", "portal.next_steps", "portal.next_appointment", "portal.photo_strip"].includes(id)
  });
  return [
    widget("portal.project_header", "Project header", "fa-house-chimney", "portal", { config: { show_contact: true }, frame: { w: 560, h: 120 } }, [
      { key: "show_contact", label: "Show contact details", kind: "toggle" }
    ]),
    widget("portal.next_steps", "Next steps", "fa-list-check", "portal", { config: { title: "Next steps" }, frame: { w: 360, h: 260 } }, titleFields),
    widget("portal.next_appointment", "Next visit", "fa-calendar-day", "portal", { config: { title: "Your next visit" }, frame: { w: 360, h: 220 } }, titleFields),
    widget("portal.photo_strip", "Recent photos", "fa-images", "portal", { config: { title: "Recent photos" }, frame: { w: 560, h: 180 } }, titleFields),
    widget("portal.activity_feed", "Project updates", "fa-timeline", "portal", { config: { title: "Project updates", source_mode: "automatic", layout: "timeline", limit: 10, days_back: 0, show_dates: true, show_details: true, newest_first: true, event_types: [], manual_entries: [] }, frame: { w: 520, h: 360 } }, titleFields.concat([
      { key: "source_mode", label: "Updates", kind: "select", options: [["automatic", "Project activity"], ["manual", "Manual updates"], ["hybrid", "Project + manual"]] },
      { key: "layout", label: "Layout", kind: "select", options: [["timeline", "Timeline"], ["cards", "Cards"], ["compact", "Compact"]] },
      { key: "limit", label: "Entries", kind: "number", min: 1, max: 50 }, { key: "days_back", label: "Only the last (days)", kind: "number", min: 0, max: 3650 },
      { key: "show_dates", label: "Show dates", kind: "toggle" }, { key: "show_details", label: "Show details", kind: "toggle" }, { key: "newest_first", label: "Newest first", kind: "toggle" },
      { key: "event_types", label: "Event types (blank = all)", kind: "list" },
      { key: "manual_entries", label: "Manual updates", kind: "list", itemLabel: "Update", itemFields: [{ key: "label", label: "Headline", kind: "text" }, { key: "detail", label: "Details", kind: "text" }, { key: "date", label: "Date", kind: "text" }, { key: "icon", label: "Icon class", kind: "text" }] }
    ])),
    widget("portal.team", "Meet the team", "fa-people-group", "portal", { config: { title: "Meet your team", source_mode: "automatic", layout: "cards", columns: 3, photo_shape: "round", show_role: true, show_bio: false, limit: 12, selected_user_ids: [], manual_members: [] }, frame: { w: 560, h: 320 } }, titleFields.concat([
      { key: "source_mode", label: "People", kind: "select", options: [["automatic", "Assigned team"], ["manual", "Manual people"], ["hybrid", "Assigned + manual"]] }, { key: "selected_user_ids", label: "Selected users", kind: "list", itemLabel: "User", itemFields: [{ key: "user_id", label: "User", kind: "select", options: userOptions }] },
      { key: "layout", label: "Layout", kind: "select", options: [["cards", "Cards"], ["list", "Compact list"]] }, { key: "columns", label: "Columns", kind: "number", min: 1, max: 4 }, { key: "photo_shape", label: "Photo shape", kind: "select", options: [["round", "Round"], ["square", "Rounded square"]] },
      { key: "show_role", label: "Show roles", kind: "toggle" }, { key: "show_bio", label: "Show bios", kind: "toggle" }, { key: "limit", label: "Maximum people", kind: "number", min: 1, max: 24 },
      { key: "manual_members", label: "Manual people", kind: "list", itemLabel: "Person", itemFields: [{ key: "name", label: "Name", kind: "text" }, { key: "role", label: "Role", kind: "text" }, { key: "bio", label: "Bio", kind: "text" }, { key: "photo", label: "Photo", kind: "media", accept: "image/*" }] }
    ])),
    widget("portal.portfolio", "Before & after", "fa-images", "portal", { config: { title: "Before & after", source_mode: "automatic", layout: "slider", columns: 2, limit: 4, before_tag: "before", after_tag: "after", show_labels: true, show_captions: true, manual_pairs: [] }, frame: { w: 560, h: 380 } }, titleFields.concat([
      { key: "source_mode", label: "Photos", kind: "select", options: [["automatic", "Tagged project photos"], ["manual", "Manual pairs"], ["hybrid", "Manual + tagged"]] }, { key: "layout", label: "Layout", kind: "select", options: [["slider", "Comparison slider"], ["grid", "Side-by-side grid"], ["stack", "Full-width stack"]] },
      { key: "columns", label: "Grid columns", kind: "number", min: 1, max: 4 }, { key: "limit", label: "Pairs shown", kind: "number", min: 1, max: 24 }, { key: "before_tag", label: "Before tag", kind: "text" }, { key: "after_tag", label: "After tag", kind: "text" }, { key: "show_labels", label: "Show Before / After labels", kind: "toggle" }, { key: "show_captions", label: "Show captions", kind: "toggle" },
      { key: "manual_pairs", label: "Manual pairs", kind: "list", itemLabel: "Pair", itemFields: [{ key: "label", label: "Title", kind: "text" }, { key: "caption", label: "Caption", kind: "text" }, { key: "before", label: "Before image", kind: "media", accept: "image/*" }, { key: "after", label: "After image", kind: "media", accept: "image/*" }] }
    ])),
    widget("portal.welcome_video", "Welcome video", "fa-circle-play", "portal", { config: { media: null, autoplay: false }, frame: { w: 560, h: 340 } }, titleFields.concat([{ key: "media", label: "Video", kind: "media", accept: "video/*" }, { key: "caption", label: "Caption", kind: "text" }, { key: "autoplay", label: "Autoplay (muted)", kind: "toggle" }])),
    widget("portal.nearby_jobs", "Nearby projects", "fa-map-location-dot", "portal", { config: { title: "Work near you", radius_miles: 10, limit: 8, selection_mode: "automatic", selected_project_ids: [], project_types: [], statuses: ["active", "completed"], layout: "map_list", show_thumbnails: true }, frame: { w: 560, h: 440 } }, titleFields.concat([{ key: "selection_mode", label: "Projects", kind: "select", options: [["automatic", "Showcase-enabled projects"], ["selected", "Selected projects"], ["hybrid", "Showcase-enabled + selected"]] }, { key: "selected_project_ids", label: "Selected projects", kind: "list", itemLabel: "Project", itemFields: [{ key: "project_id", label: "Project", kind: "select", options: projectOptions }] }, { key: "radius_miles", label: "Radius (miles)", kind: "number", min: .5, max: 100, step: .5 }, { key: "limit", label: "Projects shown", kind: "number", min: 1, max: 30 }, { key: "project_types", label: "Project types (blank = all)", kind: "list" }, { key: "statuses", label: "Project statuses", kind: "list" }, { key: "layout", label: "Layout", kind: "select", options: [["map_list", "Map + project cards"], ["map", "Map"], ["list", "Project cards"]] }, { key: "show_thumbnails", label: "Show project photos", kind: "toggle" }]))
  ];
}
