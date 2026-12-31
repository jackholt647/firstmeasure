import { feedPermission } from "../../channels/feed.js";
import { teamPostsEnabled } from "../../channels/feed-groups.js";
import { readTeamPosts } from "../../channels/team-posts.js";
import { userDirectory } from "../../channels/service.js";
import type { CrmField, CrmRow } from "../records.js";
import type { ViewKind } from "./contracts.js";
import { kindProjectIds } from "./projects.js";
import { kindMatcher, kindRules, readCursor, viewerOf } from "./rules.js";

// Team (docs/architecture/feed-views.md, "Team"): the posts people write and the few made by themselves, pinned ones
// first, then newest first. The organization can turn it off (organization_feed_settings/posts `enabled`); it is on until
// it does. Who sees which post is channels/team-posts.ts.

const PAGE = 20, MOST = 60;
const FIELDS: CrmField[] = [
  { key: "at", label: "Posted", type: "date", column: true, sortable: true },
  { key: "author_id", label: "Posted by", type: "user", column: true },
  { key: "automatic", label: "Posted by itself", type: "bool" }
];

export const teamKind: ViewKind = {
  id: "team", order: 90, many: { label: "Team", term: "feed.team" }, one: { label: "Post" }, icon: "fa-users",
  home: { app: "portal.photos_feed", capability: "platform.photos_feed" },
  offered: async ctx => feedPermission(ctx, "view_feed") && feedPermission(ctx, "view_feed_posts") && await teamPostsEnabled(ctx.orgId),
  layouts: ["list"], usual_layouts: ["list"], own_layouts: [{ id: "list", label: "List", icon: "fa-list" }], client: "view-kinds/team.js",
  start: { sort: [{ key: "at", dir: "desc" }] }, group_by: "", quick: ["author_id"], opens: "own",
  about: "Posts people in the company wrote for each other, pinned ones first, with their photos, comments and reactions, and the few posts the company has made by themselves (a sale won, a job finished).",
  fields: async from => {
    const people = [...(await userDirectory(from.orgId)).values()].map(user => ({ value: user.id, label: user.name }));
    return { fields: FIELDS.map(field => field.key === "author_id" ? { ...field, options: people } : field), labels: {} };
  },
  /** The first page starts with the pinned posts (`pinned`), over its own. */
  async page(from, input) {
    const ctx = viewerOf(from), limit = Math.min(MOST, Math.max(1, Number(input.limit) || PAGE)), matches = kindMatcher(FIELDS, input, ctx);
    const about = from.scope?.project_id || from.scope?.contact_id ? (await kindProjectIds(ctx, from.scope)).ids || [] : undefined;
    const { rows, pinned, next } = await readTeamPosts(ctx, { after: readCursor(input.cursor), limit, authors: kindRules(input).oneOf("author_id"), projects: about, search: input.search, keep: row => matches(row as unknown as CrmRow) });
    return { rows: [...pinned, ...rows] as unknown as CrmRow[], next, total: null };
  }
};
