/**
 * What a new measurement report is made with (Settings › Reports): the branch's `report_settings` and the roof pitch
 * notation in `report_preferences`. The page (`libraries/apps/settings/reports.js`) and the assistant's
 * `reports.settings.*` (publication.ts) work from the same defaults; keep the two lists the same.
 */
import { isAppFlagEnabled } from "../app_flags.js";
import { badRequest, conflict, forbidden } from "../errors.js";
import { readDocument, upsertDocument, type JsonObject } from "../storage.js";

export const REPORT_GENERAL = { nfva_ratio: 300, exterior_dimension_context: true, report_orientation: "portrait", exterior_report_orientation: "landscape" } as const;
/** What a customer's report shows unless it was turned off, and what it shows only once turned on. */
export const REPORT_SHOWN = ["cover_show_customer", "cover_show_squares", "cover_show_waste", "cover_show_breakdown", "cover_show_pitch", "cover_show_facets",
  "page_top_view", "page_3d", "page_pitch", "page_area", "page_layers", "page_summary", "page_materials", "page_ventilation", "page_notes", "ext_page_summary"] as const;
export const REPORT_HIDDEN = ["page_gutters", "ext_page_elevations", "ext_page_dimensions", "ext_page_openings", "ext_page_quantities", "ext_page_allowances", "ext_page_notes"] as const;

export type ReportSettings = {
  roof_reports: "portrait" | "landscape"; full_exterior_reports: "portrait" | "landscape"; dimension_context: boolean;
  /** null: the usual one for the company's units (degrees for metric, 6/12 otherwise). */
  roof_pitch: "rise_12" | "degrees" | null;
  shown: Record<string, boolean>;
};
export type ReportSettingsChange = { [Key in keyof ReportSettings]?: ReportSettings[Key] };

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const page = (value: unknown, usual: "portrait" | "landscape") => value === "portrait" || value === "landscape" ? value : usual;

function stored(branch: JsonObject) {
  const saved = object(branch.report_settings), split = !!(saved.general || saved.customer);
  // Before the two parts were told apart, the customer's choices were kept flat.
  const general = split ? object(saved.general) : { nfva_ratio: saved.nfva_ratio }, customer = split ? object(saved.customer) : saved;
  const ratio = Math.trunc(Number(general.nfva_ratio));
  return {
    general: {
      nfva_ratio: Number.isFinite(ratio) && ratio > 0 ? Math.min(1000, ratio) : REPORT_GENERAL.nfva_ratio,
      exterior_dimension_context: general.exterior_dimension_context !== false,
      report_orientation: page(general.report_orientation, REPORT_GENERAL.report_orientation),
      exterior_report_orientation: page(general.exterior_report_orientation, REPORT_GENERAL.exterior_report_orientation)
    },
    customer: Object.fromEntries([...REPORT_SHOWN.map((key) => [key, true] as const), ...REPORT_HIDDEN.map((key) => [key, false] as const)]
      .map(([key, usual]) => [key, key in customer ? !!customer[key] : usual])) as Record<string, boolean>
  };
}

function settingsOf(branch: JsonObject): ReportSettings {
  const { general, customer } = stored(branch);
  const pitch = [object(branch.report_preferences).pitch_notation, object(branch.localization).pitch_notation].find((one) => one === "degrees" || one === "rise_12");
  return {
    roof_reports: general.report_orientation, full_exterior_reports: general.exterior_report_orientation, dimension_context: general.exterior_dimension_context,
    roof_pitch: (pitch as ReportSettings["roof_pitch"]) ?? null, shown: customer
  };
}

export async function readReportSettings(orgId: string, branchId: string) {
  return settingsOf(object((await readDocument(orgId, "branch", branchId)).data));
}

/** Changes only what is given. A report already ordered keeps what it was made with. */
export async function saveReportSettings(orgId: string, branchId: string, change: ReportSettingsChange) {
  const document = await readDocument(orgId, "branch", branchId), branch = object(document.data), { general, customer } = stored(branch);
  const unknown = Object.keys(change.shown || {}).filter((key) => !(key in customer));
  if (unknown.length) throw badRequest("report_part_unknown", `A report has no part called ${unknown.join(", ")}.`);
  const next: JsonObject = { ...branch, report_settings: {
    general: {
      ...general, report_orientation: change.roof_reports ?? general.report_orientation, exterior_report_orientation: change.full_exterior_reports ?? general.exterior_report_orientation,
      exterior_dimension_context: change.dimension_context ?? general.exterior_dimension_context
    },
    customer: { ...customer, ...change.shown }
  } };
  if (change.roof_pitch) {
    if (!(await isAppFlagEnabled(orgId, "firstmeasure", "report_localization"))) throw forbidden("report_localization_disabled", "Choosing how roof pitch is written is not on for this company.");
    next.report_preferences = { ...object(branch.report_preferences), pitch_notation: change.roof_pitch };
    const { pitch_notation: _old, ...localization } = object(branch.localization);
    if (branch.localization) next.localization = localization;
  }
  try { await upsertDocument(orgId, "branch", { id: branchId, data: next, metadata: { source: "company_report_settings" }, expected_revision: Number(document.revision) || undefined }, { replace: true }); }
  catch (error) { if ((error as { statusCode?: number }).statusCode === 409) throw conflict("report_settings_changed", "The company's settings were changed meanwhile. Read them again."); throw error; }
  return settingsOf(next);
}
