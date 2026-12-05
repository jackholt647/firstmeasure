// List keys: what a paged list of a collection sorts, searches and filters on.
// docs/architecture/paged-lists.md.
//
// A list of documents is not a JSON query. Each collection that is listed in
// pages has a deriver here that turns one stored document into four small
// values: a sort key, the text a search looks in, whether the list leaves the
// document out, and tags a caller may filter by. The storage layer writes them
// beside the document in the same statement (platform_documents.list_*), so a
// page is an index scan and never opens the documents it does not return.
//
// The projects deriver is the portal's own list rule, copied from
// public/portal/scripts/core.js and public/libraries/platform-api/platform-api.js
// function by function, so the server's pages are the browser's list. Change a
// rule in both places and bump the version; tests/project-list-keys-parity.test.ts
// runs the browser's code against this file.
//
// No imports: the storage layer loads this module and nothing here may reach
// back into it.

type Json = Record<string, any>;

export type DocumentListKeys = {
  /** Sort key, compared as bytes (collation "C"). Null: the document is never listed. */
  sort: string | null;
  /** Lower-cased text; a search is a substring of it. */
  search: string;
  /** Left out unless the caller asks for hidden documents (an empty draft). */
  hidden: boolean;
  /** Values a caller may filter by (branch ids). */
  tags: string[];
  /** Documents with the same group are one row: the one with the greatest rank is listed. Empty: no grouping. */
  group: string;
  /** Which document of a group is listed, compared as bytes. */
  rank: string;
};
export type DocumentListDeriver = { version: number; descending: boolean; derive(document: Json): DocumentListKeys };

// ---------------------------------------------------------------------------
// Projects: public/portal/scripts/core.js
// ---------------------------------------------------------------------------

function cleanText(...values: any[]): string {
  for (const value of values) {
    if (value && typeof value === "object") continue;
    const text = String(value ?? "").trim();
    if (!text) continue;
    const lowered = text.toLowerCase();
    if (lowered === "n/a" || lowered === "na" || lowered === "none" || lowered === "null" || lowered === "undefined" || text === "-" || text === "—") continue;
    return text;
  }
  return "";
}
function objectText(source: any, ...keys: string[]) {
  if (!source || typeof source !== "object") return "";
  return cleanText(...keys.map((key) => source?.[key]));
}
function contactIdentityKey(contact: Json = {}) {
  const email = cleanText(contact.email).toLowerCase();
  if (email) return `email:${email}`;
  const digits = cleanText(contact.phone).replace(/\D+/g, "");
  if (digits.length >= 7) return `phone:${digits}`;
  const id = cleanText(contact.id, contact.contact_id, contact.primary_contact_id);
  if (id) return `id:${id}`;
  const name = cleanText(contact.name).toLowerCase();
  return name ? `name:${name}` : "";
}
function contactHasInfo(contact: Json = {}) { return !!cleanText(contact.name, contact.email, contact.phone); }
function contactCandidates(project: Json = {}): Json[] {
  const contacts = Array.isArray(project.contacts) ? project.contacts : [];
  const customer = project.customer && typeof project.customer === "object" && !Array.isArray(project.customer) ? project.customer : {};
  const resident = project.resident && typeof project.resident === "object" && !Array.isArray(project.resident) ? project.resident : {};
  const candidates: Json[] = contacts
    .filter((contact: any) => contact && typeof contact === "object")
    .map((contact: Json) => ({
      id: cleanText(contact.id, contact.contact_id),
      contact_id: cleanText(contact.contact_id, contact.id),
      name: cleanText(contact.name, contact.full_name, contact.display_name),
      email: cleanText(contact.email, contact.email_address),
      phone: cleanText(contact.phone, contact.phone_number, contact.mobile),
      address: cleanText(contact.address, contact.default_address),
      default_address: cleanText(contact.default_address, contact.address),
      role: cleanText(contact.role),
      primary: contact.primary === true
    }));
  const address = cleanText(project.contact_address, project.customer_address, project.primary_contact_address,
    objectText(customer, "address", "default_address"), objectText(resident, "address", "default_address"));
  candidates.push({
    id: cleanText(project.contact_id, project.primary_contact_id, customer.id, resident.id),
    contact_id: cleanText(project.contact_id, project.primary_contact_id, customer.id, resident.id),
    name: cleanText(project.customer_name, project.customerName, project.primary_contact_name, project.resident_name, project.residentName,
      typeof project.resident === "string" ? project.resident : "",
      objectText(customer, "name", "full_name", "display_name"), objectText(resident, "name", "full_name", "display_name")),
    email: cleanText(project.customer_email, project.customerEmail, project.primary_contact_email, project.resident_email, project.residentEmail,
      objectText(customer, "email", "email_address"), objectText(resident, "email", "email_address")),
    phone: cleanText(project.customer_phone, project.customerPhone, project.primary_contact_phone, project.resident_phone, project.residentPhone,
      objectText(customer, "phone", "phone_number", "mobile"), objectText(resident, "phone", "phone_number", "mobile")),
    address, default_address: address, role: "", primary: false
  });
  const byKey = new Map<string, Json>();
  const order: string[] = [];
  candidates.filter(contactHasInfo).forEach((contact) => {
    const key = contactIdentityKey(contact);
    if (!key) return;
    const existing = byKey.get(key);
    if (!existing) { byKey.set(key, contact); order.push(key); return; }
    byKey.set(key, {
      id: cleanText(existing.id, contact.id),
      contact_id: cleanText(existing.contact_id, existing.id, contact.contact_id, contact.id),
      name: cleanText(existing.name, contact.name),
      email: cleanText(existing.email, contact.email),
      phone: cleanText(existing.phone, contact.phone),
      address: cleanText(existing.address, contact.address),
      default_address: cleanText(existing.default_address, contact.default_address, existing.address, contact.address),
      role: cleanText(existing.role, contact.role),
      primary: existing.primary === true || contact.primary === true
    });
  });
  return order.map((key) => byKey.get(key)!).filter(Boolean);
}
const isPlatformProjectId = (value: any) => /^(project|base)_/i.test(String(value || "").trim());
function isGeneratedProjectTitle(value: any) {
  const text = cleanText(value).toLowerCase();
  return !text || text === "project" || text === "new project" || /^\d+$/.test(text) || /^(project|base|platform_project)_[a-z0-9_-]+$/i.test(text);
}
function firstProjectDisplayText(...values: any[]) {
  for (const value of values) {
    const text = cleanText(value);
    if (text && !isGeneratedProjectTitle(text)) return text;
  }
  return "";
}
function cleanMeasurementText(...values: any[]) {
  for (const value of values) {
    const text = cleanText(value);
    if (text && !isPlatformProjectId(text)) return text;
  }
  return "";
}
function measurementIdFromAssetUrl(...values: any[]) {
  for (const value of values) {
    const text = cleanText(value);
    if (!text) continue;
    const match = text.match(/\/projects\/([^/?#]+)/i);
    let decoded = "";
    // The browser's decodeURIComponent throws on a malformed escape and the whole list fails; such a record is
    // treated here as having no id in its address.
    try { decoded = match ? decodeURIComponent(match[1] || "") : ""; } catch { decoded = ""; }
    const id = decoded ? cleanMeasurementText(decoded) : "";
    if (id) return id;
  }
  return "";
}
const isFirstMeasureCompleteStatus = (...values: any[]) => values
  .map((value) => cleanText(value).toLowerCase())
  .some((status) => status === "completed" || status === "complete");
function parseReleaseHoldDate(value: any) {
  const text = cleanText(value);
  if (!text) return null;
  const hasExplicitZone = /[zZ]|[+-]\d\d:?\d\d$/.test(text);
  const isoish = text.includes("T") ? text : text.replace(" ", "T");
  const parsed = Date.parse(hasExplicitZone ? isoish : `${isoish}Z`);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}
const reportReleaseHoldIsActive = (...sources: any[]) => sources.some((source) => {
  if (!source || typeof source !== "object") return false;
  const raw = (source.raw && typeof source.raw === "object") ? source.raw : {};
  const manifest = (source.manifest && typeof source.manifest === "object") ? source.manifest
    : ((raw.manifest && typeof raw.manifest === "object") ? raw.manifest : source);
  const delivery = (manifest.delivery && typeof manifest.delivery === "object") ? manifest.delivery : {};
  const hold = (manifest.delivery_release_hold && typeof manifest.delivery_release_hold === "object") ? manifest.delivery_release_hold
    : ((delivery.release_hold && typeof delivery.release_hold === "object") ? delivery.release_hold : {});
  const status = cleanText(manifest.delivery_hold_status, hold.status).toLowerCase();
  if (status !== "holding") return false;
  const scheduled = parseReleaseHoldDate(manifest.delivery_hold_scheduled_release_at || hold.scheduled_release_at || "");
  return !!scheduled && scheduled.getTime() > Date.now();
});
function normalizeProjectRecord(project: any): Json {
  const p: Json = (project && typeof project === "object") ? { ...project } : {};
  const clean = (value: any) => cleanText(value);
  const residentObj = (p.resident && typeof p.resident === "object" && !Array.isArray(p.resident)) ? p.resident
    : ((p.manifest?.resident && typeof p.manifest.resident === "object" && !Array.isArray(p.manifest.resident)) ? p.manifest.resident : null);
  const contacts = contactCandidates(p);
  const primaryContact = contacts[0] || {};
  const residentName = clean(p.resident) || clean(p.resident_name) || clean(p.residentName) || clean(residentObj?.name) || clean(primaryContact.name);
  const residentEmail = clean(p.resident_email) || clean(p.residentEmail) || clean(residentObj?.email) || clean(primaryContact.email);
  const residentPhone = clean(p.resident_phone) || clean(p.residentPhone) || clean(residentObj?.phone) || clean(primaryContact.phone);
  const projectTitle = firstProjectDisplayText(p.title, p.project_title, p.project_name, p.projectName, p.name, p.address, p.customer_name, p.customerName, p.primary_contact_name, primaryContact.name);
  const releaseHeld = reportReleaseHoldIsActive(p, p.manifest, p.measurement_project, p.measurement);
  const statusComplete = !releaseHeld && isFirstMeasureCompleteStatus(p.status, p.measurement_project?.status, p.measurement?.status);
  const reportUrl = statusComplete ? (p.report_url || p.pdf_url || null) : null;
  // The browser also passes the record through hydrateProjectPhotos, which only adds generated pictures; the rules
  // below ignore generated pictures, so it is left out.
  return {
    ...p, contacts,
    title: projectTitle || "New Project", project_title: projectTitle || "New Project",
    resident: residentName, resident_email: residentEmail, resident_phone: residentPhone,
    report_url: reportUrl, pdf_url: reportUrl,
    has_report: !!(statusComplete && (p.has_report || reportUrl))
  };
}
function projectDateMs(project: Json) {
  const raw = String(project?.completed_at || project?.uploaded_at || project?.created_at || project?.queued_at || project?.updated_at
    || project?.measurement_project?.submitted_at || project?.measurement?.submitted_at || "");
  if (!raw) return 0;
  const isoish = raw.includes("T") ? raw : raw.replace(" ", "T");
  const withZone = (isoish.includes("Z") || isoish.includes("+")) ? isoish : `${isoish}Z`;
  const ts = Date.parse(withZone);
  return Number.isFinite(ts) ? ts : 0;
}
const measurementKeys = (measurement: Json = {}) => [
  measurement?.id, measurement?.project_id, measurement?.folder, measurement?.measurement_project_id,
  measurement?.raw?.id, measurement?.raw?.project_id, measurement?.raw?.project?.id, measurement?.raw?.project?.project_id, measurement?.raw?.folder,
  measurementIdFromAssetUrl(measurement?.report_url, measurement?.pdf_url, measurement?.summary_url, measurement?.xml_url, measurement?.instant_url, measurement?.instant_pdf_url,
    measurement?.raw?.report_url, measurement?.raw?.pdf_url, measurement?.raw?.summary_url, measurement?.raw?.xml_url, measurement?.raw?.instant_url, measurement?.raw?.instant_pdf_url)
].map((value) => String(value || "").trim()).filter(Boolean);
function projectMeasurementKeys(project: Json = {}) {
  const measurement = (project?.measurement_project && typeof project.measurement_project === "object") ? project.measurement_project
    : ((project?.measurement && typeof project.measurement === "object") ? project.measurement : {});
  return [
    ...measurementKeys(measurement), project?.measurement_project_id, project?.project_id, project?.folder,
    measurementIdFromAssetUrl(project?.report_url, project?.pdf_url, project?.summary_url, project?.xml_url, project?.instant_url, project?.instant_pdf_url),
    project?.id && !String(project.id).startsWith("project_") ? project.id : ""
  ].map((value) => cleanText(value)).filter((value) => value && !isPlatformProjectId(value));
}
function projectIdentityKey(project: Json = {}) {
  const measurementKey = projectMeasurementKeys(project)[0];
  if (measurementKey) return `measurement:${measurementKey}`;
  const platformKey = cleanText(project.platform_project_id, project.base_project_id, project.id);
  if (platformKey) return `platform:${platformKey}`;
  const address = cleanText(project.address).toLowerCase();
  const date = cleanText(project.created_at, project.queued_at, project.updated_at, project.measurement_project?.submitted_at, project.measurement?.submitted_at);
  return `address:${address}|${date}`;
}
function remoteProjectFromDocument(document: Json): Json | null {
  const data = document?.data && typeof document.data === "object" ? document.data : null;
  if (!data) return null;
  const documentId = cleanText(document?.id);
  const platformId = cleanText(data.platform_project_id, data.base_project_id, documentId);
  const projectTitle = firstProjectDisplayText(data.title, data.project_title, data.project_name, data.projectName, data.name, data.address, data.customer_name, data.customerName, data.primary_contact_name);
  return {
    ...data,
    id: platformId || cleanText(data.id, documentId),
    platform_project_id: cleanText(data.platform_project_id, platformId),
    base_project_id: cleanText(data.base_project_id, platformId),
    title: projectTitle || "New Project", project_title: projectTitle || "New Project"
  };
}
function platformProjectToViewerProject(base: Json = {}): Json {
  const measurement: Json = (base.measurement_project && typeof base.measurement_project === "object") ? base.measurement_project
    : ((base.measurement && typeof base.measurement === "object") ? base.measurement : {});
  const raw: Json = (measurement.raw && typeof measurement.raw === "object") ? measurement.raw : {};
  const measurementId = cleanMeasurementText(measurement.id, measurement.project_id, raw.id, raw.project_id,
    measurementIdFromAssetUrl(base.report_url, base.pdf_url, base.summary_url, base.xml_url, measurement.report_url, measurement.pdf_url, measurement.summary_url, measurement.xml_url,
      raw.report_url, raw.pdf_url, raw.summary_url, raw.xml_url));
  const hasMeasurementOrder = !!measurementId;
  const contact = contactCandidates(base)[0] || {};
  const contactName = cleanText(contact.name), contactEmail = cleanText(contact.email), contactPhone = cleanText(contact.phone);
  const projectTitle = firstProjectDisplayText(base.title, base.project_title, base.project_name, base.projectName, base.name, raw.title, raw.project_title, raw.project_name, raw.name,
    base.address, raw.address, base.customer_name, base.customerName, base.primary_contact_name, contactName);
  // Only the fields the list rules read are set here; the browser sets more for display.
  const display: Json = {
    ...raw, ...base,
    id: base.id || measurementId,
    platform_project_id: base.id,
    title: projectTitle || "New Project", project_title: projectTitle || "New Project",
    measurement, measurement_project: measurement,
    address: cleanText(base.address) || cleanText(raw.address),
    project_type: cleanText(base.project_type) || cleanText(raw.project_type) || "residential",
    status: cleanText(measurement.status) || cleanText(raw.status) || (hasMeasurementOrder ? cleanText(base.status, base.workflow_state, "queued") : cleanText(base.status)),
    created_at: cleanText(measurement.submitted_at) || cleanText(raw.created_at) || cleanText(base.created_at) || cleanText(base.updated_at),
    updated_at: cleanText(raw.updated_at) || cleanText(base.updated_at),
    project_notes: cleanText(base.project_notes) || cleanText(raw.project_notes),
    resident: contactName || cleanText(raw.resident),
    resident_email: contactEmail || cleanText(raw.resident_email),
    resident_phone: contactPhone || cleanText(raw.resident_phone)
  };
  if (!measurementId) display.has_report = false;
  return normalizeProjectRecord(display);
}
function hasProjectProposals(project: Json = {}) {
  if (Array.isArray(project.proposals) && project.proposals.length) return true;
  if (Array.isArray(project.proposal_ids) && project.proposal_ids.length) return true;
  if (cleanText(project.proposal_id, project.active_proposal_id)) return true;
  return cleanText(project.workflow_state).toLowerCase() === "proposal_only";
}
function isSalesAppointmentEvent(event: Json = {}) {
  const ids = [event.event_type_default_id, event.event_type_id, event.eventTypeId, event.type, event.kind, event.id].map((value) => cleanText(value).toLowerCase());
  return ids.some((value) => value === "sales_appointment" || value.includes("sales_appointment"));
}
function hasScheduledAppointment(project: Json = {}) {
  const events = Array.isArray(project.events) ? project.events : [];
  return events.some((event: any) => {
    if (!event || typeof event !== "object" || !isSalesAppointmentEvent(event)) return false;
    const status = cleanText(event.status, event.state).toLowerCase();
    return status !== "cancelled" && status !== "canceled" && status !== "deleted";
  });
}

// PlatformAPI.projectContent (platform-api.js, FM-374). Its cleanText is a plain trim.
const trimText = (value: any) => String(value ?? "").trim();
function firstText(...values: any[]) {
  for (const value of values) { const text = trimText(value); if (text) return text; }
  return "";
}
function measurementProjectId(project: Json = {}) {
  const measurement = project?.measurement_project && typeof project.measurement_project === "object" ? project.measurement_project
    : (project?.measurement && typeof project.measurement === "object" ? project.measurement : {});
  const raw = measurement.raw && typeof measurement.raw === "object" ? measurement.raw : {};
  return firstText(measurement.id, measurement.project_id, raw.id, raw.project_id, project.measurement_project_id, project.project_id, project.folder);
}
const ACTIVE_WORKFLOWS = ["proposal_only", "document_only", "drafting_proposal", "proposal_sent", "newly_sold", "measurement_ordered"];
const DATA_LISTS = ["proposals", "proposal_ids", "documents", "document_ids", "uploaded_documents", "material_lists", "material_list_ids", "todos", "action_items", "contact_ids", "pins"];
function isGeneratedPhoto(photo: any = {}) {
  const ref = photo && typeof photo === "object" ? photo : {};
  const metadata = ref.metadata && typeof ref.metadata === "object" ? ref.metadata : {};
  return (!!trimText(ref.media_id) && firstText(ref.source, metadata.source) === "satellite_top_down")
    || firstText(ref.source, metadata.source) === "satellite_top_down"
    || ref.id === "top_down_thumbnail"
    || firstText(ref.designator, metadata.designator) === "top_down_thumbnail"
    || ref.is_top_down_thumbnail === true || metadata.is_top_down_thumbnail === true;
}
function hasContent(project: any = {}) {
  const p: Json = project && typeof project === "object" ? project : {};
  if (p.has_meaningful_activity === true || p.meaningful_activity === true) return true;
  if (ACTIVE_WORKFLOWS.includes(trimText(p.workflow_state).toLowerCase())) return true;
  if (measurementProjectId(p) || firstText(p.proposal_id, p.active_proposal_id)) return true;
  if (firstText(p.title, p.project_title, p.address, p.project_notes, p.notes, p.tech_notes,
    p.customer_name, p.customer_email, p.customer_phone, p.primary_contact_name, p.primary_contact_email, p.primary_contact_phone)) return true;
  if (DATA_LISTS.some((key) => Array.isArray(p[key]) && p[key].length)) return true;
  if ((Array.isArray(p.contacts) ? p.contacts : []).some((contact: any) => firstText(contact?.name, contact?.email, contact?.phone, contact?.address, contact?.default_address))) return true;
  if ((Array.isArray(p.photos) ? p.photos : []).some((photo: any) => photo && !photo.uploading && !isGeneratedPhoto(photo))) return true;
  if ((Array.isArray(p.events) ? p.events : []).some((event: any) => event && !["cancelled", "canceled", "deleted"].includes(firstText(event.status, event.state).toLowerCase()))) return true;
  const scope = p.scope && typeof p.scope === "object" ? p.scope : {};
  return (Array.isArray(scope.root_items) && scope.root_items.length > 0) || (Array.isArray(scope.pieces) && scope.pieces.length > 0);
}
function isDraftPlatformProject(project: Json = {}) {
  if (projectMeasurementKeys(project).length || hasProjectProposals(project) || hasScheduledAppointment(project)) return false;
  return !hasContent(project);
}
function projectSearchText(project: Json) {
  const contactText = contactCandidates(project)
    .flatMap((contact) => [contact.name, contact.email, contact.phone])
    .map((value) => cleanText(value).toLowerCase())
    .filter(Boolean)
    .join(" ");
  return [
    project.address, project.resident, project.resident_email, project.resident_phone,
    project.customer_name, project.customer_email, project.customer_phone,
    project.primary_contact_name, project.primary_contact_email, project.primary_contact_phone,
    contactText, project.project_type, project.status, project.platform_project_id, project.id
  ].map((value) => String(value || "").toLowerCase()).join(" ");
}

/** A number as a fixed-width string that sorts as the number does. */
export function sortableNumber(value: number) {
  const whole = Number.isFinite(value) ? BigInt(Math.trunc(value)) : 0n;
  return (whole + 10n ** 17n).toString().padStart(18, "0");
}

/** The record the portal's list works on for a stored project document, or null when the list has no row for it. */
export function projectListRecord(document: Json): Json | null {
  const base = remoteProjectFromDocument(document);
  return base ? platformProjectToViewerProject(base) : null;
}

function projectKeys(document: Json): DocumentListKeys {
  // The browser picks the one row of an order (dedupeProjectsByIdentity) from the records as read, before it turns
  // them into list records: the group and its rank come from that stage, everything else from the list record.
  const base = remoteProjectFromDocument(document);
  const project = base ? platformProjectToViewerProject(base) : null;
  if (!project) return { sort: null, search: "", hidden: true, tags: [], group: "", rank: "" };
  const data = document.data as Json;
  return {
    sort: sortableNumber(projectDateMs(project)),
    search: projectSearchText(project),
    hidden: isDraftPlatformProject(project),
    tags: [`branch:${cleanText(data.branch_id) || "default"}`],
    group: projectIdentityKey(base!),
    rank: sortableNumber(projectDateMs(base!))
  };
}

// ---------------------------------------------------------------------------
// Users: the People list. Sorted by name; a search looks in name, email and phone; tags are the user's branches
// (workforce/branch-scope.ts userBranchIds: branch_id first, then branch_ids, "default" when there is none).
// ---------------------------------------------------------------------------

function userKeys(document: Json): DocumentListKeys {
  const data: Json = document?.data && typeof document.data === "object" ? document.data : {};
  const text = (value: unknown) => String(value ?? "").trim();
  const name = text(data.name) || [text(data.first_name), text(data.last_name)].filter(Boolean).join(" ") || text(data.email);
  const branches = [...new Set([text(data.branch_id) || "default", ...(Array.isArray(data.branch_ids) ? data.branch_ids.map(text) : [])].filter(Boolean))];
  return {
    sort: name.toLowerCase(),
    search: [name, data.email, data.phone, data.title].map((value) => text(value).toLowerCase()).filter(Boolean).join(" "),
    hidden: false,
    tags: branches.map((id) => `branch:${id}`),
    group: "", rank: ""
  };
}

/** Bump a version when its rule changes: every organization's keys are then rebuilt on its next list read. */
export const DOCUMENT_LIST_DERIVERS: Record<string, DocumentListDeriver> = {
  projects: { version: 1, descending: true, derive: projectKeys },
  users: { version: 1, descending: false, derive: userKeys }
};
export function documentListDeriver(collection: string) { return DOCUMENT_LIST_DERIVERS[collection] ?? null; }

// ---------------------------------------------------------------------------
// The query, once, for both stores. PostgreSQL answers it from the list columns (storage_postgres.ts); the file
// store, and the tests that check PostgreSQL against it, answer it here from whole documents.
// ---------------------------------------------------------------------------

export type DocumentListQuery = {
  /** Substring of the search text, case-insensitive. */
  search?: string;
  /** Keep documents the list normally leaves out. */
  includeHidden?: boolean;
  /** Keep documents with at least one of these tags. */
  tags?: string[];
  /** Always keep these ids, whatever their tags (a viewer always sees themselves). */
  alwaysIds?: string[];
  /** Only these ids, where the list has a row for them: how a page re-reads the documents it was told changed. */
  ids?: string[];
  /** Page size, 1 to 500. Default 100. */
  limit?: number;
  /** With `count`: only the number, no documents. */
  countOnly?: boolean;
  /** The `next` of the page before. */
  after?: string;
  /** Rows to skip from the start, for a numbered pager. Not with `after`. */
  offset?: number;
  /** `data` fields left out of a document when their value equals another `data` field's: [field, sameAs]. Checked on the stored document. */
  omitSame?: Array<[string, string]>;
  /** Paths of object keys, from the document's root, to leave out of each document (`["data", "notes"]`). */
  omitPaths?: string[][];
  /** Also count every document the filters keep. */
  count?: boolean;
};
export type DocumentListPage<T = Json> = { documents: T[]; next: string | null; total?: number };

export const MAX_LIST_PAGE = 500;
export function listPageSize(limit: unknown) {
  const value = Math.floor(Number(limit));
  return Number.isFinite(value) && value > 0 ? Math.min(MAX_LIST_PAGE, value) : 100;
}
export type ListCursor = { sort: string; at: string; id: string };
export function encodeListCursor(cursor: ListCursor) { return Buffer.from(JSON.stringify([cursor.sort, cursor.at, cursor.id]), "utf8").toString("base64url"); }
export function decodeListCursor(value: unknown): ListCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed.some((part) => typeof part !== "string")) return null;
    return { sort: parsed[0], at: parsed[1], id: parsed[2] };
  } catch { return null; }
}
const isObject = (value: any) => !!value && typeof value === "object" && !Array.isArray(value);
function jsonEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => jsonEqual(value, b[index]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]));
}
/** The document a list page returns: without the fields the query leaves out. Never changes the document given. */
/** `{ _same_as: "<field>" }` stands for a field of `data` that was equal to the named one (DocumentListQuery.omitSame). */
export const LIST_SAME_AS = "_same_as";
export function projectListedDocument<T extends Json>(document: T, query: Pick<DocumentListQuery, "omitSame" | "omitPaths">): T {
  const paths: string[][] = [...(query.omitPaths ?? [])];
  let result: any = document;
  // A field that repeats another is sent as a note saying which, after the paths are taken out of the one that stays.
  const same: Array<[string, string]> = [];
  for (const [field, sameAs] of query.omitSame ?? []) {
    const data = document.data;
    if (isObject(data) && data[field] !== undefined && data[sameAs] !== undefined && jsonEqual(data[field], data[sameAs])) same.push([field, sameAs]);
  }
  if (same.length) result = { ...result, data: { ...result.data, ...Object.fromEntries(same.map(([field, sameAs]) => [field, { [LIST_SAME_AS]: sameAs }])) } };
  for (const path of paths) {
    if (!path.length) continue;
    // Walk to the parent; every step must be an object, or the path is not there.
    let parent: any = result;
    for (const key of path.slice(0, -1)) parent = isObject(parent) ? parent[key] : undefined;
    const last = path[path.length - 1]!;
    if (!isObject(parent) || !Object.hasOwn(parent, last)) continue;
    const copy = (node: any, depth: number): any => {
      const next = { ...node };
      if (depth === path.length - 1) delete next[last];
      else next[path[depth]!] = copy(node[path[depth]!], depth + 1);
      return next;
    };
    result = copy(result, 0);
  }
  return result;
}
const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

/**
 * The page a list query returns over these documents. Order: the sort key, then when the document was last written,
 * then its id, all descending or all ascending as the collection's deriver says. Of documents that share a group one
 * is kept, before any filter.
 */
export function queryListedDocuments<T extends Json>(collection: string, documents: T[], query: DocumentListQuery = {}): DocumentListPage<T> {
  const deriver = documentListDeriver(collection);
  if (!deriver) throw new Error(`Collection '${collection}' has no list keys.`);
  const direction = deriver.descending ? -1 : 1;
  type Row = { document: T; keys: DocumentListKeys; at: string; id: string };
  const order = (a: Row, b: Row) => direction * (bytes(a.keys.sort!, b.keys.sort!) || bytes(a.at, b.at) || bytes(a.id, b.id));
  let rows: Row[] = documents.map((document) => ({ document, keys: deriver.derive(document), at: String(document.updated_at ?? ""), id: String(document.id ?? "") }))
    .filter((row) => row.keys.sort !== null).sort(order);
  // Group winner: greatest rank (the newest project of an order); ties go to the one written longest ago, as the
  // browser's dedupe keeps the later of equals in a newest-first list.
  const winners = new Map<string, Row>();
  for (const row of rows) {
    if (!row.keys.group) continue;
    const held = winners.get(row.keys.group);
    if (!held || bytes(row.keys.rank, held.keys.rank) > 0 || (row.keys.rank === held.keys.rank && (bytes(row.at, held.at) || bytes(row.id, held.id)) < 0)) winners.set(row.keys.group, row);
  }
  rows = rows.filter((row) => !row.keys.group || winners.get(row.keys.group) === row);
  const needle = String(query.search ?? "").trim().toLowerCase();
  const always = new Set(query.alwaysIds ?? []);
  const only = query.ids ? new Set(query.ids) : null;
  rows = rows.filter((row) => (query.includeHidden || !row.keys.hidden)
    && (!only || only.has(row.id))
    && (!needle || row.keys.search.includes(needle))
    && (!query.tags || always.has(row.id) || row.keys.tags.some((tag) => query.tags!.includes(tag))));
  const total = rows.length;
  const cursor = decodeListCursor(query.after);
  if (cursor) {
    const edge = { keys: { sort: cursor.sort }, at: cursor.at, id: cursor.id } as Row;
    rows = rows.filter((row) => order(row, edge) > 0);
  } else if (query.offset) rows = rows.slice(Math.max(0, Math.floor(query.offset)));
  if (query.count && query.countOnly) return { documents: [], next: null, total };
  const limit = listPageSize(query.limit);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    documents: page.map((row) => projectListedDocument(row.document, query)),
    next: rows.length > limit && last ? encodeListCursor({ sort: last.keys.sort!, at: last.at, id: last.id }) : null,
    ...(query.count ? { total } : {})
  };
}

/**
 * What a project card leaves out (`view=card`), measured on dev as about six sevenths of a project document:
 * `measurement` where it is a second copy of `measurement_project` (the page puts it back from that copy), and inside
 * the order's raw record its own nested copies of the measurement and the histories no list reads. The project window
 * reads the whole record when it opens.
 *
 * Also left out, measured on dev's demo organization (a 25-card page was 1.07 MB with them): the parts of the order's
 * manifest that only a report reads (`language_snapshot` alone is 26 KB an order), whether the raw record holds the
 * manifest flat or under `manifest`, and the parts of `work_projection` no list reads (the whole plan records and the
 * active nodes; lists read `instances`, `active_instances` and `lifecycle`).
 */
export const PROJECT_CARD_RAW_OMITTED = ["measurement", "measurement_project", "work_history", "email_events", "email_state", "qa_history", "qa_threads"];
export const PROJECT_CARD_MANIFEST_OMITTED = ["language_snapshot", "report_dictionary", "terminology", "catalog_versions", "pdf_sync", "audit", "editor_presence", "qa_thread_drafts"];
export const PROJECT_CARD_PROJECTION_OMITTED = ["plans", "active_phases", "active_stages", "primary_phase", "primary_stage"];
export const PROJECT_CARD_OMITTED = {
  omitSame: [["measurement", "measurement_project"]] as Array<[string, string]>,
  omitPaths: [
    ...["measurement", "measurement_project"].flatMap((holder) => [
      ...[...PROJECT_CARD_MANIFEST_OMITTED, ...PROJECT_CARD_RAW_OMITTED.slice(2)].map((field) => ["data", holder, "raw", "manifest", field]),
      ...[...PROJECT_CARD_RAW_OMITTED, ...PROJECT_CARD_MANIFEST_OMITTED].map((field) => ["data", holder, "raw", field])
    ]),
    ...PROJECT_CARD_PROJECTION_OMITTED.map((field) => ["data", "work_projection", field])
  ]
};
