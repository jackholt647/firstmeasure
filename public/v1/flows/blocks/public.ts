import { z } from "zod";
import { badRequest } from "../../platform/errors.js";
import { normalizeFormAnswer } from "../../forms/answer-rules.js";
import type { FormItem } from "../../forms/contracts.js";
import { envelope, id, registerBlockKind, type AnyBlock } from "./registry.js";

/**
 * Public block kinds (docs/architecture/flows.md, mapping table and "Forms are public flows"; build plan phase 3): the
 * website form's own blocks, each with an effect the platform owns (`effects: "declared"`), so a public flow may hold
 * them. None of them does anything by itself while a visitor plays: a public run is kept in the visitor's browser and
 * the effects happen when the form is submitted, in today's `forms/` code, unchanged:
 *
 * - `contact_details` collects name, email and phone; the submission makes the lead's contact (`receiveLead`).
 * - `consent` is a checkbox; with `sms_opt_in` the submission records an SMS opt-in with its label as the disclosure.
 * - `appointment` offers times of one appointment type (`previewAppointment`); the submission re-checks the slot and
 *   books it with `bookPlannedAppointment`.
 * - `property_measurement` measures the address another block asked for through a measurement source (`forms/sources.ts`);
 *   the visitor's browser shows the signed measurement and the submission prices exactly that.
 *
 * An answer is coerced exactly as the form submission coerces it (`forms/answers.ts`). Renderers:
 * `libraries/flows/blocks/public.js`.
 */
const fieldSchema = z.object({ enabled: z.boolean().default(true), required: z.boolean().default(false) }).strict();
export const contactDetailsBlock = z.object({ ...envelope, kind: z.literal("contact_details"), key: id,
  fields: z.object({ name: fieldSchema, email: fieldSchema, phone: fieldSchema }).strict()
    .default({ name: { enabled: true, required: true }, email: { enabled: true, required: false }, phone: { enabled: true, required: true } }),
  required: z.boolean().default(false) }).strict();
export const consentBlock = z.object({ ...envelope, kind: z.literal("consent"), key: id,
  /** Ticking it also records an SMS opt-in for customer care, with the block's label as the disclosure. */
  sms_opt_in: z.boolean().default(false),
  required: z.boolean().default(true) }).strict();
export const appointmentBlock = z.object({ ...envelope, kind: z.literal("appointment"), key: id,
  /** The organization's appointment type (Settings › Scheduling); never sent to the public. */
  preset_id: z.string().trim().max(120).default(""),
  /** Web-facing limits only: everything else comes from the appointment type. */
  min_notice_hours: z.number().int().min(0).max(720).default(2),
  horizon_days: z.number().int().min(1).max(365).default(45),
  required: z.boolean().default(false) }).strict();
export const propertyMeasurementBlock = z.object({ ...envelope, kind: z.literal("property_measurement"), key: id,
  /** A measurement source (`forms/sources.ts`), such as `solar_roof`. */
  source: z.string().trim().min(1).max(80),
  /** The answer that holds the address it measures (an `ask` with `input: address`, earlier in the flow). */
  address_key: id.optional() }).strict();

export type ContactDetailsBlock = z.infer<typeof contactDetailsBlock>;
export type ConsentBlock = z.infer<typeof consentBlock>;
export type AppointmentBlock = z.infer<typeof appointmentBlock>;
export type PropertyMeasurementBlock = z.infer<typeof propertyMeasurementBlock>;

/** The form item a block is, for the forms answer rules (the one place they live). */
function formItemOf(block: AnyBlock): FormItem {
  const kind = block.kind === "contact_details" ? "contact" : block.kind;
  return { id: block.id, kind, param: block.key, label: String(block.label ?? ""), required: Boolean(block.required), fields: block.fields } as unknown as FormItem;
}
/** One answer, coerced as a form submission coerces it; throws with the form's own words when it does not fit. */
function answerFor(block: AnyBlock, raw: unknown) {
  if (block.kind === "property_measurement") return raw && typeof raw === "object" ? raw : undefined;
  const result = normalizeFormAnswer(formItemOf(block), raw);
  if (result.error) throw badRequest("flow_answer_invalid", result.error);
  if (result.value === undefined && (block.required || block.kind === "consent")) {
    throw badRequest("flow_answer_required", block.kind === "consent" ? "Please check this box to continue." : block.kind === "appointment" ? "Choose an appointment time." : "This field is required.");
  }
  return result.value;
}

const ANY = ["staff", "customer", "public"] as const;
const CONTACT_VALUE = { type: "object", properties: { name: { type: "string" }, email: { type: "string" }, phone: { type: "string" } } };
registerBlockKind({ kind: "contact_details", family: "public", title: "Contact details", description: "Name, email and phone. On a website form the submission makes the lead's contact.",
  schema: contactDetailsBlock, collects: true, value: () => CONTACT_VALUE, audiences: ANY, needs: {}, effects: "declared", answer: answerFor,
  validate: (block) => Object.values((block.fields || {}) as Record<string, { enabled?: boolean }>).some((field) => field?.enabled !== false) ? [] : [{ path: ["fields"], message: "Turn on at least one contact field." }] });
registerBlockKind({ kind: "consent", family: "public", title: "Consent", description: "A checkbox the person ticks to agree; it can record an SMS opt-in with its words as the disclosure.",
  schema: consentBlock, collects: true, value: () => ({ type: "boolean" }), audiences: ANY, needs: {}, effects: "declared", answer: answerFor });
registerBlockKind({ kind: "appointment", family: "public", title: "Appointment", description: "Open times of one appointment type; the submission books the time picked.",
  schema: appointmentBlock, collects: true, value: () => ({ type: "object", properties: { start_at: { type: "string" } } }), audiences: ["staff", "public"], needs: { width: 640 },
  effects: "declared", capability: "lead_forms.appointment_form", answer: answerFor });
registerBlockKind({ kind: "property_measurement", family: "public", title: "Property measurement", description: "Measures the property at an address asked earlier, from imagery.",
  schema: propertyMeasurementBlock, collects: true, value: () => ({ type: "object" }), audiences: ["staff", "public"], needs: {}, effects: "declared",
  capability: "lead_forms.instant_estimate", answer: answerFor });

/** Fields of the public kinds that stay on the server: a public flow is served without them. */
export const PUBLIC_PRIVATE_FIELDS: Record<string, string[]> = { appointment: ["preset_id", "min_notice_hours"] };
