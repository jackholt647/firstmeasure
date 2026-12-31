// The automations inventory (docs/architecture/automations-app.md): every automation an organization has, read from
// the stores that hold them, as one list of entries in plain English. Nothing here is stored: an entry is a projection
// of a declaration, its `ref` a hash of where the declaration lives, its `words` generated from the configuration.
// `describeAutomation` writes only `title`, `description`, `explainer` and (where the engine honours it) `enabled`,
// through the writer that owns the store.
//
// Sources (one reader each, below): scope template bindings, external triggers, timers and sequences; organization
// rules (with contact automations, lead routing, new-lead automations and platform defaults); intake routing; flow
// outcome effects; connection automations. A new place that stores automations must be read here.

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { badRequest, conflict, notFound, PlatformError } from "../platform/errors.js";
import { readBranchModule, type JsonObject } from "../platform/storage.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { actionCatalogEntry, type ActionCategory } from "../work/automations/catalog.js";
import { CONDITION_OPERATORS, isConditionGroup } from "../work/conditions.js";
import { workEventDefinition } from "../work/events.js";
import { compileNodeSequence, describeSequence } from "../work/sequences.js";
import { eventForBindingKey } from "../work/bindings.js";
import { movementRules, ruleFromStages, ruleFromWords, targetLabel, templateStageOrder } from "../work/movement-rules.js";
import { automationRulesAuthor, readAutomationRules, saveAutomationRules, LIBRARY_DEFAULT_MARKER } from "../work/rules.js";

// ── Types ───────────────────────────────────────────────────────────────────

export type AutomationSource = "scope_binding" | "scope_trigger" | "scope_timer" | "scope_sequence" | "org_rule" | "intake_routing" | "flow_effect" | "connection" | "scheduled_action" | "movement_rule";
export const AUTOMATION_SOURCES: readonly AutomationSource[] = ["scope_binding", "scope_trigger", "scope_timer", "scope_sequence", "org_rule", "intake_routing", "flow_effect", "connection", "scheduled_action", "movement_rule"];
export type GroupKind = "new_leads" | "pipeline" | "contacts" | "organization" | "flows" | "connections" | "view";
export type Topic = "messages" | "tasks" | "pipeline" | "notifications" | "payments" | "documents" | "feedback" | "other";
export type Origin = "platform_default" | "crm" | "automations_hub" | "setup" | "assistant" | "person" | "unknown";
export type EditWhere = "crm_automation" | "project_scopes" | "contact_automations" | "lead_routing" | "flows" | "connections" | "rules" | "crm_schedule";

export type AutomationWords = { when: string; then: string[]; only_if: string; summary: string };
/** A text or an email an action sends, its values said in words. Only in a read that asks for messages (`messages`), and in one automation's detail. */
export type AutomationMessage = { channel: "sms" | "email"; subject: string; text: string };
export type AutomationEntry = {
  ref: string;
  source: AutomationSource;
  source_key: string;
  title: string;
  description: string;
  explainer: string;
  /** Where `description` came from: the stored description, else the explainer (the customer-facing words). */
  description_source: "description" | "explainer" | "";
  missing: Array<"title" | "description">;
  words: AutomationWords;
  trigger: { kind: "hook" | "event" | "schedule" | "timer" | "sequence" | "outcome" | "routing" | "rule"; event: string; label: string };
  actions: Array<{ automation: string; title: string; message?: AutomationMessage }>;
  group: { id: string; kind: GroupKind; label: string; stage_id?: string; stage_title?: string };
  topic: Topic;
  origin: Origin;
  enabled: boolean;
  /** Whether the organization runs it at all: false for a project scope turned off or for work it does not do, an
   * archived or unpublished flow. Inactive entries are left out unless asked for (`include_inactive`). */
  active: boolean;
  /** Why it is inactive, in plain words; empty when active. */
  inactive_reason: string;
  /** Which editor changes what it does, and what it needs to open there. */
  edit: { where: EditWhere } & Record<string, string>;
  /** The revision of the store it lives in; PATCH sends it back as `expected_revision`. */
  revision: number;
  /** Stage transitions this automation makes, derived from the declaration (docs/architecture/crm-overview.md,
   * "Stage transitions"); absent when it moves nothing. Not a category: lists show these entries as before. */
  moves?: AutomationMove[];
  /** The flows it sends the lead into (a call list's call script, a flow list's flow): their outcomes act from where
   * this automation is, so the map draws an outcome's move from this automation's stage. Absent when none. */
  plays?: AutomationPlay[];
  /** A trigger on a work item: which item, and the transition it makes (the map reads what finishes a stage). */
  /** `not_reached`: it only acts while the lead has not come to that item yet, so it never moves a lead out of it. */
  marks?: { node_id: string; transition: string; not_reached?: true };
};
export type AutomationPlay = { flow_id: string; list_key: string };
export type AutomationMoveTarget = {
  kind: "stage" | "next_stage" | "won" | "lost" | "cancelled" | "pipeline" | "new_leads" | "field";
  template_id?: string; stage_id?: string; field_key?: string; value?: string; label: string;
};
export type AutomationMove = { from_stage_id?: string; to: AutomationMoveTarget };
export type AutomationDetail = AutomationEntry & {
  raw: JsonObject;
  catalog: { actions: JsonObject[]; event: JsonObject | null };
  location: JsonObject;
};
export type DescribePatch = { title?: string; description?: string; explainer?: string; enabled?: boolean; expected_revision?: number; revision?: number };

/** One automation found, with what reading and writing it needs. Internal to this module. */
type Found = {
  entry: Omit<AutomationEntry, "ref">;
  raw: JsonObject;
  location: JsonObject;
  /** Writes the text fields; `current` is the declaration as found. */
  write: (patch: TextPatch, auth: PlatformAuthContext) => Promise<void>;
};
/** The words, and the on/off switch where the declaration has one the engine honours. */
type TextPatch = { title?: string; description?: string; explainer?: string; enabled?: boolean };
const noSwitch = (patch: TextPatch, message: string) => { if (patch.enabled !== undefined) throw badRequest("automation_switch_unsupported", message); };

// ── Helpers ─────────────────────────────────────────────────────────────────

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const array = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(object) : [];
const clip = (value: string, max = 70) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
const quote = (value: unknown) => text(value) ? `“${clip(text(value))}”` : "";
const lowerFirst = (value: string) => value ? value.charAt(0).toLowerCase() + value.slice(1) : value;
const upperFirst = (value: string) => value ? value.charAt(0).toUpperCase() + value.slice(1) : value;

/** Writes a patch onto a declaration object in place: an empty string clears the field. */
function applyText(target: JsonObject, patch: TextPatch) {
  for (const field of ["title", "description", "explainer"] as const) {
    if (patch[field] === undefined) continue;
    const value = text(patch[field]);
    if (value) target[field] = value; else delete target[field];
  }
  if (patch.enabled !== undefined) target.enabled = patch.enabled;
}

// ── Refs ────────────────────────────────────────────────────────────────────

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(bytes: Buffer) {
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}
/** The full base32 sha256 of a source key; a ref is `A-` and its first characters. */
export function refHash(sourceKey: string) {
  return base32(createHash("sha256").update(sourceKey).digest());
}
/** Refs for a set of source keys: four characters, longer only where two keys would share a prefix. */
export function assignRefs(sourceKeys: string[]) {
  const hashes = sourceKeys.map(refHash);
  return hashes.map((hash, index) => {
    let length = 4;
    while (length < hash.length && hashes.some((other, j) => j !== index && other.startsWith(hash.slice(0, length)))) length += 1;
    return `A-${hash.slice(0, length)}`;
  });
}
const normalizeRef = (ref: string) => text(ref).toUpperCase().replace(/^A-?/, "");

// ── Words ───────────────────────────────────────────────────────────────────

const HOOK_WORDS: Record<string, string> = { onCreated: "is created", onReady: "becomes ready", onStarted: "starts", onCompleted: "is completed", onSkipped: "is skipped",
  onCanceled: "is canceled", onBlocked: "becomes blocked", onDue: "becomes due", onTimer: "reaches its timer" };
const STAGE_HOOK_WORDS: Record<string, string> = { onReady: "enters", onStarted: "enters", onCompleted: "leaves", onSkipped: "skips" };

/** Plain words for the events automations listen for most; anything else falls back to its registered description or its name. */
const EVENT_WORDS: Record<string, string> = {
  "lead.received": "When a new lead arrives",
  "contact.created": "When a contact is added",
  "contact.updated": "When a contact is changed",
  "contact.tagged": "When a contact is tagged",
  "contact.merged": "When two contacts are merged",
  "contact.date": "On a date on the contact",
  "communication.received": "When the customer replies",
  "payment.received": "When a payment is received",
  "proposal.signed": "When a proposal is signed",
  "document.signed": "When a document is signed",
  "document.sent": "When a document is sent",
  "proposal.sent": "When a proposal is sent",
  "project.event_scheduled": "When an appointment is scheduled",
  "project.event.completed": "When an appointment is completed",
  "canvassing.knock.recorded": "When a rep records a knock at a door",
  "canvassing.door.promoted": "When a canvassed door becomes a lead",
  "canvassing.territory.assigned": "When a canvassing territory is drawn or given to people",
  "weather.storm.hit": "When hail hits your doors, territories or past customers",
  "opportunity.won": "When a sale is won",
  "opportunity.lost": "When a sale is lost",
  "crm.disposition.recorded": "When a result is recorded on the lead",
  "flow.run.completed": "When a flow is finished",
  "time.cron": "On a schedule",
  "work.node.timer": "When a timer goes off"
};
export const eventLabel = (event: string) => text(event).replace(/^work\.plan\./, "scope.").replace(/^work\.node\./, "work item.").replace(/\.v\d+$/, "")
  .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._-]+/g, " ").replace(/^./, (letter) => letter.toUpperCase());
function eventWhen(event: string) {
  if (EVENT_WORDS[event]) return EVENT_WORDS[event]!;
  return `When “${eventLabel(event)}” happens`;
}

const pad = (value: number) => String(value).padStart(2, "0");
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** A cron expression in words where it is a common shape; otherwise the expression itself. */
export function cronWords(cron: string) {
  const parts = text(cron).split(/\s+/);
  if (parts.length !== 5) return `On the schedule “${text(cron)}”`;
  const [minute, hour, day, month, weekday] = parts as [string, string, string, string, string];
  const every = /^\*\/(\d+)$/;
  if (every.test(minute) && hour === "*" && day === "*" && month === "*" && weekday === "*") return `Every ${minute.match(every)![1]} minutes`;
  if (/^\d+$/.test(minute) && every.test(hour) && day === "*" && month === "*" && weekday === "*") return `Every ${hour.match(every)![1]} hours`;
  if (/^\d+$/.test(minute) && hour === "*" && day === "*" && month === "*" && weekday === "*") return "Every hour";
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && month === "*") {
    const at = `at ${pad(Number(hour))}:${pad(Number(minute))}`;
    if (day === "*" && weekday === "*") return `Every day ${at}`;
    if (day === "*" && /^\d$/.test(weekday)) return `Every ${WEEKDAYS[Number(weekday) % 7]} ${at}`;
    if (day === "*" && weekday === "1-5") return `Every weekday ${at}`;
    if (/^\d+$/.test(day) && weekday === "*") return `On day ${day} of every month ${at}`;
  }
  return `On the schedule “${text(cron)}”`;
}

function durationWords(minutes: number) {
  const units: Array<[number, string]> = [[10_080, "week"], [1_440, "day"], [60, "hour"], [1, "minute"]];
  for (const [size, unit] of units) if (minutes >= size && minutes % size === 0) { const n = minutes / size; return `${n} ${unit}${n === 1 ? "" : "s"}`; }
  return `${minutes} minutes`;
}

// ── Names: ids people never typed, said by what they are called ──

/** Ids the organization has names for (scope templates, document templates, flows), for the readers below. */
type Names = Map<string, string>;
const namesStore = new AsyncLocalStorage<Names>();
const nameOf = (id: string) => namesStore.getStore()?.get(id) || "";
/** Runs `read` with the organization's names available to the words functions. */
export function withAutomationNames<T>(names: Names, read: () => T): T {
  return namesStore.run(names, read);
}

// ── Template values and field paths in words ──

/** How a path's owner reads: `event.payload.notice` → "the notice", `project.contacts.0` → "the customer". */
const OWNER_WORDS: Record<string, string> = { contacts: "the customer", contact: "the contact", project: "the project", proposal: "the proposal", payment: "the payment",
  lead_source: "the lead source", scope: "the scope", user: "the person", run: "the flow run", answers: "the answers", event: "the event" };
/** Path segments that are plumbing, not meaning. */
const PLUMBING = new Set(["event", "payload", "data", "input", "inputs", "value", "values"]);
const FIELD_NAME_WORDS: Record<string, string> = { id: "", first_name: "first name", last_name: "last name", phone: "phone number", email: "email address",
  amount_cents: "amount", total_cents: "total", target_role_ids: "roles to tell", source_kind: "source", kind: "kind", title: "title", body: "message" };
const fieldName = (segment: string) => segment in FIELD_NAME_WORDS ? FIELD_NAME_WORDS[segment]! : segment.replace(/_ids?$/, (match) => match === "_ids" ? "s" : "").replace(/_cents$/, "").replace(/_/g, " ");
const possessive = (owner: string) => owner.endsWith("s") ? `${owner}'` : `${owner}'s`;

/** A dot path in words: `event.payload.notice.title` → "the notice's title", `project.contacts.0.first_name` → "the customer's first name". */
export function pathWords(path: string) {
  const segments = text(path).split(".").map(text).filter((segment) => segment && !/^\d+$/.test(segment));
  const meaning = segments.filter((segment, index) => !(PLUMBING.has(segment) && index < segments.length - 1));
  if (!meaning.length) return "it";
  const field = meaning[meaning.length - 1]!;
  const ownerKey = meaning.length > 1 ? meaning[meaning.length - 2]! : "";
  const owner = ownerKey ? OWNER_WORDS[ownerKey] || `the ${ownerKey.replace(/_/g, " ")}` : "";
  const name = fieldName(field);
  if (!name) return owner || `the ${field.replace(/_/g, " ")}`;
  return owner ? `${possessive(owner)} ${name}` : `the ${name}`;
}

const TEMPLATE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const isPureTemplate = (value: string) => /^\{\{\s*[^{}]+?\s*\}\}$/.test(value);
/** Text with its {{placeholders}} said in words: “Hi [the contact's first name]”. */
const fillWords = (value: string) => value.replace(TEMPLATE, (_match, path: string) => `[${pathWords(path)}]`);
/**
 * A value as the words shown after an action: a value that is only a placeholder is said ("with the notice's title"),
 * text is quoted with its placeholders said, a known id is its name.
 */
function shown(value: unknown, joiner = " ") {
  const raw = text(value);
  if (!raw) return "";
  if (isPureTemplate(raw)) return ` with ${pathWords(raw.replace(/[{}]/g, ""))}`;
  const named = nameOf(raw);
  if (named) return `${joiner}“${clip(named)}”`;
  return `${joiner}“${clip(fillWords(raw))}”`;
}

// ── Conditions in words ──

const OPERATOR_WORDS = new Map(CONDITION_OPERATORS.map((operator) => [operator.id, operator.label]));
/** Fields the engine adds for its own scoping; not something a person set. */
const IMPLICIT_FIELDS = new Set(["payload.rule_id", "payload.timer_id"]);
const EVENT_KIND_WORDS: Record<string, string> = { project_work: "a work visit", sales_appointment: "a sales appointment", material_delivery: "a material delivery", inspection: "an inspection" };
const valueWords = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(valueWords).join(" or ");
  const raw = text(value);
  if (raw === "") return "empty";
  if (isPureTemplate(raw)) return pathWords(raw.replace(/[{}]/g, ""));
  const named = nameOf(raw);
  return named ? `“${named}”` : raw.replace(/_/g, " ");
};

type Clause = { field: string; operator: string; value: unknown };
/** The states of a work item the lead has not come to yet. */
const NOT_REACHED = new Set(["blocked", "pending"]);
/** "a website form", "an inspection": an id as a kind of thing. */
const aKind = (value: unknown) => { const words = text(value).replace(/_/g, " "); return words ? `${/^[aeiou]/i.test(words) ? "an" : "a"} ${words}` : "empty"; };
const kinds = (value: unknown, say: (kind: string) => string = aKind) => [value].flat().map((kind) => say(text(kind))).join(" or ");
const PAYMENT_KIND_WORDS: Record<string, string> = { deposit: "a deposit", final: "the final payment", progress: "a progress payment" };
/**
 * Conditions people meet often, as a person would say them. A phrase returns "" to say nothing (a condition that is
 * only plumbing). Anything not listed is said from its path, operator and value.
 */
const PHRASES: Array<{ field: string | RegExp; say: (clause: Clause) => string | null }> = [
  { field: "payload.notice.notify", say: ({ operator, value }) => operator === "not_equals" && text(value) === "false" ? "the lead source has not turned its notices off" : null },
  { field: "payload.notice.target_role_ids", say: ({ operator }) => operator === "is_missing" ? "the lead source names no roles of its own to tell" : operator === "is_present" ? "the lead source names roles of its own to tell" : null },
  { field: "payload.event_kind", say: ({ operator, value }) => ["equals", "in"].includes(operator) ? `it is ${kinds(value, (kind) => EVENT_KIND_WORDS[kind] || aKind(kind))}` : null },
  { field: "payload.parent_event_id", say: ({ operator }) => operator === "is_missing" ? "it is not part of another visit" : operator === "is_present" ? "it is part of another visit" : null },
  { field: /^payload\.(document_)?template_id$/, say: ({ operator, value }) => ["equals", "in"].includes(operator) ? `the document is ${valueWords(value)}` : null },
  { field: "payload.payment_kind", say: ({ operator, value }) => ["equals", "in"].includes(operator) ? `the payment is ${kinds(value, (kind) => PAYMENT_KIND_WORDS[kind] || aKind(kind))}` : null },
  { field: /^payload\.event_type(_default)?_id$/, say: ({ operator, value }) => ["equals", "in"].includes(operator) ? `it is ${kinds(value, (kind) => nameOf(kind) ? `“${nameOf(kind)}”` : aKind(kind))}` : null },
  { field: "payload.document_type", say: ({ operator, value }) => ["equals", "in"].includes(operator) ? `it is ${kinds(value)}` : null },
  // The result recorded on a lead, by the name the organization gives it.
  { field: "payload.outcome_id", say: ({ operator, value }) => ["equals", "in"].includes(operator) ? `the result is ${[value].flat().map((id) => `“${nameOf(`outcome:${text(id)}`) || nameOf(text(id)) || text(id).replace(/_/g, " ")}”`).join(" or ")}` : null },
  { field: "event.project_id", say: ({ operator }) => operator === "is_present" ? "" : null },
  { field: "project.tags", say: ({ operator, value }) => operator === "contains" ? `it is tagged ${valueWords(value).replace(/^(?!“)(.*)$/, "“$1”")}` : null },
  { field: "node.status", say: ({ operator, value }) => {
    if (!["equals", "in"].includes(operator)) return null;
    const set = [value].flat().map(text);
    return set.every((status) => NOT_REACHED.has(status)) ? "the lead has not reached this stage" : set.every((status) => ["ready", "active"].includes(status)) ? "the lead is in this stage" : null;
  } },
  { field: "payload.document_source", say: ({ operator, value }) => ["equals", "in"].includes(operator) ? `it is ${kinds(value, (kind) => aKind(kind.replace(/s$/, "")))}` : null },
  { field: "payload.tag", say: ({ operator, value }) => operator === "equals" ? `the tag is ${valueWords(value)}` : null },
  { field: "payload.changed_fields", say: ({ operator, value }) => operator === "contains" ? `${pathWords(text(value))} changed` : null },
  { field: /^(project\.)?lead_source\.kind$/, say: ({ operator, value }) => ["equals", "in"].includes(operator) ? `the lead came from ${kinds(value)}` : null },
  { field: /(^|\.)contacts\.0\.(phone|email)$|^contact\.(phone|email)$/, say: ({ field, operator }) => operator === "is_present" ? `${pathWords(field)} is known` : operator === "is_missing" ? `${pathWords(field)} is not known` : null },
  { field: "lead_source.received_local.hour", say: ({ operator, value }) => `it arrives ${operator === "less_than" ? "before" : operator === "greater_or_equal" ? "from" : "at"} ${text(value)}:00` },
  { field: "lead_source.received_local.weekday", say: ({ value }) => `it arrives on ${valueWords(value)}` }
];
const BOOLEAN_WORDS: Record<string, Record<string, string>> = { equals: { true: "is on", false: "is off" }, not_equals: { true: "is not on", false: "is not off" } };

function clauseWords(clause: Clause) {
  if (!clause.field || IMPLICIT_FIELDS.has(clause.field)) return "";
  for (const phrase of PHRASES) {
    if (typeof phrase.field === "string" ? phrase.field !== clause.field : !phrase.field.test(clause.field)) continue;
    const said = phrase.say(clause);
    if (said !== null) return said;
  }
  const subject = pathWords(clause.field);
  const bool = BOOLEAN_WORDS[clause.operator]?.[text(clause.value)];
  if (bool) return `${subject} ${bool}`;
  const label = OPERATOR_WORDS.get(clause.operator) || clause.operator.replace(/_/g, " ");
  return ["is_present", "is_missing"].includes(clause.operator) ? `${subject} ${label}` : `${subject} ${label} ${valueWords(clause.value)}`;
}

/** Conditions in words, from the one condition contract (work/conditions.ts): both spellings, nested any/all. */
export function conditionWords(conditions: unknown): string {
  if (isConditionGroup(conditions)) {
    const group = conditions as JsonObject;
    const join = text(group.match).toLowerCase() === "any" ? " or " : " and ";
    const parts = [...array(group.rules), ...array(group.conditions)].map((rule) => {
      if (isConditionGroup(rule)) { const inner = conditionWords(rule); return inner ? `(${inner})` : ""; }
      return clauseWords({ field: text(rule.field || rule.path), operator: text(rule.operator) || "equals", value: rule.value });
    }).filter(Boolean);
    return parts.join(join);
  }
  const map = object(conditions);
  return Object.entries(map).map(([field, value]) => {
    if (value && typeof value === "object" && !Array.isArray(value)) return conditionWords(value);
    if (value === "") return clauseWords({ field, operator: "is_missing", value: "" });
    return clauseWords({ field, operator: Array.isArray(value) ? "in" : "equals", value });
  }).filter(Boolean).join(" and ");
}

const recipient = (to: unknown) => {
  const value = text(to);
  if (!value) return "the customer";
  if (/contact\.(phone|email)/.test(value)) return "the contact";
  if (/contacts\.0\.(phone|email)/.test(value)) return "the customer";
  if (isPureTemplate(value)) return pathWords(value.replace(/[{}]/g, "")).replace(/'s (phone number|email address)$/, "");
  return value;
};

/** One action in words, from the catalog's title and the inputs that say what it does. */
export function actionWords(automation: string, inputValue: unknown) {
  const input = object(inputValue);
  const title = actionCatalogEntry(automation)?.title || eventLabel(automation);
  switch (automation) {
    case "communications.sendSms.v1": return `Text ${recipient(input.to)}${shown(input.text)}`;
    case "communications.sendEmail.v1": return `Email ${recipient(input.to)}${shown(input.subject)}`;
    case "notification.create.v1": return `Notify the team${shown(input.title)}`;
    case "work.createTodo.v1": return `Create the to-do${shown(input.title)}`;
    case "crm.callLists.add.v1": case "lists.add.v1": return `Add to the list${shown(object(input.list).title || object(input.list).key)}`;
    case "lists.remove.v1": return text(input.list_key) ? `Remove from the list${shown(input.list_key)}` : "Remove from every list";
    case "scopes.activateTemplate.v1": return `Start the scope${shown(input.template_id)}`;
    case "documents.issue.v1": {
      const named = nameOf(text(input.template_id));
      return `Issue ${text(input.title) ? shown(input.title, "").trim() : named ? `“${clip(named)}”` : text(input.document_type) ? `a ${text(input.document_type).replace(/_/g, " ")}` : "a document"}`;
    }
    case "project.patch.v1": { const fields = Object.keys(object(input.values)); return fields.length ? `Set ${fields.map((field) => pathWords(field).replace(/^the /, "")).join(", ")}` : title; }
    case "scope.code.run.v1": return `Run custom code${text(input.id) ? ` (${text(input.id).replace(/_/g, " ")})` : ""}`;
    default: return title;
  }
}

function summaryOf(when: string, then: string[], onlyIf: string) {
  const actions = then.length ? then.map(lowerFirst).join(", then ") : "nothing yet";
  return `${when}${onlyIf ? `, if ${onlyIf}` : ""}: ${actions}${/[.!?]”?$/.test(actions) ? "" : "."}`;
}
function words(when: string, then: string[], conditions: unknown): AutomationWords {
  const only_if = conditionWords(conditions);
  return { when, then, only_if, summary: summaryOf(when, then, only_if) };
}

const CATEGORY_TOPIC: Record<ActionCategory, Topic> = { communication: "messages", tasks: "tasks", project: "other", scheduling: "tasks", documents: "documents", pipeline: "pipeline",
  payments: "payments", payroll: "payments", code: "other", setup: "other" };
function topicOf(automation: string): Topic {
  if (!automation) return "other";
  if (automation.startsWith("feedback.")) return "feedback";
  if (automation === "notification.create.v1") return "notifications";
  const entry = actionCatalogEntry(automation);
  return entry ? CATEGORY_TOPIC[entry.category] : "other";
}
const actionsOf = (list: JsonObject[]) => list.filter((action) => text(action.automation)).map((action) => {
  const message = messageOf(action);
  return { automation: text(action.automation), title: actionCatalogEntry(text(action.automation))?.title || eventLabel(text(action.automation)), ...(message ? { message } : {}) };
});
function messageOf(action: JsonObject): AutomationMessage | null {
  const channel = ({ "communications.sendSms.v1": "sms", "communications.sendEmail.v1": "email" } as const)[text(action.automation)], input = object(action.input);
  // Something that only names the action (a scheduled one's row) says nothing about its words.
  return channel && action.input ? { channel, subject: channel === "email" ? fillWords(text(input.subject)) : "", text: fillWords(text(input.text) || text(input.html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()) } : null;
}

/** Where an action's handler is registered, for the assistant to read. */
export function handlerFile(automation: string) {
  if (automation === "payroll.refreshEarnings.v1") return "public/v1/payroll/automations.ts";
  if (automation === "scope.code.run.v1") return "public/v1/work/automations/code.ts";
  return actionCatalogEntry(automation) ? "public/v1/work/automations/builtins.ts" : "";
}

function missingOf(title: string, description: string) {
  return [...(title ? [] : ["title" as const]), ...(description ? [] : ["description" as const])];
}
/**
 * The source-agnostic part of an entry. `description` is the stored description, else the explainer: words already
 * written for the customer say what it does as well (the platform defaults carry only those). `explainer` stays the
 * stored explainer, and a describe still writes `description` itself.
 */
function base(source: AutomationSource, sourceKey: string, declaration: JsonObject, extra: { title?: string; description?: string; explainer?: string } = {}) {
  const title = text(extra.title ?? declaration.title);
  const stored = text(extra.description ?? declaration.description);
  const explainer = text(extra.explainer ?? declaration.explainer);
  const description = stored || explainer;
  const description_source = stored ? "description" as const : explainer ? "explainer" as const : "" as const;
  return { source, source_key: sourceKey, title, description, description_source, explainer, missing: missingOf(title, description), active: true, inactive_reason: "" };
}

// ── Scope templates ─────────────────────────────────────────────────────────

const isStage = (node: JsonObject) => text(node.terminology_key).endsWith("stage");
const crmMark = (node: JsonObject) => object(object(node.metadata).crm_automation);
const compiled = (value: JsonObject) => value.compiled_from === "sequence";

type ScopeTemplate = { id: string; name: string; version: number; enabled: boolean; definition: JsonObject; metadata: JsonObject; library: boolean };
type NodeVisit = { node: JsonObject; nodeId: string; title: string; isPlan: boolean; stage: JsonObject | null };

function walkTemplate(definition: JsonObject, visit: (entry: NodeVisit) => void) {
  const plan = object(definition.work_plan);
  visit({ node: plan, nodeId: "plan", title: text(plan.title || definition.name), isPlan: true, stage: null });
  const walk = (nodes: unknown, stage: JsonObject | null) => {
    for (const node of array(nodes)) {
      const own = isStage(node) ? node : stage;
      visit({ node, nodeId: text(node.id), title: text(node.title), isPlan: false, stage: own });
      walk(node.children, own);
    }
  };
  walk(plan.root_nodes, null);
}

/** Finds the node a visit refers to in a (cloned) definition, for writing. */
function findNode(definition: JsonObject, nodeId: string): JsonObject | null {
  if (nodeId === "plan") return object(definition.work_plan);
  let found: JsonObject | null = null;
  walkTemplate(definition, ({ node, nodeId: id, isPlan }) => { if (!isPlan && id === nodeId && !found) found = node; });
  return found;
}

function scopeKey(branchId: string, templateId: string) {
  return branchId && branchId !== "default" ? `scope:${branchId}:${templateId}` : `scope:${templateId}`;
}

async function writeTemplate(orgId: string, branchId: string, templateId: string, revision: number, change: (definition: JsonObject) => void) {
  const { readScopeTemplate, saveScopeTemplate } = await import("../scopes/storage.js");
  const template = await readScopeTemplate(orgId, branchId, templateId) as JsonObject;
  if (Number(template.version || 0) !== revision) throw conflict("automation_changed", "This automation changed since it was read. Reload it.", { revision: Number(template.version || 0) });
  const definition = structuredClone(object(template.definition));
  change(definition);
  // Only words changed: the code in this scope keeps running as whoever published it.
  const author = text(object(definition.metadata).publication_author_id);
  await saveScopeTemplate(orgId, branchId, { ...definition, expected_version: revision }, { publicationAuthorId: author });
}

// ── Stage transitions ───────────────────────────────────────────────────────
//
// How the engine moves a lead between stages (work/service.ts recalculateWorkPlan, work/engine.ts
// applyExternalTriggers): a stage is a node with children; it completes when its counted children are finished
// (completion_mode all_children: every one completed, skipped or canceled; any_child: one completed or skipped;
// background children never count). A stage readies when the nodes it `depends_on` are completed or skipped; a stage
// with no depends_on readies with its phase. An external trigger acts on every open node of the project, blocked ones
// in later stages too. So an event moves a lead out of a stage when it finishes every counted child (or the stage
// itself), and the stages that depend on that one become the lead's next stage.

const withMoves = (moves: AutomationMove[]) => moves.length ? { moves } : {};
const TERMINAL_FOR_ALL = new Set(["completed", "skipped", "canceled"]);
const TERMINAL_FOR_ANY = new Set(["completed", "skipped"]);

/** Conditions every one of which must hold, as clauses; null when they are not a plain "all" (nothing is read from them). */
function allClauses(conditions: unknown): Clause[] | null {
  const group = object(conditions);
  if (!isConditionGroup(conditions)) return Object.entries(group).map(([field, value]) => ({ field, operator: Array.isArray(value) ? "in" : "equals", value }));
  const rules = [...array(group.rules), ...array(group.conditions)];
  if (text(group.match).toLowerCase() === "any" || rules.some((rule) => isConditionGroup(rule))) return null;
  return rules.map((rule) => ({ field: text(rule.field || rule.path), operator: text(rule.operator) || "equals", value: rule.value }));
}
const pinned = (clause: Clause | undefined) => clause && ["equals", "in"].includes(clause.operator) ? [clause.value].flat().map(text) : null;
/** Whether one event can meet both: false when they want different values of one payload field (two results, say). */
function canMeetBoth(left: unknown, right: unknown) {
  const other = allClauses(right) || [];
  return (allClauses(left) || []).every((clause) => {
    if (!clause.field.startsWith("payload.")) return true;
    const mine = pinned(clause), theirs = pinned(other.find((item) => item.field === clause.field));
    return !mine || !theirs || mine.some((value) => theirs.includes(value));
  });
}
/** Whether every event that meets `conditions` also meets `wider`, apart from where the lead is (`node.status`). */
function alwaysMeets(wider: unknown, conditions: unknown) {
  const clauses = allClauses(wider), mine = allClauses(conditions) || [];
  return !!clauses && clauses.every((clause) => {
    if (clause.field === "node.status") return true;
    const same = mine.find((item) => item.field === clause.field), have = pinned(same), want = pinned(clause);
    return have && want ? have.every((value) => want.includes(value)) : !!same && same.operator === clause.operator && JSON.stringify(same.value ?? null) === JSON.stringify(clause.value ?? null);
  });
}
/** A trigger that only acts while its item is not reached yet: it clears a stage ahead of the lead, moving it nowhere. */
const actsAhead = (trigger: JsonObject) => {
  const status = pinned((allClauses(trigger.conditions) || []).find((clause) => clause.field === "node.status"));
  return !!status?.length && status.every((value) => NOT_REACHED.has(value));
};

/** Which stages an event, or finishing one node, moves a lead out of, and where to. */
function stageFinishing(template: ScopeTemplate) {
  const plan = object(template.definition.work_plan);
  const stages: JsonObject[] = [];
  const stageOf = new Map<string, JsonObject>();
  const walk = (nodes: unknown, stage: JsonObject | null) => {
    for (const node of array(nodes)) {
      const own = isStage(node) ? node : stage;
      if (isStage(node)) stages.push(node);
      if (own) stageOf.set(text(node.id), own);
      walk(node.children, own);
    }
  };
  walk(plan.root_nodes, null);
  const stageIds = new Set(stages.map((stage) => text(stage.id)));
  const dependsOn = (node: JsonObject) => (Array.isArray(node.depends_on) ? node.depends_on : []).map(text);
  const following = (stageId: string) => stages.filter((stage) => dependsOn(stage).includes(stageId));
  // A stage finished by `direct` (a node the event or action finishes on its own), through its children's roll-up.
  const finished = (node: JsonObject, direct: (node: JsonObject) => string): boolean => {
    const how = direct(node);
    if (how) return TERMINAL_FOR_ALL.has(how);
    const counted = array(node.children).filter((child) => object(child.metadata).background !== true);
    if (!counted.length) return false;
    const mode = text(node.completion_mode) || "all_children";
    if (mode === "any_child") return counted.some((child) => { const own = direct(child); return own ? TERMINAL_FOR_ANY.has(own) : finished(child, direct); });
    if (mode !== "all_children") return false;
    return counted.every((child) => finished(child, direct));
  };
  const movesOut = (stage: JsonObject): AutomationMove[] => {
    const next = following(text(stage.id));
    const label = next.length ? next.map((value) => `“${text(value.title) || text(value.id)}”`).join(" and ") : "the end of the pipeline";
    return [{ from_stage_id: text(stage.id), to: { kind: "next_stage", template_id: template.id, label: `Moves to ${label}` } }];
  };
  return {
    /**
     * A trigger on `nodeId`: a move when its event finishes the node's stage. The lead lands on the first stage after
     * it that the same event does not skip; when it skips every one, the lead leaves the pipeline, for the pipelines
     * the stage starts as it finishes (a result that sends a lead to an insurance claim never brings it to Proposal).
     */
    byEvent(nodeId: string, trigger: JsonObject): AutomationMove[] {
      const stage = stageOf.get(nodeId), event = text(trigger.event);
      if (!stage || !stageIds.has(text(stage.id)) || actsAhead(trigger)) return [];
      const direct = (node: JsonObject) => {
        if (text(node.id) === nodeId) return text(trigger.transition || "completed");
        const other = array(node.external_triggers).find((value) => text(value.event) === event && value.enabled !== false && !actsAhead(value) && canMeetBoth(value.conditions, trigger.conditions));
        return other ? text(other.transition || "completed") : "";
      };
      if (!finished(stage, direct)) return [];
      const passed = (node: JsonObject) => array(node.external_triggers).some((value) => text(value.event) === event && value.enabled !== false
        && text(value.transition) === "skipped" && alwaysMeets(value.conditions, trigger.conditions));
      const next = following(text(stage.id));
      if (!next.some(passed)) return movesOut(stage);
      const landing = new Map<string, JsonObject>(), seen = new Set<string>();
      const visit = (stages: JsonObject[]) => { for (const node of stages) {
        const id = text(node.id);
        if (seen.has(id)) continue;
        seen.add(id);
        if (passed(node)) visit(following(id)); else landing.set(id, node);
      } };
      visit(next);
      if (landing.size) return [...landing.values()].map((node) => ({ from_stage_id: text(stage.id), to: { kind: "stage" as const, template_id: template.id, stage_id: text(node.id), label: `Moves to “${text(node.title) || text(node.id)}”` } }));
      return array(object(stage.automation_bindings).onCompleted)
        .filter((binding) => text(binding.automation) === "scopes.activateTemplate.v1" && binding.enabled !== false && canMeetBoth(binding.conditions, trigger.conditions))
        .map((binding) => { const id = text(object(binding.input).template_id); return { from_stage_id: text(stage.id), to: { kind: "pipeline" as const, template_id: id, label: `Starts “${nameOf(id) || id}”` } }; });
    },
    /** An action that finishes `nodeId` (work.finishItem.v1): a move when that alone finishes its stage. */
    byNode(nodeId: string): AutomationMove[] {
      const stage = stageOf.get(nodeId);
      if (!stage) return [];
      return finished(stage, (node) => text(node.id) === nodeId ? "completed" : "") ? movesOut(stage) : [];
    }
  };
}

/** The actions a declaration runs, with their inputs, for moves read from actions. */
function declaredActions(source: AutomationSource, raw: JsonObject): JsonObject[] {
  if (source === "scope_binding") return [raw];
  if (source === "org_rule") return [...(text(raw.automation) ? [{ automation: raw.automation, input: raw.input }] : []), ...array(raw.actions)];
  if (source === "scope_sequence") return array(object(raw.sequence).steps).flatMap((step) => array(step.actions));
  if (source === "flow_effect" || source === "connection") return [...(text(raw.automation) ? [raw] : []), ...array(raw.actions), ...array(raw.effects)];
  return [];
}

/** The value a rule's conditions pin `contact.cf.<key>` to, if exactly one. */
export function pinnedFieldValue(conditions: unknown, key: string): string {
  const paths = new Set([`contact.cf.${key}`, `contact.custom_field_values.${key}`]);
  const found: string[] = [];
  const walk = (node: unknown) => {
    const n = object(node);
    if (Array.isArray(n.rules) || Array.isArray(n.conditions)) {
      if (text(n.match) === "any") return;
      for (const child of [...array(n.rules), ...array(n.conditions)]) walk(child);
      return;
    }
    if (paths.has(text(n.field || n.path))) {
      const op = text(n.operator || "equals");
      if (op === "equals") found.push(text(n.value));
      else if (op === "in" && Array.isArray(n.value) && n.value.length === 1) found.push(text(n.value[0]));
    }
  };
  walk(conditions);
  return found.length === 1 ? found[0]! : "";
}
export const contactFieldKey = (value: unknown) => text(value).replace(/^contact\./, "").replace(/^(cf|custom_field_values)\./, "");

const LIST_ADDS = new Set(["crm.callLists.add.v1", "lists.add.v1"]);
/** The flows a declaration sends a lead into: the list it adds to names its flow (in the action, else the stored list). */
function actionPlays(source: AutomationSource, raw: JsonObject, listFlows: Map<string, string>): AutomationPlay[] {
  const out: AutomationPlay[] = [];
  for (const action of declaredActions(source, raw)) {
    if (!LIST_ADDS.has(text(action.automation))) continue;
    const input = object(action.input), list = object(input.list);
    const key = text(input.list_key || list.key || list.id), flow = text(list.flow_id) || listFlows.get(key) || "";
    if (flow && !out.some((play) => play.flow_id === flow && play.list_key === key)) out.push({ flow_id: flow, list_key: key });
  }
  return out;
}

/** Moves read from the actions a declaration runs and from an explicit `moves_to`. */
function actionMoves(entry: Omit<AutomationEntry, "ref">, raw: JsonObject): AutomationMove[] {
  const from = entry.group.stage_id;
  const at = (to: AutomationMoveTarget, fromStage = from): AutomationMove => ({ ...(fromStage ? { from_stage_id: fromStage } : {}), to });
  const out: AutomationMove[] = [];
  const actions = declaredActions(entry.source, raw);
  const named = actions.length ? actions : entry.actions.map((action) => ({ automation: action.automation, input: {} }));
  for (const action of named) {
    const automation = text(action.automation), input = object(action.input);
    if (automation === "sales.markWon.v1") out.push(at({ kind: "won", label: "Won" }));
    else if (automation === "sales.markLost.v1") out.push(at({ kind: "lost", label: "Lost" }));
    else if (automation === "scopes.activateTemplate.v1") {
      const id = text(input.template_id);
      out.push(at({ kind: "pipeline", ...(id ? { template_id: id } : {}), label: `Starts ${nameOf(id) ? `“${nameOf(id)}”` : id ? `“${id}”` : "another scope"}` }));
    } else if (automation === "scopes.activateFromProposal.v1") out.push(at({ kind: "pipeline", label: "Starts the scopes sold on the proposal" }));
    else if (automation === "contacts.startLead.v1") out.push(at({ kind: "new_leads", label: "Starts a new lead" }));
    else if (automation === "contacts.setField.v1") {
      const key = contactFieldKey(input.field), value = text(input.value);
      if (!key) continue;
      const pinned = pinnedFieldValue(object(action).conditions, key) || pinnedFieldValue(raw.conditions, key);
      out.push(at({ kind: "field", field_key: key, ...(value ? { value } : {}), label: value ? `Sets ${key.replace(/[._]+/g, " ")} to “${value}”` : `Clears ${key.replace(/[._]+/g, " ")}` }, pinned || undefined));
    }
  }
  // Custom code the inventory cannot read declares where it moves a row.
  const explicit = object(raw.moves_to);
  if (Object.keys(explicit).length) {
    const templateId = text(explicit.template_id) || text(entry.edit.template_id), stageId = text(explicit.stage_id);
    const fieldKey = contactFieldKey(explicit.field_key), value = text(explicit.value);
    if (stageId) out.push(at({ kind: "stage", ...(templateId ? { template_id: templateId } : {}), stage_id: stageId, label: text(explicit.label) || `Moves to “${stageId}”` }));
    else if (fieldKey) out.push(at({ kind: "field", field_key: fieldKey, ...(value ? { value } : {}), label: text(explicit.label) || `Sets ${fieldKey} to “${value}”` }, pinnedFieldValue(raw.conditions, fieldKey) || from));
    else if (text(explicit.template_id)) out.push(at({ kind: "pipeline", template_id: text(explicit.template_id), label: text(explicit.label) || `Starts “${nameOf(text(explicit.template_id)) || text(explicit.template_id)}”` }));
  }
  return out;
}

function readScopeTemplateEntries(orgId: string, branchId: string, template: ScopeTemplate): Found[] {
  const found: Found[] = [];
  const prefix = scopeKey(branchId, template.id);
  const group = (stage: JsonObject | null) => ({ id: `pipeline:${template.id}`, kind: "pipeline" as const, label: template.name || template.id,
    ...(stage ? { stage_id: text(stage.id), stage_title: text(stage.title) } : {}) });
  const originOf = (node: JsonObject): Origin => text(crmMark(node).id) ? "crm"
    : template.library ? "platform_default" : text(object(template.metadata).origin) as Origin || "unknown";
  const location = { template_id: template.id, template_name: template.name, template_revision: template.version, branch_id: branchId };
  // CRM automations saved on every stage are one entry: the first node found speaks for all of them.
  const crmAllStages = new Map<string, Found>();
  const finishing = stageFinishing(template);

  walkTemplate(template.definition, ({ node, nodeId, title, isPlan, stage }) => {
    const nodeLabel = isPlan ? `the ${template.name || "scope"}` : `“${title}”`;
    const hookWhen = (hook: string) => {
      if (!isPlan && isStage(node) && STAGE_HOOK_WORDS[hook]) return `When a lead ${STAGE_HOOK_WORDS[hook]} ${nodeLabel}`;
      if (HOOK_WORDS[hook]) return `When ${nodeLabel} ${HOOK_WORDS[hook]}`;
      return `${eventWhen(hook)} on ${nodeLabel}`;
    };
    const edit = { where: (text(crmMark(node).id) ? "crm_automation" : "project_scopes") as EditWhere, template_id: template.id, node_id: nodeId };

    // Bindings: one entry each, leaving out what a sequence compiled to.
    for (const [hook, list] of Object.entries(object(node.automation_bindings))) {
      array(list).forEach((binding, index) => {
        if (compiled(binding)) return;
        const id = text(binding.id) || String(index);
        const automation = text(binding.automation);
        const event = eventForBindingKey(hook, isPlan ? "plan" : "node");
        const when = hook.startsWith("on") ? hookWhen(hook) : eventWhen(hook);
        found.push({
          entry: {
            ...base("scope_binding", `${prefix}:node:${nodeId}:binding:${hook}:${id}`, binding),
            words: words(when, [actionWords(automation, binding.input)], binding.conditions),
            trigger: { kind: hook.startsWith("on") ? "hook" : "event", event, label: when },
            actions: actionsOf([binding]), group: group(stage), topic: topicOf(automation), origin: originOf(node),
            enabled: template.enabled && binding.enabled !== false, edit, revision: template.version,
            ...withMoves(automation === "work.finishItem.v1" && !isPlan && text(object(binding.input).transition || "completed") !== "canceled" ? finishing.byNode(nodeId) : [])
          },
          raw: binding, location: { ...location, node_id: nodeId, node_title: title, hook, binding_id: id },
          write: (patch) => writeTemplate(orgId, branchId, template.id, template.version, (definition) => {
            const list = array(object(findNode(definition, nodeId)?.automation_bindings)[hook]);
            const match = list.find((value, i) => (text(value.id) || String(i)) === id);
            if (!match) throw notFound("automation_not_found", "This automation is no longer there.");
            applyText(match, patch);
          })
        });
      });
    }

    if (isPlan) return;
    const mark = crmMark(node);
    const sequence = object(node.sequence);
    const hasSequence = array(sequence.steps).length > 0;

    // External triggers move a work item; a CRM automation's "stop when they reply" belongs to its sequence.
    array(node.external_triggers).forEach((trigger, index) => {
      if (hasSequence && text(mark.id)) return;
      const id = text(trigger.id) || String(index);
      const event = text(trigger.event);
      const transition = text(trigger.transition || "completed");
      const when = eventWhen(event);
      found.push({
        entry: {
          ...base("scope_trigger", `${prefix}:node:${nodeId}:trigger:${id}`, trigger),
          words: words(when, [`Mark ${nodeLabel} ${transition === "active" ? "started" : transition}`], trigger.conditions),
          trigger: { kind: "event", event, label: when }, actions: [], group: group(stage), topic: "pipeline", origin: originOf(node),
          enabled: template.enabled && trigger.enabled !== false, edit, revision: template.version, marks: { node_id: nodeId, transition, ...(actsAhead(trigger) ? { not_reached: true as const } : {}) },
          ...withMoves(["completed", "skipped", "canceled"].includes(transition) ? finishing.byEvent(nodeId, trigger) : [])
        },
        raw: trigger, location: { ...location, node_id: nodeId, node_title: title, trigger_id: id },
        write: (patch) => { noSwitch(patch, "The engine runs every trigger on a work item; change the work item instead."); return writeTemplate(orgId, branchId, template.id, template.version, (definition) => {
          const match = array(findNode(definition, nodeId)?.external_triggers).find((value, i) => (text(value.id) || String(i)) === id);
          if (!match) throw notFound("automation_not_found", "This automation is no longer there.");
          applyText(match, patch);
        }); }
      });
    });

    array(node.timers).forEach((timer, index) => {
      if (compiled(timer)) return;
      const id = text(timer.id) || String(index);
      const minutes = Math.max(0, Number(timer.offset_minutes) || 0);
      const when = `${minutes ? `${upperFirst(durationWords(minutes))} after` : "When"} ${nodeLabel} ${HOOK_WORDS[`on${upperFirst(text(timer.anchor || "ready"))}`] || "becomes ready"}`;
      // A timer's actions are the node's onTimer bindings for it.
      const timerActions = array(object(node.automation_bindings).onTimer).filter((binding) => !compiled(binding));
      found.push({
        entry: {
          ...base("scope_timer", `${prefix}:node:${nodeId}:timer:${id}`, timer),
          words: words(when, timerActions.length ? timerActions.map((binding) => actionWords(text(binding.automation), binding.input)) : ["Set off this work item's timer actions"], {}),
          trigger: { kind: "timer", event: "work.node.timer", label: when }, actions: actionsOf(timerActions), group: group(stage),
          topic: topicOf(text(timerActions[0]?.automation)), origin: originOf(node), enabled: template.enabled && timer.enabled !== false, edit, revision: template.version
        },
        raw: timer, location: { ...location, node_id: nodeId, node_title: title, timer_id: id },
        write: (patch) => writeTemplate(orgId, branchId, template.id, template.version, (definition) => {
          const match = array(findNode(definition, nodeId)?.timers).find((value, i) => (text(value.id) || String(i)) === id);
          if (!match) throw notFound("automation_not_found", "This automation is no longer there.");
          applyText(match, patch);
        })
      });
    });

    if (!hasSequence) return;
    const allStages = mark.all_stages === true && text(mark.id);
    if (allStages && crmAllStages.has(text(mark.id))) {
      const existing = crmAllStages.get(text(mark.id))!;
      (existing.location.stage_ids as string[]).push(text(stage?.id));
      return;
    }
    const steps = describeSequence(node);
    const startWhen = allStages ? "When a lead enters any stage"
      : stage ? `When a lead enters “${text(stage.title)}”` : `When ${nodeLabel} ${text(sequence.start) === "started" ? "starts" : "becomes ready"}`;
    const stepWords = array(sequence.steps).map((step, index) => {
      const after = steps[index]?.after_minutes || 0;
      const lead = index === 0 && !after ? "" : after ? `after ${durationWords(after)}, ` : "then ";
      const acts = array(step.actions).map((action) => lowerFirst(actionWords(text(action.automation), action.input))).join(" and ");
      const only = conditionWords(step.conditions);
      return upperFirst(`${lead}${acts}${only ? ` (if ${only})` : ""}${step.enabled === false ? " (off)" : ""}`);
    });
    const stopsOnReply = array(node.external_triggers).some((trigger) => text(trigger.event) === "communication.received");
    const sourceKey = allStages ? `${prefix}:crm_automation:${text(mark.id)}` : `${prefix}:node:${nodeId}:sequence`;
    const sequenceActions = array(sequence.steps).flatMap((step) => array(step.actions));
    const entryWords: AutomationWords = { when: startWhen, then: stepWords, only_if: "", summary: "" };
    entryWords.summary = `${summaryOf(startWhen, stepWords, "").replace(/\.$/, "")}${stopsOnReply ? "; it stops when the customer replies" : ""}.`;
    const nodeIds = [nodeId];
    const item: Found = {
      entry: {
        // A CRM automation is named on its work item (the editor's Name); a sequence elsewhere names itself.
        ...base("scope_sequence", sourceKey, sequence, { title: text(sequence.title) || (text(mark.id) ? title : ""), description: text(sequence.description), explainer: text(sequence.explainer) }),
        words: entryWords,
        trigger: { kind: "sequence", event: eventForBindingKey(text(sequence.start) === "started" ? "onStarted" : "onReady", "node"), label: startWhen },
        actions: actionsOf(sequenceActions), group: allStages ? { ...group(null) } : group(stage), topic: topicOf(text(sequenceActions[0]?.automation)),
        origin: originOf(node), enabled: template.enabled && sequence.enabled !== false, edit: { ...edit, ...(text(mark.id) ? { crm_automation_id: text(mark.id) } : {}) },
        revision: template.version
      },
      // What the engine runs: the timers and bindings the sequence compiles to.
      raw: { ...node, compiled: (() => { const out = compileNodeSequence(structuredClone(node)); return { timers: array(out.timers).filter(compiled), automation_bindings: Object.fromEntries(Object.entries(object(out.automation_bindings)).map(([hook, list]) => [hook, array(list).filter(compiled)]).filter(([, list]) => (list as JsonObject[]).length)) }; })() },
      location: { ...location, node_id: nodeId, node_title: title, ...(allStages ? { stage_ids: [text(stage?.id)], node_ids: nodeIds } : {}) },
      write: (patch) => writeTemplate(orgId, branchId, template.id, template.version, (definition) => {
        let wrote = 0;
        walkTemplate(definition, ({ node: candidate, nodeId: candidateId, isPlan: plan }) => {
          if (plan) return;
          const same = allStages ? text(crmMark(candidate).id) === text(mark.id) : candidateId === nodeId;
          if (!same || !array(object(candidate.sequence).steps).length) return;
          const target = object(candidate.sequence);
          applyText(target, patch);
          // The CRM editor names the automation by its work item's title: keep the two the same.
          if (text(crmMark(candidate).id) && patch.title !== undefined && text(patch.title)) candidate.title = text(patch.title);
          candidate.sequence = target;
          wrote += 1;
        });
        if (!wrote) throw notFound("automation_not_found", "This automation is no longer there.");
      })
    };
    if (allStages) crmAllStages.set(text(mark.id), item);
    found.push(item);
  });
  found.push(...movementRuleEntries(orgId, branchId, template, group, originOf(object(template.definition.work_plan)), location));
  return found;
}

/**
 * The template's movement rules (work/movement-rules.ts) as entries on the board they lead to: a rule into a stage is
 * in that stage, one into Lost, Cancelled or Won in the pipeline. Their moves are the arrows the map draws from every
 * stage they allow; they run nothing.
 */
function movementRuleEntries(orgId: string, branchId: string, template: ScopeTemplate, group: (stage: JsonObject | null) => AutomationEntry["group"],
  origin: Origin, location: JsonObject): Found[] {
  const stages = templateStageOrder(template.definition);
  const prefix = scopeKey(branchId, template.id);
  return movementRules(template.definition).map((rule): Found => {
    const from = ruleFromStages(rule, stages);
    const when = ruleFromWords(rule, stages);
    const target = targetLabel(rule.to, stages);
    const then = [rule.enforce ? `Refuses a move to ${target} from any other stage` : `Shows where leads reach ${target} from`];
    const to: AutomationMoveTarget = rule.to.kind === "stage" ? { kind: "stage", template_id: template.id, stage_id: rule.to.stage_id, label: `Moves to ${target}` }
      : { kind: rule.to.kind, label: target };
    const stage = rule.to.kind === "stage" ? stages.find((value) => value.id === rule.to.stage_id) : null;
    return {
      entry: {
        ...base("movement_rule", `${prefix}:movement_rule:${rule.id}`, rule as unknown as JsonObject, { title: rule.title || when }),
        words: words(when, then, {}), trigger: { kind: "rule", event: "movement", label: when }, actions: [],
        group: group(stage ? { id: stage.id, title: stage.title } : null), topic: "pipeline", origin,
        enabled: template.enabled && rule.enabled, edit: { where: "project_scopes", template_id: template.id, rule_id: rule.id }, revision: template.version,
        ...withMoves(from.map((id) => ({ from_stage_id: id, to })))
      },
      raw: rule as unknown as JsonObject, location: { ...location, rule_id: rule.id },
      write: (patch) => { noSwitch(patch, "Turn a movement rule off in the scope editor."); return writeTemplate(orgId, branchId, template.id, template.version, (definition) => {
        const plan = object(definition.work_plan), metadata = object(plan.metadata);
        const match = array(metadata.movement_rules).find((value, index) => (text(value.id) || `rule_${index}`) === rule.id);
        if (!match) throw notFound("automation_not_found", "This rule is no longer there.");
        applyText(match, patch);
      }); }
    };
  });
}

/** The kinds of work the organization does, from its company profile: what it picked, else what its kind of company
 * is offered first; null when neither is answered (then nothing is left out for the work it does). */
async function workDone(orgId: string) {
  const { readCompanyProfile } = await import("../company-profile/profile.js");
  const { companyType } = await import("../company-profile/catalog.js");
  const profile = await readCompanyProfile(orgId);
  if (profile.services.length) return { services: new Set(profile.services.map((entry) => entry.id)), work_kinds: new Set(profile.work_kinds), from: "picked" as const };
  const type = profile.company_type ? companyType(profile.company_type) : null;
  if (!type) return null;
  const { serviceOf } = await import("../company-profile/catalog.js");
  const kinds = type.services.map((id) => serviceOf(id)?.work_kind).filter((kind): kind is NonNullable<typeof kind> => !!kind);
  return { services: new Set(type.services), work_kinds: new Set<string>(kinds), from: "company_type" as const, label: type.label.text };
}

/**
 * Why a project scope does not run, or "" when it does: archived; turned off (Settings › Project Scopes); or the board
 * of a kind of work the company does not do (scopes/work-boards.ts: the library's kitchen board for a roofer), or a
 * scope measured only as kinds of work it does not do (company-profile offeredForWorkKinds).
 */
async function scopeActivity(orgId: string) {
  const { SERVICES, serviceOf } = await import("../company-profile/catalog.js");
  const { workBoardFor } = await import("../scopes/work-boards.js");
  const boardServices = new Map<string, string[]>();
  for (const service of SERVICES) { const id = workBoardFor(service.id).id; boardServices.set(id, [...(boardServices.get(id) || []), service.id]); }
  let done: Awaited<ReturnType<typeof workDone>> = null;
  try { done = await workDone(orgId); } catch { /* without a profile nothing is left out for the work it does */ }
  return (template: JsonObject) => {
    if (text(template.status) === "archived") return "This project scope is archived.";
    if (template.enabled === false) return "This project scope is turned off in Settings › Project Scopes.";
    if (!done) return "";
    const definition = object(template.definition);
    const own = text(object(object(definition.metadata).work_board).service);
    const services = own ? [own] : boardServices.get(text(template.id)) || [];
    const why = done.from === "picked" ? "the company profile's kinds of work" : `what a ${lowerFirst(done.label || "company")} does`;
    if (services.length) {
      if (services.some((id) => done!.services.has(id))) return "";
      return `${serviceOf(services[0]!)?.label.text || "This work"} is not one of ${why}.`;
    }
    const measured = Array.isArray(definition.measurement_schema_ids) ? (definition.measurement_schema_ids as unknown[]).map(text).filter(Boolean) : [];
    if (measured.length && done.work_kinds.size && !measured.some((kind) => done!.work_kinds.has(kind))) return `It is for ${measured.join(" and ")} work, which is not one of ${why}.`;
    return "";
  };
}

async function readScopeEntries(orgId: string, branchId: string): Promise<Found[]> {
  const { listScopeTemplates } = await import("../scopes/storage.js");
  const templates = await listScopeTemplates(orgId, branchId, { include_disabled: true, include_archived: true });
  const inactive = await scopeActivity(orgId);
  return templates.flatMap((value) => {
    const definition = object(value.definition);
    const metadata = object(definition.metadata);
    const reason = inactive(value);
    return readScopeTemplateEntries(orgId, branchId, {
      id: text(value.id), name: text(value.name), version: Number(value.version || 0), enabled: value.enabled !== false, definition, metadata,
      library: metadata.preset === true || (!!text(metadata.library_template_id) && !text(metadata.publication_author_id))
    }).map((item) => reason ? { ...item, entry: { ...item.entry, active: false, inactive_reason: reason } } : item);
  });
}

// ── Organization rules ──────────────────────────────────────────────────────

const CONTACT_RULE_PREFIX = "contact_rule_";
const ROUTING_RULE_PREFIX = "crm_routing_";
const NEW_LEAD_PREFIX = "crm_new_lead_";

function ruleWhen(rule: JsonObject) {
  const schedule = object(rule.schedule);
  const date = object(schedule.contact_date);
  if (text(date.field)) {
    const days = Number(date.offset_days) || 0;
    const field = text(date.field) === "birthday" ? "birthday" : `“${text(date.field).replace(/^cf\./, "").replace(/[._]+/g, " ")}” date`;
    const when = days ? `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${days < 0 ? "before" : "after"} each contact's ${field}` : `On each contact's ${field}`;
    return { kind: "schedule" as const, event: "contact.date", label: `${upperFirst(when)}${date.yearly === false ? "" : ", every year"}` };
  }
  if (text(schedule.cron) && (!text(rule.event) || text(rule.event) === "time.cron")) return { kind: "schedule" as const, event: "time.cron", label: cronWords(text(schedule.cron)) };
  return { kind: "event" as const, event: text(rule.event), label: eventWhen(text(rule.event)) };
}

function readRuleEntries(orgId: string, branchId: string, rules: JsonObject[], revision: number, contactRevision: number, routingRevision: number): Found[] {
  return rules.map((rule) => {
    const id = text(rule.id);
    const trigger = ruleWhen(rule);
    const ruleActions = [...(text(rule.automation) ? [{ automation: rule.automation, input: rule.input }] : []), ...array(rule.actions)];
    const thenWords = ruleActions.map((action) => {
      const only = conditionWords(object(action).conditions);
      return `${actionWords(text(object(action).automation), object(action).input)}${only && ruleActions.length > 1 ? ` (if ${only})` : ""}`;
    });
    const isDefault = !!text(rule[LIBRARY_DEFAULT_MARKER]);
    const contact = id.startsWith(CONTACT_RULE_PREFIX), routing = id.startsWith(ROUTING_RULE_PREFIX), newLead = id.startsWith(NEW_LEAD_PREFIX);
    const event = text(rule.event);
    const kind: GroupKind = newLead || routing || event === "lead.received" ? "new_leads" : contact || event.startsWith("contact.") ? "contacts" : "organization";
    const label = kind === "new_leads" ? "New leads" : kind === "contacts" ? "Contacts" : "Organization";
    const where: EditWhere = contact ? "contact_automations" : routing ? "lead_routing" : newLead ? "crm_automation" : "rules";
    const origin: Origin = isDefault ? "platform_default" : contact || routing || newLead ? "crm" : (text(rule.origin) as Origin) || "unknown";
    // Generated rules are written through the settings they are generated from, so a later save there keeps the words.
    const storeRevision = contact ? contactRevision : routing ? routingRevision : revision;
    const { [LIBRARY_DEFAULT_MARKER]: _marker, ...raw } = rule;
    return {
      entry: {
        ...base("org_rule", `rule:${branchId}:${id}`, rule, { explainer: text(rule.explainer) && text(rule.explainer) !== text(rule.title) ? text(rule.explainer) : "" }),
        words: words(trigger.label, thenWords, rule.conditions), trigger, actions: actionsOf(ruleActions.map(object)),
        group: { id: kind === "organization" ? `organization:${branchId}` : kind, kind, label }, topic: topicOf(text(ruleActions[0] && object(ruleActions[0]).automation)),
        origin, enabled: rule.enabled !== false, edit: { where, rule_id: id, branch_id: branchId }, revision: storeRevision
      },
      raw: raw as JsonObject,
      location: { branch_id: branchId, rule_id: id, module: contact ? "crm_contact_rules" : routing ? "crm_routing" : "automation_rules", revision: storeRevision, platform_default: isDefault },
      write: (patch, auth) => contact ? writeContactRule(orgId, id.slice(CONTACT_RULE_PREFIX.length), storeRevision, patch, auth)
        : routing ? writeRoutingRule(orgId, id.slice(ROUTING_RULE_PREFIX.length), storeRevision, patch, auth)
          : writeOrgRule(orgId, branchId, id, storeRevision, patch)
    };
  });
}

async function writeOrgRule(orgId: string, branchId: string, ruleId: string, revision: number, patch: TextPatch) {
  const current = await readAutomationRules(orgId, branchId);
  if (current.revision !== revision) throw conflict("automation_changed", "This automation changed since it was read. Reload it.", { revision: current.revision });
  const rules = current.rules.map((rule) => ({ ...rule }));
  const rule = rules.find((entry) => text(entry.id) === ruleId);
  if (!rule) throw notFound("automation_not_found", "This automation is no longer there.");
  applyText(rule, patch);
  // Changed words make a platform default the organization's own rule (the default otherwise follows the library).
  delete rule[LIBRARY_DEFAULT_MARKER];
  // Code in the rules keeps running as whoever saved them last before this.
  const author = await automationRulesAuthor(orgId, branchId);
  await saveAutomationRules(orgId, branchId, { expected_revision: revision, rules }, author ? { authorUserId: author } : {});
}

async function moduleRevision(orgId: string, moduleId: string) {
  try { return Number((await readBranchModule(orgId, "default", moduleId)).revision || 0); }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return 0; throw error; }
}

async function writeContactRule(orgId: string, ruleId: string, revision: number, patch: TextPatch, auth: PlatformAuthContext) {
  const { readContactRules, saveContactRules, CONTACT_RULES_MODULE } = await import("../crm/contact-rules.js");
  if (await moduleRevision(orgId, CONTACT_RULES_MODULE) !== revision) throw conflict("automation_changed", "This automation changed since it was read. Reload it.");
  if (patch.explainer !== undefined) throw badRequest("automation_explainer_generated", "A contact automation's customer-facing words are made from its title.");
  if (patch.title !== undefined && !text(patch.title)) throw badRequest("automation_title_required", "A contact automation needs a title.");
  const settings = await readContactRules(orgId);
  const rule = settings.rules.find((entry) => entry.id === ruleId) as unknown as JsonObject | undefined;
  if (!rule) throw notFound("automation_not_found", "This automation is no longer there.");
  applyText(rule, patch);
  const author = await automationRulesAuthor(orgId, "default");
  await saveContactRules(orgId, settings, author || auth.userId, { expectedRevision: revision });
}

async function writeRoutingRule(orgId: string, key: string, revision: number, patch: TextPatch, auth: PlatformAuthContext) {
  const { readRouting, saveRouting, ROUTING_MODULE } = await import("../crm/routing.js");
  noSwitch(patch, "Lead routing and scoring are turned on and off in Views settings › Who gets leads.");
  if (await moduleRevision(orgId, ROUTING_MODULE) !== revision) throw conflict("automation_changed", "This automation changed since it was read. Reload it.");
  const settings = await readRouting(orgId);
  const texts = { ...settings.texts };
  const own = { ...(texts[key] || {}) } as JsonObject;
  applyText(own, patch);
  if (Object.keys(own).length) texts[key] = own as never; else delete texts[key];
  const author = await automationRulesAuthor(orgId, "default");
  await saveRouting(orgId, { ...settings, texts }, author || auth.userId, { expectedRevision: revision });
}

// ── Intake routing ──────────────────────────────────────────────────────────

async function readIntakeEntries(orgId: string, branchId: string, templateNames: Map<string, string>): Promise<Found[]> {
  const { readIntakeRouting, saveIntakeRouting } = await import("../scopes/router.js");
  const routing = await readIntakeRouting(orgId, branchId) as unknown as JsonObject;
  const revision = Number(routing.revision || 0);
  const formula = text(routing.routing_mode) === "formula";
  const destination = (entry: unknown, templateId: unknown) => text(entry) === "unscoped" || !text(templateId)
    ? "Let it arrive as a new lead with no pipeline" : `Start the “${templateNames.get(text(templateId)) || text(templateId)}” pipeline`;
  const group = { id: "new_leads", kind: "new_leads" as const, label: "New leads" };
  const write = (change: (data: JsonObject) => void) => async () => {
    const current = await readIntakeRouting(orgId, branchId) as unknown as JsonObject;
    if (Number(current.revision || 0) !== revision) throw conflict("automation_changed", "This automation changed since it was read. Reload it.", { revision: Number(current.revision || 0) });
    const { revision: _revision, updated_at: _updated, ...data } = current;
    const next = structuredClone(data) as JsonObject;
    change(next);
    await saveIntakeRouting(orgId, branchId, { expected_revision: revision, data: next });
  };
  const when = "When a new lead arrives";
  const entries: Found[] = array(routing.rules).map((rule) => {
    const id = text(rule.id);
    const conditions = array(object(rule.formula).conditions).length ? { match: object(rule.formula).match, rules: object(rule.formula).conditions } : rule.conditions;
    return {
      entry: {
        ...base("intake_routing", `intake:${branchId}:rule:${id}`, rule),
        words: words(when, [destination(rule.entry, rule.template_id)], conditions),
        trigger: { kind: "routing", event: "lead.received", label: when }, actions: [], group, topic: "pipeline", origin: "unknown",
        enabled: formula && rule.enabled !== false, edit: { where: "lead_routing", rule_id: id, branch_id: branchId }, revision
      },
      raw: rule, location: { branch_id: branchId, module: "intake_routing", revision, routing_mode: text(routing.routing_mode) },
      write: (patch) => write((data) => {
        const target = array(data.rules).find((value) => text(value.id) === id);
        if (!target) throw notFound("automation_not_found", "This automation is no longer there.");
        if (patch.explainer !== undefined) throw badRequest("automation_explainer_unsupported", "Lead routing has no customer-facing words.");
        applyText(target, patch);
      })()
    };
  });
  const defaultWords = words(formula && array(routing.rules).length ? "When a new lead arrives and no routing rule matches" : when, [destination(routing.default_entry, routing.default_template_id)], {});
  entries.push({
    entry: {
      ...base("intake_routing", `intake:${branchId}:default`, routing, { title: text(routing.default_title), description: text(routing.default_description), explainer: "" }),
      words: defaultWords, trigger: { kind: "routing", event: "lead.received", label: defaultWords.when }, actions: [], group, topic: "pipeline", origin: "unknown",
      enabled: true, edit: { where: "lead_routing", branch_id: branchId }, revision
    },
    raw: { default_entry: routing.default_entry, default_template_id: routing.default_template_id, default_title: routing.default_title ?? "", default_description: routing.default_description ?? "" },
    location: { branch_id: branchId, module: "intake_routing", revision },
    write: (patch) => write((data) => {
      if (patch.explainer !== undefined) throw badRequest("automation_explainer_unsupported", "Lead routing has no customer-facing words.");
      noSwitch(patch, "Where leads go when no rule matches is always on; change where they go instead.");
      const own: JsonObject = { title: data.default_title, description: data.default_description };
      applyText(own, patch);
      data.default_title = text(own.title);
      data.default_description = text(own.description);
    })()
  });
  return entries;
}

// ── Flows ───────────────────────────────────────────────────────────────────

async function readFlowEntries(orgId: string): Promise<Found[]> {
  const storage = await import("../flows/storage.js");
  const service = await import("../flows/service.js");
  const { libraryEntries } = await import("../config-library/library.js");
  const heads = await storage.listHeads(orgId);
  const flows: Array<{ id: string; name: string; version: number; latest: number; definition: JsonObject; library: boolean; inactive: string }> = [];
  for (const head of heads) {
    // What runs is the published version; a flow with only drafts has nothing that runs yet, and an archived flow
    // runs nothing. Those are read from their latest version and marked inactive.
    const shown = head.archived || !head.published_version ? head.latest_version : head.published_version;
    const inactive = head.archived ? "This flow is archived." : !head.published_version ? "This flow has not been published." : "";
    const version = shown ? await storage.readVersion(orgId, head.id, shown) : null;
    if (!version) continue;
    try { flows.push({ id: head.id, name: version.name, version: shown, latest: head.latest_version, definition: service.parseFlow(version.definition) as unknown as JsonObject, library: false, inactive }); }
    catch { /* An unreadable stored flow does not hide the others. */ }
  }
  // A platform flow template plays as it is until the organization copies it.
  const own = new Set(heads.map((head) => head.id));
  for (const entry of libraryEntries<JsonObject>(service.FLOW_TEMPLATE_KIND)) {
    if (own.has(entry.id) || entry.data.plays !== true) continue;
    const template = service.templateFlow(entry.id);
    if (template) flows.push({ id: entry.id, name: template.name, version: 0, latest: 0, definition: template.definition as unknown as JsonObject, library: true, inactive: "" });
  }
  return flows.flatMap((flow) => array(flow.definition.outcomes).filter((outcome) => array(outcome.effects).length).map((outcome): Found => {
    const id = text(outcome.id);
    const when = `When the flow “${flow.name}” ends with “${text(outcome.label) || id}”`;
    const effects = array(outcome.effects);
    const thenWords = effects.map((effect) => { const only = conditionWords(effect.when); return `${actionWords(text(effect.automation), effect.input)}${only ? ` (if ${only})` : ""}`; });
    return {
      entry: {
        ...base("flow_effect", `flow:${flow.id}:outcome:${id}`, outcome, { explainer: effects.map((effect) => text(effect.explainer)).filter(Boolean).join(" ") }),
        words: words(when, thenWords, {}), trigger: { kind: "outcome", event: "flow.run.completed", label: when }, actions: actionsOf(effects),
        group: { id: `flow:${flow.id}`, kind: "flows", label: flow.name || flow.id }, topic: topicOf(text(effects[0]?.automation)),
        origin: flow.library ? "platform_default" : "unknown", enabled: true, edit: { where: "flows", flow_id: flow.id, outcome_id: id }, revision: flow.latest,
        ...(flow.inactive ? { active: false, inactive_reason: flow.inactive } : {})
      },
      raw: outcome, location: { flow_id: flow.id, flow_name: flow.name, flow_version: flow.version, latest_version: flow.latest, platform_template: flow.library },
      write: async (patch, auth) => {
        // A new version of the flow with only these words changed; it plays at once if the flow had no newer draft.
        noSwitch(patch, "A flow outcome's effects run whenever the outcome is chosen; remove them in the flow editor to stop them.");
        // Saving a version brings an archived flow back; its words wait until someone restores it.
        if (flow.inactive && (await storage.readHead(orgId, flow.id))?.archived) throw badRequest("automation_inactive", "This flow is archived. Restore it in Flows before changing its words.");
        const head = await storage.readHead(orgId, flow.id);
        const latest = Number(head?.latest_version || 0);
        if (latest !== flow.latest) throw conflict("automation_changed", "This flow changed since it was read. Reload it.", { revision: latest });
        const current = flow.library && !head ? service.templateFlow(flow.id) : await service.readFlow(orgId, flow.id, { version: latest });
        if (!current) throw notFound("automation_not_found", "This flow is no longer there.");
        const definition = structuredClone(current.definition) as unknown as JsonObject;
        const target = array(definition.outcomes).find((value) => text(value.id) === id);
        if (!target) throw notFound("automation_not_found", "This outcome is no longer there.");
        if (patch.explainer !== undefined) {
          // The customer-facing words of an outcome are its effects' explainers: the first carries them.
          const first = array(target.effects)[0];
          if (first) { if (text(patch.explainer)) first.explainer = text(patch.explainer); else first.explainer = ""; }
        }
        applyText(target, { title: patch.title, description: patch.description });
        await service.saveFlow(auth, { id: flow.id, definition, publish: !head || head.latest_version === head.published_version, expected_version: latest });
      }
    };
  }));
}

// ── Connections ─────────────────────────────────────────────────────────────

async function readConnectionEntries(orgId: string): Promise<Found[]> {
  const storage = await import("../integrations/storage.js");
  const automations = await storage.list(orgId, "automation");
  return automations.map((automation): Found => {
    const id = text(automation.id);
    const events = Array.isArray(automation.events) ? automation.events.map(text).filter(Boolean) : [];
    const interval = Number(automation.intervalSeconds || 0);
    const when = events.length ? events.map(eventWhen).join(", or ") : interval ? `Every ${durationWords(Math.max(1, Math.round(interval / 60)))}` : "When it is run";
    const connections = Array.isArray(automation.connections) ? automation.connections.map(text) : [];
    const { revision: _revision, id: _id, ...raw } = automation as JsonObject;
    return {
      entry: {
        ...base("connection", `connection:${id}`, automation),
        words: words(when, [`Run the connection's code${text(automation.title) ? ` “${clip(text(automation.title))}”` : ""}`], automation.conditions),
        trigger: { kind: events.length ? "event" : "schedule", event: events[0] || "", label: when },
        actions: [{ automation: "connection.code", title: "Run connection code" }], group: { id: `connection:${connections[0] || "none"}`, kind: "connections", label: connections[0] || "Connections" },
        topic: "other", origin: "assistant", enabled: automation.enabled === true, edit: { where: "connections", automation_id: id, connection_id: connections[0] || "" },
        revision: Number(automation.revision || 0)
      },
      raw: raw as JsonObject, location: { automation_id: id, connections, revision: Number(automation.revision || 0) },
      write: async (patch, auth) => {
        const current = await storage.read(orgId, "automation", id);
        if (!current) throw notFound("automation_not_found", "This automation is no longer there.");
        if (Number(current.revision || 0) !== Number(automation.revision || 0)) throw conflict("automation_changed", "This automation changed since it was read. Reload it.", { revision: Number(current.revision || 0) });
        if (patch.title !== undefined && !text(patch.title)) throw badRequest("automation_title_required", "A connection automation needs a title.");
        if (patch.enabled !== undefined) {
          // Switching it on or off goes through the connection's own save, with its checks (connections, trigger).
          const { saveAutomation } = await import("../integrations/jobs.js");
          const { automationSchema } = await import("../integrations/contracts.js");
          const fields = Object.keys(automationSchema.shape).filter((key) => key !== "expectedRevision" && current[key] !== undefined);
          const input: JsonObject = Object.fromEntries(fields.map((key) => [key, current[key]]));
          applyText(input, patch);
          await saveAutomation(auth, { ...input, id, expectedRevision: Number(current.revision || 0) });
          return;
        }
        const { revision, id: _ignored, ...value } = current;
        applyText(value, patch);
        // The code's version hash covers source, bindings and settings only: words change nothing that runs.
        await storage.save(orgId, "automation", id, { ...value, updatedAt: new Date().toISOString() }, Number(revision || 0));
      }
    };
  });
}

// ── Scheduled actions ───────────────────────────────────────────────────────

/** The registered automation that does what each schedulable list action does, for its topic and catalog entry. */
const SCHEDULED_ACTION_AUTOMATION: Record<string, string> = { text: "communications.sendSms.v1", email: "communications.sendEmail.v1", todo: "work.createTodo.v1" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function clockWords(time: string) {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
/** "On December 25, 2026 at 9:00 AM" or "Every year on December 25 at 9:00 AM", in the schedule's own zone. */
export function scheduleWhenWords(when: JsonObject, timeZone: string) {
  const yearly = object(when.yearly);
  if (Number(yearly.month)) return `Every year on ${MONTHS[Number(yearly.month) - 1]} ${Number(yearly.day)} at ${clockWords(text(yearly.time) || "00:00")}`;
  const at = new Date(text(when.at));
  if (!Number.isFinite(at.getTime())) return "Once";
  const zone = timeZone || "UTC";
  try { return `On ${new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "long", day: "numeric", year: "numeric" }).format(at)} at ${new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(at)}`; }
  catch { return `On ${at.toISOString().slice(0, 16).replace("T", " ")} UTC`; }
}
export function scheduledThen(actionId: string, input: JsonObject, audienceName: string, audienceKind = "view") {
  const who = audienceKind === "project" ? (audienceName ? `the lead “${clip(audienceName)}”` : "one lead")
    : audienceName ? `everyone in the view “${clip(audienceName)}”` : "everyone in the view";
  if (audienceKind === "broadcast") return `Send the prepared ${actionId === "email" ? "email" : "text"} blast to the people chosen for it`;
  if (actionId === "text") return `Text ${who}${shown(input.template, ": ")}`;
  if (actionId === "email") return `Email ${who}${shown(input.subject, ": ")}`;
  if (actionId === "todo") return `Add a to-do about each of ${who}${shown(input.title, ": ")}`;
  if (actionId === "post") return `Remind whoever planned it to publish a post${shown(input.text, ": ")}`;
  return `Run “${actionId}” on ${who}`;
}
const FREQUENCY_WORDS: Record<string, [string, string]> = { daily: ["day", "days"], weekly: ["week", "weeks"], monthly: ["month", "months"], yearly: ["year", "years"] };
/** When a scheduled action runs, in words: its repeat, or that it is one event on the schedule. */
export function repeatWords(repeat: JsonObject | null) {
  const frequency = FREQUENCY_WORDS[text(repeat?.frequency)];
  if (!repeat || !frequency) return "Once, at its event on the schedule";
  const interval = Math.max(1, Number(repeat.interval) || 1);
  return `Every ${interval > 1 ? `${interval} ${frequency[1]}` : frequency[0]}${text(repeat.until) ? `, until ${text(repeat.until)}` : ""}, at its events on the schedule`;
}

/** Scheduled actions (scheduling/actions.ts): action events on the schedule; group = their view, or their layer. Title, description and enabled write through its own writer. */
async function readScheduledActionEntries(orgId: string): Promise<Found[]> {
  const { scheduleActionsForInventory, describeScheduleAction } = await import("../scheduling/actions.js");
  return (await scheduleActionsForInventory(orgId)).map((item): Found => {
    const when = repeatWords(item.repeat as unknown as JsonObject | null);
    const automation = SCHEDULED_ACTION_AUTOMATION[item.action_id] || "";
    const viewId = item.audience.kind === "view" ? item.audience.view_id : "";
    const viewGone = !!viewId && !item.view_name;
    const group = viewId ? { id: `view:${viewId}`, kind: "view" as const, label: item.view_name || "A removed view" } : { id: `layer:${item.layer_id}`, kind: "organization" as const, label: "Scheduled actions" };
    return {
      entry: {
        ...base("scheduled_action", `scheduled_action:${item.id}`, item as unknown as JsonObject, { title: item.title || item.label }),
        words: words(when, [scheduledThen(item.action_id, item.input, item.view_name, item.audience.kind)], {}),
        trigger: { kind: "schedule", event: "", label: when },
        actions: automation ? actionsOf([{ automation }]) : [],
        group,
        topic: automation ? topicOf(automation) : "other", origin: "person", enabled: item.enabled,
        ...(viewGone ? { active: false, inactive_reason: "Its view was removed." } : {}),
        edit: { where: "crm_schedule", schedule_id: item.id, ...(viewId ? { view_id: viewId } : {}) }, revision: item.revision
      },
      raw: { ...(item as unknown as JsonObject) }, location: { schedule_id: item.id, revision: item.revision },
      write: async (patch, auth) => {
        if (patch.explainer !== undefined) throw badRequest("automation_explainer_unsupported", "A scheduled action has no customer-facing words.");
        if (patch.title !== undefined && !text(patch.title)) throw badRequest("automation_title_required", "A scheduled action needs a title.");
        await describeScheduleAction(auth, item.id, item.revision, { title: patch.title, description: patch.description, enabled: patch.enabled });
      }
    };
  });
}

// ── The inventory ───────────────────────────────────────────────────────────

/** Every automation found for an organization and branch, refs assigned. Unreadable sources are reported, not fatal. */
/** What the organization calls the ids automations name: its scope templates, document templates and flows. */
async function readNames(orgId: string, branchId: string): Promise<Names> {
  const names: Names = new Map();
  const add = (id: unknown, name: unknown) => { if (text(id) && text(name) && !names.has(text(id))) names.set(text(id), text(name)); };
  try { const { listScopeTemplates } = await import("../scopes/storage.js"); for (const t of await listScopeTemplates(orgId, branchId, { include_disabled: true })) add(t.id, t.name); } catch { /* names only */ }
  try {
    const { readWorkConfiguration } = await import("../work/config.js");
    for (const outcome of array(object((await readWorkConfiguration(orgId, branchId)).follow_ups).outcomes)) add(`outcome:${text(outcome.id)}`, outcome.label);
  } catch { /* names only */ }
  try { const { listDocumentTemplates } = await import("../documents/storage.js"); for (const t of await listDocumentTemplates(orgId)) add(t.id, t.name || t.title); } catch { /* names only */ }
  try {
    const { libraryEntries } = await import("../config-library/library.js");
    for (const entry of libraryEntries<JsonObject>("document_template")) add(entry.id, entry.data.name || entry.data.title);
  } catch { /* names only */ }
  try { const { listHeads, readVersion } = await import("../flows/storage.js"); for (const head of await listHeads(orgId)) add(head.id, (await readVersion(orgId, head.id, head.latest_version))?.name); } catch { /* names only */ }
  return names;
}

async function collect(orgId: string, branchId: string) {
  const names = await readNames(orgId, branchId);
  return withAutomationNames(names, () => collectNamed(orgId, branchId, names));
}

async function collectNamed(orgId: string, branchId: string, names: Names) {
  const errors: Array<{ source: string; message: string }> = [];
  const guard = async (source: string, read: () => Promise<Found[]>) => {
    try { return await read(); }
    catch (error) { errors.push({ source, message: String((error as Error)?.message || error) }); return [] as Found[]; }
  };
  const scope = await guard("scope", () => readScopeEntries(orgId, branchId));
  const templateNames = names;
  const rules = await guard("org_rule", async () => {
    const { rules: list, revision } = await readAutomationRules(orgId, branchId);
    const { CONTACT_RULES_MODULE } = await import("../crm/contact-rules.js");
    const { ROUTING_MODULE } = await import("../crm/routing.js");
    return readRuleEntries(orgId, branchId, list, revision, await moduleRevision(orgId, CONTACT_RULES_MODULE), await moduleRevision(orgId, ROUTING_MODULE));
  });
  const intake = await guard("intake_routing", () => readIntakeEntries(orgId, branchId, templateNames));
  const flows = await guard("flow_effect", () => readFlowEntries(orgId));
  const connections = await guard("connection", () => readConnectionEntries(orgId));
  const scheduled = await guard("scheduled_action", () => readScheduledActionEntries(orgId));
  const found = [...scope, ...rules, ...intake, ...flows, ...connections, ...scheduled];
  // Which flow each list plays, read once: an automation that adds a lead to a list sends it into that list's flow.
  let listFlows = new Map<string, string>();
  try { const { listFlowsByKey } = await import("../comms/call-lists.js"); listFlows = await listFlowsByKey(orgId); }
  catch (error) { errors.push({ source: "lists", message: String((error as Error)?.message || error) }); }
  for (const item of found) {
    const moves = [...(item.entry.moves || []), ...actionMoves(item.entry, item.raw)];
    if (moves.length) item.entry.moves = moves; else delete item.entry.moves;
    const plays = actionPlays(item.entry.source, item.raw, listFlows);
    if (plays.length) item.entry.plays = plays;
  }
  const refs = assignRefs(found.map((item) => item.entry.source_key));
  return { found: found.map((item, index) => ({ ...item, ref: refs[index]! })), errors };
}

const entryOf = (item: Found & { ref: string }): AutomationEntry => ({ ref: item.ref, ...item.entry });

export type InventoryFilter = { group?: string; stage?: string; topic?: string; missing?: string; text?: string; source?: string; template_id?: string; include_inactive?: boolean; messages?: boolean };

/** Entries the filter keeps. Inactive entries only with `include_inactive`. */
export function filterEntries(entries: AutomationEntry[], filter: InventoryFilter = {}) {
  const needle = text(filter.text).toLowerCase();
  return entries.filter((entry) => (filter.include_inactive || entry.active)
    && (!filter.group || entry.group.id === filter.group || entry.group.kind === filter.group)
    && (!filter.stage || entry.group.stage_id === filter.stage)
    && (!filter.topic || entry.topic === filter.topic)
    && (!filter.messages || entry.actions.some((action) => action.message))
    && (!filter.source || entry.source === filter.source)
    && (!filter.template_id || entry.edit.template_id === filter.template_id)
    && (!filter.missing || (filter.missing === "any" ? entry.missing.length > 0 : entry.missing.includes(filter.missing as "title" | "description")))
    && (!needle || [entry.ref, entry.title, entry.description, entry.explainer, entry.words.summary, entry.group.label].some((value) => value.toLowerCase().includes(needle))));
}

type GroupFacet = { id: string; kind: GroupKind; label: string; count: number; stages: Array<{ id: string; title: string; count: number }> };
/** Every group (pipeline, contacts, flow, connection ...) with its stages, in the order first found, with counts. */
function groupFacets(entries: AutomationEntry[]): GroupFacet[] {
  const groups = new Map<string, GroupFacet>();
  for (const entry of entries) {
    const group = groups.get(entry.group.id) || { id: entry.group.id, kind: entry.group.kind, label: entry.group.label, count: 0, stages: [] };
    group.count += 1;
    if (entry.group.stage_id) {
      const stage = group.stages.find((value) => value.id === entry.group.stage_id);
      if (stage) stage.count += 1; else group.stages.push({ id: entry.group.stage_id, title: entry.group.stage_title || entry.group.stage_id, count: 1 });
    }
    groups.set(group.id, group);
  }
  return [...groups.values()];
}

/**
 * `GET .../inventory`: the entries the filter keeps, with counts of them (by source, group kind, group, topic, what is
 * missing), and `facets`: the same groups (with their stages) and topics counted over every entry the list could show
 * (active, or all with `include_inactive`) whatever the other filters, for a filter bar.
 */
export async function readAutomationInventory(orgId: string, branchId = "default", filter: InventoryFilter = {}) {
  const { found, errors } = await collect(orgId, branchId || "default");
  const all = found.map(entryOf);
  // The messages themselves go only to a read that asks for them (Templates › Messages).
  const entries = filterEntries(all, filter).map((entry) => filter.messages ? entry : { ...entry, actions: entry.actions.map(({ message: _message, ...action }) => action) });
  const shown = filterEntries(all, { include_inactive: filter.include_inactive });
  const tally = (list: AutomationEntry[], key: (entry: AutomationEntry) => string) => list.reduce<Record<string, number>>((out, entry) => { const k = key(entry); out[k] = (out[k] || 0) + 1; return out; }, {});
  return {
    entries,
    counts: {
      total: entries.length,
      by_source: Object.fromEntries(AUTOMATION_SOURCES.map((source) => [source, entries.filter((entry) => entry.source === source).length])),
      by_group: tally(entries, (entry) => entry.group.kind),
      by_group_id: tally(entries, (entry) => entry.group.id),
      by_topic: tally(entries, (entry) => entry.topic),
      missing_title: entries.filter((entry) => entry.missing.includes("title")).length,
      missing_description: entries.filter((entry) => entry.missing.includes("description")).length,
      enabled: entries.filter((entry) => entry.enabled).length,
      /** How many entries are left out as inactive (or, with include_inactive, shown as inactive). */
      inactive: all.filter((entry) => !entry.active).length
    },
    facets: { groups: groupFacets(shown), topics: tally(shown, (entry) => entry.topic), sources: tally(shown, (entry) => entry.source) },
    ...(errors.length ? { errors } : {}),
    generated_at: new Date().toISOString()
  };
}

/** Every active entry, refs assigned, with no counts or facets: for readers such as the CRM's pipeline map. */
export async function readAutomationEntries(orgId: string, branchId = "default") {
  const { found } = await collect(orgId, branchId || "default");
  return filterEntries(found.map(entryOf));
}

function resolve(found: Array<Found & { ref: string }>, ref: string) {
  const wanted = normalizeRef(ref);
  if (!/^[A-Z2-7]{4,}$/.test(wanted)) throw badRequest("automation_ref_invalid", "An automation ref looks like A-7K3Q.");
  const exact = found.find((item) => normalizeRef(item.ref) === wanted);
  if (exact) return exact;
  // A ref read before a collision made it longer still names its entry while it is the only one it fits.
  const matches = found.filter((item) => refHash(item.entry.source_key).startsWith(wanted));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw conflict("automation_ref_ambiguous", `More than one automation starts with A-${wanted}; use the longer ref.`, { refs: matches.map((item) => item.ref) });
  throw notFound("automation_not_found", `No automation is A-${wanted}.`);
}

/** `GET .../inventory/:ref`: the entry with its declaration, catalog entries, location and handler files. */
export async function readAutomationDetail(orgId: string, branchId: string, ref: string): Promise<AutomationDetail> {
  const { found } = await collect(orgId, branchId || "default");
  const item = resolve(found, ref);
  const entry = entryOf(item);
  const event = entry.trigger.event ? workEventDefinition(entry.trigger.event) : null;
  return {
    ...entry,
    raw: item.raw,
    catalog: {
      actions: entry.actions.map((action) => {
        const catalogEntry = actionCatalogEntry(action.automation);
        return { automation: action.automation, title: action.title, category: catalogEntry?.category || "", internal: catalogEntry?.internal === true,
          input_schema: catalogEntry?.input_schema || null, handler_file: handlerFile(action.automation) };
      }),
      event: event ? { ...(event as unknown as JsonObject), label: EVENT_WORDS[event.name] || eventLabel(event.name) } : null
    },
    location: item.location
  };
}

/**
 * `PATCH .../inventory/:ref`: writes `title`, `description`, `explainer` (an empty string clears one) and `enabled` through the
 * store's own writer, and nothing else. `expected_revision` is the entry's `revision`; another value is a 409.
 */
export async function describeAutomation(auth: PlatformAuthContext, branchId: string, ref: string, patchValue: unknown) {
  const patch = object(patchValue);
  // `revision` is accepted as another name for `expected_revision` (what the entry calls it).
  if (patch.expected_revision === undefined && patch.revision !== undefined) patch.expected_revision = patch.revision;
  const allowed = new Set(["title", "description", "explainer", "enabled", "expected_revision", "revision"]);
  const unknown = Object.keys(patch).filter((key) => !allowed.has(key));
  if (unknown.length) throw badRequest("automation_patch_fields", `Only title, description, explainer and enabled can be changed here (not ${unknown.join(", ")}).`);
  const texts: TextPatch = {};
  for (const field of ["title", "description", "explainer"] as const) {
    if (patch[field] === undefined || patch[field] === null) continue;
    if (typeof patch[field] !== "string") throw badRequest("automation_patch_type", `${field} must be text.`);
    const value = text(patch[field]);
    if (value.length > (field === "title" ? 300 : field === "explainer" ? 2000 : 4000)) throw badRequest("automation_patch_length", `${field} is too long.`);
    texts[field] = value;
  }
  if (patch.enabled !== undefined && patch.enabled !== null) {
    if (typeof patch.enabled !== "boolean") throw badRequest("automation_patch_type", "enabled must be true or false.");
    texts.enabled = patch.enabled;
  }
  if (!Object.keys(texts).length) throw badRequest("automation_patch_empty", "Send a title, description, explainer or enabled.");
  const { found } = await collect(auth.orgId, branchId || "default");
  const item = resolve(found, ref);
  if (patch.expected_revision === undefined || patch.expected_revision === null || !Number.isFinite(Number(patch.expected_revision))) {
    throw badRequest("automation_revision_required", "Send the revision you read as expected_revision.");
  }
  if (Number(patch.expected_revision) !== item.entry.revision) {
    throw conflict("automation_changed", "This automation changed since it was read. Reload it.", { revision: item.entry.revision });
  }
  await item.write(texts, auth);
  return readAutomationDetail(auth.orgId, branchId, item.ref);
}
