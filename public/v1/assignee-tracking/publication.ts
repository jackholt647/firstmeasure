/**
 * What assignee location tracking publishes (docs/architecture/assignee-tracking.md): one day of journeys, stops,
 * project visits, action points and receipts, the same value the Timesheets map draws. Pay rules, stats and agents
 * read it from here (for example time on site per project, or miles driven between projects). Reads only.
 */
import type { AccessPolicy, JsonSchema, PublicationContext, SourceRef } from "../platform/publication/contracts.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { forbidden } from "../platform/errors.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { buildTrackingDay, viewerAppOn } from "./service.js";

const PERMISSION = "manage_payroll|manage_company_settings";
const person = (ctx: PublicationContext): PlatformAuthContext => {
  if (!ctx.auth || !hasPermission(ctx.auth, PERMISSION)) throw forbidden("tracking_access", "Payroll management access is required.");
  return ctx.auth;
};
// Payroll or the Timesheets app, checked in authorize: a policy's capabilities must all be on.
const access: AccessPolicy = { scopes: ["organization"], permissions: [PERMISSION], authorize: async (ctx) => {
  const auth = person(ctx);
  if (!(await viewerAppOn(auth.orgId))) throw forbidden("tracking_app_unavailable", "Timesheets is not on for this organization.");
} };
const strings = { type: "array", items: { type: "string" } };
const argsSchema: JsonSchema = {
  type: "object", additionalProperties: false,
  properties: { date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, tz: { type: "string" }, shift_id: { type: "string" }, user_ids: strings, group_ids: strings, project_ids: strings, branch_id: { type: "string" } }
};
const daySchema: JsonSchema = {
  type: "object", required: ["date", "timezone", "tracking", "groups", "projects", "people"], additionalProperties: true,
  properties: {
    date: { type: "string" }, timezone: { type: "string" }, tracking: { type: "object", additionalProperties: true },
    terms: { type: "object", additionalProperties: true }, groups: { type: "array", items: { type: "object", additionalProperties: true } },
    branches: { type: "array", items: { type: "object", additionalProperties: true } },
    projects: { type: "array", items: { type: "object", additionalProperties: true } },
    people: { type: "array", items: { type: "object", additionalProperties: true } }
  }
};

let registered = false;
export function registerAssigneeTrackingPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "assignee-tracking", version: "1", apps: ["payroll"], exports: { day: {
    description: "One day of location tracking for the people the viewer may see (branch scope applies): for each person their shifts, permission state and its changes, the journey (segments marked drive/walk/gap and smoothed/straight, distance in meters, moving seconds), stops with arrival and leave times, geofence visits to projects, action points (clock, breaks, checklists, photos, receipts, payments) located by the device, the nearest breadcrumb or the project, and receipts tied to the stop where they were bought. Colours are each person's shade of their group's colour. Recorded only while clocked in, and only when the organization's Location Tracking switch is on.",
    schema: daySchema, schemaVersion: "1", argsSchema, access,
    units: { distance_m: "meters", moving_s: "seconds", duration_s: "seconds", radius_m: "meters", geofence_m: "meters", total_cents: "currency minor units" },
    historical: true,
    read: async (ctx: PublicationContext, ref: SourceRef) => {
      const value = await buildTrackingDay(person(ctx), ref.args || {});
      return { value, revision: `${value.date}:${value.people.reduce((sum, p) => sum + p.track.raw_points + p.events.length, 0)}`, provenance: { domain: "assignee-tracking" } };
    }
  } } });
}
