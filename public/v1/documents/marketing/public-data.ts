/**
 * What a marketing piece may say (docs/architecture/marketing-suite.md, "Public data only"). A piece is printed and
 * handed to strangers, so it is not filled in from the job the way a proposal is: it gets this small set of values and
 * nothing else exists for it. A customer, an address, a price or a note cannot be printed because it is never read.
 */
import { readDocument, readOrganization, type JsonObject } from "../../platform/storage.js";
import { mediaPrefix, stockUrl } from "./images.js";

export const MARKETING_TYPE = "marketing";
export const MADE_FROM = ["company", "project", "user"] as const;
export type MadeFrom = (typeof MADE_FROM)[number];
export type PhotoRef = { media_id?: string; url?: string; focal?: { x: number; y: number } };
/** Whom and what a piece is about: only what may be printed. */
export type Subject = { area: string; person: JsonObject | null; photos: Record<string, PhotoRef>; values?: Record<string, string> };

export const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";

export const marketingOf = (definition: unknown): { made_from: MadeFrom; product: string; size: string } => {
  const value = obj(obj(obj(definition).metadata).marketing), from = text(value.made_from) as MadeFrom;
  return { made_from: MADE_FROM.includes(from) ? from : "company", product: text(value.product), size: text(value.size) };
};

export type PhotoSlot = { key: string; label: string; role: string; stock: string };
/** The photos a design asks for: its picture fields, in order. */
export function photoSlots(definition: unknown): PhotoSlot[] {
  return Object.entries(obj(obj(definition).params)).filter(([, def]) => obj(def).type === "media").map(([key, def]) => ({
    key, label: text(obj(def).label) || "Photo", role: text(obj(def).photo_role) || "exterior", stock: text(obj(obj(def).default).url)
  }));
}

// ---- the area ---------------------------------------------------------------------------------------------------

/** The neighborhood or city of a job, never more: no street, number or postal code. Empty when only a street is known. */
export function publicArea(project: JsonObject): string {
  const safe = (value: unknown) => { const words = text(value).split(",")[0]!.trim(); return words && words.length <= 40 && !/\d/.test(words) ? words : ""; };
  const named = safe(project.neighborhood) || safe(project.subdivision) || safe(project.city) || safe(project.locality);
  return named || cityOf(project.address || project.project_address);
}
/** The city in "12 Oak Street, Springfield, OH 45503". */
export function cityOf(address: unknown): string {
  const parts = text(address).split(",").map((part) => part.trim()).filter(Boolean);
  const state = parts.findIndex((part, index) => index > 1 && /^([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)(\s+[A-Z0-9][A-Z0-9 -]{3,9})?$/.test(part) && (/^[A-Z]{2}\b/.test(part) || /\d/.test(part)));
  const city = state > 1 ? parts[state - 1]! : "";
  return city && !/\d/.test(city) && city.length <= 40 ? city : "";
}

// ---- the person ---------------------------------------------------------------------------------------------------

export function publicPerson(id: string, data: JsonObject): JsonObject {
  const profile = obj(data.profile), contact = obj(data.contact);
  const first = (...values: unknown[]) => values.map(text).find(Boolean) || "";
  return {
    id, name: first(data.display_name, data.name, data.full_name, [text(data.first_name), text(data.last_name)].filter(Boolean).join(" ")),
    title: first(data.job_title, data.title, data.position, profile.job_title, profile.title, contact.title),
    phone: first(data.phone, profile.phone, contact.phone), email: first(data.email, contact.email),
    photo: text(profile.avatar_media_id)
  };
}
export async function readPublicPerson(orgId: string, userId: string): Promise<JsonObject | null> {
  const row = await readDocument(orgId, "users", userId).catch(() => null);
  const data = obj(obj(row).data);
  return row && data.deleted !== true ? publicPerson(userId, data) : null;
}

// ---- the company --------------------------------------------------------------------------------------------------

export const ROOF_SERVICES = ["Roof replacement", "Roof repair", "Roof inspections", "Gutters"];
const SERVICE_WORDS: Record<string, string> = { roof_replacement: "Roof replacement", roof_repair: "Roof repair", storm_insurance: "Storm damage repair", commercial_low_slope: "Commercial roofing" };

/** A company's website as a web address, or empty: what a QR code opens. Only its own site, never a page of ours. */
export function websiteAddress(value: unknown): string {
  const words = text(value);
  if (!words) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(words) ? words : `https://${words}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes(".") && !url.username && url.href.length <= 180 ? url.href : "";
  } catch { return ""; }
}

/** Company values every piece may print, with what its design needs to place the logo (`logo_on`, logo.ts) on each background. */
export async function publicCompany(orgId: string, target: "static" | "interactive") {
  const { organizationBranding, organizationLogoUrl, documentScopeEntities, marketingTheme } = await import("../service.js");
  const [branding, entities] = await Promise.all([organizationBranding(orgId), documentScopeEntities(orgId, {}, {})]);
  const org = obj(entities.org);
  const [inline, shown] = await Promise.all([organizationLogoUrl(orgId, branding, org, true), target === "static" ? null : organizationLogoUrl(orgId, branding, org, false)]);
  const logo = target === "static" ? inline : shown || "";
  const site = websiteAddress(org.website);
  const profile = await (await import("../../company-profile/profile.js")).readCompanyProfile(orgId).catch(() => null);
  const entered = (profile?.services || []).map((service) => SERVICE_WORDS[service.id] || service.label);
  const services = (entered.length ? entered : ROOF_SERVICES).slice(0, 6);
  const { theme_vars } = await marketingTheme(orgId, branding);
  const marks = await (await import("./logo.js")).logoMarks(inline, text(theme_vars["--fm-primary"]));
  const paper = marks?.paper.plate || "#ffffff";
  return {
    branding,
    org: {
      name: text(org.name), phone: text(org.phone), email: text(org.email), address: text(org.address), website: site.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""),
      city: cityOf(org.address), branding, logo_url: logo, has_logo: !!logo
    } as JsonObject,
    params: { services, qr_url: site, logo_on: marks as JsonObject | null, logo_paper: paper, name_ink: paper === "#ffffff" ? "color-mix(in oklab, var(--fm-primary) 72%, #0b1220)" : "#ffffff" } as JsonObject
  };
}

// ---- the values ---------------------------------------------------------------------------------------------------

/** Everything a design can print about its subject. Every value is here, empty when it is not known. */
export function subjectParams(orgId: string, definition: JsonObject, subject: Subject): JsonObject {
  const person = subject.person || {};
  const values: JsonObject = {
    area: subject.area, person_name: text(person.name), person_title: text(person.title), person_phone: text(person.phone), person_email: text(person.email),
    person_photo: text(person.photo) ? { media_id: text(person.photo), url: `${mediaPrefix(orgId)}${encodeURIComponent(text(person.photo))}/file` } : null
  };
  for (const slot of photoSlots(definition)) {
    const chosen = subject.photos[slot.key];
    values[slot.key] = chosen?.media_id ? { media_id: chosen.media_id, url: `${mediaPrefix(orgId)}${encodeURIComponent(chosen.media_id)}/file`, ...(chosen.focal ? { focal: chosen.focal } : {}) }
      : { url: stockUrl(chosen?.url || slot.stock), stock: true };
  }
  return values;
}

/** Someone a design is shown with before a person is chosen. */
export const SAMPLE_PERSON: JsonObject = { name: "Jordan Lee", title: "Project Manager", phone: "5550104455", email: "jordan@example.com" };
export const sampleSubject = (definition: JsonObject): Subject => ({ area: "", person: marketingOf(definition).made_from === "user" ? SAMPLE_PERSON : null, photos: {} });

// ---- typed words --------------------------------------------------------------------------------------------------

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9@.]+/g, " ").replace(/\s+/g, " ").trim();
/** What of a job may never be typed onto a public piece: the customer's names, phones, emails and street. */
export function privateWords(project: JsonObject): string[] {
  const people = [obj(project.customer), ...list(project.contacts).map(obj)];
  const names = [project.customer_name, project.resident_name, project.client_name, project.primary_contact_name, ...people.flatMap((one) => [one.name, [text(one.first_name), text(one.last_name)].filter(Boolean).join(" ")])];
  const emails = [project.customer_email, project.email, project.primary_contact_email, project.resident_email, ...people.flatMap((one) => [one.email, ...list(one.emails)])], phones = [project.customer_phone, project.phone, project.primary_contact_phone, project.resident_phone, ...people.flatMap((one) => [one.phone, ...list(one.phones)])];
  const street = text(project.address || project.project_address).split(",")[0]!, road = street.replace(/^\d+\S*\s+/, "");
  return [...new Set([
    ...names.map(text).filter((name) => name.length >= 5 && name.includes(" ")), ...emails.map(text).filter((email) => email.includes("@")),
    ...phones.map((phone) => text(phone).replace(/\D/g, "").slice(-10)).filter((phone) => phone.length === 10),
    ...[street, road].filter((part) => part.length >= 6 && part.includes(" "))
  ])];
}
/** The private words found in what a piece prints. `allowed` are the company's and the card holder's own details. */
export function privateWordsIn(printed: string, project: JsonObject, allowed: unknown[] = []): string[] {
  const own = new Set(allowed.map((value) => squash(text(value))).filter(Boolean)), ownDigits = new Set(allowed.map((value) => text(value).replace(/\D/g, "").slice(-10)).filter((value) => value.length === 10));
  const said = ` ${squash(printed)} `, digits = printed.replace(/[^0-9a-z]+/gi, "");
  return privateWords(project).filter((word) => /^\d{10}$/.test(word) ? !ownDigits.has(word) && digits.includes(word) : !own.has(squash(word)) && said.includes(` ${squash(word)} `));
}
export function printedText(definition: JsonObject): string {
  const out: string[] = [];
  const visit = (node: unknown) => {
    const value = obj(node), props = obj(value.props);
    for (const block of list(props.blocks).map(obj)) out.push(list(block.runs).map((run) => text(obj(run).text) ? String(obj(run).text) : "").join(""));
    for (const row of list(props.rows).map(obj)) for (const cell of list(row.cells).map(obj)) for (const block of list(cell.blocks).map(obj)) out.push(list(block.runs).map((run) => String(obj(run).text ?? "")).join(""));
    if (text(props.text)) out.push(text(props.text));
    const config = obj(props.config); for (const part of ["url", "caption"]) if (text(config[part])) out.push(text(config[part]));
    list(value.children).forEach(visit);
  };
  for (const page of list(definition.pages)) list(obj(page).children).forEach(visit);
  return out.join("\n");
}

export async function organizationName(orgId: string) { return text(obj(await readOrganization(orgId).catch(() => null)).name); }
