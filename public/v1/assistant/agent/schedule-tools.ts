/**
 * The assistant on the schedule (docs/architecture/schedule-views.md, "The assistant"): what is on it, who is free, what
 * waits, and every change a person makes there by hand. Each tool is a published read or action (scheduling/
 * schedule-publication.ts) with names in place of ids and the company's own time in place of instants, so the model
 * neither looks up what a name means nor does arithmetic with zones. Asking once is the server's rule, not the prompt's:
 * a change is planned in one turn and can only be saved in a later one.
 */
import type { PlatformAuthContext } from "../../platform/auth.js";
import { invokePublishedAction, readPublishedExport } from "../../agents/platform_tools.js";
import { replyOptions } from "../../agents/reply-options.js";
import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, type JsonObject } from "../../agents/util.js";
import { SCHEDULE_MANAGE } from "../../appointments/department-access.js";
import { addDays, localDate } from "../../assignees/availability.js";
import { latestScheduleChange, whenText, type PlannedChange, type PlanNote, type SchedulePlan } from "../../scheduling/changes.js";
import { ITEM_KINDS, readLanes, scheduleContext, type ScheduleContext, type ScheduleItem, type WaitingRow } from "../../scheduling/schedule.js";

const text = { type: "string" }, names = { type: "array", items: text, description: "People, crews or companies by name as the person said it (or \"me\"), or their key." };
const day = (value: unknown) => { const given = cleanText(value); if (given && !/^\d{4}-\d{2}-\d{2}$/.test(given)) throw new Error("Use real dates as YYYY-MM-DD."); return given; };
const UNDO = "Undo", REDO = "Redo";

const person = (run: AgentRun): PlatformAuthContext => { if (!run.ctx) throw new Error("The schedule needs a signed-in person."); return run.ctx; };
const conversation = (run: AgentRun) => cleanText(run.scratch.threadId);
const contextOf = (run: AgentRun) => (run.scratch.scheduleRead ||= scheduleContext(person(run)) as never) as unknown as Promise<ScheduleContext>;
/** Errors a tool answers with, so the model can put them right. */
const answered = (work: (run: AgentRun, args: JsonObject, key?: string) => Promise<JsonObject>) => async (run: AgentRun, args: JsonObject, key?: string) => { try { return await work(run, args, key); } catch (error) { return { ok: false, error: errorMessage(error) }; } };
const mayRead = (run: AgentRun) => (asObject(run.settings.data_scope).schedule === false ? "Access to the schedule is turned off in this company's assistant settings." : true);
const mayChange = (run: AgentRun) => (mayRead(run) === true ? (run.scratch.actionsAllowed === true && run.settings.allow_actions !== false ? true : "Assistant actions are turned off in this company's assistant settings. You can look things up, but not change anything.") : mayRead(run));

/** The assignee a name means. Several: the error names them, so the model asks which. */
async function keyOf(run: AgentRun, given: string): Promise<string> {
  const wanted = given.trim().toLowerCase();
  if (["me", "myself", "i"].includes(wanted)) return `organization_user:${run.userId}`;
  const ctx = await contextOf(run), lanes = await lanesOf(run);
  if (ctx.people.has(wanted)) return ctx.people.get(wanted)!.key;
  const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim(), at = plain(given), words = at.split(" ");
  const partsMatch = (list: typeof lanes, same: (part: string, word: string) => boolean) => list.filter((entry) => { const own = plain(entry.name).split(" "); return words.every((word) => own.some((part) => same(part, word))); });
  // The name itself, then whole words of it ("Ben" is Ben Carter before it is Bennett), then beginnings.
  const search = (list: typeof lanes) => [list.filter((entry) => plain(entry.name) === at), partsMatch(list, (part, word) => part === word), partsMatch(list, (part, word) => part.startsWith(word))].find((found) => found.length) || [];
  const people = lanes.filter((lane) => lane.kind !== "equipment");
  let found = search(people);
  if (!found.length) found = search(lanes.filter((lane) => lane.kind === "equipment"));
  // Somebody the company's rules leave off the schedule is not who was meant while another is.
  if (found.length > 1) { const able = found.filter((lane) => lane.works.sales || lane.works.production); if (able.length) found = able; }
  if (found.length === 1) return found[0]!.key;
  if (found.length) throw new Error(`"${given}" could be ${found.slice(0, 8).map((entry) => entry.name).join(", ")}. Ask which one they mean.`);
  throw new Error(`Nobody called "${given}" can be scheduled. The people and crews are: ${people.filter((lane) => lane.works.sales || lane.works.production).slice(0, 60).map((entry) => entry.name).join(", ")}.`);
}
const lanesOf = async (run: AgentRun) => await ((run.scratch.scheduleLanes ||= readLanes(await contextOf(run)) as never) as unknown as ReturnType<typeof readLanes>);
const keysOf = (run: AgentRun, value: unknown) => Promise.all(asArray(value).map(cleanText).filter(Boolean).map((entry) => keyOf(run, entry)));

// ---- What the model reads ----
const clock = (value: string, timezone: string) => { const at = Date.parse(value); return Number.isFinite(at) ? `${localDate(at, timezone)} ${new Date(at).toLocaleTimeString("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit" })}` : ""; };
const itemRow = (item: ScheduleItem, timezone: string) => ({
  id: item.id, kind: item.kind, title: item.title, ...(item.project_id ? { project_id: item.project_id, project: item.project_title } : {}), ...(item.address && item.address !== item.project_title ? { address: item.address } : {}),
  when: whenText(item, timezone), start: item.all_day ? clock(item.start, timezone).slice(0, 10) : clock(item.start, timezone), who: item.assignees.map((entry) => entry.name),
  ...(item.equipment.length ? { equipment: item.equipment.map((entry) => entry.name) } : {}), ...(item.locked ? { locked: true } : {}), ...(item.finished !== null ? { finished: item.finished } : item.done ? { time_is_over: true } : {}), ...(item.repeats ? { repeats: true } : {}),
  ...(item.parent_id ? { under: item.parent_id } : {}), ...(item.depends_on.length ? { after: item.depends_on.map((link) => link.id) } : {})
});
const waitingRow = (row: WaitingRow) => ({ id: row.id, kind: row.kind, title: row.title, project_id: row.project_id, project: row.project_title, ...(row.address && row.address !== row.project_title ? { address: row.address } : {}), takes: row.days ? `${row.days} ${row.days === 1 ? "day" : "days"}` : `${row.minutes} minutes`, needs: row.needs === "date" ? "a date" : "somebody on it", ...(row.assignees.length ? { who: row.assignees.map((entry) => entry.name) } : {}), ...(row.children.length ? { with_it: row.children.map((child) => child.title) } : {}) });
/** One side of a change in words; that nobody is on it only where somebody should be. */
const sideText = (side: PlannedChange["before"], kind: string) => (side ? [side.when, side.assignees.length ? `with ${side.assignees.map((entry) => entry.name).join(", ")}` : ["job", "visit"].includes(kind) ? "nobody on it" : "", ...(side.equipment.length ? [side.equipment.join(", ")] : []), ...(side.locked ? ["locked"] : []), ...(side.finished ? ["finished"] : [])].filter(Boolean).join("; ") : "");
const notes = (list: PlanNote[]) => [...new Set(list.map((entry) => entry.message))].slice(0, 20);
const planRows = (plan: SchedulePlan) => ({
  changes: plan.changes.slice(0, 40).map((change) => ({ what: change.title, ...(change.project_title && change.project_title !== change.title ? { project: change.project_title } : {}), ...(change.because === "under" ? { because: "it belongs to what moves" } : change.because === "linked" ? { because: "it is linked to what moves" } : {}), ...(change.action === "changed" ? { from: sideText(change.before, change.kind), to: sideText(change.after, change.kind) } : change.action === "added" ? { added: sideText(change.after, change.kind) } : { removed: sideText(change.before, change.kind) }) })),
  ...(plan.changes.length > 40 ? { more_changes: plan.changes.length - 40 } : {}),
  ...(plan.days_off.length ? { days_off: plan.days_off.map((entry) => `${entry.name} ${entry.off ? "off" : "working"} ${entry.when}`) } : {}),
  ...(plan.warnings.length ? { warnings: notes(plan.warnings) } : {})
});

/** Plans the changes and leaves them for the person's answer. */
async function planFor(run: AgentRun, changes: JsonObject[], label: string, extra: JsonObject = {}): Promise<JsonObject> {
  const plan = (await invokePublishedAction(run, "schedule.changes.preview", { changes, ...(label ? { label } : {}) })).value as unknown as SchedulePlan & { plan_id: string; asked?: boolean };
  if (!plan.can_apply) return { ok: false, saved: false, problems: notes(plan.problems), ...planRows(plan), next: "Nothing was changed. Put it right with another call if you can, or say what is in the way." };
  if (plan.asked) return { ok: true, saved: false, already_asked: true, ...extra, ...planRows(plan), next: "This is exactly what you already asked them about. If this message says yes, call schedule_save now and do not ask again." };
  replyOptions(run, ["Yes, do it", "No, leave it"], "Or say what to change");
  // Somebody is off and what they had is still theirs: who covers it belongs to the same question.
  if (plan.warnings.some((entry) => entry.code === "still_on")) return { ok: true, saved: false, ...extra, ...planRows(plan), next: "They are still on work while they are off. Unless you were told to leave it, call this again now with the day off and, for each of those, who takes it over (schedule_free_time says who can) or its new day, and then ask about all of it at once." };
  // Something under or linked to it may land in the past without anyone asking for that.
  if (plan.warnings.some((entry) => entry.code === "past")) return { ok: true, saved: false, ...extra, ...planRows(plan), next: "This puts something in the past. Unless they named that date themselves, work it out again later (at least so much later that nothing is in the past) before you ask them." };
  return { ok: true, saved: false, ...extra, ...planRows(plan), next: `Nothing is saved yet. Say in a sentence or two what will change (what moves with it included) and ask once whether to do it. ${plan.warnings.length ? "Name the warning and still ask about exactly this (\"Save it anyway?\"): they may want it so. Another time or person you know of is a suggested reply, never a second question or a choice in the question. " : ""}When they say yes, call schedule_save.` };
}

// ---- The tools ----
const changeProperties = {
  id: { ...text, description: "The item's id from get_schedule, or the id of a row from schedule_waiting." },
  project_id: { ...text, description: "With `create`: the project it is for. Alone with `start`: places that project's waiting work." },
  start: { ...text, description: "YYYY-MM-DDTHH:MM in the company's time, or YYYY-MM-DD for whole days (a timed visit given only a day keeps its time)." },
  end: { ...text, description: "Only when its length changes: the last day, or the time it ends." }, minutes: { type: "number", description: "Its new length; 1440 per day." },
  by_days: { type: "number", description: "Move by whole days: 1 later, -1 earlier." },
  add: { ...names, description: "Joins whoever is on it already (\"put Sam on it too\", or when nobody is on it)." }, remove: names, assignees: { ...names, description: "Who has it from now on, instead of whoever has it now: \"give it to Ben\", \"hand it to the red crew\", \"swap them\"." },
  unschedule: { type: "boolean", enum: [true], description: "Back to waiting: no date." },
  after: { type: "array", items: text, description: "Ids of items of the same project it starts after." }, not_after: { type: "array", items: text, description: "Ids it no longer waits on." },
  finished: { type: "boolean", description: "Somebody says the work is done (\"mark it finished\"), or with false that it is not after all. Its time being over does not make it finished." },
  locked: { type: "boolean", description: "Lock or unlock it. A locked item moves only with false." }, leave_linked: { type: "boolean", description: "Linked items stay where they are." },
  create: { type: "object", properties: { title: text, notes: text }, required: ["title"], additionalProperties: false, description: "Add something new: work on a project_id, or without one an event of the company (a meeting)." },
  delete: { type: "boolean", enum: [true] },
  day_off: { type: "object", properties: { who: text, from: text, until: { ...text, description: "The last day, included." }, off: { type: "boolean", description: "false: they work after all." }, reason: text }, required: ["who", "from"], additionalProperties: false }
};
async function readChange(run: AgentRun, value: unknown): Promise<JsonObject> {
  const given = asObject(value), change: JsonObject = {};
  for (const field of ["id", "project_id", "start", "end"]) if (cleanText(given[field])) change[field] = cleanText(given[field]).replace(" ", "T");
  for (const field of ["minutes", "by_days"]) if (Number(given[field])) change[field] = Math.round(Number(given[field]));
  for (const field of ["add", "remove"]) if (asArray(given[field]).length) change[field] = await keysOf(run, given[field]);
  if (Array.isArray(given.assignees)) change.assignees = await keysOf(run, given.assignees);
  for (const field of ["unschedule", "delete", "leave_linked"]) if (given[field] === true) change[field] = true;
  for (const field of ["locked", "finished"]) if (typeof given[field] === "boolean") change[field] = given[field];
  if (asArray(given.after).length) change.after = asArray(given.after).map((entry) => ({ id: cleanText(entry) }));
  if (asArray(given.not_after).length) change.not_after = asArray(given.not_after).map(cleanText);
  if (cleanText(asObject(given.create).title)) change.create = { title: cleanText(asObject(given.create).title), ...(cleanText(asObject(given.create).notes) ? { notes: cleanText(asObject(given.create).notes) } : {}) };
  const off = asObject(given.day_off);
  if (cleanText(off.who)) change.day_off = { assignee: await keyOf(run, cleanText(off.who)), from: cleanText(off.from), ...(cleanText(off.until) ? { until: cleanText(off.until) } : {}), ...(off.off === false ? { off: false } : {}), ...(cleanText(off.reason) ? { reason: cleanText(off.reason) } : {}) };
  return change;
}

export const scheduleTools: AgentTool[] = [
  {
    name: "get_schedule",
    permission: "view_schedule",
    description: "What is on the schedule, dates inclusive in the company's time: jobs, visits, deliveries and other events with when they are and who is on them. Leave the dates out with text or project_id to look through the past two weeks and the coming year (\"the Brandt visit\"). totals counts everything found, also when the list is cut: use it to say how many.",
    parameters: { type: "object", properties: { from: { ...text, description: "YYYY-MM-DD" }, through: { ...text, description: "YYYY-MM-DD" }, text: { ...text, description: "Words in the title, customer, address or name." }, who: { ...names, description: "Only what these people or crews are on (a person also has what their crew is on), by name, or \"me\". \"nobody\" finds what has no one on it." }, kinds: { type: "array", items: { type: "string", enum: [...ITEM_KINDS] }, description: "Leave out for \"our jobs\" or \"the work\": what a person calls a job is booked as a job or as a visit, so job alone misses most of it, and a wrong \"nothing is booked\" follows. Only for one kind they mean by itself, such as deliveries. The same in instructions you write for an agent." }, project_id: text }, required: [], additionalProperties: false },
    gate: mayRead,
    execute: answered(async (run, args) => {
      const ctx = await contextOf(run), today = localDate(Date.now(), ctx.timezone), wide = !!cleanText(args.text) || !!cleanText(args.project_id);
      const from = day(args.from) || (wide ? addDays(today, -14) : today), through = day(args.through) || (wide ? addDays(from, 379) : addDays(from, 6));
      if (through < from) throw new Error("Use real dates as YYYY-MM-DD, the first one first.");
      const who = await Promise.all(asArray(args.who).map(cleanText).filter(Boolean).map((entry) => (entry.toLowerCase() === "nobody" ? "nobody" : keyOf(run, entry))));
      const read = await readPublishedExport(run, "schedule.items", { ...(cleanText(args.project_id) ? { project_id: cleanText(args.project_id) } : { from, until: through }), ...(cleanText(args.text) ? { text: cleanText(args.text) } : {}), ...(who.length ? { who } : {}), ...(asArray(args.kinds).length ? { kinds: asArray(args.kinds) } : {}), limit: 100 });
      const items = asArray(read.items) as unknown as ScheduleItem[], totals = asObject(read.totals), total = Number(totals.items) || 0;
      return { from, through, timezone: ctx.timezone, events: items.map((item) => itemRow(item, ctx.timezone)), total, totals: { by_kind: totals.by_kind, by_day: totals.by_day, by_person: asArray(totals.by_assignee).slice(0, 40).map((row) => ({ name: asObject(row).name, items: asObject(row).items })), nobody_on: totals.nobody, double_booked: totals.double_booked }, ...(total > items.length ? { truncated: true } : {}) } as unknown as JsonObject;
    })
  },
  {
    name: "schedule_check",
    permission: "view_schedule",
    description: "What needs a look on the schedule (left out: the coming week): who is on two things at once, visits and work with nobody on them, people booked while off, crews short of people, and what waits for a date. Call it first for \"what's wrong\", \"any problems\", \"how does the week look\".",
    parameters: { type: "object", properties: { from: text, through: text, who: names }, required: [], additionalProperties: false },
    gate: mayRead,
    execute: answered(async (run, args) => {
      const who = await keysOf(run, args.who), read = await readPublishedExport(run, "schedule.attention", { ...(day(args.from) ? { from: day(args.from) } : {}), ...(day(args.through) ? { until: day(args.through) } : {}), ...(who.length ? { who } : {}) }), timezone = cleanText(read.timezone);
      const brief = (value: unknown) => { const item = asObject(value) as unknown as ScheduleItem & { assignees: string[] }; return { id: item.id, title: item.title, ...(item.project_title && item.project_title !== item.title ? { project: item.project_title } : {}), when: whenText({ ...item, all_day: item.all_day === true }, timezone), ...(item.assignees ? { who: item.assignees } : {}) }; };
      return {
        from: clock(cleanText(read.from), timezone).slice(0, 10), counts: read.counts,
        double_booked: asArray(read.double_booked).slice(0, 20).map((row) => ({ name: asObject(row).name, on: brief(asObject(row).item), and: brief(asObject(row).other) })),
        nobody_on: asArray(read.nobody).slice(0, 20).map(brief), off: asArray(read.off).slice(0, 20).map((row) => ({ on: brief(asObject(row).item), problem: asObject(row).message })), short: asArray(read.staffing).slice(0, 20).map((row) => ({ on: brief(asObject(row).item), problem: asObject(row).message })),
        waiting: (asArray(read.waiting) as unknown as WaitingRow[]).slice(0, 20).map(waitingRow)
      } as unknown as JsonObject;
    })
  },
  {
    name: "schedule_waiting",
    permission: "view_schedule",
    description: "What waits to be scheduled: sold jobs, work and deliveries without a date, and visits with no date or nobody on them. Put one on the schedule with schedule_change, using its id.",
    parameters: { type: "object", properties: { text }, required: [], additionalProperties: false },
    gate: mayRead,
    execute: answered(async (run, args) => { const read = await readPublishedExport(run, "schedule.waiting", { ...(cleanText(args.text) ? { text: cleanText(args.text) } : {}), limit: 60 }); return { rows: (asArray(read.rows) as unknown as WaitingRow[]).map(waitingRow), total: read.total, need_a_date: read.need_date, need_somebody: read.need_person } as unknown as JsonObject; })
  },
  {
    name: "schedule_free_time",
    permission: "view_schedule",
    description: "Who is free and when, inside their working hours: openings of at least that many minutes, or for whole days the dates a job of that length can start. The least booked come first.",
    parameters: { type: "object", properties: { from: text, through: text, minutes: { type: "number", description: "How long it takes (60 if not said)." }, days: { type: "number", description: "For whole days instead of minutes." }, who: names, for: { type: "string", enum: ["sales", "production"], description: "Only who can take sales visits, or production work." }, kind: { type: "string", enum: ["person", "group", "company", "equipment"], description: "group: crews and teams." }, moving_id: { ...text, description: "The item being moved, so that it does not stand in its own way." } }, required: ["from"], additionalProperties: false },
    gate: mayRead,
    execute: answered(async (run, args) => {
      // Whole days are counted from tomorrow: today has begun.
      const ctx = await contextOf(run), tomorrow = addDays(localDate(Date.now(), ctx.timezone), 1), whole = Number(args.days) > 0, from = whole && day(args.from) < tomorrow ? tomorrow : day(args.from), minutes = whole ? Math.max(1, Math.round(Number(args.days))) * 1440 : Math.max(5, Math.round(Number(args.minutes) || 60)), who = await keysOf(run, args.who);
      const read = await readPublishedExport(run, "schedule.free_time", { from, until: [[day(args.through) || (whole ? addDays(from, 27) : from), from].sort()[1]!, addDays(from, 92)].sort()[0]!, minutes, ...(who.length ? { who } : {}), ...(cleanText(args.for) ? { works: cleanText(args.for) } : {}), ...(cleanText(args.kind) ? { kind: cleanText(args.kind) } : {}), ...(cleanText(args.moving_id) ? { ignore_event_id: cleanText(args.moving_id) } : {}) });
      const timezone = cleanText(read.timezone), rows = asArray(read.rows).map(asObject);
      return { ...(whole ? { days: minutes / 1440 } : { minutes }), free: rows.slice(0, 40).map((row) => ({ name: row.name, kind: row.kind, ...(whole ? { can_start_on: asArray(row.starts_on).slice(0, 31) } : { openings: asArray(row.free).slice(0, 14).map((gap) => { const at = asObject(gap); return `${whenText({ start: cleanText(at.from), end: cleanText(at.until), all_day: false }, timezone)}`; }) }) })), how_many_free: read.free_count, ...(read.assumed_hours ? { note: "Anyone without working hours of their own is counted from 8:00 AM to 5:00 PM." } : {}) } as unknown as JsonObject;
    })
  },
  {
    name: "schedule_change",
    permission: SCHEDULE_MANAGE,
    description: "Work out a change to the schedule and show what it does, saving nothing: move or resize something, put people, crews or equipment on it or take them off, place a waiting job, put something back to waiting, link it after other work, lock it, add or remove something, or mark a day off. Put everything they asked for in one call: it is saved, and undone, as one. What belongs to an item and what is linked to it moves along and is listed. Then ask once and save with schedule_save.",
    parameters: { type: "object", properties: { changes: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", properties: changeProperties, additionalProperties: false } }, label: { ...text, description: "What this is in a few words, for its undo (\"Move Brandt to Friday\")." } }, required: ["changes"], additionalProperties: false },
    gate: mayChange,
    execute: answered(async (run, args) => planFor(run, await Promise.all(asArray(args.changes).map((change) => readChange(run, change))), cleanText(args.label)))
  },
  {
    name: "schedule_plan_route",
    permission: SCHEDULE_MANAGE,
    description: "Work out who should take which of a day's visits so there is less driving, saving nothing. It changes who goes, never when. Then ask once and save with schedule_save.",
    parameters: { type: "object", properties: { date: text, who: names }, required: ["date"], additionalProperties: false },
    gate: mayChange,
    execute: answered(async (run, args) => {
      const who = await keysOf(run, args.who), route = asObject((await invokePublishedAction(run, "schedule.route.preview", { date: day(args.date), ...(who.length ? { assignees: who } : {}) })).value);
      const about = { driving_minutes: route.drive_minutes, left_out: asArray(route.left_out).map((row) => ({ what: asObject(row).project_title, reason: asObject(row).reason })) } as unknown as JsonObject;
      if (!asArray(route.apply).length) return { ok: true, saved: false, status: route.status, ...about, next: "Nothing to change: say so, and why (no_change: the visits are already in the best hands; no_visits: none that day; no_travel_times: driving times could not be worked out)." };
      const now = asObject((await readPublishedExport(run, "schedule.items", { from: day(args.date), until: day(args.date), kinds: ["visit"], limit: 1 })).totals), planned = await planFor(run, asArray(route.apply).map(asObject), `Plan route for ${day(args.date)}`, about);
      // What the plan is good for besides driving, or more minutes read as a worse plan.
      const good = { had_nobody: Number(now.nobody) || 0, double_booked_now: Number(now.double_booked) || 0 };
      return good.had_nobody || good.double_booked_now ? { ...planned, before_this_plan: good, about_the_minutes: "Visits that had nobody or clashed are covered by this plan; say that first. More driving is the price of it, not a fault." } : planned;
    })
  },
  {
    name: "schedule_save",
    permission: SCHEDULE_MANAGE,
    description: "Save the change this conversation last worked out, after the person said yes to it in their message. It takes nothing: exactly what they were shown is saved. Refused when the schedule changed in between; then work it out again.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    gate: mayChange,
    execute: answered(async (run, _args, key) => {
      const last = await latestScheduleChange(person(run), conversation(run));
      if (last?.state !== "plan") return { ok: false, error: last?.state === "applied" ? "It is already saved." : "There is no change waiting for their answer. Work it out with schedule_change first." };
      const saved = asObject((await invokePublishedAction(run, "schedule.changes.apply", { plan_id: last.id }, key || `schedule_save:${last.id}`)).value);
      run.changeLog.push(`${cleanText(saved.label)}.`);
      offerUndo(run, cleanText(saved.change_id), false);
      return { ok: true, saved: true, ...planRows(saved as unknown as SchedulePlan), undo: "They can take it back from the page, or by saying undo." } as unknown as JsonObject;
    })
  },
  {
    name: "schedule_undo",
    permission: SCHEDULE_MANAGE,
    description: "Take back the schedule change this conversation last saved. No need to ask first. redo: put it in place again.",
    parameters: { type: "object", properties: { redo: { type: "boolean" } }, required: [], additionalProperties: false },
    gate: mayChange,
    execute: answered(async (run, args, key) => {
      const last = await latestScheduleChange(person(run), conversation(run));
      if (!last || last.state === "plan") return { ok: false, error: "This conversation has not changed the schedule." };
      return takeBack(run, last.id, args.redo === true, key);
    })
  }
];

/** What the turn changed, for the Undo under its reply and the next turn. */
const SCHEDULE_TURN_RENDER = "schedule_change";
function offerUndo(run: AgentRun, changeId: string, undone: boolean) {
  run.renders.push({ type: SCHEDULE_TURN_RENDER, change_id: changeId, undone });
  run.scratch.extraReplies = [...(Array.isArray(run.scratch.extraReplies) ? run.scratch.extraReplies : []), undone ? REDO : UNDO] as never;
  replyOptions(run, [], "");
}
async function takeBack(run: AgentRun, changeId: string, redo: boolean, key?: string): Promise<JsonObject> {
  const done = asObject((await invokePublishedAction(run, "schedule.changes.undo", { change_id: changeId, ...(redo ? { redo: true } : {}) }, key || `schedule_undo:${changeId}:${redo}:${Date.now()}`)).value);
  run.changeLog.push(redo ? `${cleanText(done.label)}, again.` : `Took back: ${cleanText(done.label)}.`);
  offerUndo(run, changeId, !redo);
  return { ok: true, [redo ? "done_again" : "taken_back"]: done.label };
}
/** A tap on Undo or Redo under a reply that changed the schedule needs no model. */
export async function scheduleUndoPresetReply(run: AgentRun, message: string, previous: JsonObject | null): Promise<{ content: string } | null> {
  const said = cleanText(message).replace(/[.!]+$/, "").toLowerCase();
  if (![UNDO.toLowerCase(), REDO.toLowerCase(), "undo that"].includes(said) || !previous || cleanText(previous.role) !== "assistant") return null;
  const render = asArray(asObject(previous.data).renders).map(asObject).find((entry) => entry.type === SCHEDULE_TURN_RENDER && cleanText(entry.change_id));
  if (!render || (render.undone === true) !== (said === REDO.toLowerCase()) || mayChange({ ...run, scratch: { ...run.scratch, actionsAllowed: true } }) !== true) return null;
  try {
    const result = await takeBack(run, cleanText(render.change_id), render.undone === true);
    return { content: render.undone === true ? `Done: ${cleanText(result.done_again)}, again.` : `Done: ${cleanText(result.taken_back)} is taken back.` };
  } catch (error) { return { content: errorMessage(error) }; }
}

/** What waits for this conversation's answer, told to the model at the start of a turn. */
export async function scheduleConversationContext(run: AgentRun): Promise<string> {
  if (!run.ctx) return "";
  const last = await latestScheduleChange(run.ctx, conversation(run)).catch(() => null);
  if (last?.state === "plan") return `### Waiting for their answer\nYou worked out this schedule change and asked about it: "${last.label}". It is not saved. If this message says yes, call schedule_save now. If it changes something, call schedule_change again with all of it. If it says no, leave it.`;
  return last?.state === "applied" ? `### Last schedule change in this conversation\n"${last.label}" is saved. "Undo that" means schedule_undo.` : "";
}

export const scheduleInstructions = `## The schedule
You can do on the schedule what the person can do there by hand. Names work everywhere a tool asks who; ids of items come from get_schedule and schedule_waiting. Everything is in the company's time.
- Look things up yourself. "Move the Brandt visit to tomorrow at 2 and give it to Ben" is get_schedule {text: "Brandt"}, then schedule_change with the day, the time and the people in one change. Ask only when two things really fit (two Brandt visits, two Bens), and name them.
- One question. Call schedule_change before you ask, for everything, also to cancel or delete: a yes can only save what it worked out. It shows what will change and saves nothing: say it back in a sentence or two with what moves along and any warning (double booked, off, nobody on it), and ask once, as a question that yes answers ("Shall I save it?", never "this or that?"). On their yes ("yes", "ok", "go ahead", "do it"), call schedule_save straight away, without looking anything up or working it out again. Never save, or say it is done, before that; never ask a second time.
- When it warns that someone is double booked or off, say who and with what and ask "Save it anyway?". A way out you know of (somebody free, a free hour) goes in the suggested replies.
- "Fix it", "sort it out": you choose. Move the one that is easier to move (shorter, later, nothing linked to it) to its first free days, or give it to somebody free, work that out with schedule_change and ask whether to save it. The other way is a suggested reply. Do not ask which of the two they want moved.
- "Slide everything the Blue crew has by a day" is everything of theirs from that day on, two weeks at least, in one schedule_change with by_days on each: moving only the first lands it on the next.
- Somebody is sick or takes a day off: one schedule_change with day_off and, when they have something then, who takes each of those over (schedule_free_time finds who can). Not platform_invoke: it is saved without asking and undone by nothing.
- "Mark it finished", "that job is done", "it is not done after all": schedule_change with finished, for each piece of work of that job (kind job; the pieces under it, too). time_is_over only says that its time has passed: nobody has said it is finished, so never answer that it already is. Only finished: true means that.
- "Who can take it", "when is Ana free", "first day the Red crew has three days": schedule_free_time. "What's wrong tomorrow", "what still needs scheduling": schedule_check, schedule_waiting.
- A new appointment with a customer is booked in its own window (Appointment booking below), because the type, the customer and their confirmation belong to it. Use schedule_change's create for work on a project and for the company's own events.
- Show it when a picture says it better, a day, a week, who is on what: the widget schedule.view (platform_show_widget, organization target, config {layout: "team" | "timeline" | "calendar", range, date, who}; date is the first day it is about, or it opens on today); schedule.today is one person's next visits and schedule.waiting what waits. Team is a row per person or crew, Timeline a row per job. They can drag and open there, and it follows what you change by itself. A question with a one-line answer needs no widget.
- To take them to it in the app: platform_navigate, app scheduling, place {scheduleView, date} (team for who is on what, jobs for how the jobs run, day or week for the calendar).`;
