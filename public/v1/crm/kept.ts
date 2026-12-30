// Records an organization's CRM reads keep between requests (docs/architecture/crm.md, "Views"). Every request reads
// only ids and write stamps, then re-reads the records whose stamp changed, so an answer is always what a full read
// would give. Each record carries the stamp it was read with: a write landing between the two reads is read again next
// time. A record that is gone is dropped. The records are shared between requests, so readers never change them.

const KEPT_ORGANIZATIONS = 8;
/** More changed records than this is a first read rather than an update. */
const FIRST_READ = 200;
export type Stamp = { id: string; stamp: string };
export type Stamped<T> = Stamp & { value: T };

/** `organizations`: how many are kept at once; more than the default only for records as small as a line. */
export function keptByStamp<T>(read: (org: string, ids: string[]) => Promise<Stamped<T>[]>, organizations = KEPT_ORGANIZATIONS) {
  const cache = new Map<string, Map<string, { stamp: string; value: T }>>();
  const filling = new Map<string, Promise<unknown>>();
  /** The records behind `stamps`, in their order. One removed between the two reads is left out, as a fresh read would. */
  return async (org: string, stamps: Stamp[]): Promise<T[]> => {
    const kept = cache.get(org) || new Map<string, { stamp: string; value: T }>();
    cache.delete(org); cache.set(org, kept);
    while (cache.size > organizations) cache.delete(cache.keys().next().value!);
    const stale = () => stamps.filter(entry => kept.get(entry.id)?.stamp !== entry.stamp).map(entry => entry.id);
    const fill = async (ids: string[]) => {
      for (let i = 0; i < ids.length; i += 500) for (const row of await read(org, ids.slice(i, i + 500))) kept.set(row.id, { stamp: row.stamp, value: row.value });
    };
    let changed = stale();
    // A page opens with several reads of the same collection at once. The first after a restart reads everything; the
    // others wait for it and read what is left.
    if (changed.length > FIRST_READ && filling.has(org)) { await filling.get(org)!.catch(() => undefined); changed = stale(); }
    if (changed.length > FIRST_READ) {
      const work = fill(changed); filling.set(org, work);
      try { await work; } finally { if (filling.get(org) === work) filling.delete(org); }
    } else if (changed.length) await fill(changed);
    if (kept.size > stamps.length) { const present = new Set(stamps.map(entry => entry.id)); for (const id of kept.keys()) if (!present.has(id)) kept.delete(id); }
    const out: T[] = [];
    for (const entry of stamps) { const hit = kept.get(entry.id); if (hit) out.push(hit.value); }
    return out;
  };
}

/** Stamps read as one text (`<id> <stamp>` a line): thousands of rows cost the driver far more than one long value. */
export const stampsFrom = (lines: unknown): Stamp[] => {
  const all = String(lines ?? "");
  return all ? all.split("\n").map(line => { const at = line.lastIndexOf(" "); return { id: line.slice(0, at), stamp: line.slice(at + 1) }; }) : [];
};
