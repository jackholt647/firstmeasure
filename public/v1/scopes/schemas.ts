import { deliverablesSchema } from "../materials/calculus-contract.js";
import { z } from "zod";

import { jsonObjectSchema, workAutomationBindingsSchema, workNodeDefinitionSchema } from "../work/schemas.js";

const scopeDefinitionIdSchema = z.string().trim().min(1).max(180);

export const scopeMaterialSelectorSchema = jsonObjectSchema.extend({
  match: z.enum(["any", "all"]).optional(),
  pricebook_item_ids: z.array(scopeDefinitionIdSchema).optional(),
  item_type_ids: z.array(scopeDefinitionIdSchema).optional(),
  categories: z.array(z.string().trim().min(1).max(180)).optional(),
  tags: z.array(z.string().trim().min(1).max(180)).optional(),
  exclude_pricebook_item_ids: z.array(scopeDefinitionIdSchema).optional(),
  exclude_item_type_ids: z.array(scopeDefinitionIdSchema).optional(),
  exclude_categories: z.array(z.string().trim().min(1).max(180)).optional(),
  exclude_tags: z.array(z.string().trim().min(1).max(180)).optional(),
  default: z.boolean().optional()
}).passthrough();

export const scopeScheduleDependencySchema = jsonObjectSchema.extend({
  list_id: scopeDefinitionIdSchema,
  type: z.enum(["finish_to_start", "start_to_start", "finish_to_finish"]).optional(),
  lag_minutes: z.number().int().min(-129_600).max(129_600).optional(),
  lag_days: z.number().min(-90).max(90).optional()
}).passthrough();

export const scopeMaterialScheduleSchema = jsonObjectSchema.extend({
  enabled: z.boolean().optional(),
  event_type_default_id: scopeDefinitionIdSchema.optional(),
  title: z.string().trim().min(1).max(300).optional(),
  kind: z.string().trim().min(1).max(120).optional(),
  icon: z.string().trim().max(120).optional(),
  color: z.string().trim().max(80).optional(),
  source_node_template_id: scopeDefinitionIdSchema.optional(),
  lock_on_order: z.boolean().optional(),
  // Where this list's event sits relative to its span: { anchor, offset, duration, all_day }.
  placement: jsonObjectSchema.optional(),
  // Lists sharing a group_id sit under one span per scope piece; depends_on
  // links this list's event after another list's event.
  group_id: scopeDefinitionIdSchema.optional(),
  group_title: z.string().trim().min(1).max(300).optional(),
  group_color: z.string().trim().max(80).optional(),
  // How long the span should run when it is first put on the calendar.
  group_duration: jsonObjectSchema.optional(),
  depends_on: z.array(scopeScheduleDependencySchema).optional(),
  // Seeds `event.confirmation` on the generated event, so a scope template can
  // declare "appointments of this kind always ask the customer to confirm"
  // without anyone configuring each appointment by hand.
  confirmation: jsonObjectSchema.optional(),
  // Seeds per-event customer scheduling/rescheduling policy. An explicit event
  // value wins so staff can tighten or disable one appointment without
  // changing the scope template.
  customer_scheduling: jsonObjectSchema.optional()
}).passthrough();

export const scopeMaterialOrderSourceSchema = jsonObjectSchema.extend({
  id: scopeDefinitionIdSchema,
  name: z.string().trim().min(1).max(300),
  kind: z.enum(["manual", "integration"]).optional(),
  status: z.enum(["active", "coming_soon", "disabled"]).optional(),
  provider: z.string().trim().max(180).optional()
}).passthrough();

export const scopeMaterialListDefinitionSchema = jsonObjectSchema.extend({
  id: scopeDefinitionIdSchema,
  title: z.string().trim().min(1).max(300),
  color: z.string().trim().min(1).max(80),
  selector: scopeMaterialSelectorSchema,
  schedule: scopeMaterialScheduleSchema.optional(),
  order_source_ids: z.array(scopeDefinitionIdSchema).optional(),
  metadata: jsonObjectSchema.optional()
}).passthrough();

export const scopeMaterialsDefinitionSchema = jsonObjectSchema.extend({
  enabled: z.boolean().optional(),
  assignment: z.enum(["first_match", "all_matches"]).optional(),
  lists: z.array(scopeMaterialListDefinitionSchema),
  order_sources: z.array(scopeMaterialOrderSourceSchema).optional(),
  metadata: jsonObjectSchema.optional()
}).passthrough();

export const scopeResourceTypeSchema = z.enum(["material", "labor", "equipment"]);

export const scopeResourceListDefinitionSchema = jsonObjectSchema.extend({
  id: scopeDefinitionIdSchema,
  resource_type: scopeResourceTypeSchema,
  title: z.string().trim().min(1).max(300),
  color: z.string().trim().min(1).max(80),
  selector: scopeMaterialSelectorSchema.optional(),
  schedule: scopeMaterialScheduleSchema.optional(),
  items: z.array(jsonObjectSchema).optional(),
  controls: jsonObjectSchema.optional(),
  order_source_ids: z.array(scopeDefinitionIdSchema).optional(),
  metadata: jsonObjectSchema.optional()
}).passthrough();

export const scopeResourcesDefinitionSchema = jsonObjectSchema.extend({
  enabled: z.boolean().optional(),
  terminology: jsonObjectSchema.optional(),
  types: jsonObjectSchema.optional(),
  lists: z.array(scopeResourceListDefinitionSchema),
  order_sources: z.array(scopeMaterialOrderSourceSchema).optional(),
  extension_points: z.array(jsonObjectSchema).optional(),
  metadata: jsonObjectSchema.optional()
}).passthrough();

const scopeCustomFieldPathSchema = z.string().trim().min(1).max(780)
  .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/, "Custom field paths use letters, numbers, underscores, hyphens, and dots.");

export const scopeCustomFieldGroupSchema = jsonObjectSchema.extend({
  path: scopeCustomFieldPathSchema,
  label: z.string().trim().min(1).max(300),
  description: z.string().max(2_000).optional(),
  order: z.number().int().optional(),
  collapsed_by_default: z.boolean().optional(),
  location: z.enum(["project_left", "project_overview", "background"]).optional(),
  icon: z.string().trim().max(120).optional()
}).passthrough();

export const scopeCustomFieldDefaultSourceSchema = jsonObjectSchema.extend({
  source: z.enum(["event_assignment", "first_event_assignee", "appointment_assignee", "event_scheduler"]).optional(),
  event_type_id: scopeDefinitionIdSchema.optional(),
  selection: z.enum(["first_qualifying", "primary", "all"]).optional(),
  write_mode: z.enum(["if_empty"]).optional(),
  fallback_source: z.enum(["proposal_creator"]).optional()
}).passthrough();

export const scopeCustomFieldDefinitionSchema = jsonObjectSchema.extend({
  id: scopeDefinitionIdSchema.optional(),
  path: scopeCustomFieldPathSchema,
  label: z.string().trim().min(1).max(300),
  description: z.string().max(4_000).optional(),
  type: z.enum([
    "text", "multiline", "email", "phone", "url", "number", "integer", "array", "object", "currency", "percentage", "slider",
    "date", "datetime", "boolean", "toggle", "select", "radio", "multiselect", "tags", "list",
    "key_value", "json", "formula", "organization_user", "resource_group", "organization_connection",
    "assignable_subject", "contact", "human_contact", "org_contact", "media", "photo", "video", "audio"
  ]),
  cardinality: z.enum(["one", "many"]).optional(),
  group_path: scopeCustomFieldPathSchema.optional(),
  required: z.boolean().optional(),
  enabled: z.boolean().optional(),
  read_only: z.boolean().optional(),
  show_in_overview: z.boolean().optional(),
  show_in_scope: z.boolean().optional(),
  background_only: z.boolean().optional(),
  order: z.number().int().optional(),
  assignment_policy: jsonObjectSchema.optional(),
  default_from: scopeCustomFieldDefaultSourceSchema.optional(),
  ui: jsonObjectSchema.optional(),
  default_value: z.unknown().optional()
}).passthrough();

export const scopeCustomFieldsDefinitionSchema = jsonObjectSchema.extend({
  groups: z.array(scopeCustomFieldGroupSchema).max(100).optional(),
  fields: z.array(scopeCustomFieldDefinitionSchema).max(500).optional()
}).passthrough();

export const scopeEmailForwardingTargetSchema = jsonObjectSchema.extend({
  kind: z.enum(["custom_field", "organization_user", "email"]),
  custom_field_path: scopeCustomFieldPathSchema.optional(),
  user_id: scopeDefinitionIdSchema.optional(),
  email: z.string().trim().email().max(500).optional()
}).passthrough().superRefine((value, context) => {
  if (value.kind === "custom_field" && !value.custom_field_path) context.addIssue({ code:z.ZodIssueCode.custom, path:["custom_field_path"], message:"Custom-field forwarding targets require custom_field_path." });
  if (value.kind === "organization_user" && !value.user_id) context.addIssue({ code:z.ZodIssueCode.custom, path:["user_id"], message:"User forwarding targets require user_id." });
  if (value.kind === "email" && !value.email) context.addIssue({ code:z.ZodIssueCode.custom, path:["email"], message:"Email forwarding targets require email." });
});

export const scopeCommunicationsDefinitionSchema = jsonObjectSchema.extend({
  email_forwarding: jsonObjectSchema.extend({
    enabled: z.boolean().optional(),
    priority: z.number().int().min(-1_000).max(1_000).optional(),
    target: scopeEmailForwardingTargetSchema
  }).passthrough().optional()
}).passthrough();

export const scopeChecklistItemDefinitionSchema = jsonObjectSchema.extend({
  title: z.string().trim().min(1).max(500),
  item_type: z.enum(["todo", "rating"]).optional(),
  description: z.string().optional(),
  sort_order: z.number().int().optional()
}).passthrough();

export const scopeChecklistCustomerAccessSchema = jsonObjectSchema.extend({
  visible: z.boolean().optional(),
  can_complete: z.boolean().optional(),
  can_edit_items: z.boolean().optional(),
  voice_mode: z.enum(["off", "complete", "edit"]).optional()
}).passthrough();

export const scopeChecklistDefinitionSchema = jsonObjectSchema.extend({
  department_ids: z.array(scopeDefinitionIdSchema).max(100).optional(),
  id: scopeDefinitionIdSchema,
  title: z.string().trim().min(1).max(300),
  description: z.string().optional(),
  kind: z.enum(["todo", "quality"]).optional(),
  audience: z.enum(["crew", "supervisor"]).optional(),
  crew_editable: z.boolean().optional(),
  icon: z.string().trim().max(120).optional(),
  sort_order: z.number().int().optional(),
  assignment_policy: jsonObjectSchema.optional(),
  assigned_user_ids: z.array(scopeDefinitionIdSchema).optional(),
  assigned_role_ids: z.array(scopeDefinitionIdSchema).optional(),
  assigned_resource_group_ids: z.array(scopeDefinitionIdSchema).optional(),
  customer_access: scopeChecklistCustomerAccessSchema.optional(),
  items: z.array(scopeChecklistItemDefinitionSchema).max(200).optional(),
  metadata: jsonObjectSchema.optional()
}).passthrough();

/**
 * A movement rule on the board a lead moves to (work/movement-rules.ts, docs/architecture/crm-overview.md "Movement
 * rules"): where a lead may come from, and whether a move from anywhere else is refused.
 */
export const movementRuleSchema = z.object({
  id: scopeDefinitionIdSchema,
  title: z.string().trim().max(300).optional(),
  description: z.string().trim().max(2000).optional(),
  explainer: z.string().trim().max(2000).optional(),
  to: z.object({ kind: z.enum(["lost", "cancelled", "won", "stage"]), stage_id: scopeDefinitionIdSchema.optional() }).strict()
    .refine((to) => to.kind !== "stage" || !!to.stage_id, { message: "A rule into a stage names the stage." }),
  from: z.object({
    stages: z.array(scopeDefinitionIdSchema).max(100).optional(),
    before: scopeDefinitionIdSchema.optional(),
    from_stage: scopeDefinitionIdSchema.optional()
  }).strict().optional(),
  enforce: z.boolean().optional(),
  enabled: z.boolean().optional()
}).strict();

export const scopeTemplateDefinitionSchema = jsonObjectSchema.extend({
  department_ids: z.array(scopeDefinitionIdSchema).max(100).optional(),
  notifications: z.array(z.object({id:z.string().trim().min(1).max(180),label:z.string().trim().min(1).max(180),description:z.string().max(1000).optional(),defaults:z.object({in_app:z.boolean().default(true),push:z.boolean().default(false)}).optional()})).max(500).refine(items=>new Set(items.map(i=>i.id)).size===items.length,"Notification IDs must be unique").optional(),
  schema_version: z.number().int().positive().optional(),
  id: scopeDefinitionIdSchema,
  /** Scope categories (scopes/categories.ts). `sales` makes the template's plans opportunities. */
  category_ids: z.array(scopeDefinitionIdSchema).max(20).optional(),
  name: z.string().trim().min(1).max(300),
  description: z.string().optional(),
  details: z.string().optional(),
  color: z.string().trim().max(80).optional(),
  icon: z.string().trim().max(120).optional(),
  status: z.enum(["draft", "active", "archived"]).optional(),
  sort_order: z.number().int().optional(),
  proposal: jsonObjectSchema.optional(),
  fields: z.array(jsonObjectSchema).optional(),
  custom_fields: scopeCustomFieldsDefinitionSchema.optional(),
  communications: scopeCommunicationsDefinitionSchema.optional(),
  materials_deliverables: deliverablesSchema.optional(),
  materials: scopeMaterialsDefinitionSchema.optional(),
  resources: scopeResourcesDefinitionSchema.optional(),
  // Template-level scheduling presentation: which schedule surface projects
  // from this scope should default to, and Gantt behavior hints.
  scheduling: jsonObjectSchema.extend({
    default_view: z.enum(["routing", "gantt", "calendar", "day", "4day", "week", "month", "team", "jobs", "appointment_schedule"]).optional(),
    gantt_zoom: z.enum(["hour", "day", "week", "month"]).optional()
  }).passthrough().optional(),
  // Defaults for appointments created under this sales/production scope.
  // Individual appointments can still override or disable the policy.
  customer_scheduling: jsonObjectSchema.optional(),
  checklists: z.array(scopeChecklistDefinitionSchema).max(20).optional(),
  work_plan: jsonObjectSchema.extend({
    department_ids: z.array(scopeDefinitionIdSchema).max(100).optional(),
    title: z.string().trim().max(500).optional(),
    terminology: jsonObjectSchema.optional(),
    automation_bindings: workAutomationBindingsSchema.optional(),
    root_nodes: z.array(workNodeDefinitionSchema).min(1),
    metadata: jsonObjectSchema.extend({ movement_rules: z.array(movementRuleSchema).max(50).optional() }).optional()
  }),
  metadata: jsonObjectSchema.optional()
}).passthrough();

export const saveScopeTemplateSchema = scopeTemplateDefinitionSchema.partial().extend({
  id: z.string().trim().min(1).max(180),
  name: z.string().trim().min(1).max(300)
}).passthrough();

export const publishScopeTemplateSchema = jsonObjectSchema.extend({
  definition: scopeTemplateDefinitionSchema.optional(),
  expected_version: z.number().int().positive().optional()
}).passthrough();

export type ScopeTemplateDefinition = z.infer<typeof scopeTemplateDefinitionSchema>;
