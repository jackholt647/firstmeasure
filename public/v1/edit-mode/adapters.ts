import type { PlatformAuthContext } from "../platform/auth.js";
import { slotDeclaration } from "../platform/slots/registry.js";
import type { JsonObject } from "./ops.js";
import { registerEditTarget, uiOverlayTarget, type EditTargetAdapter } from "./targets.js";

/**
 * The target adapters for the two libraries edit mode edits today (docs/architecture/edit-mode.md, "As built"), kept
 * here so the slot library's and the flow library's own files stay as they are:
 *
 * - `slot:<slot id>`: the organization's overlay in `platform_slot_overlays`, written by the slot library's one writer
 *   (`saveSlotOverlay`); the library default is the config library kind `slot_overlay`. Checks are the overlay save's
 *   checks plus the publisher's own right to run each action and the flow being published.
 * - `flow:<flow id>` and `flows:<kind>`: presentation overrides (`{ id?, params?, surfaces? }`, flows.md) kept in edit
 *   mode's `ui_overlays`, checked by the flow library's `presentationIssues`. No library destination yet.
 */

const text = (value: unknown) => String(value ?? "").trim();
const isObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const overlayValue = (stored: { added?: unknown; changes?: unknown } | null) => {
  if (!stored) return null;
  const value: JsonObject = {};
  if (Array.isArray(stored.added) && stored.added.length) value.added = stored.added as JsonObject[];
  if (isObject(stored.changes) && Object.keys(stored.changes).length) value.changes = stored.changes;
  return Object.keys(value).length ? value : null;
};

/** What only the publisher's own rights decide: each added button's action, and its flow being published. */
async function publisherProblems(ctx: PlatformAuthContext, value: JsonObject) {
  const problems: string[] = [];
  const { authorizeAction } = await import("../platform/publication/actions.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { initializePublication } = await import("../platform/publication/bootstrap.js");
  const { readHead } = await import("../flows/storage.js");
  const { libraryData } = await import("../config-library/library.js");
  initializePublication();
  for (const item of (Array.isArray(value.added) ? value.added : []) as JsonObject[]) {
    const action = isObject(item.action) ? item.action : null;
    if (!action) continue;
    if (action.type === "action") {
      try {
        await authorizeAction(userPublicationContext(ctx, { mode: "command" }), { action: text(action.action_id), target: { scope: "organization", organizationId: ctx.orgId } } as never);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 403 || status === 404) problems.push(`You may not run ${text(action.action_id)}, so a button cannot run it for others.`);
      }
    }
    if (action.type === "flow") {
      const id = text(action.flow_id);
      const head = await readHead(ctx.orgId, id).catch(() => null);
      if (head && !head.published_version && !libraryData("flow_template", id)) problems.push(`The flow ${id} is not published.`);
    }
  }
  return problems;
}

function slotAdapter(): EditTargetAdapter {
  const slots = () => import("../platform/slots/service.js");
  return {
    prefix: "slot",
    label(id) { return slotDeclaration(id)?.label?.fallback || id; },
    async exists(_ctx, id) {
      const slot = slotDeclaration(id);
      return !!slot && slot.overlay !== "none";
    },
    async read(orgId, id) {
      const { readSlotOverlay } = await import("../platform/slots/store.js");
      const stored = await readSlotOverlay(orgId, id);
      return { value: overlayValue(stored), revision: stored?.revision || 0 };
    },
    async check(ctx, id, value) {
      const { validateSlotOverlay } = await import("../platform/slots/validate.js");
      const checked = validateSlotOverlay(id, value, await (await slots()).organizationSlotChecks(ctx.orgId));
      return [...(checked.ok ? [] : checked.problems), ...(await publisherProblems(ctx, value))];
    },
    async write(ctx, id, value, expected) {
      const saved = await (await slots()).saveSlotOverlay({ orgId: ctx.orgId, slotId: id, overlay: value, expectedRevision: expected, userId: ctx.userId });
      return { revision: saved.revision };
    },
    library: {
      async read(id) {
        const { libraryEntry } = await import("../config-library/library.js");
        const entry = libraryEntry<{ added?: unknown; changes?: unknown }>((await slots()).SLOT_OVERLAY_KIND, id);
        return { value: overlayValue(entry?.data || null), revision: entry?.revision || 0 };
      },
      async write(caller, id, value, expected, note) {
        const { saveEntry, deleteEntry } = await import("../config-library/writes.js");
        const kind = (await slots()).SLOT_OVERLAY_KIND;
        if (value === null) { await deleteEntry({ kind, id, expected_revision: expected, note }, caller.author); return { revision: expected + 1 }; }
        const saved = await saveEntry({ kind, id, data: { slot: id, added: value.added || [], changes: value.changes || {} }, expected_revision: expected, note }, caller.author);
        return { revision: saved.entry.revision };
      }
    }
  };
}

const FLOW_KINDS = ["workflow", "call"];
async function presentationProblems(value: JsonObject) {
  const { presentationIssues } = await import("../flows/styles.js");
  return presentationIssues(value).map((issue) => `${issue.path || "presentation"}: ${issue.message}`);
}

let registered = false;
export function registerEditModeAdapters() {
  if (registered) return;
  registered = true;
  registerEditTarget(slotAdapter());
  registerEditTarget(uiOverlayTarget({
    prefix: "flow",
    label: (id) => id,
    async exists(ctx, id) {
      const { readHead } = await import("../flows/storage.js");
      const { libraryData } = await import("../config-library/library.js");
      return !!(await readHead(ctx.orgId, id).catch(() => null)) || !!libraryData("flow_template", id);
    },
    check: (_ctx, _id, value) => presentationProblems(value)
  }));
  registerEditTarget(uiOverlayTarget({
    prefix: "flows",
    label: (id) => (id === "call" ? "All call scripts" : "All workflows"),
    exists: (_ctx, id) => FLOW_KINDS.includes(id),
    check: (_ctx, _id, value) => presentationProblems(value)
  }));
}

