import type { PlatformAuthContext } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { forbidden } from "../../platform/errors.js";

/**
 * Call scripts are workflows (docs/architecture/call-scripts.md): the same versioned records as Templates › Workflows,
 * edited in the same editor, marked `purpose: "call_script"`. Templates lists only document workflows and
 * Communications › Call scripts only call scripts. What a call plays is a flow of kind `call`: publishing a call
 * script compiles its published definition into that flow, under the workflow's own id, so calls, call lists and
 * automations that name a script by id keep working. The flow is output, never edited by hand.
 */
export const CALL_SCRIPT_PURPOSE = "call_script";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/** What a workflow record is for: a document workflow (no purpose) or a call script. */
export const workflowPurpose = (workflow: unknown) => text(object(workflow).purpose) === CALL_SCRIPT_PURPOSE ? CALL_SCRIPT_PURPOSE : "document";
export const isCallScript = (workflow: unknown) => workflowPurpose(workflow) === CALL_SCRIPT_PURPOSE;

/**
 * Whether a documents route that names no workflow is about call scripts: the list or a new one
 * (`/organizations/:orgId/workflows` with `purpose=call_script`) or the editor's catalog read for one. `route` is
 * Fastify's route url, which carries the plugin's `/v1/documents` prefix (GP-705: compared without it, no request
 * ever matched and an organization without the Documents app was refused its call scripts).
 */
export function isCallScriptListRequest(route: string, query: unknown, body: unknown) {
  const path = text(route).replace(/^\/v1\/documents(?=\/)/, "");
  const asked = (value: unknown) => text(object(value).purpose) === CALL_SCRIPT_PURPOSE;
  return (path === "/organizations/:orgId/workflows" && (asked(query) || asked(body))) || (path === "/organizations/:orgId/catalog" && asked(query));
}

/** Who edits call scripts: whoever may edit flows (company settings or communications access), as before they moved. */
export async function canEditCallScripts(ctx: PlatformAuthContext) {
  return (await import("../../flows/service.js")).canEditFlows(ctx);
}
export async function requireCallScriptEditor(ctx: PlatformAuthContext) {
  if (!(await canEditCallScripts(ctx))) throw forbidden("call_scripts_edit_denied", "Editing call scripts needs company settings or communications access.");
}

const ID = /[^A-Za-z0-9_.-]+/g;
const flowId = (value: string, fallback: string) => (text(value).replace(ID, "_").replace(/^_+|_+$/g, "").slice(0, 80) || fallback);

/** A field's answer: text inputs by kind; kinds a call cannot ask (signature, payment, media...) are left out. */
export const INPUTS: Record<string, string> = {
  text: "text", textarea: "paragraph", number: "number", currency: "money", percent: "percent", date: "date",
  select: "select", choice_group: "select", multi_select: "multi", boolean: "yes_no"
};

/** A text element's words, one line per paragraph. */
function nodeText(node: JsonObject) {
  return array(object(node.props).blocks).map((block) => array(object(block).runs).map((run) => text(object(run).text)).join("")).filter(Boolean).join("\n");
}

export type Line = { say: string } | { item: JsonObject };

/** The page's lines in reading order: its sections top to bottom, and inside each, top to bottom then left to right. */
export function pageLines(step: JsonObject): Line[] {
  const design = object(step.design);
  const root = object(design.root);
  if (text(design.kind) === "view" && array(root.children).length) {
    const lines: Line[] = [];
    const byPlace = (a: JsonObject, b: JsonObject) => (Number(object(a.frame).y) || 0) - (Number(object(b.frame).y) || 0) || (Number(object(a.frame).x) || 0) - (Number(object(b.frame).x) || 0);
    const visit = (node: JsonObject) => {
      const type = text(node.type), props = object(node.props);
      if (type === "text") { const words = nodeText(node); if (words) lines.push({ say: words }); return; }
      if (type === "widget" && text(props.widget).split("@")[0] === "doc.workflow_field") {
        const config = object(props.config);
        lines.push({ item: { ...object(config.workflow_item), kind: text(config.kind) || text(object(config.workflow_item).kind) || "text",
          label: text(config.label) || text(node.name), writes: text(config.writes), required: config.required === true,
          ...(array(config.options).length ? { options: config.options } : {}), ...(text(config.placeholder) ? { placeholder: config.placeholder } : {}),
          ...(text(config.description) ? { description: config.description } : {}) } });
        return;
      }
      [...array(node.children).map(object)].sort(byPlace).forEach(visit);
    };
    [...array(root.children).map(object)].sort(byPlace).forEach(visit);
    return lines;
  }
  const sections = array(step.sections).map(object);
  const items = sections.length ? sections.flatMap((section) => array(section.items)) : array(step.items);
  return items.map((item) => ({ item: object(item) }));
}

/** The call flow a call script's published definition plays as (schema 2, kind `call`). Pure. */
export function compileCallScript(workflow: { id: string; name?: unknown; description?: unknown; version?: number }, definition: JsonObject): JsonObject {
  const used = new Set<string>();
  const unique = (base: string) => { let candidate = base, n = 2; while (used.has(candidate)) candidate = `${base}_${n++}`.slice(0, 80); used.add(candidate); return candidate; };
  const stepIds = new Set<string>();
  const steps = array(definition.steps).map(object).map((step, index) => {
    let id = flowId(text(step.id), `page_${index + 1}`);
    while (stepIds.has(id)) id = `${id}_${index + 1}`.slice(0, 80);
    stepIds.add(id);
    let said = 0, asked = 0;
    const blocks = pageLines(step).flatMap((line): JsonObject[] => {
      if ("say" in line) return [{ id: unique(`${id}_say_${++said}`.slice(0, 80)), kind: "say", label: "", text: line.say.slice(0, 4000) }];
      const item = line.item, input = INPUTS[text(item.kind)];
      if (!input) return [];
      asked += 1;
      const writes = text(item.writes).replace(/^(params|outputs)\./, "");
      const key = unique(flowId(writes.replace(/[.[\]]+/g, "__"), `q_${asked}`).slice(0, 80));
      const multiline = text(item.kind) === "text" && object(item.presentation).multiline === true;
      const options = ["select", "multi"].includes(input)
        ? array(item.options).map(object).map((option, at) => ({ id: flowId(text(option.value) || text(option.label), `option_${at + 1}`), label: text(option.label || option.value).slice(0, 160),
          ...(text(option.value) ? { value: text(option.value).slice(0, 80) } : {}) })).filter((option) => option.label).slice(0, 60)
        : [];
      if (["select", "multi"].includes(input) && !options.length) return [];
      return [{ id: key, kind: "ask", key, label: text(item.label).slice(0, 300), input: multiline ? "paragraph" : input, options, required: item.required === true,
        placeholder: text(item.placeholder).slice(0, 200), ...(text(item.description) ? { description: text(item.description).slice(0, 1200) } : {}) }];
    });
    return { id, title: text(step.title).slice(0, 300), blocks, next: null as string | null };
  });
  if (!steps.length) steps.push({ id: "page_1", title: "", blocks: [], next: null });
  steps.forEach((step, index) => { step.next = steps[index + 1]?.id ?? null; });
  return {
    schema_version: 2, name: text(workflow.name || definition.name).slice(0, 120) || "Call script", description: text(workflow.description).slice(0, 1000),
    icon: "fa-phone-volume", color: "#2563eb", kind: "call", audience: "staff", start: steps[0]!.id, steps, outcomes: [], entry: {},
    metadata: { call_script_workflow: { id: workflow.id, ...(workflow.version ? { version: workflow.version } : {}) } }
  };
}

/** After a call script is published: the call flow under its id plays the new version. */
export async function publishCallScriptFlow(ctx: PlatformAuthContext, workflow: JsonObject) {
  if (!isCallScript(workflow)) return null;
  const id = text(workflow.id), version = Number(workflow.current_version || 0);
  if (!version) return null;
  const { readDocumentWorkflowVersion } = await import("../../documents/storage.js");
  const stored = await readDocumentWorkflowVersion(ctx.orgId, id, version);
  const definition = object(object(stored).definition);
  if (!array(definition.steps).length) return null;
  const { saveFlow } = await import("../../flows/service.js");
  return saveFlow(ctx, { id, definition: compileCallScript({ id, name: workflow.name, description: workflow.description, version }, definition), publish: true });
}

/** An archived (or restored) call script stops (or starts again) being offered in calls. */
export async function archiveCallScriptFlow(ctx: PlatformAuthContext, workflow: JsonObject, archived = true) {
  if (!isCallScript(workflow)) return;
  const { archiveFlow } = await import("../../flows/service.js");
  await archiveFlow(ctx, text(workflow.id), archived).catch(() => null);
}
