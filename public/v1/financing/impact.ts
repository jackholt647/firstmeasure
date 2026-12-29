import { env } from "../src/config/env.js";

/**
 * Impact's partner API, read only: the actions (applications, funded loans) our links brought. HTTP Basic with the
 * account's SID and token, which never appear in an error or a log. Impact allows 500 requests an hour on Actions; past
 * our own share of that a call fails like any other, and the notice that needed it is tried again later.
 */
const clean = (value: unknown) => String(value ?? "").trim();
const HOURLY = 400, TIMEOUT_MS = 20_000, PAGES = 20;
let calls: number[] = [];
let pausedUntil = 0;

export const impactApiConfigured = () => !!clean(env.impactAccountSid) && !!clean(env.impactAuthToken);
const actionsPath = () => `/Mediapartners/${encodeURIComponent(clean(env.impactAccountSid))}/Actions`;

async function impactGet(path: string): Promise<Record<string, unknown>> {
  const now = Date.now();
  calls = calls.filter((at) => now - at < 60 * 60_000);
  if (now < pausedUntil || calls.length >= HOURLY) throw new Error("Impact's hourly limit is reached; trying again later.");
  calls.push(now);
  const response = await fetch(`${env.impactApiBase}${path}`, {
    headers: { accept: "application/json", authorization: `Basic ${Buffer.from(`${clean(env.impactAccountSid)}:${clean(env.impactAuthToken)}`).toString("base64")}` },
    redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (response.status === 429) pausedUntil = now + Math.min(3_600, Math.max(30, Number(response.headers.get("retry-after")) || 300)) * 1000;
  if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error(`Impact answered ${response.status}.`); }
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Impact's answer could not be read.");
  return body as Record<string, unknown>;
}

/** One action as Impact has it now. */
export const impactAction = (actionId: string) => impactGet(`${actionsPath()}/${encodeURIComponent(actionId)}`);

const stamp = (at: Date) => `${at.toISOString().slice(0, 19)}Z`;
/** Every action Impact changed between two times, page by page. */
export async function* impactActionsSince(from: Date, through: Date): AsyncGenerator<Record<string, unknown>> {
  let path = `${actionsPath()}?${new URLSearchParams({ StartDate: stamp(from), EndDate: stamp(through), PageSize: "1000" })}`;
  for (let page = 0; path && page < PAGES; page += 1) {
    const body = await impactGet(path);
    for (const action of Array.isArray(body.Actions) ? body.Actions : []) if (action && typeof action === "object") yield action as Record<string, unknown>;
    // Only ever our own account's next page: the address came from outside.
    const next = clean(body["@nextpageuri"]);
    path = next.startsWith(`${actionsPath()}?`) ? next : "";
  }
}

export function resetImpactLimitsForTests() { calls = []; pausedUntil = 0; }
