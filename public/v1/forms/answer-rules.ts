import type { JsonObject } from "../platform/storage.js";
import type { FormItem } from "./contracts.js";

/**
 * How one answer to one form block is read (moved out of answers.ts unchanged, so the flow public block kinds,
 * flows/blocks/public.ts, use the same rules without loading the forms module at startup).
 */
const str = (value: unknown, max = 4000) => String(value ?? "").trim().slice(0, max);
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** One answer to one block, as a submission coerces it. */
export function normalizeFormAnswer(item: FormItem, raw: unknown) { return normalize(item, raw); }

function normalize(item: FormItem, raw: unknown): { value?: unknown; error?: string } {
  switch (item.kind) {
    case "contact": {
      const input = obj(raw);
      const value: JsonObject = {};
      for (const key of ["name", "email", "phone"] as const) {
        const field = item.fields[key];
        if (!field.enabled) continue;
        const entry = str(input[key], key === "email" ? 320 : key === "phone" ? 40 : 120);
        if (!entry) {
          if (field.required) return { error: `Enter your ${key === "name" ? "name" : key === "email" ? "email address" : "phone number"}.` };
          continue;
        }
        if (key === "email" && !EMAIL.test(entry)) return { error: "Enter a valid email address." };
        if (key === "phone" && entry.replace(/\D/g, "").length < 7) return { error: "Enter a valid phone number." };
        value[key] = key === "email" ? entry.toLowerCase() : entry;
      }
      return Object.keys(value).length ? { value } : {};
    }
    case "number": {
      if (raw === "" || raw === null || raw === undefined) return {};
      const value = Number(raw);
      if (!Number.isFinite(value)) return { error: "Enter a number." };
      if (item.min !== undefined && value < item.min) return { error: `Enter ${item.min} or more.` };
      if (item.max !== undefined && value > item.max) return { error: `Enter ${item.max} or less.` };
      return { value };
    }
    case "select": {
      const value = str(raw, 80);
      if (!value) return {};
      return item.options.some((option) => option.value === value) ? { value } : { error: "Choose one of the listed options." };
    }
    case "multi_select": {
      const allowed = new Set(item.options.map((option) => option.value));
      const value = [...new Set((Array.isArray(raw) ? raw : raw ? [raw] : []).map((entry) => str(entry, 80)).filter((entry) => allowed.has(entry)))];
      return value.length ? { value } : {};
    }
    case "boolean": {
      // "No" is an answer; only an untouched question is empty.
      if (raw === true || ["true", "1", "yes", "on"].includes(str(raw).toLowerCase())) return { value: true };
      if (raw === false || ["false", "0", "no", "off"].includes(str(raw).toLowerCase())) return { value: false };
      return {};
    }
    case "consent": {
      const value = raw === true || ["true", "1", "yes", "on"].includes(str(raw).toLowerCase());
      return value ? { value } : {};
    }
    case "date": {
      const value = str(raw, 10);
      if (!value) return {};
      return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(new Date(`${value}T12:00:00Z`).getTime()) ? { value } : { error: "Enter a valid date." };
    }
    case "appointment": {
      const start = str(obj(raw).start_at || (typeof raw === "string" ? raw : ""), 40);
      if (!start) return {};
      const date = new Date(start);
      return Number.isFinite(date.getTime()) ? { value: { start_at: date.toISOString() } } : { error: "Choose an appointment time." };
    }
    case "text": {
      const value = str(raw, 300);
      return value ? { value } : {};
    }
    default: {
      const value = str(raw);
      return value ? { value } : {};
    }
  }
}

