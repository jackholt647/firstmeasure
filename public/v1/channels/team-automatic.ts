import { createHash } from "node:crypto";
import { libraryEntries } from "../config-library/library.js";
import { TEAM_POST_EVENT, type TeamPostEvent } from "../config-library/kinds/team_post_event.js";
import { photoKeys } from "../platform/media_feed.js";
import { readMediaMetadata, type JsonObject } from "../platform/storage.js";
import { evaluateConditions } from "../work/conditions.js";
import { createRootRecord, feedChannel } from "./feed.js";
import { readFeedPostSettings, teamPostEvents } from "./feed-groups.js";
import { changeTeamPostRecord, findMessageByClientId } from "./storage.js";
import { MOST_PHOTOS, publishTeamPostChange } from "./team-posts.js";

/**
 * Posts made by themselves (docs/architecture/feed-views.md, "Team"). The company chooses among a few things worth
 * telling everyone; each is a config library entry (`team_post_event`) that names an event, when it counts and how it
 * reads. Called with every work event as it is delivered, so an event no entry names costs a look in memory and nothing
 * more. A post holds who and which project, never a copy of the event: names are read when it is shown.
 */
const str = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const person = (id: string) => ["", "system", "customer"].includes(id) ? "" : id;

/** What a condition may ask about, and who and what the post names. Read from the server's own records. */
async function factsOf(event: JsonObject) {
  const orgId = str(event.organization_id), payload = obj(event.payload), projectId = str(event.project_id || payload.project_id);
  const facts: JsonObject & { who: string; project_id: string; media_id: string } = {
    type: event.type, payload, project_id: projectId, media_id: "", project: { id: projectId },
    who: person(str(payload.user_id && !projectId ? payload.user_id : event.actor_user_id || obj(event.context).actor_user_id))
  };
  if (str(event.plan_id) && projectId) {
    const { listPlanRecords } = await import("../work/storage.js"), { isIntakeTemplate } = await import("../scopes/categories.js"), { readScopeTemplate } = await import("../scopes/storage.js");
    const plans = await listPlanRecords(orgId, { project_id: projectId }) as JsonObject[], plan = plans.find(row => row.id === event.plan_id) || {};
    const template = str(plan.template_id) ? await readScopeTemplate(orgId, str(plan.branch_id) || "default", str(plan.template_id)).catch(() => null) : null;
    facts.plan = { sales: plan.sales === true, intake: isIntakeTemplate(obj(template).definition) };
    facts.project = { id: projectId, open_scopes: plans.filter(row => row.id !== event.plan_id && ["pending", "active", "paused"].includes(str(row.status))).length };
  }
  if (str(payload.media_id)) {
    const record = await readMediaMetadata(orgId, str(payload.media_id)).catch(() => null), keys = photoKeys(record || {});
    facts.media = { photo: !!keys.kind && keys.owner === "project" && !["documents", "receipts"].includes(keys.slot) && !keys.satellite };
    if (record) { facts.media_id = keys.id; facts.project_id = keys.project; facts.who = person(keys.person) || facts.who; }
  }
  return facts;
}
async function keyOf(entry: TeamPostEvent & { id: string }, event: JsonObject, facts: Awaited<ReturnType<typeof factsOf>>) {
  const { project_id: project, who } = facts;
  if (entry.once_per === "event") return str(event.id);
  if (entry.once_per === "project") return project;
  if (entry.once_per === "person") return who;
  if (!project) return "";
  const { resolveOrganizationTimezone } = await import("../platform/timezone.js"), at = new Date(str(event.created_at) || Date.now());
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: await resolveOrganizationTimezone(str(event.organization_id), str(event.branch_id) || "default"), year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return `${who}:${project}:${day}`;
}
/** A review's stars and words, kept short; nothing else of an event is stored. */
function keptFacts(entry: TeamPostEvent, payload: JsonObject) {
  const rating = Number(payload.rating), scale = Number(payload.scale) || 5;
  return entry.shows === "rating" && Number.isFinite(rating) ? { rating, scale, words: str(payload.comment).slice(0, 400) } : {};
}

export async function recordTeamEvent(event: JsonObject) {
  const orgId = str(event.organization_id), type = str(event.type);
  if (!orgId || !event.id || !libraryEntries<TeamPostEvent>(TEAM_POST_EVENT).some(entry => entry.data.event === type)) return;
  const { isCapabilityEnabled } = await import("../platform/capabilities.js");
  if (!await isCapabilityEnabled(orgId, "platform.photos_feed")) return;
  const settings = await readFeedPostSettings(orgId), entries = teamPostEvents(settings).filter(entry => entry.on && entry.event === type);
  if (!settings.enabled || !entries.length) return;
  const facts = await factsOf(event);
  for (const entry of entries) {
    if (entry.conditions && !evaluateConditions(entry.conditions, facts)) continue;
    const key = await keyOf(entry, event, facts), author = facts.who || "system";
    if (!key) continue;
    const channel = await feedChannel(orgId), clientId = createHash("sha256").update(`auto:${entry.id}:${key}`).digest("hex");
    const before = await findMessageByClientId(channel.id, author, clientId), media = entry.shows === "photos" ? facts.media_id : "";
    // Later photos of the same day join the post. One a manager removed stays removed.
    const add = (metadata: JsonObject) => { const held = Array.isArray(metadata.feed_media) ? metadata.feed_media.map(str) : []; return media && !held.includes(media) && held.length < MOST_PHOTOS ? { ...metadata, feed_media: [...held, media] } : null; };
    const post = before ? await changeTeamPostRecord(orgId, before.id, add) : await createRootRecord({
      organization_id: orgId, channel_id: channel.id, author_id: author, client_msg_id: clientId, text: "", created_at: str(event.created_at) || undefined,
      metadata: { feed_post: true, feed_auto: entry.id, feed_facts: keptFacts(entry, obj(event.payload)), ...(facts.project_id ? { feed_project_id: facts.project_id } : {}), ...(media ? { feed_media: [media] } : {}) }
    });
    // Two photos at once: the one that lost the race to write the post still joins it.
    const whole = !before && media ? await changeTeamPostRecord(orgId, post.id, add) : post;
    // A history being filled in is not news.
    if (!whole.deleted_at && Date.now() - Date.parse(whole.created_at) < 48 * 3_600_000) await publishTeamPostChange(orgId, whole.id);
  }
}
