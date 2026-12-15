import test from "node:test";
import assert from "node:assert/strict";
import { assess, postSchema, inspectPost, handoff, type Asset } from "../social/posts.js";
import type { PlatformAuthContext } from "../platform/auth.js";
const user = { orgId: "co", userId: "me", permissions: { manage_projects: true } } as unknown as PlatformAuthContext;
const jpeg: Asset = { id: "m1", type: "image/jpeg", name: "roof.jpg" };
const check = (channel: string, text: string, assets: Asset[]) =>
  assess(postSchema.parse({ text }), assets).find((c) => c.channel === channel)!.issues;
test("channel guidance and compatibility come from the same post", () => {
  assert.deepEqual(check("facebook", "Hello", []), []);
  assert.ok(check("instagram", "Hello", []).length);
  assert.deepEqual(check("instagram", "Hello", [jpeg]), []);
  assert.ok(check("instagram", "", [{ ...jpeg, type: "image/png" }]).length);
  assert.ok(check("tiktok", "", [jpeg, { ...jpeg, type: "video/mp4" }]).length);
  assert.ok(check("youtube", "", [jpeg]).length);
  assert.ok(check("google", "", [jpeg, jpeg]).length);
  assert.ok(check("threads", "a".repeat(501), []).length);
  assert.ok(check("x", "a".repeat(281), []).length);
  assert.ok(check("linkedin", "a".repeat(3001), []).length);
});
test("never trust caller scope, asset URLs, duplicates or cross-user uploads", async () => {
  for (const input of [
    { actor: "other" },
    { channels: ["x", "x"] },
    { media_ids: ["https://example.org"] },
    { media_ids: ["../private"] },
    { channels: ["unknown"] },
  ]) {
    assert.equal(postSchema.safeParse(input).success, false);
  }
  const input = { text: "Look", media_ids: ["m1"], channels: ["instagram"] };
  const media = {
    id: "m1",
    owner: { type: "user", id: "me", slot: "social_post" },
    metadata: { uploaded_by_user_id: "me" },
    organization_id: "co",
    content_type: jpeg.type,
    file_name: jpeg.name,
  };
  for (const altered of [
    { organization_id: "other" },
    { owner: { ...media.owner, id: "other" } },
    { owner: { ...media.owner, slot: "sms_image" } },
    { metadata: { uploaded_by_user_id: "other" } },
    { trashed_at: "yesterday" },
  ]) {
    await assert.rejects(inspectPost(user, input, async () => ({ ...media, ...altered })));
  }
  await assert.rejects(inspectPost({ ...user, permissions: {} } as PlatformAuthContext, input, async () => media));
  const report = await inspectPost(user, input, async () => media);
  assert.equal(report.ready, true);
  assert.equal(report.delivery, "manual");
  assert.match(handoff(report.post, "co"), /Instagram[\s\S]*organizations\/co\/media\/m1\/file/);
});
