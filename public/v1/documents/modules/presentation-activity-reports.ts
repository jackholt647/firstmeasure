/**
 * What presentations do (docs/architecture/presentation-visuals.md, "What is recorded"): every report reads the daily
 * totals, never the events. Only a customer's own visits are read from their sittings. The page, its CSV, the dashboard
 * tiles and the published data are the same functions, so a figure is the same wherever it is asked for.
 *
 * Counts are always given. A percentage, a comparison or a typical time is null until enough sittings stand behind it
 * (`report` in the defaults), and a screen says how many there were instead.
 */
import { z } from "zod";
import { hasPermission, type PlatformAuthContext } from "../../platform/auth.js";
import { forbidden, notFound } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { organizationToday } from "../../platform/timezone.js";
import { branchScope, canSeeBranches } from "../../workforce/branch-scope.js";
import { deckNames, personNames } from "./presentation-activity-names.js";
import { presentationActivityDefaults } from "./presentation-activity-defaults.js";
import type { SittingData } from "./presentation-activity-sitting.js";
import { activityStore } from "./presentation-activity-store.js";
import { getRecord, INSTANCES, MODULES } from "./storage.js";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(object) : [];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const reportArgs = z.object({
  /** Whole days where the company is, both counted. Without them, the last 30. */
  from: day.optional(), to: day.optional(),
  person: z.string().max(200).optional(), branch: z.string().max(200).optional(), how: z.enum(["in_person", "link"]).optional(),
  outcome: z.enum(["signed", "not_signed"]).optional(), version: z.string().max(80).optional()
}).strict();
export type ReportArgs = z.infer<typeof reportArgs>;

/** Whoever runs the company's settings or sees the team's sales figures compares people; everybody else sees their own. */
export const comparesPeople = (ctx: PlatformAuthContext) => hasPermission(ctx, "manage_company_settings") || hasPermission(ctx, "sales.stats.view_team");

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
async function rangeOf(orgId: string, args: ReportArgs) {
  const to = args.to || await organizationToday(orgId), wanted = args.from || shift(to, -29), from = wanted > to ? to : wanted < shift(to, -1100) ? shift(to, -1100) : wanted;
  const days = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
  return { from, to, days, previous: { from: shift(from, -days), to: shift(from, -1) } };
}
type Range = { from: string; to: string };

function where(ctx: PlatformAuthContext, args: ReportArgs, range: Range, moduleId = "") {
  const clauses = ["organization_id = ?", "day >= ?", "day <= ?"], values: string[] = [ctx.orgId, range.from, range.to];
  const and = (clause: string, ...more: string[]) => { clauses.push(clause); values.push(...more); };
  if (moduleId) and("module_id = ?", moduleId);
  const person = comparesPeople(ctx) ? args.person : ctx.userId;
  if (person) and("person_id = ?", person);
  if (args.how) and("how = ?", args.how);
  if (args.version) and("version = ?", args.version);
  if (args.outcome === "signed") and("outcome = 'signed'");
  if (args.outcome === "not_signed") and("outcome IN ('open', 'declined')");
  const scope = branchScope(ctx);
  if (args.branch && !canSeeBranches(scope, [args.branch])) throw forbidden("branch_scope_denied", "These figures belong to a branch you cannot see.");
  if (args.branch) and("branch_id = ?", args.branch);
  // Their own work is theirs whichever branch it was in.
  else if (scope.restricted_view && comparesPeople(ctx)) and(`branch_id IN (${scope.visible_branch_ids.map(() => "?").join(", ") || "''"})`, ...scope.visible_branch_ids);
  return { sql: clauses.join(" AND "), values };
}
type Where = ReturnType<typeof where>;
/** Rows added up by the columns named. */
async function sums(kinds: string[], by: string[], w: Where): Promise<Array<Record<string, string> & { n: number; times: number; ms: number; cents: number }>> {
  const columns = by.join(", ");
  const rows = await activityStore().prepare(`SELECT ${columns}${columns ? ", " : ""}MAX(label) AS label, SUM(n) AS n, SUM(times) AS times, SUM(ms) AS ms, SUM(cents) AS cents FROM presentation_activity_totals WHERE ${w.sql} AND kind IN (${kinds.map(() => "?").join(", ")})${columns ? ` GROUP BY ${columns} ORDER BY ${columns}` : ""}`).all(...w.values, ...kinds);
  return rows.map((row) => ({ ...Object.fromEntries([...by, "label"].map((key) => [key, text(row[key])])), n: Number(row.n || 0), times: Number(row.times || 0), ms: Number(row.ms || 0), cents: Number(row.cents || 0) }) as Record<string, string> & { n: number; times: number; ms: number; cents: number });
}
type Sum = Awaited<ReturnType<typeof sums>>[number];
const count = (rows: Array<{ n: number }>) => rows.reduce((sum, row) => sum + row.n, 0);

/** The middle one: half were shorter. One very long sitting does not move it. */
export function typicalMs(rows: Array<{ bucket: string | number; n: number; ms: number }>, from = presentationActivityDefaults().report.typical_from): number | null {
  const steps = new Map<number, { n: number; ms: number }>();
  for (const row of rows) { const step = steps.get(Number(row.bucket)) || { n: 0, ms: 0 }; step.n += row.n; step.ms += row.ms; steps.set(Number(row.bucket), step); }
  const ordered = [...steps.entries()].sort((a, b) => a[0] - b[0]).map(([, step]) => step), n = count(ordered);
  if (n < Math.max(1, from)) return null;
  const at = (index: number) => { let seen = 0; for (const step of ordered) { seen += step.n; if (index < seen) return step.ms / step.n; } return 0; };
  return Math.round((at(Math.floor((n - 1) / 2)) + at(Math.floor(n / 2))) / 2);
}
/** Of a hundred. Null when there are too few for one more to not change the story. */
const share = (part: number, whole: number, from = presentationActivityDefaults().report.share_from) => whole >= from ? Math.round(part / whole * 1000) / 10 : null;

/**
 * Whether two groups of times are unlike beyond chance, said with 95 % confidence (Mann-Whitney, over the steps the totals
 * keep): the page only calls something different when they sign if this says so, however far apart the typical times are.
 */
export function timesDiffer(a: Array<{ bucket: string | number; n: number }>, b: Array<{ bucket: string | number; n: number }>): boolean {
  const steps = new Map<number, [number, number]>(), add = (rows: typeof a, side: 0 | 1) => { for (const row of rows) { const step = steps.get(Number(row.bucket)) || [0, 0]; step[side] += row.n; steps.set(Number(row.bucket), step); } };
  add(a, 0); add(b, 1);
  const n = count(a), m = count(b), all = n + m;
  if (!n || !m) return false;
  let below = 0, ahead = 0, ties = 0;
  for (const [, [x, y]] of [...steps].sort((one, two) => one[0] - two[0])) { ahead += x * (below + y / 2); below += y; ties += (x + y) ** 3 - (x + y); }
  const spread = Math.sqrt(n * m / 12 * (all + 1 - ties / (all * (all - 1))));
  return spread > 0 && (Math.abs(ahead - n * m / 2) - 0.5) / spread >= 1.96;
}
/** The same for how many of each did something. */
export function sharesDiffer(part: number, whole: number, other: number, of: number): boolean {
  if (!whole || !of) return false;
  const pooled = (part + other) / (whole + of), spread = Math.sqrt(pooled * (1 - pooled) * (1 / whole + 1 / of));
  return spread > 0 && (Math.abs(part / whole - other / of) - (1 / whole + 1 / of) / 2) / spread >= 1.96;
}

/** The figures everything is told in. */
function figures(show: Sum[], customer: Sum[]) {
  const by = (outcome: string) => customer.filter((row) => row.outcome === outcome), customers = count(customer), signed = by("signed");
  return {
    sittings: count(show), customers, signed: count(signed), declined: count(by("declined")), signed_share: share(count(signed), customers),
    typical_ms: typicalMs(show as never), ms: show.reduce((sum, row) => sum + row.ms, 0), signed_cents: signed.reduce((sum, row) => sum + row.cents, 0)
  };
}
export type Figures = ReturnType<typeof figures>;
const split = <T extends Record<string, unknown>>(rows: T[], key: string) => { const out = new Map<string, T[]>(); for (const row of rows) { const id = text(row[key]), own = out.get(id); if (own) own.push(row); else out.set(id, [row]); } return out; };

/** What the filters offer: only what there is something about. */
async function choicesFor(ctx: PlatformAuthContext, range: Range) {
  const compares = comparesPeople(ctx), rows = await sums(["show"], ["person_id", "branch_id"], where(ctx, {}, range));
  const people = compares ? await personNames(ctx.orgId, rows.map((row) => text(row.person_id))) : new Map<string, string>(), scope = branchScope(ctx);
  const branches = scope.multiple ? ((ctx.organizationStructure as { branches?: Array<{ id: string; name?: string }> } | undefined)?.branches || []).filter((row) => rows.some((entry) => entry.branch_id === row.id)).map((row) => ({ id: row.id, name: text(row.name) || row.id })) : [];
  return { people: [...people].map(([id, name]) => ({ id, name: name || "Former user" })).sort((a, b) => a.name.localeCompare(b.name)), branches };
}
const needs = () => { const { share_from, typical_from } = presentationActivityDefaults().report; return { share_from, typical_from }; };

/** Every presentation: how much they are shown, what comes of it, and who shows them. */
export async function readActivitySummary(ctx: PlatformAuthContext, args: ReportArgs = {}) {
  const range = await rangeOf(ctx.orgId, args), w = where(ctx, args, range), before = where(ctx, args, range.previous), compares = comparesPeople(ctx);
  const [show, customer, showBefore, customerBefore, days, options, modules, settings] = await Promise.all([
    sums(["show"], ["module_id", "person_id", "how", "bucket"], w), sums(["customer"], ["module_id", "person_id", "how", "outcome"], w),
    sums(["show"], ["module_id", "person_id", "bucket"], before), sums(["customer"], ["outcome"], before),
    sums(["show"], ["day", "how", "module_id", "person_id"], w), choicesFor(ctx, { from: range.previous.from, to: range.to }), import("./storage.js").then(({ records }) => records(ctx.orgId, MODULES)),
    import("./presentation-activity-service.js").then(({ readActivitySettings }) => readActivitySettings(ctx.orgId))
  ]);
  const names = new Map(modules.map((row) => [text(row.id), row]));
  const last = new Map<string, string>();
  for (const row of days) for (const key of [`m|${row.module_id}`, `p|${row.person_id}`]) if (text(row.day) > (last.get(key) || "")) last.set(key, text(row.day));
  const grouped = (key: string) => { const shows = split(show, key), customers = split(customer, key); return [...new Set([...shows.keys(), ...customers.keys()])].map((id) => ({ id, ...figures(shows.get(id) || [], customers.get(id) || []) })); };
  const earlier = split(showBefore, "person_id"), people = compares ? grouped("person_id") : [];
  // Whoever presented in the stretch before this one and has not since.
  const stopped = compares && !args.person ? [...earlier.keys()].filter((id) => !people.some((row) => row.id === id && row.sittings)) : [];
  const who = await personNames(ctx.orgId, [...people.map((row) => row.id), ...stopped]);
  const lastBefore = stopped.length ? new Map((await activityStore().prepare(`SELECT person_id, MAX(day) AS day FROM presentation_activity_totals WHERE ${before.sql} AND kind = 'show' GROUP BY person_id`).all(...before.values)).map((row) => [text(row.person_id), text(row.day)])) : new Map<string, string>();
  const order = (a: { sittings: number }, b: { sittings: number }) => b.sittings - a.sittings;
  return {
    on: settings.on, range, needs: needs(), compares, options, figures: figures(show, customer), previous: figures(showBefore, customerBefore),
    days: [...split(days, "day")].map(([date, rows]) => ({ day: date, in_person: count(rows.filter((row) => row.how === "in_person")), link: count(rows.filter((row) => row.how === "link")) })),
    how: grouped("how").sort(order),
    presentations: grouped("module_id").map((row) => ({ ...row, name: text(names.get(row.id)?.name) || "Deleted presentation", exists: names.has(row.id), archived: names.get(row.id)?.status === "archived", last_day: last.get(`m|${row.id}`) || "" })).sort(order),
    people: [
      ...people.map((row) => ({ ...row, name: who.get(row.id) || "Former user", last_day: last.get(`p|${row.id}`) || "", previous_sittings: count(earlier.get(row.id) || []), stopped: false })).sort(order),
      ...stopped.map((id) => ({ id, ...figures([], []), name: who.get(id) || "Former user", last_day: lastBefore.get(id) || "", previous_sittings: count(earlier.get(id) || []), stopped: true })).sort((a, b) => b.previous_sittings - a.previous_sittings)
    ]
  };
}

/** One presentation, slide by slide: what holds people and what loses them, what is opened, tried and chosen, and what is different when they sign. */
export async function readActivityPresentation(ctx: PlatformAuthContext, moduleId: string, args: ReportArgs = {}) {
  const range = await rangeOf(ctx.orgId, args), w = where(ctx, args, range, moduleId), before = where(ctx, args, range.previous, moduleId);
  // The comparison is the same question asked twice, so it does not follow the outcome filter.
  const either = where(ctx, { ...args, outcome: undefined }, range, moduleId);
  const [show, customer, showBefore, customerBefore, days, slides, left, used, versions, options] = await Promise.all([
    sums(["show"], ["how", "outcome", "bucket"], either), sums(["customer"], ["how", "outcome"], w), sums(["show"], ["bucket"], before), sums(["customer"], ["outcome"], before), sums(["show"], ["day", "how"], w),
    sums(["slide"], ["slide", "outcome", "bucket"], either), sums(["left"], ["slide", "outcome"], either),
    sums(["open", "video", "visual", "choice", "pick", "action", "answer"], ["kind", "slide", "node", "what", "value", "outcome"], either),
    activityStore().prepare(`SELECT version, MIN(day) AS day, SUM(n) AS n FROM presentation_activity_totals WHERE ${where(ctx, { ...args, version: undefined }, range, moduleId).sql} AND kind = 'show' GROUP BY version`).all(...where(ctx, { ...args, version: undefined }, range, moduleId).values),
    choicesFor(ctx, { from: range.previous.from, to: range.to })
  ]);
  const deck = await deckNames(ctx.orgId, moduleId, versions.map((row) => text(row.version)));
  if (!deck) throw notFound("presentation_not_found", "Presentation not found.");
  const wanted = (row: Sum) => !args.outcome || (args.outcome === "signed" ? row.outcome === "signed" : row.outcome === "open" || row.outcome === "declined");
  const signed = (row: Sum) => row.outcome === "signed", not = (row: Sum) => row.outcome === "open" || row.outcome === "declined";
  const shown = show.filter(wanted), whole = { all: count(shown), signed: count(show.filter(signed)), not_signed: count(show.filter(not)) };
  const { share_from } = needs(), compares = whole.signed >= share_from && whole.not_signed >= share_from;
  const slideRows = split(slides, "slide"), leftRows = split(left, "slide");
  const seenBy = (rows: Sum[], of: number) => ({ seen: count(rows), typical_ms: typicalMs(rows as never), share: share(count(rows), of) });
  const slideOf = (id: string, name: string, index: number) => {
    const rows = slideRows.get(id) || [], mine = rows.filter(wanted), gone = count((leftRows.get(id) || []).filter(wanted)), seen = count(mine);
    return {
      id, name, index, seen, seen_share: share(seen, whole.all), times: mine.reduce((sum, row) => sum + row.times, 0), typical_ms: typicalMs(mine as never), ms: mine.reduce((sum, row) => sum + row.ms, 0), left: gone, left_share: share(gone, seen),
      signed: seenBy(rows.filter(signed), whole.signed), not_signed: seenBy(rows.filter(not), whole.not_signed), differs: compares && timesDiffer(rows.filter(signed) as never, rows.filter(not) as never)
    };
  };
  const current = new Set(deck.slides.map((slide) => slide.id));
  /** Rows of one kind added up over how it ended, with how many signed among them. */
  const using = (kind: string, name: (row: Sum) => string) => {
    const out = new Map<string, Record<"slide" | "node" | "what" | "value" | "name" | "slide_name", string> & Record<"n" | "times" | "ms" | "cents" | "signed_n" | "not_signed_n", number>>();
    for (const row of used) {
      if (row.kind !== kind) continue;
      const called = name(row);
      if (!called) continue;
      const key = [row.slide, row.node, row.what, row.value].join("|"), known = out.get(key) || { slide: text(row.slide), node: text(row.node), what: text(row.what), value: text(row.value), n: 0, times: 0, ms: 0, cents: 0, name: called, signed_n: 0, not_signed_n: 0, slide_name: row.slide ? deck.page(text(row.slide)) : "" };
      if (wanted(row)) { known.n += row.n; known.times += row.times; known.ms += row.ms; known.cents += row.cents; }
      if (signed(row)) known.signed_n += row.n;
      if (not(row)) known.not_signed_n += row.n;
      out.set(key, known);
    }
    return [...out.values()].filter((row) => row.n).sort((a, b) => b.n - a.n || b.times - a.times).map((row) => ({
      slide: row.slide, slide_name: row.slide_name, node: row.node, what: row.what, value: row.value, name: row.name, sittings: row.n, times: row.times, ms: row.ms, share: share(row.n, whole.all),
      signed_share: share(row.signed_n, whole.signed), not_signed_share: share(row.not_signed_n, whole.not_signed),
      differs: compares && sharesDiffer(row.signed_n, whole.signed, row.not_signed_n, whole.not_signed)
    }));
  };
  const outcomes = figures(shown, customer);
  return {
    range, needs: needs(), compares_outcomes: compares, options, id: deck.id, name: deck.name, version: deck.version,
    versions: versions.map((row) => ({ version: text(row.version), first_day: text(row.day), sittings: Number(row.n || 0) })).sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true })),
    figures: outcomes, previous: figures(showBefore, customerBefore),
    days: [...split(days, "day")].map(([date, rows]) => ({ day: date, in_person: count(rows.filter((row) => row.how === "in_person")), link: count(rows.filter((row) => row.how === "link")) })),
    how: ["in_person", "link"].map((id) => ({ id, ...figures(shown.filter((row) => row.how === id), customer.filter((row) => row.how === id)) })).filter((row) => row.sittings || row.customers),
    signed: { sittings: whole.signed, typical_ms: typicalMs(show.filter(signed) as never) }, not_signed: { sittings: whole.not_signed, typical_ms: typicalMs(show.filter(not) as never) }, whole_differs: compares && timesDiffer(show.filter(signed) as never, show.filter(not) as never),
    slides: deck.slides.map((slide) => slideOf(slide.id, slide.name, slide.index)),
    removed_slides: [...slideRows.keys()].filter((id) => !current.has(id)).map((id) => slideOf(id, deck.page(id) || "Removed slide", 0)).filter((slide) => slide.seen).sort((a, b) => b.seen - a.seen),
    opened: using("open", (row) => deck.page(text(row.what))), videos: using("video", (row) => deck.node(text(row.node)) || "Video"),
    looked_at: using("visual", (row) => deck.visual(text(row.node), text(row.what), text(row.value))), used: using("action", (row) => deck.node(text(row.node)) || text(row.what)),
    answers: using("answer", (row) => [deck.node(text(row.node)), text(row.value)].filter(Boolean).join(": ")),
    choices: choicesOf(used, wanted, customer)
  };
}

/** Each thing there was to choose: who tried it, who ended up with it, and what it came to. */
function choicesOf(rows: Sum[], wanted: (row: Sum) => boolean, customer: Sum[]) {
  const groups = new Map<string, { id: string; name: string; options: Map<string, { value: string; name: string; tried: number; chosen: number; signed: number; signed_cents: number; order: number }> }>();
  let order = 0;
  for (const row of rows) {
    if (row.kind !== "choice" && row.kind !== "pick") continue;
    // An extra that was offered is chosen when it is on; what was left off is the rest.
    const extra = row.value === "true" || row.value === "false", [group, ...rest] = text(row.label).split(" · "), id = extra ? "extras" : text(row.what), value = extra ? text(row.what) : text(row.value);
    // Each estimate has ids of its own: the same extra, or the same option, on two of them is one line by its name.
    const byName = text(extra ? row.label : rest.join(" · ")).toLowerCase(), place = extra ? id : text(group).toLowerCase() || id, own = groups.get(place) || { id, name: extra ? "" : group || "", options: new Map() }, key = byName || value, option = own.options.get(key) || { value, name: extra ? text(row.label) : rest.join(" · ") || group || "", tried: 0, chosen: 0, signed: 0, signed_cents: 0, order: order++ };
    if (row.kind === "choice" && wanted(row) && row.value !== "false") option.tried += row.n;
    if (row.kind === "pick" && wanted(row) && row.value !== "false") { option.chosen += row.n; if (row.outcome === "signed") { option.signed += row.n; option.signed_cents += row.cents; } }
    own.options.set(key, option); groups.set(place, own);
  }
  const customers = count(customer);
  return [...groups.values()].map((group) => {
    const options = [...group.options.values()].filter((option) => option.name), chosen = group.id === "extras" ? customers : options.reduce((sum, option) => sum + option.chosen, 0);
    return { id: group.id, name: group.name, customers: chosen, options: options.map(({ order: _order, ...option }) => ({ ...option, chosen_share: share(option.chosen, chosen) })).sort((a, b) => b.chosen - a.chosen || b.tried - a.tried) };
  }).filter((group) => group.options.some((option) => option.tried || option.chosen)).sort((a, b) => Number(a.id === "extras") - Number(b.id === "extras"));
}

/** The customer's visits on one project, latest first. The caller has checked that this person may read the project. */
export async function readActivityVisits(ctx: PlatformAuthContext, projectId: string, limit = 60) {
  const rows = await activityStore().prepare("SELECT * FROM presentation_activity_sittings WHERE organization_id = ? AND project_id = ? AND counted = 1 ORDER BY began_at DESC, sitting LIMIT ?").all(ctx.orgId, projectId, Math.min(200, limit));
  const { live_s } = presentationActivityDefaults().report, now = Date.now(), one = <T>(keys: string[], read: (key: string) => Promise<T>) => Promise.all([...new Set(keys)].map(async (key) => [key, await read(key)] as const)).then((entries) => new Map(entries));
  const [decks, instances, people] = await Promise.all([
    one(rows.map((row) => text(row.module_id)), (id) => deckNames(ctx.orgId, id, rows.filter((row) => row.module_id === id).map((row) => text(row.version)))),
    one(rows.map((row) => text(row.presentation_id)), (id) => getRecord(ctx.orgId, INSTANCES, id).catch(() => null)), personNames(ctx.orgId, rows.map((row) => text(row.person_id)))
  ]);
  // Oldest first, to know what was looked at again.
  const seen = new Map<string, Set<string>>();
  const visits = [...rows].reverse().map((row) => {
    const data = JSON.parse(text(row.data_json)) as SittingData, deck = decks.get(text(row.module_id)), share = list(object(instances.get(text(row.presentation_id))?.presentation).shares).find((entry) => text(entry.id) === text(row.share_id));
    const before = seen.get(text(row.subject)) || new Set<string>(), slides = data.slides.filter((slide) => slide.n).map((slide) => ({ id: slide.id, name: deck?.page(slide.id) || "Slide", ms: slide.ms, times: slide.n, again: before.has(slide.id) }));
    seen.set(text(row.subject), new Set([...before, ...slides.map((slide) => slide.id)]));
    const live = !Number(row.ended) && now - Date.parse(text(row.last_at)) < live_s * 1000;
    return {
      id: text(row.sitting), presentation_id: text(row.presentation_id), module_id: text(row.module_id), name: deck?.name || "Presentation", how: text(row.how), began_at: text(row.began_at), last_at: text(row.last_at), live, ms: Number(row.ms),
      person: { id: text(row.person_id), name: people.get(text(row.person_id)) || "" }, customer: list(share?.recipients).map((entry) => text(entry.name || entry.email)).filter(Boolean).join(", "),
      slides, slides_total: deck?.slides.length || 0, most: [...slides].sort((a, b) => b.ms - a.ms).slice(0, 3).filter((slide) => slide.ms >= 5000).map((slide) => slide.id),
      opened: data.opens.map((entry) => ({ name: deck?.page(entry.id) || "", times: entry.n, ms: entry.ms })).filter((entry) => entry.name),
      videos: data.videos.map((entry) => ({ name: deck?.node(entry.node) || "Video", times: entry.n, ms: entry.ms })),
      looked_at: data.visuals.map((entry) => ({ name: deck?.visual(entry.node, entry.what, entry.value) || "", times: entry.n })).filter((entry) => entry.name),
      tried: data.choices.filter((entry) => entry.label && entry.value !== "false").map((entry) => ({ name: entry.label, times: entry.n }))
    };
  });
  return { visits: visits.reverse(), total_ms: rows.reduce((sum, row) => sum + Number(row.ms), 0), live: visits.some((visit) => visit.live && visit.how === "link") };
}
export type ActivitySummary = Awaited<ReturnType<typeof readActivitySummary>>;
export type ActivityPresentation = Awaited<ReturnType<typeof readActivityPresentation>>;
export type ActivityVisits = Awaited<ReturnType<typeof readActivityVisits>>;
