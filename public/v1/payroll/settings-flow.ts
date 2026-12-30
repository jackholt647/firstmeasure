// Payroll settings with the assistant beside them (docs/architecture/payroll-app.md, "Settings"): the flow
// `payroll_settings` (config library `flow_template/payroll_settings`), each person's own conversation.
//
// What it opens with is said from the company's own payroll: what is missing first, else where things stand. The
// assistant changes settings where they are: `payroll_settings_fill` opens a place, a plan, a pay schedule or someone's
// pay on the page and fills it in, unsaved, so the person sees what it does to everyone before it is saved. The page's
// Save, or the published save once the person says yes, is what saves it; this file writes nothing.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";
import { parseAgenticSubject, registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../flows/agentic.js";
import { ASSIGNEE_TYPES } from "../labor/assignees.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import type { payOverview } from "./pay-overview.js";
import { payOverviewFor } from "./pay-rule-publication.js";
import {
  listPayPlans, listPayRules, listPaySplitRules, PAY_DEFAULT_SUBJECTS, PAY_SCHEDULE_EARNING_KINDS, payRuleDefinitionSchema, paySplitDefinitionSchema, versionOn,
  type PayRule
} from "./pay-rules.js";
import { payrollRecurrenceSchema } from "./schemas.js";
import { listPayrollSchedules } from "./storage.js";

export const PAYROLL_SETTINGS_FLOW_ID = "payroll_settings";
/** The render the settings page applies: `{ type, place?, open?, id?, values?, note? }`. */
export const PAYROLL_SETTINGS_RENDER = "payroll_settings_draft";
const PLACES = ["who", "plans", "days", "hours"] as const;
const OPENS = ["schedule", "plan", "rule", "split", "pay"] as const;
const PLACE_OF: Record<(typeof OPENS)[number], (typeof PLACES)[number]> = { schedule: "days", plan: "plans", rule: "plans", split: "plans", pay: "who" };
const MANAGE = "manage_payroll|manage_company_settings";
const may = (ctx: PlatformAuthContext) => hasPermission(ctx, MANAGE);

// ---- What it opens with ----------------------------------------------------------------------------------------

type Overview = Awaited<ReturnType<typeof payOverview>>;
const list = (names: string[]) => names.length < 2 ? names[0] || "" : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const dayWords = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
const first = (name: string) => name.trim().split(/\s+/)[0] || name;
const lower = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

/** The first line and its suggestions, from where the company's payroll stands. Nothing is guessed: each says what the overview says. */
export function settingsOpening(overview: Overview) {
  const composer_placeholder = "Ask, or say what to change…", { people, schedules, counts } = overview;
  const line = (content: string, suggested_replies: string[]) => ({ content, suggested_replies: suggested_replies.slice(0, 4), composer_placeholder });
  if (!counts.paid) return line("Nobody is paid through payroll yet. Tell me how you pay people and I'll set it up with you.", ["Hourly, paid every Friday", "Salaries, twice a month", "A commission when a job sells"]);
  if (!schedules.length) return line(`${counts.paid === 1 ? "One person has" : `${counts.paid} people have`} pay set up, but there is no pay day yet. When do you pay?`, ["Every Friday", "Every two weeks", "The 15th and the last day"]);
  const amounts = people.filter((row) => row.gaps.some((gap) => gap.kind === "amount")), unscheduled = people.filter((row) => row.gaps.some((gap) => gap.kind === "schedule"));
  const usual = [...schedules].sort((a, b) => b.payees.length - a.payees.length)[0]!;
  if (amounts.length) {
    const names = amounts.map((row) => row.payee.name), what = lower(amounts[0]!.gaps.find((gap) => gap.kind === "amount")!.what || "rate");
    return line(`${names.length > 3 ? `${names.length} people have` : `${list(names)} ${names.length > 1 ? "have" : "has"}`} no ${what} set, so that pay can't be worked out.`, [...amounts.slice(0, 2).map((row) => `Set ${first(row.payee.name)}'s ${what}`), ...(unscheduled.length ? ["Who has no pay day?"] : []), "Who is paid what?"]);
  }
  if (unscheduled.length) {
    const names = unscheduled.map((row) => row.payee.name);
    return line(`${names.length > 3 ? `${names.length} people have` : `${list(names)} ${names.length > 1 ? "have" : "has"}`} pay set up but no pay day.`, [`Put ${names.length === 1 ? first(names[0]!) : "them"} on ${usual.name}`, "Who is paid when?", "Who is paid what?"]);
  }
  const next = [...schedules].filter((schedule) => schedule.next_pay_date && schedule.payees.length).sort((a, b) => a.next_pay_date.localeCompare(b.next_pay_date))[0];
  return line(`${counts.paid === 1 ? "One person is" : `${counts.paid} people are`} paid through payroll, each with a rate and a pay day.${next ? ` Next pay day: ${dayWords(next.next_pay_date)}, ${next.name}.` : ""} What would you like to change?`, ["Give someone a raise", "Add a pay plan", "Change a pay day", "Who is paid what?"]);
}
const openingFor = async (ctx: PlatformAuthContext) => settingsOpening(await payOverviewFor({ organizationId: ctx.orgId, auth: ctx }));
registerAgenticOpening(PAYROLL_SETTINGS_FLOW_ID, async (ctx, _subject, lines) => (may(ctx) ? [await openingFor(ctx)] : lines));
// Opened again, it says where things stand now: a question left open last time is still in the conversation above.
registerAgenticDone(PAYROLL_SETTINGS_FLOW_ID, async () => true);
registerAgenticReopen(PAYROLL_SETTINGS_FLOW_ID, async (ctx) => (may(ctx) ? openingFor(ctx) : null));

// ---- What it knows on every turn ---------------------------------------------------------------------------------

/** The company's pay in a few lines, so the first answer needs no lookup; the full figures are payroll.payOverview.read's. */
export function settingsFacts(overview: Overview) {
  const { people, groups, defaults, schedules, plans, counts } = overview, name = new Map(people.map((row) => [`${row.payee.type}:${row.payee.id}`, row.payee.name]));
  const gap = (row: Overview["people"][number]) => row.gaps.map((entry) => entry.kind === "amount" ? `no ${lower(entry.what || "amount")}` : entry.kind === "schedule" ? "no pay schedule" : `${entry.count} not worked out (${cleanText(entry.reason).slice(0, 120)})`).join(", ");
  const gaps = people.filter((row) => row.gaps.length);
  // Amounts as stored, as payroll_settings_fill takes them.
  const pay = (lines: { rule_id: string; params: JsonObject; own?: boolean }[]) => lines.map((line) => `${line.rule_id} ${JSON.stringify(line.params)}${line.own ? " their own" : ""}`).join(" + ") || "nothing";
  const paid = people.filter((row) => row.pay.length).sort((a, b) => b.earned_cents - a.earned_cents), shown = paid.slice(0, 40);
  return [
    `Today is ${overview.as_of}. ${counts.paid} are paid through payroll, ${counts.not_paid} are not.`,
    `Pay schedules: ${schedules.map((schedule) => `${schedule.name} (id ${schedule.id}, next ${schedule.next_pay_date || "none"}, pays ${schedule.payees.length})`).join("; ") || "none"}.`,
    `Pay plans: ${plans.map((plan) => `${plan.name} (id ${plan.id}, pays ${plan.payees.slice(0, 6).map((key) => name.get(key) || key).join(", ") || "nobody"}${plan.payees.length > 6 ? ` and ${plan.payees.length - 6} more` : ""})`).join("; ") || "none"}.`,
    `Paid the same by role or type: ${defaults.map((entry) => { const id = `${entry.subject.type}:${entry.subject.id}`, reaches = groups.find((group) => group.id === id)?.payees.length; return `${entry.subject.name} (${id}${reaches ? `, ${reaches} people` : ""}): ${pay(entry.pay)}`; }).join("; ") || "nothing"}.`,
    `Who earned what since ${overview.earned_from}, most first (cents, ${overview.currency}): ${shown.map((row) => `${row.payee.name} (${row.payee.type}:${row.payee.id}${row.group ? `, ${row.group.name}` : ""}) ${row.earned_cents}, paid ${pay(row.pay)}, on ${row.schedule?.name || "no schedule"}`).join("; ") || "nobody"}${paid.length > shown.length ? `; and ${paid.length - shown.length} more (payroll.payOverview.read)` : ""}.`,
    `Missing: ${gaps.slice(0, 12).map((row) => `${row.payee.name} (${row.payee.type}:${row.payee.id}): ${gap(row)}`).join("; ") || "nothing"}${gaps.length > 12 ? `; and ${gaps.length - 12} more` : ""}.`
  ].join("\n");
}
/** The pay rules a plan or a person can use, with the numbers each takes. */
export function ruleFacts(rules: PayRule[], today: string) {
  return `Pay rules, for a plan or a person: ${rules.filter((rule) => rule.status === "active").slice(0, 40).map((rule) => {
    const definition = (versionOn(rule.versions, today) || rule.versions.at(-1))?.definition, numbers = Object.entries(definition?.parameters || {}).map(([key, declared]) => `${key}${declared.default === undefined ? "" : ` usually ${declared.default}`}`);
    return `${rule.name} (id ${rule.id}, ${definition?.kind || "pay"}${numbers.length ? `; takes ${numbers.join(", ")}` : ""})`;
  }).join("; ") || "none"}.`;
}
registerAgenticContext(PAYROLL_SETTINGS_FLOW_ID, async (ctx) => {
  if (!may(ctx)) return "This person may not change payroll settings. Answer what you can and say who could change them (someone who manages payroll).";
  const [overview, rules] = await Promise.all([payOverviewFor({ organizationId: ctx.orgId, auth: ctx }), listPayRules(ctx.orgId)]);
  return `${settingsFacts(overview)}
${ruleFacts(rules, overview.as_of)}
Answer questions about who is paid what from the above; say amounts as money, over the last 30 days unless they name a period.
The settings beside this chat are yours to work: payroll_settings_fill opens any place, plan, pay rule, split, pay schedule or someone's pay there and fills it in, unsaved. Use it whenever the person asks to see, add or change one of these, rather than describing where to click. Filled in, the page itself shows what the change does to everyone's pay, so say what you filled in, in a line, and that they can press Save or tell you to save it. When they tell you to save, use the published save (payroll.payDefault.save, payroll.paySetup.save, payroll.payPlan.save, payroll.payRule.save, payroll.paySplitRule.save, payroll.schedule.create or payroll.schedule.update) with the same values, keeping everything else that was stored; the page closes what you saved. Switches (pay run approval, kinds of pay, payroll.timeRules.save) have nothing to preview: change them at once when asked plainly.`;
});

// ---- The page's own editors, filled in by the assistant ------------------------------------------------------------

const inFlow = (run: AgentRun) => parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId === PAYROLL_SETTINGS_FLOW_ID;
/** The page is open on a version that can be filled in (settings/payroll.js says so in its context). */
const pageFills = (run: AgentRun) => asObject(asObject(run.input).ui_context).settings_fill === true;
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));

/** What the assistant wants on the page, checked against what exists: every problem is said, and nothing with one is shown. */
export async function normalizeSettingsFill(orgId: string, args: JsonObject) {
  const errors: string[] = [], open = cleanText(args.open), id = cleanText(args.id), given = asObject(args.values), values: JsonObject = {};
  const place = cleanText(args.place) || PLACE_OF[open as (typeof OPENS)[number]] || "";
  if (place && !(PLACES as readonly string[]).includes(place)) errors.push(`place must be one of ${PLACES.join(", ")}.`);
  if (open && !(OPENS as readonly string[]).includes(open)) errors.push(`open must be one of ${OPENS.join(", ")}.`);
  if (!place && !open) errors.push("Say which place to show, or what to open.");
  if (errors.length || !open) return { fill: { ...(place ? { place } : {}) }, errors };
  const today = new Date().toISOString().slice(0, 10), from = cleanText(given.effective_from);
  if (from) { if (isDay(from)) values.effective_from = from; else errors.push("effective_from is a day, YYYY-MM-DD."); }
  for (const key of ["name", "description"]) if (cleanText(given[key])) values[key] = cleanText(given[key]).slice(0, key === "name" ? 200 : 2000);
  const [rules, schedules] = await Promise.all([listPayRules(orgId), listPayrollSchedules(orgId)]);
  const one = (value: unknown) => [asObject(value), rules.find((rule) => rule.id === cleanText(asObject(value).rule_id))] as const;
  /** Amounts by the names the rule gives them, each of the type it takes. */
  const checked = (rule: PayRule, params: unknown) => {
    const declared = versionOn(rule.versions, from || today)?.definition.parameters || rule.versions.at(-1)?.definition.parameters || {}, out: JsonObject = {};
    for (const [key, value] of Object.entries(asObject(params))) {
      const type = declared[key]?.type || typeof declared[key]?.default;
      if (!declared[key]) errors.push(`${rule.name} has no "${key}"; it takes ${Object.keys(declared).join(", ") || "nothing"}.`);
      else if (["cents", "basis_points"].includes(type) && !(typeof value === "number" && Number.isInteger(value) && value >= 0)) errors.push(`${rule.name}: ${key} is a whole number of ${type === "cents" ? "cents (2850 is $28.50)" : "basis points (150 is 1.5%)"}.`);
      else if (type === "number" && typeof value !== "number") errors.push(`${rule.name}: ${key} is a number.`);
      else if (type === "boolean" && typeof value !== "boolean") errors.push(`${rule.name}: ${key} is true or false.`);
      else out[key] = value;
    }
    return out;
  };
  const scheduleOf = (value: unknown) => { const found = schedules.find((schedule) => schedule.id === cleanText(value)); if (!found) errors.push(`No pay schedule has the id "${cleanText(value)}". They are ${schedules.map((schedule) => `${schedule.name} (${schedule.id})`).join(", ") || "none yet"}.`); return found?.id || ""; };

  if (open === "schedule") {
    if (id && !schedules.some((schedule) => schedule.id === id)) scheduleOf(id);
    if (given.recurrence !== undefined) { const parsed = payrollRecurrenceSchema.safeParse(given.recurrence); if (parsed.success) values.recurrence = parsed.data; else errors.push(...parsed.error.issues.map((issue) => `recurrence ${issue.path.join(".")}: ${issue.message}`)); }
    else if (!id) errors.push("A new schedule needs a recurrence.");
    if (given.timing_basis !== undefined) { if (["worked", "completed"].includes(cleanText(given.timing_basis))) values.timing_basis = cleanText(given.timing_basis); else errors.push("timing_basis is worked or completed."); }
    for (const [key, max] of [["delay_periods", 26], ["delay_days", 365], ["clawback_cap_percent", 100]] as const) if (given[key] !== undefined) { const value = Number(given[key]); if (Number.isFinite(value) && value >= 0 && value <= max) values[key] = value; else errors.push(`${key} is between 0 and ${max}.`); }
  } else if (open === "plan") {
    if (id && !(await listPayPlans(orgId)).some((plan) => plan.id === id)) errors.push(`No pay plan has the id "${id}".`);
    if (given.rules !== undefined || !id) values.rules = (Array.isArray(given.rules) ? given.rules : []).flatMap((value) => {
      const [ref, rule] = one(value);
      if (!rule) { errors.push(`No pay rule has the id "${cleanText(ref.rule_id)}". They are ${rules.filter((entry) => entry.status === "active").map((entry) => `${entry.name} (${entry.id})`).join(", ")}.`); return []; }
      return [{ rule_id: rule.id, params: checked(rule, ref.params) }];
    });
    if (!id && Object.keys(given).length && Array.isArray(values.rules) && !values.rules.length && !errors.length) errors.push(`A new plan is filled in with the rules it pays by, each with its amounts. They are ${rules.filter((entry) => entry.status === "active").map((entry) => `${entry.name} (${entry.id})`).join(", ") || "none yet: open a new rule first"}. When none does what was asked, open a new rule instead.`);
  } else if (open === "rule" || open === "split") {
    const stored = open === "rule" ? rules.find((rule) => rule.id === id) : (await listPaySplitRules(orgId)).find((rule) => rule.id === id);
    if (id && !stored) errors.push(`No ${open === "rule" ? "pay rule" : "split"} has the id "${id}".`);
    if (given.definition !== undefined) {
      const parsed = (open === "rule" ? payRuleDefinitionSchema : paySplitDefinitionSchema).safeParse(given.definition);
      if (parsed.success) values.definition = parsed.data; else errors.push(...parsed.error.issues.map((issue) => `definition ${issue.path.join(".")}: ${issue.message}`));
    } else if (!id) errors.push(`A new ${open} needs a definition: read ${open === "rule" ? "pay_rules and pay_rule_sources" : "pay_split_rules"} first.`);
    if (given.params !== undefined && stored) values.params = checked(stored as unknown as PayRule, given.params);
  } else {
    const [type, ...rest] = id.split(":"), key = rest.join(":");
    if (!key || !([...ASSIGNEE_TYPES, ...PAY_DEFAULT_SUBJECTS] as readonly string[]).includes(type!)) errors.push("id names whose pay: organization_user:<id>, resource_group:<id>, organization_connection:<id>, role:<id>, group_type:<id> or company_type:<id>.");
    if (given.rules !== undefined) values.rules = (Array.isArray(given.rules) ? given.rules : []).flatMap((value) => {
      const [ref, rule] = one(value);
      if (!rule) { errors.push(`No pay rule has the id "${cleanText(ref.rule_id)}".`); return []; }
      return [ref.off === true ? { rule_id: rule.id, off: true } : { rule_id: rule.id, params: checked(rule, ref.params) }];
    });
    if (cleanText(given.add_plan_id)) { if ((await listPayPlans(orgId)).some((plan) => plan.id === cleanText(given.add_plan_id))) values.add_plan_id = cleanText(given.add_plan_id); else errors.push(`No pay plan has the id "${cleanText(given.add_plan_id)}".`); }
    if (cleanText(given.remove_plan_id)) values.remove_plan_id = cleanText(given.remove_plan_id);
    if (given.schedules !== undefined) values.schedules = (Array.isArray(given.schedules) ? given.schedules : []).map(asObject).flatMap((choice) => {
      const kind = cleanText(choice.earning_kind) || "*";
      if (!(PAY_SCHEDULE_EARNING_KINDS as readonly string[]).includes(kind)) { errors.push(`earning_kind is one of ${PAY_SCHEDULE_EARNING_KINDS.join(", ")}.`); return []; }
      return [{ earning_kind: kind, schedule_id: scheduleOf(choice.schedule_id) }];
    });
  }
  const note = cleanText(args.note).slice(0, 200);
  return { fill: { place, open, ...(id ? { id } : {}), values, ...(note ? { note } : {}) }, errors };
}

export const payrollSettingsTools: AgentTool[] = [{
  name: "payroll_settings_fill",
  description: "In Payroll settings only (its own conversation): show a place, or open one thing in the editor beside the chat and fill it in, unsaved. The page then works out what the change does to everyone's pay and shows it; the person presses Save or asks you to. Saves nothing. Send only what should change; what you leave out stays as it is. Places: who (who is paid what), plans (pay plans, pay rules, how groups share, kinds of pay), days (pay schedules, who is paid when, pay run approval), hours (overtime, forgotten clock-outs).",
  parameters: { type: "object", properties: {
    place: { type: "string", enum: [...PLACES], description: "The place to show. Leave out when opening something." },
    open: { type: "string", enum: [...OPENS], description: "schedule, plan, rule or split: that thing. pay: what one person, role, type of group or type of company is paid." },
    id: { type: "string", description: "Which one. Left out for schedule, plan, rule or split: a new one. For pay, whose: organization_user:<id>, resource_group:<id>, organization_connection:<id>, role:<id>, group_type:<id> or company_type:<id> (payroll.payOverview.read lists them)." },
    values: { type: "object", description: "What to fill in; amounts as stored (cents, basis points). Any: effective_from (YYYY-MM-DD, today when left out). schedule: name, recurrence (as payroll.schedule.create takes it), timing_basis, delay_periods, delay_days, clawback_cap_percent. plan: name, description, rules (the whole list: [{rule_id, params}]). rule or split: name, description, params (new amounts by name), definition (only for a new one or a new formula). pay: rules ([{rule_id, params}] sets their own figures, or adds the rule; [{rule_id, off:true}] stops it), add_plan_id, remove_plan_id, schedules ([{earning_kind, schedule_id}]; \"*\" is all their pay).", additionalProperties: true },
    note: { type: "string", description: "Optional: one short line shown over the form, such as what you assumed." }
  }, additionalProperties: false },
  permission: MANAGE,
  publication: { effect: "read" },
  gate: (run) => !inFlow(run) ? "This works only in Payroll settings. Elsewhere, open Payroll settings for the person with platform_navigate, or use the published payroll actions."
    : pageFills(run) ? true : "The settings page cannot be filled in right now. Use the published payroll actions instead: say what would change, and save when the person says yes.",
  async execute(run, args) {
    if (!run.ctx) return toolError("This needs a signed-in person.");
    const { fill, errors } = await normalizeSettingsFill(run.orgId, args);
    if (errors.length) return toolError(...errors.slice(0, 8));
    run.renders.push({ type: PAYROLL_SETTINGS_RENDER, ...fill });
    const filled = Object.keys(asObject((fill as JsonObject).values)).length > 0;
    return { ok: true, shown: true, filled, saved: false, next: filled ? "It is open beside the chat, filled in and not saved. Say in a line what you filled in, and that they can press Save or tell you to save it." : "It is open beside the chat. Answer in a line; do not describe the screen." };
  }
}];

/** For tests: the settings render of a reply, if any. */
export const settingsRenderOf = (renders: JsonObject[]) => renders.find((render) => cleanText(asObject(render).type) === PAYROLL_SETTINGS_RENDER) || null;
