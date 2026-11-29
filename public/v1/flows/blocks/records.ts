import { z } from "zod";
import { hasPermission } from "../../platform/auth.js";
import { badRequest, forbidden } from "../../platform/errors.js";
import { readDocument, type JsonObject } from "../../platform/storage.js";
import { fromAnswers, registerBlockServer, type LeaveContext } from "../effects.js";
import { envelope, registerBlockKind } from "./registry.js";

/**
 * Record blocks: find or make the run's contact and project (staff only). Each is an effect keyed by its input
 * (effects.ts): leaving the step again with the same answers reuses what was found or made; changed answers update the
 * record this block made on this run (`made: true` on every later effect of the block), never make a second one. Renderer: `libraries/flows/blocks/records.js`.
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

export const contactBlock = z.object({ ...envelope, kind: z.literal("contact"), mode: z.enum(["find", "create", "find_or_create"]).default("find_or_create"),
  from: z.record(z.string().trim().max(200)).default({}) }).strict();
export const projectBlock = z.object({ ...envelope, kind: z.literal("project"), mode: z.enum(["find", "create_lead", "create_project", "find_or_create_lead"]).default("create_lead"),
  from: z.record(z.string().trim().max(200)).default({}), template_id: z.string().trim().max(120).optional() }).strict();
export type ContactBlock = z.infer<typeof contactBlock>;
export type ProjectBlock = z.infer<typeof projectBlock>;

registerBlockKind({ kind: "contact", family: "records", title: "Contact", description: "Finds or makes the run's contact from the answers.", schema: contactBlock, collects: false,
  value: () => null, audiences: ["staff"], needs: {}, effects: "authored" });
registerBlockKind({ kind: "project", family: "records", title: "Project", description: "Finds the run's project, or makes a lead (through intake) or a project.", schema: projectBlock, collects: false,
  value: () => null, audiences: ["staff"], needs: {}, effects: "authored" });

async function contactRecord(org: string, id: string) {
  if (!id) return {};
  const { readContact } = await import("../../contacts/records.js");
  return object(await readContact(org, id).catch(() => ({})));
}
export async function projectRecord(org: string, id: string) {
  if (!id) return {};
  const document = await readDocument(org, "projects", id).catch(() => null);
  return document ? { id: document.id, revision: document.revision, ...object(document.data) } : {};
}
export { contactRecord };

registerBlockServer("contact", { async onLeave(ctx: LeaveContext) {
  const block = ctx.block as unknown as ContactBlock, { auth, loaded } = ctx;
  const fields = fromAnswers(block.from, ctx.context());
  const key = ctx.key({ mode: block.mode, fields });
  if (ctx.ran(key)) return;
  const records = await import("../../contacts/records.js");
  const previous = ctx.previous(), made = previous?.result.made === true ? text(previous.result.record_id) : "";
  if (block.mode !== "create") {
    if (loaded.contact.id) { ctx.record(key, { record_id: text(loaded.contact.id), action: "reused" }); return; }
    const match = (await records.findExactMatches(auth.orgId, fields))[0];
    if (match) { loaded.contact = object(match); loaded.run.contact_id = text(loaded.contact.id); ctx.record(key, { record_id: loaded.run.contact_id, action: "found" }); return; }
    if (block.mode === "find") throw badRequest("flow_contact_not_found", "No contact has that email or phone.");
  } else if (made) {
    // Back, changed answers, Next: the contact this run made is updated, never made twice.
    await records.updateContact(auth.orgId, made, fields);
    loaded.contact = await contactRecord(auth.orgId, made); loaded.run.contact_id = made;
    ctx.record(key, { record_id: made, action: "updated", made: true });
    return;
  }
  if (!hasPermission(auth, "manage_projects")) throw forbidden("flow_contact_create_denied", "Making a contact needs project access.");
  loaded.contact = object(await records.createContact(auth.orgId, { ...fields, branch_ids: [auth.branchId || "default"] }));
  loaded.run.contact_id = text(loaded.contact.id);
  ctx.record(key, { record_id: loaded.run.contact_id, action: "created", made: true });
}, async preview(ctx: LeaveContext) {
  // Test run: an exact match is looked up (a read), nothing is made or changed.
  const block = ctx.block as unknown as ContactBlock, { auth, loaded } = ctx;
  const fields = fromAnswers(block.from, ctx.context());
  const key = ctx.key({ mode: block.mode, fields });
  if (ctx.ran(key)) return;
  const named = text(fields.name || fields.email || fields.phone) || "the answers";
  if (loaded.contact.id) { ctx.record(key, { dry_run: true, would: "use_contact", record_id: text(loaded.contact.id), summary: `Would use ${text(loaded.contact.name) || "this run's contact"}.` }); return; }
  const records = await import("../../contacts/records.js");
  const match = block.mode === "create" ? null : (await records.findExactMatches(auth.orgId, fields).catch(() => []))[0] as Record<string, unknown> | undefined;
  if (match) { ctx.record(key, { dry_run: true, would: "use_contact", record_id: text(match.id), summary: `Would use the existing contact ${text(match.name) || named}.` }); return; }
  ctx.record(key, { dry_run: true, would: block.mode === "find" ? "find_contact" : "create_contact", fields: Object.keys(fields),
    summary: block.mode === "find" ? `Would look for a contact matching ${named} (none matches now).` : `Would create a contact for ${named}.` });
} });

registerBlockServer("project", { async onLeave(ctx: LeaveContext) {
  const block = ctx.block as unknown as ProjectBlock, { auth, loaded } = ctx;
  const fields = fromAnswers(block.from, ctx.context());
  const key = ctx.key({ mode: block.mode, fields, template_id: block.template_id || "" });
  if (ctx.ran(key)) return;
  const creates = block.mode === "create_project" || block.mode === "create_lead";
  if (loaded.project.id && !creates) { ctx.record(key, { record_id: text(loaded.project.id), action: "reused" }); return; }
  if (block.mode === "find") throw badRequest("flow_project_not_found", "This run has no project to work on.");
  const previous = ctx.previous(), made = previous?.result.made === true ? text(previous.result.record_id) : "";
  if (made) {
    // The lead or project this run made is kept; changed answers update its title, address and summary.
    const patch = Object.fromEntries(["title", "address", "summary"].filter((field) => fields[field] !== undefined && text(fields[field]) !== text(loaded.project[field])).map((field) => [field, text(fields[field])]));
    if (Object.keys(patch).length) { const { patchProjectDocument } = await import("../../work/automations/builtins.js"); await patchProjectDocument(auth.orgId, made, patch); }
    loaded.project = await projectRecord(auth.orgId, made); loaded.run.project_id = made;
    ctx.record(key, { record_id: made, action: Object.keys(patch).length ? "updated" : "reused", made: true });
    return;
  }
  if (!hasPermission(auth, "manage_projects")) throw forbidden("flow_project_create_denied", "Making a project needs project access.");
  const branchId = auth.branchId || "default";
  if (block.mode === "create_project") {
    const { createProject } = await import("../../projects/create.js");
    const document = await createProject(auth.orgId, { data: { branch_id: branchId, title: text(fields.title || fields.address) || "New project", address: text(fields.address), summary: text(fields.summary) },
      ...(block.template_id ? { scope_template_id: block.template_id } : {}) });
    if (loaded.contact.id) {
      const { setProjectContactLinks, refreshProjections } = await import("../../contacts/records.js");
      await setProjectContactLinks(auth.orgId, document.id, [{ contact_id: text(loaded.contact.id), role: "", primary: true }]);
      await refreshProjections(auth.orgId, [document.id]);
    }
    loaded.project = await projectRecord(auth.orgId, document.id);
  } else {
    // A lead through canonical intake: routing and lead.received run, recorded as entered by this person.
    const { receiveLead } = await import("../../leads/receive.js");
    const result = await receiveLead(auth.orgId, { branch_id: branchId, source: { kind: "manual_lead", provider: loaded.definition.name, entered_by_user_id: auth.userId, flow_id: loaded.run.flow_id, flow_run_id: loaded.run.id },
      contacts: loaded.contact.id ? [{ contact_id: text(loaded.contact.id) }] as never : [], address: text(fields.address), title: text(fields.title), summary: text(fields.summary),
      notification: false });
    loaded.project = await projectRecord(auth.orgId, text(object(result.project).id));
  }
  loaded.run.project_id = text(loaded.project.id);
  ctx.record(key, { record_id: loaded.run.project_id, action: "created", made: true });
}, async preview(ctx: LeaveContext) {
  const block = ctx.block as unknown as ProjectBlock, { loaded } = ctx;
  const fields = fromAnswers(block.from, ctx.context());
  const key = ctx.key({ mode: block.mode, fields, template_id: block.template_id || "" });
  if (ctx.ran(key)) return;
  const where = text(fields.address || fields.title);
  const creates = block.mode === "create_project" || block.mode === "create_lead";
  if (loaded.project.id && !creates) { ctx.record(key, { dry_run: true, would: "use_project", record_id: text(loaded.project.id), summary: `Would work on ${text(loaded.project.title || loaded.project.address) || "this project"}.` }); return; }
  const summary = block.mode === "create_lead" ? `Would create a new lead${where ? ` at ${where}` : ""}.` : block.mode === "create_project" ? `Would create a project${where ? ` at ${where}` : ""}.` : "Would look for this run's project.";
  ctx.record(key, { dry_run: true, would: block.mode, fields: Object.keys(fields), summary });
} });
