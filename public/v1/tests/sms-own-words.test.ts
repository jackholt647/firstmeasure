import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// FirstMate ships no text that goes out in a business's name (docs/architecture/sms-compliance.md, "No prewritten
// texts"): no default has words, and only a business already texting the old words keeps them.
const root = await mkdtemp(path.join(os.tmpdir(), "sms-own-words-"));
Object.assign(process.env, { FIRSTMATE_ENV: "test", NODE_ENV: "test", CONFIG_LIBRARY_SOURCE: "snapshot", PLATFORM_STORAGE_ROOT: root, MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), FIRSTMEASURE_DATABASE_MODE: "local", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", COMMUNICATIONS_DELIVERY_MODE: "capture", EMAIL_DELIVERY_MODE: "capture" });
const library = await import("../config-library/library.js");
const { contentHash } = await import("../config-library/canonical.js");
(await import("../config-library/kinds/index.js")).registerAllLibraryKinds();
after(async () => {
  library.resetLibraryForTests();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

/** Every SMS body in a default: a visit's `notify`, a text action's `input.text`, a rule's `input.text`. */
function smsBodies(value: any, at = ""): Array<{ at: string; words: string }> {
  if (!value || typeof value !== "object") return [];
  const found: Array<{ at: string; words: string }> = [];
  if (value.notify?.channel === "sms") found.push({ at: `${at}.notify.message`, words: String(value.notify.message ?? "") });
  if ([value.automation, value.automation_id, value.action].includes("communications.sendSms.v1")) {
    const input = value.input || value.config || {};
    found.push({ at: `${at}.input.text`, words: String(input.text ?? input.body ?? "") });
    if (typeof value.preview === "string") found.push({ at: `${at}.preview`, words: value.preview });
  }
  for (const [key, entry] of Object.entries(value)) found.push(...smsBodies(entry, `${at}.${key}`));
  return found;
}

test("no default in the config library has words for a text", async () => {
  // The entries GP-747 changes, handed back as files until they are saved on dev and in the snapshot.
  const handed = new URL("../../../docs/gp-747/config-library/", import.meta.url), replaced = new Set<string>();
  for (const kind of await readdir(handed).catch(() => [] as string[])) for (const file of await readdir(new URL(`${kind}/`, handed))) {
    const { data } = JSON.parse(await readFile(new URL(`${kind}/${file}`, handed), "utf8")), id = file.replace(/\.json$/, "");
    const current = library.libraryEntry(kind, id);
    const { libraryKind } = await import("../config-library/kinds.js");
    const parsed = libraryKind(kind)!.schema.safeParse(data);
    assert.ok(parsed.success, `${kind}/${id}: ${JSON.stringify(parsed.error?.issues)}`);
    if (current) library.applyLibraryChange({ ...current, data, revision: current.revision + 1, sha256: contentHash(data) });
    replaced.add(`${kind}/${id}`);
  }
  let looked = 0;
  for (const kind of library.libraryKinds()) for (const entry of library.libraryEntries(kind)) for (const body of smsBodies(entry.data)) {
    looked += 1;
    assert.equal(body.words, "", `${kind}/${entry.id}${body.at} has prewritten words`);
  }
  assert.ok(looked >= 5, `the scan found the texts (${looked})`);
});

test("a business that never texted the old words has none, and saved words always win", async () => {
  const { wordsFor } = await import("../messaging/own_words.js");
  const { readFeedbackSettings } = await import("../feedback/storage.js");
  const { readConfirmationSettings } = await import("../appointments/storage.js");
  const fresh = `org_${randomUUID()}`;
  assert.equal((await readFeedbackSettings(fresh, "default") as any).settings.messages.sms_text, "");
  const messages = (await readConfirmationSettings(fresh, "default") as any).settings.messages;
  assert.deepEqual([messages.sms_text, messages.on_my_way_text], ["", ""]);
  assert.ok(messages.email_subject, "emails keep their wording");
  assert.equal(await wordsFor(fresh, "feedback", " Ours "), "Ours");
  assert.equal(await wordsFor(fresh, "on_my_way", ""), "");
});
