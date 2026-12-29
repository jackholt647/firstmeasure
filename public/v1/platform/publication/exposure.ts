import type { Effect, ExecutionKind } from "./contracts.js";

/**
 * How each published operation is exposed to the outside surfaces (docs/architecture/api-access.md, "The exposure
 * table"): `client` is an outside agent or program on the FirstMate API, `app` is an organization's App Studio app.
 *
 * - open: the person's permissions decide, with every other layer.
 * - restricted: listed, never runs, unless FirstMate staff opened it for the organization (clients only).
 * - never: not part of the surface.
 *
 * Every level only takes away. Nothing here grants anything a person lacks.
 */
export type ExposureSurface = "client" | "app";
export type ExposureLevel = "open" | "restricted" | "never";
export type Exposure = { level: ExposureLevel; reason?: string };
type ActionShape = { id: string; effect: Effect; executionKinds: readonly ExecutionKind[] };

const SENDS_MESSAGES = "Sending texts, emails, calls and messages is off for connected agents.";
const SENDS_FOR_SIGNATURE = "Sending documents to customers is off for connected agents.";
const PAYMENTS = "Payments are read-only for connected agents.";
const PAYROLL = "Payroll is read-only for connected agents.";
const RESTRICTED_NOTE = " FirstMate support can turn it on for your organization.";

/**
 * Every action whose effect is `external` (it sends, charges or publishes outside FirstMate) is classified here by
 * id or prefix; startup fails for one that is not (`assertExposureClassified`). Order matters: first match wins.
 * Decided by Jack, 2026-12-14: anything that charges, refunds or saves a card, sets up autopay, sends a text, email
 * or call, or sends a document for signature is restricted.
 */
const EXTERNAL_CLIENT: [RegExp, ExposureLevel, string][] = [
  [/^customer-calls\.analysis\./, "open", "Runs an analysis of a call FirstMate already has; nothing leaves FirstMate."],
  [/^websites\.page\.publish$/, "open", "Publishes the organization's own website page."],
  [/^(comms|chat|phone-marketing|customer-calls)\./, "restricted", SENDS_MESSAGES],
  [/^feedback\.project\.request$/, "restricted", SENDS_MESSAGES],
  [/^(documents\.instance|proposals)\.send$/, "restricted", SENDS_FOR_SIGNATURE],
  [/^payments\./, "restricted", PAYMENTS],
  [/^quickbooks\./, "restricted", "Writing to the company's books is off for connected agents."],
  [/^social-post\.publish$/, "restricted", "Posts publicly on the organization's social accounts."]
];

/** Writes in these areas are restricted for clients: their data is read-only through a connection. */
const READ_ONLY_AREAS: [RegExp, string][] = [
  [/^payments\./, PAYMENTS],
  [/^payroll\./, PAYROLL]
];

/** Not part of a surface at all. */
const NEVER: Record<ExposureSurface, [RegExp, string][]> = {
  client: [
    [/^agent\./, "Agent tools belong to FirstMate's own assistants."],
    [/^sandbox\./, "Sandbox seeding is not available to connected agents."]
  ],
  // App Studio's blocked list (docs/architecture/app-studio.md, "Permissions"): setup and sandbox seeding, adding
  // people, connecting outside accounts, refunds, and other agents' tools. Reads are never listed here.
  app: [
    [/^sandbox\./, "Sandbox seeding is not available to apps."],
    [/^agent\./, "Agent tools are not available to apps."],
    [/^app-studio\./, "An app cannot change apps."],
    [/^connections\.|^external\..*\.(connect|disconnect)$/, "Connecting outside accounts is done in Settings › Connections."],
    [/^workforce\.users\./, "Adding and restoring people is done in People."],
    [/(^|[.-])setup([.-]|$)/i, "Setup steps are not available to apps."],
    [/^payments\.payment\.(refund|void)$|^payments\.credit\.|^payments\.setup\./, "Refunds, credits and merchant setup are done in Payments."]
  ]
};

const first = (rules: [RegExp, string][], id: string) => rules.find(([pattern]) => pattern.test(id))?.[1] ?? null;

function externalClient(id: string): [ExposureLevel, string] | null {
  const rule = EXTERNAL_CLIENT.find(([pattern]) => pattern.test(id));
  return rule ? [rule[1], rule[2]] : null;
}

/** How one action is exposed on a surface. Actions that never run through the API are never exposed outside. */
export function actionExposure(surface: ExposureSurface, action: ActionShape): Exposure {
  if (!action.executionKinds.includes("api")) return { level: "never", reason: "This action only runs inside FirstMate's own automations or assistants." };
  const never = first(NEVER[surface], action.id);
  if (never) return { level: "never", reason: never };
  if (surface === "app") return { level: "open" };
  if (action.effect === "external") {
    // An unclassified external action (an outside connection's own actions are registered per organization) is
    // restricted until classified: a new way to send or charge never reaches agents by default.
    const [level, reason] = externalClient(action.id) ?? ["restricted", "This action reaches outside FirstMate and is off for connected agents."];
    return level === "restricted" ? { level, reason: reason + RESTRICTED_NOTE } : { level, reason };
  }
  if (action.effect === "write") {
    const area = first(READ_ONLY_AREAS, action.id);
    if (area) return { level: "restricted", reason: area + RESTRICTED_NOTE };
  }
  return { level: "open" };
}

/** Data exports are open on every surface: a read is decided by the person's permissions and sensitive fields are removed. */
export function dataExposure(_surface: ExposureSurface, _id: string): Exposure {
  return { level: "open" };
}

/** The reason an App Studio app may not declare an action, or null (kept for app-studio/permissions.ts). */
export function appBlockedReason(id: string): string | null {
  return first(NEVER.app, id);
}

/**
 * Startup check: every statically registered action with an external effect is classified for clients explicitly.
 * Organization connection actions (`external.*`) are registered later, per organization, and stay restricted.
 */
export function assertExposureClassified(actions: readonly ActionShape[]) {
  const missing = actions.filter((action) => action.effect === "external" && action.executionKinds.includes("api") && !action.id.startsWith("external.")
    && !first(NEVER.client, action.id) && !externalClient(action.id)).map((action) => action.id);
  if (missing.length) throw new Error(`Classify these external actions for connected agents in platform/publication/exposure.ts: ${[...new Set(missing)].join(", ")}`);
}
