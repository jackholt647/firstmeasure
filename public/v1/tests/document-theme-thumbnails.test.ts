import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// A picture of every theme (documents/theme-thumbnails.ts): made when missing, kept while the theme is the same, drawn
// again after a change, and pointed at another page design by the assistant. Draws with the real renderer, so it needs
// the same Chrome as the PDF tests.

type Json = Record<string, any>;
let storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "document-theme-thumbnails-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", CONFIG_LIBRARY_SOURCE: "snapshot" });
});
after(async () => {
  (await import("../config-library/library.js")).resetLibraryForTests();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

test("every theme has its own picture, drawn again when the theme changes and on the page design the assistant chooses", async () => {
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session);
  const orgId = ctx.orgId;
  const thumbnails = await import("../documents/theme-thumbnails.js");
  const drafts = await import("../documents/theme-drafts.js");
  const store = await import("../documents/storage.js");
  const { themeTools } = await import("../documents/theme-assistant.js");
  const listed = async () => {
    const rows = await Promise.all((await store.listDocumentThemes(orgId)).map(async (theme: Json) => ({ ...theme, definition: (await drafts.readThemeForEditing(orgId, theme.id)).published })));
    return new Map((await thumbnails.themesWithThumbnails(orgId, rows as Json[])).map((theme: Json) => [theme.id, theme.thumbnail]));
  };

  // Missing pictures are made when asked for, each under the key the list gives, and no two themes look alike.
  await drafts.readThemeForEditing(orgId, "thm_margin");
  const first = await listed();
  assert.ok(first.size >= 3, "the library themes are there");
  const pictures = await Promise.all([...first.keys()].map(async (id) => ({ id, ...(await thumbnails.readThemeThumbnail(orgId, String(id))) })));
  for (const { id, picture, current } of pictures) {
    assert.ok(picture && current, `${id} has a picture`);
    assert.equal(picture.key, first.get(id).key, `${id}: the list's key is the picture's`);
    assert.equal(picture.content_type, "image/jpeg");
    if (process.env.FM_THUMB_DIR) await (await import("node:fs/promises")).writeFile(path.join(process.env.FM_THUMB_DIR, `${id}.jpg`), picture.bytes);
  }
  assert.equal(new Set(pictures.map(({ picture }) => picture!.bytes.toString("base64"))).size, pictures.length, "each theme looks different");

  // The same theme again: the stored picture, not a new one.
  const again = await thumbnails.readThemeThumbnail(orgId, "thm_margin");
  assert.equal(again.picture!.key, first.get("thm_margin").key);

  // A draft save changes the key, so the picture is drawn again from the draft.
  const editing = await drafts.readThemeForEditing(orgId, "thm_margin");
  const definition = structuredClone(editing.definition) as Json;
  definition.tokens.colors = { ...definition.tokens.colors, primary: "#0b7a3b", accent: "#9be7bd" };
  await drafts.saveThemeDraft(ctx, "thm_margin", definition);
  const changed = await listed();
  assert.notEqual(changed.get("thm_margin").key, first.get("thm_margin").key);
  assert.equal(changed.get("thm_clean").key, first.get("thm_clean").key, "other themes keep theirs");
  const green = await thumbnails.readThemeThumbnail(orgId, "thm_margin");
  assert.equal(green.picture!.key, changed.get("thm_margin").key);
  assert.notEqual(green.picture!.bytes.toString("base64"), again.picture!.bytes.toString("base64"));
  if (process.env.FM_THUMB_DIR) await (await import("node:fs/promises")).writeFile(path.join(process.env.FM_THUMB_DIR, "green.jpg"), green.picture!.bytes);

  // The assistant points a thumbnail at the cover page: at once, with no unpublished change to the theme.
  const change = themeTools.find((tool) => tool.name === "document_theme_change")!;
  const run = { orgId, ctx, scratch: {}, settings: {}, renders: [], subjectId: "" } as any;
  const result = await change.execute(run, { theme: "thm_clean", thumbnail: { design: "cover" } }, "k1") as Json;
  assert.deepEqual(result.thumbnail, { design: "cover", drawn: true }, JSON.stringify(result));
  assert.equal((await drafts.readThemeForEditing(orgId, "thm_clean")).has_draft, false);
  const cover = (await listed()).get("thm_clean");
  assert.equal(cover.design, "cover");
  assert.notEqual(cover.key, first.get("thm_clean").key);
  // Drawing it again gives it a new address, so browsers fetch it.
  await change.execute(run, { theme: "thm_clean", thumbnail: { redraw: true } }, "k2");
  const redrawn = (await listed()).get("thm_clean");
  assert.equal(redrawn.design, "cover");
  assert.notEqual(redrawn.key, cover.key);
});
