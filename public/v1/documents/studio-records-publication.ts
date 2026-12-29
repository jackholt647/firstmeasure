// studio.records.*: what the cards and menus of Template Studio do to a whole record, published for the assistant
// and outside agents (studio-records.ts). Each kind checks its own access, so the actions
// name no permission of their own.

import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { badRequest, forbidden } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import type { JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { changeStudioRecord, listStudioRecords, STUDIO_RECORD_CHANGES, STUDIO_RECORD_KINDS, studioRecordChanges, studioRecordVersions } from "./studio-records.js";

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
const kind = z.enum(STUDIO_RECORD_KINDS), id = z.string().trim().min(1).max(160);
const record = z.object({ kind, id: z.string(), name: z.string(), status: z.enum(["active", "archived"]), tags: z.array(z.string()), has_draft: z.boolean(), is_default: z.boolean().optional(), in: z.string().optional(), updated_at: z.string() }).strict();
const listInput = z.object({ kind, archived: z.boolean().optional().describe("The ones put away instead of those in use."), project_id: z.string().trim().max(160).optional().describe("For kind document: whose documents.") }).strict();
const versionsInput = z.object({ kind, id }).strict();
const changeInput = z.object({
  kind, id, change: z.enum(STUDIO_RECORD_CHANGES),
  name: z.string().trim().min(1).max(120).optional().describe("rename: the new name; duplicate: the copy's name."),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional().describe("tags: every tag it should have now; an empty list takes them all off."),
  version: z.string().trim().max(20).optional().describe("restore_version: a version from studio.records.versions."),
  folder: z.string().trim().max(160).optional().describe("move: the folder's name or id."),
  confirmed: z.literal(true).optional().describe("delete: the person said to delete this one for good. It cannot be brought back.")
}).strict();
const can = STUDIO_RECORD_KINDS.map((entry) => `${entry}: ${studioRecordChanges[entry].join(", ")}`).join("; ");

const person = (ctx: PublicationContext) => { if (!ctx.auth) throw forbidden("studio_records_person", "A signed-in user is required for this."); return ctx.auth; };
const parsed = <T extends z.ZodTypeAny>(schema: T) => (value: unknown) => { const result = schema.safeParse(value); if (!result.success) throw badRequest("studio_record_input", result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" ")); };

let registered = false;
export function registerStudioRecordsPublication() {
  if (registered) return;
  registered = true;
  const shared = { version: "1", domain: "documents", implementation: backendImplementationDigest(), executionKinds: ["api", "agent"] as ("api" | "agent")[], policy: { scopes: ["organization"] as "organization"[], permissions: [] } };
  registerAction({ ...shared, id: "studio.records.list", effect: "read", idempotency: "none", inputSchema: json(listInput), outputSchema: json(z.object({ records: z.array(record) }).strict()), validateInput: parsed(listInput),
    description: "Everything of one kind that a visual editor opens: document templates, marketing designs, a project's documents, documents kept in folders, marketing pieces, presentations, themes, website and customer portal pages, forms, workflows, call scripts, staff workflows and message templates. Each with its name, tags, whether it has unpublished changes and whether it is the default for its kind.",
    execute: async (ctx, _target, value) => { const input = listInput.parse(value); return { records: await listStudioRecords(person(ctx), input.kind, input) }; } });
  registerAction({ ...shared, id: "studio.records.versions", effect: "read", idempotency: "none", inputSchema: json(versionsInput), outputSchema: json(z.object({ record, versions: z.array(z.object({ version: z.string(), saved_at: z.string(), saved_by: z.string(), current: z.boolean() }).strict()) }).strict()), validateInput: parsed(versionsInput),
    description: "The earlier versions of one record, newest first: when each was saved and by whom. Go back to one with studio.records.change restore_version.",
    execute: async (ctx, _target, value) => { const input = versionsInput.parse(value); return studioRecordVersions(person(ctx), input.kind, input.id); } });
  registerAction({ ...shared, id: "studio.records.change", effect: "write", idempotency: "required", inputSchema: json(changeInput), outputSchema: json(z.object({ change: z.string(), was: record, record }).strict()), validateInput: parsed(changeInput),
    description: `Do to a whole record what its card's menu does: rename, tags, duplicate (a copy of its own), archive (put away; restore brings it back), discard_draft (drop unpublished changes), restore_version (an earlier version becomes its draft, live only once published; a job's or a folder's document changes at once), make_default (the one new documents of its kind start from), move (to another folder), delete (for good, only for what has no archive, with confirmed). What each kind takes: ${can}. Its contents are changed with that kind's own tools; publishing and sending are not done here.`,
    execute: async (ctx, _target, value) => {
      const input = changeInput.parse(value);
      if (input.change === "delete" && input.confirmed !== true) throw badRequest("studio_record_delete_confirm", "Deleting cannot be undone. Ask the person first, then pass confirmed.");
      return changeStudioRecord(person(ctx), input.kind, input.id, input.change, input);
    } });
}
