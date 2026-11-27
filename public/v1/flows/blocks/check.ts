import { z } from "zod";
import type { JsonObject } from "../../platform/storage.js";
import { registerBlockView } from "../effects.js";
import { envelope, registerBlockKind } from "./registry.js";

/**
 * The `check` block (docs/architecture/flows.md, mapping table; decision 1): one step of a published checks read,
 * such as closeout's `project-closeout.checks` (its steps a–g): the status, why, and what is missing. It warns and
 * never blocks: it collects nothing and a step with a failing check can always be left. It is read on the server as
 * the person each time its step is shown (so a later step counts what an earlier one did), through the publication
 * layer; a read the person may not make shows as unavailable. Renderer: `libraries/flows/blocks/check.js`.
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
export const checkBlock = z.object({ ...envelope, kind: z.literal("check"),
  /** A published read returning `{ steps: [{ id, title, status, summary, rows, missing }] }`. */
  read: z.string().trim().regex(/^[a-z0-9-]+\.[a-z0-9_-]+$/i, "Name a published read as provider.export.").default("project-closeout.checks"),
  args: z.record(z.unknown()).default({}),
  /** The id of the step in that read this block shows. */
  check: z.string().trim().min(1).max(80)
}).strict();
export type CheckBlock = z.infer<typeof checkBlock>;

registerBlockKind({ kind: "check", family: "check", title: "Check", description: "Shows one check from a published checks read (status, why, what is missing). Warns, never blocks.",
  schema: checkBlock, collects: false, value: () => null, audiences: ["staff"], needs: { record: "project" }, effects: "none" });

type CheckView = { status: "ok" | "warning" | "unavailable"; title: string; summary: string; rows: JsonObject[]; missing: string[] };
const unavailable = (summary: string): { result: CheckView } => ({ result: { status: "unavailable", title: "", summary, rows: [], missing: [] } });

registerBlockView("check", async (block, ctx) => {
  const projectId = text(ctx.project.id);
  if (!projectId) return unavailable("This check needs the run's project.");
  const [provider, exportName] = text(block.read).split(".");
  const { userPublicationContext } = await import("../../platform/publication/context.js");
  const { readPublishedData } = await import("../../platform/publication/providers.js");
  const result = await readPublishedData(userPublicationContext(ctx.auth, { projectId }), { provider: provider!, export: exportName!,
    target: { scope: "project", organizationId: ctx.auth.orgId, projectId }, ...(Object.keys(object(block.args)).length ? { args: object(block.args) } : {}) }).catch(() => null);
  if (!result || result.status !== "ready") return unavailable(result && "message" in result ? text(result.message) : "This check could not be read.");
  const step = (Array.isArray(object(result.value).steps) ? object(result.value).steps as unknown[] : []).map(object).find((entry) => text(entry.id) === text(block.check));
  if (!step) return unavailable(`The check "${text(block.check)}" is not in ${text(block.read)}.`);
  const status = ["ok", "warning", "unavailable"].includes(text(step.status)) ? text(step.status) as CheckView["status"] : "warning";
  return { result: { status, title: text(step.title), summary: text(step.summary), rows: (Array.isArray(step.rows) ? step.rows : []).map(object).slice(0, 40),
    missing: (Array.isArray(step.missing) ? step.missing : []).map(text).slice(0, 20) } };
});
