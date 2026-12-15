import { PlatformError } from "../platform/errors.js";
import { describeAction, listActions, listActionVersions, type ActionDescription } from "../platform/publication/actions.js";
import type { Lifecycle } from "../platform/publication/contracts.js";
import { compareVersions, isSunset } from "../platform/publication/lifecycle.js";
import { describeDataProvider, listDataProviders } from "../platform/publication/providers.js";

/**
 * Which version of an operation an outside connection gets (docs/architecture/api-access.md, "Versions and
 * deprecation"). This is the FirstMate API's rule only: the in-app assistant, automations and bindings keep resolving
 * versions as they always have (a pinned version, or the registered default), so nothing inside FirstMate changes
 * when an operation becomes stable or deprecated.
 *
 * - A pinned version is used as asked. If it is deprecated the call works and carries a warning; after its sunset it
 *   is refused with `api_version_sunset`.
 * - Without a pin: the newest stable version not past its sunset, else the default version (the newest registered,
 *   or for an installed connector the version the organization installed).
 */
export type VersionWarning = {
  code: "api_version_deprecated"; kind: "data" | "action"; id: string; version: string;
  since: string; sunset: string; replacement?: string; message: string;
};

type Candidate = { version: string; lifecycle: Lifecycle };

function sunsetError(kind: "data" | "action", id: string, candidate: Candidate) {
  const replacement = candidate.lifecycle.deprecated?.replacement;
  return new PlatformError("api_version_sunset", 410, `${id}@${candidate.version} was retired on ${candidate.lifecycle.deprecated?.sunset}.${replacement ? ` Use ${replacement}.` : ""}`,
    { operation: id, kind, version: candidate.version, ...(replacement ? { replacement } : {}) });
}

function choose<T extends Candidate>(kind: "data" | "action", id: string, candidates: T[], defaultVersion: string | undefined, requested: string | undefined, now: Date): T | null {
  if (requested) {
    const pinned = candidates.find((candidate) => candidate.version === requested) ?? null;
    if (pinned && isSunset(pinned.lifecycle, now)) throw sunsetError(kind, id, pinned);
    return pinned;
  }
  const live = candidates.filter((candidate) => !isSunset(candidate.lifecycle, now)).sort((a, b) => compareVersions(a.version, b.version));
  const stable = live.filter((candidate) => candidate.lifecycle.stability === "stable").at(-1);
  if (stable) return stable;
  const fallback = live.find((candidate) => candidate.version === defaultVersion) ?? live.at(-1);
  if (fallback) return fallback;
  const retired = candidates.find((candidate) => candidate.version === defaultVersion) ?? candidates.at(-1);
  if (retired) throw sunsetError(kind, id, retired);
  return null;
}

export function deprecationWarning(kind: "data" | "action", id: string, version: string, lifecycle: Lifecycle): VersionWarning | null {
  const deprecated = lifecycle.deprecated;
  if (!deprecated) return null;
  return { code: "api_version_deprecated", kind, id, version, since: deprecated.since, sunset: deprecated.sunset, ...(deprecated.replacement ? { replacement: deprecated.replacement } : {}),
    message: `${id}@${version} is deprecated and stops working after ${deprecated.sunset}.${deprecated.replacement ? ` Move to ${deprecated.replacement}.` : ""}${deprecated.note ? ` ${deprecated.note}` : ""}` };
}

/** The action version a connection gets, or null when the action (or the pinned version) does not exist. */
export function apiActionVersion(id: string, requested?: string, now = new Date()): ActionDescription | null {
  const versions = listActionVersions(id);
  return choose("action", id, versions, describeAction(id)?.version, requested, now);
}

type ExportDescriptor = ReturnType<typeof listDataProviders>[number];
export type ExportChoice = { provider: ExportDescriptor; name: string; entry: ExportDescriptor["exports"][string]; version: string; lifecycle: Lifecycle };

/** The provider version of one data export (`provider.export`) a connection gets, or null when there is none. */
export function apiExportVersion(providerId: string, name: string, requested?: string, now = new Date(), providers = listDataProviders()): ExportChoice | null {
  const candidates: ExportChoice[] = providers.filter((provider) => provider.id === providerId && Object.hasOwn(provider.exports, name)).map((provider) => {
    const entry = provider.exports[name]!;
    return { provider, name, entry, version: provider.version, lifecycle: (entry as { lifecycle?: Lifecycle }).lifecycle ?? { stability: "beta" } };
  });
  return choose("data", `${providerId}.${name}`, candidates, describeDataProvider(providerId)?.version, requested, now);
}

/** Every action as an unpinned connection sees it: one version per id. Operations whose every version is retired are left out. */
export function apiActions(now = new Date()): ActionDescription[] {
  const byId = new Map<string, ActionDescription[]>();
  for (const action of listActions()) byId.set(action.id, [...(byId.get(action.id) || []), action]);
  const out: ActionDescription[] = [];
  for (const [id, versions] of byId) {
    try { const chosen = choose("action", id, versions, describeAction(id)?.version, undefined, now); if (chosen) out.push(chosen); } catch { /* every version retired */ }
  }
  return out;
}

/** Every data export as an unpinned connection sees it: one provider version per `provider.export`. */
export function apiExports(now = new Date()): ExportChoice[] {
  const providers = listDataProviders();
  const keys = new Map<string, { provider: string; name: string }>();
  for (const provider of providers) for (const name of Object.keys(provider.exports)) keys.set(`${provider.id}.${name}`, { provider: provider.id, name });
  const out: ExportChoice[] = [];
  for (const { provider, name } of keys.values()) {
    try { const chosen = apiExportVersion(provider, name, undefined, now, providers); if (chosen) out.push(chosen); } catch { /* every version retired */ }
  }
  return out;
}

/** HTTP form of the warnings: RFC 9745 `Deprecation`, RFC 8594 `Sunset`, and the replacement as a successor link. */
export function deprecationHeaders(warnings: readonly VersionWarning[]): Record<string, string> {
  const first = [...warnings].sort((a, b) => a.sunset.localeCompare(b.sunset))[0];
  if (!first) return {};
  const sunsetAt = new Date(`${first.sunset}T00:00:00Z`);
  sunsetAt.setUTCDate(sunsetAt.getUTCDate() + 1);
  const headers: Record<string, string> = {
    Deprecation: `@${Math.floor(Date.parse(`${first.since}T00:00:00Z`) / 1000)}`,
    Sunset: sunsetAt.toUTCString()
  };
  if (first.replacement) {
    const [id, version] = first.replacement.includes("@") ? first.replacement.split("@") as [string, string] : [first.id, first.replacement];
    headers.Link = `</v1/api/operations/${first.kind}/${encodeURIComponent(id)}?version=${encodeURIComponent(version)}>; rel="successor-version"`;
  }
  return headers;
}
