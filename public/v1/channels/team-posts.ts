import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import { readMediaMetadata, type JsonObject } from "../platform/storage.js";
import { withDirectUrls } from "../platform/media_direct.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { feedPermission, feedActionAccess, feedChannel, createRootRecord, resolveFeedSource } from "./feed.js";
import { feedGroupDirectory, allowedFeedDepartments, readFeedPostSettings, requireFeedDepartment, teamPostEvents, teamPostsEnabled, type TeamSettings } from "./feed-groups.js";
import { canManageFeed, canViewAllFeedDepartments } from "./feed-permissions.js";
import { grantFeedRoot } from "./feed-access.js";
import { giphyMessageSchema } from "./schemas.js";
import * as channels from "./service.js";
import * as store from "./storage.js";

/**
 * Team posts (docs/architecture/feed-views.md, "Team"): what people write for each other, and the few posts the company
 * chose to have made by themselves (team-automatic.ts). A post is a root message of the company's hidden feed channel, so
 * comments, reactions, mentions and files are the ones Channels has. What a post is about is on its metadata:
 *   feed_manual       a person wrote it            feed_auto        which automatic post it is
 *   feed_project_id   the project it is about      feed_media       pictures of that project
 *   feed_facts        a rating's stars and words   feed_pending     its files are still being sent
 * A post about a project is only for people who see that project: every read, answer and notification asks `teamPostVisible`.
 */
type Row = store.MessageRow;
const str = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const strings = (value: unknown) => Array.isArray(value) ? value.map(str).filter(Boolean) : [];
export const MOST_PHOTOS = 40;

export const isTeamPost = (root: Pick<Row, "metadata">) => root.metadata.feed_manual === true || !!str(root.metadata.feed_auto);

// ---- Who may see and do what -------------------------------------------------------------------------------------

/** Whether this person may write a post: everyone who may comment, or only who manages the Team page. */
export function canPostToTeam(ctx: PlatformAuthContext, settings: TeamSettings) {
  return settings.enabled && feedPermission(ctx, "comment_feed") && (settings.who_can_post === "everyone" || canManageFeed(ctx));
}
const off = () => forbidden("team_posts_off", "Team posts are turned off for this company.");
export async function requireTeamPosts(orgId: string) { if (!await teamPostsEnabled(orgId)) throw off(); }

/** The projects this person sees, by the rule every page of photos and activity uses (crm/kinds/projects.ts). */
const projectsOf = async (ctx: PlatformAuthContext) => (await import("../crm/kinds/projects.js")).kindProjects(ctx);

/** Whether a post is this person's to read. The whole answer: department, project and whether it is finished. */
export async function teamPostVisible(ctx: PlatformAuthContext, root: Row) {
  if (root.metadata.feed_pending === true && root.author_id !== ctx.userId) return false;
  const department = str(root.metadata.feed_department_id), project = str(root.metadata.feed_project_id);
  if (department && !canViewAllFeedDepartments(ctx) && !allowedFeedDepartments(await feedGroupDirectory(ctx.orgId), ctx.userId).includes(department)) return false;
  return !project || (await projectsOf(ctx)).has(project);
}
/** Lets this request read one post's thread, or refuses. */
export async function authorizeTeamPost(ctx: PlatformAuthContext, root: Row) {
  await requireTeamPosts(ctx.orgId);
  if (!await teamPostVisible(ctx, root)) throw notFound("feed_post_missing", "This post is not available.");
}
/** What this person may do on the Team page: the buttons it draws. The routes check the same again. */
export async function teamAccess(ctx: PlatformAuthContext) {
  const settings = await readFeedPostSettings(ctx.orgId), manage = canManageFeed(ctx);
  const { id, name, avatar } = (await channels.userDirectory(ctx.orgId)).get(ctx.userId) || { id: ctx.userId, name: "", avatar: "" };
  return { enabled: settings.enabled, can_post: canPostToTeam(ctx, settings), can_comment: feedPermission(ctx, "comment_feed"), can_react: feedPermission(ctx, "react_feed"), can_pin: manage, can_manage: manage, me: { id, name, avatar } };
}

// ---- Reading -----------------------------------------------------------------------------------------------------

/** The pictures of a project a post carries that this person may still see there: one moved or thrown away is gone from it. */
async function postPhotos(ctx: PlatformAuthContext, root: Row) {
  const projectId = str(root.metadata.feed_project_id), trash = projectId ? (await projectsOf(ctx)).get(projectId)?.trash : undefined;
  const found = await Promise.all(strings(root.metadata.feed_media).slice(0, MOST_PHOTOS).map(async id => {
    if (trash?.has(id)) return null;
    const record = await readMediaMetadata(ctx.orgId, id).catch(() => null);
    const source = record && await resolveFeedSource(ctx, { kind: "media", id, project_id: projectId }, record as JsonObject).catch(() => null);
    return source && source.ref.project_id === projectId ? withDirectUrls(ctx.orgId, record as JsonObject, ctx) : null;
  }));
  return found.filter((record): record is JsonObject => !!record).map(record => {
    const meta = obj(record.metadata);
    return { id: str(record.id), content_type: str(record.content_type), file_name: str(record.file_name), width: Number(record.width || meta.width) || 0, height: Number(record.height || meta.height) || 0, direct_urls: record.direct_urls, direct_urls_until: record.direct_urls_until };
  });
}
/** How an automatic post reads, or null when there is nothing left to say (its person or its kind is gone). */
async function automaticView(ctx: PlatformAuthContext, root: Row) {
  const entry = teamPostEvents(await readFeedPostSettings(ctx.orgId)).find(event => event.id === root.metadata.feed_auto);
  if (!entry) return null;
  const person = (await channels.userDirectory(ctx.orgId)).get(root.author_id);
  if (!person && !str(root.metadata.feed_project_id)) return null;
  return { id: entry.id, icon: entry.icon, shows: entry.shows, said: person && entry.by ? entry.by : entry.said, person: person ? { id: person.id, name: person.name } : null, facts: obj(root.metadata.feed_facts) };
}
/** A post as the page gets it: the message, what it is about, and what this person may do with it. Null when nothing is left of it. */
export async function teamPostView(ctx: PlatformAuthContext, root: Row, hydrated: JsonObject): Promise<JsonObject | null> {
  const auto = str(root.metadata.feed_auto) ? await automaticView(ctx, root) : null, manage = canManageFeed(ctx), mine = root.author_id === ctx.userId;
  const photos = strings(root.metadata.feed_media).length ? await postPhotos(ctx, root) : [];
  if (str(root.metadata.feed_auto) && (!auto || auto.shows === "photos" && !photos.length)) return null;
  const project = str(root.metadata.feed_project_id) ? (await projectsOf(ctx)).get(str(root.metadata.feed_project_id)) : undefined;
  const { giphy, audio_note } = root.metadata, say = feedPermission(ctx, "comment_feed");
  return {
    ...hydrated, metadata: { ...(giphy ? { giphy } : {}), ...(audio_note ? { audio_note } : {}) }, photos, auto,
    about: project ? { id: project.id, title: project.title } : null,
    can_edit: !auto && mine && say, can_delete: manage || !auto && mine && say, can_pin: manage
  };
}
/** Everything a search looks through. */
const wordsOf = async (ctx: PlatformAuthContext, root: Row) => {
  const auto = str(root.metadata.feed_auto) ? await automaticView(ctx, root) : null, project = str(root.metadata.feed_project_id);
  return [root.text, (await channels.userDirectory(ctx.orgId)).get(root.author_id)?.name, project ? (await projectsOf(ctx)).get(project)?.title : "", auto?.said.text.replace(/\{\w+\}/g, " "), str(auto?.facts.words)].join(" ").toLowerCase();
};

export type TeamPostRow = { id: string; at: string; author_id: string; automatic: boolean; project_id: string };
const rowOf = (root: Row): TeamPostRow => ({ id: root.id, at: root.created_at, author_id: root.author_id, automatic: !!str(root.metadata.feed_auto), project_id: str(root.metadata.feed_project_id) });
type PostRow = TeamPostRow & { pinned: boolean; can_react: boolean; can_comment: boolean; post: JsonObject };

async function postRows(ctx: PlatformAuthContext, roots: Row[]): Promise<PostRow[]> {
  if (!roots.length) return [];
  roots.forEach(root => grantFeedRoot(ctx, root.id));
  const channel = (await store.findChannelByDmKey(ctx.orgId, "company-feed"))!;
  const hydrated = await channels.hydrateMessages(ctx, channel, roots) as JsonObject[];
  const rows = await Promise.all(roots.map(async (root, i) => { const post = await teamPostView(ctx, root, hydrated[i]!); return post ? { ...rowOf(root), pinned: !!root.pinned_at, can_react: feedPermission(ctx, "react_feed"), can_comment: feedPermission(ctx, "comment_feed"), post } : null; }));
  return rows.filter((row): row is PostRow => !!row);
}
/** A page of posts for the Team view (crm/kinds/team.ts), newest first; the pinned ones come with the first page. */
export async function readTeamPosts(ctx: PlatformAuthContext, options: { after?: { at: string; id: string } | null; limit: number; authors?: string[]; projects?: string[]; search?: string; keep?: (row: TeamPostRow) => boolean }) {
  await feedActionAccess(ctx, "view_feed_posts"); await requireTeamPosts(ctx.orgId);
  const channel = await store.findChannelByDmKey(ctx.orgId, "company-feed"), none = { rows: [] as PostRow[], pinned: [] as PostRow[], next: "" };
  if (!channel) return none;
  const { fillPage } = await import("../crm/kinds/rules.js"), words = str(options.search).toLowerCase().split(/\s+/).filter(Boolean);
  const wanted = async (root: Row) => {
    if (options.keep && !options.keep(rowOf(root)) || !await teamPostVisible(ctx, root)) return null;
    if (!words.length) return root;
    const all = await wordsOf(ctx, root); return words.every(word => all.includes(word)) ? root : null;
  };
  const { authors, projects } = options;
  const page = await fillPage<Row, Row>({ limit: options.limit, after: options.after || null, read: (after, limit) => store.listTeamPostRecords(ctx.orgId, channel.id, limit, { after, pinned: false, authors, projects }), key: root => ({ at: root.created_at, id: root.id }), keep: wanted });
  const pins = options.after ? [] : (await Promise.all((await store.listTeamPostRecords(ctx.orgId, channel.id, 20, { pinned: true, authors, projects })).map(wanted))).filter((root): root is Row => !!root);
  const rows = await postRows(ctx, [...pins, ...page.items]);
  return { rows: rows.filter(row => !row.pinned), pinned: rows.filter(row => row.pinned), next: page.next };
}
/** One post as a row of the view: what the page asks for when it hears the post changed. */
export async function readTeamPost(ctx: PlatformAuthContext, id: string) {
  await feedActionAccess(ctx, "view_feed_posts");
  const root = await store.readMessageRecord(ctx.orgId, id);
  if (!root || root.parent_id || root.deleted_at || !isTeamPost(root) || root.metadata.feed_pending === true) throw notFound("feed_post_missing", "This post is not available.");
  await authorizeTeamPost(ctx, root);
  const row = (await postRows(ctx, [root]))[0];
  if (!row) throw notFound("feed_post_missing", "This post is not available.");
  return row;
}

// ---- Writing -----------------------------------------------------------------------------------------------------

export const teamPostSchema = z.object({
  text: z.string().trim().max(5000).default(""),
  project_id: z.string().trim().max(200).default(""),
  /** Pictures already on that project. */
  media_ids: z.array(z.string().trim().min(1).max(200)).max(MOST_PHOTOS).default([]),
  mention_user_ids: z.array(z.string().trim().min(1).max(160)).max(20).default([]),
  department_id: z.string().trim().max(120).default(""),
  client_msg_id: z.string().trim().max(160).optional(),
  /** Files follow: nobody sees the post until it is published. */
  has_uploads: z.boolean().default(false),
  giphy: giphyMessageSchema.optional(),
  audio_note: z.record(z.unknown()).optional()
}).strict().refine(value => !!(value.text || value.has_uploads || value.giphy || value.media_ids.length), { message: "A post needs text, a GIF, or an attachment." });

export async function createTeamPost(ctx: PlatformAuthContext, input: unknown) {
  await feedActionAccess(ctx, "comment_feed");
  const settings = await readFeedPostSettings(ctx.orgId);
  if (!settings.enabled) throw off();
  if (!canPostToTeam(ctx, settings)) throw forbidden("team_post_denied", "Only people who manage the Team page can post here.");
  const body = teamPostSchema.parse(input), groups = await feedGroupDirectory(ctx.orgId);
  if (body.department_id) requireFeedDepartment(groups, ctx.userId, body.department_id);
  // Pictures of a job make the post about that job, whoever wrote it, so they never reach someone who does not see it.
  const sources = await Promise.all([...new Set(body.media_ids)].map(id => resolveFeedSource(ctx, { kind: "media", id, project_id: "" })));
  const from = [...new Set(sources.map(source => source.ref.project_id))], projectId = body.project_id || from[0] || "";
  if (from.some(id => id !== projectId)) throw badRequest("team_post_one_project", "A post can have pictures of one job.");
  if (projectId && !(await projectsOf(ctx)).has(projectId)) throw notFound("feed_source_missing", "This project is not available.");
  const directory = await channels.userDirectory(ctx.orgId);
  const mentions = [...new Set(body.mention_user_ids)].map(id => {
    const user = directory.get(id);
    if (!user || !Object.prototype.hasOwnProperty.call(groups.user_departments, id)) throw notFound("feed_mention_missing", "A tagged employee was not found.");
    if (body.department_id && !allowedFeedDepartments(groups, id).includes(body.department_id)) throw forbidden("feed_mention_denied", "Tagged employees must belong to this department.");
    return { id, name: user.name };
  });
  const channel = await feedChannel(ctx.orgId), before = body.client_msg_id ? await store.findMessageByClientId(channel.id, ctx.userId, body.client_msg_id) : null;
  const root = before || await createRootRecord({ organization_id: ctx.orgId, channel_id: channel.id, author_id: ctx.userId, client_msg_id: body.client_msg_id, text: body.text, mention_users: mentions, metadata: {
    feed_post: true, feed_manual: true, feed_department_id: body.department_id, ...(projectId ? { feed_project_id: projectId } : {}), ...(sources.length ? { feed_media: sources.map(source => source.ref.id) } : {}),
    ...(body.has_uploads ? { feed_pending: true } : {}), ...(body.giphy ? { giphy: body.giphy } : {}), ...(body.audio_note ? { audio_note: body.audio_note } : {})
  } });
  const told = before || body.has_uploads ? { untold: [] } : await announce(ctx, root);
  return { row: (await postRows(ctx, [root]))[0], pending: root.metadata.feed_pending === true, ...told };
}
/** The files have arrived: everyone sees the post now. Asked twice, it answers the same. */
export async function publishTeamPost(ctx: PlatformAuthContext, id: string) {
  await feedActionAccess(ctx, "comment_feed");
  const root = await store.readMessageRecord(ctx.orgId, id);
  if (!root || root.deleted_at || root.author_id !== ctx.userId || root.metadata.feed_manual !== true) throw notFound("feed_post_missing", "This post is not available.");
  await authorizeTeamPost(ctx, root);
  if (root.metadata.feed_pending !== true) return { row: (await postRows(ctx, [root]))[0], untold: [] };
  const files = (await store.listAttachmentsForMessages([root.id])).get(root.id) || [];
  if (!files.length && !root.text && !root.metadata.giphy && !strings(root.metadata.feed_media).length) throw badRequest("message_empty", "A post needs text, a GIF, or an attachment.");
  const shown = await store.changeTeamPostRecord(ctx.orgId, root.id, ({ feed_pending, ...metadata }) => feed_pending ? metadata : null);
  const told = await announce(ctx, shown);
  return { row: (await postRows(ctx, [shown]))[0], ...told };
}
async function announce(ctx: PlatformAuthContext, root: Row) {
  await publishTeamPostChange(ctx.orgId, root.id);
  return { untold: await notifyTeamMessage(ctx, root) };
}
/** Pins a post to the top for everyone, or lets it go. */
export async function pinTeamPost(ctx: PlatformAuthContext, id: string, pinned: boolean) {
  await feedActionAccess(ctx, "view_feed_posts");
  const root = await store.readMessageRecord(ctx.orgId, id);
  if (!root || root.parent_id || root.deleted_at || !isTeamPost(root) || root.metadata.feed_pending === true) throw notFound("feed_post_missing", "This post is not available.");
  await authorizeTeamPost(ctx, root);
  if (!canManageFeed(ctx)) throw forbidden("team_pin_denied", "Only people who manage the Team page can pin posts.");
  if (!!root.pinned_at !== pinned) { await store.setMessagePinned(ctx.orgId, root.id, pinned ? ctx.userId : null); await publishTeamPostChange(ctx.orgId, root.id); }
  return readTeamPost(ctx, root.id);
}

// ---- Telling people ----------------------------------------------------------------------------------------------

/** Says only that a post changed: each page reads it again as its own person, so nothing leaves through the event. */
export async function publishTeamPostChange(orgId: string, postId: string) { await publishRealtimeEvent({ organization_id: orgId, topic: "feed.post.changed", payload: { post_id: postId } }); }
/** Team posts were turned on or off, or who may post changed. */
export async function publishTeamSettingsChange(orgId: string) { await publishRealtimeEvent({ organization_id: orgId, topic: "feed.settings.changed", payload: {} }); }

/** This person as the server knows them now, when they may read the post and want to hear; else why not. */
async function recipient(orgId: string, userId: string, root: Row): Promise<{ branchId: string } | "hidden" | "quiet"> {
  try {
    const { backgroundAuthContext } = await import("../platform/auth.js"), ctx = await backgroundAuthContext(orgId, userId);
    await feedActionAccess(ctx, "view_feed_posts");
    if (!await teamPostVisible(ctx, root)) return "hidden";
    const preferences = await (await import("./collaboration.js")).readCollaborationPreferences(orgId, userId);
    return obj(preferences.dnd).enabled === true || str(preferences.default_notify_level) === "muted" ? "quiet" : { branchId: str(ctx.branchId) || "default" };
  } catch { return "quiet"; }
}
/** Mentions, and a comment to the person whose post it is. Returns who was mentioned but cannot see the post. */
export async function notifyTeamMessage(ctx: PlatformAuthContext, message: Row, already = new Set<string>()): Promise<{ id: string; name: string }[]> {
  const root = message.parent_id ? await store.readMessageRecord(ctx.orgId, message.parent_id) : message;
  if (!root || root.deleted_at || !isTeamPost(root) || root.metadata.feed_pending === true || !await teamPostsEnabled(ctx.orgId)) return [];
  const mentioned = [...new Set(message.mention_users.map(user => str(user.id || user.user_id)))].filter(id => id && id !== ctx.userId && !already.has(id));
  const commented = message.parent_id && !message.edited_at && root.metadata.feed_manual === true && root.author_id !== ctx.userId && !mentioned.includes(root.author_id) ? [root.author_id] : [];
  const untold: { id: string; name: string }[] = [], groups = new Map<string, { branchId: string; reason: "mention" | "comment"; ids: string[] }>();
  for (const [reason, ids] of [["mention", mentioned], ["comment", commented]] as const) for (const id of ids) {
    const to = await recipient(ctx.orgId, id, root);
    if (to === "hidden" && reason === "mention") untold.push({ id, name: (await channels.userDirectory(ctx.orgId)).get(id)?.name || "" });
    if (typeof to === "string") continue;
    const key = `${reason}:${to.branchId}`, group = groups.get(key) || { branchId: to.branchId, reason, ids: [] };
    group.ids.push(id); groups.set(key, group);
  }
  if (!groups.size) return untold;
  try {
    const { createPlatformNotification } = await import("../platform/api.js");
    const name = str(ctx.identity.name || ctx.identity.display_name || ctx.identity.email) || "A teammate", body = message.text.length > 140 ? `${message.text.slice(0, 137)}...` : message.text;
    for (const { branchId, reason, ids } of groups.values()) await createPlatformNotification(ctx.orgId, {
      id: `notification_team_${reason}_${message.id}_${message.edited_at ? "edit" : "post"}_${branchId}`,
      title: reason === "mention" ? `${name} mentioned you` : `${name} commented on your post`, body, status: "active", channel: "passive", kind: "mention", push: true, passive: true, manual_dismissible: true,
      target_user_ids: ids, branch_id: branchId, source: "team_post",
      frontend_action: { kind: "open_team_post", post_id: root.id, message_id: message.id },
      context: { post_id: root.id, message_id: message.id, project_id: str(root.metadata.feed_project_id), actor_user_id: ctx.userId }
    });
  } catch { /* notifications are best-effort */ }
  return untold;
}
