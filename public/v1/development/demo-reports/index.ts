/**
 * Demo measurement reports for "Fully set up" demo organizations. Development only; never imported by production boot.
 *
 * The corpus is a set of sanitized FirstMeasure reports from one city kept in dev's FirstMeasure store (built once by
 * `build-corpus.ts`): each is an internal FirstMeasure project with no organization, marked `demo_report_corpus`, that
 * carries the property, its drawn model, imagery and saved editor state, and nothing about who ordered it. Nothing in
 * the repository names an address.
 *
 * `attachDemoReport` gives a demo project its own completed order, the way a real one appears: a FirstMeasure project
 * owned by the demo organization, linked from the platform project (`measurement_project`), its measurements published
 * as the project's dataset (measurement dictionary keys, so materials and proposals read them) and its top-down image
 * saved as a photo. Its PDFs are rendered by the worker under the demo organization's own branding, naming no customer;
 * until that render lands the corpus copies (FirstMeasure's own default branding) stand in.
 */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { env } from "../../src/config/env.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { readDocument, upsertDocument, type JsonObject } from "../../platform/storage.js";
import { DEMO_REPORT_FILES, DEMO_REPORT_PDFS } from "./sanitize.js";

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const text = (value: unknown) => String(value ?? "").trim();

export const DEMO_CORPUS_MARK = "demo_report_corpus";
export const DEMO_REPORT_MARK = "demo_report";

export type DemoReportAddress = {
  key: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  lat: number;
  lng: number;
  squares: number | null;
  pitch: string | null;
  eaves_lf: number | null;
  rakes_lf: number | null;
  /** Gutter run measured on the report, in feet; null when the report did not measure gutters. */
  has_gutters_lf: number | null;
  /** No corpus report measured walls; always null. */
  has_siding_sqft: number | null;
  /** The report's own waste percent (its "Squares with waste"); null when the report does not print one. */
  waste_percent: number | null;
  complexity: number | null;
  facets: number | null;
  structures: number;
};
type CorpusEntry = DemoReportAddress & { corpusId: string };

export type AttachDemoReportOptions = {
  /** When the report was delivered (the inspection). Defaults to now. */
  completedAt?: string;
  /** When it was ordered. Defaults to an hour before completedAt. */
  orderedAt?: string;
  /** Who ordered it (a sales rep); defaults to the caller. */
  orderedBy?: { id?: string; email?: string; name?: string };
  /** Re-render the PDFs under the organization's branding on the worker (default true). */
  render?: boolean;
  /** Publish `measurement.report.ordered/completed` work events (default false: the history writes dated activity). */
  events?: boolean;
  /** Copy the report again even when the project already links it (repair: its dates and files). */
  relink?: boolean;
};

function requireDevelopment() {
  if (env.isProduction || env.dataEnvironment !== "development") throw new Error("Demo reports exist only in development.");
}

let cached: { at: number; entries: CorpusEntry[] } | null = null;

async function corpusManifests(): Promise<Obj[]> {
  const { isFirstMeasurePostgresEnabled, queryPostgres } = await import("../../src/database/postgres.js");
  if (isFirstMeasurePostgresEnabled()) {
    const { rows } = await queryPostgres<{ manifest_json: Obj }>(`SELECT manifest_json FROM projects WHERE manifest_json ? '${DEMO_CORPUS_MARK}' AND status='completed'`);
    return rows.map((row) => obj(row.manifest_json));
  }
  const { listProjectManifests } = await import("../../firstmeasure/storage.js");
  return (await listProjectManifests()).map(obj).filter((m) => DEMO_CORPUS_MARK in m && m.status === "completed");
}

function entryOf(manifest: Obj): CorpusEntry | null {
  const mark = obj(manifest[DEMO_CORPUS_MARK]), key = text(mark.key);
  const lat = Number(manifest.lat), lng = Number(manifest.lng);
  if (!key || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const components = obj(manifest.components);
  const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    key, corpusId: text(manifest.id), address: text(manifest.address),
    city: text(components.city), state: text(components.state_short || components.state), zip: text(components.zip),
    lat, lng,
    squares: num(mark.squares), pitch: text(mark.pitch) || null, eaves_lf: num(mark.eaves_lf), rakes_lf: num(mark.rakes_lf),
    has_gutters_lf: num(mark.gutters_lf), has_siding_sqft: null, waste_percent: null,
    complexity: num(Number(manifest.complexity)), facets: num(mark.facets), structures: num(mark.structures) ?? 1
  };
}

async function corpus() {
  if (cached && Date.now() - cached.at < 60_000) return cached.entries;
  const entries = (await corpusManifests()).map(entryOf).filter((entry): entry is CorpusEntry => !!entry)
    .sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
  // Each report's own waste, read from its saved state the way the materials read it.
  const { readPdfState } = await import("../../firstmeasure/storage.js");
  const { reportWastePercent } = await import("../../platform/publication/firstmeasure-datasets.js");
  await Promise.all(entries.map(async (entry) => { entry.waste_percent = reportWastePercent(await readPdfState(entry.corpusId).catch(() => null)); }));
  cached = { at: Date.now(), entries };
  return entries;
}

/** Every corpus address, in a fixed order (by key). The same on every call until the corpus is rebuilt. */
export async function demoReportAddresses(): Promise<DemoReportAddress[]> {
  requireDevelopment();
  return (await corpus()).map(({ corpusId: _corpusId, ...entry }) => entry);
}

/** Corpus project ids: all, or the one with this key. */
export async function demoCorpusIds(key?: string) {
  requireDevelopment();
  return (await corpus()).filter((entry) => !key || entry.key === key).map((entry) => entry.corpusId);
}

const shortHash =(value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);

function assetBaseUrl() {
  const configured = text(process.env.FIRSTMEASURE_PDF_RUNTIME_BASE_URL);
  if (configured) return configured.replace(/\/+$/, "");
  const host = text(process.env.V1_HOST);
  return `http://${host && host !== "0.0.0.0" && host !== "::" ? host : "127.0.0.1"}:${Number.parseInt(String(process.env.V1_PORT ?? "3111"), 10) || 3111}/v1/firstmeasure/pdf-runtime`;
}

/** Both PDFs under the report's organization (its logo, colours and report settings), with no branding overrides. */
const RENDER_OUTPUTS = [
  { slot: "main", mode: "full", outputFileName: "Report.pdf", applyBrandingToFull: true, clearBrandingOverrides: true, persist: true, updateStatus: false },
  { slot: "summary", mode: "summary", outputFileName: "Summary.pdf", clearBrandingOverrides: true, persist: true, updateStatus: false }
];

/** Queue the worker's PDF render (`pdf.sync`, firstmeasure/api.ts) of a report from its saved state. */
export async function queueDemoReportRender(reportId: string, options: { date?: string } = {}) {
  const storage = await import("../../firstmeasure/storage.js");
  const { PDF_RENDER_RECIPE_VERSION } = await import("../../firstmeasure/api.js");
  const { enqueueFirstMeasureJob } = await import("../../firstmeasure/job_queue.js");
  const state = obj(await storage.readPdfState(reportId));
  const revision = `demo-${shortHash(`${reportId}:${Date.now()}`)}`;
  // The report is dated the day it was delivered, as the editor dates a render (pdf.js pdfRenderDateLabel).
  const date = new Date(options.date || Date.now());
  const snapshot = { ...state, pdfSyncRevision: revision, pdfRenderDateLabel: date.toLocaleDateString("en-US", { timeZone: "America/New_York" }), savedAt: date.toISOString(), pdfGeneratedAt: date.toISOString() };
  const jobId = shortHash(`pdf.sync:${reportId}:${revision}`) + "demo0000";
  await storage.patchManifest(reportId, { pdf_sync: { latest_revision: revision, latest_job_id: jobId, status: "queued", requested_at: new Date().toISOString(), completed_at: null, failed_at: null, error: null } });
  await enqueueFirstMeasureJob("pdf.sync", { project_id: reportId, revision, snapshot, outputs: RENDER_OUTPUTS, pdf_render_recipe_version: PDF_RENDER_RECIPE_VERSION, asset_base_url: assetBaseUrl() }, { id: jobId, priority: 0, maxAttempts: 3 });
  return jobId;
}

const artifactUrl = (reportId: string, name: string) => `/v1/firstmeasure/projects/${encodeURIComponent(reportId)}/artifacts/${encodeURIComponent(name)}`;

/**
 * Give a demo organization's project the corpus report `key` as a completed FirstMeasure order. Safe to run again:
 * a project that already links that report is left as it is.
 */
export async function attachDemoReport(ctx: PlatformAuthContext, projectId: string, key: string, options: AttachDemoReportOptions = {}) {
  requireDevelopment();
  const orgId = text(ctx.orgId);
  const entry = (await corpus()).find((item) => item.key === key);
  if (!entry) throw new Error(`No demo report '${key}'.`);
  const project = await readDocument(orgId, "projects", projectId);
  const data = obj(project.data);
  const linked = obj(data.measurement_project || data.measurement);
  if (!options.relink && text(obj(obj(obj(linked.raw).manifest)[DEMO_REPORT_MARK]).key) === key) {
    return { reportId: text(linked.id), key, created: false };
  }

  const storage = await import("../../firstmeasure/storage.js");
  const source = obj(await storage.readManifest(entry.corpusId));
  const completedAt = new Date(options.completedAt || Date.now()).toISOString();
  const orderedAt = new Date(options.orderedAt || Date.parse(completedAt) - 60 * 60 * 1000).toISOString();
  const orderedBy = { id: text(options.orderedBy?.id || ctx.userId), email: text(options.orderedBy?.email || ctx.identity?.email), name: text(options.orderedBy?.name) };
  const reportId = `${shortHash(`demo-report:${orgId}:${projectId}:${key}`)}${"0".repeat(8)}`;

  // The order's files go through this process's FirstMeasure storage folder. Check it before the project names the
  // order: a root-owned folder under a service running as firstmeasure (dev legacy and worker, 2026-12-04) left 324
  // demo projects linking orders that were never created.
  try {
    await storage.ensureFirstMeasureStorage();
    await mkdir(storage.projectDir(reportId), { recursive: true });
  } catch (error) {
    throw Object.assign(new Error(`FirstMeasure storage is not writable by this process (${(error as Error).message}); no report was attached.`), { code: "firstmeasure_storage_unwritable", cause: error });
  }

  // A project never keeps a link to an order that was not made: if anything below fails, the project's earlier link
  // (or none) is put back and the error goes to the caller, whose repair copies the report again.
  let linkedFirst = false;
  let created = true;
  let saved!: Awaited<ReturnType<typeof upsertDocument>>;
  let before: Obj = {};
  let manifest!: Awaited<ReturnType<typeof storage.readManifest>>;
  try {
    // Link first: an open portal mirrors any FirstMeasure order no platform project links (portal/scripts/core.js,
    // existingPlatformProjectsByMeasurementKey) into a new project, so the project names the order before the order
    // exists. The full link below replaces this one once the files are copied.
    if (text(linked.id) !== reportId) {
      linkedFirst = true;
      const current = await readDocument(orgId, "projects", projectId);
      await upsertDocument(orgId, "projects", {
        id: projectId, expected_revision: Number(current.revision),
        data: { measurement_project_id: reportId, measurement_project: { id: reportId, project_id: reportId, folder: reportId, status: "processing" } }
      }, { mustExist: true });
    }

    // The order: the corpus property under this organization, ordered by its own person. The same id on a retry.
    try {
      await storage.createProject({
        id: reportId, address: entry.address, project_type: text(source.project_type) || "residential",
        lat: entry.lat, lng: entry.lng, pins: Array.isArray(source.pins) ? source.pins : [], components: obj(source.components),
        radius_meters: source.radius_meters, complexity: source.complexity, include_gutter_measurements: source.include_gutter_measurements === true,
        organization_ref: { id: orgId }, owner_ref: orderedBy, issuer: { name: orderedBy.name, email: orderedBy.email },
        status: "development_copying", report_mode: "full", report_release_hold_enabled: false
      });
    } catch (error) {
      if ((error as { code?: string }).code !== "project_already_exists") throw error;
      created = false;
    }
    const names = new Set((await storage.listProjectFiles(entry.corpusId)).filter((file) => file.size > 0).map((file) => file.name));
    for (const name of [...DEMO_REPORT_FILES, ...DEMO_REPORT_PDFS]) {
      if (!names.has(name)) continue;
      let content = (await storage.readArtifact(entry.corpusId, name)).content as Buffer;
      if (name === "pdf_state.json") content = Buffer.from(JSON.stringify({ ...JSON.parse(content.toString("utf8")), folderId: reportId }));
      await storage.saveArtifact(reportId, name, content);
    }
    const current = await storage.readManifest(reportId);
    const timestamps = { ...obj(current.timestamps), created_at: orderedAt, queued_at: orderedAt, started_at: orderedAt, uploaded_at: completedAt, completed_at: completedAt, updated_at: completedAt };
    // saveManifest publishes nothing: the project link below decides what is published and when.
    await storage.saveManifest(reportId, {
      ...current, status: "completed", submission_status: "submitted", delivery_hold_status: "released",
      created_at: orderedAt, completed_at: completedAt, uploaded_at: completedAt, timestamps,
      solar_imagery_date: source.solar_imagery_date, solar_imagery_quality: source.solar_imagery_quality, height_map_quality: source.height_map_quality,
      development_report: true, [DEMO_REPORT_MARK]: { key, corpus_version: obj(source[DEMO_CORPUS_MARK]).version ?? 1 },
      report_release_hold_enabled: false
    });
    if (options.render !== false) await queueDemoReportRender(reportId, { date: completedAt }).catch((error) => console.warn("Queueing a demo report render failed", reportId, error));

    // The project's side of a completed order, as the project window writes it (portal/scripts/core.js
    // platformProjectFromFirstMeasure): the link, the files, and the report's manifest as raw.
    manifest = await storage.readManifest(reportId);
    const urls = { report_url: artifactUrl(reportId, "Report.pdf"), pdf_url: artifactUrl(reportId, "Report.pdf"), summary_url: artifactUrl(reportId, "Summary.pdf"), xml_url: artifactUrl(reportId, "model_data.xml") };
    const measurement = {
      id: reportId, project_id: reportId, folder: reportId, status: "completed", report_mode: "full",
      include_gutters: manifest.include_gutter_measurements === true, include_instant: false, include_weather_report: false,
      submitted_at: orderedAt, created_at: orderedAt, completed_at: completedAt, ...urls,
      raw: { id: reportId, folder: reportId, status: "completed", report_mode: "full", completed_at: completedAt, ...urls, manifest }
    };
    // Read again: the project may have moved on while the files were copied (its scope starting, another writer).
    const latest = await readDocument(orgId, "projects", projectId);
    before = obj(latest.data);
    saved = await upsertDocument(orgId, "projects", {
      id: projectId, expected_revision: Number(latest.revision),
      data: { measurement_project_id: reportId, measurement_project: measurement, measurement, has_report: true, ...urls }
    }, { mustExist: true });
  } catch (error) {
    if (linkedFirst) await restoreDemoReportLink(orgId, projectId, reportId, linked).catch((restoreError) => console.warn("Restoring a demo project's report link failed", projectId, restoreError));
    throw error;
  }

  // What delivery does for a linked project: the measurements (dataset) and the top-down photo.
  const { publishCompletedFirstMeasureDataset } = await import("../../platform/publication/firstmeasure-datasets.js");
  await publishCompletedFirstMeasureDataset(manifest, projectId);
  if (options.events) {
    const { publishProjectReportLink } = await import("../../firstmeasure/project-events.js");
    await publishProjectReportLink(orgId, projectId, before as JsonObject, obj(saved.data) as JsonObject, text(ctx.userId));
  } else {
    const { saveSatelliteMediaForReport } = await import("../../projects/satellite-media.js");
    await saveSatelliteMediaForReport(orgId, [projectId]);
  }
  return { reportId, key, created };
}

/** Puts back the link a project had before `attachDemoReport` named `reportId`, if it still names it. */
async function restoreDemoReportLink(orgId: string, projectId: string, reportId: string, previous: Obj) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const current = await readDocument(orgId, "projects", projectId);
    const data = obj(current.data);
    if (text(obj(data.measurement_project).id) !== reportId) return;
    const hadLink = !!text(previous.id);
    try {
      await upsertDocument(orgId, "projects", {
        id: projectId, expected_revision: Number(current.revision),
        data: { measurement_project_id: hadLink ? text(previous.id) : null, measurement_project: hadLink ? previous : null }
      }, { mustExist: true });
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== "revision_conflict" || attempt >= 4) throw error;
    }
  }
}

const addressKey = (value: unknown) => text(value).toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Demo projects of this organization whose report link names an order that does not exist (a copy that failed before
 * links were put back on failure) get their corpus report copied again, dated from the project: ordered when the lead
 * arrived, delivered three hours later, by the project's rep. `projectIds` limits it to those projects and copies
 * them again even when their order exists (`relink`).
 */
export async function repairDemoReportLinks(ctx: PlatformAuthContext, options: { projectIds?: string[]; render?: boolean } = {}) {
  requireDevelopment();
  const orgId = text(ctx.orgId);
  const storage = await import("../../firstmeasure/storage.js");
  const { listDocuments } = await import("../../platform/storage.js");
  const byAddress = new Map((await corpus()).map((entry) => [addressKey(entry.address), entry.key]));
  const only = options.projectIds?.length ? new Set(options.projectIds) : null;
  const result = { checked: 0, repaired: 0, unlinked: 0, failed: 0, first_error: "" };
  for (const project of await listDocuments(orgId, "projects")) {
    const data = obj(project.data);
    const reportId = text(obj(data.measurement_project).id);
    if (!reportId || !data.demo_history || (only && !only.has(text(project.id)))) continue;
    result.checked++;
    if (!only && await storage.readManifest(reportId).then(() => true, () => false)) continue;
    const key = byAddress.get(addressKey(data.address));
    try {
      if (!key) {
        // Not a corpus address: there is no report to copy, so the project has no order.
        await restoreDemoReportLink(orgId, text(project.id), reportId, {});
        result.unlinked++;
        continue;
      }
      const leadAt = Date.parse(text(data.created_at || project.created_at)) || Date.now();
      const completedAt = new Date(Math.min(Date.now(), leadAt + 3 * 3_600_000)).toISOString();
      const repId = text(data.sales_rep_id || data.assigned_user_id);
      const rep = repId ? obj((await readDocument(orgId, "users", repId).catch(() => null))?.data) : {};
      await attachDemoReport(ctx, text(project.id), key, {
        completedAt, orderedAt: new Date(leadAt).toISOString(), relink: true, render: options.render,
        orderedBy: { id: repId, email: text(rep.email), name: text(rep.name || [rep.first_name, rep.last_name].filter(Boolean).join(" ")) }
      });
      result.repaired++;
    } catch (error) {
      result.failed++;
      if (!result.first_error) result.first_error = text((error as Error)?.message || error).slice(0, 300);
    }
  }
  return result;
}
