import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The Team page (docs/architecture/feed-views.md, "Team", GP-799): who may post, pin and remove, that a post about a job
// never reaches someone who does not see that job, what is posted by itself, and that turning it off leaves no trace.

type Json = Record<string, any>;
let app: any = null, root = "";
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "firstmate-team-posts-test-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), CRM_STORAGE_ROOT: path.join(root, "crm"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await (await import("../channels/storage.js")).closeChannelsDatabase();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
function client() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}), ...headers } });
    const set = [response.headers["set-cookie"] || []].flat() as string[], named = (name: string) => set.find(value => value.startsWith(`${name}=`))?.split(";")[0] || "";
    if (named("fm_platform_session")) { cookie = `${named("fm_platform_session")}; ${named("fm_platform_session_csrf")}`; csrf = decodeURIComponent(named("fm_platform_session_csrf").split("=")[1] || ""); }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown, expected = 0): Promise<Json> => {
    const response = await raw(method, url, payload);
    assert.ok(expected ? response.statusCode === expected : response.statusCode < 400, `${method} ${url}: ${response.statusCode} (wanted ${expected || "success"}) ${response.body.slice(0, 300)}`);
    return JSON.parse(response.body);
  };
  return { raw, request };
}
async function company() {
  const owner = client(), suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const made = await owner.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `team-${suffix}@example.test`, password: "correct horse battery staple", name: "Olive Owner", company: "Team Test", organization_id: `org_team_${suffix}` });
  const org = String(made.organization.id), feed = `/v1/channels/organizations/${org}/feed`;
  await enableExpandedPlatformFixture(org, { "platform.photos_feed": true, "platform.project_photos": true, "crm.views": true, "apps.notifications": true });
  /** Someone else in the company, signed in; a normal employee unless `permissions` says otherwise. */
  const employee = async (name: string, options: { permissions?: Record<string, boolean>; status?: string } = {}) => {
    const email = `${name.toLowerCase()}-${suffix}@example.test`, password = `${name} test password`;
    const created = await owner.request("POST", `/v1/platform/organizations/${org}/users`, { data: { email, password, name, status: options.status || "active", role: "member", org_permissions: { level: "custom", items: { view_projects: true, view_media: true, ...options.permissions } }, send_invite: false } });
    const session = client();
    await session.request("POST", "/v1/platform/auth/login", { email, password, organization_id: org });
    return { ...session, id: String(created.document.id), name };
  };
  const rows = async (who: ReturnType<typeof client>, body: Json = {}) => (await who.request("POST", `/v1/crm/organizations/${org}/kinds/team/query`, body)).rows as Json[];
  const project = async (id: string, data: Json = {}) => { await (await import("../platform/storage.js")).upsertDocument(org, "projects", { id, data: { title: id, ...data } }); };
  const post = async (who: ReturnType<typeof client>, input: Json) => (await who.request("POST", `${feed}/posts/manual`, input));
  return { org, feed, owner, ownerId: String(made.user.id), employee, rows, project, post };
}
/** A job only its department sees. */
const PRIVATE = { department_access: "restricted", department_ids: ["dept_other"] };
async function notes(org: string, userId: string) {
  const { listDocuments } = await import("../platform/storage.js");
  return (await listDocuments(org, "notifications")).map(document => document.data as Json).filter(note => note.source === "team_post" && (note.target_user_ids || []).includes(userId));
}
async function photo(org: string, projectId: string, metadata: Json = {}, slot = "photos") {
  const { storeMediaUpload } = await import("../platform/storage.js");
  return String((await storeMediaUpload(org, { ownerType: "project", ownerId: projectId, slot, fileName: "p.png", contentType: "image/png", bytes: PNG, metadata })).id);
}

test("a normal employee posts, comments and reacts; pinning and other people's posts are for who manages the page", async () => {
  const { feed, owner, employee, rows, post } = await company(), sam = await employee("Sam"), ana = await employee("Ana");
  assert.deepEqual((({ enabled, can_post, can_manage }) => ({ enabled, can_post, can_manage }))(await sam.request("GET", `${feed}/team`) as any), { enabled: true, can_post: true, can_manage: false });
  const { row } = await post(sam, { text: "Thursday is **pizza**", client_msg_id: "one" }), again = await post(sam, { text: "Thursday is **pizza**", client_msg_id: "one" });
  assert.equal(again.row.id, row.id, "sent twice, posted once");
  assert.deepEqual([row.post.can_edit, row.post.can_delete, row.post.can_pin], [true, true, false]);
  const seen = (await rows(ana))[0]!;
  assert.deepEqual([seen.id, seen.post.author.name, seen.post.can_edit, seen.post.can_delete, seen.can_react], [row.id, "Sam", false, false, true]);
  await ana.request("POST", `${feed}/posts/${row.id}/comments`, { text: "Yes!" });
  await ana.request("POST", `${feed}/messages/${row.id}/reactions`, { emoji: "🍕", on: true });
  await ana.request("PATCH", `${feed}/messages/${row.id}`, { text: "Mine now" }, 403);
  await ana.request("DELETE", `${feed}/messages/${row.id}`, undefined, 403);
  await sam.request("PUT", `${feed}/posts/${row.id}/pin`, { pinned: true }, 403);
  await post(ana, { text: "Newer" });
  assert.equal((await owner.request("PUT", `${feed}/posts/${row.id}/pin`, { pinned: true })).row.pinned, true);
  assert.deepEqual((await rows(sam)).map(item => [item.post.text, item.pinned]), [["Thursday is **pizza**", true], ["Newer", false]]);
  await owner.request("PUT", `${feed}/posts/${row.id}/pin`, { pinned: false });
  assert.equal((await sam.request("PATCH", `${feed}/messages/${row.id}`, { text: "Friday is pizza" })).message.text, "Friday is pizza");
  await owner.request("DELETE", `${feed}/messages/${row.id}`);
  assert.deepEqual((await rows(sam)).map(item => item.post.text), ["Newer"]);
  // Only managers.
  const { settings } = await owner.request("GET", `${feed}/settings`);
  await sam.request("GET", `${feed}/settings`, undefined, 403);
  await sam.request("PUT", `${feed}/settings`, { revision: settings.revision, enabled: false }, 403);
  await owner.request("PUT", `${feed}/settings`, { revision: settings.revision, who_can_post: "managers" });
  await sam.request("POST", `${feed}/posts/manual`, { text: "Hello?" }, 403);
  assert.equal((await sam.request("GET", `${feed}/team`)).can_post, false);
  assert.ok((await post(owner, { text: "From the office" })).row);
  await sam.request("POST", `${feed}/posts/${(await rows(sam))[0]!.id}/comments`, { text: "Commenting stays" });
  // Nobody signed out, and nobody told not to comment.
  assert.equal((await client().raw("POST", `${feed}/posts/manual`, { text: "x" })).statusCode, 401);
});

test("a post about a job never reaches someone who does not see that job", async () => {
  const { org, feed, owner, employee, rows, project, post } = await company(), sam = await employee("Sam"), ana = await employee("Ana");
  await project("open"); await project("secret", PRIVATE);
  const picture = await photo(org, "secret"), openPicture = await photo(org, "open");
  assert.ok((await rows(owner)).length === 0);
  const { row, untold } = await post(owner, { text: "Look at this @Sam", project_id: "secret", media_ids: [picture], mention_user_ids: [sam.id] });
  assert.deepEqual([row.post.about.id, row.post.photos.map((item: Json) => item.id)], ["secret", [picture]]);
  assert.deepEqual(untold, [{ id: sam.id, name: "Sam" }], "the writer hears who was not told");
  // A photo of that job makes the post about it even when nobody said so.
  const quiet = (await post(owner, { text: "No job named", media_ids: [picture] })).row;
  assert.equal(quiet.project_id, "secret");
  await owner.request("POST", `${feed}/posts/manual`, { text: "Two jobs", media_ids: [picture, openPicture] }, 400);
  await owner.request("POST", `${feed}/posts/manual`, { text: "Another job's photo", project_id: "open", media_ids: [picture] }, 400);
  await owner.request("POST", `${feed}/posts/${row.id}/comments`, { text: "And here @Sam", mention_users: [{ id: sam.id, name: "Sam" }] });
  assert.deepEqual(await rows(sam), []);
  assert.deepEqual(await rows(sam, { search: "look" }), []); assert.deepEqual(await rows(sam, { scope: { project_id: "secret" } }), []);
  for (const [method, url, body] of [["GET", `/posts/${row.id}`], ["GET", `/posts/${row.id}/row`], ["POST", `/posts/${row.id}/comments`, { text: "x" }], ["POST", `/messages/${row.id}/reactions`, { emoji: "👍" }]] as const) await sam.request(method, `${feed}${url}`, body, 404);
  await sam.request("POST", `${feed}/posts/manual`, { text: "I guessed", project_id: "secret" }, 404);
  assert.deepEqual(await notes(org, sam.id), [], "no mention, in the post or in a comment, told them");
  // Someone who sees the job hears of it, in the post and in a comment, and the writer of a comment.
  const open = (await post(owner, { text: "Open one @Ana", project_id: "open", mention_user_ids: [ana.id] })).row;
  assert.deepEqual((await notes(org, ana.id)).map(note => [note.kind, note.frontend_action.post_id]), [["mention", open.id]]);
  await ana.request("POST", `${feed}/posts/${open.id}/comments`, { text: "On it @Sam", mention_users: [{ id: sam.id, name: "Sam" }, { id: "channel:x", name: "x" }] });
  assert.equal((await notes(org, sam.id)).length, 1);
  assert.deepEqual((await rows(sam, { scope: { project_id: "open" } })).map(item => item.id), [open.id]);
  assert.deepEqual((await rows(sam, { search: "open one" })).map(item => item.id), [open.id]);
  // The job is taken from them: so is the post, with its thread.
  await project("open", PRIVATE);
  assert.deepEqual(await rows(sam), []); await sam.request("GET", `${feed}/posts/${open.id}`, undefined, 404);
  assert.equal((await rows(owner)).length, 3);
});

test("a photo moved off the job leaves the post", async () => {
  const { org, owner, employee, rows, project, post } = await company();
  await project("a"); await project("b");
  const first = await photo(org, "a"), second = await photo(org, "a");
  await post(owner, { text: "Two pictures", media_ids: [first, second] });
  await project("a", { photos: [{ media_id: second, in_trash: true }] });
  assert.deepEqual((await rows(owner))[0]!.post.photos.map((item: Json) => item.id), [first]);
  const { mutateMediaDescriptionMetadata } = await import("../platform/storage.js");
  await mutateMediaDescriptionMetadata(org, first, (metadata: any) => ({ ...metadata, project_id: "b" }));
  assert.deepEqual((await rows(owner))[0]!.post.photos, []);
  // Someone who may not see photos reads the words.
  const lee = await employee("Lee", { permissions: { view_media: false } });
  await post(owner, { text: "One more", media_ids: [first] });
  assert.deepEqual((await rows(lee)).map(item => [item.post.text, item.post.photos]), [["One more", []], ["Two pictures", []]]);
});

test("nobody sees a post until its files have arrived", async () => {
  const { feed, org, owner, employee, rows, post } = await company(), sam = await employee("Sam");
  const made = await post(sam, { text: "Lunch @Olive", has_uploads: true, client_msg_id: "files", mention_user_ids: [] }), id = made.row.id;
  assert.equal(made.pending, true);
  assert.deepEqual(await rows(owner), []); await owner.request("GET", `${feed}/posts/${id}`, undefined, 404); await owner.request("GET", `${feed}/posts/${id}/row`, undefined, 404);
  await owner.request("POST", `${feed}/posts/${id}/publish`, {}, 404);
  const send = (who: typeof sam | typeof owner) => who.raw("POST", `${feed}/posts/${id}/uploads`, Buffer.concat([Buffer.from('--x\r\nContent-Disposition: form-data; name="file"; filename="lunch.png"\r\nContent-Type: image/png\r\n\r\n'), PNG, Buffer.from("\r\n--x--\r\n")]), { "content-type": "multipart/form-data; boundary=x" });
  assert.equal((await send(owner)).statusCode, 404);
  const file = await send(sam); assert.equal(file.statusCode, 200, file.body);
  await sam.request("POST", `${feed}/posts/${id}/publish`, {}); await sam.request("POST", `${feed}/posts/${id}/publish`, {});
  const shown = (await rows(owner))[0]!, mediaId = shown.post.attachments[0].media_id;
  assert.equal(shown.id, id);
  assert.equal((await owner.raw("GET", `/v1/platform/organizations/${org}/media/${mediaId}/file`)).statusCode, 200);
  // Nothing at all to say is refused rather than shown.
  const empty = await post(sam, { has_uploads: true });
  await sam.request("POST", `${feed}/posts/${empty.row.id}/publish`, {}, 400);
});

test("a few things are posted by themselves, once, and nothing else is", async () => {
  const { org, feed, owner, employee, rows, project, ownerId } = await company(), sam = await employee("Sam");
  const { recordTeamEvent } = await import("../channels/team-automatic.js"), { createPlanRecord, updatePlanRecord } = await import("../work/storage.js");
  await project("oak", { title: "Oak Street" }); await project("hidden", { title: "Hidden", ...PRIVATE });
  let n = 0;
  const event = async (type: string, projectId: string, extra: Json = {}) => recordTeamEvent({ id: `event_${++n}`, organization_id: org, type, project_id: projectId, visibility: "activity", created_at: new Date().toISOString(), payload: {}, ...extra });
  const said = async (who: ReturnType<typeof client> = owner) => (await rows(who)).map(item => [item.post.auto.id, item.post.auto.person?.name || "", item.post.about?.title || ""]);
  for (const type of ["project.created", "work.node.completed", "note.created", "payment.received"]) await event(type, "oak");
  assert.deepEqual(await rows(owner), []);

  await Promise.all([event("opportunity.won", "oak", { actor_user_id: sam.id }), event("opportunity.won", "oak", { actor_user_id: sam.id })]);
  await event("opportunity.won", "hidden", { actor_user_id: sam.id });
  assert.deepEqual(await said(), [["sale_won", "Sam", "Hidden"], ["sale_won", "Sam", "Oak Street"]]);
  assert.deepEqual(await said(sam), [["sale_won", "Sam", "Oak Street"]], "the job's own access decides who sees it");
  const won = (await rows(sam))[0]!;
  assert.deepEqual([won.automatic, won.post.can_edit, won.post.can_delete], [true, false, false], "the person it names did not write it");
  await sam.request("DELETE", `${feed}/messages/${won.id}`, undefined, 403); await sam.request("PATCH", `${feed}/messages/${won.id}`, { text: "x" }, 403);
  await sam.request("POST", `${feed}/posts/${won.id}/comments`, { text: "Congratulations" });
  assert.deepEqual((await rows(sam, { definition: { filter: { match: "all", rules: [{ field: "automatic", operator: "equals", value: false }] } } })), []);
  assert.equal((await rows(sam, { search: "oak won" })).length, 1);

  // A sales scope that ends is not a finished job, and neither is a job with work left.
  for (const [id, sales, status] of [["sale", true, "completed"], ["roof", false, "completed"], ["gutters", false, "active"]] as const) { await createPlanRecord({ id, organization_id: org, project_id: "oak", title: id, sales }); await updatePlanRecord(org, id, { status }); }
  const finished = { payload: { status_counts: { completed: 3 } } };
  await event("work.plan.completed", "oak", { plan_id: "sale", ...finished }); await event("work.plan.completed", "oak", { plan_id: "roof", ...finished });
  assert.equal((await said(sam)).length, 1);
  await updatePlanRecord(org, "gutters", { status: "completed" }); await event("work.plan.completed", "oak", { plan_id: "gutters", payload: { status_counts: { canceled: 3 } } });
  assert.equal((await said(sam)).length, 1, "work that was all called off is not a finished job");
  await event("work.plan.completed", "oak", { plan_id: "gutters", ...finished });
  assert.deepEqual((await said(sam))[0], ["job_finished", "", "Oak Street"]);

  await event("feedback.rating.recorded", "oak", { payload: { rating: 2, scale: 5, comment: "Late", met_review_threshold: false } });
  await event("feedback.rating.recorded", "oak", { payload: { rating: 5, scale: 5, comment: "Great crew", met_review_threshold: true, request_id: "private" } });
  assert.deepEqual((await rows(sam))[0]!.post.auto.facts, { rating: 5, scale: 5, words: "Great crew" });

  // Off until chosen; then a day's photos are one post, without the job's documents.
  const pictures = [await photo(org, "oak", { uploaded_by_user_id: ownerId }), await photo(org, "oak", { uploaded_by_user_id: ownerId })], paper = await photo(org, "oak", { uploaded_by_user_id: ownerId }, "documents");
  await event("media.uploaded", "oak", { payload: { media_id: pictures[0] } });
  assert.equal((await rows(sam)).length, 3);
  const { settings } = await owner.request("GET", `${feed}/settings`);
  await owner.request("PUT", `${feed}/settings`, { revision: settings.revision, automatic: { photos_added: true, sale_won: false } });
  await Promise.all([...pictures, paper].map(id => event("media.uploaded", "oak", { payload: { media_id: id } })));
  const added = (await rows(sam))[0]!;
  assert.deepEqual([added.post.auto.id, added.post.auto.person.name, added.post.photos.map((item: Json) => item.id).sort()], ["photos_added", "Olive Owner", [...pictures].sort()]);
  await project("elm"); await event("opportunity.won", "elm"); assert.equal((await rows(sam)).length, 4, "turned off, it is not posted; what was posted stays");
  // One a manager takes away does not come back.
  await owner.request("DELETE", `${feed}/messages/${added.id}`); await event("media.uploaded", "oak", { payload: { media_id: pictures[1] } });
  assert.equal((await rows(sam)).length, 3);
});

test("someone invited is welcomed when they first sign in, once", async () => {
  const { owner, employee, rows, feed } = await company(), kim = await employee("Kim", { status: "invited" });
  const { drainWorkEvents } = await import("../work/engine.js"); await drainWorkEvents();
  const names = async () => (await rows(owner)).map(item => [item.post.auto.id, item.post.auto.person.name]);
  assert.deepEqual(await names(), [["new_teammate", "Kim"]]);
  await kim.request("POST", `${feed}/posts/${(await rows(kim))[0]!.id}/comments`, { text: "Hi all" });
  await employee("Lee"); await drainWorkEvents();
  assert.deepEqual(await names(), [["new_teammate", "Kim"]], "someone added as active was not invited");
});

test("turned off, Team posts are gone from everywhere, and turning them on brings everything back", async () => {
  const { org, feed, owner, employee, rows, project, post, ownerId } = await company(), sam = await employee("Sam");
  await project("oak");
  const mine = (await post(owner, { text: "Before", project_id: "oak" })).row, theirs = (await post(sam, { text: "Sam's" })).row;
  const comment = (await sam.request("POST", `${feed}/posts/${mine.id}/comments`, { text: "Comment" })).message;
  const views = `/v1/crm/organizations/${org}/views`, view = (await owner.request("POST", views, { name: "Team", collection: "team", definition: {} })).view;
  const kinds = async () => ((await owner.request("GET", `/v1/crm/organizations/${org}/meta`)).collections as Json[]).map(kind => kind.id);
  const { runAction } = await actions(org, ownerId);
  assert.ok((await kinds()).includes("team")); assert.equal((await runAction("team.posts.read", {})).posts.length, 2);
  const { settings } = await owner.request("GET", `${feed}/settings`);
  const saved = await owner.request("PUT", `${feed}/settings`, { revision: settings.revision, enabled: false });

  assert.ok(!(await kinds()).includes("team"), "the kind");
  assert.ok(!(await owner.request("GET", views)).views.some((item: Json) => item.id === view.id), "a saved view of it, which is also what a widget shows");
  await owner.request("POST", `/v1/crm/organizations/${org}/kinds/team/query`, {}, 403);
  await owner.request("POST", `/v1/crm/organizations/${org}/query`, { collection: "team" }, 400);
  assert.deepEqual((({ enabled, can_post }) => ({ enabled, can_post }))(await owner.request("GET", `${feed}/team`) as any), { enabled: false, can_post: false });
  for (const [method, url, body] of [
    ["POST", "/posts/manual", { text: "x" }], ["GET", `/posts/${mine.id}`], ["GET", `/posts/${mine.id}/row`], ["POST", `/posts/${mine.id}/comments`, { text: "x" }], ["POST", `/posts/${mine.id}/publish`, {}],
    ["PUT", `/posts/${mine.id}/pin`, { pinned: true }], ["POST", `/messages/${mine.id}/reactions`, { emoji: "👍" }], ["PATCH", `/messages/${mine.id}`, { text: "x" }], ["DELETE", `/messages/${mine.id}`], ["DELETE", `/messages/${comment.id}`]
  ] as const) assert.equal((await owner.request(method, `${feed}${url}`, body, 403)).error?.code ?? "team_posts_off", "team_posts_off", `${method} ${url}`);
  // The assistant: reading and posting are refused; the settings are how it is turned on again.
  for (const [action, input] of [["team.posts.read", {}], ["team.posts.create", { text: "x" }], ["team.posts.edit", { id: mine.id, text: "x" }], ["team.posts.pin", { id: mine.id, pinned: true }], ["team.posts.remove", { id: mine.id }]] as const) await assert.rejects(runAction(action, input), (error: any) => error.code === "team_posts_off", action);
  // What would be posted by itself is not kept for later.
  const { recordTeamEvent } = await import("../channels/team-automatic.js");
  await recordTeamEvent({ id: "while_off", organization_id: org, type: "opportunity.won", project_id: "oak", created_at: new Date().toISOString(), payload: {} });
  assert.equal((await runAction("team.settings.read", {})).enabled, false);

  await runAction("team.settings.save", { enabled: true });
  assert.ok((await owner.request("GET", views)).views.some((item: Json) => item.id === view.id));
  assert.deepEqual((await rows(owner)).map(item => [item.id, item.post.text, item.post.reply_count]), [[theirs.id, "Sam's", 0], [mine.id, "Before", 1]]);
  assert.equal(saved.settings.enabled, false);
});

test("the assistant posts as the person, within what they may do", async () => {
  const { org, feed, owner, employee, rows, project, ownerId, post } = await company(), sam = await employee("Sam");
  await project("oak", { title: "Oak Street" }); await project("secret", PRIVATE);
  const own = await actions(org, ownerId), as = await actions(org, sam.id);
  const made = await as.runAction("team.posts.create", { text: "Done here", project_id: "oak" });
  assert.deepEqual([made.post.by, made.post.project, made.not_told], ["Sam", "Oak Street", []]);
  await assert.rejects(as.runAction("team.posts.create", { text: "x", project_id: "secret" }));
  const kept = (await post(owner, { text: "Private", project_id: "secret" })).row;
  assert.deepEqual((await as.runAction("team.posts.read", {})).posts.map((item: Json) => item.text), ["Done here"]);
  await assert.rejects(as.runAction("team.posts.pin", { id: made.post.id, pinned: true })); await assert.rejects(as.runAction("team.posts.remove", { id: kept.id }));
  await assert.rejects(as.runAction("team.settings.read", {}));
  assert.equal((await as.runAction("team.posts.edit", { id: made.post.id, text: "All done here" })).post.text, "All done here");
  await assert.rejects(own.runAction("team.posts.edit", { id: made.post.id, text: "x" }));
  assert.equal((await own.runAction("team.posts.pin", { id: made.post.id, pinned: true })).post.pinned, true);
  await own.runAction("team.posts.remove", { id: made.post.id }); assert.deepEqual(await rows(sam), []);
  void feed;
});

/** Published actions run as one person, through the same gate the assistant uses. */
async function actions(org: string, userId: string) {
  const { backgroundAuthContext } = await import("../platform/auth.js"), { invokeAction } = await import("../platform/publication/actions.js");
  let n = 0;
  return { runAction: async (action: string, input: Json): Promise<Json> => {
    const context = { organizationId: org, auth: await backgroundAuthContext(org, userId), executionKind: "agent", mode: "command" } as any;
    const answer = await invokeAction(context, { action, target: { scope: "organization", organizationId: org } }, input, { idempotencyKey: `${action}:${userId}:${++n}` }) as Json;
    return (answer.value) as Json;
  } };
}
