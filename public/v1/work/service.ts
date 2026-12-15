import { matchesDepartmentFilter, hasResourcePermission } from "../workforce/department-access.js";
import { normalizeWorkPlanBindingKeys } from "./bindings.js";
import { compileSequences } from "./sequences.js";
import { createHash, randomUUID } from "node:crypto";

import { badRequest, notFound, conflict } from "../platform/errors.js";
import { listDocuments, readDocument, rememberListedDocuments, upsertDocument, withStorageReadSnapshot } from "../platform/storage.js";
import { updateProjectData } from "../platform/project_document_mutation.js";
import { listScopeTemplates } from "../scopes/storage.js";
import { normalizeAssignmentPolicy } from "../workforce/assignability.js";
import { resolveAssignableSubjects } from "../workforce/service.js";
import { readWorkConfiguration } from "./config.js";
import { boardFieldCatalog } from "./board-fields.js";
import { readFields } from "../custom_fields/records.js";
import { getValue } from "../custom_fields/contracts.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import {
  createDependencyRecord,
  createNodeRecord,
  createPlanRecord,
  getWorkDatabase,
  listDependenciesForNode,
  listDependenciesForNodes,
  listNodeRecords,
  listPlanRecords,
  nodeStatusCounts,
  readNodeRecord,
  readPlanRecord,
  replaceDependencyRecords,
  terminalNodeStatus,
  transitionTimestampPatch,
  updateNodeRecord,
  updatePlanRecord,
  type JsonObject
} from "./storage.js";
import { createWorkPlanSchema, workNodeStatusSchema, type WorkNodeDefinition, type WorkNodeStatus } from "./schemas.js";
import { emitWorkEvent, withDeferredWorkEvents, dispatchDeferredWorkEvents } from "./engine.js";
import { isIntakePlan, isNewLead, isScopePlan, opportunitySummary } from "./opportunities.js";

/** The column a sales board shows new leads in (docs/architecture/opportunities.md). */
export const NEW_LEADS_COLUMN_ID = "__new_leads";
import { isIntakeTemplate, isSalesTemplate, templateCategoryIds } from "../scopes/categories.js";
import { templateLook } from "../crm/map.js";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function stableId(prefix: string, value: string) {
  return `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, 24)}`;
}

function eventNameForStatus(status: string) {
  if (status === "active") return "work.node.started";
  return `work.node.${status}`;
}

function defaultCompletionMode(definition: WorkNodeDefinition) {
  const children = asArray(definition.children);
  if (cleanText(definition.completion_mode)) return cleanText(definition.completion_mode);
  return children.length ? "all_children" : "manual";
}

function dueAtForDefinition(definition: WorkNodeDefinition, start = Date.now()) {
  if (!Number.isFinite(Number(definition.due_offset_minutes))) return "";
  return new Date(start + Number(definition.due_offset_minutes) * 60_000).toISOString();
}

export function validateDefinitionIds(rootNodes: WorkNodeDefinition[]) {
  const ids = new Set<string>();
  const visit = (node: WorkNodeDefinition) => {
    if (ids.has(node.id)) throw badRequest("duplicate_work_node_id", `Work node template id '${node.id}' is duplicated.`);
    ids.add(node.id);
    asArray(node.children).forEach((child) => visit(child as WorkNodeDefinition));
  };
  rootNodes.forEach(visit);
  const checkDependencies = (node: WorkNodeDefinition) => {
    for (const dependency of asArray(node.depends_on).map(cleanText)) {
      if (!ids.has(dependency)) throw badRequest("unknown_work_dependency", `Work node '${node.id}' depends on unknown node '${dependency}'.`);
      if (dependency === node.id) throw badRequest("self_work_dependency", `Work node '${node.id}' cannot depend on itself.`);
    }
    asArray(node.children).forEach((child) => checkDependencies(child as WorkNodeDefinition));
  };
  rootNodes.forEach(checkDependencies);
}

async function validateWorkNodeAssignment(orgId: string, branchId: string, nodeValue: JsonObject) {
  const metadata = asObject(nodeValue.metadata);
  const hasPolicy = Object.prototype.hasOwnProperty.call(nodeValue, "assignment_policy")
    || Object.prototype.hasOwnProperty.call(metadata, "assignment_policy");
  if (!hasPolicy) return;
  const policy = normalizeAssignmentPolicy(nodeValue.assignment_policy ?? metadata.assignment_policy);
  const assignedUserIds = asArray(nodeValue.assigned_user_ids).map(cleanText).filter(Boolean);
  const assignedRoleIds = asArray(nodeValue.assigned_role_ids).map(cleanText).filter(Boolean);
  const assignedGroupIds = asArray(nodeValue.assigned_resource_group_ids).map(cleanText).filter(Boolean);
  if (!assignedUserIds.length && !assignedRoleIds.length && !assignedGroupIds.length) {
    if (!policy.allow_unassigned) {
      throw badRequest("work_assignment_required", "This work item requires an assignment.", { policy });
    }
    return;
  }

  const resolved = await resolveAssignableSubjects(orgId, branchId || "default", policy);
  const allowed = new Set(resolved.subjects.map((subject) => `${cleanText(subject.subject_type)}:${cleanText(subject.id)}`));
  const rejected = [
    ...assignedUserIds.map((id) => `organization_user:${id}`),
    ...assignedGroupIds.map((id) => `resource_group:${id}`)
  ].filter((key) => !allowed.has(key));

  const broadRoleRules = policy.rules.filter((rule) => (
    (!rule.subject_types.length || rule.subject_types.includes("organization_user"))
    && !rule.subject_ids.length
    && !rule.assignment_tag_ids.length
    && !rule.capability_scope_ids.length
    && !rule.group_kind_ids.length
    && !rule.kind_ids.length
  ));
  rejected.push(...assignedRoleIds
    .filter((roleId) => !broadRoleRules.some((rule) => !rule.role_ids.length || rule.role_ids.includes(roleId)))
    .map((roleId) => `organization_user_role:${roleId}`));

  if (rejected.length) {
    throw badRequest("work_assignment_not_allowed", "One or more work-item assignees do not satisfy this assignment policy.", {
      rejected,
      policy
    });
  }
}

export async function createWorkPlan(inputValue: JsonObject) {
  const parsed = createWorkPlanSchema.parse(inputValue);
  // Stored plans hold only what the engine runs: sequences are expanded to
  // timers and bindings, and binding keys use one spelling per event.
  const input = normalizeWorkPlanBindingKeys({ ...parsed, root_nodes: compileSequences(parsed.root_nodes) }) as typeof parsed;
  validateDefinitionIds(input.root_nodes);
  const orgId = cleanText(inputValue.organization_id);
  if (!orgId) throw badRequest("missing_organization_id", "An organization id is required.");
  const validateDefinitions = async (nodes: WorkNodeDefinition[]) => {
    for (const definition of nodes) {
      await validateWorkNodeAssignment(orgId, cleanText(input.branch_id || "default"), definition as JsonObject);
      await validateDefinitions(asArray(definition.children) as WorkNodeDefinition[]);
    }
  };
  await validateDefinitions(input.root_nodes);
  const planId = cleanText(input.id) || stableId("work_plan", `${orgId}:${cleanText(input.source_key) || randomUUID()}`);
  const db = getWorkDatabase();
  const nodeIds = new Map<string, string>();
  const definitions: WorkNodeDefinition[] = [];
  const createdPlan = await db.transaction(async () => {
    const createdPlan = (await createPlanRecord({ ...input, id: planId, organization_id: orgId, status: "pending" }));
    if (!createdPlan.plan) throw new Error("Work plan storage did not return the created plan.");
    if (createdPlan.created) {
      const insert = async (definition: WorkNodeDefinition, parentId: string | null, depth: number, index: number, inheritedDepartments: unknown = input.department_ids) => {
        const nodeId = stableId("work_node", `${planId}:${definition.id}`);
        nodeIds.set(definition.id, nodeId);
        definitions.push(definition);
        (await createNodeRecord({
          id: nodeId,
          organization_id: orgId,
          branch_id: input.branch_id || "default",
          plan_id: planId,
          project_id: input.project_id,
          parent_id: parentId,
          template_node_id: definition.id,
          department_ids: definition.department_ids ?? inheritedDepartments ?? [],
          scope_piece_id: input.scope_piece_id,
          terminology_key: definition.terminology_key,
          title: definition.title,
          description: definition.description,
          sort_order: definition.sort_order ?? index,
          depth,
          status: "pending",
          completion_mode: defaultCompletionMode(definition),
          actionable: definition.actionable === true,
          show_in_todo_list: definition.show_in_todo_list ?? definition.actionable === true,
          priority: Number(definition.priority || 0),
          assigned_user_ids: definition.assigned_user_ids || [],
          assigned_role_ids: definition.assigned_role_ids || [],
          assigned_resource_group_ids: definition.assigned_resource_group_ids || [],
          automation_bindings: definition.automation_bindings || {},
          external_triggers: definition.external_triggers || [],
          due_at: dueAtForDefinition(definition),
          metadata: {
            ...(definition.metadata || {}),
            ...(Object.prototype.hasOwnProperty.call(definition, "assignment_policy")
              ? { assignment_policy:(definition as JsonObject).assignment_policy }
              : {}),
            // Declared timers ride on node metadata; the scheduler fires
            // `work.node.timer` when anchor + offset elapses.
            ...(Array.isArray((definition as JsonObject).timers) && ((definition as JsonObject).timers as unknown[]).length
              ? { timers: (definition as JsonObject).timers }
              : {})
          }
        }));
        for (const [childIndex, child] of asArray(definition.children).entries()) {(await insert(child as WorkNodeDefinition, nodeId, depth + 1, childIndex, definition.department_ids ?? inheritedDepartments));}
      };
      for (const [index, node] of input.root_nodes.entries()) {(await insert(node, null, 0, index));}
      for (const definition of definitions) {
        const nodeId = nodeIds.get(definition.id) || "";
        for (const dependencyTemplateId of asArray(definition.depends_on).map(cleanText)) {
          (await createDependencyRecord(nodeId, nodeIds.get(dependencyTemplateId) || ""));
        }
      }
      const rootId = input.root_nodes.length === 1 ? nodeIds.get(input.root_nodes[0].id) || "" : "";
      (await updatePlanRecord(orgId, planId, { root_node_id: rootId }));
    }
  
    return createdPlan;
  }, orgId);
  if (!createdPlan?.plan) throw new Error("Work plan storage did not return the created plan.");
  if (!createdPlan.created) return { plan: createdPlan.plan, tree: (await workPlanTree(orgId, cleanText(createdPlan.plan.id))), created: false };
  // A project that gets a scope is routed: its intake behavior is done.
  if (cleanText(input.project_id) && isScopePlan(createdPlan.plan)) await completeIntakePlans(orgId, cleanText(input.project_id), "routed");

  await emitWorkEvent({
    organization_id: orgId,
    branch_id: input.branch_id || "default",
    project_id: input.project_id,
    plan_id: planId,
    type: "work.plan.created",
    idempotency_key: `${planId}:created`,
    payload: { source_type: input.source_type, source_id: input.source_id }
  });
  if (input.start_immediately !== false) await startWorkPlan(orgId, planId);
  return { plan: (await readPlanRecord(orgId, planId)), tree: (await workPlanTree(orgId, planId)), created: true };
}

export async function startWorkPlan(orgId: string, planId: string) {
  const plan = (await readPlanRecord(orgId, planId));
  if (!plan) throw notFound("work_plan_not_found", "Work plan was not found.");
  if (cleanText(plan.status) === "pending") {
    const now = new Date().toISOString();
    (await updatePlanRecord(orgId, planId, { status: "active", started_at: now }));
    await emitWorkEvent({
      organization_id: orgId,
      branch_id: plan.branch_id,
      project_id: plan.project_id,
      plan_id: planId,
      type: "work.plan.started",
      idempotency_key: `${planId}:started`,
      payload: {}
    });
  }
  await recalculateWorkPlan(orgId, planId);
  return (await workPlanTree(orgId, planId));
}

async function dependenciesSatisfied(node: JsonObject, known?: Map<string, JsonObject[]>) {
  const dependencies = known ? (known.get(cleanText(node.id)) || []) : (await listDependenciesForNode(cleanText(node.id)));
  return dependencies.every((dependency) => {
    const condition = cleanText(dependency.condition || "completed");
    const status = cleanText(dependency.depends_on_status);
    if (condition === "started" || condition === "activated") return ["active", "completed", "skipped"].includes(status);
    return ["completed", "skipped"].includes(status);
  });
}

// A background work item (metadata.background) runs beside its parent without
// being part of the parent's work: a follow-up cadence on a stage. It starts
// when the parent is open, never counts toward the parent's roll-up and is
// closed when the parent finishes.
const backgroundNode = (node: JsonObject) => asObject(node.metadata).background === true;
const parentOpenFor = (node: JsonObject, parent: JsonObject | null | undefined) => !parent
  || cleanText(parent.status) === "active"
  || (backgroundNode(node) && cleanText(parent.status) === "ready");

function lastTransitionReason(node: JsonObject) {
  const history = asArray(asObject(node.metadata).history).map(asObject);
  return cleanText(history[history.length - 1]?.reason);
}

async function setNodeStatus(orgId: string, node: JsonObject, status: WorkNodeStatus, input: JsonObject = {}) {
  const current = cleanText(node.status);
  if (current === status) return node;
  const reopening = terminalNodeStatus(current) && status !== current;
  if (reopening && input.allow_reopen !== true) throw badRequest("work_node_terminal", "Completed, skipped, or canceled work cannot be reopened by a normal transition.");
  const now = new Date().toISOString();
  const history = asArray(asObject(node.metadata).history).map(asObject);
  const next = (await updateNodeRecord(orgId, cleanText(node.id), {
    status,
    ...(reopening ? { completed_at: "", skipped_at: "", canceled_at: "" } : {}),
    ...transitionTimestampPatch(status, now),
    metadata: {
      ...asObject(node.metadata),
      history: [...history, {
        from: current,
        to: status,
        reason: cleanText(input.reason),
        actor_user_id: cleanText(input.actor_user_id),
        at: now,
        payload: asObject(input.payload)
      }]
    }
  })) || node;
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: next.branch_id,
    project_id: next.project_id,
    plan_id: next.plan_id,
    node_id: next.id,
    type: eventNameForStatus(status),
    idempotency_key: `${next.id}:${status}:${cleanText(next[`${status === "active" ? "started" : status}_at`] || now)}`,
    payload: { from_status: current, to_status: status, reason: cleanText(input.reason), ...asObject(input.payload) },
    context: { actor_user_id: cleanText(input.actor_user_id), actor_email: cleanText(input.actor_email) }
  });
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: next.branch_id,
    project_id: next.project_id,
    plan_id: next.plan_id,
    node_id: next.id,
    type: "work.node.status_changed",
    idempotency_key: `${next.id}:status_changed:${current}:${status}:${now}`,
    payload: { from_status: current, to_status: status }
  });
  return next;
}

// After work is reopened, open work that now waits on it goes back to blocked.
async function blockOpenWorkBehindReopened(orgId: string, planId: string, exceptNodeId = "") {
  for (let pass = 0; pass < 100; pass += 1) {
    let changed = false;
    const nodes = (await listNodeRecords(orgId, { plan_id: planId }));
    const byId = new Map(nodes.map((entry) => [cleanText(entry.id), entry]));
    for (const entry of nodes) {
      const entryStatus = cleanText(entry.status);
      if (!['ready', 'active'].includes(entryStatus) || cleanText(entry.id) === exceptNodeId) continue;
      const parent = cleanText(entry.parent_id) ? byId.get(cleanText(entry.parent_id)) : null;
      if (parentOpenFor(entry, parent) && (await dependenciesSatisfied(entry))) continue;
      await setNodeStatus(orgId, entry, 'blocked', { reason:'dependency_reopened' });
      changed = true;
    }
    if (!changed) break;
  }
}

export async function transitionWorkNode(orgId: string, nodeId: string, statusValue: string, input: JsonObject = {}) {
  const result=await withDeferredWorkEvents(()=>getWorkDatabase().transaction(async()=>{
  const status = workNodeStatusSchema.parse(statusValue);
  const node = (await readNodeRecord(orgId, nodeId));
  if (!node) throw notFound("work_node_not_found", "Work node was not found.");
  if(input.expected_updated_at!==undefined&&input.expected_updated_at!==node.updated_at)throw conflict("work_node_changed","This work item changed. Reload it before updating.");
  const statusChanged = cleanText(node.status) !== status;
  const metadata = asObject(node.metadata);
  const typeTags = Array.isArray(metadata.type_tags) ? metadata.type_tags.map(cleanText) : [];
  const isFollowUp = cleanText(metadata.kind) === "follow_up" || typeTags.includes("follow_up");
  const reason = cleanText(input.reason);
  if (status === "completed" && isFollowUp && !cleanText(input.follow_up_outcome) && !reason.startsWith("external_event:")) {
    throw badRequest("follow_up_outcome_required", "Choose a follow-up outcome before completing this to-do.");
  }
  const reopening = terminalNodeStatus(node.status) && cleanText(node.status) !== status;
  if (reopening && input.allow_reopen === true) {
    const plan = (await readPlanRecord(orgId, cleanText(node.plan_id)));
    if (plan && cleanText(plan.status) === "completed") {
      (await updatePlanRecord(orgId, cleanText(plan.id), { status:"active", completed_at:"" }));
    }
  }
  const next = await setNodeStatus(orgId, node, status, input);
  if (reopening && input.allow_reopen === true) {
    let parentId = cleanText(next.parent_id);
    while (parentId) {
      const parent = (await readNodeRecord(orgId, parentId));
      if (!parent) break;
      if (cleanText(parent.status) === "completed" && lastTransitionReason(parent) === "child_rollup") {
        await setNodeStatus(orgId, parent, "active", { allow_reopen:true, reason:"undo_child_rollup" });
      }
      parentId = cleanText(parent.parent_id);
    }

    await blockOpenWorkBehindReopened(orgId, cleanText(next.plan_id), cleanText(next.id));
  }
  await recalculateWorkPlan(orgId, cleanText(next.plan_id));
  if (statusChanged) await releaseCaughtUpManualStage(orgId, cleanText(next.plan_id));
  return (await readNodeRecord(orgId, nodeId)) || next;
  }, orgId));
  await dispatchDeferredWorkEvents();
  return result;
}

/* A manually chosen board stage (setManualPlanStage) yields to the workflow
 * only once the workflow has reached or passed that stage. Automatic node
 * transitions — e.g. booking or completing a sales appointment checks off
 * "Contact lead" — used to clear the override unconditionally, dropping sold
 * projects back to "Appointment" (R3-EQ-6). A stage that is not part of this
 * plan's stage sequence (the canceled column, a column kept from an older
 * template) is only released by an explicit stage change. */
async function releaseCaughtUpManualStage(orgId: string, planId: string) {
  if (!planId) return;
  const plan = (await readPlanRecord(orgId, planId));
  if (!plan) return;
  const manual = manualPlanStageOverride(plan);
  const manualStageId = cleanText(manual.stage_id);
  if (!manualStageId) return;
  const order = (await listNodeRecords(orgId, { plan_id: planId }))
    .filter((entry) => cleanText(entry.terminology_key).endsWith("stage"))
    .map((entry) => cleanText(entry.template_node_id));
  const manualIndex = order.indexOf(manualStageId);
  if (manualIndex < 0) return;
  const workflowIndex = order.indexOf(cleanText((await workflowPlanStageSnapshot(orgId, plan)).stage_id));
  if (workflowIndex < manualIndex) return;
  (await updatePlanRecord(orgId, planId, {
    metadata: { ...asObject(plan.metadata), manual_stage_override: {} }
  }));
  if (cleanText(plan.project_id)) await syncProjectWorkProjection(orgId, cleanText(plan.project_id)).catch(() => null);
}

export async function patchWorkNode(orgId: string, nodeId: string, patch: JsonObject) {
  const node = (await readNodeRecord(orgId, nodeId));
  if (!node) throw notFound("work_node_not_found", "Work node was not found.");
  const assignmentPolicy = Object.prototype.hasOwnProperty.call(patch, "assignment_policy")
    ? patch.assignment_policy
    : asObject(node.metadata).assignment_policy;
  const nextMetadata = {
    ...asObject(node.metadata),
    ...asObject(patch.metadata),
    ...(Object.prototype.hasOwnProperty.call(patch, "assignment_policy") ? { assignment_policy:assignmentPolicy } : {})
  };
  await validateWorkNodeAssignment(orgId, cleanText(node.branch_id || "default"), {
    ...node,
    ...patch,
    metadata:nextMetadata,
    ...(assignmentPolicy !== undefined ? { assignment_policy:assignmentPolicy } : {})
  });
  const next = (await updateNodeRecord(orgId, nodeId, {
    ...patch,
    metadata: nextMetadata
  }));
  if (cleanText(patch.status) && cleanText(patch.status) !== cleanText(node.status)) {
    return await transitionWorkNode(orgId, nodeId, cleanText(patch.status), patch);
  }
  return next;
}

export async function recalculateWorkPlan(orgId: string, planId: string) {
  const plan = (await readPlanRecord(orgId, planId));
  if (!plan || cleanText(plan.status) !== "active") return plan;
  for (let pass = 0; pass < 100; pass += 1) {
    let changed = false;
    const nodes = (await listNodeRecords(orgId, { plan_id: planId }));
    const byId = new Map(nodes.map((node) => [cleanText(node.id), node]));
    const children = new Map<string, JsonObject[]>();
    for (const node of nodes) {
      const parentId = cleanText(node.parent_id);
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId)?.push(node);
    }
    // Every waiting node's dependencies in one read, read again after any status transition in this pass (it can finish
    // a prerequisite, and its events can run bindings that change other nodes), so each check sees the statuses it
    // always did. Marking a node blocked is a plain write that satisfies no dependency condition, so it reads nothing.
    let dependencies: Map<string, JsonObject[]> | null = null;
    const waitingIds = nodes.filter((node) => ["pending", "blocked"].includes(cleanText(node.status))).map((node) => cleanText(node.id));
    const known = async () => (dependencies ||= await listDependenciesForNodes(waitingIds));
    for (const node of nodes) {
      const status = cleanText(node.status);
      const nodeChildren = children.get(cleanText(node.id)) || [];
      if (["pending", "blocked"].includes(status)) {
        const parent = cleanText(node.parent_id) ? byId.get(cleanText(node.parent_id)) : null;
        const parentActive = parentOpenFor(node, parent);
        const ownWork = nodeChildren.filter((child) => !backgroundNode(child));
        if (parentActive && (await dependenciesSatisfied(node, await known()))) {
          await setNodeStatus(orgId, node, ownWork.length ? "active" : "ready", { reason: "dependencies_satisfied" });
          dependencies = null;
          changed = true;
          continue;
        }
        if (status !== "blocked") {
          (await updateNodeRecord(orgId, cleanText(node.id), { status: "blocked" }));
          changed = true;
        }
      }
      const countedChildren = nodeChildren.filter((child) => !backgroundNode(child));
      if (status === "active" && countedChildren.length) {
        const mode = cleanText(node.completion_mode);
        const allTerminal = countedChildren.every((child) => terminalNodeStatus(child.status));
        const anyCompleted = countedChildren.some((child) => ["completed", "skipped"].includes(cleanText(child.status)));
        if ((mode === "all_children" && allTerminal) || (mode === "any_child" && anyCompleted)) {
          await setNodeStatus(orgId, node, "completed", { reason: "child_rollup" });
          dependencies = null;
          changed = true;
          continue;
        }
      }
      if (terminalNodeStatus(status)) {
        for (const child of nodeChildren) {
          if (!backgroundNode(child) || !["ready", "active"].includes(cleanText(child.status))) continue;
          await setNodeStatus(orgId, child, "skipped", { reason: "parent_finished" });
          dependencies = null;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  const roots = (await listNodeRecords(orgId, { plan_id: planId, parent_id: "__root__" }));
  if (roots.length && roots.every((node) => terminalNodeStatus(node.status))) {
    const now = new Date().toISOString();
    (await updatePlanRecord(orgId, planId, { status: "completed", completed_at: now }));
    await emitWorkEvent({
      organization_id: orgId,
      branch_id: plan.branch_id,
      project_id: plan.project_id,
      plan_id: planId,
      type: "work.plan.completed",
      idempotency_key: `${planId}:completed`,
      payload: { status_counts: (await nodeStatusCounts(planId)) }
    });
  }
  const nextPlan = (await readPlanRecord(orgId, planId));
  if (cleanText(nextPlan?.project_id)) await syncProjectWorkProjection(orgId, cleanText(nextPlan?.project_id));
  return nextPlan;
}

export async function workPlanTree(orgId: string, planId: string, auth?: import("../platform/auth.js").PlatformAuthContext) {
  const plan = (await readPlanRecord(orgId, planId));
  if (!plan) throw notFound("work_plan_not_found", "Work plan was not found.");
  const nodes = (await listNodeRecords(orgId, { plan_id: planId })).filter(node => !auth || hasResourcePermission(auth, "view_projects", node));
  const byParent = new Map<string, JsonObject[]>();
  for (const node of nodes) {
    const key = nodes.some(candidate => candidate.id === node.parent_id) ? cleanText(node.parent_id) : "";
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)?.push(node);
  }
  // Every node's dependencies in one read, not one per node.
  const dependencies = await listDependenciesForNodes(nodes.map((node) => cleanText(node.id)));
  const build = async (node: JsonObject): Promise<JsonObject> => ({
    ...node,
    dependencies: dependencies.get(cleanText(node.id)) || [],
    children: (await Promise.all((byParent.get(cleanText(node.id)) || []).map(build)))
  });
  return { ...plan, status_counts: auth ? Object.fromEntries([...new Set(nodes.map(node => cleanText(node.status)))].map(status => [status, nodes.filter(node => node.status === status).length])) : (await nodeStatusCounts(planId)), root_nodes: (await Promise.all((byParent.get("") || []).map(build))) };
}

export async function listWorkPlans(orgId: string, options: JsonObject = {}) {
  return (await Promise.all((await listPlanRecords(orgId, options)).map(async (plan) => ({
    ...plan,
    status_counts: (await nodeStatusCounts(cleanText(plan.id)))
  }))));
}

function todoContactScope(options: JsonObject) {
  const contactId = cleanText(options.contact_id || options.contactId);
  const contactEmail = cleanText(options.contact_email || options.contactEmail).toLowerCase();
  const contactPhone = cleanText(options.contact_phone || options.contactPhone).replace(/\D+/g, "");
  const projectIds = new Set(
    (Array.isArray(options.project_ids) ? options.project_ids : cleanText(options.project_ids).split(","))
      .map(cleanText)
      .filter(Boolean)
  );
  const active = !!(contactId || contactEmail || contactPhone.length >= 7 || projectIds.size);
  return { active, contactId, contactEmail, contactPhone, projectIds };
}

function nodeMatchesContactScope(node: JsonObject, scope: ReturnType<typeof todoContactScope>) {
  if (scope.projectIds.has(cleanText(node.project_id))) return true;
  return asArray(asObject(node.metadata).contact_refs).some((entry) => {
    const ref = asObject(entry);
    if (scope.contactId && cleanText(ref.contact_id || ref.id) === scope.contactId) return true;
    if (scope.contactEmail && cleanText(ref.email).toLowerCase() === scope.contactEmail) return true;
    if (scope.contactPhone.length >= 7 && cleanText(ref.phone).replace(/\D+/g, "") === scope.contactPhone) return true;
    return false;
  });
}

export async function listWorkTodos(orgId: string, options: JsonObject = {}) {
  // Contact scope unions "any of the contact's projects" with "nodes that
  // carry a matching metadata.contact_refs entry", so the single project_id
  // pushdown cannot be used and the filter runs over the org's todo nodes.
  const contactScope = todoContactScope(options);
  let nodes = (await listNodeRecords(orgId, {
    project_id: contactScope.active ? undefined : options.project_id,
    actionable: true,
    show_in_todo_list: true,
    open_only: options.include_completed !== true
  }));
  if (contactScope.active) nodes = nodes.filter((node) => nodeMatchesContactScope(node, contactScope));
  const branchId = cleanText(options.branch_id || options.branchId);
  if (branchId) nodes = nodes.filter((node) => cleanText(node.branch_id) === branchId);
  if (options.include_future !== true) {
    const visibleStatuses = new Set(["ready", "active", ...(options.include_completed === true ? ["completed", "skipped"] : [])]);
    nodes = nodes.filter((node) => visibleStatuses.has(cleanText(node.status)));
  }
  const dueAfter = Date.parse(cleanText(options.due_after || options.dueAfter));
  const dueBefore = Date.parse(cleanText(options.due_before || options.dueBefore));
  if (Number.isFinite(dueAfter) || Number.isFinite(dueBefore)) {
    nodes = nodes.filter((node) => {
      const due = Date.parse(cleanText(node.due_at));
      if (!Number.isFinite(due)) return true;
      if (Number.isFinite(dueAfter) && due < dueAfter) return false;
      if (Number.isFinite(dueBefore) && due > dueBefore) return false;
      return true;
    });
  }
  const userId = cleanText(options.user_id);
  const roles = new Set(asArray(options.role_ids).map(cleanText));
  const resourceGroupIds = new Set(asArray(options.resource_group_ids).map(cleanText));
  if (userId || roles.size || resourceGroupIds.size) {
    nodes = nodes.filter((node) => {
      const users = asArray(node.assigned_user_ids).map(cleanText);
      const assignedRoles = asArray(node.assigned_role_ids).map(cleanText);
      const assignedResourceGroups = asArray(node.assigned_resource_group_ids).map(cleanText);
      if (!users.length && !assignedRoles.length && !assignedResourceGroups.length) return options.include_unassigned === true;
      return users.includes(userId)
        || assignedRoles.some((role) => roles.has(role))
        || assignedResourceGroups.some((groupId) => resourceGroupIds.has(groupId));
    });
  }
  return nodes.sort((a, b) => {
    // Priority items always rank above normal items; within a priority band
    // the soonest-due item wins.
    const priorityDelta = Number(b.priority || 0) - Number(a.priority || 0);
    if (priorityDelta) return priorityDelta;
    const dueA = Date.parse(cleanText(a.due_at)) || Number.MAX_SAFE_INTEGER;
    const dueB = Date.parse(cleanText(b.due_at)) || Number.MAX_SAFE_INTEGER;
    return dueA - dueB || cleanText(a.created_at).localeCompare(cleanText(b.created_at));
  });
}

function manualPlanStageOverride(plan: JsonObject) {
  const override = asObject(asObject(plan.metadata).manual_stage_override);
  return cleanText(override.stage_id) ? override : {};
}

async function workflowPlanStageSnapshot(orgId: string, plan: JsonObject) {
  const stages = (await listNodeRecords(orgId, { plan_id: plan.id }))
    .filter((node) => cleanText(node.terminology_key).endsWith("stage"));
  const active = stages.find((stage) => cleanText(stage.status) === "active")
    || stages.find((stage) => cleanText(stage.status) === "ready")
    || [...stages].reverse().find((stage) => ["completed", "skipped"].includes(cleanText(stage.status)))
    || stages[0];
  return active ? {
    stage_id: cleanText(active.template_node_id),
    stage_title: cleanText(active.title),
    stage_color: cleanText(asObject(active.metadata).color),
    // When the plan reached this stage (the CRM board's days in stage).
    stage_entered_at: cleanText(active.started_at || active.ready_at || active.completed_at || active.skipped_at)
  } : { stage_id: "", stage_title: "", stage_color: "", stage_entered_at: "" };
}

async function planStageSnapshot(orgId: string, plan: JsonObject) {
  const manual = manualPlanStageOverride(plan);
  if (cleanText(manual.stage_id)) {
    return {
      stage_id: cleanText(manual.stage_id),
      stage_title: cleanText(manual.stage_title),
      stage_color: cleanText(manual.stage_color),
      manual_override: true,
      manually_set_at: cleanText(manual.set_at),
      stage_entered_at: cleanText(manual.set_at),
      manually_set_by_user_id: cleanText(manual.set_by_user_id)
    };
  }
  return (await workflowPlanStageSnapshot(orgId, plan));
}

export const MANUAL_STAGE_MOVE_REASON = "manual_stage_move";

/* A manual stage move through the engine's own transitions, so the stage a
 * person picks starts exactly as it does when the pipeline reaches it: its
 * ready and start bindings run and its sequence timers count from the start.
 *
 * Forward: every stage before the target that is not finished, and its open
 * work, is skipped (reason `manual_stage_move`); recalculation then opens the
 * target. A stage passed over was never ready or started, so nothing of its
 * runs. Back: the stages after the target wait again and the target reopens.
 * Work that had run before and comes back is marked `metadata.rerun_at`: its
 * timers count again from the new start (scheduler) and what it already ran
 * within the no-repeat window is not run again (engine). A stage whose own
 * work is all finished cannot be held open by the engine; that move, like one
 * to a column with no work item in this plan, returns false and is only shown
 * (the override). */
async function moveWorkflowToStage(orgId: string, plan: JsonObject, target: JsonObject, input: JsonObject) {
  const planId = cleanText(plan.id);
  const moved = await withDeferredWorkEvents(() => getWorkDatabase().transaction(async () => {
    const workflowStageId = (await workflowPlanStageSnapshot(orgId, plan)).stage_id;
    const nodes = (await listNodeRecords(orgId, { plan_id: planId }));
    const stages = nodes.filter((node) => cleanText(node.terminology_key).endsWith("stage"));
    const targetIndex = stages.findIndex((node) => cleanText(node.id) === cleanText(target.id));
    const workflowIndex = stages.findIndex((node) => cleanText(node.template_node_id) === cleanText(workflowStageId));
    if (targetIndex < 0 || workflowIndex < 0 || targetIndex === workflowIndex) return false;
    const now = new Date().toISOString();
    const childrenOf = (id: string) => nodes.filter((node) => cleanText(node.parent_id) === id);
    const descendantsOf = (id: string): JsonObject[] => childrenOf(id).flatMap((child) => [...descendantsOf(cleanText(child.id)), child]);
    const move = { reason: MANUAL_STAGE_MOVE_REASON, actor_user_id: cleanText(input.actor_user_id), actor_email: cleanText(input.actor_email), payload: asObject(input.payload) };
    const reopen = { ...move, allow_reopen: true };
    // Closed because its stage was left (by a move, or as a cadence beside a stage that finished).
    const leftWithStage = (node: JsonObject) => cleanText(node.status) === "skipped" && [MANUAL_STAGE_MOVE_REASON, "parent_finished"].includes(lastTransitionReason(node));
    // A stage coming back: work that ran before is marked, and work closed when the stage was left waits again.
    const comeBack = async (stage: JsonObject) => {
      for (const node of [...descendantsOf(cleanText(stage.id)), stage]) {
        const ran = !!cleanText(node.ready_at || node.started_at);
        const current = ran ? (await updateNodeRecord(orgId, cleanText(node.id), { metadata: { ...asObject(node.metadata), rerun_at: now } })) || node : node;
        const isStage = cleanText(node.id) === cleanText(stage.id);
        if (isStage ? !["pending", "blocked"].includes(cleanText(current.status)) && (terminalNodeStatus(current.status) || cleanText(stage.id) !== cleanText(target.id)) : leftWithStage(current)) {
          await setNodeStatus(orgId, current, "blocked", reopen);
        }
      }
    };
    if (targetIndex > workflowIndex) {
      for (const stage of stages.slice(0, targetIndex)) {
        if (terminalNodeStatus(stage.status)) continue;
        // Cadences beside the stage are closed by recalculation, as when any stage finishes.
        for (const node of descendantsOf(cleanText(stage.id))) {
          if (!terminalNodeStatus(node.status) && !backgroundNode(node)) await setNodeStatus(orgId, node, "skipped", move);
        }
        await setNodeStatus(orgId, stage, "skipped", move);
      }
      await comeBack(target);
    } else {
      const own = childrenOf(cleanText(target.id)).filter((child) => !backgroundNode(child));
      if (own.length && !own.some((child) => !terminalNodeStatus(child.status) || leftWithStage(child))) return false;
      for (const stage of stages.slice(targetIndex + 1)) await comeBack(stage);
      await comeBack(target);
      await blockOpenWorkBehindReopened(orgId, planId);
    }
    await recalculateWorkPlan(orgId, planId);
    const after = (await readPlanRecord(orgId, planId)) || plan;
    return cleanText((await workflowPlanStageSnapshot(orgId, after)).stage_id) === cleanText(target.template_node_id);
  }, orgId));
  await dispatchDeferredWorkEvents();
  return moved;
}

/** The one event that starts a stage after a manual move's wait; keyed by the move, so a repeat finds the same event. */
export async function emitManualStageDue(plan: JsonObject, process: false | "inline") {
  const override = manualPlanStageOverride(plan);
  if (!cleanText(override.stage_id) || !cleanText(override.start_due_at)) return null;
  return await emitWorkEvent({
    organization_id: plan.organization_id,
    branch_id: plan.branch_id,
    project_id: plan.project_id,
    plan_id: plan.id,
    type: "work.plan.manual_stage_due",
    idempotency_key: `${cleanText(plan.id)}:manual_stage_due:${cleanText(override.stage_id)}:${cleanText(override.set_at)}`,
    payload: { stage_id: cleanText(override.stage_id), set_at: cleanText(override.set_at), start_due_at: cleanText(override.start_due_at) }
  }, { process });
}

/**
 * The wait after a manual move ended (the engine handles `work.plan.manual_stage_due`). The stage starts only if
 * the project is still shown in the stage that move chose: moved again or moved back, and nothing happens here.
 */
export async function startSettledManualStage(orgId: string, planId: string, payload: JsonObject) {
  const plan = (await readPlanRecord(orgId, planId));
  if (!plan || cleanText(plan.status) !== "active") return { started: false, reason: "plan_not_active" };
  const override = manualPlanStageOverride(plan);
  const sameMove = (value: JsonObject) => cleanText(value.stage_id) === cleanText(payload.stage_id) && cleanText(value.set_at) === cleanText(payload.set_at);
  if (!sameMove(override) || !cleanText(override.start_due_at)) return { started: false, reason: "moved_again" };
  const stageId = cleanText(override.stage_id);
  const target = (await listNodeRecords(orgId, { plan_id: planId }))
    .find((node) => cleanText(node.template_node_id) === stageId && cleanText(node.terminology_key).endsWith("stage"));
  const configuration = asObject(asObject(await readWorkConfiguration(orgId, cleanText(plan.branch_id || "default") || "default")).stage_moves);
  const started = !!target && configuration.start_automations !== false && (await moveWorkflowToStage(orgId, plan, target, {
    actor_user_id: cleanText(override.set_by_user_id), actor_email: cleanText(override.set_by_email),
    payload: { to_stage_id: stageId, to_stage_title: cleanText(override.stage_title), moved_at: cleanText(override.set_at) }
  }));
  const after = (await readPlanRecord(orgId, planId)) || plan;
  const current = manualPlanStageOverride(after);
  if (!sameMove(current)) return { started, reason: "moved_again" };
  // In the stage: the pipeline itself is there and nothing needs showing. Otherwise the move stays shown only.
  const inStage = cleanText((await workflowPlanStageSnapshot(orgId, after)).stage_id) === stageId;
  const { manual_stage_override: _override, ...metadata } = asObject(after.metadata);
  const { start_due_at: _due, ...shown } = current;
  (await updatePlanRecord(orgId, planId, { metadata: inStage ? metadata : { ...metadata, manual_stage_override: shown } }));
  if (cleanText(plan.project_id)) await syncProjectWorkProjection(orgId, cleanText(plan.project_id)).catch(() => null);
  return { started, reason: started ? "" : "shown_only" };
}

async function recordManualStageMove(orgId: string, plan: JsonObject, payload: JsonObject, startsAt: string, userId: string) {
  if (!cleanText(plan.project_id)) return;
  const { recordProjectChange } = await import("../history/storage.js");
  await recordProjectChange(orgId, {
    project_id: cleanText(plan.project_id), domain: "scope", subject_type: "work_plan", subject_id: cleanText(plan.id), op: "stage_moved",
    summary: `Moved to ${cleanText(payload.to_stage_title)}${cleanText(payload.from_stage_title) ? ` from ${cleanText(payload.from_stage_title)}` : ""}`,
    before: { stage_id: payload.from_stage_id, stage_title: payload.from_stage_title },
    after: { stage_id: payload.to_stage_id, stage_title: payload.to_stage_title, starts_at: startsAt },
    user_id: userId
  });
}

export async function setManualPlanStage(orgId: string, planId: string, stageIdValue: string, input: JsonObject = {}) {
  const plan = (await readPlanRecord(orgId, planId));
  if (!plan) throw notFound("work_plan_not_found", "Work plan was not found.");
  if (cleanText(plan.status) !== "active") throw badRequest("work_plan_not_active", "Only an active project board can be moved manually.");
  const stageId = cleanText(stageIdValue);
  const stages = (await listNodeRecords(orgId, { plan_id: planId }))
    .filter((node) => cleanText(node.terminology_key).endsWith("stage"));
  const planBranchId = cleanText(plan.branch_id || "default") || "default";
  const template = (await Promise.all([...new Set([planBranchId, "default"])]
    .map(async (branchId) => (await listScopeTemplates(orgId, branchId, { include_disabled: true, include_archived: true })).map(asObject)))).flat()
    .find((item) => cleanText(item.id) === cleanText(plan.template_id));
  const blueprint = asObject(asObject(asObject(template).definition).work_plan);
  const configuredRoot = asObject(asArray(blueprint.root_nodes)[0]);
  const canceledColumn = {
    ...asObject(asObject(blueprint.metadata).canceled_column),
    ...asObject(asObject(plan.metadata).canceled_column)
  };
  const configuredStage = asArray(configuredRoot.children).map(asObject)
    .find((node) => cleanText(node.id) === stageId && cleanText(node.terminology_key).endsWith("stage"));
  // Boards intentionally retain columns represented by older live plans even
  // after a template revision changes. Match that board aggregation here so a
  // card can be moved into every column the user can actually see.
  const boardStage = (await Promise.all((await listPlanRecords(orgId, {}))
    .filter((candidate) => cleanText(candidate.template_id) === cleanText(plan.template_id)
      || (cleanText(plan.template_id) === "sales_pipeline"
        && cleanText(candidate.source_type) === "project_sales"
        && ["", "sales"].includes(cleanText(candidate.template_id))))
    .map(async (candidate) => (await listNodeRecords(orgId, { plan_id: candidate.id }))))).flat()
    .find((node) => cleanText(node.template_node_id) === stageId && cleanText(node.terminology_key).endsWith("stage"));
  const stage = stages.find((node) => cleanText(node.template_node_id) === stageId) || configuredStage || boardStage;
  const isCanceledColumn = cleanText(canceledColumn.id) === stageId;
  if (!stage && !isCanceledColumn) throw badRequest("work_stage_not_found", "That stage does not belong to this project board.");
  const stageTitle = cleanText(stage?.title || canceledColumn.title || stageId.replace(/[_-]+/g, " "));
  const stageColor = cleanText(asObject(stage?.metadata).color || canceledColumn.color || asObject(plan.metadata).board_color || "#667085");
  const workflowStage = (await workflowPlanStageSnapshot(orgId, plan));
  const existingManual = manualPlanStageOverride(plan);
  if (stageId === cleanText(workflowStage.stage_id)) {
    if (cleanText(existingManual.stage_id)) {
      const { manual_stage_override: _removed, ...metadata } = asObject(plan.metadata);
      (await updatePlanRecord(orgId, planId, { metadata }));
      if (cleanText(plan.project_id)) await syncProjectWorkProjection(orgId, cleanText(plan.project_id));
    }
    return {
      plan: (await readPlanRecord(orgId, planId)),
      stage: { ...workflowStage, manual_override: false },
      projection: cleanText(plan.project_id) ? (await projectWorkProjection(orgId, cleanText(plan.project_id))) : null
    };
  }
  if (stageId === cleanText(existingManual.stage_id)) {
    return {
      plan,
      stage: { stage_id: stageId, stage_title: stageTitle, stage_color: stageColor, manual_override: true },
      projection: cleanText(plan.project_id) ? (await projectWorkProjection(orgId, cleanText(plan.project_id))) : null
    };
  }
  const now = new Date().toISOString();
  const previous = (await planStageSnapshot(orgId, plan));
  const stagePayload = { from_stage_id: cleanText(previous.stage_id), from_stage_title: cleanText(previous.stage_title), to_stage_id: stageId, to_stage_title: stageTitle };
  // The move is shown at once. The stage itself starts after the organization's wait, and only if the project is
  // still there: one pending start per plan, replaced by the next move and dropped by a move back.
  const target = stages.find((node) => cleanText(node.template_node_id) === stageId);
  const configuration = asObject(asObject(await readWorkConfiguration(orgId, planBranchId)).stage_moves);
  const settleSeconds = Math.max(0, Number(configuration.settle_seconds ?? 60) || 0);
  const startDueAt = target && configuration.start_automations !== false ? new Date(Date.parse(now) + settleSeconds * 1000).toISOString() : "";
  (await updatePlanRecord(orgId, planId, {
    metadata: {
      ...asObject((await readPlanRecord(orgId, planId))?.metadata || plan.metadata),
      manual_stage_override: {
        stage_id: stageId,
        stage_title: stageTitle,
        stage_color: stageColor,
        set_at: now,
        set_by_user_id: cleanText(input.actor_user_id),
        set_by_email: cleanText(input.actor_email),
        ...(startDueAt ? { start_due_at: startDueAt } : {})
      }
    }
  }));
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: plan.branch_id,
    project_id: plan.project_id,
    plan_id: planId,
    type: "work.plan.stage_manually_set",
    idempotency_key: `${planId}:manual_stage:${stageId}:${now}`,
    payload: { ...stagePayload, ...(startDueAt ? { starts_at: startDueAt } : {}) },
    context: { actor_user_id: cleanText(input.actor_user_id), actor_email: cleanText(input.actor_email) }
  });
  await recordManualStageMove(orgId, plan, stagePayload, startDueAt, cleanText(input.actor_user_id));
  // No wait: the same event, handled now.
  if (startDueAt && settleSeconds === 0) await emitManualStageDue((await readPlanRecord(orgId, planId)) || plan, "inline");
  if (cleanText(plan.project_id)) await syncProjectWorkProjection(orgId, cleanText(plan.project_id));
  const moved = (await readPlanRecord(orgId, planId)) || plan;
  const pending = manualPlanStageOverride(moved);
  return {
    plan: moved,
    stage: cleanText(pending.stage_id)
      ? { stage_id: stageId, stage_title: stageTitle, stage_color: stageColor, manual_override: true, starts_at: cleanText(pending.start_due_at) }
      : { ...(await workflowPlanStageSnapshot(orgId, moved)), manual_override: false, starts_at: "" },
    projection: cleanText(plan.project_id) ? (await projectWorkProjection(orgId, cleanText(plan.project_id))) : null
  };
}

// Derives the project-level lifecycle facts consumers use instead of the
// removed `project.stage`: open/completed/canceled/lost plus the sold and
// completion timestamps. Sold is when the first opportunity was won
// (docs/architecture/opportunities.md); lost is every opportunity lost and
// nothing left running.
export function projectLifecycleFacts(plans: JsonObject[], project: JsonObject = {}) {
  const visible = plans.filter((plan) => asObject(plan.metadata).hide_from_boards !== true);
  const considered = visible.length ? visible : plans;
  const opportunities = opportunitySummary(plans, project);
  const soldAt = opportunities.won_at;
  const allTerminal = considered.length > 0 && considered.every((plan) => ["completed", "canceled"].includes(cleanText(plan.status)));
  const anyCompleted = considered.some((plan) => cleanText(plan.status) === "completed");
  const lost = (opportunities.lost > 0 || !!opportunities.lost_at) && !opportunities.won && !soldAt
    && !considered.some((plan) => !["completed", "canceled"].includes(cleanText(plan.status)));
  const terminalAt = allTerminal
    ? considered.map((plan) => cleanText(plan.completed_at || plan.canceled_at)).filter(Boolean).sort().reverse()[0] || ""
    : "";
  const status = lost ? "lost" : !allTerminal ? "open" : anyCompleted ? "completed" : "canceled";
  return {
    status,
    new_lead: opportunities.new_lead,
    sold_at: soldAt,
    completed_at: status === "completed" ? terminalAt : "",
    canceled_at: status === "canceled" || status === "lost" ? terminalAt : "",
    opportunities
  };
}

export async function projectWorkProjection(orgId: string, projectId: string) {
  const plans = (await listPlanRecords(orgId, { project_id: projectId }));
  const project = asObject((await readDocument(orgId, "projects", projectId).catch(() => null))?.data);
  const activePlans = plans.filter((plan) => cleanText(plan.status) === "active");
  const phases = (await Promise.all(activePlans.map(async (plan) => (await listNodeRecords(orgId, { plan_id: plan.id, parent_id: "__root__" }))))).flat()
    .filter((node) => !terminalNodeStatus(node.status));
  const stages = (await Promise.all(activePlans.map(async (plan) => (await listNodeRecords(orgId, { plan_id: plan.id }))))).flat()
    .filter((node) => cleanText(node.terminology_key).endsWith("stage") && cleanText(node.status) === "active");
  // One entry per scope instance: what the list view and pills render instead
  // of a single project-wide stage.
  const instances = (await Promise.all(plans
    .filter((plan) => asObject(plan.metadata).hide_from_boards !== true)
    .map(async (plan) => ({
      plan_id: cleanText(plan.id),
      template_id: cleanText(plan.template_id),
      sales: plan.sales === true,
      outcome: cleanText(plan.outcome),
      category_ids: Array.isArray(asObject(plan.metadata).scope_category_ids) ? asObject(plan.metadata).scope_category_ids : [],
      source_type: cleanText(plan.source_type),
      status: cleanText(plan.status),
      title: cleanText(plan.title),
      color: cleanText(asObject(plan.metadata).board_color),
      started_at: cleanText(plan.started_at),
      completed_at: cleanText(plan.completed_at),
      canceled_at: cleanText(plan.canceled_at),
      ...(await planStageSnapshot(orgId, plan))
    }))));
  return {
    project_id: projectId,
    plans,
    instances,
    active_instances: instances.filter((instance) => !["completed", "canceled"].includes(instance.status)),
    // Flat lists of the project's scope templates and categories, for conditions on a project event (a feedback rule
    // limited to some kinds of work reads them on the final payment, feedback/setup.ts).
    template_ids: [...new Set(plans.map((plan) => cleanText(plan.template_id)).filter(Boolean))],
    category_ids: [...new Set(plans.flatMap((plan) => asArray(asObject(plan.metadata).scope_category_ids).map(cleanText)).filter(Boolean))],
    lifecycle: projectLifecycleFacts(plans, project),
    active_phases: phases,
    active_stages: stages,
    primary_phase: phases[0] || null,
    primary_stage: stages[0] || null,
    completed: plans.length > 0 && plans.every((plan) => cleanText(plan.status) === "completed")
  };
}

export async function syncProjectWorkProjection(orgId: string, projectId: string) {
  if (!projectId) return null;
  const document = await readDocument(orgId, "projects", projectId).catch(() => null);
  if (!document) return null;
  const projection = (await projectWorkProjection(orgId, projectId));
  // Only the projection fields change; the write is conditional on the
  // revision it read so it never drops schedule items saved meanwhile.
  const saved = await updateProjectData(orgId, projectId, (data) => ({
    ...data,
    work_projection: projection,
    lifecycle: projection.lifecycle,
    updated_at: new Date().toISOString()
  }));
  return { id: projectId, ...asObject(saved?.data) };
}

// Completes the project's open intake plans (docs/architecture/opportunities.md):
// their remaining work stops with the reason.
export async function completeIntakePlans(orgId: string, projectId: string, reason: string) {
  const plans = (await listPlanRecords(orgId, { project_id: projectId }))
    .filter((plan) => isIntakePlan(plan) && !["completed", "canceled"].includes(cleanText(plan.status)));
  for (const plan of plans) {
    for (const node of (await listNodeRecords(orgId, { plan_id: plan.id })).filter((entry) => !terminalNodeStatus(entry.status))) {
      await transitionWorkNode(orgId, cleanText(node.id), "canceled", { reason });
    }
    (await updatePlanRecord(orgId, cleanText(plan.id), {
      status: "completed",
      completed_at: new Date().toISOString(),
      metadata: { ...asObject(plan.metadata), completed_reason: reason }
    }));
  }
  return plans.map((plan) => cleanText(plan.id));
}

// Cancels the project's live sales scope instances for a reason other than a
// lost sale (a lost sale goes through setOpportunityOutcome).
export async function cancelPipelinePlansForProject(orgId: string, projectId: string, reason = "canceled") {
  const plans = (await listPlanRecords(orgId, { project_id: projectId, sales: true }))
    .filter((plan) => !["completed", "canceled"].includes(cleanText(plan.status)));
  for (const plan of plans) {
    for (const node of (await listNodeRecords(orgId, { plan_id: plan.id })).filter((entry) => !terminalNodeStatus(entry.status))) {
      await transitionWorkNode(orgId, cleanText(node.id), "canceled", { reason });
    }
    (await updatePlanRecord(orgId, cleanText(plan.id), {
      status: "canceled",
      canceled_at: new Date().toISOString(),
      metadata: { ...asObject(plan.metadata), canceled_reason: reason }
    }));
  }
  await syncProjectWorkProjection(orgId, projectId);
  return plans.map((plan) => cleanText(plan.id));
}

export async function listWorkBoards(orgId: string, options: JsonObject = {}, ctx?: PublicationContext) {
  // Board fields read each card's project and the same field definitions again;
  // the snapshot answers those from the projects listed here and the first read.
  return withStorageReadSnapshot(() => buildWorkBoards(orgId, options, ctx));
}
async function buildWorkBoards(orgId: string, options: JsonObject, ctx?: PublicationContext) {
  const plans = (await listPlanRecords(orgId, {}));
  // From the route it is the query string's "1" (PlatformAPI.work.boards); in process, true. Either shows the lost column.
  const includeCanceled = options.include_completed === true || ["1", "true"].includes(cleanText(options.include_completed));
  const projectDocuments = await listDocuments(orgId, "projects");
  rememberListedDocuments(orgId, "projects", projectDocuments);
  const projects = new Map(projectDocuments.map((document) => [cleanText(document.id), { id: document.id, ...asObject(document.data) }]));
  const boards = new Map<string, JsonObject>();
  const scopeTemplateByBranchAndId = new Map<string, JsonObject>();
  const enabledScopeTemplateKeys = new Set<string>();
  const fieldReads = new Map<string, ReturnType<typeof readFields>>();
  const branchIds = new Set<string>([
    "default",
    ...plans.map((plan) => cleanText(plan.branch_id || "default") || "default"),
    ...projectDocuments.map((document) => cleanText(asObject(document.data).branch_id || "default") || "default")
  ]);
  for (const branchId of branchIds) {
    const templates = (await listScopeTemplates(orgId, branchId, { include_disabled: true, include_archived: true }));
    for (const templateValue of templates) {
      const template = asObject(templateValue);
      const templateId = cleanText(template.id);
      if (!templateId) continue;
      const templateKey = `${branchId}:${templateId}`;
      scopeTemplateByBranchAndId.set(templateKey, template);
      if (template.enabled === false || cleanText(template.status) === "archived") continue;
      enabledScopeTemplateKeys.add(templateKey);
      if (boards.has(templateId)) continue;
      const definition = asObject(template.definition);
      // Intake runs before a project has a scope and is never a board.
      if (isIntakeTemplate(definition)) continue;
      const blueprint = asObject(definition.work_plan);
      const root = asObject(asArray(blueprint.root_nodes)[0]);
      const metadata = asObject(blueprint.metadata);
      const color = cleanText(template.color || definition.color || metadata.board_color || "#1769aa");
      const stages = asArray(root.children).map(asObject).filter((node) => cleanText(node.terminology_key).endsWith("stage"));
      // The stage's icon, else its pipeline's (the same look the CRM's boards and Overview draw, crm/map.ts).
      const look = templateLook(template, templateId);
      const columns = stages.map((stage, index) => ({
        id: cleanText(stage.id),
        template_node_id: cleanText(stage.id),
        title: cleanText(stage.title || `Stage ${index + 1}`),
        description: cleanText(stage.description),
        color: cleanText(stage.color || asObject(stage.metadata).color || color),
        icon: cleanText(stage.icon || asObject(stage.metadata).icon) || look.icon,
        sort_order: index,
        cards: []
      }));
      const canceledColumn = asObject(metadata.canceled_column);
      const canceledColumnId = cleanText(canceledColumn.id);
      if (canceledColumnId && !columns.some((column) => cleanText(column.id) === canceledColumnId)) {
        columns.push({
          id: canceledColumnId,
          template_node_id: canceledColumnId,
          title: cleanText(canceledColumn.title || "Cancelled"),
          description: cleanText(canceledColumn.description),
          color: cleanText(canceledColumn.color || "#667085"),
          icon: cleanText(canceledColumn.icon) || "fa-ban",
          sort_order: Number(canceledColumn.sort_order || 10_000),
          cards: []
        });
      }
      // A board may show the branch's new leads (projects with no scope yet) as its
      // first column; dropping one on a stage starts this scope on it.
      const newLeads = metadata.new_leads_column === true || (!!metadata.new_leads_column && typeof metadata.new_leads_column === "object");
      if (newLeads) (columns as JsonObject[]).unshift({
        id: NEW_LEADS_COLUMN_ID,
        template_node_id: NEW_LEADS_COLUMN_ID,
        kind: "new_leads",
        title: cleanText(asObject(metadata.new_leads_column).title) || "New lead",
        description: "Leads that have not been given a scope yet.",
        color: cleanText(asObject(metadata.new_leads_column).color || "#667085"),
        sort_order: -1,
        cards: []
      });
      boards.set(templateId, {
        id: templateId,
        branch_id: branchId,
        new_leads_column: newLeads,
        department_ids: blueprint.department_ids ?? definition.department_ids ?? [],
        title: cleanText(template.name || definition.name || root.title || templateId.replace(/[_-]+/g, " ")),
        description: cleanText(template.description || definition.description),
        category_ids: templateCategoryIds(definition),
        sales: isSalesTemplate(definition),
        color,
        terminology: asObject(blueprint.terminology),
        fields: boardFieldCatalog(definition, ctx),
        columns,
        cards: []
      });
    }
  }
  // Every plan's nodes in one read, in listNodeRecords order (depth, sort order,
  // creation), grouped by plan. A board needs only each plan's root node and its
  // stages; building each plan's whole tree (a dependency query per node) and
  // listing its nodes again made this route thousands of queries.
  const nodesByPlan = new Map<string, JsonObject[]>();
  for (const node of await listNodeRecords(orgId, {})) {
    const planId = cleanText(node.plan_id);
    const list = nodesByPlan.get(planId);
    if (list) list.push(node); else nodesByPlan.set(planId, [node]);
  }
  const projectsWithCurrentSalesPipeline = new Set(plans
    .filter((plan) => cleanText(plan.template_id) === "sales_pipeline" && cleanText(plan.source_type) === "pipeline")
    .map((plan) => cleanText(plan.project_id))
    .filter(Boolean));
  for (const plan of plans) {
    if (!includeCanceled && cleanText(plan.status) === "canceled") continue;
    if (asObject(plan.metadata).hide_from_boards === true) continue;
    const planNodes = nodesByPlan.get(cleanText(plan.id)) || [];
    // workPlanTree's first root: the first node whose parent is not in the plan.
    const planNodeIds = new Set(planNodes.map((node) => node.id));
    const root = asObject(planNodes.find((node) => !planNodeIds.has(node.parent_id)));
    const planMetadata = asObject(plan.metadata);
    const legacySalesPlan = cleanText(plan.source_type) === "project_sales"
      && ["", "sales"].includes(cleanText(plan.template_id));
    if (legacySalesPlan && projectsWithCurrentSalesPipeline.has(cleanText(plan.project_id))) continue;
    const stages = planNodes
      .filter((node) => cleanText(node.terminology_key).endsWith("stage"));
    // A board's columns are a scope's stages. A plan with neither a scope nor a stage (a to-do, a follow-up,
    // a review) is a task on the project, never a board of its own.
    if (!cleanText(plan.template_id) && !legacySalesPlan && !stages.length) continue;
    const boardId = legacySalesPlan
      ? "sales_pipeline"
      : cleanText(plan.template_id || plan.source_type || root.template_node_id || "general");
    const branchId = cleanText(plan.branch_id || "default") || "default";
    const templateKey = `${branchId}:${boardId}`;
    const scopeTemplate = scopeTemplateByBranchAndId.get(templateKey) || {};
    if ((cleanText(plan.template_id) || legacySalesPlan)
      && Object.keys(scopeTemplate).length
      && !enabledScopeTemplateKeys.has(templateKey)) continue;
    const scopeDefinition = asObject(scopeTemplate.definition);
    const scopeBlueprint = asObject(scopeDefinition.work_plan);
    const scopeRoot = asObject(asArray(scopeBlueprint.root_nodes)[0]);
    const scopeStages = asArray(scopeRoot.children).map(asObject).filter((node) => cleanText(node.terminology_key).endsWith("stage"));
    const scopeMetadata = asObject(scopeBlueprint.metadata);
    const boardMetadata = { ...scopeMetadata, ...planMetadata };
    const canceledColumn = asObject(boardMetadata.canceled_column);
    const legacyStageAliases = asObject(scopeMetadata.legacy_stage_aliases);
    const canonicalStageId = (stageId: unknown) => cleanText(legacyStageAliases[cleanText(stageId)] || stageId);
    const configuredBoard = {
      title: cleanText(scopeTemplate.name || scopeDefinition.name || scopeRoot.title),
      description: cleanText(scopeTemplate.description || scopeDefinition.description),
      color: cleanText(scopeTemplate.color || scopeDefinition.color || scopeMetadata.board_color),
      category_ids: Object.keys(scopeDefinition).length ? templateCategoryIds(scopeDefinition) : asArray(planMetadata.scope_category_ids).map(cleanText),
      sales: Object.keys(scopeDefinition).length ? isSalesTemplate(scopeDefinition) : plan.sales === true,
      stages: scopeStages
    };
    const configuredStages = asArray(configuredBoard.stages).map(asObject);
    if (!boards.has(boardId)) {
      boards.set(boardId, {
        id: boardId,
        department_ids: plan.department_ids ?? [],
        title: cleanText(configuredBoard.title || root.title || plan.title || boardId.replace(/[_-]+/g, " ")),
        description: cleanText(configuredBoard.description),
        category_ids: configuredBoard.category_ids,
        sales: configuredBoard.sales,
        color: cleanText(configuredBoard.color || asObject(root.metadata).color || boardMetadata.board_color || "#1769aa"),
        terminology: asObject(plan.terminology),
        fields: boardFieldCatalog(scopeDefinition, ctx),
        columns: configuredStages.map((stage, index) => ({
          id: cleanText(stage.id),
          template_node_id: cleanText(stage.id),
          title: cleanText(stage.title || `Stage ${index + 1}`),
          description: cleanText(stage.description),
          color: cleanText(stage.color || asObject(stage.metadata).color || configuredBoard.color || "#1769aa"),
          sort_order: index,
          cards: []
        })),
        cards: []
      });
    }
    const board = boards.get(boardId) || {};
    const columns = asArray(board.columns).map(asObject);
    const canceledColumnId = cleanText(canceledColumn.id);
    if (canceledColumnId && !columns.some((column) => cleanText(column.id) === canceledColumnId)) {
      columns.push({
        id: canceledColumnId,
        template_node_id: canceledColumnId,
        title: cleanText(canceledColumn.title || "Cancelled"),
        description: cleanText(canceledColumn.description),
        color: cleanText(canceledColumn.color || "#667085"),
        sort_order: Number(canceledColumn.sort_order || 10_000),
        cards: []
      });
    }
    for (const stage of stages) {
      const stageId = canonicalStageId(stage.template_node_id);
      const configuredStage = configuredStages.find((item) => cleanText(item.id) === stageId);
      if (!columns.some((column) => cleanText(column.template_node_id) === stageId)) {
        columns.push({
          id: stageId,
          template_node_id: stageId,
          title: cleanText(configuredStage?.title || stage.title || "Stage"),
          description: cleanText(configuredStage?.description || stage.description),
          color: cleanText(configuredStage?.color || asObject(stage.metadata).color || board.color || "#1769aa"),
          sort_order: Number(stage.sort_order || columns.length),
          cards: []
        });
      }
    }
    columns.sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
    const project: JsonObject = projects.get(cleanText(plan.project_id)) || {};
    const projectState = cleanText(asObject(project.lifecycle).status || project.workflow_state || project.status).toLowerCase();
    const planIsCanceled = cleanText(plan.status) === "canceled"
      || cleanText(root.status) === "canceled"
      || ["canceled", "cancelled", "lost"].includes(projectState);
    const manualStage = manualPlanStageOverride(plan);
    const rawActiveStage = stages.find((stage) => cleanText(stage.status) === "active")
        || stages.find((stage) => cleanText(stage.status) === "ready")
        || [...stages].reverse().find((stage) => ["completed", "skipped"].includes(cleanText(stage.status)))
        || stages[0];
    const activeStage = cleanText(manualStage.stage_id)
      ? { department_ids: stages.find(stage => canonicalStageId(stage.template_node_id) === canonicalStageId(manualStage.stage_id))?.department_ids ?? plan.department_ids, template_node_id: canonicalStageId(manualStage.stage_id), title: manualStage.stage_title, metadata: { color: manualStage.stage_color }, manual_override: true }
      : planIsCanceled && canceledColumnId
      ? { template_node_id: canceledColumnId }
      : rawActiveStage
        ? { ...rawActiveStage, template_node_id: canonicalStageId(rawActiveStage.template_node_id) }
        : undefined;
    const fieldValues: JsonObject = {};
    const fieldErrors: JsonObject = {};
    if (ctx) {
      const catalog = boardFieldCatalog(scopeDefinition, ctx);
      const piece = asObject(asObject(plan.context).scope_piece);
      for (const field of catalog) {
        if (field.source === "scope") fieldValues[String(field.key)] = getValue(piece, String(field.path)) ?? null;
        if (field.source === "custom") {
          // Read the declared parent through the shared field service, preserving
          // formula evaluation and field/dependency authorization.
          const custom = asObject(scopeDefinition.custom_fields || scopeDefinition.project_custom_fields);
          const parent = asArray(custom.fields || custom.definitions).map(asObject).find(f => String(field.path) === String(f.path || f.key || f.id) || String(field.path).startsWith(`${String(f.path || f.key || f.id)}.`));
          try {
            const path = String(parent?.path || parent?.key || parent?.id);
            const readKey = `${cleanText(plan.project_id)}:${path}`;
            if (!fieldReads.has(readKey)) fieldReads.set(readKey, readFields(ctx, { scope:"project", organizationId:orgId, projectId:cleanText(plan.project_id) }, "project", path));
            const result = await fieldReads.get(readKey)!;
            fieldValues[String(field.key)] = getValue(result.values, String(field.path)) ?? null;
          } catch (error) {
            fieldValues[String(field.key)] = null;
            fieldErrors[String(field.key)] = "unavailable";
          }
        }
      }
    }
    const card = {
      id: `${cleanText(plan.id)}:${cleanText(project.id || plan.project_id)}`,
      plan_id: plan.id,
      department_ids: asObject(activeStage).department_ids ?? plan.department_ids ?? [],
      project_id: cleanText(project.id || plan.project_id),
      title: cleanText(project.title || project.customer_name || project.address || plan.title),
      address: cleanText(project.address),
      scope_piece_id: plan.scope_piece_id,
      board_field_values: fieldValues,
      board_field_errors: fieldErrors,
      status: plan.status,
      stage_id: activeStage ? cleanText(activeStage.template_node_id) : "unassigned",
      manual_stage_override: activeStage?.manual_override === true
    };
    const column = columns.find((entry) => cleanText(entry.template_node_id) === cleanText(activeStage?.template_node_id));
    if (column) column.cards = [...asArray(column.cards), card];
    board.columns = columns;
    board.cards = [...asArray(board.cards), card];
    boards.set(boardId, board);
  }
  // New leads: one card per project in the board's branch with no scope yet.
  const plansByProject = new Map<string, JsonObject[]>();
  for (const plan of plans) plansByProject.set(cleanText(plan.project_id), [...(plansByProject.get(cleanText(plan.project_id)) || []), plan]);
  const newLeads = [...projects.values()].map((project) => project as JsonObject).filter((project) => !project.deleted_at && isNewLead(plansByProject.get(cleanText(project.id)) || [], project));
  for (const board of boards.values()) {
    if (board.new_leads_column !== true) continue;
    const columns = asArray(board.columns).map(asObject);
    const column = columns.find((entry) => cleanText(entry.id) === NEW_LEADS_COLUMN_ID);
    if (!column) continue;
    const cards = newLeads
      .filter((project) => (cleanText(project.branch_id || "default") || "default") === cleanText(board.branch_id || "default"))
      .sort((a, b) => cleanText(b.created_at).localeCompare(cleanText(a.created_at)))
      .map((project) => ({
        id: `new_lead:${cleanText(project.id)}`,
        plan_id: "",
        new_lead: true,
        department_ids: [],
        branch_id: cleanText(project.branch_id || "default") || "default",
        project_id: cleanText(project.id),
        title: cleanText(project.title || project.customer_name || project.address),
        address: cleanText(project.address),
        board_field_values: {},
        board_field_errors: {},
        status: "new_lead",
        stage_id: NEW_LEADS_COLUMN_ID,
        manual_stage_override: false
      }));
    column.cards = cards;
    board.columns = columns;
    board.cards = [...cards, ...asArray(board.cards)];
  }
  const visibleBoards: JsonObject[] = [...boards.values()].map((board): JsonObject => {
    const visible = (resource: JsonObject) => !ctx?.auth || (hasResourcePermission(ctx.auth, "view_projects", resource) && matchesDepartmentFilter(ctx.auth, resource, cleanText(options.department_id)));
    const cards = asArray(board.cards).map(asObject).filter(visible);
    return { ...board, cards, columns: asArray(board.columns).map(value => { const column = asObject(value); return { ...column, cards: asArray(column.cards).map(asObject).filter(visible) }; }) };
  }).filter(board => asArray(board.cards).length || !ctx?.auth || matchesDepartmentFilter(ctx.auth, board, cleanText(options.department_id)));
  return visibleBoards.sort((a, b) => cleanText(a.title).localeCompare(cleanText(b.title)));
}
