import { can } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { feedPermission, readFeedPosts } from "../../channels/feed.js";
import { teamPostsEnabled } from "../../channels/feed-groups.js";
import { userDirectory } from "../../channels/service.js";
import type { CrmField, CrmRow } from "../records.js";
import type { KindModule } from "./index.js";
import { cursorOf, kindDefinition, kindRules, readCursor } from "./rules.js";

// Team (docs/architecture/feed-views.md, "Team"): the posts people write, pinned ones first, then newest first. The
// organization can turn it off (organization_feed_settings/posts `enabled`); it is on until it does.

const str = (value: unknown) => String(value ?? "").trim();
const PAGE = 20, MOST = 60;
const FIELDS: CrmField[] = [
  { key: "at", label: "Posted", type: "date", column: true, sortable: true },
  { key: "author_id", label: "Posted by", type: "user", column: true }
];

export const teamKind: KindModule = {
  offered: async ctx => await can(ctx, "platform.photos_feed").catch(() => false) && feedPermission(ctx, "view_feed") && feedPermission(ctx, "view_feed_posts") && await teamPostsEnabled(ctx.orgId),
  fields: async ctx => {
    const people = [...(await userDirectory(ctx.orgId)).values()].map(user => ({ value: user.id, label: user.name }));
    return FIELDS.map(field => field.key === "author_id" ? { ...field, options: people } : field);
  },
  async page(ctx, input) {
    const rules = kindRules(kindDefinition(input.definition), ctx), limit = Math.min(MOST, Math.max(1, Number(input.limit) || PAGE));
    const { posts, pinned, more } = await readFeedPosts(ctx, { after: readCursor(input.after), limit, authors: rules.oneOf("author_id") });
    const row = (post: JsonObject): CrmRow => ({ id: str(post.id), at: str(post.created_at), post });
    const items = posts.map(row), last = items.at(-1);
    return { items, next: more && last ? cursorOf(str(last.at), last.id) : "", pinned: pinned.map(row), can_post: feedPermission(ctx, "comment_feed"), can_react: feedPermission(ctx, "react_feed") };
  }
};
