/**
 * The settings behind the apps' gears (docs/architecture/settings.md, "What the assistant can change") as published
 * reads and actions: Channels, documents, reports, canvassing, the price book, Configuration and a stats view. Contacts, checklists,
 * equipment and financials publish their own; the fields of a role, team, company type or department are in
 * custom_fields/publication.ts. Each is the page's own writer run as the person, and changes only what is given.
 * Settings that no page shows are not here.
 */
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import type { PlatformAuthContext } from "../auth.js";
import { effectiveCapabilities, saveCapabilityValues } from "../capabilities.js";
import { badRequest, forbidden, notFound } from "../errors.js";
import { SUPPORTED_LOCALES } from "../localization/languages.js";
import type { TerminologyMappings } from "../localization/terminology.js";
import { registerAction } from "../publication/actions.js";
import type { Effect, JsonSchema } from "../publication/contracts.js";
import { backendImplementationDigest } from "../publication/implementation.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../storage.js";
import { PRICEBOOK_SETTINGS_WRITE_PERMISSION, readPricebookSettings, savePricebookSettings } from "../../pricebook/settings.js";
import { readReportSettings, REPORT_HIDDEN, REPORT_SHOWN, saveReportSettings } from "./reports.js";

const json = (schema: z.ZodTypeAny) => { const { $schema: _schema, ...rest } = zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>; return rest as JsonSchema; };
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();
const branch = (auth: PlatformAuthContext) => auth.branchId || "default";
const id = z.string().trim().min(1).max(200);
const nothing = z.object({}).strict();
const some = (value: object) => Object.values(value).some((one) => one !== undefined);
const NOTHING_TO_CHANGE = "Say what to change.";

type Definition<I extends z.ZodTypeAny> = {
  id: string; domain: string; description: string; effect?: Effect; permission: string; capabilities?: string[]; input: I;
  authorize?: (auth: PlatformAuthContext) => Promise<void> | void;
  run: (auth: PlatformAuthContext, input: z.infer<I>) => Promise<unknown>;
};
function publish<I extends z.ZodTypeAny>(def: Definition<I>) {
  const effect = def.effect || "write";
  registerAction({
    id: def.id, version: "1", implementation: backendImplementationDigest(), domain: def.domain, description: def.description,
    inputSchema: json(def.input), outputSchema: { type: "object" }, effect, executionKinds: ["api", "agent"], idempotency: effect === "read" ? "none" : "required",
    policy: {
      scopes: ["organization"], permissions: def.permission ? [def.permission] : [], capabilities: def.capabilities || [], systemKinds: [],
      authorize: async (ctx) => { if (!ctx.auth?.userId || ctx.auth.orgId !== ctx.organizationId) throw forbidden("action_user_required", "This runs as a signed-in person."); await def.authorize?.(ctx.auth); }
    },
    validateInput: (value) => {
      const parsed = def.input.safeParse(value);
      if (!parsed.success) throw badRequest("action_input_invalid", parsed.error.issues[0]?.message || "That request is not valid.", { issues: parsed.error.issues });
    },
    execute: async (ctx, _target, value) => JSON.parse(JSON.stringify(await def.run(ctx.auth!, def.input.parse(value) as z.infer<I>)))
  });
}

// ---- Documents: how one is sent and what every project has ------------------------------------------------------------------
const DOCUMENT_SETTINGS = "document_settings";
const optionalModule = async (auth: PlatformAuthContext) => { try { return object((await readBranchModule(auth.orgId, branch(auth), DOCUMENT_SETTINGS)).data); } catch (error) { if ((error as { statusCode?: number }).statusCode === 404) return {}; throw error; } };
type Required = { key: string; label: string; document_type: string; enabled: boolean };
const requiredOf = (data: JsonObject): Required[] => (Array.isArray(data.required_documents) ? data.required_documents : []).map(object)
  .map((one, index) => ({ key: text(one.key || one.id) || `required_${index + 1}`, label: text(one.label || one.name), document_type: text(one.document_type || one.type) || "required", enabled: one.enabled !== false })).filter((one) => one.label);
async function documentSettings(auth: PlatformAuthContext) {
  const { readDocumentDeliveryDefaults } = await import("../../documents/settings.js");
  const [data, sending] = await Promise.all([optionalModule(auth), readDocumentDeliveryDefaults(auth.orgId, branch(auth))]);
  return { data, shown: { attach_pdf: sending.send_include_pdf, portal_link: sending.send_include_portal, completion_message: sending.completion_message, required_documents: requiredOf(data).map((one) => ({ name: one.label, type: one.document_type, on: one.enabled })) } };
}
const keyOf = (label: string, taken: Set<string>) => { const base = label.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "required"; let key = base, count = 2; while (taken.has(key)) key = `${base}_${count++}`; taken.add(key); return key; };

const paper = z.enum(["portrait", "landscape"]);
let registered = false;
export function registerAppSettingsPublication() {
  if (registered) return; registered = true;

  // ---- Channels ---------------------------------------------------------------------------------------------------------------
  const CHANNELS = { domain: "channels", capabilities: ["apps.channels"] };
  const huddles = async (orgId: string) => {
    const { effectiveByKey, values } = await effectiveCapabilities(orgId);
    return { record_huddles: effectiveByKey["channels.recording"] === true, record_video: values["channels.record_video"] === true };
  };
  publish({
    ...CHANNELS, id: "channels.settings.read", effect: "read", input: nothing, permission: "",
    description: "Read Channels' settings: the person's own notifications, the team channels they can see with their ids (archived ones too), and whether huddles are recorded.",
    run: async (auth) => {
      const service = await import("../../channels/service.js");
      const [mine, channels, recording] = await Promise.all([service.collaborationPreferences(auth), service.listChannelsForUser(auth, { includeArchived: true }), huddles(auth.orgId)]);
      return {
        notifications: { notify: text((mine as JsonObject).default_notify_level) || "mentions", paused: object((mine as JsonObject).dnd).enabled === true }, ...recording,
        channels: (channels as JsonObject[]).filter((one) => one.type === "public" || one.type === "private").map((one) => ({ id: one.id, name: one.name, topic: text(one.topic), private: one.type === "private", archived: !!one.archived_at }))
      };
    }
  });
  publish({
    ...CHANNELS, id: "channels.settings.save", permission: "manage_channels|manage_company_settings",
    description: "Whether huddles are recorded (record_huddles; everyone in one sees it) and whether a recording keeps cameras and shared screens (record_video).",
    input: z.object({ record_huddles: z.boolean().optional(), record_video: z.boolean().optional() }).strict().refine(some, NOTHING_TO_CHANGE),
    run: async (auth, input) => {
      await saveCapabilityValues(auth.orgId, { ...(input.record_huddles === undefined ? {} : { "channels.recording": input.record_huddles }), ...(input.record_video === undefined ? {} : { "channels.record_video": input.record_video }) });
      return huddles(auth.orgId);
    }
  });
  publish({
    ...CHANNELS, id: "channels.notifications.save", permission: "",
    description: "Change this person's own channel notifications: notify is what tells them (all messages, only mentions and replies, or muted for nothing) and paused turns do not disturb on or off. A channel they set by itself keeps its own choice. Never anyone else's.",
    input: z.object({ notify: z.enum(["all", "mentions", "muted"]).optional(), paused: z.boolean().optional() }).strict().refine(some, NOTHING_TO_CHANGE),
    run: async (auth, input) => {
      const service = await import("../../channels/service.js"), now = await service.collaborationPreferences(auth) as JsonObject;
      const next = await service.saveCollaborationPreferences(auth, { ...(input.notify ? { default_notify_level: input.notify } : {}), ...(input.paused === undefined ? {} : { dnd: { ...object(now.dnd), enabled: input.paused } }) }) as JsonObject;
      return { notifications: { notify: text(next.default_notify_level), paused: object(next.dnd).enabled === true } };
    }
  });
  const channelShown = (channel: JsonObject) => ({ channel: { id: channel.id, name: channel.name, topic: text(channel.topic), archived: !!channel.archived_at } });
  publish({
    ...CHANNELS, id: "channels.channel.create", permission: "",
    description: "Make a team channel anyone in the company can join. Needs the right to make channels. Nobody is messaged.",
    input: z.object({ name: z.string().trim().min(1).max(80), topic: z.string().trim().max(500).optional() }).strict(),
    run: async (auth, input) => channelShown(await (await import("../../channels/service.js")).createChannel(auth, { type: "public", name: input.name, topic: input.topic || "", member_user_ids: [] }) as JsonObject)
  });
  publish({
    ...CHANNELS, id: "channels.channel.archive", permission: "",
    description: "Put a team channel away (archived true) or bring it back (false). Its messages are kept. Only a channel's admins may. The id is from channels.settings.read.",
    input: z.object({ channel_id: id, archived: z.boolean() }).strict(),
    run: async (auth, input) => channelShown(await (await import("../../channels/service.js")).setChannelArchived(auth, input.channel_id, input.archived) as JsonObject)
  });

  // ---- Documents --------------------------------------------------------------------------------------------------------------
  const DOCUMENTS = { domain: "documents", permission: "manage_company_settings" };
  publish({
    ...DOCUMENTS, id: "documents.settings.read", effect: "read", input: nothing, capabilities: ["platform.project_docs"],
    description: "Read how documents are sent (attach_pdf, portal_link, and completion_message, what a customer reads once one is signed and paid) and the documents every project needs.",
    run: async (auth) => (await documentSettings(auth)).shown
  });
  publish({
    ...DOCUMENTS, id: "documents.settings.save", capabilities: ["platform.project_docs"],
    description: "Change how documents are sent from now on, and the documents every project needs. completion_message is what the customer reads once a document is signed and paid; {{company}} is the company's name in it. required_documents replaces the whole list, in order: read documents.settings.read first and keep the ones that stay. A document of the type given counts as that one; on false keeps it in the list without asking for it.",
    input: z.object({
      attach_pdf: z.boolean().optional(), portal_link: z.boolean().optional(), completion_message: z.string().trim().max(2000).optional(),
      required_documents: z.array(z.object({ name: z.string().trim().min(1).max(160), type: z.string().trim().max(60).optional(), on: z.boolean().optional() }).strict()).max(60).optional()
    }).strict().refine(some, NOTHING_TO_CHANGE),
    run: async (auth, input) => {
      const { data, shown } = await documentSettings(auth), now = requiredOf(data);
      const next: JsonObject = {
        ...data, send_include_pdf: input.attach_pdf ?? shown.attach_pdf, send_include_portal: input.portal_link ?? shown.portal_link, completion_message: input.completion_message ?? shown.completion_message
      };
      if (input.required_documents) {
        const taken = new Set(now.map((one) => one.key));
        // One that keeps its name keeps its key, so what projects already filed under it still counts.
        next.required_documents = input.required_documents.map(({ name, type, on }) => {
          const kept = now.find((one) => one.label.toLowerCase() === name.toLowerCase());
          return { key: kept?.key || keyOf(name, taken), label: name, document_type: type || kept?.document_type || "required", enabled: on ?? kept?.enabled ?? true };
        });
      }
      await saveBranchModule(auth.orgId, branch(auth), DOCUMENT_SETTINGS, { data: next, metadata: { kind: "branch_document_settings", source: "document_settings_action" } }, { replace: true });
      return (await documentSettings(auth)).shown;
    }
  });
  const TAGS = { ...DOCUMENTS, capabilities: ["documents.templates_studio"] };
  const tagShown = ({ id: tagId, label, archived }: { id: string; label?: unknown; archived?: unknown }) => ({ id: tagId, label: text(label), archived: archived === true });
  publish({
    ...TAGS, id: "documents.tags.list", effect: "read", input: nothing,
    description: "List the tags documents and templates carry, with their ids and whether each is archived.",
    run: async (auth) => ({ tags: (await (await import("../../documents/tag-catalog.js")).listDocumentTags(auth.orgId)).map(tagShown) })
  });
  publish({
    ...TAGS, id: "documents.tag.save",
    description: "Add a document tag (label alone), rename one (tag_id and label), or archive one or bring it back (tag_id and archived). Documents that carry it keep it. Ids are from documents.tags.list.",
    input: z.object({ tag_id: id.optional(), label: z.string().trim().min(1).max(80).optional(), archived: z.boolean().optional() }).strict()
      .refine((one) => one.tag_id ? one.label !== undefined || one.archived !== undefined : one.label !== undefined, "Give a new tag's name, or a tag and what changes."),
    run: async (auth, input) => {
      const { changeDocumentTag, createDocumentTag, listDocumentTags } = await import("../../documents/tag-catalog.js");
      if (!input.tag_id) return { tag: tagShown(await createDocumentTag(auth.orgId, auth.userId, input.label!)) };
      const tag = (await listDocumentTags(auth.orgId)).find((one) => one.id === input.tag_id);
      if (!tag) throw notFound("document_tag_missing", "There is no such tag.");
      return { tag: tagShown(await changeDocumentTag(auth.orgId, auth.userId, tag.id, { expected_revision: tag.revision, ...(input.label ? { label: input.label } : {}), ...(input.archived === undefined ? {} : { archived: input.archived }) })) };
    }
  });

  // ---- Reports ----------------------------------------------------------------------------------------------------------------
  const REPORTS = { domain: "reports", permission: "manage_report_settings|manage_company_settings" };
  publish({
    ...REPORTS, id: "reports.settings.read", effect: "read", input: nothing,
    description: "Read what a new measurement report is made with: page orientation, roof pitch notation (null: the usual one for the company's units) and which parts of the customer's report are shown.",
    run: async (auth) => readReportSettings(auth.orgId, branch(auth))
  });
  publish({
    ...REPORTS, id: "reports.settings.save",
    description: "Change what measurement reports ordered from now on are made with; reports already made stay as they are. roof_reports and full_exterior_reports are page orientations, dimension_context adds context to exterior dimensions, roof_pitch is 6/12 (rise_12) or degrees. shown turns parts of the customer's report on or off: cover_* is on its cover, page_* a page, ext_page_* a Full Exterior page.",
    input: z.object({
      roof_reports: paper.optional(), full_exterior_reports: paper.optional(), dimension_context: z.boolean().optional(), roof_pitch: z.enum(["rise_12", "degrees"]).optional(),
      shown: z.object(Object.fromEntries([...REPORT_SHOWN, ...REPORT_HIDDEN].map((key) => [key, z.boolean().optional()]))).strict().optional()
    }).strict().refine(some, NOTHING_TO_CHANGE),
    run: async (auth, { shown, ...change }) => saveReportSettings(auth.orgId, branch(auth), { ...change, ...(shown ? { shown: Object.fromEntries(Object.entries(shown).filter(([, on]) => on !== undefined)) as Record<string, boolean> } : {}) })
  });
  const DEFAULTS = { domain: "reports", permission: "manage_company_settings", capabilities: ["platform.materials"] };
  publish({
    ...DEFAULTS, id: "reports.defaults.read", effect: "read", input: nothing,
    description: "Read the default materials and labor worked out from a measurement report: the settings with their revision, each line in plain English (described), and the measurements and work a line can use (catalog).",
    run: async (auth) => {
      const defaults = await import("../../materials/measurement-defaults.js"), now = await defaults.readMeasurementDefaults(auth.orgId);
      return { ...now, described: await defaults.describeMeasurementDefaults(auth.orgId, now.settings), catalog: defaults.measurementDefaultsCatalog() };
    }
  });
  publish({
    ...DEFAULTS, id: "reports.defaults.save",
    description: "Save the default materials and labor. settings is the whole object from reports.defaults.read with only the asked changes made (materials.waste holds the waste percentages, materials.rules the lines, labor.items the work) and expected_revision the revision it had. Projects whose materials are already generated stay as they are.",
    input: z.object({ settings: z.record(z.string(), z.unknown()), expected_revision: z.number().int().nonnegative() }).strict(),
    run: async (auth, input) => {
      const defaults = await import("../../materials/measurement-defaults.js"), now = await defaults.saveMeasurementDefaults(auth.orgId, input);
      return { revision: now.revision, described: await defaults.describeMeasurementDefaults(auth.orgId, now.settings) };
    }
  });

  // ---- Canvassing -------------------------------------------------------------------------------------------------------------
  const CANVASSING = { domain: "canvassing", permission: "manage_company_settings", capabilities: ["canvassing.app"] };
  const canvassing = async (auth: PlatformAuthContext) => {
    const service = await import("../../canvassing/service.js"), config = await service.readCanvassingConfig(auth.orgId, branch(auth)), types = await service.doorAppointmentTypes(auth.orgId, branch(auth), config);
    return { service, config, shown: { outcomes: config.outcomes, appointment_type_ids: types.ids, appointment_types_are_usual: types.default } };
  };
  publish({
    ...CANVASSING, id: "canvassing.settings.read", effect: "read", input: nothing,
    description: "Read canvassing's settings: what can happen at a door (outcomes, with what each does by itself; retired ones are hidden from reps) and the appointment types a rep may book there.",
    run: async (auth) => (await canvassing(auth)).shown
  });
  const { canvassingOutcomeShape } = outcomeInput();
  publish({
    ...CANVASSING, id: "canvassing.settings.save",
    description: "Change canvassing's settings. outcome adds one (no id) or changes the one with that id, only what is given; retired true hides it from reps and false shows it again. remove_outcome_id deletes one no knock has used. outcome_order is every id in the order reps see them. appointment_type_ids is the whole list of what a rep may book at a door. Read canvassing.settings.read first.",
    input: z.object({ outcome: canvassingOutcomeShape.optional(), remove_outcome_id: id.optional(), outcome_order: z.array(id).max(30).optional(), appointment_type_ids: z.array(id).min(1).max(50).optional() }).strict().refine(some, NOTHING_TO_CHANGE),
    run: async (auth, input) => {
      const { service, config } = await canvassing(auth), change: JsonObject = {};
      let outcomes = config.outcomes.map((one) => ({ ...one })) as JsonObject[];
      if (input.outcome) {
        const { id: outcomeId, revisit_days, ...given } = input.outcome, set = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
        let one = outcomes.find((each) => each.id === outcomeId);
        if (outcomeId && !one) throw notFound("canvassing_outcome_missing", "There is no such outcome. Read canvassing.settings.read first.");
        if (!one) {
          if (!given.label) throw badRequest("canvassing_outcome_name", "A new outcome needs a name.");
          one = { id: keyOf(given.label, new Set(outcomes.map((each) => text(each.id)))).replace(/-/g, "_").replace(/^[^a-z]+/, "") || `outcome_${outcomes.length + 1}`, color: "#2563eb", icon: "fa-circle-question", contact: true };
          outcomes.push(one);
        }
        Object.assign(one, set);
        if (revisit_days === 0) delete one.revisit_days; else if (revisit_days) one.revisit_days = revisit_days;
      }
      if (input.remove_outcome_id) {
        if (!outcomes.some((one) => one.id === input.remove_outcome_id)) throw notFound("canvassing_outcome_missing", "There is no such outcome.");
        outcomes = outcomes.filter((one) => one.id !== input.remove_outcome_id);
      }
      if (input.outcome_order) { const at = new Map(input.outcome_order.map((each, index) => [each, index])); outcomes.sort((a, b) => (at.get(text(a.id)) ?? 999) - (at.get(text(b.id)) ?? 999)); }
      if (input.outcome || input.remove_outcome_id || input.outcome_order) change.outcomes = outcomes.map((one, index) => ({ ...one, order: (index + 1) * 10 }));
      if (input.appointment_type_ids) change.appointment_type_ids = input.appointment_type_ids;
      await service.saveCanvassingConfig(auth.orgId, branch(auth), change);
      return (await canvassing(auth)).shown;
    }
  });

  // ---- The price book: what of it shows ---------------------------------------------------------------------------------------
  const PRICEBOOK = { domain: "pricebook", permission: PRICEBOOK_SETTINGS_WRITE_PERMISSION, capabilities: ["platform.pricebook"] };
  const bookShown = ({ global_catalog: _soon, ...shown }: Awaited<ReturnType<typeof readPricebookSettings>>) => shown;
  publish({
    ...PRICEBOOK, id: "pricebook.settings.read", effect: "read", input: nothing,
    description: "Read which prices and costs show on a project's material and labor lists (list_money), and what a price book item can have: SKUs, colors, price behaviors and the company's own variants.",
    run: async (auth) => bookShown(await readPricebookSettings(auth.orgId))
  });
  publish({
    ...PRICEBOOK, id: "pricebook.settings.save",
    description: "Show or hide prices (what the customer pays) and costs (what it costs the company) on material and labor lists, and turn on SKUs, color_variants, price_variants (how long a quoted price holds) or custom_variants for price book items. Give only what changes; the price book keeps every price and cost either way.",
    input: z.object({
      list_money: z.object({ material_prices: z.boolean(), material_costs: z.boolean(), labor_prices: z.boolean(), labor_costs: z.boolean() }).partial().strict().refine(some, NOTHING_TO_CHANGE).optional(),
      skus: z.boolean().optional(), color_variants: z.boolean().optional(), price_variants: z.boolean().optional(), custom_variants: z.boolean().optional()
    }).strict().refine(some, NOTHING_TO_CHANGE),
    run: async (auth, input) => bookShown(await savePricebookSettings(auth.orgId, input))
  });

  // ---- Configuration: words, how projects are named and opened, celebrations and insights ---------------------------------------
  const CONFIGURATION = { domain: "configuration", permission: "manage_company_settings", capabilities: ["platform.configuration"] };
  const WORDS = { ...CONFIGURATION, capabilities: ["platform.configuration", "platform.terminology_settings"] };
  const moduleData = async (auth: PlatformAuthContext, moduleId: string) => { try { return object((await readBranchModule(auth.orgId, branch(auth), moduleId)).data); } catch (error) { if ((error as { statusCode?: number }).statusCode === 404) return {}; throw error; } };
  const titleMode = z.enum(["all_contacts", "customer_name", "address", "manual"]), celebration = z.enum(["on", "small_only", "off"]);
  const configuration = async (auth: PlatformAuthContext) => {
    const [projects, insights] = await Promise.all([moduleData(auth, "project_configuration"), moduleData(auth, "insights_settings")]);
    const shown = {
      project_title: titleMode.catch("all_contacts").parse(projects.title_mode), project_tray: String(projects.default_project_tray ?? "notes"),
      celebrations: celebration.catch("on").parse(projects.celebrations_mode || object(projects.celebrations).mode), insights: insights.enabled !== false, insight_questions: insights.enabled !== false && insights.agent_enabled === true
    };
    return { projects, insights, shown };
  };
  publish({
    ...CONFIGURATION, id: "configuration.settings.read", effect: "read", input: nothing,
    description: "Read how projects are named (project_title), which tray opens beside one (project_tray; off is none), celebrations, and whether insights (recommendations) show and can be asked questions.",
    run: async (auth) => (await configuration(auth)).shown
  });
  publish({
    ...CONFIGURATION, id: "configuration.settings.save",
    description: "Change how projects are named: all_contacts, customer_name (the first contact), address, or manual (typed). Also project_tray, the tray that opens beside a project (as configuration.settings.read names it; notes is the usual one, off for none), celebrations (on, small_only or off), insights, and insight_questions, which needs insights on.",
    input: z.object({ project_title: titleMode.optional(), project_tray: z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/).optional(), celebrations: celebration.optional(), insights: z.boolean().optional(), insight_questions: z.boolean().optional() }).strict().refine(some, NOTHING_TO_CHANGE),
    run: async (auth, input) => {
      const { projects, insights, shown } = await configuration(auth), next = { ...shown, ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) };
      if (input.project_title || input.project_tray || input.celebrations) await saveBranchModule(auth.orgId, branch(auth), "project_configuration", { data: { ...projects, title_mode: next.project_title, default_project_tray: next.project_tray, celebrations_mode: next.celebrations }, metadata: { kind: "branch_project_configuration", source: "configuration_action" } }, { replace: true });
      if (input.insights !== undefined || input.insight_questions !== undefined) await saveBranchModule(auth.orgId, branch(auth), "insights_settings", { data: { ...insights, enabled: next.insights, agent_enabled: next.insights && next.insight_questions }, metadata: { kind: "branch_insights_settings", source: "configuration_action" } }, { replace: true });
      return (await configuration(auth)).shown;
    }
  });
  const FIELDS = { ...CONFIGURATION, capabilities: ["platform.configuration", "platform.custom_fields"] };
  const owner = z.enum(["project", "contact", "organization"]).describe("What the field is on: a project, a contact, or the company itself.");
  const answer = z.enum(["text", "multiline", "email", "phone", "url", "number", "integer", "currency", "percentage", "date", "datetime", "toggle", "select", "radio", "multiselect"]).describe("The kind of answer; select, radio and multiselect take choices.");
  const fields = async (auth: PlatformAuthContext) => {
    const [mine, main] = await Promise.all([moduleData(auth, "custom_fields"), branch(auth) === "default" ? null : moduleData({ ...auth, branchId: "default" }, "custom_fields")]);
    const list = (data: JsonObject | null) => (Array.isArray(data?.fields) ? data.fields : []).map(object), of = (one: JsonObject) => text(one.entity) || "project";
    return { at: (entity: string) => entity === "organization" && main ? { branchId: "default", data: main, list: list(main) } : { branchId: branch(auth), data: mine, list: list(mine) }, of };
  };
  const fieldShown = (one: JsonObject) => ({
    key: text(one.path || one.key), label: text(one.label), type: text(one.type) || "text", ...(Array.isArray(one.options) && one.options.length ? { choices: one.options.map((each) => typeof each === "string" ? each : text(object(each).label || object(each).value)) } : {}),
    ...(text(one.description) ? { hint: text(one.description) } : {}), required: one.required === true, on: one.enabled !== false, ...(one.builtin ? { always_there: true } : {}), ...(one.calculation ? { filled_in_from_other_data: true } : {})
  });
  const putFields = async (auth: PlatformAuthContext, at: { branchId: string; data: JsonObject }, list: JsonObject[]) => { await saveBranchModule(auth.orgId, at.branchId, "custom_fields", { data: { ...at.data, version: 4, fields: list }, metadata: { kind: "branch_custom_fields", source: "configuration_action" } }, { replace: true }); };
  publish({
    ...FIELDS, id: "configuration.fields.read", effect: "read", input: z.object({ on: owner }).strict(),
    description: "List the custom fields on projects, contacts or the company: key, label, the kind of answer and its choices. Fields of a role, team or department are custom-fields-homes.",
    run: async (auth, input) => { const all = await fields(auth); return { fields: all.at(input.on).list.filter((one) => all.of(one) === input.on).map(fieldShown) }; }
  });
  publish({
    ...FIELDS, id: "configuration.field.save",
    description: "Add a custom field to projects, contacts or the company (label, no key), or change one (its key from configuration.fields.read, and only what changes). choices is the whole list in order; what is already chosen on a record stays. off hides it and keeps what was filled in.",
    input: z.object({ on: owner, key: id.optional(), label: z.string().trim().min(1).max(160).optional(), type: answer.optional(), choices: z.array(z.string().trim().min(1).max(200)).min(1).max(200).optional(), hint: z.string().trim().max(500).optional(), required: z.boolean().optional(), off: z.boolean().optional() }).strict()
      .refine(({ on: _on, key: _key, ...change }) => some(change), NOTHING_TO_CHANGE),
    run: async (auth, input) => {
      const all = await fields(auth), at = all.at(input.on), list = at.list.map((one) => ({ ...one })), same = (one: JsonObject) => all.of(one) === input.on;
      let one = input.key ? list.find((each) => same(each) && text(each.path || each.key) === input.key) : undefined;
      if (input.key && !one) throw notFound("custom_field_missing", "There is no such field. Read configuration.fields.read first.");
      if (!one) {
        if (!input.label) throw badRequest("custom_field_name", "A new field needs a name.");
        const key = keyOf(input.label.slice(0, 60), new Set(list.filter(same).map((each) => text(each.path || each.key)))).replace(/-/g, "_");
        one = { entity: input.on, path: key, key, type: "text", enabled: true, required: false, show_in_overview: true, order: list.length };
        list.push(one);
      }
      if (one.calculation && input.type) throw badRequest("custom_field_calculated", "This field is filled in from other data; its kind of answer follows that.");
      const before = (Array.isArray(one.options) ? one.options : []).map((each) => typeof each === "string" ? { value: each, label: each } : object(each));
      if (input.label) one.label = input.label;
      if (input.type) one.type = input.type;
      if (input.hint !== undefined) one.description = input.hint;
      if (input.required !== undefined) one.required = input.required;
      if (input.off !== undefined) one.enabled = !input.off;
      if (input.choices) one.options = input.choices.map((label) => before.find((each) => text(each.label) === label || text(each.value) === label) || { value: label, label });
      if (["select", "radio", "multiselect"].includes(text(one.type)) && !(Array.isArray(one.options) && one.options.length)) throw badRequest("custom_field_choices", "Say what the choices are.");
      await putFields(auth, at, list);
      return { field: fieldShown(one) };
    }
  });
  publish({
    ...FIELDS, id: "configuration.field.remove",
    description: "Delete a custom field from projects, contacts or the company. What was filled in is kept but no longer shown. Only when the person asked for this field to be deleted.",
    input: z.object({ on: owner, key: id }).strict(),
    run: async (auth, input) => {
      const all = await fields(auth), at = all.at(input.on), mine = (one: JsonObject) => all.of(one) === input.on && text(one.path || one.key) === input.key, one = at.list.find(mine);
      if (!one) throw notFound("custom_field_missing", "There is no such field.");
      if (one.builtin) throw badRequest("custom_field_builtin", "This field is always there. It cannot be deleted.");
      await putFields(auth, at, at.list.filter((each) => !mine(each)));
      return { removed: input.key };
    }
  });
  const language = z.enum(SUPPORTED_LOCALES).default("en-US").describe("The language the word is for.");
  const words = async (auth: PlatformAuthContext, locale: string) => {
    const { terminologyContract } = await import("../localization/terminology-defaults.js"), terms = await import("../localization/terminology.js"), data = await moduleData(auth, "variable_mappings"), all = terminologyContract();
    const own = (key: string) => terms.terminologyOverride(key, locale, data as TerminologyMappings) || "";
    return { data, all, canonical: terms.canonicalTerm, shown: (key: string) => ({ key, usual: all[key]!.label, own: own(key) || null }) };
  };
  publish({
    ...WORDS, id: "configuration.words.read", effect: "read",
    description: "Find the words the company can change (what a project, a customer, a tab or a page is called): key, the usual word and the company's own, if it has one. search looks in both; without it, only the changed ones are listed.",
    input: z.object({ search: z.string().trim().max(80).optional(), language }).strict(),
    run: async (auth, input) => {
      const found = await words(auth, input.language), look = (input.search || "").toLowerCase();
      const list = Object.keys(found.all).filter((key) => found.canonical(key) === key).map(found.shown).filter((one) => look ? [one.key, one.usual, one.own || ""].some((each) => each.toLowerCase().includes(look)) : one.own);
      return { words: list.slice(0, 80), more: Math.max(0, list.length - 80) };
    }
  });
  publish({
    ...WORDS, id: "configuration.words.save",
    description: "Change what things are called everywhere in FirstMate, in one language. Keys are from configuration.words.read; an empty word goes back to the usual one. A thing said both ways (project and projects) is two words: change both.",
    input: z.object({ words: z.array(z.object({ key: z.string().trim().min(3).max(200), word: z.string().trim().max(160) }).strict()).min(1).max(40), language }).strict(),
    run: async (auth, input) => {
      const found = await words(auth, input.language), labels = structuredClone(object(object(found.data.localized_labels)[input.language])), keys: string[] = [];
      for (const { key, word } of input.words) {
        if (!found.all[key]) throw notFound("word_missing", `There is no word ${key}. Read configuration.words.read first.`);
        const kept = found.canonical(key), dot = kept.indexOf("."), space = kept.slice(0, dot);
        labels[space] = { ...object(labels[space]), [kept.slice(dot + 1)]: word }; keys.push(kept);
      }
      await saveBranchModule(auth.orgId, branch(auth), "variable_mappings", { data: { ...found.data, schema_version: 1, localized_labels: { ...object(found.data.localized_labels), [input.language]: labels } }, metadata: { kind: "branch_variable_mappings", source: "configuration_action" } }, { replace: true });
      const now = await words(auth, input.language);
      return { words: keys.map(now.shown) };
    }
  });

  // ---- A stats view -----------------------------------------------------------------------------------------------------------
  const STATS = { domain: "stats", permission: "manage_projects|manage_company_settings", capabilities: ["apps.stats"] };
  publish({
    ...STATS, id: "stats.view.save",
    description: "Rename a stats view or change its description, icon or color. Its widgets stay. The id is from stats.views.list.",
    input: z.object({ view_id: id, title: z.string().trim().min(1).max(60).optional(), description: z.string().trim().max(300).optional(), icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }).strict()
      .refine(({ view_id: _view, ...change }) => some(change), NOTHING_TO_CHANGE),
    run: async (auth, { view_id, ...change }) => {
      const { readStatsView, saveStatsView } = await import("../../stats/service.js"), view = await readStatsView(auth.orgId, view_id) as JsonObject;
      const next = Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined));
      const saved = await saveStatsView(auth.orgId, { ...view, ...next, definition: { ...object(view.definition), ...next }, id: view_id, created_by_user_id: auth.userId }) as JsonObject;
      return { view: { id: saved.id, title: saved.title, description: saved.description, icon: saved.icon, color: saved.color } };
    }
  });
  publish({
    ...STATS, id: "stats.view.delete",
    description: "Delete a stats view for good, for everyone. The numbers it showed are not touched. Only when the person asked for this view to be deleted.",
    input: z.object({ view_id: id }).strict(),
    run: async (auth, input) => { await (await import("../../stats/service.js")).deleteStatsView(auth.orgId, input.view_id); return { deleted: input.view_id }; }
  });
}

/** An outcome as given by someone changing one: everything optional, and 0 days takes "come back later" off. */
function outcomeInput() {
  return { canvassingOutcomeShape: z.object({
    id: id.optional(), label: z.string().trim().min(1).max(40).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/).optional(),
    contact: z.boolean().optional().describe("Someone was spoken to."), lead_eligible: z.boolean().optional().describe("The door can be made a lead."),
    appointment: z.boolean().optional().describe("Opens the booking form."), do_not_knock: z.boolean().optional().describe("The door is never knocked again."),
    revisit_days: z.number().int().min(0).max(730).optional().describe("Come back after this many days; 0 for never."), tags: z.array(z.string().trim().min(1).max(30)).max(12).optional(), retired: z.boolean().optional()
  }).strict() };
}
