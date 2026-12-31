import type { JsonObject } from "../platform/storage.js";

/**
 * What a lead's source is, in one place (docs/architecture/crm.md, "Sources and attribution"). The pipeline's source
 * boards, the rows' `source_id` field and quick filter, the funnel, the widgets, routing by source and statistics all
 * ask `leadSourceId` and `leadSourceNames`; nothing else decides or names a source.
 *
 * A source is the catalog's when the lead carries one that is still in the catalog, else the kind of lead it is
 * (`raw:referral`, `raw:door_knocking`, ...), else none (""). A kind is named as its own leads name it.
 */
export const RAW_SOURCE = "raw:";
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

/** What a lead says about where it came from. */
export type SourceFacts = { [field: string]: unknown; source_id?: unknown; source_kind?: unknown; source_provider?: unknown; source_label?: unknown };
/** The facts as a project stores them; a row of the opportunities collection has them already. */
export function projectSourceFacts(project: JsonObject): SourceFacts {
  const lead = object(project.lead_source);
  return { source_id: text(lead.source_id), source_kind: text(lead.kind) || (typeof project.source === "string" ? text(project.source) : ""), source_provider: text(lead.provider), source_label: text(lead.label) };
}

type Catalog = { has(id: string): boolean };
/** A lead's source id: the catalog's, `raw:<kind>`, or "" when it says nothing. An id this gave out gives itself. */
export function leadSourceId(facts: SourceFacts, catalog: Catalog): string {
  const id = text(facts.source_id);
  if (id && (id.startsWith(RAW_SOURCE) || catalog.has(id))) return id;
  const kind = text(facts.source_kind) || text(facts.source_provider);
  return kind ? `${RAW_SOURCE}${kind}` : "";
}

export const humanizeSource = (kind: string) => { const words = kind.replace(/[_-]+/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };
export const isRawSource = (id: string) => id.startsWith(RAW_SOURCE);
/** The kind of lead a raw source is; "" for a catalog source. */
export const rawSourceKind = (id: string) => isRawSource(id) ? id.slice(RAW_SOURCE.length) : "";

/** Names for every source these leads have: a catalog source's path; a kind by the label most of its leads carry. */
export function leadSourceNames(leads: Iterable<SourceFacts>, sources: Iterable<{ id: string; label: string; path_label?: string }>): Map<string, string> {
  const names = new Map<string, string>(), said = new Map<string, Map<string, number>>();
  for (const source of sources) names.set(source.id, source.path_label || source.label);
  const catalog = new Set(names.keys());
  for (const lead of leads) {
    const id = leadSourceId(lead, catalog);
    if (!isRawSource(id)) continue;
    let counts = said.get(id);
    if (!counts) said.set(id, counts = new Map());
    const label = text(lead.source_label);
    if (label) counts.set(label, (counts.get(label) || 0) + 1);
  }
  for (const [id, counts] of said) names.set(id, [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || humanizeSource(rawSourceKind(id)));
  return names;
}
