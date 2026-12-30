import type { JsonObject } from "../../platform/storage.js";
import { feedPermission, readFeedPosts } from "../../channels/feed.js";
import { teamPostsEnabled } from "../../channels/feed-groups.js";
import { userDirectory } from "../../channels/service.js";
import type { CrmField, CrmRow } from "../records.js";
import type { ViewKind } from "./contracts.js";
import { cursorOf, kindRules, readCursor, viewerOf } from "./rules.js";

// Team (docs/architecture/feed-views.md, "Team"): the posts people write, pinned ones first, then newest first. The
// organization can turn it off (organization_feed_settings/posts `enabled`); it is on until it does.

const str = (value: unknown) => String(value ?? "").trim();
const PAGE = 20, MOST = 60;
const FIELDS: CrmField[] = [
  { key: "at", label: "Posted", type: "date", column: true, sortable: true },
  { key: "author_id", label: "Posted by", type: "user", column: true }
];

export const teamKind: ViewKind = {
  id: "team", order: 90, many: { label: "Team", term: "feed.team" }, one: { label: "Post" }, icon: "fa-users",
  home: { app: "portal.photos_feed", capability: "platform.photos_feed" },
  offered: async ctx => feedPermission(ctx, "view_feed") && feedPermission(ctx, "view_feed_posts") && await teamPostsEnabled(ctx.orgId),
  layouts: ["list"], usual_layouts: ["list"], own_layouts: [{ id: "list", label: "List", icon: "fa-list" }], client: "view-kinds/team.js",
  start: { sort: [{ key: "at", dir: "desc" }] }, group_by: "", quick: ["author_id"], opens: "own",
  about: "Posts people in the company wrote for each other, pinned ones first, with their photos, comments and reactions.",
  fields: async from => {
    const people = [...(await userDirectory(from.orgId)).values()].map(user => ({ value: user.id, label: user.name }));
    return { fields: FIELDS.map(field => field.key === "author_id" ? { ...field, options: people } : field), labels: {} };
  },
  /** The first page starts with the pinned posts (`pinned`), over its own. */
  async page(from, input) {
    const ctx = viewerOf(from), limit = Math.min(MOST, Math.max(1, Number(input.limit) || PAGE));
    const { posts, pinned, more } = await readFeedPosts(ctx, { after: readCursor(input.cursor), limit, authors: kindRules(input).oneOf("author_id") });
    const row = (post: JsonObject, held = false): CrmRow => ({ id: str(post.id), at: str(post.created_at), author_id: str((post.author as JsonObject)?.id), pinned: held, can_react: feedPermission(ctx, "react_feed"), can_comment: feedPermission(ctx, "comment_feed"), post });
    const own = posts.map(post => row(post)), last = own.at(-1);
    return { rows: [...pinned.map(post => row(post, true)), ...own], next: more && last ? cursorOf(str(last.at), last.id) : "", total: null };
  }
};
