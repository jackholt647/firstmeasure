// Building a workflow and the button that opens it, in test mode, from the shared assistant (docs/architecture/flows.md,
// "Authoring from the assistant"; edit-mode.md, "Test mode"; flows-slots-decisions.md 14a).
//
// A workflow is two things: what it is (a flow, saved here as a draft version) and where people open it (an item in
// a declared slot: which header, toolbar or menu, its label, icon and emphasis). Both go into the person's own edit-mode
// draft. Until they say yes, only they see the button, with a Test pill, and opening it is a test run: the whole flow
// plays and every effect is a dry run. Publishing writes the flow version and the button in one changeset, and is
// refused unless the person's latest message approved it.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { flowDefinitionSchema } from "./contracts.js";
import { canEditFlows, flowFit, readFlow, saveFlow } from "./service.js";

const text = (value: unknown) => String(value ?? "").trim();
const isObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const testMode = () => import("../edit-mode/test-mode.js");

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("authoring_user", "A signed-in user is required to build workflows.");
  if (!canEditFlows(run.ctx) || !hasPermission(run.ctx, "manage_company_settings")) throw forbidden("authoring_denied", "Building workflows and their buttons needs company settings access.");
  return run.ctx;
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name, description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: "manage_company_settings",
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) {
      try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}
const string = { type: "string" };

// ── Approval ────────────────────────────────────────────────────────────────

const YES = /\b(yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|publish|ship it|approve[ds]?|looks good|lgtm|hook it up|sounds good|please do)\b/i;
const NOT_YES = /\b(no|nope|not yet|don't|do not|dont|wait|hold on|hold off|stop|cancel|later|never mind|nevermind|before you)\b/i;
const squash = (value: string) => value.toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Whether the person's message this turn approves publishing, checked on the server from their own words (never the
 * model's say-so): the quote must be in that message, the message must say yes and not no, and the draft must not have
 * changed in this turn (they approve what they tried, not something built a moment ago). Returns the refusal, or null.
 */
export function approvalProblem(run: AgentRun, quote: string): string | null {
  const message = text(run.scratch.userMessage);
  if (!message) return "Publishing needs the person's own yes in this conversation.";
  if (run.scratch.testDraftChanged === true) return "The test draft changed in this turn. Show the person what changed and ask again; publish on their next yes.";
  const said = squash(message), quoted = squash(quote);
  if (!quoted || !said.includes(quoted)) return "approval must quote the person's latest message word for word.";
  if (!YES.test(said) || NOT_YES.test(said)) return "The person's latest message does not approve publishing. Ask them: should I publish this and hook it up?";
  return null;
}

// ── Slots ───────────────────────────────────────────────────────────────────

type Listing = { slot: JsonObject; items: JsonObject[] };

/** The declared slots (with an overlay) and their items as this person would see them with their draft applied. */
async function slotListing(ctx: PlatformAuthContext, filter: { app?: string; slot?: string }): Promise<Listing[]> {
  const { slotDeclarations, slotGroups, slotAccepts, slotLocked } = await import("../platform/slots/registry.js");
  const { slotsForOrganization } = await import("../platform/slots/service.js");
  const { resolveSlot } = await import("../platform/slots/resolve.js");
  const { appDefinition } = await import("../platform/app-experience/registry.js");
  const data = await slotsForOrganization(ctx.orgId) as unknown as { defaults: Record<string, JsonObject[]>; library: Record<string, JsonObject>; overlays: Record<string, JsonObject> };
  const test = await (await testMode()).testView(ctx);
  const out: Listing[] = [];
  for (const declaration of slotDeclarations()) {
    if (declaration.overlay === "none") continue;
    if (filter.slot && declaration.id !== filter.slot) continue;
    if (filter.app && declaration.app !== filter.app && !declaration.app.startsWith(`${filter.app}.`) && !declaration.id.startsWith(filter.app)) continue;
    // Every item, whatever its `when` today (a `when` is who sees it, App experience; it is reported, not applied).
    const defaults = (data.defaults[declaration.id] || []).map((item) => { const { when, ...rest } = item; return { ...rest, ...(when ? { shows_when: true } : {}) }; });
    const draft = test?.slots[declaration.id] || null;
    const resolved = resolveSlot({
      slot: { id: declaration.id, groups: slotGroups(declaration), accepts: slotAccepts(declaration), locked: slotLocked(declaration) },
      defaults: defaults as never, library: (data.library[declaration.id] || null) as never,
      overlay: draft ? null : (data.overlays[declaration.id] || null) as never, draft: draft as never, includeHidden: true
    });
    const tested = new Set(test?.items[declaration.id] || []);
    const app = appDefinition(declaration.app);
    out.push({
      slot: { slot: declaration.id, label: declaration.label.fallback, app: declaration.app, app_title: app?.title || declaration.app, context: declaration.context, style: declaration.style,
        groups: slotGroups(declaration).filter((group) => group.overlay_add !== false && group.id !== "settings").map((group) => group.id),
        runtime_items: (declaration.sources || []).length ? "The app also adds items of its own at runtime; they are not listed." : undefined },
      items: resolved.items.map((item) => {
        const value = item as unknown as JsonObject;
        const action = isObject(value.action) ? value.action : null;
        const label = isObject(value.label) ? text((value.label as JsonObject).fallback) : text(value.label);
        return { item_id: item.id, label, icon: text(value.icon), emphasis: text(value.emphasis) || "default", kind: item.kind, group: item.group, priority: item.priority,
          origin: item.origin, ...(item.hidden ? { hidden: true } : {}), ...(value.shows_when ? { shown_only_sometimes: true } : {}), ...(value.locked ? { restyle_only: true } : {}),
          action: action ? (action.type === "flow" ? { type: "flow", flow_id: action.flow_id } : action.type === "handler" && action.id === "flows.run_view" ? { type: "handler", id: action.id, flow_id: text((action.input || {}).flow_id) } : { type: action.type }) : null, ...(tested.has(item.id) ? { test: true } : {}) };
      })
    });
  }
  return out;
}

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "button";
const random = () => Math.random().toString(36).slice(2, 6);

/** A priority between two neighbours in a group (the midpoint; Settings, 1000, is never reached). */
function priorityNear(items: JsonObject[], anchor: string, side: "before" | "after", group: string) {
  const inGroup = items.filter((item) => item.group === group && Number(item.priority) < 1000).sort((a, b) => Number(a.priority) - Number(b.priority));
  const index = inGroup.findIndex((item) => item.item_id === anchor);
  if (index < 0) return undefined;
  const at = Number(inGroup[index]!.priority);
  const neighbour = side === "after" ? inGroup[index + 1] : inGroup[index - 1];
  const other = neighbour ? Number(neighbour.priority) : side === "after" ? Math.min(999, at + 20) : Math.max(0, at - 20);
  const middle = Math.round((at + other) / 2);
  return middle === at || middle === other ? undefined : middle;
}

async function agentHasTool(run: AgentRun, name: string) {
  const { agentDefinition } = await import("../agents/registry.js");
  const { platformAgentTools } = await import("../agents/platform_tools.js");
  const definition = agentDefinition(run.agentId);
  const tools = typeof definition?.tools === "function" ? definition.tools(run) : definition?.tools || [];
  return [...tools, ...(definition?.platformTools === false ? [] : platformAgentTools)].some((entry) => entry.name === name);
}

/** How to take the person to an item: the navigation tool when this agent has it, else an "open" chip. */
async function showItem(run: AgentRun, slot: JsonObject, itemId: string) {
  const focus = { slot: text(slot.slot), item_id: itemId };
  const target = { app: text(slot.app), ...(text(asObject(run.input.ui_context).projectId) ? { project_id: text(asObject(run.input.ui_context).projectId) } : {}) };
  // platform_navigate is the assistant's own tool (assistant/navigation.ts), not a shared platform tool: ask the agent.
  if (await agentHasTool(run, "platform_navigate")) {
    return { next: "Call platform_navigate with exactly these arguments to take the person to the button and point at it.", platform_navigate: { target: { ...target, focus } } };
  }
  // Until the navigation tool is on this platform: a chip that opens the project (or tells the person where to look).
  const projectId = text(asObject(run.input.ui_context).projectId);
  if (projectId && (slot.context as string[] | undefined)?.includes("project") && run.actions.length < 6) {
    run.actions.push({ label: `Open ${text(slot.app_title) || "it"}`, kind: "project", project_id: projectId, focus });
  }
  return { next: `Tell the person where it is: ${text(slot.app_title)}, ${text(slot.label)}.`, focus };
}
const asObject = (value: unknown): JsonObject => isObject(value) ? value : {};

// ── Tools ───────────────────────────────────────────────────────────────────

const EMPHASES = ["default", "primary", "quiet", "danger"];

export const authoringTools: AgentTool[] = [
  tool("slots_list", "List the places buttons live (slots: app headers, section toolbars, menus) with the items in each as this person sees them, their own test items included (test: true). Filter by app id (e.g. project.materials for the project window's Operations) or by slot id. With neither, lists every slot without its items.", {
    app: { type: "string", description: "An app id or prefix (project.materials, project, portal.viewer)." },
    slot: { type: "string", description: "One slot id." }
  }, [], false, async (run, args) => {
    const ctx = auth(run);
    const app = cleanText(args.app), slot = cleanText(args.slot);
    const listing = await slotListing(ctx, { ...(app ? { app } : {}), ...(slot ? { slot } : {}) });
    if (!app && !slot) return { slots: listing.map((entry) => entry.slot) };
    return { slots: listing.map((entry) => ({ ...entry.slot, items: entry.items })) };
  }),
  tool("slots_draft_item", "Change a button in the person's TEST DRAFT (only they see it, with a Test pill, until published): add a button that opens a flow, restyle one (label, icon, emphasis, tooltip), move it, hide or show it, or remove a button the draft added. Checked against the slot's rules; returns problems to fix. Never publishes.", {
    slot: { type: "string", description: "The slot id from slots_list." },
    change: { type: "string", enum: ["add", "restyle", "move", "hide", "show", "remove"] },
    item_id: { type: "string", description: "The item to change (not for add)." },
    label: { type: "string", description: "Button text, plain, at most 40 characters." },
    icon: { type: "string", description: "A Font Awesome icon name like fa-clipboard-check." },
    emphasis: { type: "string", enum: EMPHASES },
    tooltip: string,
    flow_id: { type: "string", description: "add: the flow the button opens (from flows_save_draft or flows_list)." },
    opens: { type: "string", enum: ["run", "answers"], description: "add: \"run\" (default) plays the flow; \"answers\" shows the latest finished run of the flow about the slot's visit, project or contact, read-only (a \"View dispo\" button)." },
    after: { type: "string", description: "add or move: put it after this item id." },
    before: { type: "string", description: "add or move: put it before this item id." }
  }, ["slot", "change"], true, async (run, args) => {
    const ctx = auth(run);
    const slotId = cleanText(args.slot), change = cleanText(args.change);
    const [listing] = await slotListing(ctx, { slot: slotId });
    if (!listing) return toolError(`${slotId} is not a slot buttons can be added to. Use slots_list.`);
    const target = `slot:${slotId}`;
    const items = listing.items;
    const label = cleanText(args.label), icon = cleanText(args.icon), emphasis = cleanText(args.emphasis), tooltip = cleanText(args.tooltip);
    if (label && (label.length > 40 || /[<>]/.test(label))) return toolError("A label is plain text of at most 40 characters.");
    if (icon && !/^fa-[a-z0-9-]{1,40}$/.test(icon)) return toolError("icon is a Font Awesome name like fa-clipboard-check.");
    if (emphasis && !EMPHASES.includes(emphasis)) return toolError(`emphasis is one of ${EMPHASES.join(", ")}.`);
    const anchor = cleanText(args.after) || cleanText(args.before), side = cleanText(args.after) ? "after" as const : "before" as const;
    const ops: Array<{ target: string; op: "set" | "unset"; path: string[]; value?: never }> = [];
    const set = (path: string[], value: unknown) => ops.push({ target, op: "set", path, value: value as never });
    let itemId = cleanText(args.item_id);
    const existing = items.find((item) => item.item_id === itemId);
    const added = (id: string) => id.startsWith("org:");
    const field = (id: string, name: string) => added(id) ? ["added", `@${id}`, name] : ["changes", id, name];

    if (change === "add") {
      const flowId = cleanText(args.flow_id);
      if (!label || !flowId) return toolError("add needs label and flow_id.");
      const flow = await readFlow(ctx.orgId, flowId, { latest: true }).catch(() => null);
      if (!flow) return toolError(`There is no flow ${flowId}. Save it with flows_save_draft first.`);
      const group = (anchor && items.find((item) => item.item_id === anchor)?.group) || (listing.slot.groups as string[])[0];
      const priority = anchor ? priorityNear(items, anchor, side, text(group)) : undefined;
      itemId = `org:${slug(label)}_${random()}`;
      const shownIcon = icon || flow.icon || "";
      // An added button gives way like the built-in ones: icon only when its slot has less than 640 px (a phone), so it
      // never pushes Settings out of a header that does not overflow (found on dev at 375 px, 2026-11-29).
      set(["added", `@${itemId}`], { id: itemId, kind: "button", label, ...(shownIcon ? { icon: shownIcon, presentation: [{ below: 640, show: "icon" }] } : {}), ...(emphasis ? { emphasis } : {}), ...(tooltip ? { tooltip } : {}),
        ...(group ? { group } : {}), ...(priority !== undefined ? { priority } : {}), action: cleanText(args.opens) === "answers" ? { type: "handler", id: "flows.run_view", input: { flow_id: flowId } } : { type: "flow", flow_id: flowId } });
    } else {
      if (!existing) return toolError(`${slotId} has no item ${itemId || "(none given)"}. Use slots_list.`);
      if (change === "restyle") {
        if (!label && !icon && !emphasis && !tooltip) return toolError("restyle needs a label, icon, emphasis or tooltip.");
        if (label) set(field(itemId, "label"), label);
        if (icon) set(field(itemId, "icon"), icon);
        if (emphasis) set(field(itemId, "emphasis"), emphasis);
        if (tooltip) set(field(itemId, "tooltip"), tooltip);
      } else if (change === "move") {
        if (!anchor) return toolError("move needs after or before.");
        const group = text(items.find((item) => item.item_id === anchor)?.group);
        const priority = priorityNear(items.filter((item) => item.item_id !== itemId), anchor, side, group);
        if (priority === undefined) return toolError("There is no room there; move it next to another item.");
        set(field(itemId, "priority"), priority);
        if (group && group !== existing.group) set(field(itemId, "group"), group);
      } else if (change === "hide" || change === "show") {
        set(field(itemId, "hidden"), change === "hide");
      } else if (change === "remove") {
        if (!added(itemId)) return toolError("Only buttons the organization added can be removed; hide a built-in one instead.");
        ops.push({ target, op: "unset", path: ["added", `@${itemId}`] });
      } else return toolError("change is add, restyle, move, hide, show or remove.");
    }

    // Check the slot as it would be, before saving the draft, so the model fixes problems now rather than at publish.
    const { applyOps } = await import("../edit-mode/ops.js");
    const { readSlotOverlay } = await import("../platform/slots/store.js");
    const { validateSlotOverlay } = await import("../platform/slots/validate.js");
    const { organizationSlotChecks } = await import("../platform/slots/service.js");
    const tm = await testMode();
    const current = (await tm.testView(ctx))?.slots[slotId] ?? (await readSlotOverlay(ctx.orgId, slotId).then((stored) => stored ? { added: stored.added, changes: stored.changes } : null));
    const next = applyOps(current as never, ops.map((op, index) => ({ ...op, id: `check${index}` })), target);
    const checked = validateSlotOverlay(slotId, next, await organizationSlotChecks(ctx.orgId, slotId));
    if (!checked.ok) return { ok: false, problems: checked.problems };
    await tm.changeTestDraft(ctx, ops);
    run.scratch.testDraftChanged = true;
    run.changeLog.push(`In test mode: ${change === "add" ? `added "${label}" to ${text(listing.slot.label)}` : `${change} ${itemId} in ${text(listing.slot.label)}`}.`);
    return { ok: true, test: true, slot: slotId, item_id: change === "remove" ? null : itemId, show: change === "remove" || change === "hide" ? null : await showItem(run, listing.slot, itemId) };
  }),
  tool("flows_save_draft", "Save a COMPLETE flow definition as a DRAFT version in the person's test draft (new flow_id to create one). Nobody else plays it: only a Test button in their draft opens it, as a test run whose effects are dry runs. Start from flows_get when changing a flow. Returns validation errors to fix.", {
    flow_id: { type: "string", description: "Lowercase letters, numbers, _ . -; omit to create a new flow." },
    definition: { type: "string", description: "The full flow definition as a JSON string." },
    change_note: { type: "string", description: "One plain-language sentence describing the change." }
  }, ["definition"], true, async (run, args) => {
    const ctx = auth(run);
    const parsed = flowDefinitionSchema.safeParse(parseJsonArg(args.definition, "definition"));
    if (!parsed.success) return { ok: false, errors: parsed.error.issues.slice(0, 14).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`) };
    const id = cleanText(args.flow_id).toLowerCase() || `flow_${slug(parsed.data.name)}_${random()}`;
    if (!/^[a-z0-9_.-]{1,80}$/.test(id)) return toolError("flow_id uses lowercase letters, numbers, dots, dashes and underscores.");
    const current = await readFlow(ctx.orgId, id, { latest: true }).catch(() => null);
    const saved = await saveFlowInTestDraft(ctx, { id, definition: parsed.data, newFlowStyle: true, ...(current && current.version ? { expected_version: current.version } : {}) });
    run.scratch.testDraftChanged = true;
    run.changeLog.push(cleanText(args.change_note) || `In test mode: saved the workflow "${saved.name}".`);
    // A preview card in the conversation: a tap opens the assistant's large view with the workflow's editor beside it.
    const others = run.renders.filter((render) => !(asObject(render).type === "preview" && asObject(render).flow_id === saved.id));
    run.renders.splice(0, run.renders.length, ...others, { type: "preview", kind: "flow", flow_id: saved.id, version: saved.version, title: String(saved.name || "").slice(0, 80), test: true });
    return { ok: true, test: true, flow_id: saved.id, version: saved.version, warnings: flowFit(parsed.data).map((issue) => (issue as { message?: string }).message || issue).slice(0, 8),
      next: "Put it where people open it: slots_list, then slots_draft_item change add with this flow_id." };
  }),
  tool("test_mode_list", "What the person's test draft holds now: flow versions and buttons it would publish (and any other edit-mode changes they made).", {}, [], false, async (run) => {
    const ctx = auth(run);
    return await (await testMode()).describeTestDraft(ctx) as unknown as JsonObject;
  }),
  tool("test_mode_publish", "Publish the person's whole test draft (the flow and its button together, one changeset) so everyone it is for sees it. ONLY after the person's latest message explicitly says yes to publishing; quote their words. Refused otherwise, and refused if the draft changed in this turn.", {
    approval: { type: "string", description: "The person's words in their latest message that approve publishing, quoted exactly." }
  }, ["approval"], true, async (run, args) => {
    const ctx = auth(run);
    const quote = cleanText(args.approval);
    const problem = approvalProblem(run, quote);
    if (problem) return toolError(problem);
    const tm = await testMode();
    const summary = await tm.describeTestDraft(ctx);
    if (summary.empty) return toolError("The test draft is empty: there is nothing to publish.");
    const who = text(run.userName) || text((ctx.identity as JsonObject | undefined)?.email) || ctx.userId;
    const result = await tm.publishTestDraft(ctx, { note: `Approved in the assistant by ${who}: "${quote.slice(0, 120)}"` });
    run.changeLog.push(`Published the test draft (${summary.changes.length} change${summary.changes.length === 1 ? "" : "s"}), approved by ${who}.`);
    return { ok: true, changeset_id: result.changeset?.id || null, approved_by: who, published: summary.changes };
  }),
  tool("test_mode_discard", "Throw away the person's whole test draft (test buttons and the draft flow versions they open). Saved flow versions stay in the flow's history.", {}, [], true, async (run) => {
    const ctx = auth(run);
    const result = await (await testMode()).discardTestDraft(ctx);
    run.scratch.testDraftChanged = true;
    run.changeLog.push("Discarded the test draft.");
    return { ok: true, ...result };
  })
];

/**
 * Saves a flow as an unpublished version and points the person's test draft at it: flows_save_draft, and the flow editor
 * in the assistant's large view (`test_draft` on the flows API, global-assistant.md "Large view"). Nobody else plays it
 * until the draft is published with the person's yes.
 */
export async function saveFlowInTestDraft(ctx: PlatformAuthContext, input: { id?: string; definition?: unknown; expected_version?: number; newFlowStyle?: boolean }) {
  const { authoringAccess } = await import("../edit-mode/access.js");
  if (!authoringAccess(ctx).allowed) throw forbidden("flows_test_draft", "Changing a workflow in test mode needs company settings.");
  const saved = await saveFlow(ctx, { ...input, publish: false });
  await (await testMode()).changeTestDraft(ctx, [{ target: `flowdef:${saved.id}`, op: "set", path: ["version"], value: saved.version }]);
  return saved;
}

export const authoringInstructions = `## Building a workflow and its button (test mode)
A workflow needs two things: WHAT it is (a flow) and WHERE people open it (a button in a slot: which app, which header, toolbar or menu, its label and icon). People rarely say where. When they don't, propose a place in one sentence ("I'll put a Roof check button in the project's Operations header, after Schedule. OK?") or ask; use slots_list to see the places and what is in them. Never pick a business rule for them (who may see it, when it applies): those are settings and data they choose.
How to do it (how-to build_workflow_with_button):
1. flows_guide, then flows_save_draft with the whole flow. 2. slots_list for the app, then slots_draft_item change add with the flow_id. 3. Take them there: call platform_navigate with what slots_draft_item returns (it minimizes a project window rather than closing it), or tell them where to look. 4. Say: "I added the button and the workflow in test mode. Only you see it, marked Test. Try it out: it walks the whole workflow but changes nothing." 5. Ask: "Should I publish this and hook it up?" 6. Only when their next message says yes, test_mode_publish quoting their words. Changes they ask for after trying it go into the same draft (flows_save_draft again, slots_draft_item restyle or move); then ask again. test_mode_discard if they don't want it.
Every flows_save_draft puts a preview card for the workflow under your reply: tapping it opens the large view, the conversation on the left and the workflow (editable) on the right. When you have built or changed one, offer it in a few words, e.g. "I have a preview of it. Do you want to view it?"; never paste the definition. The person may edit it there themselves: always start a change from flows_get.`;

/** The listing is used by tests too. */
export { slotListing };
