import { badRequest } from "../platform/errors.js";
import { safeFetch, SafeFetchError } from "../platform/security/safe-fetch.js";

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
    const header = (name: string) => String(answer.headers[name] ?? "").toLowerCase();
    const ancestors = /frame-ancestors([^;]*)/.exec(header("content-security-policy"))?.[1]?.trim();
    // frame-ancestors wins where a site sends both, as browsers do.
    const open = ancestors !== undefined ? ancestors.split(/\s+/).some((source) => source === "*" || source === "https:") : !/deny|sameorigin|allow-from/.test(header("x-frame-options"));
    return { url: answer.url, embed: open && answer.status < 400 ? "yes" : "no", title: new URL(answer.url).hostname.replace(/^www\./, "") };
  } catch (error) {
    if (error instanceof SafeFetchError) throw badRequest("embed_unreachable", error.message);
    throw badRequest("embed_unreachable", "That page did not answer.");
  }
}
