import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

/** The staff side of requests, the same on SQLite and PostgreSQL (product-requests.test.ts, -postgres.test.ts). */
export async function checkTriage() {
  const { submitRequest } = await import("../../product-requests/service.js");
  const topics = await import("../../product-requests/topics.js");
  const person = (org: string, user: string): any => ({ orgId: org, userId: user, identity: { email: `${user}@${org}.test`, name: user }, user: { name: user }, organization: { name: `${org} Roofing 100%` } });
  const send = (org: string, user: string, type: string, text: string, source: any = "settings") => submitRequest(person(org, user), { type, text }, { source, receiptId: randomUUID() });
  const page = { sort: "organizations" as const, limit: 50, offset: 0 };
  const all = async (filters = {}) => await topics.listTopics(filters, page);
  const topicOf = async (id: string) => (await topics.readRequest(id)).topic_id;

  const a = await send("tri_a", "ann", "idea", "Print a QR code on invoices. Customers would scan it.");
  await send("tri_a", "ann", "idea", "Another thing entirely");
  const b = await send("tri_b", "bob", "idea", "Can we get a scan to pay picture on the PDF?", "assistant");
  const c = await send("tri_c", "cat", "problem", "Customers keep asking for a QR_code", "api");
  const target = await topicOf(a.id);

  // Three companies asked in different words: apart until merged, then one topic that counts three.
  assert.equal((await all({ q: "scan" })).totals.organizations, 2);
  const merged = await topics.mergeTopics(target, [await topicOf(b.id), await topicOf(c.id)], "Jo");
  assert.deepEqual([merged.topic.organizations, merged.topic.people, merged.topic.requests, merged.topic.title], [3, 3, 3, "Print a QR code on invoices"]);
  const first = (await all()).topics[0]!;
  assert.deepEqual([first.id, first.organizations], [target, 3], "the most asked for comes first");
  // Finding it by one person's words still counts everyone; a filter on who or how narrows the count.
  assert.deepEqual((await all({ q: "picture pdf" })).topics.map((topic) => topic.organizations), [3]);
  assert.equal((await all({ q: "100% roofing" })).totals.organizations, 3, "a percent sign is a character, not a wildcard");
  assert.equal((await all({ q: "QR_code" })).totals.topics, 1);
  assert.equal((await all({ q: "qrxcode" })).totals.topics, 0);
  assert.equal((await all({ source: ["api"] })).topics.find((topic) => topic.id === target)!.organizations, 1);
  assert.equal((await all({ organization_id: ["tri_b"] })).totals.requests, 1);
  assert.equal((await all({ from: new Date(Date.now() + 60_000).toISOString() })).totals.topics, 0);
  // Every page together is the whole list, once.
  const one = await topics.listTopics({}, { ...page, limit: 1 }), two = await topics.listTopics({}, { ...page, limit: 1, offset: one.next_offset! });
  assert.notEqual(one.topics[0]!.id, two.topics[0]!.id);

  // The words never change and an old link opens what it became.
  assert.equal((await topics.readRequest(b.id)).text, "Can we get a scan to pay picture on the PDF?");
  const events = (await topics.readTopic(target)).events.filter((event) => event.action === "merge");
  const mergedB = events.find((event) => (event.detail.requests as string[]).includes(b.id))!.detail.topic_id as string;
  assert.equal((await topics.readTopic(mergedB)).topic.id, target);
  // Undo puts it back as it was, and splitting takes one out on its own.
  assert.equal((await topics.undoMerge(target, mergedB, "Jo")).topic.organizations, 2);
  assert.equal(await topicOf(b.id), mergedB);
  await assert.rejects(topics.undoMerge(target, mergedB, "Jo"), { code: "merge_not_found" });
  const alone = await topics.splitRequest(c.id, "QR code", "Jo");
  assert.deepEqual([alone.topic.type, alone.topic.requests, (await topics.readTopic(target)).topic.requests], ["problem", 1, 1]);
  await assert.rejects(topics.splitRequest(c.id, "QR code", "Jo"), { code: "request_already_alone" });
  await assert.rejects(topics.mergeTopics(target, [target], "Jo"), { code: "merge_needs_another" });

  // Merging something already merged into carries the older links along.
  await topics.mergeTopics(alone.topic.id, [mergedB], "Jo");
  await topics.mergeTopics(target, [alone.topic.id], "Jo");
  assert.equal((await topics.readTopic(mergedB)).topic.id, target);
  assert.equal((await topics.readTopic(target)).topic.organizations, 3);

  const changed = await topics.updateTopic(target, { status: "planned", title: "Scan to pay", expected_revision: (await topics.readTopic(target)).topic.revision }, "Jo");
  assert.deepEqual([changed.topic.status, changed.topic.title, changed.topic.updated_by], ["planned", "Scan to pay", "Jo"]);
  await assert.rejects(topics.updateTopic(target, { title: "Late", expected_revision: 1 }, "Al"), { code: "request_topic_changed" });
  await assert.rejects(topics.updateTopic(target, { status: "nope" }, "Al"), { code: "request_status_unknown" });
  assert.equal((await all({ status: ["planned"] })).totals.topics, 1);

  // A program reads every request once, in order.
  const seen: string[] = [];
  let cursor: string | undefined;
  do { const next = await topics.listRequests({}, { limit: 2, cursor }); seen.push(...next.requests.map((request) => request.id)); cursor = next.next_cursor; } while (cursor);
  assert.deepEqual([seen.length, new Set(seen).size], [4, 4]);

  // Thirty an hour from one person; a colleague is not held up by them.
  for (let count = 0; count < 30; count += 1) await send("tri_d", "dan", "idea", `Idea ${count}`);
  await assert.rejects(send("tri_d", "dan", "idea", "One more"), { statusCode: 429 });
  await send("tri_d", "eve", "idea", "Mine");
}
