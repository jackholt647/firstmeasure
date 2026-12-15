import { hasResourcePermission, matchesDepartmentFilter } from "../../workforce/department-access.js";
/** Domain services remain the authority for business invariants; no HTTP proxy or generic DB writes. */
import { registerAction, type ActionDefinition } from "./actions.js";
import type { PublicationContext, TargetRef, JsonSchema } from "./contracts.js";
import { jsonValueSchema } from "./contracts.js";
import { contentHash } from "./validation.js";
import { badRequest, forbidden } from "../errors.js";
import { backendImplementationDigest } from "./implementation.js";
import { actionInputContract } from "./action-schemas.js";

const string: JsonSchema = { type: "string", minLength: 1 };
const object: JsonSchema = { type: "object", additionalProperties: true };
const integer: JsonSchema = { type: "integer", minimum: 0 };
type Input = Record<string, unknown>;
function auth(ctx: PublicationContext) { if (!ctx.auth) throw forbidden("action_user_required", "This domain action requires an authenticated user."); return ctx.auth; }
// Project notes do not need the Channels app (FM-482); without it a note action reaches project threads only.
async function noteAuth(ctx: PublicationContext) { const principal = auth(ctx), channels = await import("../../channels/service.js"); return await (await import("../auth.js")).can(principal, "apps.channels") ? principal : channels.limitToProjectNotes(principal); }
function id(target: TargetRef) { if (!target.id) throw badRequest("action_target_id_required", "A resource id is required."); return target.id; }
function project(target: TargetRef) { if (!target.projectId) throw badRequest("action_project_required", "A project id is required."); return target.projectId; }
function values(input: Input) { return (input.values || {}) as Input; }
/** Same switch the invoice routes enforce; agents and automations get no way around it. */
async function requireInvoicing(orgId: string) { if (!(await (await import("../app_flags.js")).isAppFlagEnabled(orgId, "money", "invoices"))) throw forbidden("app_flag_disabled", "Invoicing is not enabled for this organization."); }
async function authorizeDomainTarget(action: string, ctx: PublicationContext, target: TargetRef) {
  const principal = auth(ctx);
  if(target.id&&(action==='scheduling.confirmation.set'||action==='scheduling.reschedule.review'))await (await import('../../appointments/department-access.js')).readAuthorizedAppointment(principal,project(target),target.id);

  if(target.id&&action.startsWith('equipment.')){
    const access=await import('../../equipment/access.js');
    const permission=action==='equipment.unit.history'||action.startsWith('equipment.unit.check')?access.EQUIPMENT_VIEW:access.EQUIPMENT_SERVICE;
    if(action.startsWith('equipment.maintenance.'))await access.authorizeEquipmentWorkOrder(principal,target.id,permission);
    else await access.authorizeEquipmentUnit(principal,target.id,permission);
  }

  if (target.id && (action.startsWith("work.node.") || action.startsWith("work.plan."))) {
    const store = await import("../../work/storage.js");
    const resource = action.startsWith("work.node.") ? await store.readNodeRecord(ctx.organizationId, target.id) : await store.readPlanRecord(ctx.organizationId, target.id);
    if (resource && !hasResourcePermission(principal, action.endsWith(".read") ? "view_projects" : "manage_projects", resource)) throw forbidden("work_department_denied", "This work is outside your department access.");
  }
  if (target.id && action.startsWith("documents.")) {
    const service = await import("../../documents/service.js");
    service.requireDocumentDepartmentAccess(principal, await service.readDocumentInstance(ctx.organizationId, target.id), action.endsWith(".issue") || action.endsWith(".send") ? "issue_documents" : "view_projects");
  }
  if (target.id && action.startsWith("canvassing.")) {
    const pin = await (await import("../../canvassing/service.js")).readPin(ctx.organizationId, target.branchId || ctx.branchId || "default", target.id);
    if (!matchesDepartmentFilter(principal, pin)) throw forbidden("canvassing_department_denied", "This pin is outside your department view.");
  }
  if (action.startsWith("comms.project.")) await (await import("../../comms/calls/service.js")).projectContext(principal,project(target));
  if (action.startsWith("canvassing.")) {
    await (await import("../../canvassing/service.js")).requireCanvassingAppFlag(ctx.organizationId);
    const settings = await (await import("../storage.js")).readBranchModule(ctx.organizationId,ctx.branchId || "default","canvassing").catch(() => null);
    if (settings?.data?.enabled === false) throw forbidden("canvassing_disabled","Canvassing is disabled for this branch.");
  }
  // Pairing checks each photo and the project itself (projects/media-assignment.ts).
  if (action.startsWith("media.") && action !== "media.item.assign" && action !== "media.item.unassign") {
    const media = await (await import("../storage.js")).readMediaMetadata(ctx.organizationId,id(target));
    const access = await import("../media_access.js");
    const allowed = action === "media.item.read" ? access.canReadReceiptMedia(media,principal) : access.canWriteReceiptMedia(media,principal);
    if (!allowed) throw forbidden("receipt_media_forbidden", "This media is not available to this user.");
    if (ctx.projectId) {
      const metadata = (media.metadata || {}) as Input, owner = (media.owner || {}) as Input;
      if ((metadata.project_id || (owner.type === "project" ? owner.id : "")) !== ctx.projectId) throw forbidden("publication_project_denied", "This media is outside the project context.");
    }
  }
  if (action.startsWith("channels.feed.") && action!=="channels.feed.resolve") {
    const {root}=await (await import("../../channels/feed.js")).readFeedThread(principal,id(target));
    const refs=((root?.metadata as Input)?.feed_source || []) as Input[];
    if(ctx.projectId && refs.some(ref=>ref.project_id!==ctx.projectId))throw forbidden("publication_project_denied","This Feed post is outside the project context.");
  }
  if (action === "channels.messages.list") await (await import("../../channels/service.js")).requireChannelAccess(principal,id(target));
  if (action === "channels.note.create") {
    const {channel} = await (await import("../../channels/service.js")).requireChannelAccess(principal,id(target),{post:true});
    if (channel.type !== "project" || (ctx.projectId && channel.project_id !== ctx.projectId)) throw forbidden("publication_project_denied", "This channel is outside the project context.");
  }
  if (action.startsWith("channels.note.") && action !== "channels.note.create") {
    const service = await import("../../channels/service.js");
    const {root} = await service.listThread(principal,id(target),{limit:1});
    if (!root) throw badRequest("message_not_found", "This note is not available.");
    const {channel} = await service.requireChannelAccess(principal,String(root.channel_id),{post:true});
    if (channel.type !== "project" || (root.metadata as Input)?.project_note !== true || root.parent_id || (ctx.projectId && channel.project_id !== ctx.projectId)) throw forbidden("publication_project_denied", "This note is outside the project context.");
  }
  if (action === "channels.message.react") {
    const message = await (await import("../../channels/storage.js")).readMessageRecord(ctx.organizationId,id(target));
    if (!message) throw badRequest("message_not_found", "This message does not exist.");
    await (await import("../../channels/service.js")).requireChannelAccess(principal,message.channel_id,{write:true});
  }
  if (ctx.projectId && target.scope === "organization" && target.id && !action.startsWith("media.")) {
    let resource: Input | undefined;
    if (action.startsWith("work.node.")) resource = await (await import("../../work/storage.js")).readNodeRecord(ctx.organizationId,id(target)) as Input;
    else if (action.startsWith("work.plan.")) resource = await (await import("../../work/storage.js")).readPlanRecord(ctx.organizationId,id(target)) as Input;
    else if (action.startsWith("documents.")) resource = await (await import("../../documents/service.js")).readDocumentInstance(ctx.organizationId,id(target));
    else if (action.startsWith("materials.list.")) resource = await (await import("../../materials/storage.js")).readMaterialList(ctx.organizationId,id(target));
    else if (action.startsWith("materials.order.")) resource = await (await import("../../materials/storage.js")).readMaterialOrder(ctx.organizationId,id(target));
    else if (action.startsWith("payments.invoice.")) resource = await (await import("../../payments/invoices.js")).readInvoice(ctx.organizationId,id(target));
    else if (action.startsWith("payments.payment.")) resource = await (await import("../../payments/storage.js")).readPayment(ctx.organizationId,id(target));
    else if (action.startsWith("proposals.")) resource = await (await import("../../proposals/storage.js")).readProposal(ctx.organizationId,id(target));
    else if (action.startsWith("chat.conversation.")) resource = await (await import("../../messaging/communications_storage.js")).readConversationRecord(ctx.organizationId,id(target)) as Input;
    if (resource && resource.project_id !== ctx.projectId) throw forbidden("publication_project_denied", "This resource is outside the project context.");
  }
}
type DomainAction = {
  id: string; description: string; permission: string; capabilities?: string[];
  effect?: ActionDefinition["effect"]; scopes?: TargetRef["scope"][];
  properties?: Record<string, JsonSchema>; required?: string[];
  /** The apps this action belongs to (docs/architecture/app-experience.md). */
  app?: readonly string[];
  execute: ActionDefinition["execute"];
};
function publish(def: DomainAction) {
  const effect = def.effect || "write";
  const contract = actionInputContract(def.id, !!def.required?.includes("values"));
  registerAction({ id: def.id, version: "1", implementation: contentHash({ artifact: backendImplementationDigest(), adapter: def.execute.toString(), contract: "domain-actions-1" }),
    domain: def.id.split(".")[0]!, description: def.description,
    inputSchema: contract?.inputSchema || { type: "object", properties: def.properties || {}, required: def.required || [], additionalProperties: false },
    validateInput: contract?.validateInput,
    outputSchema: jsonValueSchema, effect, executionKinds: ["api", "module", "agent", "work"],
    idempotency: effect === "read" || effect === "compute" ? "none" : "required",
    policy: { scopedPermissions: /^(equipment\.|work\.(node|plan)\.|documents\.|scheduling\.(appointment\.(catalog|preview|create)|slot\.|confirmation\.|reschedule\.))/.test(def.id), scopes: def.scopes || ["organization"], ...(def.app ? { app: def.app } : {}), permissions: def.permission ? [def.permission] : [], capabilities: def.capabilities || [], authorize: (ctx,target) => authorizeDomainTarget(def.id,ctx,target) },
    execute: async (ctx, target, input, execution) => JSON.parse(JSON.stringify((await def.execute(ctx, target, input, execution)) ?? null))
  });
}
let registered = false;
export function registerDomainActions() {
  if (registered) return;
  const view = "view_projects";
  const manage = "manage_projects";
  const equipmentView = "equipment.view|equipment.manage|equipment.service|manage_company_settings";
  const equipmentService = "equipment.manage|equipment.service|manage_company_settings";
  publish({ id: "equipment.fleet.list", description: "List every equipment unit in the organization (trucks, trailers, tools) that this person may see: name, type, status, yard and custody.", permission: equipmentView, capabilities: ["apps.equipment"], effect: "read", execute: async c => (await import("../../equipment/access.js")).filterEquipmentUnits(auth(c),await (await import("../../equipment/service.js")).fleetUnits(c.organizationId)) });
  publish({ id: "equipment.unit.history", description: "Read equipment meter and maintenance history.", permission: equipmentView, capabilities: ["apps.equipment"], effect: "read", execute: async (c,t) => (await import("../../equipment/service.js")).unitHistory(c.organizationId,id(t)) });
  publish({ id: "equipment.functions.available", description: "List the functions this organization's equipment types can provide (debris disposal, in cubic yards): those needed by the kinds of work its enabled scopes work in, each with its unit and the kinds of work that need it.", permission: equipmentView, capabilities: ["apps.equipment"], effect: "read", execute: async c => (await import("../../equipment/functions.js")).availableEquipmentFunctions(c.organizationId, c.auth?.branchId) });
  publish({ id: "equipment.meter.record", description: "Record a meter reading for the target equipment unit.", permission: equipmentService, capabilities: ["apps.equipment"], properties: { values: object }, required: ["values"], execute: async (c,t,i) => {
    const schema = await import("../../equipment/schemas.js");
    return (await import("../../equipment/service.js")).logMeterEntry(c.organizationId, { ...schema.meterEntrySchema.parse(values(i)), unit_id: id(t), user_id: auth(c).userId });
  } });
  publish({ id: "equipment.unit.checkOut", description: "Check out a unit to the authenticated user.", permission: equipmentView, capabilities: ["equipment.custody"], properties: { values: object }, execute: async (c,t,i) => (await import("../../equipment/service.js")).checkOutUnit(c.organizationId,id(t),values(i),auth(c).userId) });
  publish({ id: "equipment.unit.checkIn", description: "Check an equipment unit back in: clear who has it, so it shows as returned and free to book. Pass the unit id as target.id.", permission: equipmentView, capabilities: ["equipment.custody"], execute: async (c,t) => (await import("../../equipment/service.js")).checkInUnit(c.organizationId,id(t)) });
  publish({ id: "equipment.maintenance.open", description: "Open a validated maintenance work order.", permission: equipmentService, capabilities: ["equipment.maintenance"], properties: { values: object }, required: ["values"], execute: async (c,_t,i) => {const input=(await import("../../equipment/schemas.js")).createWorkOrderSchema.parse(values(i));await (await import("../../equipment/access.js")).authorizeEquipmentUnit(auth(c),input.unit_id,equipmentService);return (await import("../../equipment/service.js")).openWorkOrder(c.organizationId,input);} });
  publish({ id: "equipment.maintenance.complete", description: "Complete the target maintenance work order.", permission: equipmentService, capabilities: ["equipment.maintenance"], properties: { values: object }, required: ["values"], execute: async (c,t,i) => (await import("../../equipment/service.js")).completeWorkOrder(c.organizationId,id(t),(await import("../../equipment/schemas.js")).completeWorkOrderSchema.parse(values(i)),auth(c).userId) });
  publish({ id: "equipment.maintenance.cancel", description: "Cancel the target maintenance work order.", permission: equipmentService, capabilities: ["equipment.maintenance"], execute: async (c,t) => (await import("../../equipment/service.js")).cancelWorkOrder(c.organizationId,id(t)) });

  publish({ id: "work.plan.read", description: "Read one work plan as a tree of its steps (work nodes) with their titles, status, due dates and how they depend on each other. Pass the plan id as target.id.", permission: view, effect: "read", execute: async (c,t) => (await import("../../work/service.js")).workPlanTree(c.organizationId,id(t),auth(c)) });
  publish({ id: "work.node.transition", description: "Transition a work node with its existing dependency and lifecycle checks.", permission: manage, properties: { values: object }, required: ["values"], execute: async (c,t,i) => {
    const input = (await import("../../work/schemas.js")).transitionWorkNodeSchema.parse(values(i));
    return (await import("../../work/service.js")).transitionWorkNode(c.organizationId,id(t),input.status,{...input,actor_user_id:auth(c).userId,actor_email:String(auth(c).identity.email || "")});
  } });
  publish({ id: "work.node.patch", description: "Change a work step (work node): only the fields given in values change (see the input schema for which). Pass the node id as target.id; dependency and finalized-work checks still apply.", permission: manage, properties: { values: object }, required: ["values"], execute: async (c,t,i) => { const patch=(await import("../../work/schemas.js")).patchWorkNodeSchema.parse(values(i)); const current=await (await import("../../work/storage.js")).readNodeRecord(c.organizationId,id(t)); if(!hasResourcePermission(auth(c),"manage_projects",{...current,...patch}))throw forbidden("work_department_denied","The destination department is outside your access."); return (await import("../../work/service.js")).patchWorkNode(c.organizationId,id(t),patch); } });
  publish({ id: "work.project.projection", description: "Read a project's current work projection.", permission: view, scopes: ["project"], effect: "read", execute: async (c,t) => (await import("../../work/service.js")).projectWorkProjection(c.organizationId,project(t)) });

  publish({ id: "materials.project.lists", description: "List a project's material lists (what to order for each part of the job) with their items and status. Needs a project target.", permission: view, scopes: ["project"], effect: "read", execute: async (c,t) => (await import("../../materials/storage.js")).listProjectMaterialLists(c.organizationId,project(t)) });
  publish({ id: "materials.list.read", description: "Read one material list with its items, quantities and units. Pass the list id as target.id.", permission: view, effect: "read", execute: async (c,t) => (await import("../../materials/storage.js")).readMaterialList(c.organizationId,id(t)) });
  publish({ id: "materials.order.read", description: "Read one material order: supplier, items, quantities, totals, status and delivery dates. Pass the order id as target.id.", permission: view, effect: "read", execute: async (c,t) => (await import("../../materials/storage.js")).readMaterialOrder(c.organizationId,id(t)) });

  publish({ id: "documents.instance.read", description: "Read the target document instance through the document service.", permission: view, effect: "read", execute: async (c,t) => (await import("../../documents/service.js")).documentWorkflowDetail(c.organizationId,id(t)) });
  publish({ id: "documents.workflow.update", description: "Update document workflow state with document service lifecycle validation.", permission: view, properties: { values: object }, required: ["values"], execute: async (c,t,i) => (await import("../../documents/service.js")).updateDocumentWorkflowState(c.organizationId,id(t),values(i),auth(c)) });
  publish({ id: "documents.instance.issue", description: "Issue a document (fill in its remaining fields from params and mark it issued, ready to sign or send). Pass the document id as target.id; values may carry params and expected_revision. Fails when required fields are missing. Issuing does not send it to anyone.", permission: "issue_documents", properties: { values: object }, execute: async (c,t,i) => (await import("../../documents/service.js")).issueDocument(c.organizationId,id(t),values(i),auth(c)) });
  publish({ id: "documents.instance.create", capabilities: ["platform.documents"], description: "Create a draft document from a published template and workflow.", permission: "manage_documents", scopes: ["project"], properties: { values: object }, required: ["values"], execute: async (c,t,i) => (await import("../../documents/service.js")).createDocumentInstance(c.organizationId,project(t),values(i),auth(c),{departmentPermission:"manage_documents"}) });
  publish({ id: "documents.instance.send", capabilities: ["platform.documents"], description: "Validate signer assignments and send individual signing invitations. Does not sign for anyone.", permission: "issue_documents", effect: "external", properties: { recipients: { type: "array", items: object }, consent_contact: string, message: { type: "string" }, include_pdf: { type: "boolean" }, prepare_pdf: { type: "boolean" }, include_portal: { type: "boolean" } }, execute: async (c,t,i) => {
    const result = await (await import("../../documents/service.js")).sendDocument(c.organizationId,id(t),i,auth(c));
    return { document_id: result.document.id, snapshot_id: result.snapshot.id, signing_package_id: result.signing?.package_id, emailed: result.emailed, texted: result.texted };
  } });
  publish({ id: "documents.signing.status", description: "Read signer routing and accepted fields without private evidence or invitation secrets.", permission: view, effect: "read", execute: async (c,t) => {
    const document = await (await import("../../documents/service.js")).readDocumentInstance(c.organizationId,id(t));
    return (await import("../../documents/signing/service.js")).signingStatus(c.organizationId,String((document.delivery as Input)?.current_snapshot_id || ""));
  } });

  publish({ id: "workforce.users.list", description: "List the people in the organization: name, display name, email and status (active or not). For administrators and people who manage users.", permission: "manage_company_users|manage_company_user_permissions|manage_company_settings", effect: "read", execute: async c => (await import("../../workforce/service.js")).listWorkforceUsers(c.organizationId) });

  publish({ id: "training.courses.mine", description: "Read courses assigned to the authenticated learner.", permission: "", capabilities: ["apps.training"], effect: "read", execute: async c => {
    const principal = auth(c);
    return (await import("../../training/service.js")).listMyCourses(c.organizationId,{userId:principal.userId,roleIds:[...new Set([principal.role,...(principal.accessProfile?.access_role_ids || [])])]},{initialize:false});
  } });
  publish({ id: "training.course.progress", description: "Read a course's progress report as a training manager.", permission: "manage_training|manage_company_settings", capabilities: ["training.studio"], effect: "read", execute: async (c,t) => (await import("../../training/service.js")).courseProgressReport(c.organizationId,id(t)) });

  publish({id:"channels.feed.thread",description:"Read a Feed post's comments, freshly authorizing its source artifacts.",permission:"",capabilities:["platform.photos_feed"],effect:"read",execute:async(c,t)=>(await import("../../channels/feed.js")).readFeedThread(auth(c),id(t))});
  publish({id:"channels.feed.resolve",description:"Create or resolve one stable automated Feed post from authorized source references.",permission:"",capabilities:["platform.photos_feed"],properties:{refs:{type:"array",minItems:1,maxItems:200,items:{type:"object",properties:{kind:{type:"string",enum:["media","document","activity"]},id:{type:"string",minLength:1,maxLength:500},project_id:{type:"string",maxLength:200}},required:["kind","id"],additionalProperties:false}}},required:["refs"],execute:async(c,_t,i)=>(await import("../../channels/feed.js")).resolveFeedPost(auth(c),i,c.projectId)});
  publish({id:"channels.feed.comment",description:"Comment on an authorized Feed post using Channels replies and attachment checks.",permission:"",capabilities:["platform.photos_feed"],properties:{values:object},required:["values"],execute:async(c,t,i)=>(await import("../../channels/feed.js")).createFeedComment(auth(c),id(t),values(i))});
  publish({id:"channels.feed.react",description:"React to an authorized Feed post or comment with the shared Channels reaction store.",permission:"",capabilities:["platform.photos_feed"],properties:{emoji:{type:"string",minLength:1,maxLength:32},on:{type:"boolean"}},required:["emoji","on"],execute:async(c,t,i)=>(await import("../../channels/feed.js")).reactFeedMessage(auth(c),id(t),i)});
  publish({ id: "channels.list", description: "List channels the authenticated user can access.", permission: "", capabilities: ["apps.channels"], effect: "read", execute: async c => (await import("../../channels/service.js")).listChannelsForUser(auth(c),{initialize:false}) });
  publish({ id: "channels.messages.list", description: "Read messages with channel membership authorization.", permission: "", capabilities: ["apps.channels"], effect: "read", properties: { limit: {type:"integer",minimum:1,maximum:100}, view:{type:"string",enum:["messages","notes","all"]} }, execute: async (c,t,i) => (await import("../../channels/service.js")).listMessages(auth(c),id(t),{limit:Number(i.limit || 50),view:i.view as "messages"|"notes"|"all"|undefined}) });
  publish({id:"channels.note.create",description:"Add a project note using Channels; optionally pin it in the same transaction.",permission:"",capabilities:["channels.project_notes"],properties:{text:{type:"string",minLength:1,maxLength:250000},pin:{type:"boolean"}},required:["text"],execute:async(c,t,i)=>(await import("../../channels/service.js")).postMessage(await noteAuth(c),id(t),{text:String(i.text),project_note:true,pin:i.pin===true})});
  publish({id:"channels.note.share",description:"Explicitly share a project note to its channel without widening its audience.",permission:"",capabilities:["channels.project_notes"],execute:async(c,t)=>(await import("../../channels/service.js")).shareProjectNote(await noteAuth(c),id(t))});
  publish({id:"channels.note.pin",description:"Pin or unpin a visible project note using Channels permissions.",permission:"",capabilities:["channels.project_notes"],properties:{pinned:{type:"boolean"}},required:["pinned"],execute:async(c,t,i)=>(await import("../../channels/service.js")).setPinned(await noteAuth(c),id(t),i.pinned===true)});
  publish({id:"channels.note.edit",description:"Edit your project note with Channels revision history.",permission:"",capabilities:["channels.project_notes"],properties:{text:{type:"string",minLength:1,maxLength:250000}},required:["text"],execute:async(c,t,i)=>(await import("../../channels/service.js")).editMessage(await noteAuth(c),id(t),{text:String(i.text)})});
  publish({id:"channels.note.delete",description:"Remove a project note with Channels authorship checks and recovery.",permission:"",capabilities:["channels.project_notes"],execute:async(c,t)=>(await import("../../channels/service.js")).deleteMessage(await noteAuth(c),id(t))});
  publish({id:"channels.note.restore",description:"Restore a project note removed by the current person.",permission:"",capabilities:["channels.project_notes"],execute:async(c,t)=>(await import("../../channels/service.js")).restoreMessage(await noteAuth(c),id(t))});
  publish({ id: "channels.message.react", description: "Set a reaction on a visible channel message.", permission: "", capabilities: ["apps.channels"], properties: { emoji: string, on: {type:"boolean"} }, required: ["emoji","on"], execute: async (c,t,i) => (await import("../../channels/service.js")).toggleReaction(auth(c),id(t),String(i.emoji),Boolean(i.on)) });

  publish({ id: "websites.sites.list", description: "List the organization's websites and their pages, with whether each is published.", permission: "view_projects|manage_company_settings", capabilities: ["apps.web_editor"], effect: "read", execute: async c => (await import("../../websites/service.js")).siteListing(c.organizationId) });
  publish({ id: "websites.page.publish", description: "Publish a site page at an expected revision.", permission: "manage_company_settings", capabilities: ["apps.web_editor"], effect: "external", properties: { pageId:string, expectedRevision:integer }, required:["pageId","expectedRevision"], execute: async (c,t,i) => (await import("../../websites/service.js")).publishSitePage(c.organizationId,id(t),String(i.pageId),Number(i.expectedRevision),auth(c)) });
  publish({ id: "websites.page.discard", description: "Discard the draft at an expected revision.", permission: "manage_company_settings", capabilities: ["apps.web_editor"], properties: { pageId:string, expectedRevision:integer }, required:["pageId","expectedRevision"], execute: async (c,t,i) => (await import("../../websites/service.js")).discardSitePageDraft(c.organizationId,id(t),String(i.pageId),Number(i.expectedRevision),auth(c)) });

  publish({ id: "pricebook.catalog.validate", description: "Validate a supplied catalog graph without writing it.", permission: "view_projects|manage_company_settings", effect:"compute", properties:{catalog:object}, required:["catalog"], execute: async (_c,_t,i) => (await import("../../pricebook/resolver.js")).validateCatalogGraph(i.catalog) });
  publish({ id: "pricebook.item.resolve", description: "Calculate a supplied catalog item with component overrides.", permission: "view_projects|manage_company_settings", effect:"compute", properties:{catalog:object,itemId:string,overrides:object}, required:["catalog","itemId"], execute: async (_c,_t,i) => (await import("../../pricebook/resolver.js")).resolveCatalogItemToScopeItem(i.catalog,String(i.itemId),(i.overrides || {}) as Input) });
  publish({ id: "pricebook.scope.generate", description: "Generate the priced scope for a scope piece from the organization price book and supplied measurements, without persistence.", permission: "view_projects|manage_company_settings", effect:"read", properties:{templateId:string,measurements:object,variant:string}, required:["templateId","measurements"], execute: async (c,_t,i) => (await import("../../pricebook/scope-generation.js")).generatePieceScope((await (await import("../../pricebook/storage.js")).readOrganizationPricebook(c.organizationId)).catalog,String(i.templateId),i.measurements,i.variant) });
  publish({ id: "pricebook.scope.candidates", description: "List the price book items that can be offered in one choice group of a scope piece, priced from supplied measurements, without persistence.", permission: "view_projects|manage_company_settings", effect:"read", properties:{templateId:string,group:string,measurements:object}, required:["templateId","group","measurements"], execute: async (c,_t,i) => (await import("../../pricebook/scope-generation.js")).choiceGroupCandidates((await (await import("../../pricebook/storage.js")).readOrganizationPricebook(c.organizationId)).catalog,String(i.templateId),String(i.group),i.measurements) });
  publish({ id: "customFields.defaults.compute", description: "Calculate defaults on a supplied project value without persistence.", permission: view, effect:"compute", properties:{project:object}, required:["project"], execute: async (_c,_t,i) => (await import("../../custom_fields/service.js")).applyProjectCustomFieldDefaults(i.project) });
  publish({ id:"payments.project.summary",description:"A project's money at a glance, in cents: contract total, collected, still owed, projected and to-date revenue, expenses and profit. Needs a project target.",permission:view,scopes:["project"],effect:"read",execute:async(c,t)=>(await import("../../payments/storage.js")).projectMoneySummary(c.organizationId,project(t)) });
  publish({ id:"payments.invoice.create",description:"Create an invoice using the existing signed-proposal and obligation checks.",permission:manage,scopes:["project"],properties:{values:object},required:["values"],execute:async(c,t,i)=>(await requireInvoicing(c.organizationId),(await import("../../payments/invoices.js")).createInvoice(c.organizationId,project(t),(await import("../../payments/schemas.js")).createInvoiceSchema.parse(values(i)),auth(c))) });
  publish({ id:"payments.invoice.due",description:"Mark a draft invoice as due, so it counts as owed and can be paid. Pass the invoice id as target.id.",permission:manage,properties:{values:object},execute:async(c,t,i)=>(await requireInvoicing(c.organizationId),(await import("../../payments/invoices.js")).markInvoiceDue(c.organizationId,id(t),(await import("../../payments/schemas.js")).markInvoiceDueSchema.parse(values(i)),auth(c))) });
  publish({ id:"payments.invoice.void",description:"Void an invoice under existing accounting rules.",permission:manage,properties:{values:object},execute:async(c,t,i)=>(await import("../../payments/invoices.js")).voidInvoice(c.organizationId,id(t),(await import("../../payments/schemas.js")).voidInvoiceSchema.parse(values(i)),auth(c)) });
  publish({ id:"payments.payment.clear",description:"Mark a recorded payment as cleared (the money arrived), or not cleared. Pass the payment id as target.id.",permission:manage,properties:{values:object},execute:async(c,t,i)=>(await import("../../payments/storage.js")).setPaymentCleared(c.organizationId,id(t),(await import("../../payments/schemas.js")).clearPaymentSchema.parse(values(i)),auth(c)) });
  publish({ id:"payments.payment.refund",description:"Refund a payment through its provider; uncertain outcomes require reconciliation.",permission:manage,effect:"external",properties:{values:object},required:["values"],execute:async(c,t,i)=>(await import("../../payments/storage.js")).refundPayment(c.organizationId,id(t),(await import("../../payments/schemas.js")).refundPaymentSchema.parse(values(i)),auth(c)) });
  publish({ id:"payments.ledger.list",description:"The organization's payment ledger: payments, charges and refunds recorded in FirstMate, with amounts in cents, project, status and dates. Read-only.",permission:view,effect:"read",execute:async c=>(await import("../../payments/storage.js")).listLedger(c.organizationId) });

  publish({ id:"canvassing.pins.list",description:"Read pins in the execution branch after checking canvassing settings.",permission:"",capabilities:["canvassing.app"],effect:"read",execute:async c=>{
    const service=await import("../../canvassing/service.js");
    return (await service.listPins(c.organizationId,c.branchId || "default")).filter(pin=>matchesDepartmentFilter(auth(c),pin));
  } });
  publish({ id:"canvassing.pin.save",description:"Create or update a canvassing pin, retaining actor and event provenance.",permission:"",capabilities:["canvassing.app"],properties:{values:object},required:["values"],execute:async(c,t,i)=>{
    const service=await import("../../canvassing/service.js");
    const branch=c.branchId || "default";
    await service.ensureCanvassingEnabled(c.organizationId,branch);
    const body:Input={...values(i),...(t.id?{id:t.id}:{})};
    if(!t.id && body.id) throw badRequest("action_target_id_required","Existing pin ids must be supplied as target ids.");
    const current=t.id?await service.readPin(c.organizationId,branch,t.id):{};
    if(!matchesDepartmentFilter(auth(c),{...current,...body}))throw forbidden("canvassing_department_denied","This pin is outside your department view.");
    const pin=await service.savePin(c.organizationId,branch,body,service.actorFromContext(auth(c) as unknown as Input));
    if(!t.id) await (await import("../../work/engine.js")).emitWorkEvent({organization_id:c.organizationId,branch_id:branch,type:"canvassing.pin.created",idempotency_key:`canvassing.pin.created:${pin.id}`,payload:{pin_id:pin.id,address:pin.address,status_id:pin.status_id},context:{actor_user_id:auth(c).userId}});
    return pin;
  } });
  publish({ id:"firstmeasure.exteriors.quote",description:"Calculate current full-house report pricing with exterior feature access enforced.",permission:view,properties:{count:{type:"integer",minimum:1,maximum:10},projectType:{type:"string",enum:["residential","commercial","multifamily"]}},effect:"read",execute:async(c,_t,i)=>{
    const service=await import("../../firstmeasure/exteriors.js");
    await service.requireExteriorAccess(c.organizationId,String(i.projectType || "residential"));
    const {withOrganizationCommerce}=await import("../../commerce/profile.js");
    const {pricingContext,readExpeditePricing}=await import("../../firstmeasure/pricing_config.js");
    const pricing=await readExpeditePricing();
    return withOrganizationCommerce(c.organizationId,()=>pricingContext.run({...pricing,now:new Date()},()=>service.exteriorQuote(Number(i.count || 1))));
  } });
  publish({ id:"media.item.read",description:"Read media metadata with receipt privacy filtering.",permission:"",effect:"read",execute:async(c,t)=>{
    const media=await (await import("../storage.js")).readMediaMetadata(c.organizationId,id(t));
    const access=await import("../media_access.js");
    if(!access.canReadReceiptMedia(media,auth(c))) throw forbidden("receipt_media_forbidden","This media is not available to this user.");
    return access.publicMediaMetadata(media);
  } });
  publish({ id:"media.item.rename",description:"Rename media with receipt write restrictions and a media lifecycle event.",permission:"",properties:{name:string},required:["name"],execute:async(c,t,i)=>{
    const storage=await import("../storage.js"),access=await import("../media_access.js");
    const old=await storage.readMediaMetadata(c.organizationId,id(t));
    if(!access.canWriteReceiptMedia(old,auth(c))) throw forbidden("receipt_media_forbidden","This media cannot be changed by this user.");
    const media=await storage.renameMedia(c.organizationId,id(t),i.name);
    const metadata=(media.metadata || {}) as Input,owner=(media.owner || {}) as Input;
    const projectId=String(metadata.project_id || (owner.type==="project"?owner.id:"") || "");
    await (await import("../../work/engine.js")).emitWorkEvent({organization_id:c.organizationId,branch_id:c.branchId || "default",...(projectId?{project_id:projectId}:{}),type:"media.renamed",idempotency_key:`media.renamed:${id(t)}:${media.updated_at}`,payload:{media_id:id(t),file_name:media.file_name,previous_file_name:old.file_name},context:{actor_user_id:auth(c).userId}});
    return access.publicMediaMetadata(media);
  } });
  // Photos that belong to no project yet (taken from the Feed camera) are paired with the target project. The target id,
  // when given, is one photo; media_ids adds more. The project writer adds them to photos[] with its revision.
  const pairingIds=(t:TargetRef,i:Input)=>[...(t.id?[t.id]:[]),...(Array.isArray(i.media_ids)?i.media_ids.map(String):[])];
  publish({ id:"media.item.assign",description:"Pair unassigned photos with the target project: the photo moves into the project's photos and keeps its Feed post.",permission:"manage_projects",scopes:["project"],properties:{media_ids:{type:"array",items:string,minItems:1,maxItems:100}},execute:async(c,t,i)=>(await import("../../projects/media-assignment.js")).assignMediaToProject(auth(c),pairingIds(t,i),project(t)) });
  publish({ id:"media.item.unassign",description:"Return photos that were paired from the Feed to unassigned; photos uploaded into the project are refused.",permission:"manage_projects",scopes:["project"],properties:{media_ids:{type:"array",items:string,minItems:1,maxItems:100}},execute:async(c,t,i)=>(await import("../../projects/media-assignment.js")).unassignMediaFromProject(auth(c),pairingIds(t,i),project(t)) });
  publish({ id:"projects.search",description:"Search accessible projects and customer contacts within the current project context when present.",permission:view,effect:"read",properties:{query:{type:"string",maxLength:500},types:{type:"string",enum:["projects","contacts","all"]},limit:{type:"integer",minimum:1,maximum:100}},execute:async(c,_t,i)=>(await import("../api.js")).searchPlatformProjectsAndContacts(c.organizationId,{query:String(i.query || ""),types:i.types === "all" ? "" : String(i.types || ""),limit:Number(i.limit || 25),...(c.projectId?{projectIds:new Set([c.projectId])}:{})}) });
  publish({ id:"projects.lead.create",description:"Create a project lead through canonical lead intake, including contacts and workflow events.",permission:manage,properties:{address:string,title:string,summary:{type:"string",maxLength:10000},contacts:{type:"array",items:object,maxItems:30}},required:["address"],execute:async(c,_t,i)=>(await import("../../leads/receive.js")).receiveLead(c.organizationId,{branch_id:c.branchId || "default",source:{kind:"publication"},address:String(i.address),title:String(i.title || i.address),summary:String(i.summary || ""),contacts:(i.contacts || []) as never}) });
  publish({ id:"customerPortal.ensure",description:"Create or retrieve a project's customer portal using the canonical portal service.",permission:manage,scopes:["project"],execute:async(c,t)=>(await import("../api.js")).ensureCustomerPortalRecord(c.organizationId,project(t),{actor_user_id:auth(c).userId}) });

  publish({ id:"scheduling.availability",description:"Read appointment slot availability for the execution branch.",permission:"manage_schedule|view_projects",capabilities:["scheduling.appointment_slots"],scopes:["organization","project"],effect:"read",properties:{values:object},execute:async(c,t,i)=>(await import("../../appointments/availability.js")).appointmentAvailability(c.organizationId,c.branchId || "default",{...values(i),...(t.projectId?{project_id:t.projectId}:{})}) });
  publish({id:"workforce.departments.read",description:"Read organization departments and membership defaults.",permission:"manage_company_settings|manage_company_users|manage_company_user_permissions|view_projects|manage_schedule",scopes:["organization"],effect:"read",execute:async(c)=>(await import("../../workforce/departments.js")).departmentSettings(auth(c))});
  publish({id:"workforce.departments.save",description:"Save organization departments and role/group-type defaults with revision protection.",permission:"manage_company_settings",scopes:["organization"],properties:{values:object},required:["values"],execute:async(c,_t,i)=>(await import("../../workforce/departments.js")).saveDepartmentSettings(auth(c),values(i))});
  publish({id:"workforce.departments.assign",description:"Set direct department assignments for a user, role, group or group type.",permission:"manage_company_settings|manage_company_users|manage_company_user_permissions",scopes:["organization"],properties:{values:object},required:["values"],execute:async(c,_t,i)=>(await import("../../workforce/departments.js")).saveDepartmentAssignment(auth(c),values(i))});
  publish({id:"scheduling.appointment.catalog",description:"Read appointment presets, scheduling departments and eligible resources.",permission:"manage_schedule|view_projects",capabilities:["scheduling.appointment_slots"],effect:"read",execute:async(c)=>(await import("../../appointments/planning.js")).readAppointmentCatalog(auth(c))});
  publish({id:"scheduling.appointment.configure",description:"Configure branch appointment presets using organization departments.",permission:"manage_company_settings",properties:{values:object},required:["values"],execute:async(c,_t,i)=>(await import("../../appointments/planning.js")).saveAppointmentCatalog(auth(c),values(i))});
  publish({id:"scheduling.appointment.preview",description:"Calculate availability for staffing, recurrence and arrival window requirements.",permission:"manage_schedule|view_projects",capabilities:["scheduling.appointment_slots"],scopes:["organization","project"],effect:"read",properties:{values:object},required:["values"],execute:async(c,t,i)=>{const p=await import("../../appointments/planning.js");return p.previewAppointment(auth(c),p.previewSchema.parse({...values(i),...(t.projectId?{project_id:t.projectId}:{})}),{unstaffed:'allow'});}});
  publish({id:"scheduling.appointment.create",description:"Book a configured appointment or finite recurring series using freshly checked staffing availability.",permission:"manage_schedule",capabilities:["scheduling.appointment_slots"],scopes:["organization","project"],properties:{values:object},required:["values"],execute:async(c,t,i)=>{const p=await import("../../appointments/planning.js");return p.bookPlannedAppointment(auth(c),p.plannedBookingSchema.parse({...values(i),...(t.projectId?{project_id:t.projectId}:{})}));}});
  publish({ id:"scheduling.appointment.book",description:"Book a new sales appointment with an optional project using current availability. Reuses the supplied event ID on retries.",permission:"manage_schedule|manage_projects",capabilities:["scheduling.appointment_slots"],scopes:["organization","project"],properties:{event_id:{type:"string",pattern:"^appointment_[a-zA-Z0-9-]{16,80}$"},start_at:{type:"string",format:"date-time"}},required:["event_id","start_at"],execute:async(c,t,i)=>(await import("../../appointments/availability.js")).bookStaffAppointment(auth(c),{project_id:t.scope === "project" ? project(t) : undefined,event_id:String(i.event_id),start_at:String(i.start_at)}) });
  publish({ id:"scheduling.slot.hold",description:"Hold an available appointment slot for the target project.",permission:"manage_schedule|manage_projects",capabilities:["scheduling.appointment_slots"],scopes:["project"],properties:{values:object},required:["values"],execute:async(c,t,i)=>{const input={...values(i),project_id:project(t)};const access=await import('../../appointments/department-access.js');if(values(i).event_id)await access.readAuthorizedAppointment(auth(c),project(t),String(values(i).event_id));else access.assertAppointmentDepartmentPermission(auth(c),{});return (await import("../../appointments/availability.js")).holdAppointmentSlot(c.organizationId,c.branchId || "default",input);} });
  publish({ id:"scheduling.confirmation.set",description:"Confirm, decline or reset a project's appointment confirmation.",permission:"manage_schedule|manage_projects",scopes:["project"],properties:{outcome:{type:"string",enum:["confirmed","declined","reset"]}},required:["outcome"],execute:async(c,t,i)=>(await import("../../appointments/service.js")).setAppointmentConfirmation(c.organizationId,project(t),id(t),i.outcome as "confirmed"|"declined"|"reset",{user_id:auth(c).userId}) });
  publish({ id:"scheduling.reschedule.review",description:"Approve or decline a customer's rescheduling request.",permission:"manage_schedule|manage_projects",capabilities:["scheduling.customer_rescheduling"],scopes:["project"],properties:{decision:{type:"string",enum:["approved","declined"]},note:{type:"string",maxLength:2000}},required:["decision"],execute:async(c,t,i)=>(await import("../../appointments/availability.js")).reviewAppointmentReschedule(c.organizationId,project(t),id(t),i.decision as "approved"|"declined",{actor:auth(c).userId,branch_id:c.branchId || "default",note:String(i.note || "")}) });

  publish({ id:"proposals.project.list",description:"List a project's proposals with their status, totals and dates. Needs a project target.",permission:view,scopes:["project"],effect:"read",execute:async(c,t)=>(await import("../../proposals/storage.js")).listProjectProposals(c.organizationId,project(t)) });
  publish({ id:"proposals.create",description:"Create a proposal using the existing pricing and scope validation.",permission:manage,scopes:["project"],properties:{values:object},required:["values"],execute:async(c,t,i)=>(await import("../../proposals/storage.js")).createProposal(c.organizationId,project(t),(await import("../../proposals/schemas.js")).createProposalSchema.parse(values(i)),auth(c)) });
  publish({ id:"proposals.patch",description:"Update an editable proposal with revision checks.",permission:manage,properties:{values:object},required:["values"],execute:async(c,t,i)=>(await import("../../proposals/storage.js")).patchProposal(c.organizationId,id(t),(await import("../../proposals/schemas.js")).patchProposalSchema.parse(values(i)),auth(c)) });
  publish({ id:"proposals.snapshot",description:"Capture a proposal snapshot for customer review.",permission:manage,properties:{values:object},execute:async(c,t,i)=>(await import("../../proposals/storage.js")).createProposalSnapshot(c.organizationId,id(t),(await import("../../proposals/schemas.js")).createSnapshotSchema.parse(values(i)),auth(c)) });
  publish({ id:"proposals.send",description:"Send a proposal through the existing delivery service.",permission:manage,effect:"external",properties:{values:object},execute:async(c,t,i)=>(await import("../../proposals/storage.js")).sendProposal(c.organizationId,id(t),(await import("../../proposals/schemas.js")).sendProposalSchema.parse(values(i)),auth(c)) });
  publish({ id:"feedback.project.request",description:"Request customer feedback for the target project.",permission:manage,effect:"external",scopes:["project"],properties:{channels:{type:"array",items:{type:"string",enum:["sms","email"]},maxItems:2},sourceKey:{type:"string",maxLength:240},resend:{type:"boolean"}},execute:async(c,t,i)=>(await import("../../feedback/service.js")).requestProjectFeedback(c.organizationId,{project_id:project(t),branch_id:c.branchId || "default",...(i.channels?{channels:i.channels as string[]} : {}),...(i.sourceKey?{source_key:String(i.sourceKey)}:{}),resend:i.resend===true,source:{type:"user",user_id:auth(c).userId}}) });
  publish({ id:"feedback.project.summary",description:"Read feedback request and rating status for the target project.",permission:view,effect:"read",scopes:["project"],execute:async(c,t)=>(await import("../../feedback/service.js")).feedbackRequestSummary(c.organizationId,{project_id:project(t)}) });

  publish({ id:"comms.project.feed",description:"A project's communication history, newest first: texts, emails and calls with direction, who, when and the message text. Needs a project target; limit is 1 to 200 (50 by default).",permission:"view_comms|view_projects|manage_projects|manage_company_settings",capabilities:["apps.comms"],scopes:["project"],effect:"read",properties:{limit:{type:"integer",minimum:1,maximum:200}},execute:async(c,t,i)=>(await import("../../comms/service.js")).projectCommsFeed(c.organizationId,project(t),{limit:Number(i.limit || 50)}) });
  publish({ id:"comms.project.sendSms",description:"Send a project SMS with existing consent and messaging checks.",permission:"send_comms|send_communications|manage_projects|manage_company_settings",capabilities:["comms.sms"],scopes:["project"],effect:"external",properties:{text:{type:"string",minLength:1,maxLength:1600,pattern:"\\S"},to:{type:"string",maxLength:40}},required:["text"],execute:async(c,t,i,e)=>(await import("../../comms/service.js")).sendProjectSms(c.organizationId,c.branchId || "default",project(t),{text:String(i.text),...(i.subject?{subject:String(i.subject)}:{}),...(i.to?{to:String(i.to)}:{}),idempotency_key:e.receiptId,source:{type:"user",user_id:auth(c).userId}},auth(c)) });
  publish({ id:"comms.project.sendEmail",description:"Send a project email through the configured organization mail service.",permission:"send_comms|send_communications|manage_projects|manage_company_settings",capabilities:["comms.email"],scopes:["project"],effect:"external",properties:{subject:{type:"string",minLength:1,maxLength:998},text:{type:"string",minLength:1,maxLength:100000},to:{type:"string",maxLength:500}},required:["subject","text"],execute:async(c,t,i,e)=>(await import("../../comms/service.js")).sendProjectEmail(c.organizationId,c.branchId || "default",project(t),{text:String(i.text),subject:String(i.subject),...(i.to?{to:String(i.to)}:{}),idempotency_key:e.receiptId,source:{type:"user",user_id:auth(c).userId}},auth(c)) });

  publish({ id:"chat.inbox",description:"Read the team live-chat inbox for the authenticated user.",permission:"view_live_chat",capabilities:["apps.live_chat"],effect:"read",execute:async c=>{const service=await import("../../chat/service.js");return service.inboxSnapshot(c.organizationId,auth(c),await service.loadChatSettings(c.organizationId,c.branchId || "default"));} });
  publish({ id:"chat.conversation.claim",description:"Claim a live-chat conversation under the configured claiming policy.",permission:"send_live_chat",capabilities:["apps.live_chat"],execute:async(c,t)=>{const service=await import("../../chat/service.js");return service.claimConversation(c.organizationId,auth(c),await service.loadChatSettings(c.organizationId,c.branchId || "default"),id(t));} });
  publish({ id:"chat.conversation.release",description:"Release the authenticated user's conversation claim.",permission:"send_live_chat",capabilities:["apps.live_chat"],execute:async(c,t)=>(await import("../../chat/service.js")).releaseConversation(c.organizationId,auth(c),id(t)) });
  publish({ id:"chat.conversation.send",description:"Send a live-chat message using claim, consent and delivery rules.",permission:"send_live_chat",capabilities:["apps.live_chat"],effect:"external",properties:{message:{type:"string",minLength:1,maxLength:8000},internal_note:{type:"boolean"}},required:["message"],execute:async(c,t,i,e)=>{const service=await import("../../chat/service.js");return service.teamSendMessage(c.organizationId,auth(c),await service.loadChatSettings(c.organizationId,c.branchId || "default"),id(t),{...i,idempotency_key:e.receiptId});} });
  publish({ id:"referrals.customer.ensure",description:"Ensure a referral offer for the authenticated organization user without exposing global partner administration.",permission:"view_reports",execute:async c=>{
    const principal=auth(c);const service=await import("../../internal/crm/referrals_service.js");
    return service.customerReferralStatus({org_id:c.organizationId,email:String(principal.identity.email || ""),name:String(principal.user.name || ""),company:String(principal.organization.name || "")});
  } });
  publish({ id:"stats.refresh",description:"Explicitly refresh the stats warehouse from domain records.",permission:"manage_projects|manage_company_settings",execute:async c=>(await import("../../stats/sync.js")).ensureStatsFreshness(c.organizationId) });
  publish({ id:"stats.schema",description:"The metrics and dimensions (ways to group them, such as by source or month) that reports and dashboards can use, with their ids and labels.",permission:"view_projects|manage_projects|manage_company_settings",effect:"read",execute:async c=>{return (await import("../../stats/service.js")).statsSchema(c.organizationId);} });
  publish({ id:"stats.query",description:"Execute validated named metric queries through the stats warehouse.",permission:"view_projects|manage_projects|manage_company_settings",effect:"read",properties:{queries:object},required:["queries"],execute:async(c,_t,i)=>{return (await import("../../stats/metrics.js")).executeStatsQueries(c.organizationId,i.queries as Input);} });
  publish({ id:"stats.views.list",description:"List the organization's saved dashboards and report views with their names and descriptions.",permission:"view_projects|manage_projects|manage_company_settings",effect:"read",execute:async c=>(await import("../../stats/service.js")).listStatsViews(c.organizationId) });
  publish({ id:"stats.view.fromPreset",description:"Create a dashboard from an existing validated preset.",permission:"manage_projects|manage_company_settings",properties:{presetId:string},required:["presetId"],execute:async(c,_t,i)=>(await import("../../stats/service.js")).createViewFromPreset(c.organizationId,String(i.presetId),auth(c).userId) });
  registered = true;
}
