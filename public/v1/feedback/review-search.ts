/**
 * Finding a company's public review pages (GP-517, the agentic feedback setup): its Google Business profile from
 * Google Places (the company's name and address), and its pages on other review sites (Yelp, Facebook, BBB, Angi,
 * Houzz, Nextdoor, Trustpilot) from a web search. Only searched when the company's name and address (or at least its
 * city) are known: a search on a name alone finds someone else's business. Nothing is saved: the person picks one
 * (feedback.review_destination.save) or gives their own link.
 *
 * Results are kept a few minutes per organization and query. The agent's search (with what the person told it) is also
 * kept as the organization's latest (`rememberReviewSearch`, the branch module `feedback_review_search`), which the widget
 * shows (feedback-setup.review_profiles): any web node, the same search.
 */
import { env } from "../src/config/env.js";
import { openAIResponseText, requestOpenAIResponse } from "../src/openai/responses.js";
import { readBranchModule, readDocument, readOrganization, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { asObject, cleanText } from "./storage.js";

export type ReviewProfile = {
  site: string; label: string; name: string; address: string; profile_url: string; review_url: string;
  rating: number | null; reviews: number | null; source: "google_places" | "web_search";
};
export type ReviewSearch = {
  status: "found" | "none" | "needs_details" | "unavailable";
  company: { name: string; address: string };
  profiles: ReviewProfile[];
  message: string;
  searched_at: string;
};

const SITES: Record<string, { label: string; host: RegExp }> = {
  google: { label: "Google", host: /(^|\.)google\.[a-z.]+$|(^|\.)g\.page$|(^|\.)goo\.gl$/ },
  yelp: { label: "Yelp", host: /(^|\.)yelp\.[a-z.]+$/ },
  facebook: { label: "Facebook", host: /(^|\.)facebook\.com$|(^|\.)fb\.com$/ },
  bbb: { label: "BBB", host: /(^|\.)bbb\.org$/ },
  angi: { label: "Angi", host: /(^|\.)angi\.com$|(^|\.)angieslist\.com$|(^|\.)homeadvisor\.com$/ },
  houzz: { label: "Houzz", host: /(^|\.)houzz\.[a-z.]+$/ },
  nextdoor: { label: "Nextdoor", host: /(^|\.)nextdoor\.com$/ },
  trustpilot: { label: "Trustpilot", host: /(^|\.)trustpilot\.com$/ }
};
/** Which review site a link is on, or "" for one we do not know. */
export function reviewSiteOf(url: string) {
  try { const host = new URL(url).hostname.toLowerCase(); return Object.entries(SITES).find(([, site]) => site.host.test(host))?.[0] || ""; } catch { return ""; }
}
export const reviewSiteLabel = (site: string) => SITES[site]?.label || "";

const TTL = 10 * 60_000;
const cache = new Map<string, { at: number; value: ReviewSearch }>();

/** The company's name and address as Settings › Company has them (the branch's business address, else the organization's). */
export async function companyIdentity(orgId: string, branchId = "default") {
  const organization = await readOrganization(orgId).catch(() => ({} as JsonObject));
  const branch = await readDocument(orgId, "branch", cleanText(branchId) || "default").catch(() => null);
  const contact = { ...asObject(asObject(organization).contact), ...asObject(asObject(branch?.data).contact) };
  const raw = asObject(contact.business_address || contact.businessAddress);
  const line = (value: unknown) => cleanText(value);
  const structured = [line(raw.address1 || raw.line1 || raw.street), line(raw.city || raw.locality), [line(raw.state || raw.region), line(raw.postal_code || raw.zip)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return {
    name: cleanText(asObject(organization).name),
    address: structured || (typeof contact.address === "string" ? cleanText(contact.address) : ""),
    city: line(raw.city || raw.locality),
    website: cleanText(contact.website || asObject(organization).website)
  };
}

async function googleProfiles(name: string, address: string): Promise<ReviewProfile[]> {
  const key = cleanText(env.googlePlacesApiKey);
  if (!key) return [];
  const find = new URL("https://maps.googleapis.com/maps/api/place/findplacefromtext/json");
  find.searchParams.set("input", `${name} ${address}`.trim());
  find.searchParams.set("inputtype", "textquery");
  find.searchParams.set("fields", "place_id,name,formatted_address");
  find.searchParams.set("key", key);
  const found = asObject(await (await fetch(find, { signal: AbortSignal.timeout(8000) })).json().catch(() => ({})));
  const candidates = (Array.isArray(found.candidates) ? found.candidates : []).map(asObject).slice(0, 3);
  const out: ReviewProfile[] = [];
  for (const candidate of candidates) {
    const placeId = cleanText(candidate.place_id);
    if (!placeId) continue;
    const details = new URL("https://maps.googleapis.com/maps/api/place/details/json");
    details.searchParams.set("place_id", placeId);
    details.searchParams.set("fields", "name,formatted_address,url,rating,user_ratings_total");
    details.searchParams.set("key", key);
    const result = asObject(asObject(await (await fetch(details, { signal: AbortSignal.timeout(8000) })).json().catch(() => ({}))).result);
    out.push({
      site: "google", label: "Google", name: cleanText(result.name || candidate.name), address: cleanText(result.formatted_address || candidate.formatted_address),
      profile_url: cleanText(result.url) || `https://www.google.com/maps/place/?q=place_id:${placeId}`,
      review_url: `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`,
      rating: Number.isFinite(Number(result.rating)) ? Number(result.rating) : null,
      reviews: Number.isFinite(Number(result.user_ratings_total)) ? Number(result.user_ratings_total) : null,
      source: "google_places"
    });
  }
  return out;
}

async function webProfiles(orgId: string, name: string, address: string): Promise<ReviewProfile[]> {
  if (!cleanText(env.openaiApiKey)) return [];
  const sites = Object.entries(SITES).filter(([id]) => id !== "google").map(([, site]) => site.label).join(", ");
  const result = await requestOpenAIResponse({
    model: env.openaiChatAgentModel,
    store: false,
    reasoning: { effort: "low" },
    tools: [{ type: "web_search" }],
    max_output_tokens: 4000,
    instructions: `Find this business's own pages on review sites (${sites}). Only pages that are clearly this business: the same name and the same city or address. Never a competitor, a listing of many businesses or a search page. Answer with JSON only: {"profiles":[{"site":"yelp|facebook|bbb|angi|houzz|nextdoor|trustpilot","name":"the name on the page","address":"the address or city on the page","url":"the page's URL","rating":4.8,"reviews":12}]}. rating and reviews are null when the page does not show them. Answer {"profiles":[]} when you find none.`,
    input: `Business: ${name}\nAddress: ${address}`
  }, { timeoutMs: 45_000, usage: { organization_id: orgId, purpose: "feedback_review_search" } });
  if (!result.ok) return [];
  const text = openAIResponseText(result.json);
  let parsed: JsonObject = {};
  try { parsed = asObject(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1))); } catch { return []; }
  const seen = new Set<string>();
  return (Array.isArray(parsed.profiles) ? parsed.profiles : []).map(asObject).map((entry): ReviewProfile | null => {
    const url = cleanText(entry.url);
    const site = reviewSiteOf(url);
    if (!site || site === "google" || seen.has(site) || !/^https:\/\//.test(url)) return null;
    seen.add(site);
    return { site, label: reviewSiteLabel(site), name: cleanText(entry.name).slice(0, 120), address: cleanText(entry.address).slice(0, 200), profile_url: url, review_url: url,
      rating: Number.isFinite(Number(entry.rating)) && entry.rating !== null ? Number(entry.rating) : null,
      reviews: Number.isFinite(Number(entry.reviews)) && entry.reviews !== null ? Number(entry.reviews) : null, source: "web_search" as const };
  }).filter((entry): entry is ReviewProfile => !!entry).slice(0, 6);
}

/**
 * Searches for the company's review pages. `name` and `address` default to what Settings › Company has; the agent may
 * pass what the person just told it. Without a name and an address (or city), it does not search and says what it needs.
 */
export async function findReviewProfiles(orgId: string, options: { name?: string; address?: string; branchId?: string; fresh?: boolean } = {}): Promise<ReviewSearch> {
  const known = await companyIdentity(orgId, options.branchId);
  const name = cleanText(options.name) || known.name;
  const address = cleanText(options.address) || known.address;
  const company = { name, address };
  const at = new Date().toISOString();
  if (!name || !address) {
    return { status: "needs_details", company, profiles: [], searched_at: at,
      message: !name ? "The company's name is needed to search." : "The company's address (or at least its city) is needed to search, so it finds this business and not another with the same name." };
  }
  const key = `${orgId}|${name.toLowerCase()}|${address.toLowerCase()}`;
  const kept = cache.get(key);
  if (!options.fresh && kept && Date.now() - kept.at < TTL) return kept.value;
  const [google, web] = await Promise.all([googleProfiles(name, address).catch(() => []), webProfiles(orgId, name, address).catch(() => [])]);
  const profiles = [...google, ...web];
  const unavailable = !cleanText(env.googlePlacesApiKey) && !cleanText(env.openaiApiKey);
  const value: ReviewSearch = {
    status: profiles.length ? "found" : unavailable ? "unavailable" : "none", company, profiles, searched_at: at,
    message: profiles.length ? "" : unavailable ? "Searching for review pages isn't available here." : "No review page was found for this business."
  };
  cache.set(key, { at: Date.now(), value });
  // Also the organization's latest search, which the widget reads when it is not told what to search for.
  cache.set(`${orgId}|latest`, { at: Date.now(), value });
  return value;
}

const LATEST_MODULE = "feedback_review_search";
const LATEST_TTL = 60 * 60_000;
/** Keeps the agent's search as the organization's latest, for the widget that shows it. */
export async function rememberReviewSearch(orgId: string, search: ReviewSearch, branchId = "default") {
  await saveBranchModule(orgId, cleanText(branchId) || "default", LATEST_MODULE, { data: search as unknown as JsonObject, metadata: { kind: "feedback_review_search" } }, { replace: true }).catch(() => null);
}
/** The organization's latest search, when there was one in the last hour. */
export async function latestReviewSearch(orgId: string, branchId = "default") {
  const kept = cache.get(`${orgId}|latest`);
  if (kept && Date.now() - kept.at < TTL) return kept.value;
  const stored = await readBranchModule(orgId, cleanText(branchId) || "default", LATEST_MODULE).catch(() => null);
  const value = asObject(stored?.data) as unknown as ReviewSearch;
  return value?.searched_at && Date.now() - Date.parse(value.searched_at) < LATEST_TTL ? value : null;
}
