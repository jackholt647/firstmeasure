/** Reading stored money documents: plain text, whole cents, a person's date. Shared by everything in financials/. */
import type { JsonObject } from "../platform/storage.js";

export const text = (value: unknown) => String(value ?? "").trim();
export const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const objects = (value: unknown) => array(value).map(object);
export const texts = (value: unknown) => [...new Set(array(value).map(text).filter(Boolean))];
/** Whole cents, never negative; what is not a number is 0. */
export const cents = (value: unknown) => { const n = Math.round(Number(value)); return Number.isFinite(n) && n > 0 ? n : 0; };
export const dollars = (value: unknown) => cents(Number(value) * 100);
export const sum = <T>(items: Iterable<T>, of: (item: T) => number) => { let total = 0; for (const item of items) total += of(item); return total; };

/** A date saved without a time, or as midnight UTC. */
export const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?Z)?$/.test(value);
const formats = new Map<string, Intl.DateTimeFormat>();
/**
 * The day (YYYY-MM-DD) something happened for the people of an organization. A date saved without a time, or as
 * midnight UTC, is that date everywhere; anything else is the day it was in their time zone.
 */
export function dayIn(value: unknown, timeZone: string) {
  const raw = text(value);
  if (!raw) return "";
  if (isDay(raw)) return raw.slice(0, 10);
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return "";
  let format = formats.get(timeZone);
  if (!format) formats.set(timeZone, format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }));
  return format.format(at);
}
/** Days from one date to a later one; negative when `to` is earlier. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** A stored document as one flat object: its data, with the id, revision and times of the document. */
export function view(document: unknown): JsonObject {
  const source = object(document), data = object(source.data);
  return { ...data, id: text(data.id || source.id), revision: Number(source.revision || data.revision || 0), created_at: text(data.created_at || source.created_at), updated_at: text(source.updated_at || data.updated_at) };
}
