// Everything Templates › Workflows shows, in one read (docs/architecture/flows.md, "One editor"): document workflows,
// call scripts and staff workflows, each row with its kind. The list never needs to know that a staff workflow is kept
// as a flow, or that a published call script also has a compiled call flow under its id (left out here).
import type { PlatformAuthContext } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { canAccessDepartmentResource, hasResourcePermission, matchesDepartmentFilter } from "../../workforce/department-access.js";
import { libraryEntries } from "../../config-library/library.js";
import { DOCUMENT_WORKFLOW_KIND } from "../../config-library/kinds/document-shared.js";
import { listDocumentWorkflows } from "../storage.js";
import { withWorkflowIcons } from "./icon.js";

export type WorkflowLibraryKind = "document" | "call_script" | "staff";
export type WorkflowLibraryRow = { id: string; name: string; kind: WorkflowLibraryKind; status: string; tags: string[]; description: string; icon: string; current_version: number; updated_at: string; has_draft: boolean;
  /** Kept as a flow: a staff workflow, and a call script nobody has opened in Communications since scripts became workflows. */
  flow: boolean };

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

export async function workflowLibrary(auth: PlatformAuthContext, options: { archived?: boolean; departmentId?: string } = {}): Promise<WorkflowLibraryRow[]> {
  const mine = (row: JsonObject) => canAccessDepartmentResource(auth, row) && hasResourcePermission(auth, "view_projects", row) && matchesDepartmentFilter(auth, row, text(options.departmentId));
  const stored = async (purpose: "document" | "call_script") => {
    const rows = [...await listDocumentWorkflows(auth.orgId, { purpose }), ...(options.archived ? await listDocumentWorkflows(auth.orgId, { purpose, status: "archived" }) : [])].filter(mine);
    return (await withWorkflowIcons(auth.orgId, rows) as JsonObject[]).map((row): WorkflowLibraryRow => ({
      id: text(row.id), name: text(row.name), kind: purpose, status: text(row.status) || "active", tags: Array.isArray(row.tags) ? row.tags.map(text).filter(Boolean) : [], description: text(row.description),
      icon: purpose === "call_script" && text(row.icon_source) !== "workflow" ? "fa-headset" : text(row.icon), current_version: Number(row.current_version || 0), updated_at: text(row.updated_at),
      has_draft: Object.keys(object(row.draft)).length > 0, flow: false }));
  };
  const { listFlows } = await import("../../flows/service.js");
  const [documents, scripts, flows] = await Promise.all([stored("document"), stored("call_script"), listFlows(auth, { includeArchived: options.archived, kinds: ["workflow", "call"], compiled: false })]);
  const known = new Set(scripts.map((row) => row.id));
  return [...documents, ...scripts, ...flows.filter((flow) => flow.kind === "workflow" || !known.has(flow.id)).map((flow): WorkflowLibraryRow => ({
    id: flow.id, name: flow.name, kind: flow.kind === "call" ? "call_script" : "staff", status: flow.archived ? "archived" : flow.published_version ? "active" : "draft", tags: [], description: flow.description,
    icon: flow.icon || "fa-diagram-project", current_version: flow.published_version, updated_at: flow.updated_at, has_draft: flow.latest_version > flow.published_version, flow: true }))];
}

/**
 * The ready-made call scripts (config library `document_workflow` entries with purpose call_script) somebody may start one
 * from. Nothing is copied into an organization until it does.
 */
export function callScriptStarts(): Array<{ id: string; name: string; description: string; definition: JsonObject }> {
  return libraryEntries<JsonObject>(DOCUMENT_WORKFLOW_KIND)
    .filter((entry) => entry.data.purpose === "call_script" && entry.data.status !== "archived")
    .map((entry) => ({ id: entry.id, name: text(entry.data.name), description: text(entry.data.description), definition: object(entry.data.definition) }));
}
