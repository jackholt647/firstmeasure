import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { resolveOrganizationTimezone, zonedInstant, zonedParts } from "../../platform/timezone.js";
import { registerAction } from "../../platform/publication/actions.js";
import type { JsonSchema } from "../../platform/publication/contracts.js";
import { backendImplementationDigest } from "../../platform/publication/implementation.js";
import { userDirectory } from "../../channels/service.js";
import type { CrmRow } from "../records.js";
import { ACTIVITY_CATEGORIES } from "./activity-events.js";
import { readKindPage } from "./api.js";
import { kindProjects } from "./projects.js";

// Photos and Activity in words (docs/architecture/feed-views.md, "The assistant"; GP-800): what the assistant, an app or a
// connected agent asks to answer "what did the crew photograph yesterday?" and "what happened on the Miller job?". The same
// read as the views (runKindPage), as the person asking. Each answer brings `show`: the dashboard widget that draws exactly
// what was found. Posts are published by the Team part (channels/team-publications.ts).

const str = (value: unknown) => String(value ?? "").trim();
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
/** A page is read at this size to count; past it the answer says "at least". */
const READ = 200;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Give a day as YYYY-MM-DD.");
const who = {
  project: z.string().trim().max(200).optional().describe("Only this job: its name, address, customer or id, as they said it (Oak Street, the Miller job)."),
  contact_id: z.string().trim().max(200).optional().describe("Only this contact's projects."),
  person: z.string().trim().max(160).optional().describe("Only this person: their name, their user id, or me."),
  from: day.optional().describe("First day, in the company's time zone."), through: day.optional().describe("Last day, included. The same as from for one day."),
  words: z.string().trim().max(200).optional()
};
const photosInput = z.object({
  ...who, words: who.words.describe("Only what is in the picture, a word or two in the singular: chimney, blue tarp, damaged gutter. A job or a person has a field of its own."),
  tags: z.array(z.string().trim().min(1).max(80)).max(10).optional(), kind: z.enum(["photo", "video"]).optional(),
  limit: z.number().int().min(1).max(60).default(20).describe("How many to describe one by one; the counts cover all that match.")
}).strict();
const activityInput = z.object({
  ...who, words: who.words.describe("Words in what happened. A job or a person has a field of its own."),
  about: z.array(z.enum(Object.keys(ACTIVITY_CATEGORIES) as [string, ...string[]])).max(Object.keys(ACTIVITY_CATEGORIES).length).optional().describe("Only these: leads, customers (messages, the customer portal, reviews), money, documents, schedule, work."),
  limit: z.number().int().min(1).max(100).default(40)
}).strict();

/** What each read is asked, as the assistant's own tools take it (assistant.ts). */
export const PHOTOS_INPUT = json(photosInput) as JsonObject, ACTIVITY_INPUT = json(activityInput) as JsonObject;

const counted = z.array(z.object({ name: z.string(), count: z.number() }));
const show = z.object({ kind: z.string(), title: z.string(), options: z.record(z.unknown()), scope: z.record(z.unknown()) }).describe("Give it to dashboard_show_widget as { widget: { kind, title, options }, scope } to show exactly this in the conversation.");
const found = { count: z.number(), at_least: z.boolean().describe("true when there are more than count."), by_person: counted, by_project: counted, timezone: z.string(), show };
const photosOutput = z.object({ ...found, photos: z.array(z.object({ media_id: z.string(), taken_at: z.string(), kind: z.string(), person: z.string(), project_id: z.string(), project: z.string(), title: z.string(), tags: z.array(z.string()) })) });
const activityOutput = z.object({ ...found, happened: z.array(z.object({ at: z.string(), what: z.string(), times: z.number(), person: z.string(), project_id: z.string(), project: z.string(), about: z.string(), subject: z.string(), amount_cents: z.number().optional() })) });

/** One person by the name someone says; more than one, or nobody, is said rather than guessed. */
async function personId(ctx: PlatformAuthContext, name: string) {
  // "The crew" is everybody who took them, not a person.
  if (!name || /^(the )?(crew|team|everyone|everybody|anyone|all)$/i.test(name)) return "";
  if (/^(me|i|myself|\$me)$/i.test(name)) return ctx.userId;
  const directory = await userDirectory(ctx.orgId);
  if (directory.has(name)) return name;
  const words = (value: string) => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean), wanted = words(name);
  const people = [...directory.values()].filter(user => user.name), whole = people.filter(user => words(user.name).join(" ") === wanted.join(" "));
  const hits = whole.length ? whole : people.filter(user => { const has = words(user.name); return wanted.length > 0 && wanted.every(word => has.some(part => part.startsWith(word))); });
  if (hits.length === 1) return hits[0]!.id;
  throw badRequest(hits.length ? "person_unclear" : "person_not_found", hits.length ? `More than one person is called ${name}: ${hits.slice(0, 6).map(user => user.name).join(", ")}. Ask which.` : `Nobody here is called ${name}.`);
}

/** One project by what someone calls it, among those this person may see. */
async function projectId(ctx: PlatformAuthContext, name: string) {
  if (!name) return "";
  const projects = await kindProjects(ctx);
  if (projects.has(name)) return name;
  const words = (value: string) => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word && !/^(the|a|job|project|house|home|at|on)$/.test(word)), wanted = words(name);
  if (!wanted.length) return "";
  const all = [...projects.values()], fits = (value: string) => { const has = words(value); return wanted.every(word => has.some(part => part.startsWith(word))); };
  // Its name or address before its customer: "Oak Street" is the job there, not everyone named Oak.
  const named = all.filter(project => fits(`${project.title} ${project.address}`)), hits = named.length ? named : all.filter(project => fits(`${project.title} ${project.address} ${project.customer}`));
  if (hits.length === 1) return hits[0]!.id;
  throw badRequest(hits.length ? "project_unclear" : "project_not_found", hits.length ? `${hits.length} jobs match ${name}: ${hits.slice(0, 8).map(project => `${project.title}${project.address ? `, ${project.address}` : ""} (${project.id})`).join("; ")}. Ask which, or give its id.` : `No job here is called ${name}.`);
}

/** The first moment of a day here (`next` days on); `early` is just before it, because "after" leaves its own moment out. */
const at = (value: string, timezone: string, next = 0, early = 0) => { const [y, m, d] = value.split("-").map(Number); return new Date(zonedInstant(y!, m!, d! + next, 0, 0, timezone).getTime() - early).toISOString(); };
const tally = (rows: CrmRow[], key: string, weigh: (row: CrmRow) => number) => {
  const totals = new Map<string, number>();
  for (const row of rows) { const name = str(row[key]); if (name) totals.set(name, (totals.get(name) || 0) + weigh(row)); }
  return [...totals].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 20);
};

type Rule = { field: string; operator: string; value: string | boolean | string[] };
async function find(ctx: PlatformAuthContext, kind: "photos" | "activity", input: { project?: string; contact_id?: string; person?: string; from?: string; through?: string; words?: string }, person: string, more: Rule[], weigh: (row: CrmRow) => number) {
  const timezone = await resolveOrganizationTimezone(ctx.orgId, ctx.branchId || "default").catch(() => "UTC"), id = await personId(ctx, str(input.person));
  const project = await projectId(ctx, str(input.project));
  const rules: Rule[] = [...more, ...(id ? [{ field: person, operator: "contains", value: id }] : []), ...(input.from ? [{ field: "at", operator: "after", value: at(input.from, timezone, 0, 1) }] : []), ...(input.through ? [{ field: "at", operator: "before", value: at(input.through, timezone, 1) }] : [])];
  const filter = { match: "all" as const, rules }, scope = { ...(project ? { project_id: project } : {}), ...(input.contact_id ? { contact_id: input.contact_id } : {}) }, search = str(input.words);
  const rows: CrmRow[] = []; let cursor = "";
  // A page may be short and still have a next one: read on until there is enough to count, a few times at most.
  for (let turn = 0; turn < 5 && rows.length < READ; turn++) {
    const page = await readKindPage(ctx, kind, { definition: { filter } as JsonObject, search, scope, limit: kind === "photos" ? READ : 100, cursor });
    rows.push(...page.rows); cursor = page.next;
    if (!cursor) break;
  }
  return { rows, answer: {
    count: rows.reduce((sum, row) => sum + weigh(row), 0), at_least: !!cursor, by_person: tally(rows, kind === "photos" ? "person_name" : "actor_name", weigh), by_project: tally(rows, "project_title", weigh), timezone,
    show: { kind, title: kind === "photos" ? "Photos" : "Activity", options: { filter, ...(search ? { search } : {}) }, scope: { ...(scope.project_id ? { project: scope.project_id } : {}), ...(scope.contact_id ? { contact: scope.contact_id } : {}) } }
  } };
}

/** A moment as people here say it, so "yesterday" needs no arithmetic from whoever reads it. */
function local(value: unknown, timezone: string) {
  const instant = new Date(str(value)); if (Number.isNaN(instant.getTime())) return "";
  const p = zonedParts(instant, timezone), two = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}`;
}

function publish<I extends z.ZodTypeAny>(id: string, description: string, input: I, output: z.ZodTypeAny, run: (ctx: PlatformAuthContext, input: z.infer<I>) => Promise<unknown>) {
  registerAction({
    id, version: "1", implementation: backendImplementationDigest(), domain: "photos", description, inputSchema: json(input), outputSchema: json(output),
    effect: "read", executionKinds: ["api", "agent"], idempotency: "none",
    // Which photos and events come back is each kind's own check, row by row (readKindPage).
    policy: { scopes: ["organization"], permissions: ["view_projects"], systemKinds: [], authorize: ctx => { if (!ctx.auth?.userId) throw forbidden("photos_user_required", "This needs a signed-in person."); } },
    validateInput: value => { const parsed = input.safeParse(value); if (!parsed.success) throw badRequest("action_input_invalid", parsed.error.issues[0]?.message || "That request is not valid.", { issues: parsed.error.issues }); },
    execute: async (ctx, _target, value) => JSON.parse(JSON.stringify(await run(ctx.auth!, input.parse(value))))
  });
}

export function registerPhotosPublication() {
  publish("photos.find", "Photos and videos of the company's projects, newest first, by what is in them, project, person, day or tag: \"photos of the chimney on Oak Street\", \"what did Sam photograph yesterday\". Says how many, by whom and where, and gives the widget that shows them. Receipts and documents are not here.", photosInput, photosOutput, async (ctx, input) => {
    const { rows, answer } = await find(ctx, "photos", input, "person_id", [
      { field: "satellite", operator: "equals", value: false }, ...(input.kind ? [{ field: "kind", operator: "in", value: [input.kind] }] : []), ...(input.tags || []).map((tag: string) => ({ field: "tags", operator: "contains", value: tag }))
    ], () => 1);
    return { ...answer, photos: rows.slice(0, input.limit).map(row => ({ media_id: str(row.media_id), taken_at: local(row.at, answer.timezone), kind: str(row.kind), person: str(row.person_name), project_id: str(row.project_id), project: str(row.project_title), title: str(row.title), tags: (Array.isArray(row.tags) ? row.tags : []).map(str) })) };
  });
  publish("activity.find", "What happened, newest first: work done, documents sent and signed, money received, appointments, by project, person, day or subject: \"what happened on the Miller job this week\", \"what did Dana do today\". The same thing repeated is one line with times. Gives the widget that shows it.", activityInput, activityOutput, async (ctx, input) => {
    const { rows, answer } = await find(ctx, "activity", input, "actor_id", input.about?.length ? [{ field: "category", operator: "in", value: input.about }] : [], row => Number(row.count) || 1);
    return { ...answer, happened: rows.slice(0, input.limit).map(row => {
      const detail = (row.detail || {}) as JsonObject, cents = Number(detail.amount_cents ?? detail.total_cents);
      return { at: local(row.at, answer.timezone), what: str(row.description) || str(row.type).replace(/[._]/g, " "), times: Number(row.count) || 1, person: str(row.actor_name), project_id: str(row.project_id), project: str(row.project_title), about: str(row.category), subject: str(row.subject), ...(Number.isFinite(cents) && cents ? { amount_cents: cents } : {}) };
    }) };
  });
}
