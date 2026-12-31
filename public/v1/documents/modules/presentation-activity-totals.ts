/** The daily totals reports read, made again from the sittings whenever one of the day's changes; and what is thrown away. */
import { presentationActivityDefaults } from "./presentation-activity-defaults.js";
import { settleOutcomes, type Pick } from "./presentation-activity-service.js";
import type { SittingData } from "./presentation-activity-sitting.js";
import { activityStore } from "./presentation-activity-store.js";

const DAY = 86_400_000;
/** What is counted. `n` counts sittings (`customer`, `pick`: customers), `times` how often in them, `ms` how long. */
export const TOTAL_KINDS = ["show", "customer", "slide", "left", "open", "video", "visual", "choice", "pick", "action", "answer"] as const;
export type TotalKind = (typeof TOTAL_KINDS)[number];

/**
 * How long, in steps of a tenth: a typical time over any number of days is read from how many sittings fell in each step.
 * The middle sitting's time is the average of its step, so it is exact for a few sittings and within a few percent for many.
 */
const STEP = Math.log(1.1);
export const bucketOf = (ms: number) => ms < 1000 ? 0 : 1 + Math.floor(Math.log(ms / 1000) / STEP);

type Row = { version: string; person_id: string; branch_id: string; how: string; outcome: string; kind: TotalKind; slide: string; node: string; what: string; value: string; label: string; bucket: number; n: number; times: number; ms: number; cents: number };
type Sitting = { version: string; person_id: string; branch_id: string; how: string; ms: number; data: SittingData; outcome: string };
type Customer = { version: string; person_id: string; branch_id: string; how: string; outcome: string; cents: number; picks: Pick[] };

/** Pure: what a day adds up to. */
export function totalsOf(sittings: Sitting[], customers: Customer[]): Row[] {
  const rows = new Map<string, Row>();
  const add = (of: { version: string; person_id: string; branch_id: string; how: string; outcome: string }, kind: TotalKind, what: Partial<Row>, times = 1, ms = 0, cents = 0) => {
    const row: Row = { version: of.version, person_id: of.person_id, branch_id: of.branch_id, how: of.how, outcome: of.outcome, kind, slide: "", node: "", what: "", value: "", label: "", bucket: 0, n: 0, times: 0, ms: 0, cents: 0, ...what };
    const key = JSON.stringify([row.version, row.person_id, row.branch_id, row.how, row.outcome, kind, row.slide, row.node, row.what, row.value, row.bucket]);
    const known = rows.get(key) || row;
    known.n += 1; known.times += times; known.ms += ms; known.cents += cents; known.label ||= row.label;
    rows.set(key, known);
  };
  for (const sitting of sittings) {
    const { data } = sitting;
    add(sitting, "show", { bucket: bucketOf(sitting.ms) }, 1, sitting.ms);
    // A slide only passed on the way to another was not seen; its moment is in the presentation's time.
    for (const row of data.slides) if (row.n) add(sitting, "slide", { slide: row.id, bucket: bucketOf(row.ms) }, row.n, row.ms);
    if (data.left) add(sitting, "left", { slide: data.left });
    for (const row of data.opens) add(sitting, "open", { slide: row.slide, what: row.id }, row.n, row.ms);
    for (const row of data.videos) add(sitting, "video", { slide: row.slide, node: row.node }, row.n, row.ms);
    for (const row of data.visuals) add(sitting, "visual", { slide: row.slide, node: row.node, what: row.what, value: row.value }, row.n);
    for (const row of data.choices) add(sitting, "choice", { what: row.what, value: row.value, label: row.label }, row.n);
    for (const row of data.actions) add(sitting, "action", { slide: row.slide, node: row.node, what: row.what }, row.n);
    for (const row of data.answers) add(sitting, "answer", { slide: row.slide, node: row.node, what: row.what, value: row.value }, row.n);
  }
  for (const customer of customers) {
    add(customer, "customer", {}, 1, 0, customer.cents);
    for (const pick of customer.picks) add(customer, "pick", { what: pick.what, value: pick.value, label: pick.label }, 1, 0, pick.cents);
  }
  return [...rows.values()];
}

async function makeDay(orgId: string, moduleId: string, day: string) {
  await activityStore().transaction(async (tx) => {
    // Taken off the list first: a sitting that lands meanwhile puts it back.
    await tx.prepare("DELETE FROM presentation_activity_dirty WHERE organization_id = ? AND module_id = ? AND day = ?").run(orgId, moduleId, day);
    const outcomes = new Map((await tx.prepare("SELECT c.subject, c.outcome, c.outcome_at FROM presentation_activity_customers c WHERE c.organization_id = ? AND c.module_id = ? AND c.subject IN (SELECT subject FROM presentation_activity_sittings WHERE organization_id = ? AND module_id = ? AND day = ?)").all(orgId, moduleId, orgId, moduleId, day))
      .map((row) => [String(row.subject), { outcome: String(row.outcome), at: String(row.outcome_at) }]));
    const sittings = (await tx.prepare("SELECT version, person_id, branch_id, how, ms, data_json, subject, began_at FROM presentation_activity_sittings WHERE organization_id = ? AND module_id = ? AND day = ? AND counted = 1 ORDER BY began_at, sitting").all(orgId, moduleId, day)).map((row): Sitting => {
      const known = outcomes.get(String(row.subject));
      // Looked at again after it was signed is not what led to signing.
      const outcome = known?.outcome === "signed" && known.at && String(row.began_at) > known.at ? "after" : known?.outcome || "open";
      return { version: String(row.version), person_id: String(row.person_id), branch_id: String(row.branch_id), how: String(row.how), ms: Number(row.ms), data: JSON.parse(String(row.data_json)) as SittingData, outcome };
    });
    const customers = (await tx.prepare("SELECT s.version, s.person_id, s.branch_id, s.how, c.outcome, c.cents, c.picks_json FROM presentation_activity_customers c JOIN presentation_activity_sittings s ON s.organization_id = c.organization_id AND s.sitting = c.first_sitting WHERE c.organization_id = ? AND c.module_id = ? AND c.first_day = ? ORDER BY c.subject").all(orgId, moduleId, day))
      .map((row): Customer => ({ version: String(row.version), person_id: String(row.person_id), branch_id: String(row.branch_id), how: String(row.how), outcome: String(row.outcome), cents: Number(row.cents), picks: JSON.parse(String(row.picks_json)) as Pick[] }));
    await tx.prepare("DELETE FROM presentation_activity_totals WHERE organization_id = ? AND module_id = ? AND day = ?").run(orgId, moduleId, day);
    const rows = totalsOf(sittings, customers), WIDE = 20;
    for (let from = 0; from < rows.length; from += 40) {
      const part = rows.slice(from, from + 40);
      await tx.prepare(`INSERT INTO presentation_activity_totals (organization_id, module_id, day, seq, version, person_id, branch_id, how, outcome, kind, slide, node, what, value, label, bucket, n, times, ms, cents) VALUES ${part.map(() => `(${Array(WIDE).fill("?").join(", ")})`).join(", ")}`)
        .run(...part.flatMap((row, index) => [orgId, moduleId, day, from + index, row.version, row.person_id, row.branch_id, row.how, row.outcome, row.kind, row.slide, row.node, row.what, row.value, row.label, row.bucket, row.n, row.times, row.ms, row.cents]));
    }
  }, `${orgId}:totals:${moduleId}:${day}`);
}

/** Every few seconds on the worker: the days that changed. A day whose sittings are gone keeps the totals it has. */
export async function makeActivityTotals(limit = 200, settle_after_ms = 3000) {
  await settleOutcomes(settle_after_ms);
  const db = activityStore(), oldest = new Date(Date.now() - presentationActivityDefaults().keep.sittings_days * DAY).toISOString().slice(0, 10);
  await db.prepare("DELETE FROM presentation_activity_dirty WHERE day < ?").run(oldest);
  const days = await db.prepare("SELECT organization_id, module_id, day FROM presentation_activity_dirty ORDER BY at LIMIT ?").all(limit);
  for (const row of days) await makeDay(String(row.organization_id), String(row.module_id), String(row.day));
  return days.length;
}

/** Once an hour: events after three months, sittings after two years (`keep`). */
export async function purgeActivity(now = Date.now()) {
  const db = activityStore(), { keep } = presentationActivityDefaults();
  const events = await db.prepare("DELETE FROM presentation_activity_batches WHERE received_at < ?").run(new Date(now - keep.events_days * DAY).toISOString());
  // A day more than the totals look back, so no day is ever made again without its sittings.
  const last = new Date(now - (keep.sittings_days + 1) * DAY).toISOString().slice(0, 10);
  const sittings = await db.prepare("DELETE FROM presentation_activity_sittings WHERE day < ?").run(last);
  await db.prepare("DELETE FROM presentation_activity_customers WHERE first_day <> '' AND first_day < ? AND NOT EXISTS (SELECT 1 FROM presentation_activity_sittings s WHERE s.organization_id = presentation_activity_customers.organization_id AND s.subject = presentation_activity_customers.subject)").run(last);
  return { events: events.changes, sittings: sittings.changes };
}
