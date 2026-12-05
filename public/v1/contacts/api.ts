import { userPublicationContext } from "../platform/publication/context.js";
import { readFields } from "../custom_fields/records.js";
import type { FastifyInstance } from "fastify";
import { hasPermission, requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { readDocument } from "../platform/storage.js";
import { assertManageBranches, assertSeeBranches, branchScope } from "../workforce/branch-scope.js";
import { contactSettings, saveContactSettings, contactOptions } from "./service.js";
import { contactProjectIds, createContact, findExactMatches, listContacts, readContact, saveProjectContacts, updateContact, type ContactRecord } from "./records.js";
import { text, asObject } from "./contracts.js";

// A contact with no branches is visible in every branch (docs/architecture/contacts.md).
function visibleBranches(ctx: PlatformAuthContext) { const scope = branchScope(ctx); return scope.restricted_view ? scope.visible_branch_ids : null; }
function assertVisible(ctx: PlatformAuthContext, contact: ContactRecord) { if (contact.branch_ids.length) assertSeeBranches(branchScope(ctx), contact.branch_ids); }
function assertManageable(ctx: PlatformAuthContext, branchIds: string[]) { if (branchIds.length) assertManageBranches(branchScope(ctx), branchIds); }
const params = (request: { params: unknown }) => asObject(request.params);

export function registerContactRoutes(app: FastifyInstance) {
  app.get("/organizations/:orgId/contacts/options", async request => {
    const orgId = text(params(request).orgId); await requirePlatformAuth(request, { orgId, permission: "view_contacts" });
    return { ok: true, contacts: await contactOptions(orgId, text(asObject(request.query).kind) || "either") };
  });
  app.get("/organizations/:orgId/contacts/settings", async request => {
    const orgId = text(params(request).orgId); await requirePlatformAuth(request, { orgId, permission: "view_contacts" });
    return { ok: true, settings: await contactSettings(orgId) };
  });
  app.put("/organizations/:orgId/contacts/settings", async request => {
    const orgId = text(params(request).orgId); await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings" });
    return { ok: true, settings: await saveContactSettings(orgId, request.body) };
  });
  app.get("/organizations/:orgId/contacts", async request => {
    const orgId = text(params(request).orgId), ctx = await requirePlatformAuth(request, { orgId, permission: "view_contacts" }), query = asObject(request.query);
    const page = await listContacts(orgId, { q: text(query.q), kind: text(query.kind), tag: text(query.tag), after: text(query.after), limit: Number(query.limit) || 50, branch_ids: visibleBranches(ctx) });
    return { ok: true, contacts: page.items, next: page.next };
  });
  app.post("/organizations/:orgId/contacts/match", async request => {
    const orgId = text(params(request).orgId), ctx = await requirePlatformAuth(request, { orgId, permission: "view_contacts" });
    const scope = branchScope(ctx);
    const matches = (await findExactMatches(orgId, asObject(request.body))).filter(c => !c.branch_ids.length || !scope.restricted_view || c.branch_ids.some(b => scope.visible_branch_ids.includes(b)));
    return { ok: true, contacts: matches };
  });
  app.post("/organizations/:orgId/contacts", async request => {
    const orgId = text(params(request).orgId), ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects" });
    const body = asObject(request.body);
    const branchIds = Array.isArray(body.branch_ids) ? body.branch_ids.map(text).filter(Boolean) : [text(ctx.branchId) || "default"];
    assertManageable(ctx, branchIds);
    return { ok: true, contact: await createContact(orgId, { ...body, branch_ids: branchIds }, {}) };
  });
  app.get("/organizations/:orgId/contacts/:contactId", async request => {
    const orgId = text(params(request).orgId), ctx = await requirePlatformAuth(request, { orgId, permission: "view_contacts" });
    const contact = await readContact(orgId, text(params(request).contactId));
    assertVisible(ctx, contact);
    const fields = await readFields(userPublicationContext(ctx), { scope: "organization", organizationId: orgId, id: contact.id }, "contact");
    return { ok: true, contact: { ...contact, custom_field_values: fields.values }, reference: { contact_id: contact.id }, revision: contact.revision, project_ids: await contactProjectIds(orgId, contact.id) };
  });
  // A contact's history (GP-533): its own contact events and, for someone who may view projects, the activity of the
  // projects it is linked to. The contact window's History tray reads it; `before` pages older entries.
  app.get("/organizations/:orgId/contacts/:contactId/activity", async request => {
    const orgId = text(params(request).orgId), ctx = await requirePlatformAuth(request, { orgId, permission: "view_contacts" }), query = asObject(request.query);
    const contact = await readContact(orgId, text(params(request).contactId));
    assertVisible(ctx, contact);
    const projectIds = hasPermission(ctx, "view_projects") ? await contactProjectIds(orgId, contact.id) : [];
    const { listContactActivityRecords } = await import("../work/storage.js");
    const page = await listContactActivityRecords(orgId, { contact_id: contact.id, project_ids: projectIds, before: text(query.before), limit: Number(query.limit) || 100 });
    return { ok: true, contact_id: contact.id, project_ids: projectIds, events: page.events, count: page.events.length, next_before: page.next_before };
  });
  app.patch("/organizations/:orgId/contacts/:contactId", async request => {
    const orgId = text(params(request).orgId), ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects" });
    const before = await readContact(orgId, text(params(request).contactId));
    assertManageable(ctx, before.branch_ids);
    const body = asObject(request.body), patch = { ...asObject(body.contact ?? body) };
    delete patch.expected_revision; delete patch.id; delete patch.merged_into;
    if ("branch_ids" in patch) assertManageable(ctx, Array.isArray(patch.branch_ids) ? patch.branch_ids.map(text).filter(Boolean) : []);
    return { ok: true, contact: await updateContact(orgId, before.id, patch, { expectedRevision: Number(body.expected_revision) || undefined }) };
  });
  app.get("/organizations/:orgId/contacts/duplicates", async request => {
    const orgId = text(params(request).orgId); await requirePlatformAuth(request, { orgId, permission: "view_contacts" });
    const query = asObject(request.query), kind = text(query.kind) === "project" ? "project" : "contact";
    return { ok: true, duplicates: await (await import("./merge.js")).listDuplicates(orgId, kind, { status: text(query.status), limit: Number(query.limit) }) };
  });
  app.post("/organizations/:orgId/contacts/duplicates/dismiss", async request => {
    const orgId = text(params(request).orgId); await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects" });
    const body = asObject(request.body);
    return { ok: true, duplicate: await (await import("./merge.js")).dismissDuplicate(orgId, text(body.kind) === "project" ? "project" : "contact", text(body.first_id), text(body.second_id)) };
  });
  app.post("/organizations/:orgId/contacts/:contactId/merge", async request => {
    const orgId = text(params(request).orgId), ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects" });
    const body = asObject(request.body);
    const survivor = await readContact(orgId, text(params(request).contactId), { follow: false }), merged = await readContact(orgId, text(body.merged_id), { follow: false });
    assertManageable(ctx, survivor.branch_ids); assertManageable(ctx, merged.branch_ids);
    return { ok: true, ...(await (await import("./merge.js")).mergeContacts(orgId, survivor.id, merged.id, { prefer: asObject(body.prefer) as never, actor_user_id: ctx.userId })) };
  });
  app.post("/organizations/:orgId/projects/:projectId/merge", async request => {
    const orgId = text(params(request).orgId), ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects" });
    const { hasPermission } = await import("../platform/auth.js");
    const { mergeProjects, MERGE_COMMITTED_PERMISSION } = await import("../projects/merge.js");
    return { ok: true, ...(await mergeProjects(orgId, text(params(request).projectId), text(asObject(request.body).merged_id), { actor_user_id: ctx.userId, allow_committed: hasPermission(ctx, MERGE_COMMITTED_PERMISSION) })) };
  });
  // A project's contacts: links to stored contacts, and the fields an entry carries (see saveProjectContacts).
  app.put("/organizations/:orgId/projects/:projectId/contacts", async request => {
    const orgId = text(params(request).orgId), projectId = text(params(request).projectId);
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects" });
    await readDocument(orgId, "projects", projectId);
    const entries = Array.isArray(asObject(request.body).contacts) ? asObject(request.body).contacts as unknown[] : [];
    const branchIds = [text(ctx.branchId) || "default"];
    assertManageable(ctx, branchIds);
    const saved = await saveProjectContacts(orgId, projectId, entries, { branchIds, canWrite: contact => assertManageable(ctx, contact.branch_ids) });
    return { ok: true, contacts: saved };
  });
}
