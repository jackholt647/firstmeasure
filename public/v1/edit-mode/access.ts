import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden, notFound } from "../platform/errors.js";
import { canEditFlows } from "../flows/service.js";
import { guidedDevAccess, guidedDevEnvironment } from "../guided-experiences/dev.js";

/**
 * Who may use edit mode (docs/architecture/edit-mode.md, "Who may use it"). One function decides; the browser asks it
 * once to know whether to draw the toggle, and every write asks it again.
 *
 * Now: the development tools audience (the dev console's): the development data environment, then a platform
 * administrator or a sandbox test organization's settings managers. The library destination is for platform
 * administrators only, always. Production answers `not_development` and every edit-mode write there is a 404.
 *
 * Later (deferred by Jack, flows-slots-decisions.md 17): the environment check becomes the organization switch
 * `platform.visual_customization` plus the permission `customize_interface`; nothing else changes.
 */

export type EditModeDestination = "organization" | "library";
export type EditModeAccess = { allowed: boolean; destinations: EditModeDestination[]; reason?: "not_development" | "no_permission" | "feature_off" };

export async function editModeAccess(ctx: PlatformAuthContext): Promise<EditModeAccess> {
  if (!guidedDevEnvironment()) return { allowed: false, destinations: [], reason: "not_development" };
  const access = await guidedDevAccess(ctx);
  if (!access.editor) return { allowed: false, destinations: [], reason: "no_permission" };
  return { allowed: true, destinations: access.admin ? ["organization", "library"] : ["organization"] };
}

/**
 * Test mode through the assistant (flows-slots-decisions.md 14a): the same draft, for anyone who may edit flows and
 * change company settings, in any environment, to this organization only. It is how the assistant builds a flow and
 * its button in the person's own draft and publishes it on their yes; the visual editor stays edit mode's audience.
 */
export function authoringAccess(ctx: PlatformAuthContext): EditModeAccess {
  if (!canEditFlows(ctx) || !hasPermission(ctx, "manage_company_settings")) return { allowed: false, destinations: [], reason: "no_permission" };
  return { allowed: true, destinations: ["organization"] };
}

export type EditModeVia = { authoring?: boolean };

/**
 * Every edit-mode read of a draft and every write: 404 outside development, 403 for anyone else. `authoring` (the
 * assistant's test-mode tools and the owner's own Test buttons) also admits `authoringAccess`, organization only.
 */
export async function requireEditMode(ctx: PlatformAuthContext, destination: EditModeDestination = "organization", via: EditModeVia = {}) {
  if (via.authoring && destination === "organization") {
    const authoring = authoringAccess(ctx);
    if (authoring.allowed) return authoring;
  }
  const access = await editModeAccess(ctx);
  if (access.reason === "not_development") throw notFound("not_found", "Not found.");
  if (!access.allowed) throw forbidden("edit_mode_denied", "Edit mode is for platform administrators and the development tools audience, in development.");
  if (!access.destinations.includes(destination)) throw forbidden("edit_mode_library_denied", "Only platform administrators publish to library defaults.");
  return access;
}
