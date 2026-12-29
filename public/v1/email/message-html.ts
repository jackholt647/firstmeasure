// A company's message as an email: the words its editor holds (libraries/message-editor/message-format.js) as the plain
// text and the HTML that go out together. The editor draws with the same file, so what is written is what arrives.

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { env } from "../src/config/env.js";

export type MessageLook = { name?: string; logo?: string; primary?: string };
type MessageFormat = {
  protect(value: unknown): string;
  reveal(value: unknown): string;
  plain(text: string): string;
  emailHtml(text: string, look?: MessageLook, options?: { footer?: string }): string;
};
// From this source file, or from the built server's copy of it, one folder deeper (public/v1/dist/email).
const places = ["../../", "../../../"].map((up) => fileURLToPath(new URL(`${up}libraries/message-editor/message-format.js`, import.meta.url)));
const format = createRequire(import.meta.url)(places.find((place) => existsSync(place)) || places[0]!) as MessageFormat;

/** Values to merge into a message: a customer's own words can never become a link, a button or a picture in it. */
export function messageValues<T extends Record<string, unknown>>(values: T): T {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === "string" ? format.protect(value) : value])) as T;
}

/** The merged words (their values from `messageValues`) as `{ text, html }`. Without a link in it, `text` is the words. */
export function messageEmail(merged: string, look: MessageLook = {}, footer = "") {
  const logo = String(look.logo || ""), text = format.plain(merged);
  return {
    text: footer ? `${text}\n\n${footer}` : text,
    html: format.emailHtml(merged, { ...look, logo: logo.startsWith("/") ? `${env.publicBaseUrl.replace(/\/+$/, "")}${logo}` : logo }, { footer })
  };
}

/** The company's name, logo and colour, as its feedback requests carry them. */
export async function messageLook(organizationId: string, branchId = "default"): Promise<MessageLook> {
  const { feedbackBranding } = await import("../feedback/service.js");
  const branding = await feedbackBranding(organizationId, branchId);
  return { name: branding.company_name, logo: branding.logo, primary: branding.colors.primary };
}
