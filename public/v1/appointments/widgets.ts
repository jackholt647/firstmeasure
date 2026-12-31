/**
 * The New appointment pop-up's pieces as published data (docs/architecture/platform-widgets.md, "Appointment widgets"):
 * `appointment-booking.types` feeds the `appointment.type` widget and `appointment-booking.availability` the
 * `appointment.slots` widget. Both read through the appointments domain as the person (readAppointmentCatalog,
 * previewAppointmentDays), so department permissions, the branch and project access are checked exactly as the
 * booking dialog's own routes check them. They answer references and plain values only; nothing is booked here.
 */
import { badRequest, forbidden } from "../platform/errors.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { canViewAppointmentDepartment } from "./department-access.js";
import { previewAppointmentDays, readAppointmentCatalog, type AppointmentConfiguration } from "./planning.js";

type Obj = Record<string, any>;
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const text = (value: unknown) => String(value ?? "").trim();
const string = { type: "string" };
const access: AccessPolicy = { scopes: ["organization"], permissions: ["manage_schedule|manage_projects|view_projects"], capabilities: ["scheduling.appointment_slots"] };
const person = (ctx: PublicationContext): PlatformAuthContext => {
  if (!ctx.auth) throw forbidden("appointment_widget_person", "Appointment times are read for a signed-in person.");
  return { ...ctx.auth, ...(ctx.branchId ? { branchId: ctx.branchId } : {}) } as PlatformAuthContext;
};
const typeColor = (departments: Obj[], configuration: Obj) => {
  const color = text(departments.find((department) => (configuration.department_ids || []).includes(department.id))?.color);
  return /^#[0-9a-f]{3,8}$/i.test(color) ? color : "";
};
const durationLabel = (configuration: Obj) => configuration.timing_mode === "days"
  ? `${configuration.duration_days || 1} day${Number(configuration.duration_days || 1) === 1 ? "" : "s"}`
  : ((minutes: number) => minutes % 60 ? `${minutes} min` : `${minutes / 60} hour${minutes === 60 ? "" : "s"}`)(Number(configuration.duration_minutes) || 60);

export const typesSchema: JsonSchema = { type: "object", properties: { types: { type: "array", items: { type: "object", properties: {
  id: string, label: string, color: string, duration: string, timing_mode: { type: "string", enum: ["timed", "days"] },
  duration_minutes: { type: "integer" }, duration_days: { type: "integer" }, requires_project: { type: "boolean" },
  department_ids: { type: "array", items: string }
}, required: ["id", "label", "color", "duration", "timing_mode", "duration_minutes", "duration_days", "requires_project", "department_ids"], additionalProperties: false } } }, required: ["types"], additionalProperties: false };
const slotSchema = { type: "object", properties: { start_at: string, end_at: string, label: string, available: { type: "boolean" }, free: { type: ["integer", "null"] }, resource_keys: { type: "array", items: string } },
  required: ["start_at", "end_at", "label", "available", "free", "resource_keys"], additionalProperties: false };
export const availabilitySchema: JsonSchema = { type: "object", properties: { type_id: string, timezone: string, days: { type: "array", items: { type: "object", properties: { date: string, slots: { type: "array", items: slotSchema } }, required: ["date", "slots"], additionalProperties: false } } },
  required: ["type_id", "timezone", "days"], additionalProperties: false };
const availabilityArgs: JsonSchema = { type: "object", properties: {
  type_id: { type: "string", minLength: 1, maxLength: 160 }, project_id: { type: "string", maxLength: 160 },
  dates: { type: "array", items: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, minItems: 1, maxItems: 42 },
  duration_minutes: { type: "integer", minimum: 5, maximum: 1440 }, duration_days: { type: "integer", minimum: 1, maximum: 31 },
  timezone: { type: "string", maxLength: 80 }
}, required: ["type_id", "dates"], additionalProperties: false };

/** The appointment types this person may book, as the type cards show them. */
export async function readAppointmentTypes(ctx: PublicationContext) {
  const auth = person(ctx);
  const { catalog } = await readAppointmentCatalog(auth);
  const departments = (catalog.departments || []) as Obj[];
  const types = (catalog.presets as { id: string; label: string; color?: string; configuration: AppointmentConfiguration }[])
    .filter((preset) => canViewAppointmentDepartment(auth, { department_ids: preset.configuration.department_ids || [] }))
    .map((preset) => {
      const configuration = object(preset.configuration);
      return { id: preset.id, label: text(preset.label), color: text(preset.color) || typeColor(departments, configuration), duration: durationLabel(configuration),
        timing_mode: configuration.timing_mode === "days" ? "days" : "timed", duration_minutes: Number(configuration.duration_minutes) || 60,
        duration_days: Number(configuration.duration_days) || 1, requires_project: configuration.requires_project === true,
        department_ids: (configuration.department_ids || []).map(String) };
    });
  return { types };
}

/** The bookable times of one type (its own configuration, optionally another duration) on the dates asked. */
export async function readAppointmentAvailability(ctx: PublicationContext, args: Obj) {
  const auth = person(ctx);
  const typeId = text(args.type_id);
  const { catalog } = await readAppointmentCatalog(auth);
  const preset = (catalog.presets as { id: string; configuration: AppointmentConfiguration }[]).find((entry) => entry.id === typeId);
  if (!preset) throw badRequest("appointment_type_unknown", "That appointment type does not exist.");
  const configuration: AppointmentConfiguration = { ...structuredClone(preset.configuration), preset_id: preset.id } as AppointmentConfiguration;
  if (configuration.timing_mode === "days") { if (Number.isInteger(args.duration_days)) configuration.duration_days = args.duration_days; }
  else if (Number.isInteger(args.duration_minutes)) {
    const exact = configuration.window_minutes === configuration.duration_minutes;
    configuration.duration_minutes = args.duration_minutes;
    configuration.window_minutes = exact ? args.duration_minutes : Math.max(args.duration_minutes, configuration.window_minutes);
  }
  const dates = [...new Set((args.dates as string[]).map(text))];
  const answer = await previewAppointmentDays(auth, { ...(text(args.project_id) ? { project_id: text(args.project_id) } : {}),
    requests: dates.map((date) => ({ date })), configuration, ...(text(args.timezone) ? { timezone: text(args.timezone) } : {}) }, { unstaffed: "allow" });
  return { type_id: typeId, timezone: String(answer.timezone || ""), days: answer.days.map((day: Obj) => ({ date: String(day.date), slots: (day.slots as Obj[]).map((slot) => {
    const plan = object(slot.plan);
    return { start_at: String(slot.start_at), end_at: String(plan.end_at || slot.window_end_at || slot.start_at), label: String(slot.label || ""),
      available: slot.available === true, free: Number.isInteger(slot.free) ? slot.free : null,
      resource_keys: (Array.isArray(plan.resources) ? plan.resources : []).map((resource: Obj) => `${resource.subject_type}:${resource.id}`) };
  }) })) };
}

let registered = false;
export function registerAppointmentWidgetPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "appointment-booking", version: "1", apps: ["scheduling"], exports: {
    types: { description: "The appointment types this person may book (the New appointment pop-up's type cards): id, label, the department colour, duration and whether a project is needed. Feeds the appointment.type picker widget.",
      schema: typesSchema, schemaVersion: "1", access, read: async (ctx) => ({ value: await readAppointmentTypes(ctx) }) },
    availability: { description: "The bookable times of one appointment type (args.type_id) on up to 42 dates, for a project (args.project_id) or none, optionally with another duration: each time's start (an arrival window's start) and end, label, whether anyone can go and who would (resource keys). Feeds the appointment.slots picker widget. Reading never books.",
      schema: availabilitySchema, schemaVersion: "1", argsSchema: availabilityArgs, access, read: async (ctx, ref) => ({ value: await readAppointmentAvailability(ctx, object(ref.args)) }) }
  } });
}
