// A FirstMeasure report as events on the platform projects that link it (work/events.ts), for scopes, organization
// rules and the Feed: linking a report to a project publishes `measurement.report.ordered`, and a linked report that
// is delivered publishes `measurement.report.completed`. Nothing here knows which scope or rule listens.
import { listDocuments, type JsonObject } from "../platform/storage.js";

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const clean = (value: unknown) => String(value ?? "").trim();

/** The report a platform project links, as every reader of the link resolves it. */
export function linkedReportId(project: JsonObject) {
  const measurement = obj(project.measurement_project || project.measurement), raw = obj(measurement.raw);
  return clean(measurement.id || measurement.project_id || raw.id || raw.project_id || project.measurement_project_id || project.folder);
}

/**
 * Whether a project may show its linked report as received (FM-383). A report is saved completed before its delivery
 * decides whether to hold it for its release window, so completed alone is not enough: until the delivery step has run
 * (`submission_status` "submitting") and while the report is held, the project shows it exactly as on order, and
 * nothing that runs on delivery (the completed event, the satellite photo, the measurements) may run yet.
 */
export function reportDeliveredToProject(report: JsonObject | null | undefined) {
  const manifest = obj(report), hold = obj(manifest.delivery_release_hold || obj(manifest.delivery).release_hold);
  if (clean(manifest.status).toLowerCase() !== "completed") return false;
  if (clean(manifest.submission_status).toLowerCase() === "submitting") return false;
  return clean(manifest.delivery_hold_status || hold.status).toLowerCase() !== "holding";
}

/** The linked report's stored record, so a hold the project's copy has not seen yet still counts. */
async function linkedReportDelivered(reportId: string, linked: JsonObject) {
  const { readManifest } = await import("./storage.js");
  const stored = await readManifest(reportId).catch(() => null);
  return reportDeliveredToProject(stored ?? { ...obj(linked.raw), status: linked.status || obj(linked.raw).status });
}

async function emit(orgId: string, projectId: string, project: JsonObject, type: string, reportId: string, payload: JsonObject, actorUserId = "") {
  const { emitWorkEvent } = await import("../work/engine.js");
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: clean(project.branch_id) || "default",
    project_id: projectId,
    type,
    // Once per project and report: a resave or a retry publishes nothing new.
    idempotency_key: `${type}:${projectId}:${reportId}`,
    payload: { report_id: reportId, ...payload },
    ...(actorUserId ? { context: { actor_user_id: actorUserId } } : {})
  });
}

async function publishLinkedReportDataset(reportId: string, projectId: string) {
  try {
    const { readManifest } = await import("./storage.js");
    const { publishCompletedFirstMeasureDataset } = await import("../platform/publication/firstmeasure-datasets.js");
    await publishCompletedFirstMeasureDataset(await readManifest(reportId), projectId);
  } catch (error) {
    console.warn("Publishing a linked report's measurements failed", projectId, error instanceof Error ? error.message : error);
  }
}

/** A completed report's top-down image becomes a photo in each linked project's library (projects/satellite-media.ts). */
async function saveReportSatellite(orgId: string, projectIds: string[]) {
  const { saveSatelliteMediaForReport } = await import("../projects/satellite-media.js");
  await saveSatelliteMediaForReport(orgId, projectIds);
}

/**
 * A project write that links a report the project did not link before: the report was ordered for it. A report that
 * is already delivered when it is linked (an instant report) has also been received; a held one is received on release.
 */
export async function publishProjectReportLink(orgId: string, projectId: string, before: JsonObject, after: JsonObject, actorUserId = "") {
  const reportId = linkedReportId(after);
  if (!orgId || !projectId || !reportId || reportId === linkedReportId(before)) return;
  try {
    const report = obj(after.measurement_project || after.measurement);
    const status = clean(report.status || obj(report.raw).status).toLowerCase();
    await emit(orgId, projectId, after, "measurement.report.ordered", reportId, { report_status: status }, actorUserId);
    if (status !== "completed" || !await linkedReportDelivered(reportId, report)) return;
    // Delivery published the report's measurements to the projects that linked it then; this one links it only now
    // (an instant report), so its measurements are published here, before anything listening to the event reads them.
    await publishLinkedReportDataset(reportId, projectId);
    await emit(orgId, projectId, after, "measurement.report.completed", reportId, {}, actorUserId);
    await saveReportSatellite(orgId, [projectId]);
  } catch (error) {
    // The project is saved; a failed publication must not undo it.
    console.warn("Publishing measurement.report.ordered failed", projectId, error);
  }
}

/**
 * A report that has just been delivered (sent, or released from its hold) publishes `measurement.report.completed` on
 * every project of its organization that links it.
 */
export async function publishReportCompleted(previous: JsonObject | null, current: JsonObject) {
  if (!reportDeliveredToProject(current) || reportDeliveredToProject(previous)) return;
  const orgId = clean(obj(current.organization_ref).id), reportId = clean(current.id);
  if (!orgId || !reportId) return;
  try {
    // Full scan of the organization's projects, once per completed report (docs/optimization-backlog.md).
    const linked = (await listDocuments(orgId, "projects")).filter((document) => linkedReportId(obj(document.data)) === reportId);
    for (const project of linked) {
      await emit(orgId, clean(project.id), obj(project.data), "measurement.report.completed", reportId, {});
    }
    await saveReportSatellite(orgId, linked.map((project) => clean(project.id)));
  } catch (error) {
    // The report transition is committed; a failed publication must not reverse it.
    console.warn("Publishing measurement.report.completed failed", reportId, error);
  }
}
