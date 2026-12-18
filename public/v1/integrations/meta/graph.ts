import { badRequest, conflict } from "../../platform/errors.js";
import type { Obj } from "../contracts.js";
import { requestExternal } from "../transport.js";
import { META_GRAPH } from "./apps.js";

// Calls to Meta's Graph APIs (graph.facebook.com, graph-video.facebook.com, graph.threads.net). Tokens go in the
// form body or query, never in a log; Meta's own error text is not passed on, only what the person can act on.

export type GraphHost = "facebook" | "video" | "threads";
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});

/** Meta's answer when a token no longer works (expired, revoked, password changed): reconnect. */
export class MetaReconnect extends Error {}

function url(host: GraphHost, path: string) {
  const base = META_GRAPH[host];
  // Threads paths carry their own version; Facebook's take the pinned one.
  return host === "threads" ? `${base}/v1.0/${path.replace(/^\//, "")}` : `${base}/${META_GRAPH.version}/${path.replace(/^\//, "")}`;
}

export async function graph(host: GraphHost, method: "GET" | "POST" | "DELETE", path: string, params: Record<string, string>, token: string): Promise<Obj> {
  const target = new URL(url(host, path));
  const form = new URLSearchParams({ ...params, access_token: token });
  let response;
  if (method !== "POST") {
    // GET and DELETE carry their parameters in the query: a DELETE body is not sent.
    for (const [k, v] of form) target.searchParams.set(k, v);
    response = await requestExternal(target.href, { method, headers: { Accept: "application/json" }, maxBytes: 2_000_000 });
  } else {
    const body = form.toString();
    response = await requestExternal(target.href, { method, headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "Content-Length": String(Buffer.byteLength(body)) }, body, maxBytes: 2_000_000 });
  }
  let body: Obj = {};
  try { body = object(JSON.parse(response.body || "{}")); } catch { /* not JSON */ }
  if (response.status >= 200 && response.status < 300 && !body.error) return body;
  const error = object(body.error), code = Number(error.code), sub = Number(error.error_subcode);
  if (code === 190 || code === 102 || [458, 459, 460, 463, 464, 467].includes(sub)) throw new MetaReconnect(text(error.message));
  if (code === 10 || code === 200 || (code >= 200 && code < 300)) throw conflict("meta_permission", "Meta did not allow this. Reconnect and allow FirstMate to post for the account.");
  if (code === 4 || code === 17 || code === 32 || code === 613) throw conflict("meta_rate_limited", "Meta is limiting requests right now. Try again in a few minutes.");
  const user = text(error.error_user_msg);
  throw badRequest("meta_refused", user ? `Meta refused the post: ${user.slice(0, 300)}` : "Meta refused the request.");
}
