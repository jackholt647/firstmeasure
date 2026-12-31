import { badRequest } from "../platform/errors.js";
import { safeFetch, SafeFetchError } from "../platform/security/safe-fetch.js";

/** What the site's own headers say about being shown inside another site's page. */
export function letsItselfIn(headers: Record<string, unknown>) {
  const header = (name: string) => String(headers[name] ?? "").toLowerCase(), ancestors = /frame-ancestors([^;]*)/.exec(header("content-security-policy"))?.[1]?.trim();
  // frame-ancestors wins where a site sends both, as browsers do.
  return ancestors !== undefined ? ancestors.split(/\s+/).some((source) => source === "*" || source === "https:") : !/deny|sameorigin|allow-from/.test(header("x-frame-options"));
}

/**
 * Whether a site lets itself be shown inside another page (`doc.web_page`): what its own X-Frame-Options and
 * frame-ancestors say. A site that says no is shown as a link; nothing here gets round it.
 */
export async function embedAnswer(raw: string): Promise<{ url: string; embed: "yes" | "no"; title: string }> {
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`); } catch { throw badRequest("embed_url", "That is not a web address."); }
  // A customer's page is https: an http page inside it would not be drawn.
  if (url.protocol === "http:") url.protocol = "https:";
  try {
    const answer = await safeFetch(url.href, { maxBytes: 512 * 1024, timeoutMs: 8000, headers: { accept: "text/html,*/*;q=.8" }, headersOnly: true });
    return { url: answer.url, embed: letsItselfIn(answer.headers) && answer.status < 400 ? "yes" : "no", title: new URL(answer.url).hostname.replace(/^www\./, "") };
  } catch (error) {
    if (error instanceof SafeFetchError) throw badRequest("embed_unreachable", error.message);
    throw badRequest("embed_unreachable", "That page did not answer.");
  }
}
