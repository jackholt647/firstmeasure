/**
 * Demo report corpus: what a copied report keeps and what it loses. Development only.
 *
 * A demo organization shows real FirstMeasure reports (geometry, imagery, measurements) but never anything about the
 * people behind the original order: no homeowner, no ordering company or its branding, no staff, no emails, no notes.
 * Everything here is an allowlist: a field that is not named is not copied.
 */
type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};

/** Files a demo report carries. The source PDFs are never copied: they are re-rendered under the demo organization. */
export const DEMO_REPORT_FILES = ["model_data.xml", "pdf_state.json", "app_metadata.json", "google.png", "azure.png"] as const;
/** The PDFs a corpus entry or a demo report has once rendered here. */
export const DEMO_REPORT_PDFS = ["Report.pdf", "Summary.pdf"] as const;

/** Manifest fields kept from a source report: the property and how it was measured, nothing about who ordered it. */
const MANIFEST_FIELDS = [
  "address", "project_type", "lat", "lng", "pins", "radius_meters", "complexity", "include_gutter_measurements",
  "solar_imagery_date", "solar_imagery_quality", "solar_imagery_processed_date", "height_map_quality",
  "is_custom_pin", "structure_pin_mode", "report_property_country"
] as const;
const COMPONENT_FIELDS = ["street_number", "route", "city", "state", "state_short", "zip", "country"] as const;

export function sanitizedManifestInput(source: Obj) {
  const out: Obj = {};
  for (const key of MANIFEST_FIELDS) if (source[key] !== undefined) out[key] = source[key];
  const components = obj(source.components);
  out.components = Object.fromEntries(COMPONENT_FIELDS.filter((key) => typeof components[key] === "string").map((key) => [key, components[key]]));
  out.pins = Array.isArray(source.pins) ? source.pins.map((pin) => ({ lat: Number(obj(pin).lat), lng: Number(obj(pin).lng) })).filter((pin) => Number.isFinite(pin.lat) && Number.isFinite(pin.lng)) : [];
  return out;
}

/** Editor state keys that carry people or another company's branding. */
const PDF_STATE_DROP = ["brandingOverrides", "finalizeSources", "finalizeSourcesConfirmed", "finalizeChecklist", "pdfSyncRevision", "savedBy", "editor", "notes", "techNotes", "qa"];
const NO_ONE = { name: "", email: "", phone: "" };

export function sanitizedPdfState(state: Obj, folderId: string) {
  const out: Obj = { ...state };
  for (const key of PDF_STATE_DROP) delete out[key];
  out.folderId = folderId;
  const report = { ...obj(out.report) };
  // The cover's "prepared for" is the homeowner (pdf.js reads report.resident); a demo report names no one.
  report.resident = { ...NO_ONE };
  for (const key of ["issuer", "owner", "customer", "preparedFor", "prepared_for", "company", "organization", "branding"]) delete report[key];
  out.report = report;
  return out;
}

export function sanitizedAppMetadata(metadata: Obj) {
  const out: Obj = { ...metadata };
  for (const key of ["submission_sources", "geminiPrompt", "notes", "editor", "user"]) delete out[key];
  const pdfConfig = { ...obj(out.pdfConfig) };
  for (const key of ["brandingOverrides", "resident", "preparedFor", "prepared_for"]) delete pdfConfig[key];
  if (Object.keys(pdfConfig).length) out.pdfConfig = pdfConfig;
  return out;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?<![\d.])\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\d.])/;

/**
 * Refuses a copy that still mentions a person: any email or phone number, or any name the source manifest knew
 * (homeowner, orderer, staff). Data URLs (embedded imagery) are skipped; they are pixels.
 */
export function assertNoPersonalData(label: string, text: string, names: string[]) {
  const visible = text.replace(/data:[a-z/+-]+;base64,[A-Za-z0-9+/=]+/g, "");
  const email = visible.match(EMAIL);
  if (email) throw new Error(`${label} still carries an email address.`);
  const phone = visible.match(PHONE);
  if (phone) throw new Error(`${label} still carries a phone number.`);
  const lower = visible.toLowerCase();
  for (const name of names) if (name.length >= 4 && lower.includes(name.toLowerCase())) throw new Error(`${label} still carries a name from the source order.`);
}

/** Every person's name a source manifest mentions, so a copy can be checked for them. */
export function namesInManifest(source: Obj) {
  const names = new Set<string>();
  const walk = (value: unknown, key = "") => {
    if (Array.isArray(value)) { value.forEach((item) => walk(item, key)); return; }
    if (value && typeof value === "object") { for (const [k, v] of Object.entries(value)) walk(v, k); return; }
    if (typeof value !== "string") return;
    if (/(^|_)name$/i.test(key) || key === "name" || /_by$/.test(key)) {
      const text = value.trim();
      if (text && !EMAIL.test(text)) {
        names.add(text);
        for (const part of text.split(/\s+/)) if (part.length >= 5) names.add(part);
      }
    }
  };
  walk(source);
  return [...names].filter((name) => !/^(qa|tech|technician|manager|scheduled|system|default|null|none)$/i.test(name));
}

/** Summary numbers for the address list, read from the completed report's saved state. */
export function reportFigures(state: Obj) {
  const materials = obj(obj(state.report).materials);
  const squares = obj(materials.squares), linear = obj(materials.linear);
  let pitch = "", most = -1;
  for (const [key, value] of Object.entries(squares)) if (typeof value === "number" && value > most) { most = value; pitch = key; }
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
  return {
    squares: number(materials.totalSquares),
    pitch: pitch || null,
    eaves_lf: number(linear.eave),
    rakes_lf: number(linear.rake),
    facets: typeof state.manualTotalFacets === "number" ? state.manualTotalFacets : null,
    structures: Array.isArray(state.structures) ? Math.max(1, state.structures.length) : 1
  };
}
