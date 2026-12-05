import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Scaling audit 2026-12-04, finding 8: channel search ranked every match in the organization, kept the best
// limit x 5, and only then dropped the channels the caller may not see, so their own results could be crowded out.

test("search is restricted to the caller's channels before the limit", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "row-caps-channels-"));
  const url = process.env.TEST_POSTGRES_URL;
  Object.assign(process.env, { FIRSTMATE_ENV: "test", NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, CHANNELS_STORAGE_ROOT: root, CALLS_STORAGE_ROOT: root,
    FIRSTMEASURE_DATABASE_MODE: url ? "postgres" : "local", DATABASE_URL: url || "", POSTGRES_POOL_MAX: "1", POSTGRES_AUTO_MIGRATE: "false" });
  const store = await import("../channels/storage.js");
  const database = await import("../src/database/postgres.js");
  t.after(async () => { await store.closeChannelsDatabase(); await database.closePostgresPools(); await rm(root, { recursive: true, force: true }); });

  const org = `channels_${randomUUID()}`;
  const mine = (await store.createChannelRecord({ organization_id: org, type: "private", name: "Mine", created_by: "alice" }))!;
  const empty = (await store.createChannelRecord({ organization_id: org, type: "private", name: "Quiet", created_by: "alice" }))!;
  const other = (await store.createChannelRecord({ organization_id: org, type: "private", name: "Not mine", created_by: "bob" }))!;
  // 150 strong matches in a channel the caller is not in: more than the old candidate window of 100.
  for (let index = 0; index < 150; index += 1) await store.createMessageRecord({ organization_id: org, channel_id: other.id, author_id: "bob", text: "gutter gutter gutter" });
  // Three weaker matches (one mention in a long message) in the caller's channel.
  const wanted: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    wanted.push((await store.createMessageRecord({ organization_id: org, channel_id: mine.id, author_id: "alice",
      text: `Site visit ${index}: the crew walked the whole property, photographed every elevation and the fascia, then noted one loose gutter by the garage door` }))!.id);
  }

  // The old path: best 100 of the organization, then filter to the caller's channels.
  const unrestricted = await store.searchMessageRecords(org, "gutter", { limit: 100 });
  assert.equal(unrestricted.length, 100);
  assert.equal(unrestricted.filter((message) => message.channel_id === mine.id).length, 0, "all 100 candidates come from the other channel, so the caller saw nothing");

  const found = await store.searchMessageRecords(org, "gutter", { channelIds: [mine.id, empty.id], limit: 20 });
  assert.deepEqual(found.map((message) => message.id).sort(), [...wanted].sort());
  assert.ok(found.every((message) => message.channel_id === mine.id));
  assert.equal((await store.searchMessageRecords(org, "gutter", { channelIds: [other.id], limit: 20 })).length, 20, "the limit still applies inside the allowed channels");
  assert.deepEqual(await store.searchMessageRecords(org, "gutter", { channelIds: [] }), [], "no channels, no results");
  assert.equal((await store.searchMessageRecords("another_org", "gutter", { channelIds: [mine.id] })).length, 0);
  // A very long channel list is one bound value.
  const many = Array.from({ length: 40_000 }, (_, index) => `channel_${index}`);
  assert.equal((await store.searchMessageRecords(org, "gutter", { channelIds: [...many, mine.id], limit: 20 })).length, 3);
});
