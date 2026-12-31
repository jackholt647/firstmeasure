/**
 * Taking in what happened while a presentation was shown, and what came of it (docs/architecture/presentation-visuals.md,
 * "What is recorded"). A batch is kept as sent, its sitting is read again from all of its batches, and the day's totals
 * are marked to be made again: a batch sent twice, late or out of order changes nothing twice.
 */
import { createHash } from "node:crypto";
import { badRequest, conflict, PlatformError } from "../../platform/errors.js";
import { publishRealtimeEvent } from "../../platform/realtime.js";
import { readDocument, upsertDocument, type JsonObject } from "../../platform/storage.js";
import { outsideSqlTransactions } from "../../platform/sql_store.js";
import { configuredOrganizationTimezone } from "../../platform/timezone.js";
import type { ActivityBatch, ActivityEvent } from "./presentation-activity.js";
import { presentationActivityDefaults } from "./presentation-activity-defaults.js";
import { choiceId, knownEvents, readSitting, type SittingNames } from "./presentation-activity-sitting.js";
import { activityStore } from "./presentation-activity-store.js";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(object) : [];
const DAY = 86_400_000;

// ------------------------------------------------------------ the switch

export const ACTIVITY_SETTINGS = "presentation_activity_settings";
export type ActivitySettings = { on: boolean };
/** Read with every batch and every presentation opened, so kept a few seconds. */
const settings = new Map<string, { until: number; value: Promise<ActivitySettings> }>();
export async function readActivitySettings(orgId: string): Promise<ActivitySettings> {
  const known = settings.get(orgId);
  if (known && known.until > Date.now()) return known.value;
  const value = readDocument(orgId, ACTIVITY_SETTINGS, "default").then((row) => ({ on: object(row?.data).on !== false }), (error) => {
    // Nothing saved yet: on.
    if (error instanceof PlatformError && error.statusCode === 404) return { on: true };
    throw error;
  });
  if (settings.size > 2000) settings.clear();
  settings.set(orgId, { until: Date.now() + 5000, value });
  value.catch(() => settings.delete(orgId));
  return value;
}
/** Off stops the recording at once, open pages included. What was recorded before is kept. */
export async function saveActivitySettings(orgId: string, userId: string, next: ActivitySettings): Promise<ActivitySettings> {
  await upsertDocument(orgId, ACTIVITY_SETTINGS, { id: "default", data: { on: next.on, updated_by: userId, updated_at: new Date().toISOString() } }, { replace: true });
  settings.delete(orgId);
  return { on: next.on };
}

/** What a page that shows a presentation is told: how to time it, or null when nothing is recorded. */
export async function activityConfig(orgId: string) {
  if (!(await readActivitySettings(orgId)).on) return null;
  const { attention, send } = presentationActivityDefaults();
  return { attention, send };
}

// ------------------------------------------------------------ what the presentation has

const cached = new Map<string, SittingNames>();
function sittingNames(instance: JsonObject): SittingNames {
  const key = `${text(instance.id)}:${text(instance.revision)}`, known = cached.get(key);
  if (known) return known;
  const names: SittingNames = { slides: new Set(), popups: new Set(), nodes: new Set(), choices: new Map(), ids: new Set() };
  const visit = (value: unknown, depth: number) => {
    if (depth > 40 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const entry of value) visit(entry, depth + 1); return; }
    const row = value as JsonObject;
    if (typeof row.id === "string") names.ids.add(row.id);
    for (const child of Object.values(row)) if (child && typeof child === "object") visit(child, depth + 1);
  };
  const nodes = (value: unknown) => { for (const node of list(value)) { if (text(node.id)) names.nodes.add(text(node.id)); nodes(node.children); } };
  // The customer's copy and ours can differ in a few elements; either may be on the screen.
  for (const layout of [instance.view, instance.customerView].map(object)) {
    visit(layout, 0);
    for (const page of list(layout.pages)) { (page.popup && typeof page.popup === "object" ? names.popups : names.slides).add(text(page.id)); nodes(page.children); }
  }
  const offered = object(object(instance.outputs).offered), name = (row: JsonObject) => text(row.title || row.label || row.name).slice(0, 120);
  for (const group of list(offered.groups)) for (const option of list(group.options)) names.choices.set(choiceId(text(group.id), text(option.id)), [name(group), name(option)].filter(Boolean).join(" · "));
  for (const option of list(offered.optional)) for (const on of ["true", "false"]) names.choices.set(choiceId(text(option.id), on), name(option));
  if (cached.size > 200) cached.clear();
  cached.set(key, names);
  return names;
}

/** What the customer has now: each group's option and the extras they added, with what it adds to the price. */
export type Pick = { what: string; value: string; label: string; cents: number };
export function picksOf(instance: JsonObject): Pick[] {
  const offered = object(object(instance.outputs).offered), names = sittingNames(instance).choices;
  const pick = (what: string, value: string, row: JsonObject): Pick => ({ what, value, label: names.get(choiceId(what, value)) || "", cents: Number(row.price_cents ?? 0) || 0 });
  return [
    ...list(offered.groups).flatMap((group) => list(group.options).filter((option) => option.selected === true).map((option) => pick(text(group.id), text(option.id), option))),
    ...list(offered.optional).map((option) => pick(text(option.id), String(option.selected === true), option))
  ];
}
const totalCents = (instance: JsonObject) => Math.round(Number(object(object(object(instance.outputs).pricing).totals).total_cents ?? 0)) || 0;

const OUTCOMES: Record<string, "signed" | "declined"> = { signed: "signed", completed: "signed", declined: "declined", void: "declined", expired: "declined" };
export const outcomeOf = (status: unknown) => OUTCOMES[text(status)] || "open";
const storedDocument = async (orgId: string, documentId: string) => {
  if (!documentId) return null;
  try { return await (await import("../storage.js")).readDocumentInstance(orgId, documentId); } catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return null; throw error; }
};
const contractOf = (instance: JsonObject) => { const info = object(instance.presentation); return text(object(info.contract).documentId) || text(object(info.source).documentId); };
/** One customer is one draft: presenting it again tomorrow, or sending the link after, is the same customer. */
const subjectOf = (instance: JsonObject) => text(object(object(instance.presentation).source).documentId) || text(instance.id);

// ------------------------------------------------------------ taking it in

const zones = new Map<string, { until: number; value: Promise<string> }>();
async function dayIn(orgId: string, at: number) {
  let zone = zones.get(orgId);
  if (!zone || zone.until < Date.now()) {
    zone = { until: Date.now() + 60_000, value: configuredOrganizationTimezone(orgId, "default").catch(() => "") };
    if (zones.size > 2000) zones.clear();
    zones.set(orgId, zone);
  }
  return new Intl.DateTimeFormat("en-CA", { timeZone: (await zone.value) || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

export type ActivityFrom = { orgId: string; instance: JsonObject; how: ActivityBatch["how"]; /** Whoever presents, or whoever sent the link. */ personId: string; shareId?: string; branchId: string; /** Made up by a script: named so it can be taken out again, with the draft it would have been about. */ made_up?: { mark: string; document: JsonObject | null }; now?: number };
type Db = { prepare: ReturnType<typeof activityStore>["prepare"] };
const dirty = async (db: Db, orgId: string, moduleId: string, days: string[]) => {
  for (const day of new Set(days.filter(Boolean))) await db.prepare("INSERT INTO presentation_activity_dirty (organization_id, module_id, day, at) VALUES (?, ?, ?, ?) ON CONFLICT (organization_id, module_id, day) DO UPDATE SET at = excluded.at").run(orgId, moduleId, day, new Date().toISOString());
};

export async function recordActivity(from: ActivityFrom, batch: ActivityBatch): Promise<{ recorded: boolean }> {
  const { orgId, instance } = from, now = from.now ?? Date.now(), rules = presentationActivityDefaults();
  if (!(await readActivitySettings(orgId)).on) return { recorded: false };
  const names = sittingNames(instance), events = knownEvents(batch.events, names);
  if (!events.length) return { recorded: false };
  const reached = Math.max(...batch.events.map((event) => event.at));
  // The device says when it began; it cannot have been in the future, or have lasted longer than it has existed.
  const began = Math.min(batch.began ? Date.parse(batch.began) : now - reached, now - reached);
  if (began < now - rules.keep.late_days * DAY) return { recorded: false };
  if (batch.part > rules.limits.parts_per_sitting) throw conflict("presentation_sitting_long", "This presentation has been open too long to record.");
  // The id a page made up is only its own: another link that names the same one is another sitting.
  const sitting = createHash("sha256").update([text(instance.id), from.shareId || from.personId, batch.sitting].join("|")).digest("hex").slice(0, 40);
  const db = activityStore(), received = new Date(now).toISOString();
  if (from.shareId) await holdLink(orgId, from.shareId, sitting, now);
  const day = await dayIn(orgId, began), subject = subjectOf(instance), moduleId = text(instance.moduleId), presentationId = text(instance.id);
  const document = from.made_up ? from.made_up.document : await storedDocument(orgId, contractOf(instance));
  const recorded = await db.transaction(async (tx) => {
    const added = await tx.prepare("INSERT INTO presentation_activity_batches (organization_id, sitting, part, share_id, received_at, day, events_json) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (organization_id, sitting, part) DO NOTHING")
      .run(orgId, sitting, batch.part, from.shareId || "", received, day, JSON.stringify(events));
    if (!added.changes) return false;
    const known = await tx.prepare("SELECT day, began_at, last_at FROM presentation_activity_sittings WHERE organization_id = ? AND sitting = ?").get(orgId, sitting) as { day: string; began_at: string; last_at: string } | undefined;
    const rows = await tx.prepare("SELECT part, events_json FROM presentation_activity_batches WHERE organization_id = ? AND sitting = ? ORDER BY part").all(orgId, sitting);
    const read = readSitting(rows.map((row) => ({ part: Number(row.part), events: JSON.parse(String(row.events_json)) as ActivityEvent[] })), { glance_ms: rules.attention.glance_ms, labels: names.choices });
    // It began when the first part to arrive said: a clock put right half way does not move it to another day.
    const beganAt = known?.began_at || new Date(began).toISOString(), itsDay = known?.day || day, counted = read.ms >= rules.report.counts_from_s * 1000 ? 1 : 0;
    const lastAt = [known?.last_at || "", new Date(Math.min(now, Date.parse(beganAt) + read.last_ms)).toISOString()].sort().pop()!;
    await tx.prepare(`INSERT INTO presentation_activity_sittings (organization_id, sitting, module_id, version, presentation_id, subject, project_id, branch_id, how, person_id, share_id, day, began_at, last_at, ended, counted, ms, data_json, mark)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (organization_id, sitting) DO UPDATE SET last_at = excluded.last_at, ended = excluded.ended, counted = excluded.counted, ms = excluded.ms, data_json = excluded.data_json`)
      .run(orgId, sitting, moduleId, text(instance.version), presentationId, subject, text(instance.projectId), from.branchId || "default", from.how, from.personId, from.shareId || "", itsDay, beganAt, lastAt, read.ended ? 1 : 0, counted, read.ms, JSON.stringify(read.data), from.made_up?.mark || "");
    await settleCustomer(tx, orgId, instance, document, itsDay);
    return true;
  }, `${orgId}:${subject}`);
  // Whoever sent the link sees that it is being looked at. Ids only: the page asks for the rest.
  if (recorded && from.shareId) {
    const people = [from.personId, text(object(instance.presentation).createdBy)].filter(Boolean);
    if (people.length) await publishRealtimeEvent({ organization_id: orgId, topic: "presentation.activity", user_ids: people, payload: { project_id: text(instance.projectId), presentation_id: presentationId, document_id: contractOf(instance), live: !events.some((event) => event.type === "end") } }).catch(() => null);
  }
  return { recorded };
}

/** The customer's row, from the presentation and the draft as they are now, and every day it is counted on. */
async function settleCustomer(tx: Db, orgId: string, instance: JsonObject, document: JsonObject | null, changedDay = "") {
  const subject = subjectOf(instance), moduleId = text(instance.moduleId);
  const known = await tx.prepare("SELECT * FROM presentation_activity_customers WHERE organization_id = ? AND subject = ? AND module_id = ?").get(orgId, subject, moduleId);
  const first = await tx.prepare("SELECT sitting, day FROM presentation_activity_sittings WHERE organization_id = ? AND subject = ? AND module_id = ? AND counted = 1 ORDER BY began_at, sitting LIMIT 1").get(orgId, subject, moduleId);
  const outcome = outcomeOf(document?.status), at = outcome === "open" ? "" : outcome === text(known?.outcome) && text(known?.outcome_at) ? text(known?.outcome_at) : text(object(document?.delivery).signed_at || document?.updated_at) || new Date().toISOString();
  const row = { presentation_id: text(instance.id), document_id: contractOf(instance), first_sitting: text(first?.sitting), first_day: text(first?.day), outcome, outcome_at: at, cents: totalCents(instance), picks_json: JSON.stringify(picksOf(instance)) };
  await tx.prepare(`INSERT INTO presentation_activity_customers (organization_id, subject, module_id, presentation_id, document_id, project_id, first_sitting, first_day, outcome, outcome_at, cents, picks_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (organization_id, subject, module_id) DO UPDATE SET presentation_id = excluded.presentation_id, document_id = excluded.document_id, first_sitting = excluded.first_sitting, first_day = excluded.first_day, outcome = excluded.outcome, outcome_at = excluded.outcome_at, cents = excluded.cents, picks_json = excluded.picks_json`)
    .run(orgId, subject, moduleId, row.presentation_id, row.document_id, text(instance.projectId), row.first_sitting, row.first_day, row.outcome, row.outcome_at, row.cents, row.picks_json);
  const days = [changedDay, row.first_day];
  if (known && text(known.first_day) !== row.first_day) days.push(text(known.first_day));
  // How it ended is told beside every sitting it had.
  if (known && text(known.outcome) !== outcome) days.push(...(await tx.prepare("SELECT DISTINCT day FROM presentation_activity_sittings WHERE organization_id = ? AND subject = ? AND module_id = ?").all(orgId, subject, moduleId)).map((entry) => text(entry.day)));
  await dirty(tx, orgId, moduleId, days);
}

const SETTLES = /^document\.(signed|completed|declined|voided|expired)$/;
/** A document was signed, declined or voided: its customer is looked at again in a moment, when that is saved. */
export async function presentationOutcome(orgId: string, documentId: string, type: string) {
  if (!documentId || !SETTLES.test(type)) return;
  // Not part of whatever is being saved: neither waits for the other, and neither can undo it.
  await outsideSqlTransactions(() => activityStore().prepare("UPDATE presentation_activity_customers SET stale_at = ? WHERE organization_id = ? AND (document_id = ? OR subject = ?)").run(new Date().toISOString(), orgId, documentId, documentId));
}
/** On the worker, before the totals. `after_ms`: long enough for the save the event was part of to be done. */
export async function settleOutcomes(after_ms = 3000, limit = 200) {
  const db = activityStore(), { getRecord, INSTANCES } = await import("./storage.js");
  const rows = await db.prepare("SELECT organization_id, subject, module_id, presentation_id, stale_at FROM presentation_activity_customers WHERE stale_at <> '' AND stale_at <= ? ORDER BY stale_at LIMIT ?").all(new Date(Date.now() - after_ms).toISOString(), limit);
  for (const row of rows) {
    const orgId = text(row.organization_id), instance = await getRecord(orgId, INSTANCES, text(row.presentation_id)).catch(() => null), document = instance ? await storedDocument(orgId, contractOf(instance)) : null;
    await db.transaction(async (tx) => {
      if (instance) await settleCustomer(tx, orgId, instance, document);
      await tx.prepare("UPDATE presentation_activity_customers SET stale_at = '' WHERE organization_id = ? AND subject = ? AND module_id = ? AND stale_at = ?").run(orgId, text(row.subject), text(row.module_id), text(row.stale_at));
    }, `${orgId}:${text(row.subject)}`);
  }
  return rows.length;
}

// ------------------------------------------------------------ what one link may send

const minute = new Map<string, { until: number; n: number }>();
/** Before the body is looked at: how often a link may call. */
export function linkMayCall(shareId: string, now = Date.now()) {
  const entry = minute.get(shareId);
  if (!entry || entry.until < now) { if (minute.size > 5000) for (const [key, value] of minute) if (value.until < now) minute.delete(key); minute.set(shareId, { until: now + 60_000, n: 1 }); return true; }
  entry.n += 1;
  return entry.n <= presentationActivityDefaults().limits.batches_per_minute;
}
async function holdLink(orgId: string, shareId: string, sitting: string, now: number) {
  const { limits } = presentationActivityDefaults();
  const used = await activityStore().prepare("SELECT COUNT(*) AS parts, COUNT(DISTINCT sitting) AS sittings, MAX(CASE WHEN sitting = ? THEN 1 ELSE 0 END) AS known FROM presentation_activity_batches WHERE organization_id = ? AND share_id = ? AND received_at > ?")
    .get(sitting, orgId, shareId, new Date(now - DAY).toISOString());
  if (Number(used?.parts || 0) >= limits.batches_per_day || (!Number(used?.known || 0) && Number(used?.sittings || 0) >= limits.sittings_per_day)) throw new PlatformError("presentation_activity_limit", 429, "This link has sent enough for today.");
}

/** Everything a script made up is taken out, with what was counted from it. */
export async function removeMarkedActivity(orgId: string, mark: string) {
  if (!mark) throw badRequest("presentation_activity_mark", "Name what is to be taken out.");
  return activityStore().transaction(async (tx) => {
    const rows = await tx.prepare("SELECT sitting, module_id, subject, day FROM presentation_activity_sittings WHERE organization_id = ? AND mark = ?").all(orgId, mark);
    for (const row of rows) {
      await tx.prepare("DELETE FROM presentation_activity_batches WHERE organization_id = ? AND sitting = ?").run(orgId, text(row.sitting));
      await tx.prepare("DELETE FROM presentation_activity_sittings WHERE organization_id = ? AND sitting = ?").run(orgId, text(row.sitting));
      const left = await tx.prepare("SELECT sitting, day FROM presentation_activity_sittings WHERE organization_id = ? AND subject = ? AND module_id = ? AND counted = 1 ORDER BY began_at, sitting LIMIT 1").get(orgId, text(row.subject), text(row.module_id));
      if (left) await tx.prepare("UPDATE presentation_activity_customers SET first_sitting = ?, first_day = ? WHERE organization_id = ? AND subject = ? AND module_id = ?").run(text(left.sitting), text(left.day), orgId, text(row.subject), text(row.module_id));
      else await tx.prepare("DELETE FROM presentation_activity_customers WHERE organization_id = ? AND subject = ? AND module_id = ?").run(orgId, text(row.subject), text(row.module_id));
      await dirty(tx, orgId, text(row.module_id), [text(row.day), text(left?.day)]);
    }
    return rows.length;
  }, orgId);
}
